"""Per-page LLM translators."""

from __future__ import annotations

import asyncio
import json
import logging
import random
import re
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any

import anthropic
import openai
from pydantic import ValidationError

from app.config import Settings, get_settings
from app.pipeline.errors import ProviderBusyError, RateLimitedError
from app.pipeline.prompt import (
    build_retry_note,
    build_system_prompt,
    build_user_prompt,
    match_form,
    relevant_terms,
)
from app.pipeline.schemas import (
    TRANSLATION_JSON_SCHEMA,
    TRANSLATION_WITH_NAMES_JSON_SCHEMA,
    GlossaryTerm,
    NameItem,
    TextItem,
    TranslationOptions,
    TranslationResponse,
)

logger = logging.getLogger(__name__)


class TranslationError(RuntimeError):
    """Translation failed."""


class InvalidOutputError(ValueError):
    """Invalid LLM output."""


@dataclass
class UsageStats:
    requests: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    retries: int = 0
    models: set[str] = field(default_factory=set)


def _load_json(raw: str) -> object:
    """Tolerant JSON parse."""
    text = re.sub(r"<think(?:ing)?>.*?</think(?:ing)?>", "", raw, flags=re.DOTALL | re.IGNORECASE).strip()
    if text.startswith("```"):
        text = text.strip("`")
        text = text.removeprefix("json").strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError as e:
        start, end = text.find("{"), text.rfind("}")
        if 0 <= start < end:
            try:
                return json.loads(text[start : end + 1])
            except json.JSONDecodeError:
                pass
        raise InvalidOutputError(f"Invalid JSON: {e.msg}") from e


# Names models use in place of the expected keys
_LIST_KEYS = ("translations", "translation", "results", "items", "data", "output")
_ID_KEYS = ("id", "index", "idx")
_TRANSLATION_KEYS = (
    "translation",
    "translated",
    "translated_text",
    "translation_text",
    "terjemahan",
    "target",
    "output",
    "result",
)


def _normalize(data: object) -> object:
    """Map common key variants onto the expected shape; anything unknown is left for validation."""
    if isinstance(data, list):  # bare array
        data = {"translations": data}
    if not isinstance(data, dict):
        return data
    items = next((data[k] for k in _LIST_KEYS if isinstance(data.get(k), list)), None)
    mapping = data.get("translations")
    if items is None and isinstance(mapping, dict) and all(isinstance(v, str) for v in mapping.values()):
        # {"translations": {"0": "Halo", ...}}
        items = [{"id": k, "translation": v} for k, v in mapping.items()]
    if items is None:
        return data
    fixed: list[object] = []
    for item in items:
        if isinstance(item, dict):
            out = dict(item)
            if "id" not in out:
                key = next((k for k in _ID_KEYS if k in out), None)
                if key is not None:
                    out["id"] = out[key]
            if "translation" not in out or not isinstance(out["translation"], str):
                key = next((k for k in _TRANSLATION_KEYS if isinstance(out.get(k), str)), None)
                if key is not None:
                    out["translation"] = out[key]
                elif "translation" in out and out["translation"] is None:
                    out["translation"] = ""  # null means nothing to write
            item = out
        fixed.append(item)
    return {**data, "translations": fixed}


def _shape_error(e: ValidationError) -> str:
    err = e.errors()[0]
    where = ".".join(str(part) for part in err.get("loc", ()))
    return f"Wrong JSON shape: {err['msg']}" + (f" ({where})" if where else "")


