from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

import app.models  # noqa: F401
from app.core.database import Base
from app.core.timeutil import now_naive
from app.models.arknights_gacha import ArknightsGachaOfficialPull, ArknightsGachaProfile, ArknightsGachaSyncState
from app.models.checkin_role_pref import CheckinRolePref
from app.models.member import Member
from app.models.skland import SklandBind
from app.models.user import User
from app.services.skland import arknights_gacha_sync as sync
from app.services.skland.arknights_gacha_client import OfficialGachaError, OfficialGachaPage, OfficialGachaPull


@pytest.fixture
def game_db(monkeypatch):
    engine = create_engine("sqlite://")
    models = (
        User,
        Member,
        SklandBind,
        CheckinRolePref,
        ArknightsGachaProfile,
        ArknightsGachaSyncState,
        ArknightsGachaOfficialPull,
    )
    Base.metadata.create_all(engine, tables=[model.__table__ for model in models])
    monkeypatch.setattr(sync, "decrypt_secret", lambda text: text)
    with Session(engine, autoflush=False) as db:
        for i, (included, bound, game, anonymized) in enumerate(
            [
                (True, True, "arknights", False),
                (False, True, "arknights", False),
                (True, False, "arknights", False),
                (True, True, "endfield", False),
                (True, True, "arknights", True),
            ],
            1,
        ):
            user = User(
                id=i,
                username=f"player{i}",
                display_name=f"Player {i}",
                password_hash="test",
                anonymized_at=now_naive() if anonymized else None,
            )
            member = Member(id=i, user_id=user.id, nickname=f"Role {i}")
            db.add_all(
                [
                    user,
                    member,
                    CheckinRolePref(
                        platform="skland",
                        member_id=member.id,
                        game_code=game,
                        role_uid=str(100 + i),
                        included=included,
                        enabled=False,
                    ),
                ]
            )
            if bound:
                db.add(SklandBind(member_id=member.id, token_enc=f"token-{i}"))
        db.commit()
        yield db
    engine.dispose()


def _pull(ms: int, position: int = 0, *, actor: str = "char_1") -> OfficialGachaPull:
    return OfficialGachaPull(1_750_000_000_000 + ms, position, "pool_1", "Pool", actor, "Operator", 6, False)


class History:
    def __init__(self, pulls, *, categories=None):
        self.pulls = {"normal": pulls} if categories is None else categories
        self.calls = []
        self.failure = None
        self.page_hook = None

    def login(self, token, uid):
        assert token == "token-1" and uid == "101"
        return SimpleNamespace(role=SimpleNamespace(name="Role A", channel_name="CN"))

    def categories(self, _session):
        self.calls.append(("categories", None))
        return list(self.pulls)

    def page(self, _session, category, cursor):
        self.calls.append((category, cursor))
        if self.page_hook:
            self.page_hook(category, cursor)
        if self.failure is not None and cursor is not None:
            raise OfficialGachaError(self.failure, "history")
        pulls = self.pulls[category]
        start = 0 if cursor is None else next(i + 1 for i, pull in enumerate(pulls) if pull.cursor == cursor)
        return OfficialGachaPage(pulls[start : start + 10], start + 10 < len(pulls))


def _target(db):
    (target,) = sync.due_gacha_targets(db, force=True)
    db.rollback()
    return target


def _state(db):
    return db.scalars(select(ArknightsGachaSyncState)).one()


