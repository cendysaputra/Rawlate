"""Single-thread page worker."""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from dataclasses import asdict
from datetime import timedelta
from typing import Any

from sqlalchemy.engine import Engine
from sqlmodel import Session, col, select

from app.config import Settings
from app.models import Job, Page, PageCache, Title
from app.pipeline.errors import ProviderBusyError, RateLimitedError
from app.pipeline.processor import PageProcessor, Region
from app.pipeline.schemas import GlossaryTerm
from app.services.glossary import learn_terms
from app.services.jobs import (
    cache_key,
    delete_job_data,
    job_options,
    now,
    page_context,
    page_terms,
    refresh_job_status,
    translation_options,
)
from app.services.quota import next_reset, quota_exhausted, record_llm_page, reserve_reached
from app.services.storage import Storage, encode_result, match_size, open_image

PURGE_INTERVAL = 3600.0
# 429 deferrals before failing
MAX_DEFERRALS = 24


# Error names of a page the LLM answered but could not translate (also as text, through Modal)
LLM_FAILURES = ("TranslationError", "InvalidOutputError")


def llm_gave_up(error: BaseException) -> bool:
    """The LLM was asked (and paid for) and the page still failed."""
    return type(error).__name__ in LLM_FAILURES or str(error).startswith(tuple(f"{n}:" for n in LLM_FAILURES))


def defer_minutes(deferrals: int) -> int:
    """1, 2, 4 … 60 minutes."""
    return min(60, 2 ** max(deferrals - 1, 0))

logger = logging.getLogger(__name__)


def regions_to_json(regions: list[Region]) -> str:
    return json.dumps([{"id": i, **asdict(r)} for i, r in enumerate(regions)], ensure_ascii=False)


def regions_from_json(raw: str) -> list[Region]:
    return [Region(text=r["text"], translation=r["translation"]) for r in json.loads(raw)]


