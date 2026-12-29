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
    names_on_page,
    parse_names,
    parse_translations,
)
from app.pipeline.prompt import build_system_prompt, build_user_prompt
from app.pipeline.schemas import GlossaryTerm, TextItem, TranslationOptions
from app.services.glossary import get_or_create_title, terms_for_title, upsert_entry


class FakeTranslator(LLMTranslator):
    """Canned responses."""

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
        ("not json", "Invalid JSON"),
        ('{"foo": 1}', "Wrong JSON shape"),
        (_resp({0: "a"}), "id hilang"),
        (_resp({0: "a", 1: "b", 5: "c"}), "unknown id"),
        (json.dumps({"translations": [{"id": 0, "translation": "a"}, {"id": 0, "translation": "b"}]}), "more than once"),
    ],
)
def test_parse_invalid(raw: str, msg: str) -> None:
    with pytest.raises(InvalidOutputError, match=msg):
        parse_translations(raw, [0, 1] if "unknown" in msg or "hilang" in msg else [0])


async def test_translate_page_skips_empty_and_keeps_order() -> None:
    fake = FakeTranslator([_resp({0: "Selamat pagi!", 2: "Ayo pulang"})])
    out = await fake.translate_page(["おはよう！", "  ", "帰ろう"], TranslationOptions(source_lang="ja"))
    assert out == ["Selamat pagi!", "", "Ayo pulang"]
    assert '"id": 1' not in fake.prompts[0]  # empty skipped


async def test_translate_page_marks_bubble_text() -> None:
    fake = FakeTranslator([_resp({0: "Ya.", 1: "DUAR"})])
    out = await fake.translate_page(["うん", "ドン"], TranslationOptions(source_lang="ja"), [True, False])
    assert out == ["Ya.", "DUAR"]
    payload = json.loads(fake.prompts[0][fake.prompts[0].index("["):fake.prompts[0].rindex("]") + 1])
    assert payload[0].get("balon") is True and "balon" not in payload[1]
    assert '"balon": true' in build_system_prompt(TranslationOptions(source_lang="ja"))


async def test_translate_page_ignores_mismatched_bubble_flags() -> None:
    fake = FakeTranslator([_resp({0: "Halo"})])
    assert await fake.translate_page(["やあ"], TranslationOptions(source_lang="ja"), [True, True]) == ["Halo"]
    assert "balon" not in fake.prompts[0]


async def test_prompt_only_carries_terms_on_the_page() -> None:
    fake = FakeTranslator([_resp({0: "Jin-woo, lari!"})])
    glossary = [
        GlossaryTerm(source="성진우", target="Sung Jin-woo"),
        GlossaryTerm(source="유진호", target="Yoo Jin-ho"),
        GlossaryTerm(source="헌터", target="Hunter"),
    ]
    await fake.translate_page(["성진우, 도망쳐!"], TranslationOptions(source_lang="ko", glossary=glossary))
    assert "Sung Jin-woo" in fake.prompts[0]
    assert "Yoo Jin-ho" not in fake.prompts[0] and "Hunter" not in fake.prompts[0]


async def test_prompt_glossary_is_capped() -> None:
    fake = FakeTranslator([_resp({0: "x"})])
    fake.settings = Settings(glossary_prompt_limit=1, _env_file=None)
    glossary = [GlossaryTerm(source="A", target="Alpha"), GlossaryTerm(source="B", target="Beta")]
    await fake.translate_page(["A B"], TranslationOptions(source_lang="en", glossary=glossary))
    assert "Alpha" in fake.prompts[0] and "Beta" not in fake.prompts[0]


def test_parse_names_is_forgiving() -> None:
    raw = json.dumps(
        {
            "translations": [],
            "names": [{"source": "성진우", "target": "Sung Jin-woo"}, {"source": "x"}, "junk", {"source": " ", "target": "y"}],
        }
    )
    assert [(t.source, t.target) for t in parse_names(raw)] == [("성진우", "Sung Jin-woo")]
    assert parse_names("not json") == []
    assert parse_names(json.dumps({"translations": []})) == []
    assert parse_names(json.dumps({"names": "oops"})) == []


