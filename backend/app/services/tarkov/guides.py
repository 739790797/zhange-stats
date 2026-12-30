"""逃离塔科夫藏身处 / 以物易物 / 制作：json.tarkov.dev raw → 列表投影。"""

from __future__ import annotations

import json
import logging
import math
from dataclasses import dataclass
from time import monotonic
from typing import Any

from sqlalchemy.orm import Session

from app.core.timeutil import now_naive
from app.models.tarkov import TarkovHideoutRaw
from app.services.tarkov import sync_lock
from app.services.tarkov.ammo import SOURCE_JSON_API
from app.services.tarkov.game_mode import (
    json_api_prefix,
    json_resource_url,
    parse_game_mode,
    run_for_modes,
)
from app.services.tarkov.http import TARKOV_DUMP_MAX_BYTES, download_bytes
from app.services.tarkov.parse_cache import ModeCache, parsed_cache_key
from app.services.tarkov.tasks import TRADER_BY_ID

logger = logging.getLogger(__name__)

DOWNLOAD_TIMEOUT = 180
PAGE_SIZE_DEFAULT = 50
PAGE_SIZE_MAX = 100
_RECIPE_KEYS = ("barters", "crafts")
_RETRY_SECONDS = 30
_retry_after: dict[str, float] = {}


_parsed_cache: ModeCache[dict[str, Any]] = ModeCache()


class TarkovGuidesError(Exception):
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


@dataclass(frozen=True)
class GuidesUpstreamBundle:
    source: str
    payload: dict[str, Any]
    note: str


def _http_request(
    url: str,
    *,
    timeout: int = DOWNLOAD_TIMEOUT,
) -> bytes:
    return download_bytes(url, timeout=timeout, error_cls=TarkovGuidesError, max_bytes=TARKOV_DUMP_MAX_BYTES)


def _as_int(value: Any, default: int = 0) -> int:
    if value is None or value == "":
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _as_float(value: Any, default: float = 0.0) -> float:
    if value is None or value == "":
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _id_of(raw: Any) -> str:
    if isinstance(raw, dict):
        return str(raw.get("id") or "").strip()
    return str(raw or "").strip()


def _locale_lookup(locale: dict[str, Any], *keys: str) -> str:
    for key in keys:
        if not key:
            continue
        val = locale.get(key)
        if val is not None and str(val).strip():
            text = str(val).strip()
            if text.endswith(" Name") and key in text:
                continue
            return text
    return ""


def _json_data(payload: dict[str, Any]) -> Any:
    data = payload.get("data")
    if data is not None:
        return data
    return payload


def _download_json(url: str) -> dict[str, Any]:
    raw = _http_request(url)
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise TarkovGuidesError(f"解析失败: {url}") from exc
    if not isinstance(payload, dict):
        raise TarkovGuidesError(f"格式无效: {url}")
    return payload


def _download_recipe(resource: str) -> dict[str, Any]:
    payload = _download_json(json_resource_url(resource))
    if not isinstance(payload.get("data"), list):
        raise TarkovGuidesError(f"json.tarkov.dev {resource} 格式无效")
    return payload


def download_json_guides(*, lang: str = "zh") -> GuidesUpstreamBundle:
    from app.services.tarkov import upstream as upstream_svc

    hideout_payload = upstream_svc.download_resource_with_locale("hideout", lang=lang, error_cls=TarkovGuidesError)
    hideout = hideout_payload.get("data")
    if not isinstance(hideout, dict) or not hideout:
        raise TarkovGuidesError("json.tarkov.dev hideout 为空")
    locale = hideout_payload.get("locale") if isinstance(hideout_payload.get("locale"), dict) else {}

    barters = _download_recipe("barters")["data"]
    crafts = _download_recipe("crafts")["data"]

    return GuidesUpstreamBundle(
        source=SOURCE_JSON_API,
        payload={
            "hideout": hideout,
            "barters": barters,
            "crafts": crafts,
            "locale": locale,
        },
        note=f"json.tarkov.dev/{json_api_prefix()}/hideout+barters+crafts",
    )


