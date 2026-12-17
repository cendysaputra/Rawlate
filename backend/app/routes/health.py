from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header
from sqlmodel import Session, col, func, select

from app.config import Settings
from app.models import Page
from app.routes.deps import get_app_settings, get_db, get_worker
from app.security import key_status
from app.services.diskinfo import storage_info
from app.services.jobs import cache_stats, prefetch_queue
from app.services.quota import quota_status
from app.services.worker import Worker

router = APIRouter(tags=["health"])


@router.get("/health")
def health(
    session: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_app_settings)],
    worker: Annotated[Worker, Depends(get_worker)],
    x_api_key: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    """Health check."""
    from app.main import VERSION, gpu_info

    data: dict[str, Any] = {"status": "ok", "version": VERSION, "auth_configured": settings.api_key_usable}
    if key_status(settings, x_api_key) != "ok":
        return data
    queued = session.exec(
        select(func.count()).select_from(Page).where((Page.status == "queued") | (col(Page.rerender).is_(True)))
    ).one()
    return data | {
        "gpu": gpu_info() | {"enabled": settings.use_gpu},
        "engine": {"backend": "modal", "modal_gpu": settings.modal_gpu}
        if type(worker.processor).__name__ == "ModalProcessor"
        else {"backend": "local"},
        "llm": {"provider": settings.llm_provider, "model": settings.llm_model},
        "queue": {
            "pending_pages": queued,
            "current": {"job_id": worker.current[0], "page": worker.current[1]} if worker.current else None,
        },
        "quota": quota_status(session, settings),
        "storage": storage_info(settings.storage_dir, settings.model_dir),
        "cache": cache_stats(session),
        "prefetch": {
            "enabled": settings.prefetch_enabled,
            "queued": prefetch_queue(session),
            "max_queued": settings.prefetch_max_queued,
        },
    }
