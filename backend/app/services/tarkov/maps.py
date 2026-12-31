"""逃离塔科夫地图：读 tarkov_maps_raws 投影目录/详情（不另存一份）。"""

from __future__ import annotations

import copy
import functools
import json
import logging
import math
import re
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from app.core.paths import resolve_install_dir
from app.core.url_safety import safe_http_url
from app.services.tarkov.game_mode import cache_key
from app.services.tarkov.parse_cache import ModeCache
from app.services.tarkov.bosses import (
    TarkovBossesError,
    _as_int,
    _locale_lookup,
    _map_zh,
    _maps_blob,
    _mob_name,
    _mobs_blob,
    _spawn_mobs,
    assign_boss_slugs,
    classify_boss_kind,
    map_xyz,
    ensure_maps,
    get_maps_raw,
)
from app.services.tarkov.bosses import _load_payload as load_maps_payload

logger = logging.getLogger(__name__)

MAPS_PAGE_SIZE_DEFAULT = 50

# 首页 / 顶栏短 id → json.tarkov.dev normalizedName
SLUG_ALIASES: dict[str, str] = {
    "lab": "the-lab",
    "streets": "streets-of-tarkov",
    "labyrinth": "the-labyrinth",
    "the-labyrinth": "the-labyrinth",
    "night-factory": "night-factory",
    "factory-night": "night-factory",
}

# 变体图归属母图（显式产品约定）：
# - Hub 目录页合并到母图卡片，避免夜间工厂 / 21+ / 暗室重复占卡；
# - 详情页与变体切换器仍按各自 slug 独立加载上游原始数据，不伪造或覆盖变体自身字段。
VARIANT_PARENT: dict[str, str] = {
    "night-factory": "factory",
    "the-lab-dark": "the-lab",
    "ground-zero-21": "ground-zero",
    "ground-zero-tutorial": "ground-zero",
}

# Hub 目录页刻意跳过的非独立常规突袭入口（显式产品约定）：
# - ground-zero-tutorial：1.0 新手教程变体，已归属 ground-zero 变体，不单列常规突袭卡；
# - openworld / transits：上游占位节点，非可游玩单图（仍保留直查 slug 能力）。
HUB_SKIP: frozenset[str] = frozenset({"ground-zero-tutorial", "openworld", "transits"})
# 上游尚无 SVG 或瓦片底图的新地图 / 占位节点，显式返回空避免拼接 404 缩略图。
NO_THUMB_SLUGS: frozenset[str] = frozenset({"end-of-the-line", "openworld", "transits"})

# 工厂紧急出口钥匙 ID（保留常量供外部索引使用；不静默删除或改写上游门锁坐标）。
FACTORY_EXIT_KEY_ID = "5448ba0b4bdc2d02308b456c"

# 对齐 tarkov.dev map/index.jsx Spawns：PMC / Scav / 狙击 Scav（Boss 与 PvE AI PMC 走 bosses.locations）。
SPAWN_KINDS = ("pmc", "scav", "sniper")

# PvE AI PMC（由 BSG Boss 波次生成）；在 spawns 去重与 Boss 判定中与具名/精英 Boss 区分。
_AI_PMC_MOB_IDS = frozenset({"pmcbear", "pmcusec"})
_AI_PMC_NORMS = frozenset({"bear", "usec"})

# maps raw 单份 ~8.6MB：按表头（synced_at）缓存解析结果，避免重复解码与重解析。
# MapsBundle 会保留已解码 payload、目录投影行，并按地图惰性缓存 loot 行。
_MAPS_CACHE_VER = "maps-bundle-v8"
_bundle_cache: ModeCache["MapsBundle"] = ModeCache()
_bundle_build_lock = threading.Lock()

# 散落物手册分类的产品精选别名覆盖（优先于上游原始译名，如去 [!] 后仍为英文混合的 Battle Pass 文件）。
LOOT_LOOSE_CATEGORY_LABEL_OVERRIDES: dict[str, str] = {
    "6a35427afc3f27b15905a876": "赛季文件",
}
_BSG_NEW_TAG_RE = re.compile(r"\s*\[!\]\s*")

_SHA1_HEX_RE = re.compile(r"^[0-9a-f]{40}$", re.IGNORECASE)
_HEX24_RE = re.compile(r"^[0-9a-f]{24}$", re.IGNORECASE)
_INTERNAL_KEY_RE = re.compile(
    r"^(?:autoid_|tr_|switch_)|_cond$|^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$",
    re.IGNORECASE,
)
_SPAWN_TRIGGER_LABELS: dict[str, str] = {
    "switch": "拉闸触发",
}


def _is_sha1_hex(text: str) -> bool:
    return bool(_SHA1_HEX_RE.match(text.strip()))


def _is_internal_key(text: str) -> bool:
    cleaned = text.strip()
    if not cleaned:
        return False
    return bool(_SHA1_HEX_RE.match(cleaned) or _HEX24_RE.match(cleaned) or _INTERNAL_KEY_RE.match(cleaned))


def _localize_spawn_trigger(raw_trigger: str, locale: dict[str, Any]) -> str:
    text = (raw_trigger or "").strip()
    if not text:
        return ""
    loc = _locale_lookup(locale, text)
    if loc and not _is_internal_key(loc):
        return loc
    mapped = _SPAWN_TRIGGER_LABELS.get(text.lower())
    if mapped:
        return mapped
    if _is_internal_key(text):
        return ""
    return text


@dataclass
class MapsBundle:
    """一份 maps 解析结果：原始行只读，要改的路径先自己 deepcopy。

    只保留解码后的 payload + 目录行；带散落物 / 容器的行按 slug 惰性解析
    （单图 ~1ms，整份 dump 解码才是 0.4s / 43MB 的大头）。
    """

    source: str
    synced_at: str | None
    note: str | None
    payload: dict[str, Any] = field(default_factory=dict)
    hub_rows: list[dict[str, Any]] = field(default_factory=list)
    _loot_rows: dict[tuple[str, bool, bool], dict[str, Any]] = field(default_factory=dict)

    @property
    def locale(self) -> dict[str, Any]:
        blob = self.payload.get("locale")
        return blob if isinstance(blob, dict) else {}

    def hub(self, slug: str) -> dict[str, Any] | None:
        """目录行（无散落物 / 容器层）。返回副本：详情路径会就地改标点。"""
        row = _find_map(self.hub_rows, slug)
        return copy.deepcopy(row) if row is not None else None

    def loot_row(self, slug: str, *, loot_loose: bool, loot_containers: bool) -> dict[str, Any] | None:
        """含指定图层的行（只解析这一张图）。返回副本，调用方随便改。"""
        key = (resolve_map_slug(slug), loot_loose, loot_containers)
        row = self._loot_rows.get(key)
        if row is None:
            rows = parse_map_rows(
                self.payload,
                loot_loose=loot_loose,
                loot_containers=loot_containers,
                only_slugs={key[0]} if key[0] else None,
            )
            found = _find_map(rows, key[0])
            if found is None:
                return None
            self._loot_rows[key] = found
            row = found
        return copy.deepcopy(row)


def clear_maps_caches() -> None:
    """maps 重新同步后清空；也供测试重置。"""
    with _bundle_build_lock:
        _bundle_cache.clear()


def _load_bundle(db: Session) -> MapsBundle:
    """解码整份 dump（0.4s / 43MB）后只留 payload 与目录行，按表头缓存。"""
    from app.services.tarkov import upstream as upstream_svc

    source, payload, synced_at, note = load_maps_payload(db)
    locale_at = upstream_svc.locale_synced(db, "maps")
    bundle = MapsBundle(
        source=source,
        synced_at=synced_at,
        note=note,
        payload=payload,
        hub_rows=parse_map_rows(payload, loot_loose=False, loot_containers=False),
    )
    _bundle_cache.put(cache_key(synced_at or "", locale_at, _MAPS_CACHE_VER), bundle)
    return bundle


def maps_bundle(db: Session) -> MapsBundle:
    """按 maps raw + locale 表头命中；未命中才解码整份 dump 并重建。"""
    from app.services.tarkov import upstream as upstream_svc

    if get_maps_raw(db) is None:
        ensure_maps(db)
    row = get_maps_raw(db)
    token = cache_key(
        (row.synced_at.isoformat() if row is not None and row.synced_at else ""),
        upstream_svc.locale_synced(db, "maps"),
        _MAPS_CACHE_VER,
    )
    hit = _bundle_cache.get(token)
    if hit is not None:
        return hit
    with _bundle_build_lock:
        hit = _bundle_cache.get(token)
        if hit is not None:
            return hit
        return _load_bundle(db)


_TARKOV_DEV_MAPS_REL = Path("frontend/src/features/guides/tarkov/data/tarkov-dev-maps.json")


def _basemap_config_path() -> Path | None:
    """定位单一事实源 tarkov-dev-maps.json（与前端共享同源配置，不再在后端复制硬编码 URL 表）。"""
    repo_root = Path(__file__).resolve().parents[4]
    candidates = (repo_root / _TARKOV_DEV_MAPS_REL, resolve_install_dir() / _TARKOV_DEV_MAPS_REL)
    for path in candidates:
        if path.is_file():
            return path
    return None


