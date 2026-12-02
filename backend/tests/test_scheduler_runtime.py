"""调度注册：每日 cron 补跑窗口；签到入口从注册表派生。"""

from __future__ import annotations

import pytest

from app.services import scheduler_runtime as sr
from app.services.checkin.orchestrator import checkin_job_wrapper
from app.services.checkin.registry import get_checkin_adapters


class _FakeScheduler:
    running = True

    def __init__(self) -> None:
        self.jobs: dict[str, tuple[str, dict]] = {}

    def add_job(self, func, trigger, **kwargs) -> None:
        self.jobs[kwargs["id"]] = (trigger, kwargs)

    def remove_job(self, job_id: str) -> None:
        self.jobs.pop(job_id, None)


def _register(monkeypatch, *, disabled: frozenset[str] = frozenset()) -> _FakeScheduler:
    monkeypatch.setattr(sr, "load_scheduler_config", lambda _db: {})
    monkeypatch.setattr(sr, "get_steam_api_key", lambda _db: "")
    monkeypatch.setattr(sr, "_job_feature_allowed", lambda _db, job_id: job_id not in disabled)
    scheduler = _FakeScheduler()
    assert sr.register_scheduler_jobs(scheduler, None) is True
    return scheduler


def test_daily_cron_jobs_catch_up_once_after_short_misfire(monkeypatch) -> None:
    scheduler = _register(monkeypatch)

    for job_id in sr.SYSTEM_CRON_HANDLERS.keys() - sr.HOURLY_REPO_JOBS.keys():
        trigger, kwargs = scheduler.jobs[job_id]
        assert trigger == "cron"
        assert kwargs["coalesce"] is True
        assert kwargs["misfire_grace_time"] == sr.SYSTEM_CRON_MISFIRE_GRACE_SECONDS


@pytest.mark.parametrize(
    ("job_id", "repo_id"),
    [("arknights_repo_sync", "arknights-game-data"), ("arknights_assets_repo_sync", "arknights-game-resource")],
)
def test_arknights_repo_job_probes_remote_on_an_hourly_interval(monkeypatch, job_id, repo_id) -> None:
    calls = []

    def resolve(job, handler):
        if job == job_id:
            calls.append(handler)
        return handler

    monkeypatch.setattr(sr, "_scheduled_job_entrypoint", resolve)
    scheduler = _register(monkeypatch)

    trigger, kwargs = scheduler.jobs[job_id]
    assert trigger == "interval"
    assert kwargs["minutes"] == 60
    assert kwargs["coalesce"] is True
    assert kwargs["max_instances"] == 1
    (handler,) = calls
    assert handler.func is sr.upstream_repo_sync_job
    assert handler.args == (repo_id,)
    assert handler.keywords == {"check_remote": True}
    assert sr.resolve_sync_job_handler(job_id, None).keywords == {}

    remaining = _register(monkeypatch, disabled=frozenset({job_id})).jobs
    assert job_id not in remaining
    assert (sr.HOURLY_REPO_JOBS.keys() - {job_id}).issubset(remaining)


def test_checkin_jobs_come_from_adapter_registry(monkeypatch) -> None:
    adapters = {a.job_key: a for a in get_checkin_adapters().values()}
    assert set(sr.CHECKIN_JOB_IDS) == set(adapters)

    for job_id, adapter in adapters.items():
        due = sr.CHECKIN_DUE_HANDLERS[job_id]
        assert due.func is checkin_job_wrapper
        assert due.args == (adapter,)
        assert due.keywords == {"due_only": True}
        manual = sr.CHECKIN_MANUAL_HANDLERS[job_id]
        assert manual.func is checkin_job_wrapper
        assert manual.args == (adapter,)

    scheduler = _register(monkeypatch)
    for job_id in adapters:
        trigger, kwargs = scheduler.jobs[job_id]
        assert trigger == "interval"
        assert kwargs["minutes"] == 1


def test_gacha_job_scans_every_minute_and_respects_the_feature_flag(monkeypatch) -> None:
    job_id = sr.GACHA_SYNC_JOB_ID
    scheduler = _register(monkeypatch)
    trigger, kwargs = scheduler.jobs[job_id]
    assert trigger == "interval"
    assert kwargs["minutes"] == 1
    assert kwargs["coalesce"] is True
    assert kwargs["max_instances"] == 1

    calls = []
    monkeypatch.setattr(sr, "gacha_sync_job_wrapper", lambda *, force: calls.append(force))
    sr.resolve_job_callable(job_id, None)()
    assert calls == [True]
    assert job_id not in _register(monkeypatch, disabled=frozenset({job_id})).jobs
