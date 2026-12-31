"""Tarkov raid prep rooms: create/join, claims, marks, no archive."""

from __future__ import annotations

import asyncio
from datetime import timedelta
from threading import Event as ThreadEvent, Thread

import pytest
from sqlalchemy import create_engine, event, select
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.core.timeutil import now_naive
from app.models.tarkov import (
    TarkovRaidRoom,
    TarkovRaidRoomKeyBring,
    TarkovRaidRoomMark,
    TarkovRaidRoomMember,
    TarkovRaidRoomTaskClaim,
)
from app.models.user import User, UserRole
from app.services.tarkov import raid_rooms as rooms


def _session() -> Session:
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False)()


def _user(db: Session, username: str, display: str) -> User:
    row = User(
        username=username,
        display_name=display,
        password_hash="x",
        role=UserRole.user,
    )
    db.add(row)
    db.flush()
    return row


def _seat(
    db: Session,
    user: User,
    map_slug: str = "customs",
    now=None,
    game_mode: str = "pvp",
) -> dict:
    stamp = now or now_naive()
    created, _joined, _vacated = rooms.create_room(db, user, game_mode=game_mode, now=stamp)
    return rooms.set_room_map(db, created["public_id"], user, map_slug, now=stamp)


def _open(
    db: Session,
    user: User,
    now=None,
    game_mode: str = "pvp",
    title: str | None = None,
    password: str | None = None,
) -> str:
    stamp = now or now_naive()
    created, _joined, _vacated = rooms.create_room(
        db,
        user,
        game_mode=game_mode,
        title=title,
        password=password,
        now=stamp,
    )
    return str(created["public_id"])


def _gone(db: Session, public_id: str, user: User, now=None) -> bool:
    try:
        rooms.get_room(db, public_id, user, now=now or now_naive())
        return False
    except rooms.RaidRoomError as exc:
        return exc.status_code == 404


def test_normalize_room_map_slug() -> None:
    assert rooms.normalize_room_map_slug("streets-of-tarkov") == "streets"
    assert rooms.normalize_room_map_slug("the-lab") == "lab"
    assert rooms.normalize_room_map_slug("factory-night") == "night-factory"
    assert rooms.normalize_room_map_slug("customs") == "customs"
    assert rooms.normalize_room_map_slug("bigmap") == "customs"
    assert rooms.normalize_room_map_slug("Nope!") == ""
    assert rooms.normalize_public_id("1") == "1"
    assert rooms.normalize_public_id("pve-2") == "pve-2"
    assert rooms.normalize_public_id("ab12cd34") == "ab12cd34"
    assert rooms.normalize_public_id("solo") == ""
    assert rooms.normalize_public_id("nope") == ""
    assert rooms.slot_public_id(3, "pve") == "pve-3"


def test_create_room_and_capacity() -> None:
    db = _session()
    host = _user(db, "host", "房主")
    now = now_naive()
    lobby = rooms.list_live_rooms(db, viewer=host, now=now)
    assert lobby["items"] == []

    created, joined, vacated = rooms.create_room(db, host, now=now)
    pid = created["public_id"]
    assert joined is True
    assert vacated == []
    assert created["is_host"] is True
    assert created["host_user_id"] == host.id
    assert created["map_slug"] == ""
    assert created["can_edit"] is False
    assert created["game_mode"] == "pvp"
    assert created["title"] == "房主的房间"
    assert created["listed"] is True
    assert created["has_password"] is False
    assert rooms.normalize_public_id(pid) == pid
    rooms.set_room_map(db, pid, host, "customs", now=now)

    guests = [_user(db, f"u{i}", f"客{i}") for i in range(rooms.MAX_MEMBERS - 1)]
    for guest in guests:
        rooms.join_room(db, pid, guest, now=now)
    outsider = _user(db, "out", "路人")
    lobby_all = rooms.list_live_rooms(db, now=now, viewer=outsider)
    assert lobby_all["total"] == 1
    assert lobby_all["page"] == 1
    assert len(lobby_all["items"]) == 1
    assert lobby_all["mine"] is None
    seat = lobby_all["items"][0]
    assert seat["public_id"] == pid
    assert seat["is_member"] is False
    assert seat["member_count"] == rooms.MAX_MEMBERS
    assert seat["max_members"] == rooms.MAX_MEMBERS
    assert [row["display_name"] for row in seat["occupants"]][0] == "房主"
    extra = _user(db, "late", "迟到")
    try:
        rooms.join_room(db, pid, extra, now=now)
        raised = False
    except rooms.RaidRoomError as exc:
        raised = True
        assert exc.status_code == 409
        assert "满" in exc.message
    assert raised


def test_join_other_room_vacates_and_deletes_empty() -> None:
    db = _session()
    user = _user(db, "p", "甲")
    now = now_naive()
    first = _seat(db, user, now=now)
    pid1 = first["public_id"]
    created, joined, vacated = rooms.create_room(db, user, now=now)
    pid2 = created["public_id"]
    assert joined is True
    assert created["public_id"] == pid2
    assert created["is_host"] is True
    assert len(vacated) == 1
    assert vacated[0]["public_id"] == pid1
    assert vacated[0]["member_count"] == 0
    assert vacated[0]["host_user_id"] is None
    assert _gone(db, pid1, user, now=now)
    left_lobby = rooms.list_live_rooms(db, viewer=user, now=now)
    assert [row["public_id"] for row in left_lobby["items"]] == [pid2]


def test_host_leave_transfers_last_leave_clears() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    rooms.join_room(db, pid, guest, now=now)
    rooms.set_room_map(db, pid, guest, "customs", now=now)
    rooms.claim_task(db, pid, host, "t-host", now=now)
    rooms.claim_task(db, pid, guest, "t-guest", now=now)
    rooms.add_mark(db, pid, host, kind="pin", floor="", x=1, z=2, now=now)
    rooms.add_mark(db, pid, guest, kind="pin", floor="", x=3, z=4, now=now)
    rooms.leave_room(db, pid, host, now=now)
    after = rooms.get_room(db, pid, guest, now=now)
    assert after["is_host"] is True
    assert after["host_user_id"] == guest.id
    assert after["map_slug"] == ""
    assert after["member_count"] == 1
    assert {row["task_id"] for row in after["claims"]} == {"t-guest"}
    assert {row["author_user_id"] for row in after["marks"]} == {guest.id}
    rooms.leave_room(db, pid, guest, now=now)
    assert _gone(db, pid, guest, now=now)


def test_reset_host_only() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    rooms.join_room(db, pid, guest, now=now)
    rooms.claim_task(db, pid, host, "t1", now=now)
    try:
        rooms.reset_room(db, pid, guest, now=now)
        ok = True
    except rooms.RaidRoomError as exc:
        ok = False
        assert exc.status_code == 403
    assert not ok
    snap = rooms.reset_room(db, pid, host, now=now)
    assert snap["host_user_id"] is None
    assert snap["map_slug"] == ""
    assert snap["claims"] == []
    assert snap["members"] == []
    assert _gone(db, pid, guest, now=now)


def test_member_view_map_keeps_other_channel() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    rooms.join_room(db, pid, guest, now=now)
    rooms.claim_task(db, pid, host, "t1", now=now)
    rooms.bring_key(db, pid, host, "key-a", now=now)
    rooms.mark_objective_done(db, pid, host, "t1", "o1", now=now)
    rooms.add_mark(db, pid, host, kind="pin", floor="", x=1, z=2, now=now)
    snap = rooms.set_room_map(db, pid, guest, "woods", now=now)
    assert snap["map_slug"] == ""
    assert snap["claims"]
    assert snap["key_brings"]
    assert snap["objective_dones"]
    assert snap["marks"][0]["map_slug"] == "customs"
    assert snap["member_count"] == 2
    views = {row["user_id"]: row["map_slug"] for row in snap["view_maps"]}
    assert views[host.id] == "customs"
    assert views[guest.id] == "woods"
    guest_pin = rooms.add_mark(db, pid, guest, kind="pin", floor="", x=9, z=9, now=now)[1]
    cleared = rooms.clear_marks(db, pid, host, now=now)
    slugs = [row["map_slug"] for row in cleared["marks"]]
    assert slugs == ["woods"]
    _snap, removed = rooms.remove_mark(db, pid, host, guest_pin["id"], now=now)
    assert removed is False
    assert [row["map_slug"] for row in _snap["marks"]] == ["woods"]
    same = rooms.set_room_map(db, pid, host, "customs", now=now)
    assert {row["user_id"]: row["map_slug"] for row in same["view_maps"]}[host.id] == "customs"


def test_host_can_set_map_without_websocket_presence() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    pid = _open(db, host, now=now)
    rooms.set_room_map(db, pid, host, "customs", now=now)
    snap = rooms.set_room_map(
        db,
        pid,
        host,
        "woods",
        now=now,
        online_user_ids=set(),
    )
    assert snap["map_slug"] == ""
    views = {row["user_id"]: row["map_slug"] for row in snap["view_maps"]}
    assert views[host.id] == "woods"


def test_acting_host_can_set_map_when_titled_host_offline() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    first = _user(db, "first", "乙")
    later = _user(db, "later", "丙")
    now = now_naive()
    pid = _open(db, host, now=now)
    rooms.join_room(db, pid, first, now=now + timedelta(seconds=1))
    rooms.join_room(db, pid, later, now=now + timedelta(seconds=2))
    rooms.set_room_map(db, pid, host, "customs", now=now)
    snap = rooms.set_room_map(db, pid, later, "woods", now=now)
    views = {row["user_id"]: row["map_slug"] for row in snap["view_maps"]}
    assert views[later.id] == "woods"
    assert views[host.id] == "customs"
    assert snap["host_user_id"] == host.id


def test_same_raid_id_lets_member_set_map() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _open(db, host, now=now)
    rooms.join_room(db, pid, guest, now=now + timedelta(seconds=1))
    rooms.set_room_map(db, pid, host, "customs", now=now)
    phases = [
        {
            "user_id": host.id,
            "kind": "raid_started",
            "raid_id": "PQXKR6",
            "map_id": "woods",
        },
        {
            "user_id": guest.id,
            "kind": "raid_started",
            "raid_id": "PQXKR6",
            "map_id": "woods",
        },
    ]
    snap = rooms.set_room_map(
        db,
        pid,
        guest,
        "factory",
        now=now,
        online_user_ids={host.id, guest.id},
        log_phases=phases,
    )
    views = {row["user_id"]: row["map_slug"] for row in snap["view_maps"]}
    assert views[guest.id] == "factory"
    assert views[host.id] == "customs"
    assert snap["map_slug"] == ""
    assert snap["host_user_id"] == host.id
    assert rooms.note_view_map_from_phase(
        pid,
        guest.id,
        {"kind": "raid_started", "map_id": "woods", "raid_id": "PQXKR6"},
    )
    assert (
        rooms.note_view_map_from_phase(
            pid,
            guest.id,
            {"kind": "raid_exited", "map_id": "woods"},
        )
        is False
    )
    from app.services.tarkov.raid_room_hub import hub

    assert hub.view_map_of(pid, guest.id) == "woods"


def test_repeat_raid_phase_keeps_manual_view_map() -> None:
    """同一局同一张图再报一次，不把手动换的查看图拉回去。"""
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _open(db, host, now=now)
    rooms.join_room(db, pid, guest, now=now + timedelta(seconds=1))
    phase = {"kind": "raid_started", "map_id": "woods", "raid_id": "PQXKR6"}
    from app.services.tarkov.raid_room_hub import hub

    hub.set_log_phase(pid, guest.id, phase)
    rooms.set_room_map(db, pid, guest, "factory", now=now)
    assert rooms.note_view_map_from_phase(pid, guest.id, phase, previous=phase) is False
    assert hub.view_map_of(pid, guest.id) == "factory"
    assert rooms.note_view_map_from_phase(
        pid,
        guest.id,
        {"kind": "raid_started", "map_id": "customs", "raid_id": "NEXT01"},
        previous=phase,
    )
    assert hub.view_map_of(pid, guest.id) == "customs"


