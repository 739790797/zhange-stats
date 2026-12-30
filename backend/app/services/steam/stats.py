"""Steam 游玩会话日历与总览聚合。"""

from __future__ import annotations

from calendar import monthrange
from collections import Counter
from datetime import date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload, load_only

from app.core.timeutil import day_bounds, ensure, now, to_naive, today
from app.models.member import Member
from app.models.play_session import PlaySession
from app.models.presence_segment import PresenceSegment
from app.models.user import User
from app.services.steam.display import member_steam_presentation
from app.services.steam.friends import (
    visibility_meta,
    visible_member_ids_for_user,
)
from app.services.steam.game_names import resolve_app_icons, resolve_app_names
from app.services.steam.timeline import (
    TimelineWindow,
    localize,
    overlap_seconds,
    project_sessions,
    project_timeline,
    segment_end,
)


def _to_aware(dt: datetime) -> datetime:
    return ensure(dt)


def _to_db_naive(dt: datetime) -> datetime:
    """库内 DateTime 存北京墙钟；查询窗口转成 naive 再比较。"""
    return to_naive(dt)


def _range_for(granularity: str, anchor: date) -> tuple[date, date]:
    if granularity == "day":
        return anchor, anchor
    if granularity == "week":
        start = anchor - timedelta(days=anchor.weekday())  # Monday
        return start, start + timedelta(days=6)
    if granularity == "month":
        start = anchor.replace(day=1)
        last = monthrange(anchor.year, anchor.month)[1]
        return start, anchor.replace(day=last)
    if granularity == "year":
        return date(anchor.year, 1, 1), date(anchor.year, 12, 31)
    raise ValueError(f"不支持的粒度: {granularity}")


def _day_bounds(d: date) -> tuple[datetime, datetime]:
    return day_bounds(d)


def _overlapping_rows(db: Session, stmt, model, ws: datetime) -> list:
    """与窗口有交集 = 窗口内结束或仍在进行。

    拆成两条查询而不写 OR，各自能走 (member_id, ended_at) 索引；收尾时 last_seen_at 与
    ended_at 同时写，last_seen_at 不会晚于 ended_at，不必再按它筛。
    """
    return list(db.scalars(stmt.where(model.ended_at >= ws)).unique().all()) + list(
        db.scalars(stmt.where(model.ended_at.is_(None))).unique().all()
    )


def _sessions_in_window(
    db: Session,
    window_start: datetime,
    window_end: datetime,
    member_id: int | None = None,
    member_ids: set[int] | None = None,
    *,
    newest_first: bool = True,
) -> list[PlaySession]:
    ws = _to_db_naive(window_start)
    we = _to_db_naive(window_end)
    stmt = (
        select(PlaySession)
        .options(
            load_only(
                PlaySession.id,
                PlaySession.member_id,
                PlaySession.steam_app_id,
                PlaySession.game_name,
                PlaySession.started_at,
                PlaySession.ended_at,
                PlaySession.last_seen_at,
                PlaySession.source,
            )
        )
        .where(
            PlaySession.source == "steam",
            PlaySession.started_at < we,
        )
    )
    if member_id is not None:
        stmt = stmt.where(PlaySession.member_id == member_id)
    elif member_ids is not None:
        if not member_ids:
            return []
        stmt = stmt.where(PlaySession.member_id.in_(member_ids))
    rows = _overlapping_rows(db, stmt, PlaySession, ws)
    return sorted(rows, key=lambda s: _to_aware(s.started_at), reverse=newest_first)


