#!/usr/bin/env python3
"""Zhange Autochess pixel-art asset processing, grid splitting, atlas packing, and review sheet generator.

Uses backend/.venv Python (Pillow + NumPy).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from collections import deque
from datetime import date
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFont

REPO_ROOT = Path(__file__).resolve().parents[2]
ASSETS_DIR = REPO_ROOT / "frontend" / "src" / "features" / "autochess" / "assets"
MANIFEST_PATH = ASSETS_DIR / "manifest.json"
REVIEW_DIR = REPO_ROOT / "data" / "tmp" / "autochess-art-pipeline" / "review"


def load_manifest() -> dict[str, Any]:
    if MANIFEST_PATH.exists():
        return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    return {"version": 1, "styleVersion": "pixel-v1", "assets": {}}


def save_manifest(data: dict[str, Any]) -> None:
    MANIFEST_PATH.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST_PATH.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )


def _detect_chroma_mode(arr: np.ndarray) -> str:
    """Inspect 4 corners to decide whether background is chroma green or magenta."""
    h, w, _ = arr.shape
    corners = np.array(
        [
            arr[0, 0, :3],
            arr[0, w - 1, :3],
            arr[h - 1, 0, :3],
            arr[h - 1, w - 1, :3],
        ],
        dtype=np.float32,
    )
    mean_rgb = corners.mean(axis=0)
    r, g, b = mean_rgb[0], mean_rgb[1], mean_rgb[2]
    if g > r + 40 and g > b + 40:
        return "green"
    if r > g + 40 and b > g + 40:
        return "magenta"
    return "green"


def _is_chroma_mask(rgb: np.ndarray, mode: str, strict: bool = False) -> np.ndarray:
    """Return boolean mask of pixels matching the chroma key color."""
    r = rgb[:, :, 0].astype(np.int16)
    g = rgb[:, :, 1].astype(np.int16)
    b = rgb[:, :, 2].astype(np.int16)
    if mode == "green":
        if strict:
            return (g >= 185) & (r <= 65) & (b <= 65) & (np.abs(r - b) <= 45)
        return (g >= 100) & ((g - r) >= 32) & ((g - b) >= 32)
    # magenta: protect warm/rose pink sprite colors (which have R > B or higher G)
    if strict:
        return (r >= 185) & (b >= 185) & (g <= 55) & (np.abs(r - b) <= 45)
    return (r >= 150) & (b >= 150) & ((r - g) >= 85) & ((b - g) >= 85) & (np.abs(r - b) <= 65)


def remove_chroma_background(img: Image.Image, chroma: str = "auto") -> tuple[Image.Image, str]:
    """Flood-fill remove chroma background from edges + strict interior chroma holes, then despill."""
    rgba = img.convert("RGBA")
    arr = np.array(rgba, dtype=np.uint8)
    h, w, _ = arr.shape
    mode = _detect_chroma_mode(arr) if chroma == "auto" else chroma

    rgb = arr[:, :, :3]
    cand = _is_chroma_mask(rgb, mode, strict=False)
    strict_cand = _is_chroma_mask(rgb, mode, strict=True)

    # 1. BFS flood-fill from all 4 image borders on candidate chroma pixels
    bg = np.zeros((h, w), dtype=bool)
    q: deque[tuple[int, int]] = deque()
    for x in range(w):
        if cand[0, x] and not bg[0, x]:
            bg[0, x] = True
            q.append((0, x))
        if cand[h - 1, x] and not bg[h - 1, x]:
            bg[h - 1, x] = True
            q.append((h - 1, x))
    for y in range(h):
        if cand[y, 0] and not bg[y, 0]:
            bg[y, 0] = True
            q.append((y, 0))
        if cand[y, w - 1] and not bg[y, w - 1]:
            bg[y, w - 1] = True
            q.append((y, w - 1))

    while q:
        cy, cx = q.popleft()
        for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
            if 0 <= ny < h and 0 <= nx < w and not bg[ny, nx] and cand[ny, nx]:
                bg[ny, nx] = True
                q.append((ny, nx))

    # 2. Also remove interior enclosed strict-chroma pockets (e.g., between legs / weapon gaps)
    bg |= strict_cand

    # 3. Dilate bg by 1px into softer chroma-fringe pixels adjacent to bg
    r = rgb[:, :, 0].astype(np.int16)
    g = rgb[:, :, 1].astype(np.int16)
    b = rgb[:, :, 2].astype(np.int16)
    if mode == "green":
        soft_fringe = (g >= 75) & ((g - np.maximum(r, b)) >= 14)
    else:
        soft_fringe = (np.minimum(r, b) >= 120) & ((np.minimum(r, b) - g) >= 60) & (np.abs(r - b) <= 65)

    for _ in range(2):
        padded = np.pad(bg, 1, mode="constant", constant_values=False)
        adj_bg = padded[:-2, 1:-1] | padded[2:, 1:-1] | padded[1:-1, :-2] | padded[1:-1, 2:]
        new_bg = (~bg) & adj_bg & soft_fringe
        if not new_bg.any():
            break
        bg |= new_bg

    # 4. Despill remaining foreground boundary pixels (within 3px of bg)
    near_bg = bg.copy()
    for _ in range(3):
        padded = np.pad(near_bg, 1, mode="constant", constant_values=False)
        near_bg = near_bg | padded[:-2, 1:-1] | padded[2:, 1:-1] | padded[1:-1, :-2] | padded[1:-1, 2:]
    edge_fg = (~bg) & near_bg

    out = arr.copy()
    if mode == "green":
        max_rb = np.maximum(out[:, :, 0], out[:, :, 2])
        spill = edge_fg & (out[:, :, 1] > max_rb)
        out[:, :, 1] = np.where(spill, max_rb, out[:, :, 1])
    else:
        # magenta despill: clamp r and b excess relative to g on edge spill
        rb_min = np.minimum(out[:, :, 0], out[:, :, 2])
        spill = edge_fg & (rb_min > out[:, :, 1].astype(np.int16) + 25)
        avg_g = np.clip(out[:, :, 1].astype(np.int16) + 20, 0, 255).astype(np.uint8)
        out[:, :, 0] = np.where(spill, np.minimum(out[:, :, 0], avg_g), out[:, :, 0])
        out[:, :, 2] = np.where(spill, np.minimum(out[:, :, 2], avg_g), out[:, :, 2])

    out[:, :, 3] = np.where(bg, 0, 255).astype(np.uint8)
    return Image.fromarray(out, mode="RGBA"), mode


def _bleed_rgb_into_transparent(arr: np.ndarray, iterations: int = 8) -> np.ndarray:
    """Dilate foreground RGB into transparent pixels so downsampling never bleeds bg colors."""
    rgb = arr[:, :, :3].copy()
    valid = arr[:, :, 3] > 0
    for _ in range(iterations):
        if valid.all():
            break
        pad_rgb = np.pad(rgb, ((1, 1), (1, 1), (0, 0)), mode="edge")
        pad_val = np.pad(valid, ((1, 1), (1, 1)), mode="constant", constant_values=False)
        acc = np.zeros_like(rgb, dtype=np.int32)
        cnt = np.zeros(valid.shape, dtype=np.int32)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            nv = pad_val[1 + dy : 1 + dy + valid.shape[0], 1 + dx : 1 + dx + valid.shape[1]]
            nr = pad_rgb[1 + dy : 1 + dy + valid.shape[0], 1 + dx : 1 + dx + valid.shape[1]]
            acc += nr * nv[:, :, None]
            cnt += nv.astype(np.int32)
        fill = (~valid) & (cnt > 0)
        if not fill.any():
            break
        rgb[fill] = (acc[fill] // cnt[fill, None]).astype(np.uint8)
        valid |= fill
    return rgb


def _remove_small_specks(alpha: np.ndarray, min_pixels: int = 24) -> np.ndarray:
    """Remove tiny isolated noise islands from binary alpha mask."""
    h, w = alpha.shape
    fg = alpha > 127
    visited = np.zeros((h, w), dtype=bool)
    keep = np.zeros((h, w), dtype=bool)
    for y in range(h):
        for x in range(w):
            if fg[y, x] and not visited[y, x]:
                comp: list[tuple[int, int]] = []
                q = deque([(y, x)])
                visited[y, x] = True
                while q:
                    cy, cx = q.popleft()
                    comp.append((cy, cx))
                    for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                        if 0 <= ny < h and 0 <= nx < w and fg[ny, nx] and not visited[ny, nx]:
                            visited[ny, nx] = True
                            q.append((ny, nx))
                if len(comp) >= min_pixels:
                    for cy, cx in comp:
                        keep[cy, cx] = True
    return np.where(keep, 255, 0).astype(np.uint8)


def normalize_sprite(
    img: Image.Image,
    target_size: int,
    align_bottom: bool = True,
    fill_ratio: float = 0.82,
    bottom_anchor: float = 0.90,
) -> Image.Image:
    """Crop tight to foreground, bleed RGB, downsample cleanly, harden 1-bit alpha, and place in target_size."""
    arr = np.array(img.convert("RGBA"), dtype=np.uint8)
    arr[:, :, 3] = _remove_small_specks(arr[:, :, 3], min_pixels=max(16, (arr.shape[0] * arr.shape[1]) // 40000))

    ys, xs = np.where(arr[:, :, 3] > 127)
    if len(xs) == 0 or len(ys) == 0:
        return Image.new("RGBA", (target_size, target_size), (0, 0, 0, 0))

    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    crop_arr = arr[y0:y1, x0:x1]

    # Bleed foreground RGB into transparent pixels before resampling
    bled_rgb = _bleed_rgb_into_transparent(crop_arr, iterations=6)
    alpha_img = Image.fromarray(crop_arr[:, :, 3], mode="L")
    rgb_img = Image.fromarray(bled_rgb, mode="RGB")

    cw, ch = rgb_img.size
    max_dim = max(1, int(round(target_size * fill_ratio)))
    scale = min(max_dim / cw, max_dim / ch)
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))

    rgb_small = rgb_img.resize((nw, nh), Image.Resampling.BOX)
    alpha_small = alpha_img.resize((nw, nh), Image.Resampling.BOX)
    a_np = np.array(alpha_small, dtype=np.uint8)
    a_hard = np.where(a_np >= 120, 255, 0).astype(np.uint8)

    rgba_small = np.dstack([np.array(rgb_small, dtype=np.uint8), a_hard])
    rgba_small[a_hard == 0, :3] = 0
    sprite = Image.fromarray(rgba_small, mode="RGBA")

    canvas = Image.new("RGBA", (target_size, target_size), (0, 0, 0, 0))
    px = (target_size - nw) // 2
    if align_bottom:
        bottom_y = int(round(target_size * bottom_anchor))
        py = max(1, min(target_size - nh - 1, bottom_y - nh))
    else:
        py = (target_size - nh) // 2
    canvas.paste(sprite, (px, py), sprite)
    return canvas


def detect_pixel_pitch(rgba_arr: np.ndarray, min_pitch: float = 5.0) -> float:
    """Estimate underlying pixel-art grid step in high-res AI image via autocorrelation of edges."""
    rgb = rgba_arr[:, :, :3].astype(np.int16)
    alpha = rgba_arr[:, :, 3] > 127
    ys, xs = np.where(alpha)
    if len(xs) == 0 or len(ys) == 0:
        return 8.0
    sub = rgb[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    if sub.shape[0] < 16 or sub.shape[1] < 16:
        return 8.0
    dx = (np.abs(np.diff(sub, axis=1)).max(axis=2) > 22).sum(axis=0).astype(np.float64)
    dy = (np.abs(np.diff(sub, axis=0)).max(axis=2) > 22).sum(axis=1).astype(np.float64)
    scores: dict[int, float] = {}
    min_p10 = max(20, int(round(min_pitch * 10)))
    max_p10 = min(180, max(70, min(len(dx), len(dy)) * 2))
    for p10 in range(min_p10, max_p10):
        p = p10 / 10.0
        best_phase_score = 0.0
        for ph_i in range(max(1, int(p) + 1)):
            idx_x = np.round(np.arange(ph_i, len(dx), p)).astype(int)
            idx_x = idx_x[idx_x < len(dx)]
            idx_y = np.round(np.arange(ph_i, len(dy), p)).astype(int)
            idx_y = idx_y[idx_y < len(dy)]
            sc = (dx[idx_x].mean() if len(idx_x) else 0.0) + (dy[idx_y].mean() if len(idx_y) else 0.0)
            if sc > best_phase_score:
                best_phase_score = float(sc)
        scores[p10] = best_phase_score
    if not scores:
        return 8.0
    best_p10 = max(scores, key=lambda k: scores[k])
    best_score = scores[best_p10]
    while best_p10 >= max(min_p10 * 2, 50):
        half = best_p10 // 2
        cand = max((c for c in range(half - 2, half + 3) if c in scores), key=lambda c: scores[c], default=None)
        if cand is not None and scores[cand] >= 0.72 * best_score:
            best_p10 = cand
            best_score = scores[cand]
        else:
            break
    return best_p10 / 10.0


def grid_snap_extract(
    keyed_img: Image.Image,
    forced_pitch: float | None = None,
    min_pitch: float = 5.0,
) -> tuple[Image.Image, float]:
    """Extract 1:1 native pixel grid from high-res keyed AI pixel-art using phase-aligned median sampling."""
    arr = np.array(keyed_img.convert("RGBA"), dtype=np.uint8)
    arr[:, :, 3] = _remove_small_specks(arr[:, :, 3], min_pixels=max(12, (arr.shape[0] * arr.shape[1]) // 45000))
    ys, xs = np.where(arr[:, :, 3] > 127)
    if len(xs) == 0 or len(ys) == 0:
        return Image.new("RGBA", (1, 1), (0, 0, 0, 0)), forced_pitch or 8.0
    crop = arr[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    pitch = float(forced_pitch) if forced_pitch is not None else detect_pixel_pitch(crop, min_pitch=min_pitch)

    ch, cw, _ = crop.shape
    rgb_i = crop[:, :, :3].astype(np.int16)
    dx = (np.abs(np.diff(rgb_i, axis=1)).max(axis=2) > 22).sum(axis=0)
    dy = (np.abs(np.diff(rgb_i, axis=0)).max(axis=2) > 22).sum(axis=1)

    best_ox, best_sx = 0.0, -1.0
    for step in np.linspace(0, pitch, 16, endpoint=False):
        idx = np.round(np.arange(step, len(dx), pitch)).astype(int)
        idx = idx[idx < len(dx)]
        sc = float(dx[idx].mean()) if len(idx) else 0.0
        if sc > best_sx:
            best_sx, best_ox = sc, float(step)

    best_oy, best_sy = 0.0, -1.0
    for step in np.linspace(0, pitch, 16, endpoint=False):
        idx = np.round(np.arange(step, len(dy), pitch)).astype(int)
        idx = idx[idx < len(dy)]
        sc = float(dy[idx].mean()) if len(idx) else 0.0
        if sc > best_sy:
            best_sy, best_oy = sc, float(step)

    gx_centers = np.arange(best_ox + pitch * 0.5, cw, pitch)
    gy_centers = np.arange(best_oy + pitch * 0.5, ch, pitch)
    nw, nh = max(1, len(gx_centers)), max(1, len(gy_centers))
    out = np.zeros((nh, nw, 4), dtype=np.uint8)
    half = max(1, int(round(pitch * 0.28)))
    for r_i, cy in enumerate(gy_centers):
        for c_i, cx in enumerate(gx_centers):
            y0, y1 = max(0, int(round(cy)) - half), min(ch, int(round(cy)) + half + 1)
            x0, x1 = max(0, int(round(cx)) - half), min(cw, int(round(cx)) + half + 1)
            patch = crop[y0:y1, x0:x1]
            fg_mask = patch[:, :, 3] > 127
            if fg_mask.mean() >= 0.45:
                med_rgb = np.median(patch[fg_mask][:, :3], axis=0).astype(np.uint8)
                out[r_i, c_i, :3] = med_rgb
                out[r_i, c_i, 3] = 255

    oys, oxs = np.where(out[:, :, 3] > 127)
    if len(oxs) == 0 or len(oys) == 0:
        return Image.new("RGBA", (1, 1), (0, 0, 0, 0)), pitch
    out = out[oys.min() : oys.max() + 1, oxs.min() : oxs.max() + 1]
    return Image.fromarray(out, mode="RGBA"), pitch


def _binary_erode(mask: np.ndarray, iterations: int = 2) -> np.ndarray:
    """Pure-NumPy 3x3 binary erosion to isolate torso/leg core from thin swords or sparks."""
    cur = mask.copy()
    for _ in range(iterations):
        if cur.shape[0] < 3 or cur.shape[1] < 3:
            break
        padded = np.pad(cur, 1, mode="constant", constant_values=False)
        nxt = np.ones_like(cur, dtype=bool)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                nxt &= padded[1 + dy : 1 + dy + cur.shape[0], 1 + dx : 1 + dx + cur.shape[1]]
        if not nxt.any():
            break
        cur = nxt
    return cur


def _split_anim_sheet_cells(
    keyed_img: Image.Image,
    rows: int,
    cols: int,
    min_component_px: int = 10,
) -> list[Image.Image]:
    """Split an animation sprite sheet into rows*cols RGBA cell crops.

    Uses alpha-valley gutter search near ideal grid boundaries plus connected-component
    assignment so small floating slash sparks stay attached to their own pose cell.
    """
    arr = np.array(keyed_img.convert("RGBA"), dtype=np.uint8)
    h, w, _ = arr.shape
    fg = arr[:, :, 3] > 127

    # Locate quietest split columns / rows around nominal grid dividers (±9%)
    col_bounds = [0]
    col_occ = fg.sum(axis=0)
    for c in range(1, cols):
        nom = int(round((c / cols) * w))
        lo = max(1, int(round(nom - w * 0.09)))
        hi = min(w - 1, int(round(nom + w * 0.09)))
        best_x = lo + int(np.argmin(col_occ[lo : hi + 1])) if hi >= lo else nom
        col_bounds.append(best_x)
    col_bounds.append(w)

    row_bounds = [0]
    row_occ = fg.sum(axis=1)
    for r in range(1, rows):
        nom = int(round((r / rows) * h))
        lo = max(1, int(round(nom - h * 0.09)))
        hi = min(h - 1, int(round(nom + h * 0.09)))
        best_y = lo + int(np.argmin(row_occ[lo : hi + 1])) if hi >= lo else nom
        row_bounds.append(best_y)
    row_bounds.append(h)

    visited = np.zeros((h, w), dtype=bool)
    cell_masks = [np.zeros((h, w), dtype=bool) for _ in range(rows * cols)]

    def _find_cell_idx(x: float, y: float) -> int:
        ri = rows - 1
        for r in range(rows):
            if y < row_bounds[r + 1]:
                ri = r
                break
        ci = cols - 1
        for c in range(cols):
            if x < col_bounds[c + 1]:
                ci = c
                break
        return ri * cols + ci

    for y in range(h):
        for x in range(w):
            if fg[y, x] and not visited[y, x]:
                q = deque([(y, x)])
                visited[y, x] = True
                pts: list[tuple[int, int]] = []
                sx, sy = 0, 0
                while q:
                    cy, cx = q.popleft()
                    pts.append((cy, cx))
                    sx += cx
                    sy += cy
                    for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                        if 0 <= ny < h and 0 <= nx < w and fg[ny, nx] and not visited[ny, nx]:
                            visited[ny, nx] = True
                            q.append((ny, nx))
                if len(pts) < min_component_px:
                    continue
                mx = sx / len(pts)
                my = sy / len(pts)
                cidx = _find_cell_idx(mx, my)
                mask = cell_masks[cidx]
                for cy, cx in pts:
                    mask[cy, cx] = True

    cells: list[Image.Image] = []
    for r in range(rows):
        for c in range(cols):
            idx = r * cols + c
            m = cell_masks[idx]
            ys, xs = np.where(m)
            if len(xs) == 0 or len(ys) == 0:
                cells.append(Image.new("RGBA", (1, 1), (0, 0, 0, 0)))
                continue
            y0, y1 = int(ys.min()), int(ys.max()) + 1
            x0, x1 = int(xs.min()), int(xs.max()) + 1
            sub = arr[y0:y1, x0:x1].copy()
            sub[~m[y0:y1, x0:x1], :] = 0
            cells.append(Image.fromarray(sub, mode="RGBA"))
    return cells


def _harmonize_anim_palette(
    sp: Image.Image,
    canonical_palette: np.ndarray | None,
    max_colors: int = 48,
    snap_dist: float = 20.0,
) -> Image.Image:
    """Quantize frame crisply and snap close character colors to the canonical unit's palette."""
    arr = np.array(sp.convert("RGBA"), dtype=np.uint8)
    alpha = arr[:, :, 3] > 127
    if not alpha.any():
        return Image.new("RGBA", sp.size, (0, 0, 0, 0))

    q_arr = np.array(
        sp.quantize(colors=max(max_colors, 48), method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE).convert(
            "RGBA"
        ),
        dtype=np.uint8,
    )
    q_arr[:, :, 3] = np.where(alpha, 255, 0).astype(np.uint8)
    q_arr[~alpha] = 0

    if canonical_palette is not None and len(canonical_palette) > 0:
        fg_rgb = q_arr[alpha][:, :3].astype(np.float32)
        pal_f = canonical_palette.astype(np.float32)
        dists = np.linalg.norm(fg_rgb[:, None, :] - pal_f[None, :, :], axis=2)
        nearest_idx = np.argmin(dists, axis=1)
        nearest_dist = dists[np.arange(len(fg_rgb)), nearest_idx]
        snapped = np.where(
            (nearest_dist <= snap_dist)[:, None],
            canonical_palette[nearest_idx],
            q_arr[alpha][:, :3],
        ).astype(np.uint8)
        out_fg = q_arr[alpha]
        out_fg[:, :3] = snapped
        q_arr[alpha] = out_fg

    return Image.fromarray(q_arr, mode="RGBA")


