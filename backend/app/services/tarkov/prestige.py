"""逃离塔科夫转生（Prestige）配置解析与轻量闭环任务投影。

完全以 json.tarkov.dev tasks dump 自带的 data.prestige 为权威源，不硬编码门槛或伪造任务。
"""

from __future__ import annotations

import copy
import logging
from typing import Any

from sqlalchemy.orm import Session

from app.services.tarkov.parse_cache import PARSE_REV, ModeCache
from app.services.tarkov.task_lines import index_task_lines, stamp_task_line_fields
from app.services.tarkov.tasks_enrich import (
    _build_image_catalogs,
    _enrich_crafts_from_guides,
    _enrich_image_refs_from_tasks,
    _enrich_items_from_catalog,
    _enrich_stations_from_hideout,
    _iter_reward_item_refs,
    _read_item_hits,
)
from app.services.tarkov.tasks_localize import (
    _as_bool,
    _as_int,
    _id_of,
    _is_placeholder_name,
    _locale_lookup,
    _localize_skill,
)
from app.services.tarkov.tasks_projection import (
    _fail_task_ref,
    _named_ref,
    _named_refs,
    _needed_keys_from_objectives,
    _opt_int,
    _project_rewards,
    _project_required_key_groups,
    _resolve_obj_description,
    project_task_summary,
)

logger = logging.getLogger(__name__)

# 转生闭环任务物资汇总只认这三类（明确排除 sellItem 与 *QuestItem）
PRESTIGE_ITEM_OBJECTIVE_TYPES = frozenset({"giveItem", "findItem", "plantItem"})
_COLLECTOR_NORMALIZED = "collector"

_prestige_cache: ModeCache[dict[str, Any]] = ModeCache()


def extract_prestige_list(payload: dict[str, Any] | None) -> list[dict[str, Any]]:
    """从 tasks payload 根或 data.prestige 提取声望档列表（兼容 list / dict），按 prestigeLevel 升序。"""
    if not isinstance(payload, dict):
        return []
    raw = payload.get("prestige")
    if not isinstance(raw, (list, dict)):
        data = payload.get("data")
        if isinstance(data, dict):
            raw = data.get("prestige")
    if isinstance(raw, dict):
        items = [v for v in raw.values() if isinstance(v, dict)]
    elif isinstance(raw, list):
        items = [v for v in raw if isinstance(v, dict)]
    else:
        return []
    items.sort(
        key=lambda row: (
            _as_int(row.get("prestigeLevel") or row.get("prestige_level") or row.get("level")),
            str(row.get("id") or ""),
        )
    )
    return items


def prestige_fallback_name(level: int) -> str:
    return f"声望 {level}" if level > 0 else "声望"


def resolve_prestige_name(raw: dict[str, Any], locale: dict[str, Any] | None = None) -> str:
    """优先查 tasks_zh 词表；为空、乱码或占位符时兜底「声望 {prestigeLevel}」。"""
    loc = locale if isinstance(locale, dict) else {}
    ident = str(raw.get("id") or "").strip()
    level = _as_int(
        raw.get("prestigeLevel")
        if raw.get("prestigeLevel") is not None
        else raw.get("prestige_level") or raw.get("level")
    )
    if ident:
        localized = _locale_lookup(loc, f"{ident} name", f"{ident} Name")
        if localized and not _is_placeholder_name(ident, localized):
            return localized
    raw_name = str(raw.get("name") or "").strip()
    if raw_name and not _is_placeholder_name(ident, raw_name):
        return raw_name
    return prestige_fallback_name(level) if level > 0 else (raw_name or ident)


def _is_collector_task_raw(raw: dict[str, Any] | None) -> bool:
    if not isinstance(raw, dict):
        return False
    norm = str(raw.get("normalizedName") or raw.get("normalized_name") or "").strip().lower()
    return norm == _COLLECTOR_NORMALIZED


