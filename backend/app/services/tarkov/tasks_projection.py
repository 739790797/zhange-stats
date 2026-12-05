"""逃离塔科夫任务摘要与详情纯投影（无数据库依赖）。"""

from __future__ import annotations

from typing import Any

from app.core.url_safety import safe_http_url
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
        "name_en": str(raw.get("nameEnglish") or raw.get("name_en") or ""),
        "objective_count": len(objectives),
        "objective_types": unique_objective_types(objectives),
        "objective_search_text": _task_objective_search_text(objectives, locale, quest_items=quest_items),
        "restartable": _as_bool(raw.get("restartable")),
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


def _attribute_is_unconstrained(name: str, method: str, value: Any) -> bool:
    """dump 的 buildAttributes 会带齐字段；≥0 与格仓下限是占位，不是门槛。"""
    if value is None or value == "":
        return True
    try:
        num = float(value)
    except (TypeError, ValueError):
        return False
    key = "".join(ch for ch in (name or "").strip().lower() if ch.isalnum())
    cmp = (method or "").strip()
    if cmp in _ATTR_MIN_CMP and num == 0:
        return True
    if key in {"width", "height"} and cmp in _ATTR_MIN_CMP:
        return True
    return False


def _project_attributes(raw: Any) -> list[dict[str, Any]]:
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
        out.append({"name": name, "compare_method": method, "value": value})
    return out


def _project_objective_attributes(obj: dict[str, Any]) -> list[dict[str, Any]]:
    attrs = _project_attributes(obj.get("attributes"))
    if attrs:
        return attrs
    return _project_attributes(obj.get("buildAttributes"))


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


def _project_dialogue(raw: dict[str, Any], locale: dict[str, Any]) -> dict[str, str]:
    """商人台词：dump 里是 messageId，正文走 tasks locale。"""

    def resolve(field: str) -> str:
        ident = str(raw.get(field) or "").strip()
        if not ident:
            return ""
        return _locale_lookup(
            locale,
            ident,
            f"{ident} description",
            f"{ident} Description",
            f"{ident} name",
            f"{ident} Name",
        )

    return {
        "description": resolve("descriptionMessageId"),
        "start": resolve("startMessageId"),
        "success": resolve("successMessageId"),
        "fail": resolve("failMessageId"),
    }


def _project_prestige(raw: Any, locale: dict[str, Any]) -> dict[str, Any] | None:
    if raw in (None, "", False):
        return None
    if isinstance(raw, dict):
        ident = str(raw.get("id") or "").strip()
        name = str(raw.get("name") or "").strip()
        if ident:
            loc = _locale_lookup(locale, f"{ident} name", f"{ident} Name")
            if loc:
                name = loc
        level = raw.get("prestigeLevel")
        if level is None:
            level = raw.get("prestige_level")
        if level is None:
            level = raw.get("level")
        icon = str(raw.get("imageLink") or raw.get("iconLink") or raw.get("image_link") or "").strip()
        if not ident and not name and level is None:
            return None
        return {
            "id": ident,
            "name": name or ident,
            "prestige_level": _as_int(level),
            "image_link": icon,
        }
    level = _opt_int(raw)
    if level is None:
        ident = str(raw).strip()
        if not ident:
            return None
        return {"id": ident, "name": ident, "prestige_level": 0, "image_link": ""}
    if level <= 0:
        return None
    return {"id": "", "name": "", "prestige_level": level, "image_link": ""}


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
        "zone_names": _project_zone_names(obj.get("zoneNames")),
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
        "trader_level": trader_level,
        "standing": standing_cmp,
        "player_level": _opt_int(obj.get("playerLevel")),
        "related_tasks": [related] if related else [],
        "related_status": [str(item).strip() for item in (obj.get("status") or []) if str(item).strip()],
    }


def _fail_task_ref(
    value: Any,
    locale: dict[str, Any],
    tasks_by_id: dict[str, dict[str, Any]] | None,
) -> dict[str, Any] | None:
    ident = _id_of(value)
    if not ident:
        return None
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


