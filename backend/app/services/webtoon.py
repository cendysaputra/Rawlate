"""Restitch sliced webtoons."""

from __future__ import annotations

import io

import numpy as np
from PIL import Image

from app.services.storage import PageFile

TARGET_HEIGHT = 4000
# Cut window
SEARCH_FROM = 0.6
# Blank row threshold
BLANK_STD = 3.0
WIDTH_TOLERANCE = 2
# Already lossy sources
LOSSY_EXTS = {".jpg", ".jpeg", ".webp"}


def _load(page: PageFile) -> np.ndarray:
    with Image.open(io.BytesIO(page.data)) as img:
        return np.asarray(img.convert("RGB"))


def _group_by_width(pages: list[PageFile], widths: list[int]) -> list[list[int]]:
    groups: list[list[int]] = []
    for i, w in enumerate(widths):
        if groups and abs(widths[groups[-1][-1]] - w) <= WIDTH_TOLERANCE:
            groups[-1].append(i)
        else:
            groups.append([i])
    return groups


def find_cuts(gray: np.ndarray, target: int = TARGET_HEIGHT) -> list[int]:
    """Find cut rows."""
    height = gray.shape[0]
    row_std = gray.std(axis=1)
    cuts: list[int] = []
    pos = 0
    while height - pos > target * 1.25:
        lo, hi = pos + int(target * SEARCH_FROM), pos + target
        blank = np.flatnonzero(row_std[lo:hi] < BLANK_STD)
        if blank.size:
            # Center in gap
            end = lo + int(blank[-1])
            start = end
            while start - 1 >= lo and row_std[start - 1] < BLANK_STD:
                start -= 1
            cut = (start + end + 1) // 2
        else:
            cut = hi
        cuts.append(cut)
        pos = cut
    cuts.append(height)
    return cuts


def stitch_webtoon(pages: list[PageFile], *, target_height: int = TARGET_HEIGHT) -> list[PageFile]:
    """Restitch strips."""
    if len(pages) < 2:
        return pages
    widths: list[int] = []
    heights: list[int] = []
    for p in pages:
        with Image.open(io.BytesIO(p.data)) as img:
            widths.append(img.width)
            heights.append(img.height)

    out: list[PageFile] = []
    strip_no = 0
    for group in _group_by_width(pages, widths):
        if len(group) == 1:
            i = group[0]
            out.append(PageFile(name=pages[i].name, data=pages[i].data, ext=pages[i].ext, spans=[(i, 0, 0, heights[i])]))
            continue
        width = widths[group[0]]
        arrays = [_load(pages[i]) for i in group]
        offsets = np.concatenate([[0], np.cumsum([a.shape[0] for a in arrays])])
        strip = np.concatenate([a[:, :width] if a.shape[1] >= width else _pad(a, width) for a in arrays], axis=0)
        gray = strip.mean(axis=2)
        lossy = all(pages[i].ext in LOSSY_EXTS for i in group)
        start = 0
        for cut in find_cuts(gray, target_height):
            strip_no += 1
            buf = io.BytesIO()
            piece = Image.fromarray(strip[start:cut])
            if lossy:
                piece.save(buf, format="JPEG", quality=92)
            else:
                piece.save(buf, format="PNG", optimize=False, compress_level=3)
            ext = ".jpg" if lossy else ".png"
            spans = _spans(group, offsets, start, cut)
            out.append(PageFile(name=f"strip-{strip_no:03d}{ext}", data=buf.getvalue(), ext=ext, spans=spans))
            start = cut
    return out


def _spans(group: list[int], offsets: np.ndarray, start: int, cut: int) -> list[tuple[int, int, int, int]]:
    """Source images covered by one strip."""
    spans: list[tuple[int, int, int, int]] = []
    for j, source in enumerate(group):
        top, bottom = max(start, int(offsets[j])), min(cut, int(offsets[j + 1]))
        if bottom > top:
            spans.append((source, top - int(offsets[j]), top - start, bottom - top))
    return spans


def _pad(arr: np.ndarray, width: int) -> np.ndarray:
    """Pad narrow slices."""
    missing = width - arr.shape[1]
    edge = np.repeat(arr[:, -1:, :], missing, axis=1)
    return np.concatenate([arr, edge], axis=1)