def derive_interactive_map_thumb(layer: dict[str, Any] | None) -> str:
    """与前端 deriveInteractiveMapThumb 一致：svgPath 优先，无 SVG 时取主瓦片 0/0/0。"""
    if not isinstance(layer, dict):
        return ""
    svg = str(layer.get("svgPath") or "").strip()
    if svg:
        return svg
    tile = str(layer.get("tilePath") or "").strip()
    if not tile:
        return ""
    return tile.replace("{z}", "0").replace("{x}", "0").replace("{y}", "0")


def derive_map_thumbs_from_config(groups: list[Any]) -> dict[str, str]:
    """从 tarkov-dev-maps.json 组列表派生 slug -> 缩略图 URL 映射（含 altMaps）。"""
    out: dict[str, str] = {}
    for group in groups:
        if not isinstance(group, dict):
            continue
        layers = group.get("maps")
        if not isinstance(layers, list):
            continue
        interactive = next(
            (layer for layer in layers if isinstance(layer, dict) and layer.get("projection") == "interactive"),
            None,
        )
        if not isinstance(interactive, dict):
            continue
        thumb = derive_interactive_map_thumb(interactive)
        if not thumb:
            continue
        keys: list[str] = []
        norm = str(group.get("normalizedName") or "").strip().lower()
        if norm:
            keys.append(norm)
        layer_key = str(interactive.get("key") or "").strip().lower()
        if layer_key:
            keys.append(layer_key)
        for alt in interactive.get("altMaps") or []:
            alt_key = str(alt or "").strip().lower()
            if alt_key:
                keys.append(alt_key)
        for key in keys:
            out.setdefault(key, thumb)
    return out


@functools.lru_cache(maxsize=1)
def load_basemap_thumbs() -> dict[str, str]:
    """从前端同源 tarkov-dev-maps.json 加载缩略图映射；缺失时返回空表并告警。"""
    path = _basemap_config_path()
    if path is None:
        logger.warning("tarkov basemap config missing: %s", _TARKOV_DEV_MAPS_REL)
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        logger.warning("failed to read tarkov basemap config: %s", path, exc_info=True)
        return {}
    if not isinstance(raw, list):
        return {}
    return derive_map_thumbs_from_config(raw)


def resolve_map_slug(slug: str) -> str:
    key = (slug or "").strip().lower()
    return SLUG_ALIASES.get(key, key)


def _faction_label(raw: str) -> str:
    key = (raw or "").strip().lower()
    return {
        "pmc": "PMC",
        "scav": "Scav",
        "shared": "通用",
        "all": "通用",
        "any": "通用",
        "transit": "转图",
    }.get(key, raw or "—")


def _is_transit_extract(row: dict[str, Any]) -> bool:
    ident = str(row.get("id") or "")
    return ident.startswith("transit:") or str(row.get("faction") or "") == "转图"


def _extract_point_item(
    *,
    ident: str,
    name: str,
    faction: str,
    row: dict[str, Any],
    locale: dict[str, Any],
    seen: set[tuple[str, str]],
    fallback_label: str = "",
    dedupe_by_id: bool = False,
) -> dict[str, Any] | None:
    loc = _locale_lookup(locale, name, ident) if name else ""
    if loc and _is_internal_key(loc):
        loc = ""
    raw_label = name if (name and not _is_internal_key(name)) else ""
    label = loc or fallback_label or raw_label or ("" if _is_internal_key(ident) else ident)
    if not label:
        return None
    faction_text = _faction_label(faction)
    dedupe_key = (ident, faction_text) if dedupe_by_id else (label, faction_text)
    if dedupe_key in seen:
        return None
    seen.add(dedupe_key)
    item: dict[str, Any] = {
        "id": ident,
        "name": label,
        "faction": faction_text,
    }
    _attach_point(item, row)
    _attach_outline(item, row)
    switches = _collect_switch_ids(row)
    if switches:
        item["switches"] = [{"id": sid, "name": ""} for sid in switches]
    transfer = _parse_transfer_item(row.get("transferItem") or row.get("transfer_item"))
    if transfer:
        item_name = _resolved_item_name(
            locale,
            transfer.get("name"),
            f"{transfer.get('id')} Name" if transfer.get("id") else "",
        )
        if item_name:
            transfer["name"] = item_name
        item["transfer_item"] = transfer
    return item


def _append_transits(
    out: list[dict[str, Any]],
    rows: list[Any],
    locale: dict[str, Any],
    seen: set[tuple[str, str]],
    map_lookup: dict[str, tuple[str, str]] | None = None,
) -> None:
    from app.services.tarkov.tasks_localize import MAP_BY_ID

    lookup = map_lookup or {}
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            continue
        raw_id = str(row.get("id") or "").strip()
        desc = str(row.get("description") or row.get("name") or "").strip()
        ident = f"transit:{raw_id or desc or index}"
        target_id = str(row.get("map") or "").strip()
        if isinstance(row.get("map"), dict):
            target_id = str(row["map"].get("id") or "").strip()
        target_slug = ""
        target_name = ""
        if target_id:
            slug, name = lookup.get(target_id) or MAP_BY_ID.get(target_id) or ("", "")
            target_slug = slug
            target_name = name or slug or target_id
        fallback_label = f"前往{target_name}" if target_name else "转图"
        item = _extract_point_item(
            ident=ident,
            name=desc,
            faction="transit",
            row=row,
            locale=locale,
            seen=seen,
            fallback_label=fallback_label,
            dedupe_by_id=True,
        )
        if item:
            if target_id:
                item["target_map_id"] = target_id
                item["target_map_slug"] = target_slug
                item["target_map_name"] = target_name
            cond_raw = str(row.get("conditions") or "").strip()
            if cond_raw:
                cond_loc = _locale_lookup(locale, cond_raw, cond_raw.upper(), cond_raw.lower())
                if cond_loc and not _is_internal_key(cond_loc):
                    item["conditions"] = cond_loc
                elif not _is_internal_key(cond_raw):
                    item["conditions"] = cond_raw
            out.append(item)


def _thumb_url(normalized: str) -> str:
    slug = resolve_map_slug(normalized)
    if not slug:
        return ""
    parent = VARIANT_PARENT.get(slug, slug)
    if slug in NO_THUMB_SLUGS or parent in NO_THUMB_SLUGS:
        return ""
    thumbs = load_basemap_thumbs()
    return thumbs.get(slug) or thumbs.get(parent) or ""


