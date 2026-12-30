"""轮询与换绑共同使用的 Steam 开放段边界；调用方先锁定成员并负责提交。"""

from __future__ import annotations

from datetime import datetime
from typing import TypeVar

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.timeutil import to_naive
from app.models.play_session import PlaySession
from app.models.presence_segment import PresenceSegment

_Segment = TypeVar("_Segment", PresenceSegment, PlaySession)


def open_steam_rows(db: Session, model: type[_Segment], member_id: int) -> list[_Segment]:
    """按起点从新到旧排列；同起点时最后观测较晚的一条优先。"""
    return list(
        db.scalars(
            select(model)
            .where(model.member_id == member_id, model.ended_at.is_(None), model.source == "steam")
            .order_by(model.started_at.desc(), model.last_seen_at.desc(), model.id.desc())
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    )


def close_superseded(rows: list[_Segment], sampled_at: datetime | None = None) -> int:
    """只保留最新段。轮询按后继起点切分；解绑没有新采样，不能填补未观测的间隙。"""
    for i in range(len(rows) - 1, 0, -1):
        older, newer = rows[i], rows[i - 1]
        boundary = to_naive(newer.started_at)
        last = to_naive(older.last_seen_at)
        # 同一状态的旧段可能反而有更晚的有效采样。先接续到新段，避免丢掉并集的尾部。
        if (
            last > to_naive(newer.last_seen_at)
            and older.steam_app_id == newer.steam_app_id
            and getattr(older, "status", None) == getattr(newer, "status", None)
        ):
            newer.last_seen_at = last
        limit = to_naive(sampled_at) if sampled_at is not None else last
        older.ended_at = max(to_naive(older.started_at), min(boundary, limit))
        if last > older.ended_at:
            older.last_seen_at = older.ended_at
    return max(0, len(rows) - 1)