def build_calendar(
    db: Session,
    granularity: str,
    anchor: date,
    viewer: User,
) -> dict:
    visible_ids = visible_member_ids_for_user(db, viewer)
    meta = visibility_meta(db, viewer, visible_ids)
    range_start, range_end = _range_for(granularity, anchor)
    window_start, _ = _day_bounds(range_start)
    _, window_end = _day_bounds(range_end)

    sessions = _sessions_in_window(db, window_start, window_end, member_ids=visible_ids)
    member_map = {
        m.id: m for m in db.scalars(select(Member).where(Member.id.in_({s.member_id for s in sessions} or [-1]))).all()
    }

    as_of = now()
    # 总格和成员格只累计同一批正时长交集。
    day_seconds: dict[str, int] = {}
    day_counts: dict[str, int] = {}
    member_day_seconds: dict[int, dict[str, int]] = {}
    member_day_counts: Counter[tuple[int, str]] = Counter()
    member_meta: dict[int, dict] = {}

    d = range_start
    while d <= range_end:
        key = d.isoformat()
        day_seconds[key] = 0
        day_counts[key] = 0
        d += timedelta(days=1)

    for s in sessions:
        mid = s.member_id
        if mid not in member_meta:
            pres = member_steam_presentation(member_map.get(mid), fallback_id=mid)
            member_meta[mid] = {
                "member_id": mid,
                "member_nickname": pres["member_nickname"],
                "avatar_url": pres["avatar_url"],
            }
            member_day_seconds[mid] = {k: 0 for k in day_seconds}

        sess_start = _to_aware(s.started_at).date()
        end = segment_end(s, as_of)
        sess_end = end.date()
        d = max(sess_start, range_start)
        last = min(sess_end, range_end)
        while d <= last:
            day_start, day_end = _day_bounds(d)
            sec = overlap_seconds(_to_aware(s.started_at), end, day_start, day_end)
            if sec > 0:
                key = d.isoformat()
                day_seconds[key] += sec
                day_counts[key] += 1
                member_day_seconds[mid][key] += sec
                member_day_counts[mid, key] += 1
            d += timedelta(days=1)

    cells: list[dict] = []
    total_seconds = 0
    for key, seconds in day_seconds.items():
        cells.append(
            {
                "date": key,
                "total_seconds": seconds,
                "session_count": day_counts[key],
            }
        )
        total_seconds += seconds

    members = []
    for mid, m_meta in member_meta.items():
        m_cells = [
            {"date": k, "total_seconds": v, "session_count": member_day_counts[mid, k]}
            for k, v in member_day_seconds[mid].items()
        ]
        m_total = sum(c["total_seconds"] for c in m_cells)
        if m_total <= 0 and granularity != "year":
            continue
        members.append({**m_meta, "cells": m_cells, "total_seconds": m_total})
    members.sort(key=lambda x: x["total_seconds"], reverse=True)

    # year 视图即使无游玩也列出可见好友，便于对照活跃图
    if granularity == "year" and visible_ids:
        known = {m["member_id"] for m in members}
        steam_members = db.scalars(
            select(Member)
            .where(
                Member.id.in_(visible_ids),
                Member.user_id.isnot(None),
                Member.steam_id.isnot(None),
                Member.steam_id != "",
            )
            .order_by(Member.nickname.asc())
        ).all()
        for m in steam_members:
            if m.id in known:
                continue
            pres = member_steam_presentation(m)
            members.append(
                {
                    "member_id": m.id,
                    "member_nickname": pres["member_nickname"],
                    "avatar_url": pres["avatar_url"],
                    "cells": [{"date": k, "total_seconds": 0, "session_count": 0} for k in day_seconds],
                    "total_seconds": 0,
                }
            )

    self_id = meta.get("self_member_id")
    members.sort(
        key=lambda x: (
            0 if x["member_id"] == self_id else 1,
            -x["total_seconds"],
            x["member_nickname"],
        )
    )

    return {
        "granularity": granularity,
        "range_start": range_start.isoformat(),
        "range_end": range_end.isoformat(),
        "cells": cells,
        "total_seconds": total_seconds,
        "members": members,
        "visibility": meta,
    }


def build_range_detail(
    db: Session,
    range_start: date,
    range_end: date,
    viewer: User,
    member_id: int | None = None,
) -> dict | None:
    if range_end < range_start:
        raise ValueError("end 不能早于 date")
    # 防止误请求超长区间拖垮查询
    if (range_end - range_start).days + 1 > 31:
        raise ValueError("时间轴最多查询 31 个北京自然日（含首尾）")

    visible_ids = visible_member_ids_for_user(db, viewer)
    if member_id is not None:
        if member_id not in visible_ids:
            return None
        visible_ids = {member_id}
    vis = visibility_meta(db, viewer, visible_ids)
    window_start, _ = _day_bounds(range_start)
    _, window_end = _day_bounds(range_end)
    window = TimelineWindow(window_start, window_end, now())
    sessions = _sessions_in_window(db, window_start, window_end, member_ids=visible_ids, newest_first=False)

    presence_rows = (
        sorted(
            _overlapping_rows(
                db,
                select(PresenceSegment).where(
                    PresenceSegment.source == "steam",
                    PresenceSegment.member_id.in_(visible_ids),
                    PresenceSegment.started_at < _to_db_naive(window_end),
                ),
                PresenceSegment,
                _to_db_naive(window_start),
            ),
            key=lambda seg: _to_aware(seg.started_at),
        )
        if visible_ids
        else []
    )
    # 读路径只用库内缓存；商店名由轮询补全，不在请求里打 Steam 商店
    app_ids = [s.steam_app_id for s in sessions] + [seg.steam_app_id for seg in presence_rows]
    name_map = resolve_app_names(db, app_ids, fetch_missing=False)
    # 热路径只用库内缓存；client icon 由前端异步 /apps/{id}/icon 补全
    icon_map = resolve_app_icons(db, app_ids)

    # 可见成员包括解绑后仍有历史的用户。明细和时间轴共用这批展示列，不逐场触发 s.member。
    members = (
        {
            m.id: m
            for m in db.scalars(
                select(Member)
                .options(load_only(Member.id, Member.steam_id, Member.steam_persona_name, Member.steam_avatar_url))
                .where(Member.id.in_(visible_ids), Member.user_id.isnot(None))
                .order_by(Member.nickname.asc())
            )
        }
        if visible_ids
        else {}
    )

    self_id = vis.get("self_member_id")
    items, member_list, total_seconds = project_sessions(
        sessions, members, window, name_map=name_map, icon_map=icon_map, self_id=self_id
    )
    timeline, legend = project_timeline(
        sessions, presence_rows, members, window, name_map=name_map, icon_map=icon_map, self_id=self_id
    )

    return {
        "date": range_start.isoformat(),
        "range_start": range_start.isoformat(),
        "range_end": range_end.isoformat(),
        "span_seconds": window.span_seconds,
        "sessions": items,
        "by_member": member_list,
        "total_seconds": total_seconds,
        "timeline": timeline,
        "games_legend": legend,
        "visibility": vis,
    }


