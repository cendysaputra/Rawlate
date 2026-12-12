"""Typesetter tests."""

from __future__ import annotations

import cv2
import numpy as np

from app.pipeline.typeset import DEFAULT_FONT, find_bubble, fit_text, typeset


class FakeRegion:
    def __init__(
        self,
        box: tuple[int, int, int, int],
        translation: str,
        font_size: float = 30.0,
        fg: tuple[int, int, int] = (0, 0, 0),
    ) -> None:
        self.xyxy = np.array(box)
        self.translation = translation
        self.font_size = font_size
        self.fg = fg

    def get_font_colors(self) -> tuple[np.ndarray, np.ndarray]:
        return np.array(self.fg), np.array([255, 255, 255])


def make_page() -> np.ndarray:
    page = np.full((600, 500, 3), 200, dtype=np.uint8)  # gray background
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
    page[150:156, 240:260] = 120  # leftover glyph
    out = typeset(page, [FakeRegion((235, 180, 265, 420), "Selamat pagi!")])
    assert (out[150:156, 240:260] == 255).all()
    dark = np.nonzero(out[130:470, 180:320].max(axis=2) < 100)
    assert len(dark[0]) > 50  # text drawn
    assert (out[:, :150] == 200).all()  # outside untouched


def test_neighbouring_texts_do_not_overlap() -> None:
    page = np.full((400, 400, 3), 255, dtype=np.uint8)
    regions = [
        FakeRegion((150, 100, 175, 300), "Kalimat pertama yang cukup panjang", 20, fg=(255, 0, 0)),
        FakeRegion((185, 100, 210, 300), "Kalimat kedua juga lumayan panjang", 20, fg=(0, 0, 255)),
    ]
    out = typeset(page, regions).astype(int)
    red = (out[..., 0] > 150) & (out[..., 2] < 100)
    blue = (out[..., 2] > 150) & (out[..., 0] < 100)
    assert red.sum() > 50 and blue.sum() > 50
    ry, rx = np.nonzero(red)
    by, bx = np.nonzero(blue)
    apart_x = rx.max() < bx.min() or bx.max() < rx.min()
    apart_y = ry.max() < by.min() or by.max() < ry.min()
    assert apart_x or apart_y


def test_condensed_text_keeps_descenders() -> None:
    from PIL import Image, ImageDraw

    from app.pipeline.typeset import _draw_condensed, _font

    font = _font(str(DEFAULT_FONT), 40)
    normal = Image.new("RGB", (300, 120), "white")
    ImageDraw.Draw(normal).text((150, 60), "pagi nggak", font=font, fill=(0, 0, 0), anchor="mm")
    dense = Image.new("RGB", (300, 120), "white")
    _draw_condensed(dense, (150, 60), "pagi nggak", font, (0, 0, 0), 0, None, 0.82)

    def ink_rows(im: Image.Image) -> tuple[int, int]:
        rows = np.nonzero((np.asarray(im).min(axis=2) < 128).any(axis=1))[0]
        return int(rows[0]), int(rows[-1])

    top_n, bottom_n = ink_rows(normal)
    top_d, bottom_d = ink_rows(dense)
    assert abs(top_n - top_d) <= 1
    assert abs(bottom_n - bottom_d) <= 1  # descenders intact


def test_glyph_check_accepts_latin_and_rejects_cjk() -> None:
    from app.pipeline.typeset import _font_has_glyphs

    path = str(DEFAULT_FONT)
    assert _font_has_glyphs(path, "Selamat pagi! Nggak, sekolah? Sih…")
    assert not _font_has_glyphs(path, "先輩")


def test_overlay_box_stays_inside_bubble_and_hides_text() -> None:
    from app.pipeline.typeset import overlay_regions

    page = make_page()
    cv2.rectangle(page, (246, 200), (254, 400), (0, 0, 0), -1)  # thin source text column
    out = overlay_regions(page, [FakeRegion((235, 190, 265, 410), "Selamat pagi semuanya")])
    assert (out["w"], out["h"]) == (500, 600)
    (region,) = out["regions"]
    x1, y1, x2, y2 = region["box"]
    assert x1 <= 235 and y1 <= 190 and x2 >= 265 and y2 >= 410  # covers the source text
    assert 170 <= x1 and x2 <= 331 and 120 <= y1 and y2 <= 481  # inside the bubble
    assert x2 - x1 > 60  # wider than the vertical column
    assert region["bubble"] is True and region["bg"] == [255, 255, 255] and region["fg"] == [0, 0, 0]


def test_overlay_skips_untranslated_and_fixes_low_contrast() -> None:
    from app.pipeline.typeset import overlay_regions

    page = np.full((300, 300, 3), 30, dtype=np.uint8)
    page[::7] = 90  # busy background: no bubble

    class Dark(FakeRegion):
        def get_font_colors(self) -> tuple[np.ndarray, np.ndarray]:
            return np.array([20, 20, 20]), np.array([40, 40, 40])

    out = overlay_regions(page, [Dark((50, 50, 150, 90), "Halo"), FakeRegion((50, 150, 150, 190), "")])
    (region,) = out["regions"]
    assert region["bubble"] is False and region["fg"] == [255, 255, 255]
