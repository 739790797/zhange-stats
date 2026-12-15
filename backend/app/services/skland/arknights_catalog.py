"""明日方舟干员图鉴：从 ArknightsGameData 的国服游戏表同步。"""

from __future__ import annotations

import hashlib
import json
import logging
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.core.timeutil import now_naive
from app.models.arknights import ArknightsCatalogMeta, ArknightsOperator
from app.services.job_execution_lock import JobExecutionBusy, JobExecutionLockUnavailable, job_execution_lock
from app.services.skland.client import PROFESSION_CN
from app.services.upstream_repos import (
    REPO_ARKNIGHTS,
    REPO_SYNC_JOB_IDS,
    RepoError,
    RepoFileNotFound,
    ensure_repo,
    read_repo_text,
    repo_read_lock,
)

logger = logging.getLogger(__name__)

EXCEL_DIR = "zh_CN/gamedata/excel"
CHARACTER_TABLE_REL = f"{EXCEL_DIR}/character_table.json"
VERSION_REL = f"{EXCEL_DIR}/data_version.txt"

OPERATOR_PROFESSIONS = set(PROFESSION_CN.keys())
META_ROW_ID = 1
SOURCE_NOTE_PREFIX = "Kengxxiao/ArknightsGameData zh_CN character_table sha256:"


class ArknightsCatalogError(Exception):
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


def _parse_rarity(raw: Any) -> int:
    try:
        rarity_idx = int(raw) if raw is not None else 0
    except (TypeError, ValueError):
        rarity_idx = 0
    if 0 <= rarity_idx <= 5:
        return rarity_idx + 1
    return max(1, min(6, rarity_idx))


def _is_playable_operator(char_id: str, data: dict[str, Any]) -> bool:
    if not char_id.startswith("char_"):
        return False
    profession = str(data.get("profession") or "")
    if profession not in OPERATOR_PROFESSIONS:
        return False
    if data.get("isNotObtainable") is True:
        return False
    # 过滤召唤物等：displayNumber 为空且无 appellation 的杂项少见；主要靠 profession
    return True


