"""米游社绑定与每日签到编排。"""

from __future__ import annotations

import hashlib
import json
import logging
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.crypto_secret import decrypt_secret, encrypt_secret
from app.core.timeutil import now_naive
from app.models.member import Member
from app.models.mihoyo import MihoyoAttendanceRaw, MihoyoBind, MihoyoCheckinLog
from app.services.checkin.adapter import (
    CheckinAdapterBase,
    CheckinRunOutcome,
    SkipPolicy,
)
from app.services.checkin.binding import after_bind, unbind_member
from app.services.checkin.common import CheckinResult, is_success_status
from app.services.checkin.credentials import (
    StoredCreds,
    refresh_creds_locked,
    store_creds_if_changed,
)
from app.services.checkin.orchestrator import (
    query_today_for_bind as _orch_query_today,
)
from app.services.checkin.orchestrator import (
    run_checkin_for_bind as _orch_run_checkin,
)
from app.services.checkin.role_prefs import PLATFORM_MIHOYO, RoleKey
from app.services.mihoyo.attendance import (
    CALENDAR_GAME_CODES,
    GAME_CODE,
    _bbs_uid,
    query_today_all as mihoyo_query_today_all,
    run_all_checkins,
    sort_mihoyo_results,
)
from app.services.mihoyo.auth import (
    MihoyoNeedGeetest,
    login_with_password,
    login_with_sms,
    send_login_sms,
)
from app.services.mihoyo.client import (
    MihoyoApiError,
    MihoyoCredentials,
    exchange_goods,
    friendly_error_message,
    get_points_balance,
    list_exchange_goods,
    list_game_roles,
    list_points_logs,
    mask_account,
)

logger = logging.getLogger(__name__)

JOB_KEY = "mihoyo_checkin"


def get_bind_for_member(db: Session, member_id: int) -> MihoyoBind | None:
    return db.scalars(select(MihoyoBind).where(MihoyoBind.member_id == member_id)).one_or_none()


def _load_creds(bind: MihoyoBind) -> MihoyoCredentials:
    raw = decrypt_secret(bind.credentials_enc)
    if not raw:
        raise MihoyoApiError("凭证已损坏，请重新绑定")
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise MihoyoApiError("凭证格式无效，请重新绑定") from exc
    if not isinstance(payload, dict):
        raise MihoyoApiError("凭证格式无效，请重新绑定")
    return MihoyoCredentials.from_dict(payload)


def _creds_columns(creds: MihoyoCredentials) -> dict[str, Any]:
    return {"phone_mask": mask_account(creds.stuid or creds.ltuid) or creds.nickname}


def _account_key_from_creds(creds: MihoyoCredentials) -> str | None:
    """用稳定 UID 区分米游社账号，不把可轮换的 Cookie 写进签到日志。"""
    ids = {value.strip() for value in (creds.stuid, creds.ltuid, creds.account_id) if value and value.strip()}
    if len(ids) != 1 or "-" in ids:
        return None
    uid = ids.pop()
    return hashlib.sha256(f"mihoyo:{uid}".encode("utf-8")).hexdigest()


def _save_creds(bind: MihoyoBind, creds: MihoyoCredentials) -> None:
    bind.credentials_enc = encrypt_secret(json.dumps(creds.to_dict(), ensure_ascii=False))
    bind.phone_mask = _creds_columns(creds)["phone_mask"]
    bind.updated_at = now_naive()


def _store_creds(db: Session, bind: MihoyoBind, stored: StoredCreds[MihoyoCredentials]) -> None:
    """接口内 cookie_token 过期会原地换新（call_with_cookie_refresh），用完写回。"""
    store_creds_if_changed(db, bind, stored, extra=_creds_columns(stored.creds))


def bind_member_with_creds(db: Session, member: Member, creds: MihoyoCredentials) -> MihoyoBind:
    bind = get_bind_for_member(db, member.id)
    if bind is None:
        bind = MihoyoBind(member_id=member.id, credentials_enc="", auto_checkin=False)
        db.add(bind)
    _save_creds(bind, creds)
    db.commit()
    db.refresh(bind)
    after_bind(mihoyo_adapter, db, bind)
    return bind


def bind_member_with_sms(db: Session, member: Member, phone: str, captcha: str) -> MihoyoBind:
    return bind_member_with_creds(db, member, login_with_sms(phone, captcha))


