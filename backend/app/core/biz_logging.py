"""业务域日志：统一级别、环缓冲标记与可选请求/任务上下文。"""

from __future__ import annotations

import ipaddress
import logging
import threading
from collections.abc import Callable, Collection
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime
from typing import Any, Iterator, TypeVar
from urllib.parse import urlparse

from app.core.config import get_settings
from app.core.timeutil import BEIJING

# 与签到/盒子等平台模块名前缀对齐，用于从 logger 名推导 biz 标记
_PLATFORM_PREFIXES: tuple[str, ...] = (
    "skland",
    "taygedo",
    "exilium",
    "kujiequ",
    "mihoyo",
    "steam",
    "tarkov",
    "arknights",
    "qq",
)

_LOG_CONTEXT: ContextVar[dict[str, str] | None] = ContextVar("zhange_log_context", default=None)
_CONFIGURED = False
_REPEAT_LOCK = threading.Lock()
_REPEAT_LAST: dict[str, str] = {}
MAX_REPEAT_KEYS = 1024

F = TypeVar("F", bound=Callable[..., object])


def parse_log_level(name: str | None) -> int:
    token = (name or "INFO").strip().upper()
    return getattr(logging, token, logging.INFO)


def resolve_biz_tag(logger_name: str) -> str:
    """从 logger 名推导稳定业务标记，供平台日志筛选与展示。"""
    name = (logger_name or "").strip()
    if not name:
        return "unknown"

    if name.startswith("zhange."):
        return name[len("zhange.") :]

    if name.startswith("uvicorn"):
        return "infra.http"

    if name.startswith("alembic"):
        return "infra.db"

    parts = name.split(".")
    if len(parts) < 2 or parts[0] != "app":
        return name

    section = parts[1]
    if section == "api" and len(parts) >= 3:
        return f"{parts[2]}.api"

    if section == "core" and len(parts) >= 3:
        return f"core.{parts[2]}"

    if section == "services" and len(parts) >= 3:
        svc = parts[2]
        if len(parts) >= 4 and (svc in _PLATFORM_PREFIXES or svc == "checkin"):
            return f"{svc}.{parts[3]}"
        for platform in _PLATFORM_PREFIXES:
            if svc == platform:
                return platform
            if svc.startswith(f"{platform}_"):
                suffix = svc[len(platform) + 1 :] or "core"
                return f"{platform}.{suffix}"
        if svc == "checkin_orchestrator":
            return "checkin.orchestrator"
        if svc.endswith("_client"):
            return f"upstream.{svc[: -len('_client')]}"
        return f"service.{svc}"

    return name


def format_log_context(ctx: dict[str, str]) -> str:
    if not ctx:
        return ""
    return " ".join(f"{k}={v}" for k, v in sorted(ctx.items()) if v)


@contextmanager
def log_context(**fields: str | int | None) -> Iterator[None]:
    """在 with 块内为日志附加业务上下文（如 platform、member_id）。"""
    normalized = {str(k): str(v) for k, v in fields.items() if v is not None and str(v).strip()}
    if not normalized:
        yield
        return
    token = _LOG_CONTEXT.set({**(_LOG_CONTEXT.get() or {}), **normalized})
    try:
        yield
    finally:
        _LOG_CONTEXT.reset(token)


def current_log_context() -> dict[str, str]:
    return dict(_LOG_CONTEXT.get() or {})


class BizTagFilter(logging.Filter):
    """为 LogRecord 注入 biz / context 字段，供环缓冲与后续筛选。"""

    def filter(self, record: logging.LogRecord) -> bool:
        record.biz_tag = resolve_biz_tag(record.name)  # type: ignore[attr-defined]
        ctx = current_log_context()
        record.log_context = format_log_context(ctx)  # type: ignore[attr-defined]
        return True


def log_until_change(
    log: logging.Logger,
    key: str,
    msg: str,
    *args: object,
    level: int = logging.WARNING,
    **kwargs: Any,
) -> None:
    """同一 key 且格式化消息不变时，只首次打 level，之后 DEBUG。"""
    try:
        token = msg % args if args else str(msg)
    except Exception:  # noqa: BLE001
        token = str(msg)
    with _REPEAT_LOCK:
        if _REPEAT_LAST.get(key) == token:
            log.debug(msg, *args, **kwargs)
            return
        _REPEAT_LAST.pop(key, None)
        while len(_REPEAT_LAST) >= MAX_REPEAT_KEYS:
            _REPEAT_LAST.pop(next(iter(_REPEAT_LAST)), None)
        _REPEAT_LAST[key] = token
    log.log(level, msg, *args, **kwargs)


