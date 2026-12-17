from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlmodel import Session, col, func, select

from app.models import GlossaryEntry, Job, Title
from app.routes.deps import get_db
from app.services.glossary import (
    clear_learned,
    delete_entry,
    get_or_create_title,
    list_entries,
    merge_titles,
    upsert_entry,
)
from app.services.jobs import glossary_entry_to_dict

router = APIRouter(prefix="/titles", tags=["glossary"])
DB = Annotated[Session, Depends(get_db)]


class TitleIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    source_lang: str | None = Field(default=None, max_length=10)


class MergeIn(BaseModel):
    into: str = Field(min_length=1, max_length=200)


class EntryIn(BaseModel):
    source: str = Field(min_length=1, max_length=200)
    target: str = Field(min_length=1, max_length=200)
    note: str | None = Field(default=None, max_length=500)


def _load_title(session: Session, title_id: int) -> Title:
    title = session.get(Title, title_id)
    if title is None:
        raise HTTPException(404, "Title not found")
    return title


@router.get("")
def list_titles(session: DB) -> dict[str, Any]:
    titles = list(session.exec(select(Title).order_by(col(Title.name))))
    out = []
    for t in titles:
        n_terms = session.exec(select(func.count()).select_from(GlossaryEntry).where(GlossaryEntry.title_id == t.id)).one()
        n_jobs = session.exec(select(func.count()).select_from(Job).where(Job.title_id == t.id)).one()
        n_learned = session.exec(
            select(func.count()).select_from(GlossaryEntry).where(GlossaryEntry.title_id == t.id, GlossaryEntry.auto)
        ).one()
        out.append(
            {
                "id": t.id,
                "name": t.name,
                "source_lang": t.source_lang,
                "terms": n_terms,
                "learned": n_learned,
                "chapters": n_jobs,
            }
        )
    return {"items": out}


@router.post("", status_code=201)
def create_title(body: TitleIn, session: DB) -> dict[str, Any]:
    name = body.name.strip()
    if not name:
        raise HTTPException(422, "Title name must not be blank")
    t = get_or_create_title(session, name, body.source_lang)
    return {"id": t.id, "name": t.name, "source_lang": t.source_lang}


@router.post("/{title_id}/merge")
def merge_title(title_id: int, body: MergeIn, session: DB) -> dict[str, Any]:
    """Merge a series into another by name (Pustaka folders), glossary included."""
    source = _load_title(session, title_id)
    name = body.into.strip()
    if not name:
        raise HTTPException(422, "Series name must not be blank")
    target = get_or_create_title(session, name, source.source_lang)
    moved = merge_titles(session, source, target)
    return {"id": target.id, "name": target.name, "moved_chapters": moved}


@router.get("/{title_id}/glossary")
def get_glossary(title_id: int, session: DB) -> dict[str, Any]:
    title = _load_title(session, title_id)
    return {"title": title.name, "items": [glossary_entry_to_dict(e) for e in list_entries(session, title)]}


@router.put("/{title_id}/glossary")
def put_entry(title_id: int, body: EntryIn, session: DB) -> dict[str, Any]:
    """Upsert glossary term."""
    title = _load_title(session, title_id)
    source, target = body.source.strip(), body.target.strip()
    if not source or not target:
        raise HTTPException(422, "source and target must not be blank")
    entry = upsert_entry(session, title, source, target, (body.note or "").strip() or None)
    return glossary_entry_to_dict(entry)


@router.delete("/{title_id}/glossary")
def remove_learned(title_id: int, session: DB) -> dict[str, Any]:
    """Forget every learned term of a series; terms the user saved stay."""
    return {"deleted": clear_learned(session, _load_title(session, title_id))}


# Allow slashes
@router.delete("/{title_id}/glossary/{source:path}", status_code=204)
def remove_entry(title_id: int, source: str, session: DB) -> Response:
    title = _load_title(session, title_id)
    if not delete_entry(session, title, source):
        raise HTTPException(404, "Term not found")
    return Response(status_code=204)
