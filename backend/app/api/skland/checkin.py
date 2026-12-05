"""森空岛：绑定状态、签到、绑定/解绑。"""

from __future__ import annotations

import logging

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from sqlalchemy.orm import Session

from app.api.platform_checkin import (
    apply_role_membership_replace,
    apply_role_pref_update,
    build_checkin_response,
    build_checkin_status,
    build_role_membership_tree,
    role_keys_from_now_body,
)
from app.api.skland.helpers import _member_or_404
from app.core.database import get_db
from app.core.deps import get_current_user, require_user_member
from app.core.platform_deps import require_feature
from app.core.rate_limit import client_ip, platform_limiter
from app.models.member import Member
from app.models.user import User
from app.schemas import (
    CheckinNowBody,
    CheckinRolePrefUpdate,
    RoleMembershipReplaceBody,
    RoleMembershipTreeOut,
    SklandBindPasswordRequest,
    SklandBindRequest,
    SklandBindSmsRequest,
    SklandBindSmsSendRequest,
    SklandBindSmsSendResponse,
    SklandBindUpdate,
    SklandCheckinResponse,
    SklandCheckinResultItem,
    SklandQrPollResponse,
    SklandQrStartResponse,
    SklandRoleOut,
    SklandStatusOut,
)
from app.services.skland.checkin import (
    bind_skland,
    bind_skland_with_password,
    bind_skland_with_sms,
    get_bind_for_member,
    preview_roles,
    query_today_for_bind,
    run_checkin_for_member,
    send_skland_sms,
    unbind_skland,
)
from app.services.skland.client import SklandApiError
from app.services.skland.qr import poll_qr_bind, start_qr_bind

logger = logging.getLogger(__name__)
router = APIRouter(tags=["skland"])


def _status_out(db: Session, member: Member, *, include_roles: bool, force: bool) -> SklandStatusOut:
    bind = get_bind_for_member(db, member.id)

    def _ser_role(r: object) -> SklandRoleOut:
        return SklandRoleOut(
            game_code=r.game_code,  # type: ignore[attr-defined]
            game_name=r.game_name,  # type: ignore[attr-defined]
            uid=r.uid,  # type: ignore[attr-defined]
            role_name=r.role_name,  # type: ignore[attr-defined]
            channel_name=r.channel_name,  # type: ignore[attr-defined]
            channel_master_id=getattr(r, "channel_master_id", None),
        )

    return build_checkin_status(
        db=db,
        member=member,
        bind=bind,
        status_cls=SklandStatusOut,
        role_cls=SklandRoleOut,
        result_cls=SklandCheckinResultItem,
        query_today=query_today_for_bind,
        preview_roles=preview_roles,
        api_error_cls=SklandApiError,
        include_roles=include_roles,
        force=force,
        serialize_role=_ser_role,
        soft_roles_on_none_ok=True,
        role_pref_platform="skland",
    )


@router.get("/status", response_model=SklandStatusOut)
def skland_status(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
    member: Member = Depends(require_user_member),
    include_roles: bool = Query(default=True),
    force: bool = Query(
        default=True,
        description="展示路径默认回源官方；传 false 仅供内部/排障读今日 logs",
    ),
):
    _ = user
    return _status_out(db, member, include_roles=include_roles, force=force)


