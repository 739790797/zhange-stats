"""塔科夫联机大厅画板记号写入与删除。"""

from __future__ import annotations

import math
from datetime import datetime
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.core.timeutil import now_naive, to_naive
from app.models.tarkov import TarkovRaidRoomMark
from app.models.user import User
from app.services.tarkov.raid_rooms_parsing import (
    LINE_MIN_LEN,
    MARK_LINE,
    MARK_PIN,
    MARK_STROKE,
    MARK_TEXT,
    MAX_LINES,
    MAX_PINS,
    MAX_ROOM_MARKS,
    MAX_STROKES,
    MAX_TEXTS,
    RaidRoomError,
    _coord,
    _display_name,
    _floor,
    normalize_mark_label,
    normalize_stroke_points,
    serialize_mark,
)


def _rooms_mod():
    from app.services.tarkov import raid_rooms

    return raid_rooms


def _mark_count(db: Session, room_id: int, kind: str, map_slug: str) -> int:
    return int(
        db.scalar(
            select(func.count())
            .select_from(TarkovRaidRoomMark)
            .where(
                TarkovRaidRoomMark.room_id == room_id,
                TarkovRaidRoomMark.kind == kind,
                TarkovRaidRoomMark.map_slug == map_slug,
            )
        )
        or 0
    )


