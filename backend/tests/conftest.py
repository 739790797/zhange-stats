"""Isolate config/*.json, runtime data and the network so tests never touch the real install root or upstreams."""

from __future__ import annotations

import ipaddress
import os
import shutil
import socket
import tempfile

import bcrypt
import pytest
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

# 进程级运行时目录：import app.main 时挂的 JSONL 日志、更新锁等落到临时目录，不写安装根 data/
# pytest-xdist 会先在 controller 加载 conftest 再把 os.environ 继承给各 worker；
# 若直接 setdefault，所有 worker 会共用同一个 APP_INSTALL_DIR/DATA_DIR，
# 导致跨进程文件锁（如 data/job-locks/*.lock）在并行测试间互相阻塞。
_CONFTEST_ROOT_MARKER = "_ZHANGE_TEST_CONFTEST_ROOT"
_CONFTEST_PID_MARKER = "_ZHANGE_TEST_CONFTEST_PID"
_worker_id = (os.environ.get("PYTEST_XDIST_WORKER") or "").strip()
_inherited_root = (os.environ.get(_CONFTEST_ROOT_MARKER) or "").strip()
_current_pid = str(os.getpid())
# pytest 将 tests/conftest.py 加载为模块 `conftest`；若用例再执行 `from tests.conftest import ...`，
# 同进程会被二次执行。按 PID 守卫，避免重复建目录或把 _ZHANGE_TEST_CONFTEST_ROOT 覆写为新目录导致子进程无法识别继承根。
_same_process_reimport = bool(_inherited_root) and os.environ.get(_CONFTEST_PID_MARKER) == _current_pid
if _same_process_reimport:
    _SESSION_DATA_ROOT = _inherited_root
    _OWNS_SESSION_DATA_ROOT = False
else:
    _SESSION_DATA_ROOT = tempfile.mkdtemp(prefix=f"zhange-test-data-{_worker_id or 'main'}-")
    _OWNS_SESSION_DATA_ROOT = True
# lifespan 会对安装根跑布局迁移与遗留清理：指向临时安装根，别动真实 checkout（带上配置模板）
_SESSION_INSTALL_ROOT = os.path.join(_SESSION_DATA_ROOT, "install")
_REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if not _same_process_reimport:
    shutil.copytree(
        os.path.join(_REPO_ROOT, "scripts", "config.example"),
        os.path.join(_SESSION_INSTALL_ROOT, "scripts", "config.example"),
        dirs_exist_ok=True,
    )


def _is_under_root(path: str, root: str) -> bool:
    if not path or not root:
        return False
    try:
        real_root = os.path.realpath(root)
        return os.path.commonpath([os.path.realpath(path), real_root]) == real_root
    except ValueError:
        return False


def _set_session_env(key: str, target: str) -> None:
    current = (os.environ.get(key) or "").strip()
    if not current or (_worker_id and _is_under_root(current, _inherited_root)):
        os.environ[key] = target


if not _same_process_reimport:
    _set_session_env("DATA_DIR", os.path.join(_SESSION_DATA_ROOT, "runtime"))
    _set_session_env("UPLOAD_DIR", os.path.join(_SESSION_DATA_ROOT, "uploads"))
    _set_session_env("APP_INSTALL_DIR", _SESSION_INSTALL_ROOT)
    os.environ[_CONFTEST_ROOT_MARKER] = _SESSION_DATA_ROOT
    os.environ[_CONFTEST_PID_MARKER] = _current_pid

from app.core.config import get_settings  # noqa: E402
from app.core.ephemeral_kv import reset_ephemeral_kv_for_tests  # noqa: E402
from app.core.file_config import set_config_dir_for_tests  # noqa: E402
from app.core.rate_limit import reset_rate_limits_for_tests  # noqa: E402
from app.core.runtime_cache import pin_library_cache_env  # noqa: E402


