"""战局导入事务用两个真实连接交错，不依赖线程调度或外部数据库。"""

import pytest
from pymysql.err import IntegrityError as DriverIntegrityError
from sqlalchemy import event, select
from sqlalchemy.exc import IntegrityError, InvalidRequestError
from sqlalchemy.orm import Session

from app.api.guides import tarkov_progress
from app.api.guides.schemas import TarkovRaidLogsIn
from app.core.database import _build_engine
from app.models.tarkov import TarkovUserRaidLog
from app.models.user import User
from app.services.tarkov import raid_logs


@pytest.fixture
def engine(tmp_path, monkeypatch):
    monkeypatch.setattr(tarkov_progress, "hit_owns_write", lambda *args, **kwargs: None)
    engine = _build_engine(f"sqlite:///{tmp_path / 'raids.sqlite'}")
    try:
        User.__table__.create(engine)
        TarkovUserRaidLog.__table__.create(engine)
        with Session(engine) as db:
            db.add_all(User(id=i, username=str(i), display_name=str(i), password_hash="x") for i in (1, 2))
            db.commit()
        yield engine
    finally:
        engine.dispose()


def _import(db, rows, user_id=1):
    return tarkov_progress.guides_tarkov_raid_logs_import(
        body=TarkovRaidLogsIn(raids=rows), db=db, user=db.get(User, user_id)
    ).model_dump()


def _saved(engine):
    with Session(engine) as reader:
        rows = reader.scalars(select(TarkovUserRaidLog)).all()
        saved = {(r.user_id, r.raid_id): r.map_label for r in rows}
        assert len(saved) == len(rows)
        return saved


def _interleave(first, *batches, other_id=1):
    # 第一个请求已读完现有行，尚未发出写 SQL。另一个连接先完成一整批，再放行本次 flush。
    pending = iter(batches)

    @event.listens_for(first, "before_flush")
    def race(session, context, instances):
        rows = next(pending, None)
        if rows:
            with Session(session.get_bind(), autoflush=False) as second:
                assert session.connection().connection is not second.connection().connection
                assert _import(second, rows, other_id)["total"] == len(rows)


def test_same_key_rechecks_unchanged_after_commit_by_other_connection(engine):
    rows = [{"raid_id": "SAME"}]
    with Session(engine, autoflush=False) as db:
        _interleave(db, rows)
        result = _import(db, rows)
        assert result == dict(
            inserted=0,
            updated=0,
            unchanged=1,
            skipped=0,
            total=0,
            pruned=0,
            retained=1,
            retention_limit=2000,
            location_cleared=0,
            map_id_cleared=0,
        )
        assert not db.in_transaction()
    assert _saved(engine) == {(1, "SAME"): ""}


def test_overlap_replays_unique_rows_and_rereads_concurrent_edits(engine):
    original = {"raid_id": "OLD", "map_label": "原值"}
    shared = {"raid_id": "SAME", "map_label": "甲"}
    with Session(engine, autoflush=False) as db:
        _import(db, [original])
        _interleave(db, [dict(original, map_label="乙"), dict(shared, map_label="乙"), {"raid_id": "B"}])
        result = _import(db, [{"raid_id": "A"}, shared, original, dict(shared, map_label="重复"), {}])
        assert result == dict(
            inserted=1,
            updated=2,
            unchanged=0,
            skipped=2,
            total=3,
            pruned=0,
            retained=4,
            retention_limit=2000,
            location_cleared=0,
            map_id_cleared=0,
        )
    assert _saved(engine) == {(1, "A"): "", (1, "B"): "", (1, "SAME"): "甲", (1, "OLD"): "原值"}


def test_two_users_can_import_the_same_summary(engine):
    with Session(engine, autoflush=False) as db:
        _interleave(db, [{"raid_id": "KEY", "map_label": "乙"}], other_id=2)
        assert _import(db, [{"raid_id": "KEY", "map_label": "甲"}])["inserted"] == 1
    assert _saved(engine) == {(1, "KEY"): "甲", (2, "KEY"): "乙"}


def test_replay_prunes_only_oldest_own_rows_after_other_batch_pruned(engine, monkeypatch):
    monkeypatch.setattr(raid_logs, "KEEP_MAX", 3)
    shared = {"raid_id": "SAME", "started_at": "4"}
    with Session(engine, autoflush=False) as db:
        _import(db, [{"raid_id": "X", "started_at": "0"}], 2)
        _import(db, [{"raid_id": "EARLY", "started_at": "1"}, {"raid_id": "OLD", "started_at": "2"}])
        _interleave(db, [{"raid_id": "B", "started_at": "3"}, shared])
        result = _import(db, [{"raid_id": "A", "started_at": "5"}, shared])
        assert result == dict(
            inserted=1,
            updated=0,
            unchanged=1,
            skipped=0,
            total=1,
            pruned=1,
            retained=3,
            retention_limit=3,
            location_cleared=0,
            map_id_cleared=0,
        )
    assert _saved(engine) == {(1, "B"): "", (1, "SAME"): "", (1, "A"): "", (2, "X"): ""}


def test_second_collision_aborts_the_whole_batch(engine):
    with Session(engine, autoflush=False) as db:
        _interleave(db, [{"raid_id": "B"}], [{"raid_id": "C"}])
        with pytest.raises(IntegrityError, match="UNIQUE constraint failed"):
            _import(db, [{"raid_id": key} for key in ("A", "B", "C")])
        assert not db.in_transaction()
    assert _saved(engine) == {(1, "B"): "", (1, "C"): ""}


def test_import_does_not_own_unrelated_pending_changes(engine):
    with Session(engine, autoflush=False) as db:
        user = db.get(User, 1)
        user.display_name = "待写入"
        with pytest.raises(InvalidRequestError, match="独立事务"):
            _import(db, [{"raid_id": "A"}])
        assert user.display_name == "待写入"
        db.rollback()
        assert user.display_name == "1"
    assert _saved(engine) == {}


def test_unrelated_unique_violation_is_never_replayed(engine):
    with Session(engine, autoflush=False) as db:

        @event.listens_for(db, "before_flush", once=True)
        def collide(session, context, instances):
            session.add(User(username="1", display_name="重复", password_hash="x"))

        with pytest.raises(IntegrityError, match="UNIQUE constraint failed: users.username"):
            _import(db, [{"raid_id": "A"}])
    assert _saved(engine) == {}


@pytest.mark.parametrize(
    ("code", "key", "replay"),
    [
        (1062, "uq_tarkov_user_raid_logs_user_dedupe", True),
        (1062, "tarkov_user_raid_logs.uq_tarkov_user_raid_logs_user_dedupe", True),
        (1062, "uq_tarkov_user_raid_logs_user_dedupe_other", False),
        (1062, "PRIMARY", False),
        (1062, "other.uq_tarkov_user_raid_logs_user_dedupe", False),
        (1452, "uq_tarkov_user_raid_logs_user_dedupe", False),
    ],
)
def test_driver_error_requires_duplicate_code_and_exact_key_at_commit(engine, code, key, replay):
    with Session(engine, autoflush=False) as db:

        @event.listens_for(db, "before_commit", once=True)
        def fail_commit(session):
            raise IntegrityError("INSERT", {}, DriverIntegrityError(code, f"Duplicate entry 'x' for key '{key}'"))

        if replay:
            assert _import(db, [{"raid_id": "A"}])["inserted"] == 1
        else:
            with pytest.raises(IntegrityError):
                _import(db, [{"raid_id": "A"}])
    assert _saved(engine) == ({(1, "A"): ""} if replay else {})
