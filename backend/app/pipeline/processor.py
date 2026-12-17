"""Page processor interface."""

from __future__ import annotations

import io
import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any, Protocol

from PIL import Image

from app.config import BACKEND_DIR, Settings, get_settings
from app.pipeline.schemas import GlossaryTerm, TranslationOptions

if TYPE_CHECKING:
    from app.pipeline.llm_translator import LLMTranslator

logger = logging.getLogger(__name__)

ENGINE_FONTS_DIR = BACKEND_DIR / "engine" / "fonts"
CUSTOM_FONTS_DIR = BACKEND_DIR / "fonts"
FONT_EXTS = {".ttf", ".otf", ".ttc"}


@dataclass
class Region:
    text: str
    translation: str


@dataclass
class ProcessedPage:
    png: bytes
    # All OCR regions
    regions: list[Region]
    # Names the LLM used (glossary learning)
    terms: list[GlossaryTerm] = field(default_factory=list)


@dataclass
class OverlayPage:
    """First pass: text boxes, or the final page when it has no text."""

    regions: list[Region]
    overlay: dict[str, Any] | None
    png: bytes | None = None
    terms: list[GlossaryTerm] = field(default_factory=list)


class PageProcessor(Protocol):
    async def process(
        self,
        image: Image.Image,
        options: TranslationOptions,
        *,
        font: str | None = None,
        model: str | None = None,
        fixed_translations: list[Region] | None = None,
    ) -> ProcessedPage: ...


def available_fonts() -> dict[str, Path]:
    """Resolve font path."""
    fonts: dict[str, Path] = {}
    for folder in (ENGINE_FONTS_DIR, CUSTOM_FONTS_DIR):
        if folder.is_dir():
            for p in sorted(folder.iterdir()):
                if p.suffix.lower() in FONT_EXTS:
                    fonts[p.stem] = p
    return fonts


def resolve_font(name: str | None) -> str | None:
    if not name:
        return None
    path = available_fonts().get(name)
    if path is None:
        raise ValueError(f"Unknown font: {name}")
    return str(path)


class EngineProcessor:
    """Reusable engine processor."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._engine = None
        self._config = None
        self._translators: dict[str, LLMTranslator] = {}

    def _ensure_engine(self) -> None:
        if self._engine is not None:
            return
        # Heavy import
        from app.pipeline.engine import LLMMangaTranslator, build_engine_config, build_engine_params

        params = build_engine_params(use_gpu=self.settings.use_gpu, model_dir=self.settings.engine_model_dir)
        self._engine = LLMMangaTranslator(params, self._translator(None), TranslationOptions())
        self._config = build_engine_config()

    def _translator(self, model: str | None) -> LLMTranslator:
        """Cached translator per model."""
        from app.pipeline.llm_translator import make_translator

        provider, name = self.settings.resolve_model(model)
        key = f"{provider}:{name}"
        if key not in self._translators:
            self._translators[key] = make_translator(self.settings, model)
        return self._translators[key]

    async def process(
        self,
        image: Image.Image,
        options: TranslationOptions,
        *,
        font: str | None = None,
        model: str | None = None,
        fixed_translations: list[Region] | None = None,
    ) -> ProcessedPage:
        from app.pipeline.engine import RegionText

        self._ensure_engine()
        assert self._engine is not None
        self._engine.options = options
        if fixed_translations is None:
            self._engine.llm = self._translator(model)
        fixed = (
            [RegionText(text=r.text, translation=r.translation) for r in fixed_translations]
            if fixed_translations is not None
            else None
        )
        out = await self._engine.translate_image(
            image.convert("RGB"), self._config, fixed_translations=fixed, font_path=resolve_font(font)
        )
        result = out.image if out.image is not None else image
        buf = io.BytesIO()
        result.convert("RGB").save(buf, format="PNG")
        regions = [Region(text=r.text, translation=r.translation) for r in self._engine.last_dispatch]
        return ProcessedPage(png=buf.getvalue(), regions=regions, terms=list(self._engine.last_terms))

    async def overlay(
        self,
        image: Image.Image,
        options: TranslationOptions,
        *,
        model: str | None = None,
    ) -> OverlayPage:
        """Detect, read and translate; skip inpainting and rendering."""
        self._ensure_engine()
        assert self._engine is not None
        self._engine.options = options
        self._engine.llm = self._translator(model)
        out = await self._engine.translate_image(image.convert("RGB"), self._config, overlay_only=True)
        regions = [Region(text=r.text, translation=r.translation) for r in self._engine.last_dispatch]
        terms = list(self._engine.last_terms)
        if out.overlay is not None:
            return OverlayPage(regions=regions, overlay=out.overlay, terms=terms)
        # Nothing to translate: the page is already final
        result = out.image if out.image is not None else image
        buf = io.BytesIO()
        result.convert("RGB").save(buf, format="PNG")
        return OverlayPage(regions=regions, overlay=None, png=buf.getvalue(), terms=terms)


def make_processor(settings: Settings) -> PageProcessor:
    """Engine for ENGINE_BACKEND."""
    if settings.engine_backend == "modal":
        if settings.modal_token_id and settings.modal_token_secret:
            from app.pipeline.modal_engine import ModalProcessor

            fallback = EngineProcessor(settings) if settings.modal_fallback_local else None
            return ModalProcessor(settings, fallback)
        logger.error("ENGINE_BACKEND=modal needs MODAL_TOKEN_ID and MODAL_TOKEN_SECRET; using the local engine")
    return EngineProcessor(settings)
