"""逃离塔科夫枪械：parse / 派生读模型。

共享回源见 tarkov_items（json.tarkov.dev items dump）。
列表行：有 defaultPreset 时用默认配置的 id/名/图/人机/后坐，口径与射速仍取机匣。
"""

from __future__ import annotations

import json
import logging
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.models.tarkov import TarkovGun
from app.services.tarkov.ammo import (
    SOURCE_JSON_API,
    _parse_float_opt,
    _parse_int_opt,
    normalize_caliber,
)
from app.services.tarkov.game_mode import raw_row_id
from app.services.tarkov.parse_cache import ModeCache

logger = logging.getLogger(__name__)

_unknown_fields_cache: ModeCache[dict[str, list[str]]] = ModeCache()

# BSG itemCategories.normalizedName under weapon
_WEAPON_CLASS_IDS: dict[str, str] = {
    "5447b5f14bdc2d61278b4567": "assault-rifle",
    "5447b5cf4bdc2d65278b4567": "handgun",
    "5447b6094bdc2dc3278b4567": "shotgun",
    "5447b6254bdc2dc3278b4568": "sniper-rifle",
    "5447b5fc4bdc2d87278b4567": "assault-carbine",
    "5447b6194bdc2d67278b4567": "marksman-rifle",
    "5447b5e04bdc2d62278b4567": "smg",
    "5447bed64bdc2d97278b4568": "machinegun",
    "5447bedf4bdc2d87278b4568": "grenade-launcher",
    "617f1ef5e8b54b0998387733": "revolver",
    "67446d4f04141c10630604e7": "rocket-launcher",
}


class TarkovGunError(Exception):
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


def _item_id_list(raw: Any) -> list[str]:
    out: list[str] = []
    if not isinstance(raw, list):
        return out
    for entry in raw:
        if isinstance(entry, str) and entry.strip():
            out.append(entry.strip()[:64])
        elif isinstance(entry, dict):
            iid = str(entry.get("id") or "").strip()
            if iid:
                out.append(iid[:64])
    return out


def _extract_ref_id(value: Any) -> str:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, dict):
        return str(value.get("id") or value.get("_id") or "").strip()
    return ""


def _localized_item_names(
    item_id: str,
    raw: dict[str, Any],
    locale: dict[str, Any],
) -> tuple[str, str]:
    name = str(
        locale.get(f"{item_id} Name")
        or raw.get("name")
        or locale.get(f"{item_id} ShortName")
        or raw.get("shortName")
        or ""
    ).strip()
    short_name = str(locale.get(f"{item_id} ShortName") or raw.get("shortName") or "").strip()
    # json.tarkov.dev 无 locale 时 name 常为 "<id> Name" 占位，不可当真名
    if name.endswith(" Name") and item_id in name:
        name = short_name
    if short_name.endswith(" ShortName") and item_id in short_name:
        short_name = ""
    if not name:
        name = short_name or item_id
    return name, short_name


def _resolve_default_preset(
    props: dict[str, Any],
    items_by_id: dict[str, dict[str, Any]] | None,
) -> dict[str, Any] | None:
    """嵌套对象（GraphQL）或 id（json）解析默认配置；缺条目则不覆盖。"""
    ref = props.get("defaultPreset")
    pid = _extract_ref_id(ref)
    if not pid:
        return None
    indexed = (items_by_id or {}).get(pid)
    if isinstance(ref, dict):
        merged = dict(indexed) if isinstance(indexed, dict) else {}
        for key, val in ref.items():
            if val is not None and val != "":
                merged[key] = val
        merged["id"] = pid
        return merged
    if isinstance(indexed, dict):
        merged = dict(indexed)
        merged["id"] = pid
        return merged
    return None


def _weapon_class_from_categories(
    categories: Any,
    *,
    category_index: dict[str, str] | None = None,
) -> str:
    """只取上游 categories 中已知武器大类；没有就不填。"""
    if not isinstance(categories, list):
        return ""
    for entry in categories:
        if isinstance(entry, str):
            mapped = _WEAPON_CLASS_IDS.get(entry)
            if mapped:
                return mapped
            if category_index and entry in category_index:
                norm = category_index[entry]
                if norm in _WEAPON_CLASS_IDS.values():
                    return norm
            continue
        if not isinstance(entry, dict):
            continue
        cid = str(entry.get("id") or "").strip()
        if cid in _WEAPON_CLASS_IDS:
            return _WEAPON_CLASS_IDS[cid]
        norm = str(entry.get("normalizedName") or "").strip()
        if norm in _WEAPON_CLASS_IDS.values():
            return norm
    return ""


