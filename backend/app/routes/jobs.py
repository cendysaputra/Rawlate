from __future__ import annotations

import io
import json
import re
import zipfile
from datetime import timedelta
from pathlib import PurePosixPath
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, ValidationError
from sqlmodel import Session, col, func, select

from app.config import Settings
from app.models import Job, Page
from app.pipeline.processor import available_fonts
from app.routes.deps import get_app_settings, get_db, get_fetcher, get_storage, get_worker, load_job, load_page
from app.services.fetcher.client import FetchError
from app.services.fetcher.guard import BlockedUrlError, check_url
from app.services.fetcher.runner import LinkFetcher
from app.services.glossary import get_or_create_title
from app.services.jobs import (
    JobOptions,
    append_pages,
    create_job,
    find_job_with_images,
    prefetch_queue,
    promote_job,
    delete_job_data,
    job_options,
    job_to_dict,
    now,
    page_overlay,
    page_regions,
    refresh_job_status,
)
from app.services.quota import mark_waiting, quota_status
from app.services.storage import Storage, UploadError, collect_pages
from app.services.urls import normalize_source_url
from app.services.webtoon import stitch_webtoon
from app.services.worker import Worker

router = APIRouter(prefix="/jobs", tags=["jobs"])

DB = Annotated[Session, Depends(get_db)]
ST = Annotated[Storage, Depends(get_storage)]
WK = Annotated[Worker, Depends(get_worker)]
CFG = Annotated[Settings, Depends(get_app_settings)]
FT = Annotated[LinkFetcher, Depends(get_fetcher)]


MAX_NAME_LEN = 200
MAX_URL_LEN = 2000


def _next_url(raw: str | None) -> str | None:
    """Next chapter link from the client: http(s) only, normalized like source URLs."""
    url = (raw or "").strip()
    if not url:
        return None
    if len(url) > MAX_URL_LEN or not re.match(r"https?://", url, re.IGNORECASE):
        raise HTTPException(422, "next_url must be an http(s) URL")
    return normalize_source_url(url)


def _release(session: Session) -> None:
    """Give the database connection back before a long wait (upload read, image download).

    The session only read so far; it reconnects when it is used again. Otherwise slow
    requests hold pool connections the worker also needs, and it times out.
    """
    session.commit()


