from __future__ import annotations

import json

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401
from app.api import mihoyo as mihoyo_api
from app.api.jobs.checkin_queries import query_user_checkin_tasks
from app.core.crypto_secret import encrypt_secret
from app.core.database import Base
from app.core.timeutil import now, today
from app.models.checkin_role_pref import CheckinRolePref
from app.models.member import Member
from app.models.mihoyo import MihoyoAttendanceRaw, MihoyoBind, MihoyoCheckinLog
from app.services.checkin.binding import after_bind
from app.services.checkin.common import CheckinResult, upsert_day_checkin_logs
from app.services.checkin.credentials import StoredCreds
from app.services.checkin.orchestrator import query_today_for_bind
from app.services.checkin.role_prefs import collect_checkin_job_targets
from app.services.mihoyo.checkin import (
    _account_key_from_creds,
    bind_member_with_creds,
    get_mihoyo_attendance_calendar_for_member,
    mihoyo_adapter,
)
from app.services.mihoyo.client import MihoyoCredentials


@pytest.fixture
def db() -> Session:
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine, autoflush=False)()
    try:
        yield session
    finally:
        session.close()
        engine.dispose()


def _result(role_uid: str, *, status: str = "pending", awards: str | None = None) -> CheckinResult:
    return CheckinResult(
        game_code="genshin",
        game_name="原神",
        role_uid=role_uid,
        role_name=f"role-{role_uid}",
        channel_name="官服",
        status=status,
        message="今日未签到" if status == "pending" else "今日已签到",
        awards_text=awards,
    )


def _creds(account_uid: str) -> MihoyoCredentials:
    return MihoyoCredentials(cookie=f"stuid={account_uid}; ticket=initial", stuid=account_uid, nickname=account_uid)


def _seed_member(db: Session, creds: MihoyoCredentials) -> MihoyoBind:
    db.add(Member(id=1, nickname="m1"))
    bind = MihoyoBind(
        member_id=1,
        credentials_enc=encrypt_secret(json.dumps(creds.to_dict(), ensure_ascii=False)),
        auto_checkin=False,
    )
    db.add(bind)
    db.add(
        CheckinRolePref(
            platform="mihoyo",
            member_id=1,
            game_code="genshin",
            role_uid="old",
            included=True,
            enabled=False,
        )
    )
    db.commit()
    db.refresh(bind)
    return bind


def _seed_log(db: Session, *, bind: MihoyoBind, account: MihoyoCredentials, result: CheckinResult) -> None:
    upsert_day_checkin_logs(
        db,
        MihoyoCheckinLog,
        member_id=bind.member_id,
        bind_id=bind.id,
        checkin_date=today(),
        results=[result],
        now=now(),
        source="action",
        account_key=_account_key_from_creds(account),
    )
    db.commit()


def _fake_mihoyo_upstream(monkeypatch, state: dict[str, object]) -> None:
    def load_session(_db: Session, current_bind: MihoyoBind) -> StoredCreds[MihoyoCredentials]:
        creds = state["creds"]
        assert isinstance(creds, MihoyoCredentials)
        return StoredCreds.snapshot(current_bind, creds)

    def save_session(_db: Session, _bind: MihoyoBind, _session: StoredCreds[MihoyoCredentials]) -> None:
        return None

    def query_today_all(session: StoredCreds[MihoyoCredentials]):
        results = state["results"]
        assert isinstance(results, list)
        return session, list(results)

    monkeypatch.setattr(mihoyo_adapter, "load_session", load_session)
    monkeypatch.setattr(mihoyo_adapter, "save_session", save_session)
    monkeypatch.setattr(mihoyo_adapter, "query_today_all", query_today_all)


def test_mihoyo_status_uses_current_roles_and_same_account_history_only(db, monkeypatch) -> None:
    old_creds = _creds("account-old")
    bind = _seed_member(db, old_creds)
    _seed_log(db, bind=bind, account=old_creds, result=_result("old", status="already", awards="原石×90"))
    state: dict[str, object] = {"creds": old_creds, "results": [_result("old", status="already")]}
    _fake_mihoyo_upstream(monkeypatch, state)

    renewed = _creds("account-old")
    renewed.cookie = "stuid=account-old; ticket=renewed"
    bind = bind_member_with_creds(db, bind.member, renewed)
    state["creds"] = renewed
    same_account = mihoyo_api._status_out(db, bind.member, include_roles=False, force=True)
    assert [(r.role_uid, r.awards_text) for r in same_account.today_results] == [("old", "原石×90")]
    assert same_account.today_results[0].last_checkin_at is not None

    new_creds = _creds("account-new")
    bind.credentials_enc = encrypt_secret(json.dumps(new_creds.to_dict(), ensure_ascii=False))
    db.commit()
    after_bind(mihoyo_adapter, db, bind)
    state["creds"] = new_creds
    state["results"] = [_result("new", status="pending")]

    current = query_today_for_bind(mihoyo_adapter, db, bind, force=True)
    assert [(r["game_code"], r["role_uid"]) for r in current["results"]] == [("genshin", "new")]
    assert "原石×90" not in str(current["results"])

    status = mihoyo_api._status_out(db, bind.member, include_roles=False, force=True)
    assert status.today_results == []  # new 未加入；old 不能从今日日志冒出

    state["results"] = []
    empty = query_today_for_bind(mihoyo_adapter, db, bind, force=True)
    assert empty["results"] == []
    assert mihoyo_api._status_out(db, bind.member, include_roles=False, force=True).today_results == []


