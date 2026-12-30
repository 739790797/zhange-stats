"""Two independent requests must settle the same account's seats in commit order."""

from concurrent.futures import ThreadPoolExecutor
from threading import Event

import pytest
from fastapi import HTTPException, Request
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import sessionmaker

from app.api.guides import tarkov_raid_rooms as api
from app.core.database import Base
from app.models.tarkov import TarkovRaidRoom, TarkovRaidRoomMember, TarkovRaidRoomTaskClaim
from app.models.user import User
from app.services.tarkov import raid_rooms as rooms
from tests.test_tarkov_raid_rooms import _open, _user


@pytest.fixture
def sessions(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'seats.sqlite'}")

    @event.listens_for(engine, "connect")
    def enable_foreign_keys(connection, _record):
        connection.execute("PRAGMA foreign_keys = ON")

    try:
        Base.metadata.create_all(engine)
        yield sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    finally:
        engine.dispose()


def _enter(db, user, target):
    request = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 1234)})
    if target is None:
        return api.create_tarkov_raid_room(request, api.TarkovRaidRoomCreateIn(), db, user)
    return api.join_tarkov_raid_room(request, target, api.TarkovRaidRoomJoinIn(), db, user)


@pytest.mark.parametrize("order", ["join-join", "create-join", "join-create", "same-target"])
def test_tarkov_two_seat_requests_settle_in_order(sessions, monkeypatch, order):
    with sessions.begin() as db:
        first = _open(db, _user(db, "host1", "One"))
        second = _open(db, _user(db, "host2", "Two"))
        uid = _user(db, "guest", "Guest").id
    if order == "create-join":
        first = None
    elif order == "join-create":
        second = None
    elif order == "same-target":
        second = first

    committing, competing = Event(), Event()
    published = []
    real_lock = rooms.seat_lock

    def observe_lock(user_id):
        if committing.is_set():
            competing.set()
        return real_lock(user_id)

    def hold_first_commit(_db):
        committing.set()
        assert competing.wait(5), "second request did not reach the account lock"

    def observe_publish(pid, kind, *_args, **_kwargs):
        with sessions() as reader:
            published.append((pid, kind, rooms.occupant_public_ids(reader, uid)))

    def write(target, *, hold=False):
        with sessions() as writer:
            if hold:
                event.listen(writer, "before_commit", hold_first_commit, once=True)
            return _enter(writer, writer.get(User, uid), target)

    monkeypatch.setattr(rooms, "seat_lock", observe_lock)
    monkeypatch.setattr(api, "_publish", observe_publish)
    with ThreadPoolExecutor(max_workers=2) as workers:
        a = workers.submit(write, first, hold=True)
        assert committing.wait(5)
        b = workers.submit(write, second)
        old = a.result(timeout=10)
        new = b.result(timeout=10)
    assert old.is_member and new.is_member
    expected = [(old.public_id, "member_join", [old.public_id])]
    if order != "same-target":
        expected.extend(
            [(old.public_id, "member_leave", [new.public_id]), (new.public_id, "member_join", [new.public_id])]
        )
    assert published == expected
    with sessions() as db:
        assert rooms.occupant_public_ids(db, uid) == [new.public_id]
        lobby = rooms.list_live_rooms(db, viewer=db.get(User, uid), prune=False)
        assert lobby["mine"]["public_id"] == new.public_id
        assert [r["public_id"] for r in lobby["items"] if r["is_member"]] == [new.public_id]
        assert lobby["mine"]["member_count"] == (1 if second is None else 2)
        if first is None:
            assert db.scalar(select(TarkovRaidRoom).where(TarkovRaidRoom.public_id == old.public_id)) is None


def test_tarkov_failed_move_preserves_old_host_claim_and_connections(sessions, monkeypatch):
    with sessions.begin() as db:
        host = _user(db, "host", "Host")
        old = _open(db, host)
        rooms.join_room(db, old, _user(db, "successor", "Next"))
        room_id = db.scalar(select(TarkovRaidRoom.id).where(TarkovRaidRoom.public_id == old))
        db.add(TarkovRaidRoomTaskClaim(room_id=room_id, user_id=host.id, task_id="task"))
        full = _open(db, _user(db, "full", "Full"))
    effects = []
    monkeypatch.setattr(rooms, "apply_room_effects", effects.append)
    monkeypatch.setattr(rooms, "MAX_MEMBERS", 1)
    with sessions() as db, pytest.raises(HTTPException) as error:
        _enter(db, db.get(User, host.id), full)
    assert error.value.status_code == 409
    assert "房间已满" in error.value.detail
    assert effects == []
    with sessions() as db:
        assert rooms.occupant_public_ids(db, host.id) == [old]
        assert db.get(TarkovRaidRoom, room_id).host_user_id == host.id
        assert db.get(TarkovRaidRoomTaskClaim, (room_id, "task", host.id)) is not None


def _duplicate_seats(db):
    owner = _user(db, "legacy", "Legacy")
    old = _open(db, owner)
    successor = _user(db, "next", "Next")
    rooms.join_room(db, old, successor)
    keep = _open(db, _user(db, "keep", "Keep"))
    ids = dict(db.execute(select(TarkovRaidRoom.public_id, TarkovRaidRoom.id)).all())
    db.add(TarkovRaidRoomMember(room_id=ids[keep], user_id=owner.id))
    for rid in ids.values():
        db.add(TarkovRaidRoomTaskClaim(room_id=rid, user_id=owner.id, task_id="task"))
    return owner.id, successor.id, old, keep, ids


