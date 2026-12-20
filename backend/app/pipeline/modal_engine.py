"""Engine on a Modal GPU (ENGINE_BACKEND=modal).

The worker stays on this server (queue, cache, quota); each page is sent to a
Modal GPU container that runs detection, OCR, the LLM call and inpainting.
The Modal app is started from here on the first page (no separate deploy):
the first start builds the image on Modal, later starts reuse it.
"""

from __future__ import annotations

import io
import logging
import time
from collections.abc import Awaitable, Callable
from contextlib import AsyncExitStack
from typing import Any, Protocol

import modal
from PIL import Image

from app.config import BACKEND_DIR, Settings, get_settings
from app.pipeline.errors import EngineError, RateLimitedError
from app.pipeline.processor import EngineProcessor, OverlayPage, PageProcessor, ProcessedPage, Region
from app.pipeline.schemas import GlossaryTerm, TranslationOptions

logger = logging.getLogger(__name__)

APP_NAME = "rawlate-engine"
VOLUME_NAME = "rawlate-models"
# Same engine commit as backend/Dockerfile (ENGINE_REF) and the backend/engine submodule
ENGINE_REPO = "https://github.com/zyddnys/manga-image-translator.git"
ENGINE_REF = "89d7a8ead7fc6f9b21236a6c51d3854ccfe0acbf"
REMOTE_ROOT = "/app"
MODEL_DIR = "/models"
# After a Modal failure, pages use the local engine for this long
COOLDOWN_SECONDS = 300.0
# The LLM runs inside the engine (between OCR and inpainting), so the GPU container needs these
LLM_FIELDS = (
    "llm_provider",
    "llm_model",
    "llm_api_key",
    "llm_base_url",
    "llm_allowed_models",
    "llm_effort",
    "llm_max_retries",
    "llm_timeout_seconds",
    "anthropic_api_key",
    "openai_api_key",
    "openai_api_base",
    "glossary_auto_learn",
    "glossary_prompt_limit",
)


def llm_env(settings: Settings) -> dict[str, str]:
    """LLM settings as env vars for the GPU container."""
    env: dict[str, str] = {}
    for name in LLM_FIELDS:
        value = getattr(settings, name)
        if value is not None and value != "":
            env[name.upper()] = str(value)
    return env


# --- request / response (plain dicts: same on both sides) ---


def _dump_regions(regions: list[Region]) -> list[dict[str, str]]:
    return [{"text": r.text, "translation": r.translation} for r in regions]


def _load_regions(raw: list[dict[str, str]]) -> list[Region]:
    return [Region(text=r["text"], translation=r["translation"]) for r in raw]


def _dump_terms(terms: list[GlossaryTerm]) -> list[dict[str, str]]:
    return [{"source": t.source, "target": t.target} for t in terms]


def _load_terms(raw: list[dict[str, str]] | None) -> list[GlossaryTerm]:
    return [GlossaryTerm(source=t["source"], target=t["target"]) for t in raw or []]


def encode_request(
    image: Image.Image,
    options: TranslationOptions,
    *,
    font: str | None = None,
    model: str | None = None,
    fixed_translations: list[Region] | None = None,
) -> dict[str, Any]:
    buf = io.BytesIO()
    image.convert("RGB").save(buf, format="PNG")
    return {
        "image": buf.getvalue(),
        "options": options.model_dump(mode="json"),
        "font": font,
        "model": model,
        "fixed": _dump_regions(fixed_translations) if fixed_translations is not None else None,
    }


def _open(req: dict[str, Any]) -> tuple[Image.Image, TranslationOptions]:
    image = Image.open(io.BytesIO(req["image"]))
    image.load()
    return image, TranslationOptions.model_validate(req["options"])


async def serve_process(processor: PageProcessor, req: dict[str, Any]) -> dict[str, Any]:
    image, options = _open(req)
    fixed = _load_regions(req["fixed"]) if req["fixed"] is not None else None
    out = await processor.process(image, options, font=req["font"], model=req["model"], fixed_translations=fixed)
    return {"png": out.png, "regions": _dump_regions(out.regions), "terms": _dump_terms(out.terms)}


async def serve_overlay(processor: EngineProcessor, req: dict[str, Any]) -> dict[str, Any]:
    image, options = _open(req)
    out = await processor.overlay(image, options, model=req["model"])
    return {
        "png": out.png,
        "regions": _dump_regions(out.regions),
        "overlay": out.overlay,
        "terms": _dump_terms(out.terms),
    }


def decode_processed(resp: dict[str, Any]) -> ProcessedPage:
    return ProcessedPage(png=resp["png"], regions=_load_regions(resp["regions"]), terms=_load_terms(resp.get("terms")))


def decode_overlay(resp: dict[str, Any]) -> OverlayPage:
    return OverlayPage(
        regions=_load_regions(resp["regions"]),
        overlay=resp["overlay"],
        png=resp["png"],
        terms=_load_terms(resp.get("terms")),
    )


async def guard(call: Awaitable[dict[str, Any]]) -> dict[str, Any]:
    """Only raise errors this server can unpickle and tell apart from Modal failures."""
    try:
        return await call
    except RateLimitedError as e:
        raise type(e)(str(e)) from None  # keeps ProviderBusyError apart from 429
    except Exception as e:  # noqa: BLE001
        raise EngineError(f"{type(e).__name__}: {e}") from None


# --- Modal app ---