def _check_prefetch(session: Session, settings: Settings) -> None:
    """A chapter made ahead waits behind everything else; refuse it when off or when enough wait."""
    if not settings.prefetch_enabled:
        raise HTTPException(403, "Chapters made ahead are turned off on this server")
    if prefetch_queue(session) >= settings.prefetch_max_queued:
        raise HTTPException(429, "Enough chapters are being made ahead already", headers={"Retry-After": "120"})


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
    files: Annotated[list[UploadFile], File(description="Images or CBZ/ZIP")],
    source_lang: Annotated[str, Form()] = "auto",
    honorifics: Annotated[str, Form()] = "keep",
    translate_sfx: Annotated[bool, Form()] = False,
    instructions: Annotated[str | None, Form()] = None,
    font: Annotated[str | None, Form()] = None,
    model: Annotated[str | None, Form()] = None,
    title: Annotated[str | None, Form(description="Title for glossary")] = None,
    name: Annotated[str | None, Form(description="Nama chapter")] = None,
    source: Annotated[str, Form()] = "upload",
    source_url: Annotated[str | None, Form()] = None,
    stitch: Annotated[bool, Form(description="Restitch webtoon strips")] = False,
    next_url: Annotated[str | None, Form(description="Next chapter link")] = None,
    prefetch: Annotated[bool, Form(description="Next chapter made ahead: lowest priority")] = False,
) -> dict[str, Any]:
    if prefetch:
        _check_prefetch(session, settings)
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
        raise HTTPException(422, f"Invalid option: {e.errors()[0]['loc'][0]}") from e
    try:
        settings.resolve_model(options.model)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    if options.font and options.font not in available_fonts():
        raise HTTPException(422, f"Unknown font: {options.font}")
    if source not in ("upload", "browser", "share"):  # link: /jobs/from-url
        raise HTTPException(422, "source must be upload, browser, or share")
    source_url = (source_url or "").strip() or None
    if source_url and (len(source_url) > MAX_URL_LEN or not re.match(r"https?://", source_url, re.IGNORECASE)):
        raise HTTPException(422, "source_url must be an http(s) URL")
    if source_url:
        source_url = normalize_source_url(source_url)
    for label, value in (("name", name), ("title", title)):
        if value and len(value) > MAX_NAME_LEN:
            raise HTTPException(422, f"{label} is too long (max {MAX_NAME_LEN} characters)")
    next_link = _next_url(next_url)

    _release(session)
    limit = settings.max_upload_mb * 1024 * 1024
    raw: list[tuple[str, bytes]] = []
    total = 0
    for f in files:
        data = await f.read(limit + 1 - total)
        total += len(data)
        if total > limit:
            raise HTTPException(413, f"Upload exceeds {settings.max_upload_mb} MB")
        raw.append((f.filename or "page.png", data))
    try:
        # Unzip, verify and hash off the event loop: a large CBZ takes seconds
        pages = await run_in_threadpool(
            collect_pages,
            raw,
            max_total_bytes=limit,
            max_pages=settings.max_pages_per_job,
            max_pixels=settings.max_image_pixels,
        )
    except UploadError as e:
        raise HTTPException(422, str(e)) from e
    if stitch:
        pages = await run_in_threadpool(stitch_webtoon, pages, max_group_pixels=settings.max_stitch_pixels)

    job = create_job(
        session,
        storage,
        pages=pages,
        options=options,
        name=name or _default_name(files)[:MAX_NAME_LEN],
        title=title,
        source=source,
        source_url=source_url,
        prefetch=prefetch,
        next_url=next_link,
    )
    worker.wake()
    return job_to_dict(session, job, with_pages=True)


class FromUrl(BaseModel):
    """Link job request."""

    url: str = Field(max_length=MAX_URL_LEN)
    source_lang: str = "auto"
    honorifics: str = "keep"
    translate_sfx: bool = False
    instructions: str | None = None
    font: str | None = None
    model: str | None = None
    title: str | None = Field(default=None, max_length=MAX_NAME_LEN)
    name: str | None = Field(default=None, max_length=MAX_NAME_LEN)
    stitch: bool = False
    prefetch: bool = Field(default=False, description="Next chapter made ahead: lowest priority")


@router.post("/from-url", status_code=202)
async def create_from_url(
    body: FromUrl, session: DB, storage: ST, settings: CFG, fetcher: FT, worker: WK
) -> dict[str, Any]:
    """Server fetches the chapter (fallback when no app/extension)."""
    if settings.fetch_max_jobs_per_hour <= 0:
        raise HTTPException(403, "Fetching from links is disabled on this server")
    try:
        url = check_url(body.url.strip())
    except BlockedUrlError as e:
        raise HTTPException(422, str(e)) from e
    try:
        options = JobOptions(
            source_lang=body.source_lang,  # type: ignore[arg-type]
            honorifics=body.honorifics,  # type: ignore[arg-type]
            translate_sfx=body.translate_sfx,
            instructions=body.instructions or None,
            font=body.font or None,
            model=body.model or None,
        )
        settings.resolve_model(options.model)
    except ValidationError as e:
        raise HTTPException(422, f"Invalid option: {e.errors()[0]['loc'][0]}") from e
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    if options.font and options.font not in available_fonts():
        raise HTTPException(422, f"Unknown font: {options.font}")

    source_url = normalize_source_url(url)
    existing = session.exec(
        select(Job)
        .where(Job.source_url == source_url, Job.status != "failed")
        .order_by(col(Job.created_at).desc())
    ).first()
    if existing is not None:
        if not body.prefetch:
            promote_job(session, existing)
            session.commit()
            session.refresh(existing)
            # Pages held back by the daily reserve can start now, as on /open
            worker.wake()
        return job_to_dict(session, existing, with_pages=True) | {"reused": True}
    if body.prefetch:
        _check_prefetch(session, settings)

    since = now() - timedelta(hours=1)
    recent = session.exec(
        select(func.count()).select_from(Job).where(Job.source == "link", col(Job.created_at) >= since)
    ).one()
    if recent >= settings.fetch_max_jobs_per_hour:
        raise HTTPException(429, "Too many link jobs this hour, try again later", headers={"Retry-After": "600"})

    job = create_job(
        session,
        storage,
        pages=[],
        options=options,
        name=((body.name or "").strip() or source_url)[:MAX_NAME_LEN],
        title=body.title,
        source="link",
        source_url=source_url,
        stage="fetching",
        prefetch=body.prefetch,
    )
    fetcher.start(job.id, url, stitch=body.stitch, name_from_page=not (body.name or "").strip())
    return job_to_dict(session, job, with_pages=True)


