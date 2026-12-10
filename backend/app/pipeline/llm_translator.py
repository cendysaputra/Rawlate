"""Translator LLM: satu request per halaman, output JSON tervalidasi + retry.

Provider:
- `ClaudeTranslator` (default): Anthropic SDK, structured output JSON schema.
- `OpenAICompatTranslator`: server apa pun yang kompatibel dengan OpenAI Chat Completions.
"""

from __future__ import annotations

import asyncio
import json
import logging
import random
from abc import ABC, abstractmethod
from dataclasses import dataclass, field

import anthropic
import openai
from pydantic import ValidationError

from app.config import Settings, get_settings
from app.pipeline.prompt import build_retry_note, build_system_prompt, build_user_prompt
from app.pipeline.schemas import (
    TRANSLATION_JSON_SCHEMA,
    TextItem,
    TranslationOptions,
    TranslationResponse,
)

logger = logging.getLogger(__name__)


class TranslationError(RuntimeError):
    """Terjemahan gagal setelah semua retry."""


class InvalidOutputError(ValueError):
    """Output LLM tidak sesuai format/isi yang diminta. Bisa di-retry."""


@dataclass
class UsageStats:
    requests: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    retries: int = 0
    models: set[str] = field(default_factory=set)


def parse_translations(raw: str, expected_ids: list[int]) -> dict[int, str]:
    """Parse dan validasi output LLM. Raise InvalidOutputError kalau rusak atau tidak lengkap."""
    text = raw.strip()
    # Toleransi untuk provider tanpa structured output yang membungkus JSON dengan ```json ... ```
    if text.startswith("```"):
        text = text.strip("`")
        text = text.removeprefix("json").strip()
    try:
        data = json.loads(text)
    except json.JSONDecodeError as e:
        raise InvalidOutputError(f"JSON tidak valid: {e.msg}") from e
    try:
        parsed = TranslationResponse.model_validate(data)
    except ValidationError as e:
        raise InvalidOutputError(f"struktur JSON salah: {e.errors()[0]['msg']}") from e

    result: dict[int, str] = {}
    for item in parsed.translations:
        if item.id in result:
            raise InvalidOutputError(f"id {item.id} muncul lebih dari sekali")
        result[item.id] = item.translation.strip()

    expected = set(expected_ids)
    missing = sorted(expected - result.keys())
    extra = sorted(result.keys() - expected)
    if missing or extra:
        detail = []
        if missing:
            detail.append(f"id hilang: {missing}")
        if extra:
            detail.append(f"id tidak dikenal: {extra}")
        raise InvalidOutputError(", ".join(detail))
    return result


class LLMTranslator(ABC):
    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self.usage = UsageStats()

    @abstractmethod
    async def _complete(self, system: str, user: str) -> str:
        """Kirim satu request, kembalikan teks JSON mentah."""

    async def translate_page(self, texts: list[str], options: TranslationOptions) -> list[str]:
        """Terjemahkan semua teks satu halaman sekaligus. Urutan output = urutan input."""
        items = [TextItem(id=i, text=t.strip()) for i, t in enumerate(texts) if t and t.strip()]
        if not items:
            return ["" for _ in texts]

        system = build_system_prompt(options)
        user = build_user_prompt(items, options)
        expected_ids = [it.id for it in items]

        last_error: str | None = None
        for attempt in range(self.settings.llm_max_retries + 1):
            prompt = user if last_error is None else user + build_retry_note(last_error)
            if attempt:
                self.usage.retries += 1
                logger.warning("Retry terjemahan %d: %s", attempt, last_error)
            try:
                raw = await self._complete_with_backoff(system, prompt)
                translated = parse_translations(raw, expected_ids)
            except InvalidOutputError as e:
                last_error = str(e)
                continue
            return [translated.get(i, "") for i in range(len(texts))]

        raise TranslationError(
            f"Output LLM tetap tidak valid setelah {self.settings.llm_max_retries + 1} percobaan: {last_error}"
        )

    async def _complete_with_backoff(self, system: str, user: str) -> str:
        """SDK sudah retry 429/5xx; ini lapisan tambahan untuk rate limit yang berkepanjangan."""
        delay = 5.0
        for attempt in range(4):
            try:
                return await self._complete(system, user)
            except (anthropic.RateLimitError, openai.RateLimitError):
                if attempt == 3:
                    raise
                wait = delay * (2**attempt) + random.uniform(0, 1)
                logger.warning("Kena rate limit, tunggu %.0f dtk", wait)
                await asyncio.sleep(wait)
        raise AssertionError("unreachable")


class ClaudeTranslator(LLMTranslator):
    def __init__(self, settings: Settings | None = None, client: anthropic.AsyncAnthropic | None = None) -> None:
        super().__init__(settings)
        self.client = client or anthropic.AsyncAnthropic(
            api_key=self.settings.anthropic_api_key or None,  # None → kredensial default SDK
            timeout=self.settings.llm_timeout_seconds,
        )

    async def _complete(self, system: str, user: str) -> str:
        response = await self.client.beta.messages.create(
            model=self.settings.llm_model,
            max_tokens=16000,
            system=system,
            messages=[{"role": "user", "content": user}],
            thinking={"type": "adaptive"},
            output_config={
                "effort": self.settings.llm_effort,
                "format": {"type": "json_schema", "schema": TRANSLATION_JSON_SCHEMA},
            },
            # Kalau model utama menolak (refusal), API otomatis mencoba model cadangan.
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
        )
        self.usage.requests += 1
        self.usage.input_tokens += response.usage.input_tokens
        self.usage.output_tokens += response.usage.output_tokens
        self.usage.models.add(response.model)

        if response.stop_reason == "refusal":
            category = response.stop_details.category if response.stop_details else None
            raise TranslationError(f"Model menolak menerjemahkan halaman ini (kategori: {category})")
        if response.stop_reason == "max_tokens":
            raise InvalidOutputError("output terpotong (max_tokens)")
        text = next((b.text for b in response.content if b.type == "text"), None)
        if text is None:
            raise InvalidOutputError("tidak ada blok teks di respons")
        return text


class OpenAICompatTranslator(LLMTranslator):
    def __init__(self, settings: Settings | None = None, client: openai.AsyncOpenAI | None = None) -> None:
        super().__init__(settings)
        self.client = client or openai.AsyncOpenAI(
            api_key=self.settings.openai_api_key,
            base_url=self.settings.openai_api_base,
            timeout=self.settings.llm_timeout_seconds,
        )

    async def _complete(self, system: str, user: str) -> str:
        response = await self.client.chat.completions.create(
            model=self.settings.llm_model,
            messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
            response_format={"type": "json_object"},
        )
        self.usage.requests += 1
        if response.usage:
            self.usage.input_tokens += response.usage.prompt_tokens
            self.usage.output_tokens += response.usage.completion_tokens
        self.usage.models.add(response.model)
        choice = response.choices[0]
        if choice.finish_reason == "length":
            raise InvalidOutputError("output terpotong (length)")
        if not choice.message.content:
            raise InvalidOutputError("respons kosong")
        return choice.message.content


def make_translator(settings: Settings | None = None) -> LLMTranslator:
    settings = settings or get_settings()
    if settings.llm_provider == "claude":
        return ClaudeTranslator(settings)
    return OpenAICompatTranslator(settings)
