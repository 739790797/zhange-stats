"""明日方舟站内 PNG 只读取专用的本地图片仓。"""

from __future__ import annotations

import re
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import quote

from app.services.upstream_repos import (
    REPO_ARKNIGHTS_ASSETS,
    RepoError,
    RepoPathError,
    ensure_repo,
    repo_read_lock,
    resolve_repo_file,
)

ASSET_URL_PREFIX = "/api/skland/arknights/assets/"
_KINDS = frozenset({"avatar", "enemy", "item", "portrait", "skill", "skin"})
_PNG_NAME = re.compile(r"[A-Za-z0-9_.+#\[\]-]+\.png")
MAX_ASSET_BYTES = 8 * 1024 * 1024


def _valid_asset(kind: str, name: str) -> bool:
    return kind in _KINDS and len(name) <= 255 and ".." not in name and _PNG_NAME.fullmatch(name) is not None


def asset_url(kind: str, name: str) -> str | None:
    return f"{ASSET_URL_PREFIX}{kind}/{quote(name, safe='')}" if _valid_asset(kind, name) else None


def operator_avatar_url(char_id: str | None, provided: str | None = None) -> str | None:
    if provided and not provided.startswith(ASSET_URL_PREFIX):
        return provided
    return asset_url("avatar", f"{char_id}.png") if char_id else None


def skill_icon_url(icon_id: str) -> str | None:
    return asset_url("skill", f"skill_icon_{icon_id}.png")


@contextmanager
def _asset_path(kind: str, name: str) -> Iterator[Path]:
    if not _valid_asset(kind, name):
        raise RepoPathError("不是可读取的方舟图片路径")
    try:
        with repo_read_lock(REPO_ARKNIGHTS_ASSETS):
            root = ensure_repo(REPO_ARKNIGHTS_ASSETS)
            path = resolve_repo_file(REPO_ARKNIGHTS_ASSETS, f"{kind}/{name}")
            if path != root / kind / name:
                raise RepoPathError("图片路径不能通过链接重定向")
            yield path
    except RuntimeError as exc:
        raise RepoPathError("图片路径不能通过链接重定向") from exc


def asset_available(kind: str, name: str) -> bool:
    try:
        with _asset_path(kind, name):
            return True
    except (RepoError, OSError):
        return False


def read_asset_with_meta(
    kind: str,
    name: str,
    *,
    head_only: bool = False,
    if_none_match: str | None = None,
) -> tuple[bytes, int, str, bool]:
    """读取方舟 PNG 并返回 (bytes, size, etag, not_modified)，超限拒绝读取。"""
    with _asset_path(kind, name) as path:
        st = path.stat()
        size = int(st.st_size)
        if size > MAX_ASSET_BYTES:
            raise RepoError("图片文件超过大小限制")
        etag = f'W/"{size:x}-{st.st_mtime_ns:x}"'
        if if_none_match:
            candidates = {tag.strip() for tag in if_none_match.split(",") if tag.strip()}
            if "*" in candidates or etag in candidates or etag.removeprefix("W/") in candidates:
                return b"", size, etag, True
        if head_only:
            return b"", size, etag, False
        content = path.read_bytes()
        if len(content) > MAX_ASSET_BYTES:
            raise RepoError("图片文件超过大小限制")
        return content, len(content), etag, False


def read_asset(kind: str, name: str, *, head_only: bool = False) -> tuple[bytes, int]:
    content, size, _etag, _not_modified = read_asset_with_meta(kind, name, head_only=head_only)
    return content, size
