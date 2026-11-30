"""Konfigurasi aplikasi, dibaca dari environment / backend/.env."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent

LLMProvider = Literal["claude", "openai"]
Effort = Literal["low", "medium", "high", "xhigh", "max"]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Akses API backend (Fase 2)
    api_key: str = Field(default="", description="API key statis untuk header X-API-Key")

    # Translator LLM
    llm_provider: LLMProvider = "claude"
    llm_model: str = "claude-opus-5-5"
    llm_effort: Effort = Field(default="medium", description="Hanya untuk Claude: kedalaman berpikir")
    llm_max_retries: int = Field(default=2, ge=0, description="Retry kalau output JSON rusak/tidak lengkap")
    llm_timeout_seconds: float = 120.0

    # Kredensial. Claude: kosongkan untuk memakai kredensial default SDK.
    anthropic_api_key: str | None = None
    openai_api_key: str | None = None
    openai_api_base: str | None = Field(default=None, description="Base URL server OpenAI-compatible")

    # Penyimpanan
    database_url: str = f"sqlite:///{BACKEND_DIR / 'storage' / 'panelingo.db'}"


@lru_cache
def get_settings() -> Settings:
    return Settings()
