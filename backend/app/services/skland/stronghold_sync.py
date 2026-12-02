"""Durable, shared queue for bound Stronghold roles and official resources."""

from __future__ import annotations

import logging
import re
import time
from collections.abc import Callable
from contextlib import ExitStack
from dataclasses import dataclass
from datetime import datetime, timedelta
from email.utils import parsedate_to_datetime
from functools import partial
from random import randint

from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session

from app.core.database import SessionLocal
from app.core.timeutil import ensure, now_naive, to_naive
from app.models.arknights_stronghold import (
    StrongholdActivity,
    StrongholdRole,
    StrongholdSyncControl,
    StrongholdSyncTarget,
    StrongholdVersion,
)
from app.models.skland import SklandBind
from app.models.member import Member
from app.models.user import User
from app.schemas.stronghold import StrongholdSyncIn, StrongholdSyncStatus
from app.services.job_execution_lock import JobExecutionBusy, job_execution_lock
from app.services.job_run_progress import active_job_run_id, create_or_reuse_job_run, job_run_context, write_job_run
from app.services.job_runner import capture_job_run_logs
from app.services.platform_features import is_feature_enabled
from app.services.scheduler_config import STRONGHOLD_SYNC_JOB_ID, load_scheduler_config
from app.services.skland import stronghold_source as source
from app.services.skland.arknights_identity import (
    is_joined_arknights_role,
    joined_arknights_uids,
    prefer_game_role_name,
    stronghold_binding_key,
)
from app.services.skland.attendance import list_roles
from app.services.skland.checkin import _looks_like_skland_auth_error, _session_for_bind, get_bind_for_member
from app.services.skland.client import GAME_ARKNIGHTS, SklandApiError, SklandRole, background_request_gate
from app.services.skland.session_cache import invalidate_skland_session
from app.services.skland.stronghold import StrongholdError, _lock_bind, persist_battles
from app.services.skland.stronghold_resources import (
    archive_assets,
    cached_source_versions,
    discover_activity_versions,
    ensure_version,
    save_game_catalog,
    save_resources,
)

from app.services.skland.stronghold_semantic_changelog import (
    accept_changelog_snapshot,
    collect_semantic_changelog,
)
from app.services.upstream_repos import RepoError

logger = logging.getLogger(__name__)
JOB_ID = STRONGHOLD_SYNC_JOB_ID
FEATURE = "skland.arknights.stronghold"
_ROLE_DISCOVERY = timedelta(days=1)
_ROLE_FLOOR = timedelta(minutes=5)
_ACTIVE_WINDOW = timedelta(hours=2)
_ACTIVITY_GRACE = timedelta(days=2)
_REQUEST_INTERVAL = 3.0
_MAX_TASKS_PER_TICK = 8


@dataclass
class _TickProgress:
    start: Callable[[], None] | None = None
    ok: int = 0
    failed: int = 0
    paused_until: datetime | None = None

    def begin(self) -> None:
        if self.start is not None:
            self.start()
            self.start = None

    def record(self, outcome: bool | None) -> None:
        if outcome is True:
            self.ok += 1
        elif outcome is False:
            self.failed += 1


class _RequestGate:
    def __init__(self):
        self.last_started = -float("inf")

    def __call__(self):
        delay = self.last_started + _REQUEST_INTERVAL - time.monotonic()
        if delay > 0:
            time.sleep(delay)
        self.last_started = time.monotonic()


def _key(bind: SklandBind) -> str:
    return stronghold_binding_key(bind.token_enc)


def _add_target(db, bind, now, channel="", uid="", role_name=""):
    target = StrongholdSyncTarget(
        bind_id=bind.id,
        channel_id=channel,
        uid=uid,
        binding_key=_key(bind),
        role_name=role_name[:96],
        due_at=now,
        status="queued",
    )
    db.add(target)
    return target


