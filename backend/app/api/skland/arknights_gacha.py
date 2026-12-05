"""Private Arknights gacha import and analysis endpoints."""

from __future__ import annotations

import json
import secrets

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.api.skland.helpers import _member_or_404
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.ephemeral_kv import ephemeral_delete, ephemeral_get, ephemeral_set
from app.core.platform_deps import require_feature
from app.core.rate_limit import platform_limiter
from app.core.timeutil import ensure, now_naive
from app.models.arknights_gacha import (
    ArknightsGachaOfficialPull,
    ArknightsGachaProfile,
    ArknightsGachaPull,
    ArknightsGachaSyncState,
)
from app.models.member import Member
from app.models.skland import SklandBind
from app.models.user import User
from app.schemas.arknights_gacha import (
    ArknightsGachaConfirmOut,
    ArknightsGachaConfirmRequest,
    ArknightsGachaDeleteOut,
    ArknightsGachaDeleteRequest,
    ArknightsGachaPreviewOut,
    ArknightsGachaPreviewRequest,
    ArknightsGachaProfileOut,
    ArknightsGachaRolesOut,
    ArknightsGachaSummaryOut,
    ArknightsGachaSyncOut,
    ArknightsGachaSyncRequest,
)
from app.services.platform_features import is_feature_enabled
from app.services.skland.arknights_gacha import (
    MAX_EXPORT_BYTES,
    PREVIEW_TTL_SECONDS,
    ArknightsGachaImportError,
    ParsedGachaPull,
    build_gacha_summary,
    fetch_heybox_export,
    find_operator_ids,
    load_gacha_pulls,
    lock_gacha_profile,
    new_heybox_pulls,
    parse_heybox_export,
    pull_to_storage,
)
from app.services.skland.arknights_gacha_sync import GACHA_SYNC_FEATURE, load_gacha_sync_state
from app.services.skland.arknights_identity import is_joined_arknights_role
from app.services.skland.checkin import preview_roles
from app.services.skland.client import GAME_ARKNIGHTS, SklandApiError, SklandRole

router = APIRouter(
    tags=["skland"],
    dependencies=[Depends(require_feature("skland.arknights"))],
)


def _arknights_roles(db: Session, member: Member) -> list[SklandRole]:
    try:
        roles = preview_roles(db, member)
    except SklandApiError as exc:
        raise HTTPException(status_code=503, detail="无法读取森空岛角色，请检查绑定状态后重试") from exc
    return [role for role in roles if role.game_code == GAME_ARKNIGHTS]


def _role_for_uid(db: Session, user: User, uid: str) -> SklandRole:
    roles = _arknights_roles(db, _member_or_404(db, user))
    role = next((item for item in roles if item.uid == uid), None)
    if role is None:
        raise HTTPException(status_code=400, detail="所选 UID 不是当前绑定的明日方舟角色")
    return role


def _preview_key(user_id: int, preview_id: str) -> str:
    return f"arknights-gacha-import:{user_id}:{preview_id}"


