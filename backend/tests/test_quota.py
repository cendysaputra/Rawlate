from __future__ import annotations

from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlmodel import Session, select

from app.config import Settings
from app.db import get_engine
from app.main import create_app
from app.models import Page
from app.pipeline.errors import ProviderBusyError, RateLimitedError
from app.pipeline.processor import ProcessedPage, Region
from app.pipeline.schemas import TranslationOptions
from app.services.quota import next_reset, quota_day
from app.services.worker import defer_minutes
from tests.test_api import KEY, FakeProcessor, drain, upload
from tests.test_storage import png_bytes


def make_env(tmp_path: Path, proc: FakeProcessor, **extra: object) -> TestClient:
    settings = Settings(
        _env_file=None, api_key="rahasia", storage_dir=tmp_path, database_url=f"sqlite:///{tmp_path}/t.db", **extra
    )
    app = create_app(settings, processor=proc, db=get_engine(settings.database_url), start_worker=False)
    client = TestClient(app)
    client.app_state = app.state  # type: ignore[attr-defined]
    return client


@pytest.fixture
def limited(tmp_path: Path) -> Iterator[TestClient]:
    with make_env(tmp_path, FakeProcessor(), daily_page_limit=2) as client:
        yield client


def pages(n: int) -> list[tuple[str, bytes]]:
    return [(f"{i}.png", png_bytes(color=(i * 30, 10, 10))) for i in range(1, n + 1)]


def test_quota_day_and_reset() -> None:
    at = datetime(2026, 12, 11, 7, 30, tzinfo=timezone.utc)
    assert quota_day(at, 8) == "2026-12-10"
    assert next_reset(at, 8) == datetime(2026, 12, 11, 8, 0, tzinfo=timezone.utc)
    assert quota_day(datetime(2026, 12, 11, 8, 0, tzinfo=timezone.utc), 8) == "2026-12-11"
    assert [defer_minutes(n) for n in (1, 2, 3, 7, 30)] == [1, 2, 4, 60, 60]


def test_daily_limit_holds_jobs(limited: TestClient) -> None:
    client = limited
    job = upload(client, pages(3))
    drain(client)
    data = client.get(f"/jobs/{job['id']}", headers=KEY).json()
    assert data["done_pages"] == 2 and data["status"] == "processing"
    assert data["quota_wait_until"]  # held, not failed
    assert [p["status"] for p in data["pages"]] == ["done", "done", "queued"]
    health = client.get("/health", headers=KEY).json()
    assert health["quota"]["used_today"] == 2 and health["quota"]["exhausted"] is True
    assert client.get("/library", headers=KEY).json()["items"][0]["quota_wait_until"]
    # Edits still render (no LLM)
    client.put(f"/jobs/{job['id']}/pages/1/text", headers=KEY, json={"regions": [{"id": 0, "translation": "Hai"}]})
    drain(client)
    assert client.get(f"/jobs/{job['id']}/pages/1/text", headers=KEY).json()["rerender_pending"] is False


def test_cache_hits_do_not_count(limited: TestClient) -> None:
    client = limited
    same = [("1.png", png_bytes())]
    upload(client, same)
    upload(client, same)
    drain(client)
    assert client.get("/health", headers=KEY).json()["quota"]["used_today"] == 1


def test_cache_hits_served_when_quota_is_used_up(limited: TestClient) -> None:
    client = limited
    first = pages(2)
    upload(client, first)
    drain(client)  # quota now used up
    again = upload(client, first + [("9.png", png_bytes(color=(1, 99, 1)))])
    drain(client)
    data = client.get(f"/jobs/{again['id']}", headers=KEY).json()
    # Cached pages done, new page waits
    assert [p["status"] for p in data["pages"]] == ["done", "done", "queued"]
    assert data["quota_wait_until"]


class TextlessProcessor(FakeProcessor):
    async def process(self, image: Image.Image, options: TranslationOptions, **kw: object) -> ProcessedPage:
        out = await super().process(image, options, **kw)  # type: ignore[arg-type]
        return ProcessedPage(png=out.png, regions=[Region("", "")])


def test_textless_pages_do_not_count(tmp_path: Path) -> None:
    with make_env(tmp_path, TextlessProcessor(), daily_page_limit=1) as client:
        upload(client, pages(3))
        drain(client)
        health = client.get("/health", headers=KEY).json()
        assert health["quota"]["used_today"] == 0
        assert health["queue"]["pending_pages"] == 0