def bind_member_with_password(
    db: Session,
    member: Member,
    account: str,
    password: str,
    *,
    geetest: str | None = None,
    mmt_key: str | None = None,
) -> MihoyoBind:
    return bind_member_with_creds(
        db,
        member,
        login_with_password(account, password, geetest=geetest, mmt_key=mmt_key),
    )


def send_sms_for_bind(
    phone: str,
    *,
    geetest: str | None = None,
    mmt_key: str | None = None,
) -> dict[str, Any]:
    try:
        return send_login_sms(phone, geetest=geetest, mmt_key=mmt_key)
    except MihoyoNeedGeetest as exc:
        return {
            "ok": False,
            "need_geetest": True,
            "captcha_id": exc.captcha_id,
            "mmt_key": exc.mmt_key,
            "message": exc.message,
        }


def unbind_mihoyo(db: Session, member: Member) -> None:
    unbind_member(mihoyo_adapter, db, member.id)


def update_bind_prefs(
    db: Session,
    member: Member,
    *,
    auto_checkin: bool | None = None,
    checkin_hour: int | None = None,
    checkin_minute: int | None = None,
) -> MihoyoBind:
    from app.services.checkin.schedule import clamp_checkin_hour, clamp_checkin_minute

    bind = get_bind_for_member(db, member.id)
    if bind is None:
        raise MihoyoApiError("尚未绑定米游社")
    if auto_checkin is not None:
        bind.auto_checkin = bool(auto_checkin)
    if checkin_hour is not None:
        bind.checkin_hour = clamp_checkin_hour(checkin_hour)
    if checkin_minute is not None:
        bind.checkin_minute = clamp_checkin_minute(checkin_minute)
    bind.updated_at = now_naive()
    db.commit()
    db.refresh(bind)
    return bind


def _session_for_bind(db: Session, bind: MihoyoBind) -> StoredCreds[MihoyoCredentials]:
    from app.services.mihoyo.client import ensure_session

    return refresh_creds_locked(
        db,
        bind,
        platform=PLATFORM_MIHOYO,
        load=_load_creds,
        refresh=ensure_session,
        extra=_creds_columns,
    )


def preview_roles(db: Session, member: Member) -> list[dict[str, str]]:
    bind = get_bind_for_member(db, member.id)
    if bind is None:
        raise MihoyoApiError("尚未绑定米游社")
    stored = _session_for_bind(db, bind)
    working = stored.creds
    roles: list[dict[str, str]] = [
        {
            "game_code": GAME_CODE,
            "game_name": "米游社",
            "uid": _bbs_uid(working),
            "role_name": working.nickname or mask_account(working.stuid) or "社区账号",
            "channel_name": "社区",
        }
    ]
    try:
        game_roles = list_game_roles(working)
    except MihoyoApiError as exc:
        logger.warning("mihoyo preview_roles list_game_roles: %s", exc.message)
        game_roles = []
    _store_creds(db, bind, stored)
    db.commit()
    for role in game_roles:
        roles.append(
            {
                "game_code": role.game_code,
                "game_name": role.game_name,
                "uid": role.role_uid,
                "role_name": role.role_name,
                "channel_name": role.channel_name,
            }
        )
    return roles


def fetch_exchange_shop(db: Session, member: Member) -> dict[str, Any]:
    bind = get_bind_for_member(db, member.id)
    if bind is None:
        raise MihoyoApiError("尚未绑定米游社")
    stored = _session_for_bind(db, bind)
    working = stored.creds
    items = list_exchange_goods(working)
    points = get_points_balance(working)
    roles = []
    try:
        for role in list_game_roles(working):
            roles.append(
                {
                    "game_biz": role.game_biz,
                    "game_code": role.game_code,
                    "game_name": role.game_name,
                    "role_uid": role.role_uid,
                    "role_name": role.role_name,
                    "region": role.region,
                    "channel_name": role.channel_name,
                }
            )
    except MihoyoApiError as exc:
        logger.warning("mihoyo exchange list_game_roles failed: %s", exc.message)
    _store_creds(db, bind, stored)
    db.commit()
    return {
        "points": points,
        "items": [item.to_dict() for item in items],
        "roles": roles,
    }


