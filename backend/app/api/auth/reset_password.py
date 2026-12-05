from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session

from app.api.auth.helpers import (
    PURPOSE_RESET,
    _consume_register_challenge,
    _require_email_delivery,
    _upsert_register_challenge,
    find_user_by_exact_email,
    normalize_auth_email,
    user_login_lock_key,
)
from app.api.auth.schemas import (
    ResetPasswordRequest,
    ResetPasswordResponse,
    SendResetPasswordCodeRequest,
)
from app.core.database import get_db
from app.core.rate_limit import auth_limiter, clear_login_failures, client_ip
from app.core.security import bump_token_version, hash_password, verify_login_password
from app.services.auth_config import get_min_password_length
from app.services.email import NOTICE_NO_ACCOUNT_RESET
from app.services.password_policy import (
    PasswordPolicyError,
    invalidate_weak_password_cache,
    validate_password,
)

router = APIRouter()

_FUZZY_SEND_MSG = "若该邮箱可找回密码，验证码已发送"


@router.post("/send-reset-password-code", response_model=ResetPasswordResponse)
def send_reset_password_code(
    body: SendResetPasswordCodeRequest,
    request: Request,
    db: Session = Depends(get_db),
) -> ResetPasswordResponse:
    ip = client_ip(request)
    email = normalize_auth_email(body.email)
    auth_limiter.hit(f"reset-code:ip:{ip}", limit=10, window_sec=600)
    auth_limiter.hit(f"reset-code:email:{email}", limit=5, window_sec=600)

    _require_email_delivery(db)
    user = find_user_by_exact_email(db, email, verified_only=True)
    # 命中账号时只向库内规范 user.email 发码；未精确命中则只发「无此账号」提醒，响应与真账号一样
    target_email = normalize_auth_email(user.email) if user and user.email else email
    _, delivery = _upsert_register_challenge(
        db,
        target_email,
        purpose=PURPOSE_RESET,
        notice=None if user else NOTICE_NO_ACCOUNT_RESET,
    )
    msg = _FUZZY_SEND_MSG
    if delivery["mode"] == "log":
        msg = "验证码已输出到服务端日志（邮件未配置）"
    return ResetPasswordResponse(message=msg, email=email, delivery=delivery["mode"])


@router.post("/reset-password", response_model=ResetPasswordResponse)
def reset_password(
    body: ResetPasswordRequest,
    request: Request,
    db: Session = Depends(get_db),
) -> ResetPasswordResponse:
    ip = client_ip(request)
    email = normalize_auth_email(body.email)
    code = body.code.strip()
    auth_limiter.hit(f"reset-password:ip:{ip}", limit=10, window_sec=600)
    auth_limiter.hit(f"reset-password:email:{email}", limit=10, window_sec=600)

    min_length = get_min_password_length(db)
    try:
        new_password = validate_password(body.new_password, min_length=min_length)
    except PasswordPolicyError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # 先验码再查账号：没有验证码的人分不出邮箱是否已注册。之后的报错不提交，码留着可再试
    _consume_register_challenge(db, email, code, purpose=PURPOSE_RESET)
    user = find_user_by_exact_email(db, email, verified_only=True)
    if not user:
        raise HTTPException(status_code=400, detail="重置失败，请检查邮箱与验证码")
    try:
        validate_password(new_password, username=user.username, min_length=min_length)
    except PasswordPolicyError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if verify_login_password(new_password, user.password_hash):
        raise HTTPException(status_code=400, detail="新密码不能与当前密码相同")

    invalidate_weak_password_cache(user.password_hash)
    user.password_hash = hash_password(new_password)
    bump_token_version(user)
    db.commit()
    # 证明了邮箱归属：连同账号维度的失败计数一起清掉
    clear_login_failures(user_login_lock_key(user), ip, account_wide=True)
    clear_login_failures(email, ip, account_wide=True)
    clear_login_failures(user.username, ip, account_wide=True)
    return ResetPasswordResponse(message="密码已重置，请使用新密码登录", email=email)
