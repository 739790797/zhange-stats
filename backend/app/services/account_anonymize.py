"""注销账号：保留 users.id（联机历史外键），清空凭证与可识别资料。"""

from __future__ import annotations

import logging
import secrets
from collections.abc import Callable

from sqlalchemy import delete, event, select, update
from sqlalchemy.orm import Session

from app.core.security import bump_token_version, hash_password
from app.core.timeutil import now_naive
from app.models.articles import Article, ArticleAuthor
from app.models.autochess import AutochessRun
from app.models.moyu import MoyuGameSave
from app.models.arknights_gacha import (
    ArknightsGachaOfficialPull,
    ArknightsGachaProfile,
    ArknightsGachaPull,
    ArknightsGachaSyncState,
)
from app.models.job_run import JobRun
from app.models.member import Member
from app.models.register_challenge import RegisterChallenge
from app.models.tarkov import (
    TarkovRaidRoom,
    TarkovRaidRoomMember,
    TarkovUserCollectionLayout,
    TarkovUserCollectionOwn,
    TarkovUserCollectionPlacement,
    TarkovUserHideoutLevel,
    TarkovUserKeyOwn,
    TarkovUserMapFilter,
    TarkovUserProfile,
    TarkovUserRaidLog,
    TarkovUserRaidPrep,
    TarkovUserTaskDone,
    TarkovUserTaskFailed,
    TarkovUserTaskObjectiveDone,
    TarkovUserTaskStarted,
    TarkovUserTaskCleared,
    TarkovUserTaskReset,
)
from app.models.user import User, UserRole
from app.services.auth_config import admins_remaining, lock_admin_ids
from app.services.avatar_store import delete_avatar_file, is_custom_avatar_url, unlink_avatar_file
from app.services.member_sync import delete_member_cascade
from app.services.skland.session_cache import invalidate_skland_session

logger = logging.getLogger(__name__)
_POST_COMMIT_INFO_KEY = "_zhange_post_commit_callbacks"
_POST_COMMIT_HOOKED_KEY = "_zhange_post_commit_hooked"


def _schedule_after_commit(db: Session, callback: Callable[[], None]) -> None:
    callbacks: list[Callable[[], None]] = db.info.setdefault(_POST_COMMIT_INFO_KEY, [])
    callbacks.append(callback)
    if db.info.get(_POST_COMMIT_HOOKED_KEY):
        return
    db.info[_POST_COMMIT_HOOKED_KEY] = True

    def _run_callbacks(session: Session) -> None:
        pending: list[Callable[[], None]] = session.info.pop(_POST_COMMIT_INFO_KEY, [])
        for fn in pending:
            try:
                fn()
            except Exception:  # noqa: BLE001
                logger.exception("post-commit account cleanup callback failed")

    def _clear_callbacks(session: Session) -> None:
        session.info.pop(_POST_COMMIT_INFO_KEY, None)

    event.listen(db, "after_commit", _run_callbacks)
    event.listen(db, "after_rollback", _clear_callbacks)


ANONYMIZED_DISPLAY_NAME = "已注销用户"
JOB_KEY = "account_anonymize"

# 只删纯个人的塔科夫进度 / 偏好 / 对局记录；联机房间里的成员、标记、钥匙等行留给房间历史，靠 users.id 保留关联
PERSONAL_TARKOV_MODELS = (
    TarkovUserTaskDone,
    TarkovUserTaskFailed,
    TarkovUserTaskStarted,
    TarkovUserTaskObjectiveDone,
    TarkovUserTaskReset,
    TarkovUserTaskCleared,
    TarkovUserKeyOwn,
    TarkovUserCollectionOwn,
    TarkovUserCollectionLayout,
    TarkovUserCollectionPlacement,
    TarkovUserProfile,
    TarkovUserMapFilter,
    TarkovUserHideoutLevel,
    TarkovUserRaidLog,
    TarkovUserRaidPrep,
)


class AccountAnonymizeError(Exception):
    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def user_is_anonymized(user: User) -> bool:
    return user.anonymized_at is not None


