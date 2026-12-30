"""枪匠任务：从 tasks dump 的 buildWeapon 投影约束，在工作台索引上对照 / 求解。

不 vendor EFTForge 的手抄 JSON。类别组保留 dump 嵌套（内层 OR、组间 AND）。
先局部替换，未达标时只对可完整枚举的小槽树判定无解。
"""

from __future__ import annotations

import copy
from itertools import product
from typing import Any

from sqlalchemy.orm import Session

from app.services.tarkov import tasks as tasks_svc
from app.services.tarkov import workbench as wb
from app.services.tarkov.parse_cache import ModeCache

# 任务 raw 表头 → collect_gunsmith_tasks 结果；表头变了一次换掉
_tasks_cache: ModeCache[list[dict[str, Any]]] = ModeCache()

_ATTR_KEYS = {
    "ergonomics": "ergonomics",
    "recoil": "recoil_sum",
    "recoilsum": "recoil_sum",
    "recoil_sum": "recoil_sum",
    "magazinecapacity": "mag_capacity",
    "magazine_capacity": "mag_capacity",
    "magsize": "mag_capacity",
    "sightingrange": "sighting_range",
    "effectivedistance": "sighting_range",
    "weight": "weight",
    "durability": "durability",
    "width": "width",
    "height": "height",
}

# 耐久在上交时检查；格仓要折叠，工作台暂不对照 ExtraSize。

_MIN_CMP = {">=", ">", "=>"}
_MAX_CMP = {"<=", "<", "=<"}
_EQ_CMP = {"==", "="}
_NEQ_CMP = {"!=", "<>"}

_SUPPORTED_LIVE_FIELDS = {
    "ergonomics",
    "recoil_sum",
    "weight",
    "mag_capacity",
    "sighting_range",
}

_SUPPORTED_LIVE_KEYS = {
    "min_ergonomics",
    "max_recoil_sum",
    "max_weight",
    "min_mag_capacity",
    "max_mag_capacity",
    "min_sighting_range",
}

_CANDIDATES_PER_SLOT = 24
_SEARCH_ITERS = 80
_EXACT_COMBINATIONS = 256


def _named_id(row: dict[str, Any] | None) -> str:
    if not isinstance(row, dict):
        return ""
    return str(row.get("id") or "").strip()


def _named_pack(row: dict[str, Any] | None) -> dict[str, str]:
    ident = _named_id(row)
    name = str((row or {}).get("name") or "").strip()
    return {"id": ident, "name": name or ident}


def _constraint_field(name: str) -> str:
    key = "".join(ch for ch in (name or "").strip().lower() if ch.isalnum() or ch == "_")
    return _ATTR_KEYS.get(key, "")


