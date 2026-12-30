"""逃离塔科夫商人：json traders 元数据 + 物品 buyFromTrader 报价。"""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from typing import Any

from sqlalchemy.orm import Session

from app.core.timeutil import now_naive
from app.core.url_safety import safe_http_url
from app.models.tarkov import TarkovTradersRaw
from app.services.tarkov import sync_lock
from app.services.tarkov.ammo import SOURCE_JSON_API
from app.services.tarkov.game_mode import (
    json_api_prefix,
    parse_game_mode,
    run_for_modes,
)
from app.services.tarkov.parse_cache import ModeCache, parsed_cache_key

logger = logging.getLogger(__name__)

TRADERS_PAGE_SIZE_DEFAULT = 50
TRADERS_PAGE_SIZE_MAX = 100
DOWNLOAD_TIMEOUT = 180


# slug → 英文展示名。社区昵称只进 search_alias，不进 name / chinese。
TRADER_LABELS: dict[str, str] = {
    "prapor": "Prapor",
    "therapist": "Therapist",
    "fence": "Fence",
    "skier": "Skier",
    "peacekeeper": "Peacekeeper",
    "mechanic": "Mechanic",
    "ragman": "Ragman",
    "jaeger": "Jaeger",
    "lightkeeper": "Lightkeeper",
    "ref": "Ref",
    "btr-driver": "BTR Driver",
}

TRADER_SEARCH_ALIASES: dict[str, str] = {
    "prapor": "俄商 售货员",
    "therapist": "大妈 治疗者 小护士",
    "fence": "黑商 围栏",
    "skier": "走私客 滑雪者",
    "peacekeeper": "美商 维和者",
    "mechanic": "机械师",
    "ragman": "服装商 破布",
    "jaeger": "耶格 猎人",
    "lightkeeper": "灯塔商人 灯塔看守",
    "ref": "竞技场裁判 裁判 竞技场",
    "btr-driver": "BTR 装甲车",
}

TRADER_WIKI: dict[str, str] = {
    "prapor": "https://escapefromtarkov.fandom.com/wiki/Prapor",
    "therapist": "https://escapefromtarkov.fandom.com/wiki/Therapist",
    "fence": "https://escapefromtarkov.fandom.com/wiki/Fence",
    "skier": "https://escapefromtarkov.fandom.com/wiki/Skier",
    "peacekeeper": "https://escapefromtarkov.fandom.com/wiki/Peacekeeper",
    "mechanic": "https://escapefromtarkov.fandom.com/wiki/Mechanic",
    "ragman": "https://escapefromtarkov.fandom.com/wiki/Ragman",
    "jaeger": "https://escapefromtarkov.fandom.com/wiki/Jaeger",
    "lightkeeper": "https://escapefromtarkov.fandom.com/wiki/Lightkeeper",
    "ref": "https://escapefromtarkov.fandom.com/wiki/Ref",
    "btr-driver": "https://escapefromtarkov.fandom.com/wiki/BTR_Driver",
}

TRADER_SLUG_ORDER = list(TRADER_LABELS.keys())
REGULAR_TRADER_SLUGS: frozenset[str] = frozenset(TRADER_SLUG_ORDER)

# (rows, offers, resource_status, warnings)
_parsed_cache: ModeCache[tuple[list[dict[str, Any]], list[dict[str, Any]], str, list[str]]] = ModeCache()


class TarkovTradersError(Exception):
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


@dataclass(frozen=True)
class TradersUpstreamBundle:
    source: str
    payload: dict[str, Any]
    note: str


def _parse_int_opt(value: Any) -> tuple[int | None, bool]:
    if value is None or isinstance(value, bool):
        return None, False
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None, False
        try:
            num = float(text)
        except ValueError:
            return None, False
        if not math.isfinite(num) or not num.is_integer():
            return None, False
        return int(num), True
    if isinstance(value, int):
        return value, True
    if isinstance(value, float):
        if not math.isfinite(value) or not value.is_integer():
            return None, False
        return int(value), True
    return None, False


