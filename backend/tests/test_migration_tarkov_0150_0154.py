"""SQLite round-trip and partial-DDL idempotency tests for migrations 20261230_0150..0154."""

from __future__ import annotations

import pytest
import sqlalchemy as sa
from alembic import command

from app.core.config import get_settings
from app.core.database import Base
from app.core.migrate import _alembic_config


def _col_names(engine: sa.Engine, table: str) -> set[str]:
    return {col["name"] for col in sa.inspect(engine).get_columns(table)}


def _idx_names(engine: sa.Engine, table: str) -> set[str]:
    return {idx["name"] for idx in sa.inspect(engine).get_indexes(table)}


@pytest.fixture
def db_at_0149(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'tarkov_0150_0154.sqlite'}"
    monkeypatch.setenv("DATABASE_URL", url)
    get_settings.cache_clear()
    engine = sa.create_engine(url)
    cfg = _alembic_config()
    try:
        Base.metadata.create_all(engine)
        command.stamp(cfg, "20261230_0154")
        # Downgrading through 0152 restores the pre-0152 tarkov_overlay_raws table automatically.
        command.downgrade(cfg, "20261229_0149")
        yield cfg, engine
    finally:
        engine.dispose()
        get_settings.cache_clear()


def test_0150_to_0154_upgrade_downgrade_and_idempotency(db_at_0149) -> None:
    cfg, engine = db_at_0149
    assert "source" not in _col_names(engine, "tarkov_map_places")
    assert "tarkov_online_player_samples" not in set(sa.inspect(engine).get_table_names())
    assert "tarkov_overlay_raws" in set(sa.inspect(engine).get_table_names())
    assert "prestige_level" not in _col_names(engine, "tarkov_user_profiles")
    assert "projectile_count" not in _col_names(engine, "tarkov_ammo")

    # Full forward upgrade 0149 -> 0154.
    command.upgrade(cfg, "20261230_0154")
    assert "source" in _col_names(engine, "tarkov_map_places")
    assert "tarkov_online_player_samples" in set(sa.inspect(engine).get_table_names())
    assert "ix_tarkov_online_player_samples_sampled_at" in _idx_names(engine, "tarkov_online_player_samples")
    assert "tarkov_overlay_raws" not in set(sa.inspect(engine).get_table_names())
    assert {"account_id", "prestige_level", "prestige_source", "prestige_observed_at"}.issubset(
        _col_names(engine, "tarkov_user_profiles")
    )
    assert "ix_tarkov_user_profiles_mode_account" in _idx_names(engine, "tarkov_user_profiles")
    assert "projectile_count" in _col_names(engine, "tarkov_ammo")

    # Simulate partial-DDL re-run: stamp back to 0149 and re-apply all 5 migrations idempotently.
    command.stamp(cfg, "20261229_0149")
    command.upgrade(cfg, "20261230_0154")

    # Step-by-step downgrade back to 0149 verifies every downgrade script cleanly.
    for target in ("20261230_0153", "20261230_0152", "20261230_0151", "20261230_0150", "20261229_0149"):
        command.downgrade(cfg, target)

    assert "source" not in _col_names(engine, "tarkov_map_places")
    assert "tarkov_online_player_samples" not in set(sa.inspect(engine).get_table_names())
    assert "tarkov_overlay_raws" in set(sa.inspect(engine).get_table_names())
    assert "prestige_level" not in _col_names(engine, "tarkov_user_profiles")
    assert "ix_tarkov_user_profiles_mode_account" not in _idx_names(engine, "tarkov_user_profiles")
    assert "projectile_count" not in _col_names(engine, "tarkov_ammo")

    # Re-upgrade cleanly to 0154.
    command.upgrade(cfg, "20261230_0154")
    assert "tarkov_overlay_raws" not in set(sa.inspect(engine).get_table_names())
    assert "projectile_count" in _col_names(engine, "tarkov_ammo")
