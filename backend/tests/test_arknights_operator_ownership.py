from __future__ import annotations

import json
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401
from app.api.skland.arknights import platform_limiter, router
from app.core import platform_deps
from app.core.database import Base, get_db
from app.core.deps import get_current_user
from app.core.timeutil import ensure
from app.models.arknights import ArknightsBoxSnapshot
from app.models.member import Member
from app.models.skland import SklandBind
from app.models.user import User, UserRole
from app.services.skland import arknights_box_compare as compare
from app.services.skland import boxes, checkin
from app.services.skland.arknights_operator_ownership import get_operator_ownership
from app.services.skland.client import SklandApiError

_URL = "/api/skland/arknights/operator-ownership"
_SYNCED = datetime(2026, 11, 30, 7, 8, 9)
_ROLES = [
    {"uid": "111", "role_name": "甲博士", "channel_name": "官服"},
    {"uid": "222", "role_name": "乙博士", "channel_name": "B服"},
]
_MAY = "char_133_mm"
_AMIYA = "char_002_amiya"


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    try:
        with Session(engine, autoflush=False) as session:
            yield session
    finally:
        engine.dispose()


def _actor(db, name: str, *, bound: bool = True) -> tuple[User, Member]:
    user = User(username=name, display_name=name, password_hash="fixture", role=UserRole.user)
    db.add(user)
    db.flush()
    member = Member(nickname=name, user_id=user.id)
    db.add(member)
    db.flush()
    if bound:
        db.add(SklandBind(member_id=member.id, token_enc="fixture-only"))
    db.commit()
    return user, member


def _snapshot(db, member, uid: str, owned: dict, *, roles=None, newer: bool = False, payload_uid: str | None = None):
    synced_at = _SYNCED + timedelta(seconds=int(newer))
    payload = {"uid": payload_uid or uid, "status": "ok", "owned": owned}
    if roles is not None:
        payload["roles"] = roles
    db.add(
        ArknightsBoxSnapshot(
            member_id=member.id,
            uid=uid,
            payload_json=json.dumps(payload),
            synced_at=synced_at,
            sync_date=synced_at.date(),
        )
    )
    db.commit()


def _no_upstream(*_args):
    pytest.fail("The cached role should not trigger a Skland request")


def test_private_endpoint_uses_the_current_members_selected_snapshot(db, monkeypatch):
    viewer, me = _actor(db, "me")
    _other_user, other = _actor(db, "other")
    _snapshot(
        db,
        me,
        "111",
        {_MAY: {"level": 41, "evolve_phase": 1, "potential_rank": 0, "favor_percent": 0, "skin_id": "private-raw"}},
        roles=_ROLES,
    )
    _snapshot(db, me, "222", {_AMIYA: {"level": 80}}, roles=_ROLES, newer=True)
    _snapshot(db, other, "333", {_MAY: {"level": 90}}, newer=True)
    app = FastAPI()
    app.include_router(router, prefix="/api/skland")
    app.dependency_overrides[get_db] = lambda: db
    monkeypatch.setattr(platform_deps, "is_feature_enabled", lambda *_: True)
    monkeypatch.setattr(platform_limiter, "hit", lambda *_, **_kw: None)
    monkeypatch.setattr(compare, "get_arknights_box_for_member", _no_upstream)

    with TestClient(app) as client:
        assert client.get(_URL).status_code == 401
        app.dependency_overrides[get_current_user] = lambda: viewer
        response = client.get(_URL, params={"member_id": other.id})
        assert response.status_code == 200
        assert response.headers["cache-control"] == "private, no-store"
        body = response.json()
        assert body["uid"] == "111"  # The first binding wins even when the second is fresher.
        assert body["roles"] == _ROLES
        assert datetime.fromisoformat(body["synced_at"]) == ensure(_SYNCED)
        assert body["owned"] == {
            _MAY: {
                "level": 41,
                "evolve_phase": 1,
                "potential_rank": 0,
                "favor_percent": 0,
                "main_skill_lvl": None,
                "skills": None,
                "equips": None,
            },
        }
        assert set(client.get(_URL, params={"uid": "222"}).json()["owned"]) == {_AMIYA}
        assert client.get(_URL, params={"uid": "333"}).status_code == 400
        assert client.get(_URL, params={"uid": "111:222"}).status_code == 400
        monkeypatch.setattr(platform_deps, "is_feature_enabled", lambda *_: False)
        assert client.get(_URL).status_code == 403


def test_unbound_state_ignores_leftover_snapshots(db, monkeypatch):
    user, member = _actor(db, "unbound", bound=False)
    _snapshot(db, member, "111", {_MAY: {"level": 41}})
    monkeypatch.setattr(compare, "get_arknights_box_for_member", _no_upstream)
    result = get_operator_ownership(db, user.id, None)
    assert result.status == "unbound"
    assert result.uid is None and result.owned == {} and result.roles == []


