from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, col, select

from app.config import Settings
from app.models import Job, Title
from app.pipeline.processor import available_fonts
from app.routes.deps import get_app_settings, get_db
from app.services.jobs import job_to_dict
from app.services.quota import mark_waiting, quota_status
from app.services.urls import normalize_source_url

router = APIRouter(tags=["library"])


@router.get("/library")
def library(
    session: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_app_settings)],
    status: Annotated[str | None, Query(description="queued | processing | done | failed")] = None,
    title: Annotated[str | None, Query(description="Filter by title")] = None,
    source_url: Annotated[str | None, Query(description="Filter by source URL")] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict[str, Any]:
    """List chapters, newest first."""
    query = select(Job).order_by(col(Job.created_at).desc())
    if status:
        query = query.where(Job.status == status)
    if source_url:
        query = query.where(Job.source_url == normalize_source_url(source_url))
    if title:
        query = query.join(Title, col(Title.id) == col(Job.title_id)).where(Title.name == title)
    jobs = list(session.exec(query.offset(offset).limit(limit)))
    items = []
    quota = quota_status(session, settings)
    for job in jobs:
        data = job_to_dict(session, job)
        data["cover"] = f"/jobs/{job.id}/pages/1/original"
        items.append(mark_waiting(data, quota))
    return {"items": items, "count": len(items), "offset": offset}


@router.get("/fonts")
def fonts() -> dict[str, list[str]]:
    """Available fonts."""
    return {"fonts": sorted(available_fonts())}
