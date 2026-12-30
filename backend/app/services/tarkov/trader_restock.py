"""塔科夫商人实时补货倒计时：轻量轮询 json.tarkov.dev/{regular|pve}/traders + 进程内缓存。

严格约束：禁止新增 api.tarkov.dev GraphQL 回源路径。
"""

from __future__ import annotations

import json
import logging
import re
import threading
from datetime import datetime, timezone
from email.utils import format_datetime
from typing import Any

from sqlalchemy.orm import Session

from app.core.biz_logging import clear_log_until_change, log_until_change
from app.services.tarkov import traders as traders_svc
from app.services.tarkov.game_mode import (
    GAME_MODES,
    game_mode_scope,
    json_resource_url,
    parse_game_mode,
)
from app.services.tarkov.http import download_response, http_last_modified_iso

logger = logging.getLogger(__name__)

SOURCE_JSON_TRADERS = "json.tarkov.dev"
SOURCE_RAW_FALLBACK = "tarkov_traders_raws"
POLL_SEC = 180  # 每 3 分钟带 If-Modified-Since 条件轮询一次
FETCH_TIMEOUT = 15
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
EXPIRED_REFRESH_COOLDOWN_SEC = 20
STALE_AFTER_SEC = 900
REGULAR_TRADER_SLUGS: tuple[str, ...] = tuple(traders_svc.TRADER_SLUG_ORDER)
REGULAR_TRADER_SET: frozenset[str] = frozenset(REGULAR_TRADER_SLUGS)
_ISO_PREFIX = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}")


class TraderRestockError(Exception):
    """商人补货时间拉取或解析失败。"""


_lock = threading.Lock()
_refresh_locks: dict[str, threading.Lock] = {mode: threading.Lock() for mode in GAME_MODES}
_cache: dict[str, list[dict[str, Any]]] = {}
_upstream_at: dict[str, str | None] = {}
_last_attempt_dt: dict[str, datetime | None] = {}
_last_attempt_at: dict[str, str | None] = {}
_last_success_dt: dict[str, datetime | None] = {}
_last_success_at: dict[str, str | None] = {}
_source_status: dict[str, str] = {}
_stop = threading.Event()
_thread: threading.Thread | None = None


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _format_iso_utc(dt: datetime) -> str:
    utc = dt.astimezone(timezone.utc)
    base = utc.strftime("%Y-%m-%dT%H:%M:%S")
    if utc.microsecond:
        frac = f"{utc.microsecond:06d}".rstrip("0")
        return f"{base}.{frac}Z"
    return f"{base}Z"


def _parse_iso_dt(raw: Any) -> datetime | None:
    text = str(raw or "").strip()
    if not _ISO_PREFIX.match(text):
        return None
    stamp = text[:-1] + "+00:00" if text.endswith(("Z", "z")) else text
    try:
        dt = datetime.fromisoformat(stamp)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _normalize_reset_time(raw: Any) -> str:
    dt = _parse_iso_dt(raw)
    return _format_iso_utc(dt) if dt is not None else ""


def _to_http_date(iso: str | None) -> str | None:
    dt = _parse_iso_dt(iso)
    if dt is None:
        return None
    return format_datetime(dt.astimezone(timezone.utc), usegmt=True)


def _default_restock_items() -> list[dict[str, Any]]:
    return [
        {
            "id": "",
            "slug": slug,
            "english": traders_svc.TRADER_LABELS.get(slug, slug),
            "portrait_link": traders_svc.trader_portrait_url(slug),
            "image_link": "",
            "reset_time": "",
        }
        for slug in REGULAR_TRADER_SLUGS
    ]


def parse_restock_items(payload: Any) -> list[dict[str, Any]]:
    """从 json.tarkov.dev traders payload 提取 11 位常规商人的补货时间（过滤非正式角色）。"""
    if not isinstance(payload, dict):
        raise TraderRestockError("商人补货数据格式无效")
    by_slug: dict[str, dict[str, Any]] = {}
    for trader_id, raw in traders_svc._traders_map(payload).items():
        slug = str(raw.get("normalizedName") or "").strip().lower()
        if slug not in REGULAR_TRADER_SET:
            continue
        by_slug[slug] = {
            "id": str(trader_id or ""),
            "slug": slug,
            "english": traders_svc.TRADER_LABELS.get(slug, slug),
            "portrait_link": traders_svc.trader_portrait_url(slug),
            "image_link": str(raw.get("imageLink") or ""),
            "reset_time": _normalize_reset_time(raw.get("resetTime")),
        }
    if not by_slug:
        raise TraderRestockError("json.tarkov.dev 未解析到常规商人")
    out: list[dict[str, Any]] = []
    for slug in REGULAR_TRADER_SLUGS:
        hit = by_slug.get(slug)
        if hit is not None:
            out.append(hit)
        else:
            out.append(
                {
                    "id": "",
                    "slug": slug,
                    "english": traders_svc.TRADER_LABELS.get(slug, slug),
                    "portrait_link": traders_svc.trader_portrait_url(slug),
                    "image_link": "",
                    "reset_time": "",
                }
            )
    return out


