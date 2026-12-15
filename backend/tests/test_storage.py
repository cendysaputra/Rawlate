from __future__ import annotations

import io
import zipfile
from pathlib import Path

import pytest
from PIL import Image

from app.services.storage import Storage, UploadError, collect_pages, extract_archive, natural_sorted


def png_bytes(color: str = "white", size: tuple[int, int] = (20, 30)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


def make_zip(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return buf.getvalue()


LIMITS = {"max_total_bytes": 10_000_000, "max_pages": 100}


def test_natural_sort() -> None:
    assert natural_sorted(["p10.png", "p2.png", "p1.png", "P3.png"]) == ["p1.png", "p2.png", "P3.png", "p10.png"]
    assert natural_sorted(["ch2/1.jpg", "ch10/1.jpg", "ch1/12.jpg", "ch1/2.jpg"]) == [
        "ch1/2.jpg",
        "ch1/12.jpg",
        "ch2/1.jpg",
        "ch10/1.jpg",
    ]


def test_extract_cbz_orders_and_skips_junk() -> None:
    data = make_zip(
        {
            "10.png": png_bytes(),
            "2.png": png_bytes(),
            "1.jpg": png_bytes(),
            "__MACOSX/._1.jpg": b"junk",
            ".hidden.png": png_bytes(),
            "info.txt": b"x",
            "sub/": b"",
        }
    )
    assert [p.name for p in extract_archive(data, **LIMITS)] == ["1.jpg", "2.png", "10.png"]


def test_extract_rejects_bad_inputs() -> None:
    with pytest.raises(UploadError, match="Corrupt"):
        extract_archive(b"not zip", **LIMITS)
    with pytest.raises(UploadError, match="contains no images"):
        extract_archive(make_zip({"a.txt": b"x"}), **LIMITS)
    with pytest.raises(UploadError, match="Not a valid image"):
        extract_archive(make_zip({"a.png": b"palsu"}), **LIMITS)
    with pytest.raises(UploadError, match="too large"):
        extract_archive(make_zip({"a.png": png_bytes(size=(500, 500))}), max_total_bytes=100, max_pages=10)
    with pytest.raises(UploadError, match="Too many"):
        extract_archive(make_zip({f"{i}.png": png_bytes() for i in range(3)}), max_total_bytes=10**7, max_pages=2)


def test_collect_pages_mixed() -> None:
    files = [("b10.png", png_bytes()), ("b2.png", png_bytes()), ("a.cbz", make_zip({"2.png": png_bytes(), "1.png": png_bytes()}))]
    assert [p.name for p in collect_pages(files, **LIMITS)] == ["1.png", "2.png", "b2.png", "b10.png"]
    with pytest.raises(UploadError, match="Unsupported"):
        collect_pages([("x.pdf", b"%PDF")], **LIMITS)
    with pytest.raises(UploadError, match="No files"):
        collect_pages([], **LIMITS)


def test_storage_paths(tmp_path: Path) -> None:
    st = Storage(tmp_path)
    (page,) = collect_pages([("a.png", png_bytes())], **LIMITS)
    rel = st.save_original("job1", 1, page)
    assert rel == "jobs/job1/original/0001.png" and st.exists(rel)
    assert st.read(rel) == page.data
    with pytest.raises(ValueError):
        st.abs("../luar.txt")
    st.delete_job("job1")
    assert not st.exists(rel)


def test_natural_sort_mixed_names() -> None:
    # Mixed names
    assert natural_sorted(["cover.png", "2.png", "10.png", "1.png"]) == ["1.png", "2.png", "10.png", "cover.png"]
    pages = collect_pages([("cover.png", png_bytes()), ("001.png", png_bytes())], **LIMITS)
    assert [p.name for p in pages] == ["001.png", "cover.png"]


def test_rejects_other_formats_behind_image_extension() -> None:
    eps = b"%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 10 10\n%%EndComments\nshowpage\n"
    with pytest.raises(UploadError):
        collect_pages([("page.png", eps)], **LIMITS)
    with pytest.raises(UploadError):
        collect_pages([("page.png", b"\x89PNG\r\n\x1a\nbroken")], **LIMITS)


def test_archives_share_one_extraction_budget() -> None:
    page = png_bytes(size=(200, 200))
    archive = make_zip({"1.png": page})
    with pytest.raises(UploadError):
        collect_pages([("a.zip", archive), ("b.zip", archive)], max_total_bytes=len(archive) * 2, max_pages=1)
    with pytest.raises(UploadError):
        collect_pages([("a.zip", archive), ("b.zip", archive)], max_total_bytes=int(len(page) * 1.5), max_pages=10)


def test_multi_picture_jpeg_is_accepted() -> None:
    buf = io.BytesIO()
    frame = Image.new("RGB", (20, 30), "white")
    frame.save(buf, format="MPO", save_all=True, append_images=[Image.new("RGB", (20, 30), "black")])
    assert len(collect_pages([("camera.jpg", buf.getvalue())], **LIMITS)) == 1


def test_pixel_limit_is_strict(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 500)
    with pytest.raises(UploadError):
        collect_pages([("big.png", png_bytes(size=(30, 20)))], **LIMITS)  # 600 px
    assert collect_pages([("ok.png", png_bytes(size=(20, 20)))], **LIMITS)


def test_page_pixel_limit_is_checked_before_decoding(monkeypatch: pytest.MonkeyPatch) -> None:
    # A real long webtoon strip (800x20000 = 16 MP) passes the default limit
    assert collect_pages([("long.png", png_bytes(size=(800, 20_000)))], **LIMITS)
    with pytest.raises(UploadError, match=r"too large: big.png \(30x20 px; limit 0.0005 million pixels\)"):
        collect_pages([("big.png", png_bytes(size=(30, 20)))], **LIMITS, max_pixels=500)
    archive = make_zip({"1.png": png_bytes(size=(30, 20))})
    with pytest.raises(UploadError, match="too large"):
        collect_pages([("a.cbz", archive)], **LIMITS, max_pixels=500)
    assert collect_pages([("ok.png", png_bytes(size=(20, 20)))], **LIMITS, max_pixels=500)

    def no_decode(self: Image.Image) -> None:
        raise AssertionError("decoded")

    monkeypatch.setattr(Image.Image, "verify", no_decode)
    with pytest.raises(UploadError, match="too large"):  # rejected from the header alone
        collect_pages([("big.png", png_bytes(size=(30, 20)))], **LIMITS, max_pixels=500)


def test_storage_delete_stays_inside_root(tmp_path: Path) -> None:
    storage = Storage(tmp_path / "s")
    outside = tmp_path / "secret.txt"
    outside.write_text("x")
    with pytest.raises(ValueError):
        storage.delete("../secret.txt")
    assert outside.exists()
    storage.delete("jobs/none/missing.png")  # no error


def noisy_png(size: tuple[int, int] = (300, 400)) -> bytes:
    buf = io.BytesIO()
    Image.effect_noise(size, 40).convert("RGB").save(buf, format="PNG")
    return buf.getvalue()


def test_encode_result_formats() -> None:
    from app.services.storage import encode_result

    png = noisy_png()
    assert encode_result(png, "png", 85) == (png, ".png")
    webp, ext = encode_result(png, "webp", 85)
    assert ext == ".webp" and len(webp) < len(png)
    assert Image.open(io.BytesIO(webp)).size == (300, 400)
    jpg, ext = encode_result(png, "jpeg", 85)
    assert ext == ".jpg" and len(jpg) < len(png)


def test_encode_result_never_grows() -> None:
    from app.services.storage import encode_result

    for raw in (png_bytes("white", (8, 8)), png_bytes("white", (600, 800)), noisy_png()):
        assert len(encode_result(raw, "webp", 100)[0]) <= len(raw)


def test_encode_result_tall_strip_falls_back_to_jpeg() -> None:
    from app.services.storage import encode_result

    buf = io.BytesIO()
    Image.effect_noise((64, 17000), 60).convert("RGB").save(buf, format="PNG")
    data, ext = encode_result(buf.getvalue(), "webp", 85)
    assert ext == ".jpg" and Image.open(io.BytesIO(data)).size == (64, 17000)


def test_match_size_restores_resolution() -> None:
    from app.services.storage import match_size

    png = png_bytes("white", (40, 60))
    assert match_size(png, (40, 60)) is png
    assert Image.open(io.BytesIO(match_size(png, (80, 120)))).size == (80, 120)


@pytest.mark.parametrize("fmt", ["webp", "jpeg", "png"])
def test_encode_result_keeps_resolution(fmt: str) -> None:
    from app.services.storage import encode_result

    for size in ((301, 457), (1400, 2000)):
        data, _ = encode_result(noisy_png(size), fmt, 90)
        assert Image.open(io.BytesIO(data)).size == size
