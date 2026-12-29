from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi.testclient import TestClient
from sqlmodel import Session

from app.db import get_engine
from app.models import Job
from tests.test_api import KEY, OverlayProcessor, fast_env, png_bytes, upload  # noqa: F401


def test_migration_adds_prefetch_columns(tmp_path: Path) -> None:
    import sqlite3

    path = tmp_path / "old.db"
    get_engine(f"sqlite:///{path}")  # current schema
    con = sqlite3.connect(path)
    con.execute("ALTER TABLE job DROP COLUMN prefetch")
    con.execute("ALTER TABLE job DROP COLUMN next_url")
    con.execute("PRAGMA user_version = 8")
    con.commit()
    con.close()
    get_engine(f"sqlite:///{path}")
    con = sqlite3.connect(path)
    cols = {row[1] for row in con.execute("PRAGMA table_info(job)")}
    assert {"prefetch", "next_url"} <= cols
    con.close()


# --- worker order ---


def make_ahead(client: TestClient, job_id: str) -> None:
    """Flag a job as made ahead, as /jobs/from-images does with prefetch."""
    with Session(client.app_state.db) as s:  # type: ignore[attr-defined]
        job = s.get(Job, job_id)
        assert job is not None
        job.prefetch = True
        s.add(job)
        s.commit()


def test_chapter_being_read_goes_first(fast_env: tuple[TestClient, OverlayProcessor]) -> None:  # noqa: F811
    client, _ = fast_env
    worker = client.app_state.worker  # type: ignore[attr-defined]
    ahead = upload(client, [("a1.png", png_bytes("red", (40, 40))), ("a2.png", png_bytes("blue", (40, 40)))])
    make_ahead(client, ahead["id"])
    reading = upload(client, [("r1.png", png_bytes("green", (40, 40))), ("r2.png", png_bytes("white", (40, 40)))])
    order: list[str] = []
    while True:
        claimed = worker._claim_next()
        if claimed is None:
            break
        order.append("read" if claimed[0] == reading["id"] else "ahead")
        asyncio.run(worker._process(*claimed))
    # Both passes of the chapter being read (4 steps) before any page made ahead
    assert order == ["read"] * 4 + ["ahead"] * 4


def test_chapter_made_ahead_waits_near_the_daily_limit(tmp_path: Path) -> None:
    from app.config import Settings
    from app.main import create_app
    from tests.test_api import FakeProcessor, drain

    settings = Settings(
        _env_file=None,
        api_key="rahasia",
        storage_dir=tmp_path,
        database_url=f"sqlite:///{tmp_path}/t.db",
        daily_page_limit=3,
        prefetch_quota_reserve=2,
    )
    proc = FakeProcessor()
    app = create_app(settings, processor=proc, db=get_engine(settings.database_url), start_worker=False)
    with TestClient(app) as client:
        client.app_state = app.state  # type: ignore[attr-defined]
        reading = upload(client, [("1.png", png_bytes("white"))])
        drain(client)
        ahead = upload(client, [("2.png", png_bytes("black"))])
        make_ahead(client, ahead["id"])
        drain(client)
        # 2 pages left = the reserve: the chapter made ahead waits
        page = client.get(f"/jobs/{ahead['id']}", headers=KEY).json()["pages"][0]
        assert page["status"] == "queued" and len(proc.calls) == 1
        # A chapter being read still gets them
        upload(client, [("3.png", png_bytes("red"))])
        drain(client)
        assert len(proc.calls) == 2
        assert client.get(f"/jobs/{reading['id']}", headers=KEY).json()["status"] == "done"
        # Opening the chapter made ahead lets it use what is left
        opened = client.post(f"/jobs/{ahead['id']}/open", headers=KEY, json={"next_url": "https://s.test/ch-3/"}).json()
        assert opened["prefetch"] is False and opened["next_url"] == "https://s.test/ch-3"
        drain(client)
        assert client.get(f"/jobs/{ahead['id']}", headers=KEY).json()["status"] == "done" and len(proc.calls) == 3


