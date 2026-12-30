"""米游社签到日志账号身份迁移在旧表与重复运行下保持可恢复。"""

import pytest
import sqlalchemy as sa
from alembic import command

from app.core.config import get_settings
from app.core.migrate import _alembic_config


def _create_old_log_table(engine: sa.Engine) -> None:
    md = sa.MetaData()
    sa.Table(
        "mihoyo_checkin_logs",
        md,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("member_id", sa.Integer, nullable=False),
        sa.Column("bind_id", sa.Integer, nullable=False),
        sa.Column("game_code", sa.String(32), nullable=False),
        sa.Column("game_name", sa.String(64), nullable=False),
        sa.Column("role_uid", sa.String(64), nullable=False),
        sa.Column("role_name", sa.String(128)),
        sa.Column("channel_name", sa.String(64)),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("message", sa.Text),
        sa.Column("awards_text", sa.String(512)),
        sa.Column("awards_json", sa.Text),
        sa.Column("source", sa.String(16), nullable=False),
        sa.Column("checkin_date", sa.Date, nullable=False),
        sa.Column("checked_at", sa.DateTime, nullable=False),
        sa.UniqueConstraint("member_id", "checkin_date", "game_code", "role_uid", name="uq_mihoyo_checkin_day_role"),
    ).create(engine)


def test_mihoyo_identity_migration_is_idempotent_and_downgrade_safe(tmp_path, monkeypatch) -> None:
    url = f"sqlite:///{tmp_path / 'mihoyo.sqlite'}"
    monkeypatch.setenv("DATABASE_URL", url)
    get_settings.cache_clear()
    engine = sa.create_engine(url)
    try:
        _create_old_log_table(engine)
        cfg = _alembic_config()
        command.stamp(cfg, "20261225_0145")
        with engine.begin() as conn:
            conn.exec_driver_sql(
                "INSERT INTO mihoyo_checkin_logs "
                "(member_id, bind_id, game_code, game_name, role_uid, status, source, checkin_date, checked_at, awards_text) "
                "VALUES (1, 1, 'genshin', '原神', 'same', 'ok', 'action', '2026-12-25', CURRENT_TIMESTAMP, '旧奖励')"
            )
        command.upgrade(cfg, "20261225_0146")
        # 模拟 DDL 已生效，但 revision 未向前推进的中断。
        command.stamp(cfg, "20261225_0145")
        command.upgrade(cfg, "20261225_0146")
        with engine.connect() as conn:
            assert conn.exec_driver_sql("SELECT account_key, awards_text FROM mihoyo_checkin_logs").one() == (
                None,
                "旧奖励",
            )
        command.downgrade(cfg, "20261225_0145")
        command.upgrade(cfg, "20261225_0146")

        with engine.begin() as conn:
            conn.exec_driver_sql(
                "INSERT INTO mihoyo_checkin_logs "
                "(member_id, bind_id, game_code, game_name, role_uid, status, source, checkin_date, checked_at, account_key) "
                "VALUES (1, 1, 'genshin', '原神', 'same', 'already', 'status', '2026-12-25', CURRENT_TIMESTAMP, 'old')"
            )
            conn.exec_driver_sql(
                "INSERT INTO mihoyo_checkin_logs "
                "(member_id, bind_id, game_code, game_name, role_uid, status, source, checkin_date, checked_at, account_key) "
                "VALUES (1, 1, 'genshin', '原神', 'same', 'pending', 'status', '2026-12-25', CURRENT_TIMESTAMP, 'new')"
            )
        with pytest.raises(RuntimeError, match="拒绝降级"):
            command.downgrade(cfg, "20261225_0145")
    finally:
        engine.dispose()
        get_settings.cache_clear()