def _parse_finite_float_opt(value: Any) -> tuple[float | None, bool]:
    """解析有限浮点数；保留真实 0 与合法负数，拒绝 bool/对象/非有限值/非法串。"""
    if value is None or isinstance(value, bool):
        return None, False
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None, False
        try:
            num = float(text)
        except ValueError:
            return None, False
        if not math.isfinite(num):
            return None, False
        return num, True
    if isinstance(value, (int, float)):
        num = float(value)
        if not math.isfinite(num):
            return None, False
        return num, True
    return None, False


def _as_int(value: Any, default: int | None = 0) -> int | None:
    parsed, ok = _parse_int_opt(value)
    return parsed if ok else default


def build_offer_key(row: dict[str, Any]) -> str:
    """完整条件组合键，避免同商人多条报价相互覆盖或行键冲突。"""
    return "|".join(
        [
            str(row.get("trader_id") or ""),
            str(row.get("item_id") or ""),
            str(row.get("min_trader_level")) if row.get("min_trader_level_known", True) else "?",
            str(row.get("currency") or "") if row.get("currency_known", True) else "?",
            str(row.get("price")) if row.get("price_known", True) else "?",
            str(row.get("buy_limit")) if row.get("buy_limit") is not None else "",
            str(row.get("task_unlock_id") or ""),
        ]
    )


def _offer_level_known(row: dict[str, Any]) -> bool:
    if row.get("min_trader_level_known") is False:
        return False
    if "min_trader_level" in (row.get("unknown_fields") or []):
        return False
    lvl = row.get("min_trader_level")
    if lvl is None or isinstance(lvl, bool):
        return False
    parsed, ok = _parse_int_opt(lvl)
    return ok and parsed is not None


def _id_of(value: Any) -> str:
    if isinstance(value, dict):
        return str(value.get("id") or value.get("_id") or "").strip()
    if value is None:
        return ""
    return str(value).strip()


def _english_name(
    slug: str,
    raw_name: str = "",
    *,
    trader_id: str = "",
    locale: dict[str, Any] | None = None,
) -> str:
    if slug in TRADER_LABELS:
        return TRADER_LABELS[slug]
    if locale and trader_id:
        for key in (f"{trader_id} Nickname", f"{trader_id} Name"):
            val = str(locale.get(key) or "").strip()
            if val and trader_id not in val and "nickname" not in val.lower():
                return val
    name = (raw_name or "").strip()
    if (
        name
        and slug not in name.lower()
        and "nickname" not in name.lower()
        and (not trader_id or trader_id not in name)
    ):
        return name
    return slug.replace("-", " ").title()


