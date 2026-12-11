from __future__ import annotations

import asyncio
from types import SimpleNamespace

import numpy as np

from app.pipeline.engine import LLMMangaTranslator


def test_overlay_mask_matches_tall_image() -> None:
    # Detector mask is capped at 2048 on tall strips
    engine = object.__new__(LLMMangaTranslator)
    engine.overlay_only = True
    ctx = SimpleNamespace(img_rgb=np.zeros((3698, 690, 3), np.uint8), mask_raw=np.zeros((2048, 382), np.uint8))
    mask = asyncio.run(engine._run_mask_refinement(None, ctx))  # type: ignore[arg-type]
    assert mask.shape == (3698, 690)
    np.dstack((ctx.img_rgb, mask))  # what the engine does next