def build_prestige_index(
    payload: dict[str, Any] | None,
    locale: dict[str, Any] | None = None,
    *,
    tasks_map: dict[str, dict[str, Any]] | None = None,
) -> tuple[dict[str, dict[str, Any]], dict[str, int]]:
    """构建 (prestige_by_id, exclusive_task_cycles)。

    - prestige_by_id: 供任务 requiredPrestige 字符串 ID / 缺字段对象展开；
    - exclusive_task_cycles: 反向索引 data.prestige[].conditions 中 type == "taskStatus" 引用的门控任务；
      仅当某任务被单一声望档位独占引用且不是 collector 时记录其转次，
      覆盖 PvE 任务本身 requiredPrestige 为空但被声望 2/3 引用的「新起点」场景。
    """
    tiers = extract_prestige_list(payload)
    if not tiers:
        return {}, {}
    loc = locale if isinstance(locale, dict) else {}
    tmap = tasks_map
    if tmap is None and isinstance(payload, dict):
        raw_tasks = payload.get("tasks")
        if not isinstance(raw_tasks, (dict, list)) and isinstance(payload.get("data"), dict):
            raw_tasks = payload["data"].get("tasks")
        if isinstance(raw_tasks, dict):
            tmap = {str(k): v for k, v in raw_tasks.items() if isinstance(v, dict)}
        elif isinstance(raw_tasks, list):
            tmap = {str(v.get("id")): v for v in raw_tasks if isinstance(v, dict) and str(v.get("id") or "").strip()}
        else:
            tmap = {}

    prestige_by_id: dict[str, dict[str, Any]] = {}
    task_levels: dict[str, set[int]] = {}
    for tier in tiers:
        ident = str(tier.get("id") or "").strip()
        level = _as_int(
            tier.get("prestigeLevel")
            if tier.get("prestigeLevel") is not None
            else (tier.get("prestige_level") if tier.get("prestige_level") is not None else tier.get("level"))
        )
        name = resolve_prestige_name(tier, loc)
        image_link = str(tier.get("imageLink") or tier.get("image_link") or tier.get("iconLink") or "").strip()
        icon_link = str(tier.get("iconLink") or tier.get("icon_link") or image_link).strip()
        if ident:
            prestige_by_id[ident] = {
                "id": ident,
                "name": name,
                "prestige_level": level,
                "image_link": image_link,
                "icon_link": icon_link,
            }
        if level <= 0:
            continue
        for cond in tier.get("conditions") or []:
            if not isinstance(cond, dict):
                continue
            if str(cond.get("type") or "").strip() != "taskStatus":
                continue
            tid = _id_of(cond.get("task") or cond.get("taskId"))
            if not tid:
                continue
            task_levels.setdefault(tid, set()).add(level)

    exclusive_task_cycles: dict[str, int] = {}
    for tid, levels in task_levels.items():
        if len(levels) != 1:
            continue
        if _is_collector_task_raw((tmap or {}).get(tid)):
            continue
        exclusive_task_cycles[tid] = next(iter(levels))

    return prestige_by_id, exclusive_task_cycles


def _project_transfer_settings(raw: Any) -> dict[str, Any]:
    grid_width = 0
    grid_height = 0
    allowed_categories_count = 0
    allowed_items_count = 0
    skills_transfer_rate = 0.0
    mastering_transfer_rate = 0.0
    if isinstance(raw, list):
        for entry in raw:
            if not isinstance(entry, dict):
                continue
            if entry.get("gridWidth") is not None or entry.get("gridHeight") is not None:
                grid_width = _as_int(entry.get("gridWidth"))
                grid_height = _as_int(entry.get("gridHeight"))
                filters = entry.get("itemFilters")
                if isinstance(filters, dict):
                    cats = filters.get("allowedCategories")
                    items = filters.get("allowedItems")
                    if isinstance(cats, list):
                        allowed_categories_count = len(cats)
                    if isinstance(items, list):
                        allowed_items_count = len(items)
            skill_type = str(entry.get("skillType") or "").strip().lower()
            if skill_type == "skills" and entry.get("transferRate") is not None:
                try:
                    skills_transfer_rate = float(entry.get("transferRate") or 0)
                except (TypeError, ValueError):
                    pass
            elif skill_type == "mastering" and entry.get("transferRate") is not None:
                try:
                    mastering_transfer_rate = float(entry.get("transferRate") or 0)
                except (TypeError, ValueError):
                    pass
    return {
        "grid_width": grid_width,
        "grid_height": grid_height,
        "allowed_categories_count": allowed_categories_count,
        "allowed_items_count": allowed_items_count,
        "skills_transfer_rate": skills_transfer_rate,
        "mastering_transfer_rate": mastering_transfer_rate,
    }