def _traders_map(payload: dict[str, Any]) -> dict[str, dict[str, Any]]:
    blob = payload.get("traders")
    if not isinstance(blob, dict):
        blob = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    if not isinstance(blob, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for key, value in blob.items():
        if not isinstance(value, dict):
            continue
        if value.get("normalizedName") or value.get("levels") is not None:
            out[str(key)] = value
    return out


def _locale_map(payload: dict[str, Any]) -> dict[str, Any]:
    locale = payload.get("locale")
    return locale if isinstance(locale, dict) else {}


def _offers_list(payload: dict[str, Any]) -> list[dict[str, Any]]:
    offers = payload.get("offers")
    if isinstance(offers, list):
        return [row for row in offers if isinstance(row, dict)]
    return []


def trader_portrait_url(slug: str) -> str:
    slug = (slug or "").strip()
    if not slug:
        return ""
    return f"https://tarkov.dev/images/traders/{slug}-portrait.png"


def download_json_api_traders(*, lang: str = "zh") -> TradersUpstreamBundle:
    from app.services.tarkov import upstream as upstream_svc

    payload = upstream_svc.download_resource_with_locale(
        "traders",
        lang=lang,
        timeout=60,
        locale_timeout=30,
        error_cls=TarkovTradersError,
    )
    if not _traders_map(payload):
        raise TarkovTradersError("json.tarkov.dev 未解析到商人")
    return TradersUpstreamBundle(
        source=SOURCE_JSON_API,
        payload=payload,
        note=f"json.tarkov.dev/{json_api_prefix()}/traders",
    )


def extract_offers_from_items(items_source: str, items_payload: dict[str, Any]) -> list[dict[str, Any]]:
    from app.services.tarkov import catalog as catalog_svc
    from app.services.tarkov import items as items_svc

    locale = items_svc._locale_map(items_payload)
    offers: list[dict[str, Any]] = []
    for item_id, raw in catalog_svc.iter_raw_items(items_source, items_payload):
        buys = raw.get("buyFromTrader")
        if not isinstance(buys, list) or not buys:
            continue
        name, short_name, _desc = catalog_svc._localized_name(item_id, raw, locale)
        types = raw.get("types") if isinstance(raw.get("types"), list) else []
        icon = str(raw.get("baseImageLink") or raw.get("iconLink") or "")
        avg = _as_int(raw.get("avg24hPrice"), None)
        low = _as_int(raw.get("lastLowPrice"), None)
        width_v, width_ok = _parse_int_opt(raw.get("width"))
        height_v, height_ok = _parse_int_opt(raw.get("height"))
        width = width_v if width_ok and width_v is not None and width_v > 0 else 1
        height = height_v if height_ok and height_v is not None and height_v > 0 else 1
        handbook_ids = catalog_svc._id_list(raw.get("handbookCategories"))
        raw_bg = raw.get("backgroundColor")
        background_color = raw_bg.strip().lower() if isinstance(raw_bg, str) else ""
        for row in buys:
            if not isinstance(row, dict):
                continue
            trader_id = _id_of(row.get("trader"))
            if not trader_id:
                continue
            unlock = row.get("taskUnlock")
            unlock_id = _id_of(unlock)
            unlock_name = ""
            if isinstance(unlock, dict):
                unlock_name = str(unlock.get("name") or "").strip()

            unknown_fields: list[str] = []
            price_v, price_known = _parse_int_opt(row.get("price"))
            if not price_known:
                unknown_fields.append("price")
            price_rub_v, price_rub_known = _parse_int_opt(row.get("priceRUB"))
            if not price_rub_known:
                unknown_fields.append("price_rub")
            raw_currency = row.get("currency")
            currency_str = str(raw_currency).strip() if isinstance(raw_currency, str) else ""
            currency_known = bool(currency_str)
            if not currency_known:
                unknown_fields.append("currency")
            min_lvl_v, min_lvl_known = _parse_int_opt(row.get("minTraderLevel"))
            if not min_lvl_known:
                unknown_fields.append("min_trader_level")
            buy_limit_v, _buy_limit_ok = _parse_int_opt(row.get("buyLimit"))

            offer = {
                "trader_id": trader_id,
                "item_id": item_id,
                "name": name,
                "short_name": short_name,
                "icon_link": icon,
                "types": [str(t) for t in types if t is not None and str(t).strip()],
                "width": width,
                "height": height,
                "handbook_ids": handbook_ids,
                "background_color": background_color,
                "avg24h_price": avg,
                "last_low_price": low,
                "price": price_v if price_known and price_v is not None else 0,
                "price_known": price_known,
                "price_rub": price_rub_v if price_rub_known and price_rub_v is not None else 0,
                "price_rub_known": price_rub_known,
                "currency": currency_str if currency_known else "RUB",
                "currency_known": currency_known,
                "min_trader_level": min_lvl_v if min_lvl_known and min_lvl_v is not None else 1,
                "min_trader_level_known": min_lvl_known,
                "buy_limit": buy_limit_v,
                "task_unlock_id": unlock_id,
                "task_unlock_name": unlock_name,
                "unknown_fields": unknown_fields,
            }
            offer["offer_key"] = build_offer_key(offer)
            offers.append(offer)
    return offers


def project_trader(
    trader_id: str,
    raw: dict[str, Any],
    locale: dict[str, Any],
    *,
    offer_count: int = 0,
) -> dict[str, Any] | None:
    slug = str(raw.get("normalizedName") or "").strip()
    if not slug:
        return None
    english = _english_name(slug, str(raw.get("name") or ""), trader_id=trader_id, locale=locale)
    desc = str(locale.get(f"{trader_id} Description") or "").strip()
    if trader_id and desc.endswith(" Description") and trader_id in desc:
        desc = ""
    if not desc:
        raw_desc = str(raw.get("description") or "").strip()
        if raw_desc and " Description" not in raw_desc:
            desc = raw_desc
    levels = []
    trader_warnings: list[str] = []
    raw_levels = raw.get("levels")
    for row in raw_levels if isinstance(raw_levels, list) else []:
        if not isinstance(row, dict):
            continue
        lvl_v, lvl_ok = _parse_int_opt(row.get("level"))
        level_num = lvl_v if lvl_ok and lvl_v is not None else 0
        player_lvl_v, player_lvl_ok = _parse_int_opt(row.get("requiredPlayerLevel"))
        commerce_raw = row.get("requiredCommerce")
        commerce_v, commerce_ok = _parse_int_opt(commerce_raw)
        rep_raw = row.get("requiredReputation")
        rep_v, rep_ok = _parse_finite_float_opt(rep_raw)
        level_unknown: list[str] = []
        if not rep_ok:
            level_unknown.append("required_reputation")
            if rep_raw not in (None, ""):
                msg = f"商人 {slug} LL{level_num or '?'} 声望字段无效"
                trader_warnings.append(msg)
                logger.warning("tarkov trader malformed requiredReputation: trader=%s level=%s", slug, level_num)
        if not lvl_ok:
            level_unknown.append("level")
        if not player_lvl_ok and row.get("requiredPlayerLevel") not in (None, ""):
            level_unknown.append("required_player_level")
        if not commerce_ok:
            level_unknown.append("required_commerce")
            if commerce_raw not in (None, ""):
                msg = f"商人 {slug} LL{level_num or '?'} 消费额字段无效"
                trader_warnings.append(msg)
                logger.warning("tarkov trader malformed requiredCommerce: trader=%s level=%s", slug, level_num)
        levels.append(
            {
                "level": level_num,
                "required_player_level": player_lvl_v if player_lvl_ok and player_lvl_v is not None else 0,
                "required_reputation": rep_v if rep_ok and rep_v is not None else 0.0,
                "required_reputation_known": rep_ok,
                "required_commerce": commerce_v if commerce_ok and commerce_v is not None else 0,
                "required_commerce_known": commerce_ok,
                "unknown_fields": level_unknown,
            }
        )
    levels.sort(key=lambda r: r["level"])
    currency = raw.get("currency")
    if isinstance(currency, dict):
        currency_name = str(currency.get("name") or currency.get("normalizedName") or "RUB")
    else:
        currency_name = str(currency or "RUB")
    image_link = str(raw.get("imageLink") or "")
    portrait_link = (
        trader_portrait_url(slug) if slug in REGULAR_TRADER_SLUGS else (image_link or trader_portrait_url(slug))
    )
    return {
        "id": trader_id,
        "slug": slug,
        "english": english,
        "search_alias": TRADER_SEARCH_ALIASES.get(slug, ""),
        "name": english,
        "description": desc,
        "image_link": image_link,
        "portrait_link": portrait_link,
        "wiki_link": safe_http_url(
            TRADER_WIKI.get(slug)
            or (f"https://escapefromtarkov.fandom.com/wiki/{english.replace(' ', '_')}" if english else "")
        ),
        "reset_time": str(raw.get("resetTime") or ""),
        "currency": currency_name,
        "levels": levels,
        "offer_count": offer_count,
        "resource_status": "partial" if trader_warnings else "available",
        "warnings": trader_warnings,
    }


def parse_trader_rows_with_warnings(payload: dict[str, Any]) -> tuple[list[dict[str, Any]], str, list[str]]:
    if not isinstance(payload, dict):
        raise TarkovTradersError("商人数据格式无效")
    locale = _locale_map(payload)
    offers = _offers_list(payload)
    counts: dict[str, int] = {}
    for row in offers:
        tid = str(row.get("trader_id") or "")
        if tid:
            counts[tid] = counts.get(tid, 0) + 1
    rows: list[dict[str, Any]] = []
    warnings: list[str] = []
    for trader_id, raw in _traders_map(payload).items():
        slug_raw = str(raw.get("normalizedName") or "").strip()
        offer_count = counts.get(trader_id, 0)
        if slug_raw not in REGULAR_TRADER_SLUGS and offer_count == 0:
            continue
        try:
            row = project_trader(trader_id, raw, locale, offer_count=offer_count)
        except (TypeError, ValueError, KeyError) as exc:
            msg = f"商人 {trader_id} 解析失败，已跳过"
            warnings.append(msg)
            logger.warning("tarkov trader projection failed: trader=%s err=%s", trader_id, type(exc).__name__)
            continue
        if row:
            warnings.extend(row.get("warnings") or [])
            rows.append(row)
    order = {slug: i for i, slug in enumerate(TRADER_SLUG_ORDER)}
    rows.sort(key=lambda r: (order.get(r["slug"], 100), r["english"]))
    status = "partial" if warnings else "available"
    return rows, status, warnings


def parse_trader_rows(payload: dict[str, Any]) -> list[dict[str, Any]]:
    rows, _status, _warnings = parse_trader_rows_with_warnings(payload)
    return rows


def filter_offers(
    offers: list[dict[str, Any]],
    *,
    trader_id: str,
    level: int | None = None,
    q: str | None = None,
) -> list[dict[str, Any]]:
    needle = (q or "").strip().lower()
    out: list[dict[str, Any]] = []
    for row in offers:
        if str(row.get("trader_id") or "") != trader_id:
            continue
        if level is not None:
            if not _offer_level_known(row):
                continue
            if int(row["min_trader_level"]) != int(level):
                continue
        if needle:
            blob = " ".join(
                [
                    str(row.get("name") or ""),
                    str(row.get("short_name") or ""),
                    str(row.get("item_id") or ""),
                ]
            ).lower()
            if needle not in blob:
                continue
        out.append(row)
    out.sort(
        key=lambda r: (
            0 if _offer_level_known(r) else 1,
            int(r["min_trader_level"]) if _offer_level_known(r) else 0,
            str(r.get("name") or ""),
            str(r.get("offer_key") or ""),
        )
    )
    return out


def paginate_offers(
    rows: list[dict[str, Any]],
    *,
    page: int = 1,
    page_size: int = TRADERS_PAGE_SIZE_DEFAULT,
) -> dict[str, Any]:
    try:
        size = int(page_size)
    except (TypeError, ValueError):
        size = TRADERS_PAGE_SIZE_DEFAULT
    size = max(1, min(size, TRADERS_PAGE_SIZE_MAX))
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
        "offer_count": total,
        "page": page_n,
        "page_size": size,
    }


