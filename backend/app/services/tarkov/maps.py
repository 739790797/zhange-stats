"""逃离塔科夫地图：读 tarkov_maps_raws 投影目录/详情（不另存一份）。"""

from __future__ import annotations

import copy
import logging
import math
import re
import threading
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.orm import Session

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

VARIANT_PARENT: dict[str, str] = {
    "night-factory": "factory",
    "the-lab-dark": "the-lab",
    "ground-zero-21": "ground-zero",
    "ground-zero-tutorial": "ground-zero",
}

HUB_SKIP = {"ground-zero-tutorial", "openworld", "transits"}
# assets.tarkov.dev 尚无 SVG 或瓦片的新地图，避免拼接 404 缩略图。
NO_THUMB_SLUGS: frozenset[str] = frozenset({"end-of-the-line"})

# 工厂紧急出口钥匙：dump 把门 transform 落在医疗帐篷南侧空地，
# 实际开的是南墙「医疗帐篷大门」（Gate m）。只吸附这一扇，不动地窖/办公室。
FACTORY_EXIT_KEY_ID = "5448ba0b4bdc2d02308b456c"
# 游戏车辆预制体把这把钥匙当成默认 KeyId。json.tarkov.dev 原样抽出，
# 全库只有这一把钥匙跨 4+ 张图：门只在工厂/海关，其余全是 trunk。
# 百科实机：工厂门、海关门、立交桥/海岸线油罐车。灯塔/街区/零号的 trunk 丢掉。
FACTORY_EXIT_KEY_MAPS = frozenset({"factory", "customs", "interchange", "shoreline"})
_FACTORY_MED_GATE_EXTRACT_IDS = frozenset({"7bb46d641d59983a58440a7a58d65933d981c211"})
_FACTORY_MED_GATE_EXTRACT_NAMES = frozenset({"gate m", "医疗帐篷大门"})
_FACTORY_MED_GATE_SNAP_MIN_M = 8.0
_FACTORY_MED_GATE_SNAP_MAX_M = 40.0

# 对齐 tarkov.dev map/index.jsx Spawns：PMC / Scav / 狙击 Scav（Boss 用 bosses.locations）。
SPAWN_KINDS = ("pmc", "scav", "sniper")

# maps raw 单份 ~8.6MB：按表头（synced_at）缓存解析结果，避免重复解码与重解析。
# MapsBundle 会保留已解码 payload、目录投影行，并按地图惰性缓存 loot 行。
_MAPS_CACHE_VER = "maps-bundle-v3"
_bundle_cache: ModeCache["MapsBundle"] = ModeCache()
_bundle_build_lock = threading.Lock()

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


# tarkov.dev /maps/{slug}_thumb.jpg 已被 SPA 路由吞成 HTML；改用 assets 上的 svg/瓦片。
MAP_THUMB_ASSETS: dict[str, str] = {
    "customs": "https://assets.tarkov.dev/maps/svg/Customs.svg",
    "factory": "https://assets.tarkov.dev/maps/svg/Factory.svg",
    "ground-zero": "https://assets.tarkov.dev/maps/svg/GroundZero.svg",
    "interchange": "https://assets.tarkov.dev/maps/svg/Interchange.svg",
    "lighthouse": "https://assets.tarkov.dev/maps/svg/Lighthouse.svg",
    "reserve": "https://assets.tarkov.dev/maps/svg/Reserve.svg",
    "shoreline": "https://assets.tarkov.dev/maps/svg/Shoreline.svg",
    "streets-of-tarkov": "https://assets.tarkov.dev/maps/svg/StreetsOfTarkov.svg",
    "terminal": "https://assets.tarkov.dev/maps/svg/Terminal.svg",
    "woods": "https://assets.tarkov.dev/maps/svg/Woods.svg",
    "the-lab": "https://assets.tarkov.dev/maps/labs_v4/1st/0/0/0.png",
    "the-labyrinth": "https://assets.tarkov.dev/maps/labyrinth/main/0/0/0.png",
    "icebreaker": "https://assets.tarkov.dev/maps/icebreaker/06_infirmary/0/0/0.png",
}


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
    seen: set[str],
) -> dict[str, Any] | None:
    loc = _locale_lookup(locale, name, ident) if name else ""
    label = loc or name or ident
    if not label or label in seen:
        return None
    seen.add(label)
    item: dict[str, Any] = {
        "id": ident,
        "name": label,
        "faction": _faction_label(faction),
    }
    _attach_point(item, row)
    _attach_outline(item, row)
    switches = _collect_switch_ids(row)
    if switches:
        item["switches"] = [{"id": sid, "name": ""} for sid in switches]
    transfer = _parse_transfer_item(row.get("transferItem") or row.get("transfer_item"))
    if transfer:
        name = _resolved_item_name(
            locale,
            transfer.get("name"),
            f"{transfer.get('id')} Name" if transfer.get("id") else "",
        )
        if name:
            transfer["name"] = name
        item["transfer_item"] = transfer
    return item