def test_names_must_be_on_the_page_and_used() -> None:
    names = [
        GlossaryTerm(source="성진우", target="Sung Jin-woo"),
        GlossaryTerm(source="유진호", target="Yoo Jin-ho"),  # not on the page
        GlossaryTerm(source="헌터", target="Pemburu"),  # not in the translation
    ]
    kept = names_on_page(names, ["성진우! 헌터가 온다"], ["Sung Jin-woo! Hunter datang"])
    assert [n.target for n in kept] == ["Sung Jin-woo"]


@pytest.mark.parametrize(
    "data",
    [
        {"translations": [{"id": 0, "translated": "Halo"}, {"index": 1, "translation": "Dah"}]},
        {"results": [{"id": 0, "translation": "Halo"}, {"id": "1", "text": "안녕", "terjemahan": "Dah"}]},
        {"translations": {"0": "Halo", "1": "Dah"}},
        {"translation": [{"id": 0, "translation": "Halo"}, {"id": 1, "translation": "Dah"}]},
    ],
)
def test_parse_accepts_common_key_variants(data: dict) -> None:
    assert parse_translations(json.dumps(data), [0, 1]) == {0: "Halo", 1: "Dah"}


def test_parse_null_translation_is_empty() -> None:
    raw = json.dumps({"translations": [{"id": 0, "translation": None}, {"id": 1, "translation": "Dah"}]})
    assert parse_translations(raw, [0, 1]) == {0: "", 1: "Dah"}


def test_parse_does_not_take_the_source_text_as_translation() -> None:
    raw = json.dumps({"translations": [{"id": 0, "text": "안녕"}]})
    with pytest.raises(InvalidOutputError, match=r"Field required \(translations\.0\.translation\)"):
        parse_translations(raw, [0])


def test_parse_error_names_the_missing_field() -> None:
    with pytest.raises(InvalidOutputError, match=r"Field required \(translations\)"):
        parse_translations('{"foo": 1}', [0])


def test_parse_lenient_fills_gaps() -> None:
    raw = json.dumps(
        {"translations": [{"id": 0, "translation": "Halo"}, {"id": 1}, {"translation": "?"}, {"id": 0, "translation": "x"}, {"id": 9, "translation": "?"}]}
    )
    with pytest.raises(InvalidOutputError):
        parse_translations(raw, [0, 1, 2])
    assert parse_translations(raw, [0, 1, 2], lenient=True) == {0: "Halo", 1: "", 2: ""}


def test_parse_lenient_still_needs_something_usable() -> None:
    with pytest.raises(InvalidOutputError, match="no entry"):
        parse_translations(json.dumps({"translations": []}), [0, 1], lenient=True)
    with pytest.raises(InvalidOutputError, match="Wrong JSON shape"):
        parse_translations('{"foo": 1}', [0], lenient=True)


async def test_last_attempt_keeps_the_page_when_one_entry_is_missing() -> None:
    incomplete = json.dumps({"translations": [{"id": 0, "translation": "Halo"}, {"id": 1}]})
    fake = FakeTranslator([incomplete, incomplete, incomplete])
    assert await fake.translate_page(["안녕", "쾅"], TranslationOptions()) == ["Halo", ""]
    assert fake.usage.retries == 2


async def test_earlier_attempts_stay_strict() -> None:
    incomplete = json.dumps({"translations": [{"id": 0, "translation": "Halo"}, {"id": 1}]})
    fake = FakeTranslator([incomplete, _resp({0: "Halo", 1: "BRAK"})])
    assert await fake.translate_page(["안녕", "쾅"], TranslationOptions()) == ["Halo", "BRAK"]
    assert "translations.1.translation" in fake.prompts[1]


async def test_translate_page_learns_names_for_a_series() -> None:
    answer = json.dumps(
        {"translations": [{"id": 0, "translation": "Jin-woo, lari!"}], "names": [{"source": "진우", "target": "Jin-woo"}]}
    )
    fake = FakeTranslator([answer, answer])
    await fake.translate_page(["진우, 도망쳐!"], TranslationOptions(source_lang="ko", title="Solo Leveling"))
    assert [(t.source, t.target) for t in fake.last_terms] == [("진우", "Jin-woo")]
    # No series: no names asked, none kept
    await fake.translate_page(["진우, 도망쳐!"], TranslationOptions(source_lang="ko"))
    assert fake.last_terms == []


def test_system_prompt_asks_for_names_only_when_learning() -> None:
    options = TranslationOptions(source_lang="ko")
    assert '"names"' in build_system_prompt(options, learn_names=True)
    assert '"names"' not in build_system_prompt(options)


