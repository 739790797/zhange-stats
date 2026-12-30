"""跨进程回源只读写临时 SQLite 和合成任务，不连接真实上游或 Redis。"""

from __future__ import annotations

import multiprocessing
import os
import threading
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.models.tarkov import TarkovTasksRaw
from app.services import job_execution_lock as locks
from app.services.tarkov import sync, sync_lock, tasks, upstream


def _bundle(name: str) -> tasks.TasksUpstreamBundle:
    return tasks.TasksUpstreamBundle(
        source="fixture",
        payload={"tasks": {"one": {"id": "one", "name": name}}, "locale": {"one": name}},
        note="fixture",
    )


def _cli_writer(root: Path, url: str, ready, release, crash: bool) -> None:
    engine = create_engine(url)

    def download(**kwargs):
        ready.set()
        if not release.wait(15):
            raise TimeoutError("parent did not release writer")
        if crash:
            os._exit(27)
        return _bundle("cli")

    def run(_run_id):
        with Session(engine) as db:
            tasks.sync_from_upstream(db, game_mode="pvp")

    with (
        patch.object(locks, "runtime_root", return_value=root),
        patch.object(locks, "get_settings", return_value=SimpleNamespace(REDIS_URL="")),
        patch.object(tasks, "download_json_api_tasks", download),
        patch.object(sync, "_create_full_sync_run", return_value=1),
        patch.object(sync, "_run_full_sync", run),
        locks.job_execution_lock(sync.FULL_SYNC_JOB_KEY),
    ):
        sync.full_sync_job_wrapper()
    engine.dispose()


@contextmanager
def _blocked_cli(tmp_path: Path, url: str, *, crash: bool):
    ctx = multiprocessing.get_context("spawn")
    ready, release = ctx.Event(), ctx.Event()
    child = ctx.Process(target=_cli_writer, args=(tmp_path, url, ready, release, crash))
    child.start()
    try:
        assert ready.wait(15), f"writer exit={child.exitcode}"
        yield
    finally:
        release.set()
        child.join(15)
        if child.is_alive():
            child.terminate()
            child.join(5)
            pytest.fail("writer failed to exit")
        assert child.exitcode == (27 if crash else 0)


@pytest.fixture
def raw_store(tmp_path, monkeypatch):
    monkeypatch.setattr(locks, "runtime_root", lambda: tmp_path)
    monkeypatch.setattr(locks, "get_settings", lambda: SimpleNamespace(REDIS_URL=""))
    url = "sqlite:///" + (tmp_path / "raw.sqlite").as_posix()
    engine = create_engine(url)
    TarkovTasksRaw.__table__.create(engine)
    try:
        yield url, engine
    finally:
        engine.dispose()


@pytest.mark.parametrize(("existing", "mode"), [(False, "pvp"), (True, "pvp"), (False, "pve")])
def test_cli_excludes_web_writes_until_commit(tmp_path, raw_store, monkeypatch, existing, mode):
    url, engine = raw_store
    downloads = []
    monkeypatch.setattr(tasks, "download_json_api_tasks", lambda **kw: downloads.append(mode) or _bundle("web"))
    monkeypatch.setattr(sync_lock, "COLD_START_WAIT_SEC", 0.05)
    if existing:
        with Session(engine) as db:
            tasks.persist_tasks_bundle(db, _bundle("old"))
    with _blocked_cli(tmp_path, url, crash=False), Session(engine) as db:
        with pytest.raises(sync_lock.TarkovSyncBusy):
            tasks.sync_from_upstream(db, game_mode=mode)
        assert downloads == []
        if existing:
            tasks.ensure_tasks(db)
            assert upstream.load_raw(db, "tasks", lang="zh") == {"data": {"one": "old"}}
        else:
            with pytest.raises(sync_lock.TarkovSyncBusy):
                tasks.ensure_tasks(db)
        with pytest.raises(sync_lock.TarkovSyncBusy):
            sync.start_full_sync()
        monkeypatch.setattr(sync, "_sync_current_mode", lambda *a, **kw: pytest.fail("full write overlapped"))
        with pytest.raises(sync_lock.TarkovSyncBusy):
            sync.sync_all_from_upstream(db, game_mode=mode)
        monkeypatch.setattr(sync, "FULL_SYNC_LOCK_WAIT_SEC", 0.25)
        monkeypatch.setattr(sync, "_create_full_sync_run", lambda: pytest.fail("duplicate full sync"))
        sync.full_sync_job_wrapper()
    with Session(engine) as db:
        tasks.ensure_tasks(db)
        assert downloads == []
        assert upstream.load_raw(db, "tasks", lang="zh") == {"data": {"one": "cli"}}
        assert upstream.load_raw(db, "tasks")["data"]["tasks"]["one"]["name"] == "cli"
        assert upstream.load_raw(db, "tasks", mode_id=2) is None
        tasks.sync_from_upstream(db, game_mode=mode)
        assert downloads == [mode]
        assert upstream.load_raw(db, "tasks", lang="zh", mode_id=2 if mode == "pve" else 1) == {"data": {"one": "web"}}


