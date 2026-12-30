"""任务包装器正常返回也不能把跳过、部分失败标成全部成功。"""

import json

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from app.core import database
from app.models.job_run import JobRun
from app.services import job_run_progress, job_runner
from app.services.tarkov import sync, sync_lock, tasks, upstream
from app.services.tarkov.game_mode import parse_game_mode


@pytest.mark.parametrize("failed", ["pvp", "pve", None])
def test_column_keeps_last_success_and_reports_both_modes(monkeypatch, failed):
    def fetch(db):
        mode = parse_game_mode()
        if mode == failed:
            raise tasks.TarkovTasksError("fixture unavailable")
        return {"task_count": 4 if mode == "pvp" else 9, "source": mode}

    monkeypatch.setattr(tasks, "_sync_current_mode", fetch)
    result = tasks.sync_from_upstream(None)
    assert result["task_count"] == (4 if failed == "pve" else 9)
    assert result["source"] == ("pvp" if failed == "pve" else "pve")
    assert result["modes"] == {mode: "error" if mode == failed else "ok" for mode in ("pvp", "pve")}
    if failed:
        assert "partial" in result["message"]
        assert f"{failed} 失败" in result["message"]
    else:
        assert result["message"] == "ok"


def test_column_all_failed_still_raises_with_both_modes(monkeypatch):
    def fail(db):
        raise tasks.TarkovTasksError("unavailable")

    monkeypatch.setattr(tasks, "_sync_current_mode", fail)
    with pytest.raises(tasks.TarkovTasksError, match="pvp: unavailable.*pve: unavailable"):
        tasks.sync_from_upstream(None)


@pytest.fixture
def jobs(monkeypatch):
    engine = create_engine("sqlite://")
    JobRun.__table__.create(engine)
    factory = sessionmaker(bind=engine, autoflush=False)
    for module in (database, job_runner, job_run_progress):
        monkeypatch.setattr(module, "SessionLocal", factory)
    try:
        yield factory
    finally:
        engine.dispose()


def _run():
    return job_runner.execute_sync_job(sync.FULL_SYNC_JOB_KEY, sync.full_sync_job_wrapper)


@pytest.mark.parametrize("cause", ["active", "generation", "slot", "timeout"])
def test_skipped_sync_finishes_original_job_without_starting_another(jobs, monkeypatch, cause):
    def unexpected_download(*args, **kwargs):
        pytest.fail("跳过后不应下载")

    monkeypatch.setattr(sync, "_sync_current_mode", unexpected_download)
    if cause == "active":
        monkeypatch.setattr(sync, "_snapshot_full_sync_state", lambda: (True, 0))
    elif cause == "generation":
        monkeypatch.setattr(sync, "_snapshot_full_sync_state", lambda: (False, -1))
    elif cause == "slot":

        def busy():
            raise sync_lock.TarkovSyncBusy()

        monkeypatch.setattr(sync_lock, "full_slot", busy)
    else:
        monkeypatch.setattr(sync, "FULL_SYNC_LOCK_WAIT_SEC", 0.0)
        sync_lock.claim()
    try:
        run_id, status = _run()
    finally:
        if cause == "timeout":
            sync_lock.unclaim()
    with jobs() as db:
        row = db.query(JobRun).one()
        assert row.id == run_id
        assert status == row.status == "warning"
        assert row.finished_at is not None
        assert row.stats["phase"] == "skip"
        assert row.stats["result"]["outcome"] == "skipped"
        assert row.stats["result"]["reason"] == cause
        assert row.stats["modes"] == {"pvp": "skipped", "pve": "skipped"}
        assert "跳过" in row.message == row.stats["result"]["summary"]


def test_lock_backend_failure_stays_error(jobs, monkeypatch):
    def unavailable():
        raise sync_lock.TarkovSyncUnavailable()

    monkeypatch.setattr(sync_lock, "full_slot", unavailable)
    with pytest.raises(sync_lock.TarkovSyncUnavailable):
        _run()
    with jobs() as db:
        row = db.query(JobRun).one()
        assert row.status == "error"
        assert row.finished_at is not None


def test_skip_write_failure_does_not_fall_back_to_success(jobs, monkeypatch):
    monkeypatch.setattr(sync, "_snapshot_full_sync_state", lambda: (True, 0))

    @event.listens_for(jobs, "before_flush")
    def fail_warning(session, flush_context, instances):
        if any(row.status == "warning" for row in session.dirty):
            raise RuntimeError("fixture write failure")

    with pytest.raises(RuntimeError, match="全量同步结果写入失败"):
        _run()
    with jobs() as db:
        row = db.query(JobRun).one()
        assert row.status == "error"
        assert row.finished_at is not None


def test_full_sync_both_dumps_fail_with_distinct_causes(jobs, monkeypatch):
    def unavailable(**kwargs):
        raise upstream.TarkovUpstreamError(f"{parse_game_mode()} unavailable")

    monkeypatch.setattr(upstream, "stored_dump_validators", lambda *args, **kwargs: {})
    monkeypatch.setattr(upstream, "download_site_json", unavailable)
    with pytest.raises(job_runner.SyncJobFailed, match="pvp unavailable.*pve unavailable"):
        _run()
    with jobs() as db:
        row = db.query(JobRun).one()
        assert row.status == "error"
        assert row.finished_at is not None
        assert row.stats["modes"] == {"pvp": "error", "pve": "error"}
        assert row.stats["result"]["outcome"] == "error"
        assert {item["mode"]: item["error"] for item in row.stats["domains"]} == {
            "pvp": "pvp unavailable",
            "pve": "pve unavailable",
        }


@pytest.mark.parametrize(
    ("pvp", "pve", "expected", "outcome"),
    [
        ("ok", "ok", "ok", "ok"),
        ("error", "ok", "warning", "partial"),
        ("ok", "partial", "warning", "partial"),
    ],
)
def test_full_sync_terminal_job_retains_each_mode(jobs, monkeypatch, pvp, pve, expected, outcome):
    def project(db, **kwargs):
        mode = parse_game_mode()
        state = pvp if mode == "pvp" else pve
        if state == "error":
            return [{"id": "dump", "mode": mode, "ok": False, "error": f"{mode} unavailable"}]
        return [
            {"id": "items", "mode": mode, "ok": True},
            {"id": "tasks", "mode": mode, "ok": state == "ok"},
        ]

    monkeypatch.setattr(sync, "_sync_current_mode", project)
    assert _run()[1] == expected
    with jobs() as db:
        row = db.query(JobRun).one()
        assert row.status == expected
        assert row.finished_at is not None
        assert row.stats["modes"] == {"pvp": pvp, "pve": pve}
        assert row.stats["result"]["outcome"] == outcome
        assert {item["mode"] for item in row.stats["domains"]} == {"pvp", "pve"}
        payload = json.loads(row.message)
        assert payload["domains"] == row.stats["domains"]
        assert payload["failed_count"] == (0 if expected == "ok" else 1)