class FromImages(BaseModel):
    """Image URLs the app already found."""

    page_url: str = Field(max_length=MAX_URL_LEN)
    image_urls: list[str] = Field(min_length=1, max_length=1000)
    source_lang: str = "auto"
    honorifics: str = "keep"
    translate_sfx: bool = False
    instructions: str | None = None
    font: str | None = None
    model: str | None = None
    title: str | None = Field(default=None, max_length=MAX_NAME_LEN)
    name: str | None = Field(default=None, max_length=MAX_NAME_LEN)
    stitch: bool = False
    next_url: str | None = Field(default=None, max_length=MAX_URL_LEN)
    prefetch: bool = Field(default=False, description="Next chapter made ahead: lowest priority")


@router.post("/from-images", status_code=201)
async def create_from_images(
    body: FromImages, session: DB, storage: ST, worker: WK, settings: CFG, fetcher: FT
) -> dict[str, Any]:
    """Server downloads the images, so the phone uploads nothing.

    Any failed image gives 422 and the app falls back to uploading.
    """
    if settings.fetch_max_jobs_per_hour <= 0:
        raise HTTPException(403, "Fetching from links is disabled on this server")
    if len(body.image_urls) > settings.max_pages_per_job:
        raise HTTPException(422, f"Too many pages ({len(body.image_urls)} > {settings.max_pages_per_job})")
    try:
        page_url = check_url(body.page_url.strip())
        urls = [check_url(u.strip()) for u in body.image_urls]
    except BlockedUrlError as e:
        raise HTTPException(422, str(e)) from e
    try:
        options = JobOptions(
            source_lang=body.source_lang,  # type: ignore[arg-type]
            honorifics=body.honorifics,  # type: ignore[arg-type]
            translate_sfx=body.translate_sfx,
            instructions=body.instructions or None,
            font=body.font or None,
            model=body.model or None,
        )
        settings.resolve_model(options.model)
    except ValidationError as e:
        raise HTTPException(422, f"Invalid option: {e.errors()[0]['loc'][0]}") from e
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    if options.font and options.font not in available_fonts():
        raise HTTPException(422, f"Unknown font: {options.font}")
    next_link = _next_url(body.next_url)
    if body.prefetch:
        _check_prefetch(session, settings)
    _take_image_budget(fetcher, settings)

    _release(session)
    limit = settings.max_upload_mb * 1024 * 1024
    try:
        files, failed = await fetcher.download_listed(urls, page_url)
    except TimeoutError as e:
        raise HTTPException(422, "Site too slow for the server") from e
    except FetchError as e:
        raise HTTPException(422, str(e)) from e
    if failed:
        raise HTTPException(422, f"Server could not download {len(failed)} of {len(urls)} images")
    try:
        pages = await run_in_threadpool(
            collect_pages,
            files,
            max_total_bytes=limit,
            max_pages=settings.max_pages_per_job,
            max_pixels=settings.max_image_pixels,
        )
    except UploadError as e:
        raise HTTPException(422, str(e)) from e
    del files
    if body.stitch:
        pages = await run_in_threadpool(stitch_webtoon, pages, max_group_pixels=settings.max_stitch_pixels)
    # Same chapter from another link or mirror: use the translation already made
    same = find_job_with_images(session, pages)
    if same is not None:
        if not body.prefetch:
            promote_job(session, same)
            session.commit()
            session.refresh(same)
            worker.wake()
        return job_to_dict(session, same, with_pages=True) | {"reused": True}

    job = create_job(
        session,
        storage,
        pages=pages,
        options=options,
        name=((body.name or "").strip() or "Chapter")[:MAX_NAME_LEN],
        title=body.title,
        source="browser",
        source_url=normalize_source_url(page_url),
        next_url=next_link,
        prefetch=body.prefetch,
    )
    fetcher.image_budget.cover(job.id)  # more pages for it are free this hour
    worker.wake()
    return job_to_dict(session, job, with_pages=True)


