"""Typesetting teks terjemahan ke dalam balon.

Renderer bawaan engine menaruh teks di kotak teks hasil deteksi. Untuk manga Jepang kotak itu
sempit dan tinggi (teks asli vertikal), jadi teks Latin horizontal jadi kolom kecil penuh
pemenggalan ("seko-lah"); untuk teks Korea, teks bisa keluar dari balon.

Di sini bentuk balon dicari dulu (area seragam di sekitar kotak teks pada gambar yang sudah
di-inpaint), sisa glyph yang lolos inpainting di dalam balon dibersihkan, lalu teks di-wrap per
kata (tanpa memenggal kata) mengikuti lebar balon per baris, dengan ukuran font sebesar mungkin
dan baris yang seimbang, rata tengah.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from app.config import BACKEND_DIR

DEFAULT_FONT = BACKEND_DIR / "fonts" / "ComicNeue-Bold.ttf"  # OFL, ikut di repo
FALLBACK_FONT = BACKEND_DIR / "engine" / "fonts" / "Arial-Unicode-Regular.ttf"

COLOR_TOLERANCE = 40  # selisih maksimum per kanal dari warna latar balon
CLEAN_TOLERANCE = 10  # piksel balon yang lebih beda dari ini dianggap sisa glyph
MIN_FILL_RATIO = 0.8  # area seragam / area balon terisi; lebih kecil → kemungkinan gambar, bukan balon
MAX_BUBBLE_FRACTION = 0.35  # balon tidak mungkin lebih dari ini terhadap luas halaman
LINE_HEIGHT = 1.18
SIZE_GROWTH = 1.15  # ukuran font maksimum relatif terhadap ukuran glyph teks asli
TARGET_CAP_RATIO = 0.8  # tinggi huruf kapital / ukuran font yang dijadikan acuan
CONDENSE = 0.9  # pemadatan horizontal maksimum untuk balon sempit
CONDENSE_GAIN = 1.2  # dipakai hanya kalau ukuran font naik minimal segini


@dataclass
class Bubble:
    mask: np.ndarray  # bool, ukuran halaman, balon terisi penuh (termasuk lubang teks)
    uniform: np.ndarray  # bool, piksel yang memang berwarna latar balon
    color: tuple[int, int, int]
    label: int


@dataclass
class Block:
    text: str
    font_size: float
    fg: tuple[int, int, int]
    bg: tuple[int, int, int]
    boxes: list[tuple[int, int, int, int]] = field(default_factory=list)
    bubble: Bubble | None = None


@dataclass
class Layout:
    size: int
    lines: list[str]
    centers: list[tuple[float, float]]
    condense: float = 1.0  # skala horizontal glyph (<1 = dipadatkan)


@lru_cache(maxsize=256)
def _font(path: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(path, size)


def _clip_box(box: Any, w: int, h: int) -> tuple[int, int, int, int]:
    x1, y1, x2, y2 = (int(v) for v in box)
    x1, x2 = max(0, min(x1, w - 1)), max(0, min(x2, w))
    y1, y2 = max(0, min(y1, h - 1)), max(0, min(y2, h))
    return x1, y1, max(x2, x1 + 1), max(y2, y1 + 1)


def find_bubble(img: np.ndarray, box: tuple[int, int, int, int]) -> Bubble | None:
    """Cari balon yang memuat kotak teks: komponen warna seragam tertutup di sekitar kotak."""
    h, w = img.shape[:2]
    x1, y1, x2, y2 = box
    bw, bh = x2 - x1, y2 - y1
    pad = int(max(bw, bh) * 2.5) + 10
    wx1, wy1, wx2, wy2 = max(0, x1 - pad), max(0, y1 - pad), min(w, x2 + pad), min(h, y2 + pad)
    window = img[wy1:wy2, wx1:wx2].astype(np.int16)

    patch = img[y1:y2, x1:x2].reshape(-1, 3)
    color = np.median(patch, axis=0)
    similar = (np.abs(window - color).max(axis=2) < COLOR_TOLERANCE).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(similar, connectivity=4)
    if n <= 1:
        return None
    inside = labels[y1 - wy1 : y2 - wy1, x1 - wx1 : x2 - wx1]
    ids, counts = np.unique(inside[inside > 0], return_counts=True)
    if len(ids) == 0:
        return None
    label = int(ids[np.argmax(counts)])
    sx, sy, sw, sh, area = (int(v) for v in stats[label])

    # Komponen yang menyentuh tepi jendela (dan jendela bukan tepi halaman) berarti bocor ke latar.
    if (sx == 0 and wx1 > 0) or (sy == 0 and wy1 > 0):
        return None
    if (sx + sw >= wx2 - wx1 and wx2 < w) or (sy + sh >= wy2 - wy1 and wy2 < h):
        return None
    if sw * sh > MAX_BUBBLE_FRACTION * w * h:
        return None
    # Balon harus memuat sebagian besar kotak teks.
    ix = max(0, min(x2, wx1 + sx + sw) - max(x1, wx1 + sx))
    iy = max(0, min(y2, wy1 + sy + sh) - max(y1, wy1 + sy))
    if ix * iy < 0.7 * bw * bh:
        return None

    comp = (labels == label).astype(np.uint8)
    contours, _ = cv2.findContours(comp, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    filled = np.zeros_like(comp)
    cv2.drawContours(filled, contours, -1, 1, thickness=cv2.FILLED)
    if area < MIN_FILL_RATIO * int(filled.sum()):
        return None

    mask = np.zeros((h, w), dtype=bool)
    mask[wy1:wy2, wx1:wx2] = filled.astype(bool)
    uniform = np.zeros((h, w), dtype=bool)
    uniform[wy1:wy2, wx1:wx2] = comp.astype(bool)
    rgb = tuple(int(c) for c in color)
    return Bubble(mask=mask, uniform=uniform, color=(rgb[0], rgb[1], rgb[2]), label=label)


def _row_spans(mask: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Kolom kiri & kanan area teks per baris (-1/-2 untuk baris kosong)."""
    has = mask.any(axis=1)
    left = np.where(has, mask.argmax(axis=1), -1)
    right = np.where(has, mask.shape[1] - 1 - mask[:, ::-1].argmax(axis=1), -2)
    return left, right


