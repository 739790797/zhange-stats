"""Steam 轮询：单个成员写库失败不连累其他人；商店名在循环前一次解析；失败回写 job_runs。"""

from __future__ import annotations

from datetime import date, datetime, timedelta

import pytest
from fastapi import Request, Response
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session, sessionmaker

from app.api.profile.helpers import _set_steam_id
from app.api.profile.me import update_my_profile
from app.api.profile.users_admin import update_user
from app.core.database import Base
from app.core.http_client import HttpRequestError
from app.core.timeutil import ensure
from app.models.job_run import JobRun
from app.models.member import Member
from app.models.play_session import PlaySession
from app.models.presence_segment import PresenceSegment
from app.models.user import User, UserRole
from app.schemas import MemberProfileUpdate, UserAdminUpdate
from app.services.adapters.steam import SteamPlayerProfile, SteamPresence
from app.services.steam import game_names, poller, stats


def _session() -> Session:
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False)()


def _playing(steam_id: str, app_id: str = "730") -> SteamPresence:
    return SteamPresence(
        steam_id=steam_id,
        persona_name=f"p{steam_id}",
        persona_state=1,
        game_id=app_id,
        game_extra_info="Counter-Strike 2",
    )


def _wire(monkeypatch, presences: list[SteamPresence], *, fail_fetch: bool = False, stub_names: bool = True) -> list:
    name_calls: list[list[str]] = []

    class FakeAdapter:
        def __init__(self, key: str) -> None:
            assert key == "k"

        def fetch_summaries(self, steam_ids):
            if fail_fetch:
                raise RuntimeError("steam api down")
            return {"ids": list(steam_ids)}

        def parse_presences(self, raw):
            return [p for p in presences if p.steam_id in raw["ids"]]

    def fake_names(_db, app_ids, **_k):
        name_calls.append(sorted(app_ids))
        return {"730": "反恐精英2"}, []

    monkeypatch.setattr("app.services.integrations_config.get_steam_api_key", lambda _db: "k")
    monkeypatch.setattr("app.services.scheduler_config.load_scheduler_config", lambda _db: {})
    monkeypatch.setattr(poller, "SteamAdapter", FakeAdapter)
    if stub_names:
        monkeypatch.setattr(poller, "read_app_name_cache", fake_names)
    return name_calls


def test_one_member_failure_keeps_others(monkeypatch) -> None:
    db = _session()
    bad = Member(nickname="bad", steam_id="1")
    good = Member(nickname="good", steam_id="2")
    db.add_all([bad, good])
    db.commit()
    bad_id, good_id = bad.id, good.id
    name_calls = _wire(monkeypatch, [_playing("1"), _playing("2")])

    def persona(member, name, *, avatar_url=None):
        if member.steam_id == "1":
            raise RuntimeError("boom")
        return False

    monkeypatch.setattr(poller, "apply_steam_persona_name", persona)

    out = poller.run_steam_presence_poll(db)

    assert out["status"] == "error"
    assert out["stats"]["failed"] == 1
    assert "失败 1 人" in out["message"]
    assert name_calls == [["730", "730"]]
    segs = db.query(PresenceSegment).all()
    assert [(s.member_id, s.game_name) for s in segs] == [(good_id, "反恐精英2")]
    plays = db.query(PlaySession).all()
    assert [p.member_id for p in plays] == [good_id]
    assert bad_id not in {s.member_id for s in segs}
    job = db.query(JobRun).one()
    assert job.status == "error"
    assert job.finished_at is not None


def test_second_poll_continues_open_rows(monkeypatch) -> None:
    db = _session()
    db.add(Member(nickname="a", steam_id="1"))
    db.commit()
    _wire(monkeypatch, [_playing("1")])
    monkeypatch.setattr(poller, "apply_steam_persona_name", lambda *a, **k: False)

    first = poller.run_steam_presence_poll(db)
    second = poller.run_steam_presence_poll(db)

    assert first["status"] == "ok"
    assert second["stats"]["presence_continued"] == 1
    assert second["stats"]["continued"] == 1
    assert db.query(PresenceSegment).count() == 1
    assert db.query(PlaySession).filter(PlaySession.ended_at.is_(None)).count() == 1


