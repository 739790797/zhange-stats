"""短时 KV：默认进程内；配置 REDIS_URL 后跨实例（扫码会话 / cred 缓存等）。

多 app 副本必须共享同一 REDIS_URL，否则 pending / cred 不互通。
当前产品按单副本设计；见 README「部署形态」。
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any

from app.core.biz_logging import clear_log_until_change, log_until_change

logger = logging.getLogger(__name__)

_lock = threading.Lock()
_memory: dict[str, tuple[str, float]] = {}
MAX_MEMORY_ENTRIES = 10_000
_PURGE_INTERVAL_SEC = 30.0
_last_purge = 0.0


def _get_redis() -> Any | None:
    from app.core.redis_client import get_redis

    return get_redis()


def _mark_redis_unavailable(client: Any, exc: BaseException) -> None:
    from app.core.redis_client import mark_redis_unavailable

    mark_redis_unavailable(client, exc)


def ephemeral_set(key: str, value: str, *, ttl_sec: int) -> None:
    """写入字符串值；ttl_sec 必须 > 0。"""
    if ttl_sec <= 0:
        raise ValueError("ttl_sec must be positive")
    r = _get_redis()
    if r is not None:
        try:
            r.setex(key, int(ttl_sec), value)
            clear_log_until_change("ephemeral_kv.set")
            return
        except Exception as exc:  # noqa: BLE001
            _mark_redis_unavailable(r, exc)
            log_until_change(
                logger,
                "ephemeral_kv.set",
                "ephemeral_kv set Redis failed (%s), fallback memory",
                exc,
            )
    now = time.time()
    expires = now + float(ttl_sec)
    with _lock:
        _purge_memory_locked(now)
        if key not in _memory and len(_memory) >= MAX_MEMORY_ENTRIES:
            _evict_memory_locked(now)
        _memory[key] = (value, expires)


def ephemeral_get(key: str) -> str | None:
    r = _get_redis()
    if r is not None:
        try:
            val = r.get(key)
            clear_log_until_change("ephemeral_kv.get")
            if val is not None:
                return str(val)
            # Redis miss：不回退读内存，避免双写不一致
            return None
        except Exception as exc:  # noqa: BLE001
            _mark_redis_unavailable(r, exc)
            log_until_change(
                logger,
                "ephemeral_kv.get",
                "ephemeral_kv get Redis failed (%s), fallback memory",
                exc,
            )
    now = time.time()
    with _lock:
        _purge_memory_locked(now)
        row = _memory.get(key)
        if row is None:
            return None
        value, expires = row
        if expires <= now:
            _memory.pop(key, None)
            return None
        return value


def ephemeral_delete(key: str) -> None:
    r = _get_redis()
    if r is not None:
        try:
            r.delete(key)
            clear_log_until_change("ephemeral_kv.delete")
        except Exception as exc:  # noqa: BLE001
            _mark_redis_unavailable(r, exc)
            log_until_change(logger, "ephemeral_kv.delete", "ephemeral_kv delete Redis failed (%s)", exc)
    with _lock:
        _memory.pop(key, None)


def ephemeral_incr(key: str, *, ttl_sec: int) -> int:
    """原子 +1 并把过期时间续成 ttl_sec，返回新值；键不存在或已过期时从 0 起算。"""
    if ttl_sec <= 0:
        raise ValueError("ttl_sec must be positive")
    r = _get_redis()
    if r is not None:
        try:
            pipe = r.pipeline()
            pipe.incr(key)
            pipe.expire(key, int(ttl_sec))
            value, _ = pipe.execute()
            clear_log_until_change("ephemeral_kv.incr")
            return int(value)
        except Exception as exc:  # noqa: BLE001
            _mark_redis_unavailable(r, exc)
            log_until_change(
                logger,
                "ephemeral_kv.incr",
                "ephemeral_kv incr Redis failed (%s), fallback memory",
                exc,
            )
    now = time.time()
    with _lock:
        _purge_memory_locked(now)
        row = _memory.get(key)
        if row is not None and row[1] <= now:
            _memory.pop(key, None)
            row = None
        try:
            current = int(row[0]) if row is not None else 0
        except ValueError:
            current = 0
        current += 1
        if key not in _memory and len(_memory) >= MAX_MEMORY_ENTRIES:
            _evict_memory_locked(now)
        _memory[key] = (str(current), now + float(ttl_sec))
        return current


def _purge_memory_locked(now: float, *, force: bool = False) -> None:
    global _last_purge
    if not force and now - _last_purge < _PURGE_INTERVAL_SEC:
        return
    _last_purge = now
    dead = [k for k, (_, exp) in _memory.items() if exp <= now]
    for k in dead:
        _memory.pop(k, None)


def _evict_memory_locked(now: float) -> None:
    """达到容量上限时先清过期键，仍满则淘汰最快过期的一批，防止内存无限增长。"""
    _purge_memory_locked(now, force=True)
    if len(_memory) < MAX_MEMORY_ENTRIES:
        return
    target = max(1, MAX_MEMORY_ENTRIES // 10)
    oldest = sorted(_memory.items(), key=lambda item: item[1][1])[:target]
    for k, _ in oldest:
        _memory.pop(k, None)


def reset_ephemeral_kv_for_tests() -> None:
    """测试用：清空内存态并重置 Redis 探测。"""
    global _last_purge
    from app.core.redis_client import reset_redis_for_tests

    reset_redis_for_tests()
    with _lock:
        _memory.clear()
        _last_purge = 0.0
