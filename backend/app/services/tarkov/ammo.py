"""逃离塔科夫弹药：parse / 派生读模型。

共享回源见 tarkov_items（一次 items dump → 弹药+枪械派生）。
"""

from __future__ import annotations

import logging
import math
import re
from dataclasses import dataclass
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.models.tarkov import TarkovAmmo
from app.services.tarkov.game_mode import json_api_prefix, raw_row_id
from app.services.tarkov.parse_cache import ModeCache

logger = logging.getLogger(__name__)

SOURCE_JSON_API = "json.tarkov.dev"

_CONTROLLED_JSON_RESOURCES = frozenset({"items", "traders", "tasks", "hideout", "maps"})
_CONTROLLED_MODE_PREFIXES: dict[str, str] = {
    "pvp": "regular",
    "regular": "regular",
    "pve": "pve",
}


def source_url_for_mode(
    source: str | None,
    *,
    game_mode: str | None = None,
    resource: str = "items",
) -> str | None:
    """受控来源地址映射：仅允许已知来源/模式/资源，未知来源绝不拼接链接。"""
    src = (source or "").strip()
    res = (resource or "").strip().lower()
    if src != SOURCE_JSON_API or res not in _CONTROLLED_JSON_RESOURCES:
        return None
    if game_mode is None:
        prefix = json_api_prefix()
    else:
        prefix = _CONTROLLED_MODE_PREFIXES.get(str(game_mode).strip().lower(), "")
    if prefix not in {"regular", "pve"}:
        return None
    return f"https://{SOURCE_JSON_API}/{prefix}/{res}"


_unknown_fields_cache: ModeCache[dict[str, list[str]]] = ModeCache()

DOWNLOAD_TIMEOUT = 120

_CALIBER_PREFIX_RE = re.compile(r"^Caliber", re.IGNORECASE)

# BSG 内部 caliber id → 展示名（仅收录可核对的解码，禁止启发式臆造）
# 来源：与 ammo/gun 共用同一张表，保证口径字符串一致。
_BSG_CALIBER_LABELS: dict[str, str] = {
    "Caliber1143x23ACP": ".45 ACP",
    "Caliber9x18PM": "9x18mm",
    "Caliber9x18PMM": "9x18mm PMM",
    "Caliber9x19PARA": "9x19mm",
    "Caliber9x21": "9x21mm",
    "Caliber9x33R": ".357 Magnum",
    "Caliber762x25TT": "7.62x25mm",
    "Caliber46x30": "4.6x30mm",
    "Caliber57x28": "5.7x28mm",
    "Caliber545x39": "5.45x39mm",
    "Caliber556x45NATO": "5.56x45mm",
    "Caliber58x42": "5.8x42mm",
    "Caliber68x51": "6.8x51mm",
    "Caliber762x35": ".300 Blackout",
    "Caliber762x39": "7.62x39mm",
    "Caliber762x51": "7.62x51mm",
    "Caliber762x54R": "7.62x54mm R",
    "Caliber784x49": ".308 Marlin Express",
    "Caliber9x39": "9x39mm",
    "Caliber93x64": "9.3x64mm",
    "Caliber366TKM": ".366 TKM",
    "Caliber127x33": ".50 AE",
    "Caliber127x55": "12.7x55mm",
    "Caliber127x99": ".50 BMG",
    "Caliber86x70": ".338 Lapua",
    "Caliber12g": "12/70",
    "Caliber20g": "20/70",
    "Caliber20x1mm": "20x1mm",
    "Caliber23x75": "23x75mm",
    "Caliber26x75": "26x75mm",
    "Caliber40x46": "40x46mm",
    "Caliber40mmRU": "40mm RU",
    "Caliber127x108": "12.7x108mm",
    "Caliber30x29": "30x29mm",
    "Caliber725": "72.5mm",
}