def _wrap(words: list[str], widths: list[float], measure: Any, space: float) -> list[str] | None:
    """Wrap greedy per kata dengan lebar per baris berbeda; None kalau tidak muat."""
    lines: list[str] = []
    current: list[str] = []
    cur_w = 0.0
    for word in words:
        ww = measure(word)
        while True:
            idx = len(lines)
            if idx >= len(widths):
                return None
            limit = widths[idx]
            if not current:
                if ww > limit:
                    if limit <= 0:
                        # Baris ini tidak punya ruang (mis. ujung balon); biarkan kosong.
                        lines.append("")
                        continue
                    return None
                current, cur_w = [word], ww
                break
            if cur_w + space + ww <= limit:
                current.append(word)
                cur_w += space + ww
                break
            lines.append(" ".join(current))
            current, cur_w = [], 0.0
    if current:
        if len(lines) >= len(widths):
            return None
        lines.append(" ".join(current))
    return lines


def _line_geometry(
    left: np.ndarray, right: np.ndarray, top: float, n: int, lh: float
) -> tuple[list[float], list[float]] | None:
    widths: list[float] = []
    centers: list[float] = []
    for i in range(n):
        r0 = int(round(top + i * lh))
        r1 = int(round(top + (i + 1) * lh))
        if r0 < 0 or r1 > len(left) or r1 <= r0:
            return None
        lo = float(left[r0:r1].max())
        hi = float(right[r0:r1].min())
        widths.append(max(0.0, hi - lo))
        centers.append((lo + hi) / 2)
    return widths, centers