def _extract_unit_core_metrics(sp_arr: np.ndarray) -> tuple[int, int]:
    """Return (torso_center_x, foot_ground_y) ignoring outstretched blades or slash arcs."""
    fg = sp_arr[:, :, 3] > 127
    h, w = fg.shape
    ys, xs = np.where(fg)
    if len(xs) == 0:
        return w // 2, h - 1

    core = _binary_erode(fg, iterations=2)
    cy, cx = np.where(core)
    if len(cx) == 0:
        cx_core = int(round(np.median(xs)))
    else:
        cx_core = int(round(np.median(cx)))

    # Measure feet Y around core X column (cover wide samurai stance while avoiding far sword tips)
    band_lo = max(0, cx_core - max(32, int(round(w * 0.36))))
    band_hi = min(w, cx_core + max(32, int(round(w * 0.36))) + 1)
    by, _bx = np.where(fg[:, band_lo:band_hi])
    foot_y = int(by.max()) if len(by) else int(ys.max())
    return cx_core, foot_y


def _save_unit_anim_strip_png(strip: Image.Image, dst_path: Path) -> None:
    """Save crisp sprite strip losslessly; use indexed PNG-8 with binary tRNS when <= 255 colors."""
    arr = np.array(strip.convert("RGBA"), dtype=np.uint8)
    a = arr[:, :, 3]
    binary_alpha = bool(((a == 0) | (a == 255)).all())
    if binary_alpha:
        fg_mask = a == 255
        if not fg_mask.any():
            strip.save(dst_path, format="PNG", optimize=True)
            return
        fg_colors = np.unique(arr[fg_mask][:, :3], axis=0)
        if len(fg_colors) <= 255:
            pal = [0, 0, 0]
            for r, g, b in fg_colors.tolist():
                pal.extend([int(r), int(g), int(b)])
            pal.extend([0] * (768 - len(pal)))

            packed_fg = (
                (fg_colors[:, 0].astype(np.int32) << 16)
                | (fg_colors[:, 1].astype(np.int32) << 8)
                | fg_colors[:, 2].astype(np.int32)
            )
            sort_order = np.argsort(packed_fg)
            sorted_keys = packed_fg[sort_order]

            flat_rgb = arr[:, :, :3].reshape(-1, 3)
            flat_fg = fg_mask.reshape(-1)
            fg_packed = (
                (flat_rgb[flat_fg, 0].astype(np.int32) << 16)
                | (flat_rgb[flat_fg, 1].astype(np.int32) << 8)
                | flat_rgb[flat_fg, 2].astype(np.int32)
            )
            pos = np.searchsorted(sorted_keys, fg_packed)
            flat_idx = np.zeros(len(flat_rgb), dtype=np.uint8)
            flat_idx[flat_fg] = (sort_order[pos] + 1).astype(np.uint8)

            p_img = Image.fromarray(flat_idx.reshape(arr.shape[0], arr.shape[1]), mode="P")
            p_img.putpalette(pal)
            p_img.info["transparency"] = 0
            p_img.save(dst_path, format="PNG", optimize=True)
            return

    strip.save(dst_path, format="PNG", optimize=True)


