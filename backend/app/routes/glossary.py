from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlmodel import Session, col, func, select

from app.models import GlossaryEntry, Job, Title
from app.routes.deps import get_db
from app.services.glossary import delete_entry, get_or_create_title, list_entries, upsert_entry
from app.services.jobs import glossary_entry_to_dict

router = APIRouter(prefix="/titles", tags=["glossary"])
DB = Annotated[Session, Depends(get_db)]


class TitleIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    source_lang: str | None = None


class EntryIn(BaseModel):
    source: str = Field(min_length=1, max_length=200)
    target: str = Field(min_length=1, max_length=200)
    note: str | None = Field(default=None, max_length=500)


def _load_title(session: Session, title_id: int) -> Title:
    title = session.get(Title, title_id)
    if title is None:
        raise HTTPException(404, "Judul tidak ditemukan")
    return title


@router.get("")
def list_titles(session: DB) -> dict[str, Any]:
    titles = list(session.exec(select(Title).order_by(col(Title.name))))
    out = []
    for t in titles:
        n_terms = session.exec(select(func.count()).select_from(GlossaryEntry).where(GlossaryEntry.title_id == t.id)).one()
        n_jobs = session.exec(select(func.count()).select_from(Job).where(Job.title_id == t.id)).one()
        out.append({"id": t.id, "name": t.name, "source_lang": t.source_lang, "terms": n_terms, "chapters": n_jobs})
    return {"items": out}


@router.post("", status_code=201)
def create_title(body: TitleIn, session: DB) -> dict[str, Any]:
    t = get_or_create_title(session, body.name.strip(), body.source_lang)
    return {"id": t.id, "name": t.name, "source_lang": t.source_lang}


@router.get("/{title_id}/glossary")
def get_glossary(title_id: int, session: DB) -> dict[str, Any]:
    title = _load_title(session, title_id)
    return {"title": title.name, "items": [glossary_entry_to_dict(e) for e in list_entries(session, title)]}


@router.put("/{title_id}/glossary")
def put_entry(title_id: int, body: EntryIn, session: DB) -> dict[str, Any]:
    """Tambah atau ubah satu istilah (kunci: teks sumber). Berlaku untuk halaman yang diproses setelahnya."""
    title = _load_title(session, title_id)
    entry = upsert_entry(session, title, body.source.strip(), body.target.strip(), body.note)
    return glossary_entry_to_dict(entry)


@router.delete("/{title_id}/glossary/{source}", status_code=204)
def remove_entry(title_id: int, source: str, session: DB) -> Response:
    title = _load_title(session, title_id)
    if not delete_entry(session, title, source):
        raise HTTPException(404, "Istilah tidak ditemukan")
    return Response(status_code=204)
