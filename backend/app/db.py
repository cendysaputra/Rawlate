"""Koneksi SQLite."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine
from sqlmodel import Session, SQLModel, create_engine

from app.config import get_settings

_engine: Engine | None = None


def get_engine(database_url: str | None = None) -> Engine:
    """Shared database engine."""
    global _engine
    if database_url is not None:
        return _make_engine(database_url)
    if _engine is None:
        _engine = _make_engine(get_settings().database_url)
    return _engine


def _make_engine(url: str) -> Engine:
    if url.startswith("sqlite:///"):
        Path(url.removeprefix("sqlite:///")).parent.mkdir(parents=True, exist_ok=True)
    import app.models  # noqa: F401  register tables

    engine = create_engine(url, connect_args={"check_same_thread": False})
    SQLModel.metadata.create_all(engine)
    if engine.dialect.name == "sqlite":
        migrate(engine)
    return engine


def _normalize_source_urls(conn: Connection) -> None:
    from app.services.urls import normalize_source_url

    rows = conn.execute(text("SELECT id, source_url FROM job WHERE source_url IS NOT NULL")).all()
    for job_id, url in rows:
        fixed = normalize_source_url(url)
        if fixed != url:
            conn.execute(text("UPDATE job SET source_url = :u WHERE id = :id"), {"u": fixed, "id": job_id})


# Ordered schema steps
MIGRATIONS = [_normalize_source_urls]


def migrate(engine: Engine) -> None:
    """Run pending migrations."""
    with engine.begin() as conn:
        version = conn.execute(text("PRAGMA user_version")).scalar_one()
        for step in range(version, len(MIGRATIONS)):
            MIGRATIONS[step](conn)
        if version < len(MIGRATIONS):
            conn.execute(text(f"PRAGMA user_version = {len(MIGRATIONS)}"))


def get_session(engine: Engine | None = None) -> Iterator[Session]:
    with Session(engine or get_engine()) as session:
        yield session