def process_unit_anim(
    spec_path: Path,
    status: str = "approved",
) -> tuple[str, dict[str, Any], Path]:
    """Build a horizontal sprite strip + manifest unit_anim entry from a multi-sheet JSON recipe."""
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    unit_id: str = spec["unitId"]
    frame_w = int(spec.get("frameWidth", 144))
    frame_h = int(spec.get("frameHeight", 128))
    ref_box = int(spec.get("refBoxSize", 108))
    foot_y_target = int(spec.get("footY", frame_h - 11))
    anchor_x = float(spec.get("anchorX", 0.5))
    anchor_y = round(foot_y_target / frame_h, 6)
    archetype = spec.get("archetype")
    anchor_mode = str(spec.get("anchorMode", "ground"))
    cast_motion = spec.get("castMotion")
    muzzle_anchor = spec.get("muzzleAnchor")
    hover_clearance = int(spec.get("hoverClearancePx", 20)) if anchor_mode == "hover" else 0
    hover_bob_px = spec.get("hoverBobPx")
    ground_y_target = foot_y_target - hover_clearance

    canonical_rel = spec.get("canonicalUnitPath", f"units/{unit_id}.png")
    canonical_path = ASSETS_DIR / canonical_rel
    if not canonical_path.exists():
        raise FileNotFoundError(f"Canonical sprite not found: {canonical_path}")
    canonical_img = Image.open(canonical_path).convert("RGBA")
    canon_arr = np.array(canonical_img, dtype=np.uint8)
    canon_fg = canon_arr[:, :, 3] > 127
    canon_ys, _canon_xs = np.where(canon_fg)
    canon_height = int(canon_ys.max() - canon_ys.min() + 1) if len(canon_ys) else 85
    canon_core = _binary_erode(canon_fg, iterations=2)
    canon_cys, _canon_cxs = np.where(canon_core)
    canon_core_height = int(canon_cys.max() - canon_cys.min() + 1) if len(canon_cys) else canon_height
    canonical_palette = np.unique(canon_arr[canon_fg][:, :3], axis=0)
    canon_cx_local, canon_foot_local = _extract_unit_core_metrics(canon_arr)

    # Cache extracted native grids per source sheet so a single sheet shares a consistent pixel pitch & scale
    sheet_cache: dict[str, dict[str, Any]] = {}

    def _get_sheet_native_cells(
        src_rel: str,
        rows: int,
        cols: int,
        chroma: str,
        forced_pitch: float | None,
        scale_ref_cells: list[int] | None,
        scale_mul: float,
    ) -> dict[str, Any]:
        cache_key = f"{src_rel}|{rows}x{cols}|{chroma}|{forced_pitch}"
        if cache_key in sheet_cache:
            return sheet_cache[cache_key]
        src_path = Path(src_rel) if Path(src_rel).is_absolute() else (REPO_ROOT / src_rel)
        raw_img = Image.open(src_path)
        keyed, detected_mode = remove_chroma_background(raw_img, chroma=chroma)
        cell_imgs = _split_anim_sheet_cells(keyed, rows=rows, cols=cols)

        # Estimate uniform pitch across non-empty cells
        pitches: list[float] = []
        if forced_pitch is None:
            for c_img in cell_imgs:
                c_arr = np.array(c_img, dtype=np.uint8)
                if c_arr.shape[0] >= 20 and c_arr.shape[1] >= 20:
                    pitches.append(detect_pixel_pitch(c_arr, min_pitch=2.5))
        sheet_pitch = (
            float(forced_pitch) if forced_pitch is not None else (float(np.median(pitches)) if pitches else 4.5)
        )

        native_cells: list[Image.Image] = []
        cell_core_heights: list[int] = []
        for c_img in cell_imgs:
            nat, _ = grid_snap_extract(c_img, forced_pitch=sheet_pitch, min_pitch=2.5)
            native_cells.append(nat)
            n_arr = np.array(nat, dtype=np.uint8)
            n_fg = n_arr[:, :, 3] > 127
            if n_fg.any():
                n_core = _binary_erode(n_fg, iterations=2)
                cys, _ = np.where(n_core if n_core.any() else n_fg)
                cell_core_heights.append(int(cys.max() - cys.min() + 1))
            else:
                cell_core_heights.append(0)

        ref_indices = scale_ref_cells if scale_ref_cells else [i for i, ch in enumerate(cell_core_heights) if ch > 10]
        ref_hs = [
            cell_core_heights[i] for i in ref_indices if 0 <= i < len(cell_core_heights) and cell_core_heights[i] > 10
        ]
        base_ref_h = float(np.median(ref_hs)) if ref_hs else float(canon_core_height)
        sheet_scale = (canon_core_height / base_ref_h) * scale_mul
        print(
            f"  [sheet] {src_path.name}: pitch={sheet_pitch:.2f} core_hs={cell_core_heights} "
            f"ref_h={base_ref_h:.1f} -> scale={sheet_scale:.3f}"
        )

        entry = {
            "native_cells": native_cells,
            "sheet_pitch": sheet_pitch,
            "sheet_scale": sheet_scale,
            "detected_mode": detected_mode,
        }
        sheet_cache[cache_key] = entry
        return entry

    placed_frames: list[Image.Image] = []
    clips_meta: dict[str, dict[str, Any]] = {}

    for clip in spec["clips"]:
        clip_name: str = clip["name"]
        fps = int(clip.get("fps", 10))
        loop = bool(clip.get("loop", clip_name in ("idle", "move")))
        frame_defs: list[dict[str, Any]] = clip["frames"]
        start_idx = len(placed_frames)

        for fdef in frame_defs:
            ftype = fdef.get("type", "sheet")
            dx = int(fdef.get("dx", 0))
            dy = int(fdef.get("dy", 0))
            canvas = Image.new("RGBA", (frame_w, frame_h), (0, 0, 0, 0))

            if ftype == "canonical":
                # Place canonical 108x108 sprite with core aligned to (frame_w // 2, ground_y_target)
                px = frame_w // 2 - canon_cx_local + dx
                py = ground_y_target - canon_foot_local - 1 + dy
                px = max(1, min(frame_w - canonical_img.width - 1, px))
                py = max(1, min(frame_h - canonical_img.height - 1, py))
                canvas.paste(canonical_img, (px, py), canonical_img)
                placed_frames.append(canvas)
                continue

            rows = int(fdef.get("rows", 2))
            cols = int(fdef.get("cols", 2))
            cell_idx = int(fdef["cell"])
            chroma = fdef.get("chroma", "auto")
            forced_pitch = fdef.get("forcedPitch")
            scale_ref_cells = fdef.get("scaleRefCells")
            sheet_scale_mul = float(fdef.get("sheetScaleMul", 1.0))
            frame_scale_mul = float(fdef.get("frameScaleMul", 1.0))

            info = _get_sheet_native_cells(
                fdef["src"],
                rows=rows,
                cols=cols,
                chroma=chroma,
                forced_pitch=forced_pitch,
                scale_ref_cells=scale_ref_cells,
                scale_mul=sheet_scale_mul,
            )
            nat = info["native_cells"][cell_idx]
            scale = info["sheet_scale"] * frame_scale_mul
            nw = max(1, int(round(nat.width * scale)))
            nh = max(1, int(round(nat.height * scale)))

            # If frame slightly exceeds cell bounds, shrink proportionally only for safety
            if nw > frame_w - 2 or nh > frame_h - 4:
                fit = min((frame_w - 2) / nw, (frame_h - 4) / nh)
                nw = max(1, int(round(nw * fit)))
                nh = max(1, int(round(nh * fit)))

            if abs(scale - 1.0) < 0.04 and (nw, nh) == nat.size:
                scaled = nat
            else:
                scaled = nat.resize((nw, nh), Image.Resampling.NEAREST)

            clean = _harmonize_anim_palette(
                scaled,
                canonical_palette=canonical_palette,
                max_colors=int(fdef.get("maxColors", 48)),
                snap_dist=float(fdef.get("snapDist", 22.0)),
            )
            c_arr = np.array(clean, dtype=np.uint8)
            cx_core, foot_local = _extract_unit_core_metrics(c_arr)

            px = frame_w // 2 - cx_core + dx
            py = ground_y_target - foot_local - 1 + dy
            px = max(1, min(frame_w - clean.width - 1, px))
            py = max(1, min(frame_h - clean.height - 1, py))
            canvas.paste(clean, (px, py), clean)
            placed_frames.append(canvas)

        clips_meta[clip_name] = {
            "startFrame": start_idx,
            "frameCount": len(frame_defs),
            "fps": fps,
            "loop": loop,
        }

    total_frames = len(placed_frames)
    strip = Image.new("RGBA", (frame_w * total_frames, frame_h), (0, 0, 0, 0))
    for i, fr in enumerate(placed_frames):
        strip.paste(fr, (i * frame_w, 0), fr)

    dst_rel = spec.get("dstPath", f"units_anim/{unit_id}.png")
    dst_path = ASSETS_DIR / dst_rel
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    _save_unit_anim_strip_png(strip, dst_path)

    entry: dict[str, Any] = {
        "category": "unit_anim",
        "id": unit_id,
        "path": dst_path.resolve().relative_to(ASSETS_DIR).as_posix(),
        "width": frame_w * total_frames,
        "height": frame_h,
        "frames": total_frames,
        "frameWidth": frame_w,
        "frameHeight": frame_h,
        "refBoxSize": ref_box,
        "anchor": [anchor_x, anchor_y],
        "chromaMode": str(spec.get("chromaMode", "green")),
        "clips": clips_meta,
        "status": status,
        "reviewedAt": date.today().isoformat(),
    }
    if archetype:
        entry["archetype"] = str(archetype)
    if anchor_mode != "ground":
        entry["anchorMode"] = anchor_mode
    if cast_motion:
        entry["castMotion"] = str(cast_motion)
    if muzzle_anchor is not None:
        entry["muzzleAnchor"] = [round(float(muzzle_anchor[0]), 4), round(float(muzzle_anchor[1]), 4)]
    if hover_bob_px is not None:
        entry["hoverBobPx"] = float(hover_bob_px)
    elif anchor_mode == "hover":
        entry["hoverBobPx"] = 4.0
    return f"unit_anim:{unit_id}", entry, dst_path


