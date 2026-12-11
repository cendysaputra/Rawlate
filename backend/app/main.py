"""Panelingo FastAPI backend.

Run:  uvicorn app.main:app --host 0.0.0.0 --port 8000
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from functools import lru_cache
from typing import Any

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.engine import Engine

from app.config import Settings, get_settings
from app.db import get_engine
from app.pipeline.processor import EngineProcessor, PageProcessor
from app.security import ApiGuard, key_status
from app.services.fetcher.runner import LinkFetcher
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
    """Route key check."""
    status = key_status(request.app.state.settings, x_api_key)
    if status == "unset":
        raise HTTPException(503, "API_KEY is not set in backend/.env (or is still the example value)")
    if status == "invalid":
        raise HTTPException(401, "Missing or invalid X-API-Key")


def create_app(
    settings: Settings | None = None,
    *,
    processor: PageProcessor | None = None,
    db: Engine | None = None,
    start_worker: bool = True,
    fetch_transport: Callable[[], httpx.AsyncBaseTransport] | None = None,
) -> FastAPI:
    settings = settings or get_settings()
    db = db or get_engine(settings.database_url)
    storage = Storage(settings.storage_dir)
    worker = Worker(db, storage, processor or EngineProcessor(settings), settings)
    fetcher = LinkFetcher(db, storage, settings, worker.wake, fetch_transport)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        if not settings.api_key_usable:
            logger.warning("API_KEY is empty or still the example value: every endpoint except /health is rejected.")
        elif len(settings.api_key) < 16:
            logger.warning("API_KEY is short; use a long random value (e.g. `openssl rand -hex 32`).")
        fetcher.recover()
        if start_worker:
            worker.start()
        yield
        if start_worker:
            worker.stop()

    docs = settings.enable_docs
    app = FastAPI(
        title="Panelingo",
        version=VERSION,
        lifespan=lifespan,
        docs_url="/docs" if docs else None,
        redoc_url="/redoc" if docs else None,
        openapi_url="/openapi.json" if docs else None,
    )
    app.state.settings = settings
    app.state.db = db
    app.state.storage = storage
    app.state.worker = worker
    app.state.fetcher = fetcher

    # Inside CORS
    app.add_middleware(ApiGuard, settings=settings)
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
