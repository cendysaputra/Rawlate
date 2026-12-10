"""Wrapper engine manga-image-translator dengan translator LLM custom.

Engine tetap mengerjakan deteksi, OCR, inpainting, dan typesetting. Tahap terjemahan
diganti: semua teks satu halaman (sudah dalam urutan baca) dikirim sekaligus ke LLM.
File di backend/engine tidak diubah; integrasinya lewat subclass.
"""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image

from app.config import BACKEND_DIR
from app.pipeline.llm_translator import LLMTranslator
from app.pipeline.schemas import TranslationOptions
from app.pipeline.typeset import typeset

ENGINE_DIR = BACKEND_DIR / "engine"
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))
# Download model HuggingFace lewat HTTPS biasa (protokol Xet sering diblokir proxy/firewall).
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

from manga_translator import Config  # noqa: E402
from manga_translator.config import Renderer  # noqa: E402
from manga_translator.args import parser as engine_parser  # noqa: E402
from manga_translator.mode.local import MangaTranslatorLocal  # noqa: E402
from manga_translator.save import save_result  # noqa: E402


@dataclass
class RegionText:
    text: str
    translation: str


@dataclass
class PageOutput:
    image: Image.Image | None
    regions: list[RegionText]
    ctx: Any  # Context engine, untuk save_result


def build_engine_config(
    *,
    detector: str | None = None,
    ocr: str | None = None,
    ocr_prob: float | None = None,
    inpainter: str | None = None,
    direction: str = "horizontal",
) -> Config:
    cfg: dict[str, Any] = {
        # Placeholder: tahap terjemahan engine di-override, jadi translator bawaannya tidak dipanggil.
        # `original` tidak butuh model/API key dan tidak memicu filter "terjemahan == teks asli".
        "translator": {
            "translator": "original",
            "target_lang": "IND",
            # Cek pasca-terjemahan engine memanggil translator bawaan untuk retry; tidak relevan untuk LLM.
            "enable_post_translation_check": False,
        },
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
        cfg["detector"] = {"detector": detector}
    if inpainter:
        cfg["inpainter"] = {"inpainter": inpainter}
    return Config(**cfg)


def build_engine_params(*, use_gpu: bool = False, verbose: bool = False) -> dict[str, Any]:
    """Default parameter resmi engine lewat parser CLI-nya."""
    argv: list[str] = []
    if use_gpu:
        argv.append("--use-gpu")
    if verbose:
        argv.append("-v")
    argv += ["local", "-i", str(BACKEND_DIR)]  # -i wajib di parser, tidak dipakai di sini
    return vars(engine_parser.parse_args(argv))


class LLMMangaTranslator(MangaTranslatorLocal):
    """MangaTranslator yang tahap terjemahannya memakai `LLMTranslator`.

    Setelah `translate_image`, `last_dispatch` berisi SEMUA teks OCR halaman itu beserta
    terjemahannya (termasuk yang kosong/SFX yang tidak dirender), dalam urutan baca.
    Dengan `fixed_translations`, LLM tidak dipanggil: terjemahan diambil dari daftar itu
    (dipakai untuk render ulang setelah pengguna mengedit balon).
    """

    def __init__(self, params: dict[str, Any], llm: LLMTranslator, options: TranslationOptions) -> None:
        super().__init__(params)
        self.llm = llm
        self.options = options
        self.fixed_translations: list[RegionText] | None = None
        self.last_dispatch: list[RegionText] = []

    async def _dispatch_with_context(self, config: Config, texts: list[str], ctx: Any) -> list[str]:
        if self.fixed_translations is not None:
            translations = match_fixed_translations(texts, self.fixed_translations)
        else:
            translations = await self.llm.translate_page(texts, self.options)
        self.last_dispatch = [RegionText(text=t, translation=tr) for t, tr in zip(texts, translations, strict=True)]
        return translations

    async def translate_image(
        self,
        image: Image.Image,
        config: Config,
        *,
        fixed_translations: list[RegionText] | None = None,
        font_path: str | None = None,
    ) -> PageOutput:
        self.fixed_translations = fixed_translations
        self.font_path = font_path
        self.last_dispatch = []
        try:
            ctx = await self.translate(image, config)
        finally:
            self.fixed_translations = None
        regions = [
            RegionText(text=str(r.text), translation=str(getattr(r, "translation", "") or ""))
            for r in (ctx.text_regions or [])
        ]
        return PageOutput(image=ctx.result, regions=regions, ctx=ctx)

    async def _run_text_rendering(self, config: Config, ctx: Any) -> Any:
        # Typesetter sendiri: teks mengikuti bentuk balon, tanpa memenggal kata (lihat typeset.py).
        if config.render.renderer != Renderer.default:
            return await super()._run_text_rendering(config, ctx)
        return typeset(ctx.img_inpainted, list(ctx.text_regions or []), self.font_path)


def match_fixed_translations(texts: list[str], fixed: list[RegionText]) -> list[str]:
    """Pasangkan teks OCR dengan terjemahan tersimpan.

    Deteksi + OCR deterministik, jadi biasanya urutan dan jumlahnya sama persis → cocokkan per indeks.
    Kalau berbeda (mis. engine diperbarui), cocokkan berdasarkan teks sumber; yang tidak ketemu → kosong.
    """
    if len(texts) == len(fixed) and all(t == f.text for t, f in zip(texts, fixed, strict=True)):
        return [f.translation for f in fixed]
    by_text: dict[str, str] = {}
    for f in fixed:
        by_text.setdefault(f.text, f.translation)
    return [by_text.get(t, "") for t in texts]


def save_page(output: PageOutput, dest: Path) -> None:
    if output.image is None:
        raise ValueError("Tidak ada gambar hasil untuk disimpan")
    dest.parent.mkdir(parents=True, exist_ok=True)
    save_result(output.image, str(dest), output.ctx)