def parse_translations(raw: str, expected_ids: list[int], *, lenient: bool = False) -> dict[int, str]:
    """Validate LLM output.

    `lenient` is for the last attempt: entries without a translation, missing ids and
    unknown ids no longer fail the page; those texts stay untranslated instead.
    """
    data = _normalize(_load_json(raw))
    if lenient and isinstance(data, dict) and isinstance(data.get("translations"), list):
        kept = []
        for item in data["translations"]:
            if not isinstance(item, dict) or "id" not in item:
                continue  # nothing to place it by
            if not isinstance(item.get("translation"), str):
                item = {**item, "translation": ""}
            kept.append(item)
        data = {**data, "translations": kept}
    try:
        parsed = TranslationResponse.model_validate(data)
    except ValidationError as e:
        raise InvalidOutputError(_shape_error(e)) from e

    result: dict[int, str] = {}
    for item in parsed.translations:
        if item.id in result:
            if lenient:
                continue  # keep the first
            raise InvalidOutputError(f"id {item.id} appears more than once")
        result[item.id] = item.translation.strip()

    expected = set(expected_ids)
    missing = sorted(expected - result.keys())
    extra = sorted(result.keys() - expected)
    if lenient:
        if not expected & result.keys():
            raise InvalidOutputError("no entry matches the page's ids")
        if missing or extra:
            logger.warning("Accepting incomplete LLM output: missing ids %s, unknown ids %s", missing, extra)
        return {i: result.get(i, "") for i in expected_ids}
    if missing or extra:
        detail = []
        if missing:
            detail.append(f"id hilang: {missing}")
        if extra:
            detail.append(f"unknown id: {extra}")
        raise InvalidOutputError(", ".join(detail))
    return result


def parse_names(raw: str) -> list[GlossaryTerm]:
    """Names list from the LLM output; anything malformed is dropped, never retried."""
    try:
        data = _load_json(raw)
    except InvalidOutputError:
        return []
    items = data.get("names") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return []
    out: list[GlossaryTerm] = []
    for item in items:
        try:
            name = NameItem.model_validate(item)
        except ValidationError:
            continue
        if name.source.strip() and name.target.strip():
            out.append(GlossaryTerm(source=name.source.strip(), target=name.target.strip()))
    return out


def names_on_page(names: list[GlossaryTerm], texts: list[str], translations: list[str]) -> list[GlossaryTerm]:
    """Keep names whose source is on the page and whose translation was really used."""
    used = match_form(" ".join(translations))
    return [n for n in relevant_terms(names, texts) if match_form(n.target) in used]