def test_missing_snapshot_backfills_only_the_selected_role_and_reuses_it(db, monkeypatch):
    user, member = _actor(db, "backfill")
    _snapshot(db, member, "111", {_MAY: {"level": 41}}, roles=_ROLES)
    calls = []

    def pull(_db, subject, uid):
        calls.append((subject.id, uid))
        if len(calls) == 1:
            raise SklandApiError("fixture unavailable")
        role_list = [SimpleNamespace(**role) for role in _ROLES]
        box = boxes.parse_arknights_box(
            {
                "chars": [
                    {
                        "charId": _AMIYA,
                        "level": 80,
                        "evolvePhase": 2,
                        "potentialRank": 5,
                        "favorPercent": 200,
                        "mainSkillLvl": 7,
                        "skills": [{"id": "skchr_amiya_3", "specializeLevel": 3}],
                        "equip": [{"id": "uniequip_002_amiya", "level": 2, "locked": False}],
                    }
                ],
                "equipmentInfoMap": {"uniequip_002_amiya": {"name": "模组样例"}},
            },
            uid=uid,
        )
        return box, role_list[1], role_list

    monkeypatch.setattr(compare, "get_arknights_box_for_member", pull)
    first = get_operator_ownership(db, user.id, "222")
    assert first.status == "unavailable" and first.uid == "222" and first.owned == {}
    second = get_operator_ownership(db, user.id, "222")
    assert second.status == "ok" and set(second.owned) == {_AMIYA}
    progress = second.owned[_AMIYA]
    assert (progress.level, progress.evolve_phase, progress.potential_rank) == (80, 2, 5)
    assert progress.skills[0].specialize_level == 3
    assert (progress.equips[0].name, progress.equips[0].level) == ("模组样例", 2)
    assert get_operator_ownership(db, user.id, "222").owned == second.owned
    assert calls == [(member.id, "222"), (member.id, "222")]


def test_mismatched_snapshot_and_upstream_uid_are_ignored(db, monkeypatch):
    user, member = _actor(db, "mismatched")
    _snapshot(db, member, "111", {_MAY: {"level": 41}}, roles=_ROLES)
    _snapshot(db, member, "222", {_MAY: {"level": 90}}, roles=_ROLES, newer=True, payload_uid="111")
    requested = SimpleNamespace(**_ROLES[1])
    monkeypatch.setattr(
        compare, "get_arknights_box_for_member", lambda *_: (SimpleNamespace(uid="111"), requested, [requested])
    )
    result = get_operator_ownership(db, user.id, "222")
    assert result.status == "unavailable" and result.owned == {}


def test_no_arknights_role_and_incomplete_upstream_payload(db, monkeypatch):
    user, _member = _actor(db, "no-character")
    monkeypatch.setattr(checkin, "_session_for_bind", lambda *_: object())
    monkeypatch.setattr(checkin, "list_roles", lambda *_: [])
    assert get_operator_ownership(db, user.id, None).status == "no_role"

    monkeypatch.setattr(boxes, "fetch_player_info", lambda *_: {"status": {"uid": "111"}})
    with pytest.raises(SklandApiError, match="未返回干员盒子"):
        boxes.fetch_arknights_box(object(), "111")


def test_rebind_clears_old_snapshots_and_inflight_reads_cannot_restore_them(db, monkeypatch):
    user, member = _actor(db, "rebind")
    _snapshot(db, member, "111", {_MAY: {"level": 41}}, roles=_ROLES)
    monkeypatch.setattr(checkin, "login_with_token", lambda *_: object())
    monkeypatch.setattr(checkin, "list_roles", lambda *_: [])
    monkeypatch.setattr(checkin, "encrypt_secret", lambda token: f"fixture-only-{token}")
    monkeypatch.setattr(checkin, "after_bind", lambda *_: None)  # The transaction must perform the wipe on its own.
    monkeypatch.setattr("app.services.skland.session_cache.put_cached_skland_session", lambda *_: None)
    monkeypatch.setattr("app.services.skland.session_cache.invalidate_skland_session", lambda *_: None)

    def old_pull(_db, subject, uid):
        assert uid == "222"
        checkin.bind_skland(db, subject, "new-fixture")
        old_role = SimpleNamespace(**_ROLES[1])
        return boxes.parse_arknights_box({"chars": []}, uid=uid), old_role, [old_role]

    monkeypatch.setattr(compare, "get_arknights_box_for_member", old_pull)
    result = get_operator_ownership(db, user.id, "222")
    assert result.status == "unavailable" and result.owned == {}
    assert db.query(ArknightsBoxSnapshot).filter_by(member_id=member.id).count() == 0


def test_partial_progress_does_not_invent_defaults_for_the_catalog(db, monkeypatch):
    user, _member = _actor(db, "partial")
    first_role = SimpleNamespace(**_ROLES[0])
    box = boxes.parse_arknights_box(
        {"chars": [{"charId": _MAY, "evolvePhase": 0, "potentialRank": 0, "skills": []}]},
        uid=first_role.uid,
    )
    monkeypatch.setattr(compare, "get_arknights_box_for_member", lambda *_: (box, first_role, [first_role]))
    result = get_operator_ownership(db, user.id, None)
    assert result.status == "ok"
    assert result.owned[_MAY].model_dump() == {
        "level": None,
        "evolve_phase": 0,
        "potential_rank": 0,
        "favor_percent": None,
        "main_skill_lvl": None,
        "skills": [],
        "equips": None,
    }