@router.get("/arknights/gacha/roles", response_model=ArknightsGachaRolesOut)
def get_arknights_gacha_roles(
    response: Response,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    response.headers["Cache-Control"] = "private, no-store"
    member = db.scalar(
        select(Member).join(SklandBind, SklandBind.member_id == Member.id).where(Member.user_id == user.id)
    )
    if member is None:
        return ArknightsGachaRolesOut(bound=False, roles=[])
    return ArknightsGachaRolesOut(
        bound=True,
        roles=[
            ArknightsGachaProfileOut(uid=role.uid, role_name=role.role_name, channel_name=role.channel_name)
            for role in _arknights_roles(db, member)
        ],
    )


@router.post("/arknights/gacha/import-preview", response_model=ArknightsGachaPreviewOut)
def preview_arknights_gacha_import(
    payload: ArknightsGachaPreviewRequest,
    response: Response,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    platform_limiter.hit(f"arknights-gacha-preview:user:{user.id}", limit=10, window_sec=600)
    if (
        payload.data is not None
        and len(json.dumps(payload.data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > MAX_EXPORT_BYTES
    ):
        raise HTTPException(status_code=413, detail="JSON 导出文件不能超过 5 MB")
    role = _role_for_uid(db, user, payload.uid)
    try:
        exported = payload.data if payload.data is not None else fetch_heybox_export(payload.url or "")
        export_uid, pulls = parse_heybox_export(exported)
    except ArknightsGachaImportError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if export_uid != payload.uid:
        raise HTTPException(status_code=400, detail="导出记录 UID 与所选明日方舟角色不匹配")

    profile = (
        db.query(ArknightsGachaProfile)
        .filter(ArknightsGachaProfile.user_id == user.id, ArknightsGachaProfile.uid == payload.uid)
        .first()
    )
    new_pulls = len(new_heybox_pulls(db, profile, pulls))
    operator_ids, unknown_operators = find_operator_ids(db, pulls)
    stored_pulls = [pull_to_storage(pull, operator_ids.get(pull.operator_name)) for pull in pulls]
    preview_id = secrets.token_urlsafe(24)
    ephemeral_set(
        _preview_key(user.id, preview_id),
        json.dumps(
            {
                "user_id": user.id,
                "uid": payload.uid,
                "role_name": role.role_name,
                "channel_name": role.channel_name,
                "pulls": stored_pulls,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        ),
        ttl_sec=PREVIEW_TTL_SECONDS,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return ArknightsGachaPreviewOut(
        preview_id=preview_id,
        uid=payload.uid,
        role_name=role.role_name,
        channel_name=role.channel_name,
        total_pulls=len(pulls),
        new_pulls=new_pulls,
        duplicate_pulls=len(pulls) - new_pulls,
        first_gacha_ts=pulls[0].gacha_ts,
        last_gacha_ts=pulls[-1].gacha_ts,
        unknown_operators=unknown_operators,
    )


@router.post("/arknights/gacha/import-confirm", response_model=ArknightsGachaConfirmOut)
def confirm_arknights_gacha_import(
    payload: ArknightsGachaConfirmRequest,
    response: Response,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    value = ephemeral_get(_preview_key(user.id, payload.preview_id))
    if value is None:
        raise HTTPException(status_code=410, detail="导入预览已过期，请重新选择文件")
    try:
        preview = json.loads(value)
    except json.JSONDecodeError as exc:
        ephemeral_delete(_preview_key(user.id, payload.preview_id))
        raise HTTPException(status_code=410, detail="导入预览已失效，请重新选择文件") from exc
    if preview.get("user_id") != user.id or preview.get("uid") != payload.uid:
        raise HTTPException(status_code=400, detail="导入预览与所选角色不匹配")

    role = _role_for_uid(db, user, payload.uid)
    profile = lock_gacha_profile(db, user.id, payload.uid, create=True)
    if profile is None:
        raise HTTPException(status_code=500, detail="无法创建寻访档案")
    profile.role_name = role.role_name
    profile.channel_name = role.channel_name

    stored_pulls = preview.get("pulls", [])
    parsed = [
        ParsedGachaPull(**{key: value for key, value in pull.items() if key != "operator_id"}) for pull in stored_pulls
    ]
    pending = new_heybox_pulls(db, profile, parsed, current=True)
    rows = [
        ArknightsGachaPull(profile_id=profile.id, **pull)
        for pull in stored_pulls
        if (pull["gacha_ts"], pull["position"]) in pending
    ]
    db.add_all(rows)
    db.commit()
    ephemeral_delete(_preview_key(user.id, payload.preview_id))
    total_pulls = len(load_gacha_pulls(db, profile.id))
    response.headers["Cache-Control"] = "private, no-store"
    return ArknightsGachaConfirmOut(uid=payload.uid, imported_pulls=len(rows), total_pulls=total_pulls)


def _gacha_sync_enabled(db: Session) -> bool:
    return is_feature_enabled(db, GACHA_SYNC_FEATURE)


def _gacha_sync_status(
    db: Session, user: User, uid: str, profile: ArknightsGachaProfile | None
) -> ArknightsGachaSyncOut:
    state = db.get(ArknightsGachaSyncState, profile.id) if profile else None
    last_synced_at = int(ensure(state.last_synced_at).timestamp()) if state and state.last_synced_at else None
    member_id = db.scalar(select(Member.id).join(SklandBind).where(Member.user_id == user.id))
    if member_id is None or not is_joined_arknights_role(db, member_id, uid):
        status = "not_joined"
    elif not _gacha_sync_enabled(db):
        status = "disabled"
    else:
        status = state.status if state else "pending"
    return ArknightsGachaSyncOut(status=status, last_synced_at=last_synced_at)


@router.post("/arknights/gacha/sync", status_code=202, response_model=ArknightsGachaSyncOut)
def request_arknights_gacha_sync(
    payload: ArknightsGachaSyncRequest,
    response: Response,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    platform_limiter.hit(f"arknights-gacha-sync:user:{user.id}", limit=5, window_sec=600)
    if not _gacha_sync_enabled(db):
        raise HTTPException(status_code=503, detail="官网寻访同步当前未启用")
    member = _member_or_404(db, user)
    if not is_joined_arknights_role(db, member.id, payload.uid):
        raise HTTPException(status_code=400, detail="请先将该明日方舟角色加入本站")
    role = _role_for_uid(db, user, payload.uid)
    profile = lock_gacha_profile(db, user.id, payload.uid, create=True)
    if profile is None:
        raise HTTPException(status_code=500, detail="无法创建寻访档案")
    profile.role_name, profile.channel_name = role.role_name, role.channel_name
    state = load_gacha_sync_state(db, profile)
    last_synced_at = int(ensure(state.last_synced_at).timestamp()) if state.last_synced_at else None
    state.status = "pending"
    state.next_attempt_at = now_naive()
    db.commit()
    response.headers["Cache-Control"] = "private, no-store"
    return ArknightsGachaSyncOut(status="pending", last_synced_at=last_synced_at)


@router.get("/arknights/gacha/summary", response_model=ArknightsGachaSummaryOut)
def get_arknights_gacha_summary(
    response: Response,
    uid: str = Query(min_length=1, max_length=32, pattern=r"^[0-9A-Za-z_-]+$"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    profile = (
        db.query(ArknightsGachaProfile)
        .filter(ArknightsGachaProfile.user_id == user.id, ArknightsGachaProfile.uid == uid)
        .first()
    )
    response.headers["Cache-Control"] = "private, no-store"
    return {**build_gacha_summary(db, profile), "official_sync": _gacha_sync_status(db, user, uid, profile)}


@router.delete("/arknights/gacha", response_model=ArknightsGachaDeleteOut)
def delete_arknights_gacha_history(
    payload: ArknightsGachaDeleteRequest,
    response: Response,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    profile = lock_gacha_profile(db, user.id, payload.uid)
    deleted_pulls = 0
    if profile is not None:
        deleted_pulls = len(load_gacha_pulls(db, profile.id, current=True))
        for table in (ArknightsGachaPull, ArknightsGachaOfficialPull):
            db.execute(delete(table).where(table.profile_id == profile.id))
        state = load_gacha_sync_state(db, profile)
        state.status, state.last_synced_at, state.next_attempt_at, state.progress = "paused", None, None, {}
        db.commit()
    response.headers["Cache-Control"] = "private, no-store"
    return ArknightsGachaDeleteOut(uid=payload.uid, deleted_pulls=deleted_pulls)
