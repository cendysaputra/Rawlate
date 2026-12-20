"""Engine with LLM translation."""

from __future__ import annotations

import os
import sys

import numpy as np
from dataclasses import dataclass
from typing import Any

from PIL import Image

from app.config import BACKEND_DIR
from app.pipeline.llm_translator import LLMTranslator
from app.pipeline.schemas import GlossaryTerm, TranslationOptions
from app.pipeline.typeset import bubble_flags, clip_mask_to_bubbles, overlay_regions, typeset

ENGINE_DIR = BACKEND_DIR / "engine"
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))
# Disable Xet downloads
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

from manga_translator import Config  # noqa: E402
from manga_translator.config import Renderer  # noqa: E402
from manga_translator.args import parser as engine_parser  # noqa: E402
from manga_translator.mode.local import MangaTranslatorLocal  # noqa: E402


@dataclass
class RegionText:
    text: str
    translation: str


@dataclass
class PageOutput:
    image: Image.Image | None
    regions: list[RegionText]
    ctx: Any  # Engine context
    overlay: dict[str, Any] | None = None  # text boxes, overlay pass only


BOX_THRESHOLD = 0.6  # detector line score cut-off


def build_engine_config(
    *,
    detector: str | None = None,
    ocr: str | None = None,
    ocr_prob: float | None = None,
    inpainter: str | None = None,
    direction: str = "horizontal",
) -> Config:
    cfg: dict[str, Any] = {
        # Placeholder translator
            "translator": {
            "translator": "original",
            "target_lang": "IND",
            # Source is never Indonesian: short lines misread as Indonesian were dropped
            "no_text_lang_skip": True,
            # Skip post-check
            "enable_post_translation_check": False,
        },
        # Small or stylised lines score just under the engine's 0.7
        "detector": {"box_threshold": BOX_THRESHOLD},
        "render": {"direction": direction},
    }
    ocr_cfg: dict[str, Any] = {}
    if ocr:
        ocr_cfg["ocr"] = ocr
    if ocr_prob is not None:
        ocr_cfg["prob"] = ocr_prob
    if ocr_cfg:
        cfg["ocr"] = ocr_cfg
    if detector:
        cfg["detector"]["detector"] = detector
    if inpainter:
        cfg["inpainter"] = {"inpainter": inpainter}
    return Config(**cfg)


def build_engine_params(*, use_gpu: bool = False, verbose: bool = False, model_dir: str = "") -> dict[str, Any]:
    """Engine CLI defaults."""
    argv: list[str] = []
    if use_gpu:
        argv.append("--use-gpu")
    if verbose:
        argv.append("-v")
    argv += ["local", "-i", str(BACKEND_DIR)]  # required, unused
    params = vars(engine_parser.parse_args(argv))
    if model_dir:
        params["model_dir"] = model_dir
    return params


class LLMMangaTranslator(MangaTranslatorLocal):
    """MangaTranslator using LLMTranslator."""

    def __init__(self, params: dict[str, Any], llm: LLMTranslator, options: TranslationOptions) -> None:
        super().__init__(params)
        self.llm = llm
        self.options = options
        self.fixed_translations: list[RegionText] | None = None
        self.last_dispatch: list[RegionText] = []
        # Names the LLM used on the last page (glossary learning)
        self.last_terms: list[GlossaryTerm] = []
        self.overlay_only = False
        self.last_overlay: dict[str, Any] | None = None

    async def _dispatch_with_context(self, config: Config, texts: list[str], ctx: Any) -> list[str]:
        if self.fixed_translations is not None:
            translations = match_fixed_translations(texts, self.fixed_translations)
        else:
            regions = list(getattr(ctx, "text_regions", None) or [])
            flags = bubble_flags(ctx.img_rgb, regions) if len(regions) == len(texts) else None
            translations = await self.llm.translate_page(texts, self.options, flags)
            self.last_terms = list(getattr(self.llm, "last_terms", []))
        self.last_dispatch = [RegionText(text=t, translation=tr) for t, tr in zip(texts, translations, strict=True)]
        return translations

    async def translate_image(
        self,
        image: Image.Image,
        config: Config,
        *,
        fixed_translations: list[RegionText] | None = None,
        font_path: str | None = None,
        overlay_only: bool = False,
    ) -> PageOutput:
        """Translate a page; overlay_only stops before inpainting."""
        self.fixed_translations = fixed_translations
        self.font_path = font_path
        self.last_dispatch = []
        self.last_terms = []
        self.overlay_only = overlay_only
        self.last_overlay = None
        try:
            ctx = await self.translate(image, config)
        finally:
            self.fixed_translations = None
            self.overlay_only = False
        regions = [
            RegionText(text=str(r.text), translation=str(getattr(r, "translation", "") or ""))
            for r in (ctx.text_regions or [])
        ]
        return PageOutput(image=ctx.result, regions=regions, ctx=ctx, overlay=self.last_overlay)

    async def _run_mask_refinement(self, config: Config, ctx: Any) -> Any:
        if self.overlay_only:
            # Unused, but must match the image size (mask_raw can be smaller on tall pages)
            return np.zeros(ctx.img_rgb.shape[:2], dtype=np.uint8)
        mask = await super()._run_mask_refinement(config, ctx)
        if mask is None:
            return mask
        return clip_mask_to_bubbles(ctx.img_rgb, mask, list(ctx.text_regions or []))

    async def _run_inpainting(self, config: Config, ctx: Any) -> Any:
        if self.overlay_only:
            return ctx.img_rgb
        return await super()._run_inpainting(config, ctx)

    async def _run_text_rendering(self, config: Config, ctx: Any) -> Any:
        if self.overlay_only:
            self.last_overlay = overlay_regions(ctx.img_rgb, list(ctx.text_regions or []))
            return ctx.img_inpainted
        # Custom typesetter
        if config.render.renderer != Renderer.default:
            return await super()._run_text_rendering(config, ctx)
        return typeset(ctx.img_inpainted, list(ctx.text_regions or []), self.font_path)


def match_fixed_translations(texts: list[str], fixed: list[RegionText]) -> list[str]:
    """Match saved translations."""
    if len(texts) == len(fixed) and all(t == f.text for t, f in zip(texts, fixed, strict=True)):
        return [f.translation for f in fixed]
    by_text: dict[str, str] = {}
    for f in fixed:
        by_text.setdefault(f.text, f.translation)
    return [by_text.get(t, "") for t in texts]

