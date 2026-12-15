"""明日方舟盒子对比：图鉴对齐 + 盒子练度日更缓存。"""

from __future__ import annotations

import json
import logging
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from app.core.biz_logging import clear_log_until_change, log_until_change
from app.core.security import strip_markup_chars
from app.core.timeutil import ensure, now_naive, today
from app.models.arknights import ArknightsBoxSnapshot
from app.models.checkin_role_pref import CheckinRolePref
from app.models.member import Member
from app.models.skland import SklandAttendanceRaw, SklandBind, SklandCheckinLog
from app.models.user import User
from app.services.skland.arknights_assets import operator_avatar_url
from app.services.skland.arknights_catalog import (
    ArknightsCatalogError,
    ensure_catalog,
    get_catalog_meta,
)
from app.services.skland.checkin import get_arknights_box_for_member, get_bind_for_member
from app.services.skland.client import GAME_ARKNIGHTS, SklandApiError

logger = logging.getLogger(__name__)

COMPARE_MAX_MEMBERS = 5
JOB_KEY = "arknights_box_sync"


def _owned_map_from_box(box) -> dict[str, dict[str, Any]]:
    owned: dict[str, dict[str, Any]] = {}
    for c in box.chars:
        progress = {
            "level": c.level,
            "evolve_phase": c.evolve_phase,
            "potential_rank": c.potential_rank,
            "main_skill_lvl": c.main_skill_lvl,
            "skills": [
                {
                    "skill_id": skill.skill_id,
                    "specialize_level": skill.specialize_level,
                    "label": skill.label,
                }
                for skill in c.skills
            ]
            if c.skills is not None
            else None,
            "equips": [
                {
                    "equip_id": equip.equip_id,
                    "name": equip.name,
                    "level": equip.level,
                    "type_icon": equip.type_icon,
                    "locked": equip.locked,
                }
                for equip in c.equips
            ]
            if c.equips is not None
            else None,
        }
        # Missing progress fields use the comparison API's defaults and stay unknown in the catalog.
        owned[c.char_id] = {
            "favor_percent": c.favor_percent,
            "skin_id": c.skin_id,
            "avatar_url": c.avatar_url,
            **{key: value for key, value in progress.items() if value is not None},
        }
    return owned


def _payload_has_detail(payload: dict[str, Any]) -> bool:
    """旧缓存无技能/模组字段时视为过期。"""
    owned = payload.get("owned")
    if not isinstance(owned, dict) or not owned:
        return "roles" in payload
    sample = next(iter(owned.values()), None)
    return isinstance(sample, dict) and "skills" in sample


def _load_snapshot(db: Session, member_id: int, uid: str | None) -> dict[str, Any] | None:
    day = today()
    if uid:
        row = db.scalar(
            select(ArknightsBoxSnapshot).where(
                ArknightsBoxSnapshot.member_id == member_id,
                ArknightsBoxSnapshot.uid == uid,
                ArknightsBoxSnapshot.sync_date == day,
            )
        )
    else:
        # 未指定 uid：用当日任一快照里的 roles 推断默认角色
        row = db.scalar(
            select(ArknightsBoxSnapshot)
            .where(
                ArknightsBoxSnapshot.member_id == member_id,
                ArknightsBoxSnapshot.sync_date == day,
            )
            .order_by(ArknightsBoxSnapshot.synced_at.desc())
            .limit(1)
        )
        if row is None:
            return None
        try:
            probe = json.loads(row.payload_json)
        except json.JSONDecodeError:
            return None
        if not isinstance(probe, dict):
            return None
        roles = probe.get("roles") if isinstance(probe.get("roles"), list) else []
        default_uid = None
        if roles and isinstance(roles[0], dict):
            default_uid = str(roles[0].get("uid") or "").strip() or None
        if not default_uid:
            default_uid = str(probe.get("uid") or row.uid or "").strip() or None
        if default_uid and default_uid != row.uid:
            return _load_snapshot(db, member_id, default_uid)
        # row 已是默认角色
        if not _payload_has_detail(probe):
            return None
        return probe

    if row is None:
        return None
    try:
        payload = json.loads(row.payload_json)
    except json.JSONDecodeError:
        return None
    if not isinstance(payload, dict) or not _payload_has_detail(payload):
        return None
    return payload


