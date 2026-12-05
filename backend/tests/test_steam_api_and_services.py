"""Steam API 路由（day / overview / now / poll）与 resolve / bind 服务单测（零外网）。"""

from __future__ import annotations

from datetime import datetime

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.pool import StaticPool

from app.api.steam import router as steam_router
from app.core.database import Base, get_db
from app.core.deps import get_current_user
from app.core.http_client import HttpRequestError
from app.models.member import Member
from app.models.play_session import PlaySession
from app.models.presence_segment import PresenceSegment
from app.models.steam_app import SteamApp
from app.models.user import User, UserRole
from app.services.adapters.steam import SteamAdapter, SteamPlayerProfile
from app.services.steam import bind as steam_bind
from app.services.steam import resolve as steam_resolve
from tests.conftest import make_test_sessionmaker


def _make_steam_client(*, role: UserRole = UserRole.user):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    SessionLocal = make_test_sessionmaker(engine)

    with SessionLocal() as db:
        viewer = User(
            username="alice",
            display_name="Alice",
            password_hash="x",
            role=role,
        )
        db.add(viewer)
        db.flush()
        alice = Member(
            nickname="Alice",
            user_id=viewer.id,
            steam_id="76561198000000001",
            steam_persona_name="Alice",
            joined_at=datetime(2026, 1, 1),
        )
        db.add(alice)
        db.flush()
        db.add(
            SteamApp(
                app_id="730",
                name="Counter-Strike 2",
                icon_url="https://cdn.example/730.jpg",
                is_free=True,
                fetched_at=datetime(2026, 9, 1),
            )
        )
        db.add(
            PlaySession(
                member_id=alice.id,
                steam_app_id="730",
                game_name="Counter-Strike 2",
                started_at=datetime(2026, 9, 3, 10, 0),
                last_seen_at=datetime(2026, 9, 3, 12, 0),
                ended_at=None,
                source="steam",
            )
        )
        db.add(
            PresenceSegment(
                member_id=alice.id,
                status="playing",
                steam_app_id="730",
                game_name="Counter-Strike 2",
                started_at=datetime(2026, 9, 3, 10, 0),
                last_seen_at=datetime(2026, 9, 3, 12, 0),
                ended_at=None,
                source="steam",
            )
        )
        db.commit()
        viewer_id = viewer.id
        member_id = alice.id

    def _get_db():
        s = SessionLocal()
        try:
            yield s
        finally:
            s.close()

    def _get_user():
        with SessionLocal() as s:
            u = s.get(User, viewer_id)
            assert u is not None
            s.expunge(u)
            return u

    api = FastAPI()
    api.include_router(steam_router, prefix="/api")
    api.dependency_overrides[get_db] = _get_db
    api.dependency_overrides[get_current_user] = _get_user
    return api, engine, member_id


def test_steam_day_overview_and_now_endpoints() -> None:
    api, engine, member_id = _make_steam_client(role=UserRole.user)
    try:
        client = TestClient(api)

        overview = client.get("/api/steam/overview")
        assert overview.status_code == 200, overview.text
        ov_body = overview.json()
        assert ov_body["visibility"]["self_member_id"] == member_id
        assert ov_body["member_count"] >= 1
        assert ov_body["steam_bound_count"] >= 1
        assert len(ov_body["now_playing"]) == 1
        assert ov_body["now_playing"][0]["steam_app_id"] == "730"

        now = client.get("/api/steam/now")
        assert now.status_code == 200, now.text
        now_rows = now.json()
        assert len(now_rows) == 1
        assert now_rows[0]["member_id"] == member_id
        assert now_rows[0]["steam_app_id"] == "730"

        day = client.get("/api/steam/day", params={"date": "2026-09-03", "member_id": member_id})
        assert day.status_code == 200, day.text
        day_body = day.json()
        assert [row["member_id"] for row in day_body["timeline"]] == [member_id]
        assert day_body["sessions"][0]["steam_app_id"] == "730"

        bad_date = client.get("/api/steam/day", params={"date": "2026-99-99"})
        assert bad_date.status_code == 400

        bad_end = client.get("/api/steam/day", params={"date": "2026-09-03", "end": "not-a-date"})
        assert bad_end.status_code == 400

        reversed_range = client.get("/api/steam/day", params={"date": "2026-09-05", "end": "2026-09-03"})
        assert reversed_range.status_code == 400

        missing_member = client.get("/api/steam/day", params={"date": "2026-09-03", "member_id": 999999})
        assert missing_member.status_code == 404
    finally:
        engine.dispose()


