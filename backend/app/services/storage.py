"""Page files and storage."""

from __future__ import annotations

import hashlib
import io
import re
import shutil
import warnings
import zipfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from PIL import Image, UnidentifiedImageError, features


def _avif_supported() -> bool:
    try:
        return bool(features.check("avif"))
    except Exception:  # noqa: BLE001
        return False


# AVIF when this Pillow can decode it
AVIF = _avif_supported()
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"} | ({".avif"} if AVIF else set())
ARCHIVE_EXTS = {".cbz", ".zip"}
# Allowed decoders
IMAGE_FORMATS = ("JPEG", "PNG", "WEBP", "BMP", "GIF") + (("AVIF",) if AVIF else ())
# Decompression bomb guard (hard limit for every decode)
Image.MAX_IMAGE_PIXELS = 200_000_000
# Default page limit (Settings.max_image_megapixels), checked from the header before decoding
DEFAULT_MAX_PAGE_PIXELS = 50_000_000
# Encoder size limits
WEBP_MAX_SIDE = 16383
JPEG_MAX_SIDE = 65500


def open_image(data: bytes) -> Image.Image:
    """Open allowed formats."""
    return Image.open(io.BytesIO(data), formats=IMAGE_FORMATS)


def match_size(png: bytes, size: tuple[int, int]) -> bytes:
    """Keep original resolution."""
    with open_image(png) as img:
        if img.size == size:
            return png
        buf = io.BytesIO()
        img.convert("RGB").resize(size, Image.LANCZOS).save(buf, format="PNG")
    return buf.getvalue()


def encode_result(png: bytes, fmt: str, quality: int) -> tuple[bytes, str]:
    """Compress result image."""
    if fmt == "png":
        return png, ".png"
    with open_image(png) as img:
        side = max(img.size)
        if fmt == "webp" and side > WEBP_MAX_SIDE:
            fmt = "jpeg"
        if fmt == "jpeg" and side > JPEG_MAX_SIDE:
            return png, ".png"
        buf = io.BytesIO()
        if fmt == "webp":
            img.convert("RGB").save(buf, format="WEBP", quality=quality, method=4)
        else:
            img.convert("RGB").save(buf, format="JPEG", quality=quality, optimize=True)
    data = buf.getvalue()
    if len(data) >= len(png):  # keep smaller
        return png, ".png"
    return data, ".webp" if fmt == "webp" else ".jpg"


class UploadError(ValueError):
    """Invalid upload."""


@dataclass
class PageFile:
    name: str
    data: bytes
    ext: str  # lowercase, with dot
    # (source index, source y, own y, height) per source image
    spans: list[tuple[int, int, int, int]] | None = None


def natural_key(name: str) -> list[tuple[int, int, str]]:
    """Natural sort key."""
    parts: list[tuple[int, int, str]] = []
    for chunk in re.split(r"(\d+)", name.lower()):
        if chunk.isdigit():
            parts.append((0, int(chunk), ""))
        elif chunk:
            parts.append((1, 0, chunk))
    return parts


def natural_sorted(names: list[str]) -> list[str]:
    return sorted(names, key=natural_key)


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def validate_image(data: bytes, name: str, *, max_pixels: int = DEFAULT_MAX_PAGE_PIXELS) -> None:
    size = (0, 0)
    try:
        with warnings.catch_warnings():
            # Strict pixel limit
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with open_image(data) as img:
                size = img.size  # from the header
                if size[0] * size[1] <= max_pixels:
                    img.verify()
    except (UnidentifiedImageError, Image.DecompressionBombWarning, Image.DecompressionBombError) as e:
        raise UploadError(f"Not a valid image: {name}") from e
    except Exception as e:  # noqa: BLE001
        raise UploadError(f"Not a valid image: {name}") from e
    if size[0] * size[1] > max_pixels:
        raise UploadError(
            f"Image too large: {name} ({size[0]}x{size[1]} px; limit {max_pixels / 1_000_000:g} million pixels)"
        )


def _is_junk(path: PurePosixPath) -> bool:
    return any(part.startswith(".") or part == "__MACOSX" for part in path.parts)