def _save_snapshot(db: Session, member_id: int, payload: dict[str, Any]) -> None:
    uid = str(payload.get("uid") or "").strip()
    if not uid:
        return
    row = db.scalar(
        select(ArknightsBoxSnapshot).where(
            ArknightsBoxSnapshot.member_id == member_id,
            ArknightsBoxSnapshot.uid == uid,
        )
    )
    blob = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    from app.services.raw_payload_monitor import note_raw_payload

    note_raw_payload(
        "arknights_box_snapshot",
        blob,
        member_id=member_id,
        uid=uid,
    )
    sync_day = today()
    synced = now_naive()
    if row is None:
        db.add(
            ArknightsBoxSnapshot(
                member_id=member_id,
                uid=uid,
                payload_json=blob,
                sync_date=sync_day,
                synced_at=synced,
            )
        )
    else:
        row.payload_json = blob
        row.sync_date = sync_day
        row.synced_at = synced
    db.commit()


def _empty_box(status: str, message: str, roles: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return {
        "status": status,
        "message": message,
        "uid": None,
        "role_name": None,
        "channel_name": None,
        "owned": {},
        "roles": roles or [],
    }


def load_latest_box_snapshot(db: Session, member_id: int, uid: str | None) -> dict[str, Any] | None:
    """读取已有有效快照，使用记录的 UID 和同步时间。"""
    stmt = select(ArknightsBoxSnapshot).where(ArknightsBoxSnapshot.member_id == member_id)
    if uid:
        stmt = stmt.where(ArknightsBoxSnapshot.uid == uid)
    for row in db.scalars(stmt.order_by(ArknightsBoxSnapshot.synced_at.desc()).limit(5)):
        try:
            payload = json.loads(row.payload_json)
        except json.JSONDecodeError:
            continue
        if (
            isinstance(payload, dict)
            and payload.get("status") == "ok"
            and str(payload.get("uid") or row.uid) == row.uid
            and isinstance(payload.get("owned"), dict)
        ):
            return {**payload, "uid": row.uid, "synced_at": ensure(row.synced_at).isoformat()}
    return None


def _cached_roles(db: Session, member_id: int) -> list[dict[str, Any]]:
    """最近一次同步时的角色列表；没有快照就用签到 / 肉鸽 raw 还原，不打 list_roles。"""
    latest = load_latest_box_snapshot(db, member_id, None)
    roles = latest.get("roles") if latest else None
    if isinstance(roles, list) and roles:
        return [r for r in roles if isinstance(r, dict) and str(r.get("uid") or "").strip()]
    from app.services.box_role_cache import skland_arknights_roles_from_raws

    return [
        {"uid": r.uid, "role_name": r.role_name, "channel_name": r.channel_name}
        for r in skland_arknights_roles_from_raws(db, member_id) or []
    ]


def _snapshot_only_box(db: Session, member: Member, uid: str | None) -> dict[str, Any]:
    """别人的盒子只读库：当日快照优先，否则最近一次同步的快照；从不拿对方凭证回源，刷新交给每日同步。"""
    roles = _cached_roles(db, member.id)
    if uid and roles and uid not in {str(r.get("uid")) for r in roles}:
        return _empty_box("error", "该角色不在已同步的绑定列表中", roles)
    payload = _load_snapshot(db, member.id, uid) or load_latest_box_snapshot(db, member.id, uid)
    if payload is not None:
        payload = dict(payload)
        if not payload.get("roles"):
            payload["roles"] = roles
        return payload
    if get_bind_for_member(db, member.id) is None:
        return _empty_box("unbound", "未绑定森空岛")
    return _empty_box("no_snapshot", "暂无盒子快照，每日同步后可见", roles)


def fetch_member_owned_chars(
    db: Session,
    member: Member,
    *,
    uid: str | None = None,
    use_cache: bool = True,
    force_refresh: bool = False,
    allow_upstream: bool = True,
) -> dict[str, Any]:
    """返回盒子练度；默认使用当日快照，过期或缺失时拉取森空岛。

    allow_upstream=False 只读库（看别人的盒子）。force_refresh 是同步任务：刷新失败如实报错，不拿旧快照充数。
    """
    if not allow_upstream:
        return _snapshot_only_box(db, member, uid)
    if use_cache and not force_refresh:
        cached = _load_snapshot(db, member.id, uid)
        if cached is not None and "roles" in cached:
            return cached

    bind = get_bind_for_member(db, member.id)
    if bind is None:
        return _empty_box("unbound", "未绑定森空岛")

    member_id = member.id
    binding = (bind.id, bind.token_enc)
    try:
        box, role, roles = get_arknights_box_for_member(db, member, uid)
        if box.uid != role.uid or (uid and box.uid != uid):
            raise SklandApiError("森空岛返回的干员盒子与当前角色不符")
        payload = {
            "status": "ok",
            "message": None,
            "uid": box.uid,
            "role_name": role.role_name,
            "channel_name": role.channel_name,
            "channel_master_id": getattr(role, "channel_master_id", None),
            "owned": _owned_map_from_box(box),
            "char_count": box.char_count,
            "player_name": box.name,
            "player_level": box.level,
            "roles": [
                {
                    "uid": r.uid,
                    "role_name": r.role_name,
                    "channel_name": r.channel_name,
                    "channel_master_id": getattr(r, "channel_master_id", None),
                }
                for r in roles
            ],
            "synced_at": now_naive().isoformat(sep=" ", timespec="seconds"),
        }
    except SklandApiError as exc:
        # 拉取失败时尽量回退到非当日快照
        stale = None if force_refresh else load_latest_box_snapshot(db, member_id, uid)
        if stale is not None:
            old = dict(stale)
            old["message"] = f"使用缓存（刷新失败：{exc.message}）"
            return old
        return _empty_box("error", exc.message)
    except Exception:  # noqa: BLE001
        log_until_change(
            logger,
            f"arknights-box:{member.id}",
            "fetch box for member %s failed",
            member.id,
            exc_info=True,
        )
        return _empty_box("error", "读取盒子失败，请稍后重试")
    clear_log_until_change(f"arknights-box:{member.id}")

    if payload["status"] == "ok":
        try:
            current_binding = db.execute(
                select(SklandBind.id, SklandBind.token_enc).where(SklandBind.member_id == member_id).with_for_update()
            ).one_or_none()
            if current_binding != binding:
                db.rollback()
                return _empty_box("error", "森空岛绑定已变更")
            _save_snapshot(db, member_id, payload)
        except Exception:  # noqa: BLE001
            # 先 rollback，再打日志；避免 PendingRollbackError 把接口打成 500
            try:
                db.rollback()
            except Exception:  # noqa: BLE001
                pass
            logger.exception("save arknights box snapshot failed member_id=%s", member_id)
    return payload


def _member_ids_with_arknights(db: Session) -> set[int]:
    """站内可判定有明日方舟角色的成员（不依赖 Steam 好友）。"""
    ids: set[int] = set()
    for mid in db.scalars(select(ArknightsBoxSnapshot.member_id).distinct()):
        if mid is not None:
            ids.add(int(mid))
    for mid in db.scalars(
        select(SklandCheckinLog.member_id).where(SklandCheckinLog.game_code == GAME_ARKNIGHTS).distinct()
    ):
        if mid is not None:
            ids.add(int(mid))
    for mid in db.scalars(
        select(CheckinRolePref.member_id)
        .where(
            CheckinRolePref.platform == "skland",
            CheckinRolePref.game_code == GAME_ARKNIGHTS,
        )
        .distinct()
    ):
        if mid is not None:
            ids.add(int(mid))
    for mid in db.scalars(select(SklandAttendanceRaw.member_id).distinct()):
        if mid is not None:
            ids.add(int(mid))
    return ids


def _viewer_member_id(db: Session, viewer: User) -> int:
    if viewer.member:
        return int(viewer.member.id)
    from app.services.member_sync import ensure_user_member

    return int(ensure_user_member(db, viewer).id)


def _member_nickname(member: Member) -> str:
    return (
        strip_markup_chars(member.steam_persona_name).strip()
        or (member.user.display_name if member.user else None)
        or member.nickname
    )


def list_compare_candidates(db: Session, viewer: User) -> list[dict[str, Any]]:
    """可选对比成员：站内已有明日方舟账号记录者（含自己）。"""
    self_id = _viewer_member_id(db, viewer)
    candidate_ids = _member_ids_with_arknights(db)
    # 自己已绑森空岛即可出现在列表（即便尚未写出方舟日志/快照）
    self_bind = db.scalar(select(SklandBind.id).where(SklandBind.member_id == self_id))
    if self_bind is not None:
        candidate_ids.add(self_id)
    if not candidate_ids:
        return []

    rows = (
        db.scalars(
            select(Member)
            .options(joinedload(Member.user), joinedload(Member.skland_bind))
            .where(Member.id.in_(candidate_ids), Member.user_id.isnot(None))
        )
        .unique()
        .all()
    )
    out: list[dict[str, Any]] = []
    for m in rows:
        # 仅展示仍绑定森空岛的成员；自己例外已在上面处理
        if m.skland_bind is None and m.id != self_id:
            continue
        out.append(
            {
                "member_id": m.id,
                "nickname": _member_nickname(m),
                "avatar_url": m.avatar_url,
                "is_self": m.id == self_id,
                "skland_bound": m.skland_bind is not None,
            }
        )
    out.sort(key=lambda x: (not x["is_self"], x["nickname"] or "", x["member_id"]))
    return out


def build_box_compare(
    db: Session,
    viewer: User,
    member_ids: list[int],
    *,
    role_uids: dict[int, str] | None = None,
) -> dict[str, Any]:
    if not member_ids:
        raise ArknightsCatalogError("请至少选择一名成员")
    if len(member_ids) > COMPARE_MAX_MEMBERS:
        raise ArknightsCatalogError(f"最多同时对比 {COMPARE_MAX_MEMBERS} 人")

    uid_map = role_uids or {}

    seen: set[int] = set()
    ordered_ids: list[int] = []
    for mid in member_ids:
        if mid in seen:
            continue
        seen.add(mid)
        ordered_ids.append(mid)

    self_id = _viewer_member_id(db, viewer)
    allowed = _member_ids_with_arknights(db)
    self_bind = db.scalar(select(SklandBind.id).where(SklandBind.member_id == self_id))
    if self_bind is not None:
        allowed.add(self_id)
    for mid in ordered_ids:
        if mid not in allowed:
            raise ArknightsCatalogError(f"无权查看成员 {mid} 的盒子（需为站内有明日方舟账号的用户）")

    operators = ensure_catalog(db)
    meta = get_catalog_meta(db)

    members = (
        db.scalars(
            select(Member)
            .options(joinedload(Member.user), joinedload(Member.skland_bind))
            .where(Member.id.in_(ordered_ids))
        )
        .unique()
        .all()
    )
    by_id = {m.id: m for m in members}

    catalog = [
        {
            "char_id": op.char_id,
            "name": op.name,
            "rarity": op.rarity,
            "profession": op.profession,
            "profession_label": op.profession_label,
            "avatar_url": operator_avatar_url(op.char_id, op.avatar_url),
        }
        for op in operators
    ]

    rows: list[dict[str, Any]] = []
    for mid in ordered_ids:
        member = by_id.get(mid)
        if member is None:
            rows.append(
                {
                    "member_id": mid,
                    "nickname": f"成员#{mid}",
                    "avatar_url": None,
                    "status": "missing",
                    "message": "成员不存在",
                    "uid": None,
                    "role_name": None,
                    "channel_name": None,
                    "player_name": None,
                    "player_level": None,
                    "char_count": 0,
                    "owned": {},
                    "roles": [],
                }
            )
            continue
        selected_uid = (uid_map.get(mid) or "").strip() or None
        owned_payload = fetch_member_owned_chars(db, member, uid=selected_uid, allow_upstream=mid == self_id)
        rows.append(
            {
                "member_id": member.id,
                "nickname": _member_nickname(member),
                "avatar_url": member.avatar_url,
                "status": owned_payload["status"],
                "message": owned_payload.get("message"),
                "uid": owned_payload.get("uid"),
                "role_name": owned_payload.get("role_name"),
                "channel_name": owned_payload.get("channel_name"),
                "player_name": owned_payload.get("player_name"),
                "player_level": owned_payload.get("player_level"),
                "char_count": owned_payload.get("char_count") or len(owned_payload.get("owned") or {}),
                "owned": owned_payload.get("owned") or {},
                "roles": owned_payload.get("roles") or [],
            }
        )

    return {
        "catalog": catalog,
        "catalog_version": meta.source_version if meta else None,
        "catalog_synced_at": meta.synced_at.isoformat() if meta and meta.synced_at else None,
        "rows": rows,
    }


def sync_box_for_bind(db: Session, bind: SklandBind) -> dict[str, Any]:
    """强制刷新该绑定下所有明日方舟角色盒子。"""
    member = bind.member
    if member is None:
        member = db.scalar(select(Member).where(Member.id == bind.member_id))
    if member is None:
        return {"ok": False, "message": "成员不存在"}

    # 先拉一次拿 roles，再逐 uid 刷新
    first = fetch_member_owned_chars(db, member, force_refresh=True)
    if first.get("status") != "ok":
        return {"ok": False, "message": first.get("message") or "同步失败", "uid": None}

    roles = first.get("roles") or []
    synced = {str(first.get("uid") or "")}
    for role in roles:
        if not isinstance(role, dict):
            continue
        uid = str(role.get("uid") or "").strip()
        if not uid or uid in synced:
            continue
        fetch_member_owned_chars(db, member, uid=uid, force_refresh=True)
        synced.add(uid)
    return {"ok": True, "uids": sorted(u for u in synced if u)}


def run_arknights_box_sync_job(db: Session) -> dict[str, Any]:
    binds = list(db.scalars(select(SklandBind).options(joinedload(SklandBind.member))).unique().all())
    stats: dict[str, Any] = {"total": len(binds), "ok": 0, "failed": 0, "skipped": 0}
    day = today()
    for bind in binds:
        # 当日已有任意快照则跳过，避免重复打森空岛
        exists = db.scalar(
            select(ArknightsBoxSnapshot.id)
            .where(
                ArknightsBoxSnapshot.member_id == bind.member_id,
                ArknightsBoxSnapshot.sync_date == day,
            )
            .limit(1)
        )
        if exists is not None:
            stats["skipped"] += 1
            continue
        log_key = f"arknights-box-sync:{bind.member_id}"
        try:
            out = sync_box_for_bind(db, bind)
        except Exception:  # noqa: BLE001
            db.rollback()
            stats["failed"] += 1
            log_until_change(
                logger,
                log_key,
                "arknights box sync crashed member_id=%s",
                bind.member_id,
                exc_info=True,
            )
            continue
        if out.get("ok"):
            stats["ok"] += 1
            clear_log_until_change(log_key)
        else:
            stats["failed"] += 1
            log_until_change(
                logger,
                log_key,
                "arknights box sync failed member_id=%s: %s",
                bind.member_id,
                out.get("message"),
            )
    return stats


def box_sync_job_wrapper() -> None:
    from app.core.database import SessionLocal
    from app.services.job_runs_prune import fail_job_run
    from app.services.job_run_progress import create_or_reuse_job_run, versioned_job_stats

    db = SessionLocal()
    job = create_or_reuse_job_run(db, JOB_KEY, message="正在同步干员练度", stats={"phase": "start"})
    db.commit()
    run_id = job.id
    try:
        stats = run_arknights_box_sync_job(db)
        failed = int(stats.get("failed") or 0)
        ok_count = int(stats.get("ok") or 0)
        status = "ok" if failed == 0 else "warning" if ok_count else "error"
        job.status = status
        job.message = json.dumps(stats, ensure_ascii=False)
        job.stats = versioned_job_stats(
            JOB_KEY,
            status=status,
            stats={
                "phase": "done" if status == "ok" else "error",
                **stats,
                "result": {
                    "summary": f"干员练度同步完成：成功 {ok_count}，失败 {failed}，跳过 {int(stats.get('skipped') or 0)}",
                    "counts": stats,
                },
            },
            message=f"干员练度同步完成：成功 {ok_count}，失败 {failed}",
        )
        job.finished_at = now_naive()
        db.commit()
    except Exception as exc:  # noqa: BLE001
        logger.exception("arknights box sync job failed")
        fail_job_run(db, run_id, str(exc))
    finally:
        db.close()
