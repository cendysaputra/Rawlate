"""Model SQLite (SQLModel)."""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import UniqueConstraint
from sqlmodel import Field, SQLModel


def _now() -> datetime:
    return datetime.now(timezone.utc)


class Title(SQLModel, table=True):
    """Comic title."""

    id: int | None = Field(default=None, primary_key=True)
    name: str = Field(index=True, unique=True)
    source_lang: str | None = Field(default=None, description="ja, ko, zh, en")
    created_at: datetime = Field(default_factory=_now)


class GlossaryEntry(SQLModel, table=True):
    """Glossary term."""

    __table_args__ = (UniqueConstraint("title_id", "source"),)

    id: int | None = Field(default=None, primary_key=True)
    title_id: int = Field(foreign_key="title.id", index=True)
    source: str = Field(description="Source text, e.g. 先輩")
    target: str = Field(description="Fixed translation, e.g. Senpai")
    note: str | None = Field(default=None, description="Optional context note")
    auto: bool = Field(default=False, description="Learned from translations, not set by the user")
    hits: int = Field(default=0, description="Pages the term was seen on")
    created_at: datetime = Field(default_factory=_now)
    updated_at: datetime | None = Field(default=None)


class Job(SQLModel, table=True):
    """Translation job (chapter)."""

    id: str = Field(primary_key=True, description="uuid hex")
    name: str = Field(description="Chapter name")
    title_id: int | None = Field(default=None, foreign_key="title.id", index=True)
    source: str = Field(default="upload", description="upload | browser | share | link")
    source_url: str | None = Field(default=None, description="Source page URL")
    options_json: str = Field(description="TranslationOptions + font, JSON")
    status: str = Field(default="queued", index=True, description="queued | processing | done | failed")
    total_pages: int = 0
    done_pages: int = 0
    failed_pages: int = 0
    error: str | None = None
    stage: str | None = Field(default=None, description="fetching | downloading while a link is fetched")
    fetch_error: str | None = Field(default=None, description="Why a link fetch failed")
    prefetch: bool = Field(
        default=False,
        description="Made ahead for the next chapter and not opened yet",
        sa_column_kwargs={"server_default": "0"},
    )
    next_url: str | None = Field(default=None, description="Next chapter link seen on the page")
    created_at: datetime = Field(default_factory=_now, index=True)
    updated_at: datetime = Field(default_factory=_now)


class Page(SQLModel, table=True):
    __table_args__ = (UniqueConstraint("job_id", "index"),)

    id: int | None = Field(default=None, primary_key=True)
    job_id: str = Field(foreign_key="job.id", index=True)
    index: int = Field(description="1-based page number")
    original_name: str
    original_path: str = Field(description="Relative to storage")
    result_path: str | None = Field(default=None, description="Relative to storage")
    image_hash: str = Field(index=True)
    status: str = Field(default="queued", description="queued | processing | done | failed")
    error: str | None = None
    regions_json: str | None = Field(default=None, description="Regions in reading order")
    seconds: float | None = None
    from_cache: bool = False
    edited: bool = False
    rerender: bool = Field(default=False, description="Re-render queued (no LLM)")
    edit_count: int = 0
    retry_at: datetime | None = Field(default=None, description="Deferred (LLM 429) until")
    deferrals: int = 0
    overlay_json: str | None = Field(default=None, description="Text boxes shown before the render")
    spans_json: str | None = Field(default=None, description="Source images of a stitched strip")


class UsageDay(SQLModel, table=True):
    """Pages sent to the LLM per quota day."""

    day: str = Field(primary_key=True, description="YYYY-MM-DD, shifted by DAILY_RESET_HOUR_UTC")
    llm_pages: int = 0


class PageCache(SQLModel, table=True):
    """Cached page result."""

    key: str = Field(primary_key=True)
    result_path: str
    regions_json: str
    terms_json: str | None = Field(default=None, description="Glossary terms on the page when it was translated")
    size_bytes: int = Field(default=0, description="Result file size")
    hits: int = Field(default=0, description="Times the result was reused")
    created_at: datetime = Field(default_factory=_now)
    last_used_at: datetime | None = Field(default=None, index=True)