def get_traders_raw(db: Session) -> TarkovTradersRaw | None:
    from app.services.tarkov import upstream as upstream_svc

    return upstream_svc.load_raw_row(db, "traders")


def persist_traders_bundle(db: Session, bundle: TradersUpstreamBundle) -> dict[str, Any]:
    from app.services.tarkov import upstream as upstream_svc

    rows = parse_trader_rows(bundle.payload)
    if not rows:
        raise TarkovTradersError("未解析到商人数据")
    now = now_naive()
    offer_count = len(_offers_list(bundle.payload))
    store = {k: v for k, v in bundle.payload.items() if k != "locale"}
    traders = store.get("traders")
    if isinstance(traders, dict):
        store = {"data": traders}
    upstream_svc.persist_raw(
        db,
        "traders",
        store,
        source=bundle.source,
        note=bundle.note,
        commit=False,
    )
    upstream_svc.persist_locale_if_present(
        db,
        "traders",
        bundle.payload,
        source=bundle.source,
        note=bundle.note,
    )
    db.commit()
    _parsed_cache.clear()
    return {
        "trader_count": len(rows),
        "offer_count": offer_count,
        "source": bundle.source,
        "synced_at": now.isoformat() if now else None,
        "note": bundle.note,
    }


def _sync_current_mode(db: Session) -> dict[str, Any]:
    mode = parse_game_mode()
    logger.info("syncing tarkov traders from upstream (%s)", mode)
    return persist_traders_bundle(db, download_json_api_traders(lang="zh"))


