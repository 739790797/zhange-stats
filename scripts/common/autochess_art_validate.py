#!/usr/bin/env python3
"""L1 automated QA gate for Zhange Autochess pixel assets.

Checks dimensions, file size budgets, background purity, chroma spill, subject safe-frame,
VFX black-border purity / 4-frame coverage, and manifest.json integrity.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[2]
ASSETS_DIR = REPO_ROOT / "frontend" / "src" / "features" / "autochess" / "assets"
MANIFEST_PATH = ASSETS_DIR / "manifest.json"

SIZE_LIMITS_KB = {
    "unit": 25.0,
    "pve": 45.0,
    "tile": 12.0,
    "equipment": 10.0,
    "item": 10.0,
    "trait": 5.0,
    "vfx": 35.0,
    "arena": 350.0,
}

EXPECTED_DIMS = {
    "unit": {(108, 108), (64, 64)},
    "pve": {(128, 128), (96, 96)},
    "tile": {(64, 64)},
    "equipment": {(48, 48), (64, 64)},
    "item": {(48, 48), (64, 64)},
    "trait": {(32, 32)},
    "vfx": {(256, 64)},
    "arena": {(1920, 880)},
}


def validate() -> int:
    if not MANIFEST_PATH.exists():
        print(f"FAIL: manifest.json not found at {MANIFEST_PATH}")
        return 1

    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    assets = manifest.get("assets", {})
    errors: list[str] = []
    warnings: list[str] = []

    print(f"=== L1 AUTOCHESS ASSET VALIDATION ({len(assets)} assets) ===")

    for key, meta in assets.items():
        cat = meta.get("category", "unknown")
        p = ASSETS_DIR / meta["path"]
        if not p.exists():
            errors.append(f"[{key}] MISSING file: {p}")
            continue

        size_kb = p.stat().st_size / 1024.0
        limit_kb = SIZE_LIMITS_KB.get(cat, 50.0)
        im = Image.open(p)
        w, h = im.size

        # 1. Dimensions vs manifest & category allowed dimensions
        if w != meta.get("width") or h != meta.get("height"):
            errors.append(f"[{key}] size mismatch: file={w}x{h}, manifest={meta.get('width')}x{meta.get('height')}")
        allowed = EXPECTED_DIMS.get(cat)
        if allowed and (w, h) not in allowed:
            errors.append(f"[{key}] unexpected dimensions for {cat}: {w}x{h} not in {sorted(allowed)}")

        # 2. File size budget
        if size_kb > limit_kb:
            errors.append(f"[{key}] file too large: {size_kb:.1f}KB > {limit_kb:.1f}KB")

        if cat == "arena":
            if (w, h) != (1920, 880):
                errors.append(f"[{key}] arena expected 1920x880, got {w}x{h}")
            print(f"  PASS {key:32s} {w}x{h} {size_kb:6.1f}KB")
            continue

        if cat == "vfx":
            arr = np.array(im.convert("RGB"), dtype=np.float32)
            lum = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
            border = np.concatenate([lum[0, :], lum[-1, :], lum[:, 0], lum[:, -1]])
            b_max = float(border.max())
            frames = int(meta.get("frames", 4))
            fw = w // frames
            f_cov = [round(float((lum[:, i * fw : (i + 1) * fw] > 12).mean() * 100), 1) for i in range(frames)]
            if b_max >= 8.0:
                errors.append(f"[{key}] VFX border not pure black (max lum={b_max:.1f} >= 8)")
            if min(f_cov) < 0.5:
                warnings.append(f"[{key}] VFX has very sparse/empty frame: coverage%={f_cov}")
            print(f"  PASS {key:32s} {w}x{h} {size_kb:6.1f}KB  border_max={b_max:.1f}  frames%={f_cov}")
            continue

        # RGBA sprites & tiles
        arr = np.array(im.convert("RGBA"), dtype=np.int16)
        r, g, b, a = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2], arr[:, :, 3]
        if cat == "tile":
            # Full-bleed opaque 64x64 tiles
            min_a = int(a.min())
            if min_a < 250:
                errors.append(f"[{key}] tile has transparent pixel (min alpha={min_a})")
            green_spill = int(((g >= 170) & ((g - r) >= 65) & ((g - b) >= 65)).sum())
            if green_spill > 2:
                warnings.append(f"[{key}] possible green chroma halo on tile: {green_spill} px")
            print(f"  PASS {key:32s} {w}x{h} {size_kb:6.1f}KB  min_alpha={min_a}  spillG={green_spill}")
            continue

        corners = [int(a[0, 0]), int(a[0, w - 1]), int(a[h - 1, 0]), int(a[h - 1, w - 1])]
        if max(corners) > 0:
            errors.append(f"[{key}] non-transparent corners: {corners}")

        opaque = a > 127
        semi = (a > 0) & (a <= 127)
        semi_cnt = int(semi.sum())
        if semi_cnt > 0:
            warnings.append(f"[{key}] has {semi_cnt} semi-transparent halo pixels")

        # Chroma spill check
        green_spill = int((opaque & (g >= 170) & ((g - r) >= 65) & ((g - b) >= 65)).sum())
        mag_spill = int((opaque & (r >= 170) & (b >= 170) & ((r - g) >= 65) & ((b - g) >= 65)).sum())
        chroma_mode = meta.get("chromaMode", "green")
        if chroma_mode == "green" and green_spill > 6:
            warnings.append(f"[{key}] possible green chroma spill: {green_spill} px")
        if chroma_mode == "magenta" and mag_spill > 6:
            warnings.append(f"[{key}] possible magenta chroma spill: {mag_spill} px")

        # Subject bounding box & safe-frame
        ys, xs = np.where(opaque)
        if len(ys) == 0:
            errors.append(f"[{key}] completely empty transparent image")
            continue
        h_ratio = (int(ys.max()) - int(ys.min()) + 1) / h
        w_ratio = (int(xs.max()) - int(xs.min()) + 1) / w
        edge_touch = int(opaque[0, :].sum() + opaque[-1, :].sum() + opaque[:, 0].sum() + opaque[:, -1].sum())
        if edge_touch > 0:
            warnings.append(f"[{key}] subject touches outer 1px edge ({edge_touch} px)")
        if h_ratio < 0.50 or h_ratio > 0.94:
            warnings.append(f"[{key}] unusual height coverage: {h_ratio:.0%}")

        print(
            f"  PASS {key:32s} {w}x{h} {size_kb:6.1f}KB  bbox={w_ratio:.0%}x{h_ratio:.0%}  "
            f"spill(G/M)={green_spill}/{mag_spill}  semi={semi_cnt}"
        )

    print(f"\nValidated {len(assets)} assets in manifest.json. Errors: {len(errors)}, Warnings: {len(warnings)}")
    for w_msg in warnings:
        print(f"  WARN: {w_msg}")
    for e_msg in errors:
        print(f"  ERROR: {e_msg}")

    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(validate())
