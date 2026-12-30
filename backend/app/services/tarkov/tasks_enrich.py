"""逃离塔科夫任务详情的物品 / 藏身处 / 制作 / 图像目录富化。"""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy.orm import Session

from app.services.tarkov.tasks_localize import _as_int, _is_placeholder_name

logger = logging.getLogger(__name__)


def _build_image_catalogs(payload: dict[str, Any]) -> dict[str, dict[str, dict[str, Any]]]:
    return {
        "achievements": _id_map(_dump_field(payload, "achievements")),
        "prestige": _id_map(_dump_field(payload, "prestige")),
        "customization": _id_map(_dump_field(payload, "customization", "customizations")),
    }


def _iter_reward_item_refs(rewards: Any):
    if not isinstance(rewards, dict):
        return
    yield from rewards.get("items") or []
    for offer in rewards.get("offer_unlock") or []:
        if isinstance(offer, dict) and isinstance(offer.get("item"), dict):
            yield offer["item"]
    for craft in rewards.get("craft_unlock") or []:
        if isinstance(craft, dict) and isinstance(craft.get("item"), dict):
            yield craft["item"]


def _iter_named_item_refs(*details: dict[str, Any]):
    for detail in details:
        if not isinstance(detail, dict):
            continue
        for obj in detail.get("objectives") or []:
            if not isinstance(obj, dict):
                continue
            for group in obj.get("required_keys") or []:
                yield from group
            yield from obj.get("items") or []
            yield from obj.get("using_weapon") or []
            yield from obj.get("not_wearing") or []
            yield from obj.get("use_any") or []
            yield from obj.get("contains_all") or []
            for group in obj.get("using_weapon_mods") or []:
                yield from group
            for group in obj.get("wearing") or []:
                yield from group
        for row in detail.get("needed_keys") or []:
            yield from row.get("keys") or []
        for cond in detail.get("fail_conditions") or []:
            if not isinstance(cond, dict):
                continue
            yield from cond.get("items") or []
            yield from cond.get("use_any") or []
            yield from cond.get("not_wearing") or []
            for group in cond.get("wearing") or []:
                yield from group
        for key in ("finish_rewards", "start_rewards", "fail_rewards"):
            yield from _iter_reward_item_refs(detail.get(key))


def _quest_item_hits(
    wanted: set[str],
    quest_items: dict[str, dict[str, Any]],
) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for ident in wanted:
        raw = quest_items.get(ident)
        if not isinstance(raw, dict):
            continue
        name = str(raw.get("name") or "").strip()
        if _is_placeholder_name(ident, name):
            name = ""
        icon = str(raw.get("iconLink") or raw.get("icon_link") or raw.get("baseImageLink") or "").strip()
        types = raw.get("types") if isinstance(raw.get("types"), list) else []
        if not name and not icon:
            continue
        out[ident] = {
            "name": name,
            "icon_link": icon,
            "types": [str(t) for t in types if t is not None and str(t).strip()],
        }
    return out


def _apply_item_hits(
    refs: list[dict[str, Any]],
    found: dict[str, dict[str, Any]],
    *,
    prefer_hit_name: bool,
) -> None:
    for ref in refs:
        ident = str(ref.get("id") or "").strip()
        hit = found.get(ident)
        if not hit:
            continue
        name = str(hit.get("name") or "").strip()
        if name and not _is_placeholder_name(ident, name):
            if prefer_hit_name or _is_placeholder_name(ident, str(ref.get("name") or "")):
                ref["name"] = name
        icon = str(hit.get("icon_link") or "").strip()
        if icon and (prefer_hit_name or not str(ref.get("icon_link") or "").strip()):
            ref["icon_link"] = icon
        types = hit.get("types") if isinstance(hit.get("types"), list) else []
        if types and (prefer_hit_name or not ref.get("types")):
            ref["types"] = list(types)


def apply_item_hits_to_details(
    details: list[dict[str, Any]],
    found: dict[str, dict[str, Any]],
    *,
    prefer_hit_name: bool = True,
) -> None:
    """用物品目录命中结果回填任务里的钥匙 / 目标物品名。"""
    refs = [r for r in _iter_named_item_refs(*details) if isinstance(r, dict)]
    _apply_item_hits(refs, found, prefer_hit_name=prefer_hit_name)