def _is_special_slot_gun(raw: dict[str, Any]) -> bool:
    """上游 types 含 specialSlot：特殊栏道具（信号弹等），不进枪械读模型。"""
    types = raw.get("types") or []
    return isinstance(types, list) and "specialSlot" in types


def _overlay_default_preset(
    row: dict[str, Any],
    props: dict[str, Any],
    *,
    locale: dict[str, Any],
    items_by_id: dict[str, dict[str, Any]] | None,
) -> dict[str, Any]:
    """有默认配置则用其 id/名/图/人机/后坐；口径射速等仍用机匣。"""
    preset = _resolve_default_preset(props, items_by_id)
    if not preset:
        return row
    pid = str(preset.get("id") or "").strip()
    if not pid:
        return row
    name, short_name = _localized_item_names(pid, preset, locale)
    row["item_id"] = pid[:64]
    row["name"] = name[:128]
    row["short_name"] = short_name[:64]
    icon = str(preset.get("baseImageLink") or preset.get("iconLink") or "").strip()
    if icon:
        row["icon_link"] = icon[:512]
    preset_props = preset.get("properties") if isinstance(preset.get("properties"), dict) else {}
    ergo = preset_props.get("ergonomics")
    if ergo is None:
        ergo = props.get("defaultErgonomics")
    recoil_v = preset_props.get("recoilVertical")
    if recoil_v is None:
        recoil_v = props.get("defaultRecoilVertical")
    recoil_h = preset_props.get("recoilHorizontal")
    if recoil_h is None:
        recoil_h = props.get("defaultRecoilHorizontal")
    unknown = list(row.get("unknown_fields") or [])

    def _apply_stat(field: str, value: Any, *, is_float: bool = False) -> None:
        if value is None or value == "":
            return
        parsed, ok = _parse_float_opt(value) if is_float else _parse_int_opt(value)
        if ok:
            row[field] = parsed
            if field in unknown:
                unknown.remove(field)
        else:
            row[field] = 0.0 if is_float else 0
            if field not in unknown:
                unknown.append(field)

    _apply_stat("ergonomics", ergo, is_float=True)
    _apply_stat("recoil_vertical", recoil_v, is_float=False)
    _apply_stat("recoil_horizontal", recoil_h, is_float=False)
    row["unknown_fields"] = unknown
    return row


_FIRE_MODE_ZH: dict[str, str] = {
    "single": "单发",
    "fullauto": "全自动",
    "burst": "点射",
    "semiauto": "半自动",
    "doublet": "两连发",
    "doubleaction": "双动式",
}


def _localize_fire_modes(raw_modes: Any, locale: dict[str, Any]) -> list[str]:
    if not isinstance(raw_modes, list):
        return []
    out: list[str] = []
    for mode in raw_modes:
        if mode is None:
            continue
        text = str(mode).strip()
        if not text:
            continue
        loc = locale.get(text) if isinstance(locale, dict) else None
        if isinstance(loc, str) and loc.strip() and loc.strip().lower() != text.lower():
            out.append(loc.strip())
            continue
        out.append(_FIRE_MODE_ZH.get(text.lower(), text))
    return out


