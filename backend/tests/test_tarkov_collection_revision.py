"""整份布局的版本条件覆盖摆放和拥有账。"""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.api.guides import tarkov as tarkov_api
from app.core import platform_deps
from app.core.database import Base, get_db
from app.core.security import create_user_access_token
from app.models.tarkov import TarkovUserCollectionLayout, TarkovUserCollectionPlacement
from app.models.user import User, UserRole
from app.services.tarkov import collection_layout as layout
from app.services.tarkov import collection_owns as owns

URL = "/api/guides/tarkov/collection-layout?game_mode=pvp"
A = {"item_id": "a", "row": 0, "col": 0, "rotated": False}
B = {"item_id": "b", "row": 0, "col": 1, "rotated": False}


@pytest.fixture
def engine(tmp_path, monkeypatch):
    monkeypatch.setattr(layout, "_collection_sizes", lambda db, mode: {"a": (1, 1), "b": (1, 1)})
    engine = create_engine(f"sqlite:///{tmp_path / 'collections.sqlite'}")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add(User(id=1, username="layout", display_name="layout", password_hash="unused", role=UserRole.user))
        db.commit()
    try:
        yield engine
    finally:
        engine.dispose()


@pytest.fixture
def client(engine, monkeypatch):
    def get_session():
        with Session(engine, autoflush=False) as db:
            yield db

    api = FastAPI()
    api.include_router(tarkov_api.router, prefix="/api/guides")
    api.dependency_overrides[get_db] = get_session
    monkeypatch.setattr(platform_deps, "is_feature_enabled", lambda *_: True)
    with Session(engine) as db:
        token = create_user_access_token(db.get(User, 1))
    return TestClient(api, headers={"Authorization": f"Bearer {token}"})


@pytest.mark.parametrize("stale", [[A], [], [{**A, "col": 3}], [A, B]], ids=["remove", "clear", "move", "lost-reply"])
def test_stale_layout_cannot_erase_placements_or_owns(client, engine, stale):
    assert client.put(URL, json={"placements": [A, B], "expected_revision": 0}).status_code == 200
    result = client.put(URL, json={"placements": stale, "expected_revision": 0})
    assert result.status_code == 409
    assert client.get(URL).json() == {"placements": [A, B], "saved": True, "revision": 1}
    with Session(engine) as db:
        assert owns.list_item_ids(db, 1, game_mode="pvp") == ["a", "b"]


def test_unversioned_client_can_read_but_cannot_replace_even_at_zero(client):
    assert client.put(URL, json={"placements": [A]}).status_code == 409
    assert client.get(URL).json() == {"placements": [], "saved": False, "revision": 0}


def test_current_client_can_move_then_clear(client):
    for index, placements in enumerate(([A], [{**A, "row": 1}], [])):
        result = client.put(URL, json={"placements": placements, "expected_revision": index})
        assert result.status_code == 200
        assert result.json()["placements"] == placements
        assert client.get(URL).json()["saved"] is True


@pytest.mark.parametrize("existing", [False, True], ids=["first-write", "existing-marker"])
def test_two_connections_admit_one_snapshot(engine, existing):
    if existing:
        with Session(engine) as db:
            layout.replace_layout(db, db.get(User, 1), [A], game_mode="pvp", expected_revision=0)
            db.commit()
    barrier = Barrier(2, timeout=10)

    def write_snapshot(items):
        with Session(engine, autoflush=False) as db:
            user = db.get(User, 1)
            base = layout.get_layout(db, 1, game_mode="pvp")
            barrier.wait()
            try:
                result = layout.replace_layout(db, user, items, game_mode="pvp", expected_revision=base["revision"])
            except layout.TarkovCollectionLayoutError as exc:
                db.rollback()
                assert exc.status_code == 409
                return None
            db.commit()
            return result

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(write_snapshot, ([A, B], []), timeout=20))
    assert results.count(None) == 1
    winner = next(result for result in results if result)
    with Session(engine) as db:
        assert layout.get_layout(db, 1, game_mode="pvp") == winner
        assert winner["revision"] == int(existing) + 1
        assert owns.list_item_ids(db, 1, game_mode="pvp") == [item["item_id"] for item in winner["placements"]]


@pytest.mark.parametrize("value", [-1, True, "0", 1.2, 2**31, 2**63])
def test_invalid_version_is_not_the_initial_version(client, value):
    assert client.put(URL, json={"placements": [A], "expected_revision": value}).status_code == 422
    assert client.get(URL).json() == {
        "placements": [],
        "saved": False,
        "revision": 0,
    }


