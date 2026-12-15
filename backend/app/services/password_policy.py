"""口令强度：公共弱口令表 + 按安全策略校验。"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import verify_password
from app.models.user import User, UserRole

WEAK_PASSWORDS = frozenset(
    {
        "123456",
        "password",
        "admin",
        "admin123",
        "12345678",
        "qwerty",
        "zhange",
        "zhange123",
    }
)

_DEFAULT_MIN_LENGTH = 8
# bcrypt 只取前 72 字节，超出部分静默丢弃；设置口令时直接拒绝，免得用户以为长口令全部生效。
MAX_PASSWORD_BYTES = 72


class PasswordPolicyError(ValueError):
    """口令不符合策略。"""


def is_weak_password(
    password: str,
    *,
    username: str | None = None,
    min_length: int = _DEFAULT_MIN_LENGTH,
) -> bool:
    try:
        validate_password(password, username=username, min_length=min_length)
    except PasswordPolicyError:
        return True
    return False


def validate_password(
    password: str,
    *,
    username: str | None = None,
    min_length: int = _DEFAULT_MIN_LENGTH,
) -> str:
    """原样返回口令（不去首尾空白，存的就是用户输入的）；不合规则抛 PasswordPolicyError。"""
    pwd = password or ""
    core = pwd.strip()
    min_len = max(1, int(min_length))
    if not core:
        raise PasswordPolicyError("请设置密码")
    if "\x00" in pwd:
        raise PasswordPolicyError("密码不能包含空字符")
    if len(pwd.encode("utf-8")) > MAX_PASSWORD_BYTES:
        raise PasswordPolicyError(
            f"密码过长：最多 {MAX_PASSWORD_BYTES} 字节（字母、数字、符号各占 1 字节，汉字约 3 字节）"
        )
    if len(pwd) < min_len:
        raise PasswordPolicyError(f"密码至少 {min_len} 位")
    if core.lower() in WEAK_PASSWORDS:
        raise PasswordPolicyError("密码过于简单，请更换")
    if username and core == username.strip():
        raise PasswordPolicyError("密码不能与用户名相同")
    return pwd


_WEAK_HASH_CACHE: dict[str, bool] = {}


def password_matches_weak_list(
    password_hash: str,
    *,
    username: str | None = None,
) -> bool:
    """对已存哈希做弱口令字典探测（启动体检 / 显式检查用；bcrypt 很慢，勿放热路径）。"""
    cache_key = f"{password_hash}\0{username or ''}"
    cached = _WEAK_HASH_CACHE.get(cache_key)
    if cached is not None:
        return cached

    candidates = set(WEAK_PASSWORDS)
    if username:
        candidates.add(username)
    matched = False
    for candidate in candidates:
        try:
            if verify_password(candidate, password_hash):
                matched = True
                break
        except Exception:  # noqa: BLE001 — 损坏哈希等
            continue
    _WEAK_HASH_CACHE[cache_key] = matched
    return matched


def invalidate_weak_password_cache(password_hash: str | None = None) -> None:
    if not password_hash:
        _WEAK_HASH_CACHE.clear()
        return
    drop = [k for k in _WEAK_HASH_CACHE if k.startswith(f"{password_hash}\0")]
    for k in drop:
        _WEAK_HASH_CACHE.pop(k, None)


def list_admins_with_weak_password(db: Session) -> list[User]:
    weak: list[User] = []
    admins = db.scalars(select(User).where(User.role == UserRole.admin)).all()
    for user in admins:
        if not user.password_hash:
            weak.append(user)
            continue
        if password_matches_weak_list(user.password_hash, username=user.username):
            weak.append(user)
    return weak
