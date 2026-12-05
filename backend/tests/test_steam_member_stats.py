"""日时间轴按 member_id 过滤，并带上 Steam 官方资料 ID。"""

from __future__ import annotations

from datetime import date, datetime

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.database import Base
from app.models.member import Member
from app.models.play_session import PlaySession
from app.models.presence_segment import PresenceSegment
from app.models.steam_app import SteamApp
from app.models.user import User, UserRole
from app.services.steam import stats


def _session() -> Session:
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False)()


def _wall(y: int, m: int, d: int, h: int = 0, mi: int = 0) -> datetime:
    return datetime(y, m, d, h, mi)


def _user(db: Session, username: str) -> User:
    row = User(
        username=username,
        display_name=username,
        password_hash="x",
        role=UserRole.user,
    )
    db.add(row)
    db.flush()
    return row


def _member(
    db: Session,
    user: User,
    *,
    steam_id: str,
    persona: str,
) -> Member:
    row = Member(
        nickname=user.display_name,
        user_id=user.id,
        steam_id=steam_id,
        steam_persona_name=persona,
        joined_at=_wall(2026, 1, 1),
    )
    db.add(row)
    db.flush()
    return row


def _play(
    db: Session,
    member: Member,
    app_id: str,
    name: str,
    start: datetime,
    end: datetime,
) -> None:
    db.add(
        PlaySession(
            member_id=member.id,
            steam_app_id=app_id,
            game_name=name,
            started_at=start,
            last_seen_at=end,
            ended_at=end,
            source="steam",
        )
    )


def _icon(app_id: str) -> str:
    return f"https://cdn.example/steamcommunity/public/images/apps/{app_id}/icon.jpg"


def _cache_app(db: Session, app_id: str, name: str) -> None:
    db.add(
        SteamApp(
            app_id=app_id,
            name=name,
            icon_url=_icon(app_id),
            is_free=False,
            fetched_at=_wall(2026, 9, 1),
        )
    )


def test_day_timeline_member_filter() -> None:
    db = _session()
    viewer = _user(db, "alice")
    alice = _member(db, viewer, steam_id="76561198000000001", persona="Alice")
    bob_user = _user(db, "bob")
    bob = _member(db, bob_user, steam_id="76561198000000002", persona="Bob")
    day = date(2026, 9, 3)
    _cache_app(db, "730", "CS")
    _cache_app(db, "570", "Dota")
    _play(db, alice, "730", "CS", _wall(2026, 9, 3, 10), _wall(2026, 9, 3, 12))
    _play(db, bob, "570", "Dota", _wall(2026, 9, 3, 10), _wall(2026, 9, 3, 15))
    for member, app_id, name, end_h in (
        (alice, "730", "CS", 12),
        (bob, "570", "Dota", 15),
    ):
        db.add(
            PresenceSegment(
                member_id=member.id,
                status="playing",
                steam_app_id=app_id,
                game_name=name,
                started_at=_wall(2026, 9, 3, 10),
                last_seen_at=_wall(2026, 9, 3, end_h),
                ended_at=_wall(2026, 9, 3, end_h),
                source="steam",
            )
        )
    db.commit()

    everyone = stats.build_range_detail(db, day, day, viewer)
    assert everyone is not None
    assert {row["member_id"] for row in everyone["timeline"]} == {alice.id, bob.id}
    assert {row["steam_id"] for row in everyone["timeline"]} == {
        "76561198000000001",
        "76561198000000002",
    }
    assert everyone["total_seconds"] == 7 * 3600

    only = stats.build_range_detail(db, day, day, viewer, member_id=alice.id)
    assert only is not None
    assert [row["member_id"] for row in only["timeline"]] == [alice.id]
    assert only["timeline"][0]["segments"]
    assert all(item["member_id"] == alice.id for item in only["sessions"])
    assert only["total_seconds"] == 2 * 3600
    assert {item["steam_app_id"] for item in only["games_legend"]} == {"730"}

    quiet = stats.build_range_detail(db, date(2026, 9, 2), date(2026, 9, 2), viewer, member_id=alice.id)
    assert quiet is not None
    assert quiet["sessions"] == []
    assert quiet["total_seconds"] == 0
    assert [row["member_id"] for row in quiet["timeline"]] == [alice.id]
    assert quiet["timeline"][0]["segments"] == []

    assert stats.build_range_detail(db, day, day, viewer, member_id=99999) is None