def test_failed_ownership_write_rolls_back_revision_and_placements(engine, monkeypatch):
    def interrupted(*args, **kwargs):
        raise RuntimeError("interrupted")

    with Session(engine) as db:
        user = db.get(User, 1)
        saved = layout.replace_layout(db, user, [A], game_mode="pvp", expected_revision=0)
        db.commit()
        monkeypatch.setattr(owns, "replace_owns", interrupted)
        with pytest.raises(RuntimeError, match="interrupted"):
            layout.replace_layout(db, user, [B], game_mode="pvp", expected_revision=1)
        db.rollback()
    with Session(engine) as db:
        assert layout.get_layout(db, 1, game_mode="pvp") == saved
        assert owns.list_item_ids(db, 1, game_mode="pvp") == ["a"]


def test_first_save_cannot_silently_drop_unplaced_history(engine, client):
    with Session(engine) as db:
        owns.add_own(db, db.get(User, 1), "a", game_mode="pvp")
        db.commit()
    response = client.put(URL, json={"placements": [B], "expected_revision": 0})
    assert response.status_code == 409
    assert "历史勾选" in response.json()["detail"]
    assert client.get(URL).json() == {
        "placements": [],
        "saved": False,
        "legacy_item_ids": ["a"],
        "revision": 0,
    }
    with Session(engine) as db:
        assert owns.list_item_ids(db, 1, game_mode="pvp") == ["a"]
    assert client.put(URL, json={"placements": [A, B], "expected_revision": 0}).status_code == 200


def test_first_save_exposes_legacy_owns_and_requires_exact_confirmation(engine, client):
    with Session(engine) as db:
        owns.add_own(db, db.get(User, 1), "a", game_mode="pvp")
        owns.add_own(db, db.get(User, 1), "b", game_mode="pvp")
        db.commit()
    assert client.get(URL).json() == {
        "placements": [],
        "saved": False,
        "legacy_item_ids": ["a", "b"],
        "revision": 0,
    }
    missing = client.put(URL, json={"placements": [A], "expected_revision": 0})
    assert missing.status_code == 409
    assert client.get(URL).json()["legacy_item_ids"] == ["a", "b"]
    accepted = client.put(
        URL,
        json={
            "placements": [A],
            "expected_revision": 0,
            "confirmed_remove_item_ids": ["b"],
        },
    )
    assert accepted.status_code == 200
    assert accepted.json()["placements"] == [A]
    with Session(engine) as db:
        assert owns.list_item_ids(db, 1, game_mode="pvp") == ["a"]


@pytest.mark.parametrize("change", ["add", "remove"])
def test_first_save_rejects_confirmation_when_actual_removals_change(engine, client, change):
    with Session(engine) as db:
        owns.merge_owns(db, db.get(User, 1), ["a", "b"], game_mode="pvp")
        db.commit()
    baseline = client.get(URL).json()
    assert baseline["legacy_item_ids"] == ["a", "b"]
    endpoint = "/api/guides/tarkov/collection-owns"
    other = client.put(f"{endpoint}/c") if change == "add" else client.delete(f"{endpoint}/b")
    assert other.status_code == 200
    body = {"placements": [A], "expected_revision": 0, "confirmed_remove_item_ids": ["b"]}
    assert client.put(URL, json=body).status_code == 409
    after = client.get(URL).json()
    assert after == {**baseline, "legacy_item_ids": other.json()["item_ids"]}
    assert after["legacy_item_ids"] == (["a", "b", "c"] if change == "add" else ["a"])
    body["confirmed_remove_item_ids"] = after["legacy_item_ids"][1:]
    assert client.put(URL, json=body).status_code == 200
    assert client.get(URL).json() == {"placements": [A], "saved": True, "revision": 1}


@pytest.mark.parametrize("bad", [["b", ""], ["b", "b"], [" b "], ["b", "x" * 65]])
def test_invalid_confirmation_cannot_silently_shrink_to_exact_set(client, bad):
    assert client.put("/api/guides/tarkov/collection-owns/b").status_code == 200
    body = {"placements": [], "expected_revision": 0, "confirmed_remove_item_ids": bad}
    assert client.put(URL, json=body).status_code == 422
    assert client.get(URL).json()["legacy_item_ids"] == ["b"]


@pytest.mark.parametrize("code", [1020, 1213])
def test_mariadb_contention_rolls_back_claim(engine, client, monkeypatch, code):
    def interrupted(*args, **kwargs):
        raise OperationalError("locking read", {}, RuntimeError(code, "conflicting transaction"))

    monkeypatch.setattr(owns, "replace_owns", interrupted)
    result = client.put(URL, json={"placements": [A], "expected_revision": 0})
    assert result.status_code == 409
    assert client.get(URL).json() == {"placements": [], "saved": False, "revision": 0}


