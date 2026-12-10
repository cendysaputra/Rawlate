"""File halaman: ekstraksi CBZ/ZIP, urutan natural, validasi gambar, path penyimpanan."""

from __future__ import annotations

import hashlib
import io
import re
import shutil
import zipfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from PIL import Image, UnidentifiedImageError

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"}
ARCHIVE_EXTS = {".cbz", ".zip"}
# Jaga-jaga terhadap gambar raksasa (decompression bomb); webtoon panjang tetap muat.
Image.MAX_IMAGE_PIXELS = 200_000_000


class UploadError(ValueError):
    """Upload tidak valid; pesan ditampilkan ke pengguna."""


@dataclass
class PageFile:
    name: str
    data: bytes
    ext: str  # termasuk titik, huruf kecil


def natural_key(name: str) -> list[int | str]:
    """'page2' < 'page10'. Bandingkan per bagian folder, lalu angka sebagai angka."""
    parts: list[int | str] = []
    for chunk in re.split(r"(\d+)", name.lower()):
        if chunk.isdigit():
            parts.append(int(chunk))
        elif chunk:
            parts.append(chunk)
    return parts


def natural_sorted(names: list[str]) -> list[str]:
    return sorted(names, key=natural_key)


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def validate_image(data: bytes, name: str) -> None:
    try:
        with Image.open(io.BytesIO(data)) as img:
            img.verify()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as e:
        raise UploadError(f"Bukan gambar yang valid: {name}") from e


def _is_junk(path: PurePosixPath) -> bool:
    return any(part.startswith(".") or part == "__MACOSX" for part in path.parts)


def extract_archive(data: bytes, *, max_total_bytes: int, max_pages: int) -> list[PageFile]:
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as e:
        raise UploadError("File CBZ/ZIP rusak atau bukan arsip ZIP") from e

    with zf:
        infos = [
            i
            for i in zf.infolist()
            if not i.is_dir()
            and not _is_junk(PurePosixPath(i.filename))
            and PurePosixPath(i.filename).suffix.lower() in IMAGE_EXTS
        ]
        if not infos:
            raise UploadError("Arsip tidak berisi gambar")
        if len(infos) > max_pages:
            raise UploadError(f"Terlalu banyak halaman ({len(infos)} > {max_pages})")
        if sum(i.file_size for i in infos) > max_total_bytes:
            raise UploadError("Isi arsip terlalu besar setelah diekstrak")

        by_name = {i.filename: i for i in infos}
        pages: list[PageFile] = []
        for name in natural_sorted(list(by_name)):
            info = by_name[name]
            content = zf.read(info)
            validate_image(content, name)
            pages.append(PageFile(name=PurePosixPath(name).name, data=content, ext=PurePosixPath(name).suffix.lower()))
        return pages


def collect_pages(
    files: list[tuple[str, bytes]], *, max_total_bytes: int, max_pages: int
) -> list[PageFile]:
    """Gabungkan upload (gambar lepas dan/atau arsip) jadi daftar halaman berurutan.

    Gambar lepas diurutkan natural berdasarkan nama file. Arsip disisipkan di posisi namanya,
    dan halaman di dalamnya diurutkan natural.
    """
    if not files:
        raise UploadError("Tidak ada file yang diupload")
    if sum(len(d) for _, d in files) > max_total_bytes:
        raise UploadError("Total upload terlalu besar")

    pages: list[PageFile] = []
    for name, data in sorted(files, key=lambda f: natural_key(f[0])):
        ext = PurePosixPath(name).suffix.lower()
        if ext in ARCHIVE_EXTS:
            pages.extend(extract_archive(data, max_total_bytes=max_total_bytes, max_pages=max_pages))
        elif ext in IMAGE_EXTS:
            validate_image(data, name)
            pages.append(PageFile(name=PurePosixPath(name).name, data=data, ext=ext))
        else:
            raise UploadError(f"Format tidak didukung: {name} (pakai JPG/PNG/WEBP atau CBZ/ZIP)")
    if len(pages) > max_pages:
        raise UploadError(f"Terlalu banyak halaman ({len(pages)} > {max_pages})")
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
            raise ValueError("Path di luar folder storage")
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

    def delete_job(self, job_id: str) -> None:
        shutil.rmtree(self.job_dir(job_id), ignore_errors=True)

    def _write(self, rel: str, data: bytes) -> None:
        path = self.abs(rel)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(path)
