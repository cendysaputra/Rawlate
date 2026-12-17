from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.services.series import has_chapter_marker, series_from_title, series_key

FIXTURE = Path(__file__).resolve().parents[2] / "shared" / "fixtures" / "series" / "titles.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=[c["in"] or "<empty>" for c in CASES])
def test_series_from_title_matches_app(case: dict) -> None:
    assert series_from_title(case["in"]) == case["out"]


def test_none_input() -> None:
    assert series_from_title(None) is None


def test_chapter_marker() -> None:
    assert has_chapter_marker("Solo Leveling Ch. 3")
    assert has_chapter_marker("나 혼자만 레벨업 제12화")
    assert not has_chapter_marker("Chapters of my life")
    assert not has_chapter_marker("Asura Scans")


def test_series_key_ignores_case_quotes_and_marks() -> None:
    assert series_key("Solo Leveling") == series_key("  solo   LEVELING ")
    assert series_key("Frieren: Beyond Journey's End") == "frieren beyond journeys end"
    assert series_key("Ｓｏｌｏ_Leveling") == "solo leveling"
