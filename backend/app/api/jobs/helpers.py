from __future__ import annotations

from datetime import datetime
from typing import Any

from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from app.api.jobs.catalog import JOB_CATALOG
from app.api.jobs.schemas import ExecutorOut, ScheduledJobLastRunOut, ScheduledJobOut, ScheduledJobsOut
from app.core.timeutil import BEIJING, now_naive
from app.models.job_run import JobRun
from app.services.checkin.registry import get_checkin_adapters
from app.services.integrations_config import get_steam_api_key
from app.services.job_runs_prune import STALE_RUNNING_AFTER
from app.services.job_run_progress import category_for_job
from app.services.platform_features import JOB_FEATURE_IDS, is_feature_enabled
from app.services.scheduler_config import (
    DEFAULT_REPO_SYNC_TIMEOUT_MINUTES,
    GACHA_SYNC_JOB_ID,
    UPSTREAM_REPO_JOB_IDS,
    load_scheduler_config,
)
from app.services.scheduler_runtime import APP_EXECUTOR_ID, APP_EXECUTOR_NAME


def _fmt_dt(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=BEIJING)
    else:
        value = value.astimezone(BEIJING)
    return value.strftime("%Y-%m-%d %H:%M:%S")


def _describe_trigger(trigger: Any) -> tuple[str, str]:
    if isinstance(trigger, CronTrigger):
        fields = {f.name: str(f) for f in trigger.fields if f.name in {"hour", "minute", "day", "day_of_week", "month"}}
        hour = fields.get("hour", "*")
        minute = fields.get("minute", "*")
        if hour.isdigit() and minute.isdigit():
            schedule = f"每天 {int(hour):02d}:{int(minute):02d}"
        else:
            schedule = f"cron hour={hour} minute={minute}"
        tz = getattr(trigger, "timezone", None)
        if tz is not None:
            schedule += f"（{getattr(tz, 'key', tz)}）"
        return "cron", schedule
    if isinstance(trigger, IntervalTrigger):
        seconds = int(trigger.interval.total_seconds())
        if seconds % 3600 == 0:
            schedule = f"每 {seconds // 3600} 小时"
        elif seconds % 60 == 0:
            schedule = f"每 {seconds // 60} 分钟"
        else:
            schedule = f"每 {seconds} 秒"
        return "interval", schedule
    return type(trigger).__name__.replace("Trigger", "").lower() or "unknown", str(trigger)


def _last_runs_by_key(db: Session, keys: list[str]) -> dict[str, JobRun]:
    out: dict[str, JobRun] = {}
    for key in dict.fromkeys(keys):
        row = db.scalars(
            select(JobRun).where(JobRun.job_key == key).order_by(desc(JobRun.started_at), desc(JobRun.id)).limit(1)
        ).first()
        if row is not None:
            out[key] = row
    return out


def _job_has_running_run(db: Session, job_id: str) -> bool:
    return (
        db.scalars(
            select(JobRun.id)
            .where(
                JobRun.job_key == job_id,
                JobRun.status.in_(("queued", "running")),
                JobRun.started_at >= now_naive() - STALE_RUNNING_AFTER,
            )
            .limit(1)
        ).first()
        is not None
    )


def _checkin_log_model(platform: str):
    adapter = get_checkin_adapters().get(platform)
    return adapter.log_model if adapter is not None else None


def _bind_model(platform: str):
    adapter = get_checkin_adapters().get(platform)
    return adapter.bind_model if adapter is not None else None


def _member_label(member) -> str:
    user = getattr(member, "user", None)
    if user is not None:
        return user.display_name or user.email or user.username or f"user#{user.id}"
    return member.nickname or f"member#{member.id}"


