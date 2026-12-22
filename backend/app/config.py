"""App settings from env."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent

Effort = Literal["low", "medium", "high", "xhigh", "max"]
Protocol = Literal["claude", "openai"]

# Provider base URLs
OPENAI_COMPATIBLE: dict[str, str | None] = {
    "openai": None,
    "openrouter": "https://openrouter.ai/api/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai/",
    "deepseek": "https://api.deepseek.com",
    "groq": "https://api.groq.com/openai/v1",
    "mistral": "https://api.mistral.ai/v1",
    "xai": "https://api.x.ai/v1",
    "ollama": "http://localhost:11434/v1",
}
PROVIDER_ALIASES = {"anthropic": "claude"}
PROVIDERS = ("claude", *OPENAI_COMPATIBLE)
PLACEHOLDER_API_KEYS = {"change-me-to-a-random-string", "changeme", "change-me"}


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # API access
    api_key: str = Field(default="", description="Static X-API-Key value")
    auth_max_failures: int = Field(default=10, ge=1, description="Wrong keys per client per 5 minutes before 429")
    enable_docs: bool = Field(default=False, description="Expose /docs and /openapi.json")

    # LLM translator
    llm_provider: str = Field(default="claude", description="claude or an OpenAI-compatible provider")
    llm_model: str = "claude-opus-5-5"
    llm_api_key: str | None = Field(default=None, description="Key for LLM_PROVIDER")
    llm_base_url: str | None = Field(default=None, description="Base URL for LLM_PROVIDER")
    llm_allowed_models: str = Field(default="", description="Comma-separated per-job models; empty: any")
    llm_effort: Effort = Field(default="medium", description="Claude thinking effort")
    llm_max_retries: int = Field(default=2, ge=0, description="Retries on invalid JSON")
    llm_timeout_seconds: float = 120.0
    llm_context_lines: int = Field(
        default=12, ge=0, le=60, description="Lines from the pages before sent along as context; 0: none"
    )

    # Glossary per series
    glossary_auto_learn: bool = Field(default=True, description="Keep the names the LLM uses as learned terms")
    glossary_prompt_limit: int = Field(default=60, ge=0, description="Glossary terms per page prompt; 0: all")

    # Provider credentials
    anthropic_api_key: str | None = None
    openai_api_key: str | None = None
    openai_api_base: str | None = Field(default=None, description="Base URL server OpenAI-compatible")

    # Engine
    use_gpu: bool = Field(default=False, description="Use CUDA/MPS GPU")
    engine_model_dir: str = Field(default="", description="Engine model folder; empty: backend/engine/models")
    fast_overlay: bool = Field(default=True, description="Send text boxes first, render pages after")
    engine_backend: Literal["local", "modal"] = Field(default="local", description="Run the engine here or on Modal")

    # Modal GPU (engine_backend=modal)
    modal_token_id: str = Field(default="", description="Modal token ID")
    modal_token_secret: str = Field(default="", description="Modal token secret")
    modal_gpu: str = Field(default="T4", description="Modal GPU type, e.g. T4, L4, A10G")
    modal_idle_seconds: int = Field(default=120, ge=2, le=1200, description="Keep the GPU warm this long after a page")
    modal_fallback_local: bool = Field(default=True, description="Use the local CPU engine when Modal is unreachable")

    # Next chapter made ahead
    prefetch_enabled: bool = Field(default=True, description="Accept chapters made ahead (lowest priority)")
    prefetch_max_queued: int = Field(default=2, ge=0, le=10, description="Unfinished chapters made ahead at once")
    prefetch_quota_reserve: int = Field(
        default=50, ge=0, description="With a daily limit, pages left for chapters being read before ahead ones wait"
    )
    prefetch_keep_days: int = Field(default=7, ge=0, description="Delete chapters made ahead and never opened; 0 keeps")

    # LLM quota
    daily_page_limit: int = Field(default=0, ge=0, description="Pages sent to the LLM per day; 0: no limit")
    daily_reset_hour_utc: int = Field(default=8, ge=0, le=23, description="Hour (UTC) the daily count resets")

    # Storage
    storage_dir: Path = BACKEND_DIR / "storage"
    database_url: str = Field(default="", description="Empty: <storage_dir>/rawlate.db")
    result_format: Literal["webp", "jpeg", "png"] = Field(default="webp", description="Result image format")
    result_quality: int = Field(default=90, ge=40, le=100, description="WebP/JPEG quality")
    job_retention_days: int = Field(default=0, ge=0, description="Delete finished jobs after N days; 0 keeps them")

    # Server
    max_upload_mb: int = Field(default=200, ge=1, description="Max upload per job")
    max_pages_per_job: int = Field(default=500, ge=1)
    max_image_megapixels: float = Field(
        default=50, gt=0, description="Largest page (width x height, million pixels), checked before decoding"
    )
    max_stitch_megapixels: float = Field(
        default=100, gt=0, description="Webtoon slices decoded at once when stitching; bigger groups are split"
    )
    cors_origins: str = Field(default="*", description="Comma-separated web origins")

    # Fetch chapter from link
    fetch_timeout_seconds: float = Field(default=20.0, gt=0, description="Per request")
    fetch_max_html_mb: float = Field(default=5.0, gt=0, description="Max chapter page size")
    fetch_concurrency: int = Field(default=4, ge=1, le=16, description="Parallel image downloads")
    fetch_total_seconds: float = Field(default=300.0, gt=0, description="Whole link job (page + images)")
    fetch_parallel_jobs: int = Field(default=2, ge=1, le=8, description="Link jobs at once (memory)")
    fetch_user_agent: str = Field(
        default=(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/140.0.0.0 Safari/537.36"
        ),
        description="User-Agent for link fetches",
    )
    fetch_max_jobs_per_hour: int = Field(default=30, ge=0, description="Link jobs per hour; 0 disables links")

    @field_validator("llm_provider")
    @classmethod
    def _known_provider(cls, value: str) -> str:
        name = value.strip().lower()
        name = PROVIDER_ALIASES.get(name, name)
        if name not in PROVIDERS:
            raise ValueError(f"LLM_PROVIDER must be one of: {', '.join(PROVIDERS)}")
        return name

    @model_validator(mode="after")
    def _derive_paths(self) -> Settings:
        if not self.storage_dir.is_absolute():
            self.storage_dir = (BACKEND_DIR / self.storage_dir).resolve()
        if not self.database_url:
            database = self.storage_dir / "rawlate.db"
            legacy = self.storage_dir / "panelingo.db"
            if not database.exists() and legacy.exists():
                database = legacy  # keep the database made before the rename to Rawlate
            self.database_url = f"sqlite:///{database}"
        return self

    # API key

    @property
    def model_dir(self) -> Path:
        """Engine model folder in use."""
        return Path(self.engine_model_dir) if self.engine_model_dir else BACKEND_DIR / "engine" / "models"

    @property
    def max_image_pixels(self) -> int:
        return int(self.max_image_megapixels * 1_000_000)

    @property
    def max_stitch_pixels(self) -> int:
        return int(self.max_stitch_megapixels * 1_000_000)

    @property
    def api_key_usable(self) -> bool:
        """Key is set."""
        return bool(self.api_key) and self.api_key.strip().lower() not in PLACEHOLDER_API_KEYS

    # LLM providers

    @staticmethod
    def protocol(provider: str) -> Protocol:
        return "claude" if provider == "claude" else "openai"

    def provider_credentials(self, provider: str) -> tuple[str | None, str | None]:
        """Key and URL."""
        default = provider == self.llm_provider
        key = self.llm_api_key if default else None
        base = self.llm_base_url if default else None
        if provider == "claude":
            key = key or self.anthropic_api_key
        elif provider == "openai":
            key = key or self.openai_api_key
            base = base or self.openai_api_base
        if provider != "claude":
            base = base or OPENAI_COMPATIBLE[provider]
        return key or None, base or None

    def provider_configured(self, provider: str) -> bool:
        if provider == self.llm_provider:
            return True
        key, _ = self.provider_credentials(provider)
        return key is not None

    def resolve_model(self, spec: str | None) -> tuple[str, str]:
        """Provider and model."""
        spec = (spec or "").strip()
        if not spec:
            return self.llm_provider, self.llm_model
        provider, model = self.llm_provider, spec
        head, sep, tail = spec.partition(":")
        head = PROVIDER_ALIASES.get(head.lower(), head.lower())
        if sep and head in PROVIDERS:  # provider prefix
            provider, model = head, tail.strip()
        if not model:
            raise ValueError("Model name is empty")
        if not self.provider_configured(provider):
            raise ValueError(f"Provider '{provider}' has no API key configured on the server")
        allowed = {m.strip() for m in self.llm_allowed_models.split(",") if m.strip()}
        if allowed and spec not in allowed and model not in allowed:
            raise ValueError(f"Model '{spec}' is not in LLM_ALLOWED_MODELS")
        return provider, model


@lru_cache
def get_settings() -> Settings:
    return Settings()
