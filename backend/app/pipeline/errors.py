"""Pipeline errors shared by worker and translators (no heavy imports)."""

from __future__ import annotations


class RateLimitedError(RuntimeError):
    """LLM provider kept answering 429; retry the page later."""
