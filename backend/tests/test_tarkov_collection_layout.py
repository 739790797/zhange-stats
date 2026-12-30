"""账号级 3×4 收集摆放：按 PVP/PVE 分开，覆盖写入并对齐勾选。"""

from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.database import Base
from app.core.timeutil import now_naive
from app.models.tarkov import TarkovUserCollectionPlacement
from app.models.user import User, UserRole
from app.services.tarkov import upstream
from app.services.tarkov import collection_layout as layout
from app.services.tarkov import collection_owns as owns
from app.services.tarkov.ammo import SOURCE_JSON_API
from app.services.tarkov.game_mode import current_game_mode, game_mode_scope, reset_game_mode, use_game_mode


def _catalog(db: Session, mode: str, items: dict) -> None:
    task = {
        "id": "collector-1",
        "normalizedName": "collector",
        "objectives": [
            {"id": f"o-{ident}", "type": "giveItem", "item": {"id": ident}} for ident in items if ident != "unrelated"
        ],
    }
    with game_mode_scope(mode):
        upstream.persist_raw(db, "tasks", {"tasks": {task["id"]: task}}, source=SOURCE_JSON_API, note="fixture")
        upstream.persist_raw(db, "items", {"data": {"items": items}}, source=SOURCE_JSON_API, note="fixture")


def _session(*, with_catalog: bool = True) -> Session:
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    db = sessionmaker(bind=engine, autoflush=False)()
    if with_catalog:
        items = {key: {"width": 1, "height": 1} for key in ("a", "b", "gone", "unrelated", "pvp-only")}
        items["long"] = {"width": 3, "height": 2}
        _catalog(db, "pvp", items)
    return db


def _user(db: Session, username: str) -> User:
    row = User(
        username=username,
        display_name=username,
        password_hash="x",
        role=UserRole.user,
    )
    db.add(row)
    db.flush()
    return row


def test_replace_layout_keeps_coords_and_syncs_owns() -> None:
    db = _session()
    user = _user(db, "a")
    token = use_game_mode("pvp")
    try:
        layout.replace_layout(db, user, [{"item_id": "gone", "col": 0, "row": 0}], expected_revision=0)
        assert owns.list_item_ids(db, user.id) == ["gone"]
        rows = layout.replace_layout(
            db,
            user,
            [
                {"item_id": "a", "col": 1, "row": 2, "rotated": True},
                {"itemId": "b", "col": 0, "row": 0},
            ],
            expected_revision=1,
        )
        assert rows == {
            "placements": [
                {"item_id": "b", "col": 0, "row": 0, "rotated": False},
                {"item_id": "a", "col": 1, "row": 2, "rotated": True},
            ],
            "saved": True,
            "revision": 2,
        }
        assert owns.list_item_ids(db, user.id) == ["a", "b"]
        again = layout.replace_layout(
            db, user, [{"item_id": "b", "col": 2, "row": 1}], expected_revision=rows["revision"]
        )
        assert again == {
            "placements": [
                {"item_id": "b", "col": 2, "row": 1, "rotated": False},
            ],
            "saved": True,
            "revision": 3,
        }
        assert owns.list_item_ids(db, user.id) == ["b"]
    finally:
        reset_game_mode(token)


def test_pvp_and_pve_layouts_are_separate() -> None:
    db = _session()
    user = _user(db, "a")
    _catalog(db, "pve", {"pve-only": {"width": 1, "height": 1}})
    pvp = use_game_mode("pvp")
    try:
        layout.replace_layout(db, user, [{"item_id": "pvp-only", "col": 0, "row": 0}], expected_revision=0)
    finally:
        reset_game_mode(pvp)
    pve = use_game_mode("pve")
    try:
        layout.replace_layout(db, user, [{"item_id": "pve-only", "col": 1, "row": 1}], expected_revision=0)
        assert layout.list_placements(db, user.id) == [{"item_id": "pve-only", "col": 1, "row": 1, "rotated": False}]
    finally:
        reset_game_mode(pve)
    assert layout.list_placements(db, user.id, game_mode="pvp") == [
        {"item_id": "pvp-only", "col": 0, "row": 0, "rotated": False}
    ]


def test_empty_replace_is_saved() -> None:
    db = _session()
    user = _user(db, "a")
    token = use_game_mode("pvp")
    try:
        assert layout.get_layout(db, user.id) == {"placements": [], "saved": False, "revision": 0}
        emptied = layout.replace_layout(db, user, [], expected_revision=0)
        assert emptied == {"placements": [], "saved": True, "revision": 1}
        layout.replace_layout(db, user, [{"item_id": "a", "col": 0, "row": 0}], expected_revision=1)
        cleared = layout.replace_layout(db, user, [], expected_revision=2)
        assert cleared == {"placements": [], "saved": True, "revision": 3}
        assert owns.list_item_ids(db, user.id) == []
        assert layout.has_saved_layout(db, user.id) is True
    finally:
        reset_game_mode(token)


