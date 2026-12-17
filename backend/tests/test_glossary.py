from __future__ import annotations

from pathlib import Path

from sqlmodel import Session

from app.db import get_engine
from app.services.glossary import find_title, get_or_create_title


def session(tmp_path: Path) -> Session:
    return Session(get_engine(f"sqlite:///{tmp_path}/g.db"))


def test_title_found_whatever_the_case(tmp_path: Path) -> None:
    with session(tmp_path) as s:
        solo = get_or_create_title(s, "Solo Leveling")
        assert get_or_create_title(s, "solo  leveling").id == solo.id
        assert find_title(s, "SOLO LEVELING") is not None
        assert find_title(s, "Tower of God") is None
        assert find_title(s, "  ") is None


def test_migration_adds_learning_columns(tmp_path: Path) -> None:
    import sqlite3

    path = tmp_path / "old.db"
    con = sqlite3.connect(path)
    con.execute(
        "CREATE TABLE glossaryentry (id INTEGER PRIMARY KEY, title_id INTEGER NOT NULL, source VARCHAR NOT NULL,"
        " target VARCHAR NOT NULL, note VARCHAR, created_at DATETIME NOT NULL)"
    )
    con.execute("INSERT INTO glossaryentry VALUES (1, 1, '先輩', 'Senpai', NULL, '2026-01-01')")
    con.execute("PRAGMA user_version = 6")
    con.commit()
    con.close()
    get_engine(f"sqlite:///{path}")
    con = sqlite3.connect(path)
    cols = {row[1] for row in con.execute("PRAGMA table_info(glossaryentry)")}
    assert {"auto", "hits", "updated_at"} <= cols
    assert con.execute("SELECT auto, hits FROM glossaryentry").fetchone() == (0, 0)
    con.close()