def _take_image_budget(fetcher: LinkFetcher, settings: Settings, job_id: str | None = None) -> None:
    """Same hourly budget as /jobs/from-url (FETCH_MAX_JOBS_PER_HOUR), counted per job."""
    if not fetcher.image_budget.take(settings.fetch_max_jobs_per_hour, job_id):
        raise HTTPException(429, "Too many server downloads this hour, try again later", headers={"Retry-After": "600"})


class MoreImages(BaseModel):
    """More image URLs for a chapter being read page by page."""

    page_url: str = Field(max_length=MAX_URL_LEN)
    image_urls: list[str] = Field(min_length=1, max_length=1000)


def _append(
    session: Session, storage: Storage, worker: Worker, settings: Settings, job_id: str, pages: list[Any]
) -> dict[str, Any]:
    """Add pages to a job; `added` holds the page number of each one sent."""
    # Read again after the upload or download: the job may have been deleted meanwhile,
    # and pages written for it would stay on disk and end in a 500
    job = session.get(Job, job_id, populate_existing=True)
    if job is None:
        raise HTTPException(404, "Job not found")
    if job.stage in ("fetching", "downloading"):
        raise HTTPException(409, "Job is still fetching its pages")
    current = list(session.exec(select(Page).where(Page.job_id == job.id)))
    if any(p.spans_json for p in current):
        raise HTTPException(409, "Stitched jobs cannot take more pages")
    if len(current) + len(pages) > settings.max_pages_per_job:
        raise HTTPException(422, f"Too many pages (max {settings.max_pages_per_job})")
    added = append_pages(session, storage, job, pages)
    session.commit()
    session.refresh(job)
    worker.wake()
    return {**job_to_dict(session, job, with_pages=True), "added": added}


@router.post("/{job_id}/pages", status_code=201)
async def add_pages_upload(
    job_id: str,
    session: DB,
    storage: ST,
    worker: WK,
    settings: CFG,
    files: Annotated[list[UploadFile], File(description="Images")],
) -> dict[str, Any]:
    """Pages the reader reached after the job was made (paged viewers)."""
    job = load_job(session, job_id)
    _release(session)
    limit = settings.max_upload_mb * 1024 * 1024
    raw: list[tuple[str, bytes]] = []
    total = 0
    for f in files:
        data = await f.read(limit + 1 - total)
        total += len(data)
        if total > limit:
            raise HTTPException(413, f"Upload exceeds {settings.max_upload_mb} MB")
        raw.append((f.filename or "page.png", data))
    try:
        # Unzip, verify and hash off the event loop: a large CBZ takes seconds
        pages = await run_in_threadpool(
            collect_pages,
            raw,
            max_total_bytes=limit,
            max_pages=settings.max_pages_per_job,
            max_pixels=settings.max_image_pixels,
        )
    except UploadError as e:
        raise HTTPException(422, str(e)) from e
    return _append(session, storage, worker, settings, job_id, pages)