def test_writes_require_map() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    pid = _open(db, host, now=now)
    try:
        rooms.claim_task(db, pid, host, "t1", now=now)
        wrote = True
    except rooms.RaidRoomError as exc:
        wrote = False
        assert exc.status_code == 409
        assert "地图" in exc.message
    assert not wrote
    try:
        rooms.bring_key(db, pid, host, "key-a", now=now)
        keyed = True
    except rooms.RaidRoomError as extra_exc:
        keyed = False
        assert extra_exc.status_code == 409
    assert not keyed
    try:
        rooms.mark_objective_done(db, pid, host, "t1", "o1", now=now)
        marked = True
    except rooms.RaidRoomError as extra_exc:
        marked = False
        assert extra_exc.status_code == 409
    assert not marked


def test_claim_rejects_task_not_on_map_when_catalog_present() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    public_id = _seat(db, host, now=now)["public_id"]

    from app.models.tarkov import TarkovTasksRaw
    from app.services.tarkov import tasks as tasks_svc

    CUSTOMS = "56f40101d2720b2a4d8b45d6"
    PRAPOR = "54cb50c76803fa8b248b4571"
    payload = {
        "tasks": {
            "on-customs": {
                "id": "on-customs",
                "name": "On customs",
                "trader": PRAPOR,
                "map": CUSTOMS,
                "objectives": [{"id": "v", "type": "visit", "maps": [CUSTOMS]}],
            }
        },
        "locale": {},
    }
    db.add(
        TarkovTasksRaw(
            mode_id=1,
            lang="",
            source="test",
            raw_json=__import__("json").dumps(payload),
            note="fixture",
        )
    )
    db.flush()
    tasks_svc._raid_prep_cache.clear()

    rooms.claim_task(db, public_id, host, "on-customs", now=now)
    try:
        rooms.claim_task(db, public_id, host, "not-here", now=now)
        raised = False
    except rooms.RaidRoomError as exc:
        raised = True
        assert "本地图" in exc.message
    assert raised


def test_claim_allows_task_present_on_other_game_mode() -> None:
    """列表可能走 PVE raw，认领 ContextVar 默认 PVP；非本地图任务也可勾。"""
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    public_id = _seat(db, host, now=now)["public_id"]

    import json

    from app.models.tarkov import TarkovTasksRaw
    from app.services.tarkov import tasks as tasks_svc

    CUSTOMS = "56f40101d2720b2a4d8b45d6"
    WOODS = "5704e3c2d2720bac5b8b4567"
    PRAPOR = "54cb50c76803fa8b248b4571"
    pvp_payload = {
        "tasks": {
            "woods-only": {
                "id": "woods-only",
                "name": "On woods",
                "trader": PRAPOR,
                "map": WOODS,
                "objectives": [{"id": "v", "type": "visit", "maps": [WOODS]}],
            }
        },
        "locale": {},
    }
    pve_payload = {
        "tasks": {
            "pve-customs": {
                "id": "pve-customs",
                "name": "On customs",
                "trader": PRAPOR,
                "map": CUSTOMS,
                "objectives": [{"id": "v", "type": "visit", "maps": [CUSTOMS]}],
            }
        },
        "locale": {},
    }
    db.add(
        TarkovTasksRaw(
            mode_id=1,
            lang="",
            source="test",
            raw_json=json.dumps(pvp_payload),
            note="pvp",
        )
    )
    db.add(
        TarkovTasksRaw(
            mode_id=2,
            lang="",
            source="test",
            raw_json=json.dumps(pve_payload),
            note="pve",
        )
    )
    db.flush()
    tasks_svc._raid_prep_cache.clear()

    rooms.claim_task(db, public_id, host, "pve-customs", now=now)
    rooms.claim_task(db, public_id, host, "woods-only", now=now)


def test_claim_union_and_unclaim() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    public_id = _seat(db, host, now=now)["public_id"]
    rooms.join_room(db, public_id, guest, now=now)
    rooms.set_room_map(db, public_id, guest, "customs", now=now)
    rooms.claim_task(db, public_id, host, "t1", now=now)
    rooms.claim_task(db, public_id, guest, "t1", now=now)
    rooms.claim_task(db, public_id, guest, "t2", now=now)
    snap = rooms.get_room(db, public_id, host, now=now)
    names = {(row["task_id"], row["display_name"]) for row in snap["claims"]}
    assert names == {("t1", "甲"), ("t1", "乙"), ("t2", "乙")}
    rooms.unclaim_task(db, public_id, host, "t1", now=now)
    snap = rooms.get_room(db, public_id, host, now=now)
    assert {(row["task_id"], row["user_id"]) for row in snap["claims"]} == {
        ("t1", guest.id),
        ("t2", guest.id),
    }


def test_claim_tasks_batch_dedupes() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    public_id = _seat(db, host, now=now)["public_id"]
    snap, added = rooms.claim_tasks(db, public_id, host, ["t1", "t1", "t2"], now=now)
    assert added == 2
    ids = {row["task_id"] for row in snap["claims"]}
    assert ids == {"t1", "t2"}


def test_claim_task_second_time_not_added() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    public_id = _seat(db, host, now=now)["public_id"]
    _, first = rooms.claim_task(db, public_id, host, "t1", now=now)
    _, second = rooms.claim_task(db, public_id, host, "t1", now=now)
    assert first is True
    assert second is False
    assert (
        rooms._insert_claim(
            db,
            db.query(TarkovRaidRoom).filter_by(public_id=public_id).one(),
            host.id,
            "t1",
            now,
        )
        is False
    )


def test_marks_undo_and_host_clear() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    public_id = _seat(db, host, map_slug="factory", now=now)["public_id"]
    rooms.join_room(db, public_id, guest, now=now)
    rooms.set_room_map(db, public_id, guest, "factory", now=now)
    _, pin = rooms.add_mark(db, public_id, guest, kind="pin", floor="", x=1, z=2, now=now)
    assert pin["kind"] == "pin"
    rooms.add_mark(
        db,
        public_id,
        guest,
        kind="line",
        floor="bunker",
        x=0,
        z=0,
        x2=10,
        z2=0,
        now=now,
    )
    snap, mark_id = rooms.undo_own_mark(db, public_id, guest, now=now)
    assert mark_id is not None
    assert len(snap["marks"]) == 1
    rooms.remove_mark(db, public_id, guest, pin["id"], now=now)
    rooms.add_mark(db, public_id, guest, kind="pin", floor="", x=3, z=4, now=now)
    try:
        rooms.clear_marks(db, public_id, guest, now=now)
        cleared = True
    except rooms.RaidRoomError as extra_exc:
        cleared = False
        assert extra_exc.status_code == 403
    assert not cleared
    snap = rooms.clear_marks(db, public_id, host, now=now)
    assert snap["marks"] == []


def test_text_marks() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    public_id = _seat(db, host, map_slug="factory", now=now)["public_id"]
    _, mark = rooms.add_mark(
        db,
        public_id,
        host,
        kind="text",
        floor="bunker",
        x=12,
        z=8,
        label="  集合\n点  ",
        now=now,
    )
    assert mark["kind"] == "text"
    assert mark["label"] == "集合 点"
    assert mark["floor"] == "bunker"
    assert mark["x"] == 12
    assert mark["z"] == 8

    for bad in ("", "   ", "甲" * (rooms.MAX_TEXT_LEN + 1), 12):
        try:
            rooms.add_mark(
                db,
                public_id,
                host,
                kind="text",
                floor="",
                x=1,
                z=1,
                label=bad,
                now=now,
            )
            rejected = False
        except rooms.RaidRoomError:
            rejected = True
        assert rejected

    for index in range(rooms.MAX_TEXTS - 1):
        rooms.add_mark(
            db,
            public_id,
            host,
            kind="text",
            floor="",
            x=float(index),
            z=1,
            label="点",
            now=now,
        )
    try:
        rooms.add_mark(
            db,
            public_id,
            host,
            kind="text",
            floor="",
            x=99,
            z=1,
            label="满",
            now=now,
        )
        overflow = True
    except rooms.RaidRoomError as extra_exc:
        overflow = False
        assert extra_exc.status_code == 409
    assert not overflow


def test_move_text_mark() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    public_id = _seat(db, host, map_slug="factory", now=now)["public_id"]
    _, mark = rooms.add_mark(
        db,
        public_id,
        host,
        kind="text",
        floor="",
        x=1,
        z=2,
        label="集合",
        now=now,
    )
    snap, moved = rooms.move_text_mark(db, public_id, host, mark["id"], x=8, z=9, label="二楼集合", now=now)
    assert moved is not None
    assert moved["x"] == 8
    assert moved["z"] == 9
    assert moved["label"] == "二楼集合"
    assert snap["marks"][0]["x"] == 8
    _, missing = rooms.move_text_mark(db, public_id, host, 99999, x=1, z=1, now=now)
    assert missing is None
    _, pin = rooms.add_mark(db, public_id, host, kind="pin", floor="", x=1, z=1, label="狙击手", now=now)
    assert pin["label"] == "狙击手"
    _, moved_pin = rooms.move_text_mark(db, public_id, host, pin["id"], x=3, z=4, label="架枪位", now=now)
    assert moved_pin is not None
    assert moved_pin["x"] == 3
    assert moved_pin["z"] == 4
    assert moved_pin["label"] == "架枪位"
    _, line = rooms.add_mark(db, public_id, host, kind="line", floor="", x=0, z=0, x2=10, z2=10, now=now)
    try:
        rooms.move_text_mark(db, public_id, host, line["id"], x=3, z=4, now=now)
        moved_line = True
    except rooms.RaidRoomError as extra_exc:
        moved_line = False
        assert "文字" in extra_exc.message
    assert not moved_line


def test_stroke_marks_and_draft_parse() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    public_id = _seat(db, host, map_slug="factory", now=now)["public_id"]
    _, stroke = rooms.add_mark(
        db,
        public_id,
        host,
        kind="stroke",
        floor="",
        x=0,
        z=0,
        points=[[0, 0], [4, 1], [8, 2], [12, 2]],
        now=now,
    )
    assert stroke["kind"] == "stroke"
    assert stroke["points"] == [[0.0, 0.0], [4.0, 1.0], [8.0, 2.0], [12.0, 2.0]]
    assert stroke["x2"] == 12.0
    assert stroke["z2"] == 2.0

    try:
        rooms.add_mark(
            db,
            public_id,
            host,
            kind="stroke",
            floor="",
            x=0,
            z=0,
            points=[[0, 0]] * (rooms.MAX_STROKE_POINTS + 1),
            now=now,
        )
        oversized = True
    except rooms.RaidRoomError as extra_exc:
        oversized = False
        assert extra_exc.status_code == 409
    assert not oversized

    try:
        rooms.add_mark(db, public_id, host, kind="arrow", floor="", x=1, z=1, now=now)
        bad_kind = True
    except rooms.RaidRoomError:
        bad_kind = False
    assert not bad_kind

    assert rooms.parse_draw_draft({"floor": "bunker", "points": []}) == {
        "floor": "bunker",
        "points": [],
    }
    parsed = rooms.parse_draw_draft({"floor": "", "points": [[1, 2], [3, 4]]})
    assert parsed == {"floor": "", "points": [[1.0, 2.0], [3.0, 4.0]]}
    assert rooms.parse_draw_draft({"floor": "", "points": "nope"}) is None
    assert rooms.parse_draw_draft({"floor": "x" * 80, "points": []}) is None

    assert rooms.parse_player_fix(
        {
            "x": 175.301,
            "y": 1.37,
            "z": 150.68,
            "yaw": -12.449,
            "map_id": "streets-of-tarkov",
            "file_name": "2025-03-30[21-04]_175.30.png",
        }
    ) == {
        "x": 175.3,
        "y": 1.37,
        "z": 150.68,
        "yaw": -12.45,
        "map_id": "streets",
    }
    assert rooms.parse_player_fix(
        {
            "x": 175.301,
            "y": 1.37,
            "z": 150.68,
            "yaw": -12.449,
            "map_id": "streets-of-tarkov",
        }
    ) == {
        "x": 175.3,
        "y": 1.37,
        "z": 150.68,
        "yaw": -12.45,
        "map_id": "streets",
    }
    assert rooms.parse_player_fix({"x": 1, "y": 2, "z": 3}) is None
    assert rooms.parse_player_fix({"x": 1, "y": 2, "z": "nope"}) is None
    assert rooms.parse_player_fix({"x": 1, "y": 2, "z": 3, "yaw": "bad"}) is None
    assert rooms.parse_log_phase(
        {
            "kind": "raid_started",
            "map_id": "bigmap",
            "raid_id": "ab12cd",
            "at": "2026-08-31 13:00:00.000",
            "map_label": "海关",
        }
    ) == {
        "kind": "raid_started",
        "map_id": "customs",
        "map_label": "海关",
        "raid_id": "AB12CD",
        "at": "2026-08-31 13:00:00.000",
    }
    assert rooms.parse_log_phase({"kind": "nope"}) is None
    assert rooms.parse_log_phase({"kind": "raid_exited", "raid_id": "zz"})["kind"] == "raid_exited"