def normalize_caliber(raw: str | None) -> str:
    """口径规范化：只做白名单解码；未收录则去掉 Caliber 前缀原样保留，缺失为空。

    禁止用正则「猜」小数点位置（例如 127x55 会被错解成 1.27x55）。
    """
    text = (raw or "").strip()
    if not text:
        return ""
    mapped = _BSG_CALIBER_LABELS.get(text)
    if not mapped and not text.startswith("Caliber"):
        mapped = _BSG_CALIBER_LABELS.get(f"Caliber{text}")
    if mapped:
        return mapped
    # 上游已是展示名（GraphQL ammo 等）
    if text in _BSG_CALIBER_LABELS.values():
        return text
    aliases = {
        "5.56x45mm NATO": "5.56x45mm",
    }
    if text in aliases:
        return aliases[text]
    # 未收录的 BSG id：仅剥前缀，不补 mm、不插小数点
    if _CALIBER_PREFIX_RE.match(text):
        return _CALIBER_PREFIX_RE.sub("", text)
    return text


class TarkovAmmoError(Exception):
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


@dataclass(frozen=True)
class AmmoUpstreamBundle:
    """一次成功回源的原始包（落库前）。"""

    source: str
    payload: dict[str, Any]
    note: str


def _parse_int_opt(value: Any) -> tuple[int, bool]:
    """解析整数并保留已知/未知状态；拒绝 bool、空串、NaN/Inf 与非法字符串。"""
    if value is None or isinstance(value, bool):
        return 0, False
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return 0, False
        try:
            num = float(text)
        except ValueError:
            return 0, False
        if not math.isfinite(num):
            return 0, False
        if not num.is_integer():
            return 0, False
        return int(num), True
    if isinstance(value, int):
        return value, True
    if isinstance(value, float):
        if not math.isfinite(value):
            return 0, False
        if not value.is_integer():
            return 0, False
        return int(value), True
    return 0, False


def _parse_float_opt(value: Any) -> tuple[float, bool]:
    """解析有限浮点数并保留已知/未知状态；保留真实 0 与合法负数。"""
    if value is None or isinstance(value, bool):
        return 0.0, False
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return 0.0, False
        try:
            num = float(text)
        except ValueError:
            return 0.0, False
        if not math.isfinite(num):
            return 0.0, False
        return num, True
    if isinstance(value, (int, float)):
        num = float(value)
        if not math.isfinite(num):
            return 0.0, False
        return num, True
    return 0.0, False


def _as_int(value: Any) -> int:
    """上游缺失时保持 0（列非空）；不把其它哨兵值写进去。"""
    parsed, _ok = _parse_int_opt(value)
    return parsed


def _as_float(value: Any) -> float:
    parsed, _ok = _parse_float_opt(value)
    return parsed


def _as_bool(value: Any) -> bool:
    if value is True or value == 1:
        return True
    if isinstance(value, str) and value.strip().lower() in {"1", "true", "yes"}:
        return True
    return False


def _clean_item_names(
    item_id: str,
    *,
    name: str,
    short_name: str,
) -> tuple[str, str]:
    """去掉 json locale 占位；无名时用 id（真实主键，非臆造文案）。"""
    name = (name or "").strip()
    short_name = (short_name or "").strip()
    if name.endswith(" Name") and item_id in name:
        name = short_name
    if short_name.endswith(" ShortName") and item_id in short_name:
        short_name = ""
    if not name:
        name = short_name or item_id
    return name[:128], short_name[:64]


