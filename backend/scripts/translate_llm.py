"""Fase 1: terjemahkan halaman dengan engine + translator LLM (Claude / OpenAI-compatible).

Contoh:
    python scripts/translate_llm.py --source-lang ja
    python scripts/translate_llm.py -i storage/samples -o storage/llm_out --source-lang ko --title "Judul X"
    python scripts/translate_llm.py --honorifics adapt --translate-sfx
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from sqlmodel import Session  # noqa: E402

from app.config import get_settings  # noqa: E402
from app.db import get_engine  # noqa: E402
from app.pipeline.engine import (  # noqa: E402
    ENGINE_DIR,
    LLMMangaTranslator,
    RegionText,
    build_engine_config,
    build_engine_params,
    save_page,
)
from app.pipeline.llm_translator import make_translator  # noqa: E402
from app.pipeline.schemas import GlossaryTerm, TranslationOptions  # noqa: E402
from app.services.glossary import terms_for_title  # noqa: E402

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


@dataclass
class PageReport:
    file: str
    status: str
    seconds: float
    output: str | None = None
    regions: list[RegionText] = field(default_factory=list)
    error: str | None = None


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("-i", "--input", type=Path, default=BACKEND_DIR / "storage" / "samples")
    p.add_argument("-o", "--output", type=Path, default=BACKEND_DIR / "storage" / "llm_out")
    p.add_argument("--source-lang", default="auto", choices=["auto", "ja", "ko", "zh", "en"])
    p.add_argument("--title", default=None, help="Judul (dipakai untuk glosarium dan konteks)")
    p.add_argument("--honorifics", default="keep", choices=["keep", "adapt"])
    p.add_argument("--translate-sfx", action="store_true", help="Terjemahkan juga SFX")
    p.add_argument("--instructions", default=None, help="Instruksi tambahan untuk LLM")
    p.add_argument("--ocr", default=None, help="Override OCR engine (default 48px)")
    p.add_argument("--use-gpu", action="store_true")
    p.add_argument("-v", "--verbose", action="store_true")
    return p.parse_args()


def list_images(folder: Path) -> list[Path]:
    from manga_translator.utils import natural_sort

    names = [p.name for p in folder.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS]
    return [folder / n for n in natural_sort(names)]


async def run(args: argparse.Namespace) -> None:
    from PIL import Image

    settings = get_settings()
    glossary: list[GlossaryTerm] = []
    if args.title:
        with Session(get_engine()) as session:
            glossary = terms_for_title(session, args.title)

    options = TranslationOptions(
        source_lang=args.source_lang,
        honorifics=args.honorifics,
        translate_sfx=args.translate_sfx,
        title=args.title,
        glossary=glossary,
        extra_instructions=args.instructions,
    )
    llm = make_translator(settings)
    engine = LLMMangaTranslator(build_engine_params(use_gpu=args.use_gpu, verbose=args.verbose), llm, options)
    config = build_engine_config(ocr=args.ocr)

    images = list_images(args.input)
    if not images:
        sys.exit(f"Tidak ada gambar di {args.input}")
    args.output.mkdir(parents=True, exist_ok=True)
    print(f"Provider: {settings.llm_provider} / {settings.llm_model} | glosarium: {len(glossary)} istilah")

    reports: list[PageReport] = []
    for idx, path in enumerate(images, 1):
        print(f"[{idx}/{len(images)}] {path.name} ...", flush=True)
        start = time.perf_counter()
        try:
            img = Image.open(path)
            img.load()
            out = await engine.translate_image(img, config)
            dest = args.output / f"{path.stem}.png"
            save_page(out, dest)
            secs = time.perf_counter() - start
            reports.append(PageReport(path.name, "done", round(secs, 2), dest.name, out.regions))
            print(f"    done dalam {secs:.1f} dtk, {len(out.regions)} region", flush=True)
        except Exception as e:  # noqa: BLE001 - catat lalu lanjut halaman berikutnya
            secs = time.perf_counter() - start
            reports.append(PageReport(path.name, "failed", round(secs, 2), error=f"{type(e).__name__}: {e}"))
            print(f"    GAGAL: {e}", flush=True)

    usage = {
        "provider": settings.llm_provider,
        "models": sorted(llm.usage.models),
        "requests": llm.usage.requests,
        "retries": llm.usage.retries,
        "input_tokens": llm.usage.input_tokens,
        "output_tokens": llm.usage.output_tokens,
    }
    (args.output / "report.json").write_text(
        json.dumps({"usage": usage, "pages": [asdict(r) for r in reports]}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    lines = ["# Laporan terjemahan LLM", "", *(f"- **{k}**: {v}" for k, v in usage.items()), ""]
    for r in reports:
        lines.append(f"## {r.file} — {r.status} ({r.seconds} dtk)")
        if r.error:
            lines.append(f"Error: {r.error}")
        lines += [f"{i}. `{reg.text}` → {reg.translation}" for i, reg in enumerate(r.regions, 1)]
        lines.append("")
    (args.output / "report.md").write_text("\n".join(lines), encoding="utf-8")
    print("\n" + json.dumps(usage, ensure_ascii=False, indent=2))
    print(f"Laporan: {args.output / 'report.md'}")


def main() -> None:
    args = parse_args()
    args.input = args.input.resolve()
    args.output = args.output.resolve()
    os.chdir(ENGINE_DIR)
    asyncio.run(run(args))


if __name__ == "__main__":
    main()