def fit_text(
    text: str, area: np.ndarray, font_path: str, max_size: int, min_size: int, condense: float = 1.0
) -> Layout:
    """Ukuran font terbesar (dan baris paling seimbang) yang membuat teks muat di `area`."""
    words = text.split()
    left, right = _row_spans(area)
    ys = np.nonzero(area.any(axis=1))[0]
    xs = np.nonzero(area.any(axis=0))[0]
    if len(ys) == 0 or len(words) == 0:
        return Layout(size=min_size, lines=[text], centers=[(0.0, 0.0)])
    cy = (ys[0] + ys[-1] + 1) / 2
    area_h = ys[-1] - ys[0] + 1

    for size in range(max(max_size, min_size), min_size - 1, -1):
        font = _font(font_path, size)

        def measure(s: str, f: ImageFont.FreeTypeFont = font) -> float:
            return float(f.getlength(s)) * condense

        space = measure(" ")
        lh = size * LINE_HEIGHT
        for n in range(1, int(area_h // lh) + 1):
            top = cy - n * lh / 2
            geo = _line_geometry(left, right, top, n, lh)
            if geo is None:
                continue
            widths, centers = geo
            lines = _wrap(words, widths, measure, space)
            if lines is None:
                continue
            # Seimbangkan: batas lebar terkecil yang masih muat dalam n baris.
            lo_cap = max(measure(w) for w in words)
            hi_cap = max(widths)
            best = lines
            while hi_cap - lo_cap > 1:
                cap = (lo_cap + hi_cap) / 2
                trial = _wrap(words, [min(wd, cap) for wd in widths], measure, space)
                if trial is not None and len(trial) == len(lines):
                    best, hi_cap = trial, cap
                else:
                    lo_cap = cap
            return _place(best, centers, top, lh, size, widths, condense)

    # Tidak muat bahkan di ukuran minimum: wrap ke lebar kotak (kata panjang dipotong per huruf).
    font = _font(font_path, min_size)
    width = float(xs[-1] - xs[0] + 1)
    lines = _hard_wrap(words, width, lambda s: float(font.getlength(s)) * condense)
    lh = min_size * LINE_HEIGHT
    top = cy - len(lines) * lh / 2
    cx = (xs[0] + xs[-1] + 1) / 2
    return Layout(
        size=min_size,
        lines=lines,
        centers=[(cx, top + (i + 0.5) * lh) for i in range(len(lines))],
        condense=condense,
    )


def _place(
    lines: list[str], centers: list[float], top: float, lh: float, size: int, widths: list[float], condense: float
) -> Layout:
    # Baris kosong di ujung (dari _wrap) dibuang, lalu blok dipusatkan ulang secara vertikal.
    pairs = [(ln, cx) for ln, cx in zip(lines, centers, strict=False) if ln]
    shift = (len(widths) - len(pairs)) * lh / 2 if len(pairs) < len(widths) else 0.0
    out_centers = [(cx, top + shift + (i + 0.5) * lh) for i, (_, cx) in enumerate(pairs)]
    return Layout(size=size, lines=[ln for ln, _ in pairs], centers=out_centers, condense=condense)


def _hard_wrap(words: list[str], width: float, measure: Any) -> list[str]:
    lines: list[str] = []
    current = ""
    for word in words:
        candidate = f"{current} {word}".strip()
        if measure(candidate) <= width or not current:
            current = candidate
        else:
            lines.append(current)
            current = word
        while measure(current) > width and len(current) > 1:
            cut = len(current) - 1
            while cut > 1 and measure(current[:cut] + "-") > width:
                cut -= 1
            lines.append(current[:cut] + "-")
            current = current[cut:]
    if current:
        lines.append(current)
    return lines


def _text_area(block: Block, shape: tuple[int, int]) -> np.ndarray:
    """Area untuk teks: balon (dikecilkan sedikit) atau kotak teks yang dilebarkan."""
    h, w = shape
    if block.bubble is not None:
        mask = block.bubble.mask.astype(np.uint8)
        ys, xs = np.nonzero(mask)
        inner = max(3, int(min(ys.max() - ys.min(), xs.max() - xs.min()) * 0.07))
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * inner + 1, 2 * inner + 1))
        return cv2.erode(mask, kernel).astype(bool)
    x1 = min(b[0] for b in block.boxes)
    y1 = min(b[1] for b in block.boxes)
    x2 = max(b[2] for b in block.boxes)
    y2 = max(b[3] for b in block.boxes)
    # Teks asli vertikal (kotak tinggi-sempit): lebarkan supaya teks horizontal tidak jadi kolom.
    bw, bh = x2 - x1, y2 - y1
    target_w = max(bw, int(bh * 0.75))
    cx = (x1 + x2) // 2
    x1, x2 = max(0, cx - target_w // 2), min(w, cx + target_w // 2)
    area = np.zeros((h, w), dtype=bool)
    area[y1:y2, x1:x2] = True
    return area


def _cap_scale(font_path: str) -> float:
    """Koreksi ukuran untuk font yang huruf kapitalnya pendek (mis. Comic Neue), supaya tampak setara."""
    _, top, _, bottom = _font(font_path, 100).getbbox("H")
    ratio = max(1.0, float(bottom - top)) / 100
    return min(1.5, max(1.0, TARGET_CAP_RATIO / ratio))


@lru_cache(maxsize=4096)
def _glyph_bitmap(font_path: str, ch: str) -> bytes:
    font = _font(font_path, 20)
    im = Image.new("L", (48, 48), 0)
    ImageDraw.Draw(im).text((4, 4), ch, font=font, fill=255)
    return im.tobytes()


def _font_has_glyphs(font_path: str, text: str) -> bool:
    """False kalau ada karakter yang dirender sebagai glyph "tidak ada" (kotak .notdef)."""
    notdef = _glyph_bitmap(font_path, "\uffff")
    return all(ch.isspace() or _glyph_bitmap(font_path, ch) != notdef for ch in set(text))


def typeset(
    inpainted: np.ndarray,
    regions: list[Any],
    font_path: str | None = None,
) -> np.ndarray:
    """Render terjemahan `regions` (TextBlock engine) ke `inpainted` (RGB uint8)."""
    out = inpainted.copy()
    h, w = out.shape[:2]
    min_size = max(12, round((h + w) / 170)) if max(h, w) < 6000 else 16

    blocks: list[Block] = []
    by_bubble: dict[tuple[int, int, int, int], Block] = {}
    for region in regions:
        text = " ".join(str(getattr(region, "translation", "") or "").split())
        if not text:
            continue
        box = _clip_box(region.xyxy, w, h)
        fg, bg = region.get_font_colors()
        bubble = find_bubble(inpainted, box)
        if bubble is not None:
            ys, xs = np.nonzero(bubble.mask)
            key = (int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()))
            if key in by_bubble:
                # Beberapa kotak teks dalam satu balon → satu blok, urutan baca dipertahankan.
                existing = by_bubble[key]
                existing.text = f"{existing.text} {text}"
                existing.boxes.append(box)
                existing.font_size = max(existing.font_size, float(region.font_size))
                continue
        block = Block(
            text=text,
            font_size=float(region.font_size),
            fg=(int(fg[0]), int(fg[1]), int(fg[2])),
            bg=(int(bg[0]), int(bg[1]), int(bg[2])),
            boxes=[box],
            bubble=bubble,
        )
        if bubble is not None:
            by_bubble[key] = block
        blocks.append(block)

    # Bersihkan sisa glyph (mis. "…" yang tidak terbaca OCR) di dalam balon.
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    for block in blocks:
        if block.bubble is None:
            continue
        inner = cv2.erode(block.bubble.mask.astype(np.uint8), kernel).astype(bool)
        # Ambang ketat: sisa inpainting yang samar (abu-abu muda) juga ikut dibersihkan.
        stray = np.abs(out.astype(np.int16) - np.array(block.bubble.color)).max(axis=2) > CLEAN_TOLERANCE
        out[inner & (stray | ~block.bubble.uniform)] = block.bubble.color

    image = Image.fromarray(out)
    draw = ImageDraw.Draw(image)
    for block in blocks:
        path = str(font_path or DEFAULT_FONT)
        if not Path(path).is_file() or not _font_has_glyphs(path, block.text):
            path = str(FALLBACK_FONT)
        area = _text_area(block, (h, w))
        if not area.any():
            continue
        ys = np.nonzero(area.any(axis=1))[0]
        max_size = int(
            min(
                max(block.font_size, min_size) * SIZE_GROWTH * _cap_scale(path),
                (ys[-1] - ys[0] + 1) / LINE_HEIGHT,
            )
        )
        max_size = max(max_size, min_size)
        layout = fit_text(block.text, area, path, max_size, min_size)
        if layout.size < max_size:
            dense = fit_text(block.text, area, path, max_size, min_size, condense=CONDENSE)
            if dense.size >= layout.size * CONDENSE_GAIN:
                layout = dense
        font = _font(path, layout.size)
        if block.bubble is not None:
            fill, stroke, stroke_fill = block.fg, 0, None
        else:
            fill, stroke, stroke_fill = block.fg, max(1, layout.size // 8), block.bg
        for line, (cx, cy) in zip(layout.lines, layout.centers, strict=True):
            if layout.condense >= 1.0:
                draw.text(
                    (cx, cy), line, font=font, fill=fill, anchor="mm", stroke_width=stroke, stroke_fill=stroke_fill
                )
            else:
                _draw_condensed(image, (cx, cy), line, font, fill, stroke, stroke_fill, layout.condense)
    return np.asarray(image).copy()


def _draw_condensed(
    image: Image.Image,
    center: tuple[float, float],
    line: str,
    font: ImageFont.FreeTypeFont,
    fill: tuple[int, int, int],
    stroke: int,
    stroke_fill: tuple[int, int, int] | None,
    condense: float,
) -> None:
    """Gambar satu baris lalu padatkan secara horizontal sebelum ditempel."""
    # bbox relatif terhadap titik jangkar; tidak simetris (kaki huruf g/y/p menjorok ke bawah).
    x0, y0, x1, y1 = font.getbbox(line, anchor="mm", stroke_width=stroke)
    pad = 2
    w, h = int(x1 - x0) + 2 * pad, int(y1 - y0) + 2 * pad
    ax, ay = pad - x0, pad - y0  # posisi jangkar di dalam layer
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(layer).text(
        (ax, ay), line, font=font, fill=(*fill, 255), anchor="mm", stroke_width=stroke, stroke_fill=stroke_fill
    )
    nw = max(1, round(w * condense))
    layer = layer.resize((nw, h), Image.LANCZOS)
    image.paste(layer, (round(center[0] - ax * condense), round(center[1] - ay)), layer)
