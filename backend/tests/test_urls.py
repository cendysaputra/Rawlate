from __future__ import annotations

import json
from pathlib import Path

import pytest
from sqlalchemy import text

from app.db import get_engine
from app.services.urls import normalize_source_url


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("https://Site.test/ch/1/#top", "https://site.test/ch/1"),
        ("https://site.test/ch/1?utm_source=x&b=2&a=1&fbclid=z", "https://site.test/ch/1?a=1&b=2"),
        ("https://site.test:443/", "https://site.test/"),
        ("https://site.test/a//", "https://site.test/a"),
        ("http://site.test:8080/x", "http://site.test:8080/x"),
        ("not a url", "not a url"),
        ("ftp://site.test/a", "ftp://site.test/a"),
    ],
)
def test_normalize(raw: str, expected: str) -> None:
    # Same cases as mobile/tests/scan.test.mjs
    assert normalize_source_url(raw) == expected


def test_startup_migration_normalizes_old_rows(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path}/m.db"
    engine = get_engine(url)
    with engine.begin() as conn:
        conn.execute(text("PRAGMA user_version = 0"))
        conn.execute(
            text(
                "INSERT INTO job (id, name, source, source_url, options_json, status, total_pages, done_pages,"
                " failed_pages, created_at, updated_at) VALUES ('a', 'A', 'browser', 'https://S.test/c/1/#x', '{}',"
                " 'done', 0, 0, 0, '2026-01-01', '2026-01-01')"
            )
        )
    engine.dispose()
    engine = get_engine(url)
    with engine.connect() as conn:
        assert conn.execute(text("SELECT source_url FROM job")).scalar_one() == "https://s.test/c/1"
        assert conn.execute(text("PRAGMA user_version")).scalar_one() >= 1


URL_FIXTURE = Path(__file__).resolve().parents[2] / "shared" / "fixtures" / "urls" / "normalize.json"


@pytest.mark.parametrize("case", json.loads(URL_FIXTURE.read_text(encoding="utf-8")), ids=lambda c: c["in"])
def test_shared_url_fixture(case: dict) -> None:
    assert normalize_source_url(case["in"]) == case["out"]
