from __future__ import annotations

import io
import json
import re
import zipfile
from pathlib import PurePosixPath
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, ValidationError
from sqlmodel import Session, col, select

from app.config import Settings
from app.models import Page
from app.pipeline.processor import available_fonts
from app.routes.deps import get_app_settings, get_db, get_storage, get_worker, load_job, load_page
from app.services.jobs import JobOptions, create_job, job_options, job_to_dict, page_regions, refresh_job_status
from app.services.storage import Storage, UploadError, collect_pages
from app.services.webtoon import stitch_webtoon
from app.services.worker import Worker

router = APIRouter(prefix="/jobs", tags=["jobs"])

DB = Annotated[Session, Depends(get_db)]
ST = Annotated[Storage, Depends(get_storage)]
WK = Annotated[Worker, Depends(get_worker)]
CFG = Annotated[Settings, Depends(get_app_settings)]


def _default_name(files: list[UploadFile]) -> str:
    first = files[0].filename or "Chapter"
    stem = PurePosixPath(first).stem
    return stem if len(files) == 1 else re.sub(r"[\s_-]*\d+$", "", stem) or stem


@router.post("", status_code=201)
async def create(
    session: DB,
    storage: ST,
    worker: WK,
    settings: CFG,
    files: Annotated[list[UploadFile], File(description="Gambar (JPG/PNG/WEBP) dan/atau CBZ/ZIP")],
    source_lang: Annotated[str, Form()] = "auto",
    honorifics: Annotated[str, Form()] = "keep",
    translate_sfx: Annotated[bool, Form()] = False,
    instructions: Annotated[str | None, Form()] = None,
    font: Annotated[str | None, Form()] = None,
    model: Annotated[str | None, Form()] = None,
    title: Annotated[str | None, Form(description="Judul, untuk glosarium")] = None,
    name: Annotated[str | None, Form(description="Nama chapter")] = None,
    source: Annotated[str, Form()] = "upload",
    source_url: Annotated[str | None, Form()] = None,
    stitch: Annotated[bool, Form(description="Gabung potongan webtoon berlebar sama, potong ulang di celah panel")] = False,
) -> dict[str, Any]:
    try:
        options = JobOptions(
            source_lang=source_lang,  # type: ignore[arg-type]
            honorifics=honorifics,  # type: ignore[arg-type]
            translate_sfx=translate_sfx,
            instructions=instructions or None,
            font=font or None,
            model=model or None,
        )
    except ValidationError as e:
        raise HTTPException(422, f"Opsi tidak valid: {e.errors()[0]['loc'][0]}") from e
    if options.font and options.font not in available_fonts():
        raise HTTPException(422, f"Font tidak dikenal: {options.font}")
    if source not in ("upload", "browser", "share"):
        raise HTTPException(422, "source harus upload, browser, atau share")

    limit = settings.max_upload_mb * 1024 * 1024
    raw: list[tuple[str, bytes]] = []
    total = 0
    for f in files:
        data = await f.read(limit + 1 - total)
        total += len(data)
        if total > limit:
            raise HTTPException(413, f"Upload melebihi {settings.max_upload_mb} MB")
        raw.append((f.filename or "halaman.png", data))
    try:
        pages = collect_pages(raw, max_total_bytes=limit, max_pages=settings.max_pages_per_job)
    except UploadError as e:
        raise HTTPException(422, str(e)) from e
    if stitch:
        pages = await run_in_threadpool(stitch_webtoon, pages)

    job = create_job(
        session,
        storage,
        pages=pages,
        options=options,
        name=name or _default_name(files),
        title=title,
        source=source,
        source_url=source_url,
    )
    worker.wake()
    return job_to_dict(session, job, with_pages=True)


@router.get("/{job_id}")
def get_job(job_id: str, session: DB) -> dict[str, Any]:
    return job_to_dict(session, load_job(session, job_id), with_pages=True)


@router.delete("/{job_id}", status_code=204)
def delete_job(job_id: str, session: DB, storage: ST) -> Response:
    job = load_job(session, job_id)
    for page in session.exec(select(Page).where(Page.job_id == job_id)):
        session.delete(page)
    session.delete(job)
    session.commit()
    storage.delete_job(job_id)  # hasil di cache/ tetap disimpan untuk dipakai ulang
    return Response(status_code=204)


def _image_response(storage: Storage, rel: str) -> FileResponse:
    return FileResponse(storage.abs(rel), headers={"Cache-Control": "no-cache"})


