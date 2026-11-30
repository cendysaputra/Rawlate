"""CRUD glosarium per judul."""

from __future__ import annotations

from sqlmodel import Session, select

from app.models import GlossaryEntry, Title
from app.pipeline.schemas import GlossaryTerm


def get_or_create_title(session: Session, name: str, source_lang: str | None = None) -> Title:
    title = session.exec(select(Title).where(Title.name == name)).first()
    if title is None:
        title = Title(name=name, source_lang=source_lang)
        session.add(title)
        session.commit()
        session.refresh(title)
    return title


def find_title(session: Session, name: str) -> Title | None:
    return session.exec(select(Title).where(Title.name == name)).first()


def upsert_entry(session: Session, title: Title, source: str, target: str, note: str | None = None) -> GlossaryEntry:
    assert title.id is not None
    entry = session.exec(
        select(GlossaryEntry).where(GlossaryEntry.title_id == title.id, GlossaryEntry.source == source)
    ).first()
    if entry is None:
        entry = GlossaryEntry(title_id=title.id, source=source, target=target, note=note)
    else:
        entry.target = target
        entry.note = note
    session.add(entry)
    session.commit()
    session.refresh(entry)
    return entry


def delete_entry(session: Session, title: Title, source: str) -> bool:
    entry = session.exec(
        select(GlossaryEntry).where(GlossaryEntry.title_id == title.id, GlossaryEntry.source == source)
    ).first()
    if entry is None:
        return False
    session.delete(entry)
    session.commit()
    return True


def list_entries(session: Session, title: Title) -> list[GlossaryEntry]:
    return list(
        session.exec(
            select(GlossaryEntry).where(GlossaryEntry.title_id == title.id).order_by(GlossaryEntry.source)
        )
    )


def terms_for_title(session: Session, title_name: str) -> list[GlossaryTerm]:
    """Glosarium dalam bentuk siap disisipkan ke prompt. Judul yang belum ada → kosong."""
    title = find_title(session, title_name)
    if title is None:
        return []
    return [GlossaryTerm(source=e.source, target=e.target, note=e.note) for e in list_entries(session, title)]