def test_first_save_rechecks_owns_after_obtaining_write_access(engine, client):
    # 读完初始状态后，另一个连接在布局首次写入前添加旧接口的勾选。
    def add_before_claim(conn, cursor, statement, parameters, context, executemany):
        nonlocal inserted
        if inserted or not statement.startswith("INSERT INTO tarkov_user_collection_layouts"):
            return
        inserted = True
        with Session(engine) as other:
            owns.add_own(other, other.get(User, 1), "just-added", game_mode="pvp")
            other.commit()

    inserted = False
    event.listen(engine, "before_cursor_execute", add_before_claim)
    try:
        result = client.put(URL, json={"placements": [], "expected_revision": 0})
    finally:
        event.remove(engine, "before_cursor_execute", add_before_claim)
    assert inserted
    assert result.status_code == 409
    with Session(engine) as db:
        assert owns.list_item_ids(db, 1, game_mode="pvp") == ["just-added"]
        assert layout.get_layout(db, 1, game_mode="pvp") == {
            "placements": [],
            "saved": False,
            "legacy_item_ids": ["just-added"],
            "revision": 0,
        }


@pytest.mark.parametrize("initial", ["first", "empty-marker", "unmarked", "saved"])
@pytest.mark.parametrize("operation", ["add", "merge"])
def test_legacy_addition_cannot_be_lost_by_layout_put(client, engine, initial, operation):
    if initial == "saved":
        assert client.put(URL, json={"placements": [A], "expected_revision": 0}).status_code == 200
    elif initial == "empty-marker":
        with Session(engine) as db:
            db.add(TarkovUserCollectionLayout(user_id=1, game_mode="pvp", revision=0))
            db.commit()
    elif initial == "unmarked":
        with Session(engine) as db:
            db.add(TarkovUserCollectionPlacement(user_id=1, game_mode="pvp", **A))
            owns.add_own(db, db.get(User, 1), "a", game_mode="pvp")
            db.commit()
    before = client.get(URL).json()
    endpoint = "/api/guides/tarkov/collection-owns"
    if operation == "add":
        result = client.put(f"{endpoint}/b?game_mode=pvp")
    else:
        result = client.put(f"{endpoint}?game_mode=pvp", json={"item_ids": ["b"]})
    assert result.status_code == 200
    assert "b" in result.json()["item_ids"]
    stale = client.put(URL, json={"placements": before["placements"], "expected_revision": before["revision"]})
    assert stale.status_code == 409
    assert "勾选" in stale.json()["detail"]
    if initial != "first":
        confirmed = {
            "placements": before["placements"],
            "expected_revision": before["revision"],
            "confirmed_remove_item_ids": ["b"],
        }
        assert client.put(URL, json=confirmed).status_code == 409
    after = client.get(URL).json()
    assert after["placements"] == before["placements"]
    assert after["saved"] == before["saved"]
    assert after["revision"] == before["revision"]
    if initial == "first":
        assert after["legacy_item_ids"] == ["b"]
    with Session(engine) as db:
        assert owns.list_item_ids(db, 1, game_mode="pvp") == result.json()["item_ids"]


@pytest.mark.parametrize("unmarked", [False, True])
def test_legacy_removal_cannot_be_undone_by_layout_put(client, engine, unmarked):
    if unmarked:
        with Session(engine) as db:
            db.add(TarkovUserCollectionPlacement(user_id=1, game_mode="pvp", **A))
            owns.add_own(db, db.get(User, 1), "a", game_mode="pvp")
            db.commit()
    else:
        assert client.put(URL, json={"placements": [A], "expected_revision": 0}).status_code == 200
    before = client.get(URL).json()
    result = client.delete("/api/guides/tarkov/collection-owns/a?game_mode=pvp")
    assert result.status_code == 200
    assert result.json()["item_ids"] == []
    stale = client.put(URL, json={"placements": [{**A, "col": 2}], "expected_revision": before["revision"]})
    assert stale.status_code == 409
    assert "勾选" in stale.json()["detail"]
    assert client.get(URL).json() == before
    with Session(engine) as db:
        assert owns.list_item_ids(db, 1, game_mode="pvp") == []
    # 与旧接口的取消一致时仍可主动移除摆放。
    saved = client.put(URL, json={"placements": [], "expected_revision": before["revision"]})
    assert saved.status_code == 200
    assert saved.json() == {"placements": [], "saved": True, "revision": before["revision"] + 1}