def test_sessions_in_window_keeps_overlapping_and_open_rows() -> None:
    db = _session()
    viewer = _user(db, "alice")
    alice = _member(db, viewer, steam_id="76561198000000001", persona="Alice")
    _play(db, alice, "1", "before", _wall(2026, 9, 2, 20), _wall(2026, 9, 2, 22))
    _play(db, alice, "2", "spans", _wall(2026, 9, 2, 23), _wall(2026, 9, 3, 1))
    _play(db, alice, "3", "inside", _wall(2026, 9, 3, 10), _wall(2026, 9, 3, 11))
    _play(db, alice, "4", "after", _wall(2026, 9, 4, 1), _wall(2026, 9, 4, 2))
    db.add(
        PlaySession(
            member_id=alice.id,
            steam_app_id="5",
            game_name="open",
            started_at=_wall(2026, 9, 3, 12),
            last_seen_at=_wall(2026, 9, 3, 13),
            ended_at=None,
            source="steam",
        )
    )
    db.commit()

    start, end = stats._day_bounds(date(2026, 9, 3))
    rows = stats._sessions_in_window(db, start, end, member_id=alice.id)
    assert [r.game_name for r in rows] == ["open", "inside", "spans"]


def test_range_detail_never_fetches_store_on_read(monkeypatch) -> None:
    from app.core.http_client import HttpRequestError

    calls: list[object] = []

    def no_network(*args, **_k):
        calls.append(args)
        raise HttpRequestError("blocked in test")

    monkeypatch.setattr("app.services.steam.game_names.http_request", no_network)
    db = _session()
    viewer = _user(db, "alice")
    alice = _member(db, viewer, steam_id="76561198000000001", persona="Alice")
    _play(db, alice, "999", "Uncached Game", _wall(2026, 9, 3, 10), _wall(2026, 9, 3, 11))
    db.commit()

    day = date(2026, 9, 3)
    detail = stats.build_range_detail(db, day, day, viewer)
    assert detail is not None
    assert [s["steam_app_id"] for s in detail["sessions"]] == ["999"]
    stats.build_overview(db, viewer)
    stats.list_now_playing(db, viewer)
    assert calls == []


@pytest.mark.parametrize("granularity", ["day", "week", "month", "year"])
def test_steam_calendar_api_returns_valid_visibility_meta(granularity: str) -> None:
    """CR-016: build_calendar 循环变量不再遮蔽外层 visibility_meta，/api/steam/calendar 返回有效结构。"""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.api.steam import router as steam_router
    from app.core.database import get_db
    from app.core.deps import get_current_user

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False})
    from sqlalchemy.pool import StaticPool

    engine.dispose()
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False)
    try:
        with SessionLocal() as db:
            viewer = _user(db, "alice")
            alice = _member(db, viewer, steam_id="76561198000000001", persona="Alice")
            bob_user = _user(db, "bob")
            bob = _member(db, bob_user, steam_id="76561198000000002", persona="Bob")
            _cache_app(db, "730", "CS")
            _play(db, alice, "730", "CS", _wall(2026, 9, 3, 10), _wall(2026, 9, 3, 12))
            _play(db, bob, "730", "CS", _wall(2026, 9, 3, 11), _wall(2026, 9, 3, 14))
            db.commit()
            viewer_id = viewer.id
            alice_id = alice.id

        def _db():
            s = SessionLocal()
            try:
                yield s
            finally:
                s.close()

        def _current():
            with SessionLocal() as s:
                user = s.get(User, viewer_id)
                s.expunge(user)
                return user

        api = FastAPI()
        api.include_router(steam_router, prefix="/api")
        api.dependency_overrides[get_db] = _db
        api.dependency_overrides[get_current_user] = _current

        resp = TestClient(api).get("/api/steam/calendar", params={"granularity": granularity, "date": "2026-09-03"})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["granularity"] == granularity
        assert isinstance(body["visibility"], dict)
        assert body["visibility"]["mode"] == "site_members"
        assert body["visibility"]["self_member_id"] == alice_id
        assert body["visibility"]["visible_member_count"] >= 2
        # 顶层 members 列表中，当前查看者成员应排在第一位
        assert body["members"][0]["member_id"] == alice_id
        active_day = next((c for c in body["cells"] if c["date"] == "2026-09-03"), None)
        assert active_day is not None
        assert active_day["total_seconds"] > 0
    finally:
        engine.dispose()