def extract_archive(
    data: bytes, *, max_total_bytes: int, max_pages: int, max_pixels: int = DEFAULT_MAX_PAGE_PIXELS
) -> list[PageFile]:
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as e:
        raise UploadError("Corrupt or non-ZIP CBZ/ZIP file") from e

    with zf:
        if any(i.flag_bits & 0x1 for i in zf.infolist()):
            raise UploadError("Password-protected archives are not supported")
        infos = [
            i
            for i in zf.infolist()
            if not i.is_dir()
            and not _is_junk(PurePosixPath(i.filename))
            and PurePosixPath(i.filename).suffix.lower() in IMAGE_EXTS
        ]
        if not infos:
            raise UploadError("Archive contains no images")
        if len(infos) > max_pages:
            raise UploadError(f"Too many pages ({len(infos)} > {max_pages})")
        if sum(i.file_size for i in infos) > max_total_bytes:
            raise UploadError("Archive too large when extracted")

        by_name = {i.filename: i for i in infos}
        pages: list[PageFile] = []
        for name in natural_sorted(list(by_name)):
            info = by_name[name]
            try:
                content = zf.read(info)
            except (zipfile.BadZipFile, OSError, RuntimeError, NotImplementedError, EOFError) as e:
                raise UploadError(f"Cannot read {name} from the archive") from e
            validate_image(content, name, max_pixels=max_pixels)
            pages.append(PageFile(name=PurePosixPath(name).name, data=content, ext=PurePosixPath(name).suffix.lower()))
        return pages


def collect_pages(
    files: list[tuple[str, bytes]], *, max_total_bytes: int, max_pages: int, max_pixels: int = DEFAULT_MAX_PAGE_PIXELS
) -> list[PageFile]:
    """Collect ordered pages."""
    if not files:
        raise UploadError("No files uploaded")
    if sum(len(d) for _, d in files) > max_total_bytes:
        raise UploadError("Total upload too large")

    pages: list[PageFile] = []
    for name, data in sorted(files, key=lambda f: natural_key(f[0])):
        ext = PurePosixPath(name).suffix.lower()
        if ext in ARCHIVE_EXTS:
            # Shared budget
            used = sum(len(p.data) for p in pages)
            if used >= max_total_bytes or len(pages) >= max_pages:
                raise UploadError("Upload too large when extracted")
            pages.extend(
                extract_archive(
                    data,
                    max_total_bytes=max_total_bytes - used,
                    max_pages=max_pages - len(pages),
                    max_pixels=max_pixels,
                )
            )
        elif ext in IMAGE_EXTS:
            validate_image(data, name, max_pixels=max_pixels)
            pages.append(PageFile(name=PurePosixPath(name).name, data=data, ext=ext))
        else:
            raise UploadError(f"Unsupported format: {name} (use JPG/PNG/WEBP or CBZ/ZIP)")
    if len(pages) > max_pages:
        raise UploadError(f"Too many pages ({len(pages)} > {max_pages})")
    return pages


class Storage:
    """Jobs and cache."""

    def __init__(self, root: Path) -> None:
        self.root = root
        (root / "jobs").mkdir(parents=True, exist_ok=True)
        (root / "cache").mkdir(parents=True, exist_ok=True)

    def abs(self, rel: str) -> Path:
        path = (self.root / rel).resolve()
        if not path.is_relative_to(self.root.resolve()):
            raise ValueError("Path outside storage")
        return path

    def job_dir(self, job_id: str) -> Path:
        return self.root / "jobs" / job_id

    def save_original(self, job_id: str, index: int, page: PageFile) -> str:
        rel = f"jobs/{job_id}/original/{index:04d}{page.ext}"
        self._write(rel, page.data)
        return rel

    def save_result(self, job_id: str, index: int, data: bytes, ext: str = ".png", *, suffix: str = "") -> str:
        rel = f"jobs/{job_id}/result/{index:04d}{suffix}{ext}"
        self._write(rel, data)
        return rel

    def save_cache(self, key: str, data: bytes, ext: str = ".png") -> str:
        rel = f"cache/{key}{ext}"
        self._write(rel, data)
        return rel

    def read(self, rel: str) -> bytes:
        return self.abs(rel).read_bytes()

    def exists(self, rel: str | None) -> bool:
        return bool(rel) and self.abs(rel).is_file()  # type: ignore[arg-type]

    def delete(self, rel: str) -> None:
        self.abs(rel).unlink(missing_ok=True)

    def delete_job(self, job_id: str) -> None:
        shutil.rmtree(self.job_dir(job_id), ignore_errors=True)

    def _write(self, rel: str, data: bytes) -> None:
        path = self.abs(rel)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(path)
