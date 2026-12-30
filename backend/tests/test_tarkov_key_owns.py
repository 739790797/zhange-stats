"""账号级钥匙拥有：勾选、合并、按用户列出。"""

from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.database import Base
from app.core.timeutil import now_naive
from app.models.user import User, UserRole
from app.services.tarkov import key_owns as owns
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


def _allow(monkeypatch: pytest.MonkeyPatch, *item_ids: str) -> None:
    known = frozenset(item_ids)
    monkeypatch.setattr(owns, "_known_key_ids", lambda _db: known)


def test_add_remove_and_reject_blank(monkeypatch: pytest.MonkeyPatch) -> None:
    _allow(monkeypatch, "key-1")
    db = _session()
    user = _user(db, "a", "甲")
    ids, added = owns.add_own(db, user, "key-1")
    assert added is True
    assert ids == ["key-1"]
    again, added_again = owns.add_own(db, user, "key-1")
    assert added_again is False
    assert again == ["key-1"]
    left, removed = owns.remove_own(db, user, "key-1")
    assert removed is True
    assert left == []
    with pytest.raises(owns.TarkovKeyOwnsError):
        owns.add_own(db, user, "  ")


def test_merge_skips_dupes_and_junk(monkeypatch: pytest.MonkeyPatch) -> None:
    _allow(monkeypatch, "keep", "new")
    db = _session()
    user = _user(db, "a", "甲")
    owns.add_own(db, user, "keep")
    ids = owns.merge_owns(db, user, ["keep", "new", "", "new", None, "x" * 80])
    assert ids == ["keep", "new"]


def test_add_rejects_unknown_and_missing_catalog(monkeypatch: pytest.MonkeyPatch) -> None:
    db = _session()
    user = _user(db, "a", "甲")
    _allow(monkeypatch, "known")
    with pytest.raises(owns.TarkovKeyOwnsError, match="不在钥匙目录"):
        owns.add_own(db, user, "other")
    ids = owns.merge_owns(db, user, ["known", "other"])
    assert ids == ["known"]


def test_empty_catalog_is_unavailable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "app.services.tarkov.key_packs.known_key_ids",
        lambda _db: frozenset(),
    )
    with pytest.raises(owns.TarkovKeyOwnsError, match="钥匙目录暂时不可用") as caught:
        owns._known_key_ids(_session())
    assert caught.value.status_code == 503


def test_room_snapshot_lists_seated_owns(monkeypatch: pytest.MonkeyPatch) -> None:
    _allow(monkeypatch, "key-a", "key-b")
    monkeypatch.setattr(
        "app.services.tarkov.key_packs.map_key_ids",
        lambda _db, _slug: frozenset({"key-a", "key-b"}),
    )
    db = _session()
    host = _user(db, "host", "甲")
    guest = _user(db, "guest", "乙")
    outsider = _user(db, "out", "路人")
    now = now_naive()
    owns.add_own(db, host, "key-a", now=now)
    owns.add_own(db, guest, "key-a", now=now)
    owns.add_own(db, guest, "key-b", now=now)
    owns.add_own(db, outsider, "key-a", now=now)
    created, _joined, _vacated = rooms.create_room(db, host, now=now)
    pid = created["public_id"]
    rooms.set_room_map(db, pid, host, "customs", now=now)
    rooms.join_room(db, pid, guest, now=now)
    snap = rooms.get_room(db, pid, host)
    names = {(row["item_id"], row["display_name"]) for row in snap["key_owns"]}
    assert names == {("key-a", "甲"), ("key-a", "乙"), ("key-b", "乙")}
    assert rooms.occupant_public_ids(db, host.id) == [pid]
    assert rooms.occupant_public_ids(db, outsider.id) == []


def test_key_packs_multi_map_isolation_and_no_shared_notes() -> None:
    from app.services.tarkov.key_packs import attach_key_usage, group_key_packs

    map_customs = {
        "name": "海关",
        "normalizedName": "customs",
        "locks": [{"key": {"id": "shared-k", "name": "共用钥匙"}, "lockType": "door", "needsPower": True}],
        "accessKeys": [],
    }
    map_lab = {
        "name": "实验室",
        "normalizedName": "the-lab",
        "locks": [{"key": {"id": "shared-k", "name": "共用钥匙"}, "lockType": "container", "needsPower": False}],
        "accessKeys": [{"id": "shared-k", "name": "共用钥匙"}],
    }
    out_ab = group_key_packs([map_customs, map_lab], [])
    out_ba = group_key_packs([map_lab, map_customs], [])
    assert out_ab == out_ba

    by_slug = {row["slug"]: row["keys"][0] for row in out_ab["maps"]}
    assert by_slug["customs"]["needs_power"] is True
    assert by_slug["customs"]["access"] is False
    assert by_slug["customs"]["lock_types"] == ["door"]
    assert by_slug["the-lab"]["needs_power"] is False
    assert by_slug["the-lab"]["access"] is True
    assert by_slug["the-lab"]["lock_types"] == ["container"]

    attach_key_usage(out_ab, {"shared-k": [{"id": "t1", "name": "验收", "notes": ["海关门"]}]})
    by_slug["customs"]["used_in_tasks"][0]["notes"].append("仅海关污染")
    assert by_slug["the-lab"]["used_in_tasks"][0]["notes"] == ["海关门"]


def test_rapid_toggle_and_idempotent_remove_ordering(monkeypatch: pytest.MonkeyPatch) -> None:
    _allow(monkeypatch, "k1", "k2")
    db = _session()
    user = _user(db, "a", "甲")
    t1 = now_naive()
    ids, added = owns.add_own(db, user, "k1", now=t1)
    assert added is True and ids == ["k1"]
    ids, added = owns.add_own(db, user, "k2", now=t1)
    assert added is True and ids == ["k1", "k2"]
    ids, removed = owns.remove_own(db, user, "k1")
    assert removed is True and ids == ["k2"]
    ids, removed_again = owns.remove_own(db, user, "k1")
    assert removed_again is False and ids == ["k2"]
    ids, re_added = owns.add_own(db, user, "k1", now=t1)
    assert re_added is True and ids == ["k1", "k2"]
