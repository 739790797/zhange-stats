"""定时任务调度配置：config/jobs.json 的 scheduler 段。"""

from __future__ import annotations

import re
from typing import Any

from sqlalchemy.orm import Session

from app.core.file_config import read_json, write_json
from app.services.upstream_repos import (
    DEFAULT_REPO_SYNC_TIMEOUT_MINUTES,
    HOURLY_REPO_JOBS,
    MAX_REPO_SYNC_TIMEOUT_MINUTES,
    MOYU_REPOS_JOB_ID,
    REPO_ARKNIGHTS,
    REPO_SYNC_JOB_IDS,
)

SCHEDULER_CONFIG_KEY = "scheduler_jobs"
STRONGHOLD_SYNC_JOB_ID = "arknights_stronghold_sync"
GACHA_SYNC_JOB_ID = "arknights_gacha_sync"
RETIRED_ARKNIGHTS_CATALOG_JOB_ID = "arknights_catalog_sync"

JOB_IDS = (
    "steam_presence",
    "skland_checkin",
    "arknights_box_sync",
    STRONGHOLD_SYNC_JOB_ID,
    GACHA_SYNC_JOB_ID,
    "arknights_release_sync",
    "game_schedule_arknights_sync",
    "game_schedule_endfield_sync",
    "taygedo_checkin",
    "exilium_checkin",
    "kujiequ_checkin",
    "mihoyo_checkin",
    *REPO_SYNC_JOB_IDS.values(),
    MOYU_REPOS_JOB_ID,
    "tarkov_full_sync",
    "texteller_model_sync",
    "job_runs_prune",
)

UPSTREAM_REPO_JOB_IDS = (*REPO_SYNC_JOB_IDS.values(), MOYU_REPOS_JOB_ID)
_RETIRED_SCHEDULER_KEYS = frozenset(
    {
        "ror2_wiki_sync",
        "ror2_weblate_sync",
        "ror2_lang_sync",
        "minecraft_presence",
        "minecraft_rcon_perf",
        RETIRED_ARKNIGHTS_CATALOG_JOB_ID,
        "tarkov_overlay_repo_sync",
    }
)

ARKNIGHTS_REPO_JOB_ID = REPO_SYNC_JOB_IDS[REPO_ARKNIGHTS]
INTERVAL_JOB_IDS = frozenset({"steam_presence", STRONGHOLD_SYNC_JOB_ID, GACHA_SYNC_JOB_ID, *HOURLY_REPO_JOBS})


def _clamp_hour(value: Any) -> int:
    try:
        return max(0, min(23, int(value)))
    except (TypeError, ValueError):
        return 0


def _clamp_minute(value: Any) -> int:
    try:
        return max(0, min(59, int(value)))
    except (TypeError, ValueError):
        return 0


def _clamp_interval(value: Any, default: int = 3) -> int:
    try:
        return max(1, int(value))
    except (TypeError, ValueError):
        return default


def _clamp_repo_sync_timeout(value: Any, default: int = DEFAULT_REPO_SYNC_TIMEOUT_MINUTES) -> int:
    try:
        return max(1, min(MAX_REPO_SYNC_TIMEOUT_MINUTES, int(value)))
    except (TypeError, ValueError):
        return default


def _code_defaults() -> dict[str, dict[str, Any]]:
    return {
        "steam_presence": {"enabled": True, "interval_minutes": 3},
        "skland_checkin": {"enabled": True, "hour": 0, "minute": 1},
        STRONGHOLD_SYNC_JOB_ID: {
            "enabled": True,
            "interval_minutes": 30,
            "active_interval_minutes": 10,
            "activity_ids": [],
        },
        GACHA_SYNC_JOB_ID: {"enabled": True, "interval_minutes": 60},
        "arknights_box_sync": {"enabled": True, "hour": 0, "minute": 20},
        "arknights_release_sync": {"enabled": True, "hour": 4, "minute": 15},
        "game_schedule_arknights_sync": {"enabled": True, "hour": 5, "minute": 0},
        "game_schedule_endfield_sync": {"enabled": True, "hour": 5, "minute": 0},
        **{
            job_id: {
                "enabled": True,
                "hour": 3,
                "minute": 50,
                "timeout_minutes": DEFAULT_REPO_SYNC_TIMEOUT_MINUTES,
            }
            for job_id in UPSTREAM_REPO_JOB_IDS
            if job_id not in HOURLY_REPO_JOBS
        },
        **{
            job_id: {
                "enabled": True,
                "interval_minutes": 60,
                "timeout_minutes": DEFAULT_REPO_SYNC_TIMEOUT_MINUTES,
            }
            for job_id in HOURLY_REPO_JOBS
        },
        "tarkov_full_sync": {"enabled": True, "hour": 4, "minute": 25},
        MOYU_REPOS_JOB_ID: {
            "enabled": True,
            "hour": 4,
            "minute": 40,
            "timeout_minutes": DEFAULT_REPO_SYNC_TIMEOUT_MINUTES,
        },
        "texteller_model_sync": {"enabled": True, "hour": 4, "minute": 50},
        "taygedo_checkin": {"enabled": True, "hour": 0, "minute": 1},
        "exilium_checkin": {"enabled": True, "hour": 0, "minute": 1},
        "kujiequ_checkin": {"enabled": True, "hour": 0, "minute": 1},
        "mihoyo_checkin": {"enabled": True, "hour": 0, "minute": 1},
        "job_runs_prune": {"enabled": True, "hour": 3, "minute": 30, "retention_days": 90},
    }


