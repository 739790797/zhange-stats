"""Run Alembic migrations against the configured database."""

from __future__ import annotations

import enum
import hashlib
import logging
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine

from app.core.beijing_time_migrate import current_revision, record_time_storage_origin
from app.core.database import Base, _sqlite_is_file, get_engine

logger = logging.getLogger("zhange.migrate")
_PROCESS_MIGRATION_LOCK = threading.RLock()
_DEFAULT_MIGRATION_LOCK_TIMEOUT_SEC = 60


class UnversionedSchemaError(RuntimeError):
    """The server database holds app tables but no alembic_version; startup will not touch it."""


class MigrationLockError(RuntimeError):
    """Timed out or failed while acquiring the cross-process database migration lock."""


class PendingMigrationsError(RuntimeError):
    """The database schema revision does not match the current codebase Alembic head."""


_PRE_ALEMBIC_HELP = (
    "数据库里有 users 表却没有 alembic_version，启动不会改动这种库。"
    "若是 v0.1.1–v0.1.3（Alembic 之前）建的库：先备份，在 backend/ 执行 "
    "`alembic stamp 20260731_0001` 后重启，会从基线升级到最新；"
    "v0.1.0 的库先删掉 CS2 表与列，见 backend/alembic/README.md「Alembic 之前的旧库」。"
    "若这是别的应用在用的库，请给战鸽数据单独建一个库。"
)

_REQUIRED_TABLES = (
    "users",
    "members",
    "register_challenges",
    "job_runs",
    "system_configs",
    "play_sessions",
    "presence_segments",
    "steam_apps",
    "skland_binds",
    "taygedo_binds",
    "exilium_binds",
    "kujiequ_binds",
    "mihoyo_binds",
    "checkin_role_prefs",
    "oauth_exchange_tickets",
)

_BACKEND_ROOT = Path(__file__).resolve().parents[2]


def _alembic_config() -> Config:
    # Read alembic.ini as UTF-8; Windows locale (GBK) breaks non-ASCII comments.
    from configparser import ConfigParser

    ini = _BACKEND_ROOT / "alembic.ini"
    parser = ConfigParser()
    parser.read(str(ini), encoding="utf-8")
    cfg = Config()
    cfg.config_file_name = str(ini)
    cfg.__dict__["file_config"] = parser
    cfg.set_main_option("script_location", str(_BACKEND_ROOT / "alembic"))
    # env.py would otherwise fileConfig() alembic.ini and drop the app's log handlers.
    cfg.attributes["configure_logger"] = False
    return cfg


def compare_server_default(
    context,
    inspected_column,
    metadata_column,
    inspected_default,
    metadata_default,
    rendered_metadata_default,
):
    """Alembic autogenerate hook (alembic/env.py).

    Migrations give NOT NULL columns a DB default only to backfill existing rows. When the
    model has a Python-side default the ORM always writes the value, so a DB-only default is
    not drift, unless it contradicts a scalar Python default: raw SQL that omits the column
    would store a value the app never writes. A model server_default the DB lacks is still
    reported.
    """
    python_default = metadata_column.default
    if metadata_default is None and python_default is not None:
        value = python_default.arg if python_default.is_scalar else None
        if inspected_default is None or not isinstance(value, (bool, int, float, str, enum.Enum)):
            return False
        return not _same_literal(value, inspected_default)
    return None


def _same_literal(value: object, reflected: str) -> bool:
    text = reflected.strip()
    while text.startswith("(") and text.endswith(")"):
        text = text[1:-1].strip()
    if len(text) >= 2 and text[0] == text[-1] == "'":
        text = text[1:-1].replace("''", "'")
    text = {"true": "1", "false": "0"}.get(text.lower(), text)
    if isinstance(value, enum.Enum):
        value = value.value
    if isinstance(value, bool):
        return text == ("1" if value else "0")
    if isinstance(value, (int, float)):
        try:
            return float(text) == float(value)
        except ValueError:
            return False
    return text == str(value)


def _refuse_unversioned(tables: set[str]) -> None:
    if "users" in tables:
        raise UnversionedSchemaError(_PRE_ALEMBIC_HELP)
    leftover = sorted(set(_REQUIRED_TABLES) & tables)
    if leftover:
        raise UnversionedSchemaError(
            "Incomplete database without users/alembic_version; "
            f"leftover tables: {', '.join(leftover)}. "
            "Restore a backup or drop these tables before starting."
        )


