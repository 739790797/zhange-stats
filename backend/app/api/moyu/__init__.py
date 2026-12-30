"""摸鱼合集 API 路由（登录 + guides.moyu 功能开关，读取 data/repos/moyu-* 本地仓库）。"""

from __future__ import annotations

import html
from mimetypes import guess_type
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, Response
from sqlalchemy.orm import Session

from app.api.moyu.schemas import (
    MoyuGameItem,
    MoyuGameSaveDeleteOut,
    MoyuGameSaveIn,
    MoyuGameSaveMetaOut,
    MoyuGameSaveOut,
    MoyuGamesResponse,
)
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.platform_deps import require_feature
from app.core.rate_limit import client_ip, platform_limiter
from app.models.user import User
from app.services.moyu.bridge import BRIDGE_JS, inject_save_bridge
from app.services.moyu.catalog import (
    MoyuGameNotFoundError,
    RepoFileNotFound,
    RepoNotSyncedError,
    RepoPathError,
    build_game_item,
    build_play_url,
    get_game_spec,
    list_games_payload,
    resolve_game_asset,
)
from app.services.moyu.saves import (
    MAX_BASELINE,
    MoyuSaveError,
    delete_game_save,
    get_game_save,
    get_user_save_summaries,
    upsert_game_save,
)
from app.services.upstream_repos import RepoError, repo_read_lock

router = APIRouter(
    prefix="/moyu",
    tags=["moyu"],
    dependencies=[Depends(require_feature("guides.moyu")), Depends(get_current_user)],
)

# 仅用于 /api/moyu/play/* 静态游戏页：允许本站 iframe 嵌入，并兼容经典静态游戏脚本执行。
# SecurityHeadersMiddleware 检测到响应已自带强制 CSP / X-Frame-Options 时不会叠加站点策略。
MOYU_GAME_CSP = (
    "default-src 'self' data: blob:; "
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: data:; "
    "style-src 'self' 'unsafe-inline' data: blob: https://fonts.googleapis.com; "
    "img-src 'self' data: blob: https:; "
    "font-src 'self' data: https://fonts.gstatic.com; "
    "media-src 'self' data: blob:; "
    "connect-src 'self' https: wss: data: blob:; "
    "worker-src 'self' blob:; "
    "frame-ancestors 'self'; "
    "base-uri 'self'"
)

_MIME_OVERRIDES: dict[str, str] = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".wasm": "application/wasm",
    ".webp": "image/webp",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
}


def _apply_game_headers(response: Response, *, is_html: bool, private_no_store: bool = False) -> Response:
    response.headers["Content-Security-Policy"] = MOYU_GAME_CSP
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["X-Robots-Tag"] = "noindex, nofollow"
    if private_no_store:
        response.headers["Cache-Control"] = "private, no-store"
    else:
        response.headers["Cache-Control"] = "no-cache" if is_html else "public, max-age=300"
    return response


def _hit_save_limit(request: Request, user: User) -> None:
    ip = client_ip(request)
    try:
        platform_limiter.hit(f"moyu-save:ip:{ip}", limit=120, window_sec=60)
        platform_limiter.hit(f"moyu-save:uid:{user.id}", limit=60, window_sec=60)
    except HTTPException as exc:
        if exc.status_code == 429:
            exc.headers = {"Retry-After": "60", **(exc.headers or {})}
        raise


