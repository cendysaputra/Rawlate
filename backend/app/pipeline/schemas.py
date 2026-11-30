"""Tipe data untuk translator LLM."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

SourceLang = Literal["ja", "ko", "zh", "en", "auto"]
HonorificMode = Literal["keep", "adapt"]

SOURCE_LANG_NAMES: dict[str, str] = {
    "ja": "Jepang",
    "ko": "Korea",
    "zh": "Mandarin",
    "en": "Inggris",
    "auto": "deteksi otomatis (Jepang/Korea/Mandarin/Inggris)",
}


class GlossaryTerm(BaseModel):
    source: str
    target: str
    note: str | None = None


class TranslationOptions(BaseModel):
    source_lang: SourceLang = "auto"
    honorifics: HonorificMode = Field(
        default="keep",
        description="keep: pertahankan -san/-kun/senpai/oppa; adapt: ganti padanan Indonesia (Kak, Pak, dll.)",
    )
    translate_sfx: bool = Field(default=False, description="Terjemahkan efek suara (SFX) atau biarkan asli")
    title: str | None = Field(default=None, description="Judul, untuk konteks dan glosarium")
    glossary: list[GlossaryTerm] = Field(default_factory=list)
    extra_instructions: str | None = None


class TextItem(BaseModel):
    id: int
    text: str


class TranslationItem(BaseModel):
    id: int
    translation: str


class TranslationResponse(BaseModel):
    """Bentuk JSON yang wajib dikembalikan LLM."""

    translations: list[TranslationItem]


# JSON Schema untuk structured output (Claude) — harus additionalProperties: false.
TRANSLATION_JSON_SCHEMA: dict = {
    "type": "object",
    "properties": {
        "translations": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "integer"},
                    "translation": {"type": "string"},
                },
                "required": ["id", "translation"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["translations"],
    "additionalProperties": False,
}