def test_open_unknown_job_and_bad_link(fast_env: tuple[TestClient, OverlayProcessor]) -> None:  # noqa: F811
    client, _ = fast_env
    assert client.post("/jobs/nope/open", headers=KEY, json={}).status_code == 404
    job = upload(client, [("1.png", png_bytes("red", (40, 40)))])
    assert client.post(f"/jobs/{job['id']}/open", headers=KEY, json={"next_url": "ftp://x"}).status_code == 422
    plain = client.post(f"/jobs/{job['id']}/open", headers=KEY, json={}).json()
    assert plain["prefetch"] is False and plain["next_url"] is None


def test_unopened_chapters_made_ahead_are_cleaned_up(fast_env: tuple[TestClient, OverlayProcessor]) -> None:  # noqa: F811
    from datetime import timedelta

    from app.services.jobs import now

    client, _ = fast_env
    worker = client.app_state.worker  # type: ignore[attr-defined]
    old = upload(client, [("1.png", png_bytes("red", (40, 40)))])
    fresh = upload(client, [("2.png", png_bytes("blue", (40, 40)))])
    read = upload(client, [("3.png", png_bytes("green", (40, 40)))])
    for job in (old, fresh):
        make_ahead(client, job["id"])
    with Session(client.app_state.db) as s:  # type: ignore[attr-defined]
        for jid in (old["id"], read["id"]):
            row = s.get(Job, jid)
            assert row is not None
            row.updated_at = now() - timedelta(days=8)
            s.add(row)
        s.commit()
    assert worker.purge_unopened() == 1
    assert client.get(f"/jobs/{old['id']}", headers=KEY).status_code == 404
    assert client.get(f"/jobs/{fresh['id']}", headers=KEY).status_code == 200
    assert client.get(f"/jobs/{read['id']}", headers=KEY).status_code == 200  # opened chapters are never touched
    client.app_state.settings.prefetch_keep_days = 0  # type: ignore[attr-defined]
    assert worker.purge_unopened() == 0


def test_health_reports_chapters_made_ahead(fast_env: tuple[TestClient, OverlayProcessor]) -> None:  # noqa: F811
    client, _ = fast_env
    job = upload(client, [("1.png", png_bytes("red", (40, 40)))])
    make_ahead(client, job["id"])
    info = client.get("/health", headers=KEY).json()["prefetch"]
    assert info == {"enabled": True, "queued": 1, "max_queued": 2}
    assert "prefetch" not in client.get("/health").json()


def test_upload_can_be_a_chapter_made_ahead(fast_env: tuple[TestClient, OverlayProcessor]) -> None:  # noqa: F811
    client, _ = fast_env
    ahead = upload(client, [("1.png", png_bytes("red", (40, 40)))], prefetch="true")
    plain = upload(client, [("1.png", png_bytes("blue", (40, 40)))])
    assert ahead["prefetch"] is True
    assert plain["prefetch"] is False


def test_upload_made_ahead_is_refused_when_turned_off(tmp_path: Path) -> None:
    from app.config import Settings
    from app.main import create_app
    from tests.test_api import FakeProcessor

    settings = Settings(
        _env_file=None,
        api_key="rahasia",
        storage_dir=tmp_path,
        database_url=f"sqlite:///{tmp_path}/t.db",
        prefetch_enabled=False,
    )
    app = create_app(settings, processor=FakeProcessor(), db=get_engine(settings.database_url), start_worker=False)
    with TestClient(app) as client:
        r = client.post(
            "/jobs", headers=KEY, files=[("files", ("1.png", png_bytes("red")))], data={"prefetch": "true"}
        )
        assert r.status_code == 403
        assert client.post("/jobs", headers=KEY, files=[("files", ("1.png", png_bytes("red")))]).status_code == 201
