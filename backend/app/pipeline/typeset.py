"""Fit translated text into bubbles."""

from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from app.config import BACKEND_DIR

DEFAULT_FONT = BACKEND_DIR / "fonts" / "ComicNeue-Bold.ttf"  # bundled, OFL
FALLBACK_FONT = BACKEND_DIR / "engine" / "fonts" / "Arial-Unicode-Regular.ttf"

COLOR_TOLERANCE = 40  # bubble color tolerance
CLEAN_TOLERANCE = 10  # leftover glyph threshold
MIN_FILL_RATIO = 0.8  # min fill ratio
MAX_BUBBLE_FRACTION = 0.35  # max bubble area
LINE_HEIGHT = 1.18
SIZE_GROWTH = 1.15  # max size growth
TARGET_CAP_RATIO = 0.8  # target cap height
CONDENSE = 0.9  # max horizontal squeeze
CONDENSE_GAIN = 1.2  # min squeeze gain
SIDE_PAD = 0.25  # gap to the bubble edge, in font sizes, each side
NECK = 0.45  # merged bubbles split where narrower than this share of the text's inscribed radius
EDGE_MARGIN = 0.12  # text area inset, share of the inscribed radius
REACH = 1.0  # text area reach around the source text, in source box sizes
FLOOR_SHARE = 0.8  # last-resort size, share of the minimum size
WINDOW_GROWTH = (1.0,)  # bubble search windows, times the base padding


@dataclass
class Bubble:
    mask: np.ndarray  # filled bubble mask
    uniform: np.ndarray  # background pixel mask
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
    condense: float = 1.0  # horizontal scale
    fits: bool = True  # False: hard-wrapped at the minimum size


