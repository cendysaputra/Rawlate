"""App settings from env."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, model_validator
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

    # API access
    api_key: str = Field(default="", description="Static X-API-Key value")

    # LLM translator
    llm_provider: LLMProvider = "claude"
    llm_model: str = "claude-opus-5-5"
    llm_effort: Effort = Field(default="medium", description="Claude thinking effort")
    llm_max_retries: int = Field(default=2, ge=0, description="Retries on invalid JSON")
    llm_timeout_seconds: float = 120.0

    # Credentials (optional)
    anthropic_api_key: str | None = None
    openai_api_key: str | None = None
    openai_api_base: str | None = Field(default=None, description="Base URL server OpenAI-compatible")

    # Engine
    use_gpu: bool = Field(default=False, description="Use CUDA/MPS GPU")

    # Storage
    storage_dir: Path = BACKEND_DIR / "storage"
    database_url: str = Field(default="", description="Empty: <storage_dir>/panelingo.db")

    # Server
    max_upload_mb: int = Field(default=200, description="Max upload per job")
    max_pages_per_job: int = 500
    cors_origins: str = Field(default="*", description="Comma-separated web origins")

    @model_validator(mode="after")
    def _derive_paths(self) -> Settings:
        if not self.storage_dir.is_absolute():
            self.storage_dir = (BACKEND_DIR / self.storage_dir).resolve()
        if not self.database_url:
            self.database_url = f"sqlite:///{self.storage_dir / 'panelingo.db'}"
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
