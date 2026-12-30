"""逃离塔科夫物品：一次回源 → items raw → 同时派生弹药/枪械。

流程：
  上游 ──(回源一次)──► tarkov_items_raws ──(parse)──► tarkov_ammo + tarkov_guns
失败不覆盖已有成功 raw；任一派生表为空时可先从 raw 重算再回源。
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.timeutil import now_naive
from app.models.tarkov import TarkovAmmo
from app.services.tarkov import ammo as ammo_svc
from app.services.tarkov import guns as gun_svc
from app.services.tarkov import sync_lock
from app.services.tarkov import upstream as upstream_svc
from app.services.tarkov.ammo import SOURCE_JSON_API
from app.services.tarkov.game_mode import parse_game_mode, raw_row_id, run_for_modes

logger = logging.getLogger(__name__)

# mode → 已核对过派生表的 items raw synced_at；同一份 raw 不再每个请求数一遍弹药 / 枪械表。
_verified_raw: dict[str, str] = {}


class TarkovItemsError(Exception):
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


@dataclass(frozen=True)
class ItemsUpstreamBundle:
    source: str
    payload: dict[str, Any]
    note: str


def get_items_raw(db: Session):
    return upstream_svc.load_raw_row(db, "items")


def items_raw_header(db: Session) -> tuple[str | None, str | None, str | None]:
    return upstream_svc.raw_row_header(get_items_raw(db))


def _items_parse_payload(source: str, payload: dict[str, Any]) -> dict[str, Any]:
    """dump 文件或域信封 → parse 用的 {items, locale}。"""
    if isinstance(payload.get("items"), dict):
        return payload
    src = (source or "").strip()
    if src == SOURCE_JSON_API or isinstance(payload.get("data"), dict):
        locale = payload.get("locale") if isinstance(payload.get("locale"), dict) else {}
        return {"items": payload, "locale": locale}
    return payload


def _items_store_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """主文件只落 dump，locale 另写 lang=zh。"""
    nested = payload.get("items")
    if isinstance(nested, dict):
        return nested
    return {k: v for k, v in payload.items() if k != "locale"}


def parse_items_payload(source: str, payload: dict[str, Any]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """从共享 raw 解析弹药行与枪械行。"""
    payload = _items_parse_payload(source, payload)
    src = (source or "").strip()
    if src == SOURCE_JSON_API or isinstance(payload.get("items"), dict):
        try:
            ammo_rows = ammo_svc.parse_ammo_raw(SOURCE_JSON_API, payload)
            gun_rows = gun_svc.parse_gun_raw(SOURCE_JSON_API, payload)
        except (ammo_svc.TarkovAmmoError, gun_svc.TarkovGunError) as exc:
            raise TarkovItemsError(str(exc)) from exc
        return ammo_rows, gun_rows

    raise TarkovItemsError(f"未知物品 raw 来源: {src or '—'}")


def download_json_api_items(*, lang: str = "zh") -> ItemsUpstreamBundle:
    """json.tarkov.dev items dump + locale，弹药与枪械共用。"""
    from app.services.tarkov.game_mode import json_api_prefix

    try:
        bundle = ammo_svc.download_json_api_ammo(lang=lang)
    except ammo_svc.TarkovAmmoError as exc:
        raise TarkovItemsError(str(exc)) from exc
    return ItemsUpstreamBundle(
        source=SOURCE_JSON_API,
        payload=bundle.payload,
        note=f"json.tarkov.dev/{json_api_prefix()}/items",
    )


def project_items(source: str, payload: dict[str, Any]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """发布和旧 raw 重建共用判据，任一派生为空均不切换。"""
    ammo_rows, gun_rows = parse_items_payload(source, payload)
    if not ammo_rows:
        raise TarkovItemsError("未解析到弹药数据")
    if not gun_rows:
        raise TarkovItemsError("未解析到枪械数据")

    return ammo_rows, gun_rows


def replace_derived_items(
    db: Session, ammo_rows: list[dict[str, Any]], gun_rows: list[dict[str, Any]], *, source: str, note: str
) -> dict[str, Any]:
    """由调用者和对应 raw 一起提交。"""
    now = now_naive()
    ammo_svc.replace_derived_ammo_rows(
        db,
        ammo_rows,
        source=source,
        note=note,
        synced_at=now,
    )
    gun_svc.replace_derived_gun_rows(
        db,
        gun_rows,
        source=source,
        note=note,
        synced_at=now,
    )
    return {
        "ammo_count": len(ammo_rows),
        "gun_count": len(gun_rows),
        "source": source,
        "synced_at": now.isoformat() if now else None,
    }


def persist_items_bundle(db: Session, bundle: ItemsUpstreamBundle) -> dict[str, Any]:
    ammo_rows, gun_rows = project_items(bundle.source, bundle.payload)
    parse_payload = _items_parse_payload(bundle.source, bundle.payload)
    upstream_svc.persist_raw(
        db,
        "items",
        _items_store_payload(bundle.payload),
        source=bundle.source,
        note=bundle.note,
        commit=False,
    )
    upstream_svc.persist_locale_if_present(
        db,
        "items",
        parse_payload,
        source=bundle.source,
        note=bundle.note,
    )
    result = replace_derived_items(db, ammo_rows, gun_rows, source=bundle.source, note=bundle.note)
    db.commit()
    logger.info(
        "tarkov items synced: ammo=%s guns=%s via %s",
        len(ammo_rows),
        len(gun_rows),
        bundle.source,
    )
    return result


def rebuild_from_raw(db: Session) -> dict[str, Any]:
    source, payload, _synced, note = upstream_svc.load_main_payload(
        db,
        "items",
        error_cls=TarkovItemsError,
        missing="无物品 raw，无法重算",
        invalid="物品 raw_json 无效",
    )
    ammo_rows, gun_rows = project_items(source, payload)
    result = replace_derived_items(db, ammo_rows, gun_rows, source=source, note=note or f"rebuild from raw ({source})")
    db.commit()
    return result


def _sync_current_mode(db: Session) -> dict[str, Any]:
    logger.info("syncing tarkov items from upstream (%s)", parse_game_mode())
    return persist_items_bundle(db, download_json_api_items(lang="zh"))


def sync_from_upstream(db: Session, *, game_mode: str | None = None) -> dict[str, Any]:
    """回源。未指定 game_mode 时同步 PVP 与 PVE。"""
    return run_for_modes(
        lambda: _sync_current_mode(db),
        game_mode=game_mode,
        error_cls=TarkovItemsError,
        label="物品",
    )


def _raw_token(raw) -> str:
    return raw.synced_at.isoformat() if raw is not None and raw.synced_at else ""


def _derived_gaps(db: Session, raw) -> tuple[bool, bool]:
    """(弹药或枪械派生为空, 弹药 icon 全空或曳光尚未投影)。"""
    if ammo_svc.ammo_count(db) == 0 or gun_svc.gun_count(db) == 0:
        return True, False
    with_icon = int(
        db.scalar(
            select(func.count())
            .select_from(TarkovAmmo)
            .where(
                TarkovAmmo.mode_id == raw_row_id(),
                TarkovAmmo.icon_link != "",
            )
        )
        or 0
    )
    if with_icon == 0:
        return False, True
    json_raw = raw is not None and (getattr(raw, "source", "") or "").strip() == SOURCE_JSON_API
    return False, json_raw and (ammo_svc.ammo_tracer_unpopulated(db) or ammo_svc.ammo_projectile_count_unpopulated(db))


def ensure_items(db: Session) -> None:
    """当前模式 raw 缺失则回源该模式；弹药或枪械派生为空时优先 raw 重算。

    弹药已有行但 icon 全空、或曳光尚未投影（新加 tracer 列）时，有 json dump 则重算一次。
    同一份 raw 核对过就只剩一次表头查询；回源 / 重算走冷启动单飞锁。
    """
    mode = parse_game_mode()
    raw = get_items_raw(db)
    if raw is not None:
        token = _raw_token(raw)
        if _verified_raw.get(mode) == token:
            return
        if _derived_gaps(db, raw) == (False, False):
            _verified_raw[mode] = token
            return

    with sync_lock.cold_start():
        # 等锁期间别人可能已回源 / 重算：结束旧事务才看得到它提交的行（MariaDB 可重复读）。
        db.commit()
        raw = get_items_raw(db)
        if raw is None:
            sync_from_upstream(db, game_mode=mode)
            raw = get_items_raw(db)
        empty, stale = _derived_gaps(db, raw)
        if empty or stale:
            rebuilt = False
            if raw is not None:
                try:
                    rebuild_from_raw(db)
                    rebuilt = True
                except TarkovItemsError as exc:
                    logger.warning("rebuild items from raw failed, syncing: %s", exc)
            if empty and not rebuilt:
                sync_from_upstream(db, game_mode=mode)
        raw = get_items_raw(db)
        if raw is not None:
            _verified_raw[mode] = _raw_token(raw)


def _locale_map(payload: dict[str, Any]) -> dict[str, Any]:
    locale = payload.get("locale")
    if isinstance(locale, dict):
        data = locale.get("data")
        if isinstance(data, dict):
            return data
        return locale
    return {}


def items_data_layer(payload: dict[str, Any]) -> dict[str, Any]:
    """items dump 里带 itemCategories / handbookCategories 的那一层。

    兼容 {items:{data:{…}}}、{data:{…}}、{items:{…}} 与整包就是物品表这几种信封。
    """
    blob = payload.get("items")
    if not isinstance(blob, dict):
        data = payload.get("data") if isinstance(payload.get("data"), dict) else None
        return data if isinstance(data, dict) else {}
    data = blob.get("data") if isinstance(blob.get("data"), dict) else blob
    return data if isinstance(data, dict) else {}


def items_container(payload: dict[str, Any]) -> dict[str, Any]:
    """那一层里真正按 id 索引物品表的 dict（物品 id → raw）。"""
    layer = items_data_layer(payload)
    items = layer.get("items") if isinstance(layer.get("items"), dict) else layer
    return items if isinstance(items, dict) else {}


def _json_items_map(payload: dict[str, Any]) -> dict[str, Any]:
    """物品 id → raw；取不到时返回空 dict（调用方多数只关心能否继续）。"""
    return items_container(payload)
