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