def test_bring_key_shared_and_toggle() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    room = _seat(db, host, now=now)
    public_id = room["public_id"]
    assert room["key_brings"] == []
    rooms.join_room(db, public_id, guest, now=now)
    rooms.set_room_map(db, public_id, guest, "customs", now=now)

    snap, added = rooms.bring_key(db, public_id, host, "key-a", now=now)
    assert added is True
    assert snap["key_brings"] == [
        {
            "item_id": "key-a",
            "user_id": host.id,
            "display_name": "甲",
            "created_at": snap["key_brings"][0]["created_at"],
        }
    ]
    again, added_again = rooms.bring_key(db, public_id, host, "key-a", now=now)
    assert added_again is False
    assert len(again["key_brings"]) == 1

    both, guest_added = rooms.bring_key(db, public_id, guest, "key-a", now=now)
    assert guest_added is True
    names = [row["display_name"] for row in both["key_brings"] if row["item_id"] == "key-a"]
    assert names == ["甲", "乙"]

    after, removed = rooms.unbring_key(db, public_id, host, "key-a", now=now)
    assert removed is True
    assert [row["display_name"] for row in after["key_brings"]] == ["乙"]

    try:
        rooms.bring_key(db, public_id, host, "", now=now)
        ok = True
    except rooms.RaidRoomError as exc:
        ok = False
        assert "钥匙" in exc.message
    assert not ok


def test_mark_objective_done_shared_and_toggle() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    room = _seat(db, host, now=now)
    public_id = room["public_id"]
    assert room["objective_dones"] == []
    rooms.join_room(db, public_id, guest, now=now)
    rooms.set_room_map(db, public_id, guest, "customs", now=now)

    snap, added = rooms.mark_objective_done(db, public_id, host, "wet-2", "o-1", now=now)
    assert added is True
    assert snap["objective_dones"] == [
        {
            "task_id": "wet-2",
            "objective_id": "o-1",
            "user_id": host.id,
            "display_name": "甲",
            "created_at": snap["objective_dones"][0]["created_at"],
        }
    ]
    again, added_again = rooms.mark_objective_done(db, public_id, host, "wet-2", "o-1", now=now)
    assert added_again is False
    assert len(again["objective_dones"]) == 1

    both, guest_added = rooms.mark_objective_done(db, public_id, guest, "wet-2", "o-1", now=now)
    assert guest_added is True
    names = [
        row["display_name"]
        for row in both["objective_dones"]
        if row["task_id"] == "wet-2" and row["objective_id"] == "o-1"
    ]
    assert names == ["甲", "乙"]

    after, removed = rooms.unmark_objective_done(db, public_id, host, "wet-2", "o-1", now=now)
    assert removed is True
    assert [row["display_name"] for row in after["objective_dones"]] == ["乙"]

    try:
        rooms.mark_objective_done(db, public_id, host, "wet-2", "", now=now)
        ok = True
    except rooms.RaidRoomError as exc:
        ok = False
        assert "目标" in exc.message
    assert not ok


def test_mark_objectives_done_batch() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    room = _seat(db, host, now=now)
    snap, added = rooms.mark_objectives_done(
        db,
        room["public_id"],
        host,
        [("wet-2", "o-1"), ("wet-2", "o-2"), ("wet-2", "o-1")],
        now=now,
    )
    assert added == [("wet-2", "o-1"), ("wet-2", "o-2")]
    assert {(row["task_id"], row["objective_id"]) for row in snap["objective_dones"]} == {
        ("wet-2", "o-1"),
        ("wet-2", "o-2"),
    }


def test_host_can_remove_member_and_their_claims() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    rooms.join_room(db, pid, guest, now=now)
    rooms.set_room_map(db, pid, guest, "customs", now=now)
    rooms.claim_task(db, pid, guest, "t-guest", now=now)
    rooms.bring_key(db, pid, guest, "key-b", now=now)
    rooms.mark_objective_done(db, pid, guest, "t-guest", "o-1", now=now)
    from app.services.tarkov.raid_room_hub import hub

    hub.set_log_phase(pid, guest.id, {"kind": "raid_started", "map_id": "customs"})
    rooms.add_mark(db, pid, guest, kind="pin", floor="", x=1, z=2, now=now)

    def remove() -> dict:
        out = rooms.remove_member(db, pid, host, guest.id, now=now)
        assert hub.view_map_of(pid, guest.id) == "customs"
        assert out["view_maps"] == [{"user_id": host.id, "map_slug": "customs"}]
        return out

    snap = rooms.run_in_room_tx(db, remove)
    assert hub.view_map_of(pid, guest.id) == ""
    assert hub.log_phases(pid) == []
    assert snap["marks"] == []
    assert snap["member_count"] == 1
    assert snap["host_user_id"] == host.id
    assert [row["user_id"] for row in snap["members"]] == [host.id]
    assert snap["claims"] == []
    assert snap["key_brings"] == []
    assert snap["objective_dones"] == []
    guest_view = rooms.get_room(db, pid, guest, now=now)
    assert guest_view["is_member"] is False


def test_remove_member_host_only() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    rooms.join_room(db, pid, guest, now=now)
    try:
        rooms.remove_member(db, pid, guest, host.id, now=now)
        ok = True
    except rooms.RaidRoomError as exc:
        ok = False
        assert exc.status_code == 403
    assert not ok
    try:
        rooms.remove_member(db, pid, host, host.id, now=now)
        self_ok = True
    except rooms.RaidRoomError as exc:
        self_ok = False
        assert exc.status_code == 400
    assert not self_ok
    still = rooms.get_room(db, pid, guest, now=now)
    assert still["member_count"] == 2


def test_host_can_transfer_host() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    rooms.join_room(db, pid, guest, now=now)
    snap = rooms.transfer_host(db, pid, host, guest.id, now=now)
    assert snap["host_user_id"] == guest.id
    assert snap["host_display_name"] == "乙"
    assert snap["is_host"] is False
    assert snap["is_member"] is True
    guest_view = rooms.get_room(db, pid, guest, now=now)
    assert guest_view["is_host"] is True
    assert guest_view["host_user_id"] == guest.id


def test_transfer_host_host_only() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    outsider = _user(db, "out", "丙")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    rooms.join_room(db, pid, guest, now=now)
    try:
        rooms.transfer_host(db, pid, guest, host.id, now=now)
        guest_ok = True
    except rooms.RaidRoomError as exc:
        guest_ok = False
        assert exc.status_code == 403
    assert not guest_ok
    try:
        rooms.transfer_host(db, pid, host, host.id, now=now)
        self_ok = True
    except rooms.RaidRoomError as exc:
        self_ok = False
        assert exc.status_code == 400
    assert not self_ok
    try:
        rooms.transfer_host(db, pid, host, outsider.id, now=now)
        out_ok = True
    except rooms.RaidRoomError as exc:
        out_ok = False
        assert exc.status_code == 404
    assert not out_ok
    still = rooms.get_room(db, pid, host, now=now)
    assert still["host_user_id"] == host.id
    assert still["member_count"] == 2


def test_room_password_gates_join_and_clears_when_empty() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    other = _user(db, "other", "丙")
    now = now_naive()
    created, _joined, _vacated = rooms.create_room(db, host, now=now, listed=False, password="secret")
    pid = created["public_id"]
    assert created["has_password"] is True
    assert created["listed"] is False
    assert "password_hash" not in created
    lobby = rooms.list_live_rooms(db, viewer=guest, now=now, game_mode="pvp")
    assert all(row["public_id"] != pid for row in lobby["items"])
    mine = rooms.get_my_live_room(db, host, now=now)
    assert mine is not None
    assert mine["public_id"] == pid
    assert mine["listed"] is False
    other_pid = _open(db, guest, now=now)
    try:
        rooms.join_room(db, pid, guest, now=now)
        missing = True
    except rooms.RaidRoomError as exc:
        missing = False
        assert exc.status_code == 403
        assert "密码" in exc.message
    assert not missing
    still = rooms.get_room(db, other_pid, guest, now=now)
    assert still["is_member"] is True
    try:
        rooms.join_room(db, pid, guest, now=now, password="wrong")
        wrong = True
    except rooms.RaidRoomError as extra_exc:
        wrong = False
        assert extra_exc.status_code == 403
    assert not wrong
    still_two = rooms.get_room(db, other_pid, guest, now=now)
    assert still_two["is_member"] is True
    joined, added, vacated = rooms.join_room(db, pid, guest, now=now, password="secret")
    assert added is True
    assert joined["is_member"] is True
    assert vacated
    again, added_again, _vacated = rooms.join_room(db, pid, host, now=now)
    assert added_again is False
    assert again["is_member"] is True
    rooms.leave_room(db, pid, host, now=now)
    rooms.leave_room(db, pid, guest, now=now)
    empty = rooms.list_live_rooms(db, viewer=other, now=now, game_mode="pvp")
    assert all(row["public_id"] != pid for row in empty["items"])
    assert _gone(db, pid, other, now=now)


def test_reset_deletes_room() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    pid = _open(db, host, now=now)
    rooms.reset_room(db, pid, host, now=now)
    lobby = rooms.list_live_rooms(db, viewer=host, now=now, game_mode="pvp")
    assert lobby["items"] == []
    assert _gone(db, pid, host, now=now)


def test_create_room_uses_requested_mode() -> None:
    """模式在建房时定死；切换模式会清空画板。"""
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    snap, joined, _vacated = rooms.create_room(db, host, now=now, game_mode="pve")
    assert joined is True
    assert snap["game_mode"] == "pve"


def test_lobby_occupant_map_follows_live_phase_then_view() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    pid = _open(db, host, now=now)
    from app.services.tarkov.raid_room_hub import hub

    try:
        hub.set_view_map(pid, host.id, "woods")
        viewing = rooms.list_live_rooms(db, viewer=host, now=now, game_mode="pvp")
        person = viewing["items"][0]["occupants"][0]
        assert person["map_slug"] == "woods"
        assert person["phase_kind"] == ""
        hub.set_log_phase(pid, host.id, {"kind": "raid_started", "map_id": "customs"})
        in_raid = rooms.list_live_rooms(db, viewer=host, now=now, game_mode="pvp")
        seated = in_raid["items"][0]["occupants"][0]
        assert seated["map_slug"] == "customs"
        assert seated["phase_kind"] == "raid_started"
        hub.set_log_phase(pid, host.id, {"kind": "matching", "map_id": ""})
        matching = rooms.list_live_rooms(db, viewer=host, now=now, game_mode="pvp")
        row = matching["items"][0]["occupants"][0]
        assert row["phase_kind"] == "matching"
        assert row["map_slug"] == "woods"
    finally:
        hub.close_room(pid)