def _discover_roles(db: Session, bind: SklandBind, discovery: StrongholdSyncTarget, roles, now: datetime):
    seen = set()
    recorded = {
        (row.channel_id, row.uid): row
        for row in db.scalars(select(StrongholdRole).where(StrongholdRole.member_id == bind.member_id))
    }
    targets = {
        (target.channel_id, target.uid): target
        for target in db.scalars(
            select(StrongholdSyncTarget).where(StrongholdSyncTarget.bind_id == bind.id, StrongholdSyncTarget.uid != "")
        )
    }
    for role in roles:
        channel, uid = role.channel_master_id, role.uid
        if role.game_code != GAME_ARKNIGHTS or channel not in ("1", "2") or not re.fullmatch(r"[0-9]{1,32}", uid):
            continue
        identity = (channel, uid)
        if identity in seen:
            continue
        seen.add(identity)
        target = targets.get(identity)
        if target is None:
            _add_target(db, bind, now, channel, uid, role.role_name)
        else:
            target.role_name = prefer_game_role_name(role.role_name, target.role_name, uid) or ""
        if (existing := recorded.get(identity)) is not None:
            existing.role_name = prefer_game_role_name(role.role_name, existing.role_name, uid) or "未知角色"
    for identity, target in targets.items():
        if identity not in seen:
            db.delete(target)
    discovery.status = "idle"
    discovery.due_at = now + _ROLE_DISCOVERY
    discovery.last_success_at = now
    discovery.failures = 0
    discovery.requested = False


def register_binding_roles(db: Session, bind: SklandBind, roles) -> None:
    """The bind transaction already has an authenticated role list."""
    if not is_feature_enabled(db, FEATURE):
        return
    db.flush()
    db.execute(delete(StrongholdSyncTarget).where(StrongholdSyncTarget.bind_id == bind.id))
    now = now_naive()
    discovery = _add_target(db, bind, now)
    _discover_roles(db, bind, discovery, roles, now)


def _reset_discovery(db: Session, bind: SklandBind, now: datetime) -> StrongholdSyncTarget:
    db.execute(delete(StrongholdSyncTarget).where(StrongholdSyncTarget.bind_id == bind.id))
    return _add_target(db, bind, now)


def _seed_existing(db: Session, now: datetime) -> None:
    binds = db.execute(
        select(SklandBind.member_id, SklandBind.id, SklandBind.token_enc)
        .join(Member, Member.id == SklandBind.member_id)
        .join(User, User.id == Member.user_id)
        .where(User.anonymized_at.is_(None))
        .order_by(SklandBind.id)
    ).all()
    discoveries = dict(
        db.execute(
            select(StrongholdSyncTarget.bind_id, StrongholdSyncTarget.binding_key).where(StrongholdSyncTarget.uid == "")
        ).all()
    )
    db.commit()
    for member_id, bind_id, token_enc in binds:
        if discoveries.get(bind_id) == stronghold_binding_key(token_enc):
            continue
        try:
            bind = _lock_bind(db, member_id)
        except StrongholdError:
            db.rollback()
            continue
        existing = db.get(StrongholdSyncTarget, (bind.id, "", ""), populate_existing=True)
        if existing is None or existing.binding_key != _key(bind):
            _reset_discovery(db, bind, now + timedelta(seconds=randint(0, 55)))
        db.commit()


def _status(row: StrongholdSyncTarget, retry_until=None) -> StrongholdSyncStatus:
    state = row.status if row.uid or row.status in ("retrying", "reauth") else "discovering"
    next_sync = None if state == "reauth" else max(row.due_at, retry_until or row.due_at)
    return StrongholdSyncStatus(
        channel_id=row.channel_id or None,
        uid=row.uid or None,
        role_name=row.role_name or None,
        state=state,
        last_success_at=ensure(row.last_success_at) if row.last_success_at else None,
        next_sync_at=ensure(next_sync) if next_sync else None,
    )