def constraint_details_from_attributes(attrs: list[dict[str, Any]] | None) -> dict[str, Any]:
    out: dict[str, float] = {}
    rules: list[dict[str, Any]] = []
    conflicts: list[str] = []
    strict_min: dict[str, bool] = {}
    strict_max: dict[str, bool] = {}
    exact_vals: dict[str, float] = {}
    neq_vals: dict[str, set[float]] = {}
    seen_sources: dict[tuple[str, str], dict[str, float]] = {}

    def _merge_min(field: str, value: float, strict: bool) -> None:
        key = f"min_{field}"
        if key not in out or value > out[key]:
            out[key] = value
            strict_min[field] = strict
        elif value == out[key] and strict:
            strict_min[field] = True

    def _merge_max(field: str, value: float, strict: bool) -> None:
        key = f"max_{field}"
        if key not in out or value < out[key]:
            out[key] = value
            strict_max[field] = strict
        elif value == out[key] and strict:
            strict_max[field] = True

    for row in attrs or []:
        if not isinstance(row, dict):
            continue
        name = str(row.get("name") or "")
        field = _constraint_field(name)
        if not field:
            continue
        raw = row.get("value")
        parsed = wb._optional_float(raw)
        if parsed is None:
            continue
        method = str(row.get("compare_method") or "").strip()
        if tasks_svc._attribute_is_unconstrained(name, method, parsed):
            continue
        source = str(row.get("source") or "").strip()
        rules.append(
            {
                "field": field,
                "name": name,
                "compare_method": method,
                "value": parsed,
                "source": source,
            }
        )
        if source:
            bucket = seen_sources.setdefault((field, method), {})
            if source not in bucket:
                bucket[source] = parsed
            for other_src, other_val in bucket.items():
                if other_src != source and other_val != parsed:
                    msg = f"{name or field}: 来源差异 ({other_src}={other_val}, {source}={parsed})"
                    if msg not in conflicts:
                        conflicts.append(msg)
        if method in _EQ_CMP:
            if field in exact_vals and exact_vals[field] != parsed:
                msg = f"{field}: 矛盾等值条件 ({exact_vals[field]} vs {parsed})"
                if msg not in conflicts:
                    conflicts.append(msg)
            exact_vals[field] = parsed
            _merge_min(field, parsed, False)
            _merge_max(field, parsed, False)
        elif method in _NEQ_CMP:
            neq_vals.setdefault(field, set()).add(parsed)
        elif method in _MIN_CMP or (not method and field == "ergonomics"):
            _merge_min(field, parsed, method == ">")
        elif method in _MAX_CMP or (not method and field in {"recoil_sum", "weight"}):
            _merge_max(field, parsed, method == "<")

    for field in {k.split("_", 1)[1] for k in out}:
        min_key = f"min_{field}"
        max_key = f"max_{field}"
        if min_key in out and max_key in out:
            lo = out[min_key]
            hi = out[max_key]
            if lo > hi or (lo == hi and (strict_min.get(field) or strict_max.get(field))):
                msg = f"{field}: 矛盾边界 ({lo} 与 {hi})"
                if msg not in conflicts:
                    conflicts.append(msg)
        if field in exact_vals and exact_vals[field] in neq_vals.get(field, set()):
            msg = f"{field}: 等值与不等值矛盾 ({exact_vals[field]})"
            if msg not in conflicts:
                conflicts.append(msg)

    return {
        "constraints": out,
        "constraint_rules": rules,
        "constraint_conflicts": conflicts,
    }


def constraints_from_attributes(attrs: list[dict[str, Any]] | None) -> dict[str, float]:
    return constraint_details_from_attributes(attrs)["constraints"]


