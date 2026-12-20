import io

import numpy as np
from PIL import Image

from app.services.storage import PageFile
from app.services.webtoon import find_cuts, stitch_webtoon


def slice_png(height: int, width: int = 300, *, gap_at: int | None = None, seed: int = 0) -> PageFile:
    """Noise slice with gap."""
    rng = np.random.default_rng(seed)
    arr = rng.integers(0, 255, size=(height, width, 3), dtype=np.uint8)
    if gap_at is not None:
        arr[gap_at : gap_at + 40] = 255
    buf = io.BytesIO()
    Image.fromarray(arr).save(buf, format="PNG")
    return PageFile(name=f"s{seed}.png", data=buf.getvalue(), ext=".png")


def heights(pages: list[PageFile]) -> list[int]:
    out = []
    for p in pages:
        with Image.open(io.BytesIO(p.data)) as img:
            out.append(img.height)
    return out


def test_find_cuts_prefers_blank_rows() -> None:
    gray = np.random.default_rng(1).integers(0, 255, size=(1100, 50)).astype(float)
    gray[700:720] = 255
    cuts = find_cuts(gray, target=800)
    assert cuts == [710, 1100]


def test_find_cuts_forced_when_no_gap() -> None:
    gray = np.random.default_rng(2).integers(0, 255, size=(2000, 50)).astype(float)
    assert find_cuts(gray, target=800) == [800, 1600, 2000]


def test_stitch_merges_slices_and_cuts_at_gap() -> None:
    # gap in slice 3
    pages = [slice_png(300, seed=i, gap_at=100 if i == 2 else None) for i in range(6)]
    out = stitch_webtoon(pages, target_height=1000)
    assert heights(out) == [720, 1080]
    assert sum(heights(out)) == 1800
    assert [p.name for p in out] == ["strip-001.png", "strip-002.png"]


def test_stitch_keeps_different_widths_separate() -> None:
    pages = [slice_png(200, 300, seed=1), slice_png(200, 300, seed=2), slice_png(500, 600, seed=3)]
    out = stitch_webtoon(pages, target_height=1000)
    assert heights(out) == [400, 500]
    assert out[1].data is pages[2].data and out[1].spans == [(2, 0, 0, 500)]


def test_stitch_splits_groups_over_the_pixel_limit() -> None:
    pages = [slice_png(300, seed=i, gap_at=100 if i == 2 else None) for i in range(6)]
    # Under the limit: same result as before
    whole = stitch_webtoon(pages, target_height=1000, max_group_pixels=6 * 300 * 300)
    assert [p.data for p in whole] == [p.data for p in stitch_webtoon(pages, target_height=1000)]
    # Over it: stitched in parts of at most 3 slices, every source row kept once
    parts = stitch_webtoon(pages, target_height=1000, max_group_pixels=3 * 300 * 300)
    assert heights(parts) == [900, 900]
    assert [sorted({s[0] for s in p.spans or []}) for p in parts] == [[0, 1, 2], [3, 4, 5]]
    single = stitch_webtoon(pages[:2], target_height=1000, max_group_pixels=100)  # one slice per part
    assert [p.data for p in single] == [p.data for p in pages[:2]]