def member_sync_status(db: Session, member_id: int | None) -> list[StrongholdSyncStatus]:
    if member_id is None or (bind := get_bind_for_member(db, member_id)) is None:
        return []
    included = db.scalars(joined_arknights_uids(member_id)).all()
    if not included:
        return []
    rows = list(
        db.scalars(
            select(StrongholdSyncTarget)
            .where(
                StrongholdSyncTarget.bind_id == bind.id,
                StrongholdSyncTarget.binding_key == _key(bind),
                or_(StrongholdSyncTarget.uid == "", StrongholdSyncTarget.uid.in_(included)),
            )
            .order_by(StrongholdSyncTarget.channel_id, StrongholdSyncTarget.uid)
        )
    )
    control = db.get(StrongholdSyncControl, 1)
    retry_until = control.retry_until if control else None
    if not rows:
        return [StrongholdSyncStatus(state="discovering")]
    roles = [row for row in rows if row.uid]
    if roles:
        return [_status(row, retry_until) for row in roles]
    if rows[0].status != "idle":
        return [_status(rows[0], retry_until)]
    return []


def enqueue(db: Session, member_id: int, selection: StrongholdSyncIn) -> StrongholdSyncStatus:
    if source.official_source is None:
        raise StrongholdError(503, "卫戍协议战绩同步暂不可用")
    if get_bind_for_member(db, member_id) is None:
        raise StrongholdError(404, "尚未绑定森空岛")
    bind = _lock_bind(db, member_id)
    if not is_joined_arknights_role(db, member_id, selection.uid):
        raise StrongholdError(404, "该明日方舟角色未加入本站")
    now = now_naive()
    discovery = db.get(StrongholdSyncTarget, (bind.id, "", ""))
    if discovery is None or discovery.binding_key != _key(bind):
        discovery = _reset_discovery(db, bind, now)
        row = None
    else:
        row = db.get(StrongholdSyncTarget, (bind.id, selection.channel_id, selection.uid))
    if row is None:
        if discovery.status == "idle":
            raise StrongholdError(404, "森空岛绑定下未找到该服务器角色")
        row = discovery
    if row.status not in ("reauth", "syncing"):
        row.requested = True
        floor = row.last_attempt_at + _ROLE_FLOOR if row.last_attempt_at else now
        if row.status != "retrying":
            row.due_at = max(now, floor)
            row.status = "queued"
    control = db.get(StrongholdSyncControl, 1)
    response = _status(row, control.retry_until if control else None)
    db.commit()
    return response


def _control(db: Session) -> StrongholdSyncControl:
    control = db.get(StrongholdSyncControl, 1)
    if control is None:
        control = StrongholdSyncControl(id=1)
        db.add(control)
        db.flush()
    return control


def _activity(db, activity_id, now):
    row = db.get(StrongholdActivity, activity_id)
    if row is None:
        row = StrongholdActivity(id=activity_id, resource_due_at=now)
        db.add(row)
        db.flush()
    return row


def _refresh_activity_catalog(db, control, now, cfg):
    if control.discovery_due_at is not None and control.discovery_due_at > now:
        return
    try:
        versions = discover_activity_versions()
    except (OSError, RepoError, ValueError):
        versions = []
    grouped = {}
    for activity, version, meta, catalog, snapshot in versions:
        row = ensure_version(db, activity, version, meta)
        if save_game_catalog(row, catalog, now, meta) and snapshot is not None:
            accept_changelog_snapshot(row, snapshot, now, activity_digest=meta["activity_digest"])
        grouped.setdefault(activity, []).append(row)
    if grouped:
        # Finish accepting the tick's snapshots before pairing adjacent releases, regardless of source ordering.
        rows = db.scalars(select(StrongholdVersion).where(StrongholdVersion.season_id.in_(grouped)))
        by_activity = {activity: [] for activity in grouped}
        for row in rows:
            by_activity[row.season_id].append(row)
        for entries in by_activity.values():
            ordered = sorted((row for row in entries if row.starts_at), key=lambda row: (row.starts_at, row.version_id))
            for index, row in enumerate(ordered):
                previous = ordered[index - 1] if index else None
                if previous and (
                    previous.starts_at == row.starts_at
                    or index > 1
                    and ordered[index - 2].starts_at == previous.starts_at
                ):
                    previous = None  # The ordering is ambiguous at this boundary.
                collect_semantic_changelog(row, previous)
    for activity, entries in grouped.items():
        row = _activity(db, activity, now)
        starts = [entry.starts_at for entry in entries if entry.starts_at]
        ends = [entry.ends_at for entry in entries if entry.ends_at]
        row.starts_at = min(starts, default=row.starts_at)
        row.ends_at = max(ends, default=row.ends_at) if len(ends) == len(entries) else None
    overrides = cfg.get("activity_ids", [])
    for activity in overrides:
        _activity(db, activity, now)
    if not grouped and not list(db.scalars(select(StrongholdActivity.id).limit(1))):
        _activity(db, source._ACTIVITY_ID, now)
    control.discovery_due_at = now + timedelta(minutes=15)
    db.commit()