def run_exchange_for_member(
    db: Session,
    member: Member,
    *,
    goods_id: str,
    game_biz: str = "",
    region: str = "",
    role_uid: str = "",
) -> dict[str, Any]:
    bind = get_bind_for_member(db, member.id)
    if bind is None:
        raise MihoyoApiError("尚未绑定米游社")
    stored = _session_for_bind(db, bind)
    working = stored.creds
    shop = {i.goods_id: i for i in list_exchange_goods(working)}
    target = shop.get(str(goods_id).strip())
    if target is None:
        raise MihoyoApiError("兑换物品不存在或已下架")
    points_before = get_points_balance(working)
    if points_before < target.price:
        raise MihoyoApiError(f"米游币不足（需要 {target.price}，当前 {points_before}）")
    biz = game_biz or target.game_biz
    uid = str(role_uid or "").strip()
    reg = str(region or "").strip()
    if uid:
        roles = list_game_roles(working)
        matched = next((role for role in roles if role.role_uid == uid), None)
        if matched is None:
            raise MihoyoApiError("所选游戏角色不属于当前绑定的米游社账号")
        if reg and matched.region and reg != matched.region:
            raise MihoyoApiError("角色区服与当前绑定角色不匹配")
        reg = matched.region or reg
        biz = biz or matched.game_biz
    exchange_goods(
        working,
        goods_id=target.goods_id,
        game_biz=biz,
        region=reg,
        role_uid=uid,
        goods_type=target.goods_type,
    )
    points_after = get_points_balance(working)
    _store_creds(db, bind, stored)
    db.commit()
    return {
        "ok": True,
        "message": f"已兑换 {target.goods_name}，请到游戏或社区查看",
        "points": points_after,
        "item": target.to_dict(),
    }


def fetch_points_logs(
    db: Session,
    member: Member,
    *,
    page: int = 1,
    page_size: int = 50,
) -> dict[str, Any]:
    bind = get_bind_for_member(db, member.id)
    if bind is None:
        raise MihoyoApiError("尚未绑定米游社")
    working = _session_for_bind(db, bind).creds
    return list_points_logs(working, page=page, page_size=page_size)


class MihoyoCheckinAdapter(CheckinAdapterBase):
    platform = PLATFORM_MIHOYO
    job_key = JOB_KEY
    bind_model = MihoyoBind
    log_model = MihoyoCheckinLog
    member_raw_models = (MihoyoAttendanceRaw,)
    api_error_cls = MihoyoApiError
    empty_message = "未执行任何签到"
    skip_policy = SkipPolicy.ALWAYS_RUN

    def get_bind(self, db: Session, member_id: int) -> MihoyoBind | None:
        return get_bind_for_member(db, member_id)

    def load_session(self, db: Session, bind: MihoyoBind) -> StoredCreds[MihoyoCredentials]:
        return _session_for_bind(db, bind)

    def account_key_from_bind(self, db: Session, bind: MihoyoBind) -> str | None:
        _ = db
        try:
            return _account_key_from_creds(_load_creds(bind))
        except MihoyoApiError:
            return None

    def account_key_from_session(self, session: StoredCreds[MihoyoCredentials]) -> str | None:
        return _account_key_from_creds(session.creds)

    def save_session(self, db: Session, bind: MihoyoBind, session: StoredCreds[MihoyoCredentials]) -> None:
        _store_creds(db, bind, session)

    def query_today_all(
        self, session: StoredCreds[MihoyoCredentials]
    ) -> tuple[StoredCreds[MihoyoCredentials], list[CheckinResult]]:
        working, results = mihoyo_query_today_all(session.creds, session_checked=True)
        return session.with_creds(working), results

    def run_checkins(
        self,
        session: StoredCreds[MihoyoCredentials],
        *,
        force: bool,
        role_keys: set[RoleKey] | None,
    ) -> CheckinRunOutcome:
        _ = force
        working, results = run_all_checkins(session.creds, role_keys=role_keys, session_checked=True)
        return CheckinRunOutcome(session=session.with_creds(working), results=results)

    def prepare_cached_results(self, results: list[CheckinResult]) -> list[CheckinResult] | None:
        return sort_mihoyo_results(results)

    def normalize_results(self, results: list[CheckinResult]) -> list[CheckinResult]:
        return sort_mihoyo_results(results)

    def friendly_error(self, message: str) -> str:
        return friendly_error_message(message)

    def enrich_summary(self, summary: str, results: list[CheckinResult]) -> str:
        extra_parts = [r.extra_text for r in results if r.extra_text and r.game_code == GAME_CODE]
        if not extra_parts:
            return summary
        return f"{summary}\n" + "\n".join(extra_parts)

    def after_checkin(self, db: Session, bind: MihoyoBind, results: list[CheckinResult]) -> None:
        cal_uids = [r.role_uid for r in results if r.game_code in CALENDAR_GAME_CODES and is_success_status(r.status)]
        if cal_uids:
            invalidate_mihoyo_attendance_raws(db, bind.member_id, role_uids=cal_uids)

    def mark_as_skipped(
        self,
        bind: MihoyoBind,
        results: list[CheckinResult],
        *,
        force: bool,
        checkin_date: Any,
    ) -> bool:
        if force or not results:
            return False
        community = next((r for r in results if r.game_code == GAME_CODE), None)
        if community is None:
            return False
        _ = (bind, checkin_date)
        return bool(
            community.status == "already"
            and all(is_success_status(r.status) for r in results if r.game_code != GAME_CODE)
        )


