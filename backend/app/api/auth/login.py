from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session

from app.api.auth.helpers import (
    find_user_by_exact_email,
    find_user_by_exact_username,
    has_disallowed_auth_chars,
    normalize_auth_email,
    user_login_lock_key,
)
from app.api.auth.schemas import LoginRequest, SessionResponse
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.rate_limit import (
    auth_limiter,
    clear_login_failures,
    client_ip,
    ensure_login_not_locked,
    record_login_failure,
)
from app.core.security import bump_token_version, verify_login_password
from app.core.session_cookies import clear_session_cookies, issue_session
from app.models.user import User
from app.services.account_anonymize import user_is_anonymized

router = APIRouter()


@router.post("/login", response_model=SessionResponse)
def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> SessionResponse:
    ip = client_ip(request)
    account = body.username.strip()
    auth_limiter.hit(f"login:ip:{ip}", limit=20, window_sec=600)

    user: User | None = None
    lock_ident = account.lower()
    if not has_disallowed_auth_chars(account):
        if "@" in account:
            try:
                norm_email = normalize_auth_email(account)
            except HTTPException:
                norm_email = ""
            if norm_email:
                lock_ident = norm_email
                user = find_user_by_exact_email(db, norm_email)
        else:
            user = find_user_by_exact_username(db, account)
    if user is not None and user_is_anonymized(user):
        user = None
    # 已命中账号一律按规范 user.id 计锁，阻断换用户名/邮箱或排序规则变体绕过退避与 50 次锁号
    lock_key = user_login_lock_key(user) if user is not None else lock_ident
    ensure_login_not_locked(lock_key, ip)

    password_ok = verify_login_password(body.password, user.password_hash if user else None)
    if user is None or not password_ok:
        record_login_failure(lock_key, ip)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="账号或密码错误",
        )
    clear_login_failures(lock_key, ip)
    clear_login_failures(lock_ident, ip)
    if user.email and not user.email_verified:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="请先完成邮箱验证",
        )
    issue_session(response, request, user)
    return SessionResponse(message="登录成功")


@router.post("/logout")
def logout(request: Request, response: Response) -> dict:
    clear_session_cookies(response, request)
    return {"ok": True}


@router.post("/logout-all")
def logout_all(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    """作废本账号在所有设备上的登录（含当前），之后须重新登录。"""
    bump_token_version(user)
    db.commit()
    clear_session_cookies(response, request)
    return {"ok": True, "message": "已退出所有设备"}
