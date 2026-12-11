"""Phase 0: test the engine with its built-in translator.

Translates backend/storage/samples/ into backend/storage/samples_out/
and writes timings to report.json and report.md.

Examples:
    python scripts/test_engine.py
    python scripts/test_engine.py --translator sugoi --target-lang ENG
    python scripts/test_engine.py --use-gpu
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import platform
import sys
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parent.parent
ENGINE_DIR = BACKEND_DIR / "engine"
DEFAULT_INPUT = BACKEND_DIR / "storage" / "samples"
DEFAULT_OUTPUT = BACKEND_DIR / "storage" / "samples_out"
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}

# Run from engine dir
sys.path.insert(0, str(ENGINE_DIR))

# Disable Xet downloads
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")


@dataclass
class RegionResult:
    text: str
    translation: str


@dataclass
class PageResult:
    file: str
    output: str | None
    seconds: float
    status: str
    regions: list[RegionResult] = field(default_factory=list)
    error: str | None = None
    includes_model_load: bool = False


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("-i", "--input", type=Path, default=DEFAULT_INPUT, help="Sample image folder")
    p.add_argument("-o", "--output", type=Path, default=DEFAULT_OUTPUT, help="Output folder")
    p.add_argument(
        "--translator",
        default="nllb",
        help="Built-in engine translator (default: nllb, offline, supports Indonesian). "
        "Others: sugoi (JPN->ENG), m2m100, nllb_big.",
    )
    p.add_argument("--target-lang", default="IND", help="Engine target language code (default: IND)")
    p.add_argument("--detector", default=None, help="Override detector (default engine: default)")
    p.add_argument("--ocr", default=None, help="Override OCR (e.g. 48px, mocr)")
    p.add_argument("--ocr-prob", type=float, default=None, help="Minimum OCR probability (e.g. 0.1)")
    p.add_argument("--inpainter", default=None, help="Override inpainter (e.g. lama_large, none)")
    p.add_argument(
        "--direction",
        default="horizontal",
        choices=["auto", "horizontal", "vertical"],
        help="Rendered text direction (default: horizontal)",
    )
    p.add_argument("--use-gpu", action="store_true", help="Use GPU (CUDA/MPS) if available")
    p.add_argument("-v", "--verbose", action="store_true", help="Save engine debug images")
    return p.parse_args()


def build_config(args: argparse.Namespace) -> Any:
    from manga_translator import Config

    cfg: dict[str, Any] = {
        "translator": {"translator": args.translator, "target_lang": args.target_lang},
        "render": {"direction": args.direction},
    }
    if args.detector:
        cfg["detector"] = {"detector": args.detector}
    if args.ocr or args.ocr_prob is not None:
        cfg["ocr"] = {}
        if args.ocr:
            cfg["ocr"]["ocr"] = args.ocr
        if args.ocr_prob is not None:
            cfg["ocr"]["prob"] = args.ocr_prob
    if args.inpainter:
        cfg["inpainter"] = {"inpainter": args.inpainter}
    return Config(**cfg)


def build_engine_params(args: argparse.Namespace) -> dict[str, Any]:
    """Engine config from CLI defaults."""
    from manga_translator.args import parser as engine_parser

    # Globals before subcommand
    argv: list[str] = []
    if args.use_gpu:
        argv.append("--use-gpu")
    if args.verbose:
        argv.append("-v")
    argv += ["local", "-i", str(args.input)]
    return vars(engine_parser.parse_args(argv))


def list_images(folder: Path) -> list[Path]:
    from manga_translator.utils import natural_sort

    files = [p.name for p in folder.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS]
    return [folder / name for name in natural_sort(files)]


async def run(args: argparse.Namespace) -> list[PageResult]:
    from PIL import Image

    from manga_translator.mode.local import MangaTranslatorLocal
    from manga_translator.save import save_result

    images = list_images(args.input)
    if not images:
        print(f"No images in {args.input}. Add 5–10 pages (JPG/PNG/WEBP) first.")
        return []

    args.output.mkdir(parents=True, exist_ok=True)
    params = build_engine_params(args)
    config = build_config(args)
    translator = MangaTranslatorLocal(params)

    results: list[PageResult] = []
    for idx, path in enumerate(images):
        out_path = args.output / f"{path.stem}.png"
        print(f"[{idx + 1}/{len(images)}] {path.name} ...", flush=True)
        start = time.perf_counter()
        try:
            img = Image.open(path)
            img.load()
            ctx = await translator.translate(img, config)
            elapsed = time.perf_counter() - start
            regions = [
                RegionResult(text=str(r.text), translation=str(getattr(r, "translation", "")))
                for r in (ctx.text_regions or [])
            ]
            if ctx.result is not None:
                save_result(ctx.result, str(out_path), ctx)
                status, output = "done", out_path.name
            else:
                status, output = "no_result", None
            results.append(
                PageResult(path.name, output, round(elapsed, 2), status, regions, includes_model_load=idx == 0)
            )
            print(f"    {status} in {elapsed:.1f}s, {len(regions)} text regions", flush=True)
        except Exception as e:  # noqa: BLE001
            elapsed = time.perf_counter() - start
            results.append(
                PageResult(path.name, None, round(elapsed, 2), "failed", error=f"{type(e).__name__}: {e}",
                           includes_model_load=idx == 0)
            )
            print(f"    FAILED in {elapsed:.1f}s: {e}", flush=True)
    return results


def device_info(use_gpu: bool) -> str:
    import torch

    if use_gpu and torch.cuda.is_available():
        return f"CUDA ({torch.cuda.get_device_name(0)})"
    if use_gpu and torch.backends.mps.is_available():
        return "MPS"
    return f"CPU ({os.cpu_count()} core, {platform.processor() or platform.machine()})"


def write_report(args: argparse.Namespace, results: list[PageResult]) -> None:
    ok = [r for r in results if r.status == "done"]
    warm = [r.seconds for r in ok if not r.includes_model_load]
    summary = {
        "device": device_info(args.use_gpu),
        "translator": args.translator,
        "target_lang": args.target_lang,
        "pages": len(results),
        "done": len(ok),
        "failed": sum(r.status == "failed" for r in results),
        "total_seconds": round(sum(r.seconds for r in results), 2),
        "avg_seconds_excluding_first": round(sum(warm) / len(warm), 2) if warm else None,
    }
    (args.output / "report.json").write_text(
        json.dumps({"summary": summary, "pages": [asdict(r) for r in results]}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    lines = [
        "# Phase 0 report",
        "",
        *(f"- **{k}**: {v}" for k, v in summary.items()),
        "",
        "The first page includes model loading (and download on the first run).",
        "",
        "| Page | Status | Seconds | Regions | Notes |",
        "|---|---|---|---|---|",
    ]
    for r in results:
        note = r.error or ("includes model load" if r.includes_model_load else "")
        lines.append(f"| {r.file} | {r.status} | {r.seconds} | {len(r.regions)} | {note} |")
    lines += ["", "## Text per page", ""]
    for r in results:
        lines.append(f"### {r.file}")
        for i, reg in enumerate(r.regions, 1):
            lines.append(f"{i}. `{reg.text}` → {reg.translation}")
        lines.append("")
    (args.output / "report.md").write_text("\n".join(lines), encoding="utf-8")

    print("\n" + json.dumps(summary, ensure_ascii=False, indent=2))
    print(f"Report: {args.output / 'report.md'}")


def main() -> None:
    args = parse_args()
    args.input = args.input.resolve()
    args.output = args.output.resolve()
    if not args.input.is_dir():
        sys.exit(f"Input folder not found: {args.input}")
    os.chdir(ENGINE_DIR)
    results = asyncio.run(run(args))
    if results:
        write_report(args, results)


if __name__ == "__main__":
    main()
