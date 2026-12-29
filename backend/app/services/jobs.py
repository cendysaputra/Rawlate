"""Jobs, cache keys, API shapes."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any

from pydantic import BaseModel, Field
from sqlmodel import Session, col, func, select

from app.models import GlossaryEntry, Job, Page, PageCache, Title
from app.pipeline.prompt import relevant_terms
from app.pipeline.schemas import ContextLine, GlossaryTerm, HonorificMode, SourceLang, TranslationOptions
from app.services.glossary import get_or_create_title, terms_for_title
from app.services.series import series_from_title
from app.services.storage import PageFile, Storage, sha256

CACHE_VERSION = "8"  # bump to invalidate


class JobOptions(BaseModel):
    """Job options."""

    source_lang: SourceLang = "auto"
    honorifics: HonorificMode = "keep"
    translate_sfx: bool = False
    instructions: str | None = Field(default=None, max_length=2000)
    font: str | None = Field(default=None, max_length=200)
    model: str | None = Field(default=None, max_length=100, description="Per-job LLM_MODEL")


def now() -> datetime:
    return datetime.now(timezone.utc)


def series_title_for(title: str | None, name: str | None) -> str | None:
    """Series of a chapter: the title sent, else the one in its name ("X Chapter 3")."""
    return (title or "").strip() or series_from_title(name)


def create_job(
    session: Session,
    storage: Storage,
    *,
    pages: list[PageFile],
    options: JobOptions,
    name: str,
    title: str | None = None,
    source: str = "upload",
    source_url: str | None = None,
    stage: str | None = None,
    prefetch: bool = False,
    next_url: str | None = None,
) -> Job:
    series = series_title_for(title, name)
    title_row = get_or_create_title(session, series[:200]) if series else None
    job = Job(
        id=uuid.uuid4().hex,
        name=name.strip() or "Untitled",
        title_id=title_row.id if title_row else None,
        source=source,
        source_url=source_url,
        options_json=options.model_dump_json(),
        total_pages=len(pages),
        stage=stage,
        prefetch=prefetch,
        next_url=next_url,
    )
    session.add(job)
    add_pages(session, storage, job, pages)
    session.commit()
    session.refresh(job)
    return job


def add_pages(session: Session, storage: Storage, job: Job, pages: list[PageFile]) -> None:
    """Store pages for a job (no commit)."""
    for i, page in enumerate(pages, start=1):
        session.add(
            Page(
                job_id=job.id,
                index=i,
                original_name=page.name,
                original_path=storage.save_original(job.id, i, page),
                image_hash=sha256(page.data),
                spans_json=json.dumps(page.spans) if page.spans else None,
            )
        )
    job.total_pages = len(pages)


def append_pages(session: Session, storage: Storage, job: Job, pages: list[PageFile]) -> list[int]:
    """Add pages after the job's last one and requeue it (no commit).

    Returns the page number of each input; an image the job already has
    keeps its page.
    """
    rows = list(session.exec(select(Page).where(Page.job_id == job.id)))
    by_hash = {p.image_hash: p.index for p in rows}
    last = max((p.index for p in rows), default=0)
    out: list[int] = []
    for page in pages:
        digest = sha256(page.data)
        if digest not in by_hash:
            last += 1
            session.add(
                Page(
                    job_id=job.id,
                    index=last,
                    original_name=page.name,
                    original_path=storage.save_original(job.id, last, page),
                    image_hash=digest,
                )
            )
            by_hash[digest] = last
        out.append(by_hash[digest])
    session.flush()
    refresh_job_status(session, job)
    return out


def find_job_with_images(session: Session, pages: list[PageFile]) -> Job | None:
    """A job that is not failed and has exactly these images, in this order (same chapter, other link)."""
    if not pages:
        return None
    hashes = [sha256(p.data) for p in pages]
    firsts = session.exec(select(Page).where(Page.image_hash == hashes[0], Page.index == 1))
    for first in firsts:
        job = session.get(Job, first.job_id)
        if job is None or job.status == "failed" or job.stage in ("fetching", "downloading"):
            continue
        rows = session.exec(select(Page.image_hash).where(Page.job_id == job.id).order_by(col(Page.index)))
        if list(rows) == hashes:
            return job
    return None


def promote_job(session: Session, job: Job) -> None:
    """A chapter made ahead is being read now: normal priority, held pages released (no commit)."""
    if not job.prefetch:
        return
    job.prefetch = False
    for page in session.exec(select(Page).where(Page.job_id == job.id, Page.status == "queued", Page.deferrals == 0)):
        page.retry_at = None
        session.add(page)
    job.updated_at = now()
    session.add(job)


def prefetch_queue(session: Session) -> int:
    """Chapters made ahead that are not finished yet."""
    return session.exec(
        select(func.count()).select_from(Job).where(Job.prefetch, col(Job.status).in_(("queued", "processing")))
    ).one()


def job_options(job: Job) -> JobOptions:
    return JobOptions.model_validate_json(job.options_json)


def job_title(session: Session, job: Job) -> str | None:
    if job.title_id is None:
        return None
    title = session.get(Title, job.title_id)
    return title.name if title else None


def translation_options(session: Session, job: Job) -> TranslationOptions:
    """Options with latest glossary."""
    opts = job_options(job)
    title = job_title(session, job)
    return TranslationOptions(
        source_lang=opts.source_lang,
        honorifics=opts.honorifics,
        translate_sfx=opts.translate_sfx,
        title=title,
        glossary=terms_for_title(session, title) if title else [],
        extra_instructions=opts.instructions,
    )


# Pages looked back for context: further away the scene has usually changed
CONTEXT_PAGES = 3
# Longest text kept per line, so one bad OCR block cannot fill the prompt
CONTEXT_LINE_CHARS = 200


def page_context(session: Session, job_id: str, index: int, limit: int) -> list[ContextLine]:
    """The last translated lines on the pages just before this one, oldest first."""
    if limit <= 0:
        return []
    pages = session.exec(
        select(Page)
        .where(Page.job_id == job_id, Page.index < index, Page.index >= index - CONTEXT_PAGES)
        .order_by(col(Page.index))
    )
    lines = [
        ContextLine(source=text[:CONTEXT_LINE_CHARS], translation=translation[:CONTEXT_LINE_CHARS])
        for page in pages
        for region in page_regions(page)
        if (text := region["text"].strip()) and (translation := region["translation"].strip())
    ]
    return lines[-limit:]


def cache_key(image_hash: str, options: TranslationOptions, *, font: str | None, provider: str, model: str) -> str:
    """Page cache key.

    The context is left out: it only steers tone, and a page keeps its result when the
    page before it is worded differently. The glossary is left out: it grows with every chapter of a series, so a hit is
    checked against the terms on that page instead (see page_terms).
    """
    fingerprint = {
        "v": CACHE_VERSION,
        "image": image_hash,
        "options": options.model_dump(mode="json", exclude={"glossary", "context"}),
        "font": font,
        "provider": provider,
        "model": model,
    }
    return sha256(json.dumps(fingerprint, sort_keys=True, ensure_ascii=False).encode())


def page_terms(glossary: list[GlossaryTerm], texts: list[str]) -> str:
    """Glossary terms on a page, as stable JSON: a cached page is only reused while these stay the same."""
    terms = sorted({(t.source, t.target) for t in relevant_terms(glossary, texts)})
    return json.dumps(terms, ensure_ascii=False)


def cache_stats(session: Session) -> dict[str, Any]:
    """Pages in the shared cache, their size and how often they were reused."""
    pages, size, hits = session.exec(
        select(func.count(), func.coalesce(func.sum(PageCache.size_bytes), 0), func.coalesce(func.sum(PageCache.hits), 0))
    ).one()
    return {"pages": pages, "size_mb": round(size / 1_048_576, 1), "reused": hits}


def refresh_job_status(session: Session, job: Job) -> None:
    """Recompute job progress."""
    if job.stage in ("fetching", "downloading"):
        return  # no pages yet
    pages = list(session.exec(select(Page).where(Page.job_id == job.id)))
    job.total_pages = len(pages)
    job.done_pages = sum(p.status == "done" for p in pages)
    job.failed_pages = sum(p.status == "failed" for p in pages)
    pending = [p for p in pages if p.status in ("queued", "processing")]
    if any(p.status == "processing" for p in pages):
        job.status = "processing"
    elif pending:
        job.status = "processing" if job.done_pages or job.failed_pages else "queued"
    elif job.total_pages and job.failed_pages == job.total_pages:
        job.status = "failed"
        job.error = next((p.error for p in pages if p.error), job.error)
    else:
        job.status = "done"
    if job.status != "failed" and job.total_pages:
        # Recovered (retry, or pages added to a failed job): the old failure no longer applies
        job.error = None
    job.updated_at = now()
    session.add(job)


def page_regions(page: Page) -> list[dict[str, Any]]:
    return json.loads(page.regions_json) if page.regions_json else []


def page_overlay(page: Page) -> dict[str, Any]:
    data: dict[str, Any] = json.loads(page.overlay_json) if page.overlay_json else {}
    return {
        "index": page.index,
        "w": data.get("w", 0),
        "h": data.get("h", 0),
        "regions": data.get("regions", []),
        "spans": json.loads(page.spans_json) if page.spans_json else None,
    }


def delete_job_data(session: Session, storage: Storage, job: Job) -> None:
    """Delete job and files."""
    job_id = job.id
    pages = list(session.exec(select(Page).where(Page.job_id == job_id)))
    cached = {p.result_path for p in pages if p.result_path and p.result_path.startswith("cache/")}
    for page in pages:
        session.delete(page)
    session.delete(job)
    session.flush()
    # Unused cache files
    orphans = [
        rel for rel in cached if session.exec(select(Page.id).where(Page.result_path == rel).limit(1)).first() is None
    ]
    for rel in orphans:
        for row in session.exec(select(PageCache).where(PageCache.result_path == rel)):
            session.delete(row)
    session.commit()
    for rel in orphans:
        storage.delete(rel)
    storage.delete_job(job_id)


def page_to_dict(page: Page) -> dict[str, Any]:
    return {
        "index": page.index,
        "name": page.original_name,
        "status": page.status,
        "error": page.error,
        "seconds": page.seconds,
        "from_cache": page.from_cache,
        "edited": page.edited,
        # Cache-busting version
        "version": page.result_path.rsplit("/", 1)[-1] if page.result_path else None,
        "rerender_pending": page.rerender,
        # Text boxes ready before the render
        "overlay": page.overlay_json is not None,
    }


def job_stage(job: Job) -> str:
    """fetching | downloading | translating | done | failed"""
    if job.stage in ("fetching", "downloading"):
        return job.stage
    if job.status in ("done", "failed"):
        return job.status
    return "translating"


def job_to_dict(session: Session, job: Job, *, with_pages: bool = False) -> dict[str, Any]:
    data: dict[str, Any] = {
        "id": job.id,
        "name": job.name,
        "title": job_title(session, job),
        "source": job.source,
        "source_url": job.source_url,
        "options": job_options(job).model_dump(),
        "status": job.status,
        "total_pages": job.total_pages,
        "done_pages": job.done_pages,
        "failed_pages": job.failed_pages,
        "progress": round((job.done_pages + job.failed_pages) / job.total_pages, 3) if job.total_pages else 0,
        "error": job.error,
        "stage": job_stage(job),
        "fetch_error": job.fetch_error,
        "prefetch": job.prefetch,
        "next_url": job.next_url,
        "created_at": job.created_at.isoformat(),
        "updated_at": job.updated_at.isoformat(),
    }
    if with_pages:
        pages = session.exec(select(Page).where(Page.job_id == job.id).order_by(col(Page.index)))
        data["pages"] = [page_to_dict(p) for p in pages]
    return data


def glossary_entry_to_dict(entry: GlossaryEntry) -> dict[str, Any]:
    return {
        "id": entry.id,
        "source": entry.source,
        "target": entry.target,
        "note": entry.note,
        "auto": entry.auto,
        "hits": entry.hits,
    }

