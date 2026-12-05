"""SQLite migration coverage for Arknights gacha imports and official archives."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import command
from alembic.migration import MigrationContext
from sqlalchemy.orm import Session

import app.models  # noqa: F401
from app.core.config import get_settings
from app.core.database import Base
from app.core.migrate import _alembic_config
from app.models.arknights_gacha import ArknightsGachaProfile, ArknightsGachaPull
from app.models.user import User

_PARENT = "20261130_0134"
_REVISION = "20261201_0135"
_SYNC_REVISION = "20261201_0136"
_SYNC_TABLES = {"arknights_gacha_official_pulls", "arknights_gacha_sync_states"}


def test_sqlite_gacha_migration_is_repeatable_and_reversible(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'arknights-gacha.sqlite'}"
    monkeypatch.setenv("DATABASE_URL", url)
    get_settings.cache_clear()
    engine = sa.create_engine(url)
    excluded = {"arknights_gacha_profiles", "arknights_gacha_pulls"} | _SYNC_TABLES
    previous_tables = [table for table in Base.metadata.sorted_tables if table.name not in excluded]
    cfg = _alembic_config()
    try:
        Base.metadata.create_all(engine, tables=previous_tables)
        command.stamp(cfg, _PARENT)
        command.upgrade(cfg, _REVISION)
        command.upgrade(cfg, _REVISION)

        inspector = sa.inspect(engine)
        assert {"arknights_gacha_profiles", "arknights_gacha_pulls"}.issubset(inspector.get_table_names())
        profile_columns = {column["name"]: column for column in inspector.get_columns("arknights_gacha_profiles")}
        assert set(profile_columns) >= {
            "user_id",
            "uid",
            "role_name",
            "channel_name",
        }
        assert profile_columns["created_at"]["default"] is None
        assert profile_columns["updated_at"]["default"] is None
        assert {column["name"] for column in inspector.get_columns("arknights_gacha_pulls")} >= {
            "profile_id",
            "gacha_ts",
            "position",
            "pool_name",
            "operator_name",
            "rarity",
            "is_new",
        }
        with engine.connect() as connection:
            assert MigrationContext.configure(connection).get_current_revision() == _REVISION

        command.downgrade(cfg, _PARENT)
        assert not excluded.intersection(sa.inspect(engine).get_table_names())
        assert "users" in sa.inspect(engine).get_table_names()
    finally:
        engine.dispose()
        get_settings.cache_clear()


def test_sqlite_sync_migration_preserves_existing_imports(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'arknights-gacha-sync.sqlite'}"
    monkeypatch.setenv("DATABASE_URL", url)
    get_settings.cache_clear()
    engine = sa.create_engine(url)
    cfg = _alembic_config()
    try:
        tables = [table for table in Base.metadata.sorted_tables if table.name not in _SYNC_TABLES]
        Base.metadata.create_all(engine, tables=tables)
        command.stamp(cfg, _REVISION)
        with Session(engine, autoflush=False) as db:
            user = User(username="player", display_name="Player", password_hash="stub")
            db.add(user)
            db.flush()
            profile = ArknightsGachaProfile(user_id=user.id, uid="101")
            db.add(profile)
            db.flush()
            db.add(
                ArknightsGachaPull(
                    profile_id=profile.id,
                    gacha_ts=1_700_000_000,
                    position=0,
                    pool_name="测试卡池",
                    operator_name="测试干员",
                    rarity=6,
                    is_new=True,
                )
            )
            db.commit()

        command.upgrade(cfg, _SYNC_REVISION)
        command.upgrade(cfg, _SYNC_REVISION)
        inspector = sa.inspect(engine)
        assert _SYNC_TABLES.issubset(inspector.get_table_names())
        assert inspector.get_unique_constraints("arknights_gacha_official_pulls")[0]["column_names"] == [
            "profile_id",
            "record_key",
        ]
        with engine.connect() as connection:
            assert MigrationContext.configure(connection).get_current_revision() == _SYNC_REVISION
            assert connection.scalar(sa.select(sa.func.count()).select_from(ArknightsGachaPull)) == 1

        command.downgrade(cfg, _REVISION)
        assert not _SYNC_TABLES.intersection(sa.inspect(engine).get_table_names())
        with engine.connect() as connection:
            assert connection.scalar(sa.select(sa.func.count()).select_from(ArknightsGachaPull)) == 1
    finally:
        engine.dispose()
        get_settings.cache_clear()