def test_lobby_lists_only_current_mode_rooms() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    from app.services.tarkov.game_mode import game_mode_scope

    pvp_id = _open(db, host, now=now, game_mode="pvp")
    pvp = rooms.list_live_rooms(db, viewer=host, now=now, game_mode="pvp")
    assert [row["public_id"] for row in pvp["items"]] == [pvp_id]
    assert pvp["items"][0]["is_member"] is True
    with game_mode_scope("pve"):
        pve = rooms.list_live_rooms(db, viewer=host, now=now)
    assert pve["items"] == []
    pve_id = _open(db, host, now=now, game_mode="pve")
    pve_lobby = rooms.list_live_rooms(db, viewer=host, now=now, game_mode="pve")
    assert [row["public_id"] for row in pve_lobby["items"]] == [pve_id]
    assert all(row["game_mode"] == "pve" for row in pve_lobby["items"])
    assert pve_lobby["items"][0]["is_member"] is True
    pvp_after = rooms.list_live_rooms(db, viewer=host, now=now, game_mode="pvp")
    assert pvp_after["items"] == []


def test_create_private_room_hidden_from_lobby() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    plain, _joined, _vacated = rooms.create_room(db, host, now=now, listed=False)
    assert plain["listed"] is False
    assert plain["has_password"] is False
    rooms.leave_room(db, plain["public_id"], host, now=now)
    try:
        rooms.create_room(db, host, now=now, listed=True, password="secret")
        public_pwd = True
    except rooms.RaidRoomError as extra:
        public_pwd = False
        assert extra.status_code == 400
        assert "公开" in extra.message
    assert not public_pwd
    created, joined, vacated = rooms.create_room(
        db,
        host,
        now=now,
        listed=False,
        password="secret",
        title="夜厂",
    )
    assert joined is True
    assert vacated == []
    assert created["listed"] is False
    assert created["has_password"] is True
    assert created["title"] == "夜厂"
    lobby = rooms.list_live_rooms(db, viewer=guest, now=now)
    assert lobby["items"] == []
    assert lobby["total"] == 0
    assert lobby["mine"] is None
    host_lobby = rooms.list_live_rooms(db, viewer=host, now=now)
    assert host_lobby["items"] == []
    assert host_lobby["mine"] is not None
    assert host_lobby["mine"]["public_id"] == created["public_id"]
    mine = rooms.get_my_live_room(db, host, now=now)
    assert mine is not None
    assert mine["public_id"] == created["public_id"]


def test_lobby_prunes_idle_public_room() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    rooms.create_room(db, host, now=now)
    later = now + timedelta(seconds=rooms.MEMBER_IDLE_SECONDS + 60)
    lobby = rooms.list_live_rooms(db, viewer=host, now=later, online_by_public_id={})
    assert lobby["items"] == []
    assert lobby["total"] == 0
    assert lobby["mine"] is None


def test_lobby_paginates_public_rooms() -> None:
    db = _session()
    now = now_naive()
    hosts = [_user(db, f"h{i}", f"主{i}") for i in range(3)]
    for i, host in enumerate(hosts):
        rooms.create_room(db, host, now=now + timedelta(seconds=i), title=f"房{i}")
    page1 = rooms.list_live_rooms(db, viewer=hosts[0], now=now, page=1, page_size=2)
    assert page1["page"] == 1
    assert page1["page_size"] == 2
    assert page1["total"] == 3
    assert [row["title"] for row in page1["items"]] == ["房2", "房1"]
    page2 = rooms.list_live_rooms(db, viewer=hosts[0], now=now, page=2, page_size=2)
    assert [row["title"] for row in page2["items"]] == ["房0"]


def test_room_claims_allow_multiple_members() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    rooms.join_room(db, pid, guest, now=now)
    rooms.set_room_map(db, pid, guest, "customs", now=now)
    rooms.claim_task(db, pid, host, "t1", now=now)
    snap, added = rooms.claim_task(db, pid, guest, "t1", now=now)
    assert added is True
    owners = [row["user_id"] for row in snap["claims"] if row["task_id"] == "t1"]
    assert set(owners) == {host.id, guest.id}


def test_stale_member_pruned_when_offline() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    rooms.join_room(db, pid, guest, now=now)
    almost = now + timedelta(seconds=rooms.MEMBER_IDLE_SECONDS - 1)
    assert rooms.MEMBER_IDLE_SECONDS == 120
    still = rooms.get_room(db, pid, host, now=almost, online_user_ids={host.id})
    assert guest.id in [row["user_id"] for row in still["occupants"]]
    later = now + timedelta(seconds=rooms.MEMBER_IDLE_SECONDS + 60)
    snap = rooms.get_room(db, pid, host, now=later, online_user_ids={host.id})
    assert snap["member_count"] == 1
    assert [row["user_id"] for row in snap["occupants"]] == [host.id]
    rooms.join_room(db, pid, guest, now=later)
    rooms.touch_member(db, pid, guest, now=later)
    far = later + timedelta(seconds=rooms.MEMBER_IDLE_SECONDS + 60)
    host_preview = rooms.get_room(
        db,
        pid,
        host,
        now=far,
        online_user_ids={guest.id},
    )
    assert host_preview["is_member"] is False
    assert host_preview["occupants"] == []
    guest_view = rooms.get_room(
        db,
        pid,
        guest,
        now=far,
        online_user_ids={guest.id},
    )
    assert guest_view["is_member"] is True
    assert guest.id in [row["user_id"] for row in guest_view["occupants"]]


def test_ws_online_keeps_member_even_if_last_seen_is_old() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    rooms.join_room(db, pid, guest, now=now)
    later = now + timedelta(hours=5)
    snap = rooms.get_room(db, pid, host, now=later, online_user_ids={host.id, guest.id})
    assert {row["user_id"] for row in snap["occupants"]} == {host.id, guest.id}


def test_get_room_is_not_a_heartbeat() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    rooms.join_room(db, pid, guest, now=now)
    mid = now + timedelta(seconds=rooms.MEMBER_IDLE_SECONDS - 60)
    mid_snap = rooms.get_room(db, pid, guest, now=mid, online_user_ids=set())
    assert mid_snap["is_member"] is True
    later = now + timedelta(seconds=rooms.MEMBER_IDLE_SECONDS + 60)
    kicked = rooms.get_room(db, pid, guest, now=later, online_user_ids={host.id})
    assert kicked["is_member"] is False
    host_snap = rooms.get_room(db, pid, host, now=later, online_user_ids={host.id})
    assert host_snap["is_member"] is True
    assert guest.id not in [row["user_id"] for row in host_snap["occupants"]]


def test_active_started_ids_drops_done() -> None:
    assert rooms.active_started_ids(["a", "b", "c"], ["b", "d"]) == ["a", "c"]
    assert rooms.active_started_ids(["a", "a"], []) == ["a"]


def test_build_raid_room_map_overlap_ranks_coverage() -> None:
    catalogs = {
        "customs": {
            "t1": {"name": "A", "trader_slug": "prapor"},
            "t2": "B",
            "t3": "C",
        },
        "woods": {"t1": "A", "t9": "Z"},
    }
    occupants = [
        {"user_id": 1, "uploaded": True, "started_ids": ["t1", "t2"]},
        {"user_id": 2, "uploaded": True, "started_ids": ["t1", "t9"]},
        {"user_id": 3, "uploaded": False, "started_ids": ["t1"]},
    ]
    rows = rooms.build_raid_room_map_overlap(occupants, catalogs, ["customs", "woods"])
    by_slug = {row["map_slug"]: row for row in rows}
    customs = by_slug["customs"]
    woods = by_slug["woods"]
    assert customs["with_tasks_count"] == 2
    assert woods["with_tasks_count"] == 2
    assert [cell["count"] for cell in customs["cells"]] == [2, 1, 0]
    assert by_slug["customs"]["cells"][2]["uploaded"] is False
    assert "overlap_count" not in customs
    assert "all_have" not in customs
    assert rows[0]["map_slug"] == "customs"
    shared = [t for t in customs["tasks"] if t["id"] == "t1"][0]
    assert shared["user_ids"] == [1, 2]
    assert shared["trader_slug"] == "prapor"
    named = [t for t in customs["tasks"] if t["id"] == "t2"][0]
    assert named["name"] == "B"
    assert named["trader_slug"] == ""


def test_set_member_task_progress_marks_uploaded() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _open(db, host, now=now)
    rooms.join_room(db, pid, guest, now=now)
    empty = rooms.get_room(db, pid, host, now=now)
    assert all(not row["uploaded"] for row in empty["task_progress"])
    snap = rooms.set_member_task_progress(db, pid, host, ["t1", "t2"], ["t2"], now=now)
    mine = next(row for row in snap["task_progress"] if row["user_id"] == host.id)
    other = next(row for row in snap["task_progress"] if row["user_id"] == guest.id)
    assert mine["uploaded"] is True
    assert mine["started_count"] == 1
    assert other["uploaded"] is False
    guest_snap = rooms.set_member_task_progress(db, pid, guest, ["t1"], [], now=now)
    assert isinstance(guest_snap["map_overlap"], list)


def test_member_task_progress_count_hides_ids_missing_from_catalog(
    monkeypatch,
) -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    pid = _open(db, host, now=now)
    rooms.set_member_task_progress(db, pid, host, ["keep", "gone"], [], now=now)
    monkeypatch.setattr(
        "app.services.tarkov.tasks.catalog_task_id_set",
        lambda _db: {"keep"},
    )
    snap = rooms.get_room(db, pid, host, now=now)
    mine = next(row for row in snap["task_progress"] if row["user_id"] == host.id)
    assert mine["started_count"] == 1


def test_join_and_lobby_rate_limit_keys() -> None:
    join_ip, join_uid = rooms.join_rate_limit_keys("1.2.3.4", 9, "Ab12Cd34")
    assert join_ip == "tarkov-raid-join:ip:1.2.3.4:ab12cd34"
    assert join_uid == "tarkov-raid-join:uid:9:ab12cd34"
    lobby_ip, lobby_uid = rooms.lobby_rate_limit_keys("10.0.0.1", 3)
    assert lobby_ip == "tarkov-raid-lobby:ip:10.0.0.1"
    assert lobby_uid == "tarkov-raid-lobby:uid:3"


def test_outsider_get_hides_board() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    outsider = _user(db, "out", "路人")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    rooms.claim_task(db, pid, host, "t-1", now=now)
    rooms.bring_key(db, pid, host, "key-1", now=now)
    rooms.add_mark(db, pid, host, kind="pin", floor="", x=1, z=2, now=now)
    preview = rooms.get_room(db, pid, outsider, now=now)
    assert preview["is_member"] is False
    assert preview["claims"] == []
    assert preview["key_brings"] == []
    assert preview["key_owns"] == []
    assert preview["marks"] == []
    assert preview["occupants"] == []
    assert preview["members"] == []
    assert preview["task_progress"] == []
    assert preview["map_overlap"] == []
    assert preview["host_user_id"] is None
    assert preview["member_count"] == 1
    assert preview["map_slug"] == ""
    assert preview["view_maps"] == []
    host_view = rooms.get_room(db, pid, host, now=now)
    assert host_view["claims"][0]["task_id"] == "t-1"
    assert host_view["marks"]
    assert host_view["host_user_id"] == host.id
    assert host_view["key_brings"][0]["item_id"] == "key-1"
    guest_preview = rooms.get_room(db, pid, None, now=now)
    assert guest_preview["is_member"] is False
    assert guest_preview["claims"] == []
    assert guest_preview["occupants"] == []
    assert guest_preview["host_user_id"] is None
    assert guest_preview["member_count"] == 1


