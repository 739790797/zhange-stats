"""数据 git 仓库：浅克隆到安装根 data/repos，由外部仓库任务更新默认分支。

接入一个仓库就是在 REPOS 登记并读本地树。不要再对该仓库请求单个 raw 文件。
pytest 注入 run，不执行 git、不访问 GitHub。
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import signal
import stat
import subprocess
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from pathlib import PurePosixPath, PureWindowsPath

from app.core.paths import resolve_install_dir
from app.services.job_execution_lock import JobExecutionBusy, local_file_lock
from app.services.job_shutdown import current_stop, stop_requested

logger = logging.getLogger(__name__)

REPO_ENDFIELD = "endfield-data"
REPO_ARKNIGHTS = "arknights-game-data"
REPO_ARKNIGHTS_ASSETS = "arknights-game-resource"
REPO_TARKOV_SVG = "tarkov-dev-svg-maps"

REPO_MOYU_ADARKROOM = "moyu-adarkroom"
REPO_MOYU_KITTENS = "moyu-kittens"
REPO_MOYU_EVOLVE = "moyu-evolve"
REPO_MOYU_PAPERCLIPS = "moyu-paperclips"

MOYU_REPOS_JOB_ID = "moyu_repos_sync"

REPO_SYNC_JOB_IDS = {
    REPO_ENDFIELD: "endfield_repo_sync",
    REPO_ARKNIGHTS: "arknights_repo_sync",
    REPO_ARKNIGHTS_ASSETS: "arknights_assets_repo_sync",
    REPO_TARKOV_SVG: "tarkov_svg_repo_sync",
}
_ARKNIGHTS_REPOS = (REPO_ARKNIGHTS, REPO_ARKNIGHTS_ASSETS)
HOURLY_REPO_JOBS = {REPO_SYNC_JOB_IDS[repo_id]: repo_id for repo_id in _ARKNIGHTS_REPOS}

DEFAULT_REPO_SYNC_TIMEOUT_MINUTES = 30
MAX_REPO_SYNC_TIMEOUT_MINUTES = 1440
DEFAULT_REPO_SYNC_TIMEOUT_SECONDS = DEFAULT_REPO_SYNC_TIMEOUT_MINUTES * 60
_CHECKOUT_RECOVERY_SECONDS = 300
_CHECKOUT_LOCK_WAIT_SECONDS = 5

_REMOVE_RETRY_DELAYS_SEC = (0.1, 0.25, 0.5, 1.0)
_ERROR_LIMIT = 300
_PROGRESS_LINE_RE = re.compile(
    r"^(?P<phase>Enumerating|Counting|Compressing|Receiving|Resolving|Updating|Filtering) "
    r"(?:objects|deltas|files|content):\s*(?P<percent>\d{1,3})%"
)


@dataclass(frozen=True)
class UpstreamRepo:
    repo_id: str
    url: str
    branch: str = "main"


MOYU_REPOS: tuple[UpstreamRepo, ...] = (
    UpstreamRepo(REPO_MOYU_ADARKROOM, "https://github.com/doublespeakgames/adarkroom.git", branch="main"),
    UpstreamRepo(REPO_MOYU_KITTENS, "https://github.com/g8hh/cat-zh.git", branch="master"),
    UpstreamRepo(REPO_MOYU_EVOLVE, "https://github.com/g8hh/evolve.git", branch="main"),
    UpstreamRepo(REPO_MOYU_PAPERCLIPS, "https://github.com/zhang-astronaut/paperclips-zh.git", branch="main"),
)
MOYU_REPO_IDS: frozenset[str] = frozenset(spec.repo_id for spec in MOYU_REPOS)

REPOS: tuple[UpstreamRepo, ...] = (
    UpstreamRepo(REPO_ENDFIELD, "https://github.com/rmxlinux/EndfieldData.git"),
    UpstreamRepo(REPO_ARKNIGHTS, "https://github.com/Kengxxiao/ArknightsGameData.git", branch="master"),
    UpstreamRepo(REPO_ARKNIGHTS_ASSETS, "https://github.com/yuanyan3060/ArknightsGameResource.git"),
    UpstreamRepo(REPO_TARKOV_SVG, "https://github.com/the-hideout/tarkov-dev-svg-maps.git"),
    *MOYU_REPOS,
)


class _RWLock:
    """In-process reader-writer lock allowing concurrent readers and exclusive writers.

    Nested read acquisitions on the same thread bypass waiting writers to avoid self-deadlock.
    """

    def __init__(self) -> None:
        self._cond = threading.Condition(threading.Lock())
        self._readers = 0
        self._writers_waiting = 0
        self._writer_active = False
        self._local = threading.local()

    @contextmanager
    def read_lock(self) -> Iterator[None]:
        depth = getattr(self._local, "read_depth", 0)
        if depth > 0:
            self._local.read_depth = depth + 1
            try:
                yield
            finally:
                self._local.read_depth = depth
            return
        with self._cond:
            while self._writer_active or self._writers_waiting > 0:
                self._cond.wait()
            self._readers += 1
        self._local.read_depth = 1
        try:
            yield
        finally:
            self._local.read_depth = 0
            with self._cond:
                self._readers -= 1
                if self._readers == 0:
                    self._cond.notify_all()

    @contextmanager
    def write_lock(self) -> Iterator[None]:
        with self._cond:
            self._writers_waiting += 1
            try:
                while self._writer_active or self._readers > 0:
                    self._cond.wait()
                self._writer_active = True
            finally:
                self._writers_waiting -= 1
        try:
            yield
        finally:
            with self._cond:
                self._writer_active = False
                self._cond.notify_all()


_BY_ID = {item.repo_id: item for item in REPOS}
# Serialize syncs per repository. Readers share concurrency and only wait while checkout mutates the tree.
_REPO_SYNC_LOCKS = {item.repo_id: threading.Lock() for item in REPOS}
_REPO_LOCKS = {item.repo_id: _RWLock() for item in REPOS}


class RepoError(Exception):
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


class RepoTimeoutError(RepoError):
    """单仓同步超过配置的总时限。"""


class RepoNotSyncedError(RepoError):
    """请求所需的数据仓尚未由同步任务克隆。"""

    def __init__(self, repo_id: str):
        self.repo_id = repo_id
        super().__init__("上游数据仓尚未同步")


class RepoFileNotFound(RepoError):
    """仓库已就绪，但请求的仓库内文件不存在。"""


class RepoPathError(RepoError):
    """请求路径非法或通过链接越出仓库。"""


def _is_link(path: Path) -> bool:
    if path.is_symlink():
        return True
    is_junction = getattr(path, "is_junction", None)
    if callable(is_junction):
        try:
            if is_junction():
                return True
        except OSError:
            pass
    if os.name == "nt":
        reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
        if reparse_flag:
            try:
                attrs = getattr(os.lstat(path), "st_file_attributes", 0)
                if attrs & reparse_flag:
                    return True
            except OSError:
                pass
    return False


@dataclass(frozen=True)
class GitResult:
    returncode: int
    stdout: str
    stderr: str


def repos_root() -> Path:
    return resolve_install_dir() / "data" / "repos"


def get_repo(repo_id: str) -> UpstreamRepo:
    spec = _BY_ID.get(repo_id)
    if spec is None:
        raise RepoError("未知数据仓")
    return spec


def repo_dir(repo_id: str) -> Path:
    spec = get_repo(repo_id)
    base = resolve_install_dir().resolve()
    repos = base / "data" / "repos"
    if _is_link(repos):
        raise RepoPathError("仓库目录不能是符号链接")
    actual_repos = repos.resolve()
    if not actual_repos.is_relative_to(base):
        raise RepoPathError("仓库目录越出安装根")
    dest = repos / spec.repo_id
    if _is_link(dest):
        raise RepoPathError("仓库目录不能是符号链接")
    if not dest.resolve().is_relative_to(actual_repos):
        raise RepoPathError("仓库目录越出仓库根")
    return dest


def _resolve_repo_file_unlocked(spec: UpstreamRepo, relative: str) -> Path:
    """相对路径必须落在该克隆内。拒绝绝对路径、`..` 和指向克隆外的链接。"""
    rel = (relative or "").replace("\\", "/").strip()
    if not rel or rel.startswith("/") or rel.startswith("~"):
        raise RepoPathError("路径越界")
    posix = PurePosixPath(rel)
    windows = PureWindowsPath(rel)
    parts = posix.parts
    if posix.is_absolute() or windows.is_absolute() or windows.drive or ".." in parts:
        raise RepoPathError("路径越界")
    root = repo_dir(spec.repo_id).resolve()
    actual_repos = (resolve_install_dir().resolve() / "data" / "repos").resolve()
    if not root.is_relative_to(actual_repos):
        raise RepoPathError("路径越界")
    path = (root / rel).resolve()
    if not path.is_relative_to(root):
        raise RepoPathError("路径越界")
    if not path.is_file():
        raise RepoFileNotFound("文件不存在")
    return path


def resolve_repo_file(repo_id: str, relative: str) -> Path:
    spec = get_repo(repo_id)
    with _REPO_LOCKS[spec.repo_id].read_lock():
        return _resolve_repo_file_unlocked(spec, relative)


def read_repo_bytes(repo_id: str, relative: str) -> bytes:
    spec = get_repo(repo_id)
    with _REPO_LOCKS[spec.repo_id].read_lock():
        return _resolve_repo_file_unlocked(spec, relative).read_bytes()


@contextmanager
def repo_read_lock(repo_id: str) -> Iterator[None]:
    """Keep multiple local resource reads on the same checked-out commit (shared across readers)."""
    spec = get_repo(repo_id)
    with _REPO_LOCKS[spec.repo_id].read_lock():
        root = repo_dir(spec.repo_id).parent
        if not root.is_dir():
            yield
            return
        # The admin starts syncs in a child process, so the thread lock alone
        # cannot protect requests against a concurrent checkout and rollback.
        path = root / f".{spec.repo_id}.lock"
        if _is_link(path):
            raise RepoPathError("仓库锁不能是符号链接")
        try:
            with local_file_lock(path, wait_seconds=_CHECKOUT_LOCK_WAIT_SECONDS, shared=True):
                yield
        except JobExecutionBusy as exc:
            raise RepoError("本地仓库正在检出，请稍后重试") from exc


@contextmanager
def _repo_write_lock(repo_id: str) -> Iterator[None]:
    """Exclusive lock for mutating the checked-out worktree (git reset / rollback)."""
    spec = get_repo(repo_id)
    with _REPO_LOCKS[spec.repo_id].write_lock():
        root = repo_dir(spec.repo_id).parent
        if not root.is_dir():
            yield
            return
        path = root / f".{spec.repo_id}.lock"
        if _is_link(path):
            raise RepoPathError("仓库锁不能是符号链接")
        try:
            with local_file_lock(path, wait_seconds=_CHECKOUT_LOCK_WAIT_SECONDS, shared=False):
                yield
        except JobExecutionBusy as exc:
            raise RepoError("本地仓库正在检出，请稍后重试") from exc


def read_repo_text(repo_id: str, relative: str) -> str:
    spec = get_repo(repo_id)
    with _REPO_LOCKS[spec.repo_id].read_lock():
        return _resolve_repo_file_unlocked(spec, relative).read_text(encoding="utf-8")


_GIT_SAFE_CONFIG: tuple[tuple[str, str], ...] = (
    ("core.symlinks", "false"),
    ("core.fsmonitor", "false"),
    ("protocol.file.allow", "never"),
)


def _git_env() -> dict[str, str]:
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["GCM_INTERACTIVE"] = "Never"
    try:
        base = max(0, int(env.get("GIT_CONFIG_COUNT") or "0"))
    except ValueError:
        base = 0
    for idx, (key, value) in enumerate(_GIT_SAFE_CONFIG):
        env[f"GIT_CONFIG_KEY_{base + idx}"] = key
        env[f"GIT_CONFIG_VALUE_{base + idx}"] = value
    env["GIT_CONFIG_COUNT"] = str(base + len(_GIT_SAFE_CONFIG))
    return env


def _log_git_line(line: str, progress: dict[str, int]) -> None:
    message = line.strip()
    if not message:
        return

    match = _PROGRESS_LINE_RE.match(message)
    if match:
        phase = match.group("phase")
        percent = int(match.group("percent"))
        milestone = min(100, (percent // 10) * 10)
        if milestone == 100 or milestone >= progress.get(phase, -10) + 10:
            progress[phase] = milestone
            logger.info("git: %s", message[:1000])
        return

    lowered = message.lower()
    if lowered.startswith("warning:"):
        logger.warning("git: %s", message[:1000])
    elif lowered.startswith(("error:", "fatal:")):
        logger.error("git: %s", message[:1000])


def _kill_git_process_tree(proc: subprocess.Popen[bytes]) -> None:
    # Git's transport helpers can keep stdout open after the main process dies.
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
                timeout=5,
                check=True,
            )
        else:
            os.killpg(proc.pid, signal.SIGKILL)
    except (OSError, subprocess.SubprocessError):
        if proc.poll() is None:
            try:
                proc.kill()
            except OSError:
                pass


def _kill_git_on_timeout(proc: subprocess.Popen[bytes], timed_out: threading.Event) -> None:
    timed_out.set()
    _kill_git_process_tree(proc)


def _watch_scheduled_git(proc, stop: threading.Event, done: threading.Event) -> None:
    # A quiet git transport may block read1 indefinitely, so the reader cannot poll for shutdown.
    while not done.wait(0.2):
        if stop.is_set():
            if proc.poll() is None:
                _kill_git_process_tree(proc)
            return


def _default_run(
    args: list[str],
    *,
    timeout_seconds: float = DEFAULT_REPO_SYNC_TIMEOUT_SECONDS,
    timeout_message: str = "Git 命令执行超时",
) -> GitResult:
    if stop_requested():
        raise RepoError("服务关闭，仓库同步已中断")
    if timeout_seconds <= 0:
        raise RepoTimeoutError(timeout_message)
    process_options = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {"start_new_session": True}
    try:
        proc = subprocess.Popen(
            args,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            env=_git_env(),
            bufsize=4096,
            **process_options,
        )
    except FileNotFoundError as exc:
        raise RepoError("未找到 git") from exc

    output = bytearray()
    progress_line = bytearray()
    progress: dict[str, int] = {}
    timed_out = threading.Event()
    timer = threading.Timer(timeout_seconds, _kill_git_on_timeout, args=(proc, timed_out))
    timer.daemon = True
    timer.start()
    done = threading.Event()
    try:
        if (stop := current_stop.get()) is not None:
            threading.Thread(target=_watch_scheduled_git, args=(proc, stop, done), name="git-stop", daemon=True).start()
        if proc.stdout is not None:
            while True:
                chunk = proc.stdout.read1(4096)
                if not chunk:
                    break
                output.extend(chunk)
                if len(output) > 64 * 1024:
                    del output[: len(output) - 64 * 1024]
                for byte in chunk:
                    if byte in (10, 13):
                        if progress_line:
                            message = progress_line.decode("utf-8", errors="replace")
                            _log_git_line(message, progress)
                            progress_line.clear()
                    elif len(progress_line) < 4096:
                        progress_line.append(byte)
        if progress_line:
            _log_git_line(
                progress_line.decode("utf-8", errors="replace"),
                progress,
            )
        returncode = proc.wait()
    finally:
        done.set()
        timer.cancel()
        if proc.poll() is None:
            _kill_git_process_tree(proc)
            proc.wait()
        if proc.stdout is not None:
            proc.stdout.close()

    if stop_requested():
        raise RepoError("服务关闭，仓库同步已中断")
    if timed_out.is_set():
        raise RepoTimeoutError(timeout_message)
    combined_output = output.decode("utf-8", errors="replace")
    return GitResult(returncode, combined_output, "")


def _trim(text: str) -> str:
    flat = " ".join(text.split())
    if len(flat) <= _ERROR_LIMIT:
        return flat or "git 失败"
    return flat[:_ERROR_LIMIT]


def _check(result: GitResult) -> None:
    if result.returncode != 0:
        raise RepoError(_trim(result.stderr or result.stdout))


def _head(dest: Path, run) -> str | None:
    if not (dest / ".git").is_dir():
        return None
    result = run(["git", "-C", str(dest), "rev-parse", "HEAD"])
    if result.returncode != 0:
        return None
    return result.stdout.strip() or None


def _retry_remove_readonly(func, path: str, exc_info: tuple) -> None:
    """Retry transient Windows locks and clear the read-only bit before removal."""
    error = exc_info[1]
    target = Path(path)
    if not isinstance(error, PermissionError) or _is_link(target):
        raise error

    for attempt in range(len(_REMOVE_RETRY_DELAYS_SEC) + 1):
        if not os.path.lexists(path):
            return
        try:
            mode = os.stat(path, follow_symlinks=False).st_mode
            os.chmod(path, mode | stat.S_IWRITE)
            func(path)
            return
        except FileNotFoundError:
            return
        except PermissionError:
            if attempt >= len(_REMOVE_RETRY_DELAYS_SEC):
                raise
            time.sleep(_REMOVE_RETRY_DELAYS_SEC[attempt])


def _remove_staging(staging: Path) -> None:
    if _is_link(staging) or staging.resolve().parent != repos_root().resolve():
        raise RepoPathError("临时克隆目录越界")
    try:
        shutil.rmtree(staging, onerror=_retry_remove_readonly)
    except Exception as exc:
        logger.warning(
            "failed to remove upstream repo staging directory path=%s error=%s",
            staging,
            exc,
        )
        raise


def _clone(dest: Path, spec: UpstreamRepo, run) -> str:
    dest.parent.mkdir(parents=True, exist_ok=True)
    staging = dest.with_name(dest.name + ".clone")
    if _is_link(staging):
        raise RepoPathError("临时克隆目录不能是符号链接")
    if staging.exists():
        _remove_staging(staging)
    try:
        _check(
            run(
                [
                    "git",
                    "clone",
                    "--depth",
                    "1",
                    "--branch",
                    spec.branch,
                    "--single-branch",
                    "--progress",
                    spec.url,
                    str(staging),
                ]
            )
        )
        commit = _head(staging, run)
        if not commit:
            raise RepoError("无法验证克隆的提交")
        with repo_read_lock(spec.repo_id):
            staging.rename(repo_dir(spec.repo_id))
        return commit
    except Exception:
        if staging.exists():
            try:
                _remove_staging(staging)
            except Exception:
                # Keep the clone error as the task result; cleanup failure is logged above.
                pass
        raise


def _replace_repo(dest: Path, spec: UpstreamRepo, run) -> str:
    """当已同步的摸鱼仓切换了上游 URL 时，先克隆到临时目录再原子替换，失败保留旧仓。"""
    dest.parent.mkdir(parents=True, exist_ok=True)
    staging = dest.with_name(dest.name + ".clone")
    backup = dest.with_name(dest.name + ".old")
    if _is_link(staging) or _is_link(backup):
        raise RepoPathError("临时克隆目录不能是符号链接")
    if staging.exists():
        _remove_staging(staging)
    if backup.exists():
        _remove_staging(backup)
    try:
        _check(
            run(
                [
                    "git",
                    "clone",
                    "--depth",
                    "1",
                    "--branch",
                    spec.branch,
                    "--single-branch",
                    "--progress",
                    spec.url,
                    str(staging),
                ]
            )
        )
        commit = _head(staging, run)
        if not commit:
            raise RepoError("无法验证克隆的提交")
        with _repo_write_lock(spec.repo_id):
            current = repo_dir(spec.repo_id)
            current.rename(backup)
            try:
                staging.rename(current)
            except Exception:
                if backup.exists() and not current.exists():
                    backup.rename(current)
                raise
        try:
            _remove_staging(backup)
        except Exception:
            logger.warning("failed to remove replaced repo backup path=%s", backup)
        return commit
    except Exception:
        if staging.exists():
            try:
                _remove_staging(staging)
            except Exception:
                pass
        raise


def _remote_head(spec: UpstreamRepo, run) -> str:
    ref = f"refs/heads/{spec.branch}"
    result = run(["git", "ls-remote", "--exit-code", "--refs", spec.url, ref])
    _check(result)
    for line in result.stdout.splitlines():
        fields = line.split()
        if len(fields) == 2 and fields[1] == ref and re.fullmatch(r"[a-f0-9]{40}|[a-f0-9]{64}", fields[0]):
            return fields[0]
    raise RepoError("远端仓库未返回默认分支的提交")


@contextmanager
def _checkout_scope() -> Iterator[None]:
    # Cancel downloads, not an in-place checkout or the recovery of its previous revision.
    # The normal checkout and recovery timeouts still apply.
    if stop_requested():
        raise RepoError("服务关闭，仓库同步已中断")
    token = current_stop.set(None)
    try:
        yield
    finally:
        current_stop.reset(token)


def _update(dest: Path, spec: UpstreamRepo, run, recover, old_commit: str) -> str:
    _check(
        run(
            [
                "git",
                "-C",
                str(dest),
                "fetch",
                "--depth",
                "1",
                "--progress",
                "origin",
                spec.branch,
            ]
        )
    )
    revision = f"origin/{spec.branch}"
    with _repo_write_lock(spec.repo_id), _checkout_scope():
        dest = repo_dir(spec.repo_id)
        index_lock = dest / ".git" / "index.lock"
        index_was_locked = os.path.lexists(index_lock)
        reset = ["git", "-C", str(dest), "reset", "--hard"]
        try:
            _check(run([*reset, revision]))
            commit = _head(dest, run)
            if not commit:
                raise RepoError("无法验证检出的提交")
            return commit
        except (RepoError, OSError) as exc:
            try:
                # The Git process is already stopped. Clear only a lock left by this reset.
                if isinstance(exc, RepoTimeoutError) and not index_was_locked:
                    index_lock.unlink(missing_ok=True)
                if spec.repo_id in _ARKNIGHTS_REPOS:
                    # Include paths added by the interrupted checkout so Git can
                    # remove them when restoring the old tree, even if HEAD never moved.
                    _check(recover(["git", "-C", str(dest), "read-tree", "--reset", revision]))
                _check(recover([*reset, old_commit]))
            except (RepoError, OSError) as rollback_exc:
                logger.error("upstream repo rollback failed: %s (%s)", dest.name, _trim(str(rollback_exc)))
                raise RepoError(f"检出失败且无法恢复上次提交：{_trim(str(exc))}") from rollback_exc
            raise


def _sync_one(spec: UpstreamRepo, run, recover, *, check_remote: bool) -> dict[str, object]:
    dest_path = repos_root() / spec.repo_id
    try:
        dest = repo_dir(spec.repo_id)
        if (dest / ".git").is_dir():
            if spec.repo_id in _ARKNIGHTS_REPOS:
                origin = run(["git", "-C", str(dest), "config", "--get", "remote.origin.url"])
                _check(origin)
                if origin.stdout.strip() != spec.url:
                    raise RepoError("本地仓库的 origin 与登记的上游不一致")
            elif spec.repo_id in MOYU_REPO_IDS:
                origin = run(["git", "-C", str(dest), "config", "--get", "remote.origin.url"])
                _check(origin)
                if origin.stdout.strip() != spec.url:
                    commit = _replace_repo(dest, spec, run)
                    return {"repo_id": spec.repo_id, "ok": True, "commit": commit, "updated": True, "error": None}
            old_commit = _head(dest, run)
            if not old_commit:
                raise RepoError("无法读取本地仓库当前提交")
            if check_remote and _remote_head(spec, run) == old_commit:
                return {"repo_id": spec.repo_id, "ok": True, "commit": old_commit, "updated": False, "error": None}
            commit = _update(dest, spec, run, recover, old_commit)
        elif dest.exists():
            raise RepoError("目录已存在但不是 git 克隆")
        else:
            commit = _clone(dest, spec, run)
        return {"repo_id": spec.repo_id, "ok": True, "commit": commit, "updated": True, "error": None}
    except (RepoError, OSError) as exc:
        message = exc.message if isinstance(exc, RepoError) else _trim(str(exc))
        try:
            commit = _head(dest_path, recover) if dest_path.exists() and not _is_link(dest_path) else None
        except (RepoError, OSError):
            commit = None
        return {
            "repo_id": spec.repo_id,
            "ok": False,
            "commit": commit,
            "error": message,
        }


def _configured_repo_sync_timeout_minutes(repo_id: str) -> int:
    """从任务配置读取单仓时限；旧配置和缺省配置都回退到 30 分钟。"""
    get_repo(repo_id)
    from app.services.scheduler_config import load_scheduler_config

    job_id = REPO_SYNC_JOB_IDS.get(repo_id) or (MOYU_REPOS_JOB_ID if repo_id in MOYU_REPO_IDS else None)
    job = (load_scheduler_config().get(job_id) or {}) if job_id else {}
    try:
        value = int(job.get("timeout_minutes", DEFAULT_REPO_SYNC_TIMEOUT_MINUTES))
    except (TypeError, ValueError):
        value = DEFAULT_REPO_SYNC_TIMEOUT_MINUTES
    return max(1, min(MAX_REPO_SYNC_TIMEOUT_MINUTES, value))


def _deadline_runner(run, deadline: float, timeout_message: str):
    def _run(args: list[str]) -> GitResult:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise RepoTimeoutError(timeout_message)
        if run is None:
            return _default_run(args, timeout_seconds=remaining, timeout_message=timeout_message)
        return run(args)

    return _run


def _timeout_message(timeout_seconds: float) -> str:
    minutes = max(1, int((timeout_seconds + 59) // 60))
    return f"仓库同步超过 {minutes} 分钟，已终止"


def sync_repo(
    repo_id: str,
    *,
    run=None,
    timeout_seconds: float = DEFAULT_REPO_SYNC_TIMEOUT_SECONDS,
    check_remote: bool = False,
) -> dict[str, object]:
    spec = get_repo(repo_id)
    timeout_seconds = max(1.0, float(timeout_seconds))
    timeout_message = _timeout_message(timeout_seconds)

    with _REPO_SYNC_LOCKS[spec.repo_id]:
        # 排队时间不计入仓库时限；每条 git 命令共享同一绝对 deadline。
        deadline = time.monotonic() + timeout_seconds
        runner = _deadline_runner(run, deadline, timeout_message)
        recovery_runner = None

        def recover(args: list[str]) -> GitResult:
            nonlocal recovery_runner
            if recovery_runner is None:
                recovery_runner = _deadline_runner(
                    run, time.monotonic() + _CHECKOUT_RECOVERY_SECONDS, "恢复仓库提交超时"
                )
            return recovery_runner(args)

        return _sync_one(spec, runner, recover, check_remote=check_remote)


def sync_all(*, run=None) -> list[dict[str, object]]:
    return [
        sync_repo(
            spec.repo_id,
            run=run,
            timeout_seconds=_configured_repo_sync_timeout_minutes(spec.repo_id) * 60,
        )
        for spec in REPOS
    ]


def ensure_repo(repo_id: str, *, run=None) -> Path:
    """仅读取已同步仓库；缺仓时由统一同步任务处理。"""
    _ = run  # 保留旧调用签名；请求路径不执行 Git。
    spec = get_repo(repo_id)
    with _REPO_LOCKS[spec.repo_id].read_lock():
        dest = repo_dir(spec.repo_id)
        if (dest / ".git").is_dir():
            return dest
        raise RepoNotSyncedError(spec.repo_id)


def read_repo_head(repo_id: str) -> str | None:
    """纯文件读取已同步仓库的当前 commit SHA，不执行 git 子进程。"""
    spec = get_repo(repo_id)
    with _REPO_LOCKS[spec.repo_id].read_lock():
        git_dir = repo_dir(spec.repo_id) / ".git"
        head_file = git_dir / "HEAD"
        if not head_file.is_file():
            return None
        try:
            text = head_file.read_text(encoding="utf-8", errors="ignore").strip()
        except OSError:
            return None
        if text.startswith("ref:"):
            ref_rel = text[4:].strip()
            if not ref_rel or ".." in PurePosixPath(ref_rel).parts or ref_rel.startswith("/"):
                return None
            ref_file = (git_dir / ref_rel).resolve()
            if ref_file.is_relative_to(git_dir.resolve()) and ref_file.is_file():
                try:
                    sha = ref_file.read_text(encoding="utf-8", errors="ignore").strip()
                    return sha or None
                except OSError:
                    return None
            packed_refs = git_dir / "packed-refs"
            if packed_refs.is_file():
                try:
                    for line in packed_refs.read_text(encoding="utf-8", errors="ignore").splitlines():
                        line = line.strip()
                        if not line or line.startswith("#") or line.startswith("^"):
                            continue
                        parts = line.split(" ", 1)
                        if len(parts) == 2 and parts[1].strip() == ref_rel:
                            return parts[0].strip() or None
                except OSError:
                    return None
            return None
        return text or None


def repo_last_synced_at(repo_id: str) -> float | None:
    """读取本地仓库最近一次检出/更新时间戳（epoch seconds）。"""
    spec = get_repo(repo_id)
    with _REPO_LOCKS[spec.repo_id].read_lock():
        dest = repo_dir(spec.repo_id)
        git_dir = dest / ".git"
        if not git_dir.is_dir():
            return None
        candidates = (git_dir / "FETCH_HEAD", git_dir / "HEAD", dest)
        for path in candidates:
            try:
                if path.exists():
                    return path.stat().st_mtime
            except OSError:
                continue
        return None


def moyu_repos_sync_job(*, git_runner=None, check_remote: bool = False) -> None:
    """批量同步摸鱼合集登记的所有外部游戏仓库，供定时任务与任务管理手动触发。"""
    from app.core.database import SessionLocal
    from app.services.job_run_progress import create_or_reuse_job_run, write_job_run

    job_key = MOYU_REPOS_JOB_ID
    timeout_minutes = _configured_repo_sync_timeout_minutes(MOYU_REPOS[0].repo_id)
    total = len(MOYU_REPOS)
    db = SessionLocal()
    try:
        run = create_or_reuse_job_run(
            db,
            job_key,
            message=f"正在同步摸鱼合集外部仓库（共 {total} 个）",
            stats={"phase": "check", "files_done": 0, "files_total": total},
        )
        db.commit()
        run_id = int(run.id)
    finally:
        db.close()

    ok_items: list[dict[str, str]] = []
    failed_items: list[dict[str, str]] = []
    for index, spec in enumerate(MOYU_REPOS, start=1):
        write_job_run(
            run_id,
            job_key,
            message=f"正在同步 {spec.repo_id}（{index}/{total}）",
            stats={
                "phase": "sync",
                "repo_id": spec.repo_id,
                "timeout_minutes": timeout_minutes,
                "files_done": index - 1,
                "files_total": total,
            },
        )
        row = sync_repo(
            spec.repo_id,
            run=git_runner,
            timeout_seconds=timeout_minutes * 60,
            check_remote=check_remote,
        )
        commit = str(row.get("commit") or "")
        if row.get("ok"):
            ok_items.append({"repo_id": spec.repo_id, "commit": commit[:12]})
        else:
            failed_items.append({"repo_id": spec.repo_id, "error": str(row.get("error") or "git 失败")})

    summary = f"摸鱼合集同步完成：成功 {len(ok_items)}/{total}"
    if failed_items:
        detail = "；".join(f"{item['repo_id']}: {item['error']}" for item in failed_items)
        summary = f"{summary}，失败 {len(failed_items)}（{detail}）"

    if failed_items and not ok_items:
        write_job_run(
            run_id,
            job_key,
            status="error",
            message=summary[:500],
            stats={
                "phase": "error",
                "timeout_minutes": timeout_minutes,
                "files_done": total,
                "files_total": total,
                "result": {
                    "summary": summary[:500],
                    "counts": {"ok": 0, "failed": len(failed_items)},
                    "repos": ok_items,
                    "failed": failed_items,
                },
            },
            finished=True,
        )
        logger.warning("moyu repos sync failed: %s", summary)
        raise RepoError(summary)

    final_status = "warning" if failed_items else "ok"
    write_job_run(
        run_id,
        job_key,
        status=final_status,
        message=summary[:500],
        stats={
            "phase": "done",
            "timeout_minutes": timeout_minutes,
            "files_done": total,
            "files_total": total,
            "result": {
                "summary": summary[:500],
                "counts": {"ok": len(ok_items), "failed": len(failed_items)},
                "repos": ok_items,
                "failed": failed_items,
            },
        },
        finished=True,
    )
    logger.info("moyu repos sync %s: %s", final_status, summary)


def upstream_repos_sync_job() -> None:
    rows = sync_all()
    parts: list[str] = []
    failed: list[str] = []
    for row in rows:
        repo_id = str(row["repo_id"])
        if row["ok"]:
            commit = str(row["commit"] or "")[:12]
            parts.append(f"{repo_id} {commit}")
        else:
            parts.append(f"{repo_id} failed")
            failed.append(f"{repo_id}: {row['error']}")
    logger.info("upstream repos sync: %s", "; ".join(parts))
    if failed:
        logger.warning("upstream repos sync failed: %s", "; ".join(failed))
        raise RepoError("; ".join(failed))


def upstream_repo_sync_job(repo_id: str, *, git_runner=None, check_remote: bool = False) -> None:
    """同步单个登记仓库，便于任务管理按游戏展示对应仓库链接。"""
    from app.core.database import SessionLocal
    from app.services.job_run_progress import create_or_reuse_job_run, write_job_run

    job_key = REPO_SYNC_JOB_IDS[repo_id]
    timeout_minutes = _configured_repo_sync_timeout_minutes(repo_id)
    db = SessionLocal()
    try:
        run = create_or_reuse_job_run(
            db,
            job_key,
            message="正在同步外部仓库",
            stats={"phase": "check", "repo_id": repo_id},
        )
        db.commit()
        run_id = int(run.id)
    finally:
        db.close()

    action = "正在检查远端提交并同步" if check_remote else "正在拉取仓库更新"
    write_job_run(
        run_id,
        job_key,
        message=f"{action}（超时上限 {timeout_minutes} 分钟）",
        stats={
            "phase": "sync",
            "repo_id": repo_id,
            "timeout_minutes": timeout_minutes,
        },
    )
    row = sync_repo(
        repo_id,
        run=git_runner,
        timeout_seconds=timeout_minutes * 60,
        check_remote=check_remote,
    )
    commit = str(row["commit"] or "")
    repo_stats = {"repo_id": repo_id, "commit": commit, "timeout_minutes": timeout_minutes}
    catalog = None
    if row["ok"] and repo_id == REPO_ARKNIGHTS:
        from sqlalchemy.exc import SQLAlchemyError

        from app.services.skland.arknights_catalog import ArknightsCatalogError, refresh_catalog

        write_job_run(
            run_id,
            job_key,
            message="正在校验干员图鉴",
            stats={"phase": "persist", **repo_stats},
        )
        try:
            with SessionLocal() as db:
                catalog = refresh_catalog(db)
        except ArknightsCatalogError as exc:
            row = {**row, "ok": False, "error": f"干员图鉴更新失败：{exc.message}"}
        except SQLAlchemyError as exc:
            logger.error("arknights catalog database write failed: %s", type(exc).__name__)
            row = {**row, "ok": False, "error": "干员图鉴写入数据库失败"}

    if row["ok"]:
        if row.get("updated") is False:
            summary = f"远端提交未变化（{commit[:12]}）"
        else:
            summary = f"仓库已同步到 {commit[:12]}" if commit else "仓库已同步"
        result: dict[str, object] = {"repository": repo_id, "commit": commit}
        if catalog is not None:
            count = catalog["operator_count"]
            summary += f"，干员图鉴已更新（{count} 名）" if catalog["updated"] else "，干员图鉴无需更新"
            result["counts"] = {"operators": count}
            result["source_version"] = catalog["source_version"]
        write_job_run(
            run_id,
            job_key,
            status="ok",
            message=summary,
            stats={"phase": "done", **repo_stats, "result": {**result, "summary": summary}},
            finished=True,
        )
        logger.info("upstream repo sync: %s %s", repo_id, summary)
        return

    error = str(row["error"] or "git 失败")
    write_job_run(
        run_id,
        job_key,
        status="error",
        message=f"{repo_id}: {error}",
        stats={
            "phase": "error",
            **repo_stats,
            "result": {"repository": repo_id, "commit": commit, "summary": f"同步失败：{error}"},
        },
        finished=True,
    )
    logger.warning("upstream repo sync failed: %s: %s", repo_id, error)
    raise RepoError(f"{repo_id}: {error}")
