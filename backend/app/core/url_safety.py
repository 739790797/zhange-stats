"""外部链接协议安全白名单辅助。"""

from __future__ import annotations

from urllib.parse import urlparse

_SAFE_HTTP_SCHEMES = frozenset({"http", "https"})


def safe_http_url(raw: str | None) -> str:
    """仅放行合法的 http:// 或 https:// 外链；拒绝 javascript:/data:/控制字符/畸形 URL。"""
    if raw is None:
        return ""
    text = str(raw).strip()
    if not text:
        return ""
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in text):
        return ""
    try:
        parsed = urlparse(text)
    except ValueError:
        return ""
    if parsed.scheme.lower() not in _SAFE_HTTP_SCHEMES:
        return ""
    if not parsed.hostname:
        return ""
    try:
        _ = parsed.port
    except ValueError:
        return ""
    return text