async def test_learning_can_be_switched_off() -> None:
    answer = json.dumps({"translations": [{"id": 0, "translation": "Jin-woo"}], "names": [{"source": "진우", "target": "Jin-woo"}]})
    fake = FakeTranslator([answer])
    fake.settings = Settings(glossary_auto_learn=False, _env_file=None)
    await fake.translate_page(["진우"], TranslationOptions(source_lang="ko", title="Solo Leveling"))
    assert fake.last_terms == []


async def test_translate_page_retries_with_feedback() -> None:
    fake = FakeTranslator(["rusak", _resp({0: "Halo"})])
    out = await fake.translate_page(["안녕"], TranslationOptions(source_lang="ko"))
    assert out == ["Halo"]
    assert fake.usage.retries == 1
    assert "tidak valid" in fake.prompts[1]


class TruncatingTranslator(FakeTranslator):
    """First attempt fails."""

    async def _complete(self, system: str, user: str) -> str:
        if not self.prompts:
            self.prompts.append(user)
            raise InvalidOutputError("output truncated (max_tokens)")
        return await super()._complete(system, user)


async def test_translate_page_retries_provider_level_invalid_output() -> None:
    fake = TruncatingTranslator([_resp({0: "Halo"})])
    assert await fake.translate_page(["안녕"], TranslationOptions()) == ["Halo"]
    assert fake.usage.retries == 1
    assert "truncated" in fake.prompts[1]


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


# --- Fake clients ---

from types import SimpleNamespace  # noqa: E402

from app.pipeline.llm_translator import ClaudeTranslator, OpenAICompatTranslator  # noqa: E402


def _claude_response(text: str | None, stop_reason: str = "end_turn", category: str | None = None) -> SimpleNamespace:
    content = [SimpleNamespace(type="thinking", thinking="")]
    if text is not None:
        content.append(SimpleNamespace(type="text", text=text))
    return SimpleNamespace(
        content=content,
        stop_reason=stop_reason,
        stop_details=SimpleNamespace(category=category) if stop_reason == "refusal" else None,
        usage=SimpleNamespace(input_tokens=100, output_tokens=20),
        model="claude-opus-5-5",
    )


class FakeAnthropic:
    def __init__(self, responses: list[SimpleNamespace]) -> None:
        self.calls: list[dict] = []
        responses = list(responses)

        async def create(**kwargs: object) -> SimpleNamespace:
            self.calls.append(kwargs)
            return responses.pop(0)

        self.beta = SimpleNamespace(messages=SimpleNamespace(create=create))


async def test_claude_request_shape_and_usage() -> None:
    client = FakeAnthropic([_claude_response(_resp({0: "Halo"}))])
    tr = ClaudeTranslator(Settings(_env_file=None, llm_effort="low"), client=client)  # type: ignore[arg-type]
    assert await tr.translate_page(["안녕"], TranslationOptions(source_lang="ko")) == ["Halo"]
    call = client.calls[0]
    assert call["model"] == "claude-opus-5-5"
    assert call["thinking"] == {"type": "adaptive"}
    assert call["output_config"]["effort"] == "low"
    assert call["output_config"]["format"]["type"] == "json_schema"
    assert call["fallbacks"] == "default"
    assert tr.usage.requests == 1 and tr.usage.input_tokens == 100 and tr.usage.output_tokens == 20


async def test_claude_asks_for_names_schema_for_a_series() -> None:
    client = FakeAnthropic([_claude_response(_resp({0: "Halo"})), _claude_response(_resp({0: "Halo"}))])
    tr = ClaudeTranslator(Settings(_env_file=None), client=client)  # type: ignore[arg-type]
    await tr.translate_page(["안녕"], TranslationOptions(source_lang="ko", title="Solo"))
    await tr.translate_page(["안녕"], TranslationOptions(source_lang="ko"))
    with_names, plain = (c["output_config"]["format"]["schema"] for c in client.calls)
    assert "names" in with_names["required"] and "names" not in plain["properties"]


async def test_claude_truncated_then_ok() -> None:
    client = FakeAnthropic([_claude_response('{"transl', stop_reason="max_tokens"), _claude_response(_resp({0: "Halo"}))])
    tr = ClaudeTranslator(Settings(_env_file=None), client=client)  # type: ignore[arg-type]
    assert await tr.translate_page(["안녕"], TranslationOptions()) == ["Halo"]
    assert tr.usage.retries == 1