def _append_transits(
    out: list[dict[str, Any]],
    rows: list[Any],
    locale: dict[str, Any],
    seen: set[str],
    map_lookup: dict[str, tuple[str, str]] | None = None,
) -> None:
    from app.services.tarkov.tasks_localize import MAP_BY_ID

    lookup = map_lookup or {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        raw_id = str(row.get("id") or "").strip()
        desc = str(row.get("description") or row.get("name") or "").strip()
        ident = f"transit:{raw_id or desc}"
        item = _extract_point_item(
            ident=ident,
            name=desc,
            faction="transit",
            row=row,
            locale=locale,
            seen=seen,
        )
        if item:
            target_id = str(row.get("map") or "").strip()
            if isinstance(row.get("map"), dict):
                target_id = str(row["map"].get("id") or "").strip()
            if target_id:
                slug, name = lookup.get(target_id) or MAP_BY_ID.get(target_id) or ("", "")
                item["target_map_id"] = target_id
                item["target_map_slug"] = slug
                item["target_map_name"] = name or slug or target_id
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
    slug = VARIANT_PARENT.get(slug, slug)
    if slug in NO_THUMB_SLUGS:
        return ""
    if slug in MAP_THUMB_ASSETS:
        return MAP_THUMB_ASSETS[slug]
    pascal = "".join(part.capitalize() for part in slug.split("-") if part)
    if not pascal:
        return ""
    return f"https://assets.tarkov.dev/maps/svg/{pascal}.svg"


def _extracts(
    raw: dict[str, Any],
    locale: dict[str, Any],
    map_lookup: dict[str, tuple[str, str]] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in raw.get("extracts") or []:
        if not isinstance(row, dict):
            continue
        ident = str(row.get("id") or "").strip()
        name = str(row.get("name") or "").strip()
        item = _extract_point_item(
            ident=ident,
            name=name,
            faction=str(row.get("faction") or ""),
            row=row,
            locale=locale,
            seen=seen,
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


def _map_bosses(
    raw: dict[str, Any],
    mobs: dict[str, dict[str, Any]],
    locale: dict[str, Any],
    slugs: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    by_mob: dict[str, dict[str, Any]] = {}
    for spawn in raw.get("bosses") or []:
        if not isinstance(spawn, dict):
            continue
        mob_id = str(spawn.get("mob") or spawn.get("id") or "").strip()
        if not mob_id:
            continue
        switch_refs = _collect_boss_switch_refs(spawn)
        trigger = _localize_spawn_trigger(str(spawn.get("spawnTrigger") or spawn.get("spawn_trigger") or ""), locale)
        existing = by_mob.get(mob_id)
        if existing is not None:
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
        chance = float(spawn.get("spawnChance") or 0)
        entry = {
            "id": mob_id,
            "slug": slug,
            "name": _mob_name(mob_id, mob or {}, locale),
            "kind": classify_boss_kind(mob_id, slug),
            "spawn_chance": round(chance * 100) if chance <= 1 else int(chance),
            "locations": _boss_locations(spawn, locale),
            "switches": switch_refs,
            "spawn_triggers": [trigger] if trigger else [],
        }
        by_mob[mob_id] = entry
        out.append(entry)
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


def _boss_locations(spawn: dict[str, Any], locale: dict[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for loc in spawn.get("spawnLocations") or []:
        if not isinstance(loc, dict):
            continue
        key = str(loc.get("spawnKey") or loc.get("name") or "").strip()
        name = _locale_lookup(locale, key) if key else ""
        label = name or str(loc.get("name") or key)
        positions: list[dict[str, float]] = []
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


def classify_map_spawn(spawn: dict[str, Any]) -> str | None:
    """把 maps dump 的 spawn 归到 pmc / scav / sniper；boss 仍走 bosses.locations。"""
    categories = {
        str(item).strip().lower() for item in (spawn.get("categories") or []) if item is not None and str(item).strip()
    }
    sides = {str(item).strip().lower() for item in (spawn.get("sides") or []) if item is not None and str(item).strip()}
    if "boss" in categories:
        return None
    if "player" in categories and ("pmc" in sides or "all" in sides):
        return "pmc"
    if "sniper" in categories:
        return "sniper"
    if "scav" in sides and ("bot" in categories or "all" in categories):
        return "scav"
    return None


def _parse_map_spawns(rows: list[Any] | None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for spawn in rows or []:
        if not isinstance(spawn, dict):
            continue
        kind = classify_map_spawn(spawn)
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
    """工厂紧急出口钥匙只挂在真实能开的图上，不跟 dump 的通用车辆锁走。"""
    if (key_id or "").strip() != FACTORY_EXIT_KEY_ID:
        return True
    resolved = resolve_map_slug(map_slug)
    parent = VARIANT_PARENT.get(resolved, resolved)
    return parent in FACTORY_EXIT_KEY_MAPS


def _lock_key_id(row: dict[str, Any]) -> str:
    key_id = str(row.get("key_id") or "").strip()
    if key_id:
        return key_id
    raw = row.get("key")
    if isinstance(raw, dict):
        return str(raw.get("id") or "").strip()
    return str(raw or "").strip()


def _filter_factory_exit_key_locks(map_slug: str, locks: list[Any]) -> list[Any]:
    out: list[Any] = []
    for row in locks or []:
        if not isinstance(row, dict):
            out.append(row)
            continue
        if factory_exit_key_lock_allowed(map_slug, _lock_key_id(row)):
            out.append(row)
    return out


def _finalize_map_lock_corrections(row: dict[str, Any]) -> None:
    """过滤默认车辆锁、吸附工厂医疗帐篷门。"""
    slug = str(row.get("slug") or "")
    row["locks"] = _filter_factory_exit_key_locks(
        slug,
        row.get("locks") if isinstance(row.get("locks"), list) else [],
    )
    _snap_factory_exit_med_gate_lock(row)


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


def _is_factory_med_gate_extract(row: dict[str, Any]) -> bool:
    ident = str(row.get("id") or "").strip()
    if ident in _FACTORY_MED_GATE_EXTRACT_IDS:
        return True
    return str(row.get("name") or "").strip().lower() in _FACTORY_MED_GATE_EXTRACT_NAMES


def _snap_factory_exit_med_gate_lock(row: dict[str, Any]) -> None:
    """把误落在帐篷空地的紧急出口锁吸到医疗帐篷大门撤离点。"""
    if str(row.get("slug") or "") not in {"factory", "night-factory"}:
        return
    extracts = row.get("extracts") if isinstance(row.get("extracts"), list) else []
    gate = next(
        (item for item in extracts if isinstance(item, dict) and _has_xz(item) and _is_factory_med_gate_extract(item)),
        None,
    )
    if not gate:
        return
    candidates: list[dict[str, Any]] = []
    for lock in row.get("locks") or []:
        if not isinstance(lock, dict) or not _has_xz(lock):
            continue
        if str(lock.get("key_id") or "") != FACTORY_EXIT_KEY_ID:
            continue
        candidates.append(lock)
    if not candidates:
        return
    nearest = min(candidates, key=lambda item: _xz_dist2(item, gate))
    dist2 = _xz_dist2(nearest, gate)
    if dist2 <= _FACTORY_MED_GATE_SNAP_MIN_M**2:
        return
    if dist2 > _FACTORY_MED_GATE_SNAP_MAX_M**2:
        return
    nearest["x"] = gate["x"]
    nearest["z"] = gate["z"]
    if gate.get("y") is not None:
        nearest["y"] = gate["y"]
    if nearest.get("top") is None and gate.get("top") is not None:
        nearest["top"] = gate["top"]
    if nearest.get("bottom") is None and gate.get("bottom") is not None:
        nearest["bottom"] = gate["bottom"]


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
) -> None:
    """用物品目录补门锁钥匙中文名 / 图标。"""
    for row in locks:
        if not isinstance(row, dict):
            continue
        key_id = str(row.get("key_id") or "").strip()
        if not key_id:
            continue
        item = items_by_id.get(key_id)
        if not isinstance(item, dict):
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


def _enrich_map_lock_keys(db: Session, locks: list[Any]) -> None:
    ids = {str(row.get("key_id") or "").strip() for row in locks if isinstance(row, dict)}
    ids.discard("")
    if not ids:
        return
    try:
        from app.services.tarkov.catalog import peek_catalog_items

        rows = peek_catalog_items(db)
    except Exception:  # noqa: BLE001
        logger.warning("map lock keys: items catalog unavailable", exc_info=True)
        return
    by_id = {str(item.get("id") or "").strip(): item for item in rows if isinstance(item, dict) and item.get("id")}
    enrich_lock_keys(locks, by_id)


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
}


def _hazard_label(
    *,
    hazard_type: str,
    name: str,
    locale: dict[str, Any],
) -> str:
    loc = _localized(locale, name)
    if loc:
        return loc
    return _HAZARD_TYPE_LABELS.get(hazard_type, name or hazard_type or "危险区")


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
        item = _attach_point(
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
        )
        out.append(item)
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
        if isinstance(activated, dict):
            activated_by = _localized(
                lang,
                activated.get("name"),
                activated.get("id"),
            )
        elif isinstance(activated, str):
            activated_by = activated.strip()
        activates: list[dict[str, str]] = []
        for op in row.get("activates") or []:
            if not isinstance(op, dict):
                continue
            parsed = _parse_switch_activate(op, lang)
            if parsed:
                activates.append(parsed)
        out.append(
            _attach_point(
                {
                    "id": ident,
                    "name": _localized(lang, row.get("name"), ident),
                    "switch_type": str(row.get("switchType") or row.get("switch_type") or "").strip(),
                    "activated_by": activated_by,
                    "activates": activates,
                },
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
        ab = str(sw.get("activated_by") or "").strip()
        if ab and ab in switch_name:
            sw["activated_by"] = switch_name[ab] or ab
        elif _is_sha1_hex(ab):
            sw["activated_by"] = ""
        cleaned_acts: list[dict[str, Any]] = []
        for act in sw.get("activates") or []:
            if not isinstance(act, dict):
                continue
            tid = str(act.get("target_id") or "").strip()
            if tid in extract_name:
                act["kind"] = "extract"
                act["name"] = extract_name[tid] or tid
            elif tid in switch_name:
                act["kind"] = "switch"
                act["name"] = switch_name[tid] or tid
            elif not str(act.get("name") or "").strip():
                act["name"] = tid
            act.pop("target_id", None)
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


def _enrich_map_item_refs(db: Session, row: dict[str, Any]) -> None:
    refs = _collect_map_item_refs(row)
    if not refs:
        return
    try:
        from app.services.tarkov.catalog import peek_catalog_items

        catalog_rows = peek_catalog_items(db)
    except Exception:
        logger.warning("map item refs: items catalog unavailable", exc_info=True)
        return
    by_id = {
        str(item.get("id") or "").strip(): item for item in catalog_rows if isinstance(item, dict) and item.get("id")
    }
    _fill_item_refs(refs, by_id)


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
                "thumb_link": _thumb_url(slug),
                "parent_slug": VARIANT_PARENT.get(slug, ""),
                "extracts": _extracts(raw, locale, map_lookup=map_lookup),
                "bosses": _map_bosses(raw, mobs, locale, slugs),
                "spawns": _parse_map_spawns(raw.get("spawns")),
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
) -> None:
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
    _link_extracts_and_switches(
        row.get("extracts") if isinstance(row.get("extracts"), list) else [],
        row.get("switches") if isinstance(row.get("switches"), list) else [],
        row.get("bosses") if isinstance(row.get("bosses"), list) else [],
    )
    _finalize_map_lock_corrections(row)
    _enrich_map_item_refs(db, row)
    if loot_loose:
        row["loot_loose"] = slim_loot_loose_layer(
            row.get("loot_loose") if isinstance(row.get("loot_loose"), list) else []
        )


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
    _attach_map_loot_layers(
        db,
        bundle,
        row,
        loot_loose=loot_loose,
        loot_containers=loot_containers,
    )
    locks = row.get("locks") if isinstance(row.get("locks"), list) else []
    _enrich_map_lock_keys(db, locks)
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
    if loot_loose:
        row["loot_loose"] = slim_loot_loose_layer(
            row.get("loot_loose") if isinstance(row.get("loot_loose"), list) else []
        )
    return {
        "loot_loose": row.get("loot_loose") or [],
        "loot_containers": row.get("loot_containers") or [],
        "source": bundle.source,
        "synced_at": bundle.synced_at,
        "note": bundle.note,
    }