def _lookup_item_hits_from_catalog(db: Session, wanted: set[str]) -> dict[str, dict[str, Any]]:
    """收集页沿用缺失时返回空映射的约定。"""
    return _read_item_hits(db, wanted) or {}


def _read_item_hits(db: Session, wanted: set[str]) -> dict[str, dict[str, Any]] | None:
    """空映射表示没有可用匹配，None 表示本次读取失败。"""
    if not wanted:
        return {}
    try:
        from app.services.tarkov.catalog import lookup_peek_item_rows

        return lookup_peek_item_rows(db, wanted)
    except Exception:  # noqa: BLE001
        logger.warning("task item enrich: catalog unavailable", exc_info=True)
        return None


def _enrich_items_from_catalog(
    db: Session,
    detail: dict[str, Any] | list[dict[str, Any]],
    *,
    quest_items: dict[str, dict[str, Any]] | None = None,
) -> bool:
    """补物品中文名 / 图标 / types，返回关联读取是否成功。"""
    rows = detail if isinstance(detail, list) else [detail]
    refs = [r for r in _iter_named_item_refs(*rows) if isinstance(r, dict)]
    wanted = {str(r.get("id") or "").strip() for r in refs if str(r.get("id") or "").strip()}
    catalog_hits = _read_item_hits(db, wanted)
    if catalog_hits:
        _apply_item_hits(refs, catalog_hits, prefer_hit_name=True)
    qi_hits = _quest_item_hits(wanted, quest_items or {})
    if qi_hits:
        _apply_item_hits(refs, qi_hits, prefer_hit_name=False)
    return catalog_hits is not None


def _iter_station_refs(*details: dict[str, Any]):
    for detail in details:
        if not isinstance(detail, dict):
            continue
        for obj in detail.get("objectives") or []:
            if not isinstance(obj, dict):
                continue
            station = obj.get("hideout_station")
            if isinstance(station, dict) and str(station.get("id") or "").strip():
                yield station
        for key in ("finish_rewards", "start_rewards", "fail_rewards"):
            rewards = detail.get(key)
            if not isinstance(rewards, dict):
                continue
            for craft in rewards.get("craft_unlock") or []:
                if not isinstance(craft, dict):
                    continue
                station = craft.get("station")
                if isinstance(station, dict) and str(station.get("id") or "").strip():
                    yield station


def _id_map(blob: Any) -> dict[str, dict[str, Any]]:
    if isinstance(blob, dict):
        return {str(k): v for k, v in blob.items() if isinstance(v, dict)}
    if isinstance(blob, list):
        out: dict[str, dict[str, Any]] = {}
        for row in blob:
            if not isinstance(row, dict):
                continue
            ident = str(row.get("id") or "").strip()
            if ident:
                out[ident] = row
        return out
    return {}


def _apply_station_hit(ref: dict[str, Any], hit: dict[str, Any]) -> None:
    ident = str(ref.get("id") or "").strip()
    name = str(hit.get("name") or "").strip()
    slug = str(hit.get("slug") or "").strip()
    if slug:
        ref["slug"] = slug
    if name and not _is_placeholder_name(ident, name):
        ref["name"] = name


def _enrich_stations_from_hideout(db: Session, detail: dict[str, Any]) -> bool:
    refs = [r for r in _iter_station_refs(detail) if isinstance(r, dict)]
    wanted = {str(r.get("id") or "").strip() for r in refs if str(r.get("id") or "").strip()}
    if not wanted:
        return True
    try:
        from app.services.tarkov.guides import load_parsed_guides

        _source, parsed, _synced, _note = load_parsed_guides(db)
    except Exception:  # noqa: BLE001
        return False
    by_id = {
        str(row.get("id") or "").strip(): row
        for row in (parsed.get("stations") or [])
        if isinstance(row, dict) and str(row.get("id") or "").strip()
    }
    for ref in refs:
        ident = str(ref.get("id") or "").strip()
        hit = by_id.get(ident)
        if hit:
            _apply_station_hit(ref, hit)
    return True


