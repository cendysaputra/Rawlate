from __future__ import annotations

import pytest

from app import security
from app.config import Settings
from app.security import FailureLimiter, key_status


def settings(**kw: object) -> Settings:
    return Settings(_env_file=None, **kw)


def test_key_status() -> None:
    s = settings(api_key="rahasia-panjang")
    assert key_status(s, "rahasia-panjang") == "ok"
    assert key_status(s, "rahasia-panjanG") == "invalid"
    assert key_status(s, "") == "invalid"
    assert key_status(s, None) == "invalid"
    assert key_status(s, "rahasi\xe9") == "invalid"
    assert key_status(settings(api_key=""), "apa-saja") == "unset"
    assert key_status(settings(api_key="Change-Me-To-A-Random-String"), "Change-Me-To-A-Random-String") == "unset"


def test_limiter_blocks_then_expires(monkeypatch: pytest.MonkeyPatch) -> None:
    now = [1000.0]
    monkeypatch.setattr(security.time, "monotonic", lambda: now[0])
    limiter = FailureLimiter(max_failures=3, window=60)
    for _ in range(2):
        limiter.record("a")
    assert limiter.retry_after("a") == 0
    limiter.record("a")
    assert 0 < limiter.retry_after("a") <= 61
    assert limiter.retry_after("b") == 0  # per client
    now[0] += 61
    assert limiter.retry_after("a") == 0


def test_limiter_bounds_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(security, "MAX_TRACKED_CLIENTS", 5)
    limiter = FailureLimiter(max_failures=3)
    for i in range(50):
        limiter.record(f"client-{i}")
    assert len(limiter._failures) <= 5


def test_allowed_models_and_default_credentials() -> None:
    s = settings(llm_provider="openai", llm_api_key="k", llm_base_url="http://host:1234/v1", llm_allowed_models="a, b")
    assert s.provider_credentials("openai") == ("k", "http://host:1234/v1")
    assert s.resolve_model("a") == ("openai", "a")
    assert s.resolve_model(None) == ("openai", s.llm_model)  # default always allowed
    with pytest.raises(ValueError, match="LLM_ALLOWED_MODELS"):
        s.resolve_model("c")
    with pytest.raises(ValueError, match="empty"):
        s.resolve_model("openai:")
    assert settings(llm_provider="Anthropic").llm_provider == "claude"
