"""Gabung ulang webtoon yang dipotong-potong situs (Fase 5).

Banyak situs memecah satu chapter webtoon jadi puluhan potongan pendek, dan balon teks sering
terbelah di batas potongan. Potongan berurutan dengan lebar sama disambung jadi satu strip,
lalu strip dipotong ulang di baris yang "kosong" (warna seragam, biasanya celah antar panel)
supaya balon tetap utuh dan tiap halaman tidak terlalu tinggi untuk detektor.
"""

from __future__ import annotations

import io

import numpy as np
from PIL import Image

from app.services.storage import PageFile

TARGET_HEIGHT = 4000
# Cari baris potong antara 60% dan 100% target; kalau tidak ada baris kosong, potong paksa di target.
SEARCH_FROM = 0.6
# Simpangan baku kecerahan per baris di bawah ini dianggap baris kosong.
BLANK_STD = 3.0
WIDTH_TOLERANCE = 2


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
    """Posisi baris potong (eksklusif) untuk strip `gray` (H x W). Selalu diakhiri tinggi strip."""
    height = gray.shape[0]
    row_std = gray.std(axis=1)
    cuts: list[int] = []
    pos = 0
    while height - pos > target * 1.25:
        lo, hi = pos + int(target * SEARCH_FROM), pos + target
        blank = np.flatnonzero(row_std[lo:hi] < BLANK_STD)
        if blank.size:
            # Ambil baris kosong paling bawah, lalu geser ke tengah deretan baris kosong itu.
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
    """Sambung potongan berlebar sama, potong ulang di celah panel. Halaman lain tidak diubah."""
    if len(pages) < 2:
        return pages
    widths: list[int] = []
    for p in pages:
        with Image.open(io.BytesIO(p.data)) as img:
            widths.append(img.width)

    out: list[PageFile] = []
    strip_no = 0
    for group in _group_by_width(pages, widths):
        if len(group) == 1:
            out.append(pages[group[0]])
            continue
        width = widths[group[0]]
        arrays = [_load(pages[i]) for i in group]
        strip = np.concatenate([a[:, :width] if a.shape[1] >= width else _pad(a, width) for a in arrays], axis=0)
        gray = strip.mean(axis=2)
        start = 0
        for cut in find_cuts(gray, target_height):
            strip_no += 1
            buf = io.BytesIO()
            Image.fromarray(strip[start:cut]).save(buf, format="PNG", optimize=False, compress_level=3)
            out.append(PageFile(name=f"strip-{strip_no:03d}.png", data=buf.getvalue(), ext=".png"))
            start = cut
    return out


def _pad(arr: np.ndarray, width: int) -> np.ndarray:
    """Lebarkan potongan yang 1-2 px lebih sempit dengan warna piksel tepi kanan."""
    missing = width - arr.shape[1]
    edge = np.repeat(arr[:, -1:, :], missing, axis=1)
    return np.concatenate([arr, edge], axis=1)