def clear_log_until_change(key: str | None = None) -> None:
    """恢复成功后清掉 key，使下次失败再打 WARNING。key 为空则全清（测试用）。"""
    with _REPEAT_LOCK:
        if key is None:
            _REPEAT_LAST.clear()
        else:
            _REPEAT_LAST.pop(key, None)


def wrap_scheduled_job(
    job_id: str,
    func: Callable[[], object],
    *,
    quiet: bool = False,
) -> Callable[[], None]:
    """为 APScheduler 任务统一打 job 标记与 begin/done 日志。

    quiet 给高频巡检（每分钟签到、Steam 轮询）：begin 打 DEBUG，func 返回真（这轮干了活）
    时 done 才打 INFO；抛异常照常打 failed。
    """

    sched_logger = logging.getLogger("zhange.scheduler")

    def _wrapped() -> None:
        with log_context(job=job_id):
            sched_logger.log(logging.DEBUG if quiet else logging.INFO, "scheduled job begin id=%s", job_id)
            try:
                did_work = func()
            except Exception:
                sched_logger.exception("scheduled job failed id=%s", job_id)
                raise
            else:
                sched_logger.log(
                    logging.INFO if did_work or not quiet else logging.DEBUG,
                    "scheduled job done id=%s",
                    job_id,
                )

    return _wrapped


def configure_runtime_logging() -> int:
    """提升应用 logger 级别；返回当前有效 logging 级别数值。"""
    global _CONFIGURED
    settings = get_settings()
    level = parse_log_level(settings.APP_LOG_LEVEL)
    logging.getLogger("app").setLevel(level)
    logging.getLogger("zhange").setLevel(level)
    logging.getLogger("sqlalchemy.engine").setLevel(logging.WARNING)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    # 由 zhange.http 中间件打结构化请求日志，避免与 uvicorn.access 重复
    logging.getLogger("uvicorn.access").setLevel(logging.WARNING)
    if level <= logging.DEBUG:
        logging.getLogger("sqlalchemy.engine").setLevel(logging.INFO)
    _CONFIGURED = True
    return level


def record_timestamp(record: logging.LogRecord) -> str:
    created = datetime.fromtimestamp(record.created, tz=BEIJING)
    return created.strftime("%Y-%m-%d %H:%M:%S")


_LOCAL_HOST_SUFFIXES: tuple[str, ...] = (".localhost", ".local", ".internal", ".home.arpa")


def safe_error_type(exc: object) -> str:
    """只返回异常类名，避免原始异常文本把地址、查询串或本地路径写入日志。"""
    if isinstance(exc, BaseException):
        return type(exc).__name__
    return "unknown"


def safe_url_label(url: object, *, allowed_hosts: Collection[str] = ()) -> str:
    """将 URL 投影为受控来源类别，不保留凭据、路径、查询串、片段或任意主机名。"""
    text = str(url or "").strip()
    if not text:
        return "empty"
    if text.startswith("/") and not text.startswith("//"):
        return "relative"
    try:
        parsed = urlparse(text)
    except ValueError:
        return "invalid"
    scheme = (parsed.scheme or "").lower()
    if scheme in ("data", "blob", "file"):
        return scheme
    if scheme not in ("http", "https"):
        return "other" if scheme else "invalid"
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host:
        return f"{scheme}:invalid"
    allowed = {str(item).strip().lower().rstrip(".") for item in allowed_hosts if item}
    if host in allowed:
        return f"{scheme}:allowed"
    if host == "localhost" or any(host.endswith(suffix) for suffix in _LOCAL_HOST_SUFFIXES):
        return f"{scheme}:local"
    try:
        addr = ipaddress.ip_address(host.split("%", 1)[0])
    except ValueError:
        return f"{scheme}:external"
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    if addr.is_loopback:
        return f"{scheme}:loopback"
    if addr.is_global and not addr.is_private and not addr.is_link_local and not addr.is_reserved:
        return f"{scheme}:ip_public"
    return f"{scheme}:ip_private"


def format_safe_event(
    event: str,
    *,
    stage: str,
    source: str | None = None,
    error: object | None = None,
) -> str:
    """构造最小化的结构化日志文本（固定事件、阶段、来源类别、错误类型）。"""
    parts = [f"event={event}", f"stage={stage}"]
    if source:
        parts.append(f"source={source}")
    if error is not None:
        parts.append(f"error_type={safe_error_type(error)}")
    return " ".join(parts)
