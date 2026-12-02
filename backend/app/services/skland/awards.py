"""森空岛签到奖励解析（纯函数，无 client 依赖）。"""

from __future__ import annotations

from typing import Any

from app.services.checkin.common import award_item
from app.services.skland.arknights_assets import ASSET_URL_PREFIX, asset_available, asset_url
from app.services.skland.arknights_icon_ids import load_item_icon_ids


def resource_icon_url(res: dict[str, Any] | None, extra: dict[str, Any] | None = None) -> str | None:
    for src in (res, extra):
        if not isinstance(src, dict):
            continue
        raw = src.get("icon") or src.get("iconUrl") or src.get("icon_url")
        icon = str(raw).strip() if raw else ""
        if icon and not icon.startswith(ASSET_URL_PREFIX):
            return icon
    return None


def decorate_arknights_awards(awards: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Use official images or the current game's item mapping without changing saved awards."""
    result = []
    icon_ids: dict[str, str] | None = None
    for award in awards:
        if not isinstance(award, dict) or not award.get("name"):
            continue
        item = dict(award)
        icon = item.get("icon_url")
        if not isinstance(icon, str) or not icon.strip() or icon.strip().startswith(ASSET_URL_PREFIX):
            item.pop("icon_url", None)
            resource_id = item.get("resource_id")
            if resource_id is not None:
                if icon_ids is None:
                    icon_ids = load_item_icon_ids()
                if (icon_id := icon_ids.get(str(resource_id))) and asset_available("item", f"{icon_id}.png"):
                    item["icon_url"] = asset_url("item", f"{icon_id}.png")
        result.append(item)
    return result


def arknights_result_needs_awards(result: Any) -> bool:
    """已签且有文案时补全旧日志缺失的结构化奖励。B 服不补查。"""
    if getattr(result, "game_code", None) != "arknights":
        return False
    channel = str(getattr(result, "channel_name", None) or "").strip().lower()
    if (
        "bilibili" in channel
        or "哔哩" in str(getattr(result, "channel_name", None) or "")
        or "b服" in channel
        or "b 服" in channel
    ):
        return False
    status = str(getattr(result, "status", "") or "")
    if status not in ("ok", "already"):
        return False
    text = str(getattr(result, "awards_text", None) or "").strip()
    if not text:
        return False
    awards = getattr(result, "awards", None) or []
    return not isinstance(awards, list) or not any(isinstance(a, dict) and a.get("name") for a in awards)


def format_award_items(awards: list[Any]) -> tuple[str | None, list[dict[str, Any]]]:
    items: list[dict[str, Any]] = []
    parts: list[str] = []
    for a in awards:
        if not isinstance(a, dict):
            continue
        res = a.get("resource") or {}
        if not isinstance(res, dict):
            res = {}
        name = str(res.get("name") or a.get("name") or "奖励").strip() or "奖励"
        try:
            count = int(a.get("count") or res.get("count") or 1)
        except (TypeError, ValueError):
            count = 1
        resource_id = res.get("id") or a.get("id")
        resource_type = res.get("type") or a.get("type")
        item = award_item(
            name=name,
            count=count,
            resource_id=resource_id,
            resource_type=resource_type,
            icon_url=resource_icon_url(res, a),
        )
        items.append(item)
        parts.append(f"{name}x{count}")
    if not parts:
        return None, []
    return "、".join(parts), items


def arknights_awards_from_sign_resp(
    resp: dict[str, Any],
) -> tuple[str | None, list[dict[str, Any]]]:
    data = resp.get("data")
    awards = (data.get("awards") if isinstance(data, dict) else None) or []
    if not isinstance(awards, list):
        return None, []
    return format_award_items(awards)


def endfield_awards_from_sign_resp(
    resp: dict[str, Any],
) -> tuple[str | None, list[dict[str, Any]]]:
    data = resp.get("data")
    if not isinstance(data, dict):
        return None, []
    award_ids = data.get("awardIds") or []
    resource_map = data.get("resourceInfoMap") or {}
    if not isinstance(award_ids, list):
        award_ids = []
    if not isinstance(resource_map, dict):
        resource_map = {}
    if not award_ids:
        awards = data.get("awards") or []
        if isinstance(awards, list):
            return format_award_items(awards)
        return None, []
    items: list[dict[str, Any]] = []
    parts: list[str] = []
    for award in award_ids:
        award_id = award.get("id") if isinstance(award, dict) else award
        if award_id is None:
            continue
        key = str(award_id)
        res = resource_map.get(key) or resource_map.get(award_id)
        if not isinstance(res, dict):
            continue
        name = str(res.get("name") or "奖励").strip() or "奖励"
        try:
            count = int(res.get("count") or 1)
        except (TypeError, ValueError):
            count = 1
        items.append(
            award_item(
                name=name,
                count=count,
                resource_id=award_id,
                resource_type=res.get("type"),
                icon_url=resource_icon_url(res),
            )
        )
        parts.append(f"{name}x{count}")
    if not parts:
        return None, []
    return "、".join(parts), items


def ts_is_beijing_day(ts: Any, day) -> bool:
    try:
        value = int(ts)
    except (TypeError, ValueError):
        return False
    if value > 10_000_000_000:
        value //= 1000
    from datetime import datetime

    from app.core.timeutil import BEIJING

    return datetime.fromtimestamp(value, tz=BEIJING).date() == day


def award_from_resource(
    resource_map: dict[str, Any],
    resource_id: Any,
    count: Any = 1,
    *,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    if resource_id is None:
        return None
    res = resource_map.get(str(resource_id))
    if res is None and not isinstance(resource_id, str):
        res = resource_map.get(resource_id)
    if not isinstance(res, dict):
        return None
    name = str(res.get("name") or "奖励").strip() or "奖励"
    raw_count = count if count is not None else res.get("count")
    try:
        qty = int(raw_count) if raw_count is not None else 1
    except (TypeError, ValueError):
        qty = 1
    return award_item(
        name=name,
        count=qty,
        resource_id=resource_id,
        resource_type=res.get("type") or (extra or {}).get("type"),
        icon_url=resource_icon_url(res, extra),
    )


def awards_from_claim_records(resp: dict[str, Any], *, day) -> tuple[str | None, list[dict[str, Any]]]:
    """从领取记录中按北京自然日提取奖励。"""
    if resp.get("code") != 0:
        return None, []
    data = resp.get("data") or {}
    if not isinstance(data, dict):
        return None, []

    resource_map = data.get("resourceInfoMap") or {}
    if not isinstance(resource_map, dict):
        resource_map = {}

    records = data.get("records") or []
    if not isinstance(records, list):
        return None, []

    award_items: list[dict[str, Any]] = []
    parts: list[str] = []
    for rec in records:
        if not isinstance(rec, dict):
            continue
        if not ts_is_beijing_day(rec.get("ts"), day):
            continue
        if isinstance(rec.get("awards"), list):
            nested_text, nested_items = format_award_items(rec["awards"])
            if nested_text:
                parts.append(nested_text)
                award_items.extend(nested_items)
            continue
        rid = rec.get("awardId") or rec.get("resourceId") or rec.get("id")
        parsed = award_from_resource(resource_map, rid, rec.get("count"), extra=rec)
        if parsed is None and rid is not None:
            name = str(rec.get("name") or "奖励").strip() or "奖励"
            try:
                qty = int(rec.get("count") or 1)
            except (TypeError, ValueError):
                qty = 1
            rtype = rec.get("type") or rec.get("resourceType")
            parsed = award_item(
                name=name,
                count=qty,
                resource_id=rid,
                resource_type=rtype,
                icon_url=resource_icon_url(rec),
            )
            if name == "奖励" and not rtype and not resource_map:
                parsed = None
        if parsed:
            award_items.append(parsed)
            parts.append(f"{parsed['name']}x{parsed['count']}")
    if not parts:
        return None, []
    return "、".join(parts), award_items


def has_claim_today(resp: dict[str, Any], *, day) -> bool:
    if resp.get("code") != 0:
        return False
    data = resp.get("data") or {}
    if not isinstance(data, dict):
        return False
    records = data.get("records") or []
    if not isinstance(records, list):
        return False
    return any(isinstance(rec, dict) and ts_is_beijing_day(rec.get("ts"), day) for rec in records)