def build_unit_anim_review(
    unit_id: str,
    out_dir: Path = REVIEW_DIR,
    scale: int = 2,
) -> tuple[Path, Path]:
    """Generate a high-visibility contact sheet + animated GIF showcase with VFX overlays for a unit_anim asset."""
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest = load_manifest()
    assets = manifest.get("assets", {})
    meta = assets.get(f"unit_anim:{unit_id}")
    if not meta:
        raise KeyError(f"unit_anim:{unit_id} not found in manifest.json")

    strip = Image.open(ASSETS_DIR / meta["path"]).convert("RGBA")
    fw = int(meta["frameWidth"])
    fh = int(meta["frameHeight"])
    total = int(meta["frames"])
    anchor_x = float(meta["anchor"][0])
    anchor_y = float(meta["anchor"][1])
    clips: dict[str, dict[str, Any]] = meta["clips"]
    archetype = str(meta.get("archetype", "melee"))
    anchor_mode = str(meta.get("anchorMode", "ground"))
    cast_motion = str(meta.get("castMotion", "none" if anchor_mode == "hover" else "lunge"))
    muzzle_anchor = meta.get("muzzleAnchor")
    hover_bob_px = float(meta.get("hoverBobPx", 4.0 if anchor_mode == "hover" else 0.0))

    frames_rgba = [strip.crop((i * fw, 0, (i + 1) * fw, fh)) for i in range(total)]

    # --- 1. Detailed Frame-by-Frame Contact Sheet (showing anchor & canonical 108x108 safe box) ---
    tile_img: Image.Image | None = None
    tile_meta = assets.get("tile:tile_ally")
    if tile_meta and (ASSETS_DIR / tile_meta["path"]).exists():
        tile_img = Image.open(ASSETS_DIR / tile_meta["path"]).convert("RGBA")

    cols = 4
    pad = 14
    card_w = fw * 2 + 24
    card_h = fh * 2 + 44
    clip_order = list(clips.keys())

    # Flatten rows grouped by clip so each clip starts cleanly on its own row(s)
    sheet_items: list[tuple[str, int, int, Image.Image]] = []
    row_cursor = 0
    for cname in clip_order:
        cmeta = clips[cname]
        s_idx = int(cmeta["startFrame"])
        cnt = int(cmeta["frameCount"])
        for local_i in range(cnt):
            col_i = local_i % cols
            r_i = row_cursor + local_i // cols
            sheet_items.append((cname, local_i, r_i * cols + col_i, frames_rgba[s_idx + local_i]))
        row_cursor += math.ceil(cnt / cols)

    sheet_w = cols * card_w + (cols + 1) * pad
    sheet_h = 54 + row_cursor * card_h + (row_cursor + 1) * pad
    sheet = Image.new("RGB", (sheet_w, sheet_h), (11, 15, 25))
    sd = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()
    sd.text(
        (pad, 18),
        f"UNIT ANIM QA: {unit_id} ({fw}x{fh} x {total} frames, refBox={meta.get('refBoxSize', 108)}, anchor={meta['anchor']})",
        fill=(226, 232, 240),
        font=font,
    )

    for cname, local_i, slot_pos, fr in sheet_items:
        r_i = slot_pos // cols
        col_i = slot_pos % cols
        bx = pad + col_i * (card_w + pad)
        by = 54 + r_i * (card_h + pad)
        sd.rectangle([bx, by, bx + card_w, by + card_h], fill=(18, 24, 38), outline=(56, 72, 98), width=1)
        sd.text((bx + 10, by + 8), f"{cname.upper()} #{local_i}", fill=(125, 211, 252), font=font)

        box = _make_checkerboard(fw * 2, fh * 2, tile=16)
        # Draw canonical 108x108 equivalent boundary inside frame & foot anchor crosshair
        bd = ImageDraw.Draw(box)
        ax = int(round(fw * anchor_x * 2))
        ay = int(round(fh * anchor_y * 2))
        bd.rectangle([36, 40, (fw - 18) * 2, fh * 2 - 2], outline=(96, 165, 250), width=1)
        bd.line([(ax - 16, ay), (ax + 16, ay)], fill=(250, 204, 21), width=2)
        bd.line([(ax, ay - 10), (ax, ay + 10)], fill=(250, 204, 21), width=2)

        fr2 = fr.resize((fw * 2, fh * 2), Image.Resampling.NEAREST)
        box.paste(fr2, (0, 0), fr2)
        if muzzle_anchor and cname in ("attack", "cast"):
            mx = int(round(fw * float(muzzle_anchor[0]) * 2))
            my = int(round(fh * float(muzzle_anchor[1]) * 2))
            bd.ellipse([mx - 6, my - 6, mx + 6, my + 6], outline=(244, 114, 182), width=2)
            bd.line([(mx - 10, my), (mx + 10, my)], fill=(244, 114, 182), width=1)
            bd.line([(mx, my - 10), (mx, my + 10)], fill=(244, 114, 182), width=1)
        sheet.paste(box, (bx + 12, by + 30))

    sheet_path = out_dir / f"{unit_id}_anim_sheet.png"
    sheet.save(sheet_path, format="PNG")

    # --- 2. Live Arena Demo GIF with Archetype-Aware VFX, Muzzle Projectiles & Hover Shadow ---
    def _load_vfx(vname: str) -> Image.Image | None:
        vp = ASSETS_DIR / "vfx" / f"{vname}.png"
        return Image.open(vp).convert("RGB") if vp.exists() else None

    vfx_atk = _load_vfx("vfx_atk_slash")
    vfx_red = _load_vfx("vfx_slash_red")
    vfx_shield = _load_vfx("vfx_fortify_shield")
    vfx_barrier = _load_vfx("vfx_team_barrier")
    vfx_heal = _load_vfx("vfx_ally_heal")
    vfx_bullet = _load_vfx("vfx_proj_bullet")
    vfx_snipe = _load_vfx("vfx_snipe_shot")
    vfx_arcane_proj = _load_vfx("vfx_proj_arcane")
    vfx_arcane_boom = _load_vfx("vfx_arcane_blast")
    vfx_shadow = _load_vfx("vfx_shadow_strike")
    dummy_meta = assets.get("unit:pigeon_mob_warrior") or assets.get("unit:unit_placeholder_unknown")
    dummy_img = Image.open(ASSETS_DIR / dummy_meta["path"]).convert("RGBA") if dummy_meta else None
    if dummy_img is not None:
        dummy_img = dummy_img.transpose(Image.Transpose.FLIP_LEFT_RIGHT)

    is_ranged_arch = archetype in ("ranged", "rapid_volley", "mage", "healer", "hover_drone", "turret")
    scene_w, scene_h = 360 * scale, 220 * scale
    tile_sz = 64 * scale

    bg_canvas = Image.new("RGB", (scene_w, scene_h), (12, 18, 32))
    if tile_img is not None:
        t_big = tile_img.resize((tile_sz, tile_sz), Image.Resampling.NEAREST)
        for ty in range(4):
            for tx in range(6):
                t_cur = t_big
                if tx >= 3 and assets.get("tile:tile_enemy"):
                    et = (
                        Image.open(ASSETS_DIR / assets["tile:tile_enemy"]["path"])
                        .convert("RGBA")
                        .resize((tile_sz, tile_sz), Image.Resampling.NEAREST)
                    )
                    t_cur = et
                elif tx == 2 and assets.get("tile:tile_neutral"):
                    nt = (
                        Image.open(ASSETS_DIR / assets["tile:tile_neutral"]["path"])
                        .convert("RGBA")
                        .resize((tile_sz, tile_sz), Image.Resampling.NEAREST)
                    )
                    t_cur = nt
                bg_canvas.paste(t_cur, (tx * tile_sz - 12 * scale, 36 * scale + ty * tile_sz), t_cur)

    labels_zh = {
        "idle": f"IDLE   |  {archetype.upper()}",
        "move": f"MOVE   |  {'HOVER CRUISE' if anchor_mode == 'hover' else 'ADVANCE'}",
        "attack": f"ATTACK |  {archetype.upper()}",
        "cast": f"SKILL  |  {cast_motion.upper()} CAST",
        "hit": "HIT    |  RECOIL",
    }

    gif_frames: list[Image.Image] = []
    gif_durations: list[int] = []
    home_x = 122.0 if anchor_mode == "turret" else (92.0 if is_ranged_arch else 118.0)
    engage_x = 122.0 if anchor_mode == "turret" else (98.0 if is_ranged_arch else 172.0)
    enemy_x = 266.0 if is_ranged_arch else 244.0

    def _render_demo_step(
        clip_name: str,
        fr_idx_local: int,
        hero_x: float,
        hero_y: float,
        hover_lift: float = 0.0,
        tilt_deg: float = 0.0,
        enemy_shake_x: float = 0.0,
        vfx_strip: Image.Image | None = None,
        vfx_frame_idx: int = -1,
        vfx_scale_mul: float = 1.0,
        vfx_mode: str = "target",
        proj_progress: float = 0.5,
    ) -> Image.Image:
        cmeta = clips[clip_name]
        g_idx = int(cmeta["startFrame"]) + fr_idx_local
        hero_fr = frames_rgba[g_idx].resize((fw * scale, fh * scale), Image.Resampling.NEAREST)
        if abs(tilt_deg) > 0.5:
            hero_fr = hero_fr.rotate(-tilt_deg, resample=Image.Resampling.NEAREST, expand=False)

        frame = bg_canvas.copy().convert("RGBA")
        dd = ImageDraw.Draw(frame)

        # Shadows + pedestals (hovering units shrink ground shadow with hover altitude)
        hero_fx, hero_fy = int(round(hero_x * scale)), int(round(hero_y * scale))
        enemy_fx, enemy_fy = int(round((enemy_x + enemy_shake_x) * scale)), int(round(166 * scale))
        alt_scale = max(0.62, 1.0 - (hover_lift + (14.0 if anchor_mode == "hover" else 0.0)) / 95.0)
        dd.ellipse(
            [
                hero_fx - int(round(26 * alt_scale * scale)),
                hero_fy - int(round(9 * alt_scale * scale)),
                hero_fx + int(round(26 * alt_scale * scale)),
                hero_fy + int(round(9 * alt_scale * scale)),
            ],
            fill=(2, 6, 23, 170),
            outline=(56, 189, 248, 220),
            width=max(1, scale),
        )
        dd.ellipse(
            [enemy_fx - 24 * scale, enemy_fy - 8 * scale, enemy_fx + 24 * scale, enemy_fy + 8 * scale],
            fill=(2, 6, 23, 180),
            outline=(244, 63, 94, 220),
            width=max(1, scale),
        )

        if dummy_img is not None:
            dum = dummy_img.resize((108 * scale, 108 * scale), Image.Resampling.NEAREST)
            frame.paste(dum, (enemy_fx - 54 * scale, enemy_fy - int(round(108 * 0.9 * scale))), dum)

        hx0 = hero_fx - int(round(fw * anchor_x * scale))
        hy0 = hero_fy - int(round(fh * anchor_y * scale)) - int(round(hover_lift * scale))
        frame.paste(hero_fr, (hx0, hy0), hero_fr)
        rgb_frame = frame.convert("RGB")

        if vfx_strip is not None and 0 <= vfx_frame_idx < 4:
            vf = vfx_strip.crop((vfx_frame_idx * 64, 0, (vfx_frame_idx + 1) * 64, 64))
            vsize = int(round(88 * scale * vfx_scale_mul))
            vf_big = vf.resize((vsize, vsize), Image.Resampling.NEAREST)
            if vfx_mode == "self":
                vx = hero_fx - vsize // 2
                vy = hero_fy - int(round(36 * scale)) - vsize // 2
            elif vfx_mode == "projectile":
                if muzzle_anchor:
                    sx = hx0 + int(round(fw * float(muzzle_anchor[0]) * scale))
                    sy = hy0 + int(round(fh * float(muzzle_anchor[1]) * scale))
                else:
                    sx = hero_fx + int(round(18 * scale))
                    sy = hero_fy - int(round(38 * scale))
                ex = enemy_fx
                ey = enemy_fy - int(round(38 * scale))
                px = int(round(sx + (ex - sx) * proj_progress))
                py = int(round(sy + (ey - sy) * proj_progress))
                vx = px - vsize // 2
                vy = py - vsize // 2
            else:
                vx = enemy_fx - vsize // 2 - (int(round(12 * scale)) if not is_ranged_arch else 0)
                vy = enemy_fy - int(round(38 * scale)) - vsize // 2
            _additive_paste(rgb_frame, vf_big, (vx, vy))

        td = ImageDraw.Draw(rgb_frame)
        td.rectangle([0, 0, scene_w, 26 * scale], fill=(9, 14, 26))
        td.text(
            (12 * scale, 7 * scale),
            f"{unit_id}  |  {labels_zh.get(clip_name, clip_name)}",
            fill=(248, 250, 252),
            font=font,
        )
        return rgb_frame

    # Choreography tailored to unit archetype
    seq: list[tuple[str, int, float, float, float, float, float, Image.Image | None, int, float, str, float, int]] = []
    if "idle" in clips:
        n = clips["idle"]["frameCount"]
        reps = max(4, n)
        for r in range(reps):
            hl = math.sin(r * 1.3) * hover_bob_px if anchor_mode == "hover" else 0.0
            seq.append(("idle", r % n, home_x, 166, hl, 0.0, 0.0, None, -1, 1.0, "target", 0.0, 200 if n <= 2 else 110))
    if "move" in clips:
        n = clips["move"]["frameCount"]
        for i in range(n * 2):
            prog = (i + 1) / (n * 2)
            cur_x = home_x + prog * (engage_x - home_x)
            hl = math.sin(i * 1.1) * hover_bob_px if anchor_mode == "hover" else 0.0
            tilt = 6.0 if anchor_mode == "hover" else 0.0
            seq.append(("move", i % n, cur_x, 166, hl, tilt, 0.0, None, -1, 1.0, "target", 0.0, 105))
    if "attack" in clips:
        n = clips["attack"]["frameCount"]
        for i in range(n):
            v_idx = i - 1 if i >= 1 else -1
            if archetype in ("ranged", "rapid_volley", "hover_drone", "turret"):
                recoil = -3.0 if i == 1 else 0.0
                seq.append(
                    (
                        "attack",
                        i,
                        engage_x + recoil,
                        166,
                        0.0,
                        0.0,
                        4.0 if i == n - 1 else 0.0,
                        vfx_bullet,
                        v_idx,
                        0.9,
                        "projectile",
                        0.15 + 0.35 * max(0, v_idx),
                        105,
                    )
                )
            elif archetype in ("mage", "healer"):
                seq.append(
                    (
                        "attack",
                        i,
                        engage_x,
                        166,
                        0.0,
                        0.0,
                        4.0 if i == n - 1 else 0.0,
                        vfx_arcane_proj,
                        v_idx,
                        0.95,
                        "projectile",
                        0.12 + 0.35 * max(0, v_idx),
                        115,
                    )
                )
            else:
                lunge = 8.0 if i in (1, 2) else (4.0 if i == 3 else 0.0)
                shake = 5.0 if i in (1, 2) else 0.0
                hl_atk = (hover_bob_px * 0.6) if anchor_mode == "hover" else 0.0
                seq.append(
                    ("attack", i, engage_x + lunge, 166, hl_atk, 0.0, shake, vfx_atk, v_idx, 1.0, "target", 0.0, 105)
                )
        seq.append(("idle", 0, engage_x, 166, 0.0, 0.0, 0.0, None, -1, 1.0, "target", 0.0, 170))
    if "cast" in clips:
        n = clips["cast"]["frameCount"]
        for i in range(n):
            v_idx = min(3, i) if i >= 1 else -1
            if archetype == "shield":
                seq.append(("cast", i, engage_x, 166, 0.0, 0.0, 0.0, vfx_shield, v_idx, 1.15, "self", 0.0, 130))
            elif archetype == "mage":
                if i <= 1:
                    seq.append(
                        (
                            "cast",
                            i,
                            engage_x,
                            166,
                            -2.5 if i == 1 else 0.0,
                            0.0,
                            0.0,
                            vfx_arcane_proj,
                            i,
                            1.0,
                            "projectile",
                            0.15 if i == 0 else 0.6,
                            135,
                        )
                    )
                else:
                    seq.append(
                        (
                            "cast",
                            i,
                            engage_x,
                            166,
                            -2.0,
                            0.0,
                            6.0 if i == 2 else 2.0,
                            vfx_arcane_boom,
                            min(3, i),
                            1.35,
                            "target",
                            0.0,
                            130,
                        )
                    )
            elif archetype == "healer":
                seq.append(
                    (
                        "cast",
                        i,
                        engage_x,
                        166,
                        2.5 if i in (1, 2) else 0.0,
                        0.0,
                        0.0,
                        vfx_barrier or vfx_heal or vfx_shield,
                        v_idx,
                        1.2,
                        "self",
                        0.0,
                        130,
                    )
                )
            elif archetype in ("rapid_volley", "hover_drone", "ranged", "turret"):
                recoil = (-4.5 if i in (1, 2) else -2.0) if cast_motion == "recoil" else 0.0
                seq.append(
                    (
                        "cast",
                        i,
                        engage_x + recoil,
                        166,
                        0.0,
                        0.0,
                        5.0 if i >= 1 else 0.0,
                        vfx_snipe or vfx_bullet,
                        v_idx,
                        1.05,
                        "projectile",
                        0.18 + 0.34 * max(0, i - 1),
                        115,
                    )
                )
            elif archetype == "assassin":
                lunge = -4.0 if i == 0 else (20.0 if i in (1, 2) else 8.0)
                shake = 7.0 if i in (1, 2) else 0.0
                hl_cast = (hover_bob_px * 0.7) if anchor_mode == "hover" else 0.0
                seq.append(
                    (
                        "cast",
                        i,
                        engage_x + lunge,
                        166,
                        hl_cast,
                        0.0,
                        shake,
                        vfx_shadow or vfx_red,
                        v_idx,
                        1.25,
                        "target",
                        0.0,
                        115,
                    )
                )
            else:
                lunge = -4.0 if i == 0 else (18.0 if i in (1, 2) else 6.0)
                shake = 8.0 if i in (1, 2) else 0.0
                seq.append(
                    ("cast", i, engage_x + lunge, 166, 0.0, 0.0, shake, vfx_red, v_idx, 1.35, "target", 0.0, 120)
                )
    if "hit" in clips:
        n = clips["hit"]["frameCount"]
        for i in range(n):
            knock_x = 0.0 if anchor_mode == "turret" else (-5.0 if i == 0 else -2.0)
            seq.append(("hit", i, engage_x + knock_x, 166, 0.0, 0.0, 0.0, None, -1, 1.0, "target", 0.0, 150))
    if "idle" in clips:
        for i in range(clips["idle"]["frameCount"]):
            hl = math.sin(i * 1.3) * hover_bob_px if anchor_mode == "hover" else 0.0
            seq.append(("idle", i, engage_x, 166, hl, 0.0, 0.0, None, -1, 1.0, "target", 0.0, 210))

    for cname, li, hx, hy, hl, tilt, esx, vstrip, vidx, vscale, vmode, pprog, dur in seq:
        gif_frames.append(_render_demo_step(cname, li, hx, hy, hl, tilt, esx, vstrip, vidx, vscale, vmode, pprog))
        gif_durations.append(dur)

    gif_path = out_dir / f"{unit_id}_anim_preview.gif"
    if gif_frames:
        gif_frames[0].save(
            gif_path,
            format="GIF",
            save_all=True,
            append_images=gif_frames[1:],
            duration=gif_durations,
            loop=0,
            disposal=2,
        )
    return sheet_path, gif_path