mihoyo_adapter = MihoyoCheckinAdapter()


def query_today_for_bind(db: Session, bind: MihoyoBind, *, force: bool = False) -> dict[str, Any]:
    return _orch_query_today(mihoyo_adapter, db, bind, force=force)


def run_checkin_for_bind(
    db: Session,
    bind: MihoyoBind,
    *,
    force: bool = False,
    role_keys: set[tuple[str, str]] | None = None,
) -> dict[str, Any]:
    return _orch_run_checkin(mihoyo_adapter, db, bind, force=force, role_keys=role_keys)


def run_checkin_for_member(
    db: Session,
    member: Member,
    *,
    force: bool = False,
    role_keys: set[tuple[str, str]] | None = None,
) -> dict[str, Any]:
    bind = get_bind_for_member(db, member.id)
    if bind is None:
        raise MihoyoApiError("尚未绑定米游社")
    return run_checkin_for_bind(db, bind, force=force, role_keys=role_keys)


def invalidate_mihoyo_attendance_raws(
    db: Session,
    member_id: int,
    *,
    game_code: str | None = None,
    role_uids: list[str] | None = None,
) -> None:
    """签到成功后丢弃日历 raw，下次打开页回源。"""
    stmt = delete(MihoyoAttendanceRaw).where(MihoyoAttendanceRaw.member_id == member_id)
    if game_code:
        stmt = stmt.where(MihoyoAttendanceRaw.game_code == game_code)
    if role_uids:
        stmt = stmt.where(MihoyoAttendanceRaw.role_uid.in_(role_uids))
    db.execute(stmt.execution_options(synchronize_session=False))


def _mihoyo_today_log_hint(db: Session, *, bind: MihoyoBind, game_code: str, role_uid: str) -> bool:
    from app.core.timeutil import today as beijing_today

    account_key = mihoyo_adapter.account_key_from_bind(db, bind)
    if not account_key:
        return False
    day = beijing_today()
    row = db.scalars(
        select(MihoyoCheckinLog).where(
            MihoyoCheckinLog.member_id == bind.member_id,
            MihoyoCheckinLog.account_key == account_key,
            MihoyoCheckinLog.checkin_date == day,
            MihoyoCheckinLog.game_code == game_code,
            MihoyoCheckinLog.role_uid == role_uid,
        )
    ).one_or_none()
    return bool(row and is_success_status(row.status))


