"""Resumable official recruitment history archive for joined Arknights roles."""

from __future__ import annotations

import logging
import time
from dataclasses import asdict, dataclass, field
from datetime import timedelta
from uuid import uuid4

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.crypto_secret import decrypt_secret
from app.core.database import SessionLocal
from app.core.timeutil import now_naive
from app.models.arknights_gacha import ArknightsGachaOfficialPull, ArknightsGachaProfile, ArknightsGachaSyncState
from app.models.checkin_role_pref import CheckinRolePref
from app.models.member import Member
from app.models.skland import SklandBind
from app.models.user import User
from app.services.checkin.role_prefs import PLATFORM_SKLAND
from app.services.job_execution_lock import JobExecutionBusy, job_execution_lock
from app.services.job_run_progress import create_or_reuse_job_run
from app.services.platform_features import is_feature_enabled
from app.services.scheduler_config import GACHA_SYNC_JOB_ID, load_scheduler_config
from app.services.skland.arknights_gacha import lock_gacha_profile
from app.services.skland.arknights_gacha_client import (
    Cursor,
    OfficialGachaClient,
    OfficialGachaError,
    OfficialGachaPull,
)
from app.services.skland.client import GAME_ARKNIGHTS

GACHA_SYNC_FEATURE = "skland.arknights.gacha_sync"
_MAX_ROLES_PER_TICK = 4
_MAX_PAGES_PER_ROLE = 20
_RETRY_MINUTES = {"limited": 30, "retry": 15, "reauth": 1440, "not_bound": 1440}
logger = logging.getLogger("zhange.arknights_gacha")


@dataclass(frozen=True)
class GachaTarget:
    user_id: int
    uid: str
    bind_id: int
    token_enc: str = field(repr=False)


@dataclass
class GachaProgress:
    generation: str
    anchors: dict[str, str] = field(default_factory=dict)
    remaining: list[str] | None = None
    head: str | None = None
    cursor: Cursor | None = None
    overlap: bool = False

    @classmethod
    def from_state(cls, progress: dict) -> GachaProgress:
        return cls(
            generation=progress.get("generation") or uuid4().hex,
            anchors=dict(progress.get("anchors", {})),
            remaining=list(progress["remaining"]) if progress.get("remaining") is not None else None,
            head=progress.get("head"),
            cursor=tuple(progress["cursor"]) if progress.get("cursor") else None,
            overlap=bool(progress.get("overlap")),
        )

    def record_page(self, pulls: list[OfficialGachaPull], has_more: bool) -> None:
        if not self.remaining:
            raise RuntimeError("gacha sync progress has no remaining categories")
        category = self.remaining[0]
        if pulls and self.head is None:
            self.head = pulls[0].key
        if not has_more or self.overlap:
            if self.head is not None:
                self.anchors[category] = self.head
            self.remaining.pop(0)
            self.head, self.cursor, self.overlap = None, None, False
            return
        self.cursor = pulls[-1].cursor
        # Fetch one more page after the last complete sync's anchor. This also
        # catches late records appearing just below the previous newest pull.
        anchor = self.anchors.get(category)
        self.overlap = anchor is not None and any(pull.key == anchor for pull in pulls)


class _BudgetReached(RuntimeError):
    pass


class _TargetChanged(RuntimeError):
    pass


def _targets_query():
    return (
        select(User.id, CheckinRolePref.role_uid, SklandBind.id, SklandBind.token_enc)
        .select_from(CheckinRolePref)
        .join(Member, Member.id == CheckinRolePref.member_id)
        .join(User, User.id == Member.user_id)
        .join(SklandBind, SklandBind.member_id == Member.id)
        .where(
            CheckinRolePref.platform == PLATFORM_SKLAND,
            CheckinRolePref.game_code == GAME_ARKNIGHTS,
            CheckinRolePref.included.is_(True),
            User.anonymized_at.is_(None),
        )
    )