def _active_activities(db, now, overrides):
    return list(
        db.scalars(
            select(StrongholdActivity.id)
            .where(
                or_(
                    StrongholdActivity.id.in_(overrides),
                    (
                        or_(StrongholdActivity.starts_at.is_(None), StrongholdActivity.starts_at <= now)
                        & or_(StrongholdActivity.ends_at.is_(None), StrongholdActivity.ends_at >= now - _ACTIVITY_GRACE)
                    ),
                )
            )
            .order_by(StrongholdActivity.id)
        )
    )


def _auth_error(error: SklandApiError) -> bool:
    return error.code in (401, 403, 10000) or _looks_like_skland_auth_error(error.message)


def _backoff_at(error: SklandApiError, now: datetime) -> datetime:
    value = error.retry_after or ""
    if value.isascii() and value.isdigit():
        try:
            return now + timedelta(seconds=max(1, int(value)))
        except (OverflowError, ValueError):
            pass
    try:
        return max(now + timedelta(seconds=1), to_naive(parsedate_to_datetime(value)))
    except (ValueError, TypeError, OverflowError):
        return now + timedelta(minutes=15)


def _renew_on_auth(db, bind, fetch, *, action: str):
    def request():
        session = _session_for_bind(db, bind)
        logger.info("向森空岛发起请求 %s", action)
        return fetch(session)

    try:
        return request()
    except SklandApiError as exc:
        if not _auth_error(exc):
            raise
    invalidate_skland_session(bind.member_id)
    logger.info("刷新森空岛会话后重试 %s", action)
    return request()


def _sync_history(db, bind, identity, role_name, cfg):
    bind_id, channel, uid = identity
    member_id, token_enc = bind.member_id, bind.token_enc
    role = SklandRole(GAME_ARKNIGHTS, "明日方舟", uid, role_name, "", channel)
    newest = None
    for activity in _active_activities(db, now_naive(), cfg["activity_ids"]):
        versions = cached_source_versions(db, activity)
        fetch = partial(source.official_source, role=role, activity_id=activity, versions=versions)
        batch = _renew_on_auth(db, bind, fetch, action=f"战绩 garrison/info activity={activity}")
        records = batch.records
        missing = {
            (battle.season_id, battle.version_id)
            for battle in records
            if battle.scene_id
            and battle.version_id
            and (battle.season_id != activity or battle.version_id not in versions)
        }
        result = persist_battles(db, member_id, bind_id, token_enc, role, records, resources_available=bool(versions))
        logger.info(
            "卫戍协议战绩已提交入库 activity=%s 解析战绩=%d 新对局=%d 新战绩=%d 跳过=%d",
            activity,
            len(records),
            result.new_matches,
            result.new_records,
            result.skipped,
        )
        for discovered_activity, version in sorted(missing):
            archived = db.get(StrongholdVersion, (discovered_activity, version))
            if archived is None:  # This version is only present on snapshots that were not kept.
                continue
            row = _activity(db, discovered_activity, now_naive())
            # Fetch a newly encountered catalog immediately. A failed refresh keeps its retry deadline.
            if (
                not archived.catalog
                and row.last_resource_at is not None
                and row.resource_due_at > row.last_resource_at + timedelta(hours=23)
            ):
                row.resource_due_at = now_naive()
        db.commit()
        dates = [to_naive(record.ended_at) for record in records if record.scene_id]
        if dates:
            newest = max([*dates, newest] if newest else dates)
    return newest


