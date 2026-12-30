from __future__ import annotations

from pathlib import Path
import io
import json
import threading

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core import database
from app.models.arknights import ArknightsCatalogMeta, ArknightsOperator
from app.models.arknights_stronghold import StrongholdVersion
from app.models.job_run import JobRun
from app.services import upstream_repos as repos
from app.services import job_run_progress
from app.services.job_run_progress import create_queued_job_run, job_run_context
from app.services.skland.arknights_catalog import CHARACTER_TABLE_REL, VERSION_REL


@pytest.fixture
def repo_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(repos, "resolve_install_dir", lambda: tmp_path)
    root = tmp_path / "data" / "repos"
    root.mkdir(parents=True)
    return root


def _fake_git(*, fail_fetch: bool = False, fail_reset: bool = False):
    flags = {"fail_fetch": fail_fetch, "fail_reset": fail_reset, "commands": []}

    def run(args: list[str]) -> repos.GitResult:
        flags["commands"].append(list(args))
        if args[1] == "clone":
            target = Path(args[-1])
            target.mkdir(parents=True)
            (target / ".git").mkdir()
            (target / ".git" / "HEAD").write_text("commit-one", encoding="utf-8")
            (target / "payload.json").write_text("old", encoding="utf-8")
            return repos.GitResult(0, "", "")

        target = Path(args[2])
        operation = args[3]
        if operation == "config":
            assert args[4:] == ["--get", "remote.origin.url"]
            return repos.GitResult(0, repos.get_repo(target.name).url, "")
        if operation == "rev-parse":
            return repos.GitResult(0, (target / ".git" / "HEAD").read_text(encoding="utf-8"), "")
        if operation == "fetch":
            if flags["fail_fetch"]:
                return repos.GitResult(1, "", "network unavailable")
            return repos.GitResult(0, "", "")
        if operation == "reset":
            revision = args[5]
            if revision.startswith("origin/"):
                (target / "payload.json").write_text("partially changed", encoding="utf-8")
                if flags["fail_reset"]:
                    return repos.GitResult(1, "", "checkout failed")
                (target / ".git" / "HEAD").write_text("commit-two", encoding="utf-8")
                (target / "payload.json").write_text("new", encoding="utf-8")
                return repos.GitResult(0, "", "")
            (target / ".git" / "HEAD").write_text(revision, encoding="utf-8")
            (target / "payload.json").write_text("old", encoding="utf-8")
            return repos.GitResult(0, "", "")
        raise AssertionError(f"unexpected git command: {args}")

    return run, flags


def test_arknights_clone_checks_out_full_tree_and_updates_incrementally(
    repo_home: Path,
) -> None:
    run, flags = _fake_git()
    previous_checkout = repo_home / "arknights-game-resource"
    (previous_checkout / ".git").mkdir(parents=True)
    previous_payload = previous_checkout / "payload.json"
    previous_payload.write_text("old repository", encoding="utf-8")

    first = repos.sync_repo(repos.REPO_ARKNIGHTS, run=run)
    clone_args = next(args for args in flags["commands"] if args[1] == "clone")
    assert first["ok"] is True
    assert clone_args == [
        "git",
        "clone",
        "--depth",
        "1",
        "--branch",
        "master",
        "--single-branch",
        "--progress",
        "https://github.com/Kengxxiao/ArknightsGameData.git",
        str(repo_home / "arknights-game-data.clone"),
    ]
    assert all(not arg.startswith("--filter") for arg in clone_args)
    assert "--sparse" not in clone_args
    assert (repo_home / repos.REPO_ARKNIGHTS / "payload.json").is_file()

    second = repos.sync_repo(repos.REPO_ARKNIGHTS, run=run)
    fetch_args = [args for args in flags["commands"] if len(args) > 3 and args[3] == "fetch"][-1]
    assert second["ok"] is True
    assert fetch_args == [
        "git",
        "-C",
        str(repo_home / repos.REPO_ARKNIGHTS),
        "fetch",
        "--depth",
        "1",
        "--progress",
        "origin",
        "master",
    ]
    assert previous_payload.read_text(encoding="utf-8") == "old repository"
    assert all(str(previous_checkout) not in args for args in flags["commands"])