def _head_revision(cfg: Config) -> str | None:
    return ScriptDirectory.from_config(cfg).get_current_head()


def _sqlite_migration_lock_path(engine: Engine) -> Path:
    db_file = (engine.url.database or "").strip()
    path = Path(db_file).expanduser()
    if not path.is_absolute():
        path = Path.cwd() / path
    return path.with_name(f"{path.name}.migrate.lock")


def _mysql_migration_lock_name(engine: Engine) -> str:
    db_name = (engine.url.database or "default").strip() or "default"
    candidate = f"zhange_migrate:{db_name}"
    if len(candidate) <= 64:
        return candidate
    digest = hashlib.sha256(db_name.encode("utf-8")).hexdigest()[:24]
    return f"zhange_migrate:{digest}"


@contextmanager
def _acquire_mysql_migration_lock(engine: Engine, *, timeout_seconds: int) -> Iterator[None]:
    lock_name = _mysql_migration_lock_name(engine)
    conn = engine.connect()
    acquired = False
    try:
        # GET_LOCK/RELEASE_LOCK 走 AUTOCOMMIT 管理连接，避免在长耗时 DDL 期间挂起隐式只读事务。
        if hasattr(conn, "execution_options"):
            conn = conn.execution_options(isolation_level="AUTOCOMMIT")
        result = conn.execute(
            text("SELECT GET_LOCK(:name, :timeout)"),
            {"name": lock_name, "timeout": max(0, int(timeout_seconds))},
        ).scalar()
        if result != 1:
            raise MigrationLockError(
                f"等待数据库迁移锁 {lock_name!r} 超时或失败（GET_LOCK={result!r}），可能另有实例正在执行迁移。"
            )
        acquired = True
        yield
    finally:
        if acquired:
            try:
                conn.execute(text("SELECT RELEASE_LOCK(:name)"), {"name": lock_name})
            except Exception:  # noqa: BLE001
                logger.warning("Failed to release database migration lock %s", lock_name, exc_info=True)
        conn.close()


@contextmanager
def _acquire_migration_lock(engine: Engine, *, timeout_seconds: int) -> Iterator[None]:
    if engine.dialect.name == "sqlite":
        if not _sqlite_is_file(str(engine.url)):
            yield
            return
        from app.services.job_execution_lock import JobExecutionBusy, local_file_lock

        lock_path = _sqlite_migration_lock_path(engine)
        try:
            with local_file_lock(lock_path, wait_seconds=float(max(0, timeout_seconds))):
                yield
        except JobExecutionBusy as exc:
            raise MigrationLockError(f"等待 SQLite 迁移锁超时：{lock_path}") from exc
        return

    if engine.dialect.name in ("mysql", "mariadb"):
        with _acquire_mysql_migration_lock(engine, timeout_seconds=timeout_seconds):
            yield
        return

    yield


def ensure_schema_current(engine: Engine | None = None) -> tuple[str | None, str | None]:
    """Verify the database has alembic_version matching current head without mutating schema."""
    target_engine = engine if engine is not None else get_engine()
    cfg = _alembic_config()
    head = _head_revision(cfg)
    tables = set(inspect(target_engine).get_table_names())
    if "alembic_version" not in tables:
        _refuse_unversioned(tables)
        raise PendingMigrationsError(
            f"数据库尚未初始化 Alembic 版本（期望={head or '(none)'}），请先执行 python -m app.cli migrate。"
        )
    current = current_revision(target_engine)
    if current != head:
        raise PendingMigrationsError(
            f"数据库结构版本与当前代码不一致（当前={current or '(none)'}，期望={head or '(none)'}），"
            "请先执行 python -m app.cli migrate。"
        )
    return current, head


_LEGACY_PRE_0080_TABLES = (
    "tarkov_items_meta",
    "tarkov_ammo_meta",
    "tarkov_gun_meta",
    "tarkov_tasks_meta",
    "tarkov_traders_meta",
    "tarkov_bosses_meta",
    "tarkov_guides_meta",
    "tarkov_upstream_raws",
    "tarkov_bosses_raws",
    "tarkov_guides_raws",
)
_PRE_0080_RAW_TABLES = ("tarkov_items_raws", "tarkov_tasks_raws", "tarkov_traders_raws")
_PRE_0080_DERIVED_TABLES = ("tarkov_ammo", "tarkov_guns")