def sync_from_upstream(db: Session, *, game_mode: str | None = None) -> dict[str, Any]:
    return run_for_modes(
        lambda: _sync_current_mode(db),
        game_mode=game_mode,
        error_cls=TarkovTradersError,
        label="商人",
    )


def _load_payload(db: Session) -> tuple[str, dict[str, Any], str | None, str | None]:
    from app.services.tarkov import upstream as upstream_svc

    source, payload, synced, note = upstream_svc.load_main_payload(
        db,
        "traders",
        error_cls=TarkovTradersError,
        missing="无商人 raw",
        invalid="商人 raw_json 无效",
    )
    if not _offers_list(payload):
        try:
            from app.services.tarkov import catalog as catalog_svc
            from app.services.tarkov import items as items_svc

            if items_svc.get_items_raw(db) is not None:
                items_source, items_payload, _synced, _note = catalog_svc._read_payload(db)
                if catalog_svc.payload_has_full_items(items_source, items_payload):
                    payload = dict(payload)
                    offers = extract_offers_from_items(items_source, items_payload)
                    if any(row.get("task_unlock_id") and not row.get("task_unlock_name") for row in offers):
                        _enrich_offer_task_unlock_names(db, offers)
                    payload["offers"] = offers
        except Exception:  # noqa: BLE001
            logger.warning("traders offers from items unavailable", exc_info=True)
    return source, payload, synced, note


