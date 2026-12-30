"""Exercise a versioned task ledger on disposable SQLite files only."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
import sqlalchemy as sa
from alembic import command
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import Base
from app.core.migrate import _alembic_config
from app.models.tarkov import TarkovUserTaskReset
from app.models.user import User, UserRole
from app.services.tarkov import task_dones as tasks

PREVIOUS = "20261229_0148"
VERSION = "20261229_0149"


@pytest.fixture
def task_db(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'ledger.sqlite'}"
    monkeypatch.setenv("DATABASE_URL", url)
    get_settings.cache_clear()
    engine = sa.create_engine(url)
    try:
        Base.metadata.create_all(engine)
        with Session(engine) as db:
            db.add(User(id=1, username="player", display_name="玩家", password_hash="unused", role=UserRole.user))
            db.commit()
        yield engine
    finally:
        engine.dispose()
        get_settings.cache_clear()


def test_upgrade_retry_and_guarded_recovery(task_db):
    cfg = _alembic_config()
    command.stamp(cfg, VERSION)
    command.downgrade(cfg, PREVIOUS)
    with task_db.begin() as conn:
        conn.execute(
            sa.text(
                "INSERT INTO tarkov_user_task_resets (user_id,game_mode,epoch,profile_id,reason,updated_at) "
                "VALUES (1,'pvp',3,'old','prestige','2026-01-01 00:00:00')"
            )
        )
    command.upgrade(cfg, VERSION)
    with Session(task_db) as db:
        row = db.get(TarkovUserTaskReset, (1, "pvp"))
        assert (row.epoch, row.profile_id, row.ledger_seq) == (3, "old", 0)
        row.ledger_seq = 7
        db.commit()
    command.stamp(cfg, PREVIOUS)
    command.upgrade(cfg, VERSION)
    with pytest.raises(RuntimeError, match="Cannot discard active"):
        command.downgrade(cfg, PREVIOUS)
    with Session(task_db) as db:
        assert db.get(TarkovUserTaskReset, (1, "pvp")).ledger_seq == 7


@pytest.mark.parametrize("existing", [False, True])
def test_only_one_device_can_claim_the_same_revision(task_db, existing):
    if existing:
        with Session(task_db) as db:
            tasks.record_profile(db, db.get(User, 1), "old", game_mode="pvp")
            db.commit()
    barrier = Barrier(2, timeout=10)

    def write(task):
        with Session(task_db, autoflush=False) as db:
            user = db.get(User, 1)
            version = tasks.ledger_snapshot(db, 1, game_mode="pvp").revision
            barrier.wait()
            try:
                tasks.claim_ledger_write(db, 1, 0, version, game_mode="pvp")
                tasks.write_progress(db, user, [task], None, replace=False, game_mode="pvp")
                confirmed = tasks.ledger_snapshot(db, 1, game_mode="pvp")
                db.commit()
                return confirmed
            except tasks.TarkovTaskDonesError as exc:
                db.rollback()
                assert exc.status_code == 409
                return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(write, ["q", "other"], timeout=20))
    assert results.count(None) == 1
    winner = next(item for item in results if item)
    with Session(task_db) as db:
        assert tasks.ledger_snapshot(db, 1, game_mode="pvp") == winner
        assert len(winner.done) == 1
        assert db.get(TarkovUserTaskReset, (1, "pvp")).ledger_seq == 1
