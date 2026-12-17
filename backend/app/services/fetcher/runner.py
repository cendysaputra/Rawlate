"""Background link jobs: fetch page, download images, hand to the worker."""

from __future__ import annotations

import asyncio
import logging
import time
from collections import deque
from collections.abc import Callable
from urllib.parse import urlsplit

import httpx
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.engine import Engine
from sqlmodel import Session, col, select

from app.config import Settings
from app.models import Job
from app.services.fetcher.client import FetchError, download_images, fetch_html, make_client
from app.services.fetcher.extract import extract_image_urls, page_title, pick_static_images
from app.services.glossary import get_or_create_title
from app.services.jobs import add_pages, now, refresh_job_status, series_title_for
from app.services.storage import Storage, UploadError, collect_pages, validate_image
from app.services.webtoon import stitch_webtoon

logger = logging.getLogger(__name__)

NO_IMAGES = (
    "Tidak menemukan gambar chapter di halaman ini. Situs mungkin memuat gambar lewat JavaScript; "
    "buka chapter lewat app atau ekstensi browser."
)


class HourlyBudget:
    """Jobs whose images the server downloads, per hour (in memory).

    One unit covers a job for the hour: more pages for the same job are free.
    """

    def __init__(self, window: float = 3600.0) -> None:
        self.window = window
        self._uses: deque[float] = deque()
        self._covered: dict[str, float] = {}

    def _prune(self, now: float) -> None:
        while self._uses and now - self._uses[0] >= self.window:
            self._uses.popleft()
        for job_id, at in list(self._covered.items()):
            if now - at >= self.window:
                del self._covered[job_id]

    def take(self, limit: int, job_id: str | None = None) -> bool:
        """Use one unit (unless job_id is covered); False when the hour's budget is spent."""
        now = time.monotonic()
        self._prune(now)
        if job_id is not None and job_id in self._covered:
            return True
        if len(self._uses) >= limit:
            return False
        self._uses.append(now)
        if job_id is not None:
            self._covered[job_id] = now
        return True

    def cover(self, job_id: str) -> None:
        """Job made by a request that already used a unit."""
        self._covered[job_id] = time.monotonic()


