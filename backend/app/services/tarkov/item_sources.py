"""物品来源 / 用途：items dump 没有 craftsFor、usedInTasks 等反查字段。

json.tarkov.dev 的物品对象只有买价/卖价等正向字段；GraphQL 的
bartersFor / craftsFor / receivedFromTasks / bartersUsing / craftsUsing /
usedInTasks / droppedBy 是 tarkov-api 运行时从 crafts / barters / tasks /
hideout / maps.mobs 算的。此处同样只扫已落库 dump，不打 GraphQL。
"""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy.orm import Session

from app.services.tarkov import guides as guides_svc
from app.services.tarkov import tasks as tasks_svc
from app.services.tarkov.guides import TarkovGuidesError
from app.services.tarkov.parse_cache import ModeCache, parsed_cache_key
from app.services.tarkov.tasks import TarkovTasksError

logger = logging.getLogger(__name__)

QUEST_KIND_START = "start"
QUEST_KIND_FINISH = "finish"
# 找到后再上交 / 藏匿 / 出售是同一批物品，需求数量只算消耗侧。
_ITEM_SPEND_OBJECTIVE_TYPES = frozenset(
    {
        "giveItem",
        "giveQuestItem",
        "plantItem",
        "plantQuestItem",
        "sellItem",
    }
)

# (task rows, locale)
_task_source_cache: ModeCache[tuple[list[dict[str, Any]], dict[str, Any]]] = ModeCache()


def empty_item_sources() -> dict[str, Any]:
    return {"barters": [], "crafts": [], "quest_rewards": [], "drops": []}


def empty_item_uses() -> dict[str, Any]:
    return {"barters": [], "crafts": [], "hideout": [], "tasks": []}


def _as_count(value: Any, default: float = 1) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    if number <= 0:
        return default
    if number == int(number):
        return int(number)
    return number


def _item_id(raw: Any) -> str:
    if isinstance(raw, dict):
        nested = raw.get("item")
        if nested is not None:
            ident = tasks_svc._id_of(nested)
            if ident:
                return ident
        return tasks_svc._id_of(raw)
    return str(raw or "").strip()


def _nested_reward_rows(row: dict[str, Any]) -> list[Any]:
    blob = row.get("contains")
    if not isinstance(blob, list):
        blob = row.get("containsItems")
    return blob if isinstance(blob, list) else []


def _reward_count_for_item(blob: Any, item_id: str) -> float | None:
    if not isinstance(blob, dict) or not item_id:
        return None
    total = 0.0
    hit = False
    for row in blob.get("items") or []:
        if not isinstance(row, dict):
            if _item_id(row) == item_id:
                hit = True
                total += 1
            continue
        count = _as_count(row.get("count"), 1)
        if _item_id(row) == item_id:
            hit = True
            total += count
        for inner in _nested_reward_rows(row):
            if not isinstance(inner, dict):
                if _item_id(inner) == item_id:
                    hit = True
                    total += 1
                continue
            if _item_id(inner) == item_id:
                hit = True
                total += _as_count(inner.get("count") or inner.get("quantity"), 1)
    if not hit:
        return None
    return _as_count(total, 1)


def _copy_trade_row(row: dict[str, Any], *, product_key: str) -> dict[str, Any]:
    product = row.get(product_key)
    out = {
        **row,
        "required_items": [dict(req) if isinstance(req, dict) else req for req in (row.get("required_items") or [])],
        product_key: dict(product) if isinstance(product, dict) else product,
    }
    if "required_quest_items" in row:
        out["required_quest_items"] = [
            dict(req) if isinstance(req, dict) else req for req in (row.get("required_quest_items") or [])
        ]
    return out


def _task_label(raw: dict[str, Any], locale: dict[str, Any]) -> str:
    task_id = str(raw.get("id") or "").strip()
    loc_name = tasks_svc._locale_lookup(locale, f"{task_id} name", f"{task_id} Name")
    name = loc_name or str(raw.get("name") or "").strip()
    if task_id and tasks_svc._is_placeholder_name(task_id, name):
        slug = str(raw.get("normalizedName") or "").strip()
        return slug.replace("-", " ").title() if slug else task_id
    return name or task_id


def _task_name_map(
    tasks: list[dict[str, Any]] | None,
    locale: dict[str, Any],
) -> dict[str, str]:
    out: dict[str, str] = {}
    for raw in tasks or []:
        if not isinstance(raw, dict):
            continue
        task_id = str(raw.get("id") or "").strip()
        if task_id:
            out[task_id] = _task_label(raw, locale)
    return out


