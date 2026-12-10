"""Model SQLite (SQLModel)."""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import UniqueConstraint
from sqlmodel import Field, SQLModel


def _now() -> datetime:
    return datetime.now(timezone.utc)


class Title(SQLModel, table=True):
    """Satu judul manga/manhwa/manhua. Glosarium menempel ke sini."""

    id: int | None = Field(default=None, primary_key=True)
    name: str = Field(index=True, unique=True)
    source_lang: str | None = Field(default=None, description="ja, ko, zh, en")
    created_at: datetime = Field(default_factory=_now)


class GlossaryEntry(SQLModel, table=True):
    """Istilah/nama yang harus diterjemahkan konsisten untuk satu judul."""

    __table_args__ = (UniqueConstraint("title_id", "source"),)

    id: int | None = Field(default=None, primary_key=True)
    title_id: int = Field(foreign_key="title.id", index=True)
    source: str = Field(description="Teks di bahasa sumber, mis. 先輩 atau 김민수")
    target: str = Field(description="Terjemahan baku, mis. Senpai atau Kim Min-su")
    note: str | None = Field(default=None, description="Konteks opsional, mis. 'tokoh utama, laki-laki'")
    created_at: datetime = Field(default_factory=_now)


class Job(SQLModel, table=True):
    """Satu chapter / kumpulan halaman yang diterjemahkan."""

    id: str = Field(primary_key=True, description="uuid hex")
    name: str = Field(description="Nama chapter (dari nama file atau isian pengguna)")
    title_id: int | None = Field(default=None, foreign_key="title.id", index=True)
    source: str = Field(default="upload", description="upload | browser | share")
    source_url: str | None = Field(default=None, description="URL halaman web asal (mode browser)")
    options_json: str = Field(description="TranslationOptions + font, JSON")
    status: str = Field(default="queued", index=True, description="queued | processing | done | failed")
    total_pages: int = 0
    done_pages: int = 0
    failed_pages: int = 0
    error: str | None = None
    created_at: datetime = Field(default_factory=_now, index=True)
    updated_at: datetime = Field(default_factory=_now)


class Page(SQLModel, table=True):
    __table_args__ = (UniqueConstraint("job_id", "index"),)

    id: int | None = Field(default=None, primary_key=True)
    job_id: str = Field(foreign_key="job.id", index=True)
    index: int = Field(description="Nomor halaman, mulai 1")
    original_name: str
    original_path: str = Field(description="Relatif terhadap folder storage")
    result_path: str | None = Field(default=None, description="Relatif terhadap folder storage")
    image_hash: str = Field(index=True)
    status: str = Field(default="queued", description="queued | processing | done | failed")
    error: str | None = None
    regions_json: str | None = Field(default=None, description="[{id, text, translation}] urutan baca")
    seconds: float | None = None
    from_cache: bool = False
    edited: bool = False
    rerender: bool = Field(default=False, description="Antre render ulang dengan terjemahan tersimpan (tanpa LLM)")
    edit_count: int = 0


class PageCache(SQLModel, table=True):
    """Hasil per (hash gambar + opsi terjemahan), supaya halaman sama tidak diterjemahkan dua kali."""

    key: str = Field(primary_key=True)
    result_path: str
    regions_json: str
    created_at: datetime = Field(default_factory=_now)
