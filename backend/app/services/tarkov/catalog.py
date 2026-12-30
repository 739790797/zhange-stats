"""从 items raw 解析通用手册物品目录与详情（不新建派生表）。

json.tarkov.dev 整包含 handbookCategories；GraphQL split 仅弹药/枪械。
目录接口在 raw 不是整包时会回源 json 一次，以便装备等分类有数据。
"""

from __future__ import annotations

import html
import json
import logging
import re
from collections.abc import Iterator, Mapping
from typing import Any, Iterable

from sqlalchemy.orm import Session

from app.core.url_safety import safe_http_url
from app.services.tarkov import items as items_svc
from app.services.tarkov.item_sources import attach_item_sources
from app.services.tarkov.items import TarkovItemsError
from app.services.tarkov.parse_cache import ModeCache, parsed_cache_key

logger = logging.getLogger(__name__)

CATALOG_PAGE_SIZE_DEFAULT = 50
CATALOG_PAGE_SIZE_MAX = 100

KEYS_HANDBOOK_IDS = {
    "5b47574386f77428ca22b342",
    "5c518ec986f7743b68682ce2",
    "5c518ed586f774119a772aee",
}
KEY_TYPES = {"key", "keys"}

# 列表不带槽位/预设等大对象；详情仍返回完整 properties。
_HEAVY_PROP_KEYS = {
    "slots",
    "presets",
    "ConflictingItems",
    "conflictingItems",
    "grid",
    "armorSlots",
    "content",
    "__typename",
}

# (source, rows, synced_at, note)
_parsed_cache: ModeCache[tuple[str, list[dict[str, Any]], str | None, str | None]] = ModeCache()
_pack_index_cache: ModeCache[dict[str, dict[str, Any]]] = ModeCache()
_items_index_cache: ModeCache[ItemsIndex] = ModeCache()

# 手册「弹药 > 弹药包」
AMMO_PACK_HANDBOOK_ID = "5b47574386f77428ca22b33c"


def _id_list(value: Any) -> list[str]:
    if isinstance(value, dict):
        out: list[str] = []
        for key, val in value.items():
            if isinstance(val, dict):
                ident = val.get("id") or val.get("_id") or key
                if ident:
                    out.append(str(ident).strip())
            elif key:
                out.append(str(key).strip())
        return [x for x in out if x]
    if isinstance(value, list):
        out = []
        for item in value:
            if isinstance(item, dict):
                ident = item.get("id") or item.get("_id")
                if ident:
                    out.append(str(ident).strip())
            elif item is not None and str(item).strip():
                out.append(str(item).strip())
        return out
    if isinstance(value, str) and value.strip():
        return [value.strip()]
    return []


def _as_float(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _as_int(value: Any) -> int | None:
    if value is None or value == "":
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


_ITEM_REF_KEYS = ("defaultAmmo", "defaultPreset", "baseItem")
_ITEM_REF_LIST_KEYS = ("allowedAmmo", "presets")
_BR_RE = re.compile(r"<br\s*/?>", re.I)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_GARBLED_LOCALE_RE = re.compile(r"^[?？�\s]+$")
_ENUM_LOCALE_PREFIX_RE = re.compile(
    r"^(Collider Type|Armor Zone|EBodyPartColliderType)[.\s:_-]*",
    re.I,
)
_GENERIC_CATEGORY_IDS = {
    "54009119af1c881c07000029",
    "566162e44bdc2d3f298b4573",
    "5661632d4bdc2d903d8b456b",
    "566168634bdc2d144c8b456c",
}


def _extract_ref_id(value: Any) -> str:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, dict):
        return str(value.get("id") or value.get("_id") or "").strip()
    return ""


def _items_data_blob(payload: dict[str, Any]) -> dict[str, Any]:
    """items dump 里带分类目录的那一层；判据与 items.items_data_layer 同一处。"""
    return items_svc.items_data_layer(payload)