async def test_claude_refusal_raises() -> None:
    client = FakeAnthropic([_claude_response(None, stop_reason="refusal", category="cyber")])
    tr = ClaudeTranslator(Settings(_env_file=None), client=client)  # type: ignore[arg-type]
    with pytest.raises(TranslationError, match="cyber"):
        await tr.translate_page(["안녕"], TranslationOptions())


class FakeOpenAI:
    def __init__(self, contents: list[tuple[str | None, str]]) -> None:
        contents = list(contents)

        async def create(**kwargs: object) -> SimpleNamespace:
            text, finish = contents.pop(0)
            return SimpleNamespace(
                choices=[SimpleNamespace(finish_reason=finish, message=SimpleNamespace(content=text))],
                usage=SimpleNamespace(prompt_tokens=50, completion_tokens=10),
                model="gpt-x",
            )

        self.chat = SimpleNamespace(completions=SimpleNamespace(create=create))


async def test_openai_compat_length_then_ok() -> None:
    client = FakeOpenAI([("{", "length"), (_resp({0: "Halo"}), "stop")])
    tr = OpenAICompatTranslator(Settings(_env_file=None, llm_provider="openai"), client=client)  # type: ignore[arg-type]
    assert await tr.translate_page(["你好"], TranslationOptions(source_lang="zh")) == ["Halo"]
    assert tr.usage.requests == 2 and tr.usage.retries == 1


# --- Providers ---

import anthropic  # noqa: E402
import httpx  # noqa: E402
import openai  # noqa: E402

from app.pipeline.llm_translator import make_translator  # noqa: E402


def test_parse_tolerates_reasoning_and_prose() -> None:
    raw = "<think>hmm {x}</think>\nHere you go:\n" + _resp({0: "Halo"}) + "\nDone."
    assert parse_translations(raw, [0]) == {0: "Halo"}
    assert parse_translations(json.dumps([{"id": 0, "translation": "Halo"}]), [0]) == {0: "Halo"}


def test_provider_resolution() -> None:
    s = Settings(_env_file=None, llm_provider="gemini", llm_api_key="g-key", llm_model="gemini-x", anthropic_api_key="a-key")
    assert s.resolve_model(None) == ("gemini", "gemini-x")
    assert s.resolve_model("llama3:8b") == ("gemini", "llama3:8b")  # model colon
    assert s.resolve_model("anthropic:claude-opus-5-5") == ("claude", "claude-opus-5-5")
    assert s.provider_credentials("gemini") == ("g-key", "https://generativelanguage.googleapis.com/v1beta/openai/")
    assert s.provider_credentials("claude") == ("a-key", None)
    with pytest.raises(ValueError, match="no API key"):
        s.resolve_model("openai:gpt-x")
    with pytest.raises(ValueError):
        Settings(_env_file=None, llm_provider="nope")


def test_make_translator_picks_protocol() -> None:
    s = Settings(_env_file=None, llm_provider="ollama", llm_model="qwen3", anthropic_api_key="a-key")
    local = make_translator(s)
    assert isinstance(local, OpenAICompatTranslator) and local.model == "qwen3"
    assert str(local.client.base_url).startswith("http://localhost:11434/v1")
    other = make_translator(s, "claude:claude-haiku-5-5")
    assert isinstance(other, ClaudeTranslator) and other.model == "claude-haiku-5-5"


def _bad_request(cls: type, message: str) -> Exception:
    request = httpx.Request("POST", "https://example.invalid/v1")
    return cls(message, response=httpx.Response(400, request=request), body={"error": {"message": message}})


async def test_claude_falls_back_to_plain_request() -> None:
    client = FakeAnthropic([])
    plain_calls: list[dict] = []

    async def rich(**kwargs: object) -> SimpleNamespace:
        raise _bad_request(anthropic.BadRequestError, "thinking: adaptive is not supported")

    async def plain(**kwargs: object) -> SimpleNamespace:
        plain_calls.append(kwargs)
        return _claude_response(_resp({0: "Halo"}))

    client.beta = SimpleNamespace(messages=SimpleNamespace(create=rich))
    client.messages = SimpleNamespace(create=plain)  # type: ignore[attr-defined]
    tr = ClaudeTranslator(Settings(_env_file=None), client=client, model="claude-old")  # type: ignore[arg-type]
    assert await tr.translate_page(["안녕"], TranslationOptions()) == ["Halo"]
    assert await tr.translate_page(["안녕"], TranslationOptions()) == ["Halo"]
    assert len(plain_calls) == 2 and "thinking" not in plain_calls[0] and plain_calls[0]["model"] == "claude-old"


