"""塔科夫用户战局日志：本机解析后的摘要落库，不含原文。"""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from datetime import datetime
from typing import Any

from sqlalchemy import delete, func, or_, select
from sqlalchemy.exc import IntegrityError, InvalidRequestError, OperationalError
from sqlalchemy.orm import Session

from app.core.timeutil import now_naive
from app.models.tarkov import TarkovUserRaidLog
from app.models.user import User
from app.services.tarkov.task_dones import is_contended

IMPORT_MAX = 500
KEEP_MAX = 2000
FOLDER_MAX = 256
RAID_ID_MAX = 64
LOCATION_MAX = 128
MAP_ID_MAX = 64
MAP_LABEL_MAX = 64
MODE_MAX = 32
CLOCK_MAX = 64

# 出站地点标签（location）与地图 slug（map_id）仅接受安全 ASCII 子集，避免路径遍历/控制字符/逗号拼接进入云端摘要。
_OUTBOUND_LOCATION_RE = re.compile(r"^[A-Za-z0-9 _\-()]+$")
_OUTBOUND_MAP_ID_RE = re.compile(r"^[a-z0-9_-]+$")
_NON_ORM_KEYS = frozenset(
    {
        "weak_identity",
        "location_invalid",
        "location_invalid_reason",
        "map_id_invalid",
        "map_id_invalid_reason",
    }
)


class TarkovRaidLogsError(Exception):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def _clip(raw: Any, limit: int) -> str:
    return str(raw or "").strip()[:limit]


def is_weak_identity(raid_id: str, started_at: str) -> bool:
    """既无 raid_id 又无 started_at 的弱身份战局摘要。"""
    return not raid_id and not started_at


def raid_dedupe_key(
    folder: str,
    raid_id: str,
    started_at: str,
    map_id: str,
    aborted: bool,
    ended_at: str = "",
) -> str:
    # 与 0147 的历史行转换保持一致：有 raid_id 或 started_at 时保持 v2: 公式不变，避免重写历史键。
    # 仅在既无 raid_id 又无 started_at 的弱身份记录上使用 v2w:，纳入 ended_at 区分同夹多次退出。
    if raid_id:
        identity: list[Any] = [folder, raid_id]
        prefix = "v2:"
    elif started_at:
        identity = [folder, started_at, map_id, aborted]
        prefix = "v2:"
    else:
        identity = [folder, started_at, map_id, aborted, ended_at]
        prefix = "v2w:"
    encoded = json.dumps(identity, ensure_ascii=False, separators=(",", ":")).encode()
    return prefix + hashlib.sha256(encoded).hexdigest()


def _has_control_char(text: str) -> bool:
    return any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in text)


def validate_outbound_location(raw: Any) -> tuple[str, str | None]:
    """校验出站 location 标签：非法值清空为 "" 并返回固定原因码，不截断、不连带拒收同批有效行。"""
    if raw is None:
        return "", None
    if not isinstance(raw, str):
        return "", "non_string"
    if _has_control_char(raw):
        return "", "control_char"
    text = raw.strip()
    if not text:
        return "", None
    if ".." in text or "/" in text or "\\" in text:
        return "", "path_like"
    if len(text) > LOCATION_MAX:
        return "", "too_long"
    if not _OUTBOUND_LOCATION_RE.fullmatch(text):
        return "", "invalid_charset"
    return text, None


def validate_outbound_map_id(raw: Any) -> tuple[str, str | None]:
    """校验出站 map_id slug：先转小写并检查长度（保护身份不截断），再检查安全字符集与路径片段。"""
    if raw is None:
        return "", None
    if not isinstance(raw, str):
        return "", "non_string"
    if _has_control_char(raw):
        return "", "control_char"
    text = raw.strip().lower()
    if not text:
        return "", None
    if len(text) > MAP_ID_MAX:
        return "", "too_long"
    if ".." in text or "/" in text or "\\" in text:
        return "", "path_like"
    if not _OUTBOUND_MAP_ID_RE.fullmatch(text):
        return "", "invalid_charset"
    return text, None


def _keep_raid(item: dict[str, Any]) -> bool:
    if item.get("raid_id") or item.get("started_at") or item.get("ended_at"):
        return True
    return bool(item.get("aborted") and item.get("map_id"))


_STRING_FIELDS = (
    "folder",
    "raid_id",
    "location",
    "map_id",
    "map_label",
    "raid_mode",
    "session_mode",
    "started_at",
    "ended_at",
)
_BOOL_FIELDS = ("reconnected", "aborted")


def normalize_raid_id(raw: Any) -> str | None:
    """Bounded raid ID normalization aligned with frontend `normalizeRaidId`.

    Preserves punctuation and expanding Unicode IDs without truncation; rejects
    values longer than RAID_ID_MAX code points.
    """
    raid_id = str(raw or "").strip()
    if len(raid_id) > RAID_ID_MAX:
        return None
    # Unicode 大写转换可能扩长；不因规范化而截断有效 ID。
    upper_id = raid_id.upper()
    return upper_id if len(upper_id) <= RAID_ID_MAX else raid_id