def add_mark(
    db: Session,
    public_id: str,
    user: User,
    *,
    kind: str,
    floor: str | None,
    x: Any,
    z: Any,
    x2: Any = None,
    z2: Any = None,
    points: Any = None,
    label: str | None = None,
    now: datetime | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    stamp = to_naive(now or now_naive())
    room = _rooms_mod()._get_room(db, public_id)
    _rooms_mod()._require_active_member(db, room, user, now=now)
    slug = _rooms_mod()._require_view_map(room.public_id, user.id)
    mark_kind = (kind or "").strip().lower()
    if mark_kind not in {MARK_PIN, MARK_LINE, MARK_STROKE, MARK_TEXT}:
        raise RaidRoomError("记号类型无效")
    if mark_kind == MARK_PIN and _mark_count(db, room.id, MARK_PIN, slug) >= MAX_PINS:
        raise RaidRoomError("钉点已满", 409)
    if mark_kind == MARK_LINE and _mark_count(db, room.id, MARK_LINE, slug) >= MAX_LINES:
        raise RaidRoomError("直线已满", 409)
    if mark_kind == MARK_STROKE and _mark_count(db, room.id, MARK_STROKE, slug) >= MAX_STROKES:
        raise RaidRoomError("笔画已满", 409)
    if mark_kind == MARK_TEXT and _mark_count(db, room.id, MARK_TEXT, slug) >= MAX_TEXTS:
        raise RaidRoomError("文字已满", 409)
    if (
        db.scalar(select(func.count()).select_from(TarkovRaidRoomMark).where(TarkovRaidRoomMark.room_id == room.id))
        or 0
    ) >= MAX_ROOM_MARKS:
        # 分图上限之外再加整房总量，否则每换一张图都能把画板堆满，快照随地图数膨胀。
        raise RaidRoomError("本房记号已满", 409)
    if mark_kind == MARK_TEXT:
        text = normalize_mark_label(label)
    elif mark_kind == MARK_PIN and isinstance(label, str) and label.strip():
        text = normalize_mark_label(label)
    else:
        text = ""
    start_x = _coord(x, "x")
    start_z = _coord(z, "z")
    end_x = end_z = None
    points_json: list[list[float]] | None = None
    if mark_kind == MARK_LINE:
        end_x = _coord(x2, "x2")
        end_z = _coord(z2, "z2")
        if math.hypot(end_x - start_x, end_z - start_z) < LINE_MIN_LEN:
            raise RaidRoomError("直线太短")
    elif mark_kind == MARK_STROKE:
        raw_points = points if isinstance(points, list) and points else [[start_x, start_z]]
        points_json = normalize_stroke_points(raw_points)
        start_x, start_z = points_json[0]
        if len(points_json) > 1:
            end_x, end_z = points_json[-1]
    row = TarkovRaidRoomMark(
        room_id=room.id,
        author_user_id=user.id,
        kind=mark_kind,
        map_slug=slug,
        floor=_floor(floor),
        x=start_x,
        z=start_z,
        x2=end_x,
        z2=end_z,
        points_json=points_json,
        label=text,
        created_at=stamp,
    )
    db.add(row)
    db.flush()
    snapshot = _rooms_mod().serialize_room(db, room, viewer=user)
    mark = next((item for item in snapshot["marks"] if item["id"] == row.id), None)
    if mark is None:
        mark = serialize_mark(row, _display_name(user))
    return snapshot, mark


def move_text_mark(
    db: Session,
    public_id: str,
    user: User,
    mark_id: int,
    *,
    x: Any,
    z: Any,
    label: str | None = None,
    now: datetime | None = None,
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    room = _rooms_mod()._get_room(db, public_id)
    _rooms_mod()._require_active_member(db, room, user, now=now)
    slug = _rooms_mod()._require_view_map(room.public_id, user.id)
    row = db.scalar(
        select(TarkovRaidRoomMark).where(
            TarkovRaidRoomMark.id == mark_id,
            TarkovRaidRoomMark.room_id == room.id,
        )
    )
    if row is None or (row.map_slug or "") != slug:
        return _rooms_mod().serialize_room(db, room, viewer=user), None
    if row.kind not in {MARK_TEXT, MARK_PIN}:
        raise RaidRoomError("只能编辑文字或钉点")
    if row.author_user_id != user.id and room.host_user_id != user.id:
        # 和删除同一条规则：只能动自己的记号，房主可以动全房的。
        raise RaidRoomError("只能移动自己的记号", 403)
    row.x = _coord(x, "x")
    row.z = _coord(z, "z")
    if label is not None:
        if row.kind == MARK_TEXT:
            row.label = normalize_mark_label(label)
        elif isinstance(label, str) and label.strip():
            row.label = normalize_mark_label(label)
        else:
            row.label = ""
    db.flush()
    snapshot = _rooms_mod().serialize_room(db, room, viewer=user)
    mark = next((item for item in snapshot["marks"] if item["id"] == row.id), None)
    if mark is None:
        mark = serialize_mark(row, _display_name(user))
    return snapshot, mark


def remove_mark(
    db: Session,
    public_id: str,
    user: User,
    mark_id: int,
    *,
    now: datetime | None = None,
) -> tuple[dict[str, Any], bool]:
    room = _rooms_mod()._get_room(db, public_id)
    _rooms_mod()._require_active_member(db, room, user, now=now)
    slug = _rooms_mod()._require_view_map(room.public_id, user.id)
    row = db.scalar(
        select(TarkovRaidRoomMark).where(
            TarkovRaidRoomMark.id == mark_id,
            TarkovRaidRoomMark.room_id == room.id,
        )
    )
    if row is None or (row.map_slug or "") != slug:
        return _rooms_mod().serialize_room(db, room, viewer=user), False
    if row.author_user_id != user.id and room.host_user_id != user.id:
        raise RaidRoomError("只能删除自己的记号", 403)
    db.delete(row)
    db.flush()
    return _rooms_mod().serialize_room(db, room, viewer=user), True


def undo_own_mark(
    db: Session,
    public_id: str,
    user: User,
    *,
    now: datetime | None = None,
) -> tuple[dict[str, Any], int | None]:
    room = _rooms_mod()._get_room(db, public_id)
    _rooms_mod()._require_active_member(db, room, user, now=now)
    slug = _rooms_mod()._require_view_map(room.public_id, user.id)
    row = db.scalar(
        select(TarkovRaidRoomMark)
        .where(
            TarkovRaidRoomMark.room_id == room.id,
            TarkovRaidRoomMark.author_user_id == user.id,
            TarkovRaidRoomMark.map_slug == slug,
        )
        .order_by(TarkovRaidRoomMark.created_at.desc(), TarkovRaidRoomMark.id.desc())
        .limit(1)
    )
    if row is None:
        return _rooms_mod().serialize_room(db, room, viewer=user), None
    mark_id = row.id
    db.delete(row)
    db.flush()
    return _rooms_mod().serialize_room(db, room, viewer=user), mark_id


def clear_marks(
    db: Session,
    public_id: str,
    user: User,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    room = _rooms_mod()._get_room(db, public_id)
    _rooms_mod()._require_active_member(db, room, user, now=now)
    slug = _rooms_mod()._require_view_map(room.public_id, user.id)
    if room.host_user_id != user.id:
        raise RaidRoomError("只有房主可以清板", 403)
    db.execute(
        delete(TarkovRaidRoomMark)
        .where(
            TarkovRaidRoomMark.room_id == room.id,
            TarkovRaidRoomMark.map_slug == slug,
        )
        .execution_options(synchronize_session=False)
    )
    db.flush()
    return _rooms_mod().serialize_room(db, room, viewer=user)