def _attempt(db, target, cfg, progress: _TickProgress) -> bool | None:
    now = now_naive()
    identity = (target.bind_id, target.channel_id, target.uid)
    binding_key = target.binding_key
    role_name = target.role_name
    member_id = db.scalar(select(SklandBind.member_id).where(SklandBind.id == target.bind_id))
    db.commit()
    try:
        bind = _lock_bind(db, member_id) if member_id is not None else None
    except StrongholdError:
        bind = None
    target = db.get(StrongholdSyncTarget, identity, populate_existing=True) if bind is not None else None
    if bind is None or bind.id != identity[0] or binding_key != _key(bind) or target is None:
        db.rollback()
        return None
    if identity[2] and not is_joined_arknights_role(db, bind.member_id, identity[2]):
        db.rollback()
        return None
    target.status = "syncing"
    target.requested = False
    target.last_attempt_at = now
    target.due_at = now + _ROLE_FLOOR  # A restarted process can reclaim this task.
    db.commit()
    progress.begin()
    action = "战绩" if identity[2] else "绑定角色"
    try:
        if identity[2]:
            newest = _sync_history(db, bind, identity, role_name, cfg)
        else:
            roles = _renew_on_auth(db, bind, list_roles, action="绑定角色 player/binding")
        bind = _lock_bind(db, member_id)
        current = (
            db.get(StrongholdSyncTarget, identity, populate_existing=True)
            if bind.id == identity[0] and _key(bind) == binding_key
            else None
        )
        if current is None:
            db.rollback()
            logger.warning("绑定或同步目标已变化，结束本次卫戍协议%s同步", action)
            return False
        now = now_naive()
        if identity[2]:
            if newest is not None and (current.latest_battle_at is None or newest > current.latest_battle_at):
                current.latest_battle_at = newest
            active = current.latest_battle_at and current.latest_battle_at >= now - _ACTIVE_WINDOW
            minutes = cfg["active_interval_minutes"] if active else cfg["interval_minutes"]
            current.due_at = now + timedelta(minutes=minutes, seconds=randint(0, 25))
            current.status, current.failures, current.last_success_at = "idle", 0, now
        else:
            _discover_roles(db, bind, current, roles, now)
        db.commit()
    except (SklandApiError, StrongholdError) as exc:
        db.rollback()
        try:
            bind = _lock_bind(db, member_id)
        except StrongholdError:
            bind = None
        current = (
            db.get(StrongholdSyncTarget, identity, populate_existing=True)
            if bind is not None and bind.id == identity[0] and _key(bind) == binding_key
            else None
        )
        code = exc.code if isinstance(exc, SklandApiError) else exc.status_code
        reauth = isinstance(exc, SklandApiError) and _auth_error(exc)
        retry_until = None
        if isinstance(exc, SklandApiError) and code == 429:
            retry_until = _backoff_at(exc, now_naive())
            _control(db).retry_until = retry_until
        if current is not None and current.binding_key == binding_key:
            current.failures += 1
            if reauth:
                for row in db.scalars(
                    select(StrongholdSyncTarget).where(
                        StrongholdSyncTarget.bind_id == identity[0],
                        StrongholdSyncTarget.binding_key == binding_key,
                    )
                ):
                    row.status = "reauth"
            else:
                delay = (5, 15, 60)[min(current.failures - 1, 2)]
                current.due_at = now_naive() + timedelta(minutes=delay, seconds=randint(0, 25))
                current.status = "retrying"
        db.commit()
        logger.warning(
            "卫戍协议%s同步失败 type=%s code=%s", action, type(exc).__name__, code if type(code) is int else None
        )
        if retry_until is not None:
            logger.warning("森空岛请求限流，卫戍协议全局暂停至 %s", retry_until)
        elif reauth and current is not None:
            logger.warning("森空岛绑定需重新授权，暂停该绑定的卫戍协议同步")
        return False
    if not identity[2]:
        logger.info("卫戍协议绑定角色识别结果已入库")
    return True