def _enrich_offer_task_unlock_names(db: Session, offers: list[dict[str, Any]]) -> None:
    """只读查已缓存 tasks raw，补齐任务解锁显示名；缺表/未同步时静默跳过。"""
    try:
        from app.services.tarkov import item_sources as item_sources_svc
        from app.services.tarkov import tasks as tasks_svc

        if tasks_svc.get_tasks_raw(db) is None:
            return
        task_rows, task_locale, tasks_status = item_sources_svc._load_task_rows_with_status(db)
        if tasks_status != "available" or not task_rows:
            return
        labels = item_sources_svc._task_name_map(task_rows, task_locale)
        if not labels:
            return
        for row in offers:
            unlock_id = str(row.get("task_unlock_id") or "").strip()
            if unlock_id and not row.get("task_unlock_name"):
                name = labels.get(unlock_id, "")
                if name:
                    row["task_unlock_name"] = name
    except Exception:  # noqa: BLE001
        logger.debug("trader offer task unlock names skipped", exc_info=True)


def ensure_traders(db: Session) -> None:
    sync_lock.fill_once(
        db,
        lambda: get_traders_raw(db) is None,
        lambda: sync_from_upstream(db, game_mode=parse_game_mode()),
    )


def _parse_key(db: Session, traders_synced: str | None) -> str:
    """报价可能取自 items dump，译文来自 traders/items locale：任一变化都要换键。"""
    from app.services.tarkov import items as items_svc
    from app.services.tarkov import upstream as upstream_svc

    _source, items_synced, _note = items_svc.items_raw_header(db)
    items_locale = upstream_svc.locale_synced(db, "items")
    tasks_part = ""
    try:
        from app.services.tarkov import tasks as tasks_svc

        tasks_row = tasks_svc.get_tasks_raw(db)
        tasks_synced = tasks_row.synced_at.isoformat() if tasks_row and tasks_row.synced_at else ""
        tasks_locale = upstream_svc.locale_synced(db, "tasks")
        tasks_part = f"{tasks_synced}|{tasks_locale}"
    except Exception:  # noqa: BLE001
        tasks_part = ""
    return parsed_cache_key(
        db,
        f"{traders_synced or ''}|{items_synced or ''}|{items_locale}|{tasks_part}",
        resource="traders",
    )