@pytest.mark.parametrize("action", ["new", "reenter", "create"])
def test_tarkov_historical_duplicates_are_not_resolved_by_ordinary_entry(sessions, action):
    with sessions.begin() as db:
        uid, _, old, keep, _ = _duplicate_seats(db)
        third = _open(db, _user(db, "other", "Other"))
    with sessions() as db, pytest.raises(HTTPException) as error:
        _enter(db, db.get(User, uid), {"new": third, "reenter": keep, "create": None}[action])
    assert error.value.status_code == 409
    assert "选择" in error.value.detail
    with sessions() as db:
        assert set(rooms.occupant_public_ids(db, uid)) == {old, keep}
        assert len(db.scalars(select(TarkovRaidRoomTaskClaim)).all()) == 2
        assert len(db.scalars(select(TarkovRaidRoom)).all()) == 3


def _keep(db, uid, keep, expected, *, actor=None):
    body = api.TarkovRaidRoomKeepIn(user_id=uid, expected_public_ids=expected)
    return api.keep_tarkov_raid_room(keep, body, db, db.get(User, actor or uid))


def test_tarkov_choose_existing_private_seat_preserves_contributions_and_transfers_host(sessions, monkeypatch):
    with sessions.begin() as db:
        uid, successor, old, keep, ids = _duplicate_seats(db)
        private = db.get(TarkovRaidRoom, ids[keep])
        private.listed = False
        private.game_mode = "pve"
        private.password_hash = "not-a-real-password"
    published = []

    def observe(pid, kind, *_args, **_kwargs):
        with sessions() as reader:
            published.append((pid, kind, rooms.occupant_public_ids(reader, uid)))

    monkeypatch.setattr(api, "_publish", observe)
    with sessions() as db:
        mine = api.get_my_tarkov_raid_room(db, db.get(User, uid))
        assert mine.item.public_id == old
        assert [(s.public_id, s.game_mode, s.member_count) for s in mine.conflicts] == [
            (old, "pvp", 2),
            (keep, "pve", 2),
        ]
        assert api.get_my_tarkov_raid_room(db, db.get(User, successor)).conflicts == []
        assert keep not in {r["public_id"] for r in rooms.list_live_rooms(db, viewer=None, prune=False)["items"]}
        assert published == []
        chosen = _keep(db, uid, keep, [keep, old])
        assert chosen.is_member and chosen.public_id == keep
    assert published == [(old, "member_leave", [keep])]
    with sessions() as db:
        assert db.get(TarkovRaidRoom, ids[old]).host_user_id == successor
        assert db.get(TarkovRaidRoomTaskClaim, (ids[old], "task", uid)) is None
        assert db.get(TarkovRaidRoomTaskClaim, (ids[keep], "task", uid)) is not None
        mine = api.get_my_tarkov_raid_room(db, db.get(User, uid))
        assert mine.conflicts == []
        assert mine.item.public_id == keep


@pytest.mark.parametrize("change", ["actor", "unseated", "replaced", "repeated", "expired"])
def test_tarkov_old_or_unrelated_confirmation_leaves_seats_intact(sessions, monkeypatch, change):
    with sessions.begin() as db:
        uid, successor, old, keep, ids = _duplicate_seats(db)
        third = _open(db, _user(db, "other", "Other"))
        if change == "expired":
            rooms.leave_room(db, old, db.get(User, uid))
    effects = []
    monkeypatch.setattr(rooms, "apply_room_effects", effects.append)
    with sessions() as db:
        before = set(rooms.occupant_public_ids(db, uid))
        target = third if change == "unseated" else keep
        expected = {"replaced": [keep, third], "repeated": [old, keep, keep]}.get(change, [old, keep])
        with pytest.raises(HTTPException) as caught:
            _keep(db, uid, target, expected, actor=successor if change == "actor" else uid)
        assert caught.value.status_code == 409
    with sessions() as db:
        assert set(rooms.occupant_public_ids(db, uid)) == before
        assert db.get(TarkovRaidRoomTaskClaim, (ids[keep], "task", uid)) is not None
    assert effects == []


def test_tarkov_keep_rolls_back_all_departures_when_last_one_fails(sessions, monkeypatch):
    with sessions.begin() as db:
        uid, _, old, keep, ids = _duplicate_seats(db)
        other = _open(db, _user(db, "other", "Other"))
        other_id = db.scalar(select(TarkovRaidRoom.id).where(TarkovRaidRoom.public_id == other))
        db.add(TarkovRaidRoomMember(room_id=other_id, user_id=uid))
    settle = rooms._settle_room
    effects = []
    settled = []

    def fail_second(*args, **kwargs):
        if settled:
            raise rooms.RaidRoomError("模拟失败", 409)
        settled.append(settle(*args, **kwargs))

    monkeypatch.setattr(rooms, "_settle_room", fail_second)
    monkeypatch.setattr(rooms, "apply_room_effects", effects.append)
    with sessions() as db, pytest.raises(HTTPException) as caught:
        _keep(db, uid, keep, [old, keep, other])
    assert caught.value.status_code == 409
    with sessions() as db:
        assert set(rooms.occupant_public_ids(db, uid)) == {old, keep, other}
        assert db.get(TarkovRaidRoom, ids[old]).host_user_id == uid
        assert db.get(TarkovRaidRoomTaskClaim, (ids[old], "task", uid)) is not None
    assert effects == []
