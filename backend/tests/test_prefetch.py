from __future__ import annotations

from pathlib import Path

from app.db import get_engine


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