def normalize_raid(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    folder = str(raw.get("folder") or "").strip()
    raid_id = normalize_raid_id(raw.get("raid_id"))
    started_at = str(raw.get("started_at") or "").strip()
    map_id, map_id_reason = validate_outbound_map_id(raw.get("map_id"))
    location, location_reason = validate_outbound_location(raw.get("location"))
    raid_mode = str(raw.get("raid_mode") or "").strip().lower()
    session_mode = str(raw.get("session_mode") or "").strip().lower()
    # 小写可能增加码点数。超限摘要按无效行计数，不能截成另一种模式/地图或抢占批内去重键。
    if (
        raid_id is None
        or len(raid_mode) > MODE_MAX
        or len(session_mode) > MODE_MAX
        or len(folder) > FOLDER_MAX
        or len(started_at) > CLOCK_MAX
        or map_id_reason == "too_long"
    ):
        return None
    ended_at = _clip(raw.get("ended_at"), CLOCK_MAX)
    aborted = bool(raw.get("aborted"))
    item = {
        "folder": folder,
        "raid_id": raid_id,
        "location": location,
        "map_id": map_id,
        "map_label": _clip(raw.get("map_label"), MAP_LABEL_MAX),
        "raid_mode": raid_mode,
        "session_mode": session_mode,
        "started_at": started_at,
        "ended_at": ended_at,
        "reconnected": bool(raw.get("reconnected")),
        "aborted": aborted,
        "dedupe_key": raid_dedupe_key(folder, raid_id, started_at, map_id, aborted, ended_at=ended_at),
        "weak_identity": is_weak_identity(raid_id, started_at),
        "location_invalid": location_reason is not None,
        "location_invalid_reason": location_reason,
        "map_id_invalid": map_id_reason is not None,
        "map_id_invalid_reason": map_id_reason,
    }
    if not _keep_raid(item):
        return None
    return item


def _count_user_raids(db: Session, user_id: int) -> int:
    return int(
        db.scalar(select(func.count()).select_from(TarkovUserRaidLog).where(TarkovUserRaidLog.user_id == user_id)) or 0
    )


def _prune_oldest(db: Session, user_id: int) -> tuple[int, int]:
    """每人只留按开局时间最近的 KEEP_MAX 局；返回 (pruned, retained)。"""
    stale = list(
        db.scalars(
            select(TarkovUserRaidLog.id)
            .where(TarkovUserRaidLog.user_id == user_id)
            .order_by(TarkovUserRaidLog.started_at.desc(), TarkovUserRaidLog.id.desc())
            .offset(KEEP_MAX)
        ).all()
    )
    for start in range(0, len(stale), IMPORT_MAX):
        db.execute(
            delete(TarkovUserRaidLog)
            .where(TarkovUserRaidLog.id.in_(stale[start : start + IMPORT_MAX]))
            .execution_options(synchronize_session=False)
        )
    return len(stale), _count_user_raids(db, user_id)


def _is_raid_key_conflict(exc: IntegrityError) -> bool:
    error = exc.orig
    if isinstance(error, sqlite3.IntegrityError):
        return getattr(error, "sqlite_errorcode", None) == sqlite3.SQLITE_CONSTRAINT_UNIQUE and str(error) == (
            "UNIQUE constraint failed: tarkov_user_raid_logs.user_id, tarkov_user_raid_logs.dedupe_key"
        )
    # MariaDB / PyMySQL：1062 可能来自别的唯一键，只认本表的指定约束。
    args = getattr(error, "args", ())
    if len(args) < 2 or args[0] != 1062 or not isinstance(args[1], str):
        return False
    return args[1].endswith(
        (
            " for key 'uq_tarkov_user_raid_logs_user_dedupe'",
            " for key 'tarkov_user_raid_logs.uq_tarkov_user_raid_logs_user_dedupe'",
        )
    )


def import_raids(db: Session, user: User, raids: list[Any], *, replace: bool = False) -> dict[str, int]:
    """只用于鉴权后尚未写入的导入请求，拥有整笔事务。组合写入仍用 upsert_raids。"""
    if db.in_nested_transaction() or db.new or db.dirty or db.deleted:
        raise InvalidRequestError("战局导入需要独立事务")
    for attempt in range(2):
        try:
            result = upsert_raids(db, user, raids, replace=replace)
            db.commit()
            break
        except IntegrityError as exc:
            # 回滚后重新查整批、重算变更数和裁剪范围，不沿用冲突前的快照或计数。
            db.rollback()
            if attempt or not _is_raid_key_conflict(exc):
                raise
        except OperationalError as exc:
            db.rollback()
            if not is_contended(exc):
                raise
            if attempt:
                raise TarkovRaidLogsError("战局导入并发冲突，请稍后重试", 409) from exc
    return result


def upsert_raids(
    db: Session,
    user: User,
    raids: list[Any],
    *,
    now: datetime | None = None,
    replace: bool = False,
) -> dict[str, int]:
    stamp = now or now_naive()
    incoming: list[tuple[dict[str, Any], frozenset[str]]] = []
    seen: set[str] = set()
    for raw in raids or []:
        item = normalize_raid(raw)
        if item is None or item["dedupe_key"] in seen:
            continue
        seen.add(item["dedupe_key"])
        incoming.append((item, frozenset(raw.keys())))
        if len(incoming) >= IMPORT_MAX:
            break
    if not incoming:
        return {
            "inserted": 0,
            "updated": 0,
            "unchanged": 0,
            "skipped": len(raids or []),
            "total": 0,
            "pruned": 0,
            "retained": _count_user_raids(db, user.id),
            "retention_limit": KEEP_MAX,
            "location_cleared": 0,
            "map_id_cleared": 0,
        }

    keys = [item["dedupe_key"] for item, _ in incoming]
    existing_rows = db.scalars(
        select(TarkovUserRaidLog).where(
            TarkovUserRaidLog.user_id == user.id,
            TarkovUserRaidLog.dedupe_key.in_(keys),
        )
    ).all()
    by_key = {row.dedupe_key: row for row in existing_rows}
    inserted = 0
    updated = 0
    location_cleared = 0
    map_id_cleared = 0
    for item, provided in incoming:
        if item.get("location_invalid"):
            location_cleared += 1
        if item.get("map_id_invalid"):
            map_id_cleared += 1
        row = by_key.get(item["dedupe_key"])
        if row is None:
            orm_item = {k: v for k, v in item.items() if k not in _NON_ORM_KEYS}
            db.add(
                TarkovUserRaidLog(
                    user_id=user.id,
                    created_at=stamp,
                    updated_at=stamp,
                    **orm_item,
                )
            )
            inserted += 1
            continue
        changed = False
        for field in _STRING_FIELDS:
            if field not in provided:
                continue
            val = item[field]
            if not replace and val == "":
                continue
            if getattr(row, field) != val:
                setattr(row, field, val)
                changed = True
        for field in _BOOL_FIELDS:
            if field not in provided:
                continue
            val = item[field]
            if not replace and not val:
                continue
            if getattr(row, field) != val:
                setattr(row, field, val)
                changed = True
        if changed:
            row.updated_at = stamp
            updated += 1
    db.flush()
    pruned, retained = _prune_oldest(db, user.id)
    return {
        "inserted": inserted,
        "updated": updated,
        "unchanged": len(incoming) - inserted - updated,
        "skipped": len(raids) - len(incoming),
        "total": inserted + updated,
        "pruned": pruned,
        "retained": retained,
        "retention_limit": KEEP_MAX,
        "location_cleared": location_cleared,
        "map_id_cleared": map_id_cleared,
    }


def serialize_raid(row: TarkovUserRaidLog) -> dict[str, Any]:
    # 旧 SQLite 行可能存有超长模式。仅将异常字段按未知值返回，不修改历史摘要。
    return {
        "id": row.id,
        "folder": row.folder,
        "raid_id": row.raid_id,
        "location": row.location,
        "map_id": row.map_id,
        "map_label": row.map_label,
        "raid_mode": row.raid_mode if len(row.raid_mode) <= MODE_MAX else "",
        "session_mode": row.session_mode if len(row.session_mode) <= MODE_MAX else "",
        "started_at": row.started_at,
        "ended_at": row.ended_at,
        "reconnected": bool(row.reconnected),
        "aborted": bool(row.aborted),
        "weak_identity": is_weak_identity(row.raid_id, row.started_at),
        "created_at": row.created_at.isoformat(timespec="seconds") if row.created_at else None,
        "updated_at": row.updated_at.isoformat(timespec="seconds") if row.updated_at else None,
    }


def list_raids(
    db: Session,
    user: User,
    *,
    map_id: str = "",
    limit: int = 30,
) -> dict[str, Any]:
    cap = max(1, min(int(limit or 30), 100))
    stmt = select(TarkovUserRaidLog).where(TarkovUserRaidLog.user_id == user.id)
    raw_map = (map_id or "").strip()
    slug = raw_map.lower()
    if slug:
        # 读端兼容历史混合大小写/首尾空白，不回写或改键旧行。
        normalized_col = func.lower(func.trim(TarkovUserRaidLog.map_id))
        if raw_map != slug:
            stmt = stmt.where(
                or_(
                    normalized_col == slug,
                    func.trim(TarkovUserRaidLog.map_id) == raw_map,
                )
            )
        else:
            stmt = stmt.where(normalized_col == slug)
    rows = db.scalars(
        stmt.order_by(
            TarkovUserRaidLog.started_at.desc(),
            TarkovUserRaidLog.id.desc(),
        ).limit(cap)
    ).all()
    return {"items": [serialize_raid(row) for row in rows]}
