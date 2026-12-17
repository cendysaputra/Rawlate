from __future__ import annotations

import asyncio
import pickle
import re
import subprocess
from pathlib import Path
from typing import Any

import pytest
from PIL import Image

from app.config import BACKEND_DIR, Settings
from app.pipeline import modal_engine as me
from app.pipeline.errors import EngineError, RateLimitedError
from app.pipeline.processor import EngineProcessor, OverlayPage, ProcessedPage, Region, make_processor
from app.pipeline.schemas import GlossaryTerm, TranslationOptions


class FakeEngine:
    """Stands in for EngineProcessor inside the GPU container."""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.error: Exception | None = None

    async def process(
        self,
        image: Image.Image,
        options: TranslationOptions,
        *,
        font: str | None = None,
        model: str | None = None,
        fixed_translations: list[Region] | None = None,
    ) -> ProcessedPage:
        if self.error:
            raise self.error
        self.calls.append(
            {"kind": "process", "size": image.size, "options": options, "font": font, "model": model,
             "fixed": fixed_translations}
        )
        return ProcessedPage(png=b"png-" + bytes(str(image.size), "ascii"), regions=[Region("こんにちは", "Halo")])

    async def overlay(self, image: Image.Image, options: TranslationOptions, *, model: str | None = None) -> OverlayPage:
        if self.error:
            raise self.error
        self.calls.append({"kind": "overlay", "size": image.size, "model": model})
        return OverlayPage(
            regions=[Region("a", "b")],
            overlay={"boxes": [{"x": 1}]},
            terms=[GlossaryTerm(source="성진우", target="Sung Jin-woo")],
        )


class FakeCalls:
    """Remote calls that pickle like Modal does, then run the container code."""

    def __init__(self, engine: FakeEngine) -> None:
        self.engine = engine
        self.closed = False

    async def _run(self, serve: Any, req: dict[str, Any]) -> dict[str, Any]:
        req = pickle.loads(pickle.dumps(req))
        try:
            resp = await me.guard(serve(self.engine, req))
        except Exception as e:  # noqa: BLE001
            raise pickle.loads(pickle.dumps(e)) from None
        return pickle.loads(pickle.dumps(resp))

    async def process(self, req: dict[str, Any]) -> dict[str, Any]:
        return await self._run(me.serve_process, req)

    async def overlay(self, req: dict[str, Any]) -> dict[str, Any]:
        return await self._run(me.serve_overlay, req)

    async def close(self) -> None:
        self.closed = True


class LocalEngine(EngineProcessor):
    def __init__(self) -> None:
        self.calls = 0

    async def process(self, image: Image.Image, options: TranslationOptions, **kw: Any) -> ProcessedPage:  # type: ignore[override]
        self.calls += 1
        return ProcessedPage(png=b"local", regions=[])

    async def overlay(self, image: Image.Image, options: TranslationOptions, **kw: Any) -> OverlayPage:  # type: ignore[override]
        self.calls += 1
        return OverlayPage(regions=[], overlay=None, png=b"local")


def settings(**kw: Any) -> Settings:
    return Settings(_env_file=None, **kw)  # type: ignore[call-arg]


OPTIONS = TranslationOptions(source_lang="ja", title="X", glossary=[GlossaryTerm(source="先輩", target="Senpai")])


def test_engine_ref_matches_dockerfile_and_submodule() -> None:
    docker = (BACKEND_DIR / "Dockerfile").read_text()
    assert re.search(r"ARG ENGINE_REF=(\w+)", docker).group(1) == me.ENGINE_REF  # type: ignore[union-attr]
    tree = subprocess.run(
        ["git", "ls-tree", "HEAD", "engine"], cwd=BACKEND_DIR, capture_output=True, text=True, check=False
    ).stdout.split()
    if tree:  # skipped outside a git checkout
        assert tree[2] == me.ENGINE_REF


def test_llm_env_forwards_only_llm_settings() -> None:
    env = me.llm_env(
        settings(llm_provider="gemini", llm_model="gemini-3-flash", llm_api_key="k", api_key="server", modal_token_secret="s")
    )
    assert env["LLM_PROVIDER"] == "gemini" and env["LLM_MODEL"] == "gemini-3-flash" and env["LLM_API_KEY"] == "k"
    assert "API_KEY" not in env and "MODAL_TOKEN_SECRET" not in env and "LLM_BASE_URL" not in env
    assert all(isinstance(v, str) for v in env.values())
    assert env["GLOSSARY_AUTO_LEARN"] == "True" and env["GLOSSARY_PROMPT_LIMIT"] == "60"