@router.post("/bind", response_model=SklandStatusOut)
def skland_bind(
    payload: SklandBindRequest,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    member = _member_or_404(db, user)
    ip = client_ip(request)
    platform_limiter.hit(f"skland-bind:ip:{ip}", limit=20, window_sec=600)
    platform_limiter.hit(f"skland-bind:uid:{user.id}", limit=10, window_sec=600)
    try:
        bind_skland(db, member, payload.token)
    except SklandApiError as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc
    return _status_out(db, member, include_roles=True, force=True)


@router.post("/bind/password", response_model=SklandStatusOut)
def skland_bind_password(
    payload: SklandBindPasswordRequest,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    member = _member_or_404(db, user)
    ip = client_ip(request)
    platform_limiter.hit(f"skland-bind:ip:{ip}", limit=20, window_sec=600)
    platform_limiter.hit(f"skland-bind:uid:{user.id}", limit=10, window_sec=600)
    try:
        bind_skland_with_password(db, member, payload.phone, payload.password)
    except SklandApiError as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc
    return _status_out(db, member, include_roles=True, force=True)


@router.post("/bind/sms/send", response_model=SklandBindSmsSendResponse)
def skland_bind_sms_send(
    payload: SklandBindSmsSendRequest,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    _member_or_404(db, user)
    ip = client_ip(request)
    platform_limiter.hit(f"skland-sms:ip:{ip}", limit=10, window_sec=600)
    platform_limiter.hit(f"skland-sms:uid:{user.id}", limit=5, window_sec=600)
    platform_limiter.hit(f"skland-sms:phone:{payload.phone.strip()}", limit=5, window_sec=600)
    try:
        send_skland_sms(payload.phone)
    except SklandApiError as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc
    return SklandBindSmsSendResponse()


@router.post("/bind/sms", response_model=SklandStatusOut)
def skland_bind_sms(
    payload: SklandBindSmsRequest,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    member = _member_or_404(db, user)
    ip = client_ip(request)
    platform_limiter.hit(f"skland-bind:ip:{ip}", limit=20, window_sec=600)
    platform_limiter.hit(f"skland-bind:uid:{user.id}", limit=10, window_sec=600)
    try:
        bind_skland_with_sms(db, member, payload.phone, payload.code)
    except SklandApiError as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc
    return _status_out(db, member, include_roles=True, force=True)


@router.post("/qr/start", response_model=SklandQrStartResponse)
def skland_qr_start(
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    member = _member_or_404(db, user)
    ip = client_ip(request)
    platform_limiter.hit(f"skland-qr-start:ip:{ip}", limit=20, window_sec=300)
    platform_limiter.hit(f"skland-qr-start:uid:{user.id}", limit=10, window_sec=300)
    try:
        out = start_qr_bind(user_id=user.id, member=member)
    except SklandApiError as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc
    except Exception as exc:  # noqa: BLE001
        logger.exception("skland qr start failed user_id=%s", user.id)
        raise HTTPException(status_code=500, detail="生成二维码失败，请稍后重试") from exc
    return SklandQrStartResponse(**out)


@router.get("/qr/poll", response_model=SklandQrPollResponse)
def skland_qr_poll(
    request: Request,
    scan_id: str = Query(min_length=4, max_length=128),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    member = _member_or_404(db, user)
    ip = client_ip(request)
    platform_limiter.hit(f"skland-qr-poll:ip:{ip}", limit=240, window_sec=300)
    platform_limiter.hit(f"skland-qr-poll:uid:{user.id}", limit=120, window_sec=300)
    try:
        out = poll_qr_bind(db, user_id=user.id, member=member, scan_id=scan_id)
    except SklandApiError as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc

    if out.get("status") == "ok":
        status = _status_out(db, member, include_roles=True, force=False)
        return SklandQrPollResponse(
            status="ok",
            message=str(out.get("message") or "扫码绑定成功"),
            bound=status.bound,
            auto_checkin=status.auto_checkin,
            roles=status.roles,
        )

    return SklandQrPollResponse(
        status=str(out.get("status") or "error"),
        message=str(out.get("message") or ""),
    )


@router.delete("/bind", response_model=SklandStatusOut)
def skland_unbind(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    member = _member_or_404(db, user)
    unbind_skland(db, member)
    return SklandStatusOut(bound=False)


@router.patch(
    "/bind",
    response_model=SklandStatusOut,
    dependencies=[Depends(require_feature("skland.checkin"))],
)
def skland_update_bind(
    payload: SklandBindUpdate,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    member = _member_or_404(db, user)
    try:
        from app.services.skland.checkin import update_bind_prefs

        update_bind_prefs(
            db,
            member,
            auto_checkin=payload.auto_checkin,
            checkin_hour=payload.checkin_hour,
            checkin_minute=payload.checkin_minute,
        )
    except SklandApiError as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc
    return _status_out(db, member, include_roles=False, force=False)


@router.patch(
    "/role-prefs",
    response_model=SklandStatusOut,
    dependencies=[Depends(require_feature("skland.checkin"))],
)
def skland_update_role_pref(
    payload: CheckinRolePrefUpdate,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    member = _member_or_404(db, user)
    bind = get_bind_for_member(db, member.id)
    if bind is None:
        raise HTTPException(status_code=400, detail="尚未绑定森空岛")
    from app.services.checkin.role_prefs import PLATFORM_SKLAND

    apply_role_pref_update(
        db=db,
        platform=PLATFORM_SKLAND,
        member_id=member.id,
        bind=bind,
        payload=payload,
    )
    return _status_out(db, member, include_roles=False, force=False)


@router.get(
    "/role-tree",
    response_model=RoleMembershipTreeOut,
    dependencies=[Depends(require_feature("skland.checkin"))],
)
def skland_role_tree(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    member = _member_or_404(db, user)
    bind = get_bind_for_member(db, member.id)
    if bind is None:
        raise HTTPException(status_code=400, detail="尚未绑定森空岛")
    from app.services.checkin.role_prefs import PLATFORM_SKLAND
    from app.services.skland.client import SklandApiError

    return build_role_membership_tree(
        db=db,
        platform=PLATFORM_SKLAND,
        member_id=member.id,
        bind=bind,
        preview_roles=preview_roles,
        member=member,
        api_error_cls=SklandApiError,
    )


@router.put(
    "/role-memberships",
    response_model=SklandStatusOut,
    dependencies=[Depends(require_feature("skland.checkin"))],
)
def skland_replace_role_memberships(
    body: RoleMembershipReplaceBody,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    member = _member_or_404(db, user)
    bind = get_bind_for_member(db, member.id)
    if bind is None:
        raise HTTPException(status_code=400, detail="尚未绑定森空岛")
    from app.services.checkin.role_prefs import PLATFORM_SKLAND

    apply_role_membership_replace(
        db=db,
        platform=PLATFORM_SKLAND,
        member_id=member.id,
        bind=bind,
        body=body,
    )
    return _status_out(db, member, include_roles=False, force=False)


@router.post(
    "/checkin",
    response_model=SklandCheckinResponse,
    dependencies=[Depends(require_feature("skland.checkin"))],
)
def skland_checkin_now(
    body: CheckinNowBody | None = Body(default=None),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    member = _member_or_404(db, user)
    platform_limiter.hit(f"skland-checkin:mid:{member.id}", limit=10, window_sec=300)
    role_keys = role_keys_from_now_body(body)
    try:
        out = run_checkin_for_member(db, member, force=True, role_keys=role_keys)
    except SklandApiError as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc
    return build_checkin_response(
        out=out,
        response_cls=SklandCheckinResponse,
        result_cls=SklandCheckinResultItem,
    )