@router.post("/{job_id}/pages/from-images", status_code=201)
async def add_pages_from_images(
    job_id: str, body: MoreImages, session: DB, storage: ST, worker: WK, settings: CFG, fetcher: FT
) -> dict[str, Any]:
    """Same, with the server downloading the images."""
    job = load_job(session, job_id)
    if settings.fetch_max_jobs_per_hour <= 0:
        raise HTTPException(403, "Fetching from links is disabled on this server")
    if len(body.image_urls) > settings.max_pages_per_job:
        raise HTTPException(422, f"Too many pages ({len(body.image_urls)} > {settings.max_pages_per_job})")
    try:
        page_url = check_url(body.page_url.strip())
        urls = [check_url(u.strip()) for u in body.image_urls]
    except BlockedUrlError as e:
        raise HTTPException(422, str(e)) from e
    _take_image_budget(fetcher, settings, job.id)
    _release(session)
    limit = settings.max_upload_mb * 1024 * 1024
    try:
        files, failed = await fetcher.download_listed(urls, page_url)
    except TimeoutError as e:
        raise HTTPException(422, "Site too slow for the server") from e
    except FetchError as e:
        raise HTTPException(422, str(e)) from e
    if failed:
        raise HTTPException(422, f"Server could not download {len(failed)} of {len(urls)} images")
    try:
        pages = await run_in_threadpool(
            collect_pages,
            files,
            max_total_bytes=limit,
            max_pages=settings.max_pages_per_job,
            max_pixels=settings.max_image_pixels,
        )
    except UploadError as e:
        raise HTTPException(422, str(e)) from e
    return _append(session, storage, worker, settings, job_id, pages)


@router.get("/{job_id}")
def get_job(job_id: str, session: DB, settings: CFG) -> dict[str, Any]:
    data = job_to_dict(session, load_job(session, job_id), with_pages=True)
    return mark_waiting(data, quota_status(session, settings))


@router.delete("/{job_id}", status_code=204)
def delete_job(job_id: str, session: DB, storage: ST) -> Response:
    delete_job_data(session, storage, load_job(session, job_id))
    return Response(status_code=204)


LONG_CACHE = "private, max-age=31536000, immutable"


def _image_response(storage: Storage, rel: str, *, fixed: bool = False) -> FileResponse:
    if not storage.exists(rel):
        raise HTTPException(404, "Page file is missing from storage")
    return FileResponse(storage.abs(rel), headers={"Cache-Control": LONG_CACHE if fixed else "no-cache"})


@router.get("/{job_id}/pages/{index}")
def page_result(job_id: str, index: int, session: DB, storage: ST, v: str | None = None) -> FileResponse:
    page = load_page(session, job_id, index)
    # Serve previous result
    if not page.result_path or not storage.exists(page.result_path):
        raise HTTPException(409, f"Page not ready (status: {page.status})")
    # Versioned URL
    return _image_response(storage, page.result_path, fixed=v == page.result_path.rsplit("/", 1)[-1])


@router.get("/{job_id}/pages/{index}/original")
def page_original(job_id: str, index: int, session: DB, storage: ST) -> FileResponse:
    page = load_page(session, job_id, index)
    return _image_response(storage, page.original_path, fixed=True)


@router.get("/{job_id}/pages/{index}/overlay")
def page_overlay_boxes(job_id: str, index: int, session: DB) -> dict[str, Any]:
    """Translated text boxes."""
    page = load_page(session, job_id, index)
    if page.overlay_json is None:
        raise HTTPException(409, f"Overlay not ready (status: {page.status})")
    return page_overlay(page)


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
    """Edit bubbles, re-render."""
    page = load_page(session, job_id, index)
    regions = page_regions(page)
    if not regions:
        raise HTTPException(409, "This page has no text to edit yet")
    if page.status == "processing":
        raise HTTPException(409, "Page is still processing, try again shortly")
    by_id = {r["id"]: r for r in regions}
    unknown = [e.id for e in body.regions if e.id not in by_id]
    if unknown:
        raise HTTPException(422, f"Unknown bubble id: {unknown}")
    for edit in body.regions:
        by_id[edit.id]["translation"] = edit.translation.strip()
    page.regions_json = json.dumps(regions, ensure_ascii=False)
    page.rerender = True
    page.error = None
    session.add(page)
    session.commit()
    worker.wake()
    return {"index": page.index, "rerender_pending": True, "regions": regions}


