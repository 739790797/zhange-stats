"""塔科夫攻略全量回源：整站 dump 按资源发布，物品与弹药/枪械派生一同提交。"""

from __future__ import annotations

import json
import logging
import threading
import time
from collections.abc import Callable, Sequence
from typing import Any

from sqlalchemy.orm import Session

from app.core.biz_logging import log_context
from app.core.timeutil import now_naive
from app.services.tarkov import bosses as bosses_svc
from app.services.tarkov import guides as guides_svc
from app.services.tarkov import key_packs as key_packs_svc
from app.services.tarkov import sync_lock
from app.services.tarkov import tasks as tasks_svc
from app.services.tarkov import traders as traders_svc
from app.services.tarkov import upstream as upstream_svc
from app.services.tarkov.ammo import SOURCE_JSON_API
from app.services.tarkov.game_mode import (
    game_mode_scope,
    json_api_prefix,
    parse_game_mode,
    sync_modes,
)

logger = logging.getLogger(__name__)

FULL_SYNC_JOB_KEY = "tarkov_full_sync"
# 定时 / 任务管理触发时，单栏目回源或冷启动回源占着锁就等它结束，最多等这么久。
FULL_SYNC_LOCK_WAIT_SEC = 600.0
FULL_SYNC_STARTED_MESSAGE = "已开始全量同步，进度见任务管理"

_full_sync_active = threading.Event()
_full_sync_state_lock = threading.Lock()
_full_sync_started_at = 0.0
_full_sync_generation = 0


class TarkovFullSyncError(Exception):
    def __init__(self, message: str, *, domains: list[dict[str, Any]] | None = None):
        super().__init__(message)
        self.message = message
        self.domains = domains or []


