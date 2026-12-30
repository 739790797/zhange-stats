"""三狗社区位置：读 Tarkov Stammtisch 聚合接口，进程内缓存并推送。"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import uuid
from datetime import datetime, timezone
from typing import Any

from app.core.biz_logging import clear_log_until_change, log_until_change
from app.services.tarkov.bosses import MAP_ZH
from app.services.tarkov.game_mode import parse_game_mode
from app.services.tarkov.goon_tracker_hub import hub
from app.services.tarkov.http import TARKOV_DUMP_MAX_BYTES, download_bytes

logger = logging.getLogger(__name__)

SOURCE = "tarkov-stammtisch"
SOURCE_HOST = "https://tarkov-stammtisch.de"
BUNDLE_URL = f"{SOURCE_HOST}/api/tarkov/goons"
SOURCE_URL = f"{SOURCE_HOST}/en/tarkov/goon-tracker"
GOON_MAP_SLUGS = ("woods", "shoreline", "customs", "lighthouse")
GOON_MAP_SET = frozenset(GOON_MAP_SLUGS)
MAP_SLUG_ALIASES = {
    "bigmap": "customs",
    "wood": "woods",
    "the-woods": "woods",
    "shore": "shoreline",
    "light-house": "lighthouse",
}
ISO_PREFIX = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}")
REPORT_ID_RE = re.compile(r"^goon-[0-9a-f]{16}$")
POLL_SEC = 60
FETCH_TIMEOUT = 12
GOON_ACTIVE_TTL_SEC = 3 * 3600
GOON_FUTURE_SKEW_SEC = 5 * 60
COLD_RETRY_COOLDOWN_SEC = 20


class GoonTrackerError(Exception):
    """上游拉取或解析失败。"""


_lock = threading.Lock()
_refresh_lock = threading.Lock()
_cache: dict[str, dict[str, Any]] = {}
_fingerprints: dict[str, str] = {}
_seen_dts: dict[str, datetime | None] = {}
_last_attempt_dt: dict[str, datetime | None] = {}
_last_attempt_at: dict[str, str | None] = {}
_last_success_at: dict[str, str | None] = {}
_source_status: dict[str, str] = {}
_revisions: dict[str, int] = {"pvp": 0, "pve": 0}
_epoch: str = uuid.uuid4().hex[:12]
_stop = threading.Event()
_thread: threading.Thread | None = None


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _evaluate_freshness(seen_at: str | None, *, now: datetime | None = None) -> tuple[bool, bool]:
    """返回 (stale, future_skew)。"""
    seen_dt = _parse_iso_dt(str(seen_at or ""))
    if seen_dt is None:
        return False, False
    ref_now = now if now is not None else _utc_now()
    if ref_now.tzinfo is None:
        ref_now = ref_now.replace(tzinfo=timezone.utc)
    delta_sec = (ref_now.astimezone(timezone.utc) - seen_dt).total_seconds()
    if delta_sec < -GOON_FUTURE_SKEW_SEC:
        return False, True
    if delta_sec > GOON_ACTIVE_TTL_SEC:
        return True, False
    return False, False


def _is_future_skew(dt: datetime | None, *, now: datetime | None = None) -> bool:
    if dt is None:
        return False
    ref_now = now if now is not None else _utc_now()
    if ref_now.tzinfo is None:
        ref_now = ref_now.replace(tzinfo=timezone.utc)
    return (ref_now.astimezone(timezone.utc) - dt).total_seconds() < -GOON_FUTURE_SKEW_SEC


def _decorate_status_locked(
    status: dict[str, Any], mode: str | None = None, *, now: datetime | None = None
) -> dict[str, Any]:
    parsed = parse_game_mode(mode or status.get("game_mode"))
    stale, future_skew = _evaluate_freshness(status.get("seen_at"), now=now)
    return {
        **status,
        "game_mode": parsed,
        "last_attempt_at": _last_attempt_at.get(parsed),
        "last_success_at": _last_success_at.get(parsed),
        "source_status": _source_status.get(parsed, "unsynced"),
        "stale": stale,
        "future_skew": future_skew,
    }


def source_url(mode: str | None = None) -> str:
    _ = parse_game_mode(mode)
    return SOURCE_URL


def empty_status(mode: str | None = None) -> dict[str, Any]:
    parsed = parse_game_mode(mode)
    return {
        "game_mode": parsed,
        "map_slug": "",
        "map_name": "",
        "seen_at": None,
        "report_id": "",
        "source": SOURCE,
        "last_attempt_at": None,
        "last_success_at": None,
        "source_status": "unsynced",
        "stale": False,
        "future_skew": False,
    }


def normalize_goon_map_slug(raw: Any) -> str:
    text = str(raw or "").strip().lower().replace("_", "-").replace(" ", "-")
    if not text:
        return ""
    text = MAP_SLUG_ALIASES.get(text, text)
    return text if text in GOON_MAP_SET else ""


def status_fingerprint(status: dict[str, Any] | None) -> str:
    if not status:
        return ""
    return "|".join(
        (
            str(status.get("report_id") or ""),
            str(status.get("map_slug") or ""),
            str(status.get("seen_at") or ""),
        )
    )


def _public_report_id(seen_iso: str, slug: str, origin: str = "") -> str:
    """无用户名的公开不透明状态标识，仅由公开时间、地图与来源生成。"""
    material = "|".join(part for part in (seen_iso, slug, origin) if part)
    digest = hashlib.sha256(material.encode("utf-8")).hexdigest()[:16]
    return f"goon-{digest}"


def _internal_dedupe_key(seen_iso: str, slug: str, origin: str, username: str) -> str:
    """内部去重键（与公开标识分离，不出现在 REST/WS/日志中）。"""
    material = "|".join(part for part in (seen_iso, slug, origin, username) if part)
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def project_status(
    tracking: dict[str, Any] | None,
    mode: str | None = None,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    parsed = parse_game_mode(mode)
    base = empty_status(parsed)
    if not tracking:
        return base
    slug = normalize_goon_map_slug(_tracking_map_slug(tracking))
    seen_dt = _parse_iso_dt(_tracking_seen_at(tracking))
    if not slug or seen_dt is None:
        return base
    seen_at = _format_iso_utc(seen_dt)
    stale, future_skew = _evaluate_freshness(seen_at, now=now)
    origin = str(tracking.get("origin") or tracking.get("externalSource") or "")
    raw_id = str(tracking.get("id") or tracking.get("report_id") or "").strip()
    report_id = raw_id if REPORT_ID_RE.match(raw_id) else _public_report_id(seen_at, slug, origin)
    return {
        **base,
        "map_slug": slug,
        "map_name": MAP_ZH.get(slug, slug),
        "seen_at": seen_at,
        "report_id": report_id,
        "stale": stale,
        "future_skew": future_skew,
    }


def parse_stammtisch_bundle(payload: Any) -> dict[str, list[dict[str, Any]]]:
    if not isinstance(payload, dict):
        return {"pvp": [], "pve": []}
    return {
        "pvp": _parse_sighting_list(payload.get("pvp")),
        "pve": _parse_sighting_list(payload.get("pve")),
    }


def pick_latest_tracking(rows: list[dict[str, Any]], *, now: datetime | None = None) -> dict[str, Any] | None:
    best: dict[str, Any] | None = None
    best_key: tuple[datetime, str, str] | None = None
    ref_now = now if now is not None else _utc_now()
    for row in rows:
        slug = normalize_goon_map_slug(_tracking_map_slug(row))
        seen_dt = _parse_iso_dt(_tracking_seen_at(row))
        if not slug or seen_dt is None:
            continue
        # 隔离未来偏移超过 5 分钟的异常上报，避免污染最新缓存并锁死后续正常上报。
        if _is_future_skew(seen_dt, now=ref_now):
            continue
        seen_at = _format_iso_utc(seen_dt)
        origin = str(row.get("origin") or row.get("externalSource") or "")
        raw_id = str(row.get("id") or row.get("report_id") or "").strip()
        public_id = raw_id if REPORT_ID_RE.match(raw_id) else _public_report_id(seen_at, slug, origin)
        key = (seen_dt, public_id, slug)
        if best_key is None or key > best_key:
            best = {**row, "id": public_id}
            best_key = key
    return best


def get_cached(mode: str | None = None) -> dict[str, Any]:
    parsed = parse_game_mode(mode)
    with _lock:
        cached = _cache.get(parsed)
        raw = dict(cached) if cached else empty_status(parsed)
        return _decorate_status_locked(raw, parsed)


def get_status(mode: str | None = None) -> dict[str, Any]:
    parsed = parse_game_mode(mode)
    with _lock:
        if parsed in _cache:
            return _decorate_status_locked(dict(_cache[parsed]), parsed)
    # 单飞锁：冷缓存并发请求合并为一次上游拉取，避免惊群。
    with _refresh_lock:
        with _lock:
            if parsed in _cache:
                return _decorate_status_locked(dict(_cache[parsed]), parsed)
            last_attempt = _last_attempt_dt.get(parsed)
            if last_attempt is not None and (_utc_now() - last_attempt).total_seconds() < COLD_RETRY_COOLDOWN_SEC:
                return _decorate_status_locked(empty_status(parsed), parsed)
        _refresh_all_locked()
    return get_cached(parsed)


def refresh_mode(mode: str) -> bool:
    refresh_all()
    parsed = parse_game_mode(mode)
    with _lock:
        return parsed in _cache


def _refresh_all_locked() -> list[str]:
    attempt_dt = _utc_now()
    attempt_iso = _format_iso_utc(attempt_dt)
    with _lock:
        for mode in ("pvp", "pve"):
            _last_attempt_dt[mode] = attempt_dt
            _last_attempt_at[mode] = attempt_iso
    try:
        bundle = _fetch_bundle()
    except GoonTrackerError:
        with _lock:
            for mode in ("pvp", "pve"):
                _source_status[mode] = "error"
        log_until_change(logger, "goon_tracker.fetch", "goon tracker fetch failed", exc_info=True)
        return []
    clear_log_until_change("goon_tracker.fetch")
    changed: list[str] = []
    for mode in ("pvp", "pve"):
        rows = bundle.get(mode) or []
        tracking = pick_latest_tracking(rows, now=attempt_dt)
        with _lock:
            _last_success_at[mode] = attempt_iso
            _source_status[mode] = "ok" if tracking is not None else "empty"
        if _store_status(mode, project_status(tracking, mode, now=attempt_dt), now=attempt_dt):
            changed.append(mode)
    if changed:
        hub.publish(_snapshot_payload(now=attempt_dt))
    return changed


def refresh_all() -> list[str]:
    with _refresh_lock:
        return _refresh_all_locked()


def snapshot_payload() -> dict[str, Any]:
    return _snapshot_payload()


def start_poller() -> None:
    global _thread
    if _thread is not None and _thread.is_alive():
        return
    _stop.clear()
    _thread = threading.Thread(
        target=_poll_loop,
        name="tarkov-goon-tracker",
        daemon=True,
    )
    _thread.start()


def stop_poller(*, timeout: float = 2.0) -> None:
    global _thread
    _stop.set()
    thread = _thread
    if thread is not None and thread.is_alive():
        thread.join(timeout=timeout)
    _thread = None


def reset_cache_for_tests() -> None:
    global _epoch
    with _lock:
        _cache.clear()
        _fingerprints.clear()
        _seen_dts.clear()
        _last_attempt_dt.clear()
        _last_attempt_at.clear()
        _last_success_at.clear()
        _source_status.clear()
        _revisions["pvp"] = 0
        _revisions["pve"] = 0
        _epoch = uuid.uuid4().hex[:12]


def _snapshot_payload(*, now: datetime | None = None) -> dict[str, Any]:
    ref_now = now if now is not None else _utc_now()
    with _lock:
        epoch = _epoch
        revisions = {"pvp": _revisions.get("pvp", 0), "pve": _revisions.get("pve", 0)}
        pvp_raw = dict(_cache["pvp"]) if "pvp" in _cache else empty_status("pvp")
        pve_raw = dict(_cache["pve"]) if "pve" in _cache else empty_status("pve")
        pvp = _decorate_status_locked(pvp_raw, "pvp", now=ref_now)
        pve = _decorate_status_locked(pve_raw, "pve", now=ref_now)
    return {
        "event": "goons",
        "epoch": epoch,
        "revisions": revisions,
        "pvp": pvp,
        "pve": pve,
    }


def _poll_loop() -> None:
    while True:
        try:
            refresh_all()
        except Exception:  # noqa: BLE001
            logger.exception("goon tracker poll failed")
        if _stop.wait(POLL_SEC):
            break


def _fetch_bundle() -> dict[str, list[dict[str, Any]]]:
    raw = download_bytes(
        BUNDLE_URL,
        headers={"Accept": "application/json"},
        timeout=FETCH_TIMEOUT,
        error_cls=GoonTrackerError,
        max_bytes=TARKOV_DUMP_MAX_BYTES,
    )
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise GoonTrackerError("Stammtisch 响应无效") from exc
    return parse_stammtisch_bundle(payload)


def _store_status(mode: str, status: dict[str, Any], *, now: datetime | None = None) -> bool:
    parsed = parse_game_mode(mode)
    fingerprint = status_fingerprint(status)
    new_dt = _parse_iso_dt(str(status.get("seen_at") or ""))
    has_map = bool(status.get("map_slug"))
    if has_map and _is_future_skew(new_dt, now=now):
        return False
    with _lock:
        prev_fp = _fingerprints.get(parsed)
        prev_dt = _seen_dts.get(parsed)
        prev_cached = _cache.get(parsed)
        if fingerprint == prev_fp and prev_cached is not None:
            return False
        if not has_map:
            # 仅允许携带严格更新时间戳的空状态清空已有记录，忽略冷启动/空批次。
            if prev_cached and prev_cached.get("map_slug"):
                if new_dt is None or prev_dt is None or new_dt <= prev_dt:
                    return False
                _cache[parsed] = status
                _fingerprints[parsed] = fingerprint
                _seen_dts[parsed] = new_dt
                _revisions[parsed] = _revisions.get(parsed, 0) + 1
                return True
            if prev_cached is None:
                _cache[parsed] = status
                _fingerprints[parsed] = fingerprint
                _seen_dts[parsed] = new_dt
            return False
        # 拒绝跨批次时间回退；同时间戳允许更正（指纹不同）。
        if prev_dt is not None and new_dt is not None and new_dt < prev_dt:
            return False
        _cache[parsed] = status
        _fingerprints[parsed] = fingerprint
        _seen_dts[parsed] = new_dt
        _revisions[parsed] = _revisions.get(parsed, 0) + 1
    return fingerprint != prev_fp


def _parse_sighting_list(rows: Any) -> list[dict[str, Any]]:
    if not isinstance(rows, list):
        return []
    out: list[dict[str, Any]] = []
    for row in rows:
        parsed = _parse_stammtisch_sighting(row)
        if parsed:
            out.append(parsed)
    return out


def _parse_stammtisch_sighting(row: Any) -> dict[str, Any] | None:
    if not isinstance(row, dict):
        return None
    mapped = row.get("map") if isinstance(row.get("map"), dict) else {}
    slug = str(mapped.get("normalizedName") or mapped.get("slug") or mapped.get("name") or "")
    seen = str(row.get("timestamp") or row.get("currentDate") or "")
    origin = str(row.get("externalSource") or row.get("source") or "")
    username = str(row.get("username") or "")
    if not seen and not slug:
        return None
    seen_norm = _normalize_iso(seen) or seen
    slug_norm = normalize_goon_map_slug(slug) or slug.strip().lower()
    public_id = _public_report_id(seen_norm, slug_norm, origin)
    dedupe_key = _internal_dedupe_key(seen_norm, slug_norm, origin, username)
    return {
        "id": public_id,
        "_dedupe_key": dedupe_key,
        "currentDate": seen,
        "map": {"slug": slug, "name": str(mapped.get("name") or slug)},
        "origin": origin,
    }


def _tracking_map_slug(tracking: dict[str, Any]) -> str:
    mapped = tracking.get("map")
    if isinstance(mapped, dict):
        return str(mapped.get("slug") or mapped.get("normalizedName") or mapped.get("name") or "")
    return str(tracking.get("map_slug") or "")


def _tracking_seen_at(tracking: dict[str, Any]) -> str:
    return str(tracking.get("currentDate") or tracking.get("timestamp") or tracking.get("seen_at") or "")


def _parse_iso_dt(raw: str) -> datetime | None:
    text = str(raw or "").strip()
    if not ISO_PREFIX.match(text):
        return None
    stamp = text[:-1] + "+00:00" if text.endswith(("Z", "z")) else text
    try:
        dt = datetime.fromisoformat(stamp)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _format_iso_utc(dt: datetime) -> str:
    utc = dt.astimezone(timezone.utc)
    base = utc.strftime("%Y-%m-%dT%H:%M:%S")
    if utc.microsecond:
        frac = f"{utc.microsecond:06d}".rstrip("0")
        return f"{base}.{frac}Z"
    return f"{base}Z"


def _normalize_iso(raw: str) -> str:
    dt = _parse_iso_dt(raw)
    return _format_iso_utc(dt) if dt is not None else ""