@lru_cache(maxsize=256)
def _font(path: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(path, size)


def _clip_box(box: Any, w: int, h: int) -> tuple[int, int, int, int]:
    x1, y1, x2, y2 = (int(v) for v in box)
    x1, x2 = max(0, min(x1, w - 1)), max(0, min(x2, w))
    y1, y2 = max(0, min(y1, h - 1)), max(0, min(y2, h))
    return x1, y1, max(x2, x1 + 1), max(y2, y1 + 1)


def find_bubble(img: np.ndarray, box: tuple[int, int, int, int]) -> Bubble | None:
    """Find the enclosing bubble."""
    x1, y1, x2, y2 = box
    pad = int(max(x2 - x1, y2 - y1) * 2.5) + 10
    # Small text in a bubble joined to a bigger one reaches past a tight window
    for grow in WINDOW_GROWTH:
        found = _find_bubble(img, box, int(pad * grow))
        if found != "edge":
            return found
    return None


def _find_bubble(img: np.ndarray, box: tuple[int, int, int, int], pad: int) -> Bubble | None | str:
    """Bubble, None, or "edge" when it runs into the window edge."""
    h, w = img.shape[:2]
    x1, y1, x2, y2 = box
    bw, bh = x2 - x1, y2 - y1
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

    # Leaks into background
    if (sx == 0 and wx1 > 0) or (sy == 0 and wy1 > 0):
        return "edge"
    if (sx + sw >= wx2 - wx1 and wx2 < w) or (sy + sh >= wy2 - wy1 and wy2 < h):
        return "edge"
    if sw * sh > MAX_BUBBLE_FRACTION * w * h:
        return None
    # Must cover text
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
    """Per row, the run of the area around its centre column (holes and notches cut it)."""
    h, w = mask.shape
    left = np.full(h, -1, dtype=np.int64)
    right = np.full(h, -2, dtype=np.int64)
    cols = np.nonzero(mask.any(axis=0))[0]
    if len(cols) == 0:
        return left, right
    cx = int(round(float(np.nonzero(mask)[1].mean())))
    for y in np.nonzero(mask.any(axis=1))[0]:
        row = mask[y]
        xs = np.nonzero(row)[0]
        # Run containing the centre, or the nearest one
        c = cx if row[cx] else int(xs[np.argmin(np.abs(xs - cx))])
        lo = c
        while lo > 0 and row[lo - 1]:
            lo -= 1
        hi = c
        while hi < w - 1 and row[hi + 1]:
            hi += 1
        left[y], right[y] = lo, hi
    return left, right


def _wrap(words: list[str], widths: list[float], measure: Any, space: float) -> list[str] | None:
    """Word wrap per row."""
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
                        # No room here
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
    """Largest fitting size."""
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
        pad = 2 * SIDE_PAD * size
        for n in range(1, int(area_h // lh) + 1):
            top = cy - n * lh / 2
            geo = _line_geometry(left, right, top, n, lh)
            if geo is None:
                continue
            widths, centers = geo
            widths = [max(0.0, wd - pad) for wd in widths]
            lines = _wrap(words, widths, measure, space)
            if lines is None:
                continue
            # Balance lines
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
            layout = _place(best, centers, top, lh, size, widths, condense)
            if len(layout.lines) == len(widths) or _still_fits(layout, left, right, measure):
                return layout
            # Recentring left the shape: move only as far as still fits
            kept = [(ln, cx, top + (i + 0.5) * lh) for i, (ln, cx) in enumerate(zip(best, centers, strict=False)) if ln]
            full = layout.centers[0][1] - kept[0][2]
            for step in range(8, -1, -1):
                shift = full * step / 8
                trial = Layout(
                    size=size,
                    lines=[ln for ln, _, _ in kept],
                    centers=[(cx, row + shift) for _, cx, row in kept],
                    condense=condense,
                )
                if step == 0 or _still_fits(trial, left, right, measure):
                    return trial

    # Hard wrap fallback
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
        fits=False,
    )


def _still_fits(layout: Layout, left: np.ndarray, right: np.ndarray, measure: Any) -> bool:
    """Lines still inside the area at their final rows."""
    half = 0.4 * layout.size  # ink, not line spacing
    for line, (_, cy) in zip(layout.lines, layout.centers, strict=True):
        r0 = int(round(cy - half))
        r1 = int(round(cy + half))
        if r0 < 0 or r1 > len(left) or r1 <= r0:
            return False
        if right[r0:r1].min() - left[r0:r1].max() < measure(line) - 0.5:
            return False
    return True


def _place(
    lines: list[str], centers: list[float], top: float, lh: float, size: int, widths: list[float], condense: float
) -> Layout:
    # Trim and recenter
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


def _text_bounds(block: Block) -> tuple[int, int, int, int]:
    return (
        min(b[0] for b in block.boxes),
        min(b[1] for b in block.boxes),
        max(b[2] for b in block.boxes),
        max(b[3] for b in block.boxes),
    )


def _bubble_lobe(block: Block, shape: tuple[int, int]) -> np.ndarray:
    """The part of the bubble around the source text, inset from its edge.

    A found bubble can be several touching bubbles, or a light background
    that reached around a panel. Cut it where it narrows, keep the piece the
    text was in, and stay within reach of the text.
    """
    assert block.bubble is not None
    h, w = shape
    tx1, ty1, tx2, ty2 = _text_bounds(block)
    reach = int(max(tx2 - tx1, ty2 - ty1) * REACH)
    wx1, wy1 = max(0, tx1 - reach), max(0, ty1 - reach)
    wx2, wy2 = min(w, tx2 + reach), min(h, ty2 + reach)
    # Bubble-coloured pixels only: outlines and art inside the shape stop the text
    free = block.bubble.mask[wy1:wy2, wx1:wx2] & block.bubble.uniform[wy1:wy2, wx1:wx2]
    mask = cv2.morphologyEx(free.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    # Edges of the window are not bubble edges unless the image ends there
    dist = cv2.distanceTransform(cv2.copyMakeBorder(mask, 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=0), cv2.DIST_L2, 5)
    dist = dist[1:-1, 1:-1]
    text = np.zeros_like(mask, dtype=bool)
    text[ty1 - wy1 : ty2 - wy1, tx1 - wx1 : tx2 - wx1] = True
    radius = float(dist[text].max()) if text.any() else float(dist.max())
    if radius <= 0:
        return np.zeros((h, w), dtype=bool)
    inset = max(2.0, radius * EDGE_MARGIN)
    neck = max(inset, radius * NECK)
    n, labels = cv2.connectedComponents((dist >= neck).astype(np.uint8), connectivity=8)
    if n > 2:
        hits = np.bincount(labels[text], minlength=n)
        hits[0] = 0
        if hits.max() > 0:
            keep = int(hits.argmax())
        else:
            # Nearest piece to the text centre
            ys, xs = np.nonzero(labels > 0)
            cy, cx = (ty1 + ty2) / 2 - wy1, (tx1 + tx2) / 2 - wx1
            k = int(np.argmin((ys - cy) ** 2 + (xs - cx) ** 2))
            keep = int(labels[ys[k], xs[k]])
        core = (labels == keep).astype(np.uint8)
        grow = int(round(neck - inset))
        if grow > 0:
            kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * grow + 1, 2 * grow + 1))
            core = cv2.dilate(core, kernel)
        piece = core.astype(bool) & (dist >= inset)
    else:
        piece = dist >= inset
    out = np.zeros((h, w), dtype=bool)
    out[wy1:wy2, wx1:wx2] = piece
    return out


def _text_area(block: Block, shape: tuple[int, int], min_size: int = 12) -> np.ndarray:
    """Text area mask."""
    h, w = shape
    if block.bubble is not None:
        lobe = _bubble_lobe(block, shape)
        if lobe.any():
            return lobe
    x1, y1, x2, y2 = _text_bounds(block)
    # Widen vertical boxes; small ones get room for a short line
    bw, bh = x2 - x1, y2 - y1
    target_w = max(bw, int(bh * 0.75), 5 * min_size)
    target_h = max(bh, int(2 * LINE_HEIGHT * min_size))
    cx, cy = (x1 + x2) // 2, (y1 + y2) // 2
    x1, x2 = max(0, cx - target_w // 2), min(w, cx + target_w // 2)
    y1, y2 = max(0, cy - target_h // 2), min(h, cy + target_h // 2)
    area = np.zeros((h, w), dtype=bool)
    area[y1:y2, x1:x2] = True
    return area


def _cap_scale(font_path: str) -> float:
    """Cap height correction."""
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
    """Check glyph coverage."""
    notdef = _glyph_bitmap(font_path, "\uffff")
    return all(ch.isspace() or _glyph_bitmap(font_path, ch) != notdef for ch in set(text))


def collect_blocks(img: np.ndarray, regions: list[Any]) -> list[Block]:
    """Translated regions, merged per bubble."""
    h, w = img.shape[:2]
    blocks: list[Block] = []
    by_bubble: dict[tuple[int, int, int, int], Block] = {}
    for region in regions:
        text = " ".join(str(getattr(region, "translation", "") or "").split())
        if not text:
            continue
        box = _clip_box(region.xyxy, w, h)
        fg, bg = region.get_font_colors()
        bubble = find_bubble(img, box)
        if bubble is not None:
            ys, xs = np.nonzero(bubble.mask)
            key = (int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()))
            if key in by_bubble:
                # Merge per bubble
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
    return blocks


OVERLAY_PAD = 0.08  # box padding
OVERLAY_PAD_LONG = 0.1  # padding along a text column
MIN_CONTRAST = 90  # text vs fill
FLAT_TOLERANCE = 20  # flat fill: bubble pixels around the text this close to its color
FLAT_SHARE = 0.85  # flat fill: share of those pixels
COVERS_TEXT = 0.95  # bubble share of the text box
EDGE_STRIP = 0.2  # sampled strip around the text, share of its short side
EDGE_TRIM = 0.1  # darkest and lightest share dropped from a strip


def _luma(color: tuple[int, int, int]) -> float:
    return 0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2]


def _cover_box(block: Block, shape: tuple[int, int]) -> tuple[int, int, int, int]:
    """Source text with padding."""
    h, w = shape
    x1, y1, x2, y2 = _text_bounds(block)
    # Detected boxes often stop short of a column's last glyphs: pad the long side more
    short, long_ = min(x2 - x1, y2 - y1), max(x2 - x1, y2 - y1)
    pad_s = int(short * OVERLAY_PAD) + 2
    pad_l = max(pad_s, int(long_ * OVERLAY_PAD_LONG) + 2)
    pad_x, pad_y = (pad_s, pad_l) if y2 - y1 >= x2 - x1 else (pad_l, pad_s)
    return max(0, x1 - pad_x), max(0, y1 - pad_y), min(w, x2 + pad_x), min(h, y2 + pad_y)


def _bubble_covers_text(block: Block) -> bool:
    """False for a band of a gradient, or a bubble found on part of the text."""
    if block.bubble is None:
        return False
    x1, y1, x2, y2 = _text_bounds(block)
    return float(block.bubble.mask[y1:y2, x1:x2].mean()) >= COVERS_TEXT


def _is_flat(img: np.ndarray, block: Block, cover: tuple[int, int, int, int]) -> bool:
    """One plain color around the text: a solid box blends in."""
    if block.bubble is None or not _bubble_covers_text(block):
        return False
    h, w = img.shape[:2]
    tx1, ty1, tx2, ty2 = _text_bounds(block)
    t = max(4, int(min(tx2 - tx1, ty2 - ty1) * EDGE_STRIP))
    x1, y1 = max(0, cover[0] - t), max(0, cover[1] - t)
    x2, y2 = min(w, cover[2] + t), min(h, cover[3] + t)
    ring = block.bubble.mask[y1:y2, x1:x2].copy()
    ring[ty1 - y1 : ty2 - y1, tx1 - x1 : tx2 - x1] = False
    if not ring.any():
        return True
    diff = np.abs(img[y1:y2, x1:x2].astype(np.int16) - np.array(block.bubble.color)).max(axis=2)
    return float((diff[ring] <= FLAT_TOLERANCE).mean()) >= FLAT_SHARE


def _strip_color(strip: np.ndarray) -> tuple[int, int, int] | None:
    """Tone of a strip: mean without its darkest and lightest pixels (ink, outlines)."""
    px = strip.reshape(-1, 3).astype(np.float32)
    if len(px) == 0:
        return None
    order = np.argsort(px @ np.array([0.299, 0.587, 0.114], dtype=np.float32))
    cut = int(len(px) * EDGE_TRIM)
    kept = px[order[cut : len(px) - cut]] if len(px) > 2 * cut else px
    r, g, b = (round(float(v)) for v in kept.mean(axis=0))
    return r, g, b


def _edge_colors(
    img: np.ndarray, cover: tuple[int, int, int, int], fallback: tuple[int, int, int]
) -> list[tuple[int, int, int]]:
    """Colors just outside the cover: top, right, bottom, left."""
    h, w = img.shape[:2]
    x1, y1, x2, y2 = cover
    t = max(3, int(min(x2 - x1, y2 - y1) * EDGE_STRIP))
    strips = [
        img[max(0, y1 - t) : y1, x1:x2],
        img[y1:y2, x2 : min(w, x2 + t)],
        img[y2 : min(h, y2 + t), x1:x2],
        img[y1:y2, max(0, x1 - t) : x1],
    ]
    found = [_strip_color(s) for s in strips]
    known = [c for c in found if c is not None]
    if not known:
        return [fallback] * 4
    # Page edge: mirror the opposite side
    return [c or found[(i + 2) % 4] or known[0] for i, c in enumerate(found)]


def _overlay_box(block: Block, shape: tuple[int, int], in_bubble: bool | None = None) -> tuple[int, int, int, int]:
    """Box for the translated text; always holds the source text."""
    h, w = shape
    if in_bubble is None:
        in_bubble = block.bubble is not None
    tx1, ty1, tx2, ty2 = _text_bounds(block)
    x1, y1, x2, y2 = _cover_box(block, shape)
    if not in_bubble or block.bubble is None:
        # Widen vertical boxes
        bw, bh = x2 - x1, y2 - y1
        target_w = max(bw, int(bh * 0.75))
        cx = (x1 + x2) // 2
        x1, x2 = cx - target_w // 2, cx + target_w // 2
    else:
        ys, xs = np.nonzero(block.bubble.mask)
        bx1, by1, bx2, by2 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
        # The piece of the bubble the text is in (touching bubbles, leaks)
        mask = _bubble_lobe(block, shape)
        if not mask.any():
            mask = block.bubble.mask
        ys, xs = np.nonzero(mask)
        lx1, ly1, lx2, ly2 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
        cx, cy = (lx1 + lx2) / 2, (ly1 + ly2) / 2
        # Largest centered box inside the bubble
        for scale in (0.9, 0.8, 0.72, 0.64, 0.56, 0.48):
            hw, hh = (lx2 - lx1) * scale / 2, (ly2 - ly1) * scale / 2
            corners = [(int(cx + sx * hw), int(cy + sy * hh)) for sx in (-1, 1) for sy in (-1, 1)]
            if all(0 <= px < w and 0 <= py < h and mask[py, px] for px, py in corners):
                x1, y1 = min(x1, int(cx - hw)), min(y1, int(cy - hh))
                x2, y2 = max(x2, int(cx + hw)), max(y2, int(cy + hh))
                break
        x1, y1, x2, y2 = max(x1, bx1), max(y1, by1), min(x2, bx2), min(y2, by2)
        # Never cut into the source text
        x1, y1, x2, y2 = min(x1, tx1), min(y1, ty1), max(x2, tx2), max(y2, ty2)
    x1, y1 = max(0, x1), max(0, y1)
    x2, y2 = min(w, x2), min(h, y2)
    return x1, y1, max(x2, x1 + 1), max(y2, y1 + 1)


def overlay_regions(img: np.ndarray, regions: list[Any]) -> dict[str, Any]:
    """Text boxes for a client-side overlay (no inpainting).

    A plain bubble gets a solid box. Anything else (gradient, screentone,
    artwork) gets a `cover` over the source text and the colors around it
    (`edges`), so the client can fade a matching patch in.
    """
    h, w = img.shape[:2]
    out: list[dict[str, Any]] = []
    for block in collect_blocks(img, regions):
        cover = _cover_box(block, (h, w))
        flat = _is_flat(img, block, cover)
        item: dict[str, Any] = {"text": block.text, "size": round(block.font_size, 1), "bubble": flat}
        if flat:
            assert block.bubble is not None
            bg = block.bubble.color
            item["box"] = list(_overlay_box(block, (h, w)))
        else:
            edges = _edge_colors(img, cover, block.bg)
            r, g, b = (round(sum(c[i] for c in edges) / 4) for i in range(3))
            bg = (r, g, b)
            item["box"] = list(_overlay_box(block, (h, w), in_bubble=_bubble_covers_text(block)))
            item["cover"] = list(cover)
            item["edges"] = [list(c) for c in edges]
        fg = block.fg
        if abs(_luma(fg) - _luma(bg)) < MIN_CONTRAST:
            fg = (0, 0, 0) if _luma(bg) > 127 else (255, 255, 255)
        item["fg"] = list(fg)
        item["bg"] = list(bg)
        out.append(item)
    return {"w": w, "h": h, "regions": out}


def _fit_block(block: Block, area: np.ndarray, path: str, min_size: int) -> Layout:
    """Largest layout that fits the area."""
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
        if not layout.fits or (dense.fits and dense.size >= layout.size * CONDENSE_GAIN):
            layout = dense
    if not layout.fits:
        # Smaller and squeezed before spilling out of the bubble
        floor = max(9, int(min_size * FLOOR_SHARE))
        last = fit_text(block.text, area, path, min_size, floor, condense=CONDENSE)
        if last.fits or last.size <= layout.size:
            layout = last
    return layout


def _stroke(block: Block, size: int) -> int:
    """Outline width; bubbles need none."""
    return 0 if block.bubble is not None else max(1, size // 8)


def _line_boxes(
    layout: Layout, path: str, stroke: int, gap: int, shape: tuple[int, int]
) -> list[tuple[int, int, int, int]]:
    """Ink boxes of each line, padded."""
    h, w = shape
    font = _font(path, layout.size)
    boxes = []
    for line, (cx, cy) in zip(layout.lines, layout.centers, strict=True):
        x0, y0, x1, y1 = font.getbbox(line, anchor="mm", stroke_width=stroke)
        boxes.append(
            (
                max(0, int(cx + x0 * layout.condense) - gap),
                max(0, int(cy + y0) - gap),
                min(w, int(cx + x1 * layout.condense) + gap),
                min(h, int(cy + y1) + gap),
            )
        )
    return boxes


def typeset(
    inpainted: np.ndarray,
    regions: list[Any],
    font_path: str | None = None,
) -> np.ndarray:
    """Render translations."""
    out = inpainted.copy()
    h, w = out.shape[:2]
    min_size = max(12, round((h + w) / 170)) if max(h, w) < 6000 else 16

    blocks = collect_blocks(inpainted, regions)

    # Clean leftovers
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    for block in blocks:
        if block.bubble is None:
            continue
        inner = cv2.erode(block.bubble.mask.astype(np.uint8), kernel).astype(bool)
        # Strict threshold
        stray = np.abs(out.astype(np.int16) - np.array(block.bubble.color)).max(axis=2) > CLEAN_TOLERANCE
        out[inner & (stray | ~block.bubble.uniform)] = block.bubble.color

    image = Image.fromarray(out)
    draw = ImageDraw.Draw(image)
    gap = max(4, round((h + w) / 400))
    occupied = np.zeros((h, w), dtype=bool)  # text already drawn
    for block in blocks:
        path = str(font_path or DEFAULT_FONT)
        if not Path(path).is_file() or not _font_has_glyphs(path, block.text):
            path = str(FALLBACK_FONT)
        area = _text_area(block, (h, w), min_size)
        if not area.any():
            continue
        layout = _fit_block(block, area, path, min_size)
        boxes = _line_boxes(layout, path, _stroke(block, layout.size), gap, (h, w))
        if any(occupied[y0:y1, x0:x1].any() for x0, y0, x1, y1 in boxes):
            # Would cover text already drawn
            free = area & ~occupied
            if free.any():
                layout = _fit_block(block, free, path, min_size)
                boxes = _line_boxes(layout, path, _stroke(block, layout.size), gap, (h, w))
        # Whole block, so nothing slips between its lines
        occupied[
            min(b[1] for b in boxes) : max(b[3] for b in boxes), min(b[0] for b in boxes) : max(b[2] for b in boxes)
        ] = True
        font = _font(path, layout.size)
        stroke = _stroke(block, layout.size)
        if block.bubble is not None:
            fill, stroke_fill = block.fg, None
        else:
            fill, stroke_fill = block.fg, block.bg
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
    """Draw squeezed line."""
    # Asymmetric bbox
    x0, y0, x1, y1 = font.getbbox(line, anchor="mm", stroke_width=stroke)
    pad = 2
    w, h = int(x1 - x0) + 2 * pad, int(y1 - y0) + 2 * pad
    ax, ay = pad - x0, pad - y0  # anchor offset
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(layer).text(
        (ax, ay), line, font=font, fill=(*fill, 255), anchor="mm", stroke_width=stroke, stroke_fill=stroke_fill
    )
    nw = max(1, round(w * condense))
    layer = layer.resize((nw, h), Image.LANCZOS)
    image.paste(layer, (round(center[0] - ax * condense), round(center[1] - ay)), layer)
