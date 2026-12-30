"""联机大厅单人准备账号落盘：勾选、目标完成、钥匙声明。"""

from __future__ import annotations

import os
import tempfile
from unittest.mock import patch

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

from app.core.database import Base
from app.core.timeutil import now_naive
from app.models.tarkov import TarkovUserRaidPrep
from app.models.user import User, UserRole
from app.api.guides.schemas import TarkovUserRaidPrepStateIn
from app.services.tarkov import raid_prep_state as prep
from app.services.tarkov.game_mode import game_mode_scope


def _session() -> Session:
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False)()


def _user(db: Session) -> User:
    row = User(
        username="a",
        display_name="甲",
        password_hash="x",
        role=UserRole.user,
    )
    db.add(row)
    db.flush()
    return row


def test_empty_then_put_and_get() -> None:
    db = _session()
    user = _user(db)
    now = now_naive()
    with game_mode_scope("pvp"):
        empty = prep.get_state(db, user, "customs")
        assert empty["selected"] == []
        assert empty["key_brings"] == []
        saved = prep.put_state(
            db,
            user,
            "customs",
            selected=["t1", "t1", "t2"],
            objective_dones=[
                {"task_id": "t1", "objective_id": "o1"},
                {"task_id": "t1", "objective_id": "o1"},
            ],
            key_brings=["key-a"],
            now=now,
        )
        assert saved["selected"] == ["t1", "t2"]
        assert saved["objective_dones"] == [{"task_id": "t1", "objective_id": "o1"}]
        assert saved["key_brings"] == ["key-a"]
        again = prep.get_state(db, user, "customs")
        assert again["selected"] == ["t1", "t2"]


def test_modes_and_maps_are_isolated() -> None:
    db = _session()
    user = _user(db)
    prep.put_state(db, user, "customs", selected=["pvp-c"], game_mode="pvp")
    prep.put_state(db, user, "woods", selected=["pvp-w"], game_mode="pvp")
    prep.put_state(db, user, "customs", selected=["pve-c"], game_mode="pve")
    assert prep.get_state(db, user, "customs", game_mode="pvp")["selected"] == ["pvp-c"]
    assert prep.get_state(db, user, "woods", game_mode="pvp")["selected"] == ["pvp-w"]
    assert prep.get_state(db, user, "customs", game_mode="pve")["selected"] == ["pve-c"]


def test_invalid_map_rejected() -> None:
    db = _session()
    user = _user(db)
    with pytest.raises(prep.TarkovRaidPrepStateError):
        prep.get_state(db, user, "Nope!")


def test_unknown_but_wellformed_map_slug_rejected() -> None:
    """只归一化不校验的话，任何形似 slug 的串都能在库里落一行。"""
    db = _session()
    user = _user(db)
    for bad in ("fake-map", "not-a-real-map", "ab12cd34"):
        with pytest.raises(prep.TarkovRaidPrepStateError) as caught:
            prep.put_state(db, user, bad, selected=["t1"])
        assert caught.value.status_code == 400
        with pytest.raises(prep.TarkovRaidPrepStateError):
            prep.get_state(db, user, bad)
    assert db.query(TarkovUserRaidPrep).count() == 0


def test_known_room_map_slugs_accepted() -> None:
    """归一化后的短 id（含等价写法）照常收：the-lab -> lab、streets-of-tarkov -> streets。"""
    db = _session()
    user = _user(db)
    for raw, expected in (
        ("customs", "customs"),
        ("the-lab", "lab"),
        ("streets-of-tarkov", "streets"),
        ("factory-night", "night-factory"),
    ):
        saved = prep.put_state(db, user, raw, selected=["t1"])
        assert saved["map"] == expected


def test_state_in_clips_oversize_and_drops_invalid() -> None:
    body = TarkovUserRaidPrepStateIn.model_validate(
        {
            "selected": [f"t{i}" for i in range(50)],
            "objective_dones": [{"task_id": f"t{i}", "objective_id": f"o{i}"} for i in range(250)]
            + [
                {"task_id": "", "objective_id": "o"},
                {"task_id": "ok", "objective_id": ""},
            ],
            "key_brings": [f"k{i}" for i in range(100)],
        }
    )
    assert len(body.selected) == 40
    assert len(body.objective_dones) == 200
    assert len(body.key_brings) == 80
    assert body.objective_dones[0].task_id == "t0"


