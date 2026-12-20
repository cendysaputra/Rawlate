"""Daily LLM page quota."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from sqlmodel import Session

from app.config import Settings
from app.models import UsageDay


def quota_day(at: datetime, reset_hour: int) -> str:
    return (at.astimezone(timezone.utc) - timedelta(hours=reset_hour)).date().isoformat()


def next_reset(at: datetime, reset_hour: int) -> datetime:
    at = at.astimezone(timezone.utc)
    reset = at.replace(hour=reset_hour, minute=0, second=0, microsecond=0)
    return reset if reset > at else reset + timedelta(days=1)


def used_today(session: Session, settings: Settings, at: datetime | None = None) -> int:
    row = session.get(UsageDay, quota_day(at or datetime.now(timezone.utc), settings.daily_reset_hour_utc))
    return row.llm_pages if row else 0


def record_llm_page(session: Session, settings: Settings, at: datetime | None = None) -> None:
    """Count one LLM page (no commit)."""
    day = quota_day(at or datetime.now(timezone.utc), settings.daily_reset_hour_utc)
    row = session.get(UsageDay, day) or UsageDay(day=day)
    row.llm_pages += 1
    session.add(row)


def quota_status(session: Session, settings: Settings, at: datetime | None = None) -> dict[str, Any]:
    at = at or datetime.now(timezone.utc)
    used = used_today(session, settings, at)
    limit = settings.daily_page_limit
    return {
        "daily_limit": limit,
        "used_today": used,
        "remaining": max(limit - used, 0) if limit else None,
        "exhausted": bool(limit) and used >= limit,
        "resets_at": next_reset(at, settings.daily_reset_hour_utc).isoformat(),
    }


def mark_waiting(job_data: dict[str, Any], status: dict[str, Any]) -> dict[str, Any]:
    """Active job held by the daily limit."""
    if status["exhausted"] and job_data["status"] in ("queued", "processing") and job_data.get("stage") == "translating":
        job_data["quota_wait_until"] = status["resets_at"]
    return job_data


def quota_exhausted(session: Session, settings: Settings) -> bool:
    return bool(settings.daily_page_limit) and used_today(session, settings) >= settings.daily_page_limit


def reserve_reached(session: Session, settings: Settings) -> bool:
    """Few pages left today: chapters made ahead wait, the rest stays for chapters being read."""
    limit = settings.daily_page_limit
    if not limit:
        return False
    return limit - used_today(session, settings) <= settings.prefetch_quota_reserve