async def test_openai_compat_drops_json_mode_when_unsupported() -> None:
    calls: list[dict] = []

    async def create(**kwargs: object) -> SimpleNamespace:
        calls.append(kwargs)
        if "response_format" in kwargs:
            raise _bad_request(openai.BadRequestError, "response_format is not supported")
        return SimpleNamespace(
            choices=[SimpleNamespace(finish_reason="stop", message=SimpleNamespace(content="Sure!\n" + _resp({0: "Halo"})))],
            usage=None,
            model=None,
        )

    client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    tr = OpenAICompatTranslator(Settings(_env_file=None, llm_provider="openai"), client=client, model="local")  # type: ignore[arg-type]
    assert await tr.translate_page(["你好"], TranslationOptions()) == ["Halo"]
    assert await tr.translate_page(["你好"], TranslationOptions()) == ["Halo"]
    # json_schema, then json_object, then plain text; plain text sticks for later pages
    assert ["response_format" in c for c in calls] == [True, True, False, False]


async def test_openai_compat_asks_for_structured_output() -> None:
    calls: list[dict] = []

    async def create(**kwargs: object) -> SimpleNamespace:
        calls.append(kwargs)
        return SimpleNamespace(
            choices=[SimpleNamespace(finish_reason="stop", message=SimpleNamespace(content=_resp({0: "Halo"})))],
            usage=None,
            model=None,
        )

    client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    tr = OpenAICompatTranslator(Settings(_env_file=None, llm_provider="gemini"), client=client, model="gemini-x")  # type: ignore[arg-type]
    assert await tr.translate_page(["안녕"], TranslationOptions()) == ["Halo"]
    await tr.translate_page(["진우"], TranslationOptions(title="Solo Leveling"))
    plain, series = (c["response_format"] for c in calls)
    assert plain["type"] == "json_schema" and plain["json_schema"]["strict"] is True
    assert plain["json_schema"]["schema"]["required"] == ["translations"]
    # A series also asks for the names list
    assert series["json_schema"]["schema"]["required"] == ["translations", "names"]


async def test_openai_compat_keeps_json_object_when_schema_is_rejected() -> None:
    calls: list[dict] = []

    async def create(**kwargs: object) -> SimpleNamespace:
        calls.append(kwargs)
        if kwargs.get("response_format", {}).get("type") == "json_schema":  # type: ignore[union-attr]
            raise _bad_request(openai.BadRequestError, "json_schema is not supported")
        return SimpleNamespace(
            choices=[SimpleNamespace(finish_reason="stop", message=SimpleNamespace(content=_resp({0: "Halo"})))],
            usage=None,
            model=None,
        )

    client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    tr = OpenAICompatTranslator(Settings(_env_file=None, llm_provider="openai"), client=client, model="local")  # type: ignore[arg-type]
    assert await tr.translate_page(["你好"], TranslationOptions()) == ["Halo"]
    assert await tr.translate_page(["你好"], TranslationOptions()) == ["Halo"]
    assert [c["response_format"]["type"] for c in calls] == ["json_schema", "json_object", "json_object"]


# --- Busy provider (5xx, timeouts) ---

from app.pipeline.errors import ProviderBusyError, RateLimitedError  # noqa: E402


def _status_error(cls: type, status: int, message: str) -> Exception:
    request = httpx.Request("POST", "https://example.invalid/v1")
    return cls(message, response=httpx.Response(status, request=request), body={"error": {"message": message}})


class FlakyTranslator(LLMTranslator):
    """Raises the queued errors, then answers."""

    BACKOFF_SECONDS = 0.0

    def __init__(self, errors: list[Exception], answer: str) -> None:
        super().__init__(Settings(llm_max_retries=2, _env_file=None))
        self.errors = list(errors)
        self.answer = answer
        self.calls = 0

    async def _complete(self, system: str, user: str) -> str:
        self.calls += 1
        if self.errors:
            raise self.errors.pop(0)
        return self.answer