def test_dead_cli_releases_writer_without_cleanup(tmp_path, raw_store, monkeypatch):
    url, engine = raw_store
    monkeypatch.setattr(tasks, "download_json_api_tasks", lambda **kw: _bundle("web"))
    with _blocked_cli(tmp_path, url, crash=True):
        with pytest.raises(sync_lock.TarkovSyncBusy):
            with sync_lock.exclusive():
                pass
    with Session(engine) as db:
        tasks.ensure_tasks(db)
        assert upstream.load_raw(db, "tasks", lang="zh") == {"data": {"one": "web"}}


def test_configured_redis_outage_never_starts_local_writer(monkeypatch):
    monkeypatch.setattr(locks, "get_settings", lambda: SimpleNamespace(REDIS_URL="redis://configured"))
    monkeypatch.setattr(locks, "get_redis", lambda: None)
    with pytest.raises(sync_lock.TarkovSyncUnavailable):
        sync.full_sync_job_wrapper()
    with pytest.raises(sync_lock.TarkovSyncBusy, match="不可用"):
        with sync_lock.exclusive():
            pytest.fail("must not write")
    monkeypatch.setattr(locks, "get_settings", lambda: SimpleNamespace(REDIS_URL=""))
    with sync_lock.exclusive():
        pass


def test_redis_lease_released_in_worker_and_nested_sync_reuses_it(monkeypatch, tmp_path):
    acquired = set()
    finished = threading.Event()
    errors = []

    class Lock:
        def __init__(self, name):
            self.name = name

        def acquire(self, *, blocking):
            assert not blocking
            if self.name in acquired:
                return False
            acquired.add(self.name)
            return True

        def owned(self):
            return self.name in acquired

        def release(self):
            acquired.remove(self.name)
            if not acquired:
                finished.set()

    def redis_lock(name, **kw):
        assert not kw["thread_local"]
        return Lock(name)

    def write(_run_id):
        try:
            with sync_lock.exclusive():
                assert acquired == {
                    "zhange:job-execution:tarkov_catalog_full",
                    "zhange:job-execution:tarkov_catalog_writer",
                }
        except Exception as exc:
            errors.append(exc)

    monkeypatch.setattr(locks, "runtime_root", lambda: tmp_path)
    monkeypatch.setattr(locks, "get_settings", lambda: SimpleNamespace(REDIS_URL="redis://configured"))
    monkeypatch.setattr(locks, "get_redis", lambda: SimpleNamespace(lock=redis_lock))
    monkeypatch.setattr(sync, "_create_full_sync_run", lambda: 7)
    monkeypatch.setattr(sync, "_run_full_sync", write)
    assert sync.start_full_sync() == 7
    assert finished.wait(5)
    assert not errors
    assert not acquired
