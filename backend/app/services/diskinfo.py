"""Disk and model folder sizes for /health."""

from __future__ import annotations

import os
import shutil
import time
from pathlib import Path
from typing import Any

LOW_FREE_MB = 500
_CACHE_SECONDS = 300.0
_cache: dict[str, tuple[float, int]] = {}


def folder_mb(path: Path) -> int:
    """Folder size, cached 5 minutes."""
    key = str(path)
    hit = _cache.get(key)
    if hit and time.monotonic() - hit[0] < _CACHE_SECONDS:
        return hit[1]
    total = 0
    for root, _, files in os.walk(path):
        for name in files:
            try:
                total += os.path.getsize(os.path.join(root, name))
            except OSError:
                continue
    mb = total // (1024 * 1024)
    _cache[key] = (time.monotonic(), mb)
    return mb


def storage_info(storage_dir: Path, model_dir: Path) -> dict[str, Any]:
    usage = shutil.disk_usage(storage_dir)
    free_mb = usage.free // (1024 * 1024)
    models_on_volume = model_dir.resolve().is_relative_to(storage_dir.resolve())
    return {
        "free_mb": free_mb,
        "total_mb": usage.total // (1024 * 1024),
        "low": free_mb < LOW_FREE_MB or usage.free < usage.total * 0.1,
        "models_mb": folder_mb(model_dir) if model_dir.exists() else 0,
        # Outside the volume: downloaded again on every new container
        "models_on_volume": models_on_volume,
    }