def _project_fail_condition(
    obj: dict[str, Any],
    locale: dict[str, Any],
    *,
    tasks_by_id: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    exit_status, _exit_name = normalize_objective_exit(obj)
    exit_status = _unique_texts([_localize_exit_status(status, locale) for status in exit_status])
    task_ref = _fail_task_ref(obj.get("task"), locale, tasks_by_id)
    trader_raw = obj.get("trader")
    trader = _named_ref(trader_raw, locale, kind="trader") if _id_of(trader_raw) else None
    statuses = [str(item).strip() for item in (obj.get("status") or []) if str(item).strip()]
    return {
        "id": str(obj.get("id") or ""),
        "type": str(obj.get("type") or ""),
        "description": _resolve_obj_description(obj, locale),
        "status": statuses,
        "tasks": [task_ref] if task_ref else [],
        "exit_status": exit_status,
        "trader": trader,
    }


def _project_fail_conditions(
    raw: Any,
    locale: dict[str, Any],
    *,
    tasks_by_id: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    return [_project_fail_condition(obj, locale, tasks_by_id=tasks_by_id) for obj in raw if isinstance(obj, dict)]


def _project_point(value: Any) -> dict[str, float] | None:
    if not isinstance(value, dict):
        return None
    x = _as_float(value.get("x"))
    z = _as_float(value.get("z"))
    if x is None or z is None:
        return None
    y = _as_float(value.get("y"))
    return {"x": x, "y": 0.0 if y is None else y, "z": z}


def _zone_dedupe_key(
    zone_id: str,
    point: dict[str, float] | None,
    outline: list[dict[str, float]],
) -> str:
    """json.tarkov.dev 常把同一触发区原样写两遍；同 id 但坐标不同的要保留。"""
    if point is not None:
        return f"{round(point['x'])}:{round(point['z'])}:{round(point['y'])}"
    if outline:
        cx = sum(item["x"] for item in outline) / len(outline)
        cz = sum(item["z"] for item in outline) / len(outline)
        return f"{round(cx)}:{round(cz)}"
    return f"id:{zone_id}" if zone_id else ""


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
        dedupe = _zone_dedupe_key(zone_id, point, outline)
        if dedupe:
            if dedupe in seen:
                continue
            seen.add(dedupe)
        top = _as_float(row.get("top"))
        bottom = _as_float(row.get("bottom"))
        out.append(
            {
                "id": zone_id,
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


def _project_zone_names(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        text = str(item or "").strip()
        if not text or text in seen:
            continue
        seen.add(text)
        out.append(text)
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
        }
    )
    return out


def _project_task_requirements(
    raw: Any,
    locale: dict[str, Any],
    *,
    tasks_by_id: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in raw:
        if not isinstance(row, dict):
            continue
        ref = _fail_task_ref(row.get("task"), locale, tasks_by_id)
        if ref is None:
            continue
        ident = str(ref.get("id") or "").strip()
        if not ident or ident in seen:
            continue
        seen.add(ident)
        statuses = [str(item).strip() for item in (row.get("status") or []) if str(item).strip()]
        out.append({**ref, "status": statuses})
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
        reqs = other.get("taskRequirements")
        if not isinstance(reqs, list):
            continue
        matched: list[str] = []
        for req in reqs:
            if not isinstance(req, dict):
                continue
            if _id_of(req.get("task")) != task_id:
                continue
            matched.extend(str(item).strip() for item in (req.get("status") or []) if str(item).strip())
        if not matched:
            continue
        if other_id in seen:
            continue
        seen.add(other_id)
        ref = _fail_task_ref(other, locale, tasks_by_id)
        if ref is None:
            continue
        out.append({**ref, "status": matched})
    out.sort(key=lambda row: (str(row.get("trader_slug") or ""), str(row.get("name") or "")))
    return out


_LOYALTY_REQ_TYPES = frozenset({"", "level", "loyaltyLevel", "loyalty"})


def task_min_trader_level(raw: dict[str, Any], trader_id: str = "") -> int:
    """任务所属商人的信任度等级。没有本商人要求时按游戏默认归到 1。"""
    blob = raw.get("traderRequirements")
    if not isinstance(blob, list):
        blob = raw.get("traderLevelRequirements")
    if not isinstance(blob, list):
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
) -> dict[str, Any] | None:
    summary = project_task_summary(raw, locale, quest_items=quest_items)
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
                raw.get("traderRequirements") or raw.get("traderLevelRequirements"),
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
            ),
            "restartable": _as_bool(raw.get("restartable")),
            "required_prestige": _project_prestige(raw.get("requiredPrestige"), locale),
            "available_delay_seconds_min": delay_min,
            "available_delay_seconds_max": delay_max,
            "dialogue": _project_dialogue(raw, locale),
        }
    )
    return summary