class RateLimitedProcessor(FakeProcessor):
    def __init__(self) -> None:
        super().__init__()
        self.limited = True
        self.attempts = 0

    async def process(self, image: Image.Image, options: TranslationOptions, **kw: object) -> ProcessedPage:
        self.attempts += 1
        if self.limited:
            raise RateLimitedError("LLM rate limit (429): quota")
        return await super().process(image, options, **kw)  # type: ignore[arg-type]


def test_rate_limited_page_is_deferred_then_retried(tmp_path: Path) -> None:
    proc = RateLimitedProcessor()
    with make_env(tmp_path, proc) as client:
        job = upload(client, pages(1))
        drain(client)
        data = client.get(f"/jobs/{job['id']}", headers=KEY).json()
        page = data["pages"][0]
        assert page["status"] == "queued" and page["error"].startswith("Tertunda")
        assert data["status"] != "failed"
        # Not retried before retry_at
        drain(client)
        assert proc.attempts == 1
        # Time passes
        db = client.app_state.db  # type: ignore[attr-defined]
        with Session(db) as s:
            p = s.exec(select(Page)).one()
            p.retry_at = datetime(2000, 1, 1, tzinfo=timezone.utc)
            s.add(p)
            s.commit()
        proc.limited = False
        drain(client)
        data = client.get(f"/jobs/{job['id']}", headers=KEY).json()
        assert data["status"] == "done" and data["pages"][0]["error"] is None


class BusyProcessor(FakeProcessor):
    async def process(self, image: Image.Image, options: TranslationOptions, **kw: object) -> ProcessedPage:
        raise ProviderBusyError("LLM server busy (503): high demand")


def test_busy_llm_page_is_deferred_not_failed(tmp_path: Path) -> None:
    with make_env(tmp_path, BusyProcessor()) as client:
        job = upload(client, pages(1))
        drain(client)
        data = client.get(f"/jobs/{job['id']}", headers=KEY).json()
        page = data["pages"][0]
        assert page["status"] == "queued" and page["error"].startswith("Tertunda: server LLM sedang sibuk")
        assert data["status"] != "failed"


def test_health_reports_storage(tmp_path: Path) -> None:
    with make_env(tmp_path, FakeProcessor(), engine_model_dir=str(tmp_path / "models")) as client:
        (tmp_path / "models").mkdir()
        (tmp_path / "models" / "m.bin").write_bytes(b"x" * (2 * 1024 * 1024))
        st = client.get("/health", headers=KEY).json()["storage"]
        assert st["free_mb"] > 0 and st["models_mb"] == 2 and st["models_on_volume"] is True
        assert "storage" not in client.get("/health").json()


def test_retry_resets_deferrals(tmp_path: Path) -> None:
    proc = RateLimitedProcessor()
    with make_env(tmp_path, proc) as client:
        job = upload(client, pages(1))
        db = client.app_state.db  # type: ignore[attr-defined]
        with Session(db) as s:
            p = s.exec(select(Page)).one()
            p.status, p.deferrals, p.error = "failed", 24, "x"
            s.add(p)
            s.commit()
        assert client.post(f"/jobs/{job['id']}/pages/1/retry", headers=KEY).status_code == 202
        drain(client)
        page = client.get(f"/jobs/{job['id']}", headers=KEY).json()["pages"][0]
        assert page["status"] == "queued" and page["error"].startswith("Tertunda")


class GivesUpProcessor(FakeProcessor):
    """The LLM answers, but never with a usable translation."""

    async def process(self, image: Image.Image, options: TranslationOptions, **kwargs: object) -> ProcessedPage:
        from app.pipeline.llm_translator import TranslationError

        raise TranslationError("output stayed invalid")


def test_pages_the_llm_gave_up_on_count(tmp_path: Path) -> None:
    with make_env(tmp_path, GivesUpProcessor(), daily_page_limit=2, fast_overlay=False) as client:
        job = upload(client, pages(1))
        drain(client)
        assert client.get(f"/jobs/{job['id']}", headers=KEY).json()["pages"][0]["status"] == "failed"
        assert client.get("/health", headers=KEY).json()["quota"]["used_today"] == 1
        # A retry is paid for again, so it cannot spend past the limit unnoticed
        assert client.post(f"/jobs/{job['id']}/pages/1/retry", headers=KEY).status_code == 202
        drain(client)
        assert client.get("/health", headers=KEY).json()["quota"]["exhausted"] is True
