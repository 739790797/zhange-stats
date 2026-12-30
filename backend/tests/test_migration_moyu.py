"""SQLite 旧存档保留正文和版本，非事务 DDL 中断后可以安全重跑。"""

import pytest
import sqlalchemy as sa
from alembic import command
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.migrate import _alembic_config
from app.models.user import User
from app.services.moyu.saves import delete_game_save, get_game_save, upsert_game_save


def test_moyu_reset_upgrade_preserves_legacy_saves(tmp_path, monkeypatch) -> None:
    url = f"sqlite:///{tmp_path / 'legacy.sqlite'}"
    monkeypatch.setenv("DATABASE_URL", url)
    get_settings.cache_clear()
    engine = sa.create_engine(url)
    try:
        User.__table__.create(engine)
        cfg = _alembic_config()
        command.stamp(cfg, "20261218_0143")
        command.upgrade(cfg, "20261221_0144")
        with engine.begin() as conn:
            conn.exec_driver_sql(
                "INSERT INTO moyu_game_saves (user_id, game_id, storage_json, indexeddb_json, save_bytes, "
                "revision, created_at, updated_at) VALUES (1, 'evolve', ?, ?, 83, 9, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
                ('{"k":"old"}', '{"db":{"s":[{"key":1,"value":"old"}]}}'),
            )
        command.upgrade(cfg, "20261225_0145")
        # 模拟 ADD COLUMN 已成功，但 revision 尚未写入。
        command.stamp(cfg, "20261221_0144")
        command.upgrade(cfg, "20261225_0145")
        with Session(engine) as db:
            legacy = get_game_save(db, 1, "evolve")
            assert (legacy["exists"], legacy["revision"], legacy["save_bytes"]) == (True, 9, 83)
            assert legacy["storage"] == {"k": "old"}
            assert legacy["indexeddb"] == {"db": {"s": [{"key": 1, "value": "old"}]}}
            delete_game_save(db, 1, "evolve", expected_revision=9)
        with pytest.raises(RuntimeError, match="拒绝降级"):
            command.downgrade(cfg, "20261221_0144")
        with Session(engine) as db:
            assert upsert_game_save(db, 1, "evolve", storage={}, expected_revision=10)["revision"] == 11
        command.downgrade(cfg, "20261221_0144")
        command.upgrade(cfg, "20261225_0145")
        with Session(engine) as db:
            assert get_game_save(db, 1, "evolve")["revision"] == 11
    finally:
        engine.dispose()
        get_settings.cache_clear()
