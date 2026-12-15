"""登录会话与安全策略：config/auth.json。"""

from __future__ import annotations

from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.file_config import read_json, write_json
from app.core.security import MAX_ACCESS_TOKEN_MINUTES, bump_token_version
from app.models.user import User, UserRole

AUTH_CONFIG_KEY = "auth_session"
_DEFAULT_EXPIRE_MINUTES = 60 * 24
_MIN_EXPIRE = 5
_MAX_EXPIRE = MAX_ACCESS_TOKEN_MINUTES
_DEFAULT_MIN_PASSWORD_LENGTH = 8
_MIN_PASSWORD_LENGTH = 6
_MAX_PASSWORD_LENGTH = 72


def _clamp_expire(value: Any, default: int = _DEFAULT_EXPIRE_MINUTES) -> int:
    try:
        minutes = int(value)
    except (TypeError, ValueError):
        return default
    return max(_MIN_EXPIRE, min(_MAX_EXPIRE, minutes))


def _clamp_min_password_length(value: Any, default: int = _DEFAULT_MIN_PASSWORD_LENGTH) -> int:
    try:
        length = int(value)
    except (TypeError, ValueError):
        return default
    return max(_MIN_PASSWORD_LENGTH, min(_MAX_PASSWORD_LENGTH, length))


def _as_optional_bool(value: Any) -> bool | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    text = str(value).strip().lower()
    if text in ("", "null", "none"):
        return None
    if text in ("1", "true", "yes", "on"):
        return True
    if text in ("0", "false", "no", "off"):
        return False
    return None


def _defaults() -> dict[str, Any]:
    return {
        "access_token_expire_minutes": _DEFAULT_EXPIRE_MINUTES,
        "min_password_length": _DEFAULT_MIN_PASSWORD_LENGTH,
        "reject_weak_admin_password": None,
        "enforce_single_admin": False,
        "icp_beian_no": "",
    }


def load_auth_config(_db: Session | None = None) -> dict[str, Any]:
    base = _defaults()
    stored = read_json("auth") or {}
    if "access_token_expire_minutes" in stored and stored["access_token_expire_minutes"] is not None:
        base["access_token_expire_minutes"] = _clamp_expire(
            stored["access_token_expire_minutes"],
            base["access_token_expire_minutes"],
        )
    if "min_password_length" in stored and stored["min_password_length"] is not None:
        base["min_password_length"] = _clamp_min_password_length(
            stored["min_password_length"],
            base["min_password_length"],
        )
    if "reject_weak_admin_password" in stored:
        base["reject_weak_admin_password"] = _as_optional_bool(stored.get("reject_weak_admin_password"))
    if "enforce_single_admin" in stored and stored["enforce_single_admin"] is not None:
        base["enforce_single_admin"] = bool(stored["enforce_single_admin"])
    if "icp_beian_no" in stored:
        from app.services.site_config import normalize_icp_beian_no

        base["icp_beian_no"] = normalize_icp_beian_no(stored.get("icp_beian_no"))
    return base


def save_auth_config(_db: Session | None, payload: dict[str, Any]) -> dict[str, Any]:
    current = load_auth_config(_db)

    minutes = payload.get("access_token_expire_minutes")
    if minutes is None:
        minutes = current["access_token_expire_minutes"]

    min_len = payload.get("min_password_length")
    if min_len is None:
        min_len = current["min_password_length"]

    if "reject_weak_admin_password" in payload:
        reject = _as_optional_bool(payload.get("reject_weak_admin_password"))
    else:
        reject = current.get("reject_weak_admin_password")

    if "enforce_single_admin" in payload and payload["enforce_single_admin"] is not None:
        enforce = bool(payload["enforce_single_admin"])
    else:
        enforce = bool(current.get("enforce_single_admin"))

    icp = current.get("icp_beian_no") or ""
    if "icp_beian_no" in payload:
        from app.services.site_config import normalize_icp_beian_no

        icp = normalize_icp_beian_no(payload.get("icp_beian_no"))

    data = {
        "access_token_expire_minutes": _clamp_expire(minutes, current["access_token_expire_minutes"]),
        "min_password_length": _clamp_min_password_length(min_len, current["min_password_length"]),
        "reject_weak_admin_password": reject,
        "enforce_single_admin": enforce,
        "icp_beian_no": icp,
    }
    write_json("auth", data)
    return data


