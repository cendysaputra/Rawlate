"""Koneksi SQLite."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

from sqlalchemy.engine import Engine
from sqlmodel import Session, SQLModel, create_engine

from app.config import get_settings

_engine: Engine | None = None


def get_engine(database_url: str | None = None) -> Engine:
    """Engine global; `database_url` hanya dipakai saat pertama dibuat (atau untuk tes)."""
    global _engine
    if database_url is not None:
        return _make_engine(database_url)
    if _engine is None:
        _engine = _make_engine(get_settings().database_url)
    return _engine


def _make_engine(url: str) -> Engine:
    if url.startswith("sqlite:///"):
        Path(url.removeprefix("sqlite:///")).parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine(url, connect_args={"check_same_thread": False})
    SQLModel.metadata.create_all(engine)
    return engine


def get_session(engine: Engine | None = None) -> Iterator[Session]:
    with Session(engine or get_engine()) as session:
        yield session
