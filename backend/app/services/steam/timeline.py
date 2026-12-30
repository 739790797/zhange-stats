"""Steam 时间轴的纯投影。输入为已批量读取的展示列、缓存与同一次查询的时间快照。"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from app.core.timeutil import ensure
from app.models.member import Member
from app.models.play_session import PlaySession
from app.models.presence_segment import PresenceSegment
from app.services.steam.display import member_steam_presentation
from app.services.steam.game_names import prefer_display_name


@dataclass(frozen=True)
class TimelineWindow:
    start: datetime
    end: datetime
    as_of: datetime

    @property
    def span_seconds(self) -> int:
        return int((self.end - self.start).total_seconds())

    def clip(self, start: datetime, end: datetime) -> tuple[int, int] | None:
        """左闭右开；只保留窗口内可展示的整秒区间。"""
        lo = int((max(start, self.start) - self.start).total_seconds())
        hi = int((min(end, self.end) - self.start).total_seconds())
        return (lo, hi) if hi > lo else None


def segment_end(row: PlaySession | PresenceSegment, as_of: datetime) -> datetime:
    if row.ended_at is not None:
        return ensure(row.ended_at)
    return max(ensure(row.last_seen_at), as_of)


def localize(app_id: str | None, fallback: str | None, names: dict[str, str]) -> str | None:
    key = str(app_id).strip() if app_id else ""
    return prefer_display_name(names.get(key) if key else None, fallback, key or None)


def overlap_seconds(start: datetime, end: datetime, window_start: datetime, window_end: datetime) -> int:
    s = max(start, window_start)
    e = min(end, window_end)
    if e <= s:
        return 0
    return int((e - s).total_seconds())


def project_sessions(
    sessions: list[PlaySession],
    members: dict[int, Member],
    window: TimelineWindow,
    *,
    name_map: dict[str, str],
    icon_map: dict[str, str],
    self_id: int | None,
) -> tuple[list[dict], list[dict], int]:
    items: list[dict] = []
    by_member: dict[int, dict] = {}
    total_seconds = 0

    for s in sessions:
        duration = overlap_seconds(ensure(s.started_at), segment_end(s, window.as_of), window.start, window.end)
        if duration <= 0:
            continue
        total_seconds += duration
        member = members.get(s.member_id)
        game_name = localize(s.steam_app_id, s.game_name, name_map)
        pres = member_steam_presentation(member, fallback_id=s.member_id)
        item = {
            "id": s.id,
            "member_id": s.member_id,
            "member_nickname": pres["member_nickname"],
            "avatar_url": pres["avatar_url"],
            "steam_app_id": s.steam_app_id,
            "game_name": game_name,
            "icon_url": icon_map.get(s.steam_app_id),
            "started_at": s.started_at,
            "last_seen_at": s.last_seen_at,
            "ended_at": s.ended_at,
            "duration_seconds": duration,
            "is_ongoing": s.ended_at is None,
        }
        items.append(item)

        summary = by_member.get(s.member_id)
        if not summary:
            summary = {
                "member_id": s.member_id,
                "member_nickname": item["member_nickname"],
                "avatar_url": item["avatar_url"],
                "total_seconds": 0,
                "games": [],
            }
            by_member[s.member_id] = summary
        summary["total_seconds"] += duration
        if game_name and game_name not in summary["games"]:
            summary["games"].append(game_name)

    member_list = list(by_member.values())
    member_list.sort(
        key=lambda row: (
            0 if row["member_id"] == self_id else 1,
            -row["total_seconds"],
            row["member_nickname"],
        )
    )

    return items, member_list, total_seconds


def project_timeline(
    sessions: list[PlaySession],
    presence_rows: list[PresenceSegment],
    members: dict[int, Member],
    window: TimelineWindow,
    *,
    name_map: dict[str, str],
    icon_map: dict[str, str],
    self_id: int | None,
) -> tuple[list[dict], list[dict]]:
    segments_by_member: dict[int, list[dict]] = {}
    games_legend: dict[str, str] = {}

    def _append_seg(
        member_id: int,
        status: str,
        app_id: str | None,
        game_name: str | None,
        start: datetime,
        end: datetime,
    ) -> None:
        clipped = window.clip(start, end)
        if not clipped:
            return
        start_sec, end_sec = clipped
        if member_id not in segments_by_member:
            segments_by_member[member_id] = []
        localized = localize(app_id, game_name, name_map) if status == "playing" else game_name
        segments_by_member[member_id].append(
            {
                "status": status,
                "steam_app_id": app_id,
                "game_name": localized,
                "icon_url": icon_map.get(app_id) if status == "playing" and app_id else None,
                "start_sec": start_sec,
                "end_sec": end_sec,
            }
        )
        if status == "playing" and app_id:
            games_legend[app_id] = localized or f"App {app_id}"

    for seg in presence_rows:
        _append_seg(
            seg.member_id,
            seg.status,
            seg.steam_app_id,
            seg.game_name,
            ensure(seg.started_at),
            segment_end(seg, window.as_of),
        )
    # 只以裁剪后仍有正时长的状态段为准；明确离线也算覆盖，不用游玩段填补局部空档。
    with_presence = set(segments_by_member)
    for s in sessions:
        if s.member_id not in with_presence:
            _append_seg(
                s.member_id,
                "playing",
                s.steam_app_id,
                s.game_name,
                ensure(s.started_at),
                segment_end(s, window.as_of),
            )

    timeline = []
    for m in members.values():
        # 每人只取一个已按起点排序的数据源，已解绑且无历史的成员不占空行。
        segs = segments_by_member.get(m.id, [])
        if not m.steam_id and not segs:
            continue
        pres = member_steam_presentation(m)
        timeline.append(
            {
                "member_id": m.id,
                "member_nickname": pres["member_nickname"],
                "avatar_url": pres["avatar_url"],
                "steam_id": m.steam_id,
                "segments": segs,
            }
        )

    timeline.sort(
        key=lambda row: (
            0 if row["member_id"] == self_id else 1,
            0 if row["segments"] else 1,
            row["member_nickname"],
        )
    )
    legend = [
        {"steam_app_id": app_id, "game_name": title, "icon_url": icon_map.get(app_id)}
        for app_id, title in sorted(games_legend.items())
    ]
    return timeline, legend
