"""Koneksi SQLite."""

from __future__ import annotations

from collections.abc import Callable, Iterator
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


def _add_columns(table: str, columns: dict[str, str]) -> Callable[[Connection], None]:
    def step(conn: Connection) -> None:
        have = {row[1] for row in conn.execute(text(f"PRAGMA table_info({table})"))}
        for name, kind in columns.items():
            if name not in have:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {kind}"))

    return step


def _indexes(conn: Connection) -> None:
    # Worker claim, pending count, link lookup
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_page_status ON page (status)"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_page_rerender ON page (rerender) WHERE rerender = 1"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_job_source_url ON job (source_url)"))


# Ordered, idempotent schema steps
MIGRATIONS = [
    _normalize_source_urls,
    _add_columns("job", {"stage": "VARCHAR", "fetch_error": "VARCHAR"}),
    _add_columns("page", {"retry_at": "DATETIME", "deferrals": "INTEGER NOT NULL DEFAULT 0"}),
    _indexes,
    _normalize_source_urls,  # rules v2: unicode paths, IDNA hosts, hash routes
    _add_columns("page", {"overlay_json": "VARCHAR", "spans_json": "VARCHAR"}),
    _add_columns(
        "glossaryentry",
        {"auto": "BOOLEAN NOT NULL DEFAULT 0", "hits": "INTEGER NOT NULL DEFAULT 0", "updated_at": "DATETIME"},
    ),
    _add_columns(
        "pagecache",
        {
            "terms_json": "VARCHAR",
            "size_bytes": "INTEGER NOT NULL DEFAULT 0",
            "hits": "INTEGER NOT NULL DEFAULT 0",
            "last_used_at": "DATETIME",
        },
    ),
    _add_columns("job", {"prefetch": "BOOLEAN NOT NULL DEFAULT 0", "next_url": "VARCHAR"}),
]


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
