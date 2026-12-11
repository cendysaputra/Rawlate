"""Panelingo FastAPI backend.

Run:  uvicorn app.main:app --host 0.0.0.0 --port 8000
"""

from __future__ import annotations

import logging
import secrets
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from functools import lru_cache
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.engine import Engine

from app.config import Settings, get_settings
from app.db import get_engine
from app.pipeline.processor import EngineProcessor, PageProcessor
from app.services.storage import Storage
from app.services.worker import Worker

logger = logging.getLogger("panelingo")

VERSION = "0.2.0"


@lru_cache
def gpu_info() -> dict[str, Any]:
    try:
        import torch
    except ImportError:
        return {"available": False, "name": None}
    if torch.cuda.is_available():
        return {"available": True, "name": torch.cuda.get_device_name(0)}
    if torch.backends.mps.is_available():
        return {"available": True, "name": "Apple MPS"}
    return {"available": False, "name": None}


def require_api_key(request: Request, x_api_key: str | None = Header(default=None)) -> None:
    settings: Settings = request.app.state.settings
    if not settings.api_key:
        raise HTTPException(503, "API_KEY is not set in backend/.env")
    # Bytes: compare_digest raises TypeError on non-ASCII str
    if not x_api_key or not secrets.compare_digest(x_api_key.encode("utf-8"), settings.api_key.encode("utf-8")):
        raise HTTPException(401, "Missing or invalid X-API-Key")


def create_app(
    settings: Settings | None = None,
    *,
    processor: PageProcessor | None = None,
    db: Engine | None = None,
    start_worker: bool = True,
) -> FastAPI:
    settings = settings or get_settings()
    db = db or get_engine(settings.database_url)
    storage = Storage(settings.storage_dir)
    worker = Worker(db, storage, processor or EngineProcessor(settings), settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        if not settings.api_key:
            logger.warning("API_KEY is empty: every endpoint except /health will be rejected.")
        if start_worker:
            worker.start()
        yield
        if start_worker:
            worker.stop()

    app = FastAPI(title="Panelingo", version=VERSION, lifespan=lifespan)
    app.state.settings = settings
    app.state.db = db
    app.state.storage = storage
    app.state.worker = worker

    origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
    if origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=origins,
            allow_methods=["*"],
            allow_headers=["*"],
        )

    from app.routes import glossary, health, jobs, library

    app.include_router(health.router)
    protected = [Depends(require_api_key)]
    app.include_router(jobs.router, dependencies=protected)
    app.include_router(library.router, dependencies=protected)
    app.include_router(glossary.router, dependencies=protected)
    return app


def _default_app() -> FastAPI:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    return create_app()


# Lazy app instance
def __getattr__(name: str) -> Any:
    if name == "app":
        global app
        app = _default_app()
        return app
    raise AttributeError(name)