def test_mihoyo_partial_failure_does_not_append_old_roles(db, monkeypatch) -> None:
    old_creds = _creds("account-old")
    bind = _seed_member(db, old_creds)
    _seed_log(db, bind=bind, account=old_creds, result=_result("old", status="already", awards="旧奖励"))
    state: dict[str, object] = {
        "creds": old_creds,
        "results": [_result("new", status="error")],
    }
    _fake_mihoyo_upstream(monkeypatch, state)

    out = query_today_for_bind(mihoyo_adapter, db, bind, force=True)
    assert [(r["game_code"], r["role_uid"], r["status"]) for r in out["results"]] == [("genshin", "new", "error")]
    assert "旧奖励" not in str(out["results"])


def test_mihoyo_same_role_on_new_account_does_not_keep_old_award(db, monkeypatch) -> None:
    old_creds = _creds("account-old")
    bind = _seed_member(db, old_creds)
    _seed_log(db, bind=bind, account=old_creds, result=_result("old", status="already", awards="旧奖励"))
    state: dict[str, object] = {"creds": old_creds, "results": [_result("old", status="already")]}
    _fake_mihoyo_upstream(monkeypatch, state)
    query_today_for_bind(mihoyo_adapter, db, bind, force=True)

    new_creds = _creds("account-new")
    bind.credentials_enc = encrypt_secret(json.dumps(new_creds.to_dict(), ensure_ascii=False))
    db.commit()
    state["creds"] = new_creds
    state["results"] = [_result("old", status="pending")]

    out = query_today_for_bind(mihoyo_adapter, db, bind, force=True)
    assert out["results"][0]["role_uid"] == "old"
    assert out["results"][0]["status"] == "pending"
    assert out["results"][0]["awards_text"] is None

    status = mihoyo_api._status_out(db, bind.member, include_roles=False, force=True)
    assert [(item.role_uid, item.status, item.awards_text) for item in status.today_results] == [
        ("old", "pending", None)
    ]

    rows = db.query(MihoyoCheckinLog).filter_by(member_id=1, checkin_date=today()).all()
    assert {row.account_key for row in rows} == {
        _account_key_from_creds(old_creds),
        _account_key_from_creds(new_creds),
    }
    current = next(row for row in rows if row.account_key == _account_key_from_creds(new_creds))
    assert current.status == "pending" and current.awards_text is None


def test_mihoyo_legacy_identityless_log_is_not_reused_after_rebind(db, monkeypatch) -> None:
    old_creds = _creds("account-old")
    bind = _seed_member(db, old_creds)
    db.add(
        MihoyoCheckinLog(
            member_id=bind.member_id,
            bind_id=bind.id,
            game_code="genshin",
            game_name="原神",
            role_uid="same",
            role_name="role-same",
            channel_name="官服",
            status="already",
            message="今日已签到",
            awards_text="旧奖励",
            source="status",
            checkin_date=today(),
        )
    )
    db.commit()

    new_creds = _creds("account-new")
    bind.credentials_enc = encrypt_secret(json.dumps(new_creds.to_dict(), ensure_ascii=False))
    db.commit()
    state: dict[str, object] = {"creds": new_creds, "results": [_result("same", status="pending")]}
    _fake_mihoyo_upstream(monkeypatch, state)

    out = query_today_for_bind(mihoyo_adapter, db, bind, force=True)

    assert len(out["results"]) == 1
    assert out["results"][0]["status"] == "pending"
    assert out["results"][0]["awards_text"] is None
    rows = db.query(MihoyoCheckinLog).filter_by(member_id=1, checkin_date=today()).all()
    assert {row.account_key for row in rows} == {None, _account_key_from_creds(new_creds)}


