"""Glossary CRUD."""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlmodel import Session, col, select

from app.models import GlossaryEntry, Job, Title
from app.pipeline.schemas import GlossaryTerm
from app.services.series import series_key

# Learned terms kept per series; new ones beyond this are dropped
MAX_AUTO_TERMS = 300
MAX_TERM_LEN = 80


def get_or_create_title(session: Session, name: str, source_lang: str | None = None) -> Title:
    title = find_title(session, name)
    if title is not None:
        return title
    new = Title(name=name, source_lang=source_lang)
    if session.get_bind().dialect.name == "sqlite":
        # Two requests can add the same new series at once (the name is unique): the second
        # insert is skipped instead of failing with IntegrityError, and both get the same row
        session.execute(sqlite_insert(Title).values(**new.model_dump(exclude={"id"})).on_conflict_do_nothing())
        session.commit()
        return session.exec(select(Title).where(Title.name == name)).one()
    session.add(new)
    session.commit()
    session.refresh(new)
    return new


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
    # Saved by the user: no longer a learned guess
    entry.auto = False
    entry.updated_at = datetime.now(UTC)
    session.add(entry)
    session.commit()
    session.refresh(entry)
    return entry


def learn_terms(session: Session, title: Title, terms: list[GlossaryTerm]) -> int:
    """Add names the LLM used on a page as learned terms; returns how many are new.

    Terms the user saved are never changed, and a learned term keeps its first
    translation, so a name stays the same in later chapters.
    """
    assert title.id is not None
    existing = {e.source: e for e in session.exec(select(GlossaryEntry).where(GlossaryEntry.title_id == title.id))}
    auto_count = sum(e.auto for e in existing.values())
    stamp = datetime.now(UTC)
    added = 0
    for term in terms:
        source, target = term.source.strip(), term.target.strip()
        if not source or not target or len(source) > MAX_TERM_LEN or len(target) > MAX_TERM_LEN:
            continue
        if source.casefold() == target.casefold():
            continue  # nothing to keep consistent
        entry = existing.get(source)
        if entry is not None:
            entry.hits += 1
            entry.updated_at = stamp
            session.add(entry)
            continue
        if auto_count >= MAX_AUTO_TERMS:
            continue
        entry = GlossaryEntry(title_id=title.id, source=source, target=target, auto=True, hits=1, updated_at=stamp)
        session.add(entry)
        existing[source] = entry
        auto_count += 1
        added += 1
    session.commit()
    return added


def merge_titles(session: Session, source: Title, target: Title) -> int:
    """Move every chapter and term of one series into another, then drop it.

    A term both have keeps the target's version, unless only the source's was set by
    the user. Returns how many chapters moved.
    """
    assert source.id is not None and target.id is not None
    if source.id == target.id:
        return 0
    kept = {e.source: e for e in session.exec(select(GlossaryEntry).where(GlossaryEntry.title_id == target.id))}
    for entry in list(session.exec(select(GlossaryEntry).where(GlossaryEntry.title_id == source.id))):
        mine = kept.get(entry.source)
        if mine is None:
            entry.title_id = target.id
            session.add(entry)
            continue
        if mine.auto and not entry.auto:
            mine.target, mine.note, mine.auto = entry.target, entry.note, False
        mine.hits += entry.hits
        session.add(mine)
        session.delete(entry)
    jobs = list(session.exec(select(Job).where(Job.title_id == source.id)))
    for job in jobs:
        job.title_id = target.id
        session.add(job)
    session.flush()
    session.delete(source)
    session.commit()
    return len(jobs)


def clear_learned(session: Session, title: Title) -> int:
    """Drop the learned terms of a series; the user's own stay."""
    entries = list(session.exec(select(GlossaryEntry).where(GlossaryEntry.title_id == title.id, GlossaryEntry.auto)))
    for entry in entries:
        session.delete(entry)
    session.commit()
    return len(entries)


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
            select(GlossaryEntry).where(GlossaryEntry.title_id == title.id).order_by(col(GlossaryEntry.source))
        )
    )


def terms_for_title(session: Session, title_name: str) -> list[GlossaryTerm]:
    """Glossary for prompts."""
    title = find_title(session, title_name)
    if title is None:
        return []
    # User terms first, then the names seen most: they win when the prompt is capped
    entries = sorted(list_entries(session, title), key=lambda e: (e.auto, -e.hits, e.source))
    return [GlossaryTerm(source=e.source, target=e.target, note=e.note) for e in entries]
