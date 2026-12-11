"""Background link jobs: fetch page, download images, hand to the worker."""

from __future__ import annotations

import asyncio
import logging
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
from app.services.jobs import add_pages, now, refresh_job_status
from app.services.storage import Storage, UploadError, collect_pages, validate_image
from app.services.webtoon import stitch_webtoon

logger = logging.getLogger(__name__)

NO_IMAGES = (
    "Tidak menemukan gambar chapter di halaman ini. Situs mungkin memuat gambar lewat JavaScript; "
    "buka chapter lewat app atau ekstensi browser."
)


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
        try:
            async with lock:  # one fetch per site
                transport = self.transport_factory() if self.transport_factory else None
                async with make_client(self.settings, transport) as client:
                    html, final_url = await fetch_html(client, url, self.settings)
                    urls = pick_static_images(extract_image_urls(html, final_url))
                    if len(urls) < 2:
                        raise FetchError(NO_IMAGES)
                    if len(urls) > self.settings.max_pages_per_job:
                        urls = urls[: self.settings.max_pages_per_job]
                    self._set_stage(job_id, "downloading")
                    files, failed = await download_images(
                        client,
                        urls,
                        referer=final_url,
                        settings=self.settings,
                        max_total_bytes=self.settings.max_upload_mb * 1024 * 1024,
                    )
            valid = await run_in_threadpool(_valid_only, files)
            skipped = len(failed) + len(files) - len(valid)
            files = valid
            if not files:
                raise FetchError("Gambar chapter tidak bisa diunduh (situs menolak server). Pakai app atau ekstensi.")
            pages = await run_in_threadpool(
                collect_pages,
                files,
                max_total_bytes=self.settings.max_upload_mb * 1024 * 1024,
                max_pages=self.settings.max_pages_per_job,
            )
            if stitch:
                pages = await run_in_threadpool(stitch_webtoon, pages)
            with Session(self.db) as s:
                job = s.get(Job, job_id)
                if job is None:  # deleted meanwhile
                    return
                add_pages(s, self.storage, job, pages)
                job.stage = None
                if skipped:
                    job.fetch_error = f"{skipped} gambar gagal diunduh dan dilewati"
                if name_from_page:
                    job.name = page_title(html) or job.name
                refresh_job_status(s, job)
                s.commit()
            self.wake()
        except (FetchError, UploadError) as e:
            self._finish_failed(job_id, str(e))
        except Exception as e:  # noqa: BLE001
            logger.exception("Link job %s failed", job_id)
            self._finish_failed(job_id, f"Gagal mengambil link: {type(e).__name__}")

    def _finish_failed(self, job_id: str, message: str) -> None:
        with Session(self.db) as s:
            job = s.get(Job, job_id)
            if job is not None:
                self._fail(s, job, message)
                s.commit()


def _valid_only(files: list[tuple[str, bytes]]) -> list[tuple[str, bytes]]:
    out = []
    for name, data in files:
        try:
            validate_image(data, name)
        except UploadError:
            continue
        out.append((name, data))
    return out