class Worker:
    def __init__(self, db: Engine, storage: Storage, processor: PageProcessor, settings: Settings) -> None:
        self.db = db
        self.storage = storage
        self.processor = processor
        self.settings = settings
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.current: tuple[str, int] | None = None  # current page
        self._last_purge = float("-inf")
        # A claimed page that could not be released after an error
        self._unreleased = False

    # --- lifecycle ---

    def start(self) -> None:
        self.recover()
        self._thread = threading.Thread(target=self._run, name="rawlate-worker", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 5.0) -> None:
        self._stop.set()
        self._wake.set()
        if self._thread:
            self._thread.join(timeout)

    def wake(self) -> None:
        self._wake.set()

    def recover(self) -> None:
        """Requeue interrupted pages."""
        with Session(self.db) as s:
            job_ids: set[str] = set()
            for page in s.exec(select(Page).where(Page.status == "processing")):
                page.status = "queued"
                s.add(page)
                job_ids.add(page.job_id)
            for job_id in job_ids:
                job = s.get(Job, job_id)
                if job is not None:
                    refresh_job_status(s, job)
            s.commit()

    def _run(self) -> None:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        try:
            while not self._stop.is_set():
                try:
                    worked = loop.run_until_complete(self.run_once())
                except Exception:  # noqa: BLE001
                    logger.exception("Worker step failed")
                    worked = False
                if not worked:
                    if time.monotonic() - self._last_purge > PURGE_INTERVAL:
                        self._last_purge = time.monotonic()
                        try:
                            self.purge_expired()
                            self.purge_unopened()
                            self.purge_dangling_cache()
                        except Exception:  # noqa: BLE001
                            logger.exception("Job cleanup failed")
                    self._wake.wait(timeout=5.0)
                    self._wake.clear()
        finally:
            loop.close()

    def purge_expired(self) -> int:
        """Delete old jobs."""
        days = self.settings.job_retention_days
        if days <= 0:
            return 0
        cutoff = now() - timedelta(days=days)
        with Session(self.db) as s:
            jobs = list(
                s.exec(select(Job).where(col(Job.updated_at) < cutoff, col(Job.status).in_(("done", "failed"))))
            )
            for job in jobs:
                delete_job_data(s, self.storage, job)
        if jobs:
            logger.info("Deleted %d jobs older than %d days", len(jobs), days)
        return len(jobs)

    def purge_unopened(self) -> int:
        """Delete chapters made ahead that nobody opened within PREFETCH_KEEP_DAYS."""
        days = self.settings.prefetch_keep_days
        if days <= 0:
            return 0
        cutoff = now() - timedelta(days=days)
        with Session(self.db) as s:
            jobs = list(s.exec(select(Job).where(Job.prefetch, col(Job.updated_at) < cutoff)))
            for job in jobs:
                if self.current and self.current[0] == job.id:
                    continue
                delete_job_data(s, self.storage, job)
        if jobs:
            logger.info("Deleted %d chapters made ahead and never opened", len(jobs))
        return len(jobs)

    def purge_dangling_cache(self) -> int:
        """Drop cache rows whose result file is gone (e.g. a volume that was reset)."""
        with Session(self.db) as s:
            rows = [r for r in s.exec(select(PageCache)) if not self.storage.exists(r.result_path)]
            for row in rows:
                s.delete(row)
            s.commit()
        if rows:
            logger.info("Dropped %d cache entries without a file", len(rows))
        return len(rows)

    # --- one step ---

    def _fast(self) -> bool:
        """Two passes: text boxes, then render."""
        return self.settings.fast_overlay and callable(getattr(self.processor, "overlay", None))

    def _claim_next(self) -> tuple[str, int] | None:
        with Session(self.db) as s:
            # Quota is checked after the cache (see _process)
            ready = (Page.status == "queued") & (col(Page.retry_at).is_(None) | (col(Page.retry_at) <= now()))
            order: list[Any] = [col(Page.rerender).desc()]
            # Chapters made ahead only when nothing being read waits, in either pass
            order.append(col(Job.prefetch).asc())
            if self._fast():
                # Text boxes for every page before any render
                order.append(col(Page.overlay_json).is_(None).desc())
            row = s.exec(
                select(Page, Job)
                .join(Job, col(Job.id) == col(Page.job_id))
                .where(ready | col(Page.rerender).is_(True))
                .where(Page.status != "processing")
                .order_by(*order, col(Job.created_at), col(Page.index))
                .limit(1)
            ).first()
            if row is None:
                return None
            page, job = row
            page.status = "processing"
            s.add(page)
            refresh_job_status(s, job)
            s.commit()
            return job.id, page.index

    async def run_once(self) -> bool:
        """Process one page."""
        if self._unreleased:
            # A page could not be released (database busy): this worker is the only one that
            # claims pages, so any page still "processing" now is that one
            self.recover()
            self._unreleased = False
        claimed = self._claim_next()
        if claimed is None:
            return False
        self.current = claimed
        try:
            await self._process(*claimed)
        except Exception as e:  # noqa: BLE001
            logger.exception("Failed to process %s page %d", *claimed)
            try:
                self._mark_failed(*claimed, f"{type(e).__name__}: {e}")
            except Exception:  # noqa: BLE001
                logger.exception("Could not release %s page %d; requeued on the next step", *claimed)
                self._unreleased = True
        finally:
            self.current = None
        return True

    def _mark_failed(self, job_id: str, index: int, error: str) -> None:
        """Release claimed page."""
        with Session(self.db) as s:
            page = s.exec(select(Page).where(Page.job_id == job_id, Page.index == index)).first()
            job = s.get(Job, job_id)
            if page is None or job is None:
                return
            if page.rerender and page.result_path:
                page.status = "done"
                page.error = f"Re-render failed: {error}"
            else:
                page.status = "failed"
                page.error = error
            page.rerender = False
            s.add(page)
            refresh_job_status(s, job)
            s.commit()

    async def _process(self, job_id: str, index: int) -> None:
        with Session(self.db) as s:
            page = s.exec(select(Page).where(Page.job_id == job_id, Page.index == index)).first()
            job = s.get(Job, job_id)
            if page is None or job is None:
                return
            opts = job_options(job)
            options = translation_options(s, job)
            options.context = page_context(s, job_id, index, self.settings.llm_context_lines)
            rerender = page.rerender and page.regions_json is not None
            # Second pass: translations already saved
            prefilled = not rerender and page.overlay_json is not None and page.regions_json is not None
            overlay_pass = self._fast() and not rerender and page.overlay_json is None
            fixed = regions_from_json(page.regions_json) if (rerender or prefilled) and page.regions_json else None
            original_rel, image_hash = page.original_path, page.image_hash
            # A chapter made ahead stops early, so the last pages of the day go to chapters being read
            exhausted = quota_exhausted(s, self.settings) or (job.prefetch and reserve_reached(s, self.settings))

        provider, model = self.settings.resolve_model(opts.model)
        key = cache_key(image_hash, options, font=opts.font, provider=provider, model=model)
        start = time.perf_counter()
        result_rel: str | None = None
        regions: list[Region] = []
        from_cache = False
        error: str | None = None
        rate_limited = False
        busy = False
        held = False
        gave_up = False
        overlay: dict[str, Any] | None = None
        raw: bytes | None = None
        terms: list[GlossaryTerm] = []
        try:
            cached = None if rerender else self._cached(key, options.glossary)
            if cached is not None:
                result_rel, regions = cached
                from_cache = True
            elif exhausted and not rerender and not prefilled:
                # Needs the LLM: wait for reset
                held = True
            else:
                image = open_image(self.storage.read(original_rel))
                image.load()
                if overlay_pass:
                    first = await self.processor.overlay(image, options, model=opts.model)  # type: ignore[attr-defined]
                    regions, overlay, raw = first.regions, first.overlay, first.png
                    terms = first.terms
                else:
                    out = await self.processor.process(
                        image, options, font=opts.font, model=opts.model, fixed_translations=fixed
                    )
                    regions, raw = out.regions, out.png
                    terms = out.terms
            if terms:
                # Before the result is cached, so the cache knows this page's names
                self._learn(job_id, terms)
            if not from_cache and not held and overlay is None:
                assert raw is not None
                png = match_size(raw, image.size)
                if png is not raw:
                    logger.warning("Result of %s page %d resized back to %dx%d", job_id, index, *image.size)
                data, ext = encode_result(png, self.settings.result_format, self.settings.result_quality)
                if rerender:
                    with Session(self.db) as s:
                        p = s.exec(select(Page).where(Page.job_id == job_id, Page.index == index)).first()
                        n = (p.edit_count if p else 0) + 1
                    result_rel = self.storage.save_result(job_id, index, data, ext, suffix=f"-e{n}")
                else:
                    result_rel = self.storage.save_cache(key, data, ext)
                    self._store_cache(key, result_rel, regions, job_id, size=len(data))
        except RateLimitedError as e:
            busy = isinstance(e, ProviderBusyError)
            logger.warning("%s on %s page %d: deferring", "LLM busy" if busy else "Rate limited", job_id, index)
            error = str(e)
            rate_limited = True
        except Exception as e:  # noqa: BLE001
            logger.exception("Failed to process %s page %d", job_id, index)
            error = f"{type(e).__name__}: {e}"
            gave_up = llm_gave_up(e)

        seconds = round(time.perf_counter() - start, 2)
        with Session(self.db) as s:
            page = s.exec(select(Page).where(Page.job_id == job_id, Page.index == index)).first()
            job = s.get(Job, job_id)
            if page is None or job is None:  # job deleted
                self.storage.delete_job(job_id)  # drop leftovers
                return
            if held:
                page.status = "queued"
                page.retry_at = next_reset(now(), self.settings.daily_reset_hour_utc)
                s.add(page)
                refresh_job_status(s, job)
                s.commit()
                return
            used_llm = error is None and not from_cache and any(r.text.strip() for r in regions)
            # A page the LLM gave up on counts too, or retries could spend past the daily limit
            if (used_llm or gave_up) and not rerender and not prefilled:
                record_llm_page(s, self.settings)
            if error is None and overlay is not None:
                # Boxes saved; the render pass picks the page up again
                page.overlay_json = json.dumps(overlay, ensure_ascii=False)
                page.regions_json = regions_to_json(regions)
                page.status = "queued"
                page.error = None
                page.retry_at = None
                page.deferrals = 0
            elif error is None:
                page.retry_at = None
                page.deferrals = 0
                previous = page.result_path
                page.status = "done"
                page.error = None
                page.result_path = result_rel
                # Drop old render
                if previous and previous != result_rel and previous.startswith(f"jobs/{job_id}/"):
                    self.storage.delete(previous)
                page.from_cache = from_cache
                page.seconds = seconds
                if rerender:
                    page.edit_count += 1
                    page.edited = True
                    # Keep user edits
                    page.regions_json = regions_to_json(regions)
                else:
                    page.regions_json = regions_to_json(regions)
            elif rate_limited and not rerender and page.deferrals < MAX_DEFERRALS:
                # Pending, not failed
                page.deferrals += 1
                page.retry_at = now() + timedelta(minutes=defer_minutes(page.deferrals))
                page.status = "queued"
                reason = "server LLM sedang sibuk" if busy else "batas LLM tercapai (429)"
                page.error = f"Tertunda: {reason}, dicoba lagi otomatis pukul {page.retry_at:%H:%M} UTC"
            elif rerender:
                # Keep old result
                page.status = "done" if page.result_path else "failed"
                page.error = f"Re-render failed: {error}"
            else:
                page.status = "failed"
                page.error = error
            # A font change made while this page was processed asks for one more render (no LLM)
            page.rerender = not rerender and page.rerender and page.status == "done"
            s.add(page)
            refresh_job_status(s, job)
            s.commit()

    def _learn(self, job_id: str, terms: list[GlossaryTerm]) -> None:
        """Save the page's names to its series glossary; never fails the page."""
        try:
            with Session(self.db) as s:
                job = s.get(Job, job_id)
                title = s.get(Title, job.title_id) if job is not None and job.title_id is not None else None
                if title is not None:
                    learn_terms(s, title, terms)
        except Exception:  # noqa: BLE001
            logger.exception("Could not save learned terms for %s", job_id)

    def _cached(self, key: str, glossary: list[GlossaryTerm]) -> tuple[str, list[Region]] | None:
        """A cached result, if the glossary terms on that page are still the same."""
        with Session(self.db) as s:
            hit = s.get(PageCache, key)
            if hit is None or not self.storage.exists(hit.result_path):
                return None
            regions = regions_from_json(hit.regions_json)
            if (hit.terms_json or "[]") != page_terms(glossary, [r.text for r in regions]):
                return None  # a name on this page changed: translate it again
            hit.hits += 1
            hit.last_used_at = now()
            s.add(hit)
            s.commit()
            return hit.result_path, regions

    def _store_cache(self, key: str, result_rel: str, regions: list[Region], job_id: str, *, size: int = 0) -> None:
        with Session(self.db) as s:
            job = s.get(Job, job_id)
            # The glossary as it is now, names learned from this page included
            glossary = translation_options(s, job).glossary if job is not None else []
            row = s.get(PageCache, key) or PageCache(key=key, result_path=result_rel, regions_json="[]")
            row.result_path = result_rel
            row.regions_json = regions_to_json(regions)
            row.terms_json = page_terms(glossary, [r.text for r in regions])
            row.size_bytes = size
            row.created_at = now()
            row.last_used_at = row.created_at
            s.add(row)
            s.commit()