@pytest.mark.parametrize("repo_id", [repos.REPO_ARKNIGHTS, repos.REPO_ARKNIGHTS_ASSETS])
@pytest.mark.parametrize("remote_state", ["unchanged", "changed", "unavailable", "invalid_ref"])
def test_hourly_arknights_repo_sync_only_fetches_changed_remote_head(
    repo_home: Path, repo_id: str, remote_state: str
) -> None:
    spec = repos.get_repo(repo_id)
    checkout = repo_home / spec.repo_id
    (checkout / ".git").mkdir(parents=True)
    payload = checkout / "payload.json"
    payload.write_text("old", encoding="utf-8")
    old_head = local_head = "a" * 40
    new_head = "b" * 40
    operations = []

    def git(args: list[str]) -> repos.GitResult:
        nonlocal local_head
        if args[1] == "ls-remote":
            operations.append("ls-remote")
            ref = f"refs/heads/{spec.branch}"
            assert args[2:] == ["--exit-code", "--refs", spec.url, ref]
            if remote_state == "unavailable":
                return repos.GitResult(1, "", "network unavailable")
            if remote_state == "invalid_ref":
                return repos.GitResult(0, f"{new_head}\trefs/heads/another\n", "")
            commit = old_head if remote_state == "unchanged" else new_head
            return repos.GitResult(0, f"{commit}\t{ref}\n", "")
        assert args[1:3] == ["-C", str(checkout)]
        operation = args[3]
        if operation == "config":
            return repos.GitResult(0, spec.url, "")
        operations.append(operation)
        if operation == "rev-parse":
            return repos.GitResult(0, local_head, "")
        if operation == "fetch":
            return repos.GitResult(0, "", "")
        if operation == "reset":
            assert args[4:] == ["--hard", f"origin/{spec.branch}"]
            local_head = new_head
            payload.write_text("new", encoding="utf-8")
            return repos.GitResult(0, "", "")
        raise AssertionError(f"unexpected Git command: {args}")

    result = repos.sync_repo(spec.repo_id, run=git, check_remote=True)

    assert operations[:2] == ["rev-parse", "ls-remote"]
    if remote_state == "changed":
        assert operations[2:] == ["fetch", "reset", "rev-parse"]
        assert result["ok"] is result["updated"] is True
        assert result["commit"] == new_head
        assert payload.read_text(encoding="utf-8") == "new"
    else:
        assert all(operation == "rev-parse" for operation in operations[2:])
        assert result["ok"] is (remote_state == "unchanged")
        if result["ok"]:
            assert result["updated"] is False
        assert result["commit"] == old_head
        assert payload.read_text(encoding="utf-8") == "old"


def test_local_arknights_resources_remain_readable_during_remote_probe(repo_home: Path) -> None:
    checkout = repo_home / repos.REPO_ARKNIGHTS
    (checkout / ".git").mkdir(parents=True)
    (checkout / "payload.json").write_text("local resource", encoding="utf-8")
    commit = "a" * 40
    probing, release, read_done = threading.Event(), threading.Event(), threading.Event()
    sync_rows, resources = [], []

    def git(args: list[str]) -> repos.GitResult:
        if args[1] == "ls-remote":
            probing.set()
            assert release.wait(timeout=3)
            return repos.GitResult(0, f"{commit}\t{args[-1]}\n", "")
        if args[3] == "config":
            return repos.GitResult(0, repos.get_repo(repos.REPO_ARKNIGHTS).url, "")
        assert args[3] == "rev-parse"
        return repos.GitResult(0, commit, "")

    def sync() -> None:
        sync_rows.append(repos.sync_repo(repos.REPO_ARKNIGHTS, run=git, check_remote=True))

    def read() -> None:
        resources.append(repos.read_repo_text(repos.REPO_ARKNIGHTS, "payload.json"))
        read_done.set()

    sync_thread = threading.Thread(target=sync, daemon=True)
    reader = threading.Thread(target=read, daemon=True)
    sync_thread.start()
    try:
        assert probing.wait(timeout=2)
        reader.start()
        assert read_done.wait(timeout=1)
        assert resources == ["local resource"]
    finally:
        release.set()
        sync_thread.join(timeout=3)
        if reader.ident is not None:
            reader.join(timeout=3)
    assert sync_rows[0]["updated"] is False


