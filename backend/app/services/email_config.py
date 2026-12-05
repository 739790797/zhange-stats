"""邮箱 SMTP 配置：config/email.json。"""

from __future__ import annotations

import ipaddress
from typing import Any

from sqlalchemy.orm import Session

from app.core.file_config import read_json, write_json

EMAIL_CONFIG_KEY = "email_smtp"

# 6 位数字码：有效期与可试次数共同决定猜中概率，配置里写多大都按这个封顶
MAX_CODE_EXPIRE_MINUTES = 30


def code_expire_minutes(cfg: dict[str, Any]) -> int:
    try:
        minutes = int(cfg.get("code_expire_minutes") or 15)
    except (TypeError, ValueError):
        minutes = 15
    return min(MAX_CODE_EXPIRE_MINUTES, max(1, minutes))


def _encryption_from_legacy(use_ssl: bool, starttls: bool) -> str:
    if use_ssl:
        return "SSL"
    if starttls:
        return "STARTTLS"
    return "NONE"


def _defaults() -> dict[str, Any]:
    return {
        "enabled": False,
        "smtp_user": "",
        "smtp_from": "",
        "smtp_password": "",
        "display_name": "",
        "smtp_host": "",
        "smtp_port": 465,
        "encryption": "SSL",
        "code_expire_minutes": 15,
    }


def _normalize(cfg: dict[str, Any]) -> dict[str, Any]:
    out = dict(cfg)
    if "encryption" not in out or not out.get("encryption"):
        out["encryption"] = _encryption_from_legacy(
            bool(out.get("smtp_use_ssl", True)),
            bool(out.get("smtp_starttls", False)),
        )
    enc = str(out["encryption"]).upper()
    if enc not in {"SSL", "STARTTLS", "NONE"}:
        enc = "SSL"
    out["encryption"] = enc
    out["enabled"] = bool(out.get("enabled", False))
    out["display_name"] = str(out.get("display_name") or "")
    out["smtp_user"] = str(out.get("smtp_user") or "")
    out["smtp_from"] = str(out.get("smtp_from") or "")
    out["smtp_host"] = str(out.get("smtp_host") or "")
    out["smtp_port"] = int(out.get("smtp_port") or 465)
    out["smtp_password"] = str(out.get("smtp_password") or "")
    out["code_expire_minutes"] = code_expire_minutes(out)
    return out


def load_email_config(_db: Session | None = None) -> dict[str, Any]:
    stored = read_json("email")
    if not stored:
        return _normalize(_defaults())
    return _normalize({**_defaults(), **stored})


def save_email_config(_db: Session | None, payload: dict[str, Any]) -> dict[str, Any]:
    """smtp_password 只写：空/缺省且 host/port 未变时保留原口令；变更 host/port 或 clear_smtp_password 时清空。"""
    current = load_email_config(_db)
    new_host = str(payload.get("smtp_host") or "").strip()
    new_port = int(payload.get("smtp_port") or 465)
    endpoint_changed = new_host.lower() != str(current.get("smtp_host") or "").strip().lower() or new_port != int(
        current.get("smtp_port") or 465
    )
    password = payload.get("smtp_password")
    if payload.get("clear_smtp_password"):
        password = ""
    elif password is None or str(password).strip() == "":
        password = "" if endpoint_changed else (current.get("smtp_password") or "")

    enc = str(payload.get("encryption") or "SSL").upper()
    if enc not in {"SSL", "STARTTLS", "NONE"}:
        enc = "SSL"

    data = _normalize(
        {
            "enabled": bool(payload.get("enabled", False)),
            "smtp_user": str(payload.get("smtp_user") or "").strip(),
            "smtp_from": str(payload.get("smtp_from") or "").strip(),
            "smtp_password": str(password),
            "display_name": str(payload.get("display_name") or "").strip(),
            "smtp_host": new_host,
            "smtp_port": new_port,
            "encryption": enc,
            "code_expire_minutes": int(payload.get("code_expire_minutes") or current.get("code_expire_minutes") or 15),
        }
    )
    write_json("email", data)
    return data


def resolve_mail_from(cfg: dict[str, Any]) -> str:
    mail_from = (cfg.get("smtp_from") or "").strip()
    if mail_from:
        return mail_from
    return (cfg.get("smtp_user") or "").strip()


def is_loopback_host(host: str) -> bool:
    """只认字面量 localhost 与回环 IP，不查 DNS：域名可能被 hosts / 解析指向别处。"""
    name = (host or "").strip().lower()
    if name.startswith("[") and name.endswith("]"):
        name = name[1:-1]
    if name == "localhost":
        return True
    try:
        ip = ipaddress.ip_address(name)
    except ValueError:
        return False
    mapped = getattr(ip, "ipv4_mapped", None)
    return ip.is_loopback or bool(mapped and mapped.is_loopback)


def plaintext_auth_error(host: str, encryption: str) -> str | None:
    """不加密时 SMTP AUTH 会把口令明文发出去，只放行本机中继。"""
    if str(encryption or "").upper() in {"SSL", "STARTTLS"} or is_loopback_host(host):
        return None
    return (
        "加密方式为「无」时只能连接本机 SMTP（localhost / 127.0.0.1 / ::1）；"
        "远程服务器请改用 SSL 或 STARTTLS，避免口令明文传输"
    )


def public_email_config(cfg: dict[str, Any]) -> dict[str, Any]:
    cfg = _normalize(cfg)
    pwd = str(cfg.get("smtp_password") or "")
    mail_from = resolve_mail_from(cfg)
    return {
        "enabled": bool(cfg.get("enabled")),
        "smtp_user": cfg.get("smtp_user") or "",
        "smtp_from": cfg.get("smtp_from") or "",
        "smtp_password": "",
        "smtp_password_set": bool(pwd),
        "display_name": cfg.get("display_name") or "",
        "smtp_host": cfg.get("smtp_host") or "",
        "smtp_port": int(cfg.get("smtp_port") or 465),
        "encryption": cfg.get("encryption") or "SSL",
        "code_expire_minutes": int(cfg.get("code_expire_minutes") or 15),
        "configured": bool(
            cfg.get("enabled")
            and cfg.get("smtp_host")
            and mail_from
            and pwd
            and not plaintext_auth_error(cfg["smtp_host"], cfg["encryption"])
        ),
    }
