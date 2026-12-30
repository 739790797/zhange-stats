"""Raid identity preflight, upgrade/retry and safe downgrade on a private SQLite database."""

import pytest
import sqlalchemy as sa
from alembic import command
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.migrate import _alembic_config
from app.models.tarkov import TarkovUserRaidLog
from app.models.user import User, UserRole
from app.services.tarkov.raid_logs import upsert_raids


@pytest.fixture
def old_raids(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'raids.sqlite'}"
    monkeypatch.setenv("DATABASE_URL", url)
    get_settings.cache_clear()
    engine = sa.create_engine(url)
    cfg = _alembic_config()
    try:
        User.__table__.create(engine)
        command.stamp(cfg, "20260830_0076")
        command.upgrade(cfg, "20260830_0077")
        command.stamp(cfg, "20261225_0146")
        with Session(engine) as db:
            db.add(User(id=1, username="a", display_name="甲", password_hash="x", role=UserRole.user))
            db.add_all(
                [
                    TarkovUserRaidLog(id=1, user_id=1, folder="目录", raid_id="A" * 16, dedupe_key="目录|" + "A" * 16),
                    TarkovUserRaidLog(
                        id=2, user_id=1, folder="b", started_at="t", map_id="m", aborted=True, dedupe_key="b|t|m|1"
                    ),
                ]
            )
            db.commit()
        yield cfg, engine
    finally:
        engine.dispose()
        get_settings.cache_clear()


def test_raid_keys_upgrade_retry_and_downgrade(old_raids):
    cfg, engine = old_raids
    for _ in range(2):
        command.upgrade(cfg, "20261225_0147")
        command.downgrade(cfg, "20261225_0146")
        with engine.connect() as conn:
            assert conn.execute(
                sa.select(TarkovUserRaidLog.dedupe_key).order_by(TarkovUserRaidLog.id)
            ).scalars().all() == ["目录|" + "A" * 16, "b|t|m|1"]
    command.upgrade(cfg, "20261225_0147")
    command.stamp(cfg, "20261225_0146")
    command.upgrade(cfg, "20261225_0147")
    with Session(engine) as db:
        user = db.get(User, 1)
        rows = [
            {"folder": "目录", "raid_id": "A" * 16},
            {"folder": "b", "started_at": "t", "map_id": "m", "aborted": True},
        ]
        assert upsert_raids(db, user, rows)["unchanged"] == 2
        assert upsert_raids(db, user, [{"folder": "目录", "raid_id": "A" * 16 + "Z"}])["inserted"] == 1
        db.commit()
    with pytest.raises(RuntimeError, match="oversize id=3"):
        command.downgrade(cfg, "20261225_0146")


def test_conflicting_old_keys_block_before_table_changes(old_raids):
    cfg, engine = old_raids
    with engine.begin() as conn:
        conn.execute(
            sa.update(TarkovUserRaidLog.__table__)
            .where(TarkovUserRaidLog.id == 2)
            .values(folder="目录", raid_id="A" * 16)
        )
    with pytest.raises(RuntimeError, match="duplicate ids=1,2"):
        command.upgrade(cfg, "20261225_0147")
    columns = sa.inspect(engine).get_columns("tarkov_user_raid_logs")
    assert next(c["type"].length for c in columns if c["name"] == "raid_id") == 16
    with engine.connect() as conn:
        assert (
            conn.execute(sa.select(TarkovUserRaidLog.dedupe_key).where(TarkovUserRaidLog.id == 2)).scalar_one()
            == "b|t|m|1"
        )


def test_downgrade_rejects_ambiguous_legacy_delimiters(old_raids):
    cfg, engine = old_raids
    command.upgrade(cfg, "20261225_0147")
    with Session(engine) as db:
        user = db.get(User, 1)
        assert (
            upsert_raids(db, user, [{"folder": "x|B", "raid_id": "C"}, {"folder": "x", "raid_id": "B|C"}])["inserted"]
            == 2
        )
        db.commit()
    with pytest.raises(RuntimeError, match="duplicate ids=3,4"):
        command.downgrade(cfg, "20261225_0146")


def test_weak_identity_row_upgrades_to_v2w_and_downgrade_checks_collision(old_raids):
    cfg, engine = old_raids
    with Session(engine) as db:
        db.add(
            TarkovUserRaidLog(
                id=3,
                user_id=1,
                folder="w",
                raid_id="",
                started_at="",
                map_id="woods",
                ended_at="2026-12-01 10:00:00",
                aborted=False,
                dedupe_key="w||woods|0",
            )
        )
        db.commit()
    command.upgrade(cfg, "20261225_0147")
    with engine.connect() as conn:
        key = conn.execute(sa.select(TarkovUserRaidLog.dedupe_key).where(TarkovUserRaidLog.id == 3)).scalar_one()
    assert key.startswith("v2w:")
    with Session(engine) as db:
        user = db.get(User, 1)
        replay = upsert_raids(
            db,
            user,
            [{"folder": "w", "map_id": "woods", "ended_at": "2026-12-01 10:00:00", "aborted": False}],
        )
        assert replay["unchanged"] == 1
        second = upsert_raids(
            db,
            user,
            [{"folder": "w", "map_id": "woods", "ended_at": "2026-12-01 11:00:00", "aborted": False}],
        )
        assert second["inserted"] == 1
        db.commit()
    with pytest.raises(RuntimeError, match="duplicate ids=3,4"):
        command.downgrade(cfg, "20261225_0146")
