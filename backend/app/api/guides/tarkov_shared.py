"""塔科夫攻略路由共享依赖、缓存头、限速与路由异常处理。"""

from __future__ import annotations

import json
import sys
from collections.abc import Callable, Coroutine
from typing import Any

from fastapi import HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from sqlalchemy.exc import OperationalError

from app.core.http_cache import catalog_freshness, set_catalog_cache_headers
from app.core.rate_limit import client_ip, platform_limiter
from app.models.user import User
from app.services.tarkov import sync_lock
from app.services.tarkov import task_dones as task_dones_svc
from app.services.tarkov.game_mode import (
    parse_game_mode,
    reset_game_mode,
    use_game_mode,
)
from app.services.tarkov.upstream import raw_row_header

SYNC_BUSY_RETRY_AFTER_SEC = 30

RESPONSE_200_ETAG_HEADERS: dict[str, Any] = {
    "ETag": {
        "description": "当前资源版本标签（If-None-Match 命中时返回 304）",
        "schema": {"type": "string"},
    },
    "Cache-Control": {
        "description": "缓存控制策略",
        "schema": {"type": "string"},
    },
}

RESPONSE_304_NOT_MODIFIED: dict[str, Any] = {
    "description": "资源未修改（If-None-Match 命中 ETag）",
    "headers": RESPONSE_200_ETAG_HEADERS,
}

RESPONSE_400_BAD_REQUEST: dict[str, Any] = {"description": "请求参数不满足业务约束"}
RESPONSE_401_UNAUTHORIZED: dict[str, Any] = {"description": "未登录或登录状态失效"}
RESPONSE_403_FORBIDDEN: dict[str, Any] = {"description": "无权限或功能未启用"}
RESPONSE_404_NOT_FOUND: dict[str, Any] = {"description": "资源不存在"}
RESPONSE_409_SYNC_BUSY: dict[str, Any] = {"description": "已有回源同步任务正在执行"}
RESPONSE_409_CONFLICT: dict[str, Any] = {"description": "状态或版本冲突，请刷新后重试"}
RESPONSE_429_RATE_LIMITED: dict[str, Any] = {"description": "请求过于频繁，已触发限流"}
RESPONSE_502_UPSTREAM: dict[str, Any] = {"description": "上游或本地攻略数据暂不可用"}
RESPONSE_503_SYNC_BUSY: dict[str, Any] = {
    "description": "冷启动回源同步锁忙，请稍后重试",
    "headers": {
        "Retry-After": {
            "description": "建议重试等待秒数",
            "schema": {"type": "integer"},
        }
    },
}


def build_responses(
    *codes: int,
    conditional: bool = False,
    overrides: dict[int | str, dict[str, Any]] | None = None,
) -> dict[int | str, dict[str, Any]]:
    """按路由实际可能返回的状态码组合 OpenAPI responses 声明，避免机械堆叠无关错误码。"""
    table: dict[int, dict[str, Any]] = {
        400: RESPONSE_400_BAD_REQUEST,
        401: RESPONSE_401_UNAUTHORIZED,
        403: RESPONSE_403_FORBIDDEN,
        404: RESPONSE_404_NOT_FOUND,
        409: RESPONSE_409_CONFLICT,
        429: RESPONSE_429_RATE_LIMITED,
        502: RESPONSE_502_UPSTREAM,
        503: RESPONSE_503_SYNC_BUSY,
    }
    out: dict[int | str, dict[str, Any]] = {}
    if conditional:
        out[200] = {"headers": RESPONSE_200_ETAG_HEADERS}
        out[304] = RESPONSE_304_NOT_MODIFIED
    for code in codes:
        if code in table:
            out[code] = table[code]
    if overrides:
        out.update(overrides)
    return out


class _TarkovRoute(APIRoute):
    """冷启动 ensure_* 等不到回源单飞锁时统一 503，各路由不必逐个 except。

    只管本 router 直接声明的路由；include 进来的子 router 保留自己的路由类。
    """

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def route_handler(request: Request) -> Response:
            try:
                return await handler(request)
            except sync_lock.TarkovSyncBusy as exc:
                return JSONResponse(
                    status_code=503,
                    content={"detail": exc.message},
                    headers={"Retry-After": str(SYNC_BUSY_RETRY_AFTER_SEC)},
                )
            except OperationalError as exc:
                # 任务账：另一台设备正在清空 / 重置同一账号，MariaDB 回 1020 / 1213 且已整笔回滚。
                # 回 409 让前端重拉账号（与 epoch 过期同一条路），而不是 500「服务暂时不可用」。
                if "/task-dones" in request.url.path and task_dones_svc.is_contended(exc):
                    return JSONResponse(
                        status_code=409,
                        content={"detail": "任务进度已在别处清空或重置，请刷新后再同步"},
                    )
                raise

        return route_handler


async def tarkov_game_mode(
    game_mode: str = Query(
        default="pvp",
        max_length=16,
        description="PVP（regular）或 PVE",
    ),
):
    """请求级 PVP/PVE。必须 async，避免 sync yield 在线程池里 set/reset ContextVar 崩成 500。"""
    parsed = parse_game_mode(game_mode)
    token = use_game_mode(parsed)
    try:
        yield parsed
    finally:
        reset_game_mode(token)


def _parse_str_list(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return []
    if not isinstance(data, list):
        return []
    return [str(x) for x in data if x is not None and str(x).strip()]


def _parse_csv_ids(raw: str | None) -> list[str]:
    if not raw:
        return []
    return [part.strip() for part in raw.split(",") if part.strip()]


def _raw_synced(row: object) -> str:
    return raw_row_header(row)[1] or ""  # type: ignore[arg-type]


def _catalog_fresh(
    request: Request,
    *parts: object,
) -> tuple[str, Response | None]:
    return catalog_freshness(request, parse_game_mode(), *parts)


def _catalog_ok(response: Response, etag: str, body: object) -> object:
    set_catalog_cache_headers(response, etag)
    return body


def _hit_ip(
    request: Request,
    key: str,
    *,
    limit: int,
    window_sec: int,
) -> None:
    platform_limiter.hit(
        f"{key}:ip:{client_ip(request)}",
        limit=limit,
        window_sec=window_sec,
    )


def _hit_owns_write(user: User, kind: str, *, limit: int, window_sec: int) -> None:
    """勾选写入按账号限速：每次都要改库，坐在房间里还会给全房推一帧。"""
    platform_limiter.hit(f"tarkov-{kind}:uid:{user.id}", limit=limit, window_sec=window_sec)


def hit_owns_write(user: User, kind: str, *, limit: int, window_sec: int) -> None:
    """透传到 `app.api.guides.tarkov._hit_owns_write`，兼容测试对主模块的 monkeypatch。"""
    parent = sys.modules.get("app.api.guides.tarkov")
    fn = getattr(parent, "_hit_owns_write", None) if parent is not None else None
    if callable(fn) and fn is not _hit_owns_write:
        fn(user, kind, limit=limit, window_sec=window_sec)
        return
    _hit_owns_write(user, kind, limit=limit, window_sec=window_sec)


def _sync_conflict(exc: sync_lock.TarkovSyncBusy) -> HTTPException:
    return HTTPException(status_code=409, detail=exc.message)
