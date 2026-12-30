"""塔科夫用户 3×4 收集摆放：按 PVP/PVE 分开，按版本替换布局和勾选。"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import and_, select, update
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.core.timeutil import now_naive
from app.models.tarkov import (
    TarkovUserCollectionLayout,
    TarkovUserCollectionOwn,
    TarkovUserCollectionPlacement,
)
from app.models.user import User
from app.services.tarkov import catalog, collection, items, tasks
from app.services.tarkov import collection_owns as owns
from app.services.tarkov.game_mode import current_game_mode, game_mode_scope, parse_game_mode

GRID_MAX = 14
PLACEMENT_MAX = owns.MERGE_MAX


class TarkovCollectionLayoutError(Exception):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def _mode(game_mode: str | None = None) -> str:
    return parse_game_mode(game_mode) if game_mode is not None else current_game_mode()


def _placement_out(row: TarkovUserCollectionPlacement) -> dict[str, Any]:
    return {
        "item_id": str(row.item_id),
        "col": int(row.col),
        "row": int(row.row),
        "rotated": bool(row.rotated),
    }


def _collection_sizes(db: Session, mode: str) -> dict[str, tuple[int, int]]:
    # 展示接口缺目录时会回源、提交事务，并把未知尺寸补作 1×1。写入只认本模式的库内原文。
    unavailable = "收集目录或物品尺寸不完整，请刷新图鉴后重试"
    with game_mode_scope(mode):
        try:
            _, rows, _, _, _ = tasks.load_parsed_tasks(db, ensure=False)
            ident = collection.find_collector_task_id(rows)
            index = catalog.peek_items_index(db)
            if not ident or not index or not index.full:
                raise TarkovCollectionLayoutError(unavailable, 503)
            _, _, _, by_id, quest_items, locale = tasks.task_detail_base(db)
            detail = tasks.project_task_detail(
                by_id.get(ident, {}), locale, quest_items=quest_items, tasks_by_id=by_id, include_unlocks=False
            )
        except (tasks.TarkovTasksError, items.TarkovItemsError) as exc:
            raise TarkovCollectionLayoutError(unavailable, 503) from exc
    sizes = {}
    for item in collection.extract_collection_items(detail or {}):
        raw = index.get(item["id"], {})
        width, height = raw.get("width"), raw.get("height")
        if type(width) is not int or type(height) is not int or min(width, height) < 1:
            raise TarkovCollectionLayoutError(unavailable, 503)
        sizes[item["id"]] = width, height
    if not sizes:
        raise TarkovCollectionLayoutError(unavailable, 503)
    return sizes


def _validate_placements(raw: list[Any], sizes: dict[str, tuple[int, int]]) -> list[dict[str, Any]]:
    seen: set[str] = set()
    occupied: set[tuple[int, int]] = set()
    out: list[dict[str, Any]] = []
    for number, item in enumerate(raw, 1):
        prefix = f"收集布局第 {number} 项"
        if not isinstance(item, dict):
            raise TarkovCollectionLayoutError(prefix + "格式无效", 422)
        ident = item.get("item_id", item.get("itemId"))
        if (
            not isinstance(ident, str)
            or not ident
            or len(ident) > owns.ITEM_ID_MAX
            or ident.strip() != ident
            or ident not in sizes
            or ident in seen
        ):
            raise TarkovCollectionLayoutError(prefix + "道具 ID 无效、不在当前收集目录或重复", 422)
        seen.add(ident)
        col, row, rotated = item.get("col"), item.get("row"), item.get("rotated", False)
        if type(col) is not int or type(row) is not int or not isinstance(rotated, bool):
            raise TarkovCollectionLayoutError(prefix + "坐标或旋转值无效", 422)
        width, height = sizes[ident]
        if rotated:
            width, height = height, width
        if col < 0 or row < 0 or col + width > GRID_MAX or row + height > GRID_MAX:
            raise TarkovCollectionLayoutError(prefix + "超出网格范围", 422)
        cells = {(x, y) for x in range(col, col + width) for y in range(row, row + height)}
        if not occupied.isdisjoint(cells):
            raise TarkovCollectionLayoutError(prefix + "与其他道具重叠", 422)
        occupied.update(cells)
        out.append({"item_id": ident, "col": col, "row": row, "rotated": rotated})
    return out


def has_saved_layout(
    db: Session,
    user_id: int,
    *,
    game_mode: str | None = None,
) -> bool:
    mode = _mode(game_mode)
    if (
        db.scalar(
            select(TarkovUserCollectionLayout.user_id)
            .where(
                TarkovUserCollectionLayout.user_id == user_id,
                TarkovUserCollectionLayout.game_mode == mode,
            )
            .limit(1)
        )
        is not None
    ):
        return True
    return (
        db.scalar(
            select(TarkovUserCollectionPlacement.item_id)
            .where(
                TarkovUserCollectionPlacement.user_id == user_id,
                TarkovUserCollectionPlacement.game_mode == mode,
            )
            .limit(1)
        )
        is not None
    )


def _claim_revision(db: Session, user_id: int, mode: str, expected: int, stamp: datetime) -> bool:
    """抢占版本，返回本事务是否新建标记。已有零版本空布局不算首次保存。"""
    marker = TarkovUserCollectionLayout.__table__
    if expected == 0:
        # 直接尝试创建第一版，以实际插入行数区分旧标记，不能用鉴权时的快照判断。
        values = dict(user_id=user_id, game_mode=mode, revision=1, updated_at=stamp)
        if db.get_bind().dialect.name == "sqlite":
            insert = sqlite_insert(marker).values(**values).on_conflict_do_nothing()
        else:
            insert = mysql_insert(marker).values(**values).prefix_with("IGNORE")
        if db.execute(insert).rowcount == 1:
            return True
    result = db.execute(
        update(marker)
        .where(marker.c.user_id == user_id, marker.c.game_mode == mode, marker.c.revision == expected)
        .values(revision=marker.c.revision + 1, updated_at=stamp)
    )
    if result.rowcount != 1:
        raise TarkovCollectionLayoutError("收集布局已被其他页面更新，请刷新后核对草稿", 409)
    return False


def get_layout(
    db: Session,
    user_id: int,
    *,
    game_mode: str | None = None,
) -> dict[str, Any]:
    # 一条语句读取版本和内容，避免两次 SELECT 之间的提交拼出错误基线。
    mode = _mode(game_mode)
    marker = TarkovUserCollectionLayout
    placement = TarkovUserCollectionPlacement
    own = TarkovUserCollectionOwn
    rows = db.execute(
        select(marker.revision, placement, own.item_id)
        .select_from(User)
        .outerjoin(marker, and_(marker.user_id == User.id, marker.game_mode == mode))
        .outerjoin(placement, and_(placement.user_id == User.id, placement.game_mode == mode))
        .outerjoin(
            own,
            and_(marker.user_id.is_(None), placement.user_id.is_(None), own.user_id == User.id, own.game_mode == mode),
        )
        .where(User.id == user_id)
        .order_by(placement.row, placement.col, placement.item_id, own.created_at, own.item_id)
        .execution_options(populate_existing=True)
    ).all()
    revision = rows[0][0] if rows else None
    placements = [_placement_out(item) for _, item, _ in rows if item is not None]
    legacy_item_ids = [item_id for _, _, item_id in rows if item_id is not None]
    result = {
        "placements": placements,
        "saved": revision is not None or bool(placements),
        "revision": revision or 0,
    }
    if legacy_item_ids:
        result["legacy_item_ids"] = legacy_item_ids
    return result


def list_placements(
    db: Session,
    user_id: int,
    *,
    game_mode: str | None = None,
) -> list[dict[str, Any]]:
    mode = _mode(game_mode)
    rows = db.scalars(
        select(TarkovUserCollectionPlacement)
        .where(
            TarkovUserCollectionPlacement.user_id == user_id,
            TarkovUserCollectionPlacement.game_mode == mode,
        )
        .order_by(
            TarkovUserCollectionPlacement.row.asc(),
            TarkovUserCollectionPlacement.col.asc(),
            TarkovUserCollectionPlacement.item_id.asc(),
        )
    ).all()
    return [_placement_out(row) for row in rows]


def replace_layout(
    db: Session,
    user: User,
    placements: Any,
    *,
    game_mode: str | None = None,
    expected_revision: int | None = None,
    confirmed_remove_item_ids: list[str] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    mode = _mode(game_mode)
    stamp = now or now_naive()
    confirmed = set(confirmed_remove_item_ids or [])
    if expected_revision is None:
        raise TarkovCollectionLayoutError("收集布局缺少版本，请更新页面后重新读取", 409)
    if expected_revision >= 2**31 - 1:
        raise TarkovCollectionLayoutError("收集布局版本已达上限，已暂停写入", 409)
    if not isinstance(placements, list) or len(placements) > PLACEMENT_MAX:
        raise TarkovCollectionLayoutError("收集布局必须是有效的摆放列表", 422)
    # 只有显式空数组表示主动清空，仍需通过版本和历史勾选检查。
    sizes = _collection_sizes(db, mode) if placements else {}
    incoming = _validate_placements(placements, sizes)
    new_marker = _claim_revision(db, user.id, mode, expected_revision, stamp)
    rows = db.scalars(
        select(TarkovUserCollectionPlacement)
        .where(
            TarkovUserCollectionPlacement.user_id == user.id,
            TarkovUserCollectionPlacement.game_mode == mode,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    ).all()
    have = {str(row.item_id): row for row in rows}
    if incoming and have.keys() - sizes.keys():
        raise TarkovCollectionLayoutError("历史摆放含当前目录外的道具，已保留原记录，请刷新图鉴后重试", 409)
    want = {row["item_id"] for row in incoming}
    first_layout_save = new_marker and not have
    if confirmed and not first_layout_save:
        raise TarkovCollectionLayoutError("当前布局不接受历史勾选确认，请刷新后重试", 409)
    # 旧勾选接口不推进布局版本。按标记、摆放、勾选的顺序锁定并核对，同一事务内一起替换。
    try:
        owns.replace_owns(
            db,
            user,
            [row["item_id"] for row in incoming],
            game_mode=mode,
            now=stamp,
            previous_placements=set(have),
            confirmed_removals=confirmed if first_layout_save else None,
        )
    except owns.TarkovCollectionOwnsError as exc:
        raise TarkovCollectionLayoutError(exc.message, exc.status_code) from exc
    for ident, row in have.items():
        if ident not in want:
            db.delete(row)
    for item in incoming:
        ident = item["item_id"]
        current = have.get(ident)
        if current is None:
            db.add(
                TarkovUserCollectionPlacement(
                    user_id=user.id,
                    game_mode=mode,
                    item_id=ident,
                    col=item["col"],
                    row=item["row"],
                    rotated=item["rotated"],
                    updated_at=stamp,
                )
            )
            continue
        current.col = item["col"]
        current.row = item["row"]
        current.rotated = item["rotated"]
        current.updated_at = stamp
    db.flush()
    sorted_placements = [
        {
            "item_id": str(item["item_id"]),
            "col": int(item["col"]),
            "row": int(item["row"]),
            "rotated": bool(item["rotated"]),
        }
        for item in sorted(incoming, key=lambda row: (row["row"], row["col"], row["item_id"]))
    ]
    return {
        "placements": sorted_placements,
        "saved": True,
        "revision": expected_revision + 1,
    }