def _project_prestige_condition(
    cond: dict[str, Any],
    locale: dict[str, Any],
    tasks_by_id: dict[str, dict[str, Any]],
    quest_items: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    cond_id = str(cond.get("id") or "").strip()
    cond_type = str(cond.get("type") or "").strip()
    raw_desc = _resolve_obj_description(cond, locale)
    desc = "" if raw_desc == cond_id else raw_desc
    optional = _as_bool(cond.get("optional"))
    count = _opt_int(cond.get("count"))
    player_level = _opt_int(cond.get("playerLevel")) if cond_type == "playerLevel" else None
    task_ref = None
    if cond_type == "taskStatus":
        task_ref = _fail_task_ref(cond.get("task") or cond.get("taskId"), locale, tasks_by_id)
    station_ref = None
    station_level = None
    if cond_type == "hideoutStation":
        station_raw = cond.get("station") or cond.get("hideoutStation")
        if _id_of(station_raw):
            station_ref = _named_ref(station_raw, locale, kind="station")
        station_level = _opt_int(
            cond.get("stationLevel") if cond.get("stationLevel") is not None else cond.get("count")
        )
    skill_name = ""
    skill_level = None
    if cond_type == "skill":
        raw_skill = str(cond.get("skill") or "").strip()
        skill_name = _localize_skill(raw_skill, locale) or raw_skill
        skill_level = _opt_int(cond.get("level") if cond.get("level") is not None else cond.get("value"))
    items: list[dict[str, Any]] = []
    found_in_raid: bool | None = None
    if cond_type == "haveItem":
        items = _named_refs(cond.get("items"), locale, kind="item", quest_items=quest_items)
        if "foundInRaid" in cond:
            found_in_raid = _as_bool(cond.get("foundInRaid"))
    return {
        "id": cond_id,
        "type": cond_type,
        "description": desc,
        "optional": optional,
        "count": count,
        "player_level": player_level,
        "task": task_ref,
        "station": station_ref,
        "station_level": station_level,
        "skill_name": skill_name,
        "skill_level": skill_level,
        "items": items,
        "found_in_raid": found_in_raid,
    }


def _collect_closure_task_ids(
    root_ids: set[str],
    line_index: dict[str, dict[str, Any]],
    tasks_by_id: dict[str, dict[str, Any]],
) -> list[str]:
    seen: set[str] = set()
    ordered: list[str] = []
    stack = sorted(tid for tid in root_ids if tid in tasks_by_id)
    while stack:
        tid = stack.pop()
        if tid in seen or tid not in tasks_by_id:
            continue
        seen.add(tid)
        ordered.append(tid)
        meta = line_index.get(tid) or {}
        for prereq in meta.get("prereq_ids") or []:
            if prereq and prereq not in seen and prereq in tasks_by_id:
                stack.append(prereq)
    return ordered


def _project_prestige_task_spec(
    raw: dict[str, Any],
    locale: dict[str, Any],
    *,
    quest_items: dict[str, dict[str, Any]],
    prestige_by_id: dict[str, dict[str, Any]],
    line_index: dict[str, dict[str, Any]],
) -> dict[str, Any] | None:
    summary = project_task_summary(raw, locale, quest_items=quest_items, prestige_by_id=prestige_by_id)
    if summary is None:
        return None
    stamp_task_line_fields(summary, line_index)
    item_objectives: list[dict[str, Any]] = []
    key_objectives: list[dict[str, Any]] = []
    for obj in raw.get("objectives") or []:
        if not isinstance(obj, dict):
            continue
        maps = _named_refs(obj.get("maps"), locale, kind="map")
        req_keys = _project_required_key_groups(obj.get("requiredKeys"), locale, quest_items=quest_items)
        if req_keys:
            key_objectives.append({"maps": maps, "required_keys": req_keys})
        obj_type = str(obj.get("type") or "").strip()
        if obj_type not in PRESTIGE_ITEM_OBJECTIVE_TYPES:
            continue
        if _as_bool(obj.get("optional")):
            continue
        raw_items = obj.get("items")
        if raw_items is None and obj.get("item") not in (None, ""):
            raw_items = [obj.get("item")]
        items = _named_refs(raw_items, locale, kind="item", quest_items=quest_items)
        if not items:
            continue
        item_objectives.append(
            {
                "id": str(obj.get("id") or "").strip(),
                "type": obj_type,
                "description": _resolve_obj_description(obj, locale),
                "count": max(1, _as_int(obj.get("count"), 1)),
                "found_in_raid": _as_bool(obj.get("foundInRaid")) if "foundInRaid" in obj else False,
                "items": items,
            }
        )
    needed_keys: list[dict[str, Any]] = []
    for row in raw.get("neededKeys") or []:
        if not isinstance(row, dict):
            continue
        map_ref = _named_ref(row.get("map"), locale, kind="map")
        keys = _named_refs(row.get("keys"), locale, kind="item", quest_items=quest_items)
        if keys:
            needed_keys.append({"map": map_ref, "keys": keys})
    if not needed_keys and key_objectives:
        needed_keys = _needed_keys_from_objectives(key_objectives)
    return {
        "id": summary["id"],
        "name": summary["name"],
        "normalized_name": summary.get("normalized_name") or "",
        "trader_id": summary.get("trader_id") or "",
        "trader_slug": summary.get("trader_slug") or "",
        "trader_name": summary.get("trader_name") or "",
        "faction_name": summary.get("faction_name") or "Any",
        "min_player_level": _as_int(summary.get("min_player_level")),
        "line_hint": summary.get("line_hint") or "",
        "prestige_cycle": _as_int(summary.get("prestige_cycle")),
        "prereq_ids": list(summary.get("prereq_ids") or []),
        "fail_prereq_ids": list(summary.get("fail_prereq_ids") or []),
        "fail_or_complete_ids": list(summary.get("fail_or_complete_ids") or []),
        "mutex_ids": list(summary.get("mutex_ids") or []),
        "blocked_by": list(summary.get("blocked_by") or []),
        "needed_keys": needed_keys,
        "item_objectives": item_objectives,
    }


def _enrich_prestige_bundle(
    db: Session,
    tiers: list[dict[str, Any]],
    task_specs: dict[str, dict[str, Any]],
    *,
    quest_items: dict[str, dict[str, Any]],
    image_catalogs: dict[str, dict[str, dict[str, Any]]],
) -> bool:
    item_refs: list[dict[str, Any]] = []
    station_refs: list[dict[str, Any]] = []
    reward_holders: list[dict[str, Any]] = []
    for tier in tiers:
        for cond in tier.get("conditions") or []:
            if isinstance(cond.get("station"), dict):
                station_refs.append(cond["station"])
            item_refs.extend(r for r in (cond.get("items") or []) if isinstance(r, dict))
        rewards = tier.get("rewards")
        if isinstance(rewards, dict):
            item_refs.extend(r for r in _iter_reward_item_refs(rewards) if isinstance(r, dict))
            reward_holders.append({"finish_rewards": rewards})
    for spec in task_specs.values():
        for nk in spec.get("needed_keys") or []:
            item_refs.extend(r for r in (nk.get("keys") or []) if isinstance(r, dict))
        for obj in spec.get("item_objectives") or []:
            item_refs.extend(r for r in (obj.get("items") or []) if isinstance(r, dict))

    wanted_items = {str(r.get("id") or "").strip() for r in item_refs if str(r.get("id") or "").strip()}
    catalog_hits = _read_item_hits(db, wanted_items)
    items_ok = catalog_hits is not None
    if catalog_hits:
        for ref in item_refs:
            hit = catalog_hits.get(str(ref.get("id") or "").strip())
            if not hit:
                continue
            name = str(hit.get("name") or "").strip()
            if name and not _is_placeholder_name(str(ref.get("id") or ""), name):
                ref["name"] = name
            icon = str(hit.get("icon_link") or "").strip()
            if icon:
                ref["icon_link"] = icon
            types = hit.get("types")
            if isinstance(types, list) and types:
                ref["types"] = list(types)

    hideout_ok = True
    wanted_stations = {str(r.get("id") or "").strip() for r in station_refs if str(r.get("id") or "").strip()}
    if wanted_stations:
        try:
            from app.services.tarkov.guides import load_parsed_guides

            _src, parsed, _sync, _note = load_parsed_guides(db)
            by_id = {
                str(row.get("id") or "").strip(): row
                for row in (parsed.get("stations") or [])
                if isinstance(row, dict) and str(row.get("id") or "").strip()
            }
            for ref in station_refs:
                hit = by_id.get(str(ref.get("id") or "").strip())
                if not hit:
                    continue
                if hit.get("slug"):
                    ref["slug"] = str(hit["slug"])
                if hit.get("name") and not _is_placeholder_name(str(ref.get("id") or ""), str(hit["name"])):
                    ref["name"] = str(hit["name"])
        except Exception:  # noqa: BLE001
            hideout_ok = False

    # 奖励里的外观/成就/制作/藏身处复用已有富化器
    for holder in reward_holders:
        items_ok = _enrich_items_from_catalog(db, holder, quest_items=quest_items) and items_ok
        hideout_ok = _enrich_stations_from_hideout(db, holder) and hideout_ok
        hideout_ok = _enrich_crafts_from_guides(db, holder) and hideout_ok
        _enrich_image_refs_from_tasks(db, holder, image_catalogs=image_catalogs)
    return items_ok and hideout_ok


def prestige_cache_parts(db: Session) -> tuple[str, ...]:
    from app.services.tarkov import items as items_svc
    from app.services.tarkov import tasks as tasks_svc
    from app.services.tarkov import upstream as upstream_svc
    from app.services.tarkov.guides import guides_cache_token

    _ts, tasks_synced, _tn = upstream_svc.raw_row_header(tasks_svc.get_tasks_raw(db))
    _is, items_synced, _in = items_svc.items_raw_header(db)
    return (
        PARSE_REV,
        tasks_synced or "",
        upstream_svc.locale_synced(db, "tasks"),
        items_synced or "",
        upstream_svc.locale_synced(db, "items"),
        guides_cache_token(db),
    )


def list_prestige(db: Session) -> tuple[dict[str, Any], tuple[str, ...] | None]:
    from app.services.tarkov import items as items_svc
    from app.services.tarkov import tasks as tasks_svc
    from app.services.tarkov.game_mode import current_game_mode

    tasks_svc.ensure_tasks(db)
    try:
        items_svc.ensure_items(db)
    except items_svc.TarkovItemsError:
        pass
    parts = prestige_cache_parts(db)
    cache_key_val = "|".join(parts)
    cached = _prestige_cache.get(cache_key_val)
    if cached is not None:
        return copy.deepcopy(cached), parts

    source, payload, synced_at, note = tasks_svc._load_payload(db)
    locale = tasks_svc._locale_map(payload)
    tasks_by_id = tasks_svc._tasks_map(payload)
    quest_items = tasks_svc._quest_items_map(payload)
    raw_tiers = extract_prestige_list(payload)
    prestige_by_id, exclusive_cycles = build_prestige_index(payload, locale, tasks_map=tasks_by_id)
    line_index = index_task_lines(
        tasks_by_id,
        locale,
        exclusive_task_cycles=exclusive_cycles,
        prestige_by_id=prestige_by_id,
    )
    image_catalogs = _build_image_catalogs(payload)

    tiers_out: list[dict[str, Any]] = []
    root_task_ids: set[str] = set()
    for raw_tier in raw_tiers:
        ident = str(raw_tier.get("id") or "").strip()
        level = _as_int(
            raw_tier.get("prestigeLevel")
            if raw_tier.get("prestigeLevel") is not None
            else (
                raw_tier.get("prestige_level") if raw_tier.get("prestige_level") is not None else raw_tier.get("level")
            )
        )
        image_link = str(
            raw_tier.get("imageLink") or raw_tier.get("image_link") or raw_tier.get("iconLink") or ""
        ).strip()
        icon_link = str(raw_tier.get("iconLink") or raw_tier.get("icon_link") or image_link).strip()
        conds = [
            _project_prestige_condition(cond, locale, tasks_by_id, quest_items)
            for cond in (raw_tier.get("conditions") or [])
            if isinstance(cond, dict)
        ]
        for cond in conds:
            if cond["type"] == "taskStatus" and isinstance(cond.get("task"), dict):
                tid = str(cond["task"].get("id") or "").strip()
                if tid:
                    root_task_ids.add(tid)
        tiers_out.append(
            {
                "id": ident,
                "prestige_level": level,
                "name": resolve_prestige_name(raw_tier, locale),
                "icon_link": icon_link,
                "image_link": image_link,
                "conditions": conds,
                "rewards": _project_rewards(raw_tier.get("rewards"), locale, quest_items=quest_items),
                "transfer_settings": _project_transfer_settings(raw_tier.get("transferSettings")),
            }
        )

    closure_ids = _collect_closure_task_ids(root_task_ids, line_index, tasks_by_id)
    task_specs: dict[str, dict[str, Any]] = {}
    for tid in closure_ids:
        spec = _project_prestige_task_spec(
            tasks_by_id[tid],
            locale,
            quest_items=quest_items,
            prestige_by_id=prestige_by_id,
            line_index=line_index,
        )
        if spec is not None:
            task_specs[tid] = spec

    enriched_ok = _enrich_prestige_bundle(
        db,
        tiers_out,
        task_specs,
        quest_items=quest_items,
        image_catalogs=image_catalogs,
    )
    result = {
        "game_mode": current_game_mode(),
        "tiers": tiers_out,
        "task_specs": task_specs,
        "source": source,
        "synced_at": synced_at,
        "note": note,
    }
    if not enriched_ok:
        return result, None
    _prestige_cache.put(cache_key_val, copy.deepcopy(result))
    return result, parts


def clear_prestige_cache() -> None:
    _prestige_cache.clear()