def list_now_playing(db: Session, viewer: User) -> list[dict]:
    visible_ids = visible_member_ids_for_user(db, viewer)
    if not visible_ids:
        return []
    sessions = (
        db.scalars(
            select(PlaySession)
            .options(joinedload(PlaySession.member))
            .where(
                PlaySession.source.in_(("steam", "demo")),
                PlaySession.ended_at.is_(None),
                PlaySession.member_id.in_(visible_ids),
            )
            .order_by(PlaySession.started_at.desc())
        )
        .unique()
        .all()
    )
    now_dt = now()
    name_map = resolve_app_names(db, [s.steam_app_id for s in sessions], fetch_missing=False)
    icon_map = resolve_app_icons(db, [s.steam_app_id for s in sessions])
    result = []
    for s in sessions:
        start = _to_aware(s.started_at)
        pres = member_steam_presentation(s.member, fallback_id=s.member_id)
        result.append(
            {
                "id": s.id,
                "member_id": s.member_id,
                "member_nickname": pres["member_nickname"],
                "avatar_url": pres["avatar_url"],
                "steam_app_id": s.steam_app_id,
                "game_name": localize(s.steam_app_id, s.game_name, name_map),
                "icon_url": icon_map.get(s.steam_app_id),
                "started_at": s.started_at,
                "last_seen_at": s.last_seen_at,
                "duration_seconds": max(0, int((now_dt - start).total_seconds())),
            }
        )
    return result


def build_overview(db: Session, viewer: User) -> dict:
    """圈子 Steam 总览：站内已注册成员。"""
    visible_ids = visible_member_ids_for_user(db, viewer)
    today_d = today()
    week_start = today_d - timedelta(days=today_d.weekday())
    window_start, _ = _day_bounds(week_start)
    _, window_end = _day_bounds(today_d)

    members = (
        db.scalars(select(Member).where(Member.id.in_(visible_ids), Member.user_id.isnot(None))).all()
        if visible_ids
        else []
    )
    member_count = len(members)
    steam_bound_count = sum(1 for m in members if m.steam_id)

    week_sessions = _sessions_in_window(db, window_start, window_end, member_ids=visible_ids)
    as_of = now()
    week_seconds = 0
    for s in week_sessions:
        week_seconds += overlap_seconds(_to_aware(s.started_at), segment_end(s, as_of), window_start, window_end)

    now_playing = list_now_playing(db, viewer)

    recent_stmt = select(PlaySession).options(joinedload(PlaySession.member)).where(PlaySession.source == "steam")
    if visible_ids:
        recent_stmt = recent_stmt.where(PlaySession.member_id.in_(visible_ids))
    else:
        recent_stmt = recent_stmt.where(PlaySession.id < 0)
    recent = db.scalars(recent_stmt.order_by(PlaySession.started_at.desc()).limit(20)).unique().all()
    recent_sessions = []
    now_dt = now()
    name_map = resolve_app_names(db, [s.steam_app_id for s in recent], fetch_missing=False)
    for s in recent:
        end = segment_end(s, now_dt)
        start = _to_aware(s.started_at)
        if s.ended_at is None:
            duration = max(0, int((now_dt - start).total_seconds()))
        else:
            duration = max(0, int((end - start).total_seconds()))
        pres = member_steam_presentation(s.member, fallback_id=s.member_id)
        recent_sessions.append(
            {
                "id": s.id,
                "member_id": s.member_id,
                "member_nickname": pres["member_nickname"],
                "avatar_url": pres["avatar_url"],
                "steam_app_id": s.steam_app_id,
                "game_name": localize(s.steam_app_id, s.game_name, name_map),
                "started_at": s.started_at,
                "ended_at": s.ended_at,
                "duration_seconds": duration,
                "is_ongoing": s.ended_at is None,
            }
        )

    return {
        "member_count": member_count,
        "steam_bound_count": steam_bound_count,
        "week_play_seconds": week_seconds,
        "now_playing": now_playing,
        "recent_sessions": recent_sessions,
        "visibility": visibility_meta(db, viewer, visible_ids),
    }