@pytest.mark.parametrize(
    ("starts", "expected_ends"),
    [
        (
            [datetime(2026, 9, 1, 8, 0), datetime(2026, 9, 1, 8, 20), datetime(2026, 9, 1, 8, 40)],
            [datetime(2026, 9, 1, 8, 20), datetime(2026, 9, 1, 8, 40), None],
        ),
        (
            [datetime(2026, 9, 1, 8, 0), datetime(2026, 9, 1, 8, 0)],
            [datetime(2026, 9, 1, 8, 0), None],
        ),
        (
            [datetime(2026, 9, 1, 23, 50), datetime(2026, 9, 2, 0, 10)],
            [datetime(2026, 9, 2, 0, 10), None],
        ),
    ],
)
def test_duplicate_open_play_rows_are_cut_at_successor_start(starts, expected_ends) -> None:
    now = datetime(2026, 9, 2, 0, 30)
    rows = [
        PlaySession(
            member_id=1,
            steam_app_id="730",
            game_name="Counter-Strike 2",
            started_at=start,
            last_seen_at=now,
            ended_at=None,
            source="steam",
        )
        for start in reversed(starts)
    ]
    stats_out = {"closed": 0, "presence_closed": 0}

    current = poller._collapse_duplicate_opens([], rows, now, stats_out)[1]

    assert current is rows[0]
    assert [row.ended_at for row in rows] == list(reversed(expected_ends))
    assert [row.last_seen_at for row in rows] == [(end if end is not None else now) for end in reversed(expected_ends)]
    assert stats_out["closed"] == len(rows) - 1
    total_seconds = sum(
        (poller._aware(row.ended_at or now) - poller._aware(row.started_at)).total_seconds() for row in rows
    )
    assert total_seconds == (poller._aware(now) - poller._aware(min(starts))).total_seconds()

    # Once closed rows are excluded from the next query, another poll does not
    # close or extend anything a second time.
    stats_again = {"closed": 0, "presence_closed": 0}
    poller._collapse_duplicate_opens([], [rows[0]], now, stats_again)
    assert stats_again["closed"] == 0
    assert rows[0].ended_at is None


def test_stale_close_preserves_duplicate_boundaries() -> None:
    now = datetime(2026, 9, 1, 9, 0)
    rows = [
        PlaySession(
            member_id=1,
            steam_app_id="730",
            game_name="Counter-Strike 2",
            started_at=start,
            last_seen_at=start,
            ended_at=None,
            source="steam",
        )
        for start in (datetime(2026, 9, 1, 8, 20), datetime(2026, 9, 1, 8, 0))
    ]
    stats_out = {"closed": 0, "presence_closed": 0, "stale_closed": 0}

    poller._maybe_close_stale([], rows, now, timedelta(minutes=1), stats_out)

    assert rows[0].ended_at == now
    assert rows[1].ended_at == datetime(2026, 9, 1, 8, 20)
    assert stats_out["closed"] == 2
    assert stats_out["stale_closed"] == 1


def test_fetch_failure_is_written_back_to_job_run(monkeypatch) -> None:
    db = _session()
    db.add(Member(nickname="a", steam_id="1"))
    db.commit()
    _wire(monkeypatch, [], fail_fetch=True)

    out = poller.run_steam_presence_poll(db)

    assert out["status"] == "error"
    assert out["message"] == "steam api down"
    job = db.query(JobRun).one()
    assert job.status == "error"
    assert job.message == "steam api down"
    assert job.finished_at is not None