def _raw_objective_map(raw_task: dict[str, Any]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for index, obj in enumerate(raw_task.get("objectives") or []):
        if not isinstance(obj, dict):
            continue
        ident = str(obj.get("id") or "").strip() or f"i:{index}"
        out[ident] = obj
    return out


def collect_gunsmith_tasks(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """从 tasks dump 抽出 buildWeapon；一条目标一行。"""
    locale = tasks_svc._locale_map(payload)
    quest_items = tasks_svc._quest_items_map(payload)
    tasks = tasks_svc._tasks_map(payload)
    out: list[dict[str, Any]] = []
    for raw in tasks.values():
        if not isinstance(raw, dict):
            continue
        detail = tasks_svc.project_task_detail(
            raw,
            locale,
            quest_items=quest_items,
            tasks_by_id=tasks,
            include_unlocks=False,
        )
        if detail is None:
            continue
        raw_objs = _raw_objective_map(raw)
        for obj in detail.get("objectives") or []:
            if not isinstance(obj, dict) or str(obj.get("type") or "") != "buildWeapon":
                continue
            obj_id = str(obj.get("id") or "").strip()
            items = [row for row in (obj.get("items") or []) if isinstance(row, dict)]
            weapon = items[0] if items else None
            weapon_id = _named_id(weapon)
            if not weapon_id:
                continue
            raw_obj = raw_objs.get(obj_id) or {}
            cat_groups = tasks_svc._named_ref_groups(
                raw_obj.get("containsCategory"),
                locale,
                kind="category",
            )
            if not cat_groups:
                cats = [_named_pack(row) for row in (obj.get("contains_category") or []) if _named_id(row)]
                cat_groups = [[row] for row in cats]
            required = [_named_pack(row) for row in (obj.get("contains_all") or []) if _named_id(row)]
            details = constraint_details_from_attributes(obj.get("attributes"))
            out.append(
                {
                    "id": f"{detail['id']}:{obj_id}" if obj_id else str(detail["id"]),
                    "task_id": str(detail.get("id") or ""),
                    "objective_id": obj_id,
                    "task_name": str(detail.get("name") or ""),
                    "trader_slug": str(detail.get("trader_slug") or ""),
                    "trader_name": str(detail.get("trader_name") or ""),
                    "faction_name": str(detail.get("faction_name") or "Any"),
                    "weapon_id": weapon_id,
                    "weapon_name": str((weapon or {}).get("name") or weapon_id),
                    "weapon_image": str((weapon or {}).get("icon_link") or ""),
                    "constraints": details["constraints"],
                    "constraint_rules": details["constraint_rules"],
                    "constraint_conflicts": details["constraint_conflicts"],
                    "required_items": required,
                    "required_category_groups": [
                        [_named_pack(row) for row in group if _named_id(row)] for group in cat_groups if group
                    ],
                }
            )
    out.sort(key=lambda row: (row["task_name"], row["objective_id"]))
    return out


def _placeholder(ident: str, name: str) -> bool:
    return tasks_svc._is_placeholder_name(ident, name)


def _apply_display_name(ref: dict[str, Any], names: dict[str, str]) -> None:
    ident = str(ref.get("id") or "").strip()
    if not ident:
        return
    name = str(ref.get("name") or "").strip()
    if name and not _placeholder(ident, name):
        return
    hit = names.get(ident)
    if hit:
        ref["name"] = hit


def _wanted_placeholder_ids(rows: list[dict[str, Any]]) -> tuple[set[str], set[str]]:
    items: set[str] = set()
    cats: set[str] = set()
    for row in rows:
        for item in row.get("required_items") or []:
            ident = str((item or {}).get("id") or "").strip()
            if ident and _placeholder(ident, str((item or {}).get("name") or "")):
                items.add(ident)
        for group in row.get("required_category_groups") or []:
            for cat in group or []:
                ident = str((cat or {}).get("id") or "").strip()
                if ident and _placeholder(ident, str((cat or {}).get("name") or "")):
                    cats.add(ident)
    return items, cats


def _names_from_index(index: wb.WorkbenchIndex | None, wanted: set[str]) -> dict[str, str]:
    if index is None:
        return {}
    out: dict[str, str] = {}
    for ident in wanted:
        item = index.items.get(ident)
        if item is None:
            continue
        name = str(item.name or item.short_name or "").strip()
        if name and not _placeholder(ident, name):
            out[ident] = name
    return out


def _names_from_items_dump(
    db: Session, wanted_items: set[str], wanted_cats: set[str]
) -> tuple[dict[str, str], dict[str, str]]:
    """占位名回退：走进程内 items 索引，别再整份解码 17MB dump。"""
    if not wanted_items and not wanted_cats:
        return {}, {}
    try:
        from app.services.tarkov import catalog as catalog_svc
        from app.services.tarkov.catalog import _row_from_raw
    except Exception:  # noqa: BLE001
        return {}, {}
    try:
        index = catalog_svc.peek_items_index(db)
    except Exception:  # noqa: BLE001
        return {}, {}
    if index is None:
        return {}, {}
    item_names: dict[str, str] = {}
    for ident in wanted_items:
        try:
            raw = index.get(ident)
        except Exception:  # noqa: BLE001
            continue
        if raw is None:
            continue
        name = str((_row_from_raw(ident, raw, index.locale) or {}).get("name") or "").strip()
        if name and not _placeholder(ident, name):
            item_names[ident] = name
    try:
        cat_names = catalog_svc.lookup_category_names_in(index.catalogs, index.locale, wanted_cats)
    except Exception:  # noqa: BLE001
        cat_names = {}
    return item_names, cat_names


def _fill_gunsmith_display_names(
    db: Session | None,
    rows: list[dict[str, Any]],
    index: wb.WorkbenchIndex | None,
) -> None:
    wanted_items, wanted_cats = _wanted_placeholder_ids(rows)
    item_names = _names_from_index(index, wanted_items)
    still_items = wanted_items - set(item_names)
    dump_items, cat_names = _names_from_items_dump(db, still_items, wanted_cats) if db is not None else ({}, {})
    item_names.update(dump_items)
    for ident, name in cat_names.items():
        item_names.setdefault(ident, name)
    for ident, name in item_names.items():
        cat_names.setdefault(ident, name)
    for row in rows:
        for item in row.get("required_items") or []:
            _apply_display_name(item, item_names)
            _apply_display_name(item, cat_names)
        for group in row.get("required_category_groups") or []:
            for cat in group or []:
                _apply_display_name(cat, cat_names)
                _apply_display_name(cat, item_names)


def collect_gunsmith_tasks_cached(db: Session) -> tuple[str, str | None, str | None, list[dict[str, Any]]]:
    """任务 raw 表头未变就复用投影结果；求解每次都要这条目，别每次重解析任务 dump。"""
    from app.services.tarkov import upstream as upstream_svc
    from app.services.tarkov.parse_cache import parsed_cache_key

    tasks_svc.ensure_tasks(db)
    row = tasks_svc.get_tasks_raw(db)
    if row is not None:
        source, synced, note = upstream_svc.raw_row_header(row)
        hit = _tasks_cache.get(parsed_cache_key(db, synced, resource="tasks"))
        if hit is not None:
            return source or "", synced, note, copy.deepcopy(hit)
    source, payload, synced_at, note = tasks_svc._load_payload(db)
    rows = collect_gunsmith_tasks(payload)
    _tasks_cache.put(parsed_cache_key(db, synced_at, resource="tasks"), rows)
    return source, synced_at, note, copy.deepcopy(rows)


def list_gunsmith_tasks(db: Session) -> dict[str, Any]:
    source, synced_at, note, rows = collect_gunsmith_tasks_cached(db)
    try:
        index = wb.load_index(db)
    except wb.TarkovWorkbenchError:
        index = None
    packed: list[dict[str, Any]] = []
    for row in rows:
        weapon_id = row["weapon_id"]
        loadable = False
        if index is not None:
            try:
                gun = wb._require_gun(index, weapon_id)
                loadable = True
                row = {
                    **row,
                    "weapon_id": gun.id,
                    "weapon_name": gun.name or row["weapon_name"],
                    "weapon_image": gun.preset_image_link or gun.image_link or row["weapon_image"],
                }
            except wb.TarkovWorkbenchError:
                loadable = False
        packed.append({**row, "loadable": loadable})
    _fill_gunsmith_display_names(db, packed, index)
    return {
        "items": packed,
        "task_count": len(packed),
        "source": source,
        "synced_at": synced_at,
        "note": note,
    }


def get_gunsmith_task(
    db: Session,
    task_id: str,
    objective_id: str | None = None,
) -> dict[str, Any]:
    tid = (task_id or "").strip()
    oid = (objective_id or "").strip()
    if not tid:
        raise wb.TarkovWorkbenchError("任务 id 无效", status_code=400)
    bundled = list_gunsmith_tasks(db)
    rows = [row for row in bundled["items"] if row["task_id"] == tid and (not oid or row["objective_id"] == oid)]
    if not rows:
        raise wb.TarkovWorkbenchError("未找到枪匠任务", status_code=404)
    return rows[0]


def _pairs_list(installed: dict[str, str]) -> list[tuple[str, str]]:
    return [(slot_id, item_id) for slot_id, item_id in installed.items() if item_id]


def _reachable_slots(
    index: wb.WorkbenchIndex,
    gun: wb.WbItem,
    installed: dict[str, str],
) -> list[wb.WbSlot]:
    out: list[wb.WbSlot] = []
    visited_items: set[str] = set()
    visited_slots: set[str] = set()

    def walk(item_id: str) -> None:
        if item_id in visited_items:
            return
        visited_items.add(item_id)
        item = index.items.get(item_id)
        if not item:
            return
        for slot in item.slots:
            if slot.id in visited_slots:
                continue
            visited_slots.add(slot.id)
            out.append(slot)
            child = installed.get(slot.id, "")
            if child:
                walk(child)

    walk(gun.id)
    return out


def _prune_slot(
    index: wb.WorkbenchIndex,
    installed: dict[str, str],
    slot_id: str,
    _visited: set[str] | None = None,
) -> None:
    seen = _visited if _visited is not None else set()
    if slot_id in seen:
        return
    seen.add(slot_id)
    old = installed.pop(slot_id, None)
    if not old:
        return
    item = index.items.get(old)
    if not item:
        return
    for slot in item.slots:
        _prune_slot(index, installed, slot.id, seen)


def _slot_of_item(installed: dict[str, str], item_id: str) -> str:
    for slot_id, installed_id in installed.items():
        if installed_id == item_id:
            return slot_id
    return ""


def _set_item(
    index: wb.WorkbenchIndex,
    installed: dict[str, str],
    slot_id: str,
    item_id: str | None,
) -> dict[str, str]:
    nxt = dict(installed)
    _prune_slot(index, nxt, slot_id)
    if not item_id:
        return nxt
    item = index.items.get(item_id)
    if item:
        for other_id in list(item.conflicting):
            sid = _slot_of_item(nxt, other_id)
            if sid:
                _prune_slot(index, nxt, sid)
        for sid, iid in list(nxt.items()):
            other = index.items.get(iid)
            if other and item_id in other.conflicting:
                _prune_slot(index, nxt, sid)
    nxt[slot_id] = item_id
    return nxt


def _installed_ids(
    index: wb.WorkbenchIndex,
    gun: wb.WbItem,
    installed: dict[str, str],
) -> list[str]:
    return wb._collect_installed_ids(index, gun.id, installed)


def _item_matches_group(item: wb.WbItem | None, group_ids: set[str]) -> bool:
    if not item or not group_ids:
        return False
    return bool(item.categories & group_ids)


def evaluate_build(
    index: wb.WorkbenchIndex,
    gun: wb.WbItem,
    installed: dict[str, str],
    spec: dict[str, Any],
    ammo_id: str | None = None,
) -> dict[str, Any]:
    pairs = _pairs_list(installed)
    diag = wb.inspect_build(index, gun, pairs, ammo_id)
    stats = wb.calculate_stats(index, gun.id, diag["accepted_pairs"], diag["ammo_id"])
    installed_ids = {iid for _, iid in diag["accepted_pairs"]}
    items = [index.items.get(iid) for iid in installed_ids]
    missing_items: list[dict[str, str]] = []
    for row in spec.get("required_items") or []:
        ident = _named_id(row)
        if ident and ident not in installed_ids:
            missing_items.append(_named_pack(row))
    missing_categories: list[list[dict[str, str]]] = []
    for group in spec.get("required_category_groups") or []:
        ids = {_named_id(row) for row in group if _named_id(row)}
        if not ids:
            continue
        if not any(_item_matches_group(item, ids) for item in items if item):
            missing_categories.append([_named_pack(row) for row in group if _named_id(row)])
    constraints = spec.get("constraints") or {}
    ergo = float(stats.get("ergonomics") or 0)
    recoil_sum = int(stats.get("recoil_vertical") or 0) + int(stats.get("recoil_horizontal") or 0)
    weight = float(stats.get("weight") or 0)
    mag = int(stats.get("mag_capacity") or 0)
    sight = int(stats.get("sighting_range") or 0)
    values_by_field: dict[str, float] = {
        "ergonomics": ergo,
        "recoil_sum": float(recoil_sum),
        "weight": weight,
        "mag_capacity": float(mag),
        "sighting_range": float(sight),
    }
    satisfied: list[str] = []
    unmet: list[str] = []
    unverified: list[str] = []
    constraint_conflicts = list(spec.get("constraint_conflicts") or [])
    unknown_fields = set(stats.get("unknown_fields") or [])

    def _add_unique(bucket: list[str], key: str) -> None:
        if key not in bucket:
            bucket.append(key)

    def _gap(key: str, actual: float, want_min: bool) -> None:
        raw = constraints.get(key)
        if raw is None:
            return
        need = float(raw)
        if want_min and actual < need:
            _add_unique(unmet, key)
        elif not want_min and actual > need:
            _add_unique(unmet, key)
        else:
            _add_unique(satisfied, key)

    if "min_ergonomics" in constraints and "ergonomics" in unknown_fields:
        _add_unique(unverified, "min_ergonomics")
    else:
        _gap("min_ergonomics", ergo, True)
    _gap("max_recoil_sum", recoil_sum, False)
    if "max_weight" in constraints and "weight" in unknown_fields:
        _add_unique(unverified, "max_weight")
    else:
        _gap("max_weight", weight, False)
    _gap("min_mag_capacity", mag, True)
    max_mag = constraints.get("max_mag_capacity")
    if max_mag is not None:
        if mag <= 0 or mag > float(max_mag):
            _add_unique(unmet, "max_mag_capacity")
        else:
            _add_unique(satisfied, "max_mag_capacity")
    _gap("min_sighting_range", sight, True)

    # 未支持在线核验的已投影条件（耐久、格仓尺寸、未知字段等）必须显式进入 unverified。
    for key, val in constraints.items():
        if val is None or key in _SUPPORTED_LIVE_KEYS:
            continue
        _add_unique(unverified, key)

    # 对照保留了比较符的严格/等值/不等值规则。
    for rule in spec.get("constraint_rules") or []:
        if not isinstance(rule, dict):
            continue
        r_field = str(rule.get("field") or "")
        r_cmp = str(rule.get("compare_method") or "").strip()
        r_val = wb._optional_float(rule.get("value"))
        if r_val is None or r_field not in _SUPPORTED_LIVE_FIELDS:
            if r_field:
                _add_unique(unverified, f"{r_field}({r_cmp or '='})" if r_cmp else r_field)
            continue
        actual = values_by_field[r_field]
        if r_cmp == ">" and not (actual > r_val):
            _add_unique(unmet, f"min_{r_field}")
        elif r_cmp == "<" and not (actual < r_val):
            _add_unique(unmet, f"max_{r_field}")
        elif r_cmp in _EQ_CMP and actual != r_val:
            _add_unique(unmet, f"min_{r_field}" if actual < r_val else f"max_{r_field}")
        elif r_cmp in _NEQ_CMP and actual == r_val:
            _add_unique(unmet, f"neq_{r_field}")

    # 确保同一 key 不既在 satisfied 又在 unmet。
    satisfied = [k for k in satisfied if k not in unmet]
    conflicts = list(stats.get("conflicts") or [])
    missing_required_slots = list(diag.get("missing_required_slots") or [])
    ok = (
        not missing_items
        and not missing_categories
        and not missing_required_slots
        and not unmet
        and not conflicts
        and not constraint_conflicts
    )
    if not ok:
        verification_status = "failed"
    elif unverified:
        verification_status = "partial"
    else:
        verification_status = "verified"
    return {
        "ok": ok,
        "stats": stats,
        "missing_items": missing_items,
        "missing_categories": missing_categories,
        "missing_required_slots": missing_required_slots,
        "satisfied_constraints": satisfied,
        "unmet_constraints": unmet,
        "unverified_constraints": unverified,
        "constraint_conflicts": constraint_conflicts,
        "verification_status": verification_status,
        "conflicts": conflicts,
        "recoil_sum": recoil_sum,
    }


def _group_ids(group: list[dict[str, Any]]) -> set[str]:
    return {_named_id(row) for row in group if _named_id(row)}


def _find_place(
    index: wb.WorkbenchIndex,
    gun: wb.WbItem,
    installed: dict[str, str],
    item_id: str,
) -> tuple[str, dict[str, str]] | None:
    slots = _reachable_slots(index, gun, installed)
    for slot in slots:
        if item_id in slot.allowed_ids:
            return slot.id, installed
    for slot in slots:
        for cand_id in slot.allowed_ids:
            cand = index.items.get(cand_id)
            if not cand:
                continue
            for child in cand.slots:
                if item_id in child.allowed_ids:
                    nxt = _set_item(index, installed, slot.id, cand_id)
                    return child.id, nxt
    return None


def _place_item(
    index: wb.WorkbenchIndex,
    gun: wb.WbItem,
    installed: dict[str, str],
    item_id: str,
) -> dict[str, str] | None:
    found = _find_place(index, gun, installed, item_id)
    if found is None:
        return None
    slot_id, base = found
    return _set_item(index, base, slot_id, item_id)


def _candidate_ids(slot: wb.WbSlot, index: wb.WorkbenchIndex, constraints: dict[str, float]) -> list[str]:
    scored = []
    for item_id in slot.allowed_ids:
        item = index.items.get(item_id)
        if not item:
            continue
        # 先保留满足弹匣和瞄距门槛的件，避免被无关的后坐、人机等挤出候选。
        capacity_gap = max(0, constraints.get("min_mag_capacity", 0) - item.mag_capacity)
        if "max_mag_capacity" in constraints:
            limit = constraints["max_mag_capacity"]
            capacity_gap += max(0, item.mag_capacity - limit) if item.mag_capacity else max(1, limit)
        sight_gap = max(0, constraints.get("min_sighting_range", 0) - item.sighting_range)
        missed = int(capacity_gap > 0) + int(sight_gap > 0)
        scored.append((missed, capacity_gap, sight_gap, item.recoil_mod, -item.ergo, item.weight, item_id))
    scored.sort()
    return [row[-1] for row in scored[:_CANDIDATES_PER_SLOT]]


def _score_state(check: dict[str, Any], spec: dict[str, Any]) -> tuple:
    stats = check["stats"]
    # 同样未达标时允许逐件缩小差距。按门槛归一化，避免把重量和射程直接相加。
    gap = 0.0
    for key in check["unmet_constraints"]:
        field = key.split("_", 1)[1]
        actual = check["recoil_sum"] if field == "recoil_sum" else (stats.get(field) or 0)
        need = spec["constraints"][key]
        gap += abs(need - actual) / max(abs(need), 1)
    return (
        len(check["missing_items"]),
        len(check["missing_categories"]),
        len(check["conflicts"]),
        len(check["unmet_constraints"]),
        gap,
        int(stats.get("price_rub") or 10**9),
        -float(stats.get("ergonomics") or 0),
        int(check.get("recoil_sum") or 0),
    )


def _place_required_category_group(
    index: wb.WorkbenchIndex,
    gun: wb.WbItem,
    installed: dict[str, str],
    group: list[dict[str, Any]],
) -> dict[str, str] | None:
    ids = _group_ids(group)
    if not ids:
        return installed
    present_items = [index.items[iid] for iid in _installed_ids(index, gun, installed) if iid in index.items]
    if any(_item_matches_group(item, ids) for item in present_items):
        return installed
    options: list[tuple[float, float, str, str]] = []
    for slot in _reachable_slots(index, gun, installed):
        for item_id in slot.allowed_ids:
            item = index.items.get(item_id)
            if not item or not _item_matches_group(item, ids):
                continue
            options.append((item.recoil_mod, -item.ergo, slot.id, item_id))
    options.sort()
    for _rec, _ergo, slot_id, item_id in options:
        nxt = _set_item(index, installed, slot_id, item_id)
        if item_id in set(_installed_ids(index, gun, nxt)):
            return nxt
    return None


def _search_best_build(
    index: wb.WorkbenchIndex,
    gun: wb.WbItem,
    installed: dict[str, str],
    spec: dict[str, Any],
    ammo: str | None,
) -> tuple[dict[str, str], str]:
    best = dict(installed)
    best_score = _score_state(evaluate_build(index, gun, best, spec, ammo), spec)
    constraints = spec.get("constraints") or {}
    stopped = "not_found"
    for _ in range(_SEARCH_ITERS):
        improved = False
        for slot in _reachable_slots(index, gun, best):
            current = best.get(slot.id, "")
            candidates = _candidate_ids(slot, index, constraints)
            if len(slot.allowed_ids) > _CANDIDATES_PER_SLOT:
                stopped = "budget_exhausted"
            trial_ids = ([""] + candidates) if not slot.required else candidates
            for item_id in trial_ids:
                if item_id == current:
                    continue
                nxt = _set_item(index, best, slot.id, item_id or None)
                if wb._pairs_map(wb.compatible_pairs(index, gun, _pairs_list(nxt))) != nxt:
                    continue
                score = _score_state(evaluate_build(index, gun, nxt, spec, ammo), spec)
                if score < best_score:
                    best = nxt
                    best_score = score
                    improved = True
                    break
            if improved:
                break
        if not improved:
            return best, stopped
    return best, "budget_exhausted"


def _try_exact_search(
    index: wb.WorkbenchIndex,
    gun: wb.WbItem,
    spec: dict[str, Any],
    ammo: str | None,
    best: dict[str, str],
    stopped: str,
) -> tuple[dict[str, str], str]:
    """从空槽起覆盖所有可达组合。槽 ID 歧义、缺件或超界时不能据此证明无解。"""
    slots: dict[str, list[str]] = {}
    pending = [gun]
    combinations = 1
    while pending:
        for slot in pending.pop().slots:
            if slot.id in slots or index.slots.get(slot.id) is not slot or (slot.required and not slot.allowed_ids):
                return best, "insufficient_data"
            combinations *= len(slot.allowed_ids) + 1
            if combinations > _EXACT_COMBINATIONS:
                return best, stopped
            slots[slot.id] = ["", *slot.allowed_ids]
            for ident in slot.allowed_ids:
                item = index.items.get(ident)
                if item is None:
                    return best, "insufficient_data"
                pending.append(item)

    best_score = _score_state(evaluate_build(index, gun, best, spec, ammo), spec)
    for choices in product(*slots.values()):
        trial = {sid: iid for sid, iid in zip(slots, choices, strict=True) if iid}
        # 上级件未安装时，子槽必须为空。也不把卸空必装槽作为新解。
        if len(wb.compatible_pairs(index, gun, _pairs_list(trial))) != len(trial):
            continue
        if any(slot.required and slot.id not in trial for slot in _reachable_slots(index, gun, trial)):
            continue
        check = evaluate_build(index, gun, trial, spec, ammo)
        if check["ok"]:
            return trial, "optimal"
        score = _score_state(check, spec)
        if score < best_score:
            best, best_score = trial, score
    return best, "infeasible"


def _format_reason(status: str, check: dict[str, Any]) -> str:
    bits: list[str] = []
    if check["missing_items"]:
        bits.append("缺少必装件")
    if check["missing_categories"]:
        bits.append("缺少指定类别")
    if check.get("missing_required_slots"):
        bits.append("缺少必装槽位")
    if check.get("constraint_conflicts"):
        bits.append("约束条件存在矛盾")
    if check["unmet_constraints"]:
        bits.append("属性未达标")
    if check["conflicts"]:
        bits.append("配件冲突")
    prefix = {
        "not_found": "局部搜索未找到满足要求的方案",
        "budget_exhausted": "搜索预算已用尽，尚未找到满足要求的方案",
        "insufficient_data": "图鉴数据不足，无法确认是否有解",
    }.get(status)
    return "，".join(filter(None, (prefix, "、".join(bits))))


def solve_spec(
    index: wb.WorkbenchIndex,
    gun: wb.WbItem,
    spec: dict[str, Any],
    ammo_id: str | None = None,
) -> dict[str, Any]:
    requested_ammo = (ammo_id or "").strip() or None
    ammo = wb.compatible_ammo_id(gun, requested_ammo) or wb.compatible_ammo_id(gun, gun.default_ammo_id)
    ammo_substituted = bool(requested_ammo and requested_ammo != (ammo or ""))
    ammo_substitution_reason = "incompatible_ammo" if ammo_substituted else None
    factory = [pair for pair in wb.map_factory_pairs(index, gun.id) if pair[1] in index.items]
    installed = wb._pairs_map(wb.compatible_pairs(index, gun, factory))
    for row in spec.get("required_items") or []:
        ident = _named_id(row)
        if ident not in index.items or ident in set(_installed_ids(index, gun, installed)):
            continue
        nxt = _place_item(index, gun, installed, ident)
        if nxt is not None:
            installed = wb._pairs_map(wb.compatible_pairs(index, gun, _pairs_list(nxt)))
    for group in spec.get("required_category_groups") or []:
        nxt = _place_required_category_group(index, gun, installed, group)
        if nxt is not None:
            installed = wb._pairs_map(wb.compatible_pairs(index, gun, _pairs_list(nxt)))

    best, status = _search_best_build(index, gun, installed, spec, ammo)
    check = evaluate_build(index, gun, best, spec, ammo)
    if check["ok"]:
        status = "optimal"
    elif any(row["id"] not in index.items for row in check["missing_items"]) or any(
        not any(_item_matches_group(item, group_ids) for item in index.items.values())
        for group_ids in map(_group_ids, check["missing_categories"])
    ):
        status = "insufficient_data"
    else:
        best, status = _try_exact_search(index, gun, spec, ammo, best, status)
        check = evaluate_build(index, gun, best, spec, ammo)
    accepted = wb.compatible_pairs(index, gun, _pairs_list(best))
    return {
        "status": status,
        "reason": _format_reason(status, check),
        "pairs": accepted,
        "checklist": check,
        "ammo_id": ammo,
        "requested_ammo_id": requested_ammo,
        "ammo_substituted": ammo_substituted,
        "ammo_substitution_reason": ammo_substitution_reason,
    }


def solve_gunsmith_task(
    db: Session,
    task_id: str,
    objective_id: str | None = None,
    ammo_id: str | None = None,
) -> dict[str, Any]:
    spec = get_gunsmith_task(db, task_id, objective_id)
    if not spec.get("loadable"):
        raise wb.TarkovWorkbenchError("图鉴里没有这把枪", status_code=404)
    index = wb.load_index(db)
    gun = wb._require_gun(index, spec["weapon_id"])
    result = solve_spec(index, gun, spec, ammo_id)
    stats = (result.get("checklist") or {}).get("stats") or {}
    return {
        "status": result["status"],
        "reason": result.get("reason") or "",
        "task_id": spec["task_id"],
        "objective_id": spec["objective_id"],
        "weapon_id": gun.id,
        "ammo_id": result.get("ammo_id"),
        "requested_ammo_id": result.get("requested_ammo_id"),
        "ammo_substituted": bool(result.get("ammo_substituted")),
        "ammo_substitution_reason": result.get("ammo_substitution_reason"),
        "pairs": [{"slot_id": a, "item_id": b} for a, b in result["pairs"]],
        "stats": stats,
        "checklist": result.get("checklist") or {},
    }