def parse_character_table(table: dict[str, Any]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for char_id, raw in table.items():
        if not isinstance(raw, dict):
            continue
        if not _is_playable_operator(str(char_id), raw):
            continue
        profession = str(raw.get("profession") or "")
        name = str(raw.get("name") or char_id).strip() or str(char_id)
        rarity = _parse_rarity(raw.get("rarity"))
        try:
            sort_id = int(raw.get("displayNumber") or 0)
        except (TypeError, ValueError):
            # displayNumber 可能是 "R001" 等，用 rarity*10000 兜底
            sort_id = rarity * 10000
        # displayNumber 非纯数字时用稳定排序键（跨进程一致）
        if not str(raw.get("displayNumber") or "").isdigit():
            digest = int(hashlib.md5(char_id.encode("utf-8")).hexdigest()[:6], 16)
            sort_id = rarity * 100000 + (digest % 100000)
        rows.append(
            {
                "char_id": str(char_id),
                "name": name[:64],
                "rarity": rarity,
                "profession": profession,
                "profession_label": PROFESSION_CN.get(profession, profession or "未知"),
                "sort_id": sort_id,
            }
        )
    rows.sort(key=lambda r: (-r["rarity"], r["sort_id"], r["char_id"]))
    return rows


def operator_count(db: Session) -> int:
    return int(db.scalar(select(func.count()).select_from(ArknightsOperator)) or 0)


def get_catalog_meta(db: Session) -> ArknightsCatalogMeta | None:
    return db.scalars(select(ArknightsCatalogMeta).where(ArknightsCatalogMeta.id == META_ROW_ID)).one_or_none()


def list_operators(db: Session) -> list[ArknightsOperator]:
    return list(
        db.scalars(
            select(ArknightsOperator).order_by(
                ArknightsOperator.rarity.desc(),
                ArknightsOperator.sort_id.asc(),
                ArknightsOperator.char_id.asc(),
            )
        ).all()
    )


def ensure_catalog(db: Session) -> list[ArknightsOperator]:
    """图鉴为空时从本地资源仓补建一次。"""
    operators = list_operators(db)
    if operators:
        return operators
    sync_from_upstream(db, force=False)
    return list_operators(db)


def sync_from_upstream(db: Session, *, force: bool = True) -> dict[str, Any]:
    """兼容直接从本地仓库入库的调用，与外部仓库更新共用执行锁。"""
    try:
        with job_execution_lock(REPO_SYNC_JOB_IDS[REPO_ARKNIGHTS]):
            return refresh_catalog(db, force=force)
    except (JobExecutionBusy, JobExecutionLockUnavailable) as exc:
        raise ArknightsCatalogError(str(exc)) from exc


def refresh_catalog(db: Session, *, force: bool = False) -> dict[str, Any]:
    """在外部仓库任务的执行锁内，校验本地资源并按需替换图鉴。"""
    try:
        with repo_read_lock(REPO_ARKNIGHTS):
            ensure_repo(REPO_ARKNIGHTS)
            raw = read_repo_text(REPO_ARKNIGHTS, CHARACTER_TABLE_REL)
            try:
                version_text = read_repo_text(REPO_ARKNIGHTS, VERSION_REL).strip()
            except RepoFileNotFound:
                version_text = ""
    except RepoError as exc:
        raise ArknightsCatalogError(exc.message) from exc
    except (OSError, UnicodeError) as exc:
        raise ArknightsCatalogError("读取本地明日方舟资源失败") from exc

    version = next(
        (
            line.removeprefix("VersionControl:").strip()
            for line in version_text.splitlines()
            if line.startswith("VersionControl:")
        ),
        "",
    )
    fingerprint = hashlib.sha256(f"{raw}\0{version_text}".encode("utf-8")).hexdigest()
    source_note = f"{SOURCE_NOTE_PREFIX}{fingerprint}"
    # 兼容调用可能已打开读事务，用当前读取得最新元数据。
    meta = db.get(ArknightsCatalogMeta, META_ROW_ID, with_for_update=True)
    if not force and meta and meta.note == source_note and operator_count(db) == meta.operator_count > 0:
        return _catalog_result(meta, updated=False)

    logger.info("syncing arknights character_table from local clone")
    try:
        table = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ArknightsCatalogError("character_table.json 解析失败") from exc
    if not isinstance(table, dict):
        raise ArknightsCatalogError("character_table.json 格式无效")
    if len(version) > 64:
        raise ArknightsCatalogError("明日方舟资源版本格式无效")
    if not version:
        logger.warning("arknights game resource version file missing or empty")

    rows = parse_character_table(table)
    if not rows:
        raise ArknightsCatalogError("未解析到可招募干员")

    db.execute(delete(ArknightsOperator))
    now = now_naive()
    for row in rows:
        db.add(
            ArknightsOperator(
                char_id=row["char_id"],
                name=row["name"],
                rarity=row["rarity"],
                profession=row["profession"],
                profession_label=row["profession_label"],
                sort_id=row["sort_id"],
                updated_at=now,
            )
        )

    if meta is None:
        meta = ArknightsCatalogMeta(id=META_ROW_ID)
        db.add(meta)
    meta.source_version = version or None
    meta.operator_count = len(rows)
    meta.synced_at = now
    meta.note = source_note
    result = _catalog_result(meta, updated=True)
    db.commit()

    logger.info("arknights catalog synced: %s operators, version=%s", len(rows), version)
    return result


def _catalog_result(meta: ArknightsCatalogMeta, *, updated: bool) -> dict[str, Any]:
    return {
        "operator_count": meta.operator_count,
        "source_version": meta.source_version,
        "synced_at": meta.synced_at.isoformat() if meta.synced_at else None,
        "updated": updated,
    }