def traders_cache_token(db: Session) -> str:
    """商人目录 ETag 令牌：traders/items raw 与对应 locale 任一变化即失效。"""
    from app.services.tarkov import upstream as upstream_svc

    _source, traders_synced, _note = upstream_svc.raw_row_header(get_traders_raw(db))
    return _parse_key(db, traders_synced)


def _load_parsed_traders_full(
    db: Session,
    *,
    ensure: bool = True,
) -> tuple[str, list[dict[str, Any]], list[dict[str, Any]], str | None, str | None, str, list[str]]:
    """表头键未变则直接用进程缓存，不再读商人 / items raw。"""
    from app.services.tarkov import upstream as upstream_svc

    if ensure:
        ensure_traders(db)
    row = get_traders_raw(db)
    if row is not None:
        source, synced, note = upstream_svc.raw_row_header(row)
        hit = _parsed_cache.get(_parse_key(db, synced))
        if hit is not None:
            return source or "", hit[0], hit[1], synced, note, hit[2], hit[3]
    source, payload, synced_at, note = _load_payload(db)
    rows, status, warnings = parse_trader_rows_with_warnings(payload)
    offers = _offers_list(payload)
    _parsed_cache.put(_parse_key(db, synced_at), (rows, offers, status, warnings))
    return source, rows, offers, synced_at, note, status, warnings


def load_parsed_traders(
    db: Session,
    *,
    ensure: bool = True,
) -> tuple[str, list[dict[str, Any]], list[dict[str, Any]], str | None, str | None]:
    source, rows, offers, synced_at, note, _status, _warnings = _load_parsed_traders_full(db, ensure=ensure)
    return source, rows, offers, synced_at, note


def list_traders(db: Session, *, ensure: bool = True) -> dict[str, Any]:
    source, rows, _offers, synced_at, note, status, warnings = _load_parsed_traders_full(db, ensure=ensure)
    return {
        "items": rows,
        "trader_count": len(rows),
        "source": source,
        "synced_at": synced_at,
        "note": note,
        "resource_status": status,
        "warnings": list(warnings),
    }


def get_trader_detail(
    db: Session,
    slug: str,
    *,
    level: int | None = None,
    q: str | None = None,
    page: int = 1,
    page_size: int = TRADERS_PAGE_SIZE_DEFAULT,
    all_rows: bool = False,
) -> dict[str, Any]:
    slug = (slug or "").strip().lower()
    if not slug:
        raise TarkovTradersError("商人 slug 无效")
    source, rows, offers, synced_at, note, _status, _warnings = _load_parsed_traders_full(db)
    trader = next((r for r in rows if r.get("slug") == slug), None)
    if trader is None:
        raise TarkovTradersError(f"未找到商人: {slug}")
    filtered = filter_offers(
        offers,
        trader_id=str(trader.get("id") or ""),
        level=level,
        q=q,
    )
    paged = (
        {"items": filtered, "offer_count": len(filtered), "page": 1, "page_size": len(filtered)}
        if all_rows
        else paginate_offers(filtered, page=page, page_size=page_size)
    )
    detail_trader = dict(trader)
    try:
        from app.services.tarkov import trader_restock as trader_restock_svc

        live_reset = trader_restock_svc.get_cached_reset_time(parse_game_mode(), slug)
        if live_reset:
            raw_dt = trader_restock_svc._parse_iso_dt(detail_trader.get("reset_time"))
            live_dt = trader_restock_svc._parse_iso_dt(live_reset)
            if live_dt is not None and (raw_dt is None or live_dt >= raw_dt):
                detail_trader["reset_time"] = live_reset
    except Exception:  # noqa: BLE001
        logger.debug("trader restock cache lookup skipped", exc_info=True)
    return {
        **detail_trader,
        "items": paged["items"],
        "offer_count": paged["offer_count"],
        "page": paged["page"],
        "page_size": paged["page_size"],
        "source": source,
        "synced_at": synced_at,
        "note": note,
    }