def test_mihoyo_unknown_identity_never_reuses_or_persists_history(db, monkeypatch) -> None:
    old_creds = _creds("account-old")
    bind = _seed_member(db, old_creds)
    _seed_log(db, bind=bind, account=old_creds, result=_result("same", status="already", awards="旧奖励"))

    unknown_creds = MihoyoCredentials(cookie="ticket=unknown", nickname="unknown")
    bind.credentials_enc = encrypt_secret(json.dumps(unknown_creds.to_dict(), ensure_ascii=False))
    db.commit()
    state: dict[str, object] = {"creds": unknown_creds, "results": [_result("same", status="pending")]}
    _fake_mihoyo_upstream(monkeypatch, state)

    out = query_today_for_bind(mihoyo_adapter, db, bind, force=True)

    assert len(out["results"]) == 1
    assert out["results"][0]["status"] == "pending"
    assert out["results"][0]["awards_text"] is None
    rows = db.query(MihoyoCheckinLog).filter_by(member_id=1, checkin_date=today()).all()
    assert len(rows) == 1
    assert rows[0].account_key == _account_key_from_creds(old_creds)


@pytest.mark.parametrize("status", ["error", "unknown", "pending"])
def test_live_status_is_not_replaced_by_a_previous_success(db, monkeypatch, status) -> None:
    creds = _creds("one")
    bind = _seed_member(db, creds)
    _seed_log(db, bind=bind, account=creds, result=_result("old", status="ok", awards="原石×90"))
    current = _result("old", status=status)
    current.message = "本次查询结果"
    state = {"creds": creds, "results": [current, _result("other", status="already", awards="摩拉×5")]}
    _fake_mihoyo_upstream(monkeypatch, state)
    rows = {r["role_uid"]: r for r in query_today_for_bind(mihoyo_adapter, db, bind, force=True)["results"]}
    assert (rows["old"]["status"], rows["old"]["message"], rows["old"]["awards_text"]) == (
        status,
        current.message,
        None,
    )
    assert rows["other"]["awards_text"] == "摩拉×5"
    # 现场失败不破坏原成功凭据，下次确认已签时仍可补奖。
    state["results"] = [_result("old", status="already")]
    assert query_today_for_bind(mihoyo_adapter, db, bind, force=True)["results"][0]["awards_text"] == "原石×90"


def test_calendar_hint_only_uses_current_account_even_with_identical_role_keys(db) -> None:
    creds = _creds("one")
    bind = _seed_member(db, creds)
    _seed_log(db, bind=bind, account=creds, result=_result("old", status="ok"))
    other = _creds("two")
    bind = bind_member_with_creds(db, bind.member, other)
    _seed_log(db, bind=bind, account=other, result=_result("old"))
    db.add(
        MihoyoAttendanceRaw(
            member_id=1,
            game_code="genshin",
            role_uid="old",
            raw_json=json.dumps(
                {"info": {"is_sign": False, "total_sign_day": 0}, "home": {"awards": [{"name": "A", "cnt": 1}]}}
            ),
        )
    )
    db.commit()
    parsed, *_ = get_mihoyo_attendance_calendar_for_member(db, bind.member, game_code="genshin")
    assert parsed["has_today_claim"] is False


def test_rebind_does_not_inherit_action_time_or_task_awards(db, monkeypatch) -> None:
    creds = _creds("one")
    bind = _seed_member(db, creds)
    _seed_log(db, bind=bind, account=creds, result=_result("old", status="ok", awards="原石×90"))
    other = _creds("two")
    bind = bind_member_with_creds(db, bind.member, other)
    (task,) = query_user_checkin_tasks(db, platform="mihoyo").items
    assert (task.today_status, task.today_awards_text, task.last_checkin_at) == (None, None, None)
    _fake_mihoyo_upstream(monkeypatch, {"creds": other, "results": [_result("old")]})
    (row,) = mihoyo_api._status_out(db, bind.member, include_roles=False, force=True).today_results
    assert row.last_checkin_at is None


def test_scheduling_does_not_skip_new_account_based_on_previous_success(db) -> None:
    creds = _creds("one")
    bind = _seed_member(db, creds)
    _seed_log(db, bind=bind, account=creds, result=_result("old", status="ok"))
    t = now().replace(hour=10, minute=20)
    pref = db.query(CheckinRolePref).one()
    pref.enabled, pref.checkin_hour, pref.checkin_minute = True, 10, 20
    db.commit()

    def due():
        return collect_checkin_job_targets(
            db, platform="mihoyo", bind_model=MihoyoBind, log_model=MihoyoCheckinLog, due_only=True, now=t
        )

    assert due() == {}
    bind_member_with_creds(db, bind.member, _creds("two"))
    assert due() == {1: {("genshin", "old")}}
