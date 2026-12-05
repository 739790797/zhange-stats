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
