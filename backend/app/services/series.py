"""Series names from page and chapter titles.

Port of seriesFromTitle / seriesKey in mobile/src/lib/library.ts. Both sides
are checked against shared/fixtures/series/titles.json, so keep the rules the
same when one of them changes.
"""

from __future__ import annotations

import re
import unicodedata

# JS \b without the u flag only knows ASCII word characters
_BEFORE = r"(?<![A-Za-z0-9_])"
_AFTER = r"(?![A-Za-z0-9_])"
_NUM = r"\d+(?:[.,]\d+)?"
# "Chapter 12", "Ch. 12.5", "Ep 5", "Bab 3", "#12", "Vol. 2 Ch. 3"
_MARKER = re.compile(
    rf"(?:(?:{_BEFORE}vol(?:ume)?\.?\s*{_NUM}\s*)?{_BEFORE}"
    rf"(?:chapter|chap|ch|episode|eps|ep|bab|chương|capitulo|capítulo|chapitre|kapitel)\.?\s*#?\s*{_NUM}"
    rf"|#\s*{_NUM}{_AFTER}|第\s*{_NUM}\s*[話话章回]|제\s*{_NUM}\s*화|{_NUM}\s*화)",
    re.IGNORECASE,
)
# Separators between title parts and site names
_SEPARATOR = re.compile(r"\s+[-–—|:•·»]+\s+|\s*\|\s*")
_PREFIX = re.compile(r"^(?:read|baca|komik|manga|manhwa|manhua|webtoon)\s+(?:online\s+)?", re.IGNORECASE)
_SUFFIX = re.compile(
    rf"\s+(?:bahasa\s+indonesia|sub(?:title)?\s+indo(?:nesia)?|indo|english|eng|raw|online|free|terbaru|full|update){_AFTER}.*$",
    re.IGNORECASE | re.DOTALL,
)
_TRAIL = re.compile(r"[\s\-–—|:,.#(\[]+$")
_LEAD = re.compile(r"^[\s\-–—|:,.#)\]]+")


def _collapse(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _tidy(text: str) -> str:
    t = _collapse(text)
    for _ in range(3):
        nxt = _LEAD.sub("", _TRAIL.sub("", _SUFFIX.sub("", _PREFIX.sub("", t)))).strip()
        if nxt == t:
            break
        t = nxt
    return t


def has_chapter_marker(text: str) -> bool:
    """True when the text names a chapter or episode."""
    return _MARKER.search(text) is not None


def series_from_title(raw: str | None) -> str | None:
    """Series name, e.g. "Read Solo Leveling Chapter 12 | Site" -> "Solo Leveling".

    None when the title names no chapter.
    """
    text = _collapse(raw or "")
    if not text or not has_chapter_marker(text):
        return None
    parts = [p.strip() for p in _SEPARATOR.split(text) if p.strip()]
    at = next((i for i, p in enumerate(parts) if has_chapter_marker(p)), -1)
    if at < 0:
        return None
    part = parts[at]
    match = _MARKER.search(part)
    assert match is not None
    before = _tidy(part[: match.start()])
    if before:
        return before
    # Marker alone: the series sits next to it
    for i in (at - 1, at + 1):
        if 0 <= i < len(parts):
            near = _tidy(_MARKER.sub("", parts[i], count=1))
            if near:
                return near
    after = _tidy(_MARKER.sub("", part, count=1))
    return after or None


def series_key(name: str) -> str:
    """Stable key, so "Solo Leveling" and "solo leveling" are one series."""
    t = unicodedata.normalize("NFKC", name).lower()
    t = re.sub(r"[’'`\"“”]", "", t)
    return re.sub(r"[\W_]+", " ", t).strip()
