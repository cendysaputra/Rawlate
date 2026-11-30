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