@router.get("/{job_id}/pages/{index}")
def page_result(job_id: str, index: int, session: DB, storage: ST) -> FileResponse:
    page = load_page(session, job_id, index)
    # Selama render ulang (status processing) hasil versi sebelumnya tetap disajikan.
    if not page.result_path or not storage.exists(page.result_path):
        raise HTTPException(409, f"Halaman belum selesai (status: {page.status})")
    return _image_response(storage, page.result_path)


@router.get("/{job_id}/pages/{index}/original")
def page_original(job_id: str, index: int, session: DB, storage: ST) -> FileResponse:
    page = load_page(session, job_id, index)
    return _image_response(storage, page.original_path)


@router.get("/{job_id}/pages/{index}/text")
def page_text(job_id: str, index: int, session: DB) -> dict[str, Any]:
    page = load_page(session, job_id, index)
    return {
        "index": page.index,
        "status": page.status,
        "edited": page.edited,
        "rerender_pending": page.rerender,
        "regions": page_regions(page),
    }


class RegionEdit(BaseModel):
    id: int
    translation: str = Field(max_length=2000)


class TextUpdate(BaseModel):
    regions: list[RegionEdit]


@router.put("/{job_id}/pages/{index}/text", status_code=202)
def update_page_text(job_id: str, index: int, body: TextUpdate, session: DB, worker: WK) -> dict[str, Any]:
    """Fase 4: edit terjemahan per balon, lalu render ulang (tanpa memanggil LLM)."""
    page = load_page(session, job_id, index)
    regions = page_regions(page)
    if not regions:
        raise HTTPException(409, "Halaman ini belum punya teks untuk diedit")
    if page.status == "processing":
        raise HTTPException(409, "Halaman sedang diproses, coba lagi sebentar")
    by_id = {r["id"]: r for r in regions}
    unknown = [e.id for e in body.regions if e.id not in by_id]
    if unknown:
        raise HTTPException(422, f"id balon tidak dikenal: {unknown}")
    for edit in body.regions:
        by_id[edit.id]["translation"] = edit.translation.strip()
    page.regions_json = json.dumps(regions, ensure_ascii=False)
    page.rerender = True
    page.error = None
    session.add(page)
    session.commit()
    worker.wake()
    return {"index": page.index, "rerender_pending": True, "regions": regions}


class FontUpdate(BaseModel):
    font: str | None = None


@router.post("/{job_id}/font", status_code=202)
def change_font(job_id: str, body: FontUpdate, session: DB, worker: WK) -> dict[str, Any]:
    """Fase 4: ganti font satu chapter, lalu render ulang semua halaman yang sudah punya teks."""
    job = load_job(session, job_id)
    font = body.font or None
    if font and font not in available_fonts():
        raise HTTPException(422, f"Font tidak dikenal: {font}")
    options = job_options(job)
    options.font = font
    job.options_json = options.model_dump_json()
    session.add(job)
    pages = session.exec(select(Page).where(Page.job_id == job_id, Page.status == "done")).all()
    queued = 0
    for page in pages:
        if page.regions_json is None:
            continue
        page.rerender = True
        session.add(page)
        queued += 1
    session.commit()
    worker.wake()
    return {"font": font, "rerender_pages": queued}


@router.post("/{job_id}/pages/{index}/retry", status_code=202)
def retry_page(job_id: str, index: int, session: DB, worker: WK) -> dict[str, Any]:
    page = load_page(session, job_id, index)
    if page.status != "failed":
        raise HTTPException(409, "Hanya halaman yang gagal yang bisa diulang")
    page.status = "queued"
    page.error = None
    session.add(page)
    job = load_job(session, job_id)
    refresh_job_status(session, job)
    session.commit()
    worker.wake()
    return {"index": page.index, "status": page.status}


@router.get("/{job_id}/download")
def download(job_id: str, session: DB, storage: ST) -> Response:
    """Fase 4: unduh semua halaman hasil sebagai CBZ (halaman gagal memakai gambar asli)."""
    job = load_job(session, job_id)
    pages = list(session.exec(select(Page).where(Page.job_id == job_id).order_by(col(Page.index))))
    if any(p.status in ("queued", "processing") or p.rerender for p in pages):
        raise HTTPException(409, "Job belum selesai")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
        for p in pages:
            rel = p.result_path if p.status == "done" and storage.exists(p.result_path) else p.original_path
            assert rel
            zf.writestr(f"{p.index:04d}{PurePosixPath(rel).suffix}", storage.read(rel))
    safe = re.sub(r"[^\w.-]+", "_", job.name).strip("_") or job.id
    return Response(
        buf.getvalue(),
        media_type="application/vnd.comicbook+zip",
        headers={"Content-Disposition": f'attachment; filename="{safe}.cbz"'},
    )