def _sqlite_wal_sessionmakers():
    fd, path = tempfile.mkstemp(suffix=".sqlite")
    os.close(fd)
    e1 = create_engine(f"sqlite:///{path}", connect_args={"check_same_thread": False, "timeout": 5})
    e2 = create_engine(f"sqlite:///{path}", connect_args={"check_same_thread": False, "timeout": 5})
    for eng in (e1, e2):

        @event.listens_for(eng, "connect")
        def _pragma(conn, _record):
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA foreign_keys=ON")

    Base.metadata.create_all(bind=e1)
    s1 = sessionmaker(bind=e1, autoflush=False)
    s2 = sessionmaker(bind=e2, autoflush=False)
    return path, e1, e2, s1, s2


def _cleanup_sqlite(path: str, *engines) -> None:
    for eng in engines:
        eng.dispose()
    for ext in ("", "-wal", "-shm"):
        if os.path.exists(path + ext):
            os.remove(path + ext)


def test_first_write_same_key_race_recovers_and_session_stays_usable() -> None:
    path, e1, e2, s1, s2 = _sqlite_wal_sessionmakers()
    try:
        setup_db = s1()
        user = _user(setup_db)
        setup_db.commit()
        user_id = user.id
        setup_db.close()

        db_a = s1()
        db_b = s2()
        ua = db_a.get(User, user_id)
        ub = db_b.get(User, user_id)
        assert ua is not None and ub is not None

        orig_begin_nested = db_a.begin_nested
        raced = {"done": False}

        def inject_concurrent_insert():
            if not raced["done"]:
                raced["done"] = True
                prep.put_state(db_b, ub, "customs", selected=["from-b"], key_brings=["kb"], game_mode="pvp")
                db_b.commit()
            return orig_begin_nested()

        with patch.object(db_a, "begin_nested", side_effect=inject_concurrent_insert):
            saved = prep.put_state(db_a, ua, "customs", selected=["from-a"], key_brings=["ka"], game_mode="pvp")
        db_a.commit()

        assert saved["selected"] == ["from-a"]
        assert saved["key_brings"] == ["ka"]
        # Session remains usable after savepoint conflict recovery.
        assert prep.get_state(db_a, ua, "customs", game_mode="pvp")["selected"] == ["from-a"]
        updated = prep.put_state(db_a, ua, "customs", selected=["after-race"], key_brings=["kc"], game_mode="pvp")
        db_a.commit()
        assert updated["selected"] == ["after-race"]
        assert db_a.query(TarkovUserRaidPrep).count() == 1

        db_a.close()
        db_b.close()
    finally:
        _cleanup_sqlite(path, e1, e2)


def test_first_write_different_keys_both_commit_cleanly() -> None:
    path, e1, e2, s1, s2 = _sqlite_wal_sessionmakers()
    try:
        setup_db = s1()
        user = _user(setup_db)
        setup_db.commit()
        user_id = user.id
        setup_db.close()

        db_a = s1()
        db_b = s2()
        ua = db_a.get(User, user_id)
        ub = db_b.get(User, user_id)
        assert ua is not None and ub is not None

        orig_begin_nested = db_a.begin_nested
        raced = {"done": False}

        def insert_other_map():
            if not raced["done"]:
                raced["done"] = True
                prep.put_state(db_b, ub, "woods", selected=["w1"], game_mode="pvp")
                db_b.commit()
            return orig_begin_nested()

        with patch.object(db_a, "begin_nested", side_effect=insert_other_map):
            prep.put_state(db_a, ua, "customs", selected=["c1"], game_mode="pvp")
        db_a.commit()

        assert prep.get_state(db_a, ua, "customs", game_mode="pvp")["selected"] == ["c1"]
        assert prep.get_state(db_a, ua, "woods", game_mode="pvp")["selected"] == ["w1"]
        assert db_a.query(TarkovUserRaidPrep).count() == 2

        db_a.close()
        db_b.close()
    finally:
        _cleanup_sqlite(path, e1, e2)


def test_unrelated_integrity_error_is_reraised_and_session_stays_usable() -> None:
    db = _session()
    user = _user(db)
    db.commit()

    orig_flush = db.flush
    calls = {"n": 0}

    def fail_first_flush(*args, **kwargs):
        if calls["n"] == 0:
            calls["n"] += 1
            raise IntegrityError("INSERT", {}, Exception("NOT NULL constraint failed"))
        return orig_flush(*args, **kwargs)

    with (
        patch.object(db, "flush", side_effect=fail_first_flush),
        pytest.raises(IntegrityError, match="NOT NULL constraint failed"),
    ):
        prep.put_state(db, user, "customs", selected=["t1"], game_mode="pvp")

    # Session remains usable after the rolled-back savepoint.
    saved = prep.put_state(db, user, "customs", selected=["recovered"], game_mode="pvp")
    db.commit()
    assert saved["selected"] == ["recovered"]
    assert prep.get_state(db, user, "customs", game_mode="pvp")["selected"] == ["recovered"]
