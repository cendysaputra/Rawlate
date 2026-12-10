"""Antarmuka pemroses halaman untuk worker.

`EngineProcessor` memakai engine asli (berat: import torch + model). Tes memakai implementasi
palsu dengan antarmuka yang sama, jadi API dan antrean bisa dites tanpa model.
"""

from __future__ import annotations

import io
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from PIL import Image

from app.config import BACKEND_DIR, Settings, get_settings
from app.pipeline.schemas import TranslationOptions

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
    # Semua teks OCR halaman dalam urutan baca, termasuk yang terjemahannya kosong (SFX dilewati).
    regions: list[Region]


class PageProcessor(Protocol):
    async def process(
        self,
        image: Image.Image,
        options: TranslationOptions,
        *,
        font: str | None = None,
        fixed_translations: list[Region] | None = None,
    ) -> ProcessedPage: ...


def available_fonts() -> dict[str, Path]:
    """Nama font → path. Font custom di backend/fonts/ menimpa font engine bernama sama."""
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
        raise ValueError(f"Font tidak dikenal: {name}")
    return str(path)


class EngineProcessor:
    """Satu instance engine dipakai ulang untuk semua halaman (model tetap di memori)."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._engine = None
        self._config = None

    def _ensure_engine(self) -> None:
        if self._engine is not None:
            return
        # Import di sini: berat (torch, model) dan hanya perlu di proses worker.
        from app.pipeline.engine import LLMMangaTranslator, build_engine_config, build_engine_params
        from app.pipeline.llm_translator import make_translator

        params = build_engine_params(use_gpu=self.settings.use_gpu)
        self._engine = LLMMangaTranslator(params, make_translator(self.settings), TranslationOptions())
        self._config = build_engine_config()

    async def process(
        self,
        image: Image.Image,
        options: TranslationOptions,
        *,
        font: str | None = None,
        fixed_translations: list[Region] | None = None,
    ) -> ProcessedPage:
        from app.pipeline.engine import RegionText

        self._ensure_engine()
        assert self._engine is not None
        self._engine.options = options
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
        return ProcessedPage(png=buf.getvalue(), regions=regions)