def _ammo_row(
    *,
    item_id: str,
    name: str,
    short_name: str,
    caliber_raw: Any,
    ammo_type_raw: Any,
    damage: Any,
    projectile_count: Any = 1,
    penetration: Any,
    armor_damage: Any,
    icon_link: Any = "",
    initial_speed: Any = 0,
    accuracy_modifier: Any = 0,
    recoil_modifier: Any = 0,
    light_bleed_modifier: Any = 0,
    heavy_bleed_modifier: Any = 0,
    tracer: Any = False,
    tracer_color: Any = "",
    fragmentation_chance: Any = 0,
    ricochet_chance: Any = 0,
) -> dict[str, Any]:
    name, short_name = _clean_item_names(item_id, name=name, short_name=short_name)
    caliber_src = None if caliber_raw is None else str(caliber_raw or "")
    ammo_type = str(ammo_type_raw or "").strip()[:32]
    icon = str(icon_link or "").strip()[:512]
    color = str(tracer_color or "").strip()[:32]
    unknown_fields: list[str] = []

    damage_v, damage_ok = _parse_int_opt(damage)
    if not damage_ok:
        unknown_fields.append("damage")
    proj_v, proj_ok = _parse_int_opt(projectile_count)
    if not proj_ok or proj_v < 1:
        unknown_fields.append("projectile_count")
        proj_v = 1
    pen_v, pen_ok = _parse_int_opt(penetration)
    if not pen_ok:
        unknown_fields.append("penetration")
    armor_dmg_v, armor_dmg_ok = _parse_int_opt(armor_damage)
    if not armor_dmg_ok:
        unknown_fields.append("armor_damage")
    speed_v, speed_ok = _parse_float_opt(initial_speed)
    if not speed_ok:
        unknown_fields.append("initial_speed")
    acc_v, acc_ok = _parse_float_opt(accuracy_modifier)
    if not acc_ok:
        unknown_fields.append("accuracy_modifier")
    rec_v, rec_ok = _parse_float_opt(recoil_modifier)
    if not rec_ok:
        unknown_fields.append("recoil_modifier")
    lbleed_v, lbleed_ok = _parse_float_opt(light_bleed_modifier)
    if not lbleed_ok:
        unknown_fields.append("light_bleed_modifier")
    hbleed_v, hbleed_ok = _parse_float_opt(heavy_bleed_modifier)
    if not hbleed_ok:
        unknown_fields.append("heavy_bleed_modifier")
    frag_v, frag_ok = _parse_float_opt(fragmentation_chance)
    if not frag_ok:
        unknown_fields.append("fragmentation_chance")
    rico_v, rico_ok = _parse_float_opt(ricochet_chance)
    if not rico_ok:
        unknown_fields.append("ricochet_chance")

    return {
        "item_id": item_id[:64],
        "name": name,
        "short_name": short_name,
        "caliber": normalize_caliber(caliber_src)[:64],
        "ammo_type": ammo_type,
        "damage": damage_v,
        "projectile_count": proj_v,
        "penetration": pen_v,
        "armor_damage": armor_dmg_v,
        "initial_speed": speed_v,
        "accuracy_modifier": acc_v,
        "recoil_modifier": rec_v,
        "light_bleed_modifier": lbleed_v,
        "heavy_bleed_modifier": hbleed_v,
        "tracer": _as_bool(tracer),
        "tracer_color": color,
        "fragmentation_chance": frag_v,
        "ricochet_chance": rico_v,
        "icon_link": icon,
        "unknown_fields": unknown_fields,
    }