def test_private_room_get_hides_board_until_join() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    created, _joined, _vacated = rooms.create_room(db, host, now=now, listed=False, password="secret", title="密")
    pid = created["public_id"]
    rooms.set_room_map(db, pid, host, "factory", now=now)
    rooms.claim_task(db, pid, host, "t-priv", now=now)
    preview = rooms.get_room(db, pid, guest, now=now)
    assert preview["has_password"] is True
    assert preview["listed"] is False
    assert preview["claims"] == []
    assert preview["title"] == "密"
    joined, added, _vacated2 = rooms.join_room(db, pid, guest, now=now, password="secret")
    assert added is True
    assert joined["is_member"] is True
    assert joined["claims"][0]["task_id"] == "t-priv"


def test_room_ws_payload_omits_snapshot_for_marks() -> None:
    from app.api.guides.tarkov_raid_rooms import room_ws_payload

    snap = {
        "public_id": "abc",
        "marks": [{"id": 1}],
        "claims": [{"task_id": "t1", "user_id": 2}],
    }
    mark = {"id": 2, "kind": "pin"}
    added = room_ws_payload(
        "mark_add",
        snap,
        {"mark": mark},
        online_user_ids=[2],
    )
    assert "snapshot" not in added
    assert added["event"] == "mark_add"
    assert added["mark"] == mark
    assert added["online_user_ids"] == [2]

    join = room_ws_payload("member_join", snap, {"user_id": 2}, online_user_ids=[2])
    assert join["snapshot"] == snap

    claim = room_ws_payload("claim_add", snap, {"user_id": 2}, online_user_ids=[2])
    assert "snapshot" not in claim
    assert claim["claims"] == snap["claims"]

    progress = room_ws_payload(
        "task_progress",
        {**snap, "map_overlap": [{"map_slug": "customs"}], "task_progress": []},
        {"user_id": 2},
        online_user_ids=[2],
    )
    assert progress["map_overlap"] == [{"map_slug": "customs"}]
    assert "snapshot" not in progress

    owns = [{"user_id": 2, "item_id": "key-1"}]
    own_change = room_ws_payload(
        "key_own_change",
        {**snap, "key_owns": owns},
        online_user_ids=[2],
    )
    assert "snapshot" not in own_change
    assert own_change["event"] == "key_own_change"
    assert own_change["key_owns"] == owns


def _board(db: Session, user_id: int) -> dict[str, int]:
    return {
        "claims": db.query(TarkovRaidRoomTaskClaim).filter_by(user_id=user_id).count(),
        "keys": db.query(TarkovRaidRoomKeyBring).filter_by(user_id=user_id).count(),
        "marks": db.query(TarkovRaidRoomMark).filter_by(author_user_id=user_id).count(),
    }


def _contribute(db: Session, pid: str, user: User, now) -> None:
    rooms.set_room_map(db, pid, user, "customs", now=now)
    rooms.claim_task(db, pid, user, f"t-{user.id}", now=now)
    rooms.bring_key(db, pid, user, f"key-{user.id}", now=now)
    rooms.add_mark(db, pid, user, kind="pin", floor="", x=1, z=2, now=now)


def test_leave_broadcasts_member_view_not_leaver_preview() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    rooms.claim_task(db, pid, host, "t-host", now=now)
    rooms.join_room(db, pid, guest, now=now)
    rooms.take_room_effects(db)
    mine, broadcast = rooms.leave_room(db, pid, guest, now=now)
    assert mine["is_member"] is False
    assert mine["members"] == [] and mine["claims"] == []
    assert broadcast is not None
    assert [row["user_id"] for row in broadcast["members"]] == [host.id]
    assert [row["task_id"] for row in broadcast["claims"]] == ["t-host"]
    assert rooms.take_room_effects(db) == {"evict": [(pid, guest.id)], "close": []}


def test_last_leave_dissolves_without_broadcast_snapshot() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    pid = _open(db, host, now=now)
    rooms.take_room_effects(db)
    snap, broadcast = rooms.leave_room(db, pid, host, now=now)
    assert broadcast is None
    assert snap["members"] == []
    assert rooms.take_room_effects(db) == {"evict": [(pid, host.id)], "close": [(pid, None)]}


def test_reset_closes_room_with_minimal_final_event() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    pid = _open(db, host, now=now)
    rooms.take_room_effects(db)
    rooms.reset_room(db, pid, host, now=now)
    assert rooms.take_room_effects(db) == {"evict": [], "close": [(pid, {"event": "reset"})]}


def test_join_elsewhere_drops_old_room_board_and_queues_evict() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _open(db, host, now=now)
    rooms.join_room(db, pid, guest, now=now)
    _contribute(db, pid, guest, now)
    assert _board(db, guest.id) == {"claims": 1, "keys": 1, "marks": 1}
    rooms.take_room_effects(db)
    _created, _joined, vacated = rooms.create_room(db, guest, now=now)
    assert [row["public_id"] for row in vacated] == [pid]
    assert [row["user_id"] for row in vacated[0]["members"]] == [host.id]
    assert _board(db, guest.id) == {"claims": 0, "keys": 0, "marks": 0}
    assert (pid, guest.id) in rooms.take_room_effects(db)["evict"]


def test_prune_drops_stale_member_board_and_hands_over_host() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _open(db, host, now=now - timedelta(minutes=10))
    _contribute(db, pid, host, now - timedelta(minutes=10))
    rooms.join_room(db, pid, guest, now=now)
    rooms.take_room_effects(db)
    snap = rooms.get_room(db, pid, guest, now=now)
    assert snap["host_user_id"] == guest.id
    assert [row["user_id"] for row in snap["members"]] == [guest.id]
    assert _board(db, host.id) == {"claims": 0, "keys": 0, "marks": 0}
    # 回收写操作在本次读里就提交并应用：过期的人不能再收到该房广播。
    from app.services.tarkov.raid_room_hub import hub

    assert hub.view_map_of(pid, host.id) == ""
    assert rooms.take_room_effects(db) == {"evict": [], "close": []}


def test_room_tx_applies_hub_effects_only_after_commit() -> None:
    from app.services.tarkov.raid_room_hub import hub

    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _open(db, host, now=now)
    rooms.join_room(db, pid, guest, now=now)
    rooms.set_room_map(db, pid, guest, "woods", now=now)
    db.commit()
    rooms.take_room_effects(db)
    try:

        def fail_after_remove() -> None:
            rooms.remove_member(db, pid, host, guest.id, now=now)
            raise RuntimeError("boom")

        with pytest.raises(RuntimeError):
            rooms.run_in_room_tx(db, fail_after_remove)
        assert hub.view_map_of(pid, guest.id) == "woods"
        assert rooms.take_room_effects(db) == {"evict": [], "close": []}
        assert rooms.is_room_member(db, pid, guest)

        rooms.run_in_room_tx(db, lambda: rooms.remove_member(db, pid, host, guest.id, now=now))
        assert hub.view_map_of(pid, guest.id) == ""
        assert not rooms.is_room_member(db, pid, guest)
    finally:
        hub.close_room(pid)


def test_private_room_password_needs_four_chars() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    with pytest.raises(rooms.RaidRoomError) as caught:
        rooms.create_room(db, host, now=now, listed=False, password="abc")
    assert caught.value.status_code == 400
    assert "至少 4" in caught.value.message
    created, _joined, _vacated = rooms.create_room(db, host, now=now, listed=False, password="abcd")
    assert created["has_password"] is True


def test_duplicate_seat_insert_retries_as_already_seated(monkeypatch) -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _open(db, host, now=now)
    rooms.join_room(db, pid, guest, now=now)
    db.commit()
    real_member = rooms._member
    stale = {"on": True}

    def racing_member(session, room_id, user_id):
        if stale["on"] and user_id == guest.id:
            return None
        return real_member(session, room_id, user_id)

    monkeypatch.setattr(rooms, "_member", racing_member)

    def join() -> tuple:
        try:
            return rooms.join_room(db, pid, guest, now=now)
        finally:
            stale["on"] = False

    snap, joined_now, _vacated = rooms.run_in_room_tx(db, join)
    assert joined_now is False
    assert snap["is_member"] is True
    assert snap["member_count"] == 2
    assert db.query(TarkovRaidRoomMember).filter_by(user_id=guest.id).count() == 1


def test_room_action_maps_service_and_integrity_errors() -> None:
    from fastapi import HTTPException

    from app.api.guides.tarkov_raid_rooms import room_action

    db = _session()
    calls: list[int] = []

    def missing() -> None:
        raise rooms.RaidRoomError("房间不存在", 404)

    def always_duplicate() -> None:
        calls.append(1)
        raise IntegrityError("INSERT", {}, Exception("duplicate"))

    with pytest.raises(HTTPException) as caught:
        room_action(db, "ab12cd34", missing)
    assert caught.value.status_code == 404
    with pytest.raises(HTTPException) as caught:
        room_action(db, "ab12cd34", always_duplicate)
    assert caught.value.status_code == 409
    assert len(calls) == 2


def test_room_action_publishes_inside_the_room_lock() -> None:
    """广播必须在仍持锁时入队：出锁再发，并发写的帧会乱序。"""
    from app.api.guides.tarkov_raid_rooms import room_action

    db = _session()
    held: list[bool] = []

    def run() -> dict:
        return {"public_id": "ab12cd34"}

    def publish(_result: object) -> None:
        # 回调里能立刻非同阻塞地再拿到同一把 RLock => 回调发生时锁仍在自己手里。
        with rooms.room_lock("ab12cd34") as lock:
            held.append(lock._lock.acquire(blocking=False))

    room_action(db, "ab12cd34", run, publish)
    assert held == [True]


def test_room_action_snapshot_carries_seq() -> None:
    from app.api.guides.tarkov_raid_rooms import room_action
    from app.services.tarkov.raid_room_hub import hub

    db = _session()
    pid = "ab12cd34"
    hub.next_seq(pid)
    data = room_action(db, pid, lambda: {"public_id": pid, "members": []})
    assert data["seq"] == hub.current_seq(pid)


