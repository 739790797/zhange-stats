"""逃离塔科夫任务摘要与详情纯投影（无数据库依赖）。"""

from __future__ import annotations

import math
from typing import Any

from app.core.url_safety import safe_http_url
from app.services.tarkov.task_lines import parse_task_requirements
from app.services.tarkov.tasks_localize import (
    _as_bool,
    _as_float,
    _as_int,
    _id_of,
    _is_placeholder_name,
    _locale_lookup,
    _localize_body_part,
    _localize_categories,
    _localize_customization_type,
    _localize_effect,
    _localize_exit_name,
    _localize_exit_status,
    _localize_health_effect,
    _localize_skill,
    _localize_target,
    _unique_texts,
    map_info,
    normalize_objective_exit,
    trader_info,
)


def project_task_summary(
    raw: dict[str, Any],
    locale: dict[str, Any],
    *,
    quest_items: dict[str, dict[str, Any]] | None = None,
    prestige_by_id: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    task_id = str(raw.get("id") or "").strip()
    if not task_id:
        return None
    name = str(raw.get("name") or "")
    loc_name = _locale_lookup(locale, f"{task_id} name", f"{task_id} Name")
    if loc_name:
        name = loc_name
    elif _is_placeholder_name(task_id, name):
        name = str(raw.get("normalizedName") or task_id)

    trader_raw = raw.get("trader")
    trader_id = _id_of(trader_raw)
    trader_slug, trader_name = trader_info(trader_id, trader_raw)

    map_raw = raw.get("map")
    map_id = _id_of(map_raw)
    map_slug, map_name = ("", "")
    if map_id:
        map_slug, map_name = map_info(map_id, map_raw)

    objectives = raw.get("objectives") if isinstance(raw.get("objectives"), list) else []
    return {
        "id": task_id,
        "name": name,
        "normalized_name": str(raw.get("normalizedName") or ""),
        "trader_id": trader_id,
        "trader_slug": trader_slug,
        "trader_name": trader_name,
        "map_id": map_id,
        "map_slug": map_slug,
        "map_name": map_name,
        "min_player_level": _as_int(raw.get("minPlayerLevel")),
        "min_trader_level": task_min_trader_level(raw, trader_id),
        "experience": _as_int(raw.get("experience")),
        "lightkeeper_required": _as_bool(raw.get("lightkeeperRequired")),
        "kappa_required": _as_bool(raw.get("kappaRequired")),
        "faction_name": str(raw.get("factionName") or "Any"),
        "task_image_link": str(raw.get("taskImageLink") or ""),
        "wiki_link": safe_http_url(raw.get("wikiLink")),
        "objective_types": unique_objective_types(objectives),
        "objective_search_text": _task_objective_search_text(objectives, locale, quest_items=quest_items),
        "restartable": _as_bool(raw.get("restartable")),
        "required_prestige": _project_prestige(raw.get("requiredPrestige"), locale, prestige_by_id=prestige_by_id),
    }


def unique_objective_types(objectives: list[Any]) -> list[str]:
    """目标 type 去重，保游戏内出现顺序。"""
    out: list[str] = []
    seen: set[str] = set()
    for obj in objectives:
        if not isinstance(obj, dict):
            continue
        typ = str(obj.get("type") or "").strip()
        if not typ or typ in seen:
            continue
        seen.add(typ)
        out.append(typ)
    return out


OBJECTIVE_ID_MAX = 64


def objective_key(obj: dict[str, Any], index: int) -> str:
    """与前端 raidPrepObjectiveKey 对齐：有 id 用 id，否则 i:{index}。"""
    ident = str(obj.get("id") or "").strip()
    return ident or f"i:{index}"


def objective_ids_from_raw(raw: dict[str, Any]) -> list[str]:
    """任务 raw 里全部小步骤 id（含可选、跨图）。"""
    objectives = raw.get("objectives") if isinstance(raw.get("objectives"), list) else []
    out: list[str] = []
    seen: set[str] = set()
    for index, obj in enumerate(objectives):
        if not isinstance(obj, dict):
            continue
        ident = objective_key(obj, index)
        if not ident or len(ident) > OBJECTIVE_ID_MAX or ident in seen:
            continue
        seen.add(ident)
        out.append(ident)
    return out


def _resolve_obj_description(
    obj: dict[str, Any],
    locale: dict[str, Any],
) -> str:
    oid = str(obj.get("id") or "").strip()
    desc = str(obj.get("description") or "").strip()
    loc = _locale_lookup(locale, oid, f"{oid} description", f"{oid} Description")
    if loc:
        return loc
    if oid and desc == oid:
        return desc
    return desc or oid


def _named_ref(
    value: Any,
    locale: dict[str, Any],
    *,
    kind: str,
    quest_items: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    ident = _id_of(value)
    name = ""
    slug = ""
    icon = ""
    types: list[str] = []
    if isinstance(value, dict):
        name = str(value.get("name") or "").strip()
        slug = str(value.get("normalizedName") or "").strip()
        icon = str(value.get("iconLink") or value.get("icon_link") or value.get("baseImageLink") or "").strip()
        raw_types = value.get("types")
        if isinstance(raw_types, list):
            types = [str(t) for t in raw_types if t is not None and str(t).strip()]
    if kind == "map" and ident:
        slug2, name2 = map_info(ident, value if isinstance(value, dict) else None)
        slug = slug2 or slug
        if not name or _is_placeholder_name(ident, name):
            name = name2
    if kind == "trader" and ident:
        slug2, name2 = trader_info(ident, value if isinstance(value, dict) else None)
        slug = slug2 or slug
        name = name2 or name
    if kind == "task" and ident:
        loc = _locale_lookup(locale, f"{ident} name", f"{ident} Name")
        if loc:
            name = loc
        elif not name or _is_placeholder_name(ident, name):
            name = str(value.get("normalizedName") if isinstance(value, dict) else "") or ident
    if kind == "item" and ident:
        loc = _locale_lookup(locale, f"{ident} Name", f"{ident} name")
        if loc:
            name = loc
        elif not name or _is_placeholder_name(ident, name):
            qi = (quest_items or {}).get(ident)
            if isinstance(qi, dict):
                qname = str(qi.get("name") or "").strip()
                if qname and not _is_placeholder_name(ident, qname):
                    name = qname
                if not icon:
                    icon = str(qi.get("iconLink") or qi.get("icon_link") or qi.get("baseImageLink") or "").strip()
    if kind == "category" and ident:
        if isinstance(value, dict) and not slug:
            slug = str(value.get("normalizedName") or "").strip()
        loc = _locale_lookup(locale, f"{ident} Name", f"{ident} name")
        if loc:
            name = loc
        elif not name or _is_placeholder_name(ident, name):
            name = slug.replace("-", " ") if slug else ident
    return {
        "id": ident,
        "slug": slug,
        "name": name or ident,
        "icon_link": icon,
        "types": types,
    }


def _opt_int(value: Any) -> int | None:
    if value is None or value == "":
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _as_number(value: Any, default: float = 0.0) -> float:
    if value is None or value == "":
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _named_refs(
    values: Any,
    locale: dict[str, Any],
    *,
    kind: str,
    quest_items: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    if isinstance(values, dict):
        rows = list(values.values())
    elif isinstance(values, list):
        rows = values
    else:
        rows = [values] if values not in (None, "") else []
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw in rows:
        if not _id_of(raw) and not (isinstance(raw, dict) and str(raw.get("name") or "").strip()):
            continue
        ref = _named_ref(raw, locale, kind=kind, quest_items=quest_items)
        ident = str(ref.get("id") or ref.get("name") or "").strip()
        if not ident or ident in seen:
            continue
        seen.add(ident)
        out.append(ref)
    return out


def _named_ref_groups(
    raw: Any,
    locale: dict[str, Any],
    *,
    kind: str,
    quest_items: dict[str, dict[str, Any]] | None = None,
) -> list[list[dict[str, Any]]]:
    if not isinstance(raw, list) or not raw:
        return []
    groups: list[list[dict[str, Any]]] = []
    for group in raw:
        items = group if isinstance(group, list) else [group]
        refs = _named_refs(items, locale, kind=kind, quest_items=quest_items)
        if refs:
            groups.append(refs)
    return groups


def _project_number_compare(raw: Any) -> dict[str, Any] | None:
    if isinstance(raw, dict):
        method = str(raw.get("compareMethod") or raw.get("compare_method") or "").strip()
        if "value" not in raw and "level" not in raw:
            if not method:
                return None
        value = raw.get("value")
        if value is None:
            value = raw.get("level")
        if value is None or value == "":
            return {"compare_method": method, "value": None}
        return {"compare_method": method, "value": _as_number(value)}
    if raw is None or raw == "":
        return None
    return {"compare_method": "", "value": _as_number(raw)}


def _project_health_effect(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    body_parts = [
        str(part).strip() for part in (raw.get("bodyParts") or raw.get("body_parts") or []) if str(part).strip()
    ]
    effects = [str(item).strip() for item in (raw.get("effects") or []) if str(item).strip()]
    time = _project_number_compare(raw.get("time"))
    if not body_parts and not effects and time is None:
        return None
    return {"body_parts": body_parts, "effects": effects, "time": time}


_ATTR_MIN_CMP = {">=", ">", "=>"}
_ATTR_PLACEHOLDER_MIN_CMP = {">=", "=>"}


def _attribute_is_unconstrained(name: str, method: str, value: Any) -> bool:
    """dump 的 buildAttributes 会带齐字段；≥0 与格仓下限是占位，不是门槛；严格 > 0 是真实限制。"""
    if value is None or value == "":
        return True
    try:
        num = float(value)
    except (TypeError, ValueError):
        return False
    if not math.isfinite(num):
        return True
    key = "".join(ch for ch in (name or "").strip().lower() if ch.isalnum())
    cmp = (method or "").strip()
    if cmp in _ATTR_PLACEHOLDER_MIN_CMP and num == 0:
        return True
    if key in {"width", "height"} and cmp in _ATTR_PLACEHOLDER_MIN_CMP:
        return True
    return False


def _project_attributes(raw: Any, *, source: str = "") -> list[dict[str, Any]]:
    entries: list[tuple[str, str, Any]] = []
    if isinstance(raw, list):
        for row in raw:
            if not isinstance(row, dict):
                continue
            name = str(row.get("name") or "").strip()
            req = row.get("requirement") if isinstance(row.get("requirement"), dict) else row
            cmp = _project_number_compare(req)
            if not name and cmp is None:
                continue
            entries.append(
                (
                    name,
                    "" if cmp is None else str(cmp.get("compare_method") or ""),
                    None if cmp is None else cmp.get("value"),
                )
            )
    elif isinstance(raw, dict):
        for raw_name, spec in raw.items():
            name = str(raw_name or "").strip()
            if not name:
                continue
            req = spec
            if isinstance(spec, dict) and isinstance(spec.get("requirement"), dict):
                req = spec.get("requirement")
            elif not isinstance(spec, dict):
                req = {"value": spec}
            cmp = _project_number_compare(req)
            entries.append(
                (
                    name,
                    "" if cmp is None else str(cmp.get("compare_method") or ""),
                    None if cmp is None else cmp.get("value"),
                )
            )
    out: list[dict[str, Any]] = []
    for name, method, value in entries:
        if not name:
            continue
        if _attribute_is_unconstrained(name, method, value):
            continue
        item: dict[str, Any] = {"name": name, "compare_method": method, "value": value}
        if source:
            item["source"] = source
        out.append(item)
    return out


def _project_objective_attributes(obj: dict[str, Any]) -> list[dict[str, Any]]:
    attrs = _project_attributes(obj.get("attributes"), source="attributes")
    build_attrs = _project_attributes(obj.get("buildAttributes"), source="buildAttributes")
    if attrs and not build_attrs:
        return attrs
    if build_attrs and not attrs:
        return build_attrs
    if not attrs and not build_attrs:
        return []
    # 两种来源同时存在：保留全部条目与来源标记，便于下游按优先级合并并检测跨来源差异。
    return [*attrs, *build_attrs]


def _project_skill(raw: Any) -> tuple[str, int | None]:
    if isinstance(raw, dict):
        name = str(raw.get("name") or raw.get("skill") or "").strip()
        level = raw.get("level")
        if level is None:
            level = raw.get("value")
        return name, _opt_int(level)
    if raw is None or raw == "":
        return "", None
    return str(raw).strip(), None


def _project_image_ref(raw: Any, locale: dict[str, Any]) -> dict[str, Any] | None:
    ident = _id_of(raw)
    name = ""
    slug = ""
    icon = ""
    extra_type = ""
    if isinstance(raw, dict):
        name = str(raw.get("name") or "").strip()
        slug = str(raw.get("normalizedName") or "").strip()
        icon = str(
            raw.get("imageLink") or raw.get("iconLink") or raw.get("icon_link") or raw.get("image_link") or ""
        ).strip()
        extra_type = _localize_customization_type(
            str(raw.get("customizationType") or raw.get("customization_type") or "")
        )
        if ident:
            loc = _locale_lookup(locale, f"{ident} name", f"{ident} Name", ident)
            if loc:
                name = loc
    elif raw not in (None, ""):
        ident = str(raw).strip()
    if not ident and not name:
        return None
    return {
        "id": ident,
        "slug": slug,
        "name": name or ident,
        "image_link": icon,
        "customization_type": extra_type,
    }


def _empty_rewards() -> dict[str, Any]:
    return {
        "items": [],
        "trader_standing": [],
        "offer_unlock": [],
        "skill_level_reward": [],
        "trader_unlock": [],
        "craft_unlock": [],
        "achievement": [],
        "customization": [],
        "trader_dialogue_unlock": [],
    }


def _craft_reward_item(row: dict[str, Any]) -> Any:
    product = row.get("productItem") or row.get("rewardItem") or row.get("item")
    if product not in (None, ""):
        return product
    rewards = row.get("rewardItems") or row.get("rewards")
    if isinstance(rewards, list) and rewards:
        first = rewards[0]
        if isinstance(first, dict):
            return first.get("item") if first.get("item") not in (None, "") else first
        return first
    return None


def _project_offer_unlock(
    row: Any,
    locale: dict[str, Any],
    *,
    quest_items: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    if not isinstance(row, dict):
        return None
    item_raw = row.get("item")
    item = _named_ref(
        item_raw.get("item") if isinstance(item_raw, dict) and item_raw.get("item") else item_raw,
        locale,
        kind="item",
        quest_items=quest_items,
    )
    trader = _named_ref(row.get("trader"), locale, kind="trader")
    ident = str(row.get("id") or item.get("id") or "").strip()
    if not ident and not trader["id"] and not item["id"]:
        return None
    return {
        "id": ident,
        "trader": trader if trader["id"] or trader["slug"] else None,
        "level": _as_int(row.get("level")),
        "item": item if item["id"] else None,
    }


def _project_craft_unlock(
    row: Any,
    locale: dict[str, Any],
    *,
    quest_items: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    if isinstance(row, dict):
        ident = str(row.get("id") or "").strip()
        station = _named_ref(row.get("station"), locale, kind="station")
        item_raw = _craft_reward_item(row)
        item = (
            _named_ref(item_raw, locale, kind="item", quest_items=quest_items) if item_raw not in (None, "") else None
        )
        if item is not None and not item.get("id"):
            item = None
        if not ident and not station.get("id") and item is None:
            return None
        return {
            "id": ident,
            "station": station if station.get("id") or station.get("slug") else None,
            "level": _as_int(row.get("level")),
            "item": item,
        }
    ident = _id_of(row)
    if not ident:
        return None
    return {"id": ident, "station": None, "level": 0, "item": None}


def _project_prestige(
    raw: Any,
    locale: dict[str, Any],
    *,
    prestige_by_id: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    if raw in (None, "", False):
        return None
    catalog = prestige_by_id or {}
    if isinstance(raw, dict):
        ident = str(raw.get("id") or "").strip()
        base = catalog.get(ident) if ident else None
        merged = {**(base or {}), **raw} if base else dict(raw)
        level = merged.get("prestigeLevel")
        if level is None:
            level = merged.get("prestige_level")
        if level is None:
            level = merged.get("level")
        lvl = _as_int(level)
        name = str(merged.get("name") or "").strip()
        if ident:
            loc = _locale_lookup(locale, f"{ident} name", f"{ident} Name")
            if loc and not _is_placeholder_name(ident, loc):
                name = loc
        if not name or _is_placeholder_name(ident, name):
            name = (base.get("name") if isinstance(base, dict) else "") or (f"声望 {lvl}" if lvl > 0 else ident)
        icon = str(merged.get("imageLink") or merged.get("iconLink") or merged.get("image_link") or "").strip()
        if not ident and not name and level is None:
            return None
        return {
            "id": ident,
            "name": name or (f"声望 {lvl}" if lvl > 0 else ident),
            "prestige_level": lvl,
            "image_link": icon,
        }
    level = _opt_int(raw)
    if level is None:
        ident = str(raw).strip()
        if not ident:
            return None
        base = catalog.get(ident)
        if isinstance(base, dict):
            lvl = _as_int(base.get("prestige_level"))
            return {
                "id": ident,
                "name": str(base.get("name") or "").strip() or (f"声望 {lvl}" if lvl > 0 else ident),
                "prestige_level": lvl,
                "image_link": str(base.get("image_link") or base.get("icon_link") or "").strip(),
            }
        return {"id": ident, "name": ident, "prestige_level": 0, "image_link": ""}
    if level <= 0:
        return None
    return {"id": "", "name": f"声望 {level}", "prestige_level": level, "image_link": ""}


def _project_global_variable(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    ident = str(raw.get("id") or raw.get("variableId") or "").strip()
    method = str(raw.get("compareMethod") or raw.get("compare_method") or "").strip()
    val_raw = raw.get("value")
    value = _as_number(val_raw) if val_raw not in (None, "") else None
    if not ident and not method and value is None:
        return None
    return {"id": ident, "compare_method": method, "value": value}


def _project_other_requirements(raw: Any, locale: dict[str, Any]) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    for row in raw:
        if not isinstance(row, dict):
            continue
        req_id = str(row.get("id") or "").strip()
        req_type = str(row.get("type") or "").strip()
        traders = _named_refs(row.get("traders"), locale, kind="trader")
        variable_id = str(row.get("variableId") or row.get("variable_id") or "").strip()
        compare_method = str(row.get("compareMethod") or row.get("compare_method") or "").strip()
        val_raw = row.get("value")
        value = _as_number(val_raw) if val_raw not in (None, "") else None
        out.append(
            {
                "id": req_id,
                "type": req_type,
                "traders": traders,
                "variable_id": variable_id,
                "compare_method": compare_method,
                "value": value,
            }
        )
    return out


def _objective_item_values(
    obj: dict[str, Any],
    quest_items: dict[str, dict[str, Any]],
) -> list[Any]:
    values: list[Any] = []
    items_raw = obj.get("items")
    if isinstance(items_raw, list):
        values.extend(items_raw)
    elif isinstance(items_raw, dict):
        values.extend(items_raw.values())
    item = obj.get("item")
    if item is not None and item != "":
        values.append(item)
    for key in ("questItem", "markerItem"):
        raw = obj.get(key)
        if raw is None or raw == "":
            continue
        if isinstance(raw, str) and raw in quest_items:
            values.append(quest_items[raw])
        else:
            values.append(raw)
    return values


def _task_objective_search_text(
    objectives: list[Any],
    locale: dict[str, Any],
    *,
    quest_items: dict[str, dict[str, Any]] | None = None,
) -> str:
    """为任务目录搜索建立私有索引文本，不扩张对外任务摘要字段。"""
    item_map = quest_items or {}
    parts: list[str] = []
    seen: set[str] = set()

    def add(value: Any) -> None:
        text = str(value or "").strip()
        if text and text not in seen:
            seen.add(text)
            parts.append(text)

    for obj in objectives:
        if not isinstance(obj, dict):
            continue
        add(_resolve_obj_description(obj, locale))
        raw_items = obj.get("items")
        if str(obj.get("type") or "").strip() == "sellItem" and isinstance(raw_items, list) and len(raw_items) > 50:
            # 超大 sellItem（如售卖 3000+ 件物品）不展开进搜索文本，避免索引膨胀
            continue
        for item in _objective_item_values(obj, item_map):
            if not _id_of(item):
                continue
            ref = _named_ref(item, locale, kind="item", quest_items=item_map)
            add(ref.get("name"))
            add(ref.get("slug"))
            add(ref.get("id"))
    return " ".join(parts)


def _project_objective(
    obj: dict[str, Any],
    locale: dict[str, Any],
    *,
    quest_items: dict[str, dict[str, Any]] | None = None,
    tasks_by_id: dict[str, dict[str, Any]] | None = None,
    maps_locale: dict[str, Any] | None = None,
    items_locale: dict[str, Any] | None = None,
) -> dict[str, Any]:
    maps_raw = obj.get("maps") if isinstance(obj.get("maps"), list) else []
    maps = [_named_ref(m, locale, kind="map") for m in maps_raw if _id_of(m)]
    item_refs = _objective_item_values(obj, quest_items or {})
    seen: set[str] = set()
    items: list[dict[str, str]] = []
    for raw in item_refs:
        if not _id_of(raw):
            continue
        ref = _named_ref(raw, locale, kind="item", quest_items=quest_items)
        ident = ref["id"]
        if ident in seen:
            continue
        seen.add(ident)
        items.append(ref)
    count = obj.get("count")
    exit_status, exit_name = normalize_objective_exit(obj)
    exit_status = _unique_texts([_localize_exit_status(status, locale) for status in exit_status])
    exit_name = _localize_exit_name(exit_name, locale, maps_locale)
    target_names = _unique_texts(
        [_localize_target(str(name), locale) for name in (obj.get("targetNames") or []) if str(name).strip()]
    )
    target = str(obj.get("target") or "").strip()
    if target:
        target_names = _unique_texts([*target_names, _localize_target(target, locale)])
    skill_name, skill_level = _project_skill(obj.get("skillLevel") or obj.get("skill"))
    skill_name = _localize_skill(skill_name, locale)
    trader_raw = obj.get("trader")
    trader = _named_ref(trader_raw, locale, kind="trader") if _id_of(trader_raw) else None
    station_raw = obj.get("hideoutStation") or obj.get("station")
    hideout_station = _named_ref(station_raw, locale, kind="station") if _id_of(station_raw) else None
    related = _fail_task_ref(obj.get("task"), locale, tasks_by_id)
    obj_type = str(obj.get("type") or "")
    trader_level = _opt_int(obj.get("level")) if obj_type == "traderLevel" else None
    standing_cmp = None
    if obj_type == "traderStanding":
        standing_cmp = _project_number_compare({"compareMethod": obj.get("compareMethod"), "value": obj.get("value")})
    categories = _named_refs(obj.get("containsCategory"), locale, kind="category")
    _localize_categories(categories, items_locale)
    traders_plural = _named_refs(obj.get("traders"), locale, kind="trader")
    global_variable = _project_global_variable(obj.get("globalVariable"))
    raw_effects = obj.get("effects")
    effects = (
        _unique_texts([_localize_effect(str(item), locale, items_locale) for item in raw_effects if str(item).strip()])
        if isinstance(raw_effects, list)
        else []
    )
    return {
        "id": str(obj.get("id") or ""),
        "type": obj_type,
        "description": _resolve_obj_description(obj, locale),
        "optional": _as_bool(obj.get("optional")),
        "count": _as_int(count) if count is not None and count != "" else None,
        "maps": maps,
        "items": items,
        "found_in_raid": _as_bool(obj.get("foundInRaid")) if "foundInRaid" in obj else None,
        "required_keys": _project_required_key_groups(obj.get("requiredKeys"), locale, quest_items=quest_items),
        "exit_status": exit_status,
        "exit_name": exit_name,
        "zones": _project_zones(obj.get("zones"), locale),
        "possible_locations": _project_possible_locations(obj.get("possibleLocations"), locale),
        "target_names": target_names,
        "body_parts": _unique_texts(
            [_localize_body_part(str(part), locale) for part in (obj.get("bodyParts") or []) if str(part).strip()]
        ),
        "shot_type": str(obj.get("shotType") or "").strip(),
        "distance": _project_number_compare(obj.get("distance")),
        "using_weapon": _named_refs(obj.get("usingWeapon"), locale, kind="item", quest_items=quest_items),
        "using_weapon_mods": _named_ref_groups(
            obj.get("usingWeaponMods"), locale, kind="item", quest_items=quest_items
        ),
        "wearing": _named_ref_groups(obj.get("wearing"), locale, kind="item", quest_items=quest_items),
        "not_wearing": _named_refs(obj.get("notWearing"), locale, kind="item", quest_items=quest_items),
        "use_any": _named_refs(obj.get("useAny"), locale, kind="item", quest_items=quest_items),
        "contains_all": _named_refs(obj.get("containsAll"), locale, kind="item", quest_items=quest_items),
        "contains_category": categories,
        "attributes": _project_objective_attributes(obj),
        "health_effect": _localize_health_effect(_project_health_effect(obj.get("healthEffect")), locale),
        "player_health_effect": _localize_health_effect(_project_health_effect(obj.get("playerHealthEffect")), locale),
        "enemy_health_effect": _localize_health_effect(_project_health_effect(obj.get("enemyHealthEffect")), locale),
        "time_from_hour": _opt_int(obj.get("timeFromHour")),
        "time_until_hour": _opt_int(obj.get("timeUntilHour")),
        "dog_tag_level": _opt_int(obj.get("dogTagLevel")),
        "min_durability": _opt_int(obj.get("minDurability")),
        "max_durability": _opt_int(obj.get("maxDurability")),
        "skill_name": skill_name,
        "skill_level": skill_level,
        "hideout_station": hideout_station,
        "station_level": _opt_int(obj.get("stationLevel")),
        "trader": trader,
        "traders": traders_plural,
        "trader_level": trader_level,
        "standing": standing_cmp,
        "player_level": _opt_int(obj.get("playerLevel")),
        "global_variable": global_variable,
        "effects": effects,
        "related_tasks": [related] if related else [],
        "related_status": [str(item).strip() for item in (obj.get("status") or []) if str(item).strip()],
    }


def _fail_task_ref(
    value: Any,
    locale: dict[str, Any],
    tasks_by_id: dict[str, dict[str, Any]] | None,
    *,
    allow_missing_id: bool = False,
) -> dict[str, Any] | None:
    ident = _id_of(value)
    if not ident:
        if not allow_missing_id or not isinstance(value, dict):
            return None
        raw_name = str(value.get("name") or "").strip()
        raw_slug = str(value.get("normalizedName") or "").strip()
        if not raw_name and not raw_slug:
            return None
        trader_raw = value.get("trader")
        trader_id = _id_of(trader_raw)
        trader_slug = ""
        trader_name = ""
        if trader_id:
            trader = _named_ref(trader_raw, locale, kind="trader")
            trader_id = str(trader.get("id") or trader_id)
            trader_slug = str(trader.get("slug") or "")
            trader_name = str(trader.get("name") or "")
        return {
            "id": "",
            "slug": raw_slug,
            "name": raw_name or raw_slug,
            "trader_id": trader_id,
            "trader_slug": trader_slug,
            "trader_name": trader_name,
        }
    blob: dict[str, Any]
    if isinstance(value, dict):
        blob = dict(value)
        blob.setdefault("id", ident)
    else:
        blob = {"id": ident}
    other = (tasks_by_id or {}).get(ident)
    if isinstance(other, dict):
        if not str(blob.get("name") or "").strip():
            blob["name"] = other.get("name")
        if not str(blob.get("normalizedName") or "").strip():
            blob["normalizedName"] = other.get("normalizedName")
        if blob.get("trader") in (None, ""):
            blob["trader"] = other.get("trader")
    named = _named_ref(blob, locale, kind="task")
    if not named["id"]:
        return None
    trader_raw = blob.get("trader")
    trader_id = _id_of(trader_raw)
    trader_slug = ""
    trader_name = ""
    if trader_id:
        trader = _named_ref(trader_raw, locale, kind="trader")
        trader_id = str(trader.get("id") or trader_id)
        trader_slug = str(trader.get("slug") or "")
        trader_name = str(trader.get("name") or "")
    return {
        "id": named["id"],
        "slug": named.get("slug") or "",
        "name": named.get("name") or "",
        "trader_id": trader_id,
        "trader_slug": trader_slug,
        "trader_name": trader_name,
    }


def _fail_task_dedupe_key(
    task_ref: dict[str, Any],
    *,
    cond_type: str,
    statuses: list[str],
    description: str,
) -> str:
    """失败条件优先按 task_id 去重；缺 ID 时才退化为规范化名称 + 条件。"""
    task_id = str(task_ref.get("id") or "").strip().lower()
    if task_id:
        return f"id:{task_id}"
    norm_name = " ".join(str(task_ref.get("name") or task_ref.get("slug") or "").strip().lower().split())
    norm_status = ",".join(sorted({s.strip().lower() for s in statuses if s.strip()}))
    norm_desc = " ".join(str(description or "").strip().lower().split())
    return f"name:{norm_name}|type:{cond_type.strip().lower()}|status:{norm_status}|desc:{norm_desc}"


def _project_fail_condition(
    obj: dict[str, Any],
    locale: dict[str, Any],
    *,
    tasks_by_id: dict[str, dict[str, Any]] | None = None,
    quest_items: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    exit_status, _exit_name = normalize_objective_exit(obj)
    exit_status = _unique_texts([_localize_exit_status(status, locale) for status in exit_status])
    cond_type = str(obj.get("type") or "")
    description = _resolve_obj_description(obj, locale)
    statuses = [str(item).strip() for item in (obj.get("status") or []) if str(item).strip()]
    raw_task = obj.get("task")
    if raw_task is None:
        raw_task = obj.get("taskId")
    task_ref = _fail_task_ref(raw_task, locale, tasks_by_id, allow_missing_id=True)
    trader_raw = obj.get("trader")
    trader = _named_ref(trader_raw, locale, kind="trader") if _id_of(trader_raw) else None
    out: dict[str, Any] = {
        "id": str(obj.get("id") or ""),
        "type": cond_type,
        "description": description,
        "status": statuses,
        "tasks": [task_ref] if task_ref else [],
        "exit_status": exit_status,
        "trader": trader,
    }
    if cond_type.strip() != "taskStatus":
        maps_raw = obj.get("maps") if isinstance(obj.get("maps"), list) else []
        maps = [_named_ref(m, locale, kind="map") for m in maps_raw if _id_of(m)]
        target_names = _unique_texts(
            [_localize_target(str(name), locale) for name in (obj.get("targetNames") or []) if str(name).strip()]
        )
        target = str(obj.get("target") or "").strip()
        if target:
            target_names = _unique_texts([*target_names, _localize_target(target, locale)])
        item_refs: list[dict[str, Any]] = []
        seen_items: set[str] = set()
        for raw_item in _objective_item_values(obj, quest_items or {}):
            if not _id_of(raw_item):
                continue
            ref = _named_ref(raw_item, locale, kind="item", quest_items=quest_items)
            if ref["id"] and ref["id"] not in seen_items:
                seen_items.add(ref["id"])
                item_refs.append(ref)
        count_val = obj.get("count")
        standing = None
        if obj.get("compareMethod") or obj.get("value") is not None:
            standing = _project_number_compare({"compareMethod": obj.get("compareMethod"), "value": obj.get("value")})
        out.update(
            {
                "maps": maps,
                "count": _as_int(count_val) if count_val is not None and count_val != "" else None,
                "shot_type": str(obj.get("shotType") or "").strip(),
                "target_names": target_names,
                "time_from_hour": _opt_int(obj.get("timeFromHour")),
                "time_until_hour": _opt_int(obj.get("timeUntilHour")),
                "use_any": _named_refs(obj.get("useAny"), locale, kind="item", quest_items=quest_items),
                "items": item_refs,
                "wearing": _named_ref_groups(obj.get("wearing"), locale, kind="item", quest_items=quest_items),
                "not_wearing": _named_refs(obj.get("notWearing"), locale, kind="item", quest_items=quest_items),
                "zones": _project_zones(obj.get("zones"), locale),
                "standing": standing,
            }
        )
    return out


def _project_fail_conditions(
    raw: Any,
    locale: dict[str, Any],
    *,
    tasks_by_id: dict[str, dict[str, Any]] | None = None,
    quest_items: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    seen_task_keys: set[str] = set()
    for obj in raw:
        if not isinstance(obj, dict):
            continue
        cond = _project_fail_condition(obj, locale, tasks_by_id=tasks_by_id, quest_items=quest_items)
        if cond["type"].strip() == "taskStatus" and cond["tasks"]:
            deduped_tasks: list[dict[str, Any]] = []
            for task_ref in cond["tasks"]:
                real_desc = "" if cond["description"].strip() == cond["id"].strip() else cond["description"]
                key = _fail_task_dedupe_key(
                    task_ref,
                    cond_type=cond["type"],
                    statuses=cond["status"],
                    description=real_desc,
                )
                if key in seen_task_keys:
                    continue
                seen_task_keys.add(key)
                deduped_tasks.append(task_ref)
            if not deduped_tasks:
                continue
            cond["tasks"] = deduped_tasks
        out.append(cond)
    return out


def _project_point(value: Any) -> dict[str, float | None] | None:
    if not isinstance(value, dict):
        return None
    x = _as_float(value.get("x"))
    z = _as_float(value.get("z"))
    if x is None or z is None or not (math.isfinite(x) and math.isfinite(z)):
        return None
    y_raw = value.get("y")
    y = None if isinstance(y_raw, bool) else _as_float(y_raw)
    if y is not None and not math.isfinite(y):
        y = None
    return {"x": x, "y": y, "z": z}


def _norm_zone_coord(value: float | None) -> str:
    if value is None or not math.isfinite(value):
        return "none"
    rounded = round(float(value), 3)
    if rounded == 0.0:
        rounded = 0.0
    return f"{rounded:.3f}"


def _norm_outline_key(outline: list[dict[str, float | None]]) -> str:
    if not outline:
        return ""
    pts = [f"{_norm_zone_coord(p['x'])},{_norm_zone_coord(p['y'])},{_norm_zone_coord(p['z'])}" for p in outline]
    if len(pts) >= 3:
        if pts[0] == pts[-1]:
            pts = pts[:-1]
        if pts:
            n = len(pts)
            candidates = [tuple(seq[i:] + seq[:i]) for seq in (pts, list(reversed(pts))) for i in range(n)]
            return ";".join(min(candidates))
    return ";".join(pts)


def _zone_dedupe_key(
    zone_id: str,
    point: dict[str, float | None] | None,
    outline: list[dict[str, float | None]],
    *,
    map_key: str = "",
    top: float | None = None,
    bottom: float | None = None,
) -> str:
    """按地图、可信区域身份、规范化几何与高度范围判等。"""
    norm_map = str(map_key or "").strip().lower()
    norm_id = str(zone_id or "").strip()
    geom_parts: list[str] = []
    if point is not None:
        geom_parts.append(
            f"pt:{_norm_zone_coord(point['x'])},{_norm_zone_coord(point['y'])},{_norm_zone_coord(point['z'])}"
        )
    outline_key = _norm_outline_key(outline)
    if outline_key:
        geom_parts.append(f"ol:{outline_key}")
    if not geom_parts and not norm_id:
        return ""
    height = f"h:{_norm_zone_coord(bottom)}..{_norm_zone_coord(top)}"
    return f"m:{norm_map}|id:{norm_id}|{'|'.join(geom_parts)}|{height}"


def _project_zones(raw: Any, locale: dict[str, Any]) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in raw:
        if not isinstance(row, dict):
            continue
        map_ref = _named_ref(row.get("map"), locale, kind="map")
        point = _project_point(row.get("position"))
        outline = [pt for item in (row.get("outline") or []) if (pt := _project_point(item)) is not None]
        if not point and not outline:
            continue
        zone_id = str(row.get("id") or "")
        top = _as_float(row.get("top"))
        bottom = _as_float(row.get("bottom"))
        map_key = str(map_ref.get("id") or map_ref.get("slug") or "")
        dedupe = _zone_dedupe_key(zone_id, point, outline, map_key=map_key, top=top, bottom=bottom)
        if dedupe:
            if dedupe in seen:
                continue
            seen.add(dedupe)
        raw_name = str(row.get("name") or "").strip()
        zone_name = (_locale_lookup(locale, raw_name) or raw_name) if raw_name else ""
        out.append(
            {
                "id": zone_id,
                "name": zone_name,
                "map_id": map_ref.get("id") or "",
                "map_slug": map_ref.get("slug") or "",
                "map_name": map_ref.get("name") or "",
                "x": None if not point else point["x"],
                "y": None if not point else point["y"],
                "z": None if not point else point["z"],
                "outline": outline,
                "top": top,
                "bottom": bottom,
            }
        )
    return out


def _project_possible_locations(raw: Any, locale: dict[str, Any]) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    for row in raw:
        if not isinstance(row, dict):
            continue
        map_ref = _named_ref(row.get("map"), locale, kind="map")
        positions = [pt for item in (row.get("positions") or []) if (pt := _project_point(item)) is not None]
        if not positions:
            continue
        out.append(
            {
                "map_id": map_ref.get("id") or "",
                "map_slug": map_ref.get("slug") or "",
                "map_name": map_ref.get("name") or "",
                "positions": positions,
            }
        )
    return out


def _project_required_key_groups(
    raw: Any,
    locale: dict[str, Any],
    *,
    quest_items: dict[str, dict[str, Any]] | None = None,
) -> list[list[dict[str, str]]]:
    """目标 requiredKeys：外层多组（多扇门），内层为可替换钥匙（或）。"""
    if not isinstance(raw, list) or not raw:
        return []
    groups: list[list[dict[str, str]]] = []
    for group in raw:
        items = group if isinstance(group, list) else [group]
        refs = [_named_ref(i, locale, kind="item", quest_items=quest_items) for i in items if _id_of(i)]
        if refs:
            groups.append(refs)
    return groups


def _needed_keys_from_objectives(
    objectives: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    by_map: dict[str, dict[str, Any]] = {}
    for obj in objectives:
        maps = obj.get("maps") if isinstance(obj.get("maps"), list) else []
        map_ref = maps[0] if maps else {"id": "", "slug": "", "name": ""}
        mid = str(map_ref.get("id") or "")
        bucket = by_map.setdefault(mid, {"map": map_ref, "keys": [], "_seen": set()})
        seen: set[str] = bucket["_seen"]
        for group in obj.get("required_keys") or []:
            for ref in group:
                ident = str(ref.get("id") or "").strip()
                if ident and ident not in seen:
                    seen.add(ident)
                    bucket["keys"].append(ref)
    return [{"map": row["map"], "keys": row["keys"]} for row in by_map.values() if row["keys"]]


def _project_rewards(
    raw: Any,
    locale: dict[str, Any],
    *,
    quest_items: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    out = _empty_rewards()
    if not isinstance(raw, dict):
        return out
    items_out: list[dict[str, Any]] = []
    for row in raw.get("items") or []:
        if not isinstance(row, dict):
            continue
        item_ref = _named_ref(row.get("item"), locale, kind="item", quest_items=quest_items)
        if not item_ref["id"]:
            continue
        items_out.append({**item_ref, "count": _as_int(row.get("count"), 1)})
    standing: list[dict[str, Any]] = []
    for row in raw.get("traderStanding") or []:
        if not isinstance(row, dict):
            continue
        trader = _named_ref(row.get("trader"), locale, kind="trader")
        standing.append({**trader, "standing": float(row.get("standing") or 0)})
    offers: list[dict[str, Any]] = []
    for row in raw.get("offerUnlock") or []:
        offer = _project_offer_unlock(row, locale, quest_items=quest_items)
        if offer:
            offers.append(offer)
    skills: list[dict[str, Any]] = []
    for row in raw.get("skillLevelReward") or []:
        name, level = _project_skill(row)
        name = _localize_skill(name, locale)
        if not name and level is None:
            continue
        skills.append({"name": name, "level": 0 if level is None else level})
    traders = _named_refs(raw.get("traderUnlock"), locale, kind="trader")
    crafts: list[dict[str, Any]] = []
    for row in raw.get("craftUnlock") or []:
        craft = _project_craft_unlock(row, locale, quest_items=quest_items)
        if craft:
            crafts.append(craft)
    achievements: list[dict[str, Any]] = []
    for row in raw.get("achievement") or []:
        ref = _project_image_ref(row, locale)
        if ref:
            achievements.append(ref)
    customizations: list[dict[str, Any]] = []
    for row in raw.get("customization") or []:
        ref = _project_image_ref(row, locale)
        if ref:
            customizations.append(ref)
    dialogue_unlock = _named_refs(raw.get("traderDialogueUnlock"), locale, kind="trader")
    out.update(
        {
            "items": items_out,
            "trader_standing": standing,
            "offer_unlock": offers,
            "skill_level_reward": skills,
            "trader_unlock": traders,
            "craft_unlock": crafts,
            "achievement": achievements,
            "customization": customizations,
            "trader_dialogue_unlock": dialogue_unlock,
        }
    )
    return out


def _project_task_requirements(
    raw: Any,
    locale: dict[str, Any],
    *,
    tasks_by_id: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for entry in parse_task_requirements(raw):
        ref = _fail_task_ref(entry["task_ref"], locale, tasks_by_id)
        if ref is None:
            continue
        ident = str(ref.get("id") or "").strip()
        if not ident:
            continue
        missing = bool(tasks_by_id is not None and ident not in tasks_by_id)
        out.append({**ref, "status": list(entry["statuses"]), "missing": missing})
    return out


def _collect_unlocks(
    task_id: str,
    locale: dict[str, Any],
    tasks_by_id: dict[str, dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    if not task_id or not tasks_by_id:
        return []
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for other_id, other in tasks_by_id.items():
        if other_id == task_id or not isinstance(other, dict):
            continue
        matched_entry = next(
            (entry for entry in parse_task_requirements(other.get("taskRequirements")) if entry["id"] == task_id),
            None,
        )
        if matched_entry is None:
            continue
        if other_id in seen:
            continue
        seen.add(other_id)
        ref = _fail_task_ref(other, locale, tasks_by_id)
        if ref is None:
            continue
        out.append({**ref, "status": list(matched_entry["statuses"]), "missing": False})
    out.sort(key=lambda row: (str(row.get("trader_slug") or ""), str(row.get("name") or "")))
    return out


_LOYALTY_REQ_TYPES = frozenset({"", "level", "loyaltyLevel", "loyalty"})


def _raw_trader_requirements(raw: dict[str, Any]) -> list[Any] | None:
    """三态语义：缺省继承 legacy traderLevelRequirements；显式 [] 清空不回退。"""
    blob = raw.get("traderRequirements")
    if isinstance(blob, list):
        return blob
    legacy = raw.get("traderLevelRequirements")
    if isinstance(legacy, list):
        return legacy
    return None


def task_min_trader_level(raw: dict[str, Any], trader_id: str = "") -> int:
    """任务所属商人的信任度等级。没有本商人要求时按游戏默认归到 1。"""
    blob = _raw_trader_requirements(raw)
    if blob is None:
        return 1
    own = (trader_id or "").strip()
    best = 0
    for row in blob:
        if not isinstance(row, dict):
            continue
        req_trader = _id_of(row.get("trader"))
        if own and req_trader and req_trader != own:
            continue
        req_type = str(row.get("requirementType") or row.get("type") or "").strip()
        if req_type not in _LOYALTY_REQ_TYPES:
            continue
        value = row.get("value")
        if value is None:
            value = row.get("level")
        level = _as_int(value)
        if level > best:
            best = level
    return best if best > 0 else 1


def _project_trader_requirements(
    raw: Any,
    locale: dict[str, Any],
) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    for row in raw:
        if not isinstance(row, dict):
            continue
        trader = _named_ref(row.get("trader"), locale, kind="trader")
        if not trader["id"] and not trader["slug"]:
            continue
        value = row.get("value")
        if value is None:
            value = row.get("level")
        req_type = str(row.get("requirementType") or row.get("type") or "").strip()
        out.append(
            {
                **trader,
                "requirement_type": req_type,
                "value": _as_number(value),
                "compare_method": str(row.get("compareMethod") or ""),
            }
        )
    return out


def project_task_detail(
    raw: dict[str, Any],
    locale: dict[str, Any],
    *,
    quest_items: dict[str, dict[str, Any]] | None = None,
    tasks_by_id: dict[str, dict[str, Any]] | None = None,
    include_unlocks: bool = True,
    maps_locale: dict[str, Any] | None = None,
    items_locale: dict[str, Any] | None = None,
    prestige_by_id: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    summary = project_task_summary(raw, locale, quest_items=quest_items, prestige_by_id=prestige_by_id)
    if summary is None:
        return None
    locale = locale or {}
    objectives = [
        _project_objective(
            obj,
            locale,
            quest_items=quest_items,
            tasks_by_id=tasks_by_id,
            maps_locale=maps_locale,
            items_locale=items_locale,
        )
        for obj in (raw.get("objectives") or [])
        if isinstance(obj, dict)
    ]
    keys_out: list[dict[str, Any]] = []
    for row in raw.get("neededKeys") or []:
        if not isinstance(row, dict):
            continue
        map_ref = _named_ref(row.get("map"), locale, kind="map")
        keys = [
            _named_ref(k, locale, kind="item", quest_items=quest_items) for k in (row.get("keys") or []) if _id_of(k)
        ]
        if keys:
            keys_out.append({"map": map_ref, "keys": keys})
    if not keys_out:
        keys_out = _needed_keys_from_objectives(objectives)
    delay_min = _opt_int(raw.get("availableDelaySecondsMin"))
    delay_max = _opt_int(raw.get("availableDelaySecondsMax"))
    summary.update(
        {
            "objectives": objectives,
            "trader_requirements": _project_trader_requirements(
                _raw_trader_requirements(raw),
                locale,
            ),
            "task_requirements": _project_task_requirements(
                raw.get("taskRequirements"),
                locale,
                tasks_by_id=tasks_by_id,
            ),
            "unlocks": _collect_unlocks(summary["id"], locale, tasks_by_id) if include_unlocks else [],
            "start_rewards": _project_rewards(raw.get("startRewards"), locale, quest_items=quest_items),
            "finish_rewards": _project_rewards(raw.get("finishRewards"), locale, quest_items=quest_items),
            "fail_rewards": _project_rewards(
                raw.get("failureOutcome") or raw.get("failRewards"),
                locale,
                quest_items=quest_items,
            ),
            "needed_keys": keys_out,
            "fail_conditions": _project_fail_conditions(
                raw.get("failConditions"),
                locale,
                tasks_by_id=tasks_by_id,
                quest_items=quest_items,
            ),
            "restartable": _as_bool(raw.get("restartable")),
            "required_prestige": _project_prestige(raw.get("requiredPrestige"), locale, prestige_by_id=prestige_by_id),
            "other_requirements": _project_other_requirements(raw.get("otherRequirements"), locale),
            "available_delay_seconds_min": delay_min,
            "available_delay_seconds_max": delay_max,
        }
    )
    return summary