def _refresh_one_resource(db, cfg, progress: _TickProgress) -> bool | None:
    now = now_naive()
    due = db.scalar(
        select(StrongholdActivity)
        .where(
            StrongholdActivity.id.in_(_active_activities(db, now, cfg["activity_ids"])),
            StrongholdActivity.resource_due_at <= now,
        )
        .order_by(StrongholdActivity.resource_due_at)
        .limit(1)
    )
    bind = db.scalar(
        select(SklandBind)
        .join(StrongholdSyncTarget, StrongholdSyncTarget.bind_id == SklandBind.id)
        .join(Member, Member.id == SklandBind.member_id)
        .join(User, User.id == Member.user_id)
        .where(
            StrongholdSyncTarget.uid.in_(joined_arknights_uids(SklandBind.member_id)),
            StrongholdSyncTarget.status == "idle",
            User.anonymized_at.is_(None),
        )
        .order_by(StrongholdSyncTarget.last_success_at.desc())
        .limit(1)
    )
    if due is None or bind is None:
        return None
    activity = due.id
    if progress.start is not None:
        # Release the business transaction before opening a run in a separate session.
        db.commit()
        progress.begin()
    try:
        versions = _renew_on_auth(
            db,
            bind,
            lambda session: source.fetch_official_resources(session, activity),
            action=f"版本资源 garrison/resource activity={activity}",
        )
        now = now_naive()
        due = db.get(StrongholdActivity, activity)
        if versions:
            save_resources(db, activity, versions, now)
            due.last_resource_at = now
        due.resource_due_at = now + (timedelta(days=1) if versions else timedelta(hours=1))
    except SklandApiError as exc:
        due = db.get(StrongholdActivity, activity)
        code = exc.code if type(exc.code) is int else None
        if code == 429:
            retry_until = _backoff_at(exc, now_naive())
            _control(db).retry_until = retry_until
            due.resource_due_at = retry_until
        else:
            retry_until = None
            due.resource_due_at = now_naive() + timedelta(hours=1)
        db.commit()
        logger.warning("卫戍协议版本资源同步失败 activity=%s code=%s", activity, code)
        if retry_until is not None:
            logger.warning("森空岛请求限流，卫戍协议全局暂停至 %s", retry_until)
        return False
    db.commit()
    if versions:
        logger.info("卫戍协议版本资源同步已提交入库 activity=%s 返回版本=%d", activity, len(versions))
    else:
        logger.info("森空岛未返回卫戍协议版本资源 activity=%s", activity)
    return True


