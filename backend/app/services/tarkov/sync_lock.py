"""塔科夫回源单飞：整站同步（定时 / 任务管理 / 管理端）、单栏目回源与冷启动 ensure_* 共用一把跨进程写锁。

整站同步要跑几分钟；冷启动读者只短等，等不到就 503，别让线程池堆满等锁的请求。
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, ExitStack, contextmanager

from sqlalchemy.orm import Session

from app.services import job_execution_lock as locks

BUSY_MESSAGE = "数据同步中，请稍后再试"
COLD_START_WAIT_SEC = 3.0

# 普通 Lock 而非 RLock：管理端在请求线程抢锁、交给后台线程释放。
_lock = threading.Lock()
_owner = threading.local()
# 已抢到但尚未交给后台线程的唯一一组资源。_lock 直到所有资源释放后才重新可用。
_pending: ExitStack | None = None
_WRITER_KEY = "tarkov_catalog_writer"
_FULL_KEY = "tarkov_catalog_full"


class TarkovSyncBusy(Exception):
    def __init__(self, message: str = BUSY_MESSAGE):
        super().__init__(message)
        self.message = message


class TarkovSyncUnavailable(TarkovSyncBusy):
    """沿用路由拒绝语义，定时任务需区分锁服务故障与正常竞争。"""

    def __init__(self) -> None:
        super().__init__("数据同步锁不可用，请稍后再试")


def _owned() -> bool:
    return bool(getattr(_owner, "held", False))


def _enter(stack: ExitStack, key: str, *, deadline: float = 0.0) -> None:
    """复用任务锁后端，资源键独立于 CLI 已持有的 tarkov_full_sync，不重复进入该任务锁。"""
    while True:
        try:
            stack.enter_context(locks.job_execution_lock(key))
            return
        except locks.JobExecutionBusy as exc:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TarkovSyncBusy() from exc
            time.sleep(min(remaining, 0.05))
        except (locks.JobExecutionLockUnavailable, OSError) as exc:
            raise TarkovSyncUnavailable() from exc


@contextmanager
def full_slot() -> Iterator[None]:
    """整站入口先争用独立名额，已有整站同步时直接跳过，仅对栏目写入等待。"""
    with ExitStack() as stack:
        _enter(stack, _FULL_KEY)
        yield


def _reserve(*, wait: float = 0.0, full: bool = False) -> ExitStack:
    deadline = time.monotonic() + wait
    with ExitStack() as stack:
        if full:
            stack.enter_context(full_slot())
        remaining = max(0.0, deadline - time.monotonic())
        if not _lock.acquire(timeout=remaining):
            raise TarkovSyncBusy()
        stack.callback(_lock.release)
        _enter(stack, _WRITER_KEY, deadline=deadline)
        # Redis 租约过期时，同一安装根的 Web 和 CLI 仍须互斥。无 Redis 时上一步已用文件锁。
        if (locks.get_settings().REDIS_URL or "").strip():
            try:
                stack.enter_context(locks.local_file_lock(locks.runtime_root() / "job-locks" / "tarkov_catalog.guard"))
            except locks.JobExecutionBusy as exc:
                raise TarkovSyncBusy() from exc
            except OSError as exc:
                raise TarkovSyncUnavailable() from exc
        return stack.pop_all()


def _take_claim() -> ExitStack:
    global _pending
    if _pending is None:
        raise RuntimeError("尚未取得塔科夫同步锁")
    stack, _pending = _pending, None
    return stack


@contextmanager
def _run_locked(stack: ExitStack) -> Iterator[None]:
    with stack:
        _owner.held = True
        try:
            yield
        finally:
            _owner.held = False


def held() -> AbstractContextManager[None]:
    """当前线程接管已抢到的锁（可跨线程交接），退出时释放。"""
    return _run_locked(_take_claim())


def claim(*, full: bool = False) -> None:
    """非阻塞抢锁；抢到后必须由某个线程 held() 接管或 unclaim()。"""
    global _pending
    _pending = _reserve(full=full)


def unclaim() -> None:
    _take_claim().close()


@contextmanager
def exclusive(*, wait: float = 0.0) -> Iterator[None]:
    """只有当前执行线程可以嵌套进入。进程内、跨进程等待共享总预算。"""
    if _owned():
        yield
        return
    with _run_locked(_reserve(wait=wait)):
        yield


def cold_start() -> AbstractContextManager[None]:
    return exclusive(wait=COLD_START_WAIT_SEC)


def fill_once(db: Session, missing: Callable[[], bool], fill: Callable[[], object]) -> None:
    """冷启动回源：缺数据才短等锁；拿到锁先结束旧事务再看一眼，别人已补齐就不重复回源。"""
    if not missing():
        return
    with cold_start():
        # MariaDB 可重复读：不提交就看不到等锁期间别人提交的 raw。
        db.commit()
        if missing():
            fill()
