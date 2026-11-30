from __future__ import annotations

import json

import pytest
from sqlmodel import Session

from app.config import Settings
from app.db import get_engine
from app.pipeline.llm_translator import (
    InvalidOutputError,
    LLMTranslator,
    TranslationError,
    parse_translations,
)
from app.pipeline.prompt import build_system_prompt, build_user_prompt
from app.pipeline.schemas import GlossaryTerm, TextItem, TranslationOptions
from app.services.glossary import get_or_create_title, terms_for_title, upsert_entry


class FakeTranslator(LLMTranslator):
    """Mengembalikan respons yang sudah disiapkan, berurutan."""

    def __init__(self, responses: list[str]) -> None:
        super().__init__(Settings(llm_max_retries=2, _env_file=None))
        self.responses = list(responses)
        self.prompts: list[str] = []

    async def _complete(self, system: str, user: str) -> str:
        self.prompts.append(user)
        return self.responses.pop(0)


def _resp(pairs: dict[int, str]) -> str:
    return json.dumps({"translations": [{"id": k, "translation": v} for k, v in pairs.items()]})


def test_parse_valid() -> None:
    assert parse_translations(_resp({0: " Halo ", 1: "Dah"}), [0, 1]) == {0: "Halo", 1: "Dah"}


def test_parse_code_fence() -> None:
    raw = "```json\n" + _resp({0: "Halo"}) + "\n```"
    assert parse_translations(raw, [0]) == {0: "Halo"}


@pytest.mark.parametrize(
    ("raw", "msg"),
    [
        ("bukan json", "JSON tidak valid"),
        ('{"foo": 1}', "struktur JSON salah"),
        (_resp({0: "a"}), "id hilang"),
        (_resp({0: "a", 1: "b", 5: "c"}), "id tidak dikenal"),
        (json.dumps({"translations": [{"id": 0, "translation": "a"}, {"id": 0, "translation": "b"}]}), "lebih dari sekali"),
    ],
)
def test_parse_invalid(raw: str, msg: str) -> None:
    with pytest.raises(InvalidOutputError, match=msg):
        parse_translations(raw, [0, 1] if "tidak dikenal" in msg or "hilang" in msg else [0])


async def test_translate_page_skips_empty_and_keeps_order() -> None:
    fake = FakeTranslator([_resp({0: "Selamat pagi!", 2: "Ayo pulang"})])
    out = await fake.translate_page(["おはよう！", "  ", "帰ろう"], TranslationOptions(source_lang="ja"))
    assert out == ["Selamat pagi!", "", "Ayo pulang"]
    assert '"id": 1' not in fake.prompts[0]  # teks kosong tidak dikirim


async def test_translate_page_retries_with_feedback() -> None:
    fake = FakeTranslator(["rusak", _resp({0: "Halo"})])
    out = await fake.translate_page(["안녕"], TranslationOptions(source_lang="ko"))
    assert out == ["Halo"]
    assert fake.usage.retries == 1
    assert "tidak valid" in fake.prompts[1]


async def test_translate_page_gives_up() -> None:
    fake = FakeTranslator(["x", "y", "z"])
    with pytest.raises(TranslationError):
        await fake.translate_page(["안녕"], TranslationOptions())


async def test_all_empty_makes_no_request() -> None:
    fake = FakeTranslator([])
    assert await fake.translate_page(["", " "], TranslationOptions()) == ["", ""]
    assert fake.prompts == []


def test_prompts_reflect_options() -> None:
    keep = build_system_prompt(TranslationOptions(honorifics="keep", translate_sfx=False))
    adapt = build_system_prompt(TranslationOptions(honorifics="adapt", translate_sfx=True, extra_instructions="Pakai gue/lo"))
    assert "PERTAHANKAN" in keep and "JANGAN diterjemahkan" in keep
    assert "GANTI" in adapt and "onomatope Indonesia" in adapt and "Pakai gue/lo" in adapt

    user = build_user_prompt(
        [TextItem(id=0, text="先輩")],
        TranslationOptions(source_lang="ja", title="X", glossary=[GlossaryTerm(source="先輩", target="Senpai", note="Yuki")]),
    )
    assert "Jepang" in user and "Judul: X" in user and "先輩 → Senpai (Yuki)" in user


def test_glossary_roundtrip(tmp_path) -> None:
    engine = get_engine(f"sqlite:///{tmp_path / 'g.db'}")
    with Session(engine) as s:
        t = get_or_create_title(s, "Judul A")
        upsert_entry(s, t, "先輩", "Senpai")
        upsert_entry(s, t, "先輩", "Kak Senior", note="diganti")
        upsert_entry(s, t, "ユキ", "Yuki")
        terms = terms_for_title(s, "Judul A")
        assert [(x.source, x.target) for x in terms] == [("ユキ", "Yuki"), ("先輩", "Kak Senior")]
        assert terms_for_title(s, "Belum Ada") == []
