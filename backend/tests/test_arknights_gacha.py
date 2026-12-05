from __future__ import annotations

from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401
from app.api.skland import arknights_gacha as gacha_api
from app.core import http_client
from app.core.database import Base, get_db
from app.core.deps import get_current_user
from app.models.arknights import ArknightsOperator
from app.models.arknights_gacha import (
    ArknightsGachaOfficialPull,
    ArknightsGachaProfile,
    ArknightsGachaPull,
    ArknightsGachaSyncState,
)
from app.models.checkin_role_pref import CheckinRolePref
from app.models.member import Member
from app.models.skland import SklandBind
from app.models.user import User
from app.services.skland import arknights_gacha
from app.services.skland.arknights_gacha import (
    ArknightsGachaImportError,
    fetch_heybox_export,
    parse_heybox_export,
)
from app.services.skland.client import SklandApiError, SklandRole

EXPORT = {
    "info": {"uid": "101"},
    "data": {
        "1700000000": {"p": "限定寻访", "c": [["测试六星", 5, True], ["测试五星", 4, False]]},
        "1700000100": {"p": "限定寻访", "c": [["未收录干员", 5, False]]},
        "1700000200": {"p": "标准寻访", "c": [["测试三星", 2, False]]},
    },
}
ARKNIGHTS_ROLES = [
    SklandRole("arknights", "明日方舟", "101", "测试角色", "官服"),
    SklandRole("arknights", "明日方舟", "102", "测试小号", "B服"),
]
ENDFIELD_ROLE = SklandRole("endfield", "明日方舟：终末地", "201", "测试管理员", "官服")


def test_parse_heybox_export_normalizes_rarity_and_keeps_unknown_names() -> None:
    uid, pulls = parse_heybox_export(EXPORT)

    assert uid == "101"
    assert [(pull.operator_name, pull.rarity, pull.is_new) for pull in pulls] == [
        ("测试六星", 6, True),
        ("测试五星", 5, False),
        ("未收录干员", 6, False),
        ("测试三星", 3, False),
    ]


def test_parse_heybox_export_accepts_millisecond_timestamps() -> None:
    payload = {"info": {"uid": 101}, "data": {"1700000000000": {"p": "标准寻访", "c": [["未知", 5]]}}}

    uid, pulls = parse_heybox_export(payload)

    assert uid == "101"
    assert pulls[0].gacha_ts == 1_700_000_000
    assert pulls[0].rarity == 6


@pytest.mark.parametrize(
    "payload",
    [
        {"info": {"uid": "101"}, "data": {"1700000000": {"p": "池", "c": [["干员", 6]]}}},
        {"info": {"uid": "101"}, "data": {"1700000000": {"p": "池", "c": [["干员", 2, "yes"]]}}},
        {"info": {"uid": "101"}, "data": {"bad": {"p": "池", "c": [["干员", 2]]}}},
    ],
)
def test_parse_heybox_export_rejects_malformed_records(payload) -> None:
    with pytest.raises(ArknightsGachaImportError):
        parse_heybox_export(payload)


@pytest.mark.parametrize(
    "url",
    [
        "http://api.xiaoheihe.cn/export.json",
        "https://evil.example/export.json",
        "https://api.xiaoheihe.cn@evil.example/export.json",
        "https://api.xiaoheihe.cn:8443/export.json",
    ],
)
def test_share_import_rejects_non_allowlisted_urls(url) -> None:
    with pytest.raises(ArknightsGachaImportError):
        fetch_heybox_export(url)


def test_share_import_checks_redirect_host(monkeypatch) -> None:
    requested_hosts = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested_hosts.append(request.url.host)
        return httpx.Response(302, headers={"location": "https://evil.example/data.json"})

    with (
        http_client._new_client(transport=httpx.MockTransport(handler)) as client,
        pytest.raises(ArknightsGachaImportError, match="小黑盒分享链接"),
    ):
        monkeypatch.setattr(http_client, "get_http_client", lambda: client)
        fetch_heybox_export("https://api.xiaoheihe.cn/share/123")

    assert requested_hosts == ["api.xiaoheihe.cn"]


