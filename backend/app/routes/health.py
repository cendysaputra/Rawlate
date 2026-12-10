from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends
from sqlmodel import Session, col, func, select

from app.config import Settings
from app.models import Page
from app.routes.deps import get_app_settings, get_db, get_worker
from app.services.worker import Worker

router = APIRouter(tags=["health"])


@router.get("/health")
def health(
    session: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_app_settings)],
    worker: Annotated[Worker, Depends(get_worker)],
) -> dict[str, Any]:
    from app.main import VERSION, gpu_info

    queued = session.exec(
        select(func.count()).select_from(Page).where((Page.status == "queued") | (col(Page.rerender).is_(True)))
    ).one()
    return {
        "status": "ok",
        "version": VERSION,
        "gpu": gpu_info() | {"enabled": settings.use_gpu},
        "llm": {"provider": settings.llm_provider, "model": settings.llm_model},
        "queue": {
            "pending_pages": queued,
            "current": {"job_id": worker.current[0], "page": worker.current[1]} if worker.current else None,
        },
        "auth_configured": bool(settings.api_key),
    }