def anonymize_user_account(
    db: Session,
    user: User,
    *,
    actor_id: int | None,
) -> User:
    """保留 users 行；解绑平台、删草稿与头像。已注销则幂等返回。"""
    if user.anonymized_at is not None:
        return user

    was_admin = user.is_admin_user
    if was_admin:
        others = [uid for uid in lock_admin_ids(db) if uid != user.id]
        if not others:
            raise AccountAnonymizeError("系统至少保留一名管理员")

    drafts = db.scalars(select(Article).where(Article.author_user_id == user.id, Article.status == "draft")).all()
    for row in drafts:
        db.delete(row)

    author = db.scalars(select(ArticleAuthor).where(ArticleAuthor.user_id == user.id)).first()
    if author is not None:
        db.delete(author)

    member = db.scalars(select(Member).where(Member.user_id == user.id)).first()
    member_id: int | None = None
    unlink_avatar_member_id: int | None = None
    if member is not None:
        member_id = member.id
        if is_custom_avatar_url(member.avatar_url):
            # 仅在事务内标记删除；物理删盘延后到 commit 成功之后，避免回滚丢图
            delete_avatar_file(member.id, db=db, unlink=False)
            unlink_avatar_member_id = member.id
        delete_member_cascade(db, member)

    for model in PERSONAL_TARKOV_MODELS:
        db.execute(delete(model).where(model.user_id == user.id).execution_options(synchronize_session=False))
    gacha_profile_ids = select(ArknightsGachaProfile.id).where(ArknightsGachaProfile.user_id == user.id)
    for model in (ArknightsGachaPull, ArknightsGachaOfficialPull, ArknightsGachaSyncState):
        db.execute(
            delete(model).where(model.profile_id.in_(gacha_profile_ids)).execution_options(synchronize_session=False)
        )
    db.execute(
        delete(ArknightsGachaProfile)
        .where(ArknightsGachaProfile.user_id == user.id)
        .execution_options(synchronize_session=False)
    )
    # 房间行入座时抄了一份显示名，历史留着但名字换掉；同时在提交后立即驱逐该账号在各房间的在线 WS 连接
    room_public_ids = [
        str(pid)
        for pid in db.scalars(
            select(TarkovRaidRoom.public_id)
            .join(TarkovRaidRoomMember, TarkovRaidRoomMember.room_id == TarkovRaidRoom.id)
            .where(TarkovRaidRoomMember.user_id == user.id)
            .distinct()
        ).all()
        if pid
    ]
    db.execute(
        update(TarkovRaidRoomMember)
        .where(TarkovRaidRoomMember.user_id == user.id)
        .values({TarkovRaidRoomMember.display_name: ANONYMIZED_DISPLAY_NAME})
        .execution_options(synchronize_session=False)
    )
    db.execute(
        update(TarkovRaidRoom)
        .where(TarkovRaidRoom.host_user_id == user.id)
        .values({TarkovRaidRoom.host_display_name: ANONYMIZED_DISPLAY_NAME})
        .execution_options(synchronize_session=False)
    )
    # 战鸽自走棋：清理未完成的个人续玩存档并标记放弃；已结算排行榜记录与镜像池行靠 users.id 保留，随账号展示为「已注销用户」
    db.execute(
        update(AutochessRun)
        .where(AutochessRun.user_id == user.id, AutochessRun.status == "active")
        .values(
            {
                AutochessRun.status: "abandoned",
                AutochessRun.active_state_json: None,
                AutochessRun.updated_at: now_naive(),
            }
        )
        .execution_options(synchronize_session=False)
    )
    # 摸鱼合集：注销账号删除该用户的云端游戏存档
    db.execute(delete(MoyuGameSave).where(MoyuGameSave.user_id == user.id).execution_options(synchronize_session=False))
    target_user_id = user.id

    def _post_commit_cleanup() -> None:
        if unlink_avatar_member_id is not None:
            unlink_avatar_file(unlink_avatar_member_id)
        if member_id is not None:
            invalidate_skland_session(member_id)
        if room_public_ids:
            from app.services.tarkov.raid_room_hub import hub as raid_room_hub

            for pid in room_public_ids:
                raid_room_hub.evict(pid, target_user_id, code=4401)

    now = now_naive()
    email = (user.email or "").strip().lower()
    if email:
        db.execute(
            delete(RegisterChallenge)
            .where(RegisterChallenge.email == email)
            .execution_options(synchronize_session=False)
        )
    user.email = None
    user.email_verified = False
    user.display_name = ANONYMIZED_DISPLAY_NAME
    user.username = f"deleted_{user.id}"
    user.password_hash = hash_password(secrets.token_urlsafe(32))
    user.apply_role(UserRole.user)
    user.anonymized_at = now
    bump_token_version(user)
    if was_admin and admins_remaining(db) < 1:
        raise AccountAnonymizeError("系统至少保留一名管理员")

    job = JobRun(
        job_key=JOB_KEY,
        status="ok",
        message=f"anonymize user_id={user.id} actor_id={actor_id}",
        stats={"user_id": user.id, "actor_id": actor_id},
        started_at=now,
        finished_at=now,
    )
    db.add(job)
    db.flush()
    _schedule_after_commit(db, _post_commit_cleanup)
    return user