@pytest.fixture
def playing_member(monkeypatch):
    with _session() as db:
        user = User(username="alice", display_name="alice", password_hash="x", role=UserRole.user)
        member = Member(nickname="alice", steam_id="1", user=user)
        db.add(member)
        db.commit()
        _wire(monkeypatch, [_playing("1"), _playing("2")])
        monkeypatch.setattr("app.api.profile.helpers._require_steam_feature", lambda _db: None)
        monkeypatch.setattr(
            "app.services.steam.bind.lookup_steam_profile",
            lambda sid: SteamPlayerProfile(sid, f"persona-{sid}", None, None, 3, 1),
        )
        for minute in (40, 55):
            now = datetime(2026, 9, 30, 23, minute)
            monkeypatch.setattr(poller, "_now", lambda now=now: now)
            assert poller.run_steam_presence_poll(db)["status"] == "ok"
        monkeypatch.setattr(poller, "_now", lambda: datetime(2026, 10, 1, 0, 5))
        yield db, member


@pytest.mark.parametrize("admin", [False, True])
def test_month_end_unbind_stops_play_and_presence(playing_member, admin) -> None:
    db, member = playing_member
    user = member.user
    if admin:
        current = User(username="ops", display_name="ops", password_hash="x", role=UserRole.admin)
        db.add(current)
        db.flush()
        update_user(user.id, UserAdminUpdate(steam_id=None), Request({"type": "http"}), Response(), db, current)
    else:
        update_my_profile(MemberProfileUpdate(steam_id=None, display_name="new"), db, user)
        assert member.nickname == "new"
    assert member.steam_id is None
    for model in (PlaySession, PresenceSegment):
        row = db.query(model).one()
        assert row.ended_at == row.last_seen_at == datetime(2026, 9, 30, 23, 55)
    assert stats.list_now_playing(db, user) == []
    assert stats.build_calendar(db, "day", date(2026, 9, 30), user)["total_seconds"] == 900
    assert stats.build_calendar(db, "day", date(2026, 10, 1), user)["total_seconds"] == 0


def test_same_steam_identity_keeps_open_rows_but_switch_opens_new_ones(playing_member) -> None:
    db, member = playing_member
    _set_steam_id(db, member, "1")
    db.commit()
    for model in (PlaySession, PresenceSegment):
        assert db.query(model).one().ended_at is None
    _set_steam_id(db, member, "2")
    db.commit()
    assert poller.run_steam_presence_poll(db)["status"] == "ok"
    for model in (PlaySession, PresenceSegment):
        old, new = db.query(model).order_by(model.id).all()
        assert old.ended_at == datetime(2026, 9, 30, 23, 55)
        assert new.started_at == datetime(2026, 10, 1, 0, 5)
        assert new.ended_at is None


def test_binding_and_open_rows_rollback_together(playing_member) -> None:
    db, member = playing_member
    _set_steam_id(db, member, None)
    db.flush()
    for model in (PlaySession, PresenceSegment):
        assert db.query(model).one().ended_at is not None
    db.rollback()
    assert member.steam_id == "1"
    for model in (PlaySession, PresenceSegment):
        assert db.query(model).one().ended_at is None


@pytest.mark.parametrize("transfer", [False, True])
def test_poll_cannot_assign_old_sample_after_unbind(tmp_path, monkeypatch, transfer) -> None:
    engine = create_engine(f"sqlite:///{(tmp_path / 'interleave.sqlite').as_posix()}")
    Base.metadata.create_all(engine)
    _wire(monkeypatch, [_playing("1")])
    with Session(engine) as db:
        member = Member(nickname="a", steam_id="1")
        db.add(member)
        db.commit()
        mid = member.id

        def during_request(_adapter, steam_ids):
            with Session(engine) as other:
                _set_steam_id(other, other.get(Member, mid), None)
                if transfer:
                    other.flush()
                    other.add(Member(nickname="b", steam_id="1"))
                other.commit()
            return {"ids": list(steam_ids)}

        monkeypatch.setattr(poller.SteamAdapter, "fetch_summaries", during_request)
        assert poller.run_steam_presence_poll(db)["status"] == "ok"
        assert db.query(PresenceSegment).count() == db.query(PlaySession).count() == 0
    engine.dispose()