def get_mihoyo_attendance_calendar_for_member(
    db: Session,
    member: Member,
    *,
    game_code: str,
    role_uid: str | None = None,
    force: bool = False,
) -> tuple[dict[str, Any], Any, list[Any], Any, bool]:
    """读库二次加工游戏福利签到日历；无记录、跨月或 force 时回源落库。"""
    from datetime import datetime

    from app.core.timeutil import BEIJING, now as beijing_now
    from app.services.mihoyo.attendance import fetch_game_attendance_bundle
    from app.services.mihoyo.calendar import parse_mihoyo_attendance_calendar
    from app.services.raw_payload_monitor import note_raw_payload

    game_code = str(game_code or "").strip()
    if game_code not in CALENDAR_GAME_CODES:
        raise MihoyoApiError("该游戏不支持签到日历")

    bind = get_bind_for_member(db, member.id)
    if bind is None:
        raise MihoyoApiError("尚未绑定米游社")

    stored: Any = None
    target_uid = str(role_uid or "").strip()

    def _load_live_roles() -> list[Any]:
        nonlocal stored
        if stored is None:
            stored = _session_for_bind(db, bind)
        try:
            live = [r for r in list_game_roles(stored.creds) if r.game_code == game_code]
        except MihoyoApiError as exc:
            raise MihoyoApiError(friendly_error_message(exc.message)) from exc
        _store_creds(db, bind, stored)
        db.commit()
        return live

    roles: list[Any] | None = None
    if not force:
        from app.services.box_role_cache import mihoyo_attendance_roles_from_raws

        cached_roles = mihoyo_attendance_roles_from_raws(db, member.id, game_code)
        if cached_roles and (not target_uid or any(r.role_uid == target_uid for r in cached_roles)):
            roles = cached_roles
    if roles is None:
        roles = _load_live_roles()

    if not roles:
        raise MihoyoApiError("未找到该游戏绑定角色")

    role = next((r for r in roles if r.role_uid == target_uid), None) if target_uid else roles[0]
    if role is None:
        raise MihoyoApiError("角色不在当前米游社绑定列表中")

    row = db.scalars(
        select(MihoyoAttendanceRaw).where(
            MihoyoAttendanceRaw.member_id == member.id,
            MihoyoAttendanceRaw.game_code == game_code,
            MihoyoAttendanceRaw.role_uid == role.role_uid,
        )
    ).one_or_none()

    def _same_beijing_month(synced_at: datetime | None) -> bool:
        if synced_at is None:
            return False
        now = beijing_now()
        if synced_at.tzinfo is None:
            synced = synced_at.replace(tzinfo=BEIJING)
        else:
            synced = synced_at.astimezone(BEIJING)
        return (synced.year, synced.month) == (now.year, now.month)

    stale = False
    need_fetch = force or row is None or not _same_beijing_month(row.synced_at)
    if need_fetch:
        # 交还连接再打上游
        db.commit()
        try:
            if (
                not str(getattr(role, "game_biz", "") or "").strip()
                or not str(getattr(role, "region", "") or "").strip()
            ):
                live_roles = _load_live_roles()
                if live_roles:
                    roles = live_roles
                    refreshed = next((r for r in roles if r.role_uid == role.role_uid), None)
                    if refreshed is None:
                        raise MihoyoApiError("角色不在当前米游社绑定列表中")
                    role = refreshed
            if stored is None:
                stored = _session_for_bind(db, bind)
                db.commit()
            bundle = fetch_game_attendance_bundle(stored.creds, role)
            raw_json = json.dumps(bundle, ensure_ascii=False)
            note_raw_payload(
                "mihoyo_attendance_raw",
                raw_json,
                member_id=member.id,
                uid=role.role_uid,
            )
            synced = now_naive()
            if row is None:
                row = MihoyoAttendanceRaw(
                    member_id=member.id,
                    game_code=game_code,
                    role_uid=role.role_uid,
                    role_name=role.role_name,
                    game_name=role.game_name,
                    raw_json=raw_json,
                    synced_at=synced,
                )
                db.add(row)
            else:
                row.role_name = role.role_name
                row.game_name = role.game_name
                row.raw_json = raw_json
                row.synced_at = synced
            db.commit()
            db.refresh(row)
        except MihoyoApiError as exc:
            if row is None:
                raise MihoyoApiError(friendly_error_message(exc.message)) from exc
            stale = True
            logger.warning(
                "mihoyo attendance refresh failed member_id=%s game=%s role=%s: %s",
                member.id,
                game_code,
                role.role_uid,
                exc.message,
            )

    try:
        resp = json.loads(row.raw_json)
    except json.JSONDecodeError as exc:
        raise MihoyoApiError("签到日历数据损坏，请刷新重试") from exc
    if not isinstance(resp, dict):
        raise MihoyoApiError("签到日历数据格式异常，请刷新重试")

    log_today = _mihoyo_today_log_hint(db, bind=bind, game_code=game_code, role_uid=role.role_uid)
    parsed = parse_mihoyo_attendance_calendar(
        resp,
        fallback_has_today=True if log_today else None,
    )
    return parsed, role, roles, row.synced_at, stale
