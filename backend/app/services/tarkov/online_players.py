"""逃离塔科夫 Steam 全服实时在线人数采样与 24h 聚合（模式无关）。"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable, Sequence
from datetime import datetime, timedelta
from typing import Any, Literal

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.biz_logging import clear_log_until_change, log_until_change
from app.core.database import SessionLocal
from app.core.http_client import HttpRequestError, http_request
from app.core.timeutil import ensure, now_naive, to_naive
from app.models.tarkov import TarkovOnlinePlayerSample
from app.services.tarkov.http import DEFAULT_UA

logger = logging.getLogger(__name__)

STEAM_APP_ID = 3932890
STEAM_PLAYERS_URL = f"https://api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1/?appid={STEAM_APP_ID}"
POLL_SEC = 300  # 每 5 分钟采样一次
RETENTION_DAYS = 7  # 自动清理超过 7 天的历史样本
WINDOW_HOURS = 24
OnlineRange = Literal["today", "week"]
VALID_RANGES: tuple[OnlineRange, ...] = ("today", "week")
DEFAULT_RANGE: OnlineRange = "today"
STALE_AFTER_SEC = 900  # 超过 15 分钟未产生新样本标记过期/降级
FETCH_TIMEOUT = 10
MAX_RESPONSE_BYTES = 64 * 1024
_FUTURE_SKEW_TOLERANCE = timedelta(minutes=5)
_LOG_KEY = "tarkov.online_players.fetch"


class OnlinePlayersError(Exception):
    """Steam 在线人数拉取或解析失败。"""


_lock = threading.Lock()
_last_attempt_at: str | None = None
_last_success_at: str | None = None
_last_fetch_status: str = "unsynced"
_stop = threading.Event()
_thread: threading.Thread | None = None


def _iso_beijing(dt: datetime) -> str:
    return ensure(dt).isoformat()


def fetch_current_players() -> int:
    """请求 Steam 官方公开接口获取当前 Escape from Tarkov 在线人数。"""
    try:
        resp = http_request(
            "GET",
            STEAM_PLAYERS_URL,
            headers={"Accept": "application/json", "User-Agent": DEFAULT_UA},
            timeout=FETCH_TIMEOUT,
            max_bytes=MAX_RESPONSE_BYTES,
        )
    except HttpRequestError as exc:
        raise OnlinePlayersError(f"无法连接 Steam 接口: {exc}") from exc
    if resp.status_code != 200:
        raise OnlinePlayersError(f"Steam 接口返回异常状态 HTTP {resp.status_code}")
    try:
        payload = resp.json()
    except ValueError as exc:
        raise OnlinePlayersError("Steam 响应 JSON 无效") from exc
    if not isinstance(payload, dict):
        raise OnlinePlayersError("Steam 响应格式无效")
    body = payload.get("response")
    if not isinstance(body, dict):
        raise OnlinePlayersError("Steam 响应缺少 response 字段")
    if body.get("result") != 1:
        raise OnlinePlayersError(f"Steam 响应 result 异常: {body.get('result')!r}")
    count = body.get("player_count")
    if isinstance(count, bool) or not isinstance(count, int) or count < 0:
        raise OnlinePlayersError(f"Steam player_count 无效: {count!r}")
    return count


def record_sample(
    db: Session,
    player_count: int,
    *,
    sampled_at: datetime | None = None,
    retention_days: int = RETENTION_DAYS,
) -> TarkovOnlinePlayerSample:
    """写入一条北京墙钟样本，并自动清理超过 retention_days 的历史数据。"""
    if isinstance(player_count, bool) or not isinstance(player_count, int) or player_count < 0:
        raise OnlinePlayersError(f"player_count 无效: {player_count!r}")
    ts = to_naive(sampled_at) if sampled_at is not None else now_naive()
    row = TarkovOnlinePlayerSample(sampled_at=ts, player_count=int(player_count))
    db.add(row)
    cutoff = ts - timedelta(days=max(1, int(retention_days)))
    db.execute(
        delete(TarkovOnlinePlayerSample)
        .where(TarkovOnlinePlayerSample.sampled_at < cutoff)
        .execution_options(synchronize_session=False)
    )
    db.commit()
    return row


def poll_once(*, db_factory: Callable[[], Session] = SessionLocal) -> int | None:
    """执行一次采样并落库；上游异常或写库失败时保留已有历史并标记 error。"""
    attempt_dt = now_naive()
    attempt_iso = _iso_beijing(attempt_dt)
    with _lock:
        global _last_attempt_at
        _last_attempt_at = attempt_iso
    try:
        count = fetch_current_players()
        db = db_factory()
        try:
            record_sample(db, count, sampled_at=now_naive())
        finally:
            db.close()
    except Exception as exc:  # noqa: BLE001
        with _lock:
            global _last_fetch_status
            _last_fetch_status = "error"
        log_until_change(
            logger,
            _LOG_KEY,
            "tarkov online players poll failed: %s",
            type(exc).__name__,
            exc_info=True,
        )
        return None
    success_iso = _iso_beijing(now_naive())
    with _lock:
        global _last_success_at
        _last_success_at = success_iso
        _last_fetch_status = "ok"
    clear_log_until_change(_LOG_KEY)
    return count


def range_bounds(range_mode: str | None, ref: datetime) -> tuple[OnlineRange, datetime, datetime]:
    """返回北京时间自然范围边界 [start, end)（naive）。"""
    normalized: OnlineRange = "week" if str(range_mode or "").strip().lower() == "week" else "today"
    if normalized == "week":
        monday = ref.date() - timedelta(days=ref.weekday())
        start = datetime(monday.year, monday.month, monday.day)
        return normalized, start, start + timedelta(days=7)
    start = datetime(ref.year, ref.month, ref.day)
    return normalized, start, start + timedelta(days=1)


def aggregate_online_players(
    samples: Sequence[TarkovOnlinePlayerSample],
    *,
    range_mode: str = DEFAULT_RANGE,
    now: datetime | None = None,
    latest_sample: TarkovOnlinePlayerSample | None = None,
    fetch_status: str | None = None,
    last_attempt_at: str | None = None,
    last_success_at: str | None = None,
) -> dict[str, Any]:
    """纯函数：按今天（00:00–24:00，5m 粒度）或本周（周一–周日，1h 粒度）聚合在线人数。"""
    ref = to_naive(now) if now is not None else now_naive()
    normalized_range, start, end = range_bounds(range_mode, ref)
    max_ts = ref + _FUTURE_SKEW_TOLERANCE
    valid: list[tuple[datetime, int, TarkovOnlinePlayerSample]] = []
    for row in samples:
        if row.sampled_at is None:
            continue
        if isinstance(row.player_count, bool) or not isinstance(row.player_count, int) or row.player_count < 0:
            continue
        ts = to_naive(row.sampled_at)
        if start <= ts < end and ts <= max_ts:
            row_id = row.id if isinstance(row.id, int) else 0
            valid.append((ts, row_id, row))
    valid.sort(key=lambda item: (item[0], item[1]))

    fallback_row: TarkovOnlinePlayerSample | None = None
    if (
        latest_sample is not None
        and latest_sample.sampled_at is not None
        and not isinstance(latest_sample.player_count, bool)
        and isinstance(latest_sample.player_count, int)
        and latest_sample.player_count >= 0
    ):
        fallback_row = latest_sample

    current_row = valid[-1][2] if valid else fallback_row
    current_players = int(current_row.player_count) if current_row is not None else None
    latest_ts = to_naive(current_row.sampled_at) if current_row is not None and current_row.sampled_at else None

    if not valid:
        stale = (ref - latest_ts).total_seconds() > STALE_AFTER_SEC if latest_ts is not None else False
        if current_players is not None:
            status = "degraded" if fetch_status == "error" or stale else "ok"
        else:
            status = "error" if fetch_status == "error" else "unsynced"
        return {
            "range": normalized_range,
            "window_start": _iso_beijing(start),
            "window_end": _iso_beijing(end),
            "current_players": current_players,
            "peak": None,
            "avg": None,
            "peak_24h": None,
            "avg_24h": None,
            "point_count": 0,
            "points": [],
            "source": "steam",
            "app_id": STEAM_APP_ID,
            "updated_at": _iso_beijing(latest_ts) if latest_ts is not None else None,
            "last_attempt_at": last_attempt_at,
            "last_success_at": last_success_at,
            "source_status": status,
            "stale": stale,
        }

    peak = max(int(item[2].player_count) for item in valid)
    avg = round(sum(int(item[2].player_count) for item in valid) / len(valid))

    if normalized_range == "week":
        # 本周按北京整点分桶，每桶取最新样本
        buckets: dict[tuple[int, int, int, int], tuple[datetime, int]] = {}
        for ts, _row_id, row in valid:
            key = (ts.year, ts.month, ts.day, ts.hour)
            buckets[key] = (ts, int(row.player_count))
        points = [
            {
                "sampled_at": _iso_beijing(ts),
                "player_count": count,
            }
            for _key, (ts, count) in sorted(buckets.items(), key=lambda item: item[0])
        ]
    else:
        # 今天保留 5 分钟级原始样本，同一时间戳去重取最新
        by_ts: dict[datetime, int] = {}
        for ts, _row_id, row in valid:
            by_ts[ts] = int(row.player_count)
        points = [
            {
                "sampled_at": _iso_beijing(ts),
                "player_count": count,
            }
            for ts, count in sorted(by_ts.items(), key=lambda item: item[0])
        ]

    stale = (ref - latest_ts).total_seconds() > STALE_AFTER_SEC if latest_ts is not None else False
    if fetch_status == "error" or stale:
        source_status = "degraded"
    else:
        source_status = "ok"

    return {
        "range": normalized_range,
        "window_start": _iso_beijing(start),
        "window_end": _iso_beijing(end),
        "current_players": current_players,
        "peak": peak,
        "avg": avg,
        "peak_24h": peak,
        "avg_24h": avg,
        "point_count": len(points),
        "points": points,
        "source": "steam",
        "app_id": STEAM_APP_ID,
        "updated_at": _iso_beijing(latest_ts) if latest_ts is not None else None,
        "last_attempt_at": last_attempt_at,
        "last_success_at": last_success_at,
        "source_status": source_status,
        "stale": stale,
    }


def get_online_players(
    db: Session,
    *,
    range_mode: str = DEFAULT_RANGE,
    now: datetime | None = None,
) -> dict[str, Any]:
    """读取今天或本周窗口内的在线人数样本并返回聚合视图（不触发外部请求）。"""
    ref = to_naive(now) if now is not None else now_naive()
    normalized_range, start, end = range_bounds(range_mode, ref)
    rows = db.scalars(
        select(TarkovOnlinePlayerSample)
        .where(
            TarkovOnlinePlayerSample.sampled_at >= start,
            TarkovOnlinePlayerSample.sampled_at < end,
        )
        .order_by(TarkovOnlinePlayerSample.sampled_at.asc(), TarkovOnlinePlayerSample.id.asc())
    ).all()
    latest_sample: TarkovOnlinePlayerSample | None = None
    if not rows:
        latest_sample = db.scalars(
            select(TarkovOnlinePlayerSample)
            .order_by(TarkovOnlinePlayerSample.sampled_at.desc(), TarkovOnlinePlayerSample.id.desc())
            .limit(1)
        ).first()
    with _lock:
        fetch_status = _last_fetch_status
        last_attempt_at = _last_attempt_at
        last_success_at = _last_success_at
    return aggregate_online_players(
        rows,
        range_mode=normalized_range,
        now=ref,
        latest_sample=latest_sample,
        fetch_status=fetch_status,
        last_attempt_at=last_attempt_at,
        last_success_at=last_success_at,
    )


def _poll_loop() -> None:
    while not _stop.is_set():
        try:
            poll_once()
        except Exception:  # noqa: BLE001
            logger.exception("tarkov online players poll loop error")
        if _stop.wait(POLL_SEC):
            break


def start_poller() -> None:
    """幂等启动在线人数后台采样守护线程。"""
    global _thread
    with _lock:
        if _thread is not None and _thread.is_alive():
            return
        _stop.clear()
        _thread = threading.Thread(
            target=_poll_loop,
            name="tarkov-online-players",
            daemon=True,
        )
        _thread.start()


def stop_poller(*, timeout: float = 2.0) -> None:
    """优雅停止后台采样线程（有界等待）。"""
    global _thread
    _stop.set()
    thread = _thread
    if thread is not None and thread.is_alive():
        thread.join(timeout=timeout)
    _thread = None


def reset_state_for_tests() -> None:
    """测试辅助：清空进程内采样状态。"""
    global _last_attempt_at, _last_success_at, _last_fetch_status
    with _lock:
        _last_attempt_at = None
        _last_success_at = None
        _last_fetch_status = "unsynced"