def _table_index_names(inspector, table: str) -> set[str]:
    return {idx["name"] for idx in inspector.get_indexes(table) if idx.get("name")}


def inspect_tarkov_schema_preflight(engine: Engine | None = None) -> dict[str, Any]:
    """Read-only preflight check for historical Tarkov migration hazards (RF-039/RF-040).

    Detects interrupted/missing-index states (0069/0077/0088), unsupported legacy
    SQLite raw/member shapes (0080/0083), and missing tarkov_map_places columns
    (0099/0150) without mutating the database.
    """
    target_engine = engine if engine is not None else get_engine()
    dialect = target_engine.dialect.name
    head = _head_revision(_alembic_config())
    inspector = inspect(target_engine)
    tables = set(inspector.get_table_names())
    current = current_revision(target_engine) if "alembic_version" in tables else None
    findings: list[dict[str, str]] = []

    def add(
        *,
        code: str,
        severity: str,
        migration: str,
        table: str,
        obj: str,
        message: str,
        guidance: str,
    ) -> None:
        findings.append(
            {
                "code": code,
                "severity": severity,
                "migration": migration,
                "table": table,
                "object": obj,
                "message": message,
                "guidance": guidance,
            }
        )

    # 0069: tarkov_raid_rooms / tarkov_raid_room_marks missing indexes after partial DDL.
    if "tarkov_raid_rooms" in tables:
        room_cols = {c["name"] for c in inspector.get_columns("tarkov_raid_rooms")}
        room_indexes = _table_index_names(inspector, "tarkov_raid_rooms")
        expected_room_indexes = (
            ("ix_tarkov_raid_rooms_host_user_id", "ix_tarkov_raid_rooms_status", "ix_tarkov_raid_rooms_status_created")
            if "status" in room_cols
            else ("ix_tarkov_raid_rooms_host_user_id", "ix_tarkov_raid_rooms_lobby")
        )
        for idx_name in expected_room_indexes:
            if idx_name not in room_indexes:
                add(
                    code="missing_index_0069",
                    severity="warning",
                    migration="20260827_0069",
                    table="tarkov_raid_rooms",
                    obj=idx_name,
                    message=f"tarkov_raid_rooms 缺少索引 {idx_name}（可能是 0069 非事务 DDL 中断重跑所致）。",
                    guidance="先备份数据库；在维护窗口核对表结构后手动补建缺失索引，再继续校验。",
                )
    if "tarkov_raid_room_marks" in tables:
        mark_indexes = _table_index_names(inspector, "tarkov_raid_room_marks")
        if "ix_tarkov_raid_room_marks_room" not in mark_indexes:
            add(
                code="missing_index_0069",
                severity="warning",
                migration="20260827_0069",
                table="tarkov_raid_room_marks",
                obj="ix_tarkov_raid_room_marks_room",
                message="tarkov_raid_room_marks 缺少索引 ix_tarkov_raid_room_marks_room。",
                guidance="先备份数据库；在维护窗口补建 (room_id, created_at) 索引后继续。",
            )

    # 0077: tarkov_user_raid_logs missing index after partial DDL retry.
    if "tarkov_user_raid_logs" in tables:
        raid_log_indexes = _table_index_names(inspector, "tarkov_user_raid_logs")
        if "ix_tarkov_user_raid_logs_user_started" not in raid_log_indexes:
            add(
                code="missing_index_0077",
                severity="warning",
                migration="20260830_0077",
                table="tarkov_user_raid_logs",
                obj="ix_tarkov_user_raid_logs_user_started",
                message="tarkov_user_raid_logs 缺少索引 ix_tarkov_user_raid_logs_user_started（0077 遇表已存在会直接跳过）。",
                guidance="先备份数据库；手动补建 ix_tarkov_user_raid_logs_user_started(user_id, started_at) 索引。",
            )

    # 0080: legacy pre-0080 raw/derived schema shapes (unsupported in-place on SQLite).
    legacy_tables = sorted(t for t in _LEGACY_PRE_0080_TABLES if t in tables)
    raw_missing_cols: list[str] = []
    for table in _PRE_0080_RAW_TABLES:
        if table in tables:
            cols = {c["name"] for c in inspector.get_columns(table)}
            missing = [c for c in ("mode_id", "lang") if c not in cols]
            if missing:
                raw_missing_cols.append(f"{table}({','.join(missing)})")
    derived_legacy: list[str] = []
    for table in _PRE_0080_DERIVED_TABLES:
        if table in tables:
            cols = {c["name"] for c in inspector.get_columns(table)}
            pk_cols = list((inspector.get_pk_constraint(table) or {}).get("constrained_columns") or [])
            if "mode_id" not in cols or pk_cols == ["item_id"]:
                derived_legacy.append(table)
    if legacy_tables or raw_missing_cols or derived_legacy:
        detail_parts = []
        if legacy_tables:
            detail_parts.append(f"遗留表: {', '.join(legacy_tables)}")
        if raw_missing_cols:
            detail_parts.append(f"raw 缺列: {', '.join(raw_missing_cols)}")
        if derived_legacy:
            detail_parts.append(f"派生表旧主键/缺 mode_id: {', '.join(derived_legacy)}")
        if dialect == "sqlite":
            add(
                code="unsupported_legacy_sqlite_0080",
                severity="error",
                migration="20260830_0080",
                table="tarkov_*_raws",
                obj="legacy_pre_0080_schema",
                message=f"检测到 SQLite 上不受原地升级支持的 pre-0080 塔科夫图鉴结构（{'; '.join(detail_parts)}）。",
                guidance="禁止在旧 SQLite 库上直接跨越 20260830_0080 执行 alembic upgrade；请先备份并导出用户进度表，重建最新 head 库后再导入用户数据（raw 图鉴可重新回源）。",
            )
        else:
            add(
                code="partial_migration_0080",
                severity="error",
                migration="20260830_0080",
                table="tarkov_*_raws",
                obj="legacy_pre_0080_schema",
                message=f"检测到未完成的 0080 图鉴结构（{'; '.join(detail_parts)}）。",
                guidance="先备份数据库并核对 alembic_version；生产环境仅支持在 MariaDB 11.4+ / 11.8 上修复半完成迁移，或从备份恢复。",
            )

    # 0083: tarkov_raid_room_members uses MySQL-only MODIFY COLUMN.
    if "tarkov_raid_room_members" in tables:
        member_cols = {c["name"]: c for c in inspector.get_columns("tarkov_raid_room_members")}
        started = member_cols.get("started_task_ids_json")
        missing_task_at = "task_progress_at" not in member_cols
        started_bad = started is None or bool(started.get("nullable", True))
        if started_bad or missing_task_at:
            detail = []
            if started is None:
                detail.append("缺 started_task_ids_json")
            elif started.get("nullable", True):
                detail.append("started_task_ids_json 仍可空")
            if missing_task_at:
                detail.append("缺 task_progress_at")
            if dialect == "sqlite":
                add(
                    code="unsupported_legacy_sqlite_0083",
                    severity="error",
                    migration="20260831_0083",
                    table="tarkov_raid_room_members",
                    obj=",".join(detail),
                    message=f"检测到 SQLite 上不受原地升级支持的 pre-0083 联机成员表结构（{', '.join(detail)}）；0083 含 MySQL 专有 MODIFY COLUMN。",
                    guidance="禁止在旧 SQLite 库上直接跨越 20260831_0083；请备份并导出用户进度表，重建最新 head 库后再导入。",
                )
            else:
                add(
                    code="missing_column_0083",
                    severity="warning",
                    migration="20260831_0083",
                    table="tarkov_raid_room_members",
                    obj=",".join(detail),
                    message=f"tarkov_raid_room_members 存在未完成的 0083 列变更（{', '.join(detail)}）。",
                    guidance="先备份数据库，在 MariaDB 上补齐 started_task_ids_json(NOT NULL 默认 '[]') 与 task_progress_at 后继续。",
                )

    # 0088 / 0099 / 0150: tarkov_map_places index and provenance column.
    if "tarkov_map_places" in tables:
        place_indexes = _table_index_names(inspector, "tarkov_map_places")
        if "ix_tarkov_map_places_map_key" not in place_indexes:
            add(
                code="missing_index_0088",
                severity="warning",
                migration="20260901_0088",
                table="tarkov_map_places",
                obj="ix_tarkov_map_places_map_key",
                message="tarkov_map_places 缺少索引 ix_tarkov_map_places_map_key（0088 中断重跑不会补建）。",
                guidance="先备份数据库；补建 ix_tarkov_map_places_map_key(map_key, sort_order) 索引。",
            )
        place_cols = {c["name"] for c in inspector.get_columns("tarkov_map_places")}
        for col_name in ("top", "bottom"):
            if col_name not in place_cols:
                add(
                    code="missing_column_0099",
                    severity="warning",
                    migration="20260907_0099",
                    table="tarkov_map_places",
                    obj=col_name,
                    message=f"tarkov_map_places 缺少高度带列 {col_name}。",
                    guidance="先备份数据库；确认历史版本（注意 0090/0099/0100 降级为有损操作，不可回滚恢复自定义地名）。",
                )
        if "source" not in place_cols:
            add(
                code="missing_column_0150",
                severity="warning",
                migration="20261230_0150",
                table="tarkov_map_places",
                obj="source",
                message="tarkov_map_places 缺少来源列 source（DEC-020）。",
                guidance="先备份数据库，执行 `alembic upgrade 20261230_0150`；旧行默认保留为 'unknown'。",
            )

    recovery_guidance: list[str] = []
    for item in findings:
        if item["guidance"] not in recovery_guidance:
            recovery_guidance.append(item["guidance"])

    return {
        "dialect": dialect,
        "current_revision": current,
        "head_revision": head,
        "ok": not any(item["severity"] == "error" for item in findings),
        "finding_count": len(findings),
        "findings": findings,
        "recovery_guidance": recovery_guidance,
    }