def _domain_row(
    domain_id: str,
    *,
    ok: bool,
    result: dict[str, Any] | None = None,
    error: str | None = None,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    row: dict[str, Any] = {
        "id": domain_id,
        "ok": ok,
        "status": "ok" if ok else "error",
        "error": error,
        "mode": parse_game_mode(),
    }
    if result:
        row["source"] = result.get("source")
        row["synced_at"] = result.get("synced_at")
        row["upstream_at"] = result.get("upstream_at")
    else:
        row["source"] = None
        row["synced_at"] = None
        row["upstream_at"] = None
    if extra:
        row.update(extra)
    return row


def _json_note(resource: str) -> str:
    return f"json.tarkov.dev/{json_api_prefix()}/{resource}"


def _dump_result(resource: str, **counts: Any) -> dict[str, Any]:
    out = {
        "source": SOURCE_JSON_API,
        "synced_at": now_naive().isoformat(),
        "note": _json_note(resource),
    }
    out.update(counts)
    return out


def _apply_tasks(_db: Session, dump: dict[str, dict[str, Any]]) -> dict[str, Any]:
    payload = dump.get("tasks")
    if not isinstance(payload, dict) or not payload:
        raise tasks_svc.TarkovTasksError("dump 缺少 tasks")
    tasks = tasks_svc._tasks_map(payload)
    if not tasks:
        raise tasks_svc.TarkovTasksError("dump tasks 未解析到任务")
    return _dump_result("tasks", task_count=len(tasks))


def _apply_maps(_db: Session, dump: dict[str, dict[str, Any]]) -> dict[str, Any]:
    payload = dump.get("maps")
    if not isinstance(payload, dict) or not payload:
        raise bosses_svc.TarkovBossesError("dump 缺少 maps")
    maps = bosses_svc._maps_blob(payload)
    mobs = bosses_svc._mobs_blob(payload)
    if not maps or not mobs:
        raise bosses_svc.TarkovBossesError("dump maps 未解析到地图 / BOSS")
    return _dump_result("maps", boss_count=len(bosses_svc.parse_boss_rows(payload)))


def _apply_guides(_db: Session, dump: dict[str, dict[str, Any]]) -> dict[str, Any]:
    hideout_payload = dump.get("hideout")
    barters_payload = dump.get("barters")
    crafts_payload = dump.get("crafts")
    if not isinstance(hideout_payload, dict) or not hideout_payload:
        raise guides_svc.TarkovGuidesError("dump 缺少 hideout")
    if not isinstance(upstream_svc.unwrap_json_blob(barters_payload), list):
        raise guides_svc.TarkovGuidesError("dump barters 格式无效")
    if not isinstance(upstream_svc.unwrap_json_blob(crafts_payload), list):
        raise guides_svc.TarkovGuidesError("dump crafts 格式无效")
    envelope = guides_svc.assemble_guides_envelope(
        hideout_payload,
        barters_payload=barters_payload,
        crafts_payload=crafts_payload,
        locale=upstream_svc.locale_data(dump, "hideout"),
    )
    if not envelope.get("hideout"):
        raise guides_svc.TarkovGuidesError("dump hideout 为空")
    stations = guides_svc.parse_hideout_stations(envelope)
    if not stations:
        raise guides_svc.TarkovGuidesError("dump hideout 未解析到藏身处")
    return _dump_result(
        "hideout",
        station_count=len(stations),
        barter_count=len(guides_svc.parse_barters(envelope)),
        craft_count=len(guides_svc.parse_crafts(envelope)),
    )


def _apply_traders(_db: Session, dump: dict[str, dict[str, Any]]) -> dict[str, Any]:
    traders_payload = dump.get("traders")
    items = dump.get("items")
    if not isinstance(traders_payload, dict) or not traders_payload:
        raise traders_svc.TarkovTradersError("dump 缺少 traders")
    if not isinstance(items, dict) or not items:
        raise traders_svc.TarkovTradersError("dump 缺少 items，无法解析商人报价")
    traders = traders_svc._traders_map(traders_payload)
    if not traders:
        raise traders_svc.TarkovTradersError("dump traders 未解析到商人")
    return _dump_result("traders", trader_count=len(traders))


def _check_locks(dump: dict[str, dict[str, Any]]) -> dict[str, Any]:
    payload = dump.get("maps")
    if not isinstance(payload, dict) or not payload:
        raise key_packs_svc.TarkovKeyPacksError("dump 缺少 maps，无法刷新门锁")
    # 钥匙百科需要可展示的门锁。同步还允许上游明确清空全部门锁。
    rows = [row for row in bosses_svc._maps_blob(payload).values() if isinstance(row, dict)]
    if rows and all(
        str(row.get("normalizedName") or row.get("nameId") or "").strip()
        and ("locks" in row or "accessKeys" in row)
        and row.get("locks", []) == []
        and row.get("accessKeys", []) == []
        for row in rows
    ):
        maps = rows
    else:
        maps = key_packs_svc.parse_json_maps_locks(payload)
    return {
        "source": key_packs_svc.SOURCE_JSON,
        "synced_at": now_naive().isoformat(),
        "map_count": len(maps),
    }


_APPLY_STEPS: tuple[tuple[str, Any, type[Exception]], ...] = (
    ("tasks", _apply_tasks, tasks_svc.TarkovTasksError),
    ("maps", _apply_maps, bosses_svc.TarkovBossesError),
    ("guides", _apply_guides, guides_svc.TarkovGuidesError),
    ("traders", _apply_traders, traders_svc.TarkovTradersError),
    ("locks", lambda db, dump: _check_locks(dump), key_packs_svc.TarkovKeyPacksError),
)

APPLY_DOMAIN_IDS: tuple[str, ...] = (
    "items",
    *(step[0] for step in _APPLY_STEPS),
)

ProgressFn = Callable[[str, dict[str, Any]], None]

_DONE_STATUSES = frozenset({"ok", "error", "skipped", "downloaded", "persisting"})
_FLUSH_PHASES = frozenset({"start", "persist", "apply", "done", "error"})


def format_full_sync_message(phase: str, **kwargs: Any) -> str:
    file = str(kwargs.get("file") or "")
    index = kwargs.get("index")
    total = kwargs.get("total")
    if phase == "download":
        if index and total:
            return f"正在下载 {file or 'dump'}（{index}/{total}）"
        return f"正在下载 {file or 'dump'}"
    if phase == "persist":
        return f"正在写入 {file or 'dump'}…"
    if phase == "apply":
        return f"正在投影 {file or '栏目'}…"
    if phase == "done":
        return "全量更新完成"
    if phase == "error":
        return str(kwargs.get("error") or "全量更新失败")
    return "正在全量更新…"


def planned_full_sync_domains(modes: Sequence[str], *, lang: str = "zh") -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for mode in modes:
        for _resource, _res_lang, domain_id in upstream_svc.site_dump_specs(lang=lang):
            rows.append(_pending_row(domain_id, mode))
        for domain_id in APPLY_DOMAIN_IDS:
            rows.append(_pending_row(domain_id, mode))
    return rows


def _pending_row(domain_id: str, mode: str) -> dict[str, Any]:
    return {
        "id": domain_id,
        "ok": False,
        "status": "pending",
        "error": None,
        "mode": mode,
        "source": None,
        "synced_at": None,
        "upstream_at": None,
    }


def _progress_percent(domains: Sequence[dict[str, Any]], *, byte_frac: float = 0.0) -> int:
    total = len(domains)
    if total <= 0:
        return 0
    done = sum(1 for row in domains if row.get("status") in _DONE_STATUSES)
    running = any(row.get("status") in {"downloading", "applying"} for row in domains)
    frac = max(0.0, min(1.0, byte_frac)) if running else 0.0
    return max(0, min(99, int(100 * (done + frac) / total)))


class _SyncProgress:
    def __init__(self, domains: list[dict[str, Any]], emit: ProgressFn | None):
        self.domains = domains
        self._emit = emit
        self.mode = ""

    def set_mode(self, mode: str) -> None:
        self.mode = mode

    def _row(self, domain_id: str) -> dict[str, Any] | None:
        for row in self.domains:
            if row.get("id") == domain_id and row.get("mode") == self.mode:
                return row
        return None

    def patch(self, domain_id: str, **fields: Any) -> dict[str, Any] | None:
        row = self._row(domain_id)
        if row is None:
            return None
        row.update(fields)
        return row

    def fail_dumps(self, error: str) -> None:
        for row in self.domains:
            if row.get("mode") != self.mode:
                continue
            ident = str(row.get("id") or "")
            if ident.startswith("dump:") and row.get("status") not in {"ok", "error"}:
                row["status"] = "error"
                row["ok"] = False
                row["error"] = error
            elif row.get("status") == "pending":
                row["status"] = "skipped"
                row["ok"] = False
                row["error"] = "dump 未完成"

    def emit(self, phase: str, **kwargs: Any) -> None:
        if self._emit is None:
            return
        byte_frac = 0.0
        bytes_n = kwargs.get("bytes")
        total_bytes = kwargs.get("total_bytes")
        try:
            if total_bytes and bytes_n is not None and float(total_bytes) > 0:
                byte_frac = float(bytes_n) / float(total_bytes)
        except (TypeError, ValueError):
            byte_frac = 0.0
        percent = 100 if phase == "done" else _progress_percent(self.domains, byte_frac=byte_frac)
        stats: dict[str, Any] = {
            "phase": phase,
            "percent": percent,
            "domains": [dict(row) for row in self.domains],
        }
        for key in ("file", "bytes", "total_bytes", "files_done", "files_total"):
            if kwargs.get(key) is not None:
                stats[key] = kwargs[key]
        self._emit(format_full_sync_message(phase, **kwargs), stats)


def _make_dump_download_handler(
    tracker: _SyncProgress | None,
    dump_total: int,
) -> Callable[[dict[str, Any]], None]:
    def on_download(event: dict[str, Any]) -> None:
        if tracker is None:
            return
        domain_id = str(event.get("domain_id") or "")
        error = event.get("error")
        done = bool(event.get("done"))
        index = int(event.get("index") or 0)
        total = int(event.get("total") or dump_total)
        if error:
            tracker.patch(domain_id, status="error", ok=False, error=str(error))
        elif done:
            tracker.patch(domain_id, status="downloaded", ok=False, error=None)
            row = tracker._row(domain_id)
            if row is not None:
                row.pop("bytes", None)
                row.pop("total_bytes", None)
        else:
            tracker.patch(
                domain_id,
                status="downloading",
                ok=False,
                bytes=event.get("bytes") or 0,
                total_bytes=event.get("total_bytes"),
            )
        files_done = index if done else max(0, index - 1)
        tracker.emit(
            "download",
            file=event.get("file"),
            index=index,
            total=total,
            bytes=event.get("bytes"),
            total_bytes=event.get("total_bytes"),
            files_done=files_done,
            files_total=total,
        )

    return on_download


def _make_dump_persist_handler(
    tracker: _SyncProgress | None,
    dump_total: int,
) -> Callable[[dict[str, Any]], None]:
    def on_persist(event: dict[str, Any]) -> None:
        if tracker is None:
            return
        domain_id = str(event.get("domain_id") or "")
        tracker.patch(domain_id, status="persisting", ok=False)
        tracker.emit(
            "persist",
            file=event.get("file"),
            index=event.get("index"),
            total=event.get("total"),
            files_done=max(0, int(event.get("index") or 1) - 1),
            files_total=event.get("total") or dump_total,
        )

    return on_persist


def _sync_current_mode(
    db: Session,
    *,
    lang: str = "zh",
    tracker: _SyncProgress | None = None,
) -> list[dict[str, Any]]:
    mode = parse_game_mode()
    logger.info("tarkov full site dump (%s)", mode)
    if tracker is not None:
        tracker.set_mode(mode)
    domains: list[dict[str, Any]] = []
    dump_specs = upstream_svc.site_dump_specs(lang=lang)
    dump_total = len(dump_specs)
    on_download = _make_dump_download_handler(tracker, dump_total)
    on_persist = _make_dump_persist_handler(tracker, dump_total)

    try:
        if tracker is not None:
            first = dump_specs[0][0] if dump_specs else "dump"
            tracker.emit(
                "download",
                file=first,
                index=1,
                total=dump_total,
                files_done=0,
                files_total=dump_total,
            )
        site = upstream_svc.download_site_json(
            lang=lang,
            on_progress=on_download,
            validators=upstream_svc.stored_dump_validators(db, lang=lang),
        )
        dump = dict(site.files)
        persist_rows = upstream_svc.persist_site_json(
            db,
            dump,
            lang=lang,
            upstream_times=site.upstream_times,
            on_progress=on_persist,
            unchanged=set(site.unchanged),
            changed=set(site.changed),
        )
        domains.extend(persist_rows)
        if tracker is not None:
            for row in persist_rows:
                tracker.patch(
                    str(row.get("id") or ""),
                    status="ok" if row.get("ok") else "error",
                    ok=bool(row.get("ok")),
                    error=row.get("error"),
                    source=row.get("source"),
                    synced_at=row.get("synced_at"),
                    upstream_at=row.get("upstream_at"),
                )
    except upstream_svc.TarkovUpstreamError as exc:
        logger.warning("tarkov site dump failed (%s): %s", mode, exc)
        if tracker is not None:
            tracker.fail_dumps(str(exc))
            tracker.emit("error", error=str(exc))
        return [
            _domain_row("dump", ok=False, error=str(exc)),
        ]

    if site.unchanged:
        upstream_svc.hydrate_unchanged_dump(db, dump, site.unchanged, lang=lang)

    # 原文发布已包含两份派生。沿用原栏目顺序，不能再从库里重建一次或把拒收报成成功。
    published = next(row for row in persist_rows if row["id"] == "dump:items")
    item_row = _domain_row("items", ok=published["ok"], result=published, error=published.get("error"))
    domains.append(item_row)
    if tracker is not None:
        tracker.patch("items", **{k: v for k, v in item_row.items() if k not in {"id", "mode"}})
        tracker.emit("apply", file="items")
    if not published["ok"]:
        dump.pop("items", None)

    # 被拒收的候选不能在后续栏目投影中被当作已发布的数据。
    for row in persist_rows:
        if not row["ok"] and row["id"] in {"dump:hideout", "dump:crafts", "dump:barters", "dump:maps"}:
            dump.pop(row["id"].removeprefix("dump:"), None)

    for domain_id, fn, error_cls in _APPLY_STEPS:
        if tracker is not None:
            tracker.patch(domain_id, status="applying", ok=False)
            tracker.emit("apply", file=domain_id)
        try:
            result = fn(db, dump)
            domains.append(_domain_row(domain_id, ok=True, result=result))
            if tracker is not None:
                tracker.patch(
                    domain_id,
                    status="ok",
                    ok=True,
                    error=None,
                    source=result.get("source"),
                    synced_at=result.get("synced_at"),
                    upstream_at=result.get("upstream_at"),
                )
        except error_cls as exc:
            logger.warning("tarkov full sync %s failed: %s", domain_id, exc)
            domains.append(_domain_row(domain_id, ok=False, error=str(exc)))
            if tracker is not None:
                tracker.patch(domain_id, status="error", ok=False, error=str(exc))

    return domains


def _mode_outcomes(domains: list[dict[str, Any]]) -> dict[str, str]:
    outcomes: dict[str, str] = {}
    for row in domains:
        mode = row["mode"]
        status = "ok" if row["ok"] else "error"
        if outcomes.setdefault(mode, status) != status:
            outcomes[mode] = "partial"
    return outcomes


@sync_lock.exclusive()
def sync_all_from_upstream(
    db: Session,
    *,
    game_mode: str | None = None,
    lang: str = "zh",
    progress: ProgressFn | None = None,
) -> dict[str, Any]:
    """拉齐 json.tarkov.dev 全文件；物品 raw 与弹药/枪械一起发布。"""
    modes = sync_modes(game_mode)
    tracker = _SyncProgress(planned_full_sync_domains(modes, lang=lang), progress)
    tracker.emit("start")
    domains: list[dict[str, Any]] = []
    for mode in modes:
        with game_mode_scope(mode):
            rows = _sync_current_mode(db, lang=lang, tracker=tracker)
            domains.extend({**row, "mode": mode} for row in rows)

    ok_count = sum(1 for row in domains if row["ok"])
    failed_count = len(domains) - ok_count
    if ok_count == 0:
        detail = "；".join(f"{row['mode']} {row['id']}: {row.get('error') or '失败'}" for row in domains)
        raise TarkovFullSyncError(f"全量同步失败：{detail}", domains=domains)
    tracker.emit("done")
    return {
        "ok_count": ok_count,
        "failed_count": failed_count,
        "domains": domains,
        "modes": _mode_outcomes(domains),
        "message": "ok" if failed_count == 0 else "partial",
    }


def _write_job_run(
    run_id: int,
    *,
    status: str | None = None,
    message: str | None = None,
    stats: dict[str, Any] | None = None,
    finished: bool = False,
) -> None:
    from app.core.database import SessionLocal
    from app.models.job_run import JobRun

    db = SessionLocal()
    try:
        row = db.get(JobRun, run_id)
        if row is None:
            if finished:
                raise RuntimeError("全量同步执行记录不存在")
            return
        if message is not None:
            row.message = message
        if stats is not None:
            from app.services.job_run_progress import versioned_job_stats

            row.stats = versioned_job_stats(
                FULL_SYNC_JOB_KEY,
                status=status or row.status,
                stats=stats,
                message=message if message is not None else row.message,
            )
        if status is not None:
            row.status = status
        if finished:
            row.finished_at = now_naive()
        db.commit()
    except Exception as exc:
        logger.exception("tarkov full sync job_run write failed")
        db.rollback()
        # 进度可丢，终态失败若被吞掉，外层任务会把仍在运行的记录补成成功。
        if finished:
            raise RuntimeError("全量同步结果写入失败") from exc
    finally:
        db.close()


def _domain_payload(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row.get("id"),
        "ok": row.get("ok"),
        "status": row.get("status") or ("ok" if row.get("ok") else "error"),
        "error": row.get("error"),
        "source": row.get("source"),
        "mode": row.get("mode"),
        "synced_at": row.get("synced_at"),
        "upstream_at": row.get("upstream_at"),
    }


def _create_full_sync_run() -> int:
    from app.core.database import SessionLocal
    from app.services.job_run_progress import create_or_reuse_job_run

    db = SessionLocal()
    try:
        run = create_or_reuse_job_run(
            db,
            FULL_SYNC_JOB_KEY,
            message=format_full_sync_message("start"),
            stats={"phase": "start", "domains": planned_full_sync_domains(sync_modes(), lang="zh")},
        )
        db.commit()
        return int(run.id)
    finally:
        db.close()


def _begin_full_sync() -> None:
    global _full_sync_started_at, _full_sync_generation
    with _full_sync_state_lock:
        _full_sync_active.set()
        _full_sync_started_at = time.monotonic()
        _full_sync_generation += 1


def _end_full_sync() -> None:
    with _full_sync_state_lock:
        _full_sync_active.clear()


def _snapshot_full_sync_state() -> tuple[bool, int]:
    with _full_sync_state_lock:
        return _full_sync_active.is_set(), _full_sync_generation


def _try_begin_full_sync_if_generation(expected_generation: int) -> bool:
    global _full_sync_started_at, _full_sync_generation
    with _full_sync_state_lock:
        if _full_sync_generation != expected_generation:
            return False
        _full_sync_active.set()
        _full_sync_started_at = time.monotonic()
        _full_sync_generation += 1
        return True


def _record_skip(reason: str, detail: str) -> None:
    from app.services.job_run_progress import active_job_run_id

    # 只收尾当前调度器或 CLI 的记录，不能覆盖占锁方，也不为裸调用另起一条。
    run_id = active_job_run_id(FULL_SYNC_JOB_KEY)
    if run_id is None:
        return
    message = f"跳过全量同步：{detail}"
    _write_job_run(
        run_id,
        status="warning",
        message=message,
        stats={
            "phase": "skip",
            "modes": dict.fromkeys(sync_modes(), "skipped"),
            "result": {"outcome": "skipped", "reason": reason, "summary": message},
        },
        finished=True,
    )


def full_sync_job_wrapper() -> None:
    """定时 / 任务管理入口：与管理端、单栏目回源和冷启动 ensure_* 共用单飞锁。

    已有整站同步在跑（或等锁期间刚跑过一轮）就跳过；只是单栏目回源占着锁则等它结束。
    """
    active, observed_generation = _snapshot_full_sync_state()
    if active:
        logger.info("tarkov full sync skipped: another full sync is running")
        _record_skip("active", "已有整站同步在运行")
        return
    has_slot = False
    try:
        with sync_lock.full_slot():
            has_slot = True
            with sync_lock.exclusive(wait=FULL_SYNC_LOCK_WAIT_SEC):
                if not _try_begin_full_sync_if_generation(observed_generation):
                    logger.info("tarkov full sync skipped: another full sync ran meanwhile")
                    _record_skip("generation", "等待期间已执行过整站同步")
                    return
                try:
                    _run_full_sync(_create_full_sync_run())
                finally:
                    _end_full_sync()
    except sync_lock.TarkovSyncUnavailable:
        raise
    except sync_lock.TarkovSyncBusy:
        logger.warning(
            "tarkov full sync skipped: sync lock still busy (wait limit %ss)",
            int(FULL_SYNC_LOCK_WAIT_SEC),
        )
        if has_slot:
            _record_skip("timeout", "等待同步写锁超时")
        else:
            _record_skip("slot", "整站同步名额已占用")


def start_full_sync() -> int:
    """管理端：抢不到单飞锁抛 TarkovSyncBusy；抢到后建 JobRun、交给后台线程，立即返回 run id。"""
    sync_lock.claim(full=True)
    _begin_full_sync()
    run_id: int | None = None
    try:
        run_id = _create_full_sync_run()
        threading.Thread(
            target=_full_sync_thread,
            args=(run_id,),
            name="tarkov-full-sync",
            daemon=True,
        ).start()
    except BaseException:
        _end_full_sync()
        sync_lock.unclaim()
        if run_id is not None:
            _write_job_run(
                run_id,
                status="error",
                message="后台同步未能启动",
                stats={"phase": "error", "percent": 0},
                finished=True,
            )
        raise
    return run_id


def _full_sync_thread(run_id: int) -> None:
    with sync_lock.held(), log_context(job=FULL_SYNC_JOB_KEY):
        try:
            logger.info("tarkov full sync begin run_id=%s", run_id)
            _run_full_sync(run_id)
            logger.info("tarkov full sync finished run_id=%s", run_id)
        finally:
            _end_full_sync()


def _run_full_sync(run_id: int) -> None:
    """调用方已持单飞锁；业务失败写回 JobRun，无法记录终态时上抛。"""
    from app.core.database import SessionLocal

    last_at = 0.0

    def progress(message: str, stats: dict[str, Any]) -> None:
        nonlocal last_at
        now = time.monotonic()
        phase = str(stats.get("phase") or "")
        force = phase in _FLUSH_PHASES
        if not force and now - last_at < 0.45:
            return
        last_at = now
        _write_job_run(run_id, message=message, stats=stats)

    db = SessionLocal()
    try:
        result = sync_all_from_upstream(db, progress=progress)
        failed = int(result.get("failed_count") or 0)
        payload = {
            "ok_count": result.get("ok_count"),
            "failed_count": failed,
            "domains": [_domain_payload(row) for row in result.get("domains") or []],
            "modes": result.get("modes", {}),
        }
        _write_job_run(
            run_id,
            status=("ok" if failed == 0 else "warning" if int(result.get("ok_count") or 0) else "error"),
            message=json.dumps(payload, ensure_ascii=False),
            stats={
                "phase": "done" if failed == 0 else "error",
                "percent": 100,
                "domains": payload["domains"],
                "modes": payload["modes"],
                "result": {
                    "outcome": result["message"],
                    "summary": f"栏目同步完成：成功 {int(result.get('ok_count') or 0)}，失败 {failed}",
                    "counts": {"ok": int(result.get("ok_count") or 0), "failed": failed},
                },
            },
            finished=True,
        )
    except Exception as exc:  # noqa: BLE001
        logger.exception("tarkov full sync job failed")
        stats: dict[str, Any] = {"phase": "error", "percent": 0, "result": {"outcome": "error"}}
        if isinstance(exc, TarkovFullSyncError) and exc.domains:
            stats["domains"] = [_domain_payload(row) for row in exc.domains]
            stats["modes"] = _mode_outcomes(exc.domains)
        _write_job_run(
            run_id,
            status="error",
            message=str(exc),
            stats=stats,
            finished=True,
        )
    finally:
        db.close()
