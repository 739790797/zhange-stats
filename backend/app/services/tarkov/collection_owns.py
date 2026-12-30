"""塔科夫用户 3×4 收集勾选：按 PVP/PVE 分开，供个人中心收集格子。"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.timeutil import now_naive
from app.models.tarkov import TarkovUserCollectionOwn
from app.models.user import User
from app.services.tarkov.game_mode import current_game_mode, parse_game_mode

ITEM_ID_MAX = 64
MERGE_MAX = 200
OWNS_MAX = 400


class TarkovCollectionOwnsError(Exception):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def normalize_item_id(raw: str | None) -> str:
    ident = str(raw or "").strip()
    if not ident or len(ident) > ITEM_ID_MAX:
        raise TarkovCollectionOwnsError("收集道具 id 无效")
    return ident


def _mode(game_mode: str | None = None) -> str:
    return parse_game_mode(game_mode) if game_mode is not None else current_game_mode()


def list_item_ids(
    db: Session,
    user_id: int,
    *,
    game_mode: str | None = None,
) -> list[str]:
    mode = _mode(game_mode)
    rows = db.scalars(
        select(TarkovUserCollectionOwn.item_id)
        .where(
            TarkovUserCollectionOwn.user_id == user_id,
            TarkovUserCollectionOwn.game_mode == mode,
        )
        .order_by(
            TarkovUserCollectionOwn.created_at.asc(),
            TarkovUserCollectionOwn.item_id.asc(),
        )
    ).all()
    return [str(item_id) for item_id in rows]


def add_own(
    db: Session,
    user: User,
    item_id: str,
    *,
    game_mode: str | None = None,
    now: datetime | None = None,
) -> tuple[list[str], bool]:
    ident = normalize_item_id(item_id)
    mode = _mode(game_mode)
    existing = db.scalars(
        select(TarkovUserCollectionOwn).where(
            TarkovUserCollectionOwn.user_id == user.id,
            TarkovUserCollectionOwn.game_mode == mode,
            TarkovUserCollectionOwn.item_id == ident,
        )
    ).one_or_none()
    added = False
    if existing is None:
        have = db.scalar(
            select(func.count(TarkovUserCollectionOwn.item_id)).where(
                TarkovUserCollectionOwn.user_id == user.id,
                TarkovUserCollectionOwn.game_mode == mode,
            )
        )
        if int(have or 0) >= OWNS_MAX:
            raise TarkovCollectionOwnsError(f"最多记录 {OWNS_MAX} 件收集道具", 409)
        db.add(
            TarkovUserCollectionOwn(
                user_id=user.id,
                game_mode=mode,
                item_id=ident,
                created_at=now or now_naive(),
            )
        )
        db.flush()
        added = True
    return list_item_ids(db, user.id, game_mode=mode), added


def remove_own(
    db: Session,
    user: User,
    item_id: str,
    *,
    game_mode: str | None = None,
) -> tuple[list[str], bool]:
    ident = normalize_item_id(item_id)
    mode = _mode(game_mode)
    row = db.scalars(
        select(TarkovUserCollectionOwn).where(
            TarkovUserCollectionOwn.user_id == user.id,
            TarkovUserCollectionOwn.game_mode == mode,
            TarkovUserCollectionOwn.item_id == ident,
        )
    ).one_or_none()
    removed = False
    if row is not None:
        db.delete(row)
        db.flush()
        removed = True
    return list_item_ids(db, user.id, game_mode=mode), removed


def merge_owns(
    db: Session,
    user: User,
    item_ids: list[Any],
    *,
    game_mode: str | None = None,
    now: datetime | None = None,
) -> list[str]:
    mode = _mode(game_mode)
    stamp = now or now_naive()
    seen: set[str] = set()
    incoming: list[str] = []
    for raw in item_ids or []:
        try:
            ident = normalize_item_id(str(raw) if raw is not None else "")
        except TarkovCollectionOwnsError:
            continue
        if ident in seen:
            continue
        seen.add(ident)
        incoming.append(ident)
        if len(incoming) >= MERGE_MAX:
            break
    have = set(list_item_ids(db, user.id, game_mode=mode))
    room = OWNS_MAX - len(have)
    for ident in incoming:
        if ident in have:
            continue
        if room <= 0:
            break
        room -= 1
        db.add(
            TarkovUserCollectionOwn(
                user_id=user.id,
                game_mode=mode,
                item_id=ident,
                created_at=stamp,
            )
        )
        have.add(ident)
    db.flush()
    return list_item_ids(db, user.id, game_mode=mode)


def replace_owns(
    db: Session,
    user: User,
    item_ids: list[Any],
    *,
    game_mode: str | None = None,
    now: datetime | None = None,
    previous_placements: set[str] | None = None,
    confirmed_removals: set[str] | None = None,
) -> list[str]:
    mode = _mode(game_mode)
    stamp = now or now_naive()
    seen: set[str] = set()
    incoming: list[str] = []
    for raw in item_ids or []:
        try:
            ident = normalize_item_id(str(raw) if raw is not None else "")
        except TarkovCollectionOwnsError:
            continue
        if ident in seen:
            continue
        seen.add(ident)
        incoming.append(ident)
        if len(incoming) >= MERGE_MAX:
            break
    stmt = select(TarkovUserCollectionOwn).where(
        TarkovUserCollectionOwn.user_id == user.id,
        TarkovUserCollectionOwn.game_mode == mode,
    )
    if previous_placements is not None or confirmed_removals is not None:
        # 必须用当前读检查并替换同一批勾选，普通读可能仍停留在鉴权时的快照。
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    rows = db.scalars(stmt).all()
    have = {str(row.item_id): row for row in rows}
    want = set(incoming)
    if confirmed_removals is not None:
        # 首次保存只接受本次加锁读出的准确差集，避免复用过期确认。
        if have.keys() - want != confirmed_removals:
            raise TarkovCollectionOwnsError("首次保存会移除的历史勾选已变化，请重新核对并确认", 409)
    elif previous_placements is not None:
        # 布局未展示的新增勾选不可丢弃，旧接口取消的物品也不可随原摆放复活。
        unplaced = have.keys() - previous_placements
        unchecked = previous_placements - have.keys()
        if unplaced - want or unchecked & want:
            raise TarkovCollectionOwnsError("历史勾选与摆放不一致，已保留原记录，请核对后再保存", 409)
    for ident, row in have.items():
        if ident not in want:
            db.delete(row)
    for ident in incoming:
        if ident in have:
            continue
        db.add(
            TarkovUserCollectionOwn(
                user_id=user.id,
                game_mode=mode,
                item_id=ident,
                created_at=stamp,
            )
        )
    db.flush()
    return list_item_ids(db, user.id, game_mode=mode)
