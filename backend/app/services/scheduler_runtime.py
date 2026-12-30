"""APScheduler 任务注册 / 热重载（供 lifespan 与管理端共用）。"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from functools import partial

from datetime import datetime

from apscheduler.schedulers.background import BackgroundScheduler
from sqlalchemy.orm import Session

from app.core.biz_logging import wrap_scheduled_job
from app.core.timeutil import BEIJING
from app.services.skland.arknights_box_compare import (
    box_sync_job_wrapper as arknights_box_sync_job_wrapper,
)
from app.services.skland.arknights_releases import RELEASE_JOB_KEY, operator_release_sync_job
from app.services.game_schedule import (
    game_schedule_arknights_sync_job_wrapper as game_schedule_arknights_sync_job_wrapper,
    game_schedule_endfield_sync_job_wrapper as game_schedule_endfield_sync_job_wrapper,
)
from app.services.checkin.orchestrator import checkin_job_wrapper
from app.services.checkin.registry import get_checkin_adapters
from app.services.integrations_config import get_steam_api_key
from app.services.job_runs_prune import prune_job_wrapper
from app.services.job_run_progress import category_for_job
from app.services.job_runner import scheduled_sync_job
from app.services.job_shutdown import ScheduledExecutor
from app.services.platform_features import JOB_FEATURE_IDS, is_feature_enabled
from app.services.scheduler_config import (
    GACHA_SYNC_JOB_ID,
    JOB_IDS,
    RETIRED_ARKNIGHTS_CATALOG_JOB_ID,
    STRONGHOLD_SYNC_JOB_ID,
    load_scheduler_config,
)
from app.services.steam.poller import poll_job_wrapper
from app.services.articles.texteller import model_sync_job as texteller_model_sync_job
from app.services.skland.arknights_gacha_sync import gacha_sync_job_wrapper
from app.services.skland.stronghold_sync import stronghold_sync_job, stronghold_sync_job_wrapper
from app.services.upstream_repos import (
    HOURLY_REPO_JOBS,
    MOYU_REPOS_JOB_ID,
    REPO_SYNC_JOB_IDS,
    moyu_repos_sync_job,
    upstream_repo_sync_job,
)
from app.services.tarkov.sync import full_sync_job_wrapper as tarkov_full_sync_job_wrapper

from app.services.checkin.queue import CHECKIN_QUEUE_WINDOW_MINUTES

logger = logging.getLogger("zhange.scheduler")

CHECKIN_MISFIRE_GRACE_SECONDS = CHECKIN_QUEUE_WINDOW_MINUTES * 60
# 每日 cron：进程忙或刚重启错过触发点，10 分钟内补跑一次；积压多次只跑一次
SYSTEM_CRON_MISFIRE_GRACE_SECONDS = 600

_SCHEDULER_LOCK = threading.Lock()
_MANUAL_TRIGGER_LOCKS: dict[str, threading.Lock] = {job_id: threading.Lock() for job_id in JOB_IDS}

APP_EXECUTOR_ID = "app"
APP_EXECUTOR_NAME = "战鸽应用"

_CHECKIN_ADAPTERS_BY_JOB = {a.job_key: a for a in get_checkin_adapters().values()}

CHECKIN_JOB_IDS = tuple(_CHECKIN_ADAPTERS_BY_JOB)

CHECKIN_DUE_HANDLERS: dict[str, Callable[[], bool]] = {
    job_id: partial(checkin_job_wrapper, adapter, due_only=True) for job_id, adapter in _CHECKIN_ADAPTERS_BY_JOB.items()
}

CHECKIN_MANUAL_HANDLERS: dict[str, Callable[..., bool]] = {
    job_id: partial(checkin_job_wrapper, adapter) for job_id, adapter in _CHECKIN_ADAPTERS_BY_JOB.items()
}

SYSTEM_CRON_HANDLERS: dict[str, Callable[[], None]] = {
    "arknights_box_sync": arknights_box_sync_job_wrapper,
    RELEASE_JOB_KEY: operator_release_sync_job,
    **{job_id: partial(upstream_repo_sync_job, repo_id) for repo_id, job_id in REPO_SYNC_JOB_IDS.items()},
    MOYU_REPOS_JOB_ID: moyu_repos_sync_job,
    "game_schedule_arknights_sync": game_schedule_arknights_sync_job_wrapper,
    "game_schedule_endfield_sync": game_schedule_endfield_sync_job_wrapper,
    "tarkov_full_sync": tarkov_full_sync_job_wrapper,
    "texteller_model_sync": texteller_model_sync_job,
    "job_runs_prune": prune_job_wrapper,
}

CRON_JOB_HANDLERS = {
    **CHECKIN_DUE_HANDLERS,
    **SYSTEM_CRON_HANDLERS,
}


class ApplicationScheduler(BackgroundScheduler):
    def __init__(self, *, workers: int = 10):
        self.jobs_executor = ScheduledExecutor(workers)
        super().__init__(executors={"default": self.jobs_executor})

    def stop_before(self, deadline: float) -> None:
        # Block registration/start races before stopping the scheduler's submission loop.
        self.jobs_executor.stopping.set()
        with _SCHEDULER_LOCK:
            if self.running:
                self.shutdown(wait=False)
        self.jobs_executor.drain(deadline)


def _job_feature_allowed(db: Session, job_id: str) -> bool:
    feature_id = JOB_FEATURE_IDS.get(job_id)
    if feature_id is None:
        return True
    return is_feature_enabled(db, feature_id)


def resolve_job_callable(
    job_id: str,
    db: Session,
    *,
    member_id: int | None = None,
) -> Callable[[], None]:
    """解析手动触发入口（签到默认跑全部 auto 用户，可指定 member_id）。"""
    if not _job_feature_allowed(db, job_id):
        raise RuntimeError("该任务所属功能未启用")
    if job_id == "steam_presence":
        return wrap_scheduled_job(job_id, poll_job_wrapper)
    if job_id == STRONGHOLD_SYNC_JOB_ID:
        return wrap_scheduled_job(job_id, stronghold_sync_job_wrapper)
    if job_id == GACHA_SYNC_JOB_ID:
        return wrap_scheduled_job(job_id, partial(gacha_sync_job_wrapper, force=True))
    if job_id in CHECKIN_MANUAL_HANDLERS:
        handler = CHECKIN_MANUAL_HANDLERS[job_id]

        def _run() -> None:
            handler(due_only=False, member_id=member_id)

        return wrap_scheduled_job(job_id, _run)
    handler = SYSTEM_CRON_HANDLERS.get(job_id)
    if handler is None:
        raise KeyError(job_id)
    return wrap_scheduled_job(job_id, handler)


def resolve_sync_job_handler(job_id: str, db: Session) -> Callable[[], object]:
    """Resolve one of the categorized sync tasks without wrapping its runner."""
    if category_for_job(job_id) is None:
        raise KeyError(job_id)
    if not _job_feature_allowed(db, job_id):
        raise RuntimeError("该任务所属功能未启用")
    if job_id == STRONGHOLD_SYNC_JOB_ID:
        return stronghold_sync_job
    handler = SYSTEM_CRON_HANDLERS.get(job_id)
    if handler is None:
        raise KeyError(job_id)
    return handler


def _scheduled_job_entrypoint(job_id: str, handler: Callable[[], object]):
    if category_for_job(job_id) is not None:
        return lambda: scheduled_sync_job(job_id, handler)
    return wrap_scheduled_job(job_id, handler)


def try_acquire_manual_trigger(job_id: str) -> bool:
    lock = _MANUAL_TRIGGER_LOCKS.get(job_id)
    if lock is None:
        return False
    return lock.acquire(blocking=False)


def release_manual_trigger(job_id: str) -> None:
    lock = _MANUAL_TRIGGER_LOCKS.get(job_id)
    if lock is None:
        return
    try:
        lock.release()
    except RuntimeError:
        pass


def _remove_job(scheduler: BackgroundScheduler, job_id: str) -> None:
    try:
        scheduler.remove_job(job_id)
    except Exception:  # noqa: BLE001 — job 可能不存在
        pass


def register_scheduler_jobs(
    scheduler: BackgroundScheduler,
    db: Session,
    *,
    run_steam_once: bool = False,
) -> bool:
    """按 DB/env 配置与平台功能开关注册任务。返回是否至少注册了一个任务。"""
    cfg = load_scheduler_config(db)
    steam_key = get_steam_api_key(db)
    started = False

    with _SCHEDULER_LOCK:
        if isinstance(scheduler, ApplicationScheduler) and scheduler.jobs_executor.stopping.is_set():
            return False
        for job_id in (*JOB_IDS, RETIRED_ARKNIGHTS_CATALOG_JOB_ID):
            _remove_job(scheduler, job_id)

        steam_cfg = cfg.get("steam_presence") or {}
        interval = max(1, int(steam_cfg.get("interval_minutes") or 3))

        # 是否注册只认平台功能开关；interval/cron 时刻仍读 scheduler_jobs
        if _job_feature_allowed(db, "steam_presence") and steam_key:
            steam_job: dict = {
                "id": "steam_presence",
                "replace_existing": True,
                "max_instances": 1,
            }
            if run_steam_once:
                steam_job["next_run_time"] = datetime.now(tz=BEIJING)
            scheduler.add_job(
                wrap_scheduled_job("steam_presence", poll_job_wrapper, quiet=True),
                "interval",
                minutes=interval,
                **steam_job,
            )
            started = True

        if _job_feature_allowed(db, STRONGHOLD_SYNC_JOB_ID):
            scheduler.add_job(
                wrap_scheduled_job(STRONGHOLD_SYNC_JOB_ID, stronghold_sync_job_wrapper, quiet=True),
                "interval",
                minutes=1,
                id=STRONGHOLD_SYNC_JOB_ID,
                replace_existing=True,
                max_instances=1,
                coalesce=True,
            )
            started = True

        if _job_feature_allowed(db, GACHA_SYNC_JOB_ID):
            scheduler.add_job(
                wrap_scheduled_job(GACHA_SYNC_JOB_ID, gacha_sync_job_wrapper, quiet=True),
                "interval",
                minutes=1,
                id=GACHA_SYNC_JOB_ID,
                replace_existing=True,
                max_instances=1,
                coalesce=True,
            )
            started = True

        # 平台签到：功能开启时每分钟巡检（用户 auto_checkin + HH:MM）
        for job_id, func in CHECKIN_DUE_HANDLERS.items():
            if not _job_feature_allowed(db, job_id):
                continue
            scheduler.add_job(
                wrap_scheduled_job(job_id, func, quiet=True),
                "interval",
                minutes=1,
                id=job_id,
                replace_existing=True,
                max_instances=1,
                coalesce=True,
                misfire_grace_time=CHECKIN_MISFIRE_GRACE_SECONDS,
            )
            started = True

        for job_id, func in SYSTEM_CRON_HANDLERS.items():
            if not _job_feature_allowed(db, job_id):
                continue
            job_cfg = cfg.get(job_id) or {}
            # 维护任务默认可跑；scheduler_jobs.job_runs_prune.enabled=false 可关闭
            if job_id == "job_runs_prune" and job_cfg.get("enabled") is False:
                continue
            if repo_id := HOURLY_REPO_JOBS.get(job_id):
                interval = max(1, int(job_cfg.get("interval_minutes") or 60))
                trigger, timing = "interval", {"minutes": interval}
                func = partial(upstream_repo_sync_job, repo_id, check_remote=True)
            else:
                hour = max(0, min(23, int(job_cfg.get("hour", 0))))
                minute = max(0, min(59, int(job_cfg.get("minute", 0))))
                trigger, timing = "cron", {"hour": hour, "minute": minute}
            scheduler.add_job(
                _scheduled_job_entrypoint(job_id, func),
                trigger,
                **timing,
                timezone=BEIJING,
                id=job_id,
                replace_existing=True,
                max_instances=1,
                coalesce=True,
                misfire_grace_time=SYSTEM_CRON_MISFIRE_GRACE_SECONDS,
            )
            started = True

        if started and not scheduler.running:

            def _start_scheduler() -> None:
                with _SCHEDULER_LOCK:
                    if isinstance(scheduler, ApplicationScheduler) and scheduler.jobs_executor.stopping.is_set():
                        return
                    if not scheduler.running:
                        scheduler.start()

            threading.Thread(
                target=_start_scheduler,
                name="apscheduler-start",
                daemon=True,
            ).start()

    return started
