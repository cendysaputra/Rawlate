"""Glossary CRUD."""

from __future__ import annotations

from sqlmodel import Session, select

from app.models import GlossaryEntry, Title
from app.pipeline.schemas import GlossaryTerm
from app.services.series import series_key


def get_or_create_title(session: Session, name: str, source_lang: str | None = None) -> Title:
    title = find_title(session, name)
    if title is None:
        title = Title(name=name, source_lang=source_lang)
        session.add(title)
        session.commit()
        session.refresh(title)
    return title


def find_title(session: Session, name: str) -> Title | None:
    """Exact name first, then the same series written another way ("solo leveling")."""
    title = session.exec(select(Title).where(Title.name == name)).first()
    if title is not None:
        return title
    key = series_key(name)
    if not key:
        return None
    return next((t for t in session.exec(select(Title).order_by(Title.id)) if series_key(t.name) == key), None)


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
    """Glossary for prompts."""
    title = find_title(session, title_name)
    if title is None:
        return []
    return [GlossaryTerm(source=e.source, target=e.target, note=e.note) for e in list_entries(session, title)]