async def test_busy_server_is_retried_with_backoff() -> None:
    busy = _status_error(openai.InternalServerError, 503, "This model is currently experiencing high demand.")
    tr = FlakyTranslator([busy, busy], _resp({0: "Halo"}))
    assert await tr.translate_page(["안녕"], TranslationOptions()) == ["Halo"]
    assert tr.calls == 3


async def test_busy_server_defers_the_page_in_the_end() -> None:
    busy = _status_error(anthropic.InternalServerError, 529, "Overloaded")
    tr = FlakyTranslator([busy] * 4, _resp({0: "Halo"}))
    with pytest.raises(ProviderBusyError, match="529"):
        await tr.translate_page(["안녕"], TranslationOptions())
    assert tr.calls == 4


async def test_timeout_defers_the_page_without_more_waiting() -> None:
    timeout = openai.APITimeoutError(request=httpx.Request("POST", "https://example.invalid/v1"))
    tr = FlakyTranslator([timeout], _resp({0: "Halo"}))
    with pytest.raises(ProviderBusyError) as info:
        await tr.translate_page(["안녕"], TranslationOptions())
    assert isinstance(info.value, RateLimitedError) and tr.calls == 1


async def test_rate_limit_still_reports_429() -> None:
    limited = _status_error(openai.RateLimitError, 429, "quota")
    tr = FlakyTranslator([limited] * 4, _resp({0: "Halo"}))
    with pytest.raises(RateLimitedError, match="429") as info:
        await tr.translate_page(["안녕"], TranslationOptions())
    assert not isinstance(info.value, ProviderBusyError)


def test_context_lines_are_marked_as_reference_only() -> None:
    from app.pipeline.schemas import ContextLine

    items = [TextItem(id=0, text="行くぞ")]
    plain = build_user_prompt(items, TranslationOptions())
    assert "halaman sebelumnya" not in plain
    prompt = build_user_prompt(
        items, TranslationOptions(context=[ContextLine(source="待って", translation="Tunggu")])
    )
    assert '"translation": "Tunggu"' in prompt
    assert "jangan dimasukkan ke output" in prompt
    # The page itself stays last
    assert prompt.index("Tunggu") < prompt.index("行くぞ")


def test_openai_key_is_not_sent_to_another_provider() -> None:
    from app.pipeline.llm_translator import make_translator

    settings = Settings(
        _env_file=None, llm_provider="gemini", llm_model="gemini-x", llm_api_key="", openai_api_key="sk-openai"
    )
    tr = make_translator(settings)
    assert isinstance(tr, OpenAICompatTranslator)
    assert tr.client.api_key != "sk-openai"
    assert "generativelanguage" in str(tr.client.base_url)


def test_openai_provider_still_uses_openai_key() -> None:
    from app.pipeline.llm_translator import make_translator

    settings = Settings(_env_file=None, llm_provider="openai", llm_model="gpt-x", llm_api_key="", openai_api_key="sk-openai")
    tr = make_translator(settings)
    assert tr.client.api_key == "sk-openai"
    direct = OpenAICompatTranslator(Settings(_env_file=None, llm_provider="openai", openai_api_key="sk-openai"))
    assert direct.client.api_key == "sk-openai"


async def test_openai_compat_keeps_strict_format_after_an_unrelated_400() -> None:
    calls: list[str] = []
    fail = True

    async def create(**kwargs: object) -> SimpleNamespace:
        calls.append(kwargs.get("response_format", {}).get("type", "text"))  # type: ignore[union-attr]
        if fail:
            raise _bad_request(openai.BadRequestError, "API key not valid")
        return SimpleNamespace(
            choices=[SimpleNamespace(finish_reason="stop", message=SimpleNamespace(content=_resp({0: "Halo"})))],
            usage=None,
            model=None,
        )

    client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    tr = OpenAICompatTranslator(Settings(_env_file=None, llm_provider="openai"), client=client, model="local")  # type: ignore[arg-type]
    with pytest.raises(Exception):
        await tr.translate_page(["你好"], TranslationOptions())
    fail = False
    calls.clear()
    assert await tr.translate_page(["你好"], TranslationOptions()) == ["Halo"]
    # The failed page did not drop structured output for the pages after it
    assert calls == ["json_schema"]