def due_gacha_targets(db: Session, *, force: bool = False) -> list[GachaTarget]:
    profile, state = ArknightsGachaProfile, ArknightsGachaSyncState
    statement = (
        _targets_query()
        .outerjoin(profile, (profile.user_id == User.id) & (profile.uid == CheckinRolePref.role_uid))
        .outerjoin(state, state.profile_id == profile.id)
        .where(or_(state.profile_id.is_(None), state.status != "paused"))
        .order_by(state.next_attempt_at, User.id, CheckinRolePref.role_uid)
        .limit(_MAX_ROLES_PER_TICK)
    )
    if not force:
        statement = statement.where(or_(state.next_attempt_at.is_(None), state.next_attempt_at <= now_naive()))
    return [GachaTarget(*row) for row in db.execute(statement)]


def load_gacha_sync_state(db: Session, profile: ArknightsGachaProfile) -> ArknightsGachaSyncState:
    """Create state while the parent profile is locked by the caller."""
    state = db.get(ArknightsGachaSyncState, profile.id, populate_existing=True, with_for_update=True)
    if state is None:
        state = ArknightsGachaSyncState(profile_id=profile.id, status="pending", progress={})
        db.add(state)
    return state


def _lock_current_state(
    db: Session,
    target: GachaTarget,
    generation: str | None = None,
) -> tuple[ArknightsGachaProfile, ArknightsGachaSyncState]:
    current = db.execute(
        _targets_query().where(User.id == target.user_id, CheckinRolePref.role_uid == target.uid).with_for_update()
    ).one_or_none()
    if current is None or GachaTarget(*current) != target:
        raise _TargetChanged
    profile = lock_gacha_profile(db, target.user_id, target.uid, create=generation is None)
    if profile is None:
        raise _TargetChanged
    state = load_gacha_sync_state(db, profile)
    if state.status == "paused" or (generation is not None and state.progress.get("generation") != generation):
        raise _TargetChanged
    return profile, state


def _save_page(db: Session, profile_id: int, pulls: list[OfficialGachaPull]) -> int:
    distinct = {pull.key: pull for pull in pulls}
    if not distinct:
        return 0
    existing = set(
        db.scalars(
            select(ArknightsGachaOfficialPull.record_key).where(
                ArknightsGachaOfficialPull.profile_id == profile_id,
                ArknightsGachaOfficialPull.record_key.in_(distinct),
            )
        )
    )
    keys = distinct.keys() - existing
    db.add_all(
        [ArknightsGachaOfficialPull(profile_id=profile_id, record_key=key, **asdict(distinct[key])) for key in keys]
    )
    return len(keys)


def _save_progress(state: ArknightsGachaSyncState, progress: GachaProgress, interval_minutes: int) -> None:
    finished = progress.remaining == []
    if finished:
        progress.remaining = None
        state.last_synced_at = now_naive()
    state.progress = asdict(progress)
    state.status = "ok" if finished else "partial"
    state.next_attempt_at = now_naive() + timedelta(minutes=interval_minutes if finished else 1)


def sync_gacha_role(
    db: Session,
    client: OfficialGachaClient,
    target: GachaTarget,
    interval_minutes: int,
    *,
    page_budget: int = _MAX_PAGES_PER_ROLE,
) -> tuple[str, int]:
    inserted = 0
    try:
        _, state = _lock_current_state(db, target)
        progress = GachaProgress.from_state(state.progress)
        state.progress = asdict(progress)
        db.commit()
    except _TargetChanged:
        db.rollback()
        return "skipped", 0

    try:
        upstream = client.login(decrypt_secret(target.token_enc), target.uid)
        if progress.remaining is None:
            progress.remaining = client.categories(upstream)
            # Keep the anchors for categories currently listed by the user center.
            progress.anchors = {key: progress.anchors[key] for key in progress.remaining if key in progress.anchors}
            profile, state = _lock_current_state(db, target, progress.generation)
            profile.role_name = upstream.role.name
            profile.channel_name = upstream.role.channel_name
            finished = not progress.remaining
            _save_progress(state, progress, interval_minutes)
            db.commit()
            if finished:
                return "ok", 0

        if not progress.remaining:
            _, state = _lock_current_state(db, target, progress.generation)
            _save_progress(state, progress, interval_minutes)
            db.commit()
            return "ok", inserted

        for _ in range(page_budget):
            if not progress.remaining:
                break
            category = progress.remaining[0]
            page = client.page(upstream, category, progress.cursor)
            profile, state = _lock_current_state(db, target, progress.generation)
            added = _save_page(db, profile.id, page.pulls)
            progress.record_page(page.pulls, page.has_more)
            finished = not progress.remaining
            _save_progress(state, progress, interval_minutes)
            db.commit()
            inserted += added
            if finished:
                return "ok", inserted
        return "partial", inserted
    except _TargetChanged:
        db.rollback()
        return "skipped", inserted
    except (_BudgetReached, OfficialGachaError) as exc:
        db.rollback()
        try:
            _, state = _lock_current_state(db, target, progress.generation)
        except _TargetChanged:
            db.rollback()
            return "skipped", inserted
        status = exc.kind if isinstance(exc, OfficialGachaError) else "partial"
        state.status = status
        state.next_attempt_at = now_naive() + timedelta(minutes=_RETRY_MINUTES.get(status, 1))
        db.commit()
        if isinstance(exc, OfficialGachaError):
            logger.debug("official gacha query failed stage=%s kind=%s", exc.stage, status)
        return status, inserted