def _fill_unlock_names(
    rows: list[dict[str, Any]],
    labels: dict[str, str],
) -> None:
    for row in rows:
        task_id = str(row.get("task_unlock") or "").strip()
        row["task_unlock_name"] = labels.get(task_id, "") if task_id else ""


def _item_task_step(
    step_id: str,
    step_type: str,
    count: float | None,
    found_in_raid: bool | None,
    text: str = "",
) -> dict[str, Any]:
    return {
        "id": step_id,
        "type": step_type,
        "count": count,
        "found_in_raid": found_in_raid,
        "text": text,
    }


def _objective_step_type(obj: dict[str, Any], item_id: str) -> str:
    typed = str(obj.get("type") or "").strip()
    if typed:
        return typed
    if item_id in _iter_nested_item_ids(obj.get("wearing")):
        return "wearing"
    if item_id in _iter_nested_item_ids(obj.get("usingWeapon")):
        return "usingWeapon"
    groups = obj.get("requiredKeys")
    if groups is None:
        groups = obj.get("required_keys")
    if item_id in _iter_nested_item_ids(groups):
        return "neededKeys"
    return ""


def _merge_task_relation_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        tid = str(row.get("id") or "").strip()
        if not tid:
            continue
        if tid not in merged:
            copied = dict(row)
            copied["steps"] = [dict(step) if isinstance(step, dict) else step for step in (row.get("steps") or [])]
            merged[tid] = copied
            order.append(tid)
            continue
        merged[tid]["steps"].extend(
            dict(step) if isinstance(step, dict) else step
            for step in (row.get("steps") or [])
            if isinstance(step, dict) or step
        )
    return [merged[tid] for tid in order]


def _quest_reward_row(
    raw: dict[str, Any],
    locale: dict[str, Any],
    *,
    kind: str,
    count: float,
) -> dict[str, Any]:
    task_id = str(raw.get("id") or "").strip()
    trader_raw = raw.get("trader")
    trader_id = tasks_svc._id_of(trader_raw)
    slug, tname = tasks_svc.trader_info(trader_id, trader_raw)
    return {
        "id": task_id,
        "name": _task_label(raw, locale),
        "trader_id": trader_id,
        "trader_slug": slug,
        "trader_name": tname.split("（", 1)[0] if tname else slug or trader_id,
        "kind": kind,
        "count": count,
        "steps": [
            _item_task_step(f"{task_id}-{kind}", kind, count, None),
        ],
    }