def parse_json_api_ammo(
    payload: dict[str, Any],
    *,
    locale: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """从 json.tarkov.dev/regular/items 解析 ItemPropertiesAmmo。"""
    data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
    if not isinstance(data, dict):
        raise TarkovAmmoError("json.tarkov.dev items 响应无效")
    items_raw = data.get("items")
    if isinstance(items_raw, dict):
        items_iter = items_raw.values()
    elif isinstance(items_raw, list):
        items_iter = items_raw
    else:
        raise TarkovAmmoError("json.tarkov.dev items 缺少 items 字段")

    locale = locale or {}
    rows: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for raw in items_iter:
        if not isinstance(raw, dict):
            continue
        props = raw.get("properties") if isinstance(raw.get("properties"), dict) else {}
        if props.get("propertiesType") != "ItemPropertiesAmmo":
            continue
        item_id = str(raw.get("id") or "").strip()
        if not item_id or item_id in seen_ids:
            continue
        seen_ids.add(item_id)
        # 上游 categories 仅有 ammo/stackable-item/item，无手枪/步枪等细分；
        # 可用分类字段是 properties.ammoType。
        rows.append(
            _ammo_row(
                item_id=item_id,
                name=str(
                    locale.get(f"{item_id} Name")
                    or raw.get("name")
                    or locale.get(f"{item_id} ShortName")
                    or raw.get("shortName")
                    or ""
                ),
                short_name=str(locale.get(f"{item_id} ShortName") or raw.get("shortName") or ""),
                caliber_raw=props.get("caliber"),
                ammo_type_raw=props.get("ammoType") or raw.get("ammoType"),
                damage=props.get("damage"),
                projectile_count=props.get("projectileCount"),
                penetration=props.get("penetrationPower"),
                armor_damage=props.get("armorDamage"),
                icon_link=raw.get("baseImageLink") or raw.get("iconLink") or "",
                initial_speed=props.get("initialSpeed"),
                accuracy_modifier=props.get("accuracyModifier"),
                recoil_modifier=props.get("recoilModifier"),
                light_bleed_modifier=props.get("lightBleedModifier"),
                heavy_bleed_modifier=props.get("heavyBleedModifier"),
                tracer=props.get("tracer"),
                tracer_color=props.get("tracerColor"),
                fragmentation_chance=props.get("fragmentationChance"),
                ricochet_chance=props.get("ricochetChance"),
            )
        )
    return rows


def parse_ammo_raw(source: str, payload: dict[str, Any]) -> list[dict[str, Any]]:
    """按来源从 raw payload 解析派生行（纯函数，可单测 / 可重放）。"""
    src = (source or "").strip()
    if src == SOURCE_JSON_API:
        items_payload = payload.get("items")
        if not isinstance(items_payload, dict):
            if isinstance(payload.get("data"), dict):
                items_payload = payload
            else:
                raise TarkovAmmoError("json.tarkov.dev raw 缺少 items")
        locale = payload.get("locale")
        if locale is not None and not isinstance(locale, dict):
            locale = None
        return parse_json_api_ammo(items_payload, locale=locale)
    raise TarkovAmmoError(f"未知弹药 raw 来源: {src or '—'}")


def download_json_api_ammo(*, lang: str = "zh") -> AmmoUpstreamBundle:
    """json.tarkov.dev items dump；locale 挂在 payload 上，persist 时另写 lang=zh。"""
    from app.services.tarkov import upstream as upstream_svc

    payload = upstream_svc.download_resource_with_locale("items", lang=lang, timeout=180, error_cls=TarkovAmmoError)
    rows = parse_ammo_raw(SOURCE_JSON_API, payload)
    if not rows:
        raise TarkovAmmoError("json.tarkov.dev 未解析到弹药")
    return AmmoUpstreamBundle(
        source=SOURCE_JSON_API,
        payload=payload,
        note=f"json.tarkov.dev/{json_api_prefix()}/items",
    )


def ammo_count(db: Session) -> int:
    return int(db.scalar(select(func.count()).select_from(TarkovAmmo).where(TarkovAmmo.mode_id == raw_row_id())) or 0)


def list_ammo(db: Session) -> list[TarkovAmmo]:
    return list(
        db.scalars(
            select(TarkovAmmo)
            .where(TarkovAmmo.mode_id == raw_row_id())
            .order_by(
                TarkovAmmo.caliber.asc(),
                TarkovAmmo.penetration.asc(),
                TarkovAmmo.name.asc(),
            )
        ).all()
    )


def ammo_unknown_fields_index(source: str, payload: dict[str, Any]) -> dict[str, list[str]]:
    """从 raw 解析每颗弹药的缺失/无效数值字段；不猜历史 0。"""
    index: dict[str, list[str]] = {}
    for row in parse_ammo_raw(source, payload):
        unknown = row.get("unknown_fields") or []
        if unknown:
            index[str(row["item_id"])] = list(unknown)
    return index


def list_ammo_unknown_fields(db: Session) -> dict[str, list[str]]:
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
            error_cls=TarkovAmmoError,
            missing="无物品 raw",
            invalid="物品 raw_json 无效",
        )
        index = ammo_unknown_fields_index(raw_source, payload)
    except TarkovAmmoError as exc:
        logger.debug("ammo unknown_fields skipped: %s", exc)
        return {}
    _unknown_fields_cache.put(parsed_cache_key(db, synced_at, resource="items"), index)
    return index