def place_native_1to1(
    native_sp: Image.Image,
    canvas_size: int = 108,
    target_height: int = 82,
    align_bottom: bool = True,
    bottom_anchor: float = 0.90,
    max_colors: int = 36,
) -> Image.Image:
    """Place native extracted pixel art on fixed canvas with zero mixel shrinkage and torso-X / foot-Y anchoring."""
    nw, nh = native_sp.size
    if nw <= 1 and nh <= 1:
        return Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))

    if align_bottom:
        if abs(nh - target_height) <= target_height * 0.14 and nw <= canvas_size - 2 and nh <= canvas_size - 2:
            sp = native_sp
        else:
            scale = min(target_height / nh, (canvas_size - 4) / nw)
            sp = native_sp.resize(
                (max(1, int(round(nw * scale))), max(1, int(round(nh * scale)))),
                Image.Resampling.NEAREST,
            )
    else:
        max_dim = max(1, int(round(target_height)))
        if max(nw, nh) >= max_dim * 0.72 and nw <= canvas_size - 2 and nh <= canvas_size - 2:
            sp = native_sp
        else:
            scale = min(max_dim / nw, max_dim / nh)
            sp = native_sp.resize(
                (max(1, int(round(nw * scale))), max(1, int(round(nh * scale)))),
                Image.Resampling.NEAREST,
            )

    alpha = np.array(sp.split()[3], dtype=np.uint8)
    arr = np.array(
        sp.quantize(colors=max(max_colors, 48), method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE).convert(
            "RGBA"
        ),
        dtype=np.uint8,
    )
    arr[:, :, 3] = np.where(alpha >= 128, 255, 0).astype(np.uint8)
    arr[arr[:, :, 3] == 0] = 0
    sp_clean = Image.fromarray(arr, mode="RGBA")

    canvas = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    fg = arr[:, :, 3] > 127
    if align_bottom:
        _ly, xs_legs = np.where(fg[int(fg.shape[0] * 0.52) :, :])
        cx_mass = int(round(xs_legs.mean())) if len(xs_legs) else sp_clean.width // 2
        px = max(1, min(canvas_size - sp_clean.width - 1, canvas_size // 2 - cx_mass))
        py = max(1, min(canvas_size - sp_clean.height - 1, int(round(canvas_size * bottom_anchor)) - sp_clean.height))
    else:
        px = (canvas_size - sp_clean.width) // 2
        py = (canvas_size - sp_clean.height) // 2
    canvas.paste(sp_clean, (px, py), sp_clean)
    return canvas


def _extract_tile(arr: np.ndarray, size: int) -> Image.Image:
    """Extract a full-bleed opaque square floor tile with zero chroma edge halo."""
    alpha = arr[:, :, 3]
    ys, xs = np.where(alpha > 127)
    if len(xs) == 0 or len(ys) == 0:
        return Image.new("RGBA", (size, size), (15, 23, 42, 255))
    # Trim 2px inward from outer mask edge at high-res (1024px sheet -> ~4px per 1px final) to eliminate edge halo
    y0 = min(arr.shape[0] - 2, int(ys.min()) + 2)
    y1 = max(y0 + 1, int(ys.max()) - 1)
    x0 = min(arr.shape[1] - 2, int(xs.min()) + 2)
    x1 = max(x0 + 1, int(xs.max()) - 1)
    # Force square crop centered on tile box
    w_box = x1 - x0
    h_box = y1 - y0
    side = min(w_box, h_box)
    cx = (x0 + x1) // 2
    cy = (y0 + y1) // 2
    sx0 = cx - side // 2
    sy0 = cy - side // 2
    crop = Image.fromarray(arr[sy0 : sy0 + side, sx0 : sx0 + side, :3], mode="RGB")
    return crop.resize((size, size), Image.Resampling.BOX).convert("RGBA")


def process_single(
    src: Path,
    dst: Path,
    category: str,
    asset_id: str,
    size: int | None = None,
    chroma: str = "auto",
    prompt_text: str = "",
    status: str = "pending_review",
) -> dict[str, Any]:
    img = Image.open(src)
    keyed, detected_mode = remove_chroma_background(img, chroma=chroma)
    if size is None:
        size = (
            108 if category == "unit" else (128 if category in ("pve", "npc") else (32 if category == "trait" else 64))
        )

    pitch_detected: float | None = None
    if category == "tile":
        out = _extract_tile(np.array(keyed, dtype=np.uint8), size=size)
        align_bottom = False
    elif category in ("unit", "pve", "npc"):
        align_bottom = True
        native, pitch_detected = grid_snap_extract(keyed)
        target_h = 82 if category == "unit" else 100
        colors = 36 if category == "unit" else 40
        out = place_native_1to1(
            native,
            canvas_size=size,
            target_height=target_h,
            align_bottom=True,
            bottom_anchor=0.90,
            max_colors=colors,
        )
    else:
        align_bottom = False
        native, pitch_detected = grid_snap_extract(keyed)
        out = place_native_1to1(
            native,
            canvas_size=size,
            target_height=int(round(size * 0.80)),
            align_bottom=False,
            max_colors=32,
        )

    dst.parent.mkdir(parents=True, exist_ok=True)
    out.save(dst, format="PNG", optimize=True)

    rel_path = dst.resolve().relative_to(ASSETS_DIR).as_posix()
    entry: dict[str, Any] = {
        "category": category,
        "id": asset_id,
        "path": rel_path,
        "width": size,
        "height": size,
        "frames": 1,
        "anchor": [0.5, 0.9] if align_bottom else [0.5, 0.5],
        "chromaMode": detected_mode,
        "status": status,
        "reviewedAt": date.today().isoformat(),
    }
    if pitch_detected is not None:
        entry["nativePitchPx"] = round(pitch_detected, 2)
    if prompt_text:
        entry["promptHash"] = hashlib.sha256(prompt_text.encode("utf-8")).hexdigest()[:8]
    return entry


def process_arena(
    src: Path,
    dst: Path,
    asset_id: str = "arena_base",
    width: int = 1920,
    height: int = 880,
    ortho_splice: bool = False,
    prompt_text: str = "",
    status: str = "pending_review",
) -> dict[str, Any]:
    img = Image.open(src).convert("RGB")
    if ortho_splice:
        # Remove two vertically uniform rail/floor bands from raw 1344x756 orthographic deck
        # so the inner recessed floor bay matches 12:5 exact square grid ratio (768x320 in 960x440)
        arr = np.array(img, dtype=np.uint8)
        if arr.shape[0] == 756 and arr.shape[1] == 1344:
            # Remove 52px upper (185..237) and 52px lower (521..573) -> 1344x652
            spliced = np.concatenate([arr[:185], arr[237:521], arr[573:]], axis=0)
            # Crop cleanly around outer railings: x=[46..1298] (1252px), y=[39..613] (574px)
            # Leaves starry space outside all 4 walls and maps inner bay to [96, 58, 768, 320] in 960x440
            cropped = spliced[39:613, 46:1298]
            img = Image.fromarray(cropped, mode="RGB")

    sw, sh = img.size
    target_ratio = width / height
    src_ratio = sw / sh
    if abs(src_ratio - target_ratio) > 0.01:
        if src_ratio > target_ratio:
            new_w = int(round(sh * target_ratio))
            left = (sw - new_w) // 2
            img = img.crop((left, 0, left + new_w, sh))
        else:
            new_h = int(round(sw / target_ratio))
            top = (sh - new_h) // 2
            img = img.crop((0, top, sw, top + new_h))

    out = img.resize((width, height), Image.Resampling.LANCZOS)
    dst.parent.mkdir(parents=True, exist_ok=True)
    for q in (84, 78, 72, 66):
        out.save(dst, format="WEBP", quality=q, method=6)
        if dst.stat().st_size <= 340 * 1024:
            break

    rel_path = dst.resolve().relative_to(ASSETS_DIR).as_posix()
    entry: dict[str, Any] = {
        "category": "arena",
        "id": asset_id,
        "path": rel_path,
        "width": width,
        "height": height,
        "frames": 1,
        "projection": "orthographic",
        "logicalSize": [960, 440],
        "gridRect": [96, 58, 768, 320],
        "gridCols": 12,
        "gridRows": 5,
        "tileSize": 64,
        "status": status,
        "reviewedAt": date.today().isoformat(),
    }
    if prompt_text:
        entry["promptHash"] = hashlib.sha256(prompt_text.encode("utf-8")).hexdigest()[:8]
    return entry


def process_vfx(
    src: Path,
    dst: Path,
    asset_id: str,
    frames: int = 4,
    frame_size: int = 64,
    fps: int = 14,
    prompt_text: str = "",
    status: str = "pending_review",
) -> dict[str, Any]:
    """Process a 4-frame horizontal VFX strip on pitch-black background into 256x64 RGB PNG."""
    img = Image.open(src).convert("RGB")
    arr = np.array(img, dtype=np.float32)

    # Clean black floor for additive blending ('lighter'): suppress dark compression noise
    max_ch = arr.max(axis=2)
    # Smooth black-point lift removal: < 14 -> 0, 14..32 -> ramp
    scale_mask = np.clip((max_ch - 14.0) / 18.0, 0.0, 1.0)
    cleaned = (arr * scale_mask[:, :, None]).clip(0, 255).astype(np.uint8)

    h, w, _ = cleaned.shape
    # Crop vertical letterbox if image is 16:9 or 1:1 containing a horizontal 4:1 strip
    nonblack_y = np.where(cleaned.max(axis=2).max(axis=1) > 10)[0]
    if len(nonblack_y) > 0:
        # Keep a band centered on the vertical content with height ~= w / frames (at least content height * 1.15)
        y_min, y_max = int(nonblack_y.min()), int(nonblack_y.max()) + 1
        content_h = y_max - y_min
        desired_h = max(int(round(w / frames)), int(round(content_h * 1.18)))
        desired_h = min(h, desired_h)
        cy = (y_min + y_max) // 2
        top = max(0, min(h - desired_h, cy - desired_h // 2))
        cleaned = cleaned[top : top + desired_h, :, :]
        h, w, _ = cleaned.shape

    # Split into `frames` equal horizontal slices and normalize each frame into frame_size x frame_size
    strip = Image.new("RGB", (frame_size * frames, frame_size), (0, 0, 0))
    slice_w = w / frames
    for i in range(frames):
        x0 = int(round(i * slice_w))
        x1 = int(round((i + 1) * slice_w))
        cell = cleaned[:, x0:x1, :]
        # Slightly fade 2px border of each cell to prevent seam bleed between frames
        if cell.shape[1] > 6 and cell.shape[0] > 6:
            cell = cell.copy()
            cell[:, :2, :] = 0
            cell[:, -2:, :] = 0
            cell[:2, :, :] = 0
            cell[-2:, :, :] = 0
        cell_img = Image.fromarray(cell, mode="RGB")
        # Fit cell into frame_size x frame_size preserving aspect ratio
        cw, ch = cell_img.size
        s = min((frame_size - 2) / max(1, cw), (frame_size - 2) / max(1, ch))
        nw = max(1, int(round(cw * s)))
        nh = max(1, int(round(ch * s)))
        resized = cell_img.resize((nw, nh), Image.Resampling.BOX)
        # Re-clamp dark border noise after resize
        r_arr = np.array(resized, dtype=np.uint8)
        r_arr[r_arr.max(axis=2) < 8] = 0
        r_img = Image.fromarray(r_arr, mode="RGB")
        px = i * frame_size + (frame_size - nw) // 2
        py = (frame_size - nh) // 2
        strip.paste(r_img, (px, py))

    # Ensure strict 1px pitch-black outer border
    s_arr = np.array(strip, dtype=np.uint8)
    s_arr[0, :, :] = 0
    s_arr[-1, :, :] = 0
    s_arr[:, 0, :] = 0
    s_arr[:, -1, :] = 0
    strip = Image.fromarray(s_arr, mode="RGB")

    dst.parent.mkdir(parents=True, exist_ok=True)
    strip.save(dst, format="PNG", optimize=True)

    rel_path = dst.resolve().relative_to(ASSETS_DIR).as_posix()
    entry: dict[str, Any] = {
        "category": "vfx",
        "id": asset_id,
        "path": rel_path,
        "width": frame_size * frames,
        "height": frame_size,
        "frames": frames,
        "fps": fps,
        "blendMode": "lighter",
        "status": status,
        "reviewedAt": date.today().isoformat(),
    }
    if prompt_text:
        entry["promptHash"] = hashlib.sha256(prompt_text.encode("utf-8")).hexdigest()[:8]
    return entry


def process_grid(
    src: Path,
    dst_dir: Path,
    category: str,
    ids: list[str],
    rows: int,
    cols: int,
    size: int,
    chroma: str = "auto",
    status: str = "pending_review",
) -> list[tuple[str, dict[str, Any]]]:
    """Split a rows x cols icon/tile sheet via cell-aware connected-component clustering and pitch-snapped extraction."""
    img = Image.open(src)
    keyed, detected_mode = remove_chroma_background(img, chroma=chroma)
    arr = np.array(keyed, dtype=np.uint8)
    h, w, _ = arr.shape
    cell_h, cell_w = h / rows, w / cols

    results: list[tuple[str, dict[str, Any]]] = []
    if category != "tile":
        # Cluster connected components by nearest grid cell center so floating sparkles stay with their icon
        fg = arr[:, :, 3] > 127
        visited = np.zeros((h, w), dtype=bool)
        cell_masks: list[np.ndarray] = [np.zeros((h, w), dtype=bool) for _ in range(rows * cols)]
        for y in range(h):
            for x in range(w):
                if fg[y, x] and not visited[y, x]:
                    q = deque([(y, x)])
                    visited[y, x] = True
                    pts: list[tuple[int, int]] = []
                    sum_x, sum_y = 0, 0
                    while q:
                        cy, cx = q.popleft()
                        pts.append((cy, cx))
                        sum_x += cx
                        sum_y += cy
                        for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                            if 0 <= ny < h and 0 <= nx < w and fg[ny, nx] and not visited[ny, nx]:
                                visited[ny, nx] = True
                                q.append((ny, nx))
                    if len(pts) < 12:
                        continue
                    mx = sum_x / len(pts)
                    my = sum_y / len(pts)
                    r = min(rows - 1, max(0, int(my / cell_h)))
                    c = min(cols - 1, max(0, int(mx / cell_w)))
                    mask = cell_masks[r * cols + c]
                    for cy, cx in pts:
                        mask[cy, cx] = True

    for idx, asset_id in enumerate(ids):
        if idx >= rows * cols:
            break
        r = idx // cols
        c = idx % cols
        if category == "tile":
            y0 = max(0, int(round(r * cell_h)))
            y1 = min(h, int(round((r + 1) * cell_h)))
            x0 = max(0, int(round(c * cell_w)))
            x1 = min(w, int(round((c + 1) * cell_w)))
            out = _extract_tile(arr[y0:y1, x0:x1], size=size)
        else:
            mask = cell_masks[idx]
            ys, xs = np.where(mask)
            if len(xs) == 0 or len(ys) == 0:
                out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
            else:
                y0, y1 = int(ys.min()), int(ys.max()) + 1
                x0, x1 = int(xs.min()), int(xs.max()) + 1
                cell_rgba = arr[y0:y1, x0:x1].copy()
                cell_rgba[~mask[y0:y1, x0:x1], 3] = 0
                cell_rgba[~mask[y0:y1, x0:x1], :3] = 0
                cell_img = Image.fromarray(cell_rgba, mode="RGBA")
                native, _pitch = grid_snap_extract(cell_img)
                if native.width >= 10 and native.height >= 10:
                    target_h = int(round(size * (0.82 if category == "trait" else 0.80)))
                    out = place_native_1to1(
                        native,
                        canvas_size=size,
                        target_height=target_h,
                        align_bottom=False,
                        max_colors=28 if category == "trait" else 32,
                    )
                else:
                    out = normalize_sprite(cell_img, target_size=size, align_bottom=False, fill_ratio=0.78)
        dst = dst_dir / f"{asset_id}.png"
        dst.parent.mkdir(parents=True, exist_ok=True)
        out.save(dst, format="PNG", optimize=True)
        rel_path = dst.resolve().relative_to(ASSETS_DIR).as_posix()
        entry = {
            "category": category,
            "id": asset_id,
            "path": rel_path,
            "width": size,
            "height": size,
            "frames": 1,
            "anchor": [0.5, 0.5],
            "chromaMode": detected_mode,
            "status": status,
            "reviewedAt": date.today().isoformat(),
        }
        results.append((f"{category}:{asset_id}", entry))
    return results


def pack_atlas(category: str, output_prefix: Path) -> None:
    """Pack all approved/pending PNGs of a given category into a single Sprite Atlas + JSON map."""
    manifest = load_manifest()
    items = [
        (k, v)
        for k, v in manifest.get("assets", {}).items()
        if v.get("category") == category and (ASSETS_DIR / v["path"]).exists()
    ]
    if not items:
        print(f"No assets found for category={category}")
        return
    cols = math.ceil(math.sqrt(len(items)))
    rows = math.ceil(len(items) / cols)
    max_w = max(v["width"] for _, v in items)
    max_h = max(v["height"] for _, v in items)
    atlas = Image.new("RGBA", (cols * max_w, rows * max_h), (0, 0, 0, 0))
    frames_map: dict[str, dict[str, int]] = {}
    for i, (_k, v) in enumerate(items):
        im = Image.open(ASSETS_DIR / v["path"]).convert("RGBA")
        x = (i % cols) * max_w
        y = (i // cols) * max_h
        atlas.paste(im, (x, y))
        frames_map[v["id"]] = {"x": x, "y": y, "w": v["width"], "h": v["height"]}
    output_prefix.parent.mkdir(parents=True, exist_ok=True)
    atlas.save(output_prefix.with_suffix(".png"), format="PNG", optimize=True)
    output_prefix.with_suffix(".json").write_text(
        json.dumps({"category": category, "frames": frames_map}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Packed {len(items)} assets -> {output_prefix.with_suffix('.png')}")


def _make_checkerboard(w: int, h: int, tile: int = 8) -> Image.Image:
    y, x = np.indices((h, w))
    pat = ((x // tile) + (y // tile)) % 2
    c1 = np.array([42, 49, 66], dtype=np.uint8)
    c2 = np.array([58, 67, 88], dtype=np.uint8)
    arr = np.where(pat[:, :, None] == 0, c1, c2)
    return Image.fromarray(arr, mode="RGB")


def _additive_paste(base: Image.Image, vfx_frame: Image.Image, xy: tuple[int, int]) -> None:
    """Simulate Canvas globalCompositeOperation='lighter' (additive blend)."""
    bw, bh = base.size
    vw, vh = vfx_frame.size
    x0, y0 = xy
    x1, y1 = min(bw, x0 + vw), min(bh, y0 + vh)
    sx0, sy0 = max(0, -x0), max(0, -y0)
    dx0, dy0 = max(0, x0), max(0, y0)
    if dx0 >= x1 or dy0 >= y1:
        return
    b_arr = np.array(base, dtype=np.int16)
    v_arr = np.array(vfx_frame.convert("RGB"), dtype=np.int16)
    h_c, w_c = y1 - dy0, x1 - dx0
    b_arr[dy0:y1, dx0:x1] = np.clip(b_arr[dy0:y1, dx0:x1] + v_arr[sy0 : sy0 + h_c, sx0 : sx0 + w_c], 0, 255)
    base.paste(Image.fromarray(b_arr.astype(np.uint8), mode="RGB"))


def _compute_homography(src_pts: list[tuple[float, float]], dst_pts: list[tuple[float, float]]) -> np.ndarray:
    """Solve 3x3 2D perspective homography mapping src_pts -> dst_pts."""
    A = []
    b = []
    for (x, y), (u, v) in zip(src_pts, dst_pts):
        A.append([x, y, 1.0, 0.0, 0.0, 0.0, -u * x, -u * y])
        b.append(u)
        A.append([0.0, 0.0, 0.0, x, y, 1.0, -v * x, -v * y])
        b.append(v)
    h = np.linalg.solve(np.array(A, dtype=np.float64), np.array(b, dtype=np.float64))
    return np.array([[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1.0]], dtype=np.float64)


def _project_pt(H: np.ndarray, x: float, y: float) -> tuple[float, float]:
    vec = H @ np.array([x, y, 1.0], dtype=np.float64)
    return float(vec[0] / vec[2]), float(vec[1] / vec[2])


def _draw_perspective_tile(
    draw: ImageDraw.ImageDraw,
    H: np.ndarray,
    col: int,
    row: int,
    border_col: tuple[int, int, int, int],
    glow_col: tuple[int, int, int, int],
    fill_col: tuple[int, int, int, int],
) -> None:
    """Draw a single beveled sci-fi glowing tile mapped through homography H."""
    pad = 0.06
    outer = [
        _project_pt(H, col + pad, row + pad),
        _project_pt(H, col + 1 - pad, row + pad),
        _project_pt(H, col + 1 - pad, row + 1 - pad),
        _project_pt(H, col + pad, row + 1 - pad),
    ]
    pad2 = 0.13
    inner = [
        _project_pt(H, col + pad2, row + pad2),
        _project_pt(H, col + 1 - pad2, row + pad2),
        _project_pt(H, col + 1 - pad2, row + 1 - pad2),
        _project_pt(H, col + pad2, row + 1 - pad2),
    ]
    draw.polygon(outer, fill=fill_col)
    draw.line(outer + [outer[0]], fill=glow_col, width=4, joint="curve")
    draw.line(outer + [outer[0]], fill=border_col, width=2, joint="curve")
    draw.line(inner + [inner[0]], fill=(border_col[0], border_col[1], border_col[2], 70), width=1)


def _render_contact_sheet_page(
    sprites: list[dict[str, Any]],
    vfx_list: list[dict[str, Any]],
    title: str,
    out_path: Path,
) -> Path:
    sheet_w = 1280
    row_h_sprite = 300
    row_h_vfx = 210
    header_h = 56
    sprite_rows = math.ceil(len(sprites) / 3) if sprites else 0
    sheet_h = header_h + sprite_rows * row_h_sprite + len(vfx_list) * row_h_vfx + 40
    sheet = Image.new("RGB", (sheet_w, max(400, sheet_h)), (11, 15, 25))
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()

    draw.text((20, 18), title, fill=(148, 163, 184), font=font)

    for idx, meta in enumerate(sprites):
        col = idx % 3
        row = idx // 3
        bx = 20 + col * 415
        by = header_h + row * row_h_sprite
        p = ASSETS_DIR / meta["path"]
        im = Image.open(p).convert("RGBA")
        size_kb = p.stat().st_size / 1024

        draw.rectangle([bx, by, bx + 400, by + 286], fill=(18, 24, 38), outline=(51, 65, 85), width=1)
        draw.text(
            (bx + 10, by + 8),
            f"{meta['category']}:{meta['id']} ({im.width}x{im.height}, {size_kb:.1f}KB)",
            fill=(226, 232, 240),
            font=font,
        )

        max_cb = 192
        zoom = 1 if im.width >= 100 else (2 if im.width >= 56 else 4)
        zw, zh = im.width * zoom, im.height * zoom
        cb = _make_checkerboard(max_cb, max_cb, tile=8)
        z_im = im.resize((zw, zh), Image.Resampling.NEAREST)
        if zw <= max_cb and zh <= max_cb:
            cb.paste(z_im, ((max_cb - zw) // 2, (max_cb - zh) // 2), z_im)
        else:
            cx0 = max(0, (zw - max_cb) // 2)
            cy0 = max(0, zh - max_cb)
            crop_z = z_im.crop((cx0, cy0, cx0 + max_cb, cy0 + max_cb))
            cb.paste(crop_z, (0, 0), crop_z)
        sheet.paste(cb, (bx + 12, by + 32))
        draw.rectangle([bx + 12, by + 32, bx + 12 + max_cb, by + 32 + max_cb], outline=(71, 85, 105), width=1)

        dark_bg = Image.new("RGB", (174, 192), (15, 23, 42))
        if im.width <= 64:
            z2 = im.resize((im.width * 2, im.height * 2), Image.Resampling.NEAREST)
            dark_bg.paste(z2, ((174 - z2.width) // 2, 6), z2)
            dark_bg.paste(im, (14, 192 - im.height - 6), im)
            mir = im.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
            dark_bg.paste(mir, (174 - im.width - 14, 192 - im.height - 6), mir)
        else:
            cx_crop = max(0, (im.width - 96) // 2)
            cy_crop = max(0, im.height - 96)
            top_crop = im.crop(
                (cx_crop, max(0, cy_crop - 8), min(im.width, cx_crop + 96), min(im.height, cy_crop + 88))
            )
            dark_bg.paste(top_crop, (4, 4), top_crop)
            s84 = im.resize((84, 84), Image.Resampling.NEAREST)
            dark_bg.paste(s84, (4, 104), s84)
            mir84 = im.transpose(Image.Transpose.FLIP_LEFT_RIGHT).resize((84, 84), Image.Resampling.NEAREST)
            dark_bg.paste(mir84, (88, 104), mir84)
        sheet.paste(dark_bg, (bx + 214, by + 32))
        draw.text((bx + 218, by + 230), "Dark Slate | 1x R / L(Mir)", fill=(148, 163, 184), font=font)

    vfx_base_y = header_h + sprite_rows * row_h_sprite + 10
    for idx, meta in enumerate(vfx_list):
        by = vfx_base_y + idx * row_h_vfx
        p = ASSETS_DIR / meta["path"]
        im = Image.open(p).convert("RGB")
        size_kb = p.stat().st_size / 1024
        draw.rectangle([20, by, sheet_w - 20, by + 196], fill=(18, 24, 38), outline=(51, 65, 85), width=1)
        draw.text(
            (32, by + 8),
            f"vfx:{meta['id']} ({im.width}x{im.height}, {meta.get('frames', 4)} frames, {size_kb:.1f}KB, blend=lighter)",
            fill=(248, 113, 113),
            font=font,
        )
        z2 = im.resize((im.width * 2, im.height * 2), Image.Resampling.NEAREST)
        sheet.paste(z2, (32, by + 34))
        fw2 = (im.width // meta.get("frames", 4)) * 2
        for f in range(meta.get("frames", 4)):
            fx = 32 + f * fw2
            draw.rectangle([fx, by + 34, fx + fw2, by + 34 + z2.height], outline=(100, 116, 139), width=1)
            draw.text((fx + 4, by + 34 + z2.height + 4), f"F{f + 1}", fill=(148, 163, 184), font=font)
        add_box = Image.new("RGB", (128, 128), (22, 32, 52))
        ad = ImageDraw.Draw(add_box)
        ad.rectangle([4, 4, 123, 123], outline=(56, 189, 248), width=2)
        peak_frame = im.crop((im.width // 2, 0, (im.width * 3) // 4, im.height)).resize(
            (128, 128), Image.Resampling.NEAREST
        )
        _additive_paste(add_box, peak_frame, (0, 0))
        sheet.paste(add_box, (620, by + 34))
        draw.text((620, by + 168), "F3 Additive ('lighter')", fill=(148, 163, 184), font=font)

    sheet.save(out_path, format="PNG")
    return out_path


def build_review_sheets(out_dir: Path = REVIEW_DIR) -> tuple[Path, Path]:
    """Generate paginated QA contact sheets + L3 orthographic Arena composite mockup."""
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest = load_manifest()
    assets = manifest.get("assets", {})

    units = [v for v in assets.values() if v.get("category") in ("unit", "pve")]
    tiles_and_icons = [v for v in assets.values() if v.get("category") in ("tile", "equipment", "item", "trait")]
    vfx_list = [v for v in assets.values() if v.get("category") == "vfx"]

    # Page 1 (canonical sample_review_sheet.png): Units & PVE Bosses (up to 15), or paginated if more
    unit_pages = [units[i : i + 12] for i in range(0, max(1, len(units)), 12)]
    sheet_path = _render_contact_sheet_page(
        unit_pages[0],
        [],
        "ZHANGE AUTOCHESS QA - UNITS & BOSSES P1 (Nearest-Neighbor)",
        out_dir / "sample_review_sheet.png",
    )
    for page_idx, chunk in enumerate(unit_pages[1:], start=2):
        _render_contact_sheet_page(
            chunk,
            [],
            f"ZHANGE AUTOCHESS QA - UNITS & BOSSES P{page_idx}",
            out_dir / f"sample_review_units_p{page_idx}.png",
        )

    icon_pages = [tiles_and_icons[i : i + 15] for i in range(0, len(tiles_and_icons), 15)]
    for page_idx, chunk in enumerate(icon_pages, start=1):
        _render_contact_sheet_page(
            chunk,
            [],
            f"ZHANGE AUTOCHESS QA - TILES & ICONS P{page_idx}",
            out_dir / f"sample_review_icons_p{page_idx}.png",
        )

    vfx_pages = [vfx_list[i : i + 6] for i in range(0, len(vfx_list), 6)]
    for page_idx, chunk in enumerate(vfx_pages, start=1):
        _render_contact_sheet_page(
            [],
            chunk,
            f"ZHANGE AUTOCHESS QA - VFX STRIPS P{page_idx}",
            out_dir / f"sample_review_vfx_p{page_idx}.png",
        )

    # --- Sheet 2: L3 Flat Orthographic Tileable Arena Composite (960x440, 12x5 64x64 pixel tiles) ---
    arena_meta = assets.get("arena:arena_base")
    if arena_meta and (ASSETS_DIR / arena_meta["path"]).exists():
        arena_bg = (
            Image.open(ASSETS_DIR / arena_meta["path"]).convert("RGB").resize((960, 440), Image.Resampling.LANCZOS)
        )
    else:
        arena_bg = Image.new("RGB", (960, 440), (15, 23, 42))

    gx0, gy0, _gw, _gh = arena_meta.get("gridRect", [96, 58, 768, 320]) if arena_meta else [96, 58, 768, 320]
    tile_sz = int(arena_meta.get("tileSize", 64)) if arena_meta else 64
    comp = arena_bg.copy()

    tile_imgs: dict[str, Image.Image] = {}
    for tkey in ("tile_ally", "tile_neutral", "tile_enemy"):
        tmeta = assets.get(f"tile:{tkey}")
        if tmeta and (ASSETS_DIR / tmeta["path"]).exists():
            tile_imgs[tkey] = (
                Image.open(ASSETS_DIR / tmeta["path"])
                .convert("RGBA")
                .resize((tile_sz, tile_sz), Image.Resampling.NEAREST)
            )

    if len(tile_imgs) == 3:
        for r in range(5):
            for c in range(12):
                tkey = "tile_ally" if c < 5 else ("tile_neutral" if c < 7 else "tile_enemy")
                tim = tile_imgs[tkey]
                comp.paste(tim, (gx0 + c * tile_sz, gy0 + r * tile_sz), tim)
    else:
        ov = Image.new("RGBA", (960, 440), (0, 0, 0, 0))
        od = ImageDraw.Draw(ov)
        for r in range(5):
            for c in range(12):
                x0 = gx0 + c * tile_sz
                y0 = gy0 + r * tile_sz
                col_rgba = (56, 189, 248, 200) if c < 5 else ((250, 204, 21, 190) if c < 7 else (248, 113, 113, 200))
                od.rectangle([x0 + 2, y0 + 2, x0 + tile_sz - 3, y0 + tile_sz - 3], outline=col_rgba, width=2)
        comp = Image.alpha_composite(comp.convert("RGBA"), ov).convert("RGB")

    # Place multi-faction lineup + summon + PVE Boss across back/mid/front rows to verify scale & silhouette
    candidate_placements = [
        ("unit:rhodes_caster", 0, 1, True, 0.96),
        ("unit:market_analyst", 1, 3, True, 1.00),
        ("unit:mecha_turret", 2, 0, True, 0.88),
        ("unit:gongan_rookie", 3, 2, True, 0.92),
        ("unit:uesugi_blademaster", 4, 4, True, 0.76),
        ("unit:agent_scout", 1, 0, True, 0.90),
        ("unit:wol_paladin", 4, 1, True, 0.84),
        ("unit:tarkov_pmc", 7, 1, False, 0.72),
        ("unit:mihoyo_traveler", 8, 3, False, 0.80),
        ("unit:unit_placeholder_unknown", 9, 4, False, 0.85),
        ("pve:pve_r20_boss", 10, 2, False, 0.64),
    ]
    candidate_placements.sort(key=lambda item: item[2])
    for key, col, row, is_ally, hp_ratio in candidate_placements:
        meta = assets.get(key)
        if not meta or not (ASSETS_DIR / meta["path"]).exists():
            continue
        sp = Image.open(ASSETS_DIR / meta["path"]).convert("RGBA")
        if not is_ally:
            sp = sp.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        cx = gx0 + col * tile_sz + tile_sz // 2
        cy = gy0 + row * tile_sz + int(round(tile_sz * 0.78))

        ring_ov = Image.new("RGBA", (960, 440), (0, 0, 0, 0))
        rd = ImageDraw.Draw(ring_ov)
        rad_x = 28 if meta.get("category") == "pve" else 24
        rad_y = 10 if meta.get("category") == "pve" else 8
        rd.ellipse([cx - rad_x, cy - rad_y, cx + rad_x, cy + rad_y], fill=(0, 0, 0, 128))
        ring_col = (56, 189, 248, 225) if is_ally else (244, 63, 94, 225)
        rd.ellipse([cx - rad_x - 1, cy - rad_y - 1, cx + rad_x + 1, cy + rad_y + 1], outline=ring_col, width=2)
        comp = Image.alpha_composite(comp.convert("RGBA"), ring_ov).convert("RGB")

        px = cx - sp.width // 2
        py = cy - int(round(sp.height * 0.90))
        comp.paste(sp, (px, py), sp)

        cd = ImageDraw.Draw(comp)
        bw = 46 if meta.get("category") == "pve" else 40
        bx0 = cx - bw // 2
        by0 = py - 8
        cd.rectangle([bx0, by0, bx0 + bw, by0 + 6], fill=(15, 23, 42), outline=(9, 13, 22))
        hp_w = max(2, int(round((bw - 2) * hp_ratio)))
        hp_col = (74, 222, 128) if is_ally else (248, 113, 113)
        cd.rectangle([bx0 + 1, by0 + 1, bx0 + 1 + hp_w, by0 + 5], fill=hp_col)

    vfx_meta = assets.get("vfx:vfx_slash_red")
    if vfx_meta and (ASSETS_DIR / vfx_meta["path"]).exists():
        vim = Image.open(ASSETS_DIR / vfx_meta["path"]).convert("RGB")
        vx = gx0 + 6 * tile_sz
        vy = gy0 + 2 * tile_sz + tile_sz // 2
        f3 = vim.crop((128, 0, 192, 64)).resize((88, 88), Image.Resampling.NEAREST)
        _additive_paste(comp, f3, (vx - 44, vy - 44))

    cd = ImageDraw.Draw(comp)
    font = ImageFont.load_default()
    cd.text(
        (16, 10),
        "L3 ORTHOGRAPHIC COMPOSITE (960x440 | Multi-Faction Lineup + PVE Boss + Additive VFX)",
        fill=(226, 232, 240),
        font=font,
    )

    l3_path = out_dir / "sample_arena_l3.png"
    comp.save(l3_path, format="PNG")
    return sheet_path, l3_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Process Zhange Autochess pixel assets.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_single = sub.add_parser("single")
    p_single.add_argument("--src", required=True)
    p_single.add_argument("--dst", required=True)
    p_single.add_argument(
        "--category", required=True, choices=["unit", "pve", "npc", "tile", "equipment", "item", "trait"]
    )
    p_single.add_argument("--id", required=True)
    p_single.add_argument("--size", type=int, default=None)
    p_single.add_argument("--chroma", default="auto", choices=["auto", "green", "magenta"])
    p_single.add_argument("--prompt", default="")
    p_single.add_argument("--status", default="pending_review")

    p_arena = sub.add_parser("arena")
    p_arena.add_argument("--src", required=True)
    p_arena.add_argument("--dst", required=True)
    p_arena.add_argument("--id", default="arena_base")
    p_arena.add_argument("--width", type=int, default=1920)
    p_arena.add_argument("--height", type=int, default=880)
    p_arena.add_argument("--ortho-splice", action="store_true")
    p_arena.add_argument("--prompt", default="")
    p_arena.add_argument("--status", default="pending_review")

    p_vfx = sub.add_parser("vfx")
    p_vfx.add_argument("--src", required=True)
    p_vfx.add_argument("--dst", required=True)
    p_vfx.add_argument("--id", required=True)
    p_vfx.add_argument("--frames", type=int, default=4)
    p_vfx.add_argument("--frame-size", type=int, default=64)
    p_vfx.add_argument("--fps", type=int, default=14)
    p_vfx.add_argument("--prompt", default="")
    p_vfx.add_argument("--status", default="pending_review")

    p_grid = sub.add_parser("grid")
    p_grid.add_argument("--src", required=True)
    p_grid.add_argument("--dst-dir", required=True)
    p_grid.add_argument("--category", required=True, choices=["tile", "equipment", "item", "trait"])
    p_grid.add_argument("--ids", required=True, help="Comma-separated asset IDs in row-major order")
    p_grid.add_argument("--rows", type=int, required=True)
    p_grid.add_argument("--cols", type=int, required=True)
    p_grid.add_argument("--size", type=int, default=64)
    p_grid.add_argument("--chroma", default="auto", choices=["auto", "green", "magenta"])
    p_grid.add_argument("--status", default="pending_review")

    p_atlas = sub.add_parser("atlas")
    p_atlas.add_argument("--category", required=True)
    p_atlas.add_argument("--out", required=True)

    p_anim = sub.add_parser("anim")
    p_anim.add_argument("--spec", required=True, help="JSON animation recipe path")
    p_anim.add_argument("--status", default="approved")
    p_anim.add_argument("--scale", type=int, default=2, help="Review GIF integer scale")

    p_anim_review = sub.add_parser("anim-review")
    p_anim_review.add_argument("--id", required=True)
    p_anim_review.add_argument("--scale", type=int, default=2)

    sub.add_parser("review")

    args = parser.parse_args()
    manifest = load_manifest()

    if args.cmd == "single":
        entry = process_single(
            Path(args.src), Path(args.dst), args.category, args.id, args.size, args.chroma, args.prompt, args.status
        )
        manifest["assets"][f"{args.category}:{args.id}"] = entry
        save_manifest(manifest)
        print(f"OK single -> {args.dst} (chroma={entry['chromaMode']})")
    elif args.cmd == "arena":
        entry = process_arena(
            Path(args.src),
            Path(args.dst),
            args.id,
            args.width,
            args.height,
            args.ortho_splice,
            args.prompt,
            args.status,
        )
        manifest["assets"][f"arena:{args.id}"] = entry
        save_manifest(manifest)
        print(f"OK arena -> {args.dst}")
    elif args.cmd == "vfx":
        entry = process_vfx(
            Path(args.src), Path(args.dst), args.id, args.frames, args.frame_size, args.fps, args.prompt, args.status
        )
        manifest["assets"][f"vfx:{args.id}"] = entry
        save_manifest(manifest)
        print(f"OK vfx -> {args.dst}")
    elif args.cmd == "grid":
        ids = [x.strip() for x in args.ids.split(",") if x.strip()]
        entries = process_grid(
            Path(args.src),
            Path(args.dst_dir),
            args.category,
            ids,
            args.rows,
            args.cols,
            args.size,
            args.chroma,
            args.status,
        )
        for k, entry in entries:
            manifest["assets"][k] = entry
        save_manifest(manifest)
        print(f"OK grid ({len(entries)} items) -> {args.dst_dir}")
    elif args.cmd == "atlas":
        pack_atlas(args.category, Path(args.out))
    elif args.cmd == "anim":
        key, entry, dst_path = process_unit_anim(Path(args.spec), status=args.status)
        manifest["assets"][key] = entry
        save_manifest(manifest)
        s_path, g_path = build_unit_anim_review(entry["id"], scale=args.scale)
        print(f"OK anim -> {dst_path} ({entry['frames']} frames) | review -> {s_path} | {g_path}")
    elif args.cmd == "anim-review":
        s_path, g_path = build_unit_anim_review(args.id, scale=args.scale)
        print(f"OK anim-review -> {s_path} | {g_path}")
    elif args.cmd == "review":
        s1, s2 = build_review_sheets()
        print(f"OK review sheets -> {s1} | {s2}")


if __name__ == "__main__":
    main()
