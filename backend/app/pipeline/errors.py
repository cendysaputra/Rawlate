"""Pipeline errors shared by worker and translators (no heavy imports)."""

from __future__ import annotations


class RateLimitedError(RuntimeError):
    """LLM provider kept answering 429; retry the page later."""


class EngineError(RuntimeError):
    """Page failed inside the remote engine (message keeps the original error)."""
