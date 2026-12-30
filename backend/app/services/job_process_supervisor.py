"""Launch and supervise CLI child processes for manually triggered sync jobs."""

from __future__ import annotations

import json
import logging
import os
import signal
import subprocess
import sys
import threading
import time
from queue import Empty, Full, Queue
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from collections.abc import Callable

from app.core.database import SessionLocal
from app.core.timeutil import now_naive, to_naive
from app.models.job_run import JobRun
from app.services.job_shutdown import remaining, shutdown_group
from app.services.job_run_logs import JobRunLogEvent, append_job_run_logs
from app.services.job_run_progress import finish_manual_job_run, write_job_run

logger = logging.getLogger("zhange.job_process")
_LOCK = threading.Lock()
_PROCESSES: dict[int, "ManagedSyncProcess"] = {}
_STOPPING = threading.Event()
_BACKEND_ROOT = Path(__file__).resolve().parents[2]
_MAX_OUTPUT_QUEUE = 1000
_MAX_PROCESS_RUNTIME_SEC = 2 * 60 * 60.0
_GRANDCHILD_DRAIN_TIMEOUT_SEC = 2.0


@dataclass
class ManagedSyncProcess:
    job_id: str
    run_id: int
    process: subprocess.Popen[str]
    monitor: threading.Thread | None = None
    on_finish: Callable[[], None] | None = None