def ammo_catalog_rows(db: Session) -> list[dict[str, Any]]:
    """弹药总表出参行：派生行 + items raw 里的弹药盒图标 + raw-backed unknown_fields。"""
    from app.services.tarkov import catalog as catalog_svc

    packs = catalog_svc.list_ammo_pack_index(db)
    unknown_by_id = list_ammo_unknown_fields(db)
    rows: list[dict[str, Any]] = []
    for row in list_ammo(db):
        pack = packs.get(row.item_id) or {}
        rows.append(
            {
                "id": row.item_id,
                "name": row.name,
                "short_name": row.short_name,
                "caliber": row.caliber,
                "ammo_type": row.ammo_type,
                "damage": row.damage,
                "projectile_count": max(1, int(row.projectile_count or 1)),
                "penetration": row.penetration,
                "armor_damage": row.armor_damage,
                "initial_speed": row.initial_speed,
                "accuracy_modifier": row.accuracy_modifier,
                "recoil_modifier": row.recoil_modifier,
                "light_bleed_modifier": row.light_bleed_modifier,
                "heavy_bleed_modifier": row.heavy_bleed_modifier,
                "tracer": bool(row.tracer),
                "tracer_color": row.tracer_color or "",
                "fragmentation_chance": row.fragmentation_chance,
                "ricochet_chance": row.ricochet_chance,
                "icon_link": row.icon_link,
                "pack_icon_link": str(pack.get("pack_icon_link") or ""),
                "unknown_fields": list(unknown_by_id.get(row.item_id) or []),
            }
        )
    return rows


def replace_derived_ammo_rows(
    db: Session,
    rows: list[dict[str, Any]],
    *,
    source: str,
    note: str,
    synced_at,
) -> None:
    if not rows:
        raise TarkovAmmoError("未解析到弹药数据")

    mode_id = raw_row_id()
    db.execute(delete(TarkovAmmo).where(TarkovAmmo.mode_id == mode_id))
    for row in rows:
        db.add(
            TarkovAmmo(
                mode_id=mode_id,
                item_id=row["item_id"],
                name=row["name"],
                short_name=row["short_name"],
                caliber=row["caliber"],
                ammo_type=row.get("ammo_type") or "",
                damage=row["damage"],
                projectile_count=max(1, int(row.get("projectile_count") or 1)),
                penetration=row["penetration"],
                armor_damage=row["armor_damage"],
                initial_speed=float(row.get("initial_speed") or 0),
                accuracy_modifier=float(row.get("accuracy_modifier") or 0),
                recoil_modifier=float(row.get("recoil_modifier") or 0),
                light_bleed_modifier=float(row.get("light_bleed_modifier") or 0),
                heavy_bleed_modifier=float(row.get("heavy_bleed_modifier") or 0),
                tracer=bool(row.get("tracer") or False),
                tracer_color=str(row.get("tracer_color") or "")[:32],
                fragmentation_chance=float(row.get("fragmentation_chance") or 0),
                ricochet_chance=float(row.get("ricochet_chance") or 0),
                icon_link=row.get("icon_link") or "",
                updated_at=synced_at,
            )
        )


def ammo_projectile_count_unpopulated(db: Session) -> bool:
    """已有派生行但弹丸数尚未投影（新列默认 1）。json dump 里总会有多弹丸鹿弹。"""
    if ammo_count(db) == 0:
        return False
    multi = int(
        db.scalar(
            select(func.count())
            .select_from(TarkovAmmo)
            .where(TarkovAmmo.mode_id == raw_row_id(), TarkovAmmo.projectile_count > 1)
        )
        or 0
    )
    return multi == 0


def ammo_tracer_unpopulated(db: Session) -> bool:
    """已有派生行但曳光尚未投影（新列默认 false）。json dump 里总会有曳光弹。"""
    if ammo_count(db) == 0:
        return False
    tagged = int(
        db.scalar(
            select(func.count())
            .select_from(TarkovAmmo)
            .where(TarkovAmmo.mode_id == raw_row_id(), TarkovAmmo.tracer.is_(True))
        )
        or 0
    )
    return tagged == 0


def ensure_ammo(db: Session) -> list[TarkovAmmo]:
    """确保弹药可读：委托共享 items 同步。"""
    from app.services.tarkov import items as items_svc

    try:
        items_svc.ensure_items(db)
    except items_svc.TarkovItemsError as exc:
        raise TarkovAmmoError(str(exc)) from exc
    return list_ammo(db)
