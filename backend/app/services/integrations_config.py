"""第三方集成密钥：config/integrations.json。"""

from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.core.file_config import read_json, write_json

INTEGRATIONS_KEY = "integrations"

# 只写不读：管理端响应恒为空串 + `<字段>_set`；保存时空/缺省保留原值，`clear_<字段>: true` 才清空。
SECRET_FIELDS = (
    "steam_api_key",
    "qq_app_key",
    "github_token",
)
# 长 token 回末 4 位方便认出是哪把。
HINTED_SECRET_FIELDS = frozenset(
    {
        "steam_api_key",
        "qq_app_key",
        "github_token",
    }
)
HINT_MIN_LENGTH = 16


def _defaults() -> dict[str, str]:
    return {
        "steam_api_key": "",
        "qq_app_id": "",
        "qq_app_key": "",
        "github_token": "",
    }


def _normalize(stored: dict[str, Any] | None) -> dict[str, str]:
    base = _defaults()
    if not isinstance(stored, dict):
        return base
    merged = dict(base)
    if stored.get("qq_app_id") is not None:
        merged["qq_app_id"] = str(stored.get("qq_app_id") or "").strip()
    for key in SECRET_FIELDS:
        if key not in stored or stored.get(key) is None:
            continue
        merged[key] = str(stored.get(key) or "").strip()
    return {
        "steam_api_key": merged.get("steam_api_key") or "",
        "qq_app_id": merged.get("qq_app_id") or "",
        "qq_app_key": merged.get("qq_app_key") or "",
        "github_token": merged.get("github_token") or "",
    }


_RETIRED_INTEGRATION_KEYS = (
    "steamcmd_username",
    "steamcmd_password",
    "steamcmd_guard_code",
    "steamcmd_path",
    "steamcmd_install_dir",
    "weblate_url",
    "weblate_project",
    "weblate_component",
    "weblate_token",
    "pelican_base_url",
    "pelican_client_token",
    "pelican_application_token",
    "pelican_server_uuid",
    "minecraft_rcon_host",
    "minecraft_rcon_port",
    "minecraft_rcon_password",
    "minecraft_public_host",
    "minecraft_public_port",
)


def load_integrations(_db: Session | None = None) -> dict[str, str]:
    raw = read_json("integrations")
    if isinstance(raw, dict) and any(key in raw for key in _RETIRED_INTEGRATION_KEYS):
        raw = {key: value for key, value in raw.items() if key not in _RETIRED_INTEGRATION_KEYS}
        write_json("integrations", raw)
    return _normalize(raw)


def save_integrations(_db: Session | None, payload: dict[str, Any]) -> dict[str, str]:
    stored = dict(load_integrations(_db))
    stored.pop("napcat_base_url", None)
    stored.pop("napcat_token", None)

    if "qq_app_id" in payload and payload.get("qq_app_id") is not None:
        stored["qq_app_id"] = str(payload.get("qq_app_id") or "").strip()

    for key in SECRET_FIELDS:
        if payload.get(f"clear_{key}"):
            stored[key] = ""
            continue
        value = payload.get(key)
        if value is not None and str(value).strip():
            stored[key] = str(value).strip()

    write_json("integrations", _normalize(stored))
    return load_integrations(_db)


def secret_hint(value: str) -> str:
    text = (value or "").strip()
    return text[-4:] if len(text) >= HINT_MIN_LENGTH else ""


def public_integrations(cfg: dict[str, str]) -> dict[str, Any]:
    values = {key: cfg.get(key) or "" for key in SECRET_FIELDS}
    qq_id = cfg.get("qq_app_id") or ""
    out: dict[str, Any] = {
        "qq_app_id": qq_id,
        "qq_configured": bool(qq_id and values["qq_app_key"]),
        "steam_configured": bool(values["steam_api_key"]),
        "github_configured": bool(values["github_token"]),
    }
    for key, value in values.items():
        out[key] = ""
        out[f"{key}_set"] = bool(value)
        if key in HINTED_SECRET_FIELDS:
            out[f"{key}_hint"] = secret_hint(value)
    return out


def get_steam_api_key(_db: Session | None = None) -> str:
    return load_integrations(_db).get("steam_api_key") or ""


def get_qq_credentials(_db: Session | None = None) -> tuple[str, str]:
    cfg = load_integrations(_db)
    return cfg.get("qq_app_id") or "", cfg.get("qq_app_key") or ""


def get_github_token(_db: Session | None = None) -> str:
    return load_integrations(_db).get("github_token") or ""