def test_round_trip_process_and_overlay() -> None:
    engine = FakeEngine()
    proc = me.ModalProcessor(settings(), None, starter=lambda s: _ready(FakeCalls(engine)))
    image = Image.new("RGBA", (690, 3698), (255, 255, 255, 255))
    fixed = [Region("x", "y")]
    out = asyncio.run(proc.process(image, OPTIONS, font="anime_ace", model="gemini:m", fixed_translations=fixed))
    assert out.png == b"png-(690, 3698)" and out.regions == [Region("こんにちは", "Halo")]
    call = engine.calls[0]
    assert call["options"] == OPTIONS and call["font"] == "anime_ace" and call["model"] == "gemini:m"
    assert call["fixed"] == fixed
    first = asyncio.run(proc.overlay(image, OPTIONS, model=None))
    assert first.overlay == {"boxes": [{"x": 1}]} and first.png is None and first.regions == [Region("a", "b")]
    assert first.terms == [GlossaryTerm(source="성진우", target="Sung Jin-woo")] and out.terms == []
    # No fixed translations stays None (not an empty list: that would skip the LLM)
    asyncio.run(proc.process(image, OPTIONS))
    assert engine.calls[-1]["fixed"] is None


def test_page_errors_are_not_modal_failures() -> None:
    engine = FakeEngine()
    local = LocalEngine()
    proc = me.ModalProcessor(settings(), local, starter=lambda s: _ready(FakeCalls(engine)))
    image = Image.new("RGB", (10, 10))
    engine.error = ValueError("Wrong JSON shape")
    with pytest.raises(EngineError, match="ValueError: Wrong JSON shape"):
        asyncio.run(proc.process(image, OPTIONS))
    engine.error = RateLimitedError("LLM rate limit (429)")
    with pytest.raises(RateLimitedError):
        asyncio.run(proc.overlay(image, OPTIONS))
    assert local.calls == 0


def test_falls_back_to_local_then_retries_modal() -> None:
    now = [0.0]
    starts: list[int] = []
    engine = FakeEngine()

    async def starter(s: Settings) -> me.RemoteCalls:
        starts.append(1)
        if len(starts) == 1:
            raise ConnectionError("modal down")
        return FakeCalls(engine)

    local = LocalEngine()
    proc = me.ModalProcessor(settings(), local, starter=starter, clock=lambda: now[0])
    image = Image.new("RGB", (10, 10))
    assert asyncio.run(proc.process(image, OPTIONS)).png == b"local"
    now[0] = me.COOLDOWN_SECONDS - 1
    assert asyncio.run(proc.overlay(image, OPTIONS)).png == b"local"  # still cooling down, no new start
    assert len(starts) == 1 and local.calls == 2
    now[0] = me.COOLDOWN_SECONDS + 1
    assert asyncio.run(proc.process(image, OPTIONS)).png == b"png-(10, 10)"
    assert len(starts) == 2


def test_broken_app_is_restarted() -> None:
    engine = FakeEngine()
    made: list[FakeCalls] = []

    class Broken(FakeCalls):
        async def process(self, req: dict[str, Any]) -> dict[str, Any]:
            raise OSError("stream reset")

    async def starter(s: Settings) -> me.RemoteCalls:
        made.append(Broken(engine) if not made else FakeCalls(engine))
        return made[-1]

    now = [0.0]
    proc = me.ModalProcessor(settings(), LocalEngine(), starter=starter, clock=lambda: now[0])
    image = Image.new("RGB", (10, 10))
    assert asyncio.run(proc.process(image, OPTIONS)).png == b"local"
    assert made[0].closed
    now[0] = me.COOLDOWN_SECONDS + 1
    assert asyncio.run(proc.process(image, OPTIONS)).png == b"png-(10, 10)"


def test_without_fallback_modal_failure_fails_the_page() -> None:
    async def starter(s: Settings) -> me.RemoteCalls:
        raise ConnectionError("bad token")

    proc = me.ModalProcessor(settings(), None, starter=starter)
    with pytest.raises(EngineError, match="Modal: ConnectionError: bad token"):
        asyncio.run(proc.process(Image.new("RGB", (5, 5)), OPTIONS))


def test_make_processor_picks_backend() -> None:
    assert type(make_processor(settings())) is EngineProcessor
    assert type(make_processor(settings(engine_backend="modal"))) is EngineProcessor  # no token
    proc = make_processor(settings(engine_backend="modal", modal_token_id="ak-1", modal_token_secret="as-1"))
    assert isinstance(proc, me.ModalProcessor) and isinstance(proc.fallback, EngineProcessor)
    proc = make_processor(
        settings(engine_backend="modal", modal_token_id="ak-1", modal_token_secret="as-1", modal_fallback_local=False)
    )
    assert isinstance(proc, me.ModalProcessor) and proc.fallback is None


def test_modal_app_definition() -> None:
    assert me.app.name == me.APP_NAME
    assert me._local
    image = me._image()  # lazy: nothing is built here
    assert image is not None
    assert (BACKEND_DIR / "requirements.txt").is_file() and (BACKEND_DIR / "fonts").is_dir()
    assert "modal" in (BACKEND_DIR / "requirements.txt").read_text()
    assert Path(me.__file__).is_relative_to(BACKEND_DIR / "app")


async def _ready(calls: FakeCalls) -> FakeCalls:
    return calls