def _row_from_weapon_item(
    raw: dict[str, Any],
    *,
    locale: dict[str, Any] | None = None,
    category_index: dict[str, str] | None = None,
    items_by_id: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    types = raw.get("types") or []
    if isinstance(types, list) and "preset" in types:
        return None
    if _is_special_slot_gun(raw):
        return None
    props = raw.get("properties") if isinstance(raw.get("properties"), dict) else {}
    typename = str(props.get("__typename") or props.get("propertiesType") or "")
    if typename and typename != "ItemPropertiesWeapon":
        return None
    # json dump: weapons always have caliber on props
    if not props and not raw.get("id"):
        return None
    item_id = str(raw.get("id") or "").strip()
    if not item_id:
        return None
    locale = locale or {}
    name, short_name = _localized_item_names(item_id, raw, locale)

    default_ammo = props.get("defaultAmmo")
    if isinstance(default_ammo, dict):
        default_ammo_id = str(default_ammo.get("id") or "").strip()
    else:
        default_ammo_id = str(default_ammo or "").strip()

    fire_modes = _localize_fire_modes(props.get("fireModes"), locale)

    unknown_fields: list[str] = []
    fire_rate_v, fire_rate_ok = _parse_int_opt(props.get("fireRate"))
    if not fire_rate_ok:
        unknown_fields.append("fire_rate")
    ergo_v, ergo_ok = _parse_float_opt(props.get("ergonomics"))
    if not ergo_ok:
        unknown_fields.append("ergonomics")
    recoil_v, recoil_v_ok = _parse_int_opt(props.get("recoilVertical"))
    if not recoil_v_ok:
        unknown_fields.append("recoil_vertical")
    recoil_h, recoil_h_ok = _parse_int_opt(props.get("recoilHorizontal"))
    if not recoil_h_ok:
        unknown_fields.append("recoil_horizontal")
    eff_dist_v, eff_dist_ok = _parse_int_opt(props.get("effectiveDistance"))
    if not eff_dist_ok:
        unknown_fields.append("effective_distance")

    row = {
        "item_id": item_id[:64],
        "name": name[:128],
        "short_name": short_name[:64],
        "caliber": normalize_caliber(None if props.get("caliber") is None else str(props.get("caliber") or ""))[:64],
        "weapon_class": _weapon_class_from_categories(
            raw.get("categories"),
            category_index=category_index,
        )[:64],
        "fire_rate": fire_rate_v,
        "ergonomics": ergo_v,
        "recoil_vertical": recoil_v,
        "recoil_horizontal": recoil_h,
        "effective_distance": eff_dist_v,
        "fire_modes": fire_modes,
        "default_ammo_id": default_ammo_id[:64],
        "allowed_ammo_ids": _item_id_list(props.get("allowedAmmo")),
        "icon_link": str(raw.get("baseImageLink") or raw.get("iconLink") or "")[:512],
        "unknown_fields": unknown_fields,
    }
    return _overlay_default_preset(row, props, locale=locale, items_by_id=items_by_id)


def _as_int(value: Any) -> int:
    """仅在上游给了可解析数值时写入；缺失保持 0（列非空约束），不臆造其它值。"""
    parsed, _ok = _parse_int_opt(value)
    return parsed


def _as_float(value: Any) -> float:
    parsed, _ok = _parse_float_opt(value)
    return parsed


def parse_json_api_guns(
    payload: dict[str, Any],
    *,
    locale: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
    if not isinstance(data, dict):
        raise TarkovGunError("json.tarkov.dev items 响应无效")
    items_raw = data.get("items")
    if isinstance(items_raw, dict):
        items_iter = items_raw.values()
    elif isinstance(items_raw, list):
        items_iter = items_raw
    else:
        raise TarkovGunError("json.tarkov.dev items 缺少 items 字段")

    category_index: dict[str, str] = {}
    cats = data.get("itemCategories")
    if isinstance(cats, dict):
        for cid, meta in cats.items():
            if not isinstance(meta, dict):
                continue
            norm = str(meta.get("normalizedName") or "").strip()
            if norm:
                category_index[str(cid)] = norm

    items_by_id: dict[str, dict[str, Any]] = {}
    for raw in items_iter:
        if not isinstance(raw, dict):
            continue
        iid = str(raw.get("id") or "").strip()
        if iid:
            items_by_id[iid] = raw

    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw in items_by_id.values():
        types = raw.get("types") or []
        if not isinstance(types, list) or "gun" not in types:
            continue
        props = raw.get("properties") if isinstance(raw.get("properties"), dict) else {}
        if props.get("propertiesType") != "ItemPropertiesWeapon":
            continue
        row = _row_from_weapon_item(
            raw,
            locale=locale,
            category_index=category_index,
            items_by_id=items_by_id,
        )
        if not row:
            continue
        if row["item_id"] in seen:
            continue
        seen.add(row["item_id"])
        rows.append(row)
    return rows


def parse_gun_raw(source: str, payload: dict[str, Any]) -> list[dict[str, Any]]:
    src = (source or "").strip()
    if src == SOURCE_JSON_API:
        items_payload = payload.get("items")
        if not isinstance(items_payload, dict):
            if isinstance(payload.get("data"), dict):
                items_payload = payload
            else:
                raise TarkovGunError("json.tarkov.dev raw 缺少 items")
        locale = payload.get("locale")
        if locale is not None and not isinstance(locale, dict):
            locale = None
        return parse_json_api_guns(items_payload, locale=locale)
    raise TarkovGunError(f"未知枪械 raw 来源: {src or '—'}")


def gun_count(db: Session) -> int:
    return int(db.scalar(select(func.count()).select_from(TarkovGun).where(TarkovGun.mode_id == raw_row_id())) or 0)


def gun_unknown_fields_index(source: str, payload: dict[str, Any]) -> dict[str, list[str]]:
    """从 raw 解析每把枪械的缺失/无效数值字段；不猜历史 0。"""
    index: dict[str, list[str]] = {}
    for row in parse_gun_raw(source, payload):
        unknown = row.get("unknown_fields") or []
        if unknown:
            index[str(row["item_id"])] = list(unknown)
    return index


def list_gun_unknown_fields(db: Session) -> dict[str, list[str]]:
    """读已缓存 raw 得到 unknown_fields；缺 raw 或解析失败时返回空 dict（不臆测 0 为缺失）。"""
    from app.services.tarkov import items as items_svc
    from app.services.tarkov import upstream as upstream_svc
    from app.services.tarkov.parse_cache import parsed_cache_key

    source, synced, _note = items_svc.items_raw_header(db)
    if source is None:
        return {}
    key = parsed_cache_key(db, synced, resource="items")
    hit = _unknown_fields_cache.get(key)
    if hit is not None:
        return hit
    try:
        raw_source, payload, synced_at, _note = upstream_svc.load_main_payload(
            db,
            "items",
            error_cls=TarkovGunError,
            missing="无物品 raw",
            invalid="物品 raw_json 无效",
        )
        index = gun_unknown_fields_index(raw_source, payload)
    except TarkovGunError as exc:
        logger.debug("gun unknown_fields skipped: %s", exc)
        return {}
    _unknown_fields_cache.put(parsed_cache_key(db, synced_at, resource="items"), index)
    return index


def gun_catalog_rows(db: Session) -> list[dict[str, Any]]:
    """枪械总表出参行：派生行 + raw-backed unknown_fields。"""
    unknown_by_id = list_gun_unknown_fields(db)
    rows: list[dict[str, Any]] = []
    for row in list_guns(db):
        rows.append(
            {
                "id": row.item_id,
                "name": row.name,
                "short_name": row.short_name,
                "caliber": row.caliber,
                "weapon_class": row.weapon_class,
                "fire_rate": row.fire_rate,
                "ergonomics": row.ergonomics,
                "recoil_vertical": row.recoil_vertical,
                "recoil_horizontal": row.recoil_horizontal,
                "effective_distance": row.effective_distance,
                "fire_modes": json.loads(row.fire_modes_json) if row.fire_modes_json else [],
                "default_ammo_id": row.default_ammo_id,
                "allowed_ammo_ids": json.loads(row.allowed_ammo_json) if row.allowed_ammo_json else [],
                "icon_link": row.icon_link,
                "unknown_fields": list(unknown_by_id.get(row.item_id) or []),
            }
        )
    return rows


def list_guns(db: Session) -> list[TarkovGun]:
    return list(
        db.scalars(
            select(TarkovGun)
            .where(TarkovGun.mode_id == raw_row_id())
            .order_by(
                TarkovGun.caliber.asc(),
                TarkovGun.name.asc(),
            )
        ).all()
    )


def replace_derived_gun_rows(
    db: Session,
    rows: list[dict[str, Any]],
    *,
    source: str,
    note: str,
    synced_at,
) -> None:
    if not rows:
        raise TarkovGunError("未解析到枪械数据")
    mode_id = raw_row_id()
    db.execute(delete(TarkovGun).where(TarkovGun.mode_id == mode_id))
    for row in rows:
        db.add(
            TarkovGun(
                mode_id=mode_id,
                item_id=row["item_id"],
                name=row["name"],
                short_name=row["short_name"],
                caliber=row["caliber"],
                weapon_class=row["weapon_class"],
                fire_rate=row["fire_rate"],
                ergonomics=row["ergonomics"],
                recoil_vertical=row["recoil_vertical"],
                recoil_horizontal=row["recoil_horizontal"],
                effective_distance=row["effective_distance"],
                fire_modes_json=json.dumps(row["fire_modes"], ensure_ascii=False),
                default_ammo_id=row["default_ammo_id"],
                allowed_ammo_json=json.dumps(row["allowed_ammo_ids"], ensure_ascii=False),
                icon_link=row["icon_link"],
                updated_at=synced_at,
            )
        )


def ensure_guns(db: Session) -> list[TarkovGun]:
    from app.services.tarkov import items as items_svc

    try:
        items_svc.ensure_items(db)
    except items_svc.TarkovItemsError as exc:
        raise TarkovGunError(str(exc)) from exc
    return list_guns(db)
