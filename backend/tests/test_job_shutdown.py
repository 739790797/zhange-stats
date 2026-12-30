"""Shutdown must bound actual interpreter exit, not just return from the lifespan hook."""

import subprocess
import sys
import threading
import time
from contextlib import nullcontext
from datetime import datetime, timedelta

from app.models.job_run import JobRun
from app.services import job_runner, job_shutdown, scheduler_runtime, upstream_repos
from app.services.job_runs_prune import mark_interrupted_job_runs
from tests.test_job_cli_logs import _job_db


def test_stalled_worker_cannot_hold_interpreter_exit():
    # The default pool still joins at interpreter exit after shutdown(wait=False).
    code = """
import threading, time
from app.services.job_shutdown import ScheduledExecutor
from apscheduler.schedulers.background import BackgroundScheduler
pool = ScheduledExecutor(workers=1)
s = BackgroundScheduler(executors={'default':pool})
started = threading.Event()
def stalled():
    started.set()
    threading.Event().wait(30)
s.add_job(stalled, 'date', id='stalled')
s.start()
assert started.wait(3)
s.shutdown(wait=False)
pool.drain(time.monotonic() + 0.05)
print('drained')
"""
    child = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=10, check=True)
    assert "drained" in child.stdout and "scheduled-stalled" in child.stderr


def test_stop_cancels_running_git_and_skips_queued_job(monkeypatch, tmp_path):
    engine, factory = _job_db(monkeypatch, tmp_path)
    monkeypatch.setattr(job_runner, "job_execution_lock", lambda _: nullcontext())
    started = threading.Event()
    killed = threading.Event()
    queued = threading.Event()

    class Pipe:
        def read1(self, size):
            started.set()
            killed.wait(4)
            return b""

        def close(self):
            pass

    class FakeGit:
        stdout = Pipe()

        def wait(self):
            return -9

        def poll(self):
            return -9 if killed.is_set() else None

    monkeypatch.setattr(upstream_repos.subprocess, "Popen", lambda *a, **kw: FakeGit())
    monkeypatch.setattr(upstream_repos, "_kill_git_process_tree", lambda proc: killed.set())
    scheduler = scheduler_runtime.ApplicationScheduler(workers=1)
    job_id = "endfield_repo_sync"
    scheduler.add_job(
        scheduler_runtime._scheduled_job_entrypoint(job_id, lambda: upstream_repos._default_run(["git", "fetch"])),
        "date",
        id=job_id,
    )
    scheduler.add_job(queued.set, "date", id="queued", run_date=datetime.now() + timedelta(milliseconds=1))
    scheduler.start()
    try:
        assert started.wait(3)
        scheduler.stop_before(time.monotonic() + 2)
        assert killed.is_set() and not queued.is_set()
        with factory() as db:
            row = db.query(JobRun).one()
            assert row.status == "error" and "中断" in row.message and row.finished_at
            assert mark_interrupted_job_runs(db) == 0
    finally:
        killed.set()
        if scheduler.running:
            scheduler.stop_before(time.monotonic() + 1)
        engine.dispose()


def test_shutdown_reserves_cleanup_even_for_a_stalled_job(monkeypatch):
    from app import main
    from app.services import job_process_supervisor
    from app.services.tarkov import goon_tracker, online_players, trader_restock, workbench_image_pw
    from app.core import database, redis_client

    scheduler = scheduler_runtime.ApplicationScheduler(workers=1)
    started = threading.Event()
    release = threading.Event()
    done = threading.Event()
    cleaned = set()

    def busy():
        started.set()
        release.wait(3)
        done.set()

    monkeypatch.setattr(main, "scheduler", scheduler)
    monkeypatch.setattr(job_process_supervisor, "stop_all_sync_job_processes", lambda **kwargs: cleaned.add("children"))
    monkeypatch.setattr(goon_tracker, "stop_poller", lambda **kwargs: cleaned.add("goon"))
    monkeypatch.setattr(online_players, "stop_poller", lambda **kwargs: cleaned.add("online_players"))
    monkeypatch.setattr(trader_restock, "stop_poller", lambda **kwargs: cleaned.add("trader_restock"))
    monkeypatch.setattr(workbench_image_pw, "shutdown_patchright", lambda: release.wait(3))
    monkeypatch.setattr(main, "close_http_client", lambda: cleaned.add("http"))
    monkeypatch.setattr(redis_client, "close_redis", lambda: cleaned.add("redis"))
    monkeypatch.setattr(database, "reset_engine", lambda: cleaned.add("db"))
    scheduler.add_job(busy, "date", id="stalled")
    scheduler.start()
    try:
        assert started.wait(3)
        start = time.monotonic()
        main._shutdown_background(timeout=0.4)
        assert time.monotonic() - start < 1.5
        assert not scheduler.running and not done.is_set()
        assert cleaned == {"children", "goon", "online_players", "trader_restock", "http", "redis", "db"}
        assert not job_shutdown.stop_requested()
    finally:
        release.set()
        scheduler.stop_before(time.monotonic() + 1)
