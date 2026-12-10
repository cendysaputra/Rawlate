"""Tes typesetter: balon terdeteksi, sisa glyph dibersihkan, teks muat tanpa memenggal kata."""

from __future__ import annotations

import cv2
import numpy as np

from app.pipeline.typeset import DEFAULT_FONT, find_bubble, fit_text, typeset


class FakeRegion:
    def __init__(self, box: tuple[int, int, int, int], translation: str, font_size: float = 30.0) -> None:
        self.xyxy = np.array(box)
        self.translation = translation
        self.font_size = font_size

    def get_font_colors(self) -> tuple[np.ndarray, np.ndarray]:
        return np.array([0, 0, 0]), np.array([255, 255, 255])


def make_page() -> np.ndarray:
    page = np.full((600, 500, 3), 200, dtype=np.uint8)  # latar abu-abu (bukan balon)
    cv2.ellipse(page, (250, 300), (80, 180), 0, 0, 360, (255, 255, 255), -1)
    cv2.ellipse(page, (250, 300), (80, 180), 0, 0, 360, (0, 0, 0), 3)
    return page


def test_find_bubble_returns_ellipse_mask() -> None:
    page = make_page()
    bubble = find_bubble(page, (235, 180, 265, 420))
    assert bubble is not None
    _, xs = np.nonzero(bubble.mask)
    assert 165 <= xs.min() <= 180 and 320 <= xs.max() <= 335
    assert bubble.color == (255, 255, 255)


def test_find_bubble_rejects_open_background() -> None:
    page = np.full((600, 500, 3), 255, dtype=np.uint8)
    assert find_bubble(page, (100, 100, 140, 300)) is None


def test_fit_text_never_breaks_words() -> None:
    area = np.zeros((400, 200), dtype=bool)
    cv2.ellipse(area.view(np.uint8), (100, 200), (90, 190), 0, 0, 360, 1, -1)
    layout = fit_text("Hari ini nggak ke sekolah?", area, str(DEFAULT_FONT), 60, 10)
    assert " ".join(layout.lines) == "Hari ini nggak ke sekolah?"
    assert all("-" not in line for line in layout.lines)
    assert layout.size > 10


def test_typeset_cleans_leftover_and_draws_inside_bubble() -> None:
    page = make_page()
    page[150:156, 240:260] = 120  # sisa glyph yang lolos inpainting
    out = typeset(page, [FakeRegion((235, 180, 265, 420), "Selamat pagi!")])
    assert (out[150:156, 240:260] == 255).all()
    dark = np.nonzero(out[130:470, 180:320].max(axis=2) < 100)
    assert len(dark[0]) > 50  # teks tergambar di dalam balon
    assert (out[:, :150] == 200).all()  # di luar balon tidak berubah
