"""Fase 0: uji engine manga-image-translator memakai translator bawaan.

Menerjemahkan semua gambar di backend/storage/samples/ ke backend/storage/samples_out/,
lalu mencatat waktu proses per halaman ke samples_out/report.json dan report.md.

Contoh:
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

# Engine bukan package terinstal; jalankan dari folder engine supaya model
# tersimpan di backend/engine/models dan import `manga_translator` berhasil.
sys.path.insert(0, str(ENGINE_DIR))

# Download model HuggingFace lewat HTTPS biasa (protokol Xet sering diblokir proxy/firewall).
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
    p.add_argument("-i", "--input", type=Path, default=DEFAULT_INPUT, help="Folder gambar sampel")
    p.add_argument("-o", "--output", type=Path, default=DEFAULT_OUTPUT, help="Folder hasil")
    p.add_argument(
        "--translator",
        default="nllb",
        help="Translator bawaan engine (default: nllb, offline dan mendukung Bahasa Indonesia). "
        "Contoh lain: sugoi (JPN->ENG), m2m100, nllb_big.",
    )
    p.add_argument("--target-lang", default="IND", help="Kode bahasa target engine (default: IND)")
    p.add_argument("--detector", default=None, help="Override detector (default engine: default)")
    p.add_argument("--ocr", default=None, help="Override OCR (mis. 48px, mocr)")
    p.add_argument("--ocr-prob", type=float, default=None, help="Ambang minimum probabilitas OCR (mis. 0.1)")
    p.add_argument("--inpainter", default=None, help="Override inpainter (mis. lama_large, none)")
    p.add_argument(
        "--direction",
        default="horizontal",
        choices=["auto", "horizontal", "vertical"],
        help="Arah teks hasil render (default: horizontal, cocok untuk Bahasa Indonesia)",
    )
    p.add_argument("--use-gpu", action="store_true", help="Pakai GPU (CUDA/MPS) kalau tersedia")
    p.add_argument("-v", "--verbose", action="store_true", help="Simpan gambar debug engine")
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
    """Ambil default parameter resmi engine lewat parser CLI-nya, lalu timpa seperlunya."""
    from manga_translator.args import parser as engine_parser

    # Opsi global engine (-v, --use-gpu) harus berada sebelum subcommand `local`.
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
        print(f"Tidak ada gambar di {args.input}. Taruh 5–10 halaman (JPG/PNG/WEBP) di sana dulu.")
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
            print(f"    {status} dalam {elapsed:.1f} dtk, {len(regions)} region teks", flush=True)
        except Exception as e:  # noqa: BLE001 - catat dan lanjut ke halaman berikutnya
            elapsed = time.perf_counter() - start
            results.append(
                PageResult(path.name, None, round(elapsed, 2), "failed", error=f"{type(e).__name__}: {e}",
                           includes_model_load=idx == 0)
            )
            print(f"    GAGAL dalam {elapsed:.1f} dtk: {e}", flush=True)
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
        "# Laporan Fase 0",
        "",
        *(f"- **{k}**: {v}" for k, v in summary.items()),
        "",
        "Halaman pertama termasuk waktu load model (dan download model saat run pertama).",
        "",
        "| Halaman | Status | Detik | Region | Catatan |",
        "|---|---|---|---|---|",
    ]
    for r in results:
        note = r.error or ("termasuk load model" if r.includes_model_load else "")
        lines.append(f"| {r.file} | {r.status} | {r.seconds} | {len(r.regions)} | {note} |")
    lines += ["", "## Teks per halaman", ""]
    for r in results:
        lines.append(f"### {r.file}")
        for i, reg in enumerate(r.regions, 1):
            lines.append(f"{i}. `{reg.text}` → {reg.translation}")
        lines.append("")
    (args.output / "report.md").write_text("\n".join(lines), encoding="utf-8")

    print("\n" + json.dumps(summary, ensure_ascii=False, indent=2))
    print(f"Laporan: {args.output / 'report.md'}")


def main() -> None:
    args = parse_args()
    args.input = args.input.resolve()
    args.output = args.output.resolve()
    if not args.input.is_dir():
        sys.exit(f"Folder input tidak ada: {args.input}")
    os.chdir(ENGINE_DIR)
    results = asyncio.run(run(args))
    if results:
        write_report(args, results)


if __name__ == "__main__":
    main()
