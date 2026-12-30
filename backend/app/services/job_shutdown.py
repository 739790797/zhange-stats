"""APScheduler execution with a cooperative stop signal and bounded process shutdown."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from contextvars import ContextVar
from queue import Queue

from apscheduler.executors.base import BaseExecutor, run_job

logger = logging.getLogger("zhange.scheduler")
# Only scheduled work sees this signal. A CLI invocation has its own lifetime.
current_stop: ContextVar[threading.Event | None] = ContextVar("scheduled_stop", default=None)


def stop_requested() -> bool:
    stop = current_stop.get()
    return stop is not None and stop.is_set()


def remaining(deadline: float) -> float:
    return max(0.0, deadline - time.monotonic())


def shutdown_group(deadline: float, actions: dict[str, Callable[[], None]]) -> None:
    """Start every independent cleanup, even if a sibling stalls or raises."""

    def run(name: str, action: Callable[[], None]) -> None:
        try:
            action()
        except Exception:
            logger.warning("shutdown failed component=%s", name, exc_info=True)

    threads = [
        threading.Thread(target=run, args=(name, fn), name=f"shutdown-{name}", daemon=True)
        for name, fn in actions.items()
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(remaining(deadline))
        if thread.is_alive():
            logger.warning("shutdown deadline exceeded component=%s", thread.name)


class ScheduledExecutor(BaseExecutor):
    """Keep APScheduler's job events and instance limits without Python's unbounded pool exit join."""

    def __init__(self, workers: int = 10) -> None:
        super().__init__()
        self.stopping = threading.Event()
        self._queue: Queue = Queue()
        self._workers = [
            threading.Thread(target=self._worker, daemon=True, name=f"scheduled-{i}") for i in range(workers)
        ]

    def start(self, scheduler, alias):
        super().start(scheduler, alias)
        for worker in self._workers:
            worker.start()

    def _do_submit_job(self, job, run_times):
        if self.stopping.is_set():
            raise RuntimeError("scheduler shutting down")
        self._queue.put((job, run_times))

    def _worker(self) -> None:
        while (entry := self._queue.get()) is not None:
            job, times = entry
            worker = threading.current_thread()
            original_name = worker.name
            worker.name = f"scheduled-{job.id}"
            token = current_stop.set(self.stopping)
            try:
                events = [] if self.stopping.is_set() else run_job(job, job._jobstore_alias, times, self._logger.name)
            except BaseException as exc:
                self._run_job_error(job.id, exc, exc.__traceback__)
            else:
                self._run_job_success(job.id, events)
            finally:
                current_stop.reset(token)
                worker.name = original_name

    def shutdown(self, wait=True):
        self.stopping.set()
        for _ in self._workers:
            self._queue.put(None)
        if wait:
            for worker in self._workers:
                worker.join()

    def drain(self, deadline: float) -> None:
        for worker in self._workers:
            if worker.is_alive():
                worker.join(remaining(deadline))
        pending = [worker.name for worker in self._workers if worker.is_alive()]
        if pending:
            logger.warning(
                "scheduled tasks interrupted workers=%s; unfinished runs will be recovered at startup", pending
            )
