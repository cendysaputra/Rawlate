from __future__ import annotations

from pathlib import Path

from sqlmodel import Session, select

from app.db import get_engine
from app.services.glossary import find_title, get_or_create_title


def session(tmp_path: Path) -> Session:
    return Session(get_engine(f"sqlite:///{tmp_path}/g.db"))


def test_title_found_whatever_the_case(tmp_path: Path) -> None:
    with session(tmp_path) as s:
        solo = get_or_create_title(s, "Solo Leveling")
        assert get_or_create_title(s, "solo  leveling").id == solo.id
        assert find_title(s, "SOLO LEVELING") is not None
        assert find_title(s, "Tower of God") is None
        assert find_title(s, "  ") is None


def test_migration_adds_learning_columns(tmp_path: Path) -> None:
    import sqlite3

    path = tmp_path / "old.db"
    con = sqlite3.connect(path)
    con.execute(
        "CREATE TABLE glossaryentry (id INTEGER PRIMARY KEY, title_id INTEGER NOT NULL, source VARCHAR NOT NULL,"
        " target VARCHAR NOT NULL, note VARCHAR, created_at DATETIME NOT NULL)"
    )
    con.execute("INSERT INTO glossaryentry VALUES (1, 1, '先輩', 'Senpai', NULL, '2026-01-01')")
    con.execute("PRAGMA user_version = 6")
    con.commit()
    con.close()
    get_engine(f"sqlite:///{path}")
    con = sqlite3.connect(path)
    cols = {row[1] for row in con.execute("PRAGMA table_info(glossaryentry)")}
    assert {"auto", "hits", "updated_at"} <= cols
    assert con.execute("SELECT auto, hits FROM glossaryentry").fetchone() == (0, 0)
    con.close()


def test_learned_terms_never_override_the_user(tmp_path: Path) -> None:
    from app.pipeline.schemas import GlossaryTerm
    from app.services.glossary import learn_terms, list_entries, upsert_entry

    with session(tmp_path) as s:
        title = get_or_create_title(s, "Solo Leveling")
        upsert_entry(s, title, "성진우", "Sung Jin-woo")
        added = learn_terms(
            s,
            title,
            [
                GlossaryTerm(source="성진우", target="Seong Jinu"),  # user term wins
                GlossaryTerm(source="유진호", target="Yoo Jin-ho"),
                GlossaryTerm(source="Hunter", target="hunter"),  # same word: skipped
                GlossaryTerm(source=" ", target="x"),
            ],
        )
        assert added == 1
        learn_terms(s, title, [GlossaryTerm(source="유진호", target="Yu Jinho")])  # first translation stays
        entries = {e.source: e for e in list_entries(s, title)}
        assert entries["성진우"].target == "Sung Jin-woo" and not entries["성진우"].auto and entries["성진우"].hits == 1
        assert entries["유진호"].target == "Yoo Jin-ho" and entries["유진호"].auto and entries["유진호"].hits == 2
        assert "Hunter" not in entries
        # Saving it by hand makes it the user's
        upsert_entry(s, title, "유진호", "Jinho")
        assert not {e.source: e for e in list_entries(s, title)}["유진호"].auto


def test_learned_terms_are_capped(tmp_path: Path, monkeypatch) -> None:  # noqa: ANN001
    from app.pipeline.schemas import GlossaryTerm
    from app.services import glossary

    monkeypatch.setattr(glossary, "MAX_AUTO_TERMS", 2)
    with session(tmp_path) as s:
        title = get_or_create_title(s, "T")
        terms = [GlossaryTerm(source=f"名{i}", target=f"Name {i}") for i in range(4)]
        assert glossary.learn_terms(s, title, terms) == 2
        assert len(glossary.list_entries(s, title)) == 2


def test_prompt_terms_put_user_terms_first(tmp_path: Path) -> None:
    from app.pipeline.schemas import GlossaryTerm
    from app.services.glossary import learn_terms, terms_for_title, upsert_entry

    with session(tmp_path) as s:
        title = get_or_create_title(s, "T")
        learn_terms(s, title, [GlossaryTerm(source="A", target="a1"), GlossaryTerm(source="B", target="b1")])
        learn_terms(s, title, [GlossaryTerm(source="B", target="b1")])
        upsert_entry(s, title, "Z", "z1")
        assert [t.source for t in terms_for_title(s, "T")] == ["Z", "B", "A"]


def test_merge_keeps_the_users_version(tmp_path: Path) -> None:
    from app.pipeline.schemas import GlossaryTerm
    from app.services.glossary import learn_terms, list_entries, merge_titles, upsert_entry

    with session(tmp_path) as s:
        old, new = get_or_create_title(s, "Old"), get_or_create_title(s, "New")
        upsert_entry(s, old, "성진우", "Jin-woo")  # user term
        learn_terms(s, new, [GlossaryTerm(source="성진우", target="Seong Jinu")])  # learned guess
        assert merge_titles(s, old, new) == 0
        (entry,) = list_entries(s, new)
        assert entry.target == "Jin-woo" and not entry.auto and entry.hits == 1
        assert find_title(s, "Old") is None
        assert merge_titles(s, new, new) == 0


def test_migration_adds_cache_columns(tmp_path: Path) -> None:
    import sqlite3

    path = tmp_path / "old.db"
    con = sqlite3.connect(path)
    con.execute(
        "CREATE TABLE pagecache (key VARCHAR PRIMARY KEY, result_path VARCHAR NOT NULL,"
        " regions_json VARCHAR NOT NULL, created_at DATETIME NOT NULL)"
    )
    con.execute("PRAGMA user_version = 7")
    con.commit()
    con.close()
    get_engine(f"sqlite:///{path}")
    con = sqlite3.connect(path)
    cols = {row[1] for row in con.execute("PRAGMA table_info(pagecache)")}
    assert {"terms_json", "size_bytes", "hits", "last_used_at"} <= cols
    con.close()


def test_page_terms_only_count_terms_on_the_page() -> None:
    from app.pipeline.schemas import GlossaryTerm
    from app.services.jobs import page_terms

    glossary = [GlossaryTerm(source="성진우", target="Sung Jin-woo"), GlossaryTerm(source="유진호", target="Yoo Jin-ho")]
    on_page = page_terms(glossary, ["성진우!", "도망쳐"])
    assert on_page == '[["성진우", "Sung Jin-woo"]]'
    # A new term for another page leaves it the same; a changed one on the page does not
    assert page_terms([*glossary, GlossaryTerm(source="헌터", target="Hunter")], ["성진우!"]) == on_page
    assert page_terms([GlossaryTerm(source="성진우", target="Jinwoo")], ["성진우!"]) != on_page
    assert page_terms([], ["성진우!"]) == "[]"



def test_same_new_series_added_twice_at_once(tmp_path: Path) -> None:
    import threading

    from sqlmodel import Session

    from app.db import get_engine
    from app.models import Title
    from app.services.glossary import get_or_create_title

    engine = get_engine(f"sqlite:///{tmp_path}/t.db")
    barrier = threading.Barrier(4)
    ids: list[int | None] = []
    errors: list[Exception] = []

    def add() -> None:
        try:
            with Session(engine) as s:
                barrier.wait()
                ids.append(get_or_create_title(s, "Solo Leveling").id)
        except Exception as e:  # noqa: BLE001
            errors.append(e)

    threads = [threading.Thread(target=add) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    assert len(set(ids)) == 1
    with Session(engine) as s:
        assert len(list(s.exec(select(Title)))) == 1