def _fetch_mode(
    mode: str,
    *,
    if_modified_since: str | None = None,
) -> tuple[bool, list[dict[str, Any]] | None, str | None]:
    """拉取指定模式 traders 文件；带校验头命中 304 时返回 (True, None, upstream_at)。"""
    parsed = parse_game_mode(mode)
    url = json_resource_url("traders", mode=parsed)
    headers: dict[str, str] = {"Accept": "application/json"}
    http_date = _to_http_date(if_modified_since)
    if http_date:
        headers["If-Modified-Since"] = http_date

    resp = download_response(
        url,
        headers=headers,
        timeout=FETCH_TIMEOUT,
        error_cls=TraderRestockError,
        max_bytes=MAX_RESPONSE_BYTES,
    )
    if resp.status_code == 304 and http_date:
        return True, None, if_modified_since
    if resp.status_code != 200:
        raise TraderRestockError(f"商人补货拉取失败 HTTP {resp.status_code}: {url}")
    try:
        payload = json.loads(resp.content.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise TraderRestockError("商人补货响应 JSON 无效") from exc
    items = parse_restock_items(payload)
    upstream_at = http_last_modified_iso(getattr(resp, "headers", None)) or if_modified_since
    return False, items, upstream_at


def _has_expired_trader(items: list[dict[str, Any]], now: datetime) -> bool:
    for item in items:
        dt = _parse_iso_dt(item.get("reset_time"))
        if dt is not None and dt <= now:
            return True
    return False


def _is_stale(last_success_dt: datetime | None, now: datetime) -> bool:
    if last_success_dt is None:
        return False
    return (now - last_success_dt).total_seconds() > STALE_AFTER_SEC


def _needs_refresh_locked(mode: str, now: datetime) -> bool:
    items = _cache.get(mode)
    if items is None:
        last_attempt = _last_attempt_dt.get(mode)
        if last_attempt is None:
            return True
        return (now - last_attempt).total_seconds() >= EXPIRED_REFRESH_COOLDOWN_SEC
    if not _has_expired_trader(items, now):
        return False
    last_attempt = _last_attempt_dt.get(mode)
    if last_attempt is None:
        return True
    return (now - last_attempt).total_seconds() >= EXPIRED_REFRESH_COOLDOWN_SEC


def _build_cached_response_locked(mode: str, now: datetime) -> dict[str, Any]:
    cached = _cache.get(mode)
    last_success_dt = _last_success_dt.get(mode)
    stale = _is_stale(last_success_dt, now) if cached is not None else False
    raw_status = _source_status.get(mode, "unsynced")
    if cached is not None and raw_status == "ok" and stale:
        status = "degraded"
    else:
        status = raw_status
    items = [dict(row) for row in cached] if cached is not None else _default_restock_items()
    return {
        "game_mode": mode,
        "items": items,
        "source": SOURCE_JSON_TRADERS,
        "upstream_at": _upstream_at.get(mode),
        "last_attempt_at": _last_attempt_at.get(mode),
        "last_success_at": _last_success_at.get(mode),
        "source_status": status,
        "stale": stale,
    }


def _refresh_mode_locked(mode: str, *, now: datetime | None = None) -> bool:
    parsed = parse_game_mode(mode)
    attempt_dt = now if now is not None else _utc_now()
    if attempt_dt.tzinfo is None:
        attempt_dt = attempt_dt.replace(tzinfo=timezone.utc)
    attempt_iso = _format_iso_utc(attempt_dt)
    with _lock:
        _last_attempt_dt[parsed] = attempt_dt
        _last_attempt_at[parsed] = attempt_iso
        prev_upstream = _upstream_at.get(parsed)
        has_cache = parsed in _cache
    try:
        not_modified, items, upstream_at = _fetch_mode(
            parsed,
            if_modified_since=prev_upstream if has_cache else None,
        )
    except TraderRestockError:
        with _lock:
            _source_status[parsed] = "degraded" if parsed in _cache else "error"
        log_until_change(
            logger,
            f"tarkov.trader_restock.{parsed}",
            "tarkov trader restock fetch failed (%s)",
            parsed,
            exc_info=True,
        )
        return False
    clear_log_until_change(f"tarkov.trader_restock.{parsed}")
    with _lock:
        if not not_modified and items is not None:
            _cache[parsed] = items
        if upstream_at:
            _upstream_at[parsed] = upstream_at
        _last_success_dt[parsed] = attempt_dt
        _last_success_at[parsed] = attempt_iso
        _source_status[parsed] = "ok"
    return True


def refresh_mode(mode: str, *, now: datetime | None = None) -> bool:
    """刷新指定模式商人补货缓存（单飞锁）。"""
    parsed = parse_game_mode(mode)
    with _refresh_locks[parsed]:
        return _refresh_mode_locked(parsed, now=now)


def refresh_all() -> dict[str, bool]:
    """依次刷新 PVP 与 PVE 商人补货缓存。"""
    return {mode: refresh_mode(mode) for mode in GAME_MODES}


def _fallback_from_db(db: Session, mode: str) -> list[dict[str, Any]] | None:
    try:
        with game_mode_scope(mode):
            if traders_svc.get_traders_raw(db) is None:
                return None
            catalog = traders_svc.list_traders(db, ensure=False)
    except Exception:  # noqa: BLE001
        logger.warning("tarkov trader restock db fallback failed (%s)", mode, exc_info=True)
        return None
    by_slug: dict[str, dict[str, Any]] = {}
    for row in catalog.get("items") or []:
        slug = str(row.get("slug") or "").strip().lower()
        if slug not in REGULAR_TRADER_SET:
            continue
        by_slug[slug] = {
            "id": str(row.get("id") or ""),
            "slug": slug,
            "english": traders_svc.TRADER_LABELS.get(slug, slug),
            "portrait_link": traders_svc.trader_portrait_url(slug),
            "image_link": str(row.get("image_link") or ""),
            "reset_time": _normalize_reset_time(row.get("reset_time")),
        }
    if not by_slug:
        return None
    return [
        by_slug.get(slug)
        or {
            "id": "",
            "slug": slug,
            "english": traders_svc.TRADER_LABELS.get(slug, slug),
            "portrait_link": traders_svc.trader_portrait_url(slug),
            "image_link": "",
            "reset_time": "",
        }
        for slug in REGULAR_TRADER_SLUGS
    ]


def get_restock_status(
    mode: str | None = None,
    *,
    db: Session | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """返回指定模式 11 位常规商人的实时补货时间；冷缓存或已过期（超冷却期）单飞刷新。"""
    parsed = parse_game_mode(mode)
    ref_now = now if now is not None else _utc_now()
    if ref_now.tzinfo is None:
        ref_now = ref_now.replace(tzinfo=timezone.utc)
    with _lock:
        should_refresh = _needs_refresh_locked(parsed, ref_now)
    if should_refresh:
        with _refresh_locks[parsed]:
            inner_now = now if now is not None else _utc_now()
            if inner_now.tzinfo is None:
                inner_now = inner_now.replace(tzinfo=timezone.utc)
            with _lock:
                still_needs = _needs_refresh_locked(parsed, inner_now)
            if still_needs:
                _refresh_mode_locked(parsed, now=inner_now)
    final_now = now if now is not None else _utc_now()
    if final_now.tzinfo is None:
        final_now = final_now.replace(tzinfo=timezone.utc)
    with _lock:
        if parsed in _cache:
            return _build_cached_response_locked(parsed, final_now)
        empty_resp = _build_cached_response_locked(parsed, final_now)
    if db is not None:
        fallback = _fallback_from_db(db, parsed)
        if fallback is not None:
            return {
                **empty_resp,
                "items": fallback,
                "source": SOURCE_RAW_FALLBACK,
                "source_status": "degraded",
                "stale": True,
            }
    return empty_resp


def get_cached_reset_time(mode: str | None, slug: str) -> str:
    """只读进程内缓存获取指定商人的最新 reset_time（不触发网络请求）。"""
    parsed = parse_game_mode(mode)
    target = (slug or "").strip().lower()
    if not target:
        return ""
    with _lock:
        items = _cache.get(parsed)
        if not items:
            return ""
        for item in items:
            if item.get("slug") == target:
                return str(item.get("reset_time") or "")
    return ""


def _poll_loop() -> None:
    while not _stop.is_set():
        try:
            refresh_all()
        except Exception:  # noqa: BLE001
            logger.exception("tarkov trader restock poll loop error")
        if _stop.wait(POLL_SEC):
            break


def start_poller() -> None:
    """幂等启动商人补货轻量轮询守护线程。"""
    global _thread
    with _lock:
        if _thread is not None and _thread.is_alive():
            return
        _stop.clear()
        _thread = threading.Thread(
            target=_poll_loop,
            name="tarkov-trader-restock",
            daemon=True,
        )
        _thread.start()


def stop_poller(*, timeout: float = 2.0) -> None:
    """优雅停止商人补货后台轮询线程（有界等待）。"""
    global _thread
    _stop.set()
    thread = _thread
    if thread is not None and thread.is_alive():
        thread.join(timeout=timeout)
    _thread = None


def reset_cache_for_tests() -> None:
    """测试辅助：清空进程内缓存。"""
    with _lock:
        _cache.clear()
        _upstream_at.clear()
        _last_attempt_dt.clear()
        _last_attempt_at.clear()
        _last_success_dt.clear()
        _last_success_at.clear()
        _source_status.clear()