def _platform_process_options(os_name: str) -> dict[str, object]:
    if os_name == "nt":
        return {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
    return {"start_new_session": True}


def _parse_log_line(raw: str) -> JobRunLogEvent:
    try:
        payload = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        payload = None
    if isinstance(payload, dict):
        level = str(payload.get("level") or "INFO").upper()
        logger_name = str(payload.get("logger") or "zhange.cli")
        message = str(payload.get("message") or "")
        raw_ts = str(payload.get("ts") or "")
        try:
            created_at = datetime.fromisoformat(raw_ts)
            created_at = to_naive(created_at)
        except ValueError:
            created_at = now_naive()
    else:
        level = "INFO"
        logger_name = "zhange.cli"
        message = raw.rstrip("\r\n")
        created_at = now_naive()
    if level not in {"INFO", "WARNING", "ERROR", "CRITICAL"}:
        level = "INFO"
    return JobRunLogEvent(
        level=level,
        logger=logger_name,
        message=message,
        created_at=created_at,
    )


def _read_run_state(run_id: int) -> tuple[str | None, str | None]:
    db = SessionLocal()
    try:
        row = db.get(JobRun, run_id)
        return (row.status, row.message) if row else (None, None)
    finally:
        db.close()


def _finalize_child(job_id: str, run_id: int, return_code: int) -> None:
    status, message = _read_run_state(run_id)
    if status not in {"queued", "running"}:
        return
    if _STOPPING.is_set():
        write_job_run(
            run_id,
            job_id,
            status="error",
            message="服务关闭，任务已中断",
            stats={"phase": "error", "result": {"summary": "服务关闭，任务已中断"}},
            finished=True,
        )
    elif return_code == 0:
        finish_manual_job_run(run_id, job_id)
    else:
        detail = f"同步命令退出，代码 {return_code}"
        write_job_run(
            run_id,
            job_id,
            status="error",
            message=detail if not message else f"{message[:350]}；{detail}",
            stats={"phase": "error", "result": {"summary": detail}},
            finished=True,
        )


def _enqueue_bounded_output(
    output: Queue[str | None],
    stop_reading: threading.Event,
    item: str | None,
) -> None:
    while not stop_reading.is_set():
        try:
            output.put(item, timeout=0.25)
            return
        except Full:
            if item is None:
                try:
                    output.get_nowait()
                except Empty:
                    pass
            continue
    if item is None:
        try:
            output.put_nowait(None)
        except Full:
            pass


def _read_process_stdout(
    process: subprocess.Popen[str],
    output: Queue[str | None],
    stop_reading: threading.Event,
) -> None:
    try:
        if process.stdout is not None:
            for line in process.stdout:
                if stop_reading.is_set():
                    break
                _enqueue_bounded_output(output, stop_reading, line)
    except (OSError, ValueError):
        pass
    finally:
        _enqueue_bounded_output(output, stop_reading, None)


def _drain_monitored_output(
    entry: ManagedSyncProcess,
    output: Queue[str | None],
    stop_reading: threading.Event,
    started_at: float,
) -> bool:
    process = entry.process
    events: list[JobRunLogEvent] = []
    stream_finished = False
    timed_out = False
    exited_at: float | None = None
    while not stream_finished:
        try:
            line = output.get(timeout=0.25)
        except Empty:
            line = ""
        if line is None:
            stream_finished = True
        elif line:
            event = _parse_log_line(line)
            if event.message:
                events.append(event)
        if events and (len(events) >= 25 or stream_finished or not line):
            append_job_run_logs(entry.run_id, events)
            events = []
        if stream_finished:
            break
        now = time.monotonic()
        if process.poll() is not None:
            if exited_at is None:
                exited_at = now
            elif now - exited_at >= _GRANDCHILD_DRAIN_TIMEOUT_SEC:
                logger.warning(
                    "sync child exited but stdout remained open (grandchild pipe?); stopping reader run_id=%s",
                    entry.run_id,
                )
                stop_reading.set()
                break
        elif now - started_at > _MAX_PROCESS_RUNTIME_SEC:
            timed_out = True
            stop_reading.set()
            logger.error(
                "sync process timed out after %.0fs job_id=%s run_id=%s",
                _MAX_PROCESS_RUNTIME_SEC,
                entry.job_id,
                entry.run_id,
            )
            _terminate_process(process, timeout=2)
            break
    if events:
        append_job_run_logs(entry.run_id, events)
    return timed_out


def _monitor_process(entry: ManagedSyncProcess) -> None:
    process = entry.process
    output: Queue[str | None] = Queue(maxsize=_MAX_OUTPUT_QUEUE)
    stop_reading = threading.Event()
    reader = threading.Thread(
        target=_read_process_stdout,
        args=(process, output, stop_reading),
        name=f"sync-process-output-{entry.run_id}",
        daemon=True,
    )
    reader_started = False
    started_at = time.monotonic()
    try:
        reader.start()
        reader_started = True
        timed_out = _drain_monitored_output(entry, output, stop_reading, started_at)
        if timed_out:
            write_job_run(
                entry.run_id,
                entry.job_id,
                status="error",
                message="同步进程执行超时，已强制终止",
                stats={"phase": "error", "result": {"summary": "同步进程执行超时，已强制终止"}},
                finished=True,
            )
        else:
            return_code = process.wait()
            _finalize_child(entry.job_id, entry.run_id, return_code)
    except Exception as exc:  # noqa: BLE001
        logger.exception(
            "sync process monitor failed job_id=%s run_id=%s",
            entry.job_id,
            entry.run_id,
        )
        stop_reading.set()
        _terminate_process(process, timeout=2)
        write_job_run(
            entry.run_id,
            entry.job_id,
            status="error",
            message=f"无法读取同步进程输出：{exc}"[:500],
            stats={"phase": "error"},
            finished=True,
        )
    finally:
        stop_reading.set()
        if process.poll() is None:
            _terminate_process(process, timeout=2)
        with _LOCK:
            _PROCESSES.pop(entry.run_id, None)
        if entry.on_finish is not None:
            try:
                entry.on_finish()
            except Exception:  # noqa: BLE001
                logger.exception("sync process completion callback failed run_id=%s", entry.run_id)
        if reader_started:
            reader.join(timeout=1)
        # 若孙进程仍占着 stdout 管道，reader 阻塞在 readline 内；此时调用 stdout.close() 会死锁。
        if process.stdout is not None and not (reader_started and reader.is_alive()):
            try:
                process.stdout.close()
            except OSError:
                pass


def launch_sync_job_process(
    job_id: str,
    run_id: int,
    *,
    on_finish: Callable[[], None] | None = None,
) -> None:
    """Start the same Python CLI used by operators, without invoking a shell."""
    command = [
        sys.executable,
        "-u",
        "-m",
        "app.cli",
        "run-job",
        job_id,
        "--run-id",
        str(run_id),
        "--json-events",
    ]
    options: dict[str, object] = {
        "args": command,
        "shell": False,
        "cwd": _BACKEND_ROOT,
        # The parent decodes this pipe as UTF-8. On Windows Python may otherwise
        # encode redirected stdout using the active locale code page.
        "env": {**os.environ, "PYTHONIOENCODING": "utf-8:replace"},
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.STDOUT,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
        "bufsize": 1,
    }
    options.update(_platform_process_options(os.name))
    with _LOCK:
        if _STOPPING.is_set():
            raise RuntimeError("服务正在关闭，不能启动同步任务")
        process = subprocess.Popen(**options)  # type: ignore[arg-type]
        entry = ManagedSyncProcess(job_id, run_id, process, on_finish=on_finish)
        monitor = threading.Thread(
            target=_monitor_process,
            args=(entry,),
            name=f"sync-process-monitor-{run_id}",
            daemon=True,
        )
        entry.monitor = monitor
        _PROCESSES[run_id] = entry
        try:
            monitor.start()
        except Exception:
            _PROCESSES.pop(run_id, None)
            _terminate_process(process, timeout=2)
            raise


def _terminate_process(process: subprocess.Popen[str], *, timeout: float) -> None:
    deadline = time.monotonic() + timeout
    if process.poll() is not None:
        return
    try:
        if os.name == "nt":
            process.send_signal(signal.CTRL_BREAK_EVENT)
        else:
            os.killpg(process.pid, signal.SIGTERM)
    except (OSError, ValueError):
        process.terminate()
    try:
        process.wait(timeout=remaining(deadline) / 2)
        return
    except subprocess.TimeoutExpired:
        pass
    if os.name == "nt":
        try:
            subprocess.run(
                ["taskkill", "/PID", str(process.pid), "/T", "/F"],
                check=False,
                capture_output=True,
                timeout=remaining(deadline) / 2,
            )
        except (OSError, subprocess.SubprocessError):
            process.kill()
    else:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except OSError:
            process.kill()
    try:
        process.wait(timeout=remaining(deadline))
    except subprocess.TimeoutExpired:
        logger.error("sync child did not exit after force termination pid=%s", process.pid)


def allow_sync_job_processes() -> None:
    """A fresh ASGI lifespan may start in the same interpreter after shutdown."""
    with _LOCK:
        if _PROCESSES:
            raise RuntimeError("上次同步任务仍在退出")
        _STOPPING.clear()


def stop_all_sync_job_processes(*, timeout: float = 5.0) -> None:
    """Stop all managed groups concurrently, including monitor joins in the same budget."""
    deadline = time.monotonic() + timeout
    _STOPPING.set()
    with _LOCK:
        entries = list(_PROCESSES.items())

    def stop(entry: ManagedSyncProcess) -> None:
        _terminate_process(entry.process, timeout=remaining(deadline))
        if entry.monitor is not None:
            entry.monitor.join(timeout=remaining(deadline))
            if entry.monitor.is_alive():
                logger.warning("sync monitor still exiting run_id=%s", entry.run_id)

    shutdown_group(deadline, {f"sync-{run_id}": lambda entry=entry: stop(entry) for run_id, entry in entries})
