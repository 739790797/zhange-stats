"""任务线索引：互斥失败 vs 祖先分叉无法完成。纯投影，不落表。"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

EMPTY_LINE = {
    "line_hint": "",
    "mutex_ids": [],
    "blocked_by": [],
    "prereq_ids": [],
    "fail_prereq_ids": [],
    "fail_or_complete_ids": [],
    "missing_prereq_ids": [],
    "prestige_cycle": 0,
}

_MAX_HINT_DEPTH = 16


def _id_of(value: Any) -> str:
    if isinstance(value, dict):
        return str(value.get("id") or value.get("_id") or "").strip()
    if value is None:
        return ""
    return str(value).strip()


def _as_int(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _quest_stem(value: Any) -> str:
    """new-beginning-5 与 new-beginning 同线，用 dump 自己的 slug，不改名称。"""
    text = str(value or "").strip().lower()
    if not text:
        return ""
    head, sep, tail = text.rpartition("-")
    if sep and tail.isdigit():
        return head
    return text


def _task_name(task_id: str, raw: dict[str, Any], locale: dict[str, Any]) -> str:
    for key in (f"{task_id} name", f"{task_id} Name"):
        val = locale.get(key)
        if val is None:
            continue
        text = str(val).strip()
        if text and set(text) - set("?？� \t"):
            return text
    name = str(raw.get("name") or "").strip()
    if name and name != task_id and not name.lower().endswith(" name"):
        return name
    return str(raw.get("normalizedName") or task_id).strip() or task_id


def _prestige_level(
    raw: dict[str, Any],
    prestige_by_id: dict[str, dict[str, Any]] | None = None,
) -> int:
    blob = raw.get("requiredPrestige")
    if blob is None:
        blob = raw.get("required_prestige")
    if isinstance(blob, dict):
        for key in ("prestigeLevel", "prestige_level", "level"):
            if blob.get(key) is not None:
                return _as_int(blob.get(key))
        pid = _id_of(blob)
        if pid and prestige_by_id and isinstance(prestige_by_id.get(pid), dict):
            return _as_int(
                prestige_by_id[pid].get("prestige_level")
                if prestige_by_id[pid].get("prestige_level") is not None
                else prestige_by_id[pid].get("prestigeLevel")
            )
        return 0
    if isinstance(blob, str):
        text = blob.strip()
        if text and prestige_by_id and isinstance(prestige_by_id.get(text), dict):
            entry = prestige_by_id[text]
            for key in ("prestige_level", "prestigeLevel", "level"):
                if entry.get(key) is not None:
                    return _as_int(entry.get(key))
        return _as_int(text)
    return _as_int(blob)


def _has_required_prestige(raw: dict[str, Any]) -> bool:
    blob = raw.get("requiredPrestige")
    if blob is None:
        blob = raw.get("required_prestige")
    if blob in (None, "", False):
        return False
    if isinstance(blob, dict):
        return any(str(v).strip() for v in blob.values() if v not in (None, "", False))
    return bool(str(blob).strip())


_CN_INT = "一二三四五六七八九十"


def prestige_cycle_hint(required_level: int) -> str:
    """requiredPrestige 是接取门槛；同名线要标的是第几转（门槛 0 → 一转）。"""
    cycle = required_level + 1 if required_level >= 0 else 1
    if 1 <= cycle <= 10:
        return f"{_CN_INT[cycle - 1]}转"
    return f"{cycle}转"


def normalize_requirement_status(value: Any) -> str:
    """规范化已知任务前置状态别名；未知状态保留原大小写去空白。"""
    text = str(value or "").strip()
    if not text:
        return ""
    lower = text.lower()
    if lower in {"complete", "completed"}:
        return "complete"
    if lower in {"fail", "failed"}:
        return "failed"
    if lower in {"active", "started"}:
        return "active"
    return text


def _iter_status_values(raw: Any) -> list[str]:
    if isinstance(raw, str):
        items: list[Any] = [raw]
    elif isinstance(raw, (list, tuple, set)):
        items = list(raw)
    else:
        return []
    out: list[str] = []
    for item in items:
        text = str(item or "").strip()
        if text:
            out.append(text)
    return out


def _classify_requirement_statuses(statuses: set[str], has_empty_status: bool) -> str:
    lowered = {s.lower() for s in statuses}
    has_complete = has_empty_status or "complete" in lowered or "completed" in lowered
    has_failed = "failed" in lowered or "fail" in lowered
    if has_complete and has_failed:
        return "flex"
    if has_complete:
        return "complete"
    if has_failed:
        return "fail"
    return "skip"


def _requirement_statuses(row: dict[str, Any]) -> set[str]:
    return {normalize_requirement_status(item).lower() for item in _iter_status_values(row.get("status"))}


def _requirement_kind(row: dict[str, Any]) -> str:
    """complete = 流程图边；fail / flex 只给列表可用性，不进图。"""
    raw_statuses = _iter_status_values(row.get("status"))
    statuses = {normalize_requirement_status(item) for item in raw_statuses}
    return _classify_requirement_statuses(statuses, not raw_statuses)


def _requirement_task_id(row: dict[str, Any]) -> str:
    ident = _id_of(row.get("task"))
    if ident:
        return ident
    return _id_of(row.get("taskId"))


def parse_task_requirements(raw: Any) -> list[dict[str, Any]]:
    """统一纯解析器：兼容 task/taskId、别名状态、空状态与同 ID 多条合并。"""
    if not isinstance(raw, list):
        return []
    by_id: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    for row in raw:
        if not isinstance(row, dict):
            continue
        ident = _requirement_task_id(row)
        if not ident:
            continue
        task_ref = row.get("task") if row.get("task") is not None else row.get("taskId")
        raw_statuses = _iter_status_values(row.get("status"))
        entry = by_id.get(ident)
        if entry is None:
            entry = {
                "id": ident,
                "task_ref": task_ref,
                "raw_statuses": [],
                "statuses": [],
                "has_empty_status": False,
            }
            by_id[ident] = entry
            order.append(ident)
        elif not isinstance(entry["task_ref"], dict) and isinstance(task_ref, dict):
            entry["task_ref"] = task_ref
        if not raw_statuses:
            entry["has_empty_status"] = True
            if "complete" not in entry["statuses"]:
                entry["statuses"].append("complete")
            continue
        for item in raw_statuses:
            if item not in entry["raw_statuses"]:
                entry["raw_statuses"].append(item)
            canon = normalize_requirement_status(item)
            if canon and canon not in entry["statuses"]:
                entry["statuses"].append(canon)
    out: list[dict[str, Any]] = []
    for ident in order:
        entry = by_id[ident]
        entry["kind"] = _classify_requirement_statuses(set(entry["statuses"]), bool(entry["has_empty_status"]))
        out.append(entry)
    return out


def _requirement_ids(raw: dict[str, Any], kind: str) -> list[str]:
    return [row["id"] for row in parse_task_requirements(raw.get("taskRequirements")) if row["kind"] == kind]


def _prereq_ids(raw: dict[str, Any]) -> list[str]:
    return _requirement_ids(raw, "complete")


def _fail_prereq_ids(raw: dict[str, Any]) -> list[str]:
    return _requirement_ids(raw, "fail")


def _fail_or_complete_ids(raw: dict[str, Any]) -> list[str]:
    return _requirement_ids(raw, "flex")


def _fail_complete_ids(raw: dict[str, Any]) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for row in raw.get("failConditions") or []:
        if not isinstance(row, dict):
            continue
        if str(row.get("type") or "").strip() != "taskStatus":
            continue
        statuses = {normalize_requirement_status(item).lower() for item in _iter_status_values(row.get("status"))}
        if "complete" not in statuses:
            continue
        ident = _requirement_task_id(row)
        if not ident or ident in seen:
            continue
        seen.add(ident)
        out.append(ident)
    return out


def _trader_slug(raw: dict[str, Any]) -> str:
    trader = raw.get("trader")
    if isinstance(trader, dict):
        slug = str(trader.get("normalizedName") or "").strip()
        if slug:
            return slug
    return _id_of(trader)


def collect_task_line_specs(
    tasks_map: dict[str, dict[str, Any]],
    locale: dict[str, Any] | None = None,
    *,
    exclusive_task_cycles: dict[str, int] | None = None,
    prestige_by_id: dict[str, dict[str, Any]] | None = None,
) -> dict[str, dict[str, Any]]:
    loc = locale if isinstance(locale, dict) else {}
    cycles_map = exclusive_task_cycles or {}
    specs: dict[str, dict[str, Any]] = {}
    for key, raw in tasks_map.items():
        if not isinstance(raw, dict):
            continue
        ident = str(raw.get("id") or key or "").strip()
        if not ident:
            continue
        has_explicit = _has_required_prestige(raw)
        inferred_cycle = _as_int(cycles_map.get(ident)) if not has_explicit else 0
        prestige_level = (
            _prestige_level(raw, prestige_by_id)
            if has_explicit
            else (max(0, inferred_cycle - 1) if inferred_cycle > 0 else 0)
        )
        specs[ident] = {
            "id": ident,
            "name": _task_name(ident, raw, loc),
            "normalized_stem": _quest_stem(raw.get("normalizedName")),
            "trader_slug": _trader_slug(raw),
            "faction_name": str(raw.get("factionName") or raw.get("faction_name") or "Any"),
            "prestige_level": prestige_level,
            "has_prestige_req": has_explicit or inferred_cycle > 0,
            "inferred_prestige_cycle": inferred_cycle,
            "prereq_ids": _prereq_ids(raw),
            "fail_prereq_ids": _fail_prereq_ids(raw),
            "fail_or_complete_ids": _fail_or_complete_ids(raw),
            "fail_complete_ids": _fail_complete_ids(raw),
        }
    return specs


def _mutex_neighbors(specs: dict[str, dict[str, Any]]) -> dict[str, set[str]]:
    """直接互斥边对称化。不要做连通分量：共享冲突任务会把平行线误并成一组。"""
    neigh: dict[str, set[str]] = {ident: set() for ident in specs}
    for ident, spec in specs.items():
        for other in spec["fail_complete_ids"]:
            if other not in specs or other == ident:
                continue
            neigh[ident].add(other)
            neigh[other].add(ident)
    return neigh


def find_direct_mutex_conflicts(
    done_ids: Iterable[str],
    mutex_by_id: dict[str, set[str] | list[str] | tuple[str, ...]],
) -> list[dict[str, str]]:
    """按直接 mutex_ids 边检测同时处于已完成的互斥任务对（不做连通分量）。"""
    norm_done = sorted({str(tid).strip().lower() for tid in done_ids if str(tid).strip()})
    if not norm_done or not mutex_by_id:
        return []
    done_set = set(norm_done)
    adj: dict[str, set[str]] = {}
    for raw_id, peers in mutex_by_id.items():
        ident = str(raw_id).strip().lower()
        if not ident:
            continue
        bucket = adj.setdefault(ident, set())
        for raw_peer in peers or ():
            peer = str(raw_peer).strip().lower()
            if not peer or peer == ident:
                continue
            bucket.add(peer)
            adj.setdefault(peer, set()).add(ident)
    pairs: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for ident in norm_done:
        for peer in sorted(adj.get(ident) or ()):
            if peer not in done_set:
                continue
            pair = (ident, peer) if ident < peer else (peer, ident)
            if pair in seen:
                continue
            seen.add(pair)
            pairs.append(pair)
    pairs.sort()
    return [{"task_id": a, "conflicting_task_id": b} for a, b in pairs]


def _ancestors(task_id: str, specs: dict[str, dict[str, Any]]) -> set[str]:
    seen: set[str] = set()
    stack = list(specs.get(task_id, {}).get("prereq_ids") or [])
    while stack:
        cur = stack.pop()
        if not cur or cur == task_id or cur in seen:
            continue
        seen.add(cur)
        stack.extend(specs.get(cur, {}).get("prereq_ids") or [])
    return seen


def _frontier(task_id: str, depth: int, specs: dict[str, dict[str, Any]]) -> set[str]:
    layer = {task_id}
    visited = {task_id}
    for _ in range(depth):
        nxt: set[str] = set()
        for node in layer:
            for prereq in specs.get(node, {}).get("prereq_ids") or []:
                if not prereq or prereq in visited:
                    continue
                visited.add(prereq)
                if prereq in specs:
                    nxt.add(prereq)
        layer = nxt
        if not layer:
            return set()
    return layer


def _cluster_key(spec: dict[str, Any]) -> tuple[str, str]:
    return (str(spec.get("name") or "").strip(), str(spec.get("trader_slug") or "").strip())


def _name_clusters(specs: dict[str, dict[str, Any]]) -> list[list[str]]:
    buckets: dict[tuple[str, str], list[str]] = {}
    for ident, spec in specs.items():
        name, trader = _cluster_key(spec)
        if not name:
            continue
        buckets.setdefault((name, trader), []).append(ident)
    return [ids for ids in buckets.values() if len(ids) >= 2]


def _stem_clusters(specs: dict[str, dict[str, Any]]) -> list[list[str]]:
    buckets: dict[tuple[str, str], list[str]] = {}
    for ident, spec in specs.items():
        stem = str(spec.get("normalized_stem") or "").strip()
        trader = str(spec.get("trader_slug") or "").strip()
        if not stem:
            continue
        buckets.setdefault((stem, trader), []).append(ident)
    return [ids for ids in buckets.values() if len(ids) >= 2]


def _faction_hints(cluster: list[str], specs: dict[str, dict[str, Any]]) -> dict[str, str] | None:
    factions = {ident: str(specs[ident].get("faction_name") or "Any").strip() or "Any" for ident in cluster}
    distinct = {value for value in factions.values() if value != "Any"}
    if len(distinct) < 2:
        return None
    return {ident: value if value != "Any" else "" for ident, value in factions.items()}


def _prestige_hints(cluster: list[str], specs: dict[str, dict[str, Any]]) -> dict[str, str] | None:
    levels = {ident: _as_int(specs[ident].get("prestige_level")) for ident in cluster}
    if len(set(levels.values())) < 2:
        return None
    return {ident: prestige_cycle_hint(level) for ident, level in levels.items()}


def _prestige_cycles(specs: dict[str, dict[str, Any]]) -> dict[str, int]:
    """有 requiredPrestige（或被单一声望档独占引用），或与其同名同商人的转生线，标第几转（1 起）。"""
    gated = {
        ident
        for ident, spec in specs.items()
        if _as_int(spec.get("prestige_level")) > 0
        or spec.get("has_prestige_req")
        or _as_int(spec.get("inferred_prestige_cycle")) > 0
    }
    family = set(gated)
    for cluster in (*_name_clusters(specs), *_stem_clusters(specs)):
        if any(ident in gated for ident in cluster):
            family.update(cluster)
    out: dict[str, int] = {}
    for ident, spec in specs.items():
        if ident not in family:
            out[ident] = 0
            continue
        inferred = _as_int(spec.get("inferred_prestige_cycle"))
        out[ident] = inferred if inferred > 0 else (_as_int(spec.get("prestige_level")) + 1)
    return out


def _prereq_hints(cluster: list[str], specs: dict[str, dict[str, Any]]) -> dict[str, str]:
    empty = {ident: "" for ident in cluster}
    for depth in range(1, _MAX_HINT_DEPTH + 1):
        name_sets: dict[str, set[str]] = {}
        for ident in cluster:
            names = {
                str(specs[node]["name"]).strip()
                for node in _frontier(ident, depth, specs)
                if node in specs and str(specs[node].get("name") or "").strip()
            }
            name_sets[ident] = names
        if not any(name_sets.values()):
            return empty
        shared = set.intersection(*name_sets.values()) if name_sets else set()
        unique = {ident: names - shared for ident, names in name_sets.items()}
        unique_union = set()
        for names in unique.values():
            unique_union |= names
        if not unique_union:
            continue
        if len(unique_union) == 1:
            continue
        return {ident: f"经「{sorted(names)[0]}」" if names else "" for ident, names in unique.items()}
    return empty


def _line_hints(specs: dict[str, dict[str, Any]]) -> dict[str, str]:
    hints = {ident: "" for ident in specs}
    for cluster in _name_clusters(specs):
        faction = _faction_hints(cluster, specs)
        if faction is not None:
            hints.update(faction)
            continue
        prestige = _prestige_hints(cluster, specs)
        if prestige is not None:
            hints.update(prestige)
            continue
        hints.update(_prereq_hints(cluster, specs))
    for cluster in _stem_clusters(specs):
        prestige = _prestige_hints(cluster, specs)
        if prestige is None:
            continue
        for ident, hint in prestige.items():
            if not hints.get(ident):
                hints[ident] = hint
    return hints


def build_task_line_index(specs: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """specs[id] → {line_hint, mutex_ids, blocked_by, prereq_ids, prestige_cycle}。"""
    if not specs:
        return {}
    neigh = _mutex_neighbors(specs)
    hints = _line_hints(specs)
    cycles = _prestige_cycles(specs)
    out: dict[str, dict[str, Any]] = {}
    for ident in specs:
        mutex_ids = sorted(neigh.get(ident) or ())
        blocked: set[str] = set()
        ancs = _ancestors(ident, specs)
        for anc in ancs:
            for peer in neigh.get(anc) or ():
                if peer not in ancs:
                    blocked.add(peer)
        missing = sorted(
            {
                req_id
                for field in ("prereq_ids", "fail_prereq_ids", "fail_or_complete_ids")
                for req_id in (specs[ident].get(field) or [])
                if req_id and req_id not in specs
            }
        )
        out[ident] = {
            "line_hint": hints.get(ident) or "",
            "mutex_ids": mutex_ids,
            "blocked_by": sorted(blocked),
            "prereq_ids": list(specs[ident].get("prereq_ids") or []),
            "fail_prereq_ids": list(specs[ident].get("fail_prereq_ids") or []),
            "fail_or_complete_ids": list(specs[ident].get("fail_or_complete_ids") or []),
            "missing_prereq_ids": missing,
            "prestige_cycle": int(cycles.get(ident) or 0),
        }
    return out


def index_task_lines(
    tasks_map: dict[str, dict[str, Any]],
    locale: dict[str, Any] | None = None,
    *,
    exclusive_task_cycles: dict[str, int] | None = None,
    prestige_by_id: dict[str, dict[str, Any]] | None = None,
) -> dict[str, dict[str, Any]]:
    return build_task_line_index(
        collect_task_line_specs(
            tasks_map,
            locale,
            exclusive_task_cycles=exclusive_task_cycles,
            prestige_by_id=prestige_by_id,
        )
    )


def stamp_task_line_fields(
    row: dict[str, Any],
    index: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    ident = str(row.get("id") or "").strip()
    meta = index.get(ident) or EMPTY_LINE
    row["line_hint"] = str(meta.get("line_hint") or "")
    row["mutex_ids"] = list(meta.get("mutex_ids") or [])
    row["blocked_by"] = list(meta.get("blocked_by") or [])
    row["prereq_ids"] = list(meta.get("prereq_ids") or [])
    row["fail_prereq_ids"] = list(meta.get("fail_prereq_ids") or [])
    row["fail_or_complete_ids"] = list(meta.get("fail_or_complete_ids") or [])
    row["prestige_cycle"] = int(meta.get("prestige_cycle") or 0)
    return row