def _duplicate_member(db: Session) -> Member:
    member = Member(
        nickname="alice",
        steam_id="1",
        user=User(username="alice", display_name="alice", password_hash="x", role=UserRole.user),
    )
    db.add(member)
    db.flush()
    for minute in (0, 20):
        values = dict(
            member_id=member.id,
            steam_app_id="730",
            game_name="CS2",
            started_at=datetime(2026, 9, 1, 8, minute),
            last_seen_at=datetime(2026, 9, 1, 8, 55),
            source="steam",
        )
        db.add_all([PlaySession(**values), PresenceSegment(status="playing", **values)])
    db.commit()
    return member


def test_repeat_poll_counts_the_union_of_duplicate_play_and_presence_rows(monkeypatch) -> None:
    with _session() as db:
        member = _duplicate_member(db)
        _wire(monkeypatch, [_playing("1")])
        end = datetime(2026, 9, 1, 9)
        monkeypatch.setattr(poller, "_now", lambda: end)
        monkeypatch.setattr(stats, "now", lambda: ensure(end))
        for count in (1, 0):
            out = poller.run_steam_presence_poll(db)
            assert out["status"] == "ok"
            assert out["stats"]["closed"] == out["stats"]["presence_closed"] == count
            detail = stats.build_range_detail(db, end.date(), end.date(), member.user)
            assert detail["total_seconds"] == 3600
            assert [(s["start_sec"], s["end_sec"]) for s in detail["timeline"][0]["segments"]] == [
                (28800, 30000),
                (30000, 32400),
            ]


def test_unbind_before_the_next_poll_does_not_freeze_overlapping_history() -> None:
    with _session() as db:
        member = _duplicate_member(db)
        _set_steam_id(db, member, None)
        db.commit()
        for model in (PlaySession, PresenceSegment):
            first, second = db.query(model).order_by(model.started_at).all()
            assert first.ended_at == second.started_at
            assert first.last_seen_at <= first.ended_at
            assert second.ended_at == datetime(2026, 9, 1, 8, 55)
        assert stats.build_calendar(db, "day", date(2026, 9, 1), member.user)["total_seconds"] == 3300


def test_steam_requests_release_the_pool_and_store_timeout_keeps_live_names(monkeypatch) -> None:
    with _session() as db:
        engine = db.get_bind()
        db.add_all([Member(nickname="alice", steam_id="1"), Member(nickname="bob", steam_id="2")])
        db.commit()
        _wire(monkeypatch, [_playing("1"), _playing("2", "10")], stub_names=False)
        monkeypatch.setattr(game_names, "SessionLocal", sessionmaker(bind=engine))
        active = set()
        observed = []

        def checkout(_conn, record, _proxy):
            active.add(record)

        def checkin(_conn, record):
            active.remove(record)

        def summaries(_adapter, ids):
            observed.append(("summary", db.in_transaction(), len(active)))
            return {"ids": ids}

        def timeout(*args, **kwargs):
            observed.append(("store", db.in_transaction(), len(active)))
            raise HttpRequestError("store timeout")

        monkeypatch.setattr(poller.SteamAdapter, "fetch_summaries", summaries)
        monkeypatch.setattr(game_names, "http_request", timeout)
        event.listen(engine, "checkout", checkout)
        event.listen(engine, "checkin", checkin)
        try:
            out = poller.run_steam_presence_poll(db)
        finally:
            event.remove(engine, "checkout", checkout)
            event.remove(engine, "checkin", checkin)
        assert observed == [("summary", False, 0), ("store", False, 0), ("store", False, 0)]
        assert out["status"] == "ok"
        assert [p.game_name for p in db.query(PlaySession)] == ["Counter-Strike 2"] * 2
