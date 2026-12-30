"""摸鱼合集云端存档数据库读写服务（按 user_id + game_id 隔离）。"""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any

from sqlalchemy import null, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.timeutil import now_naive
from app.models.moyu import MoyuGameSave
from app.services.moyu.catalog import get_game_spec

MAX_SAVE_BYTES = 4 * 1024 * 1024  # 4 MiB per game save snapshot
MAX_STORAGE_KEYS = 2000
# SQLite 和 MariaDB 都只接受能在有符号 INT 内递增的基线。
MAX_BASELINE = 2**31 - 2
_CONFLICT = "存档已更新或已重置，请重新检查云存档后再操作"


class MoyuSaveError(Exception):
    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message


def _format_dt(value: datetime | None) -> str | None:
    if value is None:
        return None
    return value.isoformat()


def _serialize_size(storage: dict[str, str], indexeddb: dict[str, Any] | None) -> int:
    payload = {"storage": storage}
    if indexeddb is not None:
        payload["indexeddb"] = indexeddb
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return len(raw)


def _validate_storage(storage: Any) -> dict[str, str]:
    if storage is None:
        return {}
    if not isinstance(storage, dict):
        raise MoyuSaveError(400, "存档 storage 必须是键值对象")
    if len(storage) > MAX_STORAGE_KEYS:
        raise MoyuSaveError(400, f"存档键数量超过上限（最多 {MAX_STORAGE_KEYS} 项）")
    cleaned: dict[str, str] = {}
    for key, val in storage.items():
        if not isinstance(key, str) or len(key) > 512:
            raise MoyuSaveError(400, "存档键名非法")
        cleaned[key] = val if isinstance(val, str) else json.dumps(val, ensure_ascii=False)
    return cleaned


def _validate_indexeddb(indexeddb: Any) -> dict[str, Any] | None:
    if indexeddb is None:
        return None
    if not isinstance(indexeddb, dict):
        raise MoyuSaveError(400, "存档 indexeddb 必须是对象")
    if len(indexeddb) > 32:
        raise MoyuSaveError(400, "存档 indexeddb 数据库数量超过上限")
    cleaned: dict[str, Any] = {}
    for db_name, stores in indexeddb.items():
        if not isinstance(db_name, str) or len(db_name) > 128 or not isinstance(stores, dict):
            raise MoyuSaveError(400, "存档 indexeddb 结构非法")
        if len(stores) > 64:
            raise MoyuSaveError(400, "存档 indexeddb 对象仓库数量超过上限")
        store_out: dict[str, list[dict[str, Any]]] = {}
        for store_name, records in stores.items():
            if not isinstance(store_name, str) or len(store_name) > 128 or not isinstance(records, list):
                raise MoyuSaveError(400, "存档 indexeddb 记录结构非法")
            items: list[dict[str, Any]] = []
            for rec in records:
                if not isinstance(rec, dict) or "key" not in rec or "value" not in rec:
                    raise MoyuSaveError(400, "存档 indexeddb 记录缺少 key 或 value")
                items.append({"key": rec["key"], "value": rec["value"]})
            store_out[store_name] = items
        cleaned[db_name] = store_out
    return cleaned


def get_game_save(db: Session, user_id: int, game_id: str) -> dict[str, Any]:
    spec = get_game_spec(game_id)
    row = db.scalar(
        select(MoyuGameSave).where(
            MoyuGameSave.user_id == user_id,
            MoyuGameSave.game_id == spec.id,
        )
    )
    if row is None or row.is_deleted:
        return {
            "game_id": spec.id,
            "exists": False,
            "storage": {},
            "indexeddb": None,
            "save_bytes": 0,
            "revision": row.revision if row is not None else 0,
            "updated_at": None,
        }
    return {
        "game_id": spec.id,
        "exists": True,
        "storage": dict(row.storage_json or {}),
        "indexeddb": row.indexeddb_json if isinstance(row.indexeddb_json, dict) else None,
        "save_bytes": int(row.save_bytes or 0),
        "revision": int(row.revision or 1),
        "updated_at": _format_dt(row.updated_at),
    }