def effective_reject_weak_admin_password(
    cfg: dict[str, Any] | None = None,
    *,
    production: bool | None = None,
) -> bool:
    """production 缺省按当前 APP_ENV；切换环境前的预检传 True，按生产口径算默认值。"""
    settings = get_settings()
    if cfg is None:
        reject = None
    else:
        reject = _as_optional_bool(cfg.get("reject_weak_admin_password"))
    if reject is not None:
        return reject
    if settings.REJECT_WEAK_ADMIN_PASSWORD is not None:
        return bool(settings.REJECT_WEAK_ADMIN_PASSWORD)
    return settings.is_production if production is None else production


def public_auth_config(
    cfg: dict[str, Any],
    *,
    db: Session | None = None,
    check_weak_passwords: bool = False,
) -> dict[str, Any]:
    minutes = int(cfg.get("access_token_expire_minutes") or _DEFAULT_EXPIRE_MINUTES)
    days = round(minutes / (60 * 24), 2)
    reject_effective = effective_reject_weak_admin_password(cfg)
    out: dict[str, Any] = {
        "access_token_expire_minutes": minutes,
        "access_token_expire_days": days,
        "min_password_length": _clamp_min_password_length(cfg.get("min_password_length"), _DEFAULT_MIN_PASSWORD_LENGTH),
        "reject_weak_admin_password": _as_optional_bool(cfg.get("reject_weak_admin_password")),
        "reject_weak_admin_password_effective": reject_effective,
        "enforce_single_admin": bool(cfg.get("enforce_single_admin")),
        "app_env": get_settings().APP_ENV,
        "is_production": get_settings().is_production,
    }
    if db is not None:
        admins = db.scalars(select(User).where(User.role == UserRole.admin).order_by(User.id.asc())).all()
        weak_ids: set[int] = set()
        if check_weak_passwords:
            from app.services.password_policy import list_admins_with_weak_password

            weak_ids = {u.id for u in list_admins_with_weak_password(db)}
        out["admins"] = [
            {
                "id": u.id,
                "username": u.username,
                "display_name": u.display_name,
                "email": u.email,
                "weak_password": (u.id in weak_ids) if check_weak_passwords else False,
            }
            for u in admins
        ]
        out["weak_password_checked"] = check_weak_passwords
    return out


def get_access_token_expire_minutes(_db: Session | None = None) -> int:
    return int(load_auth_config(_db)["access_token_expire_minutes"])


def get_min_password_length(_db: Session | None = None) -> int:
    return _clamp_min_password_length(
        load_auth_config(_db).get("min_password_length"),
        _DEFAULT_MIN_PASSWORD_LENGTH,
    )


def lock_admin_ids(db: Session) -> list[int]:
    """锁住全部管理员行再返回其 id（SELECT … FOR UPDATE）。

    降级 / 注销管理员前调用：两笔并发的「各降对方」第二笔会等第一笔提交后读到新状态，
    不会都看到「还有别的管理员」而把管理员清零。SQLite 无行锁，但写事务本就串行。
    """
    rows = db.scalars(
        select(User.id)
        .where(User.role == UserRole.admin, User.anonymized_at.is_(None))
        .order_by(User.id.asc())
        .with_for_update()
    ).all()
    return [int(uid) for uid in rows]


def admins_remaining(db: Session) -> int:
    """本事务内（含未提交改动）还剩几名管理员；改完角色后复核用。"""
    db.flush()
    return int(
        db.scalar(
            select(func.count()).select_from(User).where(User.role == UserRole.admin, User.anonymized_at.is_(None))
        )
        or 0
    )


def enforce_single_admin_if_needed(
    db: Session,
    *,
    keep_user_id: int | None = None,
) -> None:
    cfg = load_auth_config(db)
    if not cfg.get("enforce_single_admin"):
        return
    # 生产 SessionLocal(autoflush=False) 下，先 flush 待提交的角色变更，再加行锁查询活跃管理员
    db.flush()
    admins = db.scalars(
        select(User)
        .where(User.role == UserRole.admin, User.anonymized_at.is_(None))
        .order_by(User.id.asc())
        .with_for_update()
    ).all()
    if len(admins) <= 1:
        return
    keeper_id = keep_user_id
    if keeper_id is None or not any(u.id == keeper_id for u in admins):
        keeper_id = admins[0].id
    for user in admins:
        if user.id != keeper_id:
            user.apply_role(UserRole.user)
            bump_token_version(user)