def test_steam_poll_requires_admin_and_runs_for_admin(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[int] = []
    monkeypatch.setattr(
        "app.api.steam.run_steam_presence_poll",
        lambda _db: calls.append(1) or {"status": "ok", "message": "done", "stats": {"polled": 1}},
    )

    user_api, user_engine, _ = _make_steam_client(role=UserRole.user)
    try:
        forbidden = TestClient(user_api).post("/api/steam/poll")
        assert forbidden.status_code == 403
        assert calls == []
    finally:
        user_engine.dispose()

    admin_api, admin_engine, _ = _make_steam_client(role=UserRole.admin)
    try:
        ok = TestClient(admin_api).post("/api/steam/poll")
        assert ok.status_code == 200, ok.text
        assert ok.json() == {"status": "ok", "message": "done", "stats": {"polled": 1}}
        assert calls == [1]
    finally:
        admin_engine.dispose()


def test_steam_resolve_offline_formats_and_errors() -> None:
    base = steam_resolve.STEAMID64_BASE
    assert steam_resolve.account_id_to_steamid64(12345) == str(base + 12345)
    with pytest.raises(ValueError):
        steam_resolve.account_id_to_steamid64(0)
    with pytest.raises(ValueError):
        steam_resolve.account_id_to_steamid64(0x1_0000_0000)

    assert steam_resolve.resolve_steam_input("76561198000000001") == "76561198000000001"
    assert steam_resolve.resolve_steam_input("12345") == str(base + 12345)
    assert (
        steam_resolve.resolve_steam_input("https://steamcommunity.com/profiles/76561198000000001/")
        == "76561198000000001"
    )
    assert steam_resolve.resolve_steam_input("STEAM_0:1:100") == str(base + 201)
    assert steam_resolve.resolve_steam_input("[U:1:201]") == str(base + 201)

    # Encode account_id = 1 using alphabet ("bcdf..." -> index 1 is 'c')
    assert steam_resolve.decode_invite_code("c") == str(base + 1)
    assert steam_resolve.resolve_steam_input("https://s.team/p/bbbb-bbbc") == str(base + 1)
    assert steam_resolve.resolve_steam_input("bbbb-bbbc") == str(base + 1)
    assert steam_resolve.resolve_steam_input("https://steamcommunity.com/user/bbbb-bbbc") == str(base + 1)

    with pytest.raises(ValueError):
        steam_resolve.decode_invite_code("aaa!")
    with pytest.raises(ValueError):
        steam_resolve.resolve_steam_input("   ")
    with pytest.raises(ValueError):
        steam_resolve.resolve_steam_input("not valid @@@ input")


def test_steam_resolve_vanity_mocked(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(RuntimeError, match="STEAM_API_KEY"):
        steam_resolve.resolve_vanity("", "gaben")

    req = httpx.Request("GET", "https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/")
    monkeypatch.setattr(
        steam_resolve,
        "http_request",
        lambda *_a, **_kw: httpx.Response(
            200, request=req, json={"response": {"success": 1, "steamid": "76561197960287930"}}
        ),
    )
    assert steam_resolve.resolve_steam_input("https://steamcommunity.com/id/Gaben/", api_key="k") == "76561197960287930"
    assert steam_resolve.resolve_steam_input("gaben", api_key="k") == "76561197960287930"

    monkeypatch.setattr(
        steam_resolve,
        "http_request",
        lambda *_a, **_kw: httpx.Response(200, request=req, json={"response": {"success": 42}}),
    )
    with pytest.raises(ValueError, match="未找到"):
        steam_resolve.resolve_vanity("k", "missing-user")

    monkeypatch.setattr(
        steam_resolve,
        "http_request",
        lambda *_a, **_kw: httpx.Response(502, request=req, text="bad gateway"),
    )
    with pytest.raises(RuntimeError, match="502"):
        steam_resolve.resolve_vanity("k", "gaben")

    def _raise_net(*_a, **_kw):
        raise HttpRequestError("timeout")

    monkeypatch.setattr(steam_resolve, "http_request", _raise_net)
    with pytest.raises(RuntimeError, match="网络错误"):
        steam_resolve.resolve_vanity("k", "gaben")


def test_steam_bind_lookup_and_privacy_guard(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.services.integrations_config.get_steam_api_key", lambda: "")
    with pytest.raises(RuntimeError, match="STEAM_API_KEY"):
        steam_bind.lookup_steam_profile("76561198000000001")

    public_profile = SteamPlayerProfile(
        steam_id="76561198000000001",
        persona_name="Alice",
        avatar_url="https://cdn.example/a.jpg",
        profile_url="https://steamcommunity.com/profiles/76561198000000001/",
        community_visibility_state=3,
        persona_state=1,
    )
    private_profile = SteamPlayerProfile(
        steam_id="76561198000000002",
        persona_name="Bob",
        avatar_url=None,
        profile_url=None,
        community_visibility_state=1,
        persona_state=0,
    )

    monkeypatch.setattr("app.services.integrations_config.get_steam_api_key", lambda: "fake-key")
    monkeypatch.setattr(
        SteamAdapter, "fetch_player_profile", lambda self, sid: public_profile if sid.endswith("1") else private_profile
    )

    got = steam_bind.require_public_steam_profile("76561198000000001")
    assert got.steam_id == "76561198000000001"
    pub_dict = steam_bind.steam_profile_public_dict(got)
    assert pub_dict["is_public"] is True
    assert pub_dict["privacy_label"] == "公开"

    with pytest.raises(ValueError, match="未公开"):
        steam_bind.require_public_steam_profile("76561198000000002")
    priv_dict = steam_bind.steam_profile_public_dict(private_profile)
    assert priv_dict["is_public"] is False
    assert "未公开" in priv_dict["privacy_label"]