def get_user_save_summaries(db: Session, user_id: int, *, game_id: str | None = None) -> dict[str, dict[str, Any]]:
    stmt = select(
        MoyuGameSave.game_id,
        MoyuGameSave.is_deleted,
        MoyuGameSave.save_bytes,
        MoyuGameSave.revision,
        MoyuGameSave.updated_at,
    ).where(MoyuGameSave.user_id == user_id)
    if game_id is not None:
        stmt = stmt.where(MoyuGameSave.game_id == game_id)
    return {
        str(row.game_id): {
            "has_save": not row.is_deleted,
            "save_bytes": int(row.save_bytes or 0),
            "save_revision": int(row.revision or 1),
            "save_updated_at": None if row.is_deleted else _format_dt(row.updated_at),
        }
        for row in db.execute(stmt)
    }


def upsert_game_save(
    db: Session,
    user_id: int,
    game_id: str,
    *,
    storage: Any,
    indexeddb: Any = None,
    expected_revision: int | None = None,
) -> dict[str, Any]:
    spec = get_game_spec(game_id)
    cleaned_storage = _validate_storage(storage)
    cleaned_idb = _validate_indexeddb(indexeddb)
    size_bytes = _serialize_size(cleaned_storage, cleaned_idb)
    if size_bytes > MAX_SAVE_BYTES:
        raise MoyuSaveError(
            413,
            f"存档体积超出上限（当前 {size_bytes // 1024} KB，上限 {MAX_SAVE_BYTES // 1024} KB）",
        )

    # 未携带版本的旧请求至多能创建，绝不能把读取到的当前版本当作客户端的写入基线。
    baseline = expected_revision if expected_revision is not None else 0
    identity = (MoyuGameSave.user_id == user_id, MoyuGameSave.game_id == spec.id)
    now = now_naive()
    values = {
        "is_deleted": False,
        "storage_json": cleaned_storage,
        "indexeddb_json": cleaned_idb,
        "save_bytes": size_bytes,
        "revision": baseline + 1,
        "updated_at": now,
    }
    try:
        if baseline == 0:
            db.add(MoyuGameSave(user_id=user_id, game_id=spec.id, created_at=now, **values))
        else:
            # SQLite 忽略 FOR UPDATE。把版本比较放进同一条 UPDATE，两个方言都只接受一个写者。
            result = db.execute(
                update(MoyuGameSave).where(*identity, MoyuGameSave.revision == baseline).values(**values)
            )
            if result.rowcount != 1:
                raise MoyuSaveError(409, _CONFLICT)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        # 首次创建竞争由唯一约束裁决。失败者不能转成对获胜者的更新。
        if baseline == 0 and db.scalar(select(MoyuGameSave.id).where(*identity)) is not None:
            raise MoyuSaveError(409, _CONFLICT) from exc
        raise
    except Exception:
        db.rollback()
        raise

    # 不在提交后重新读行；后来者可能已经写入下一版本。
    return {
        "game_id": spec.id,
        "exists": True,
        "save_bytes": size_bytes,
        "revision": baseline + 1,
        "updated_at": _format_dt(now),
    }


def delete_game_save(db: Session, user_id: int, game_id: str, *, expected_revision: int) -> dict[str, Any]:
    spec = get_game_spec(game_id)
    # 重置和保存竞争同一个版本；保留唯一键，防止旧标签页在重建后再次命中 v1。
    try:
        result = db.execute(
            update(MoyuGameSave)
            .where(
                MoyuGameSave.user_id == user_id,
                MoyuGameSave.game_id == spec.id,
                MoyuGameSave.revision == expected_revision,
                MoyuGameSave.is_deleted.is_(False),
            )
            .values(
                is_deleted=True,
                storage_json={},
                indexeddb_json=null(),
                save_bytes=0,
                revision=expected_revision + 1,
                updated_at=now_naive(),
            )
        )
        if result.rowcount != 1:
            raise MoyuSaveError(409, _CONFLICT)
        db.commit()
    except Exception:
        db.rollback()
        raise
    return {"ok": True, "deleted": True, "revision": expected_revision + 1}