def _enrich_crafts_from_guides(db: Session, detail: dict[str, Any]) -> bool:
    crafts: list[dict[str, Any]] = []
    for key in ("finish_rewards", "start_rewards", "fail_rewards"):
        rewards = detail.get(key)
        if not isinstance(rewards, dict):
            continue
        crafts.extend(
            row
            for row in (rewards.get("craft_unlock") or [])
            if isinstance(row, dict) and str(row.get("id") or "").strip()
        )
    if not crafts:
        return True
    try:
        from app.services.tarkov.guides import load_parsed_guides

        _source, parsed, _synced, _note = load_parsed_guides(db)
    except Exception:  # noqa: BLE001
        return False
    by_id = {
        str(row.get("id") or "").strip(): row
        for row in (parsed.get("crafts") or [])
        if isinstance(row, dict) and str(row.get("id") or "").strip()
    }
    for craft in crafts:
        hit = by_id.get(str(craft.get("id") or "").strip())
        if not hit:
            continue
        if not craft.get("level"):
            craft["level"] = int(hit.get("level") or 0)
        station = craft.get("station") if isinstance(craft.get("station"), dict) else {}
        slug = str(hit.get("station_slug") or "").strip()
        name = str(hit.get("station_name") or "").strip()
        sid = str(hit.get("station_id") or "").strip()
        if sid or slug or name:
            craft["station"] = {
                "id": sid or str(station.get("id") or ""),
                "slug": slug or str(station.get("slug") or ""),
                "name": name or str(station.get("name") or sid),
                "icon_link": str(station.get("icon_link") or ""),
                "types": list(station.get("types") or []),
            }
        if not isinstance(craft.get("item"), dict) or not str((craft.get("item") or {}).get("id") or "").strip():
            offered = hit.get("product_item") or {}
            ident = str(offered.get("id") or "").strip()
            if ident:
                craft["item"] = {
                    "id": ident,
                    "slug": str(offered.get("slug") or ""),
                    "name": str(offered.get("name") or ident),
                    "icon_link": str(offered.get("icon_link") or ""),
                    "types": list(offered.get("types") or []),
                    "count": int(offered.get("count") or 1),
                }
    return True


def _iter_image_refs(*details: dict[str, Any]):
    for detail in details:
        if not isinstance(detail, dict):
            continue
        prestige = detail.get("required_prestige")
        if isinstance(prestige, dict) and str(prestige.get("id") or "").strip():
            yield "prestige", prestige
        for key in ("finish_rewards", "start_rewards", "fail_rewards"):
            rewards = detail.get(key)
            if not isinstance(rewards, dict):
                continue
            for row in rewards.get("achievement") or []:
                if isinstance(row, dict):
                    yield "achievements", row
            for row in rewards.get("customization") or []:
                if isinstance(row, dict):
                    yield "customization", row


def _dump_field(payload: dict[str, Any], *keys: str) -> Any:
    """json.tarkov.dev 文件里的目录，可能在根上，也可能包在 data 里。"""
    layers: list[dict[str, Any]] = [payload]
    data = payload.get("data")
    if isinstance(data, dict):
        layers.append(data)
    for layer in layers:
        for key in keys:
            if key in layer:
                return layer[key]
    return None


def _enrich_image_refs_from_tasks(
    db: Session,
    detail: dict[str, Any],
    *,
    image_catalogs: dict[str, dict[str, dict[str, Any]]] | None = None,
) -> None:
    refs = list(_iter_image_refs(detail))
    if not refs:
        return
    if image_catalogs is not None:
        catalogs = image_catalogs
    else:
        try:
            from app.services.tarkov import upstream as upstream_svc

            payload = upstream_svc.load_raw(db, "tasks")
        except Exception:  # noqa: BLE001
            return
        if not isinstance(payload, dict):
            return
        catalogs = _build_image_catalogs(payload)
    for kind, ref in refs:
        ident = str(ref.get("id") or "").strip()
        hit = catalogs.get(kind, {}).get(ident)
        if not isinstance(hit, dict):
            continue
        name = str(hit.get("name") or "").strip()
        icon = str(hit.get("imageLink") or hit.get("iconLink") or hit.get("image_link") or "").strip()
        if name and (not str(ref.get("name") or "").strip() or _is_placeholder_name(ident, str(ref.get("name") or ""))):
            ref["name"] = name
        if icon and not str(ref.get("image_link") or "").strip():
            ref["image_link"] = icon
        level = hit.get("prestigeLevel")
        if level is not None and kind == "prestige" and not ref.get("prestige_level"):
            ref["prestige_level"] = _as_int(level)
