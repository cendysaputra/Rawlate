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

from PIL import Image, UnidentifiedImageError

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"}
ARCHIVE_EXTS = {".cbz", ".zip"}
# Only decoders for the accepted extensions (never EPS/PDF/etc. behind a .png name)
IMAGE_FORMATS = ("JPEG", "PNG", "WEBP", "BMP", "GIF")
# Decompression bomb guard
Image.MAX_IMAGE_PIXELS = 200_000_000


def open_image(data: bytes) -> Image.Image:
    """Open with the allowed decoders only."""
    return Image.open(io.BytesIO(data), formats=IMAGE_FORMATS)


class UploadError(ValueError):
    """Invalid upload."""


@dataclass
class PageFile:
    name: str
    data: bytes
    ext: str  # lowercase, with dot


def natural_key(name: str) -> list[tuple[int, int, str]]:
    """Natural sort key. Tagged tuples keep numbers and text comparable."""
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


def validate_image(data: bytes, name: str) -> None:
    try:
        with warnings.catch_warnings():
            # Reject at MAX_IMAGE_PIXELS, not at Pillow's 2x hard limit
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with open_image(data) as img:
                img.verify()
    except (UnidentifiedImageError, Image.DecompressionBombWarning, Image.DecompressionBombError) as e:
        raise UploadError(f"Not a valid image: {name}") from e
    except Exception as e:  # noqa: BLE001 - verify() raises SyntaxError, ValueError, struct.error, ...
        raise UploadError(f"Not a valid image: {name}") from e


def _is_junk(path: PurePosixPath) -> bool:
    return any(part.startswith(".") or part == "__MACOSX" for part in path.parts)


def extract_archive(data: bytes, *, max_total_bytes: int, max_pages: int) -> list[PageFile]:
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
            validate_image(content, name)
            pages.append(PageFile(name=PurePosixPath(name).name, data=content, ext=PurePosixPath(name).suffix.lower()))
        return pages


def collect_pages(
    files: list[tuple[str, bytes]], *, max_total_bytes: int, max_pages: int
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
            # One shared budget, so many small archives cannot each expand to the full limit
            used = sum(len(p.data) for p in pages)
            if used >= max_total_bytes or len(pages) >= max_pages:
                raise UploadError("Upload too large when extracted")
            pages.extend(
                extract_archive(data, max_total_bytes=max_total_bytes - used, max_pages=max_pages - len(pages))
            )
        elif ext in IMAGE_EXTS:
            validate_image(data, name)
            pages.append(PageFile(name=PurePosixPath(name).name, data=data, ext=ext))
        else:
            raise UploadError(f"Unsupported format: {name} (use JPG/PNG/WEBP or CBZ/ZIP)")
    if len(pages) > max_pages:
        raise UploadError(f"Too many pages ({len(pages)} > {max_pages})")
    return pages


class Storage:
    """Layout: jobs/<job_id>/original/0001.jpg, jobs/<job_id>/result/0001.png, cache/<key>.png"""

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

    def save_result(self, job_id: str, index: int, png: bytes, *, suffix: str = "") -> str:
        rel = f"jobs/{job_id}/result/{index:04d}{suffix}.png"
        self._write(rel, png)
        return rel

    def save_cache(self, key: str, png: bytes) -> str:
        rel = f"cache/{key}.png"
        self._write(rel, png)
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