class LLMTranslator(ABC):
    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self.usage = UsageStats()
        # Names used on the last translated page (glossary learning)
        self.last_terms: list[GlossaryTerm] = []
        self._want_names = False

    @abstractmethod
    async def _complete(self, system: str, user: str) -> str:
        """Return raw JSON."""

    async def translate_page(
        self, texts: list[str], options: TranslationOptions, in_bubble: list[bool] | None = None
    ) -> list[str]:
        """Translate one page; `in_bubble` marks texts inside speech bubbles."""
        self.last_terms = []
        flags = in_bubble if in_bubble is not None and len(in_bubble) == len(texts) else [False] * len(texts)
        items = [
            TextItem(id=i, text=t.strip(), in_bubble=flags[i]) for i, t in enumerate(texts) if t and t.strip()
        ]
        if not items:
            return ["" for _ in texts]

        if options.glossary:
            # Only the terms on this page, so a long series glossary keeps the prompt small
            page_terms = relevant_terms(options.glossary, [it.text for it in items], self.settings.glossary_prompt_limit)
            options = options.model_copy(update={"glossary": page_terms})
        # Names are only kept for a series
        self._want_names = self.settings.glossary_auto_learn and bool(options.title)
        system = build_system_prompt(options, learn_names=self._want_names)
        user = build_user_prompt(items, options)
        expected_ids = [it.id for it in items]

        last_error: str | None = None
        for attempt in range(self.settings.llm_max_retries + 1):
            prompt = user if last_error is None else user + build_retry_note(last_error)
            if attempt:
                self.usage.retries += 1
                logger.warning("Translation retry %d: %s", attempt, last_error)
            last_attempt = attempt == self.settings.llm_max_retries
            try:
                raw = await self._complete_with_backoff(system, prompt)
                # Last try: an entry or two left empty beats losing the whole page
                translated = parse_translations(raw, expected_ids, lenient=last_attempt)
            except InvalidOutputError as e:
                last_error = str(e)
                continue
            out = [translated.get(i, "") for i in range(len(texts))]
            if self._want_names:
                self.last_terms = names_on_page(parse_names(raw), [it.text for it in items], out)
            return out

        raise TranslationError(
            f"LLM output still invalid after {self.settings.llm_max_retries + 1} attempts: {last_error}"
        )

    BACKOFF_SECONDS = 5.0

    async def _complete_with_backoff(self, system: str, user: str) -> str:
        """Extra retries for 429 and 5xx on top of the SDK's own quick ones.

        Only the error path waits; a normal request goes straight through.
        """
        for attempt in range(4):
            try:
                return await self._complete(system, user)
            except (anthropic.RateLimitError, openai.RateLimitError) as e:
                if attempt == 3:
                    raise RateLimitedError(f"LLM rate limit (429): {e}") from e
                reason = "Rate limited"
            except (anthropic.InternalServerError, openai.InternalServerError) as e:
                # 500/502/503/529: "model is experiencing high demand" and the like
                if attempt == 3:
                    raise ProviderBusyError(f"LLM server busy ({e.status_code}): {e}") from e
                reason = f"LLM server busy ({e.status_code})"
            except (anthropic.APIConnectionError, openai.APIConnectionError) as e:
                # Timeouts included; the SDK already retried them, so the page waits in the queue instead
                raise ProviderBusyError(f"LLM server unreachable or too slow: {type(e).__name__}") from e
            wait = self.BACKOFF_SECONDS * (2**attempt) + random.uniform(0, 1)
            logger.warning("%s, waiting %.0fs", reason, wait)
            await asyncio.sleep(wait)
        raise AssertionError("unreachable")


class ClaudeTranslator(LLMTranslator):
    """Anthropic Messages API."""

    BASIC_MAX_TOKENS = 8192

    def __init__(
        self,
        settings: Settings | None = None,
        client: anthropic.AsyncAnthropic | None = None,
        *,
        model: str | None = None,
        api_key: str | None = None,
        base_url: str | None = None,
    ) -> None:
        super().__init__(settings)
        self.model = model or self.settings.llm_model
        self.client = client or anthropic.AsyncAnthropic(
            api_key=api_key or self.settings.anthropic_api_key or None,  # SDK default
            base_url=base_url or None,
            timeout=self.settings.llm_timeout_seconds,
        )
        # Extended request
        self._rich = True

    async def _create(self, system: str, user: str, *, rich: bool) -> Any:
        messages = [{"role": "user", "content": user}]
        if not rich:
            return await self.client.messages.create(
                model=self.model, max_tokens=self.BASIC_MAX_TOKENS, system=system, messages=messages
            )
        return await self.client.beta.messages.create(
            model=self.model,
            max_tokens=16000,
            system=system,
            messages=messages,
            thinking={"type": "adaptive"},
            output_config={
                "effort": self.settings.llm_effort,
                "format": {
                    "type": "json_schema",
                    "schema": TRANSLATION_WITH_NAMES_JSON_SCHEMA if self._want_names else TRANSLATION_JSON_SCHEMA,
                },
            },
            # Refusal fallback
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
        )

    async def _complete(self, system: str, user: str) -> str:
        try:
            response = await self._create(system, user, rich=self._rich)
        except anthropic.BadRequestError as e:
            if not self._rich:
                raise
            # Plain fallback
            logger.warning("%s rejected the extended request (%s); using a plain request", self.model, e.message)
            response = await self._create(system, user, rich=False)
            self._rich = False
        self.usage.requests += 1
        self.usage.input_tokens += response.usage.input_tokens
        self.usage.output_tokens += response.usage.output_tokens
        self.usage.models.add(response.model)

        if response.stop_reason == "refusal":
            details = getattr(response, "stop_details", None)
            category = details.category if details else None
            raise TranslationError(f"The model declined to translate this page (category: {category})")
        if response.stop_reason == "max_tokens":
            raise InvalidOutputError("output truncated (max_tokens)")
        text = next((b.text for b in response.content if b.type == "text"), None)
        if text is None:
            raise InvalidOutputError("no text block in response")
        return text