def _raw_items_by_id(source: str, payload: dict[str, Any]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for ident, raw in iter_raw_items(source, payload):
        if ident:
            out[ident] = raw
    return out


def _item_stub(
    item_id: str,
    raw: dict[str, Any] | None,
    locale: dict[str, Any],
) -> dict[str, Any]:
    row = raw if isinstance(raw, dict) else {}
    name, short_name, _desc = _localized_name(item_id, row, locale)
    types = row.get("types") if isinstance(row.get("types"), list) else []
    return {
        "id": item_id,
        "name": name,
        "shortName": short_name,
        "types": [str(t) for t in types if t is not None and str(t).strip()],
        "iconLink": str(row.get("baseImageLink") or row.get("iconLink") or ""),
    }


def _resolve_item_ref(
    value: Any,
    items_by_id: Mapping[str, dict[str, Any]],
    locale: dict[str, Any],
) -> dict[str, Any] | None:
    ident = _extract_ref_id(value)
    if not ident:
        return None
    raw = items_by_id.get(ident)
    if not isinstance(raw, dict) and isinstance(value, dict):
        raw = value
    return _item_stub(ident, raw, locale)


def _localized_category_name(
    cat_id: str,
    locale: dict[str, Any],
    meta: dict[str, Any] | None = None,
) -> str:
    meta = meta if isinstance(meta, dict) else {}
    name = str(locale.get(f"{cat_id} Name") or locale.get(cat_id) or "").strip()
    placeholder = f"{cat_id} Name"
    if name and name not in {placeholder, cat_id}:
        return name
    raw_name = str(meta.get("name") or "").strip()
    if raw_name and raw_name not in {placeholder, cat_id}:
        return raw_name
    return str(meta.get("normalizedName") or cat_id)


def _category_catalogs(payload: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    data = _items_data_blob(payload)
    root_data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    item_cats = data.get("itemCategories") if isinstance(data.get("itemCategories"), dict) else {}
    if not item_cats and isinstance(payload.get("itemCategories"), dict):
        item_cats = payload["itemCategories"]
    if not item_cats and isinstance(root_data.get("itemCategories"), dict):
        item_cats = root_data["itemCategories"]
    handbook_cats = data.get("handbookCategories") if isinstance(data.get("handbookCategories"), dict) else {}
    if not handbook_cats and isinstance(payload.get("handbookCategories"), dict):
        handbook_cats = payload["handbookCategories"]
    if not handbook_cats and isinstance(root_data.get("handbookCategories"), dict):
        handbook_cats = root_data["handbookCategories"]
    return item_cats, handbook_cats


def lookup_category_names(payload: dict[str, Any], wanted: set[str]) -> dict[str, str]:
    """items dump 的 itemCategories / handbookCategories + locale → 分类中文名。"""
    if not wanted:
        return {}
    return lookup_category_names_in(_category_catalogs(payload), items_svc._locale_map(payload), wanted)


def lookup_category_names_in(
    catalogs: tuple[dict[str, Any], dict[str, Any]],
    locale: dict[str, Any],
    wanted: set[str],
) -> dict[str, str]:
    """同上，但直接吃已解出的分类目录与 locale（ItemsIndex 已缓存这两份）。"""
    if not wanted:
        return {}
    item_cats, handbook_cats = catalogs
    out: dict[str, str] = {}
    for cat_id in wanted:
        ident = str(cat_id or "").strip()
        if not ident:
            continue
        meta = item_cats.get(ident) if isinstance(item_cats.get(ident), dict) else None
        if not isinstance(meta, dict):
            hb = handbook_cats.get(ident)
            meta = hb if isinstance(hb, dict) else {}
        name = _localized_category_name(ident, locale, meta)
        if name and name != ident:
            out[ident] = name
    return out


def _resolve_category_list(
    value: Any,
    locale: dict[str, Any],
    catalogs: tuple[dict[str, Any], dict[str, Any]],
) -> list[dict[str, Any]]:
    item_cats, handbook_cats = catalogs
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for cat_id in _id_list(value):
        if not cat_id or cat_id in seen or cat_id in _GENERIC_CATEGORY_IDS:
            continue
        seen.add(cat_id)
        meta = item_cats.get(cat_id) if isinstance(item_cats.get(cat_id), dict) else None
        if not isinstance(meta, dict):
            hb = handbook_cats.get(cat_id)
            meta = hb if isinstance(hb, dict) else {}
        name = _localized_category_name(cat_id, locale, meta)
        if not name or name == cat_id:
            continue
        out.append(
            {
                "id": cat_id,
                "name": name,
                "normalizedName": str(meta.get("normalizedName") or ""),
            }
        )
    return out


def _hydrate_ref_list(
    value: Any,
    items_by_id: Mapping[str, dict[str, Any]],
    locale: dict[str, Any],
) -> list[dict[str, Any]]:
    raw_list = value if isinstance(value, list) else ([value] if value not in (None, "") else [])
    out: list[dict[str, Any]] = []
    for entry in raw_list:
        stub = _resolve_item_ref(entry, items_by_id, locale)
        if stub:
            out.append(stub)
    return out


def _plain_text_from_html(raw: str) -> str:
    text = _BR_RE.sub("\n", raw)
    text = _HTML_TAG_RE.sub("", text)
    text = html.unescape(text)
    lines = [line.strip() for line in text.splitlines()]
    return "\n".join(line for line in lines if line)


def _hydrate_content(value: Any, locale: dict[str, Any]) -> list[str]:
    keys = value if isinstance(value, list) else []
    out: list[str] = []
    for key in keys:
        ident = str(key or "").strip()
        if not ident:
            continue
        loc = locale.get(ident)
        if not loc:
            continue
        text = _plain_text_from_html(str(loc))
        if text:
            out.append(text)
    return out


def _enrich_plate_stub(
    stub: dict[str, Any],
    raw: dict[str, Any] | None,
) -> dict[str, Any]:
    """兼容插板表需要等级 / 材质 / 惩罚 / 耐久 / 重量 / 价格。"""
    if not isinstance(raw, dict):
        return stub
    props = raw.get("properties") if isinstance(raw.get("properties"), dict) else {}
    weight = _as_float(raw.get("weight"))
    if weight is not None:
        stub["weight"] = weight
    for src in ("lastLowPrice", "avg24hPrice", "basePrice"):
        n = _as_int(raw.get(src))
        if n is not None:
            stub[src] = n
    for key in ("class", "durability", "maxDurability"):
        n = _as_int(props.get(key))
        if n is not None:
            stub[key] = n
    for key in ("ergoPenalty", "speedPenalty", "turnPenalty"):
        n = _as_float(props.get(key))
        if n is not None:
            stub[key] = n
    armor_type = str(props.get("armorType") or "").strip()
    if armor_type:
        stub["armorType"] = armor_type
    material = props.get("material")
    if isinstance(material, str) and material.strip():
        stub["material"] = material.strip()
    elif isinstance(material, dict):
        ident = str(material.get("id") or "").strip()
        name = str(material.get("name") or "").strip()
        slim = {k: v for k, v in (("id", ident), ("name", name)) if v}
        if slim:
            stub["material"] = slim
    return stub


def _hydrate_preset_stub(
    value: Any,
    items_by_id: Mapping[str, dict[str, Any]],
    locale: dict[str, Any],
) -> dict[str, Any] | None:
    stub = _resolve_item_ref(value, items_by_id, locale)
    if not stub:
        return None
    raw = items_by_id.get(str(stub.get("id") or ""))
    if not isinstance(raw, dict):
        return stub
    props = raw.get("properties") if isinstance(raw.get("properties"), dict) else {}
    if props.get("default") is True:
        stub["default"] = True
    contains_raw = raw.get("containsItems")
    if not isinstance(contains_raw, list):
        contains_raw = props.get("containsItems")
    contains = _hydrate_contains_items(contains_raw, items_by_id, locale)
    if contains:
        stub["containsItems"] = contains
    return stub


def _hydrate_contains_items(
    value: Any,
    items_by_id: Mapping[str, dict[str, Any]],
    locale: dict[str, Any],
) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    out: list[dict[str, Any]] = []
    for entry in value:
        if isinstance(entry, dict):
            ident = _extract_ref_id(entry.get("item") if "item" in entry else entry)
            count = entry.get("count") or 1
        else:
            ident = _extract_ref_id(entry)
            count = 1
        stub = _resolve_item_ref(ident, items_by_id, locale)
        if not stub:
            continue
        out.append({"item": stub, "count": count})
    return out


def _hydrate_armor_slots(
    slots: Any,
    items_by_id: Mapping[str, dict[str, Any]],
    locale: dict[str, Any],
) -> Any:
    if not isinstance(slots, list):
        return slots
    out: list[Any] = []
    for slot in slots:
        if not isinstance(slot, dict):
            out.append(slot)
            continue
        copied = dict(slot)
        plates = copied.get("allowedPlates")
        if isinstance(plates, list):
            resolved: list[dict[str, Any]] = []
            for entry in plates:
                stub = _resolve_item_ref(entry, items_by_id, locale)
                if not stub:
                    continue
                ident = str(stub.get("id") or "")
                resolved.append(_enrich_plate_stub(stub, items_by_id.get(ident)))
            copied["allowedPlates"] = resolved
        out.append(copied)
    return out


def _detail_catalogs(payload: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    data = _items_data_blob(payload)
    item_cats = data.get("itemCategories") if isinstance(data.get("itemCategories"), dict) else {}
    handbook_cats = data.get("handbookCategories") if isinstance(data.get("handbookCategories"), dict) else {}
    return item_cats, handbook_cats


def readable_normalized_name(value: Any) -> str:
    """将 normalizedName（如 ak-74n-545x39）转为可读英文检索词，避免退回 24 位 hex ID。"""
    text = re.sub(r"[-_]+", " ", str(value or "").strip())
    return re.sub(r"\s+", " ", text).strip()


def _localize_stim_effects(props: dict[str, Any], locale: dict[str, Any]) -> dict[str, Any]:
    if not locale:
        return props
    effects = props.get("stimEffects")
    if not isinstance(effects, list):
        return props
    out: list[Any] = []
    for entry in effects:
        if not isinstance(entry, dict):
            out.append(entry)
            continue
        copied = dict(entry)
        eff_type = copied.get("type")
        if isinstance(eff_type, str) and eff_type.strip():
            copied["type"] = _locale_enum_label(locale, eff_type)
        skill = copied.get("skill")
        if isinstance(skill, str) and skill.strip():
            copied["skill"] = _locale_enum_label(locale, skill)
        skill_name = copied.get("skillName")
        if isinstance(skill_name, str) and skill_name.strip():
            copied["skillName"] = _locale_enum_label(locale, skill_name)
        out.append(copied)
    props["stimEffects"] = out
    return props


def _localize_slots(props: dict[str, Any], locale: dict[str, Any]) -> dict[str, Any]:
    if not locale:
        return props
    slots = props.get("slots")
    if not isinstance(slots, list):
        return props
    out: list[Any] = []
    for slot in slots:
        if not isinstance(slot, dict):
            out.append(slot)
            continue
        copied = dict(slot)
        name = copied.get("name")
        if isinstance(name, str) and name.strip():
            copied["name"] = _locale_enum_label(locale, name)
        out.append(copied)
    props["slots"] = out
    return props


def _hydrate_detail_refs(
    detail: dict[str, Any],
    items_by_id: Mapping[str, dict[str, Any]],
    catalogs: tuple[dict[str, Any], dict[str, Any]],
    locale: dict[str, Any],
) -> dict[str, Any]:
    """json.tarkov.dev 把弹药/预设/分类存成 id，详情需要名称才能展示。"""
    item = dict(detail.get("item") or {})
    props = dict(detail.get("properties") or {})

    for key in _ITEM_REF_KEYS:
        if key not in props or props[key] in (None, ""):
            continue
        if key == "defaultPreset":
            resolved = _hydrate_preset_stub(props[key], items_by_id, locale)
        else:
            resolved = _resolve_item_ref(props[key], items_by_id, locale)
        if resolved:
            props[key] = resolved
    for key in _ITEM_REF_LIST_KEYS:
        if key not in props:
            continue
        if key == "presets":
            raw_list = props[key] if isinstance(props[key], list) else []
            props[key] = [
                stub for stub in (_hydrate_preset_stub(entry, items_by_id, locale) for entry in raw_list) if stub
            ]
        else:
            props[key] = _hydrate_ref_list(props[key], items_by_id, locale)
    if "armorSlots" in props:
        props["armorSlots"] = _hydrate_armor_slots(props.get("armorSlots"), items_by_id, locale)
    if "content" in props:
        props["content"] = _hydrate_content(props.get("content"), locale)
    if "categories" in item:
        item["categories"] = _resolve_category_list(item.get("categories"), locale, catalogs)
    if "handbookCategories" in item:
        item["handbookCategories"] = _resolve_category_list(item.get("handbookCategories"), locale, catalogs)
    if "containsItems" in item:
        item["containsItems"] = _hydrate_contains_items(item.get("containsItems"), items_by_id, locale)
    if "conflictingItems" in item:
        item["conflictingItems"] = _hydrate_ref_list(item.get("conflictingItems"), items_by_id, locale)
    if "conflictingCategories" in item:
        item["conflictingCategories"] = _resolve_category_list(item.get("conflictingCategories"), locale, catalogs)
    detail["item"] = item
    _localize_armor_props(props, locale)
    _localize_stim_effects(props, locale)
    _localize_slots(props, locale)
    if "fireModes" in props and locale:
        props["fireModes"] = _localize_enum_list(props.get("fireModes"), locale)
    detail["properties"] = props
    return detail


def _localized_name(
    item_id: str,
    raw: dict[str, Any],
    locale: dict[str, Any],
) -> tuple[str, str, str]:
    name = str(
        locale.get(f"{item_id} Name")
        or raw.get("name")
        or locale.get(f"{item_id} ShortName")
        or raw.get("shortName")
        or item_id
    )
    short_name = str(locale.get(f"{item_id} ShortName") or raw.get("shortName") or "")
    description = str(locale.get(f"{item_id} Description") or raw.get("description") or "")
    if description.endswith(" Description") and item_id in description:
        description = ""
    placeholder_name = f"{item_id} Name"
    if name == placeholder_name:
        name = short_name or item_id
    return name, short_name, description


def _locale_enum_override(locale: dict[str, Any], raw: Any) -> str | None:
    """items_zh 对碰撞体 / 插板槽 / 材质有词条时返回译名；缺译、回声或 ???? 视为没有。"""
    text = str(raw or "").strip()
    if not text:
        return None
    stripped = _ENUM_LOCALE_PREFIX_RE.sub("", text).strip() or text
    keys: list[str] = []
    for token in (text, stripped):
        if token in keys:
            continue
        keys.append(token)
        keys.append(f"{token} Name")
        keys.append(f"{token} name")
    for key in keys:
        val = locale.get(key) if isinstance(locale, dict) else None
        if not isinstance(val, str):
            continue
        loc = val.strip()
        if not loc or _GARBLED_LOCALE_RE.fullmatch(loc):
            continue
        if loc.lower() in {text.lower(), stripped.lower()}:
            continue
        if loc.lower().endswith(" name") and (text in loc or stripped in loc):
            continue
        return loc
    return None


def _locale_enum_label(locale: dict[str, Any], raw: Any) -> str:
    text = str(raw or "").strip()
    return _locale_enum_override(locale, text) or text


def _localize_enum_list(value: Any, locale: dict[str, Any]) -> Any:
    if not isinstance(value, list):
        return value
    return [
        _locale_enum_label(locale, item) if item is not None and not isinstance(item, (dict, list)) else item
        for item in value
    ]


def _localize_material(value: Any, locale: dict[str, Any]) -> Any:
    if isinstance(value, str):
        return _locale_enum_label(locale, value)
    if not isinstance(value, dict):
        return value
    copied = dict(value)
    ident = str(copied.get("id") or "").strip()
    name = str(copied.get("name") or ident).strip()
    override = _locale_enum_override(locale, name)
    if override is None and ident and ident != name:
        override = _locale_enum_override(locale, ident)
    if override:
        copied["name"] = override
    return copied


def _localize_armor_props(props: dict[str, Any], locale: dict[str, Any]) -> dict[str, Any]:
    if not locale:
        return props
    if "zones" in props:
        props["zones"] = _localize_enum_list(props["zones"], locale)
    armor_type = props.get("armorType")
    if isinstance(armor_type, str) and armor_type.strip():
        props["armorType"] = _locale_enum_label(locale, armor_type)
    if "material" in props:
        props["material"] = _localize_material(props["material"], locale)
    slots = props.get("armorSlots")
    if isinstance(slots, list):
        for slot in slots:
            if not isinstance(slot, dict):
                continue
            name = slot.get("name")
            if isinstance(name, str) and name.strip():
                slot["name"] = _locale_enum_label(locale, name)
            slot_type = slot.get("armorType")
            if isinstance(slot_type, str) and slot_type.strip():
                slot["armorType"] = _locale_enum_label(locale, slot_type)
            if "zones" in slot:
                slot["zones"] = _localize_enum_list(slot["zones"], locale)
            plates = slot.get("allowedPlates")
            if not isinstance(plates, list):
                continue
            for plate in plates:
                if not isinstance(plate, dict):
                    continue
                plate_type = plate.get("armorType")
                if isinstance(plate_type, str) and plate_type.strip():
                    plate["armorType"] = _locale_enum_label(locale, plate_type)
                if "material" in plate:
                    plate["material"] = _localize_material(plate["material"], locale)
    return props


def _armor_slot_rows(value: Any) -> list[dict[str, Any]]:
    if isinstance(value, list):
        raw = value
    elif isinstance(value, dict):
        raw = list(value.values())
    else:
        return []
    return [row for row in raw if isinstance(row, dict)]


def _slot_has_plates(slot: dict[str, Any]) -> bool:
    plates = slot.get("allowedPlates")
    if isinstance(plates, list):
        return any(x not in (None, "", {}) for x in plates)
    if isinstance(plates, dict):
        return bool(plates)
    return False


def _slot_has_armor(slot: dict[str, Any]) -> bool:
    if _slot_has_plates(slot):
        return True
    dur = _as_int(slot.get("durability"))
    max_dur = _as_int(slot.get("maxDurability"))
    if (dur or 0) > 0 or (max_dur or 0) > 0:
        return True
    name = str(slot.get("name") or slot.get("id") or "").lower()
    return "plate" in name


def props_is_armored(props: dict[str, Any]) -> bool:
    """软甲等级或可插板/缝制护甲槽，用来区分防弹胸挂。"""
    cls = _as_int(props.get("class"))
    if cls is not None and cls > 0:
        return True
    return any(_slot_has_armor(slot) for slot in _armor_slot_rows(props.get("armorSlots")))


def _compact_properties(
    props: dict[str, Any],
    locale: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """列表用属性：标量 / 简单数组 / grids 尺寸，去掉槽位树。"""
    out: dict[str, Any] = {}
    for key, value in props.items():
        if key in _HEAVY_PROP_KEYS:
            continue
        if key == "grids" and isinstance(value, list):
            grids: list[dict[str, Any]] = []
            for grid in value:
                if not isinstance(grid, dict):
                    continue
                width = _as_int(grid.get("width"))
                height = _as_int(grid.get("height"))
                if width is None or height is None:
                    continue
                grids.append({"width": width, "height": height})
            out[key] = grids
            continue
        if isinstance(value, dict):
            slim = {
                kk: value[kk] for kk in ("id", "name", "normalizedName") if kk in value and value[kk] not in (None, "")
            }
            if slim:
                out[key] = slim
            continue
        if isinstance(value, list):
            if value and all(not isinstance(x, (dict, list)) for x in value):
                out[key] = value
            continue
        out[key] = value
    if props_is_armored(props):
        out["armored"] = True
    if locale:
        _localize_armor_props(out, locale)
        if "fireModes" in out:
            out["fireModes"] = _localize_enum_list(out.get("fireModes"), locale)
    return out


def _row_from_raw(
    item_id: str,
    raw: dict[str, Any],
    locale: dict[str, Any],
) -> dict[str, Any] | None:
    if not item_id:
        return None
    props = raw.get("properties") if isinstance(raw.get("properties"), dict) else {}
    name, short_name, description = _localized_name(item_id, raw, locale)
    types = raw.get("types") if isinstance(raw.get("types"), list) else []
    type_list = [str(t) for t in types if t is not None and str(t).strip()]
    handbook_ids = _id_list(raw.get("handbookCategories"))
    normalized_name = str(raw.get("normalizedName") or "").strip()
    row = {
        "id": item_id,
        "name": name,
        "short_name": short_name,
        "normalized_name": normalized_name,
        "icon_link": str(raw.get("baseImageLink") or raw.get("iconLink") or ""),
        "types": type_list,
        "handbook_ids": handbook_ids,
        "properties_type": str(props.get("propertiesType") or ""),
        "weight": _as_float(raw.get("weight")),
        "width": _as_int(raw.get("width")),
        "height": _as_int(raw.get("height")),
        "base_price": _as_int(raw.get("basePrice")),
        "avg24h_price": _as_int(raw.get("avg24hPrice")),
        "last_low_price": _as_int(raw.get("lastLowPrice")),
        "properties": _compact_properties(props, locale) if isinstance(props, dict) else {},
    }
    if description and _is_handbook_key(handbook_ids, type_list):
        row["description"] = description
    return row


def _is_handbook_key(handbook_ids: list[str], types: list[str]) -> bool:
    handbook = {str(x) for x in handbook_ids if x}
    type_set = {str(x).strip().lower() for x in types if x}
    return bool(handbook & KEYS_HANDBOOK_IDS) or bool(type_set & KEY_TYPES)


def _iter_json_items(
    payload: dict[str, Any],
) -> Iterable[tuple[str, dict[str, Any]]]:
    items = items_svc._json_items_map(payload)
    for item_id, raw in items.items():
        if isinstance(raw, dict):
            ident = str(raw.get("id") or item_id).strip()
            yield ident, raw


def iter_raw_items(
    source: str,
    payload: dict[str, Any],
) -> Iterable[tuple[str, dict[str, Any]]]:
    _ = source
    yield from _iter_json_items(payload)


def payload_has_full_items(source: str, payload: dict[str, Any]) -> bool:
    _ = source
    return bool(items_svc._json_items_map(payload))


def _is_ammo_pack(raw: dict[str, Any]) -> bool:
    types = raw.get("types") if isinstance(raw.get("types"), list) else []
    if any(str(t).strip() == "ammoBox" for t in types):
        return True
    handbook = set(_id_list(raw.get("handbookCategories")))
    if AMMO_PACK_HANDBOOK_ID in handbook:
        return True
    props = raw.get("properties") if isinstance(raw.get("properties"), dict) else {}
    return str(props.get("propertiesType") or "") == "ItemPropertiesAmmoBox"


def _contained_ammo_entries(raw: dict[str, Any]) -> list[tuple[str, int]]:
    blobs: list[Any] = []
    if isinstance(raw.get("containsItems"), list):
        blobs.append(raw.get("containsItems"))
    props = raw.get("properties") if isinstance(raw.get("properties"), dict) else {}
    if isinstance(props.get("containsItems"), list):
        blobs.append(props.get("containsItems"))
    out: list[tuple[str, int]] = []
    seen: set[str] = set()
    for contains in blobs:
        if not isinstance(contains, list):
            continue
        for entry in contains:
            if isinstance(entry, dict):
                ident = _extract_ref_id(entry.get("item") if "item" in entry else entry)
                try:
                    count = int(entry.get("count") or 1)
                except (TypeError, ValueError):
                    count = 1
            else:
                ident = _extract_ref_id(entry)
                count = 1
            if not ident or ident in seen:
                continue
            seen.add(ident)
            out.append((ident, max(count, 1)))
    return out


def parse_ammo_pack_index(source: str, payload: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """子弹 id → 对应弹药包（多包时取发数最多的）。"""
    index: dict[str, dict[str, Any]] = {}
    for item_id, raw in iter_raw_items(source, payload):
        if not item_id or not isinstance(raw, dict) or not _is_ammo_pack(raw):
            continue
        icon = str(raw.get("baseImageLink") or raw.get("iconLink") or "").strip()[:512]
        for ammo_id, count in _contained_ammo_entries(raw):
            prev = index.get(ammo_id)
            better = prev is None or count > int(prev.get("pack_count") or 0)
            if not better and prev is not None and count == int(prev.get("pack_count") or 0):
                better = bool(icon) and not str(prev.get("pack_icon_link") or "")
            if not better:
                continue
            index[ammo_id] = {
                "pack_item_id": item_id,
                "pack_icon_link": icon,
                "pack_count": count,
            }
    return index


def list_ammo_pack_index(db: Session) -> dict[str, dict[str, Any]]:
    """当前模式 items raw 里的弹药包索引；缺 raw / 解析失败时为空。"""
    source, synced, _note = items_svc.items_raw_header(db)
    if source is None:
        return {}
    hit = _pack_index_cache.get(parsed_cache_key(db, synced, resource="items"))
    if hit is not None:
        return hit
    try:
        source, payload, synced_at, _note = _load_payload(db)
    except TarkovItemsError:
        return {}
    index = parse_ammo_pack_index(source, payload)
    _pack_index_cache.put(parsed_cache_key(db, synced_at, resource="items"), index)
    return index


def _item_type_list(raw: dict[str, Any]) -> list[str]:
    types = raw.get("types") if isinstance(raw.get("types"), list) else []
    return [str(t) for t in types if t is not None and str(t).strip()]


def _is_non_weapon_preset(
    raw: dict[str, Any],
    type_list: list[str],
    gun_ids: set[str],
) -> bool:
    """胸挂/护甲等预设不进目录；枪预设仍给搜索和枪表用。"""
    lowered = {t.lower() for t in type_list}
    if "preset" not in lowered:
        return False
    if "gun" in lowered:
        return False
    props = raw.get("properties") if isinstance(raw.get("properties"), dict) else {}
    base_id = _extract_ref_id(props.get("baseItem"))
    return not (base_id and base_id in gun_ids)


def parse_catalog_items(source: str, payload: dict[str, Any]) -> list[dict[str, Any]]:
    locale = items_svc._locale_map(payload)
    collected: list[tuple[str, dict[str, Any], list[str]]] = []
    gun_ids: set[str] = set()
    for item_id, raw in iter_raw_items(source, payload):
        if not item_id or not isinstance(raw, dict):
            continue
        type_list = _item_type_list(raw)
        if any(t.lower() == "gun" for t in type_list):
            gun_ids.add(item_id)
        collected.append((item_id, raw, type_list))
    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item_id, raw, type_list in collected:
        if item_id in seen:
            continue
        if _is_non_weapon_preset(raw, type_list, gun_ids):
            continue
        row = _row_from_raw(item_id, raw, locale)
        if not row:
            continue
        seen.add(item_id)
        rows.append(row)
    rows.sort(key=lambda r: (str(r.get("name") or ""), str(r.get("id") or "")))
    return rows


# tarkov.dev ItemType 旧名 / 别名 → 目录里实际写入的 types
_TYPE_ALIASES = {
    "silencer": "suppressor",
    "headset": "headphones",
}


def _expand_types(types: Iterable[str]) -> set[str]:
    out: set[str] = set()
    for raw in types:
        key = str(raw or "").strip()
        if not key:
            continue
        out.add(key)
        alias = _TYPE_ALIASES.get(key)
        if alias:
            out.add(alias)
        for src, dst in _TYPE_ALIASES.items():
            if key == dst:
                out.add(src)
    return out


def filter_catalog_items(
    rows: list[dict[str, Any]],
    *,
    category_ids: list[str] | None = None,
    types: list[str] | None = None,
) -> list[dict[str, Any]]:
    cats = {c.strip() for c in (category_ids or []) if c and c.strip()}
    type_set = _expand_types(str(t) for t in (types or []) if t is not None)
    if not cats and not type_set:
        return list(rows)
    out: list[dict[str, Any]] = []
    for row in rows:
        handbook = set(row.get("handbook_ids") or [])
        row_types = set(row.get("types") or [])
        hit_cat = bool(cats) and bool(handbook & cats)
        hit_type = bool(type_set) and bool(row_types & type_set)
        if cats and type_set:
            if hit_cat or hit_type:
                out.append(row)
        elif cats:
            if hit_cat:
                out.append(row)
        elif hit_type:
            out.append(row)
    return out


def search_catalog_items(
    rows: list[dict[str, Any]],
    q: str | None,
) -> list[dict[str, Any]]:
    needle = (q or "").strip()
    if not needle:
        return list(rows)
    from app.services.tarkov.search import hit_rank_prepared, prepare_query

    prepared = prepare_query(needle)
    out: list[dict[str, Any]] = []
    for row in rows:
        rank = hit_rank_prepared(
            *prepared,
            str(row.get("name") or ""),
            str(row.get("short_name") or ""),
            str(row.get("normalized_name") or ""),
            readable_normalized_name(row.get("normalized_name")),
            str(row.get("id") or ""),
        )
        if rank is not None:
            out.append(row)
    return out


def paginate_catalog_items(
    rows: list[dict[str, Any]],
    *,
    page: int = 1,
    page_size: int = CATALOG_PAGE_SIZE_DEFAULT,
    max_size: int = CATALOG_PAGE_SIZE_MAX,
) -> dict[str, Any]:
    try:
        size = int(page_size)
    except (TypeError, ValueError):
        size = CATALOG_PAGE_SIZE_DEFAULT
    size = max(1, min(size, max_size))
    try:
        page_n = int(page)
    except (TypeError, ValueError):
        page_n = 1
    total = len(rows)
    last = max(1, (total + size - 1) // size) if total else 1
    page_n = max(1, min(page_n, last))
    start = (page_n - 1) * size
    return {
        "items": rows[start : start + size],
        "item_count": total,
        "page": page_n,
        "page_size": size,
    }


def load_parsed_catalog(
    db: Session,
) -> tuple[str, list[dict[str, Any]], str | None, str | None]:
    """解析整包目录；表头键未变则直接复用进程缓存，翻页不读 raw_json。"""
    items_svc.ensure_items(db)
    _source, synced, _note = items_svc.items_raw_header(db)
    hit = _parsed_cache.get(parsed_cache_key(db, synced, resource="items"))
    if hit is not None:
        return hit

    source, payload, synced_at, note = _load_payload(db)
    parsed = (source, parse_catalog_items(source, payload), synced_at, note)
    _parsed_cache.put(parsed_cache_key(db, synced_at, resource="items"), parsed)
    return parsed


def peek_catalog_items(db: Session) -> list[dict[str, Any]]:
    """搜索用：有 raw 则解析，不回源、不把 GraphQL split 升级成 json；split 结果不进进程缓存。"""
    source, synced, _note = items_svc.items_raw_header(db)
    if source is None:
        return []
    hit = _parsed_cache.get(parsed_cache_key(db, synced, resource="items"))
    if hit is not None:
        return list(hit[1])
    source, payload, synced_at, note = _read_payload(db)
    rows = parse_catalog_items(source, payload)
    if payload_has_full_items(source, payload):
        _parsed_cache.put(parsed_cache_key(db, synced_at, resource="items"), (source, rows, synced_at, note))
    return list(rows)


class ItemsIndex(Mapping[str, dict[str, Any]]):
    """items raw 按 id 的只读索引，连同表头与详情要用的 locale / 分类表。

    每条只存紧凑 JSON 文本、取用时才解码：整份 dump 常驻成 Python 对象要大好几倍。
    """

    def __init__(
        self,
        source: str,
        payload: dict[str, Any],
        synced_at: str | None,
        note: str | None,
    ) -> None:
        self.source = source
        self.synced_at = synced_at
        self.note = note
        self.full = payload_has_full_items(source, payload)
        self.locale = items_svc._locale_map(payload)
        self.catalogs = _detail_catalogs(payload)
        self._raw = {
            ident: json.dumps(raw, separators=(",", ":")) for ident, raw in iter_raw_items(source, payload) if ident
        }

    def __getitem__(self, item_id: str) -> dict[str, Any]:
        return json.loads(self._raw[item_id])

    def __contains__(self, item_id: object) -> bool:
        return item_id in self._raw

    def __iter__(self) -> Iterator[str]:
        return iter(self._raw)

    def __len__(self) -> int:
        return len(self._raw)


def _items_index(db: Session) -> ItemsIndex | None:
    source, synced, _note = items_svc.items_raw_header(db)
    if source is None:
        return None
    hit = _items_index_cache.get(parsed_cache_key(db, synced, resource="items"))
    if hit is not None:
        return hit
    source, payload, synced_at, note = _read_payload(db)
    index = ItemsIndex(source, payload, synced_at, note)
    _items_index_cache.put(parsed_cache_key(db, synced_at, resource="items"), index)
    return index


def load_items_index(db: Session) -> ItemsIndex:
    """详情 / 按 id 查物品用；表头键未变则直接复用，不读 raw_json。"""
    items_svc.ensure_items(db)
    index = _items_index(db)
    if index is None:
        raise TarkovItemsError("无物品 raw")
    return index


def peek_items_index(db: Session) -> ItemsIndex | None:
    """同 load_items_index，但不回源、不重算派生表；库里没有 items raw 时为 None。"""
    return _items_index(db)


def item_detail_cache_parts(db: Session) -> tuple[str, ...]:
    """物品详情依赖物品、地图、任务和藏身处，地图与任务译文可独立同步。"""
    from app.services.tarkov import upstream as upstream_svc
    from app.services.tarkov.guides import guides_cache_token

    items_svc.ensure_items(db)
    _source, items_synced, _note = items_svc.items_raw_header(db)
    _maps_source, maps_synced, _note = upstream_svc.raw_row_header(upstream_svc.load_raw_row(db, "maps"))
    _tasks_source, tasks_synced, _note = upstream_svc.raw_row_header(upstream_svc.load_raw_row(db, "tasks"))
    return (
        items_synced or "",
        maps_synced or "",
        upstream_svc.locale_synced(db, "maps"),
        tasks_synced or "",
        upstream_svc.locale_synced(db, "tasks"),
        guides_cache_token(db),
    )


def _item_detail(
    item_id: str,
    items_by_id: Mapping[str, dict[str, Any]],
    catalogs: tuple[dict[str, Any], dict[str, Any]],
    locale: dict[str, Any],
) -> dict[str, Any] | None:
    item_id = (item_id or "").strip()
    if not item_id:
        return None
    raw = items_by_id.get(item_id)
    if not isinstance(raw, dict):
        return None
    props = raw.get("properties") if isinstance(raw.get("properties"), dict) else {}
    name, short_name, description = _localized_name(item_id, raw, locale)
    item_out = {k: v for k, v in raw.items() if k != "properties"}
    if "wikiLink" in item_out:
        item_out["wikiLink"] = safe_http_url(item_out.get("wikiLink"))
    if "wiki_link" in item_out:
        item_out["wiki_link"] = safe_http_url(item_out.get("wiki_link"))
    item_out["name"] = name
    item_out["shortName"] = short_name
    if description:
        item_out["description"] = description
    elif "description" in item_out and str(item_out["description"]).endswith(" Description"):
        item_out.pop("description", None)
    detail = {
        "id": item_id,
        "name": name,
        "short_name": short_name,
        "description": description,
        "item": item_out,
        "properties": dict(props) if isinstance(props, dict) else {},
    }
    return _hydrate_detail_refs(detail, items_by_id, catalogs, locale)


def extract_item_detail(
    source: str,
    payload: dict[str, Any],
    item_id: str,
) -> dict[str, Any] | None:
    return _item_detail(
        item_id,
        _raw_items_by_id(source, payload),
        _detail_catalogs(payload),
        items_svc._locale_map(payload),
    )


def _load_payload(db: Session) -> tuple[str, dict[str, Any], str | None, str | None]:
    items_svc.ensure_items(db)
    return _read_payload(db)


def _read_payload(db: Session) -> tuple[str, dict[str, Any], str | None, str | None]:
    from app.services.tarkov import upstream as upstream_svc

    source, payload, synced, note = upstream_svc.load_main_payload(
        db,
        "items",
        error_cls=TarkovItemsError,
        missing="无物品 raw",
        invalid="物品 raw_json 无效",
    )
    return source, payload, synced, note


def ensure_full_item_catalog(db: Session) -> None:
    """目录需要整包 items dump；直接复用 items_svc.ensure_items。"""
    items_svc.ensure_items(db)


def list_catalog(
    db: Session,
    *,
    category_ids: list[str] | None = None,
    types: list[str] | None = None,
    q: str | None = None,
    page: int = 1,
    page_size: int = CATALOG_PAGE_SIZE_DEFAULT,
    all_rows: bool = False,
) -> dict[str, Any]:
    cats = [c.strip() for c in (category_ids or []) if c and c.strip()]
    type_filters = [t.strip() for t in (types or []) if t and t.strip()]
    if not cats and not type_filters:
        raise TarkovItemsError("请指定 category_ids 或 types")

    source, all_items, synced_at, note = load_parsed_catalog(db)
    rows = search_catalog_items(
        filter_catalog_items(
            all_items,
            category_ids=cats,
            types=type_filters,
        ),
        q,
    )
    # layout=all：前端本地排序要整份，一次给完，别让它并发拉几十页。
    paged = (
        {"items": rows, "item_count": len(rows), "page": 1, "page_size": len(rows)}
        if all_rows
        else paginate_catalog_items(rows, page=page, page_size=page_size)
    )
    return {
        "items": paged["items"],
        "item_count": paged["item_count"],
        "page": paged["page"],
        "page_size": paged["page_size"],
        "source": source,
        "synced_at": synced_at,
        "note": note,
    }


def _detail_is_key(detail: dict[str, Any]) -> bool:
    item = detail.get("item") if isinstance(detail.get("item"), dict) else {}
    types = [str(t) for t in (item.get("types") or []) if t]
    return _is_handbook_key(_id_list(item.get("handbookCategories")), types)


def project_item_row(
    item_id: str,
    raw: dict[str, Any],
    locale: dict[str, Any],
) -> dict[str, Any] | None:
    """公开的窄只读投影接口：把单条 items raw 投影为目录行。"""
    return _row_from_raw(item_id, raw, locale)


def lookup_peek_item_rows(db: Session, item_ids: set[str]) -> dict[str, dict[str, Any]] | None:
    """只读查已有物品索引并投影指定 id（不回源、不升级派生表）。

    返回语义：空集/无 raw 为 {}；索引或投影异常为 None，供调用方决定是否跳过缓存。
    """
    if not item_ids:
        return {}
    try:
        index = peek_items_index(db)
    except Exception:  # noqa: BLE001
        return None
    if index is None:
        return {}
    found: dict[str, dict[str, Any]] = {}
    try:
        for ident in item_ids:
            raw = index.get(ident)
            if raw is None:
                continue
            hit = project_item_row(ident, raw, index.locale)
            if hit:
                found[ident] = hit
    except Exception:  # noqa: BLE001
        logger.warning("item peek lookup unavailable", exc_info=True)
        return None
    return found


def lookup_item_rows(db: Session, item_ids: set[str]) -> dict[str, dict[str, Any]]:
    """一批物品 id → 目录行（名字 / 图标 / types / price），供藏身处 / 商人 / BOSS 配装共用。

    无 raw 或查库失败时返回空 dict：调用方展示层降级，不挡整页。
    """
    if not item_ids:
        return {}
    try:
        index = load_items_index(db)
        if not index.full:
            return {}
        out: dict[str, dict[str, Any]] = {}
        for ident in item_ids:
            raw = index.get(ident)
            if raw is None:
                continue
            row = project_item_row(ident, raw, index.locale)
            if row:
                out[ident] = row
        return out
    except Exception:  # noqa: BLE001
        logger.warning("items lookup unavailable", exc_info=True)
        return {}


def attach_item_key_locks(db: Session, detail: dict[str, Any]) -> None:
    """钥匙详情反查 dump 门锁；地图 raw 缺失时保持空列表，不挡物品页。"""
    detail["locks"] = []
    if not _detail_is_key(detail):
        return
    try:
        from app.services.tarkov.maps import key_lock_maps

        detail["locks"] = key_lock_maps(db, str(detail.get("id") or ""))
    except Exception:  # noqa: BLE001
        logger.warning("item key locks unavailable", exc_info=True)


def get_item_detail(db: Session, item_id: str) -> dict[str, Any]:
    item_id = (item_id or "").strip()
    if not item_id:
        raise TarkovItemsError("物品 id 无效")

    index = load_items_index(db)
    detail = _item_detail(item_id, index, index.catalogs, index.locale)
    if detail is None:
        raise TarkovItemsError(f"未找到物品: {item_id}")
    detail["source"] = index.source
    attach_item_key_locks(db, detail)
    attach_item_sources(db, detail)
    return detail