def test_repo_read_snapshot_keeps_one_checkout_and_allows_fetch(repo_home: Path) -> None:
    run, _ = _fake_git()
    repo_id = repos.REPO_ARKNIGHTS
    assert repos.sync_repo(repo_id, run=run)["ok"]
    fetched, reset = threading.Event(), threading.Event()
    result = []

    def git(args: list[str]) -> repos.GitResult:
        if args[3] == "fetch":
            fetched.set()
        if args[3] == "reset":
            reset.set()
        return run(args)

    worker = threading.Thread(target=lambda: result.append(repos.sync_repo(repo_id, run=git)), daemon=True)
    try:
        with repos.repo_read_lock(repo_id):
            assert repos.read_repo_text(repo_id, "payload.json") == "old"
            worker.start()
            assert fetched.wait(timeout=2)
            assert not reset.is_set()
            assert repos.read_repo_text(repo_id, "payload.json") == "old"
    finally:
        if worker.ident is not None:
            worker.join(timeout=3)

    assert result[0]["ok"] and reset.is_set()
    assert repos.read_repo_text(repo_id, "payload.json") == "new"


def test_git_command_runner_defaults_to_thirty_minutes_and_accepts_override(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[list[str]] = []
    timeouts: list[float] = []

    class FakeTimer:
        def __init__(self, interval, _function, *, args=(), kwargs=None):
            timeouts.append(interval)

        def start(self) -> None:
            pass

        def cancel(self) -> None:
            pass

    class FakeProcess:
        def __init__(self) -> None:
            self.stdout = io.BytesIO(b"")
            self.returncode = 0

        def poll(self) -> int:
            return self.returncode

        def wait(self) -> int:
            return self.returncode

        def kill(self) -> None:
            self.returncode = -9

    def fake_popen(args, **kwargs):
        calls.append(args)
        return FakeProcess()

    monkeypatch.setattr(repos.subprocess, "Popen", fake_popen)
    monkeypatch.setattr(repos.threading, "Timer", FakeTimer)

    default = repos._default_run(["git", "clone"])
    custom = repos._default_run(["git", "fetch"], timeout_seconds=95)

    assert default.returncode == custom.returncode == 0
    assert calls == [["git", "clone"], ["git", "fetch"]]
    assert timeouts == [30 * 60, 95]


def test_git_command_runner_kills_process_after_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    process_holder = []

    class BlockingStdout:
        def __init__(self, exited: threading.Event) -> None:
            self.exited = exited

        def read1(self, _size: int) -> bytes:
            self.exited.wait(timeout=1)
            return b""

        def close(self) -> None:
            pass

    class FakeProcess:
        def __init__(self) -> None:
            self.exited = threading.Event()
            self.stdout = BlockingStdout(self.exited)
            self.killed = False

        def poll(self):
            return -9 if self.exited.is_set() else None

        def kill(self) -> None:
            self.killed = True
            self.exited.set()

        def wait(self) -> int:
            self.exited.wait(timeout=1)
            return -9 if self.killed else 0

    def fake_popen(_args, **_kwargs):
        process = FakeProcess()
        process_holder.append(process)
        return process

    monkeypatch.setattr(repos.subprocess, "Popen", fake_popen)
    monkeypatch.setattr(repos, "_kill_git_process_tree", lambda proc: proc.kill())

    with pytest.raises(repos.RepoTimeoutError, match="fake sync timeout"):
        repos._default_run(
            ["git", "clone"],
            timeout_seconds=0.01,
            timeout_message="fake sync timeout",
        )

    assert process_holder[0].killed is True


def test_git_progress_logs_milestones_and_diagnostics_not_each_path(caplog) -> None:
    caplog.set_level("INFO", logger=repos.logger.name)
    progress: dict[str, int] = {}
    repos._log_git_line("Updating files: 11% (3/27)", progress)
    repos._log_git_line("Updating files: 15% (4/27)", progress)
    repos._log_git_line("Updating files: 20% (6/27)", progress)
    repos._log_git_line("  'portrait/char_fixture_ambience.png'", progress)
    repos._log_git_line("warning: paths collided on a case-insensitive filesystem", progress)

    infos = [record.message for record in caplog.records if record.levelname == "INFO"]
    warnings = [record.message for record in caplog.records if record.levelname == "WARNING"]
    assert len(infos) == 2
    assert all("portrait/" not in message for message in infos)
    assert warnings == ["git: warning: paths collided on a case-insensitive filesystem"]


def test_readonly_remove_retries_transient_permission_errors(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    target = tmp_path / "pack.idx"
    target.write_bytes(b"pack index")
    calls = 0

    def flaky_unlink(path: str) -> None:
        nonlocal calls
        calls += 1
        if calls < 3:
            raise PermissionError(5, "sharing violation", path)
        repos.os.unlink(path)

    monkeypatch.setattr(repos.time, "sleep", lambda _delay: None)
    initial_error = PermissionError(5, "access denied", str(target))
    repos._retry_remove_readonly(
        flaky_unlink,
        str(target),
        (PermissionError, initial_error, None),
    )

    assert calls == 3
    assert not target.exists()


def test_clone_removes_stale_readonly_pack_before_fresh_clone(repo_home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    staging = repo_home / f"{repos.REPO_ARKNIGHTS}.clone"
    pack_dir = staging / ".git" / "objects" / "pack"
    pack_dir.mkdir(parents=True)
    readonly_files = [pack_dir / "pack-test.idx", pack_dir / "pack-test.pack"]
    for path in readonly_files:
        path.write_bytes(b"stale")
        path.chmod(0o444)

    real_rmtree = repos.shutil.rmtree
    retried: list[Path] = []

    def windows_rmtree(path, *, onerror=None, ignore_errors=False):
        if onerror is not None:
            for readonly in readonly_files:
                if readonly.exists():
                    error = PermissionError(5, "Access is denied", str(readonly))
                    onerror(
                        repos.os.unlink,
                        str(readonly),
                        (PermissionError, error, None),
                    )
                    retried.append(readonly)
        return real_rmtree(path, ignore_errors=ignore_errors)

    monkeypatch.setattr(repos.shutil, "rmtree", windows_rmtree)
    run, _flags = _fake_git()

    result = repos.sync_repo(repos.REPO_ARKNIGHTS, run=run)

    assert result["ok"] is True
    assert result["commit"] == "commit-one"
    assert len(retried) == 2
    assert not staging.exists()
    assert (repo_home / repos.REPO_ARKNIGHTS / "payload.json").read_text(encoding="utf-8") == "old"


def test_clone_cleanup_failure_preserves_git_error(
    repo_home: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    staging = repo_home / f"{repos.REPO_ARKNIGHTS}.clone"
    pack_index = staging / ".git" / "objects" / "pack" / "pack-test.idx"

    def failed_clone(args: list[str]) -> repos.GitResult:
        if args[1] == "clone":
            pack_index.parent.mkdir(parents=True)
            pack_index.write_bytes(b"stale")
            return repos.GitResult(1, "", "clone failed")
        raise AssertionError(f"unexpected git command: {args}")

    def denied_chmod(path, mode):
        raise PermissionError(5, "Access is denied", str(path))

    def windows_rmtree(path, *, onerror=None, ignore_errors=False):
        assert onerror is not None
        error = PermissionError(5, "Access is denied", str(pack_index))
        onerror(repos.os.unlink, str(pack_index), (PermissionError, error, None))

    monkeypatch.setattr(repos.shutil, "rmtree", windows_rmtree)
    monkeypatch.setattr(repos.os, "chmod", denied_chmod)
    monkeypatch.setattr(repos.time, "sleep", lambda _delay: None)

    result = repos.sync_repo(repos.REPO_ARKNIGHTS, run=failed_clone)

    assert result["ok"] is False
    assert result["error"] == "clone failed"
    assert staging.exists()
    assert any(
        "failed to remove upstream repo staging directory" in record.message
        and "Access is denied" in record.message
        and record.exc_info is None
        for record in caplog.records
    )


def test_shallow_clone_and_update_failure_keep_old_checkout(repo_home: Path) -> None:
    run, flags = _fake_git()
    cloned = repos.sync_repo(repos.REPO_ENDFIELD, run=run)
    checkout = repo_home / repos.REPO_ENDFIELD
    assert cloned["ok"] is True
    assert cloned["commit"] == "commit-one"
    assert (checkout / "payload.json").read_text(encoding="utf-8") == "old"

    flags["fail_reset"] = True
    failed = repos.sync_repo(repos.REPO_ENDFIELD, run=run)
    assert failed["ok"] is False
    assert failed["commit"] == "commit-one"
    assert (checkout / "payload.json").read_text(encoding="utf-8") == "old"

    flags["fail_reset"] = False
    updated = repos.sync_repo(repos.REPO_ENDFIELD, run=run)
    assert updated["ok"] is True
    assert updated["commit"] == "commit-two"
    assert (checkout / "payload.json").read_text(encoding="utf-8") == "new"


def test_fetch_failure_keeps_existing_checkout(repo_home: Path) -> None:
    run, flags = _fake_git()
    repos.sync_repo(repos.REPO_ENDFIELD, run=run)
    flags["fail_fetch"] = True
    result = repos.sync_repo(repos.REPO_ENDFIELD, run=run)
    checkout = repo_home / repos.REPO_ENDFIELD
    assert result["ok"] is False
    assert result["commit"] == "commit-one"
    assert (checkout / "payload.json").read_text(encoding="utf-8") == "old"


def test_timed_out_image_checkout_restores_last_good_worktree(repo_home: Path) -> None:
    run, flags = _fake_git()
    repo_id = repos.REPO_ARKNIGHTS_ASSETS
    assert repos.sync_repo(repo_id, run=run)["ok"] is True
    assert flags["commands"][0][0:8] == [
        "git",
        "clone",
        "--depth",
        "1",
        "--branch",
        "main",
        "--single-branch",
        "--progress",
    ]
    assert flags["commands"][0][-2] == "https://github.com/yuanyan3060/ArknightsGameResource.git"
    checkout = repo_home / repo_id
    index_lock = checkout / ".git" / "index.lock"
    added_file = checkout / "new.png"
    index_has_added_file = False

    def timed_out(args: list[str]) -> repos.GitResult:
        nonlocal index_has_added_file
        if args[3:] == ["reset", "--hard", "origin/main"]:
            index_lock.touch()
            (checkout / "payload.json").write_text("partially changed", encoding="utf-8")
            added_file.touch()
            raise repos.RepoTimeoutError("checkout timed out")
        if args[3:] == ["read-tree", "--reset", "origin/main"]:
            assert not index_lock.exists()
            index_has_added_file = True
            return repos.GitResult(0, "", "")
        if args[3] == "reset":
            if index_has_added_file:
                added_file.unlink()
        return run(args)

    result = repos.sync_repo(repo_id, run=timed_out)

    assert result["ok"] is False
    assert result["error"] == "checkout timed out"
    assert result["commit"] == "commit-one"
    assert (checkout / "payload.json").read_text(encoding="utf-8") == "old"
    assert not added_file.exists()


@pytest.mark.parametrize("repo_id", [repos.REPO_ARKNIGHTS, repos.REPO_ARKNIGHTS_ASSETS])
def test_hourly_sync_does_not_reuse_a_checkout_with_another_origin(repo_home: Path, repo_id: str) -> None:
    run, _ = _fake_git()
    assert repos.sync_repo(repo_id, run=run)["ok"] is True

    def invalid_origin(args: list[str]) -> repos.GitResult:
        assert args[3] in {"config", "rev-parse"}
        if args[3] == "config":
            return repos.GitResult(0, "https://example.com/wrong-origin.git", "")
        return run(args)

    result = repos.sync_repo(repo_id, run=invalid_origin, check_remote=True)

    assert result["ok"] is False
    assert "origin" in result["error"]
    assert (repo_home / repo_id / "payload.json").read_text(encoding="utf-8") == "old"


def test_checkout_file_lock_is_independent_for_each_arknights_repo(repo_home: Path, monkeypatch) -> None:
    monkeypatch.setattr(repos, "_CHECKOUT_LOCK_WAIT_SECONDS", 0)
    with repos.local_file_lock(repo_home / f".{repos.REPO_ARKNIGHTS_ASSETS}.lock"):
        with repos.repo_read_lock(repos.REPO_ARKNIGHTS):
            with (
                pytest.raises(repos.RepoError, match="本地仓库正在检出"),
                repos.repo_read_lock(repos.REPO_ARKNIGHTS_ASSETS),
            ):
                pytest.fail("accessed the image tree during checkout")
    with repos.repo_read_lock(repos.REPO_ARKNIGHTS_ASSETS):
        pass


@pytest.fixture
def repo_job_db(monkeypatch: pytest.MonkeyPatch):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    JobRun.__table__.create(engine)
    ArknightsOperator.__table__.create(engine)
    ArknightsCatalogMeta.__table__.create(engine)
    StrongholdVersion.__table__.create(engine)
    session_factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)
    monkeypatch.setattr(database, "SessionLocal", session_factory)
    monkeypatch.setattr(job_run_progress, "SessionLocal", session_factory)
    monkeypatch.setattr(repos, "_configured_repo_sync_timeout_minutes", lambda _repo_id: 95)
    try:
        yield session_factory
    finally:
        engine.dispose()


def _write_catalog(checkout: Path, name: str) -> None:
    table = checkout / CHARACTER_TABLE_REL
    table.parent.mkdir(parents=True, exist_ok=True)
    table.write_text(
        json.dumps({"char_fixture": {"name": name, "profession": "CASTER", "rarity": 5}}), encoding="utf-8"
    )
    (checkout / VERSION_REL).write_text("VersionControl:fixture-version\n", encoding="utf-8")


def test_image_job_updates_its_own_run_and_leaves_business_projections_intact(repo_home, repo_job_db) -> None:
    run, _ = _fake_git()
    assert repos.sync_repo(repos.REPO_ARKNIGHTS, run=run)["ok"] is True
    _write_catalog(repo_home / repos.REPO_ARKNIGHTS, "New data would replace the catalog")
    history = {"game": [{"hash": "fixture"}], "changelog": [{"change": "fixture"}]}
    with repo_job_db() as db:
        db.add(ArknightsCatalogMeta(id=1, operator_count=123, source_version="stored-data"))
        db.add(StrongholdVersion(season_id="act3autochess", version_id="V3", label="Fixture", catalog_history=history))
        db.commit()

    repos.upstream_repo_sync_job(repos.REPO_ARKNIGHTS_ASSETS, git_runner=run)

    with repo_job_db() as db:
        job = db.scalars(select(JobRun)).one()
        assert job.job_key == "arknights_assets_repo_sync"
        assert job.status == "ok"
        assert job.stats["result"]["commit"] == "commit-one"
        assert db.get(ArknightsCatalogMeta, 1).source_version == "stored-data"
        assert db.get(StrongholdVersion, ("act3autochess", "V3")).catalog_history == history


def test_manual_repo_sync_reuses_queued_run_and_records_catalog_result(repo_home, repo_job_db, monkeypatch) -> None:
    timeout_values: list[float] = []
    original_sync_repo = repos.sync_repo

    def record_sync_timeout(
        repo_id: str,
        *,
        run=None,
        timeout_seconds: float,
        check_remote: bool,
    ) -> dict[str, object]:
        assert check_remote is False
        timeout_values.append(timeout_seconds)
        return original_sync_repo(
            repo_id,
            run=run,
            timeout_seconds=timeout_seconds,
        )

    monkeypatch.setattr(repos, "sync_repo", record_sync_timeout)
    job_key = repos.REPO_SYNC_JOB_IDS[repos.REPO_ARKNIGHTS]
    with repo_job_db() as db:
        queued = create_queued_job_run(db, job_key, "repository")
        run_id = queued.id

    base_git, _flags = _fake_git()

    def git_runner(args: list[str]) -> repos.GitResult:
        result = base_git(args)
        if args[1] == "clone":
            _write_catalog(Path(args[-1]), "From checkout")
        return result

    with job_run_context(job_key, run_id):
        repos.upstream_repo_sync_job(repos.REPO_ARKNIGHTS, git_runner=git_runner)

    with repo_job_db() as db:
        rows = db.scalars(select(JobRun)).all()
        operators = db.scalars(select(ArknightsOperator)).all()

    assert len(rows) == 1
    assert rows[0].id == run_id
    assert rows[0].status == "ok"
    assert rows[0].stats["schema_version"] == 1
    assert rows[0].stats["category"] == "repository"
    assert rows[0].stats["result"]["repository"] == repos.REPO_ARKNIGHTS
    assert rows[0].stats["result"]["commit"] == "commit-one"
    assert timeout_values == [95 * 60]
    assert [op.name for op in operators] == ["From checkout"]
    assert rows[0].stats["result"]["counts"] == {"operators": 1}
    assert rows[0].stats["result"]["source_version"] == "fixture-version"


def test_hourly_repo_job_retries_failed_catalog_import_with_same_head(repo_home, repo_job_db) -> None:
    checkout = repo_home / repos.REPO_ARKNIGHTS
    (checkout / ".git").mkdir(parents=True)
    _write_catalog(checkout, "Original")
    local_head = remote_head = "a" * 40
    fetched: list[str] = []

    def git_runner(args: list[str]) -> repos.GitResult:
        nonlocal local_head
        if args[1] == "ls-remote":
            return repos.GitResult(0, f"{remote_head}\t{args[-1]}\n", "")
        if args[3] == "config":
            return repos.GitResult(0, repos.get_repo(repos.REPO_ARKNIGHTS).url, "")
        if args[3] == "rev-parse":
            return repos.GitResult(0, local_head, "")
        if args[3] == "fetch":
            fetched.append(remote_head)
            return repos.GitResult(0, "", "")
        if args[3] == "reset":
            local_head = remote_head
            _write_catalog(checkout, "Replacement")
            return repos.GitResult(0, "", "")
        raise AssertionError(f"unexpected git command: {args}")

    def sync() -> None:
        repos.upstream_repo_sync_job(repos.REPO_ARKNIGHTS, git_runner=git_runner, check_remote=True)

    sync()
    with repo_job_db() as db:
        before = db.get(ArknightsCatalogMeta, 1).synced_at
        assert db.get(ArknightsOperator, "char_fixture").name == "Original"
        db.connection().exec_driver_sql(
            "CREATE TRIGGER reject_catalog_insert BEFORE INSERT ON arknights_operators "
            "BEGIN SELECT RAISE(ABORT, 'temporary catalog write failure'); END"
        )
        db.commit()

    remote_head = "b" * 40
    with pytest.raises(repos.RepoError, match="干员图鉴写入数据库失败"):
        sync()
    with repo_job_db() as db:
        assert db.get(ArknightsCatalogMeta, 1).synced_at == before
        assert db.get(ArknightsOperator, "char_fixture").name == "Original"
        db.connection().exec_driver_sql("DROP TRIGGER reject_catalog_insert")
        db.commit()

    sync()
    with repo_job_db() as db:
        assert db.get(ArknightsOperator, "char_fixture").name == "Replacement"
        runs = db.scalars(select(JobRun).order_by(JobRun.id)).all()
        assert [run.status for run in runs] == ["ok", "error", "ok"]
        assert "远端提交未变化" in runs[-1].message
        assert "干员图鉴已更新" in runs[-1].message
        assert runs[-1].stats["result"]["commit"] == remote_head
    assert fetched == [remote_head]


def test_tarkov_svg_reads_are_not_blocked_by_arknights_sync(
    repo_home: Path,
) -> None:
    svg_repo = repo_home / repos.REPO_TARKOV_SVG
    (svg_repo / ".git").mkdir(parents=True)
    (svg_repo / "customs.svg").write_text("<svg />", encoding="utf-8")

    started = threading.Event()
    release = threading.Event()
    sync_rows: list[dict[str, object]] = []
    base_run, _flags = _fake_git()

    def blocking_run(args: list[str]) -> repos.GitResult:
        started.set()
        if not release.wait(timeout=3):
            raise AssertionError("test did not release blocked Git runner")
        return base_run(args)

    sync_thread = threading.Thread(
        target=lambda: sync_rows.append(repos.sync_repo(repos.REPO_ARKNIGHTS, run=blocking_run)),
        daemon=True,
    )
    sync_thread.start()
    reader_done = threading.Event()
    read_rows: list[str] = []
    reader_thread = threading.Thread(
        target=lambda: (
            read_rows.append(repos.read_repo_text(repos.REPO_TARKOV_SVG, "customs.svg")),
            reader_done.set(),
        ),
        daemon=True,
    )
    try:
        assert started.wait(timeout=1)
        reader_thread.start()
        assert reader_done.wait(timeout=0.5)
    finally:
        release.set()
        sync_thread.join(timeout=3)
        if reader_thread.ident is not None:
            reader_thread.join(timeout=3)

    assert read_rows == ["<svg />"]
    assert sync_rows and sync_rows[0]["ok"] is True


def test_ensure_repo_requires_the_sync_job_to_clone_missing_repository(
    repo_home: Path,
) -> None:
    run, _flags = _fake_git()
    with pytest.raises(repos.RepoNotSyncedError):
        repos.ensure_repo(repos.REPO_ENDFIELD, run=run)
    assert not (repo_home / repos.REPO_ENDFIELD).exists()
    assert not (repo_home / repos.REPO_ARKNIGHTS).exists()


def test_unknown_repo_is_rejected() -> None:
    with pytest.raises(repos.RepoError, match="未知数据仓"):
        repos.get_repo("../../outside")


def test_repo_file_rejects_traversal_and_reports_missing(repo_home: Path) -> None:
    checkout = repo_home / repos.REPO_ENDFIELD
    (checkout / ".git").mkdir(parents=True)
    (checkout / "ok.txt").write_text("ok", encoding="utf-8")
    assert repos.resolve_repo_file(repos.REPO_ENDFIELD, "ok.txt").read_text(encoding="utf-8") == "ok"
    for unsafe in ("../outside.txt", "C:/outside.txt", "/outside.txt"):
        with pytest.raises(repos.RepoPathError):
            repos.resolve_repo_file(repos.REPO_ENDFIELD, unsafe)
    with pytest.raises(repos.RepoFileNotFound):
        repos.resolve_repo_file(repos.REPO_ENDFIELD, "missing.txt")


def test_repo_file_allows_internal_link_and_rejects_external_link(repo_home: Path, tmp_path: Path) -> None:
    checkout = repo_home / repos.REPO_ENDFIELD
    (checkout / ".git").mkdir(parents=True)
    (checkout / "source.txt").write_text("inside", encoding="utf-8")
    outside = tmp_path / "private.txt"
    outside.write_text("outside", encoding="utf-8")
    try:
        (checkout / "inside-link.txt").symlink_to(checkout / "source.txt")
        (checkout / "outside-link.txt").symlink_to(outside)
    except OSError as exc:
        pytest.skip(f"symlink creation unavailable: {exc}")

    assert repos.resolve_repo_file(repos.REPO_ENDFIELD, "inside-link.txt").read_text(encoding="utf-8") == "inside"
    with pytest.raises(repos.RepoPathError):
        repos.resolve_repo_file(repos.REPO_ENDFIELD, "outside-link.txt")


@pytest.mark.parametrize("stop_at", ["fetch", "reset"])
def test_shutdown_does_not_start_checkout_or_interrupt_its_rollback(repo_home: Path, stop_at: str) -> None:
    from app.services.job_shutdown import current_stop, stop_requested

    run, flags = _fake_git(fail_reset=True)
    assert repos.sync_repo(repos.REPO_ENDFIELD, run=run)["ok"]
    flags["commands"].clear()
    stop = threading.Event()

    def cancellable(args):
        if stop_requested():
            raise repos.RepoError("已停止")
        result = run(args)
        if args[3] == stop_at:
            stop.set()
        return result

    token = current_stop.set(stop)
    try:
        result = repos.sync_repo(repos.REPO_ENDFIELD, run=cancellable)
        assert not result["ok"] and stop_requested()
    finally:
        current_stop.reset(token)
    payload = repo_home / repos.REPO_ENDFIELD / "payload.json"
    assert payload.read_text(encoding="utf-8") == "old"
    assert "无法恢复" not in result["error"]
