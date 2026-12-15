"""用户与成员 1:1 同步。"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.member import Member
from app.models.user import User


def ensure_user_member(db: Session, user: User) -> Member:
    """确保用户有且仅有一个成员档案，昵称与 display_name 对齐。"""
    member = db.scalars(select(Member).where(Member.user_id == user.id)).first()
    if not member:
        member = Member(
            nickname=user.display_name or user.username,
            user_id=user.id,
        )
        db.add(member)
        db.flush()
    else:
        name = user.display_name or user.username
        if member.nickname != name:
            member.nickname = name
    return member


def delete_member_cascade(db: Session, member: Member) -> None:
    """删除成员；关联表依赖 DB ON DELETE CASCADE（平台 bind/logs、Steam 时序与好友）。"""
    db.delete(member)
    db.flush()


def delete_user_with_member(db: Session, user: User) -> None:
    """删除用户并同步删除其成员。"""
    member = db.scalars(select(Member).where(Member.user_id == user.id)).first()
    if member:
        delete_member_cascade(db, member)
        # 已加载的 user.member 还指着这行：不过期的话 delete(user) 会沿级联再删一遍（0 行匹配 → SAWarning）
        db.expire(user, ["member"])
    db.delete(user)
    db.flush()


def sync_users_and_members(db: Session) -> dict[str, int]:
    """
    修复存量：
    - 每个用户补齐成员
    - 同步成员昵称 = 用户显示名
    - 删除无关联用户的孤儿成员
    """
    created = 0
    synced = 0
    removed = 0

    users = db.scalars(select(User)).all()
    for user in users:
        if user.anonymized_at is not None:
            continue
        before = db.scalars(select(Member).where(Member.user_id == user.id)).first()
        # ensure 拿到的是同一个对象、原地改昵称：先记下旧值
        old_nickname = before.nickname if before is not None else None
        member = ensure_user_member(db, user)
        if before is None:
            created += 1
        elif old_nickname != member.nickname:
            synced += 1

    orphans = db.scalars(select(Member).where(Member.user_id.is_(None))).all()
    for member in orphans:
        delete_member_cascade(db, member)
        removed += 1

    # 同一用户若误绑多个成员（理论上 unique），保留最早的
    for user in users:
        members = db.scalars(select(Member).where(Member.user_id == user.id).order_by(Member.id.asc())).all()
        for extra in members[1:]:
            extra.user_id = None
            delete_member_cascade(db, extra)
            removed += 1

    db.commit()
    return {"created": created, "synced": synced, "removed": removed}