def test_share_import_allows_same_host_redirect_without_storing_cookies(monkeypatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/share/123":
            return httpx.Response(302, headers={"location": "/export.json", "set-cookie": "upstream=test"})
        assert "cookie" not in request.headers
        return httpx.Response(200, json=EXPORT)

    with http_client._new_client(transport=httpx.MockTransport(handler)) as client:
        monkeypatch.setattr(http_client, "get_http_client", lambda: client)
        assert fetch_heybox_export("https://api.xiaoheihe.cn/share/123") == EXPORT


def test_share_import_bounds_response_size(monkeypatch) -> None:
    too_large = httpx.MockTransport(
        lambda _request: httpx.Response(200, headers={"content-length": str(6 * 1024 * 1024)})
    )
    with (
        http_client._new_client(transport=too_large) as client,
        pytest.raises(ArknightsGachaImportError, match="5 MB"),
    ):
        monkeypatch.setattr(http_client, "get_http_client", lambda: client)
        fetch_heybox_export("https://api.xiaoheihe.cn/export.json")


def test_share_import_limits_total_time_across_redirects(monkeypatch) -> None:
    samples = iter([0, 0, 16])
    monkeypatch.setattr(arknights_gacha, "monotonic", lambda: next(samples))
    visited = []

    def redirect(request: httpx.Request) -> httpx.Response:
        visited.append(request.url.path)
        return httpx.Response(302, headers={"location": "/export.json"})

    with (
        http_client._new_client(transport=httpx.MockTransport(redirect)) as client,
        pytest.raises(ArknightsGachaImportError, match="超时"),
    ):
        monkeypatch.setattr(http_client, "get_http_client", lambda: client)
        fetch_heybox_export("https://api.xiaoheihe.cn/share/123")
    assert visited == ["/share/123"]


@pytest.fixture
def gacha_client(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    BaseTables = [
        User.__table__,
        Member.__table__,
        SklandBind.__table__,
        ArknightsOperator.__table__,
        ArknightsGachaProfile.__table__,
        ArknightsGachaPull.__table__,
        ArknightsGachaOfficialPull.__table__,
        ArknightsGachaSyncState.__table__,
        CheckinRolePref.__table__,
    ]
    Base.metadata.create_all(engine, tables=BaseTables)
    sessions = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)
    users = {}
    with Session(engine, autoflush=False) as db:
        for user_id, name in ((1, "alice"), (2, "bob")):
            user = User(id=user_id, username=name, display_name=name, password_hash="placeholder")
            db.add(user)
            db.flush()
            member = Member(user_id=user.id, nickname=name)
            db.add(member)
            if user_id == 1:
                db.flush()
                db.add(SklandBind(member_id=member.id, token_enc="placeholder"))
                db.add(
                    CheckinRolePref(
                        platform="skland", member_id=member.id, game_code="arknights", role_uid="101", included=True
                    )
                )
            users[user_id] = SimpleNamespace(id=user_id, display_name=name, username=name)
        db.commit()

    active_user = {"value": users[1]}

    def db_session():
        with sessions() as db:
            yield db

    def current_user():
        return active_user["value"]

    app = FastAPI()
    app.include_router(gacha_api.router, prefix="/skland")
    app.dependency_overrides[get_db] = db_session
    app.dependency_overrides[get_current_user] = current_user
    feature_gate = gacha_api.router.dependencies[0].dependency
    app.dependency_overrides[feature_gate] = lambda: None
    monkeypatch.setattr(
        gacha_api,
        "preview_roles",
        lambda _db, member: [*ARKNIGHTS_ROLES, ENDFIELD_ROLE] if member.user_id == 1 else [ENDFIELD_ROLE],
    )
    monkeypatch.setattr(gacha_api, "_gacha_sync_enabled", lambda _db: True)
    with TestClient(app) as client:
        yield client, active_user, users, sessions
    engine.dispose()


def test_gacha_roles_reads_current_binding_before_any_import(gacha_client) -> None:
    client, active_user, users, _sessions = gacha_client
    path = "/skland/arknights/gacha/roles"

    response = client.get(path)

    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "private, no-store"
    assert response.json() == {
        "bound": True,
        "roles": [
            {"uid": "101", "role_name": "测试角色", "channel_name": "官服"},
            {"uid": "102", "role_name": "测试小号", "channel_name": "B服"},
        ],
    }

    active_user["value"] = users[2]
    assert client.get(path).json() == {"bound": False, "roles": []}


def test_gacha_roles_distinguishes_other_games_from_unbound(gacha_client, monkeypatch) -> None:
    client, _active, _users, _sessions = gacha_client
    monkeypatch.setattr(gacha_api, "preview_roles", lambda _db, _member: [ENDFIELD_ROLE])

    response = client.get("/skland/arknights/gacha/roles")

    assert response.status_code == 200
    assert response.json() == {"bound": True, "roles": []}


def test_gacha_roles_distinguishes_upstream_failure_from_no_roles(gacha_client, monkeypatch) -> None:
    client, _active, _users, _sessions = gacha_client

    def fail(_db, _member):
        raise SklandApiError("upstream-only diagnostic")

    monkeypatch.setattr(gacha_api, "preview_roles", fail)

    response = client.get("/skland/arknights/gacha/roles")

    assert response.status_code == 503
    assert response.json() == {"detail": "无法读取森空岛角色，请检查绑定状态后重试"}


def test_import_preview_confirm_deduplicates_and_returns_historical_analytics(gacha_client) -> None:
    client, _active, _users, _sessions = gacha_client
    path = "/skland/arknights/gacha"
    preview_response = client.post(f"{path}/import-preview", json={"uid": "101", "data": EXPORT})
    assert preview_response.status_code == 200
    preview = preview_response.json()
    assert preview["total_pulls"] == 4
    assert preview["new_pulls"] == 4
    assert preview["duplicate_pulls"] == 0
    assert "未收录干员" in preview["unknown_operators"]

    confirm = client.post(f"{path}/import-confirm", json={"uid": "101", "preview_id": preview["preview_id"]})
    assert confirm.status_code == 200
    assert confirm.json()["imported_pulls"] == 4

    repeated_preview = client.post(f"{path}/import-preview", json={"uid": "101", "data": EXPORT}).json()
    assert repeated_preview["new_pulls"] == 0
    assert repeated_preview["duplicate_pulls"] == 4
    repeated_confirm = client.post(
        f"{path}/import-confirm",
        json={"uid": "101", "preview_id": repeated_preview["preview_id"]},
    )
    assert repeated_confirm.json()["imported_pulls"] == 0

    summary = client.get(f"{path}/summary", params={"uid": "101"}).json()
    assert summary["total_pulls"] == 4
    assert summary["six_star_count"] == 2
    assert summary["observed_six_star_rate"] == 50.0
    assert summary["average_six_star_gap"] == 2.0
    assert summary["rarity_distribution"][5] == {"rarity": 6, "count": 2, "observed_rate": 50.0}
    assert len(summary["timeline"]) == 1
    assert len(summary["pools"]) == 2
    assert summary["latest_six_stars"][0]["operator_name"] == "未收录干员"

    deleted = client.request("DELETE", path, json={"uid": "101"})
    assert deleted.status_code == 200
    assert deleted.json()["deleted_pulls"] == 4
    assert client.get(f"{path}/summary", params={"uid": "101"}).json()["total_pulls"] == 0


def test_import_requires_selected_role_and_matching_export_uid(gacha_client) -> None:
    client, _active, _users, _sessions = gacha_client
    path = "/skland/arknights/gacha/import-preview"
    unbound = client.post(path, json={"uid": "999", "data": EXPORT})
    assert unbound.status_code == 400

    mismatch = {**EXPORT, "info": {"uid": "999"}}
    wrong_export = client.post(path, json={"uid": "101", "data": mismatch})
    assert wrong_export.status_code == 400
    assert "不匹配" in wrong_export.json()["detail"]


def test_import_rejects_oversized_inline_json(gacha_client) -> None:
    client, _active, _users, _sessions = gacha_client
    oversized = {**EXPORT, "padding": "x" * (5 * 1024 * 1024)}
    response = client.post("/skland/arknights/gacha/import-preview", json={"uid": "101", "data": oversized})
    assert response.status_code == 413


def test_gacha_history_is_private_to_the_importing_user(gacha_client) -> None:
    client, active_user, users, _sessions = gacha_client
    path = "/skland/arknights/gacha"
    preview = client.post(f"{path}/import-preview", json={"uid": "101", "data": EXPORT}).json()
    client.post(f"{path}/import-confirm", json={"uid": "101", "preview_id": preview["preview_id"]})

    active_user["value"] = users[2]
    assert client.get(f"{path}/summary", params={"uid": "101"}).json()["total_pulls"] == 0
    assert client.request("DELETE", path, json={"uid": "101"}).json()["deleted_pulls"] == 0

    active_user["value"] = users[1]
    assert client.get(f"{path}/summary", params={"uid": "101"}).json()["total_pulls"] == 4


def _official_rows(profile_id: int, *, offset_ms: int = 0) -> list[ArknightsGachaOfficialPull]:
    ts = 1_700_000_000_123 + offset_ms
    return [
        ArknightsGachaOfficialPull(
            profile_id=profile_id,
            record_key=f"{ts}:{i}:pool:char_{i}",
            gacha_ts_ms=ts,
            position=i,
            pool_id="pool",
            pool_name="限定寻访",
            operator_id=f"char_{i}",
            operator_name=name,
            rarity=rarity,
            is_new=False,
        )
        for i, (name, rarity) in enumerate((("测试五星", 5), ("测试六星", 6)))
    ]


@pytest.mark.parametrize("official_timing", ["before_preview", "before_confirmation", "after_confirmation"])
def test_official_batch_merges_with_heybox_history_in_either_order(gacha_client, official_timing) -> None:
    client, _active, _users, sessions = gacha_client
    path = "/skland/arknights/gacha"

    def add_official():
        with sessions.begin() as db:
            profile = db.query(ArknightsGachaProfile).filter_by(user_id=1, uid="101").one_or_none()
            if profile is None:
                profile = ArknightsGachaProfile(user_id=1, uid="101")
                db.add(profile)
                db.flush()
            db.add_all(_official_rows(profile.id))

    if official_timing == "before_preview":
        add_official()
    preview = client.post(f"{path}/import-preview", json={"uid": "101", "data": EXPORT}).json()
    assert preview["new_pulls"] == (2 if official_timing == "before_preview" else 4)
    if official_timing == "before_confirmation":
        # The job can commit during a user's preview; confirmation rechecks the DB.
        add_official()
    confirm = client.post(f"{path}/import-confirm", json={"uid": "101", "preview_id": preview["preview_id"]})
    count = 4 if official_timing == "after_confirmation" else 2
    assert confirm.json() == {"uid": "101", "imported_pulls": count, "total_pulls": 4}
    if official_timing == "after_confirmation":
        add_official()
    summary = client.get(f"{path}/summary", params={"uid": "101"}).json()
    assert (summary["total_pulls"], summary["six_star_count"]) == (4, 2)
    assert summary["official_sync"] == {"status": "pending", "last_synced_at": None}


def test_ambiguous_same_second_batches_preserve_both_official_batches_and_import(gacha_client) -> None:
    client, _active, _users, sessions = gacha_client
    path = "/skland/arknights/gacha"
    preview = client.post(f"{path}/import-preview", json={"uid": "101", "data": EXPORT}).json()
    client.post(f"{path}/import-confirm", json={"uid": "101", "preview_id": preview["preview_id"]})
    with sessions.begin() as db:
        profile = db.query(ArknightsGachaProfile).filter_by(user_id=1, uid="101").one()
        db.add_all([*_official_rows(profile.id), *_official_rows(profile.id, offset_ms=30)])
    assert client.get(f"{path}/summary", params={"uid": "101"}).json()["total_pulls"] == 8


def test_sync_request_requires_joined_role_and_delete_pauses_until_requested(gacha_client, monkeypatch) -> None:
    client, active, users, sessions = gacha_client
    path = "/skland/arknights/gacha"
    active["value"] = users[2]
    assert client.post(f"{path}/sync", json={"uid": "101"}).status_code == 400
    active["value"] = users[1]
    assert client.post(f"{path}/sync", json={"uid": "102"}).status_code == 400
    response = client.post(f"{path}/sync", json={"uid": "101"})
    assert response.status_code == 202
    assert response.headers["Cache-Control"] == "private, no-store"
    with sessions.begin() as db:
        profile = db.query(ArknightsGachaProfile).filter_by(user_id=1, uid="101").one()
        db.add_all(_official_rows(profile.id))
        db.get(ArknightsGachaSyncState, profile.id).progress = {"generation": "old"}
    assert client.request("DELETE", path, json={"uid": "101"}).json()["deleted_pulls"] == 2
    summary = client.get(f"{path}/summary", params={"uid": "101"}).json()
    assert summary["total_pulls"] == 0
    assert summary["official_sync"]["status"] == "paused"
    with sessions() as db:
        assert db.query(ArknightsGachaOfficialPull).count() == 0
        assert db.query(ArknightsGachaSyncState).one().progress == {}
    assert client.post(f"{path}/sync", json={"uid": "101"}).json()["status"] == "pending"
    monkeypatch.setattr(gacha_api, "_gacha_sync_enabled", lambda _db: False)
    assert client.post(f"{path}/sync", json={"uid": "101"}).status_code == 503