class LinkFetcher:
    """Runs link jobs on the server event loop."""

    def __init__(
        self,
        db: Engine,
        storage: Storage,
        settings: Settings,
        wake: Callable[[], None],
        transport_factory: Callable[[], httpx.AsyncBaseTransport] | None = None,
    ) -> None:
        self.db = db
        self.storage = storage
        self.settings = settings
        self.wake = wake
        self.transport_factory = transport_factory
        self._tasks: set[asyncio.Task[None]] = set()
        self._domain_locks: dict[str, asyncio.Lock] = {}
        # Jobs using or waiting on each lock
        self._domain_users: dict[str, int] = {}
        self._slots = asyncio.Semaphore(settings.fetch_parallel_jobs)
        # POST /jobs/from-images and /jobs/{id}/pages/from-images
        self.image_budget = HourlyBudget()

    def recover(self) -> int:
        """Fail fetches cut by a restart."""
        with Session(self.db) as s:
            jobs = list(s.exec(select(Job).where(col(Job.stage).in_(("fetching", "downloading")))))
            for job in jobs:
                self._fail(s, job, "Server dimulai ulang saat mengambil link. Kirim link lagi.")
            s.commit()
        return len(jobs)

    def start(self, job_id: str, url: str, *, stitch: bool, name_from_page: bool) -> None:
        task = asyncio.get_running_loop().create_task(self.run(job_id, url, stitch=stitch, name_from_page=name_from_page))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def download_listed(self, urls: list[str], referer: str) -> tuple[list[tuple[str, bytes]], list[str]]:
        """Fetch known image URLs; shares the memory slots."""
        transport = self.transport_factory() if self.transport_factory else None
        async with self._slots, asyncio.timeout(self.settings.fetch_total_seconds):
            async with make_client(self.settings, transport) as client:
                return await download_images(
                    client,
                    urls,
                    referer=referer,
                    settings=self.settings,
                    max_total_bytes=self.settings.max_upload_mb * 1024 * 1024,
                )

    async def wait_idle(self) -> None:
        """Tests: wait for running fetches."""
        while self._tasks:
            await asyncio.gather(*list(self._tasks), return_exceptions=True)

    def _set_stage(self, job_id: str, stage: str) -> None:
        with Session(self.db) as s:
            job = s.get(Job, job_id)
            if job is not None:
                job.stage = stage
                job.updated_at = now()
                s.add(job)
                s.commit()

    @staticmethod
    def _fail(s: Session, job: Job, message: str) -> None:
        job.stage = None
        job.status = "failed"
        job.fetch_error = message
        job.error = message
        job.updated_at = now()
        s.add(job)

    async def run(self, job_id: str, url: str, *, stitch: bool, name_from_page: bool) -> None:
        host = urlsplit(url).hostname or ""
        lock = self._domain_locks.setdefault(host, asyncio.Lock())
        self._domain_users[host] = self._domain_users.get(host, 0) + 1
        try:
            async with lock, self._slots:  # one fetch per site; memory cap
                async with asyncio.timeout(self.settings.fetch_total_seconds):
                    html, files, failed = await self._download(job_id, url)
                pages, skipped = await run_in_threadpool(self._prepare, files, failed, stitch)
                del files
                title = (await run_in_threadpool(page_title, html)) if name_from_page else ""
                del html
                await run_in_threadpool(self._persist, job_id, pages, skipped, title)
            self.wake()
        except TimeoutError:
            limit = int(self.settings.fetch_total_seconds)
            self._finish_failed(job_id, f"Situs terlalu lambat (lebih dari {limit} detik).")
        except (FetchError, UploadError) as e:
            self._finish_failed(job_id, str(e))
        except Exception as e:  # noqa: BLE001
            logger.exception("Link job %s failed", job_id)
            self._finish_failed(job_id, f"Gagal mengambil link: {type(e).__name__}")
        finally:
            self._domain_users[host] -= 1
            if not self._domain_users[host]:
                del self._domain_users[host]
                self._domain_locks.pop(host, None)

    async def _download(self, job_id: str, url: str) -> tuple[str, list[tuple[str, bytes]], list[str]]:
        transport = self.transport_factory() if self.transport_factory else None
        async with make_client(self.settings, transport) as client:
            html, final_url = await fetch_html(client, url, self.settings)
            # Regex work off the event loop
            urls = await run_in_threadpool(lambda: pick_static_images(extract_image_urls(html, final_url)))
            if len(urls) < 2:
                raise FetchError(NO_IMAGES)
            urls = urls[: self.settings.max_pages_per_job]
            await run_in_threadpool(self._set_stage, job_id, "downloading")
            files, failed = await download_images(
                client,
                urls,
                referer=final_url,
                settings=self.settings,
                max_total_bytes=self.settings.max_upload_mb * 1024 * 1024,
            )
        return html, files, failed

    def _prepare(
        self, files: list[tuple[str, bytes]], failed: list[str], stitch: bool
    ) -> tuple[list[tuple[str, bytes]], int]:
        valid = _valid_only(files, self.settings.max_image_pixels)
        skipped = len(failed) + len(files) - len(valid)
        if not valid:
            raise FetchError("Gambar chapter tidak bisa diunduh (situs menolak server). Pakai app atau ekstensi.")
        pages = collect_pages(
            valid,
            max_total_bytes=self.settings.max_upload_mb * 1024 * 1024,
            max_pages=self.settings.max_pages_per_job,
            max_pixels=self.settings.max_image_pixels,
        )
        if stitch:
            pages = stitch_webtoon(pages, max_group_pixels=self.settings.max_stitch_pixels)
        return pages, skipped

    def _persist(self, job_id: str, pages: list[tuple[str, bytes]], skipped: int, title: str) -> None:
        with Session(self.db) as s:
            job = s.get(Job, job_id)
            if job is None:  # deleted meanwhile
                return
            add_pages(s, self.storage, job, pages)
            job.stage = None
            if skipped:
                job.fetch_error = f"{skipped} gambar gagal diunduh dan dilewati"
            if title:
                job.name = title[:200]
                series = series_title_for(None, title) if job.title_id is None else None
                if series:
                    job.title_id = get_or_create_title(s, series[:200]).id
            refresh_job_status(s, job)
            s.commit()

    def _finish_failed(self, job_id: str, message: str) -> None:
        with Session(self.db) as s:
            job = s.get(Job, job_id)
            if job is not None:
                self._fail(s, job, message)
                s.commit()


def _valid_only(files: list[tuple[str, bytes]], max_pixels: int) -> list[tuple[str, bytes]]:
    out = []
    for name, data in files:
        try:
            validate_image(data, name, max_pixels=max_pixels)
        except UploadError:
            continue
        out.append((name, data))
    return out