def make_test_sessionmaker(engine: Engine, **kwargs: object) -> sessionmaker[Session]:
    """与生产 `app.core.database` 保持一致（`autocommit=False, autoflush=False`）的测试会话工厂。"""
    kwargs.setdefault("autocommit", False)
    kwargs.setdefault("autoflush", False)
    return sessionmaker(bind=engine, **kwargs)  # type: ignore[arg-type]


def pytest_sessionfinish(session, exitstatus):  # noqa: ARG001
    if _OWNS_SESSION_DATA_ROOT:
        shutil.rmtree(_SESSION_DATA_ROOT, ignore_errors=True)


_LOCAL_HOSTS = frozenset({"localhost", "localhost.localdomain", "ip6-localhost", ""})


def _is_local_host(host: object) -> bool:
    text = str(host or "").strip().strip("[]").lower()
    if text in _LOCAL_HOSTS:
        return True
    try:
        return ipaddress.ip_address(text.split("%", 1)[0]).is_loopback
    except ValueError:
        return False


class NetworkAccessBlocked(RuntimeError):
    """测试里禁止连外网；上游一律用 httpx.MockTransport / monkeypatch。"""


_real_connect = socket.socket.connect
_real_connect_ex = socket.socket.connect_ex
_real_getaddrinfo = socket.getaddrinfo


def _guarded_target(sock: socket.socket, address: object) -> None:
    if sock.family not in (socket.AF_INET, socket.AF_INET6):
        return
    host = address[0] if isinstance(address, tuple) and address else address
    if not _is_local_host(host):
        raise NetworkAccessBlocked(f"tests must not open network connections (target={host!r})")


def _guarded_connect(self: socket.socket, address: object) -> None:
    _guarded_target(self, address)
    return _real_connect(self, address)


def _guarded_connect_ex(self: socket.socket, address: object) -> int:
    _guarded_target(self, address)
    return _real_connect_ex(self, address)


def _guarded_getaddrinfo(host, *args, **kwargs):  # type: ignore[no-untyped-def]
    if not _is_local_host(host):
        raise NetworkAccessBlocked(f"tests must not resolve external hosts (host={host!r})")
    return _real_getaddrinfo(host, *args, **kwargs)


@pytest.fixture(autouse=True)
def _block_external_network(monkeypatch):
    monkeypatch.setattr(socket.socket, "connect", _guarded_connect)
    monkeypatch.setattr(socket.socket, "connect_ex", _guarded_connect_ex)
    monkeypatch.setattr(socket, "getaddrinfo", _guarded_getaddrinfo)


@pytest.fixture(autouse=True)
def _reset_process_limits():
    """限流与短时 KV 是进程级状态：每个用例从空开始，避免前面用例的计数让后面的登录/发码吃 429。"""
    reset_rate_limits_for_tests()
    reset_ephemeral_kv_for_tests()
    yield
    reset_rate_limits_for_tests()
    reset_ephemeral_kv_for_tests()


@pytest.fixture(autouse=True)
def _isolate_config_dir(tmp_path):
    cfg = tmp_path / "zhange-config"
    cfg.mkdir()
    set_config_dir_for_tests(cfg)
    get_settings.cache_clear()
    yield
    set_config_dir_for_tests(None)
    get_settings.cache_clear()


@pytest.fixture(autouse=True)
def _fast_bcrypt_for_tests(monkeypatch):
    """测试环境把新生成的 bcrypt 哈希降至最小合法 cost=4（约快 200x），不改动生产默认强度。"""
    real_gensalt = bcrypt.gensalt

    def _fast_gensalt(rounds: int = 4, prefix: bytes = b"2b") -> bytes:  # noqa: ARG001
        return real_gensalt(rounds=4, prefix=prefix)

    monkeypatch.setattr(bcrypt, "gensalt", _fast_gensalt)


@pytest.fixture(autouse=True)
def _pin_library_caches(tmp_path, monkeypatch):
    """Keep Hugging Face / pip / tempfile off the developer home directory."""
    install = tmp_path / "lib-cache-root"
    install.mkdir()
    applied = pin_library_cache_env(install=install)
    for key, value in applied.items():
        monkeypatch.setenv(key, value)