def _run_tick(db: Session, targets: list[GachaTarget], interval_minutes: int) -> dict[str, int]:
    stats = {"ok": 0, "partial": 0, "failed": 0, "skipped": 0, "added": 0}
    deadline = time.monotonic() + 40
    earliest = time.monotonic()

    def pace_requests() -> None:
        nonlocal earliest
        now = time.monotonic()
        if max(now, earliest) >= deadline:
            raise _BudgetReached
        if earliest > now:
            time.sleep(earliest - now)
        earliest = time.monotonic() + 0.25

    client = OfficialGachaClient(before_request=pace_requests)
    for target in targets:
        if time.monotonic() >= deadline:
            break
        try:
            status, added = sync_gacha_role(db, client, target, interval_minutes)
        except Exception:  # noqa: BLE001
            db.rollback()
            logger.exception("official gacha sync unexpected error user_id=%s", target.user_id)
            stats["failed"] += 1
            continue
        stats[status if status in ("ok", "partial", "skipped") else "failed"] += 1
        stats["added"] += added
        if status == "limited":
            # Apply the cooldown to the job, not just the affected role.
            from app.core.ephemeral_kv import ephemeral_set

            ephemeral_set(f"{GACHA_SYNC_JOB_ID}:cooldown", "1", ttl_sec=30 * 60)
            break
    return stats


def gacha_sync_job_wrapper(*, force: bool = False) -> bool:
    from app.core.ephemeral_kv import ephemeral_get

    try:
        with job_execution_lock(GACHA_SYNC_JOB_ID), SessionLocal() as db:
            if not is_feature_enabled(db, GACHA_SYNC_FEATURE) or ephemeral_get(f"{GACHA_SYNC_JOB_ID}:cooldown"):
                return False
            cfg = load_scheduler_config(db)[GACHA_SYNC_JOB_ID]
            targets = due_gacha_targets(db, force=force)
            db.rollback()
            if not targets:
                return False
            job = create_or_reuse_job_run(db, GACHA_SYNC_JOB_ID, message="正在同步官网寻访记录")
            db.flush()
            run_id = job.id
            db.commit()
            try:
                stats = _run_tick(db, targets, cfg["interval_minutes"])
            except Exception:
                db.rollback()
                # No upstream response or credentials are recorded in job history.
                row = db.get(type(job), run_id)
                row.status, row.message, row.finished_at = "error", "官网寻访同步任务失败", now_naive()
                db.commit()
                raise
            row = db.get(type(job), run_id)
            row.stats = stats
            row.status = "warning" if stats["failed"] or stats["partial"] else "ok"
            row.message = f"完成 {stats['ok']} 个角色，续跑 {stats['partial']} 个，异常 {stats['failed']} 个，新增 {stats['added']} 抽"
            row.finished_at = now_naive()
            db.commit()
            return True
    except JobExecutionBusy:
        return False