def _build_jobs_response(db: Session) -> ScheduledJobsOut:
    from app.main import scheduler

    cfg = load_scheduler_config(db)
    steam_key = get_steam_api_key(db)
    running = bool(scheduler.running)
    registered = {job.id: job for job in scheduler.get_jobs()}
    lasts = _last_runs_by_key(db, [m["id"] for m in JOB_CATALOG])

    items: list[ScheduledJobOut] = []
    for meta in JOB_CATALOG:
        job_id = str(meta["id"])
        job = registered.get(job_id)
        job_cfg = cfg.get(job_id) or {}
        trigger_type = None
        schedule = None
        next_run_at = None
        if job is not None:
            trigger_type, schedule = _describe_trigger(job.trigger)
            next_run_at = _fmt_dt(job.next_run_time)

        kind = str(meta.get("kind") or "cron")
        platform = str(meta.get("platform") or "") or None
        feature_id = JOB_FEATURE_IDS.get(job_id)
        enabled = is_feature_enabled(db, feature_id) if feature_id else bool(job_cfg.get("enabled"))
        if job_id == "steam_presence" and enabled and not steam_key:
            pass
        elif kind == "user_schedule":
            trigger_type = "interval"
            schedule = "按用户设定 · 每分钟巡检"

        last = lasts.get(job_id)
        last_out = None
        if last is not None:
            last_out = ScheduledJobLastRunOut(
                status=last.status,
                started_at=_fmt_dt(last.started_at),
                finished_at=_fmt_dt(last.finished_at),
                message=(last.message or "")[:300] or None,
            )

        hour_out = None
        minute_out = None
        interval_out = None
        timeout_out = None
        if job_id in UPSTREAM_REPO_JOB_IDS:
            timeout_out = int(job_cfg.get("timeout_minutes") or DEFAULT_REPO_SYNC_TIMEOUT_MINUTES)
        if kind == "interval":
            default = 3 if job_id == "steam_presence" else 1
            interval_out = int(job_cfg.get("interval_minutes") or default)
            if (active_interval := job_cfg.get("active_interval_minutes")) is not None:
                trigger_type = "interval"
                schedule = f"按角色同步 · 普通 {interval_out} 分钟 / 活跃 {active_interval} 分钟"
            elif job_id == GACHA_SYNC_JOB_ID:
                schedule = f"每分钟巡检 · 同一角色每 {interval_out} 分钟同步"
        elif kind == "cron":
            hour_out = int(job_cfg.get("hour", 0))
            minute_out = int(job_cfg.get("minute", 0))

        items.append(
            ScheduledJobOut(
                id=job_id,
                name=str(meta["name"]),
                description=str(meta.get("description") or ""),
                kind=kind,
                platform=platform,
                sync_category=meta.get("sync_category") or category_for_job(job_id),
                cli_command=(f"python -m app.cli run-job {job_id}" if category_for_job(job_id) is not None else None),
                executor_id=APP_EXECUTOR_ID,
                registered=job is not None,
                scheduler_running=running,
                trigger_type=trigger_type,
                schedule=schedule,
                next_run_at=next_run_at,
                config_enabled=enabled,
                interval_minutes=interval_out,
                active_interval_minutes=job_cfg.get("active_interval_minutes"),
                timeout_minutes=timeout_out,
                hour=hour_out,
                minute=minute_out,
                last_run=last_out,
            )
        )

    known = {m["id"] for m in JOB_CATALOG}
    for job_id, job in registered.items():
        if job_id in known:
            continue
        trigger_type, schedule = _describe_trigger(job.trigger)
        items.append(
            ScheduledJobOut(
                id=job_id,
                name=job_id,
                description="未登记的任务",
                kind="unknown",
                executor_id=APP_EXECUTOR_ID,
                registered=True,
                scheduler_running=running,
                trigger_type=trigger_type,
                schedule=schedule,
                next_run_at=_fmt_dt(job.next_run_time),
                config_enabled=None,
                last_run=None,
            )
        )

    platforms = [ExecutorOut(id=str(m["platform"]), name=str(m["name"])) for m in JOB_CATALOG if m.get("platform")]

    return ScheduledJobsOut(
        scheduler_running=running,
        timezone=getattr(BEIJING, "key", None) or "Asia/Shanghai",
        platforms=platforms,
        executors=[ExecutorOut(id=APP_EXECUTOR_ID, name=APP_EXECUTOR_NAME)],
        jobs=items,
    )
