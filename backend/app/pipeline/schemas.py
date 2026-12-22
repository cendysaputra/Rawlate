"""LLM translator types."""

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


class ContextLine(BaseModel):
    """A line from an earlier page of the chapter, already translated."""

    source: str
    translation: str


class TranslationOptions(BaseModel):
    source_lang: SourceLang = "auto"
    honorifics: HonorificMode = Field(
        default="keep",
        description="keep or adapt honorifics",
    )
    translate_sfx: bool = Field(default=False, description="Translate sound effects")
    title: str | None = Field(default=None, description="Title for glossary")
    glossary: list[GlossaryTerm] = Field(default_factory=list)
    context: list[ContextLine] = Field(default_factory=list, description="Last lines before this page, oldest first")
    extra_instructions: str | None = None


class TextItem(BaseModel):
    id: int
    text: str
    in_bubble: bool = False  # inside a speech bubble: dialogue, always translated


class TranslationItem(BaseModel):
    id: int
    translation: str


class NameItem(BaseModel):
    """A name or term the LLM translated on the page."""

    source: str
    target: str


class TranslationResponse(BaseModel):
    """Expected LLM output."""

    translations: list[TranslationItem]


# Structured output schema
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

# Same, plus the names used on the page (glossary learning)
TRANSLATION_WITH_NAMES_JSON_SCHEMA: dict = {
    "type": "object",
    "properties": {
        **TRANSLATION_JSON_SCHEMA["properties"],
        "names": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "source": {"type": "string"},
                    "target": {"type": "string"},
                },
                "required": ["source", "target"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["translations", "names"],
    "additionalProperties": False,
}