def test_existing_placements_count_as_saved_without_marker() -> None:
    db = _session()
    user = _user(db, "a")
    db.add(
        TarkovUserCollectionPlacement(
            user_id=user.id,
            game_mode="pvp",
            item_id="legacy",
            col=0,
            row=0,
            rotated=False,
            updated_at=now_naive(),
        )
    )
    db.flush()
    token = use_game_mode("pvp")
    try:
        assert layout.get_layout(db, user.id) == {
            "placements": [{"item_id": "legacy", "col": 0, "row": 0, "rotated": False}],
            "saved": True,
            "revision": 0,
        }
    finally:
        reset_game_mode(token)


A = {"item_id": "a", "col": 0, "row": 0}
LONG = {"item_id": "long", "col": 11, "row": 12}


@pytest.mark.parametrize(
    "placements",
    [
        None,
        {},
        [""],
        [{"item_id": "a", "col": 1}],
        [{**A, "col": 14}],
        [A, {"item_id": "bad", "col": -1, "row": 0}],
        [A, {**A, "col": 3, "row": 3}],
        [A, {**A, "item_id": "b"}],
        [{**A, "item_id": " a "}],
        [{**A, "item_id": "unrelated"}],
        [{**A, "item_id": "unknown"}],
        [{**A, "col": True}],
        [{**A, "row": 1.5}],
        [{**A, "rotated": "false"}],
        [LONG, {**A, "col": 13, "row": 13}],
        [{**LONG, "col": 12}],
        [{**LONG, "rotated": True}],
        [{**LONG, "col": 12, "row": 11, "rotated": True}, {**A, "col": 13, "row": 13}],
    ],
)
def test_reject_entire_invalid_layout_without_touching_accounts(placements):
    with _session() as db:
        user = _user(db, "a")
        before = layout.replace_layout(db, user, [{"item_id": "gone", "col": 0, "row": 0}], expected_revision=0)
        with pytest.raises(layout.TarkovCollectionLayoutError) as exc:
            layout.replace_layout(db, user, placements, expected_revision=1)
        assert exc.value.status_code == 422
        assert layout.get_layout(db, user.id) == before
        assert owns.list_item_ids(db, user.id) == ["gone"]


@pytest.mark.parametrize("col,row", [(0, 0), (0, 12), (11, 0), (11, 12)])
@pytest.mark.parametrize("rotated", [False, True])
def test_rectangles_fit_each_corner(col, row, rotated):
    with _session() as db:
        user = _user(db, "a")
        if rotated:
            col, row = row, col
        placed = {**LONG, "col": col, "row": row, "rotated": rotated}
        assert layout.replace_layout(db, user, [placed], expected_revision=0)["placements"] == [placed]


@pytest.mark.parametrize(
    "size", [None, {}, {"width": 0, "height": 2}, {"width": True, "height": 1}, {"width": 1, "height": 1.2}]
)
def test_missing_catalog_or_dimensions_cannot_be_treated_as_one_cell(size):
    with _session(with_catalog=False) as db:
        if size is not None:
            _catalog(db, "pvp", {"a": size})
        user = _user(db, "a")
        with pytest.raises(layout.TarkovCollectionLayoutError) as exc:
            layout.replace_layout(db, user, [A], expected_revision=0)
        assert exc.value.status_code == 503
        assert layout.get_layout(db, user.id) == {"saved": False, "placements": [], "revision": 0}
        assert owns.list_item_ids(db, user.id) == []


def test_explicit_game_mode_uses_its_own_catalog_and_restores_context():
    with _session() as db:
        _catalog(db, "pve", {"a": {"width": 2, "height": 1}})
        user = _user(db, "a")
        edge = [{**A, "col": 13}]
        with game_mode_scope("pvp"):
            with pytest.raises(layout.TarkovCollectionLayoutError):
                layout.replace_layout(db, user, edge, game_mode="pve", expected_revision=0)
            assert current_game_mode() == "pvp"
            assert layout.replace_layout(db, user, edge, expected_revision=0)["revision"] == 1
        assert layout.get_layout(db, user.id, game_mode="pve")["saved"] is False


def test_unknown_old_placement_cannot_be_silently_omitted_from_replacement():
    with _session() as db:
        user = _user(db, "a")
        db.add(TarkovUserCollectionPlacement(user_id=user.id, game_mode="pvp", item_id="legacy", col=0, row=0))
        owns.add_own(db, user, "legacy")
        db.commit()
        before = layout.get_layout(db, user.id)
        with pytest.raises(layout.TarkovCollectionLayoutError) as exc:
            layout.replace_layout(db, user, [A], expected_revision=0)
        assert exc.value.status_code == 409
        db.rollback()
        assert layout.get_layout(db, user.id) == before
        assert owns.list_item_ids(db, user.id) == ["legacy"]
