import io

import numpy as np
from PIL import Image

from app.services.storage import PageFile
from app.services.webtoon import find_cuts, stitch_webtoon


def slice_png(height: int, width: int = 300, *, gap_at: int | None = None, seed: int = 0) -> PageFile:
    """Potongan 'bergambar' (noise) dengan opsional celah putih 40px di posisi gap_at."""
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
    # 6 potongan x 300px = 1800px, celah putih di potongan ke-3 (y=600+100..140).
    pages = [slice_png(300, seed=i, gap_at=100 if i == 2 else None) for i in range(6)]
    out = stitch_webtoon(pages, target_height=1000)
    assert heights(out) == [720, 1080]
    assert sum(heights(out)) == 1800
    assert [p.name for p in out] == ["strip-001.png", "strip-002.png"]


def test_stitch_keeps_different_widths_separate() -> None:
    pages = [slice_png(200, 300, seed=1), slice_png(200, 300, seed=2), slice_png(500, 600, seed=3)]
    out = stitch_webtoon(pages, target_height=1000)
    assert heights(out) == [400, 500]
    assert out[1] is pages[2]