def _image() -> modal.Image:
    root = REMOTE_ROOT
    engine = f"{root}/engine"
    return (
        modal.Image.debian_slim(python_version="3.13")
        .apt_install("git", "build-essential", "libgl1", "libglib2.0-0")
        .env({"PYTHONUNBUFFERED": "1", "HF_HUB_DISABLE_XET": "1", "PYTHONPATH": root})
        .run_commands(
            f"git init -q {engine} && git -C {engine} remote add origin {ENGINE_REPO}"
            f" && git -C {engine} fetch -q --depth 1 origin {ENGINE_REF}"
            f" && git -C {engine} checkout -q FETCH_HEAD && rm -rf {engine}/.git",
            f"pip install -r {engine}/requirements.txt",
        )
        .pip_install_from_requirements(str(BACKEND_DIR / "requirements.txt"))
        .workdir(root)
        .add_local_dir(BACKEND_DIR / "fonts", f"{root}/fonts")
        .add_local_dir(BACKEND_DIR / "app", f"{root}/app", ignore=["**/__pycache__", "**/*.pyc"])
    )


_settings = get_settings()
_local = modal.is_local()

app = modal.App(APP_NAME)
volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)


@app.cls(
    image=_image() if _local else None,
    gpu=_settings.modal_gpu,
    volumes={MODEL_DIR: volume},
    secrets=[modal.Secret.from_dict(llm_env(_settings) if _local else {})],
    timeout=900,
    scaledown_window=_settings.modal_idle_seconds,
    max_containers=1,
    include_source=False,
)
class RemoteEngine:
    @modal.enter()
    def load(self) -> None:
        self.processor = EngineProcessor(Settings(use_gpu=True, engine_model_dir=MODEL_DIR))
        self.models_saved = False

    async def _save_models(self) -> None:
        # Models download on the first page; keep them for the next container
        if not self.models_saved:
            self.models_saved = True
            await volume.commit.aio()

    @modal.method()
    async def process(self, req: dict[str, Any]) -> dict[str, Any]:
        try:
            return await guard(serve_process(self.processor, req))
        finally:
            await self._save_models()

    @modal.method()
    async def overlay(self, req: dict[str, Any]) -> dict[str, Any]:
        try:
            return await guard(serve_overlay(self.processor, req))
        finally:
            await self._save_models()


# --- client (this server) ---


class RemoteCalls(Protocol):
    async def process(self, req: dict[str, Any]) -> dict[str, Any]: ...

    async def overlay(self, req: dict[str, Any]) -> dict[str, Any]: ...

    async def close(self) -> None: ...


class ModalCalls:
    def __init__(self, engine: Any, stack: AsyncExitStack) -> None:
        self.engine = engine
        self.stack = stack

    async def process(self, req: dict[str, Any]) -> dict[str, Any]:
        return await self.engine.process.remote.aio(req)

    async def overlay(self, req: dict[str, Any]) -> dict[str, Any]:
        return await self.engine.overlay.remote.aio(req)

    async def close(self) -> None:
        await self.stack.aclose()


async def start_modal(settings: Settings) -> RemoteCalls:
    """Start the Modal app for this process (stops when the server stops)."""
    client = await modal.Client.from_credentials.aio(settings.modal_token_id, settings.modal_token_secret)
    stack = AsyncExitStack()
    try:
        await stack.enter_async_context(app.run(client=client))
    except BaseException:
        await stack.aclose()
        raise
    return ModalCalls(RemoteEngine(), stack)


class ModalProcessor:
    """PageProcessor that runs pages on Modal, with the local engine as fallback."""

    def __init__(
        self,
        settings: Settings,
        fallback: EngineProcessor | None = None,
        *,
        starter: Callable[[Settings], Awaitable[RemoteCalls]] = start_modal,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.settings = settings
        self.fallback = fallback
        self._starter = starter
        self._clock = clock
        self._calls: RemoteCalls | None = None
        self._down_until = float("-inf")

    async def _reset(self) -> None:
        calls, self._calls = self._calls, None
        if calls is not None:
            try:
                await calls.close()
            except Exception:  # noqa: BLE001
                logger.debug("Closing the Modal app failed", exc_info=True)

    async def _remote(self, kind: str, req: dict[str, Any]) -> dict[str, Any] | None:
        """Remote result, or None to use the local engine."""
        if self.fallback is not None and self._clock() < self._down_until:
            return None
        try:
            if self._calls is None:
                logger.info(
                    "Starting Modal app %s on %s (the first start builds the image, ~10 min)",
                    APP_NAME,
                    self.settings.modal_gpu,
                )
                self._calls = await self._starter(self.settings)
            return await getattr(self._calls, kind)(req)
        except (EngineError, RateLimitedError):
            raise  # the page itself failed
        except Exception as e:  # noqa: BLE001
            await self._reset()
            if self.fallback is None:
                raise EngineError(f"Modal: {type(e).__name__}: {e}") from e
            logger.warning(
                "Modal failed (%s: %s); using the local engine for %d s", type(e).__name__, e, COOLDOWN_SECONDS
            )
            self._down_until = self._clock() + COOLDOWN_SECONDS
            return None

    async def process(
        self,
        image: Image.Image,
        options: TranslationOptions,
        *,
        font: str | None = None,
        model: str | None = None,
        fixed_translations: list[Region] | None = None,
    ) -> ProcessedPage:
        req = encode_request(image, options, font=font, model=model, fixed_translations=fixed_translations)
        resp = await self._remote("process", req)
        if resp is not None:
            return decode_processed(resp)
        assert self.fallback is not None
        return await self.fallback.process(
            image, options, font=font, model=model, fixed_translations=fixed_translations
        )

    async def overlay(
        self,
        image: Image.Image,
        options: TranslationOptions,
        *,
        model: str | None = None,
    ) -> OverlayPage:
        req = encode_request(image, options, model=model)
        resp = await self._remote("overlay", req)
        if resp is not None:
            return decode_overlay(resp)
        assert self.fallback is not None
        return await self.fallback.overlay(image, options, model=model)