@pytest.mark.parametrize("rollback", [False, True], ids=["commit", "rollback"])
def test_room_mark_broadcast_matches_committed_data_across_sessions(tmp_path, monkeypatch, rollback) -> None:
    from app.api.guides import tarkov_raid_rooms as api
    from app.api.guides.schemas import TarkovRaidRoomMarkIn
    from app.services.tarkov.raid_room_hub import RaidRoomHub

    class CommitRejected(Exception):
        pass

    class Listener:
        def __init__(self) -> None:
            self.frames = asyncio.Queue()

        async def send_json(self, payload: dict) -> None:
            self.frames.put_nowait(payload)

    room_hub = RaidRoomHub()
    monkeypatch.setattr(api, "hub", room_hub)
    engine = create_engine(f"sqlite:///{tmp_path / 'room.sqlite'}")
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    with sessions.begin() as db:
        host = _user(db, "host-synthetic", "Host")
        guest = _user(db, "guest-synthetic", "Guest")
        pid = _seat(db, host)["public_id"]
        rooms.join_room(db, pid, guest)
    host_id, guest_id = host.id, guest.id

    def database_labels() -> list[str]:
        with sessions() as reader:
            return list(reader.scalars(select(TarkovRaidRoomMark.label).order_by(TarkovRaidRoomMark.id)))

    async def drive() -> None:
        web, desktop = Listener(), Listener()
        await room_hub.join(pid, web, host_id, "web")
        await room_hub.join(pid, desktop, guest_id, "desktop")
        at_commit, release = ThreadEvent(), ThreadEvent()
        completed = asyncio.get_running_loop().create_future()
        loop = asyncio.get_running_loop()

        def hold_commit(db: Session) -> None:
            db.flush()
            loop.call_soon_threadsafe(at_commit.set)
            if not release.wait(timeout=5):
                raise TimeoutError("commit gate was not released")
            if rollback:
                raise CommitRejected("synthetic commit failure")

        def write(label: str, *, gated: bool = False):
            with sessions() as writer:
                if gated:
                    event.listen(writer, "before_commit", hold_commit, once=True)
                return api.add_tarkov_raid_room_mark(
                    pid,
                    TarkovRaidRoomMarkIn(kind="text", floor="ground", x=1, z=2, label=label),
                    db=writer,
                    user=writer.get(User, host_id),
                )

        def worker() -> None:
            try:
                result = write("first", gated=True)
            except Exception as exc:
                loop.call_soon_threadsafe(completed.set_result, exc)
            else:
                loop.call_soon_threadsafe(completed.set_result, result)

        thread = Thread(target=worker, daemon=True)
        thread.start()
        try:
            assert await asyncio.to_thread(at_commit.wait, 3), "writer did not reach commit gate"
            assert database_labels() == []
            assert room_hub.current_seq(pid) == 0
            assert web.frames.empty() and desktop.frames.empty()
            release.set()
            result = await asyncio.wait_for(asyncio.shield(completed), timeout=5)
            if rollback:
                assert isinstance(result, CommitRejected)
                assert database_labels() == []
                assert room_hub.current_seq(pid) == 0
                assert web.frames.empty() and desktop.frames.empty()
                result = await asyncio.wait_for(asyncio.to_thread(write, "confirmed"), timeout=5)
            label = "confirmed" if rollback else "first"
            assert result.public_id == pid
            assert result.seq == 1
            assert [row.user_id for row in result.members] == [host_id, guest_id]
            assert [row.label for row in result.marks] == database_labels() == [label]
            frames = await asyncio.wait_for(asyncio.gather(web.frames.get(), desktop.frames.get()), timeout=5)
            assert frames[0] == frames[1]
            frame = frames[0]
            assert frame["event"] == "mark_add"
            assert frame["seq"] == result.seq
            assert frame["mark"]["label"] == label
            assert sorted(frame["online_user_ids"]) == [host_id, guest_id]
            assert frame["online_clients"] == [
                {"user_id": host_id, "clients": ["web"]},
                {"user_id": guest_id, "clients": ["desktop"]},
            ]
            assert web.frames.empty() and desktop.frames.empty()
        finally:
            release.set()
            thread.join(timeout=5)
            assert not thread.is_alive()
            await room_hub.leave(pid, web)
            await room_hub.leave(pid, desktop)
            assert room_hub.online_user_ids(pid) == set()

    try:
        asyncio.run(drive())
    finally:
        engine.dispose()


def test_broadcast_strips_viewer_flags() -> None:
    """快照按发起人视角生成；广播给全员前必须去掉，避免泄露 / 误用他人视角。"""
    from app.api.guides.tarkov_raid_rooms import _strip_viewer_flags

    stripped = _strip_viewer_flags(
        {
            "public_id": "ab12cd34",
            "is_host": True,
            "is_member": True,
            "can_edit": True,
            "members": [],
        }
    )
    assert "is_host" not in stripped
    assert "is_member" not in stripped
    assert "can_edit" not in stripped
    assert stripped["public_id"] == "ab12cd34"


def test_room_locks_are_per_room() -> None:
    """不同房间不共用一把锁，否则一个房间解析目录会卡住全站。"""
    with rooms.room_lock("aaaaaaaa") as a:
        with rooms.room_lock("bbbbbbbb") as b:
            assert a._lock is not b._lock


def test_room_lock_is_reentrant_and_released() -> None:
    with rooms.room_lock("cccccccc") as lock:
        lock._lock.acquire()
        lock._lock.release()
    assert "cccccccc" not in rooms._ROOM_LOCKS


def test_room_prune_due_is_throttled() -> None:
    rooms._ROOM_PRUNE_LAST = 0.0
    try:
        assert rooms.room_prune_due(now=100.0) is True
        assert rooms.room_prune_due(now=100.0 + rooms.ROOM_PRUNE_MIN_INTERVAL_SEC - 1) is False
        assert rooms.room_prune_due(now=100.0 + rooms.ROOM_PRUNE_MIN_INTERVAL_SEC + 1) is True
    finally:
        rooms._ROOM_PRUNE_LAST = 0.0


def test_require_active_member_refreshes_last_seen() -> None:
    """只走 HTTP 的成员靠写操作续命，不再两分钟就被回收座位。"""
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    later = now + timedelta(seconds=rooms.MEMBER_IDLE_SECONDS - 10)
    rooms.join_room(db, pid, host, now=later)
    row = (
        db.query(TarkovRaidRoomMember)
        .filter(
            TarkovRaidRoomMember.room_id == rooms._get_room(db, pid).id,
            TarkovRaidRoomMember.user_id == host.id,
        )
        .one()
    )
    assert rooms.to_naive(row.last_seen_at) == later


def test_room_marks_capped_across_maps() -> None:
    """每张图各自的上限之外还有整房总量，免得换图堆满快照。"""
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    room = rooms._get_room(db, pid)
    for i in range(rooms.MAX_ROOM_MARKS):
        db.add(
            TarkovRaidRoomMark(
                room_id=room.id,
                author_user_id=host.id,
                kind=rooms.MARK_PIN,
                map_slug=f"map-{i}",
                floor="",
                x=0.0,
                z=0.0,
                label="",
                created_at=now,
            )
        )
    db.flush()
    rooms.set_room_map(db, pid, host, "customs", now=now)
    with pytest.raises(rooms.RaidRoomError) as caught:
        rooms.add_mark(
            db,
            pid,
            host,
            kind=rooms.MARK_PIN,
            floor="",
            x=1.0,
            z=1.0,
            now=now,
        )
    assert caught.value.status_code == 409


def test_claims_resolve_view_map_catalog_once_per_request(monkeypatch) -> None:
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    lookups: list[str] = []
    serialized: list[int] = []
    real_serialize = rooms.serialize_room

    def catalog(session, slug):
        lookups.append(slug)
        return {"t1", "t2", "t3"}

    def counting_serialize(*args, **kwargs):
        serialized.append(1)
        return real_serialize(*args, **kwargs)

    monkeypatch.setattr(rooms, "_tasks_on_view_map", catalog)
    monkeypatch.setattr(rooms, "serialize_room", counting_serialize)
    snap, added = rooms.claim_tasks(db, pid, host, ["t1", "t2", "t3", "t1"], now=now)
    assert added == 3
    assert {row["task_id"] for row in snap["claims"]} == {"t1", "t2", "t3"}
    assert lookups == ["customs"]
    assert len(serialized) == 1
    with pytest.raises(rooms.RaidRoomError) as caught:
        rooms.claim_task(db, pid, host, "elsewhere", now=now)
    assert "本地图" in caught.value.message
    assert lookups == ["customs", "customs"]


def test_record_changed_error_detected_by_errno_only() -> None:
    """1020 只按错误号识别，别的 OperationalError 一律照旧上抛。"""
    changed = OperationalError(
        "UPDATE tarkov_raid_room_members SET last_seen_at=%s",
        {},
        Exception(1020, "Record has changed since last read in table 'x'"),
    )
    assert rooms._is_record_changed_error(changed) is True
    deadlock = OperationalError("UPDATE x SET y=%s", {}, Exception(1213, "Deadlock found when trying to get lock"))
    assert rooms._is_record_changed_error(deadlock) is False
    assert rooms._is_record_changed_error(RuntimeError("boom")) is False


def test_run_in_room_tx_retries_record_changed_once() -> None:
    """1020 是「本事务读过的行被别的事务改过」：重读重试一次即可，不该冒成 500。

    其它 OperationalError 不重试：连不上库重跑也是白跑。
    """
    calls: list[int] = []

    def flaky() -> None:
        calls.append(1)
        if len(calls) == 1:
            raise OperationalError(
                "UPDATE tarkov_raid_room_members SET last_seen_at=%s",
                {},
                Exception(1020, "Record has changed"),
            )

    db = _session()
    rooms.run_in_room_tx(db, flaky)
    assert len(calls) == 2

    failing: list[int] = []

    def always_dead() -> None:
        failing.append(1)
        raise OperationalError("SELECT 1", {}, Exception(2013, "Lost connection to MySQL server"))

    with pytest.raises(OperationalError):
        rooms.run_in_room_tx(db, always_dead)
    assert len(failing) == 1


def test_touch_member_throttles_but_keeps_seat_alive() -> None:
    """WS 心跳不再每跳都写库（HTTP 写路径也改这一行，撞上就是 1020）。

    节流窗口内不动；超过窗口要落库，但间隔远小于空闲回收窗口，座位不会被误收。
    """
    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    room_id = rooms._get_room(db, pid).id
    stamp = lambda: rooms.to_naive(
        db.query(TarkovRaidRoomMember.last_seen_at)
        .filter(
            TarkovRaidRoomMember.room_id == room_id,
            TarkovRaidRoomMember.user_id == host.id,
        )
        .scalar()
    )
    assert stamp() == now

    soon = now + timedelta(seconds=rooms.MEMBER_TOUCH_MIN_INTERVAL_SEC - 5)
    rooms.touch_member(db, pid, host, now=soon)
    assert stamp() == now  # 窗口内不写

    after = now + timedelta(seconds=rooms.MEMBER_TOUCH_MIN_INTERVAL_SEC + 5)
    rooms.touch_member(db, pid, host, now=after)
    assert stamp() == after

    # 节流间隔必须明显小于空闲回收窗口，否则心跳刷不动 last_seen 就会被收座位
    assert rooms.MEMBER_TOUCH_MIN_INTERVAL_SEC < rooms.MEMBER_IDLE_SECONDS / 2


def test_room_lock_is_reentrant_across_shared_registry() -> None:
    """同一房间取两次锁只占一个登记项：嵌套调用（路由 -> 心跳）不会自锁。"""
    pid = "deadbeef"
    with rooms.room_lock(pid):
        with rooms.room_lock(pid):
            entry = rooms._ROOM_LOCKS.get(pid)
            assert entry is not None
            assert entry[1] == 2
        assert rooms._ROOM_LOCKS[pid][1] == 1
    assert pid not in rooms._ROOM_LOCKS


def test_touch_member_commits_so_heartbeats_survive() -> None:
    """心跳以前只 flush 不 commit，连接一关就全丢，座位照样 2 分钟被回收。

    这里必须从**另一个 session** 读：同一个 session 看得见自己未提交的改动。
    """
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    maker = sessionmaker(bind=engine, autoflush=False)
    writer = maker()
    reader = maker()
    try:
        host = _user(writer, "host", "甲")
        now = now_naive()
        pid = _seat(writer, host, now=now)["public_id"]
        writer.commit()
        room_id = rooms._get_room(writer, pid).id

        later = now + timedelta(seconds=rooms.MEMBER_TOUCH_MIN_INTERVAL_SEC + 5)
        assert rooms.touch_member(writer, pid, host, now=later) is True
        seen = (
            reader.query(TarkovRaidRoomMember.last_seen_at)
            .filter(
                TarkovRaidRoomMember.room_id == room_id,
                TarkovRaidRoomMember.user_id == host.id,
            )
            .scalar()
        )
        assert rooms.to_naive(seen) == later

        # 节流窗口内不写，返回 False（调用方据此知道这次心跳没落库）。
        soon = later + timedelta(seconds=1)
        assert rooms.touch_member(writer, pid, host, now=soon) is False
    finally:
        writer.close()
        reader.close()