def _run_sqlite_schema(engine: Engine) -> None:
    import app.models  # noqa: F401

    cfg = _alembic_config()
    inspector = inspect(engine)
    tables = set(inspector.get_table_names())
    if "alembic_version" in tables:
        head = _head_revision(cfg)
        current = current_revision(engine)
        if head is not None and current == head:
            logger.info("SQLite schema already at head (%s); skipping upgrade", head)
        else:
            command.upgrade(cfg, "head")
    else:
        Base.metadata.create_all(bind=engine)
        command.stamp(cfg, "head")
    record_time_storage_origin(engine, utc_era=False)
    logger.info("SQLite schema is up to date")


def _run_server_schema(engine: Engine) -> None:
    cfg = _alembic_config()
    tables = set(inspect(engine).get_table_names())
    if "alembic_version" not in tables:
        _refuse_unversioned(tables)
    else:
        head = _head_revision(cfg)
        current = current_revision(engine)
        if head is not None and current == head:
            logger.info("Database schema already at head (%s); skipping upgrade", head)
            record_time_storage_origin(engine, utc_era=False)
            logger.info("Database migrations are up to date")
            return

    try:
        command.upgrade(cfg, "head")
    except Exception as exc:
        msg = str(exc)
        logger.exception("Database migration failed: %s", msg)
        if "present more than once" in msg or "overlaps with other requested revisions" in msg:
            raise RuntimeError(
                "Alembic 修订号冲突（常见于 v0.2.37 双 0056）。"
                "请在主机拉代码后执行 scripts/linux/install.sh 与 scripts/linux/restart.sh"
            ) from exc
        if "Duplicate column" in msg or "1060" in msg or "already exists" in msg.lower():
            raise RuntimeError(
                "迁移半完成（对象已存在但 alembic_version 未前进；常见于 MySQL/MariaDB "
                "非事务 DDL）。请确认迁移幂等后重试，或在主机拉代码后执行 "
                "scripts/linux/install.sh 与 scripts/linux/restart.sh"
            ) from exc
        raise

    # Upgrades that started at a UTC-era revision were marked utc_pending inside Alembic (env.py).
    record_time_storage_origin(engine, utc_era=False)
    logger.info("Database migrations are up to date")


def run_migrations(*, lock_timeout_seconds: int = _DEFAULT_MIGRATION_LOCK_TIMEOUT_SEC) -> None:
    """Apply pending migrations under a cross-process/DB lock; a new SQLite file uses create_all + stamp."""
    engine = get_engine()
    with _PROCESS_MIGRATION_LOCK:
        with _acquire_migration_lock(engine, timeout_seconds=lock_timeout_seconds):
            before = current_revision(engine)
            if engine.dialect.name == "sqlite":
                _run_sqlite_schema(engine)
            else:
                _run_server_schema(engine)
            after = current_revision(engine)
            if after != before:
                logger.info("database schema revision %s -> %s", before or "(none)", after)