def _clamp_retention_days(value: Any, default: int = 90) -> int:
    try:
        return max(7, min(3650, int(value)))
    except (TypeError, ValueError):
        return default


def _normalize_job(job_id: str, raw: dict[str, Any], fallback: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {
        "enabled": bool(raw.get("enabled", fallback.get("enabled", False))),
    }
    if job_id == STRONGHOLD_SYNC_JOB_ID:
        interval = _clamp_interval(raw.get("interval_minutes", fallback.get("interval_minutes")), 30)
        out["interval_minutes"] = min(1440, max(5, interval))
        active = _clamp_interval(raw.get("active_interval_minutes", fallback.get("active_interval_minutes")), 10)
        out["active_interval_minutes"] = min(out["interval_minutes"], max(5, active))
        ids = raw.get("activity_ids", fallback.get("activity_ids", []))
        out["activity_ids"] = (
            list(
                dict.fromkeys(
                    uid for uid in ids if isinstance(uid, str) and re.fullmatch(r"[a-z0-9][a-z0-9_.-]{0,63}", uid)
                )
            )[:8]
            if isinstance(ids, list)
            else []
        )
    elif job_id == GACHA_SYNC_JOB_ID:
        interval = _clamp_interval(raw.get("interval_minutes", fallback.get("interval_minutes")), 60)
        out["interval_minutes"] = min(1440, max(5, interval))
    elif job_id in INTERVAL_JOB_IDS:
        default = int(fallback.get("interval_minutes", 1))
        out["interval_minutes"] = _clamp_interval(
            raw.get("interval_minutes", fallback.get("interval_minutes", default)),
            default,
        )
    else:
        out["hour"] = _clamp_hour(raw.get("hour", fallback.get("hour", 0)))
        out["minute"] = _clamp_minute(raw.get("minute", fallback.get("minute", 0)))
    if job_id in UPSTREAM_REPO_JOB_IDS:
        out["timeout_minutes"] = _clamp_repo_sync_timeout(
            raw.get(
                "timeout_minutes",
                fallback.get("timeout_minutes", DEFAULT_REPO_SYNC_TIMEOUT_MINUTES),
            )
        )
    if job_id == "job_runs_prune":
        out["retention_days"] = _clamp_retention_days(
            raw.get("retention_days", fallback.get("retention_days", 90)),
            90,
        )
    return out


def load_scheduler_config(_db: Session | None = None) -> dict[str, dict[str, Any]]:
    base = _code_defaults()
    blob = read_json("jobs") or {}
    scheduler = blob.get("scheduler")
    retired_settings = False
    if isinstance(scheduler, dict):
        cleaned_scheduler = {key: value for key, value in scheduler.items() if key not in _RETIRED_SCHEDULER_KEYS}
        if len(cleaned_scheduler) != len(scheduler):
            blob = {**blob, "scheduler": cleaned_scheduler}
            retired_settings = True
    cleaned_blob = {key: value for key, value in blob.items() if key not in _RETIRED_SCHEDULER_KEYS}
    if len(cleaned_blob) != len(blob):
        blob = cleaned_blob
        retired_settings = True
    if retired_settings:
        write_json("jobs", blob)
    stored = blob.get("scheduler") if isinstance(blob.get("scheduler"), dict) else blob
    if not isinstance(stored, dict):
        return {jid: dict(base[jid]) for jid in JOB_IDS}

    out: dict[str, dict[str, Any]] = {}
    for jid in JOB_IDS:
        fallback = base[jid]
        item = stored.get(jid)
        if not isinstance(item, dict) and jid in UPSTREAM_REPO_JOB_IDS:
            item = stored.get("upstream_repos_sync")
        if not isinstance(item, dict) and jid in (
            "game_schedule_arknights_sync",
            "game_schedule_endfield_sync",
        ):
            legacy = stored.get("game_schedule_sync")
            if isinstance(legacy, dict):
                item = legacy
        if isinstance(item, dict):
            out[jid] = _normalize_job(jid, item, fallback)
        else:
            out[jid] = dict(fallback)
    return out


def save_scheduler_config(
    _db: Session | None,
    payload: dict[str, Any],
    *,
    commit: bool = True,
) -> dict[str, dict[str, Any]]:
    current = load_scheduler_config(_db)
    jobs_in = payload.get("jobs") if isinstance(payload.get("jobs"), dict) else payload
    if not isinstance(jobs_in, dict):
        jobs_in = {}

    next_cfg: dict[str, dict[str, Any]] = {}
    for jid in JOB_IDS:
        fallback = current[jid]
        item = jobs_in.get(jid)
        if isinstance(item, dict):
            next_cfg[jid] = _normalize_job(jid, item, fallback)
        else:
            next_cfg[jid] = dict(fallback)

    blob = read_json("jobs") or {}
    blob["scheduler"] = next_cfg
    write_json("jobs", blob)
    return next_cfg