def test_join_room_retries_with_the_old_rooms_lock() -> None:
    """换房要删旧房的座位 / 跑旧房的收尾，旧房的锁必须也在手里。

    只拿目标房的锁就等于在别人的房里乱写（丢房主转让、写进刚删的行）；
    两笔换房还可能以相反顺序互等。这里确认 `run_in_room_tx` 会补锁后整笔重跑。
    """
    db = _session()
    user = _user(db, "p", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    old_pid = _seat(db, guest, now=now)["public_id"]
    new_pid = _open(db, user, now=now)
    # 补锁要整笔重跑，中间会回滚：两间房得先落库（生产里各自是上一笔请求提交的）。
    db.commit()

    def join() -> tuple:
        return rooms.join_room(db, new_pid, guest, now=now)

    snap, joined_now, vacated = rooms.run_in_room_tx(db, join, key=new_pid)
    assert joined_now is True
    assert snap["is_member"] is True
    assert [row["public_id"] for row in vacated] == [old_pid]
    assert _gone(db, old_pid, guest, now=now)


def test_require_room_locks_triggers_a_retry_with_the_extra_lock() -> None:
    """事务里要写没拿锁的房间就得报缺锁，让外层放锁、补锁、按序重拿后整笔重跑。"""
    db = _session()
    rounds: list[set[str]] = []

    def run() -> None:
        rounds.append(set(rooms._held_room_keys()))
        # 第一轮只拿目标房的锁（换房时旧房是运行时才知道的），必然缺 bbbbbbbb。
        rooms._require_room_locks("bbbbbbbb")

    rooms.run_in_room_tx(db, run, key="aaaaaaaa")
    assert len(rounds) == 2
    assert rounds[0] == {"aaaaaaaa"}
    assert rounds[1] == {"aaaaaaaa", "bbbbbbbb"}


def test_require_room_locks_is_a_noop_outside_a_room_tx() -> None:
    """直接调服务层（测试 / 脚本）没有事务包装，任何房间都不算缺锁。"""
    rooms._require_room_locks("bbbbbbbb")


def test_map_and_task_progress_routes_hit_the_write_limiter(monkeypatch) -> None:
    """这两个写操作以前漏了限流：/map 推整帧快照，/task-progress 一次最多 1200 个 id。"""
    from app.api.guides import tarkov_raid_rooms as api

    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    db.commit()
    hits: list[str] = []
    monkeypatch.setattr(api, "_hit_room_write", lambda user: hits.append(user.username))

    api.set_tarkov_raid_room_map(pid, api.TarkovRaidRoomMapIn(map="woods"), db, host)
    api.put_tarkov_raid_room_task_progress(
        pid,
        api.TarkovRaidRoomTaskProgressIn(started_ids=["t1"], done_ids=[]),
        db,
        host,
    )
    assert hits == ["host", "host"]


def test_run_in_room_tx_holds_every_lock_in_sorted_order(monkeypatch) -> None:
    """两个房间的锁按房间号顺序拿，两笔事务不会以相反顺序互等。"""
    order: list[str] = []
    real = rooms.room_lock

    def spy(public_id: str):
        order.append(public_id)
        return real(public_id)

    monkeypatch.setattr(rooms, "room_lock", spy)
    db = _session()
    rooms.run_in_room_tx(
        db,
        lambda: None,
        key="bbbbbbbb",
        extra_keys=lambda: ["aaaaaaaa"],
    )
    assert order == ["aaaaaaaa", "bbbbbbbb"]


def test_set_room_map_defers_hub_write_until_commit() -> None:
    """换图不能在事务里改 hub：commit 失败或整笔重跑时改不回来。"""
    from app.services.tarkov.raid_room_hub import hub

    db = _session()
    host = _user(db, "host", "甲")
    now = now_naive()
    pid = _open(db, host, now=now)
    db.commit()
    try:

        def fail_after_map() -> None:
            rooms.set_room_map(db, pid, host, "woods", now=now)
            # 事务里 hub 还没动，但返回的快照已经按新图算。
            assert hub.view_map_of(pid, host.id) == ""
            raise RuntimeError("boom")

        with pytest.raises(RuntimeError):
            rooms.run_in_room_tx(db, fail_after_map, key=pid)
        assert hub.view_map_of(pid, host.id) == ""

        def ok() -> None:
            rooms.set_room_map(db, pid, host, "woods", now=now)

        rooms.run_in_room_tx(
            db,
            ok,
            key=pid,
            # 路由就是这么做的：commit 之后才把查看图落进 hub。
            on_commit=lambda _r: rooms.apply_view_map(pid, host.id, "woods"),
        )
        assert hub.view_map_of(pid, host.id) == "woods"
    finally:
        hub.close_room(pid)


def test_set_room_map_snapshot_reflects_pending_view_map() -> None:
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _open(db, host, now=now)
    rooms.join_room(db, pid, guest, now=now)
    rooms.set_room_map(db, pid, host, "customs", now=now)
    snap = rooms.run_in_room_tx(
        db,
        lambda: rooms.set_room_map(db, pid, guest, "woods", now=now),
        key=pid,
    )
    views = {row["user_id"]: row["map_slug"] for row in snap["view_maps"]}
    assert views[guest.id] == "woods"
    assert views[host.id] == "customs"
    assert snap["can_edit"] is True


def test_move_text_mark_needs_author_or_host() -> None:
    """移动和删除同一条规则：只能动自己的记号，房主可以动全房的。"""
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    pid = _seat(db, host, now=now)["public_id"]
    rooms.join_room(db, pid, guest, now=now)
    rooms.set_room_map(db, pid, guest, "customs", now=now)
    _, mark = rooms.add_mark(db, pid, host, kind="text", floor="", x=1, z=2, label="集合", now=now)
    with pytest.raises(rooms.RaidRoomError) as caught:
        rooms.move_text_mark(db, pid, guest, mark["id"], x=5, z=5, now=now)
    assert caught.value.status_code == 403
    _, moved = rooms.move_text_mark(db, pid, host, mark["id"], x=5, z=5, now=now)
    assert moved is not None
    assert moved["x"] == 5


def test_missing_room_locks_is_not_checked_outside_a_room_tx() -> None:
    """直接调服务层（测试 / 脚本）没有事务包装，不该冒缺锁。"""
    db = _session()
    user = _user(db, "p", "甲")
    guest = _user(db, "guest", "乙")
    now = now_naive()
    old = _seat(db, guest, now=now)["public_id"]
    pid = _open(db, user, now=now)
    db.commit()
    _snap, joined, vacated = rooms.join_room(db, pid, guest, now=now)
    assert joined is True
    assert [row["public_id"] for row in vacated] == [old]


def test_run_in_room_tx_retries_deadlock_once() -> None:
    """1213 死锁时 InnoDB 已经整笔回滚，重跑一次即可（和 1020 一样不是 500）。"""
    db = _session()
    calls: list[int] = []

    def flaky() -> None:
        calls.append(1)
        if len(calls) == 1:
            raise OperationalError(
                "UPDATE tarkov_raid_rooms SET host_user_id=%s",
                {},
                Exception(1213, "Deadlock found when trying to get lock"),
            )

    rooms.run_in_room_tx(db, flaky, key="ab12cd34")
    assert len(calls) == 2
    assert rooms._is_deadlock_error(OperationalError("x", {}, Exception(1213, "Deadlock")))
    assert rooms._is_deadlock_error(OperationalError("x", {}, Exception(1020, "Record has changed"))) is False


def test_room_lock_pruning_never_evicts_in_use_lock(monkeypatch: pytest.MonkeyPatch) -> None:
    """CR-022: 房间锁数量超过阈值时只清理 refs<=0 的空闲锁，绝不把正在持有的锁从注册表驱逐。"""
    monkeypatch.setattr(rooms, "_ROOM_LOCKS_MAX", 2)
    with rooms._ROOM_LOCKS_LOCK:
        saved = dict(rooms._ROOM_LOCKS)
        rooms._ROOM_LOCKS.clear()
    try:
        with rooms.room_lock("ab12cd34"):
            with rooms.room_lock("ab12cd35"):
                with rooms.room_lock("ab12cd36"):
                    with rooms._ROOM_LOCKS_LOCK:
                        # 3 个正在持有的锁都必须仍在注册表中，避免并发请求创建第二把锁实例
                        assert {"ab12cd34", "ab12cd35", "ab12cd36"} <= set(rooms._ROOM_LOCKS)
        # 全部释放后（refs 归零会被 _unref 清理），新锁进入时注册表不超过上限且保留当前持有的锁
        with rooms.room_lock("ab12cd37"):
            with rooms._ROOM_LOCKS_LOCK:
                assert len(rooms._ROOM_LOCKS) <= 2
                assert "ab12cd37" in rooms._ROOM_LOCKS
    finally:
        with rooms._ROOM_LOCKS_LOCK:
            rooms._ROOM_LOCKS.clear()
            rooms._ROOM_LOCKS.update(saved)


def test_run_in_room_tx_normalizes_mixed_case_public_id() -> None:
    """CR-022: 大小写混合的 public_id 必须落到同一规范化锁键，防止锁分裂。"""
    db = _session()
    seen_keys: list[str] = []

    def probe() -> None:
        held = rooms._held_room_keys()
        seen_keys.extend(sorted(held))

    rooms.run_in_room_tx(db, probe, key="  AB12CD34  ")
    assert seen_keys == ["ab12cd34"]


# ---- Wave 3 Worker 2 (RF-103..RF-111) red counterexample tests ----


def test_rf103_seated_member_rejoin_password_room_via_http(monkeypatch: pytest.MonkeyPatch) -> None:
    """RF-103: 已入座私密有密房成员重入 HTTP /join 免密通过；预检后离座则在事务内恢复密码校验。"""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.api.guides import tarkov_raid_rooms as api
    from app.core.database import get_db
    from app.core.deps import get_current_user

    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    db = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)()
    host = _user(db, "rf103_host", "甲")
    guest = _user(db, "rf103_guest", "乙")
    other_pid = _open(db, guest, now=now_naive())
    created, _joined, _vacated = rooms.create_room(db, host, listed=False, password="secret")
    pid = created["public_id"]
    db.commit()

    active_user = {"user": host}
    app = FastAPI()
    app.include_router(api.router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: active_user["user"]
    app.dependency_overrides[api._FEATURE.dependency] = lambda: None
    monkeypatch.setattr(api.platform_limiter, "hit", lambda *args, **kwargs: None)
    client = TestClient(app)

    # 1. 已入座成员不带密码重入必须 200
    resp = client.post(f"/raid-rooms/{pid}/join", json={})
    assert resp.status_code == 200, resp.text
    assert resp.json()["is_member"] is True

    # 2. 未入座成员无密码 / 错误密码必须 403 且保留原房
    active_user["user"] = guest
    resp_missing = client.post(f"/raid-rooms/{pid}/join", json={})
    assert resp_missing.status_code == 403
    resp_wrong = client.post(f"/raid-rooms/{pid}/join", json={"password": "wrong"})
    assert resp_wrong.status_code == 403
    assert rooms.is_room_member(db, other_pid, guest) is True

    # 3. 预检时在座但事务内已离座：必须重新校验密码
    real_verify = rooms.verify_join_password

    def leave_after_precheck(session, room_pid, password, *, user=None):
        ok = real_verify(session, room_pid, password, user=user)
        rooms.leave_room(session, room_pid, guest)
        session.commit()
        return ok

    # 先让 guest 正常加入
    assert client.post(f"/raid-rooms/{pid}/join", json={"password": "secret"}).status_code == 200
    monkeypatch.setattr(rooms, "verify_join_password", leave_after_precheck)
    resp_lost = client.post(f"/raid-rooms/{pid}/join", json={})
    assert resp_lost.status_code == 403
    assert "密码" in resp_lost.json()["detail"]


def test_rf104_remove_and_transfer_refresh_actor_last_seen_only() -> None:
    """RF-104: 成功移除/转让仅刷新操作者 last_seen_at；失败/回滚不刷新；120/121 秒边界准确。"""
    db = _session()
    host = _user(db, "rf104_host", "甲")
    guest1 = _user(db, "rf104_g1", "乙")
    guest2 = _user(db, "rf104_g2", "丙")
    t0 = now_naive()
    pid = _seat(db, host, now=t0)["public_id"]
    rooms.join_room(db, pid, guest1, now=t0)
    rooms.join_room(db, pid, guest2, now=t0)
    room_id = rooms._get_room(db, pid).id
    db.commit()

    def seen_of(uid: int):
        row = db.scalar(
            select(TarkovRaidRoomMember).where(
                TarkovRaidRoomMember.room_id == room_id,
                TarkovRaidRoomMember.user_id == uid,
            )
        )
        return rooms.to_naive(row.last_seen_at) if row else None

    t110 = t0 + timedelta(seconds=110)
    # 无权操作 & 目标不存在：均不得刷新操作者活跃时间
    with pytest.raises(rooms.RaidRoomError):
        rooms.remove_member(db, pid, guest1, guest2.id, now=t110)
    assert seen_of(guest1.id) == t0
    with pytest.raises(rooms.RaidRoomError):
        rooms.transfer_host(db, pid, host, 999999, now=t110)
    assert seen_of(host.id) == t0

    # 成功移除 guest2：仅刷新 host
    rooms.remove_member(db, pid, host, guest2.id, now=t110)
    db.commit()
    assert seen_of(host.id) == t110
    assert seen_of(guest1.id) == t0

    # 120s/121s 边界：t0 + 121s 时 host 距 t110 仅 11s，不得被回收；guest1 超过 120s 被回收
    assert rooms.get_room(db, pid, host, now=t0 + timedelta(seconds=121), online_user_ids=set())["member_count"] == 1
    assert seen_of(host.id) == t110

    # 重新加入 guest1 并测试转让房主：仅刷新发起者 host，不刷新目标 guest1
    rooms.join_room(db, pid, guest1, now=t0)
    db.commit()
    t115 = t0 + timedelta(seconds=115)
    rooms.transfer_host(db, pid, host, guest1.id, now=t115)
    db.commit()
    assert seen_of(host.id) == t115
    assert seen_of(guest1.id) == t0

    # 回滚不保留刷新
    t150 = t0 + timedelta(seconds=150)
    rooms.transfer_host(db, pid, guest1, host.id, now=t150)
    db.rollback()
    assert seen_of(guest1.id) == t0


def test_rf105_touch_member_force_bypasses_throttle_and_monotonic() -> None:
    """RF-105: touch_member(..., force=True) 绕过 45s 节流并保持单调，不复活已离座成员。"""
    db = _session()
    host = _user(db, "rf105_host", "甲")
    t0 = now_naive()
    pid = _seat(db, host, now=t0)["public_id"]
    room_id = rooms._get_room(db, pid).id
    db.commit()

    def seen():
        return rooms.to_naive(
            db.scalar(
                select(TarkovRaidRoomMember.last_seen_at).where(
                    TarkovRaidRoomMember.room_id == room_id,
                    TarkovRaidRoomMember.user_id == host.id,
                )
            )
        )

    t30 = t0 + timedelta(seconds=30)
    assert rooms.touch_member(db, pid, host, now=t30) is False
    assert seen() == t0

    assert rooms.touch_member(db, pid, host, now=t30, force=True) is True
    assert seen() == t30

    # 离线保留窗口从 t30 起算：t0+121 不回收，t30+121 回收
    assert rooms.get_room(db, pid, host, now=t0 + timedelta(seconds=121), online_user_ids=set())["is_member"] is True

    # 回退时间戳不覆盖
    assert rooms.touch_member(db, pid, host, now=t0 + timedelta(seconds=10), force=True) is False
    assert seen() == t30

    # 已离座成员不复活
    rooms.leave_room(db, pid, host, now=t30)
    db.commit()
    assert rooms.touch_member(db, pid, host, now=t30 + timedelta(seconds=60), force=True) is False


def test_rf106_local_room_prune_does_not_starve_global_prune() -> None:
    """RF-106: 单房局部检查不得占用全局回收资格。"""
    rooms._ROOM_PRUNE_LAST = 0.0
    try:
        assert rooms.room_prune_due_for("roomaaaa", now=100.0) is True
        assert rooms.room_prune_due_for("roomaaaa", now=105.0) is False
        assert rooms.room_prune_due_for("roombbbb", now=105.0) is True
        assert rooms.room_prune_due(now=105.0) is True
    finally:
        rooms._ROOM_PRUNE_LAST = 0.0


def test_rf107_idle_prune_leave_strips_viewer_flags(monkeypatch: pytest.MonkeyPatch) -> None:
    """RF-107: 超时回收广播必须剥离顶层视角字段，但保留成员行房主标记。"""
    from app.services.tarkov.raid_room_hub import hub

    db = _session()
    host = _user(db, "rf107_host", "甲")
    guest = _user(db, "rf107_guest", "乙")
    t0 = now_naive()
    pid = _seat(db, host, now=t0)["public_id"]
    rooms.join_room(db, pid, guest, now=t0)
    db.commit()
    published: list[dict] = []
    monkeypatch.setattr(hub, "publish", lambda _pid, payload: published.append(payload))

    rooms.prune_idle_rooms(
        db,
        now=t0 + timedelta(seconds=rooms.MEMBER_IDLE_SECONDS + 10),
        online_by_public_id={pid: {host.id}},
    )
    leaves = [ev for ev in published if ev.get("event") == "member_leave"]
    assert len(leaves) == 1
    snap = leaves[0]["snapshot"]
    for field in ("is_host", "is_member", "can_edit"):
        assert field not in snap
    host_row = next(row for row in snap["members"] if row["user_id"] == host.id)
    assert host_row["is_host"] is True


def test_rf111_log_phase_freshness_rejects_late_stale_and_allows_new_raid() -> None:
    """RF-111: 迟到旧局/旧序号/缺战局上下文不得覆盖当前相位，显式允许合法新局。"""
    from app.services.tarkov.raid_room_hub import RaidRoomHub

    h = RaidRoomHub()
    pid = "rf111room"
    uid = 42

    p1 = rooms.parse_log_phase(
        {
            "kind": "raid_started",
            "map_id": "woods",
            "raid_id": "OLD001",
            "at": "2026-12-30T10:00:00Z",
            "source_id": "devA",
            "source_epoch": 1,
            "event_seq": 5,
        }
    )
    assert p1 is not None and p1.get("source_id") == "devA" and p1.get("event_seq") == 5
    ok, _ = h.try_set_log_phase(pid, uid, p1)
    assert ok is True

    # 同源低序号迟到 -> 拒绝
    stale_seq = rooms.parse_log_phase(
        {
            "kind": "matching",
            "map_id": "customs",
            "raid_id": "OLD001",
            "at": "2026-12-30T12:00:00Z",  # 故意时钟偏快
            "source_id": "devA",
            "source_epoch": 1,
            "event_seq": 3,
        }
    )
    assert h.try_set_log_phase(pid, uid, stale_seq)[0] is False

    # 同局另一设备更早阶段 -> 拒绝
    stale_stage = rooms.parse_log_phase(
        {
            "kind": "matching",
            "map_id": "woods",
            "raid_id": "OLD001",
            "source_id": "devB",
        }
    )
    assert h.try_set_log_phase(pid, uid, stale_stage)[0] is False

    # 缺 raid_id 的另一设备 -> 拒绝覆盖活跃战局
    no_raid = rooms.parse_log_phase(
        {
            "kind": "matching",
            "map_id": "factory",
            "raid_id": "",
            "source_id": "devB",
        }
    )
    assert h.try_set_log_phase(pid, uid, no_raid)[0] is False

    # 退出 OLD001 -> 接受；随后迟到的 OLD001 raid_started -> 拒绝
    exit_old = rooms.parse_log_phase(
        {
            "kind": "raid_exited",
            "map_id": "woods",
            "raid_id": "OLD001",
            "source_id": "devA",
            "source_epoch": 1,
            "event_seq": 6,
        }
    )
    assert h.try_set_log_phase(pid, uid, exit_old)[0] is True
    late_old = rooms.parse_log_phase(
        {
            "kind": "raid_started",
            "map_id": "woods",
            "raid_id": "OLD001",
            "source_id": "devB",
        }
    )
    assert h.try_set_log_phase(pid, uid, late_old)[0] is False

    # 合法新局 NEW002（即便客户端时间更旧）-> 接受
    new_raid = rooms.parse_log_phase(
        {
            "kind": "matching",
            "map_id": "customs",
            "raid_id": "NEW002",
            "at": "2026-12-30T09:00:00Z",
            "source_id": "devA",
            "source_epoch": 1,
            "event_seq": 7,
        }
    )
    assert h.try_set_log_phase(pid, uid, new_raid)[0] is True
    assert h.log_phase_of(pid, uid)["raid_id"] == "NEW002"

    # 新局已开战时，旧局 OLD001 晚到的 raid_exited -> 拒绝
    start_new = rooms.parse_log_phase(
        {
            "kind": "raid_started",
            "map_id": "customs",
            "raid_id": "NEW002",
            "source_id": "devA",
            "source_epoch": 1,
            "event_seq": 8,
        }
    )
    assert h.try_set_log_phase(pid, uid, start_new)[0] is True
    late_exit_old = rooms.parse_log_phase(
        {
            "kind": "raid_exited",
            "map_id": "woods",
            "raid_id": "OLD001",
            "source_id": "devB",
        }
    )
    assert h.try_set_log_phase(pid, uid, late_exit_old)[0] is False
    assert h.log_phase_of(pid, uid)["raid_id"] == "NEW002"


def test_rf134_join_room_keeps_target_room_game_mode_authoritative(monkeypatch: pytest.MonkeyPatch) -> None:
    """RF-134 (DEC-031 Option A): join 永远以目标房间 game_mode 为权威，兼容并忽略旧 game_mode 参数。"""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.api.guides import tarkov_raid_rooms as api
    from app.core.database import get_db
    from app.core.deps import get_current_user

    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    db = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)()
    host_pve = _user(db, "rf134_host_pve", "甲")
    guest_same = _user(db, "rf134_same", "乙")
    guest_cross = _user(db, "rf134_cross", "丙")
    guest_omitted = _user(db, "rf134_omitted", "丁")
    guest_legacy = _user(db, "rf134_legacy", "戊")

    pve_pid = _open(db, host_pve, game_mode="pve", now=now_naive())
    db.commit()

    # Service-layer cross-mode join keeps room mode authoritative
    snap_svc, joined_svc, _vac = rooms.join_room(db, pve_pid, guest_cross, game_mode="pvp")
    assert joined_svc is True
    assert snap_svc["game_mode"] == "pve"
    rooms.leave_room(db, pve_pid, guest_cross)
    db.commit()

    active_user = {"user": guest_same}
    app = FastAPI()
    app.include_router(api.router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: active_user["user"]
    app.dependency_overrides[api._FEATURE.dependency] = lambda: None
    monkeypatch.setattr(api.platform_limiter, "hit", lambda *args, **kwargs: None)
    client = TestClient(app)

    # 1) Same mode
    resp_same = client.post(f"/raid-rooms/{pve_pid}/join", json={"game_mode": "pve"})
    assert resp_same.status_code == 200, resp_same.text
    assert resp_same.json()["game_mode"] == "pve"

    # 2) Cross mode (pvp caller joining pve room -> 200, never 409)
    active_user["user"] = guest_cross
    resp_cross = client.post(f"/raid-rooms/{pve_pid}/join", json={"game_mode": "pvp"})
    assert resp_cross.status_code == 200, resp_cross.text
    assert resp_cross.json()["game_mode"] == "pve"

    # 3) Omitted game_mode
    active_user["user"] = guest_omitted
    resp_omitted = client.post(f"/raid-rooms/{pve_pid}/join", json={})
    assert resp_omitted.status_code == 200, resp_omitted.text
    assert resp_omitted.json()["game_mode"] == "pve"

    # 4) Legacy arbitrary game_mode value accepted and ignored
    active_user["user"] = guest_legacy
    resp_legacy = client.post(f"/raid-rooms/{pve_pid}/join", json={"game_mode": "regular"})
    assert resp_legacy.status_code == 200, resp_legacy.text
    assert resp_legacy.json()["game_mode"] == "pve"

    # Authoritative room row unchanged
    assert db.scalar(select(TarkovRaidRoom.game_mode).where(TarkovRaidRoom.public_id == pve_pid)) == "pve"