def collect_item_sources(
    item_id: str,
    *,
    barters: list[dict[str, Any]] | None = None,
    crafts: list[dict[str, Any]] | None = None,
    tasks: list[dict[str, Any]] | None = None,
    locale: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """从已 parse 的交换 / 制作、以及任务 raw 反查该物品的获取途径。"""
    ident = (item_id or "").strip()
    out = empty_item_sources()
    if not ident:
        return out
    loc = locale if isinstance(locale, dict) else {}
    unlock_names = _task_name_map(tasks, loc)

    for row in barters or []:
        if not isinstance(row, dict):
            continue
        offered = row.get("offered_item") if isinstance(row.get("offered_item"), dict) else {}
        if str(offered.get("id") or "").strip() != ident:
            continue
        out["barters"].append(_copy_trade_row(row, product_key="offered_item"))

    for row in crafts or []:
        if not isinstance(row, dict):
            continue
        product = row.get("product_item") if isinstance(row.get("product_item"), dict) else {}
        if str(product.get("id") or "").strip() != ident:
            continue
        out["crafts"].append(_copy_trade_row(row, product_key="product_item"))

    for raw in tasks or []:
        if not isinstance(raw, dict):
            continue
        task_id = str(raw.get("id") or "").strip()
        if not task_id:
            continue
        start_count = _reward_count_for_item(raw.get("startRewards"), ident)
        if start_count is not None:
            out["quest_rewards"].append(_quest_reward_row(raw, loc, kind=QUEST_KIND_START, count=start_count))
        finish_count = _reward_count_for_item(raw.get("finishRewards"), ident)
        if finish_count is not None:
            out["quest_rewards"].append(_quest_reward_row(raw, loc, kind=QUEST_KIND_FINISH, count=finish_count))

    out["barters"].sort(
        key=lambda row: (
            str(row.get("trader_name") or ""),
            int(row.get("min_trader_level") or 0),
            str(row.get("id") or ""),
        )
    )
    out["crafts"].sort(
        key=lambda row: (
            str(row.get("station_name") or ""),
            int(row.get("level") or 0),
            str(row.get("id") or ""),
        )
    )
    _fill_unlock_names(out["barters"], unlock_names)
    _fill_unlock_names(out["crafts"], unlock_names)
    out["quest_rewards"] = _merge_task_relation_rows(out["quest_rewards"])
    kind_rank = {QUEST_KIND_FINISH: 0, QUEST_KIND_START: 1}
    out["quest_rewards"].sort(
        key=lambda row: (
            kind_rank.get(str(row.get("kind") or ""), 9),
            str(row.get("trader_slug") or ""),
            str(row.get("name") or ""),
            str(row.get("id") or ""),
        )
    )
    return out


def _objective_found_in_raid(obj: dict[str, Any]) -> bool | None:
    if "foundInRaid" in obj:
        return bool(obj.get("foundInRaid"))
    if "found_in_raid" in obj:
        return bool(obj.get("found_in_raid"))
    return None


def _objective_note(obj: dict[str, Any], locale: dict[str, Any]) -> str:
    oid = str(obj.get("id") or "").strip()
    note = str(obj.get("description") or "").strip()
    resolved = tasks_svc._resolve_obj_description(obj, locale)
    if resolved:
        note = resolved
    if not note or note == oid:
        return ""
    if oid and tasks_svc._is_placeholder_name(oid, note):
        return ""
    if note.endswith(" description") or note.endswith(" Description"):
        return ""
    return note


def _iter_nested_item_ids(value: Any) -> list[str]:
    out: list[str] = []
    if isinstance(value, list):
        for row in value:
            out.extend(_iter_nested_item_ids(row))
        return out
    ident = _item_id(value)
    if ident:
        out.append(ident)
    return out


def _objective_mentions_item(obj: dict[str, Any], item_id: str) -> bool:
    if not item_id or not isinstance(obj, dict):
        return False
    for raw in tasks_svc._objective_item_values(obj, {}):
        if _item_id(raw) == item_id:
            return True
    for key in ("containsOne", "containsAll", "usingWeapon"):
        if item_id in _iter_nested_item_ids(obj.get(key)):
            return True
    for outfit in obj.get("wearing") or []:
        if item_id in _iter_nested_item_ids(outfit):
            return True
    for group in obj.get("usingWeaponMods") or []:
        if item_id in _iter_nested_item_ids(group):
            return True
    groups = obj.get("requiredKeys")
    if groups is None:
        groups = obj.get("required_keys")
    if item_id in _iter_nested_item_ids(groups):
        return True
    return False


def _task_needs_item_keys(raw: dict[str, Any], item_id: str) -> bool:
    for needed in raw.get("neededKeys") or raw.get("needed_keys") or []:
        if not isinstance(needed, dict):
            continue
        if item_id in _iter_nested_item_ids(needed.get("keys")):
            return True
    return False


def _positive_objective_count(obj: dict[str, Any]) -> float | None:
    count = obj.get("count")
    if count is None:
        return None
    try:
        number = float(count)
    except (TypeError, ValueError):
        return None
    if number <= 0:
        return None
    return number


def _task_item_need_count(
    objectives: list[Any],
    item_id: str,
) -> float | None:
    spend = 0.0
    spend_hit = False
    total = 0.0
    counted = False
    for obj in objectives:
        if not isinstance(obj, dict) or not _objective_mentions_item(obj, item_id):
            continue
        number = _positive_objective_count(obj)
        if number is None:
            continue
        counted = True
        total += number
        if str(obj.get("type") or "").strip() in _ITEM_SPEND_OBJECTIVE_TYPES:
            spend_hit = True
            spend += number
    if spend_hit:
        return _as_count(spend, 1)
    if counted:
        return _as_count(total, 1)
    return None


def _task_use_row(
    raw: dict[str, Any],
    locale: dict[str, Any],
    item_id: str,
) -> dict[str, Any] | None:
    notes: list[str] = []
    seen_notes: set[str] = set()
    steps: list[dict[str, Any]] = []
    fir: bool | None = None
    key_hit = _task_needs_item_keys(raw, item_id)
    hit = key_hit
    objectives = raw.get("objectives") or []
    for obj in objectives:
        if not isinstance(obj, dict) or not _objective_mentions_item(obj, item_id):
            continue
        hit = True
        note = _objective_note(obj, locale)
        if note and note not in seen_notes and len(notes) < 6:
            seen_notes.add(note)
            notes.append(note)
        flag = _objective_found_in_raid(obj)
        if flag is True:
            fir = True
        elif flag is False and fir is not True:
            fir = False
        number = _positive_objective_count(obj)
        steps.append(
            _item_task_step(
                str(obj.get("id") or ""),
                _objective_step_type(obj, item_id),
                _as_count(number, 1) if number is not None else None,
                flag,
                note,
            )
        )
    if key_hit and not any(str(step.get("type") or "") == "neededKeys" for step in steps):
        steps.append(
            _item_task_step(
                f"{str(raw.get('id') or '').strip()}-key",
                "neededKeys",
                None,
                None,
            )
        )
    if not hit:
        return None
    row = _quest_reward_row(raw, locale, kind="require", count=1)
    row.pop("kind", None)
    row["notes"] = notes
    row["found_in_raid"] = fir
    row["steps"] = steps
    need = _task_item_need_count(objectives, item_id)
    if need is None:
        row.pop("count", None)
    else:
        row["count"] = need
    return row


def _hideout_use_rows(
    stations: list[dict[str, Any]] | None,
    item_id: str,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for station in stations or []:
        if not isinstance(station, dict):
            continue
        for level in station.get("levels") or []:
            if not isinstance(level, dict):
                continue
            totals: dict[bool, float] = {}
            for req in level.get("item_requirements") or []:
                if not isinstance(req, dict):
                    continue
                if str(req.get("id") or "").strip() != item_id:
                    continue
                fir = bool(req.get("found_in_raid"))
                totals[fir] = totals.get(fir, 0) + _as_count(req.get("count"), 1)
            if not totals:
                continue
            for fir in (False, True):
                total = totals.get(fir)
                if total is None:
                    continue
                out.append(
                    {
                        "station_id": str(station.get("id") or ""),
                        "station_slug": str(station.get("slug") or ""),
                        "station_name": str(station.get("name") or ""),
                        "level": int(level.get("level") or 0),
                        "count": _as_count(total, 1),
                        "found_in_raid": fir,
                    }
                )
    out.sort(
        key=lambda row: (
            str(row.get("station_name") or ""),
            int(row.get("level") or 0),
            str(row.get("station_slug") or ""),
            int(bool(row.get("found_in_raid"))),
        )
    )
    return out


def collect_item_uses(
    item_id: str,
    *,
    barters: list[dict[str, Any]] | None = None,
    crafts: list[dict[str, Any]] | None = None,
    stations: list[dict[str, Any]] | None = None,
    tasks: list[dict[str, Any]] | None = None,
    locale: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """从交换材料 / 制作材料 / 藏身处建造 / 任务目标反查该物品的用途。"""
    ident = (item_id or "").strip()
    out = empty_item_uses()
    if not ident:
        return out
    loc = locale if isinstance(locale, dict) else {}
    unlock_names = _task_name_map(tasks, loc)

    for row in barters or []:
        if not isinstance(row, dict):
            continue
        if not any(
            isinstance(req, dict) and str(req.get("id") or "").strip() == ident
            for req in (row.get("required_items") or [])
        ):
            continue
        out["barters"].append(_copy_trade_row(row, product_key="offered_item"))

    for row in crafts or []:
        if not isinstance(row, dict):
            continue
        if not any(
            isinstance(req, dict) and str(req.get("id") or "").strip() == ident
            for req in (row.get("required_items") or [])
        ):
            continue
        out["crafts"].append(_copy_trade_row(row, product_key="product_item"))

    out["hideout"] = _hideout_use_rows(stations, ident)

    for raw in tasks or []:
        if not isinstance(raw, dict):
            continue
        if not str(raw.get("id") or "").strip():
            continue
        hit = _task_use_row(raw, loc, ident)
        if hit:
            out["tasks"].append(hit)

    out["barters"].sort(
        key=lambda row: (
            str(row.get("trader_name") or ""),
            int(row.get("min_trader_level") or 0),
            str(row.get("id") or ""),
        )
    )
    out["crafts"].sort(
        key=lambda row: (
            str(row.get("station_name") or ""),
            int(row.get("level") or 0),
            str(row.get("id") or ""),
        )
    )
    _fill_unlock_names(out["barters"], unlock_names)
    _fill_unlock_names(out["crafts"], unlock_names)
    out["tasks"].sort(
        key=lambda row: (
            str(row.get("trader_slug") or ""),
            str(row.get("name") or ""),
            str(row.get("id") or ""),
        )
    )
    return out


def _enrich_sources(db: Session, sources: dict[str, Any]) -> dict[str, Any]:
    needed: set[str] = set()
    for row in sources.get("barters") or []:
        needed |= guides_svc._collect_ids(row.get("required_items") or [])
        offered = row.get("offered_item") or {}
        if isinstance(offered, dict) and offered.get("id"):
            needed.add(str(offered["id"]))
    for row in sources.get("crafts") or []:
        needed |= guides_svc._collect_ids(row.get("required_items") or [])
        needed |= guides_svc._collect_ids(row.get("required_quest_items") or [])
        product = row.get("product_item") or {}
        if isinstance(product, dict) and product.get("id"):
            needed.add(str(product["id"]))
    items = guides_svc._lookup_items(db, needed)
    has_quest_reqs = any(
        isinstance(row, dict) and row.get("required_quest_items") for row in (sources.get("crafts") or [])
    )
    quest_items = guides_svc._load_task_quest_items(db) if has_quest_reqs else {}
    sources["barters"] = [
        {
            **row,
            "required_items": [
                guides_svc._enrich_item(req, items)
                for req in (row.get("required_items") or [])
                if isinstance(req, dict)
            ],
            "offered_item": guides_svc._enrich_item(row.get("offered_item") or {}, items),
        }
        for row in (sources.get("barters") or [])
        if isinstance(row, dict)
    ]
    sources["crafts"] = [
        {
            **row,
            "required_items": [
                guides_svc._enrich_item(req, items)
                for req in (row.get("required_items") or [])
                if isinstance(req, dict)
            ],
            "required_quest_items": [
                guides_svc._enrich_quest_item(req, items, quest_items)
                for req in (row.get("required_quest_items") or [])
                if isinstance(req, dict)
            ],
            "product_item": guides_svc._enrich_item(row.get("product_item") or {}, items),
        }
        for row in (sources.get("crafts") or [])
        if isinstance(row, dict)
    ]
    return sources


def _load_guide_rows_with_status(
    db: Session,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], str]:
    if guides_svc.get_hideout_raw(db) is None:
        return [], [], [], "unsynced"
    try:
        _source, parsed, _synced, _note = guides_svc.load_parsed_guides(db)
    except TarkovGuidesError as exc:
        logger.warning("item sources guides unavailable: %s", exc)
        return [], [], [], "error"
    barters = parsed.get("barters") if isinstance(parsed.get("barters"), list) else []
    crafts = parsed.get("crafts") if isinstance(parsed.get("crafts"), list) else []
    stations = parsed.get("stations") if isinstance(parsed.get("stations"), list) else []
    return barters, crafts, stations, "available"


def _load_guide_rows(
    db: Session,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    barters, crafts, stations, _status = _load_guide_rows_with_status(db)
    return barters, crafts, stations


def _task_rows_from_payload(
    payload: dict[str, Any],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    locale = tasks_svc._locale_map(payload)
    rows: list[dict[str, Any]] = []
    for tid, raw in tasks_svc._tasks_map(payload).items():
        if not isinstance(raw, dict):
            continue
        copied = dict(raw)
        copied["id"] = str(copied.get("id") or tid).strip()
        rows.append(copied)
    return rows, locale


def _load_task_rows_with_status(db: Session) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
    raw_row = tasks_svc.get_tasks_raw(db)
    if raw_row is None:
        return [], {}, "unsynced"
    synced = raw_row.synced_at.isoformat() if raw_row.synced_at else None
    hit = _task_source_cache.get(parsed_cache_key(db, synced, resource="tasks"))
    if hit is not None:
        return hit[0], hit[1], "available"
    try:
        _source, payload, synced_at, _note = tasks_svc._load_payload(db)
    except TarkovTasksError as exc:
        logger.warning("item sources tasks unavailable: %s", exc)
        return [], {}, "error"
    rows, locale = _task_rows_from_payload(payload)
    _task_source_cache.put(parsed_cache_key(db, synced_at, resource="tasks"), (rows, locale))
    return rows, locale, "available"


def _load_task_rows(db: Session) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    rows, locale, _status = _load_task_rows_with_status(db)
    return rows, locale


def collect_item_drops(
    item_id: str,
    boss_rows: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """从 maps/mobs 配装反查会掉这件物品的 Boss / 非 Boss。"""
    from app.services.tarkov.bosses import BOSS_KIND_BOSS, BOSS_KIND_ORDER, mob_loot_item_ids

    ident = (item_id or "").strip()
    if not ident:
        return []
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in boss_rows or []:
        if not isinstance(row, dict):
            continue
        if ident not in mob_loot_item_ids(row):
            continue
        mob_id = str(row.get("id") or "").strip()
        slug = str(row.get("slug") or "").strip()
        key = slug or mob_id
        if not key or key in seen:
            continue
        seen.add(key)
        kind = str(row.get("kind") or BOSS_KIND_BOSS).strip() or BOSS_KIND_BOSS
        parents = row.get("parent_ids")
        out.append(
            {
                "id": mob_id,
                "slug": slug,
                "name": str(row.get("name") or slug or mob_id),
                "kind": kind,
                "maps_label": str(row.get("maps_label") or ""),
                "portrait_link": str(row.get("portrait_link") or ""),
                "parent_ids": [
                    str(parent).strip()
                    for parent in (parents if isinstance(parents, list) else [])
                    if str(parent).strip()
                ],
            }
        )
    out.sort(
        key=lambda row: (
            BOSS_KIND_ORDER.get(str(row.get("kind") or ""), 9),
            str(row.get("name") or "").lower(),
            str(row.get("slug") or ""),
        )
    )
    return out


def _load_boss_rows_with_status(db: Session) -> tuple[list[dict[str, Any]], str]:
    from app.services.tarkov import bosses as bosses_svc

    if bosses_svc.get_maps_raw(db) is None:
        return [], "unsynced"
    try:
        _source, rows, _synced, _note = bosses_svc.load_parsed_bosses(db)
    except Exception:  # noqa: BLE001
        logger.warning("item drop sources unavailable", exc_info=True)
        return [], "error"
    return rows, "available"


def _load_boss_rows(db: Session) -> list[dict[str, Any]]:
    from app.services.tarkov import bosses as bosses_svc

    _source, rows, _synced, _note = bosses_svc.load_parsed_bosses(db)
    return rows


def attach_item_sources(db: Session, detail: dict[str, Any]) -> None:
    """物品详情反查来源与用途；缺 dump 或读取失败时保留空列表并附带 resource_status，不挡详情页。"""
    detail["sources"] = {**empty_item_sources(), "resource_status": {}}
    detail["uses"] = {**empty_item_uses(), "resource_status": {}}
    item_id = str(detail.get("id") or "").strip()
    if not item_id:
        return
    try:
        barters, crafts, stations, guides_status = _load_guide_rows_with_status(db)
        tasks, locale, tasks_status = _load_task_rows_with_status(db)
        sources = _enrich_sources(
            db,
            collect_item_sources(
                item_id,
                barters=barters,
                crafts=crafts,
                tasks=tasks,
                locale=locale,
            ),
        )
        uses = _enrich_sources(
            db,
            collect_item_uses(
                item_id,
                barters=barters,
                crafts=crafts,
                stations=stations,
                tasks=tasks,
                locale=locale,
            ),
        )
        sources["resource_status"] = {
            "barters": guides_status,
            "crafts": guides_status,
            "quest_rewards": tasks_status,
        }
        uses["resource_status"] = {
            "barters": guides_status,
            "crafts": guides_status,
            "hideout": guides_status,
            "tasks": tasks_status,
        }
        detail["sources"] = sources
        detail["uses"] = uses
    except Exception:  # noqa: BLE001
        logger.warning("item sources unavailable", exc_info=True)
        detail["sources"]["resource_status"] = {
            "barters": "error",
            "crafts": "error",
            "quest_rewards": "error",
            "drops": "error",
        }
        detail["uses"]["resource_status"] = {
            "barters": "error",
            "crafts": "error",
            "hideout": "error",
            "tasks": "error",
        }
        return
    try:
        boss_rows, drops_status = _load_boss_rows_with_status(db)
        detail["sources"]["drops"] = collect_item_drops(item_id, boss_rows) if drops_status == "available" else []
        detail["sources"]["resource_status"]["drops"] = drops_status
    except Exception:  # noqa: BLE001
        logger.warning("item drop sources unavailable", exc_info=True)
        detail["sources"]["drops"] = []
        detail["sources"]["resource_status"]["drops"] = "error"
