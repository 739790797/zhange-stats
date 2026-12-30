"""Exercise the collection marker upgrade only on private SQLite files."""

import pytest
import sqlalchemy as sa
from alembic import command
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.migrate import _alembic_config
from app.models.tarkov import TarkovUserCollectionLayout, TarkovUserCollectionPlacement
from app.models.user import User, UserRole
from app.services.tarkov import collection_layout as layout
from app.services.tarkov import collection_owns as owns

OLD = "20261225_0147"
NEW = "20261229_0148"


@pytest.fixture
def old_collections(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'layout.sqlite'}"
    monkeypatch.setenv("DATABASE_URL", url)
    get_settings.cache_clear()
    engine = sa.create_engine(url)
    cfg = _alembic_config()
    try:
        User.__table__.create(engine)
        command.stamp(cfg, "20260903_0093")
        command.upgrade(cfg, "20260905_0096")
        command.stamp(cfg, OLD)
        yield cfg, engine
    finally:
        engine.dispose()
        get_settings.cache_clear()


def test_empty_marker_upgrade_and_safe_reversal(old_collections):
    cfg, engine = old_collections
    for _ in range(2):
        command.upgrade(cfg, NEW)
        columns = sa.inspect(engine).get_columns("tarkov_user_collection_layouts")
        assert next(c for c in columns if c["name"] == "revision")["nullable"] is False
        command.downgrade(cfg, OLD)
        assert "revision" not in {c["name"] for c in sa.inspect(engine).get_columns("tarkov_user_collection_layouts")}


def test_historical_layouts_retry_without_replacing_progress(old_collections):
    cfg, engine = old_collections
    with Session(engine) as db:
        for ident in (1, 2):
            db.add(
                User(
                    id=ident, username=f"player{ident}", display_name="玩家", password_hash="unused", role=UserRole.user
                )
            )
        db.flush()
        db.execute(
            sa.text(
                "INSERT INTO tarkov_user_collection_layouts (user_id,game_mode,updated_at) VALUES (1,'pvp','2026-01-01 00:00:00')"
            )
        )
        db.add(TarkovUserCollectionPlacement(user_id=1, game_mode="pve", item_id="historical", col=1, row=2))
        owns.add_own(db, db.get(User, 2), "old", game_mode="pvp")
        db.commit()

    command.upgrade(cfg, NEW)
    with Session(engine) as db:
        assert layout.get_layout(db, 1, game_mode="pvp") == {"saved": True, "revision": 0, "placements": []}
        assert layout.get_layout(db, 1, game_mode="pve") == {
            "saved": True,
            "revision": 0,
            "placements": [{"item_id": "historical", "col": 1, "row": 2, "rotated": False}],
        }
        assert layout.get_layout(db, 2, game_mode="pvp") == {
            "saved": False,
            "revision": 0,
            "placements": [],
            "legacy_item_ids": ["old"],
        }
        assert owns.list_item_ids(db, 2, game_mode="pvp") == ["old"]
        assert db.scalar(sa.select(sa.func.count()).select_from(TarkovUserCollectionLayout)) == 1
        layout.replace_layout(db, db.get(User, 1), [], game_mode="pve", expected_revision=0)
        db.commit()

    command.stamp(cfg, OLD)
    command.upgrade(cfg, NEW)
    with pytest.raises(RuntimeError, match="Cannot discard active"):
        command.downgrade(cfg, OLD)
    with Session(engine) as db:
        assert layout.get_layout(db, 1, game_mode="pve") == {"saved": True, "revision": 1, "placements": []}
        assert owns.list_item_ids(db, 2, game_mode="pvp") == ["old"]
