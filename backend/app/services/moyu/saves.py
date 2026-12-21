"""摸鱼合集云端存档数据库读写服务（按 user_id + game_id 隔离）。"""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.timeutil import now_naive
from app.models.moyu import MoyuGameSave
from app.services.moyu.catalog import get_game_spec

MAX_SAVE_BYTES = 4 * 1024 * 1024  # 4 MiB per game save snapshot
MAX_STORAGE_KEYS = 2000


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
    if row is None:
        return {
            "game_id": spec.id,
            "exists": False,
            "storage": {},
            "indexeddb": None,
            "save_bytes": 0,
            "revision": 0,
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


def get_user_save_summaries(db: Session, user_id: int) -> dict[str, dict[str, Any]]:
    rows = db.scalars(select(MoyuGameSave).where(MoyuGameSave.user_id == user_id)).all()
    return {
        str(row.game_id): {
            "has_save": True,
            "save_bytes": int(row.save_bytes or 0),
            "save_revision": int(row.revision or 1),
            "save_updated_at": _format_dt(row.updated_at),
        }
        for row in rows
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

    def _apply() -> MoyuGameSave:
        row = db.scalar(
            select(MoyuGameSave)
            .where(MoyuGameSave.user_id == user_id, MoyuGameSave.game_id == spec.id)
            .with_for_update()
        )
        now = now_naive()
        if row is None:
            if expected_revision not in (None, 0):
                raise MoyuSaveError(409, "存档已被重置或在其他标签页变更，请刷新游戏后重试")
            row = MoyuGameSave(
                user_id=user_id,
                game_id=spec.id,
                storage_json=cleaned_storage,
                indexeddb_json=cleaned_idb,
                save_bytes=size_bytes,
                revision=1,
                created_at=now,
                updated_at=now,
            )
            db.add(row)
            db.flush()
            return row

        if expected_revision is not None and int(row.revision) != int(expected_revision):
            raise MoyuSaveError(409, "其他标签页或设备已更新该存档，请刷新游戏后再保存")

        row.storage_json = cleaned_storage
        row.indexeddb_json = cleaned_idb
        row.save_bytes = size_bytes
        row.revision = int(row.revision) + 1
        row.updated_at = now
        db.flush()
        return row

    try:
        saved = _apply()
        db.commit()
    except IntegrityError:
        db.rollback()
        saved = _apply()
        db.commit()
    except Exception:
        db.rollback()
        raise

    return {
        "game_id": spec.id,
        "exists": True,
        "save_bytes": int(saved.save_bytes),
        "revision": int(saved.revision),
        "updated_at": _format_dt(saved.updated_at),
    }


def delete_game_save(db: Session, user_id: int, game_id: str) -> dict[str, Any]:
    spec = get_game_spec(game_id)
    result = db.execute(
        delete(MoyuGameSave).where(
            MoyuGameSave.user_id == user_id,
            MoyuGameSave.game_id == spec.id,
        )
    )
    db.commit()
    return {"ok": True, "deleted": bool(result.rowcount)}