def _extracts(
    raw: dict[str, Any],
    locale: dict[str, Any],
    map_lookup: dict[str, tuple[str, str]] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for row in raw.get("extracts") or []:
        if not isinstance(row, dict):
            continue
        ident = str(row.get("id") or "").strip()
        name = str(row.get("name") or "").strip()
        faction = str(row.get("faction") or "").strip()
        item = _extract_point_item(
            ident=ident,
            name=name,
            faction=faction,
            row=row,
            locale=locale,
            seen=seen,
            dedupe_by_id=bool(ident),
        )
        if item:
            out.append(item)
    transits = raw.get("transits") if isinstance(raw.get("transits"), list) else []
    _append_transits(out, transits, locale, seen, map_lookup=map_lookup)
    out.sort(key=lambda r: (r.get("faction") or "", r.get("name") or ""))
    return out


def _collect_boss_switch_refs(spawn: dict[str, Any]) -> list[dict[str, str]]:
    switch_ids = _collect_switch_ids(spawn)
    switch_key = str(spawn.get("switch_id") or spawn.get("switchId") or "").strip()
    if switch_ids:
        out: list[dict[str, str]] = []
        for sid in switch_ids:
            ref: dict[str, str] = {"id": sid, "name": ""}
            if switch_key:
                ref["_switch_id"] = switch_key
            out.append(ref)
        return out
    if switch_key:
        return [{"id": "", "name": "", "_switch_id": switch_key}]
    return []


def _boss_chance_pct(raw_chance: Any) -> int:
    try:
        chance = float(raw_chance or 0)
    except (TypeError, ValueError):
        return 0
    if not math.isfinite(chance) or chance <= 0:
        return 0
    return round(chance * 100) if chance <= 1 else int(round(chance))


def _boss_pos_key(pt: dict[str, Any]) -> tuple[float, float | None, float]:
    y = pt.get("y")
    return (
        round(float(pt["x"]), 2),
        round(float(y), 2) if isinstance(y, (int, float)) and math.isfinite(y) else None,
        round(float(pt["z"]), 2),
    )


def _merge_boss_locations(
    existing_locs: list[dict[str, Any]],
    loc_by_name: dict[str, dict[str, Any]],
    loc_pos_seen: dict[str, set[tuple[float, float | None, float]]],
    incoming: list[dict[str, Any]],
) -> None:
    for loc in incoming:
        loc_name = str(loc.get("name") or "")
        chance = float(loc.get("chance") or 0)
        positions = loc.get("positions") or []
        target = loc_by_name.get(loc_name)
        if target is None:
            seen_pts: set[tuple[float, float | None, float]] = set()
            deduped: list[dict[str, Any]] = []
            for pt in positions:
                key = _boss_pos_key(pt)
                if key in seen_pts:
                    continue
                seen_pts.add(key)
                deduped.append(pt)
            target = {"name": loc_name, "chance": chance, "positions": deduped}
            loc_by_name[loc_name] = target
            loc_pos_seen[loc_name] = seen_pts
            existing_locs.append(target)
            continue
        if chance > float(target.get("chance") or 0):
            target["chance"] = chance
        seen_pts = loc_pos_seen[loc_name]
        for pt in positions:
            key = _boss_pos_key(pt)
            if key in seen_pts:
                continue
            seen_pts.add(key)
            target["positions"].append(pt)


def _format_boss_chance_label(chances: list[int]) -> str:
    positive = sorted({c for c in chances if c > 0})
    if not positive:
        return ""
    if len(positive) == 1:
        return f"{positive[0]}%"
    return f"{positive[0]}–{positive[-1]}%"


def _is_ai_pmc_boss_entry(spawn: dict[str, Any], mobs: dict[str, dict[str, Any]]) -> bool:
    mob_id = str(spawn.get("mob") or spawn.get("id") or "").strip()
    if mob_id.lower() in _AI_PMC_MOB_IDS:
        return True
    mob = mobs.get(mob_id) if isinstance(mobs.get(mob_id), dict) else {}
    norm = str((mob or {}).get("normalizedName") or "").strip().lower()
    return norm in _AI_PMC_NORMS


def _boss_spawns_by_zone(raw: dict[str, Any]) -> dict[str, list[dict[str, float | None]]] | None:
    """对齐 tarkov.dev：当 maps.spawns 存在时，按 zoneName 索引含 boss 分类的刷点坐标。"""
    spawns = raw.get("spawns")
    if not isinstance(spawns, list) or not spawns:
        return None
    by_zone: dict[str, list[dict[str, float | None]]] = {}
    for sp in spawns:
        if not isinstance(sp, dict):
            continue
        cats = {
            str(item).strip().lower() for item in (sp.get("categories") or []) if item is not None and str(item).strip()
        }
        if "boss" not in cats:
            continue
        zone = str(sp.get("zoneName") or sp.get("zone_name") or "").strip()
        if not zone:
            continue
        point = map_xyz(sp.get("position") if "position" in sp else sp)
        if point:
            by_zone.setdefault(zone, []).append(point)
    return by_zone


def _map_bosses(
    raw: dict[str, Any],
    mobs: dict[str, dict[str, Any]],
    locale: dict[str, Any],
    slugs: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    by_mob: dict[str, dict[str, Any]] = {}
    chances_by_mob: dict[str, list[int]] = {}
    locs_by_mob: dict[str, dict[str, dict[str, Any]]] = {}
    pos_seen_by_mob: dict[str, dict[str, set[tuple[float, float | None, float]]]] = {}
    spawns_by_zone = _boss_spawns_by_zone(raw)
    for spawn in raw.get("bosses") or []:
        if not isinstance(spawn, dict):
            continue
        mob_id = str(spawn.get("mob") or spawn.get("id") or "").strip()
        if not mob_id:
            continue
        switch_refs = _collect_boss_switch_refs(spawn)
        trigger = _localize_spawn_trigger(str(spawn.get("spawnTrigger") or spawn.get("spawn_trigger") or ""), locale)
        wave_pct = _boss_chance_pct(spawn.get("spawnChance"))
        wave_locs = _boss_locations(spawn, locale, spawns_by_zone=spawns_by_zone)
        existing = by_mob.get(mob_id)
        if existing is not None:
            if wave_pct > 0:
                chances_by_mob[mob_id].append(wave_pct)
            _merge_boss_locations(
                existing["locations"],
                locs_by_mob[mob_id],
                pos_seen_by_mob[mob_id],
                wave_locs,
            )
            known_sw = {(sw.get("id", ""), sw.get("_switch_id", "")) for sw in existing["switches"]}
            for ref in switch_refs:
                key = (ref.get("id", ""), ref.get("_switch_id", ""))
                if key not in known_sw:
                    known_sw.add(key)
                    existing["switches"].append(ref)
            if trigger and trigger not in existing["spawn_triggers"]:
                existing["spawn_triggers"].append(trigger)
            continue
        mob = mobs.get(mob_id) if isinstance(mobs.get(mob_id), dict) else {}
        slug = ""
        if slugs:
            slug = str(slugs.get(mob_id) or "").strip()
        if not slug:
            slug = str((mob or {}).get("normalizedName") or "").strip()
        portrait = safe_http_url((mob or {}).get("imagePortraitLink") or (mob or {}).get("portrait_link"))
        merged_locs: list[dict[str, Any]] = []
        loc_map: dict[str, dict[str, Any]] = {}
        pos_seen: dict[str, set[tuple[float, float | None, float]]] = {}
        _merge_boss_locations(merged_locs, loc_map, pos_seen, wave_locs)
        entry = {
            "id": mob_id,
            "slug": slug,
            "name": _mob_name(mob_id, mob or {}, locale),
            "kind": classify_boss_kind(mob_id, slug),
            "portrait_link": portrait,
            "spawn_chance": wave_pct,
            "spawn_chance_label": "",
            "locations": merged_locs,
            "switches": switch_refs,
            "spawn_triggers": [trigger] if trigger else [],
        }
        by_mob[mob_id] = entry
        chances_by_mob[mob_id] = [wave_pct] if wave_pct > 0 else []
        locs_by_mob[mob_id] = loc_map
        pos_seen_by_mob[mob_id] = pos_seen
        out.append(entry)
    for entry in out:
        mob_id = entry["id"]
        chances = chances_by_mob.get(mob_id) or []
        entry["spawn_chance"] = max(chances) if chances else 0
        entry["spawn_chance_label"] = _format_boss_chance_label(chances)
    out.sort(key=lambda r: (-int(r.get("spawn_chance") or 0), str(r.get("name") or "")))
    return out


def _parse_map_padlocks(rows: list[Any] | None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for index, row in enumerate(rows or []):
        if not isinstance(row, dict):
            continue
        point = map_xyz(row)
        if not point:
            continue
        ident = str(row.get("id") or "").strip() or _marker_id("padlock", index)
        out.append({"id": ident, "x": point["x"], "y": point["y"], "z": point["z"]})
    return out


def _boss_locations(
    spawn: dict[str, Any],
    locale: dict[str, Any],
    *,
    spawns_by_zone: dict[str, list[dict[str, float | None]]] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for loc in spawn.get("spawnLocations") or []:
        if not isinstance(loc, dict):
            continue
        spawn_key = str(loc.get("spawnKey") or "").strip()
        key = spawn_key or str(loc.get("name") or "").strip()
        name = _locale_lookup(locale, key) if key else ""
        label = name or str(loc.get("name") or key)
        positions: list[dict[str, float | None]] = []
        if spawns_by_zone is not None and spawn_key and spawns_by_zone:
            positions = [dict(pt) for pt in spawns_by_zone.get(spawn_key, ())]
        else:
            for raw in loc.get("positions") or []:
                point = map_xyz(raw)
                if point:
                    positions.append(point)
            if not positions:
                point = map_xyz(loc)
                if point:
                    positions.append(point)
        chance = float(loc.get("chance") or 0)
        out.append({"name": label, "chance": chance, "positions": positions})
    return out


def classify_map_spawn(
    spawn: dict[str, Any],
    *,
    boss_zone_names: set[str] | frozenset[str] | None = None,
    has_ai_pmcs: bool = False,
) -> str | None:
    """严格对齐 tarkov.dev map/index.jsx 的出生点分支顺序与优先级。

    1. categories 含 boss：若 zoneName 命中非 AI PMC 的 Boss 刷区，归属 Boss 层不重复落入 Scav；
       仅当无任何 Boss 匹配且同时含 bot + scav 时降级为 scav；
    2. PvE（has_ai_pmcs=True）且含 botpmc 但不含 bot：跳过，不误归入 Scav；
    3. categories 含 player：pmc/all -> pmc；scav -> (sniper -> sniper, 否则 scav)；
    4. categories 含 sniper -> sniper；
    5. sides 含 scav 且 categories 含 bot 或 all -> scav。
    """
    categories = {
        str(item).strip().lower() for item in (spawn.get("categories") or []) if item is not None and str(item).strip()
    }
    sides = {str(item).strip().lower() for item in (spawn.get("sides") or []) if item is not None and str(item).strip()}
    if not categories or categories == {"none"}:
        return None
    if "boss" in categories:
        zone_name = str(spawn.get("zoneName") or spawn.get("zone_name") or "").strip()
        if boss_zone_names is not None and zone_name and zone_name in boss_zone_names:
            return None
        if "bot" in categories and "scav" in sides:
            return "scav"
        return None
    if has_ai_pmcs and "botpmc" in categories and "bot" not in categories:
        return None
    if "player" in categories:
        if "pmc" in sides or "all" in sides:
            return "pmc"
        if "scav" in sides:
            return "sniper" if "sniper" in categories else "scav"
        return None
    if "sniper" in categories:
        return "sniper"
    if "scav" in sides and ({"bot", "all"} & categories):
        return "scav"
    return None


def _non_ai_pmc_boss_context(
    raw_bosses: list[Any] | None,
    mobs: dict[str, dict[str, Any]] | None,
) -> tuple[set[str], bool]:
    mobs_map = mobs if isinstance(mobs, dict) else {}
    boss_zones: set[str] = set()
    has_ai_pmcs = False
    for entry in raw_bosses or []:
        if not isinstance(entry, dict):
            continue
        if _is_ai_pmc_boss_entry(entry, mobs_map):
            has_ai_pmcs = True
            continue
        for loc in entry.get("spawnLocations") or []:
            if not isinstance(loc, dict):
                continue
            spawn_key = str(loc.get("spawnKey") or "").strip()
            if spawn_key:
                boss_zones.add(spawn_key)
    return boss_zones, has_ai_pmcs


def _parse_map_spawns(
    rows: list[Any] | None,
    *,
    raw_bosses: list[Any] | None = None,
    mobs: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    boss_zone_names, has_ai_pmcs = _non_ai_pmc_boss_context(raw_bosses, mobs)
    out: list[dict[str, Any]] = []
    for spawn in rows or []:
        if not isinstance(spawn, dict):
            continue
        kind = classify_map_spawn(
            spawn,
            boss_zone_names=boss_zone_names,
            has_ai_pmcs=has_ai_pmcs,
        )
        if kind not in SPAWN_KINDS:
            continue
        point = map_xyz(spawn.get("position") if "position" in spawn else spawn)
        if not point:
            continue
        out.append(
            {
                "kind": kind,
                "zone_name": str(spawn.get("zoneName") or spawn.get("zone_name") or ""),
                "x": point["x"],
                "y": point["y"],
                "z": point["z"],
            }
        )
    out.sort(key=lambda r: (str(r.get("kind") or ""), float(r.get("z") or 0), float(r.get("x") or 0)))
    return out


def _opt_float(raw: Any) -> float | None:
    if raw is None or raw == "" or isinstance(raw, bool):
        return None
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def _opt_bottom(raw: dict[str, Any]) -> float | None:
    """炮区 dump 把 bottom 拼成 botom。"""
    value = _opt_float(raw.get("bottom"))
    if value is not None:
        return value
    return _opt_float(raw.get("botom"))


def _parse_outline(raw: Any) -> list[dict[str, float]]:
    out: list[dict[str, float]] = []
    if not isinstance(raw, list):
        return out
    for item in raw:
        point = map_xyz(item) if isinstance(item, dict) else None
        if point:
            out.append(point)
    return out


def factory_exit_key_lock_allowed(map_slug: str, key_id: str) -> bool:
    """严格尊重上游 maps.locks，不再按硬编码地图白名单删除任何门锁。"""
    del map_slug, key_id
    return True


def _finalize_map_lock_corrections(row: dict[str, Any]) -> None:
    """严格保留上游门锁与原始坐标，不静默删除或吸附改写坐标。"""
    del row


def _project_key_lock(lock: dict[str, Any], key_id: str) -> dict[str, Any] | None:
    if not _has_xz(lock):
        return None
    return {
        "id": str(lock.get("id") or ""),
        "lock_type": str(lock.get("lock_type") or ""),
        "needs_power": bool(lock.get("needs_power")),
        "x": lock.get("x"),
        "y": lock.get("y"),
        "z": lock.get("z"),
        "top": lock.get("top"),
        "bottom": lock.get("bottom"),
        "key_id": key_id,
    }


def collect_key_lock_maps(
    payload: dict[str, Any],
    key_id: str,
) -> list[dict[str, Any]]:
    """钥匙能开的锁：按母图归组，走与地图页同一套过滤 / 吸附。"""
    return _collect_key_locks(
        parse_map_rows(payload, loot_loose=False, loot_containers=False),
        key_id,
    )


def key_lock_maps(db: Session, key_id: str) -> list[dict[str, Any]]:
    """同上，但复用进程内的 maps 解析缓存（物品详情每次都要反查门锁）。"""
    bundle = maps_bundle(db)
    return _collect_key_locks(
        [copy.deepcopy(row) for row in bundle.hub_rows],
        key_id,
    )


def _collect_key_locks(
    rows: list[dict[str, Any]],
    key_id: str,
) -> list[dict[str, Any]]:
    ident = (key_id or "").strip()
    if not ident:
        return []
    out: list[dict[str, Any]] = []
    for row in rows:
        slug = str(row.get("slug") or "").strip()
        if not slug or slug in HUB_SKIP or row.get("parent_slug"):
            continue
        _finalize_map_lock_corrections(row)
        hits: list[dict[str, Any]] = []
        for lock in row.get("locks") or []:
            if not isinstance(lock, dict):
                continue
            if str(lock.get("key_id") or "").strip() != ident:
                continue
            projected = _project_key_lock(lock, ident)
            if projected:
                hits.append(projected)
        if not hits:
            continue
        out.append(
            {
                "slug": slug,
                "name": str(row.get("name") or slug),
                "english": str(row.get("english") or ""),
                "parent_slug": "",
                "locks": hits,
            }
        )
    out.sort(key=lambda item: (str(item.get("name") or ""), str(item.get("slug") or "")))
    return out


def _has_xz(row: dict[str, Any] | None) -> bool:
    if not isinstance(row, dict):
        return False
    return row.get("x") is not None and row.get("z") is not None


def _xz_dist2(a: dict[str, Any], b: dict[str, Any]) -> float:
    return (float(a["x"]) - float(b["x"])) ** 2 + (float(a["z"]) - float(b["z"])) ** 2


def _is_hex_item_id(raw: str) -> bool:
    key = (raw or "").strip()
    return len(key) >= 20 and all(ch in "0123456789abcdef" for ch in key.lower())


def _is_blank_item_label(raw: str) -> bool:
    key = (raw or "").strip()
    if not key or _is_hex_item_id(key):
        return True
    for suffix in (" Name", " ShortName", " Description"):
        if key.endswith(suffix):
            return _is_hex_item_id(key[: -len(suffix)].strip())
    return False


def _is_locale_key(raw: str) -> bool:
    text = (raw or "").strip()
    if not text:
        return False
    if "/" in text:
        return True
    return text.endswith((" Name", " ShortName", " Description"))


def _needs_display_name(raw: str) -> bool:
    return _is_blank_item_label(raw) or _is_locale_key(raw)


def _resolved_item_name(locale: dict[str, Any], *candidates: str) -> str:
    for raw in candidates:
        text = str(raw or "").strip()
        if not text:
            continue
        loc = _locale_lookup(locale, text) if locale else ""
        if loc and not _needs_display_name(loc):
            return loc
        if _needs_display_name(text):
            continue
        return text
    return ""


def enrich_lock_keys(
    locks: list[Any],
    items_by_id: dict[str, dict[str, Any]],
    *,
    filter_unknown: bool = False,
) -> None:
    """用物品目录补门锁钥匙中文名 / 图标；目录可用且启用过滤时剔除目录中不存在的无效钥匙。"""
    kept: list[Any] = []
    for row in locks:
        if not isinstance(row, dict):
            continue
        key_id = str(row.get("key_id") or "").strip()
        if not key_id:
            if not filter_unknown:
                kept.append(row)
            continue
        item = items_by_id.get(key_id)
        if not isinstance(item, dict):
            if not filter_unknown:
                kept.append(row)
            continue
        name = str(item.get("name") or "").strip()
        short_name = str(item.get("short_name") or "").strip()
        icon = str(item.get("icon_link") or "").strip()
        if name:
            row["key_name"] = name
        if short_name:
            row["key_short_name"] = short_name
        if icon:
            row["key_icon"] = icon
        kept.append(row)
    if filter_unknown:
        locks[:] = kept


def _peek_catalog_by_id(db: Session, *, context: str) -> dict[str, dict[str, Any]] | None:
    try:
        from app.services.tarkov.catalog import peek_catalog_items

        rows = peek_catalog_items(db)
    except Exception:  # noqa: BLE001
        logger.warning("%s: items catalog unavailable", context, exc_info=True)
        return None
    return {str(item.get("id") or "").strip(): item for item in rows if isinstance(item, dict) and item.get("id")}


def _enrich_map_lock_keys(
    db: Session,
    locks: list[Any],
    *,
    catalog_by_id: dict[str, dict[str, Any]] | None = None,
) -> None:
    ids = {str(row.get("key_id") or "").strip() for row in locks if isinstance(row, dict)}
    ids.discard("")
    if not ids:
        return
    by_id = catalog_by_id if catalog_by_id is not None else _peek_catalog_by_id(db, context="map lock keys")
    if by_id is None:
        return
    enrich_lock_keys(locks, by_id, filter_unknown=bool(by_id))


def _fill_point_from_src(extract: dict[str, Any], src: dict[str, Any] | None) -> bool:
    if not src:
        return False
    point = map_xyz(src)
    if not point:
        return False
    extract["x"] = point["x"]
    extract["y"] = point["y"]
    extract["z"] = point["z"]
    if extract.get("top") is None:
        top = _opt_float(src.get("top"))
        if top is not None:
            extract["top"] = top
    if extract.get("bottom") is None:
        bottom = _opt_bottom(src)
        if bottom is not None:
            extract["bottom"] = bottom
    if not extract.get("outline"):
        outline = _parse_outline(src.get("outline"))
        if outline:
            extract["outline"] = outline
    if not extract.get("switches"):
        ids = _collect_switch_ids(src)
        if ids:
            extract["switches"] = [{"id": sid, "name": ""} for sid in ids]
    if not extract.get("transfer_item"):
        transfer = _parse_transfer_item(src.get("transferItem") or src.get("transfer_item"))
        if transfer:
            extract["transfer_item"] = transfer
    return True


def _copy_point(dst: dict[str, Any], src: dict[str, Any] | None) -> bool:
    if not isinstance(src, dict):
        return False
    changed = False
    if _has_xz(src):
        dst["x"] = src["x"]
        dst["y"] = _opt_float(src.get("y"))
        dst["z"] = src["z"]
        changed = True
    elif _fill_point_from_src(dst, src):
        changed = True
    if dst.get("top") is None:
        top = _opt_float(src.get("top"))
        if top is not None:
            dst["top"] = top
            changed = True
    if dst.get("bottom") is None:
        bottom = _opt_bottom(src)
        if bottom is not None:
            dst["bottom"] = bottom
            changed = True
    if not dst.get("outline"):
        outline = _parse_outline(src.get("outline"))
        if outline:
            dst["outline"] = outline
            changed = True
    return changed


def _attach_point(item: dict[str, Any], raw: dict[str, Any]) -> dict[str, Any]:
    point = map_xyz(raw)
    if point:
        item["x"] = point["x"]
        item["y"] = point["y"]
        item["z"] = point["z"]
    top = _opt_float(raw.get("top"))
    bottom = _opt_bottom(raw)
    if top is not None:
        item["top"] = top
    if bottom is not None:
        item["bottom"] = bottom
    return item


def _attach_outline(item: dict[str, Any], raw: dict[str, Any]) -> dict[str, Any]:
    outline = _parse_outline(raw.get("outline"))
    if outline:
        item["outline"] = outline
    return item


def _collect_switch_ids(row: dict[str, Any]) -> list[str]:
    ids: list[str] = []
    seen: set[str] = set()

    def add(raw: Any) -> None:
        ident = ""
        if isinstance(raw, str):
            ident = raw.strip()
        elif isinstance(raw, dict):
            ident = str(raw.get("id") or "").strip()
        if ident and ident not in seen:
            seen.add(ident)
            ids.append(ident)

    for item in row.get("switches") or []:
        add(item)
    add(row.get("switch"))
    return ids


def _parse_transfer_item(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    ref = _item_ref(raw.get("item"))
    ident = str(ref.get("id") or "").strip()
    if not ident:
        return None
    count = _as_int(raw.get("count"), 1) or 1
    ref["count"] = count
    return ref


def _item_ref(raw: Any) -> dict[str, str]:
    if isinstance(raw, str):
        ident = raw.strip()
        return {"id": ident, "name": "", "short_name": "", "icon_link": ""} if ident else {}
    if not isinstance(raw, dict):
        return {}
    ident = str(raw.get("id") or raw.get("_id") or "").strip()
    if not ident:
        return {}
    return {
        "id": ident,
        "name": str(raw.get("name") or ""),
        "short_name": str(raw.get("shortName") or raw.get("short_name") or ""),
        "icon_link": str(raw.get("iconLink") or raw.get("icon_link") or ""),
    }


def _localized(locale: dict[str, Any], *candidates: str) -> str:
    for raw in candidates:
        text = str(raw or "").strip()
        if not text:
            continue
        loc = _locale_lookup(locale, text) if locale else ""
        if loc:
            return loc
        return text
    return ""


_HAZARD_TYPE_LABELS = {
    "minefield": "雷区",
    "sniper": "狙击",
    "mortar": "迫击炮",
    "hazard": "危险区",
}


def _hazard_label(
    *,
    hazard_type: str,
    name: str,
    locale: dict[str, Any],
) -> str:
    loc = _localized(locale, name)
    if loc and loc.strip().lower() not in _HAZARD_TYPE_LABELS:
        return loc
    return _HAZARD_TYPE_LABELS.get(hazard_type.strip().lower(), loc or name or hazard_type or "危险区")


def _marker_id(prefix: str, *parts: Any) -> str:
    bits = [str(part).strip() for part in parts if part is not None and str(part).strip()]
    return f"{prefix}:{':'.join(bits)}" if bits else prefix


def _parse_map_locks(
    rows: list[Any] | None,
    locale: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    lang = locale or {}
    for index, row in enumerate(rows or []):
        if not isinstance(row, dict):
            continue
        key = _item_ref(row.get("key"))
        lock_type = str(row.get("lockType") or row.get("lock_type") or "").strip()
        ident = str(row.get("id") or "").strip() or _marker_id(
            "lock",
            key.get("id"),
            lock_type,
            index,
        )
        key_id = key.get("id") or ""
        key_name = _resolved_item_name(
            lang,
            key.get("name"),
            f"{key_id} Name" if key_id else "",
        )
        item = _attach_outline(
            _attach_point(
                {
                    "id": ident,
                    "lock_type": lock_type,
                    "needs_power": bool(row.get("needsPower") or row.get("needs_power")),
                    "key_id": key_id,
                    "key_name": key_name,
                    "key_short_name": key.get("short_name") or "",
                    "key_icon": key.get("icon_link") or "",
                },
                row,
            ),
            row,
        )
        out.append(item)
    return out


def _parse_map_access_keys(
    rows: list[Any] | None,
    locale: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    lang = locale or {}
    for raw in rows or []:
        ref = _item_ref(raw)
        ident = str(ref.get("id") or "").strip()
        if not ident or ident in seen:
            continue
        seen.add(ident)
        name = _resolved_item_name(
            lang,
            ref.get("name"),
            f"{ident} Name",
        )
        out.append(
            {
                "id": ident,
                "name": name,
                "short_name": ref.get("short_name") or "",
                "icon_link": safe_http_url(ref.get("icon_link")),
                "types": [],
                "handbook_ids": [],
                "count": 1,
            }
        )
    return out


def _parse_map_hazards(
    rows: list[Any] | None,
    locale: dict[str, Any] | None = None,
    *,
    default_type: str = "",
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    lang = locale or {}
    for index, row in enumerate(rows or []):
        if not isinstance(row, dict):
            continue
        hazard_type = str(row.get("hazardType") or row.get("hazard_type") or default_type or "").strip()
        name = _hazard_label(
            hazard_type=hazard_type,
            name=str(row.get("name") or ""),
            locale=lang,
        )
        ident = str(row.get("id") or "").strip() or _marker_id(
            "hazard",
            hazard_type,
            name,
            index,
        )
        out.append(
            _attach_outline(
                _attach_point(
                    {
                        "id": ident,
                        "hazard_type": hazard_type or default_type,
                        "name": name,
                    },
                    row,
                ),
                row,
            )
        )
    return out


def _parse_artillery_zones(
    artillery: Any,
    locale: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    if isinstance(artillery, dict):
        zones = artillery.get("zones")
    elif isinstance(artillery, list):
        zones = artillery
    else:
        zones = None
    return _parse_map_hazards(zones, locale, default_type="mortar")


def _parse_map_hazards_with_artillery(
    raw: dict[str, Any],
    locale: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    hazards = _parse_map_hazards(raw.get("hazards"), locale)
    seen = {(row.get("hazard_type"), row.get("x"), row.get("z")) for row in hazards if _has_xz(row)}
    for row in _parse_artillery_zones(raw.get("artillery"), locale):
        key = (row.get("hazard_type"), row.get("x"), row.get("z"))
        if _has_xz(row) and key in seen:
            continue
        hazards.append(row)
        if _has_xz(row):
            seen.add(key)
    return hazards


def _switch_target(raw: Any) -> dict[str, str]:
    if not isinstance(raw, dict):
        return {}
    name = str(raw.get("name") or raw.get("id") or "").strip()
    typename = str(raw.get("__typename") or raw.get("typename") or "").strip()
    if raw.get("faction") is not None or typename.endswith("Extract"):
        kind = "extract"
    else:
        kind = "switch"
    return {"name": name, "kind": kind}


def _parse_switch_activate(
    op: dict[str, Any],
    locale: dict[str, Any],
) -> dict[str, str] | None:
    """dump 是 extract/switch id；旧 GraphQL extras 才带 target 对象。"""
    operation = str(op.get("operation") or "").strip()
    extract_id = str(op.get("extract") or "").strip()
    switch_id = str(op.get("switch") or "").strip()
    target_raw = op.get("target")
    target_id = extract_id or switch_id
    kind = "extract" if extract_id else "switch" if switch_id else ""
    name = ""
    if isinstance(target_raw, dict):
        parsed = _switch_target(target_raw)
        name = _localized(locale, parsed.get("name"), op.get("name"))
        kind = parsed.get("kind") or kind or "switch"
        if not target_id:
            target_id = str(target_raw.get("id") or "").strip()
    elif not target_id:
        parsed = _switch_target(op)
        name = _localized(locale, parsed.get("name"), op.get("name"))
        kind = parsed.get("kind") or "switch"
    if not target_id and not name:
        return None
    out = {
        "operation": operation,
        "name": name,
        "kind": kind or "switch",
    }
    if target_id:
        out["target_id"] = target_id
    return out


def _parse_map_switches(
    rows: list[Any] | None,
    locale: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    lang = locale or {}
    for index, row in enumerate(rows or []):
        if not isinstance(row, dict):
            continue
        ident = str(row.get("id") or "").strip() or _marker_id(
            "switch",
            row.get("name"),
            index,
        )
        activated = row.get("activatedBy")
        if activated is None:
            activated = row.get("activated_by")
        activated_by = ""
        activated_by_id = str(row.get("activated_by_id") or "").strip()
        if isinstance(activated, dict):
            activated_by_id = str(activated.get("id") or activated_by_id).strip()
            activated_by = _localized(
                lang,
                activated.get("name"),
                activated_by_id,
            )
        elif isinstance(activated, str):
            activated_by = activated.strip()
            if not activated_by_id:
                activated_by_id = activated_by
        activates: list[dict[str, str]] = []
        for op in row.get("activates") or []:
            if not isinstance(op, dict):
                continue
            parsed = _parse_switch_activate(op, lang)
            if parsed:
                activates.append(parsed)
        out.append(
            _attach_outline(
                _attach_point(
                    {
                        "id": ident,
                        "name": _localized(lang, row.get("name"), ident),
                        "switch_type": str(row.get("switchType") or row.get("switch_type") or "").strip(),
                        "activated_by": activated_by,
                        "activated_by_id": activated_by_id,
                        "activates": activates,
                    },
                    row,
                ),
                row,
            )
        )
    return out


def _parse_map_stationary_weapons(
    rows: list[Any] | None,
    locale: dict[str, Any] | None = None,
    catalog: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    lang = locale or {}
    weapons = catalog or {}
    for index, row in enumerate(rows or []):
        if not isinstance(row, dict):
            continue
        weapon = _resolve_catalog_ref(
            row.get("stationaryWeapon") or row.get("stationary_weapon"),
            weapons,
        )
        weapon_id = str(weapon.get("id") or row.get("id") or "").strip()
        name = (
            _resolved_item_name(
                lang,
                weapon.get("name"),
                f"{weapon_id} Name" if weapon_id else "",
                weapon.get("shortName") or weapon.get("short_name"),
                f"{weapon_id} ShortName" if weapon_id else "",
                row.get("name"),
            )
            or "固定武器"
        )
        ident = weapon_id or _marker_id("stationary", name, index)
        out.append(_attach_point({"id": ident, "name": name}, row))
    return out


def _parse_map_btr_stops(
    rows: list[Any] | None,
    locale: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    lang = locale or {}
    for index, row in enumerate(rows or []):
        if not isinstance(row, dict):
            continue
        name = _resolved_item_name(lang, row.get("name")) or "BTR"
        ident = str(row.get("id") or "").strip() or _marker_id("btr", name, index)
        item = {"id": ident, "name": name}
        point = map_xyz(row)
        if point:
            item["x"] = point["x"]
            item["y"] = point["y"]
            item["z"] = point["z"]
        out.append(item)
    return out


def _payload_id_catalog(payload: dict[str, Any], *keys: str) -> dict[str, dict[str, Any]]:
    data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
    if not isinstance(data, dict):
        return {}
    blob = None
    for key in keys:
        blob = data.get(key)
        if blob is not None:
            break
    out: dict[str, dict[str, Any]] = {}
    if isinstance(blob, dict):
        rows = blob.values()
    elif isinstance(blob, list):
        rows = blob
    else:
        return {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        ident = str(row.get("id") or row.get("_id") or "").strip()
        if ident:
            out[ident] = row
    return out


def _loot_containers_blob(payload: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return _payload_id_catalog(payload, "lootContainers", "loot_containers")


def _stationary_weapons_blob(payload: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return _payload_id_catalog(payload, "stationaryWeapons", "stationary_weapons")


def _resolve_catalog_ref(
    raw: Any,
    catalog: dict[str, dict[str, Any]] | None,
) -> dict[str, Any]:
    ident = ""
    extra: dict[str, Any] = {}
    if isinstance(raw, str):
        ident = raw.strip()
    elif isinstance(raw, dict):
        extra = raw
        ident = str(raw.get("id") or raw.get("_id") or "").strip()
    hit = catalog.get(ident) if catalog and ident else None
    if isinstance(hit, dict):
        merged = {**hit, **{key: value for key, value in extra.items() if value not in (None, "")}}
        if ident and not merged.get("id"):
            merged["id"] = ident
        return merged
    if extra:
        return extra
    return {"id": ident} if ident else {}


def _parse_map_loot_containers(
    rows: list[Any] | None,
    locale: dict[str, Any] | None = None,
    catalog: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    lang = locale or {}
    boxes = catalog or {}
    for index, row in enumerate(rows or []):
        if not isinstance(row, dict):
            continue
        box = _resolve_catalog_ref(
            row.get("lootContainer") or row.get("loot_container") or row.get("id"),
            boxes,
        )
        container_id = str(box.get("id") or "").strip()
        normalized = str(box.get("normalizedName") or box.get("normalized_name") or "").strip()
        if _is_blank_item_label(normalized):
            normalized = ""
        name = _resolved_item_name(
            lang,
            box.get("name"),
            f"{container_id} Name" if container_id else "",
            normalized,
        )
        ident = str(row.get("id") or "").strip() or _marker_id(
            "container",
            container_id or normalized,
            index,
        )
        out.append(
            _attach_point(
                {
                    "id": ident,
                    "container_id": container_id,
                    "name": name or normalized or "容器",
                    "normalized_name": normalized,
                },
                row,
            )
        )
    return out


def _parse_loot_item_ids(raw: Any) -> list[str]:
    if isinstance(raw, str):
        ident = raw.strip()
        return [ident] if ident else []
    if isinstance(raw, dict):
        ident = str(raw.get("id") or raw.get("_id") or "").strip()
        return [ident] if ident else []
    return []


def _parse_map_loot_loose(
    rows: list[Any] | None,
    locale: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    lang = locale or {}
    for index, row in enumerate(rows or []):
        if not isinstance(row, dict):
            continue
        items: list[dict[str, Any]] = []
        seen: set[str] = set()
        for entry in row.get("items") or []:
            for ident in _parse_loot_item_ids(entry):
                if ident in seen:
                    continue
                seen.add(ident)
                name = _resolved_item_name(lang, f"{ident} Name")
                items.append(
                    {
                        "id": ident,
                        "name": "" if _needs_display_name(name) else name,
                        "short_name": "",
                        "icon_link": "",
                        "types": [],
                        "handbook_ids": [],
                    }
                )
        if not items:
            continue
        ident = str(row.get("id") or "").strip() or _marker_id("loose", index)
        out.append(_attach_point({"id": ident, "items": items}, row))
    return out


def _build_raw_switch_entries(
    raw_switches: list[Any] | None,
    switch_name: dict[str, str],
) -> list[tuple[str, str, str]]:
    out: list[tuple[str, str, str]] = []
    for raw_sw in raw_switches or []:
        if not isinstance(raw_sw, dict):
            continue
        sid = str(raw_sw.get("id") or "").strip()
        raw_name = str(raw_sw.get("name") or "").strip()
        if sid and raw_name and sid in switch_name:
            out.append((raw_name, sid, switch_name[sid]))
    return out


def _match_raw_switch_by_key(
    switch_key: str,
    raw_entries: list[tuple[str, str, str]],
) -> tuple[str, str] | None:
    key_l = switch_key.strip().lower()
    if not key_l:
        return None
    pat = re.compile(rf"^(?:switch_)?{re.escape(key_l)}(?:$|_|\s|\()")
    for raw_name, sid, localized_name in raw_entries:
        if pat.match(raw_name.strip().lower()):
            return sid, localized_name
    return None


def _link_extracts_and_switches(
    extracts: list[Any],
    switches: list[Any],
    bosses: list[Any] | None = None,
    *,
    raw_switches: list[Any] | None = None,
) -> None:
    switch_name = {
        str(row.get("id") or "").strip(): str(row.get("name") or "").strip()
        for row in switches
        if isinstance(row, dict) and str(row.get("id") or "").strip()
    }
    extract_name = {
        str(row.get("id") or "").strip(): str(row.get("name") or "").strip()
        for row in extracts
        if isinstance(row, dict) and str(row.get("id") or "").strip()
    }
    raw_switch_entries = _build_raw_switch_entries(raw_switches, switch_name)
    for sw in switches:
        if not isinstance(sw, dict):
            continue
        ab_id = str(sw.get("activated_by_id") or "").strip()
        ab = str(sw.get("activated_by") or "").strip()
        if ab_id and ab_id in switch_name:
            sw["activated_by_id"] = ab_id
            sw["activated_by"] = switch_name[ab_id] or ab or ab_id
        elif ab and ab in switch_name:
            sw["activated_by_id"] = ab
            sw["activated_by"] = switch_name[ab] or ab
        elif _is_sha1_hex(ab) or (ab_id and _is_sha1_hex(ab_id) and ab_id not in switch_name):
            sw["activated_by"] = ""
            sw["activated_by_id"] = ""
        else:
            sw["activated_by_id"] = ""
        cleaned_acts: list[dict[str, Any]] = []
        for act in sw.get("activates") or []:
            if not isinstance(act, dict):
                continue
            tid = str(act.get("target_id") or "").strip()
            if tid in extract_name:
                act["kind"] = "extract"
                act["name"] = extract_name[tid] or tid
                act["target_id"] = tid
            elif tid in switch_name:
                act["kind"] = "switch"
                act["name"] = switch_name[tid] or tid
                act["target_id"] = tid
            else:
                if not str(act.get("name") or "").strip():
                    act["name"] = tid
                act["target_id"] = "" if _is_sha1_hex(tid) else tid
            act_name = str(act.get("name") or "").strip()
            if not act_name or _is_sha1_hex(act_name):
                continue
            cleaned_acts.append(act)
        if "activates" in sw:
            sw["activates"] = cleaned_acts
    for target in (*extracts, *(bosses or [])):
        if not isinstance(target, dict):
            continue
        raw_list = target.get("switches")
        if not isinstance(raw_list, list):
            continue
        linked: list[dict[str, str]] = []
        seen_ids: set[str] = set()
        for item in raw_list:
            if not isinstance(item, dict):
                continue
            sid = str(item.get("id") or "").strip()
            sw_key = str(item.get("_switch_id") or "").strip()
            existing_name = str(item.get("name") or "").strip()
            resolved_id = ""
            resolved_name = ""
            if sid and sid in switch_name:
                resolved_id = sid
                resolved_name = switch_name[sid]
            elif sw_key and raw_switch_entries:
                hit = _match_raw_switch_by_key(sw_key, raw_switch_entries)
                if hit is not None:
                    resolved_id, resolved_name = hit
            elif sid and existing_name and not _is_sha1_hex(existing_name):
                resolved_id = sid
                resolved_name = existing_name
            elif sid and not _is_sha1_hex(sid):
                resolved_id = sid
                resolved_name = sid
            if not resolved_id or not resolved_name or _is_sha1_hex(resolved_name):
                continue
            if resolved_id in seen_ids:
                continue
            seen_ids.add(resolved_id)
            linked.append({"id": resolved_id, "name": resolved_name})
        target["switches"] = linked


def _fill_item_refs(
    refs: list[Any],
    catalog: dict[str, dict[str, Any]],
) -> None:
    for ref in refs:
        if not isinstance(ref, dict):
            continue
        ident = str(ref.get("id") or "").strip()
        item = catalog.get(ident) if ident else None
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if name and _needs_display_name(str(ref.get("name") or "")):
            ref["name"] = name
        short = str(item.get("short_name") or "").strip()
        if short and not str(ref.get("short_name") or "").strip():
            ref["short_name"] = short
        icon = str(item.get("icon_link") or "").strip()
        if icon and not str(ref.get("icon_link") or "").strip():
            ref["icon_link"] = icon
        types = item.get("types")
        if isinstance(types, list) and not ref.get("types"):
            ref["types"] = [str(t) for t in types if t is not None and str(t).strip()]
        handbook = item.get("handbook_ids")
        if isinstance(handbook, list) and not ref.get("handbook_ids"):
            ref["handbook_ids"] = [str(cid).strip() for cid in handbook if cid is not None and str(cid).strip()]


def _collect_map_item_refs(row: dict[str, Any]) -> list[dict[str, Any]]:
    refs: list[dict[str, Any]] = []
    for key_ref in row.get("access_keys") or []:
        if isinstance(key_ref, dict):
            refs.append(key_ref)
    for extract in row.get("extracts") or []:
        if not isinstance(extract, dict):
            continue
        transfer = extract.get("transfer_item")
        if isinstance(transfer, dict):
            refs.append(transfer)
    for loose in row.get("loot_loose") or []:
        if not isinstance(loose, dict):
            continue
        for item in loose.get("items") or []:
            if isinstance(item, dict):
                refs.append(item)
    return refs


def _enrich_map_item_refs(
    db: Session,
    row: dict[str, Any],
    *,
    catalog_by_id: dict[str, dict[str, Any]] | None = None,
) -> dict[str, dict[str, Any]] | None:
    refs = _collect_map_item_refs(row)
    if not refs:
        return catalog_by_id
    by_id = catalog_by_id if catalog_by_id is not None else _peek_catalog_by_id(db, context="map item refs")
    if by_id is None:
        return None
    _fill_item_refs(refs, by_id)
    if by_id and isinstance(row.get("loot_loose"), list):
        filtered_loose: list[dict[str, Any]] = []
        for loose in row["loot_loose"]:
            if not isinstance(loose, dict):
                continue
            valid_items = [
                item
                for item in (loose.get("items") or [])
                if isinstance(item, dict) and str(item.get("id") or "").strip() in by_id
            ]
            if valid_items:
                filtered_loose.append({**loose, "items": valid_items})
        row["loot_loose"] = filtered_loose
    return by_id


def slim_loot_loose_item(item: dict[str, Any]) -> dict[str, Any]:
    """散落物条目：id + 名称 + handbook（图层筛选）；图标走 CDN，不回 icon_link。"""
    handbook = item.get("handbook_ids") if isinstance(item.get("handbook_ids"), list) else []
    return {
        "id": str(item.get("id") or "").strip(),
        "name": str(item.get("name") or "").strip(),
        "short_name": str(item.get("short_name") or "").strip(),
        "handbook_ids": [str(cid).strip() for cid in handbook if cid is not None and str(cid).strip()],
    }


def slim_loot_loose_layer(rows: list[Any] | None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        items = [
            slim_loot_loose_item(item)
            for item in (row.get("items") or [])
            if isinstance(item, dict) and str(item.get("id") or "").strip()
        ]
        out.append({**row, "items": items})
    return out


def clean_handbook_category_label(raw: str) -> str:
    """清理 BSG 官方译文里的 `[!]` 新分类标记，避免污染筛选栏文案。"""
    cleaned = _BSG_NEW_TAG_RE.sub(" ", str(raw or "")).strip()
    return re.sub(r"\s{2,}", " ", cleaned)


def _handbook_category_display_name(
    cat_id: str,
    meta: dict[str, Any],
    locale: dict[str, Any],
) -> str:
    override = LOOT_LOOSE_CATEGORY_LABEL_OVERRIDES.get(cat_id)
    if override:
        return override
    placeholder = f"{cat_id} Name"
    for key in (placeholder, cat_id):
        loc = locale.get(key)
        if isinstance(loc, str):
            text = clean_handbook_category_label(loc)
            if text and text not in {cat_id, placeholder}:
                return text
    raw_name = clean_handbook_category_label(str(meta.get("name") or ""))
    if raw_name and raw_name not in {cat_id, placeholder}:
        return raw_name
    return str(meta.get("normalizedName") or meta.get("normalized_name") or "").strip()


def build_loot_loose_categories(
    loot_loose_rows: list[Any] | None,
    handbook_categories: dict[str, Any] | None,
    locale: dict[str, Any] | None = None,
) -> list[dict[str, str]]:
    """从当前地图散落物引用的 handbook_ids + 上游 handbookCategories 树，提取动态分类元数据（含父链）。"""
    cats_map = handbook_categories if isinstance(handbook_categories, dict) else {}
    lang = locale if isinstance(locale, dict) else {}

    referenced: set[str] = set()
    for row in loot_loose_rows or []:
        if not isinstance(row, dict):
            continue
        for item in row.get("items") or []:
            if not isinstance(item, dict):
                continue
            for raw_cid in item.get("handbook_ids") or []:
                cid = str(raw_cid or "").strip()
                if cid:
                    referenced.add(cid)

    # 沿 parent 链补全祖先节点，让前端能准确区分 depth=1 / depth=2 / depth=3（避免把钥匙按地图拆碎）。
    wanted: set[str] = set()
    queue = list(referenced)
    while queue:
        cid = queue.pop()
        if not cid or cid in wanted:
            continue
        wanted.add(cid)
        meta = cats_map.get(cid)
        if not isinstance(meta, dict):
            continue
        parent = str(meta.get("parent") or meta.get("parent_id") or "").strip()
        if parent and parent not in wanted:
            queue.append(parent)

    out: list[dict[str, str]] = []
    for cid in sorted(wanted):
        meta = cats_map.get(cid) if isinstance(cats_map.get(cid), dict) else {}
        name = _handbook_category_display_name(cid, meta, lang)
        parent_id = str(meta.get("parent") or meta.get("parent_id") or "").strip()
        normalized_name = str(meta.get("normalizedName") or meta.get("normalized_name") or "").strip()
        icon_link = safe_http_url(meta.get("imageLink") or meta.get("image_link"))
        if not (name or parent_id or normalized_name or icon_link):
            continue
        out.append(
            {
                "id": cid,
                "name": name,
                "parent_id": parent_id,
                "normalized_name": normalized_name,
                "icon_link": icon_link,
            }
        )
    return out


def _resolve_loot_loose_categories(
    db: Session,
    loot_loose_rows: list[Any] | None,
) -> list[dict[str, str]]:
    if not loot_loose_rows:
        return []
    handbook_cats: dict[str, Any] = {}
    locale: dict[str, Any] = {}
    try:
        from app.services.tarkov.catalog import peek_items_index

        index = peek_items_index(db)
        if index is not None:
            handbook_cats = index.catalogs[1] if len(index.catalogs) > 1 else {}
            locale = index.locale
    except Exception:  # noqa: BLE001
        logger.warning("map loot loose categories: items index unavailable", exc_info=True)
    return build_loot_loose_categories(loot_loose_rows, handbook_cats, locale)


def parse_map_rows(
    payload: dict[str, Any],
    *,
    loot_loose: bool = True,
    loot_containers: bool = True,
    only_slugs: set[str] | None = None,
) -> list[dict[str, Any]]:
    locale = payload.get("locale") if isinstance(payload.get("locale"), dict) else {}
    maps = _maps_blob(payload)
    mobs = _mobs_blob(payload)
    container_catalog = _loot_containers_blob(payload) if loot_containers else {}
    weapon_catalog = _stationary_weapons_blob(payload)
    slugs = assign_boss_slugs(_spawn_mobs(maps, mobs))
    map_lookup: dict[str, tuple[str, str]] = {}
    for mk, mr in maps.items():
        if not isinstance(mr, dict):
            continue
        mid = str(mr.get("id") or mk).strip()
        mslug = str(mr.get("normalizedName") or mk).strip()
        if mid:
            map_lookup[mid] = (mslug, _map_zh(mr, locale))
    rows: list[dict[str, Any]] = []
    for key, raw in maps.items():
        if not isinstance(raw, dict):
            continue
        slug = str(raw.get("normalizedName") or key or "").strip()
        if not slug:
            continue
        if only_slugs is not None:
            resolved = resolve_map_slug(slug) or slug
            if slug not in only_slugs and resolved not in only_slugs:
                continue
        duration = _as_int(raw.get("raidDuration"), 0) or 0
        parent_slug = VARIANT_PARENT.get(slug, "")
        rows.append(
            {
                "id": str(raw.get("id") or key),
                "slug": slug,
                "name": _map_zh(raw, locale),
                "english": slug.replace("-", " ").title(),
                "description": _locale_lookup(
                    locale,
                    f"{raw.get('id')} Description",
                    str(raw.get("description") or ""),
                )
                or "",
                "wiki_link": safe_http_url(raw.get("wiki")),
                "raid_duration": duration,
                "players": str(raw.get("players") or ""),
                "min_player_level": _as_int(raw.get("minPlayerLevel"), 0) or 0,
                "max_player_level": _as_int(raw.get("maxPlayerLevel"), 0) or 0,
                "access_keys": _parse_map_access_keys(
                    raw.get("accessKeys") or raw.get("access_keys"),
                    locale,
                ),
                "access_keys_min_player_level": _as_int(
                    raw.get("accessKeysMinPlayerLevel") or raw.get("access_keys_min_player_level"),
                    0,
                )
                or 0,
                "thumb_link": _thumb_url(slug),
                "parent_slug": parent_slug,
                "extracts": _extracts(raw, locale, map_lookup=map_lookup),
                "bosses": _map_bosses(raw, mobs, locale, slugs),
                "spawns": _parse_map_spawns(raw.get("spawns"), raw_bosses=raw.get("bosses"), mobs=mobs),
                "locks": _parse_map_locks(raw.get("locks"), locale),
                "padlocks": _parse_map_padlocks(raw.get("padlocks")),
                "hazards": _parse_map_hazards_with_artillery(raw, locale),
                "switches": _parse_map_switches(raw.get("switches"), locale),
                "stationary_weapons": _parse_map_stationary_weapons(
                    raw.get("stationaryWeapons") or raw.get("stationary_weapons"),
                    locale,
                    weapon_catalog,
                ),
                "btr_stops": _parse_map_btr_stops(
                    raw.get("btrStops") or raw.get("btr_stops"),
                    locale,
                ),
                "loot_containers": (
                    _parse_map_loot_containers(
                        raw.get("lootContainers") or raw.get("loot_containers"),
                        locale,
                        container_catalog,
                    )
                    if loot_containers
                    else []
                ),
                "loot_loose": (
                    _parse_map_loot_loose(
                        raw.get("lootLoose") or raw.get("loot_loose"),
                        locale,
                    )
                    if loot_loose
                    else []
                ),
            }
        )
        _link_extracts_and_switches(
            rows[-1]["extracts"],
            rows[-1]["switches"],
            rows[-1]["bosses"],
            raw_switches=raw.get("switches"),
        )
        _finalize_map_lock_corrections(rows[-1])
    rows.sort(key=lambda r: (str(r.get("name") or ""), str(r.get("slug") or "")))
    return rows


def _find_map(rows: list[dict[str, Any]], slug: str) -> dict[str, Any] | None:
    key = resolve_map_slug(slug)
    if not key:
        return None
    for row in rows:
        if str(row.get("slug") or "") == key:
            return row
    lowered = key.lower()
    for row in rows:
        if str(row.get("id") or "").lower() == lowered:
            return row
        if str(row.get("slug") or "").replace("-", "") == lowered.replace("-", ""):
            return row
    return None


def maps_cache_token(db: Session) -> str:
    """maps raw、locale synced_at 与投影版本，给图鉴 ETag 用；不解析 dump。"""
    from app.services.tarkov import upstream as upstream_svc

    row = get_maps_raw(db)
    synced = row.synced_at.isoformat() if row is not None and row.synced_at is not None else ""
    locale_at = upstream_svc.locale_synced(db, "maps")
    base = f"{synced}|{locale_at}" if locale_at else synced
    return f"{base}|{_MAPS_CACHE_VER}" if base else _MAPS_CACHE_VER


def maps_items_cache_token(db: Session) -> str:
    """地图详情与散落物接口 ETag：同时纳入 items raw / items_zh，避免仅更新物品或手册分类时命中旧 304。"""
    from app.services.tarkov import items as items_svc
    from app.services.tarkov import upstream as upstream_svc
    from app.services.tarkov.parse_cache import PARSE_REV

    base = maps_cache_token(db)
    try:
        _src, items_synced, _note = items_svc.items_raw_header(db)
    except Exception:  # noqa: BLE001
        items_synced = ""
    items_locale = upstream_svc.locale_synced(db, "items")
    return f"{base}|{items_synced or ''}|{items_locale}|{PARSE_REV}"


_HUB_FIELDS = (
    "id",
    "slug",
    "name",
    "english",
    "raid_duration",
    "players",
    "thumb_link",
    "parent_slug",
    "min_player_level",
    "max_player_level",
)


def list_maps(db: Session) -> dict[str, Any]:
    bundle = maps_bundle(db)
    hub = [
        {key: r.get(key) for key in _HUB_FIELDS}
        for r in bundle.hub_rows
        if r.get("slug") not in HUB_SKIP and not r.get("parent_slug")
    ]
    return {
        "items": hub,
        "map_count": len(hub),
        "source": bundle.source,
        "synced_at": bundle.synced_at,
        "note": bundle.note,
    }


def _attach_map_loot_layers(
    db: Session,
    bundle: MapsBundle,
    row: dict[str, Any],
    *,
    loot_loose: bool,
    loot_containers: bool,
) -> dict[str, dict[str, Any]] | None:
    map_slug = str(row.get("slug") or "")
    if map_slug and (loot_loose or loot_containers):
        loot_row = bundle.loot_row(map_slug, loot_loose=loot_loose, loot_containers=loot_containers)
        if loot_row is not None:
            if loot_loose:
                row["loot_loose"] = loot_row.get("loot_loose") or []
            if loot_containers:
                row["loot_containers"] = loot_row.get("loot_containers") or []
    if not loot_loose:
        row["loot_loose"] = []
    if not loot_containers:
        row["loot_containers"] = []
    catalog_by_id = _enrich_map_item_refs(db, row)
    if loot_loose:
        row["loot_loose"] = slim_loot_loose_layer(
            row.get("loot_loose") if isinstance(row.get("loot_loose"), list) else []
        )
        row["loot_loose_categories"] = _resolve_loot_loose_categories(db, row["loot_loose"])
    else:
        row["loot_loose_categories"] = []
    return catalog_by_id


def get_map_detail(
    db: Session,
    slug: str,
    *,
    loot_loose: bool = False,
    loot_containers: bool = False,
) -> dict[str, Any]:
    key = resolve_map_slug(slug)
    if not key:
        raise TarkovBossesError("地图 slug 无效")
    bundle = maps_bundle(db)
    row = bundle.hub(key)
    if row is None:
        raise TarkovBossesError(f"未找到地图: {slug}")
    parent = row.get("parent_slug") or row.get("slug")
    variants = [
        {
            "slug": v.get("slug") or "",
            "name": v.get("name") or "",
            "raid_duration": v.get("raid_duration") or 0,
            "players": v.get("players") or "",
        }
        for v in bundle.hub_rows
        if v.get("parent_slug") == parent and v.get("slug") != row.get("slug")
    ]
    catalog_by_id = _attach_map_loot_layers(
        db,
        bundle,
        row,
        loot_loose=loot_loose,
        loot_containers=loot_containers,
    )
    locks = row.get("locks") if isinstance(row.get("locks"), list) else []
    _enrich_map_lock_keys(db, locks, catalog_by_id=catalog_by_id)
    return {
        **row,
        "variants": variants,
        "source": bundle.source,
        "synced_at": bundle.synced_at,
        "note": bundle.note,
    }


def get_map_loot_layers(
    db: Session,
    slug: str,
    *,
    loot_loose: bool = False,
    loot_containers: bool = False,
) -> dict[str, Any]:
    key = resolve_map_slug(slug)
    if not key:
        raise TarkovBossesError("地图 slug 无效")
    bundle = maps_bundle(db)
    empty = {
        "loot_loose": [],
        "loot_loose_categories": [],
        "loot_containers": [],
        "source": bundle.source,
        "synced_at": bundle.synced_at,
        "note": bundle.note,
    }
    if not loot_loose and not loot_containers:
        return empty
    row = bundle.loot_row(key, loot_loose=loot_loose, loot_containers=loot_containers)
    if row is None:
        raise TarkovBossesError(f"未找到地图: {slug}")
    if not loot_loose:
        row["loot_loose"] = []
    if not loot_containers:
        row["loot_containers"] = []
    _enrich_map_item_refs(db, row)
    loot_loose_categories: list[dict[str, str]] = []
    if loot_loose:
        row["loot_loose"] = slim_loot_loose_layer(
            row.get("loot_loose") if isinstance(row.get("loot_loose"), list) else []
        )
        loot_loose_categories = _resolve_loot_loose_categories(db, row["loot_loose"])
    return {
        "loot_loose": row.get("loot_loose") or [],
        "loot_loose_categories": loot_loose_categories,
        "loot_containers": row.get("loot_containers") or [],
        "source": bundle.source,
        "synced_at": bundle.synced_at,
        "note": bundle.note,
    }