def test_full_archive_and_next_cycle_fetch_one_page_past_the_prior_anchor(game_db):
    db = game_db
    target = _target(db)  # Only the joined, bound Arknights role qualifies, even with auto checkin off.
    old = [_pull(ms) for ms in range(100, 70, -1)]
    other_category = [_pull(40)]
    history = History([], categories={"normal": old, "other": other_category})
    assert sync.sync_gacha_role(db, history, target, 60) == ("ok", 31)
    assert history.calls == [
        ("categories", None),
        ("normal", None),
        ("normal", old[9].cursor),
        ("normal", old[19].cursor),
        ("other", None),
    ]
    assert _state(db).last_synced_at is not None
    assert _state(db).next_attempt_at > now_naive() + timedelta(minutes=59)
    assert sync.due_gacha_targets(db) == []
    db.rollback()

    new = _pull(105)
    late = _pull(91, position=1)
    history = History([], categories={"normal": [new, *old[:10], late, *old[10:]], "other": other_category})
    assert sync.sync_gacha_role(db, history, target, 60) == ("ok", 2)
    assert history.calls == [("categories", None), ("normal", None), ("normal", old[8].cursor), ("other", None)]
    assert db.query(ArknightsGachaOfficialPull).count() == 33
    assert _state(db).progress["anchors"]["normal"] == new.key


def test_checkpoints_resume_after_failure_and_page_budget(game_db):
    db = game_db
    target = _target(db)
    pulls = [_pull(ms) for ms in range(50, 25, -1)]
    history = History(pulls)
    history.failure = "retry"
    assert sync.sync_gacha_role(db, history, target, 60) == ("retry", 10)
    assert tuple(_state(db).progress["cursor"]) == pulls[9].cursor
    assert _state(db).last_synced_at is None
    assert db.query(ArknightsGachaOfficialPull).count() == 10
    db.rollback()

    with Session(db.get_bind(), autoflush=False) as second_db:
        second_run = History(pulls)
        assert sync.sync_gacha_role(second_db, second_run, target, 60, page_budget=1) == ("partial", 10)
        assert second_run.calls == [("normal", pulls[9].cursor)]
    with Session(db.get_bind(), autoflush=False) as third_db:
        third_run = History(pulls)
        assert sync.sync_gacha_role(third_db, third_run, target, 60) == ("ok", 5)
        assert third_run.calls == [("normal", pulls[19].cursor)]
        assert third_db.query(ArknightsGachaOfficialPull).count() == 25


def test_missing_anchor_scans_to_end_and_keys_preserve_milliseconds_and_position(game_db):
    db = game_db
    target = _target(db)
    assert sync.sync_gacha_role(db, History([_pull(50)]), target, 60) == ("ok", 1)
    new = [_pull(100, 1), _pull(100), _pull(99), *[_pull(ms) for ms in range(98, 75, -1)]]
    history = History(new, categories={"normal": new, "overlapping": new[:1]})
    assert sync.sync_gacha_role(db, history, target, 60) == ("ok", len(new))
    assert history.calls[-2:] == [("normal", new[19].cursor), ("overlapping", None)]
    assert db.query(ArknightsGachaOfficialPull).count() == 1 + len(new)


def test_role_removed_during_read_cannot_archive_the_inflight_page(game_db):
    db = game_db
    target = _target(db)
    history = History([_pull(100)])

    def leave(_category, _cursor):
        with Session(db.get_bind(), autoflush=False) as db2, db2.begin():
            db2.scalar(select(CheckinRolePref).where(CheckinRolePref.role_uid == "101")).included = False

    history.page_hook = leave
    assert sync.sync_gacha_role(db, history, target, 60) == ("skipped", 0)
    assert db.query(ArknightsGachaOfficialPull).count() == 0
    assert sync.due_gacha_targets(db, force=True) == []


def test_deleted_history_cannot_be_repopulated_by_inflight_read(game_db):
    db = game_db
    target = _target(db)
    history = History([_pull(100)])

    def pause(_category, _cursor):
        with Session(db.get_bind(), autoflush=False) as db2, db2.begin():
            state = _state(db2)
            state.status, state.progress = "paused", {}

    history.page_hook = pause
    assert sync.sync_gacha_role(db, history, target, 60) == ("skipped", 0)
    assert db.query(ArknightsGachaOfficialPull).count() == 0
    assert sync.due_gacha_targets(db, force=True) == []
