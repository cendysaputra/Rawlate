"""Shared route dependencies."""

from __future__ import annotations

from collections.abc import Iterator

from fastapi import HTTPException, Request
from sqlmodel import Session, select

from app.config import Settings
from app.models import Job, Page
from app.services.fetcher.runner import LinkFetcher
from app.services.storage import Storage
from app.services.worker import Worker


def get_db(request: Request) -> Iterator[Session]:
    with Session(request.app.state.db) as session:
        yield session


def get_storage(request: Request) -> Storage:
    return request.app.state.storage


def get_worker(request: Request) -> Worker:
    return request.app.state.worker


def get_fetcher(request: Request) -> LinkFetcher:
    return request.app.state.fetcher


def get_app_settings(request: Request) -> Settings:
    return request.app.state.settings


def load_job(session: Session, job_id: str) -> Job:
    job = session.get(Job, job_id)
    if job is None:
        raise HTTPException(404, "Job not found")
    return job


def load_page(session: Session, job_id: str, index: int) -> Page:
    load_job(session, job_id)
    page = session.exec(select(Page).where(Page.job_id == job_id, Page.index == index)).first()
    if page is None:
        raise HTTPException(404, "Page not found")
    return page