class OpenJob(BaseModel):
    next_url: str | None = Field(default=None, max_length=MAX_URL_LEN)


@router.post("/{job_id}/open")
def open_job(job_id: str, body: OpenJob, session: DB, worker: WK) -> dict[str, Any]:
    """The reader opened this chapter: it is no longer made ahead and gets normal priority.

    Pages held back by the daily reserve start again; pages waiting after a 429 keep waiting.
    """
    job = load_job(session, job_id)
    next_link = _next_url(body.next_url)
    if next_link:
        job.next_url = next_link
    promote_job(session, job)
    job.updated_at = now()
    session.add(job)
    session.commit()
    session.refresh(job)
    worker.wake()
    return job_to_dict(session, job, with_pages=True)


class TitleUpdate(BaseModel):
    title: str | None = Field(default=None, max_length=MAX_NAME_LEN)


@router.put("/{job_id}/title")
def set_title(job_id: str, body: TitleUpdate, session: DB) -> dict[str, Any]:
    """Move a chapter to another series (or none), so it uses that series' glossary.

    Pages already translated keep their text; pages still waiting use the new glossary.
    """
    job = load_job(session, job_id)
    name = (body.title or "").strip()
    job.title_id = get_or_create_title(session, name).id if name else None
    job.updated_at = now()
    session.add(job)
    session.commit()
    session.refresh(job)
    return job_to_dict(session, job)


class FontUpdate(BaseModel):
    font: str | None = None


@router.post("/{job_id}/font", status_code=202)
def change_font(job_id: str, body: FontUpdate, session: DB, worker: WK) -> dict[str, Any]:
    """Change font, re-render."""
    job = load_job(session, job_id)
    font = body.font or None
    if font and font not in available_fonts():
        raise HTTPException(422, f"Unknown font: {font}")
    options = job_options(job)
    options.font = font
    job.options_json = options.model_dump_json()
    session.add(job)
    # A page being rendered right now is marked too: the worker renders it again when it ends
    pages = session.exec(select(Page).where(Page.job_id == job_id, col(Page.status).in_(("done", "processing")))).all()
    queued = 0
    for page in pages:
        if page.status == "done" and page.regions_json is None:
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
        raise HTTPException(409, "Only failed pages can be retried")
    page.status = "queued"
    page.error = None
    page.retry_at = None
    page.deferrals = 0
    session.add(page)
    job = load_job(session, job_id)
    refresh_job_status(session, job)
    session.commit()
    worker.wake()
    return {"index": page.index, "status": page.status}


@router.get("/{job_id}/download")
def download(job_id: str, session: DB, storage: ST) -> Response:
    """Download as CBZ."""
    job = load_job(session, job_id)
    pages = list(session.exec(select(Page).where(Page.job_id == job_id).order_by(col(Page.index))))
    if any(p.status in ("queued", "processing") or p.rerender for p in pages):
        raise HTTPException(409, "Job not finished")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
        for p in pages:
            rel = p.result_path if p.status == "done" and storage.exists(p.result_path) else p.original_path
            if not storage.exists(rel):
                raise HTTPException(404, f"Page {p.index} file is missing from storage")
            zf.writestr(f"{p.index:04d}{PurePosixPath(rel).suffix}", storage.read(rel))
    ascii_name = re.sub(r"[^A-Za-z0-9.-]+", "_", job.name).strip("_.") or job.id
    full_name = quote(re.sub(r"[\\/:*?\"<>|\x00-\x1f]+", "_", job.name).strip() or job.id)
    return Response(
        buf.getvalue(),
        media_type="application/vnd.comicbook+zip",
        # UTF-8 filename
        headers={
            "Content-Disposition": f"attachment; filename=\"{ascii_name}.cbz\"; filename*=UTF-8''{full_name}.cbz"
        },
    )