class OpenAICompatTranslator(LLMTranslator):
    """Chat Completions API."""

    def __init__(
        self,
        settings: Settings | None = None,
        client: openai.AsyncOpenAI | None = None,
        *,
        model: str | None = None,
        api_key: str | None = None,
        base_url: str | None = None,
    ) -> None:
        super().__init__(settings)
        self.model = model or self.settings.llm_model
        if base_url is None:
            # Built without a provider (OpenAI itself): its own settings. make_translator passes the
            # provider's URL, and then OPENAI_API_KEY must not be sent to another provider.
            base_url = self.settings.openai_api_base or None
            api_key = api_key or self.settings.openai_api_key
        if not api_key and base_url:
            api_key = "not-needed"  # local server
        self.client = client or openai.AsyncOpenAI(
            api_key=api_key, base_url=base_url, timeout=self.settings.llm_timeout_seconds
        )
        # Output format, strictest first; a server that rejects one drops to the next for good
        self._formats = list(self.FORMATS)

    FORMATS = ("json_schema", "json_object", "text")

    def _response_format(self, kind: str) -> dict[str, Any] | None:
        if kind == "json_schema":
            # Structured output: the server keeps every required field in place
            schema = TRANSLATION_WITH_NAMES_JSON_SCHEMA if self._want_names else TRANSLATION_JSON_SCHEMA
            return {"type": "json_schema", "json_schema": {"name": "page_translation", "strict": True, "schema": schema}}
        if kind == "json_object":
            return {"type": "json_object"}
        return None

    async def _create(self, system: str, user: str, *, kind: str) -> Any:
        kwargs: dict[str, Any] = {
            "model": self.model,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        }
        response_format = self._response_format(kind)
        if response_format is not None:
            kwargs["response_format"] = response_format
        return await self.client.chat.completions.create(**kwargs)

    async def _complete(self, system: str, user: str) -> str:
        # A 400 can have other causes (a bad key, a refused page), so a lower format is kept
        # for later pages only once it worked, as the Claude translator does
        formats = list(self._formats)
        while True:
            kind = formats[0]
            try:
                response = await self._create(system, user, kind=kind)
                break
            except (openai.BadRequestError, openai.UnprocessableEntityError) as e:
                if len(formats) == 1:
                    raise
                formats.pop(0)
                logger.warning("%s rejected %s output (%s); retrying with %s", self.model, kind, e.message, formats[0])
        self._formats = formats
        self.usage.requests += 1
        if response.usage:
            self.usage.input_tokens += response.usage.prompt_tokens or 0
            self.usage.output_tokens += response.usage.completion_tokens or 0
        self.usage.models.add(response.model or self.model)
        if not response.choices:
            raise InvalidOutputError("empty response")
        choice = response.choices[0]
        if choice.finish_reason == "length":
            raise InvalidOutputError("output truncated (length)")
        if choice.finish_reason == "content_filter":
            raise TranslationError("The provider's content filter blocked this page")
        if not choice.message.content:
            raise InvalidOutputError("empty response")
        return choice.message.content


def make_translator(settings: Settings | None = None, model: str | None = None) -> LLMTranslator:
    """Build translator."""
    settings = settings or get_settings()
    provider, name = settings.resolve_model(model)
    api_key, base_url = settings.provider_credentials(provider)
    cls = ClaudeTranslator if settings.protocol(provider) == "claude" else OpenAICompatTranslator
    return cls(settings, model=name, api_key=api_key, base_url=base_url)