def _item_req(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    item_id = _id_of(raw.get("item"))
    if not item_id:
        return None
    raw_count = raw.get("count")
    if raw_count is None or raw_count == "" or isinstance(raw_count, bool):
        count = 1.0
    else:
        try:
            count = float(raw_count)
        except (TypeError, ValueError):
            count = 1.0
        if not math.isfinite(count) or count < 0:
            count = 1.0
    attrs = raw.get("attributes") if isinstance(raw.get("attributes"), dict) else {}
    raw_min_level = attrs.get("minLevel")
    min_level: int | None = None
    if raw_min_level is not None and not isinstance(raw_min_level, bool) and str(raw_min_level).strip() != "":
        try:
            parsed_lvl = int(raw_min_level)
            if parsed_lvl > 0:
                min_level = parsed_lvl
        except (TypeError, ValueError):
            min_level = None
    base_id = str(raw.get("baseId") or "").strip()
    return {
        "id": item_id,
        "count": 0.0 if count == 0 else (int(count) if count.is_integer() else count),
        "found_in_raid": bool(attrs.get("foundInRaid")),
        "tool": bool(attrs.get("tool")),
        "functional": bool(attrs.get("functional")),
        "min_level": min_level,
        "base_id": base_id,
    }


def _craft_quest_item_req(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    item_id = _id_of(raw.get("item"))
    if not item_id:
        return None
    raw_count = raw.get("count")
    count = 1.0
    if raw_count is not None and raw_count != "" and not isinstance(raw_count, bool):
        try:
            parsed = float(raw_count)
            if math.isfinite(parsed) and parsed >= 0:
                count = parsed
        except (TypeError, ValueError):
            count = 1.0
    return {
        "id": item_id,
        "count": 0.0 if count == 0 else (int(count) if count.is_integer() else count),
        "consumed": bool(raw.get("consumed", True)),
    }


def _optional_non_neg_int(value: Any) -> int | None:
    if value is None or value == "" or isinstance(value, bool):
        return None
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return None
    return parsed if parsed >= 0 else None


def parse_hideout_stations(payload: dict[str, Any]) -> list[dict[str, Any]]:
    locale = payload.get("locale") if isinstance(payload.get("locale"), dict) else {}
    blob = payload.get("hideout")
    if not isinstance(blob, dict):
        return []
    rows: list[dict[str, Any]] = []
    for ident, raw in blob.items():
        if not isinstance(raw, dict):
            continue
        slug = str(raw.get("normalizedName") or "").strip()
        name_key = str(raw.get("name") or "")
        name = _locale_lookup(locale, name_key, slug) or slug or ident
        levels: list[dict[str, Any]] = []
        for level in raw.get("levels") or []:
            if not isinstance(level, dict):
                continue
            item_reqs = [req for req in (_item_req(x) for x in (level.get("itemRequirements") or [])) if req]
            station_reqs: list[dict[str, Any]] = []
            for req in level.get("stationLevelRequirements") or []:
                if not isinstance(req, dict):
                    continue
                station_id = _id_of(req.get("station"))
                if not station_id:
                    continue
                station_reqs.append(
                    {
                        "station_id": station_id,
                        "level": _as_int(req.get("level"), 0),
                    }
                )
            trader_reqs: list[dict[str, Any]] = []
            for req in level.get("traderRequirements") or []:
                if not isinstance(req, dict):
                    continue
                trader_id = _id_of(req.get("trader"))
                slug_t, tname = TRADER_BY_ID.get(trader_id, ("", trader_id))
                trader_reqs.append(
                    {
                        "id": trader_id,
                        "slug": slug_t,
                        "name": tname.split("（", 1)[0] if tname else slug_t,
                        "level": _as_int(req.get("level") or req.get("value"), 0),
                    }
                )
            skill_reqs: list[dict[str, Any]] = []
            for req in level.get("skillRequirements") or []:
                if not isinstance(req, dict):
                    continue
                skill_key = str(req.get("skill") or "")
                skill_reqs.append(
                    {
                        "skill_id": skill_key,
                        "skill": _locale_lookup(locale, skill_key) or skill_key,
                        "level": _as_int(req.get("level"), 0),
                    }
                )
            bonuses: list[dict[str, Any]] = []
            for raw_bonus in level.get("bonuses") or []:
                if not isinstance(raw_bonus, dict):
                    continue
                name_key = str(raw_bonus.get("name") or "")
                skill_key = str(raw_bonus.get("skill") or "")
                slot_raw = raw_bonus.get("slotItems") or []
                slot_ids = [
                    str(item).strip() for item in (slot_raw if isinstance(slot_raw, list) else []) if str(item).strip()
                ]
                bonuses.append(
                    {
                        "type": str(raw_bonus.get("type") or ""),
                        "name": _locale_lookup(locale, name_key) or name_key,
                        "value": _as_float(raw_bonus.get("value"), 0.0),
                        "passive": bool(raw_bonus.get("passive", True)),
                        "skill_id": skill_key,
                        "skill": _locale_lookup(locale, skill_key) or skill_key,
                        "slot_item_ids": slot_ids,
                    }
                )
            desc_key = str(level.get("description") or "")
            levels.append(
                {
                    "id": str(level.get("id") or ""),
                    "level": _as_int(level.get("level"), 0),
                    "construction_time": _as_int(level.get("constructionTime"), 0),
                    "description": _locale_lookup(locale, desc_key) or "",
                    "item_requirements": item_reqs,
                    "station_requirements": station_reqs,
                    "trader_requirements": trader_reqs,
                    "skill_requirements": skill_reqs,
                    "bonuses": bonuses,
                }
            )
        levels.sort(key=lambda r: int(r.get("level") or 0))
        rows.append(
            {
                "id": str(raw.get("id") or ident),
                "slug": slug or ident,
                "name": name,
                "image_link": str(raw.get("imageLink") or ""),
                "levels": levels,
            }
        )
    rows.sort(key=lambda r: str(r.get("name") or ""))
    by_id = {str(r.get("id") or ""): r for r in rows}

    def fill_station_names(row: dict[str, Any]) -> None:
        for level in row.get("levels") or []:
            for req in level.get("station_requirements") or []:
                other = by_id.get(str(req.get("station_id") or ""))
                req["station_slug"] = (other or {}).get("slug") or ""
                req["station_name"] = (other or {}).get("name") or req.get("station_id")

    for row in rows:
        fill_station_names(row)
    return rows


def parse_barters(payload: dict[str, Any]) -> list[dict[str, Any]]:
    blob = payload.get("barters")
    if not isinstance(blob, list):
        return []
    rows: list[dict[str, Any]] = []
    for raw in blob:
        if not isinstance(raw, dict):
            continue
        trader_id = _id_of(raw.get("trader"))
        slug, tname = TRADER_BY_ID.get(trader_id, ("", trader_id))
        required = [req for req in (_item_req(x) for x in (raw.get("requiredItems") or [])) if req]
        offered = _item_req(raw.get("offeredItem")) or {}
        if not offered.get("id"):
            continue
        rows.append(
            {
                "id": str(raw.get("id") or ""),
                "trader_id": trader_id,
                "trader_slug": slug,
                "trader_name": tname.split("（", 1)[0] if tname else slug or trader_id,
                "min_trader_level": _as_int(raw.get("minTraderLevel"), 0),
                "buy_limit": _optional_non_neg_int(raw.get("buyLimit")),
                "restock_amount": _optional_non_neg_int(raw.get("restockAmount")),
                "task_unlock": _id_of(raw.get("taskUnlock")) or None,
                "required_items": required,
                "offered_item": offered,
            }
        )
    return rows


def parse_crafts(payload: dict[str, Any]) -> list[dict[str, Any]]:
    blob = payload.get("crafts")
    if not isinstance(blob, list):
        return []
    stations = {str(s.get("id") or ""): s for s in parse_hideout_stations(payload)}
    rows: list[dict[str, Any]] = []
    for raw in blob:
        if not isinstance(raw, dict):
            continue
        station_id = _id_of(raw.get("station"))
        station = stations.get(station_id) or {}
        required = [req for req in (_item_req(x) for x in (raw.get("requiredItems") or [])) if req]
        required_quest = [
            req for req in (_craft_quest_item_req(x) for x in (raw.get("requiredQuestItems") or [])) if req
        ]
        editions_raw = raw.get("gameEditions")
        game_editions = (
            [str(ed).strip() for ed in editions_raw if ed is not None and str(ed).strip()]
            if isinstance(editions_raw, list)
            else []
        )
        product = _item_req(raw.get("productItem")) or {}
        if not product.get("id"):
            continue
        rows.append(
            {
                "id": str(raw.get("id") or ""),
                "station_id": station_id,
                "station_slug": station.get("slug") or "",
                "station_name": station.get("name") or station_id,
                "level": _as_int(raw.get("level"), 0),
                "duration": _as_int(raw.get("duration"), 0),
                "task_unlock": _id_of(raw.get("taskUnlock")) or None,
                "required_items": required,
                "required_quest_items": required_quest,
                "game_editions": game_editions,
                "product_item": product,
            }
        )
    rows.sort(
        key=lambda r: (
            str(r.get("station_name") or ""),
            int(r.get("level") or 0),
            str(r.get("id") or ""),
        )
    )
    return rows


def get_hideout_raw(db: Session) -> TarkovHideoutRaw | None:
    from app.services.tarkov import upstream as upstream_svc

    return upstream_svc.load_raw_row(db, "hideout")


def guides_cache_token(db: Session) -> str:
    """藏身处 / 交换 / 制作的 raw 版本，给图鉴 ETag。

    正文里的物品名与跳蚤价来自 items raw，藏身处 locale 另占独立行；
    任一变化都要换 token，否则浏览器一直吃旧 304。一次事务内只查一遍。
    """
    from app.services.tarkov import items as items_svc
    from app.services.tarkov import upstream as upstream_svc

    memo = upstream_svc.session_memo(db)
    memo_key = ("guides_token", parse_game_mode())
    if memo is not None and memo_key in memo:
        return memo[memo_key]
    parts: list[str] = []
    for resource in ("hideout", "barters", "crafts"):
        _source, synced, _note = upstream_svc.raw_row_header(upstream_svc.load_raw_row(db, resource))
        parts.append(synced or "")
        if resource == "hideout":
            parts.append(upstream_svc.locale_synced(db, resource))
    _items_source, items_synced, _items_note = items_svc.items_raw_header(db)
    parts.append(items_synced or "")
    parts.append(upstream_svc.locale_synced(db, "items"))
    token = "|".join(parts)
    if memo is not None:
        memo[memo_key] = token
    return token


def _legacy_guides(data: Any) -> dict[str, Any]:
    """历史主行可能内嵌一份或两份配方，显式空列表也优先于独立行。"""
    if isinstance(data, dict) and isinstance(data.get("hideout"), dict):
        if any(isinstance(data.get(key), list) for key in _RECIPE_KEYS):
            return data
    return {}


def assemble_guides_envelope(
    hideout_payload: dict[str, Any],
    *,
    barters_payload: dict[str, Any] | None = None,
    crafts_payload: dict[str, Any] | None = None,
    locale: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """三张 raw 表 / dump 文件 → parse 用的 {hideout, barters, crafts, locale}。"""
    unwrapped = _unwrap_part(hideout_payload)
    legacy = _legacy_guides(unwrapped)
    hideout = legacy.get("hideout", unwrapped)
    envelope = {
        "hideout": hideout if isinstance(hideout, dict) else {},
        "locale": legacy["locale"] if isinstance(legacy.get("locale"), dict) else {},
    }
    for key, part in (("barters", barters_payload), ("crafts", crafts_payload)):
        rows = legacy.get(key)
        if not isinstance(rows, list):
            rows = _unwrap_part(part)
        envelope[key] = rows if isinstance(rows, list) else []
    if locale:
        envelope["locale"] = locale
    return envelope


def persist_guides_bundle(db: Session, bundle: GuidesUpstreamBundle) -> dict[str, Any]:
    from app.services.tarkov import upstream as upstream_svc

    stations = parse_hideout_stations(bundle.payload)
    barters = parse_barters(bundle.payload)
    crafts = parse_crafts(bundle.payload)
    if not stations:
        raise TarkovGuidesError("未解析到藏身处数据")
    now = now_naive()
    hideout = bundle.payload.get("hideout")
    if not isinstance(hideout, dict):
        hideout = upstream_svc.unwrap_json_blob(bundle.payload)
    if not isinstance(hideout, dict):
        raise TarkovGuidesError("未解析到藏身处数据")
    persist_barters = bundle.payload.get("barters")
    persist_crafts = bundle.payload.get("crafts")
    upstream_svc.persist_raw(
        db,
        "hideout",
        hideout if "data" in hideout else {"data": hideout},
        source=bundle.source,
        note=bundle.note,
        commit=False,
    )
    if isinstance(persist_barters, list):
        upstream_svc.persist_raw(
            db,
            "barters",
            {"data": persist_barters},
            source=bundle.source,
            note=bundle.note,
            commit=False,
        )
    elif isinstance(persist_barters, dict):
        upstream_svc.persist_raw(
            db,
            "barters",
            persist_barters,
            source=bundle.source,
            note=bundle.note,
            commit=False,
        )
    if isinstance(persist_crafts, list):
        upstream_svc.persist_raw(
            db,
            "crafts",
            {"data": persist_crafts},
            source=bundle.source,
            note=bundle.note,
            commit=False,
        )
    elif isinstance(persist_crafts, dict):
        upstream_svc.persist_raw(
            db,
            "crafts",
            persist_crafts,
            source=bundle.source,
            note=bundle.note,
            commit=False,
        )
    upstream_svc.persist_locale_if_present(
        db,
        "hideout",
        bundle.payload,
        source=bundle.source,
        note=bundle.note,
    )
    db.commit()
    _parsed_cache.clear()
    return {
        "station_count": len(stations),
        "barter_count": len(barters),
        "craft_count": len(crafts),
        "source": bundle.source,
        "synced_at": now.isoformat() if now else None,
        "note": bundle.note,
    }


def _sync_current_mode(db: Session) -> dict[str, Any]:
    logger.info(
        "syncing tarkov hideout/barters/crafts from upstream (%s)",
        parse_game_mode(),
    )
    return persist_guides_bundle(db, download_json_guides(lang="zh"))


def sync_from_upstream(db: Session, *, game_mode: str | None = None) -> dict[str, Any]:
    return run_for_modes(
        lambda: _sync_current_mode(db),
        game_mode=game_mode,
        error_cls=TarkovGuidesError,
        label="藏身处",
    )


def _unwrap_part(blob: dict[str, Any] | None) -> Any:
    from app.services.tarkov import upstream as upstream_svc

    if not isinstance(blob, dict):
        return None
    return upstream_svc.unwrap_json_blob(blob)


def _load_payload(db: Session) -> tuple[str, dict[str, Any], str | None, str | None]:
    from app.services.tarkov import upstream as upstream_svc

    source, payload, synced, note = upstream_svc.load_main_payload(
        db,
        "hideout",
        error_cls=TarkovGuidesError,
        missing="无藏身处 / 交换 raw",
        invalid="藏身处 raw_json 无效",
    )
    envelope = assemble_guides_envelope(
        payload,
        barters_payload=upstream_svc.load_raw(db, "barters"),
        crafts_payload=upstream_svc.load_raw(db, "crafts"),
        locale=payload.get("locale") if isinstance(payload.get("locale"), dict) else None,
    )
    if not envelope.get("locale"):
        envelope["locale"] = upstream_svc.load_locale_map(db, "hideout", payload=payload)
    return source, envelope, synced, note


def _guides_parse_key(db: Session, hideout_synced: str | None) -> str:
    from app.services.tarkov import upstream as upstream_svc

    _bs, barters_synced, _bn = upstream_svc.raw_row_header(upstream_svc.load_raw_row(db, "barters"))
    _cs, crafts_synced, _cn = upstream_svc.raw_row_header(upstream_svc.load_raw_row(db, "crafts"))
    return parsed_cache_key(
        db,
        f"{hideout_synced or ''}|{barters_synced or ''}|{crafts_synced or ''}",
        resource="hideout",
    )


def load_parsed_guides(db: Session) -> tuple[str, dict[str, Any], str | None, str | None]:
    """hideout / barters / crafts / locale 表头键未变则直接用进程缓存。"""
    from app.services.tarkov import upstream as upstream_svc

    row = get_hideout_raw(db)
    if row is not None:
        source, synced, note = upstream_svc.raw_row_header(row)
        hit = _parsed_cache.get(_guides_parse_key(db, synced))
        if hit is not None:
            return source or "", hit, synced, note
    source, payload, synced_at, note = _load_payload(db)
    parsed = {
        "stations": parse_hideout_stations(payload),
        "barters": parse_barters(payload),
        "crafts": parse_crafts(payload),
    }
    _parsed_cache.put(_guides_parse_key(db, synced_at), parsed)
    return source, parsed, synced_at, note


def _missing_guides(db: Session) -> tuple[str, ...]:
    from app.services.tarkov import upstream as upstream_svc

    # 路由在判断 304 前和列表组装前都会检查。只在当前事务内复用检查结果。
    memo = upstream_svc.session_memo(db)
    key = ("guides_missing", parse_game_mode())
    if memo is not None and key in memo:
        return memo[key]
    data = _unwrap_part(upstream_svc.load_raw(db, "hideout"))
    legacy = _legacy_guides(data)
    stations = legacy.get("hideout", data)
    if not isinstance(stations, dict) or not any(isinstance(row, dict) for row in stations.values()):
        return ("hideout",)
    missing = tuple(
        resource
        for resource in _RECIPE_KEYS
        if not isinstance(legacy.get(resource), list)
        and not isinstance(_unwrap_part(upstream_svc.load_raw(db, resource)), list)
    )
    if memo is not None:
        memo[key] = missing
    return missing


def _fill_guides(db: Session) -> None:
    from app.services.tarkov import upstream as upstream_svc

    # 仅在写锁内检查冷却。无论是否处于冷却期，其他同步补齐后都能立即读取。
    mode = parse_game_mode()
    message = "藏身处或配方数据尚未就绪，请稍后重试"
    if monotonic() < _retry_after.get(mode, 0):
        raise TarkovGuidesError(message)
    missing = _missing_guides(db)
    try:
        if "hideout" in missing:
            sync_from_upstream(db, game_mode=mode)
        else:
            for resource in missing:
                upstream_svc.persist_raw(
                    db,
                    resource,
                    _download_recipe(resource),
                    source=SOURCE_JSON_API,
                    note=f"json.tarkov.dev/{json_api_prefix()}/{resource}",
                )
        if _missing_guides(db):
            raise TarkovGuidesError(message)
    except (TarkovGuidesError, upstream_svc.TarkovUpstreamError) as exc:
        db.rollback()
        _retry_after[mode] = monotonic() + _RETRY_SECONDS
        logger.warning("tarkov guides %s 补齐失败 %s", mode, missing)
        raise TarkovGuidesError(message) from exc
    _retry_after.pop(mode, None)


def ensure_guides(db: Session) -> None:
    sync_lock.fill_once(db, lambda: bool(_missing_guides(db)), lambda: _fill_guides(db))


def _lookup_items(db: Session, item_ids: set[str]) -> dict[str, dict[str, Any]]:
    """藏身处 / 交换 / 制作的物品名与跳蚤价；判据与 BOSS 配装共用 catalog.lookup_item_rows。"""
    from app.services.tarkov import catalog as catalog_svc

    return catalog_svc.lookup_item_rows(db, item_ids)


def _enrich_item(req: dict[str, Any], items: dict[str, dict[str, Any]]) -> dict[str, Any]:
    item_id = str(req.get("id") or "")
    found = items.get(item_id) or {}
    raw_count = req.get("count")
    count = 1 if raw_count is None or raw_count == "" else raw_count
    return {
        "id": item_id,
        "name": found.get("name") or item_id,
        "short_name": found.get("short_name") or "",
        "icon_link": found.get("icon_link") or "",
        "types": found.get("types") or [],
        "count": count,
        "found_in_raid": bool(req.get("found_in_raid")),
        "flea_price": found.get("last_low_price") or found.get("avg24h_price"),
        "tool": bool(req.get("tool")),
        "functional": bool(req.get("functional")),
        "min_level": req.get("min_level"),
        "base_id": str(req.get("base_id") or ""),
    }


def _enrich_quest_item(
    req: dict[str, Any],
    items: dict[str, dict[str, Any]],
    quest_items: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    item_id = str(req.get("id") or "")
    found = items.get(item_id) or (quest_items or {}).get(item_id) or {}
    raw_count = req.get("count")
    count = 1 if raw_count is None or raw_count == "" else raw_count
    return {
        "id": item_id,
        "name": found.get("name") or item_id,
        "short_name": found.get("short_name") or found.get("shortName") or "",
        "icon_link": found.get("icon_link") or found.get("baseImageLink") or found.get("iconLink") or "",
        "count": count,
        "consumed": bool(req.get("consumed", True)),
    }


def _collect_ids(*groups: list[dict[str, Any]]) -> set[str]:
    out: set[str] = set()
    for group in groups:
        for row in group:
            ident = str(row.get("id") or "")
            if ident:
                out.add(ident)
    return out


def list_hideout(db: Session) -> dict[str, Any]:
    ensure_guides(db)
    source, parsed, synced_at, note = load_parsed_guides(db)
    stations = parsed.get("stations") or []
    needed: set[str] = set()
    for station in stations:
        for level in station.get("levels") or []:
            needed |= _collect_ids(level.get("item_requirements") or [])
            for bonus in level.get("bonuses") or []:
                if not isinstance(bonus, dict):
                    continue
                for ident in bonus.get("slot_item_ids") or []:
                    text = str(ident or "").strip()
                    if text:
                        needed.add(text)
    items = _lookup_items(db, needed)
    public = []
    for station in stations:
        levels = []
        for level in station.get("levels") or []:
            bonuses = []
            for bonus in level.get("bonuses") or []:
                if not isinstance(bonus, dict):
                    continue
                slot_items = [
                    _enrich_item({"id": ident, "count": 1}, items)
                    for ident in (bonus.get("slot_item_ids") or [])
                    if str(ident or "").strip()
                ]
                packed = {k: v for k, v in bonus.items() if k != "slot_item_ids"}
                packed["slot_items"] = slot_items
                bonuses.append(packed)
            levels.append(
                {
                    **level,
                    "item_requirements": [_enrich_item(req, items) for req in (level.get("item_requirements") or [])],
                    "bonuses": bonuses,
                }
            )
        public.append({**station, "levels": levels})
    return {
        "items": public,
        "station_count": len(public),
        "source": source,
        "synced_at": synced_at,
        "note": note,
    }


def _paginate(rows: list[dict[str, Any]], page: int, page_size: int) -> dict[str, Any]:
    size = min(max(page_size, 1), PAGE_SIZE_MAX)
    total = len(rows)
    pages = max((total + size - 1) // size, 1)
    current = min(max(page, 1), pages)
    start = (current - 1) * size
    return {
        "items": rows[start : start + size],
        "page": current,
        "page_size": size,
        "total": total,
    }


def _ref_display_name(ref: dict[str, Any], items: dict[str, dict[str, Any]]) -> str:
    """_enrich_item 里的 name 同口径，只在过滤阶段需要名字时用。"""
    ident = str(ref.get("id") or "")
    found = items.get(ident) or {}
    return str(found.get("name") or ident or "")


def _load_task_unlock_labels(db: Session) -> dict[str, str]:
    """只读读取已缓存 tasks raw，补齐制作/交换配方解锁任务中文名。"""
    try:
        from app.services.tarkov import item_sources as item_sources_svc
        from app.services.tarkov import tasks as tasks_svc

        if tasks_svc.get_tasks_raw(db) is None:
            return {}
        task_rows, task_locale, tasks_status = item_sources_svc._load_task_rows_with_status(db)
        if tasks_status != "available" or not task_rows:
            return {}
        return item_sources_svc._task_name_map(task_rows, task_locale)
    except Exception:  # noqa: BLE001
        logger.debug("guides task unlock labels skipped", exc_info=True)
        return {}


def _attach_task_unlock_names(rows: list[dict[str, Any]], labels: dict[str, str]) -> None:
    if not labels:
        return
    for row in rows:
        task_id = str(row.get("task_unlock") or "").strip()
        if task_id and not row.get("task_unlock_name"):
            name = labels.get(task_id, "")
            if name:
                row["task_unlock_name"] = name


def _load_task_quest_items(db: Session) -> dict[str, dict[str, Any]]:
    """只读读取已缓存 tasks raw 中的 questItems 及其译名，补齐制作任务前置道具显示。"""
    try:
        from app.services.tarkov import tasks as tasks_svc

        if tasks_svc.get_tasks_raw(db) is None:
            return {}
        _src, payload, _synced, _note = tasks_svc._load_payload(db)
        locale = tasks_svc._locale_map(payload)
        raw_qis = tasks_svc._quest_items_map(payload)
        out: dict[str, dict[str, Any]] = {}
        for qid, raw in raw_qis.items():
            if not isinstance(raw, dict):
                continue
            name = tasks_svc._locale_lookup(locale, f"{qid} Name", f"{qid} name") or str(raw.get("name") or "")
            if tasks_svc._is_placeholder_name(qid, name):
                name = str(raw.get("normalizedName") or qid)
            short = tasks_svc._locale_lookup(locale, f"{qid} ShortName", f"{qid} shortName") or str(
                raw.get("shortName") or ""
            )
            if tasks_svc._is_placeholder_name(qid, short):
                short = ""
            out[qid] = {
                "name": name,
                "short_name": short,
                "icon_link": str(raw.get("baseImageLink") or raw.get("iconLink") or ""),
            }
        return out
    except Exception:  # noqa: BLE001
        logger.debug("guides quest items skipped", exc_info=True)
        return {}


def _craft_ids(rows: list[dict[str, Any]]) -> set[str]:
    needed: set[str] = set()
    for row in rows:
        needed |= _collect_ids(row.get("required_items") or [])
        needed |= _collect_ids(row.get("required_quest_items") or [])
        product = row.get("product_item") or {}
        if product.get("id"):
            needed.add(str(product["id"]))
    return needed


def _craft_haystack(row: dict[str, Any], items: dict[str, dict[str, Any]]) -> str:
    return " ".join(
        [
            str(row.get("station_name") or ""),
            _ref_display_name(row.get("product_item") or {}, items),
            *(_ref_display_name(req, items) for req in (row.get("required_items") or [])),
        ]
    ).lower()


def list_crafts(
    db: Session,
    *,
    station: str | None = None,
    q: str | None = None,
    page: int = 1,
    page_size: int = PAGE_SIZE_DEFAULT,
) -> dict[str, Any]:
    ensure_guides(db)
    source, parsed, synced_at, note = load_parsed_guides(db)
    rows = list(parsed.get("crafts") or [])
    station_key = (station or "").strip().lower()
    if station_key:
        rows = [
            r
            for r in rows
            if station_key
            in {
                str(r.get("station_slug") or "").lower(),
                str(r.get("station_id") or "").lower(),
            }
        ]
    needle = (q or "").strip().lower()
    # 先过滤 / 翻页再补物品名：非搜索路径只富化当前页；搜索路径保留全量匹配语义。
    if needle:
        items = _lookup_items(db, _craft_ids(rows))
        rows = [row for row in rows if needle in _craft_haystack(row, items)]
    paged = _paginate(rows, page, page_size)
    if not needle:
        items = _lookup_items(db, _craft_ids(paged["items"]))
    public: list[dict[str, Any]] = []
    unlock_labels = (
        _load_task_unlock_labels(db)
        if any(row.get("task_unlock") and not row.get("task_unlock_name") for row in paged["items"])
        else {}
    )
    has_quest_reqs = any(row.get("required_quest_items") for row in paged["items"])
    quest_items = _load_task_quest_items(db) if has_quest_reqs else {}
    for row in paged["items"]:
        required = [_enrich_item(req, items) for req in (row.get("required_items") or [])]
        required_quest = [
            _enrich_quest_item(req, items, quest_items) for req in (row.get("required_quest_items") or [])
        ]
        product = _enrich_item(row.get("product_item") or {}, items)
        public.append(
            {
                **row,
                "required_items": required,
                "required_quest_items": required_quest,
                "product_item": product,
            }
        )
    _attach_task_unlock_names(public, unlock_labels)
    paged["items"] = public
    stations = sorted(
        {
            (str(r.get("station_slug") or ""), str(r.get("station_name") or ""))
            for r in (parsed.get("crafts") or [])
            if r.get("station_slug")
        }
    )
    return {
        **paged,
        "craft_count": paged["total"],
        "stations": [{"slug": slug, "name": name} for slug, name in stations if slug],
        "source": source,
        "synced_at": synced_at,
        "note": note,
    }