def _run_tick(db: Session, cfg, progress: _TickProgress | None = None) -> bool:
    progress = progress if progress is not None else _TickProgress()
    now = now_naive()
    control = _control(db)
    _refresh_activity_catalog(db, control, now, cfg)
    _seed_existing(db, now)
    deadline = time.monotonic() + 40
    did_work = False
    for _ in range(_MAX_TASKS_PER_TICK):
        control = db.get(StrongholdSyncControl, 1, populate_existing=True)
        if control.retry_until and control.retry_until > now_naive():
            progress.paused_until = control.retry_until
            return did_work
        if time.monotonic() >= deadline:
            return did_work
        target = db.scalar(
            select(StrongholdSyncTarget)
            .join(SklandBind, SklandBind.id == StrongholdSyncTarget.bind_id)
            .join(Member, Member.id == SklandBind.member_id)
            .join(User, User.id == Member.user_id)
            .where(
                StrongholdSyncTarget.due_at <= now_naive(),
                StrongholdSyncTarget.status != "reauth",
                or_(
                    StrongholdSyncTarget.uid == "",
                    StrongholdSyncTarget.uid.in_(joined_arknights_uids(SklandBind.member_id)),
                ),
                User.anonymized_at.is_(None),
            )
            .order_by(
                StrongholdSyncTarget.requested.desc(),
                StrongholdSyncTarget.due_at,
                StrongholdSyncTarget.bind_id,
                StrongholdSyncTarget.channel_id,
                StrongholdSyncTarget.uid,
            )
            .limit(1)
        )
        if target is None:
            break
        outcome = _attempt(db, target, cfg, progress)
        progress.record(outcome)
        did_work = bool(outcome) or did_work
    control = db.get(StrongholdSyncControl, 1, populate_existing=True)
    if time.monotonic() < deadline and (not control.retry_until or control.retry_until <= now_naive()):
        outcome = _refresh_one_resource(db, cfg, progress)
        progress.record(outcome)
        did_work = outcome is not None or did_work
    if time.monotonic() < deadline:
        did_work = bool(archive_assets(db, deadline=deadline)) or did_work
    return did_work


def stronghold_sync_job() -> bool:
    """Process a tick under the caller's lock, opening a scheduled run only for due work."""
    manual_run_id = active_job_run_id(JOB_ID)
    run_id = manual_run_id
    with ExitStack() as run_logs:

        def start_run() -> None:
            nonlocal run_id
            with SessionLocal() as runs_db:
                run = create_or_reuse_job_run(runs_db, JOB_ID, message="正在同步卫戍协议", stats={"phase": "start"})
                runs_db.flush()
                scheduled_run_id = run.id
                runs_db.commit()
            run_id = scheduled_run_id
            run_logs.enter_context(job_run_context(JOB_ID, run_id))
            run_logs.enter_context(capture_job_run_logs(JOB_ID, run_id))

        progress = _TickProgress(start=start_run if manual_run_id is None else None)
        skip_message = None
        did_work = False
        try:
            with SessionLocal() as db:
                if source.official_source is None or not is_feature_enabled(db, FEATURE):
                    skip_message = "卫戍协议战绩同步暂不可用"
                else:
                    cfg = load_scheduler_config(db)[JOB_ID]
                    token = background_request_gate.set(_RequestGate())
                    try:
                        did_work = _run_tick(db, cfg, progress)
                    finally:
                        background_request_gate.reset(token)
        except Exception as exc:
            # Some upstream and database exceptions carry request data or SQL parameters.
            message = f"卫戍协议同步执行失败（{type(exc).__name__}）"
            logger.error("%s", message)
            run_logs.close()
            if run_id is not None and manual_run_id is None:
                write_job_run(run_id, JOB_ID, status="error", message=message, stats={"phase": "error"}, finished=True)
            raise RuntimeError(message).with_traceback(exc.__traceback__) from None

    # Store scheduled logs before making the run terminal so the UI can stop polling safely.
    if run_id is None:
        return did_work
    if progress.paused_until is not None:
        skip_message = f"森空岛限流中，卫戍协议暂停至 {progress.paused_until}"
    total = progress.ok + progress.failed
    if total:
        message = f"已处理 {total} 项同步，成功 {progress.ok} 项，未完成 {progress.failed} 项"
        phase = "done"
    else:
        message = skip_message or "本轮没有到期的战绩或版本资源同步"
        phase = "skip"
        logger.info("%s", message)
    write_job_run(
        run_id,
        JOB_ID,
        status="warning" if progress.failed or skip_message else "ok",
        message=message,
        stats={"phase": phase, "result": {"counts": {"total": total, "ok": progress.ok, "failed": progress.failed}}},
        finished=True,
    )
    return did_work


def stronghold_sync_job_wrapper() -> bool:
    try:
        with job_execution_lock(JOB_ID):
            return stronghold_sync_job()
    except JobExecutionBusy:
        return False