def _media_type_for(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in _MIME_OVERRIDES:
        return _MIME_OVERRIDES[ext]
    guessed = guess_type(str(path))[0]
    if guessed:
        if guessed.startswith("text/") and "charset=" not in guessed:
            return f"{guessed}; charset=utf-8"
        return guessed
    return "application/octet-stream"


def _unsynced_html_response(game_name: str, source_url: str) -> HTMLResponse:
    safe_name = html.escape(game_name)
    safe_url = html.escape(source_url, quote=True)
    body = f"""<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>{safe_name} · 尚未同步</title>
  <style>
    body {{
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      background: #f5f7fa; color: #1f2329; padding: 24px; box-sizing: border-box;
    }}
    .card {{
      max-width: 460px; width: 100%; background: #fff; border: 1px solid #e5e6eb;
      border-radius: 12px; padding: 28px; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.06);
    }}
    h1 {{ font-size: 20px; margin: 0 0 12px; }}
    p {{ font-size: 14px; line-height: 1.7; color: #4e5969; margin: 0 0 16px; }}
    a {{ color: #1677ff; text-decoration: none; }}
    a:hover {{ text-decoration: underline; }}
    code {{ background: #f2f3f5; padding: 2px 6px; border-radius: 4px; font-size: 12px; }}
  </style>
</head>
<body>
  <div class="card">
    <h1>{safe_name} 尚未同步到本地</h1>
    <p>该游戏直接从外部 Git 仓库自动拉取更新。请管理员前往 <code>管理 → 任务管理 / 任务配置</code> 执行「摸鱼合集外部仓库更新」任务后再刷新本页。</p>
    <p style="margin-bottom:0;">上游仓库：<a href="{safe_url}" target="_blank" rel="noopener noreferrer">{safe_url}</a></p>
  </div>
</body>
</html>"""
    return _apply_game_headers(HTMLResponse(content=body, status_code=503), is_html=True)  # type: ignore[return-value]


@router.get("/bridge.js", include_in_schema=False)
def get_moyu_bridge_js() -> Response:
    resp = Response(content=BRIDGE_JS, media_type="application/javascript; charset=utf-8")
    resp.headers["Cache-Control"] = "no-cache"
    resp.headers["X-Robots-Tag"] = "noindex, nofollow"
    return resp


def _apply_no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["X-Robots-Tag"] = "noindex, nofollow"


def _kill_switch_service_worker_response() -> Response:
    """注销旧版游戏注册的缓存型 Service Worker，避免缓存包含内联存档快照的入口 HTML。"""
    script = (
        '"use strict";\n'
        "self.addEventListener('install', function () { self.skipWaiting(); });\n"
        "self.addEventListener('activate', function (event) {\n"
        "  event.waitUntil(\n"
        "    caches.keys().then(function (keys) {\n"
        "      return Promise.all(keys.filter(function (k) {\n"
        "        return k === 'likexiaCat' || k === 'cdn' || k.indexOf('moyu') !== -1;\n"
        "      }).map(function (k) { return caches.delete(k); }));\n"
        "    }).then(function () {\n"
        "      return self.registration.unregister();\n"
        "    }).then(function () {\n"
        "      return self.clients.matchAll({ type: 'window' });\n"
        "    }).then(function (clients) {\n"
        "      clients.forEach(function (client) {\n"
        "        try { client.postMessage({ type: 'zhange-moyu-sw-cleared' }); } catch (_) {}\n"
        "      });\n"
        "    })\n"
        "  );\n"
        "});\n"
    )
    resp = Response(content=script, media_type="application/javascript; charset=utf-8")
    resp.headers["Cache-Control"] = "private, no-store"
    resp.headers["Service-Worker-Allowed"] = "/api/moyu/play/"
    resp.headers["X-Robots-Tag"] = "noindex, nofollow"
    return resp


@router.get("/games", response_model=MoyuGamesResponse)
def list_moyu_games(
    response: Response,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, object]:
    _apply_no_store(response)
    summaries = get_user_save_summaries(db, user.id)
    return list_games_payload(save_summaries=summaries)


@router.get("/games/{game_id}", response_model=MoyuGameItem)
def get_moyu_game(
    game_id: str,
    response: Response,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, object]:
    _apply_no_store(response)
    try:
        spec = get_game_spec(game_id)
    except MoyuGameNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    summaries = get_user_save_summaries(db, user.id, game_id=spec.id)
    return build_game_item(spec, save_summary=summaries.get(spec.id))


@router.get("/saves/{game_id}", response_model=MoyuGameSaveOut)
def read_moyu_save(
    game_id: str,
    response: Response,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, object]:
    _apply_no_store(response)
    try:
        return get_game_save(db, user.id, game_id)
    except MoyuGameNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.put("/saves/{game_id}", response_model=MoyuGameSaveMetaOut)
def write_moyu_save(
    game_id: str,
    body: MoyuGameSaveIn,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, object]:
    _hit_save_limit(request, user)
    try:
        return upsert_game_save(
            db,
            user.id,
            game_id,
            storage=body.storage,
            indexeddb=body.indexeddb,
            expected_revision=body.expected_revision,
        )
    except MoyuGameNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MoyuSaveError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc


@router.delete("/saves/{game_id}", response_model=MoyuGameSaveDeleteOut)
def remove_moyu_save(
    game_id: str,
    request: Request,
    expected_revision: int = Query(ge=0, le=MAX_BASELINE, description="确认清空时的云存档版本"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, object]:
    _hit_save_limit(request, user)
    try:
        return delete_game_save(db, user.id, game_id, expected_revision=expected_revision)
    except MoyuGameNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MoyuSaveError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc


def _redirect_to_play_entry(spec, query: str) -> RedirectResponse:
    target = build_play_url(spec)
    if query:
        sep = "&" if "?" in target else "?"
        existing = {part.split("=", 1)[0] for part in target.split("?", 1)[1].split("&")} if "?" in target else set()
        extra = "&".join(part for part in query.split("&") if part and part.split("=", 1)[0] not in existing)
        if extra:
            target = f"{target}{sep}{extra}"
    return RedirectResponse(url=target, status_code=307)


@router.get("/play/{game_id}", include_in_schema=False)
def redirect_moyu_play_root(game_id: str, request: Request) -> RedirectResponse:
    try:
        spec = get_game_spec(game_id)
    except MoyuGameNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if "/" in spec.entry_path.lstrip("/"):
        return _redirect_to_play_entry(spec, request.url.query)
    target = f"/api/moyu/play/{spec.id}/"
    if request.url.query:
        target = f"{target}?{request.url.query}"
    return RedirectResponse(url=target, status_code=307)


@router.api_route("/play/{game_id}/{file_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
def serve_moyu_asset(
    game_id: str,
    file_path: str,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> Response:
    try:
        spec = get_game_spec(game_id)
    except MoyuGameNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    normalized_req = (file_path or "").replace("\\", "/").strip().lstrip("/")
    if normalized_req.rsplit("/", 1)[-1].lower() in ("serviceworker.js", "sw.js"):
        return _kill_switch_service_worker_response()
    if "/" in spec.entry_path.lstrip("/") and normalized_req in ("", "index.html"):
        return _redirect_to_play_entry(spec, request.url.query)
    is_entry_request = not normalized_req or normalized_req.endswith("/") or normalized_req == spec.entry_path

    try:
        with repo_read_lock(spec.repo_id):
            _, target, is_html = resolve_game_asset(spec.id, file_path)
            entry_html: str | None = None
            if is_html and is_entry_request and request.method == "GET":
                entry_html = target.read_text(encoding="utf-8", errors="replace")
    except RepoNotSyncedError as exc:
        accept = request.headers.get("accept", "")
        if "text/html" in accept and (not file_path or file_path.endswith("/") or file_path.endswith(".html")):
            return _unsynced_html_response(spec.name, spec.source_url)
        raise HTTPException(
            status_code=503,
            detail={
                "code": "UPSTREAM_REPO_NOT_SYNCED",
                "message": "摸鱼合集外部仓库尚未同步，请管理员在任务管理中执行「摸鱼合集外部仓库更新」",
                "repo_id": spec.repo_id,
            },
        ) from exc
    except (RepoPathError, RepoFileNotFound) as exc:
        raise HTTPException(status_code=404, detail="Not Found") from exc
    except RepoError as exc:
        raise HTTPException(status_code=503, detail=exc.message) from exc

    if entry_html is not None:
        save_snapshot = get_game_save(db, user.id, spec.id)
        injected = inject_save_bridge(
            entry_html,
            game_id=spec.id,
            save_snapshot=save_snapshot,
            default_storage=dict(spec.default_storage) if spec.default_storage else None,
        )
        resp = HTMLResponse(content=injected)
        return _apply_game_headers(resp, is_html=True, private_no_store=True)

    response = FileResponse(target, media_type=_media_type_for(target))
    return _apply_game_headers(response, is_html=is_html)
