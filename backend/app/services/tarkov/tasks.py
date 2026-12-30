"""逃离塔科夫任务：json.tarkov.dev tasks dump → 列表/详情投影。

失败不覆盖已有成功 raw。
"""

from __future__ import annotations

import copy
import logging
from dataclasses import dataclass
from typing import Any

from sqlalchemy.orm import Session

from app.core.timeutil import now_naive
from app.core.url_safety import safe_http_url
from app.models.tarkov import TarkovTasksRaw
from app.services.tarkov import sync_lock
from app.services.tarkov.ammo import SOURCE_JSON_API
from app.services.tarkov.game_mode import (
    GAME_MODES,
    current_game_mode,
    game_mode_scope,
    json_api_prefix,
    parse_game_mode,
    run_for_modes,
)
from app.services.tarkov.parse_cache import ModeCache, ModeKeyedCache, PARSE_REV, parsed_cache_key
from app.services.tarkov.task_lines import index_task_lines, stamp_task_line_fields
from app.services.tarkov.tasks_enrich import (
    _build_image_catalogs,
    _enrich_crafts_from_guides,
    _enrich_image_refs_from_tasks,
    _enrich_items_from_catalog,
    _enrich_stations_from_hideout,
    _lookup_item_hits_from_catalog as _lookup_item_hits_from_catalog,
    apply_item_hits_to_details as apply_item_hits_to_details,
)
from app.services.tarkov.tasks_localize import (
    MAP_BY_ID,
    MAP_SLUG_EQUIV_GROUPS,
    TRADER_BY_ID as TRADER_BY_ID,
    _id_of as _id_of,
    _is_placeholder_name as _is_placeholder_name,
    _locale_lookup as _locale_lookup,
    _localize_exit_name as _localize_exit_name,
    _map_ref_hits,
    canonicalize_exit_status as canonicalize_exit_status,
    map_info as map_info,
    map_match_keys,
    normalize_objective_exit as normalize_objective_exit,
    task_hits_map,
    trader_info as trader_info,
)
from app.services.tarkov.tasks_projection import (
    OBJECTIVE_ID_MAX as OBJECTIVE_ID_MAX,
    _attribute_is_unconstrained as _attribute_is_unconstrained,
    _named_ref as _named_ref,
    _named_ref_groups as _named_ref_groups,
    _needed_keys_from_objectives,
    _objective_item_values as _objective_item_values,
    _resolve_obj_description as _resolve_obj_description,
    objective_ids_from_raw,
    objective_key as objective_key,
    project_task_detail,
    project_task_summary,
    task_min_trader_level as task_min_trader_level,
    unique_objective_types as unique_objective_types,
)

logger = logging.getLogger(__name__)

TASKS_PAGE_SIZE_DEFAULT = 50
TASKS_PAGE_SIZE_MAX = 100
TASKS_LAYOUT_TABLE = "table"
TASKS_LAYOUT_ALL = "all"
DOWNLOAD_TIMEOUT = 180


# (rows, locale)
_parsed_cache: ModeCache[tuple[list[dict[str, Any]], dict[str, Any]]] = ModeCache()
# canon_map → (map_name, rows, quest_items)；与 _parsed_cache 同次 sync 清空
_raid_prep_cache: ModeKeyedCache[tuple[str, list[dict[str, Any]], dict[str, dict[str, Any]]]] = ModeKeyedCache()
# map_slug → {task_id: name}
_raid_prep_index_cache: ModeCache[dict[str, dict[str, dict[str, str]]]] = ModeCache()
# canon_map → 本图任务用得上的钥匙 id
_raid_prep_key_cache: ModeKeyedCache[frozenset[str]] = ModeKeyedCache()
# 任务详情要的 (tasks_by_id, quest_items, locale, line_index, image_catalogs)；详情每次都要这五份，别再整份解码
_detail_base_cache: ModeCache[
    tuple[
        dict[str, dict[str, Any]],
        dict[str, dict[str, Any]],
        dict[str, Any],
        dict[str, Any],
        dict[str, dict[str, dict[str, Any]]],
    ]
] = ModeCache()
_resource_locale_caches: dict[str, ModeCache[dict[str, Any]]] = {
    "maps": ModeCache(),
    "items": ModeCache(),
}
_task_detail_cache: ModeKeyedCache[dict[str, Any]] = ModeKeyedCache()


TASK_ERROR_INVALID_ID = "invalid_id"
TASK_ERROR_NOT_FOUND = "not_found"
TASK_ERROR_UPSTREAM = "upstream_error"


class TarkovTasksError(Exception):
    def __init__(self, message: str, *, code: str = TASK_ERROR_UPSTREAM):
        super().__init__(message)
        self.message = message
        self.code = code


# 任务目录 ETag：解析规则变更后必须换，避免 304 旧缓存
TASK_CATALOG_FRESHNESS = PARSE_REV


@dataclass(frozen=True)
class TasksUpstreamBundle:
    source: str
    payload: dict[str, Any]
    note: str


