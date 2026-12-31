#!/usr/bin/env python3
"""塔科夫底图配置同步、漂移比对与资源探活脚本。

默认完全离线（不联网）：仅校验本地 `tarkov-dev-maps.json` 结构与楼层翻译完整度。
常用用法：
  # 1) 离线本地校验（默认）
  python scripts/common/tarkov_assets_sync.py

  # 2) 拉取 the-hideout/tarkov-dev 最新 maps.json，格式化并输出结构化变更摘要
  python scripts/common/tarkov_assets_sync.py --sync
  python scripts/common/tarkov_assets_sync.py --sync-dry-run

  # 3) 显式联网探活：检查所有 interactive 地图主/楼层瓦片 0/0/0.png 与 svgPath 返回 HTTP 200 且为真实图片/SVG
  python scripts/common/tarkov_assets_sync.py --check-live

  # 4) 比对本地数据库 tarkov_maps_raws（或指定 dump JSON）与 tarkov-dev-maps.json 的地图集合差异
  python scripts/common/tarkov_assets_sync.py --diff-dump
  python scripts/common/tarkov_assets_sync.py --diff-dump --dump-json /path/to/maps_dump.json

  # 5) 可选检查格仓轮廓快照（tarkov-item-grids.json）与删档日期表（wipe-details.json）漂移
  python scripts/common/tarkov_assets_sync.py --check-item-grids --check-wipes
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import math
import os
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
MAPS_JSON_PATH = REPO_ROOT / "frontend" / "src" / "features" / "guides" / "tarkov" / "data" / "tarkov-dev-maps.json"
ITEM_GRIDS_JSON_PATH = (
    REPO_ROOT / "frontend" / "src" / "features" / "guides" / "tarkov" / "data" / "tarkov-item-grids.json"
)
MAP_IMAGES_TS_PATH = REPO_ROOT / "frontend" / "src" / "features" / "guides" / "tarkov" / "model" / "tarkovMapImages.ts"
MAP_MARKERS_TS_PATH = (
    REPO_ROOT / "frontend" / "src" / "features" / "guides" / "tarkov" / "model" / "tarkovMapMarkers.ts"
)
MAP_LOOT_LOOSE_TS_PATH = (
    REPO_ROOT / "frontend" / "src" / "features" / "guides" / "tarkov" / "model" / "tarkovMapLootLoose.ts"
)
ITEM_TYPES_TS_PATH = REPO_ROOT / "frontend" / "src" / "features" / "guides" / "tarkov" / "model" / "tarkovItemTypes.ts"
WIPE_LENGTH_TS_PATH = (
    REPO_ROOT / "frontend" / "src" / "features" / "guides" / "tarkov" / "model" / "tarkovWipeLength.ts"
)
FRONTEND_DIR = REPO_ROOT / "frontend"

UPSTREAM_MAPS_URL = "https://raw.githubusercontent.com/the-hideout/tarkov-dev/main/src/data/maps.json"
UPSTREAM_ITEM_GRIDS_URL = "https://raw.githubusercontent.com/the-hideout/tarkov-dev/main/src/data/item-grids.json"
UPSTREAM_WIPES_URL = "https://raw.githubusercontent.com/the-hideout/tarkov-dev/main/src/data/wipe-details.json"

DEFAULT_VARIANT_PARENT: dict[str, str] = {
    "night-factory": "factory",
    "the-lab-dark": "the-lab",
    "ground-zero-21": "ground-zero",
    "ground-zero-tutorial": "ground-zero",
}
DEFAULT_HUB_SKIP: frozenset[str] = frozenset({"ground-zero-tutorial", "openworld", "transits"})

_FLOOR_ZH_BLOCK_RE = re.compile(
    r"const\s+FLOOR_ZH\s*:\s*Record<string,\s*string>\s*=\s*\{(?P<body>.*?)\n\};", re.DOTALL
)
_FLOOR_ZH_KEY_RE = re.compile(r'^\s*(?:"([^"]+)"|\'([^\']+)\'|([A-Za-z0-9_]+))\s*:', re.MULTILINE)
_CONTAINER_ICON_BLOCK_RE = re.compile(
    r"const\s+CONTAINER_ICON_FILES\s*:\s*Record<string,\s*string>\s*=\s*\{(?P<body>.*?)\n\};", re.DOTALL
)
_HANDBOOK_ROOTS_BLOCK_RE = re.compile(
    r"export\s+const\s+TARKOV_HANDBOOK_ROOTS\s*:\s*TarkovHandbookRoot\[\]\s*=\s*\[(?P<body>.*?)\n\];",
    re.DOTALL,
)
_HEX24_RE = re.compile(r"\b[0-9a-f]{24}\b", re.IGNORECASE)
_WIPE_NAME_RE = re.compile(r'name\s*:\s*"([^"]+)"')
_USER_AGENT = "zhange-stats-tarkov-assets-sync/1.0"

KNOWN_MAP_DUMP_KEYS: frozenset[str] = frozenset(
    {
        "accessKeys",
        "accessKeysMinPlayerLevel",
        "artillery",
        "bosses",
        "btrStops",
        "coordinateToCardinalRotation",
        "description",
        "enemies",
        "extracts",
        "hazards",
        "id",
        "locks",
        "lootContainers",
        "lootLoose",
        "maxPlayerLevel",
        "minPlayerLevel",
        "name",
        "nameId",
        "normalizedName",
        "padlocks",
        "players",
        "raidDuration",
        "scenePath",
        "spawns",
        "stationaryWeapons",
        "switches",
        "tarkovDataId",
        "transits",
        "wiki",
    }
)
KNOWN_EXTRACT_FACTIONS: frozenset[str] = frozenset({"", "pmc", "scav", "shared", "all", "any", "transit"})
KNOWN_HAZARD_TYPES: frozenset[str] = frozenset({"", "minefield", "sniper", "mortar", "hazard"})
KNOWN_LOCK_TYPES: frozenset[str] = frozenset(
    {"", "door", "opening", "container", "crate", "drawer", "trunk", "vehicle", "hatch", "gate", "safe"}
)
KNOWN_SWITCH_OPERATIONS: frozenset[str] = frozenset(
    {"", "unlock", "lock", "open", "close", "activate", "enable", "deactivate", "disable"}
)
INTENTIONALLY_SKIPPED_SPAWN_CATS: frozenset[str] = frozenset({"boss", "botpmc", "none"})


def extract_floor_zh_keys(ts_source: str) -> set[str]:
    """从 tarkovMapImages.ts 静态提取 FLOOR_ZH 已翻译楼层键集合。"""
    match = _FLOOR_ZH_BLOCK_RE.search(ts_source)
    if not match:
        return set()
    keys: set[str] = set()
    for item in _FLOOR_ZH_KEY_RE.finditer(match.group("body")):
        key = item.group(1) or item.group(2) or item.group(3) or ""
        if key:
            keys.add(key)
    return keys


def extract_container_icon_keys(ts_source: str) -> set[str]:
    """从 tarkovMapMarkers.ts 提取已配置专属图标的容器 normalizedName 集合。"""
    match = _CONTAINER_ICON_BLOCK_RE.search(ts_source)
    if not match:
        return set()
    keys: set[str] = set()
    for item in _FLOOR_ZH_KEY_RE.finditer(match.group("body")):
        key = item.group(1) or item.group(2) or item.group(3) or ""
        if key:
            keys.add(key)
    return keys


def extract_handbook_root_ids(ts_source: str) -> set[str]:
    """从 tarkovItemTypes.ts 提取 TARKOV_HANDBOOK_ROOTS 的一级手册分类 ID。"""
    match = _HANDBOOK_ROOTS_BLOCK_RE.search(ts_source)
    if not match:
        return set()
    return {m.group(1) for m in re.finditer(r'^\s{4}id:\s*"([0-9a-f]{24})"', match.group("body"), re.MULTILINE)}


def extract_loose_kind_order_ids(ts_source: str) -> set[str]:
    """从 tarkovMapLootLoose.ts 提取已知散落物精选分类 ID（含常量）。"""
    header = ts_source.split("export type TarkovMapLootLooseCategoryLike", 1)[0]
    return {m.group(0).lower() for m in _HEX24_RE.finditer(header)}


def _classify_spawn_offline(spawn: dict[str, Any]) -> str | None:
    categories = {
        str(item).strip().lower() for item in (spawn.get("categories") or []) if item is not None and str(item).strip()
    }
    sides = {str(item).strip().lower() for item in (spawn.get("sides") or []) if item is not None and str(item).strip()}
    if not categories or categories == {"none"}:
        return None
    if "player" in categories and ("pmc" in sides or "all" in sides):
        return "pmc"
    if "sniper" in categories:
        return "sniper"
    if "scav" in sides and ({"bot", "all", "player"} & categories):
        return "scav"
    return None


def _resolve_handbook_depth_kind(
    handbook_ids: list[str],
    handbook_cats: dict[str, Any],
) -> str:
    if not handbook_ids:
        return ""

    depth_cache: dict[str, int] = {}

    def depth_of(cid: str, visiting: set[str] | None = None) -> int:
        if cid in depth_cache:
            return depth_cache[cid]
        seen = set() if visiting is None else visiting
        if cid in seen or cid not in handbook_cats:
            return 1
        seen.add(cid)
        meta = handbook_cats.get(cid)
        parent = str(meta.get("parent") or meta.get("parent_id") or "").strip() if isinstance(meta, dict) else ""
        d = (depth_of(parent, seen) + 1) if parent and parent in handbook_cats else 1
        depth_cache[cid] = d
        return d

    def ancestor_at(cid: str, target: int) -> str | None:
        cur = cid
        seen: set[str] = set()
        while cur and cur not in seen:
            seen.add(cur)
            d = depth_of(cur)
            if d == target:
                return cur
            if d < target:
                return None
            meta = handbook_cats.get(cur)
            cur = str(meta.get("parent") or meta.get("parent_id") or "").strip() if isinstance(meta, dict) else ""
        return None

    for cid in handbook_ids:
        hit = ancestor_at(cid, 2)
        if hit:
            return hit
    for cid in handbook_ids:
        hit = ancestor_at(cid, 1)
        if hit:
            return hit
    return handbook_ids[0]


def audit_tarkov_marker_drift(
    maps_payload: dict[str, Any],
    items_payload: dict[str, Any] | None = None,
    *,
    known_map_keys: frozenset[str] = KNOWN_MAP_DUMP_KEYS,
    known_container_icons: set[str] | None = None,
    known_handbook_root_ids: set[str] | None = None,
    known_loose_order_ids: set[str] | None = None,
) -> dict[str, Any]:
    """离线巡检 maps / items dump 中相对当前代码的新增标点字段与分类漂移。"""
    mdata = maps_payload.get("data") if isinstance(maps_payload.get("data"), dict) else maps_payload
    maps_blob = mdata.get("maps") if isinstance(mdata, dict) else {}
    map_rows = (
        list(maps_blob.values()) if isinstance(maps_blob, dict) else (maps_blob if isinstance(maps_blob, list) else [])
    )

    lc_raw = mdata.get("lootContainers") if isinstance(mdata, dict) else {}
    lc_by_id: dict[str, dict[str, Any]] = {}
    for row in lc_raw.values() if isinstance(lc_raw, dict) else (lc_raw if isinstance(lc_raw, list) else []):
        if isinstance(row, dict) and row.get("id"):
            lc_by_id[str(row["id"]).strip()] = row

    container_icons = known_container_icons if known_container_icons is not None else set()
    unknown_map_fields: set[str] = set()
    unmapped_container_icons: set[str] = set()
    unclassified_spawn_categories: set[str] = set()
    unknown_extract_factions: set[str] = set()
    unknown_hazard_types: set[str] = set()
    unknown_lock_types: set[str] = set()
    unknown_switch_operations: set[str] = set()
    loose_item_ids: set[str] = set()

    for mv in map_rows:
        if not isinstance(mv, dict):
            continue
        for key in mv.keys():
            if key not in known_map_keys:
                unknown_map_fields.add(str(key))
        for ext in mv.get("extracts") or []:
            if not isinstance(ext, dict):
                continue
            faction = str(ext.get("faction") or "").strip().lower()
            if faction not in KNOWN_EXTRACT_FACTIONS:
                unknown_extract_factions.add(faction)
        for hz in mv.get("hazards") or []:
            if not isinstance(hz, dict):
                continue
            htype = str(hz.get("hazardType") or "").strip().lower()
            if htype not in KNOWN_HAZARD_TYPES:
                unknown_hazard_types.add(htype)
        for lk in mv.get("locks") or []:
            if not isinstance(lk, dict):
                continue
            ltype = str(lk.get("lockType") or "").strip().lower()
            if ltype not in KNOWN_LOCK_TYPES:
                unknown_lock_types.add(ltype)
        for sw in mv.get("switches") or []:
            if not isinstance(sw, dict):
                continue
            for act in sw.get("activates") or []:
                if not isinstance(act, dict):
                    continue
                op = str(act.get("operation") or "").strip().lower()
                if op not in KNOWN_SWITCH_OPERATIONS:
                    unknown_switch_operations.add(op)
        for sp in mv.get("spawns") or []:
            if not isinstance(sp, dict):
                continue
            if _classify_spawn_offline(sp) is not None:
                continue
            sides = {str(s).strip().lower() for s in (sp.get("sides") or []) if s is not None and str(s).strip()}
            if not sides or sides == {"none"}:
                continue
            cats = sorted(
                {str(c).strip().lower() for c in (sp.get("categories") or []) if c is not None and str(c).strip()}
            )
            extra = [c for c in cats if c not in INTENTIONALLY_SKIPPED_SPAWN_CATS]
            if extra:
                unclassified_spawn_categories.add("+".join(extra))
        for box in mv.get("lootContainers") or []:
            if not isinstance(box, dict):
                continue
            ref = box.get("lootContainer")
            cid = (
                ref.strip()
                if isinstance(ref, str)
                else (str(ref.get("id") or "").strip() if isinstance(ref, dict) else "")
            )
            meta = lc_by_id.get(cid) or {}
            norm = str(meta.get("normalizedName") or "").strip()
            if norm and container_icons and norm not in container_icons:
                unmapped_container_icons.add(norm)
        for loose in mv.get("lootLoose") or []:
            if not isinstance(loose, dict):
                continue
            for entry in loose.get("items") or []:
                iid = (
                    entry.strip()
                    if isinstance(entry, str)
                    else (str(entry.get("id") or "").strip() if isinstance(entry, dict) else "")
                )
                if iid:
                    loose_item_ids.add(iid)

    report: dict[str, Any] = {
        "unknown_map_fields": sorted(unknown_map_fields),
        "unmapped_container_icons": sorted(unmapped_container_icons),
        "unclassified_spawn_categories": sorted(unclassified_spawn_categories),
        "unknown_extract_factions": sorted(unknown_extract_factions),
        "unknown_hazard_types": sorted(unknown_hazard_types),
        "unknown_lock_types": sorted(unknown_lock_types),
        "unknown_switch_operations": sorted(unknown_switch_operations),
    }

    if isinstance(items_payload, dict):
        idata = items_payload.get("data") if isinstance(items_payload.get("data"), dict) else items_payload
        iloc = items_payload.get("locale") if isinstance(items_payload.get("locale"), dict) else {}
        hbc_raw = idata.get("handbookCategories") if isinstance(idata, dict) else {}
        hbc_by_id: dict[str, dict[str, Any]] = {}
        for row in hbc_raw.values() if isinstance(hbc_raw, dict) else (hbc_raw if isinstance(hbc_raw, list) else []):
            if isinstance(row, dict) and row.get("id"):
                hbc_by_id[str(row["id"]).strip()] = row
        raw_items = idata.get("items") if isinstance(idata, dict) else {}
        items_by_id = raw_items if isinstance(raw_items, dict) else {}

        loose_order = known_loose_order_ids if known_loose_order_ids is not None else set()
        uncovered_loose: dict[str, str] = {}
        for iid in loose_item_ids:
            it = items_by_id.get(iid)
            if not isinstance(it, dict):
                continue
            hbs = [str(h).strip() for h in (it.get("handbookCategories") or []) if h]
            kind = _resolve_handbook_depth_kind(hbs, hbc_by_id)
            if kind and loose_order and kind.lower() not in loose_order:
                meta = hbc_by_id.get(kind) or {}
                label = str(iloc.get(kind) or meta.get("normalizedName") or kind).strip()
                uncovered_loose[kind] = label

        local_roots = known_handbook_root_ids if known_handbook_root_ids is not None else set()
        upstream_roots = {
            cid: str(iloc.get(cid) or meta.get("normalizedName") or cid).strip()
            for cid, meta in hbc_by_id.items()
            if not (meta.get("parent") or meta.get("parent_id"))
        }
        missing_roots = sorted(
            f"{cid} ({label})" for cid, label in upstream_roots.items() if local_roots and cid not in local_roots
        )
        stale_roots = sorted(cid for cid in local_roots if hbc_by_id and cid not in hbc_by_id)

        report["uncovered_loose_handbook_kinds"] = [
            f"{cid} ({label})" for cid, label in sorted(uncovered_loose.items())
        ]
        report["missing_upstream_handbook_roots"] = missing_roots
        report["stale_local_handbook_roots"] = stale_roots

    return report


def find_untranslated_floors(groups: list[dict[str, Any]], known_keys: set[str]) -> list[str]:
    """返回 maps.json 中尚未出现在 FLOOR_ZH 里的楼层名称（含基础层 layerLabel）。"""
    missing: set[str] = set()
    for group in groups:
        if not isinstance(group, dict):
            continue
        for layer in group.get("maps") or []:
            if not isinstance(layer, dict):
                continue
            base_label = str(layer.get("layerLabel") or "").strip()
            if base_label and base_label not in known_keys:
                missing.add(base_label)
            for floor in layer.get("layers") or []:
                if not isinstance(floor, dict):
                    continue
                name = str(floor.get("name") or "").strip()
                if name and name not in known_keys:
                    missing.add(name)
    return sorted(missing)


def _interactive_by_group(groups: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for group in groups:
        if not isinstance(group, dict):
            continue
        slug = str(group.get("normalizedName") or "").strip().lower()
        if not slug:
            continue
        interactive = next(
            (m for m in (group.get("maps") or []) if isinstance(m, dict) and m.get("projection") == "interactive"),
            None,
        )
        out[slug] = interactive or {}
    return out


def _floor_tile_map(layer: dict[str, Any]) -> dict[str, str]:
    out: dict[str, str] = {}
    for floor in layer.get("layers") or []:
        if not isinstance(floor, dict):
            continue
        name = str(floor.get("name") or "").strip()
        if name:
            out[name] = str(floor.get("tilePath") or "").strip()
    return out


def summarize_maps_diff(
    old_groups: list[dict[str, Any]],
    new_groups: list[dict[str, Any]],
    known_floor_keys: set[str],
) -> dict[str, Any]:
    """对比新旧 tarkov-dev-maps.json，生成结构化变更摘要。"""
    old_by_slug = _interactive_by_group(old_groups)
    new_by_slug = _interactive_by_group(new_groups)
    old_slugs = set(old_by_slug)
    new_slugs = set(new_by_slug)

    added_maps = sorted(new_slugs - old_slugs)
    removed_maps = sorted(old_slugs - new_slugs)
    changed_maps: dict[str, list[str]] = {}

    tracked_fields = ("tilePath", "svgPath", "bounds", "svgBounds", "heightRange", "minZoom", "maxZoom", "tileSize")
    for slug in sorted(old_slugs & new_slugs):
        before = old_by_slug[slug]
        after = new_by_slug[slug]
        changes: list[str] = []
        for field in tracked_fields:
            if before.get(field) != after.get(field):
                changes.append(f"{field}: {before.get(field)!r} -> {after.get(field)!r}")
        old_floors = _floor_tile_map(before)
        new_floors = _floor_tile_map(after)
        for fname in sorted(set(new_floors) - set(old_floors)):
            changes.append(f"layer added: {fname}")
        for fname in sorted(set(old_floors) - set(new_floors)):
            changes.append(f"layer removed: {fname}")
        for fname in sorted(set(old_floors) & set(new_floors)):
            if old_floors[fname] != new_floors[fname]:
                changes.append(f"layer tilePath({fname}): {old_floors[fname]!r} -> {new_floors[fname]!r}")
        if changes:
            changed_maps[slug] = changes

    return {
        "added_maps": added_maps,
        "removed_maps": removed_maps,
        "changed_maps": changed_maps,
        "untranslated_floors": find_untranslated_floors(new_groups, known_floor_keys),
    }


def _is_valid_bounds(raw: Any) -> bool:
    if not isinstance(raw, list) or len(raw) < 2:
        return False
    for pt in raw[:2]:
        if not isinstance(pt, list) or len(pt) < 2:
            return False
        for value in pt[:2]:
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                return False
    return True


def _is_valid_transform(raw: Any) -> bool:
    if not isinstance(raw, list) or len(raw) < 4:
        return False
    return all(
        not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value) for value in raw[:4]
    )


def validate_local_maps_config(groups: list[dict[str, Any]], known_floor_keys: set[str]) -> list[str]:
    """离线校验本地 tarkov-dev-maps.json 完整性与楼层翻译覆盖。"""
    errors: list[str] = []
    interactive_count = 0
    for group in groups:
        if not isinstance(group, dict):
            errors.append("invalid group entry (not object)")
            continue
        slug = str(group.get("normalizedName") or "").strip()
        if not slug:
            errors.append("group missing normalizedName")
            continue
        for layer in group.get("maps") or []:
            if not isinstance(layer, dict) or layer.get("projection") != "interactive":
                continue
            interactive_count += 1
            if not _is_valid_bounds(layer.get("bounds")):
                errors.append(f"{slug}: invalid or missing bounds")
            if not _is_valid_transform(layer.get("transform")):
                errors.append(f"{slug}: invalid or missing transform")
            tile_path = str(layer.get("tilePath") or "").strip()
            svg_path = str(layer.get("svgPath") or "").strip()
            if not tile_path and not svg_path:
                errors.append(f"{slug}: missing both tilePath and svgPath")
            if tile_path and ("{z}" not in tile_path or "{x}" not in tile_path or "{y}" not in tile_path):
                errors.append(f"{slug}: tilePath missing {{z}}/{{x}}/{{y}} placeholders: {tile_path}")
    if interactive_count == 0:
        errors.append("no interactive maps found in tarkov-dev-maps.json")
    for missing_floor in find_untranslated_floors(groups, known_floor_keys):
        errors.append(f"untranslated floor name: {missing_floor}")
    return errors


def tile_root_url(template: str) -> str:
    return template.replace("{z}", "0").replace("{x}", "0").replace("{y}", "0")


def collect_live_probe_targets(groups: list[dict[str, Any]]) -> list[dict[str, str]]:
    """收集所有 interactive 地图的主瓦片 0/0/0、楼层瓦片 0/0/0 与 svgPath 探活目标。"""
    targets: list[dict[str, str]] = []
    seen_urls: set[str] = set()
    for group in groups:
        if not isinstance(group, dict):
            continue
        slug = str(group.get("normalizedName") or "").strip()
        for layer in group.get("maps") or []:
            if not isinstance(layer, dict) or layer.get("projection") != "interactive":
                continue
            tile_path = str(layer.get("tilePath") or "").strip()
            if tile_path:
                url = tile_root_url(tile_path)
                if url not in seen_urls:
                    seen_urls.add(url)
                    targets.append({"map": slug, "kind": "tile", "label": "main 0/0/0", "url": url})
            svg_path = str(layer.get("svgPath") or "").strip()
            if svg_path and svg_path not in seen_urls:
                seen_urls.add(svg_path)
                targets.append({"map": slug, "kind": "svg", "label": "svgPath", "url": svg_path})
            for floor in layer.get("layers") or []:
                if not isinstance(floor, dict):
                    continue
                floor_tile = str(floor.get("tilePath") or "").strip()
                if not floor_tile:
                    continue
                url = tile_root_url(floor_tile)
                if url not in seen_urls:
                    seen_urls.add(url)
                    targets.append(
                        {
                            "map": slug,
                            "kind": "floor_tile",
                            "label": f"layer:{floor.get('name') or 'unknown'} 0/0/0",
                            "url": url,
                        }
                    )
    return targets


def validate_live_response(
    url: str,
    status: int,
    content_type: str,
    body_prefix: bytes,
    kind: str,
) -> tuple[bool, str]:
    """校验资源探活响应：必须 HTTP 200 且为真实图片/SVG，拦截 text/html 软 404。"""
    if status != 200:
        return False, f"HTTP {status} ({url})"
    ctype = (content_type or "").split(";", 1)[0].strip().lower()
    head = body_prefix.lstrip()[:128].lower()
    if ctype == "text/html" or head.startswith((b"<!doctype html", b"<html")):
        return False, f"soft-404 HTML response (Content-Type={ctype or 'missing'})"
    if kind == "svg":
        if ctype == "image/svg+xml":
            return True, ctype
        if ctype in {"text/xml", "application/xml"} and b"<svg" in body_prefix[:512].lower():
            return True, ctype
        return False, f"unexpected SVG Content-Type={ctype or 'missing'}"
    if ctype.startswith("image/"):
        return True, ctype
    return False, f"unexpected tile Content-Type={ctype or 'missing'}"


def probe_live_url(target: dict[str, str], timeout: float = 15.0) -> dict[str, Any]:
    url = target["url"]
    req = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = int(getattr(resp, "status", resp.getcode()))
            ctype = resp.headers.get("Content-Type", "")
            prefix = resp.read(512)
    except urllib.error.HTTPError as exc:
        return {**target, "ok": False, "status": exc.code, "detail": f"HTTP {exc.code}"}
    except Exception as exc:  # noqa: BLE001
        return {**target, "ok": False, "status": 0, "detail": f"network error: {exc}"}
    ok, detail = validate_live_response(url, status, ctype, prefix, target["kind"])
    return {**target, "ok": ok, "status": status, "detail": detail}


def _extract_dump_map_slugs(dump_payload: dict[str, Any]) -> list[str]:
    data = dump_payload.get("data") if isinstance(dump_payload.get("data"), dict) else dump_payload
    maps_blob = data.get("maps") if isinstance(data, dict) else None
    slugs: set[str] = set()
    if isinstance(maps_blob, dict):
        items = maps_blob.values()
    elif isinstance(maps_blob, list):
        items = maps_blob
    else:
        items = []
    for row in items:
        if not isinstance(row, dict):
            continue
        slug = str(row.get("normalizedName") or "").strip().lower()
        if slug:
            slugs.add(slug)
    return sorted(slugs)


def diff_dump_against_maps_json(
    dump_payload: dict[str, Any],
    maps_groups: list[dict[str, Any]],
    *,
    variant_parent: dict[str, str] | None = None,
    hub_skip: set[str] | frozenset[str] | None = None,
) -> dict[str, Any]:
    """比对 json.tarkov.dev maps dump 与本地 tarkov-dev-maps.json 的地图集合差异。"""
    variants = DEFAULT_VARIANT_PARENT if variant_parent is None else variant_parent
    skipped_set = DEFAULT_HUB_SKIP if hub_skip is None else hub_skip

    dump_slugs = _extract_dump_map_slugs(dump_payload)
    interactive_slugs: set[str] = set()
    covered_aliases: set[str] = set()
    placeholder_config_maps: list[str] = []

    for group in maps_groups:
        if not isinstance(group, dict):
            continue
        norm = str(group.get("normalizedName") or "").strip().lower()
        if not norm:
            continue
        interactive = next(
            (m for m in (group.get("maps") or []) if isinstance(m, dict) and m.get("projection") == "interactive"),
            None,
        )
        if not isinstance(interactive, dict):
            placeholder_config_maps.append(norm)
            continue
        interactive_slugs.add(norm)
        covered_aliases.add(norm)
        key = str(interactive.get("key") or "").strip().lower()
        if key:
            covered_aliases.add(key)
        for alt in interactive.get("altMaps") or []:
            alt_key = str(alt or "").strip().lower()
            if alt_key:
                covered_aliases.add(alt_key)

    covered_maps: list[str] = []
    covered_variants: list[str] = []
    missing_basemap_maps: list[str] = []
    skipped_dump_maps: list[str] = []

    for slug in dump_slugs:
        if slug in skipped_set:
            skipped_dump_maps.append(slug)
            continue
        parent = variants.get(slug, "")
        if slug in interactive_slugs:
            covered_maps.append(slug)
        elif slug in covered_aliases or (parent and parent in interactive_slugs):
            covered_variants.append(slug)
        else:
            missing_basemap_maps.append(slug)

    dump_set = set(dump_slugs)
    config_not_in_dump = sorted(slug for slug in interactive_slugs if slug not in dump_set)

    return {
        "dump_map_count": len(dump_slugs),
        "interactive_config_count": len(interactive_slugs),
        "covered_maps": covered_maps,
        "covered_variants": covered_variants,
        "skipped_dump_maps": skipped_dump_maps,
        "missing_basemap_maps": missing_basemap_maps,
        "placeholder_config_maps": sorted(placeholder_config_maps),
        "config_not_in_dump": config_not_in_dump,
    }


def _load_dump_from_db(mode: str, resource: str = "maps") -> dict[str, Any]:
    backend_dir = str(REPO_ROOT / "backend")
    if backend_dir not in sys.path:
        sys.path.insert(0, backend_dir)
    from app.core.database import SessionLocal
    from app.models.tarkov import TarkovItemsRaw, TarkovMapsRaw
    from app.services.tarkov.upstream import decode_raw_json, unwrap_json_blob

    model = TarkovItemsRaw if resource == "items" else TarkovMapsRaw
    mode_id = 2 if mode.lower() == "pve" else 1
    db = SessionLocal()
    try:
        row = db.query(model).filter_by(mode_id=mode_id, lang="").first()
        if row is None:
            raise RuntimeError(f"数据库中未找到 mode={mode} (mode_id={mode_id}) 的 {model.__tablename__} 主记录")
        decoded = decode_raw_json(row.raw_json)
        if not isinstance(decoded, dict):
            raise TypeError(f"{model.__tablename__} 解码结果不是 JSON 对象")
        loc_row = db.query(model).filter_by(mode_id=mode_id, lang="zh").first()
        if loc_row is not None:
            loc_decoded = decode_raw_json(loc_row.raw_json)
            if isinstance(loc_decoded, dict):
                loc_data = unwrap_json_blob(loc_decoded)
                if isinstance(loc_data, dict):
                    decoded = {**decoded, "locale": loc_data}
        return decoded
    finally:
        db.close()


def _fetch_json(url: str, timeout: float = 20.0) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _format_with_prettier(target: Path) -> bool:
    npx_bin = shutil.which("npx.cmd" if os.name == "nt" else "npx")
    if not npx_bin or not FRONTEND_DIR.is_dir():
        return False
    proc = subprocess.run(
        [npx_bin, "prettier", "--write", str(target)],
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        check=False,
    )
    return proc.returncode == 0


def _print_diff_summary(diff: dict[str, Any]) -> None:
    print("=== tarkov-dev-maps.json 变更摘要 ===")
    print(f"  新增地图: {diff['added_maps'] or '无'}")
    print(f"  移除地图: {diff['removed_maps'] or '无'}")
    if diff["changed_maps"]:
        print("  变更详情:")
        for slug, items in diff["changed_maps"].items():
            print(f"    - {slug}:")
            for line in items:
                print(f"        * {line}")
    else:
        print("  变更详情: 无字段变更")
    if diff["untranslated_floors"]:
        print(f"  未翻译楼层名 ({len(diff['untranslated_floors'])}): {diff['untranslated_floors']}")
    else:
        print("  未翻译楼层名: 0（全部已覆盖）")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="塔科夫底图配置同步、漂移比对与资源探活工具")
    parser.add_argument("--sync", action="store_true", help="从 the-hideout/tarkov-dev 拉取最新 maps.json 并写回")
    parser.add_argument("--sync-dry-run", action="store_true", help="仅拉取对比，不写入本地文件")
    parser.add_argument("--no-prettier", action="store_true", help="--sync 后跳过 Prettier 格式化")
    parser.add_argument(
        "--check-live",
        action="store_true",
        help="显式联网探活：检查所有 interactive 地图主/楼层瓦片 0/0/0 与 svgPath",
    )
    parser.add_argument(
        "--diff-dump",
        action="store_true",
        help="比对本地数据库 tarkov_maps_raws（或 --dump-json）与 tarkov-dev-maps.json 差异",
    )
    parser.add_argument("--dump-json", type=Path, help="指定 maps dump JSON 文件供 --diff-dump 使用")
    parser.add_argument("--items-dump-json", type=Path, help="可选：指定 items dump JSON 文件供标点分类漂移巡检使用")
    parser.add_argument("--mode", choices=("regular", "pve"), default="regular", help="数据库读取模式（默认 regular）")
    parser.add_argument("--check-item-grids", action="store_true", help="显式联网检查 tarkov-item-grids.json 漂移")
    parser.add_argument("--check-wipes", action="store_true", help="显式联网检查 wipe-details.json 漂移")
    parser.add_argument("--json", action="store_true", dest="as_json", help="输出 JSON 格式结果")
    args = parser.parse_args(argv)

    local_groups: list[dict[str, Any]] = json.loads(MAPS_JSON_PATH.read_text(encoding="utf-8"))
    known_floor_keys = extract_floor_zh_keys(MAP_IMAGES_TS_PATH.read_text(encoding="utf-8"))
    report: dict[str, Any] = {}
    exit_code = 0

    if args.sync or args.sync_dry_run:
        upstream_groups = _fetch_json(UPSTREAM_MAPS_URL)
        if not isinstance(upstream_groups, list):
            print("ERROR: upstream maps.json is not a JSON list", file=sys.stderr)
            return 2
        diff = summarize_maps_diff(local_groups, upstream_groups, known_floor_keys)
        report["sync_diff"] = diff
        if args.sync and not args.sync_dry_run:
            MAPS_JSON_PATH.write_text(
                json.dumps(upstream_groups, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
            )
            formatted = False if args.no_prettier else _format_with_prettier(MAPS_JSON_PATH)
            report["written"] = True
            report["prettier_formatted"] = formatted
            local_groups = upstream_groups
        if not args.as_json:
            _print_diff_summary(diff)
            if args.sync and not args.sync_dry_run:
                print(f"  已写入: {MAPS_JSON_PATH} (prettier={report.get('prettier_formatted')})")

    local_errors = validate_local_maps_config(local_groups, known_floor_keys)
    report["local_validation"] = {"ok": not local_errors, "errors": local_errors}
    if local_errors:
        exit_code = 1
    if not args.as_json:
        print(f"=== 本地底图配置离线校验 ({'PASS' if not local_errors else 'FAIL'}) ===")
        for err in local_errors:
            print(f"  FAIL: {err}")

    if args.diff_dump or args.dump_json:
        dump_payload = (
            json.loads(args.dump_json.read_text(encoding="utf-8")) if args.dump_json else _load_dump_from_db(args.mode)
        )
        items_payload: dict[str, Any] | None = None
        if args.items_dump_json:
            items_payload = json.loads(args.items_dump_json.read_text(encoding="utf-8"))
        elif not args.dump_json:
            try:
                items_payload = _load_dump_from_db(args.mode, resource="items")
            except RuntimeError:
                items_payload = None
        dump_diff = diff_dump_against_maps_json(dump_payload, local_groups)
        marker_drift = audit_tarkov_marker_drift(
            dump_payload,
            items_payload,
            known_container_icons=extract_container_icon_keys(MAP_MARKERS_TS_PATH.read_text(encoding="utf-8")),
            known_handbook_root_ids=extract_handbook_root_ids(ITEM_TYPES_TS_PATH.read_text(encoding="utf-8")),
            known_loose_order_ids=extract_loose_kind_order_ids(MAP_LOOT_LOOSE_TS_PATH.read_text(encoding="utf-8")),
        )
        report["dump_diff"] = dump_diff
        report["marker_drift"] = marker_drift
        if not args.as_json:
            print("=== maps dump vs tarkov-dev-maps.json 地图集合比对 ===")
            print(
                f"  dump 地图数: {dump_diff['dump_map_count']} · interactive 底图数: {dump_diff['interactive_config_count']}"
            )
            print(f"  已覆盖主图 ({len(dump_diff['covered_maps'])}): {dump_diff['covered_maps']}")
            print(f"  已覆盖变体 ({len(dump_diff['covered_variants'])}): {dump_diff['covered_variants']}")
            print(f"  显式跳过 ({len(dump_diff['skipped_dump_maps'])}): {dump_diff['skipped_dump_maps']}")
            print(f"  缺底图的新地图: {dump_diff['missing_basemap_maps'] or '无'}")
            print(f"  配置占位图: {dump_diff['placeholder_config_maps'] or '无'}")
            print(f"  配置中但 dump 缺失: {dump_diff['config_not_in_dump'] or '无'}")
            print("=== 地图标点类型漂移巡检 ===")
            print(f"  未知顶层地图字段: {marker_drift['unknown_map_fields'] or '无'}")
            print(f"  缺专属图标的容器: {marker_drift['unmapped_container_icons'] or '无'}")
            print(f"  未归类出生点类型: {marker_drift['unclassified_spawn_categories'] or '无'}")
            print(f"  未知撤离点阵营: {marker_drift['unknown_extract_factions'] or '无'}")
            print(f"  未知危险区类型: {marker_drift['unknown_hazard_types'] or '无'}")
            print(f"  未知门锁类型: {marker_drift['unknown_lock_types'] or '无'}")
            print(f"  未知开关动作: {marker_drift['unknown_switch_operations'] or '无'}")
            if items_payload is not None:
                print(f"  散落物未入精选排序的动态分类: {marker_drift.get('uncovered_loose_handbook_kinds') or '无'}")
                print(f"  百科缺失的上游根分类: {marker_drift.get('missing_upstream_handbook_roots') or '无'}")
                print(f"  百科失效的本地根分类: {marker_drift.get('stale_local_handbook_roots') or '无'}")

    if args.check_live:
        targets = collect_live_probe_targets(local_groups)
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(probe_live_url, targets))
        failed = [item for item in results if not item["ok"]]
        report["live_check"] = {
            "total": len(results),
            "passed": len(results) - len(failed),
            "failed": failed,
        }
        if failed:
            exit_code = 1
        if not args.as_json:
            print(f"=== 在线资源探活 ({len(results) - len(failed)}/{len(results)} PASS) ===")
            for item in failed:
                print(f"  FAIL [{item['map']} {item['label']}]: {item['detail']} -> {item['url']}")

    if args.check_item_grids:
        local_grids = json.loads(ITEM_GRIDS_JSON_PATH.read_text(encoding="utf-8"))
        upstream_grids = _fetch_json(UPSTREAM_ITEM_GRIDS_URL)
        missing_from_local = sorted(set(upstream_grids) - set(local_grids))
        local_only = sorted(set(local_grids) - set(upstream_grids))
        report["item_grids_diff"] = {
            "local_count": len(local_grids),
            "upstream_count": len(upstream_grids),
            "missing_from_local": missing_from_local,
            "local_only": local_only,
        }
        if not args.as_json:
            print("=== tarkov-item-grids.json 漂移检查 ===")
            print(
                f"  local={len(local_grids)} · upstream={len(upstream_grids)} · "
                f"上游新增未收录={missing_from_local or '无'} · 本地扩展={local_only or '无'}"
            )

    if args.check_wipes:
        local_wipes = _WIPE_NAME_RE.findall(WIPE_LENGTH_TS_PATH.read_text(encoding="utf-8"))
        upstream_wipes = [
            str(row.get("name") or "") for row in _fetch_json(UPSTREAM_WIPES_URL) if isinstance(row, dict)
        ]
        missing_wipes = [name for name in upstream_wipes if name and name not in set(local_wipes)]
        report["wipes_diff"] = {
            "local_latest": local_wipes[-1] if local_wipes else "",
            "upstream_latest": upstream_wipes[-1] if upstream_wipes else "",
            "missing_from_local": missing_wipes,
        }
        if not args.as_json:
            print("=== TARKOV_WIPE_STARTS 漂移检查 ===")
            print(
                f"  local_latest={report['wipes_diff']['local_latest']} · "
                f"upstream_latest={report['wipes_diff']['upstream_latest']} · "
                f"缺失={missing_wipes or '无'}"
            )

    if args.as_json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