def _list_to_task_map(rows: list[Any]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for raw in rows:
        if not isinstance(raw, dict):
            continue
        ident = str(raw.get("id") or "").strip()
        if ident:
            out[ident] = raw
    return out


def _tasks_map(payload: dict[str, Any]) -> dict[str, dict[str, Any]]:
    nested = payload.get("tasks")
    if isinstance(nested, dict):
        return {str(k): v for k, v in nested.items() if isinstance(v, dict)}
    if isinstance(nested, list):
        return _list_to_task_map(nested)
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    tasks = data.get("tasks") if isinstance(data, dict) else None
    if isinstance(tasks, dict):
        return {str(k): v for k, v in tasks.items() if isinstance(v, dict)}
    if isinstance(tasks, list):
        return _list_to_task_map(tasks)
    return {}


def _locale_map(payload: dict[str, Any]) -> dict[str, Any]:
    locale = payload.get("locale")
    if isinstance(locale, dict):
        return locale
    return {}


def _quest_items_map(payload: dict[str, Any]) -> dict[str, dict[str, Any]]:
    raw = payload.get("questItems")
    if not isinstance(raw, (dict, list)):
        data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
        raw = data.get("questItems") if isinstance(data, dict) else None
    if isinstance(raw, dict):
        return {str(k): v for k, v in raw.items() if isinstance(v, dict)}
    if isinstance(raw, list):
        out: dict[str, dict[str, Any]] = {}
        for row in raw:
            if not isinstance(row, dict):
                continue
            ident = str(row.get("id") or "").strip()
            if ident:
                out[ident] = row
        return out
    return {}


def download_json_api_tasks(*, lang: str = "zh") -> TasksUpstreamBundle:
    from app.services.tarkov import upstream as upstream_svc

    payload = upstream_svc.download_resource_with_locale("tasks", lang=lang, timeout=90, error_cls=TarkovTasksError)
    if not _tasks_map(payload):
        raise TarkovTasksError("json.tarkov.dev 未解析到任务")
    return TasksUpstreamBundle(
        source=SOURCE_JSON_API,
        payload=payload,
        note=f"json.tarkov.dev/{json_api_prefix()}/tasks",
    )


def catalog_objective_ids(
    db: Session,
    task_ids: list[str] | set[str],
) -> dict[str, list[str]]:
    """读库内任务 raw，不回源。缺目录或未命中则跳过。"""
    wanted = [str(ident).strip() for ident in task_ids if str(ident).strip()]
    if not wanted:
        return {}
    try:
        _source, payload, _synced, _note = _load_payload(db)
    except TarkovTasksError:
        return {}
    tasks = _tasks_map(payload)
    out: dict[str, list[str]] = {}
    for ident in wanted:
        raw = tasks.get(ident)
        if not isinstance(raw, dict):
            continue
        ids = objective_ids_from_raw(raw)
        if ids:
            out[ident] = ids
    return out


def parse_task_rows(payload: dict[str, Any]) -> list[dict[str, Any]]:
    from app.services.tarkov.prestige import build_prestige_index

    locale = _locale_map(payload)
    tasks_map = _tasks_map(payload)
    quest_items = _quest_items_map(payload)
    prestige_by_id, exclusive_cycles = build_prestige_index(payload, locale, tasks_map=tasks_map)
    line_index = index_task_lines(
        tasks_map,
        locale,
        exclusive_task_cycles=exclusive_cycles,
        prestige_by_id=prestige_by_id,
    )
    rows: list[dict[str, Any]] = []
    for raw in tasks_map.values():
        row = project_task_summary(raw, locale, quest_items=quest_items, prestige_by_id=prestige_by_id)
        if row:
            rows.append(stamp_task_line_fields(row, line_index))
    rows.sort(
        key=lambda r: (
            r.get("trader_slug") or "",
            int(r.get("min_trader_level") or 1),
            int(r.get("min_player_level") or 0),
            str(r.get("name") or ""),
        )
    )
    return rows


TASK_FACTIONS = ("bear", "usec")


def parse_task_faction(raw: str | None) -> str | None:
    """用户 PMC 阵营：bear / usec。空或无法识别则不过滤。"""
    text = str(raw or "").strip().lower()
    if text in TASK_FACTIONS:
        return text
    return None


def task_matches_faction(row: dict[str, Any], faction: str | None) -> bool:
    if not faction:
        return True
    name = str(row.get("faction_name") or "Any").strip().lower()
    if not name or name == "any":
        return True
    return name == faction


def _fold_task_search(text: str) -> str:
    chars: list[str] = []
    spaced = False
    for ch in str(text or "").lower().replace("_", "-").replace("/", "-"):
        if ch == "-" or ch.isspace():
            if not spaced:
                chars.append(" ")
            spaced = True
            continue
        chars.append(ch)
        spaced = False
    return "".join(chars).strip()


def task_search_haystack(row: dict[str, Any]) -> str:
    """名称 / slug / wiki 都折成空格，避免 New Beginning 对不上 new-beginning-2。"""
    parts = [
        str(row.get("name") or ""),
        str(row.get("normalized_name") or ""),
        str(row.get("id") or ""),
        str(row.get("trader_name") or ""),
        str(row.get("map_name") or ""),
        str(row.get("objective_search_text") or ""),
        str(row.get("wiki_link") or ""),
        str(row.get("line_hint") or ""),
    ]
    raw = " ".join(part for part in parts if part)
    folded = _fold_task_search(raw)
    return f"{raw} {folded} {folded.replace(' ', '')}".lower()


def filter_task_rows(
    rows: list[dict[str, Any]],
    *,
    trader: str | None = None,
    map_slug: str | None = None,
    q: str | None = None,
    faction: str | None = None,
) -> list[dict[str, Any]]:
    trader_key = (trader or "").strip().lower()
    map_key = (map_slug or "").strip().lower()
    needle = _fold_task_search(q or "")
    compact_needle = needle.replace(" ", "")
    faction_key = parse_task_faction(faction)
    out: list[dict[str, Any]] = []
    for row in rows:
        if not task_matches_faction(row, faction_key):
            continue
        if trader_key:
            slug = str(row.get("trader_slug") or "").lower()
            tid = str(row.get("trader_id") or "").lower()
            tname = str(row.get("trader_name") or "").lower()
            if trader_key not in {slug, tid} and trader_key not in tname:
                continue
        if map_key:
            slug = str(row.get("map_slug") or "").lower()
            mid = str(row.get("map_id") or "").lower()
            mname = str(row.get("map_name") or "").lower()
            if map_key not in {slug, mid} and map_key not in mname:
                continue
        if needle:
            hay = task_search_haystack(row)
            if needle not in hay and compact_needle not in hay:
                continue
        out.append(row)
    return out


def sort_task_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    def key(row: dict[str, Any]) -> tuple:
        try:
            loyalty = int(row.get("min_trader_level") or 1)
        except (TypeError, ValueError):
            loyalty = 1
        try:
            level = int(row.get("min_player_level") or 0)
        except (TypeError, ValueError):
            level = 0
        return (
            str(row.get("trader_slug") or ""),
            loyalty,
            level,
            str(row.get("name") or ""),
        )

    return sorted(rows, key=key)


def paginate_task_rows(
    rows: list[dict[str, Any]],
    *,
    page: int = 1,
    page_size: int = TASKS_PAGE_SIZE_DEFAULT,
) -> dict[str, Any]:
    try:
        size = int(page_size)
    except (TypeError, ValueError):
        size = TASKS_PAGE_SIZE_DEFAULT
    size = max(1, min(size, TASKS_PAGE_SIZE_MAX))
    try:
        page_n = int(page)
    except (TypeError, ValueError):
        page_n = 1
    total = len(rows)
    last = max(1, (total + size - 1) // size) if total else 1
    page_n = max(1, min(page_n, last))
    start = (page_n - 1) * size
    return {
        "items": rows[start : start + size],
        "task_count": total,
        "page": page_n,
        "page_size": size,
    }


def unique_traders(rows: list[dict[str, Any]]) -> list[dict[str, str]]:
    seen: dict[str, dict[str, str]] = {}
    for row in rows:
        slug = str(row.get("trader_slug") or "").strip()
        if not slug or slug in seen:
            continue
        seen[slug] = {
            "id": str(row.get("trader_id") or ""),
            "slug": slug,
            "name": str(row.get("trader_name") or slug),
        }
    order = [slug for slug, _name in TRADER_BY_ID.values()]
    ordered = [seen[s] for s in order if s in seen]
    extra = [v for k, v in seen.items() if k not in set(order)]
    extra.sort(key=lambda r: r["name"])
    return ordered + extra


def get_tasks_raw(db: Session) -> TarkovTasksRaw | None:
    from app.services.tarkov import upstream as upstream_svc

    return upstream_svc.load_raw_row(db, "tasks")


def _task_detail_bundle(
    db: Session,
) -> tuple[
    str,
    str | None,
    str | None,
    dict[str, dict[str, Any]],
    dict[str, dict[str, Any]],
    dict[str, Any],
    dict[str, Any],
    dict[str, dict[str, dict[str, Any]]],
]:
    """详情要的五份解析（tasks_by_id / quest_items / locale / line_index / image_catalogs）；表头键未变直接用缓存。"""
    from app.services.tarkov import upstream as upstream_svc

    ensure_tasks(db)
    row = get_tasks_raw(db)
    if row is not None:
        source, synced, note = upstream_svc.raw_row_header(row)
        hit = _detail_base_cache.get(parsed_cache_key(db, synced, resource="tasks"))
        if hit is not None:
            return source or "", synced, note, hit[0], hit[1], hit[2], hit[3], hit[4]
    from app.services.tarkov.prestige import build_prestige_index

    source, payload, synced_at, note = _load_payload(db)
    tasks = _tasks_map(payload)
    quest_items = _quest_items_map(payload)
    locale = _locale_map(payload)
    prestige_by_id, exclusive_cycles = build_prestige_index(payload, locale, tasks_map=tasks)
    line_index = index_task_lines(
        tasks,
        locale,
        exclusive_task_cycles=exclusive_cycles,
        prestige_by_id=prestige_by_id,
    )
    image_catalogs = _build_image_catalogs(payload)
    image_catalogs["prestige_by_id"] = prestige_by_id
    payload_base = (tasks, quest_items, locale, line_index, image_catalogs)
    _detail_base_cache.put(parsed_cache_key(db, synced_at, resource="tasks"), payload_base)
    return source, synced_at, note, tasks, quest_items, locale, line_index, image_catalogs


def task_detail_base(
    db: Session,
) -> tuple[str, str | None, str | None, dict[str, dict[str, Any]], dict[str, dict[str, Any]], dict[str, Any]]:
    """详情要的三份解析（tasks_by_id / quest_items / locale）；表头键未变直接用缓存。

    返回 (source, synced_at, note, tasks_by_id, quest_items, locale)。
    """
    source, synced_at, note, tasks, quest_items, locale, _lines, _img_cats = _task_detail_bundle(db)
    return source, synced_at, note, tasks, quest_items, locale


_TASK_CATALOG_KEYS = (
    "questItems",
    "achievements",
    "prestige",
    "customization",
    "customizations",
)


def _store_tasks_raw_payload(payload: dict[str, Any]) -> dict[str, Any]:
    store = {k: v for k, v in payload.items() if k != "locale"}
    if isinstance(store.get("data"), dict):
        return store
    tasks = store.get("tasks")
    if isinstance(tasks, (dict, list)):
        data: dict[str, Any] = {"tasks": tasks}
        for key in _TASK_CATALOG_KEYS:
            if store.get(key) is not None:
                data[key] = store[key]
        return {"data": data}
    return store


def persist_tasks_bundle(db: Session, bundle: TasksUpstreamBundle) -> dict[str, Any]:
    from app.services.tarkov import upstream as upstream_svc

    rows = parse_task_rows(bundle.payload)
    if not rows:
        raise TarkovTasksError("未解析到任务数据")
    now = now_naive()
    upstream_svc.persist_raw(
        db,
        "tasks",
        _store_tasks_raw_payload(bundle.payload),
        source=bundle.source,
        note=bundle.note,
        commit=False,
    )
    upstream_svc.persist_locale_if_present(
        db,
        "tasks",
        bundle.payload,
        source=bundle.source,
        note=bundle.note,
    )
    db.commit()
    _parsed_cache.clear()
    _raid_prep_cache.clear()
    _raid_prep_index_cache.clear()
    _raid_prep_key_cache.clear()
    _detail_base_cache.clear()
    _task_detail_cache.clear()
    from app.services.tarkov.prestige import clear_prestige_cache

    clear_prestige_cache()
    for cache in _resource_locale_caches.values():
        cache.clear()
    return {
        "task_count": len(rows),
        "source": bundle.source,
        "synced_at": now.isoformat() if now else None,
        "note": bundle.note,
    }


def _sync_current_mode(db: Session) -> dict[str, Any]:
    logger.info("syncing tarkov tasks from upstream (%s)", parse_game_mode())
    return persist_tasks_bundle(db, download_json_api_tasks(lang="zh"))


def sync_from_upstream(db: Session, *, game_mode: str | None = None) -> dict[str, Any]:
    return run_for_modes(
        lambda: _sync_current_mode(db),
        game_mode=game_mode,
        error_cls=TarkovTasksError,
        label="任务",
    )


def _load_payload(db: Session) -> tuple[str, dict[str, Any], str | None, str | None]:
    from app.services.tarkov import upstream as upstream_svc

    source, payload, synced, note = upstream_svc.load_main_payload(
        db,
        "tasks",
        error_cls=TarkovTasksError,
        missing="无任务 raw",
        invalid="任务 raw_json 无效",
    )
    return source, payload, synced, note


def ensure_tasks(db: Session) -> None:
    sync_lock.fill_once(
        db,
        lambda: get_tasks_raw(db) is None,
        lambda: sync_from_upstream(db, game_mode=parse_game_mode()),
    )


def catalog_task_id_set(db: Session) -> set[str] | None:
    """当前图鉴任务 id。无 raw 时 None，进度接口不筛。"""
    if get_tasks_raw(db) is None:
        return None
    try:
        _source, rows, _locale, _synced, _note = load_parsed_tasks(db)
    except TarkovTasksError:
        return None
    return {str(row.get("id") or "").strip() for row in rows if str(row.get("id") or "").strip()}


def load_parsed_tasks(
    db: Session,
    *,
    ensure: bool = True,
) -> tuple[str, list[dict[str, Any]], dict[str, Any], str | None, str | None]:
    """表头键（synced_at + locale）未变则直接用进程缓存，不再读任务 raw。"""
    from app.services.tarkov import upstream as upstream_svc

    if ensure:
        ensure_tasks(db)
    row = get_tasks_raw(db)
    if row is not None:
        source, synced, note = upstream_svc.raw_row_header(row)
        hit = _parsed_cache.get(parsed_cache_key(db, synced, resource="tasks"))
        if hit is not None:
            return source or "", hit[0], hit[1], synced, note
    source, payload, synced_at, note = _load_payload(db)
    rows = parse_task_rows(payload)
    locale = _locale_map(payload)
    _parsed_cache.put(parsed_cache_key(db, synced_at, resource="tasks"), (rows, locale))
    return source, rows, locale, synced_at, note


def list_tasks(
    db: Session,
    *,
    trader: str | None = None,
    map_slug: str | None = None,
    q: str | None = None,
    faction: str | None = None,
    page: int = 1,
    page_size: int = TASKS_PAGE_SIZE_DEFAULT,
    layout: str | None = None,
) -> dict[str, Any]:
    source, rows, _locale, synced_at, note = load_parsed_tasks(db)
    filtered = filter_task_rows(
        rows,
        trader=trader,
        map_slug=map_slug,
        q=q,
        faction=faction,
    )
    ordered = sort_task_rows(filtered)
    layout_key = (layout or TASKS_LAYOUT_TABLE).strip().lower()
    if layout_key == TASKS_LAYOUT_ALL:
        paged = {
            "items": ordered,
            "task_count": len(ordered),
            "page": 1,
            "page_size": len(ordered) or TASKS_PAGE_SIZE_DEFAULT,
        }
    else:
        paged = paginate_task_rows(ordered, page=page, page_size=page_size)
    return {
        "items": paged["items"],
        "task_count": paged["task_count"],
        "page": paged["page"],
        "page_size": paged["page_size"],
        "traders": unique_traders(rows),
        "source": source,
        "synced_at": synced_at,
        "note": note,
    }


def task_has_map_markers(detail: dict[str, Any], map_slug: str) -> bool:
    keys, ids = map_match_keys(map_slug)
    if not keys and not ids:
        return False
    for obj in detail.get("objectives") or []:
        if not isinstance(obj, dict):
            continue
        for zone in obj.get("zones") or []:
            if not _map_ref_hits(zone, keys, ids):
                continue
            if zone.get("x") is not None and zone.get("z") is not None:
                return True
            if zone.get("outline"):
                return True
        for loc in obj.get("possible_locations") or []:
            if _map_ref_hits(loc, keys, ids) and loc.get("positions"):
                return True
    return False


def canonical_raid_map_slug(map_slug: str) -> str:
    """把短 id / 等价 slug 归一到 MAP_BY_ID 主 slug；未知则返回小写原值。"""
    keys, ids = map_match_keys(map_slug)
    for mid, (slug, _name) in MAP_BY_ID.items():
        if slug in keys or mid in ids:
            return slug
    return (map_slug or "").strip().lower()


def _named_map_from_location(row: dict[str, Any]) -> dict[str, Any] | None:
    ident = str(row.get("id") or row.get("map_id") or "").strip()
    slug = str(row.get("slug") or row.get("map_slug") or "").strip()
    name = str(row.get("name") or row.get("map_name") or "").strip()
    if not ident and not slug and not name:
        return None
    types = row.get("types")
    return {
        "id": ident,
        "slug": slug,
        "name": name,
        "icon_link": str(row.get("icon_link") or ""),
        "types": [str(t) for t in types if t is not None and str(t).strip()] if isinstance(types, list) else [],
    }


def _unique_map_refs(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in rows:
        item = _named_map_from_location(row)
        if item is None:
            continue
        key = (item["slug"] or item["id"] or item["name"]).lower()
        if not key or key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def crop_raid_prep_detail_for_map(
    detail: dict[str, Any],
    map_slug: str,
) -> dict[str, Any]:
    """按所选图裁剪 zones / needed_keys。其他图目标保留为无几何 stub，供跨图提示。

    目标顺序与 dump 一致，不把本图步骤提前。
    """
    keys, ids = map_match_keys(map_slug)
    if not keys and not ids:
        return detail
    objectives_out: list[dict[str, Any]] = []
    this_map: list[dict[str, Any]] = []
    for obj in detail.get("objectives") or []:
        if not isinstance(obj, dict):
            continue
        raw_maps = [m for m in (obj.get("maps") or []) if isinstance(m, dict)]
        raw_zones = [z for z in (obj.get("zones") or []) if isinstance(z, dict)]
        raw_locs = [loc for loc in (obj.get("possible_locations") or []) if isinstance(loc, dict)]
        maps = [m for m in raw_maps if _map_ref_hits(m, keys, ids)]
        zones = [z for z in raw_zones if _map_ref_hits(z, keys, ids)]
        locs = [loc for loc in raw_locs if _map_ref_hits(loc, keys, ids)]
        has_any_map_ref = bool(raw_maps or raw_zones or raw_locs)
        map_refs = _unique_map_refs([*raw_maps, *raw_zones, *raw_locs])
        if has_any_map_ref and not (maps or zones or locs):
            if not map_refs:
                continue
            objectives_out.append(
                {
                    **obj,
                    "maps": map_refs,
                    "zones": [],
                    "possible_locations": [],
                }
            )
            continue
        cropped = {
            **obj,
            "maps": map_refs if map_refs else ([] if has_any_map_ref else raw_maps),
            "zones": zones,
            "possible_locations": locs,
        }
        objectives_out.append(cropped)
        this_map.append(cropped)
    needed = _needed_keys_from_objectives(this_map)
    needed = [
        row
        for row in needed
        if isinstance(row, dict)
        and (
            _map_ref_hits(
                row.get("map") if isinstance(row.get("map"), dict) else None,
                keys,
                ids,
            )
            or not str((row.get("map") or {}).get("id") or "").strip()
        )
    ]
    type_list: list[str] = []
    seen_types: set[str] = set()
    for obj in this_map:
        t = str(obj.get("type") or "").strip()
        if t and t not in seen_types:
            seen_types.add(t)
            type_list.append(t)
    return {
        **detail,
        "objectives": objectives_out,
        "needed_keys": needed,
        "objective_types": type_list if type_list else list(detail.get("objective_types") or []),
    }


def strip_raid_prep_geometry(row: dict[str, Any]) -> dict[str, Any]:
    """去掉 zone / 刷新点轮廓，保留物品与类型供总结。"""
    objectives_out: list[dict[str, Any]] = []
    for obj in row.get("objectives") or []:
        if not isinstance(obj, dict):
            continue
        objectives_out.append({**obj, "zones": [], "possible_locations": []})
    return {**row, "objectives": objectives_out}


RAID_PREP_CATALOG_KEYS = (
    "id",
    "name",
    "normalized_name",
    "trader_id",
    "trader_slug",
    "trader_name",
    "map_slug",
    "map_name",
    "has_map_markers",
    "on_this_map",
    "min_player_level",
    "objective_types",
    "line_hint",
    "prestige_cycle",
    "required_prestige",
    "faction_name",
)


def strip_raid_prep_catalog(row: dict[str, Any]) -> dict[str, Any]:
    """目录行：列表 / 筛选够用，不含目标正文和区轮廓。"""
    out: dict[str, Any] = {key: row.get(key) for key in RAID_PREP_CATALOG_KEYS}
    out.setdefault("id", "")
    out.setdefault("name", "")
    out.setdefault("has_map_markers", False)
    out.setdefault("on_this_map", False)
    out["objectives"] = []
    out["needed_keys"] = []
    out["fail_conditions"] = list(row.get("fail_conditions") or [])
    return out


def collect_raid_prep_rows(
    payload: dict[str, Any],
    map_slug: str,
) -> tuple[str, list[dict[str, Any]]]:
    """收联机大厅任务目录：含当前图与无标点/其他图任务。

    当前图目标按图裁剪几何；其他图目标保留 stub。枪匠等无地图任务会出现在每一张图的列表里。
    """
    from app.services.tarkov.prestige import build_prestige_index

    keys, ids = map_match_keys(map_slug)
    locale = _locale_map(payload)
    quest_items = _quest_items_map(payload)
    tasks = _tasks_map(payload)
    prestige_by_id, exclusive_cycles = build_prestige_index(payload, locale, tasks_map=tasks)
    line_index = index_task_lines(
        tasks,
        locale,
        exclusive_task_cycles=exclusive_cycles,
        prestige_by_id=prestige_by_id,
    )
    map_name = ""
    for mid, (slug, name) in MAP_BY_ID.items():
        if slug in keys or mid in ids:
            map_name = name
            break
    rows: list[dict[str, Any]] = []
    for raw in tasks.values():
        if not isinstance(raw, dict):
            continue
        detail = project_task_detail(
            raw,
            locale,
            quest_items=quest_items,
            tasks_by_id=tasks,
            include_unlocks=False,
            prestige_by_id=prestige_by_id,
        )
        if detail is None:
            continue
        on_this_map = task_hits_map(detail, map_slug)
        detail = crop_raid_prep_detail_for_map(detail, map_slug)
        rows.append(
            {
                "id": detail["id"],
                "name": detail["name"],
                "normalized_name": detail.get("normalized_name") or "",
                "trader_id": detail.get("trader_id") or "",
                "trader_slug": detail.get("trader_slug") or "",
                "trader_name": detail.get("trader_name") or "",
                "map_id": detail.get("map_id") or "",
                "map_slug": detail.get("map_slug") or "",
                "map_name": detail.get("map_name") or "",
                "min_player_level": detail.get("min_player_level") or 0,
                "min_trader_level": detail.get("min_trader_level") or 1,
                "experience": detail.get("experience") or 0,
                "lightkeeper_required": bool(detail.get("lightkeeper_required")),
                "kappa_required": bool(detail.get("kappa_required")),
                "faction_name": detail.get("faction_name") or "Any",
                "task_image_link": detail.get("task_image_link") or "",
                "wiki_link": safe_http_url(detail.get("wiki_link")),
                "objective_types": list(detail.get("objective_types") or []),
                "objectives": list(detail.get("objectives") or []),
                "needed_keys": list(detail.get("needed_keys") or []),
                "fail_conditions": list(detail.get("fail_conditions") or []),
                "has_map_markers": (task_has_map_markers(detail, map_slug) if on_this_map else False),
                "on_this_map": on_this_map,
                "required_prestige": detail.get("required_prestige"),
            }
        )
        stamp_task_line_fields(rows[-1], line_index)
    rows.sort(
        key=lambda r: (
            not r.get("has_map_markers"),
            not r.get("on_this_map"),
            str(r.get("trader_slug") or ""),
            int(r.get("min_player_level") or 0),
            str(r.get("name") or ""),
        )
    )
    return map_name, rows


def raid_prep_room_map_slugs() -> list[str]:
    """联机大厅房间用的短 id（lab / night-factory），去重保序。"""
    out: list[str] = []
    seen: set[str] = set()
    for _mid, (slug, _name) in MAP_BY_ID.items():
        key = slug
        for group in MAP_SLUG_EQUIV_GROUPS:
            if slug in group:
                key = group[0]
                break
        if key in seen:
            continue
        seen.add(key)
        out.append(key)
    return out


def collect_raid_prep_task_index(
    payload: dict[str, Any],
) -> dict[str, dict[str, dict[str, str]]]:
    """一次扫描：地图短 id → {task_id: {name, trader_slug}}。不含区轮廓。"""
    slugs = raid_prep_room_map_slugs()
    out: dict[str, dict[str, dict[str, str]]] = {slug: {} for slug in slugs}
    locale = _locale_map(payload)
    quest_items = _quest_items_map(payload)
    for raw in _tasks_map(payload).values():
        if not isinstance(raw, dict):
            continue
        detail = project_task_detail(
            raw,
            locale,
            quest_items=quest_items,
        )
        if detail is None:
            continue
        tid = str(detail.get("id") or "").strip()
        if not tid:
            continue
        name = str(detail.get("name") or "").strip() or tid
        trader_slug = str(detail.get("trader_slug") or "").strip()
        meta = {"name": name, "trader_slug": trader_slug}
        for slug in slugs:
            if task_hits_map(detail, slug):
                out[slug][tid] = meta
    return out


def raid_prep_map_task_index(db: Session) -> dict[str, dict[str, dict[str, str]]]:
    """按当前 game_mode 读任务 raw 建瘦索引；无 raw 时各图空字典。"""
    slugs = raid_prep_room_map_slugs()
    empty: dict[str, dict[str, dict[str, str]]] = {slug: {} for slug in slugs}
    row = get_tasks_raw(db)
    if row is None:
        return empty
    synced = row.synced_at.isoformat() if row.synced_at else None
    hit = _raid_prep_index_cache.get(parsed_cache_key(db, synced, resource="tasks"))
    if hit is not None:
        return hit
    try:
        _source, payload, synced_at, _note = _load_payload(db)
    except TarkovTasksError:
        return empty
    index = collect_raid_prep_task_index(payload)
    _raid_prep_index_cache.put(parsed_cache_key(db, synced_at, resource="tasks"), index)
    return index


def load_raid_prep_rows(
    db: Session,
    map_slug: str,
    *,
    ensure: bool = True,
) -> tuple[str, str, list[dict[str, Any]], str | None, str | None, dict[str, dict[str, Any]]]:
    """带按图缓存的联机大厅投影；返回 source, map_name, rows, synced_at, note, quest_items。

    表头键未变则整份走缓存：认领 / 房间快照每次都要查本图目录，不能每次解码任务 raw。
    """
    from app.services.tarkov import upstream as upstream_svc

    if ensure:
        ensure_tasks(db)
    row = get_tasks_raw(db)
    if row is None:
        raise TarkovTasksError("无任务 raw")
    canon = canonical_raid_map_slug(map_slug)
    _keys, ids = map_match_keys(map_slug)
    if not ids:
        raise TarkovTasksError("地图无效")
    source, synced, note = upstream_svc.raw_row_header(row)
    hit = _raid_prep_cache.get(parsed_cache_key(db, synced, resource="tasks"), canon)
    if hit is not None:
        map_name, rows, quest_items = hit
        return source or "", map_name, rows, synced, note, quest_items
    source, payload, synced_at, note = _load_payload(db)
    map_name, rows = collect_raid_prep_rows(payload, canon)
    quest_items = _quest_items_map(payload)
    _raid_prep_cache.put(parsed_cache_key(db, synced_at, resource="tasks"), canon, (map_name, rows, quest_items))
    return source, map_name, rows, synced_at, note, quest_items


def raid_prep_task_ids_for_map(db: Session, map_slug: str) -> set[str] | None:
    """本地图联机大厅任务 id 集合。

    无本地任务 raw 时返回 None（调用方跳过校验，避免 claim 路径打上游）。
    """
    if get_tasks_raw(db) is None:
        return None
    try:
        _source, _name, rows, _synced, _note, _quest_items = load_raid_prep_rows(db, map_slug, ensure=False)
    except TarkovTasksError:
        return None
    return {str(row.get("id") or "").strip() for row in rows if str(row.get("id") or "").strip()}


def _ref_ids(refs: Any) -> set[str]:
    out: set[str] = set()
    for ref in refs or []:
        ident = str(ref.get("id") or "").strip() if isinstance(ref, dict) else ""
        if ident:
            out.add(ident)
    return out


def _objective_on_map(obj: dict[str, Any], keys: set[str], ids: set[str]) -> bool:
    """与前端 objectiveAppliesToMap 同口径；裁剪后的行里 zones / possible_locations 只剩本图的。"""
    maps = [m for m in (obj.get("maps") or []) if isinstance(m, dict)]
    zones = obj.get("zones") or []
    locs = obj.get("possible_locations") or []
    if not (any(str(m.get("slug") or "").strip() for m in maps) or zones or locs):
        return True
    if any(_map_ref_hits(m, keys, ids) for m in maps):
        return True
    return bool(zones or locs)


def raid_prep_key_ids_for_map(db: Session, map_slug: str) -> frozenset[str] | None:
    """本图联机目录里任务用得上的钥匙：本图目标的 required_keys + needed_keys。

    只读库里的任务 raw，不回源；没有 raw 或地图无效时为 None。
    """
    from app.services.tarkov import upstream as upstream_svc

    raw_row = get_tasks_raw(db)
    if raw_row is None:
        return None
    canon = canonical_raid_map_slug(map_slug)
    _source, synced, _note = upstream_svc.raw_row_header(raw_row)
    hit = _raid_prep_key_cache.get(parsed_cache_key(db, synced, resource="tasks"), canon)
    if hit is not None:
        return hit
    try:
        _source, _name, rows, synced, _note, _quest_items = load_raid_prep_rows(db, map_slug, ensure=False)
    except TarkovTasksError:
        return None
    keys, ids = map_match_keys(canon)
    found: set[str] = set()
    for task in rows:
        for needed in task.get("needed_keys") or []:
            if isinstance(needed, dict):
                found |= _ref_ids(needed.get("keys"))
        for obj in task.get("objectives") or []:
            if not isinstance(obj, dict) or not _objective_on_map(obj, keys, ids):
                continue
            for group in obj.get("required_keys") or []:
                found |= _ref_ids(group)
    out = frozenset(found)
    _raid_prep_key_cache.put(parsed_cache_key(db, synced, resource="tasks"), canon, out)
    return out


def raid_prep_task_belongs_to_map(db: Session, map_slug: str, task_id: str) -> bool | None:
    """任务是否出现在本地图联机大厅目录。

    房间没有 game_mode，认领时 ContextVar 也可能和列表请求不一致，
    因此 PVP / PVE 两份 raw 都认。两边都没有可用目录时返回 None，
    调用方跳过校验，避免 claim 路径打上游。
    """
    tid = (task_id or "").strip()
    if not tid:
        return False
    saw_catalog = False
    current = current_game_mode()
    modes = (current, *(mode for mode in GAME_MODES if mode != current))
    for mode in modes:
        with game_mode_scope(mode):
            ids = raid_prep_task_ids_for_map(db, map_slug)
            if ids is None:
                continue
            saw_catalog = True
            if tid in ids:
                return True
    if not saw_catalog:
        return None
    return False


def list_raid_prep(
    db: Session,
    map_slug: str,
    *,
    trader: str | None = None,
    q: str | None = None,
    faction: str | None = None,
    types: list[str] | None = None,
    geometry: bool = False,
    task_ids: list[str] | None = None,
) -> dict[str, Any]:
    map_slug = (map_slug or "").strip()
    if not map_slug:
        raise TarkovTasksError("地图无效")
    source, map_name, base_rows, synced_at, note, quest_items = load_raid_prep_rows(db, map_slug)
    # 缓存行是共享的；带几何路径后续会就地富化嵌套物品引用，必须深拷贝避免污染缓存
    wanted = {str(item).strip() for item in (task_ids or []) if str(item).strip()}
    if geometry:
        if not wanted:
            rows = []
        else:
            rows = [copy.deepcopy(row) for row in base_rows if str(row.get("id") or "").strip() in wanted]
    else:
        rows = [strip_raid_prep_catalog(dict(row)) for row in base_rows]
    filtered = filter_task_rows(
        rows,
        trader=trader,
        q=q,
        faction=faction,
    )
    wanted_types = {str(t).strip() for t in (types or []) if str(t).strip()}
    if wanted_types:
        filtered = [row for row in filtered if wanted_types.intersection(row.get("objective_types") or [])]
    ordered = sort_task_rows(filtered)
    ordered.sort(key=lambda r: (not r.get("has_map_markers"), not r.get("on_this_map")))
    if geometry:
        _enrich_items_from_catalog(db, ordered, quest_items=quest_items)
    return {
        "map_slug": map_slug,
        "map_name": map_name,
        "items": ordered,
        "task_count": len(ordered),
        "traders": unique_traders(base_rows),
        "source": source,
        "synced_at": synced_at,
        "note": note,
    }


def task_detail_cache_parts(db: Session) -> tuple[str, ...]:
    """任务详情 ETag 的表头部分：任务 / 地图 / items / 藏身处，任一重新同步即失效。"""
    from app.services.tarkov import items as items_svc
    from app.services.tarkov import upstream as upstream_svc
    from app.services.tarkov.guides import guides_cache_token

    _tasks_source, tasks_synced, _note = upstream_svc.raw_row_header(get_tasks_raw(db))
    _maps_source, maps_synced, _note = upstream_svc.raw_row_header(upstream_svc.load_raw_row(db, "maps"))
    _items_source, items_synced, _note = items_svc.items_raw_header(db)
    return (
        tasks_synced or "",
        upstream_svc.locale_synced(db, "tasks"),
        maps_synced or "",
        upstream_svc.locale_synced(db, "maps"),
        items_synced or "",
        upstream_svc.locale_synced(db, "items"),
        guides_cache_token(db),
        # 投影规则变了但 raw 时间不变时，ETag 也要变，否则页面继续用旧详情。
        "2026-12-30-upstream-only-v3",
    )


def _resource_locale(db: Session, resource: str) -> dict[str, Any] | None:
    """地图 / 物品词表；优先直接读小体积 locale 行并缓存，避免每次详情解码整份 17MB/8.6MB dump。"""
    from app.services.tarkov import upstream as upstream_svc

    try:
        main_row = upstream_svc.load_raw_row(db, resource)
        _src, main_synced, _note = upstream_svc.raw_row_header(main_row)
        loc_synced = upstream_svc.locale_synced(db, resource)
    except Exception:  # noqa: BLE001
        return None
    if main_synced is None and not loc_synced:
        return {}
    token = f"{main_synced or ''}|{loc_synced or ''}"
    cache = _resource_locale_caches.get(resource)
    if cache is not None:
        hit = cache.get(token)
        if hit is not None:
            return hit
    try:
        locale = upstream_svc.load_locale_map(db, resource)
        if not locale and main_row is not None:
            payload = upstream_svc.load_main_payload(db, resource)[1]
            nested = payload.get("locale") if isinstance(payload, dict) else None
            locale = nested if isinstance(nested, dict) else {}
    except Exception:  # noqa: BLE001
        return None
    if cache is not None:
        cache.put(token, locale)
    return locale


@dataclass(frozen=True)
class TaskDetailResult:
    detail: dict[str, Any]
    # 只有完整投影能参与条件请求。版本与进程缓存使用同一组表头。
    cache_parts: tuple[str, ...] | None


def get_task_detail(db: Session, task_id: str) -> dict[str, Any]:
    return load_task_detail(db, task_id).detail


def load_task_detail(db: Session, task_id: str) -> TaskDetailResult:
    task_id = (task_id or "").strip()
    if not task_id:
        raise TarkovTasksError("任务 id 无效", code=TASK_ERROR_INVALID_ID)
    source, synced_at, note, tasks, quest_items, locale, line_index, image_catalogs = _task_detail_bundle(db)
    parts = task_detail_cache_parts(db)
    cache_key = "|".join(parts)
    cached = _task_detail_cache.get(cache_key, task_id)
    if cached is not None:
        return TaskDetailResult(copy.deepcopy(cached), parts)
    raw = tasks.get(task_id)
    if not isinstance(raw, dict):
        raise TarkovTasksError(f"未找到任务: {task_id}", code=TASK_ERROR_NOT_FOUND)
    maps_locale = _resource_locale(db, "maps")
    items_locale = _resource_locale(db, "items")
    detail = project_task_detail(
        raw,
        locale,
        quest_items=quest_items,
        tasks_by_id=tasks,
        maps_locale=maps_locale,
        items_locale=items_locale,
        prestige_by_id=image_catalogs.get("prestige_by_id"),
    )
    if detail is None:
        raise TarkovTasksError(f"未找到任务: {task_id}", code=TASK_ERROR_NOT_FOUND)
    detail = stamp_task_line_fields(detail, line_index)
    detail["source"] = source
    detail["synced_at"] = synced_at
    detail["note"] = note
    # 各类关联独立补齐，某一项失败仍保留其余内容，下次请求再尝试。
    items_ok = _enrich_items_from_catalog(db, detail, quest_items=quest_items)
    stations_ok = _enrich_stations_from_hideout(db, detail)
    crafts_ok = _enrich_crafts_from_guides(db, detail)
    _enrich_image_refs_from_tasks(db, detail, image_catalogs=image_catalogs)
    if maps_locale is None or items_locale is None or not (items_ok and stations_ok and crafts_ok):
        return TaskDetailResult(detail, None)
    _task_detail_cache.put(cache_key, task_id, copy.deepcopy(detail))
    return TaskDetailResult(detail, parts)
