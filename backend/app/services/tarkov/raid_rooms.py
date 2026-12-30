"""塔科夫联机大厅房间：用户创建、并集勾选、自由涂鸦画板。"""

from __future__ import annotations

import json
import logging
import secrets
import threading
import time
from collections.abc import Callable, Iterable
from datetime import datetime, timedelta
from typing import Any, TypeVar

from sqlalchemy import delete, exists, func, or_, select
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.core.security import hash_password
from app.core.timeutil import now_naive, to_naive
from app.models.tarkov import (
    TarkovRaidRoom,
    TarkovRaidRoomKeyBring,
    TarkovRaidRoomMark,
    TarkovRaidRoomMember,
    TarkovRaidRoomObjectiveDone,
    TarkovRaidRoomTaskClaim,
)
from app.models.user import User
from app.services.tarkov.game_mode import (
    current_game_mode,
    game_mode_scope,
    parse_game_mode,
)
from app.services.tarkov.key_owns import list_owns_for_users
from app.services.tarkov.raid_rooms_marks import (
    _mark_count as _mark_count,
    add_mark as add_mark,
    clear_marks as clear_marks,
    move_text_mark as move_text_mark,
    remove_mark as remove_mark,
    undo_own_mark as undo_own_mark,
)
from app.services.tarkov.raid_rooms_parsing import (
    JOIN_RATE_LIMIT as JOIN_RATE_LIMIT,
    JOIN_RATE_WINDOW_SEC as JOIN_RATE_WINDOW_SEC,
    LIVE_RAID_PHASE_KINDS as LIVE_RAID_PHASE_KINDS,
    LOBBY_RATE_LIMIT as LOBBY_RATE_LIMIT,
    LOBBY_RATE_WINDOW_SEC as LOBBY_RATE_WINDOW_SEC,
    MARK_PIN as MARK_PIN,
    MAX_MEMBERS,
    MAX_ROOM_MARKS as MAX_ROOM_MARKS,
    MAX_ROOM_TITLE_LEN,
    MAX_STROKE_POINTS as MAX_STROKE_POINTS,
    MAX_TEXT_LEN as MAX_TEXT_LEN,
    MAX_TEXTS as MAX_TEXTS,
    MAX_UNIQUE_KEYS,
    MAX_UNIQUE_OBJECTIVES,
    MAX_UNIQUE_TASKS,
    MEMBER_IDLE_SECONDS,
    MEMBER_TOUCH_MIN_INTERVAL_SEC,
    PUBLIC_ID_LEN,
    RESERVED_PUBLIC_IDS,
    ROOM_GET_RATE_LIMIT as ROOM_GET_RATE_LIMIT,
    ROOM_GET_RATE_WINDOW_SEC as ROOM_GET_RATE_WINDOW_SEC,
    SLOT_PUBLIC_IDS as SLOT_PUBLIC_IDS,
    VIEWER_SNAPSHOT_FIELDS as VIEWER_SNAPSHOT_FIELDS,
    VIEW_MAP_PHASE_KINDS,
    RaidRoomError,
    _assert_join_password,
    _clean_create_visibility,
    _clip_lobby_page,
    _display_name,
    _is_deadlock_error as _is_deadlock_error,
    _is_record_changed_error as _is_record_changed_error,
    _is_retryable_error,
    _iso,
    _item_id,
    _load_started_ids,
    _lobby_occupant,
    _objective_id,
    _room_password_set,
    _serialize_room_preview,
    _task_id,
    _with_view_map,
    active_started_ids,
    build_raid_room_map_overlap,
    clean_create_visibility as clean_create_visibility,
    is_retryable_db_error as is_retryable_db_error,
    is_slot_public_id,
    join_rate_limit_keys as join_rate_limit_keys,
    lobby_rate_limit_keys as lobby_rate_limit_keys,
    normalize_public_id,
    normalize_raid_id,
    normalize_room_map_slug,
    parse_draw_draft as parse_draw_draft,
    parse_log_phase as parse_log_phase,
    parse_player_fix as parse_player_fix,
    room_display_title,
    serialize_mark,
    slot_index as slot_index,
    slot_public_id as slot_public_id,
    slot_title as slot_title,
    should_accept_log_phase as should_accept_log_phase,
    strip_viewer_flags as strip_viewer_flags,
)

logger = logging.getLogger(__name__)

_T = TypeVar("_T")
_EFFECTS_KEY = "tarkov_raid_room_effects"
# 按房间加锁：同一房间的写入串行到 commit 为止，不同房间互不阻塞（单 app 副本）。
# 进程内不再用一把全局锁，否则一个房间解析目录 / 校验口令会卡住全站所有房间。
_ROOM_LOCKS_LOCK = threading.Lock()
_ROOM_LOCKS: dict[str, tuple[threading.RLock, int]] = {}
_ROOM_LOCKS_MAX = 512
# 本线程持有的房间锁（键 -> 重入次数）与房间事务深度：换房时据此确认旧房的锁也在手里。
_TLS = threading.local()


def _held_room_keys() -> dict[str, int]:
    held = getattr(_TLS, "held", None)
    if held is None:
        held = {}
        _TLS.held = held
    return held


def _in_room_tx() -> bool:
    return int(getattr(_TLS, "tx_depth", 0) or 0) > 0


class _RoomLock:
    """房间锁的持有凭据：refcount 保证只在不被任何线程持有时回收。"""

    __slots__ = ("_key", "_lock")

    def __init__(self, key: str, lock: threading.RLock) -> None:
        self._key = key
        self._lock = lock

    def __enter__(self) -> _RoomLock:
        self._lock.acquire()
        held = _held_room_keys()
        held[self._key] = held.get(self._key, 0) + 1
        return self

    def __exit__(self, *_exc: object) -> None:
        self.release()

    def release(self) -> None:
        held = _held_room_keys()
        left = held.get(self._key, 0) - 1
        if left > 0:
            held[self._key] = left
        else:
            held.pop(self._key, None)
        self._lock.release()
        self._unref()

    def _unref(self) -> None:
        with _ROOM_LOCKS_LOCK:
            entry = _ROOM_LOCKS.get(self._key)
            if entry is None:
                return
            lock, refs = entry
            if refs <= 1:
                _ROOM_LOCKS.pop(self._key, None)
            else:
                _ROOM_LOCKS[self._key] = (lock, refs - 1)


def room_lock(public_id: str) -> _RoomLock:
    """房间级写锁。可重入：同一线程嵌套调用（路由 -> 服务）不会自锁。"""
    return _named_lock(normalize_public_id(public_id) or "create")


def seat_lock(user_id: int) -> _RoomLock:
    """仅建房和加入需要，先锁账号再按序锁房间。与合法房间号、建房桶分属不同键。"""
    return _named_lock(f"seat:{user_id}")


def _named_lock(key: str) -> _RoomLock:
    with _ROOM_LOCKS_LOCK:
        entry = _ROOM_LOCKS.get(key)
        if entry is None:
            entry = (threading.RLock(), 0)
        lock, refs = entry
        _ROOM_LOCKS[key] = (lock, refs + 1)
        if len(_ROOM_LOCKS) > _ROOM_LOCKS_MAX:
            _prune_room_locks_locked()
    return _RoomLock(key, lock)


def _prune_room_locks_locked() -> None:
    """只丢掉引用计数已归零（refs <= 0）的空闲条目；refs >= 1 表示正被持有或等待，绝不可驱逐。"""
    for key, (_lock, refs) in list(_ROOM_LOCKS.items()):
        if len(_ROOM_LOCKS) <= _ROOM_LOCKS_MAX:
            break
        if refs <= 0:
            _ROOM_LOCKS.pop(key, None)


def _effects(db: Session) -> dict[str, list[Any]]:
    box = db.info.get(_EFFECTS_KEY)
    if box is None:
        box = {"evict": [], "close": []}
        db.info[_EFFECTS_KEY] = box
    return box


def _queue_evict(db: Session, public_id: str, user_id: int) -> None:
    pid = normalize_public_id(str(public_id)) or str(public_id).strip().lower()
    pair = (pid, int(user_id))
    evicts = _effects(db)["evict"]
    if pair not in evicts:
        evicts.append(pair)


def _queue_close(db: Session, public_id: str, final_event: dict[str, Any] | None) -> None:
    pid = normalize_public_id(str(public_id)) or str(public_id).strip().lower()
    _effects(db)["close"].append((pid, final_event))


def take_room_effects(db: Session) -> dict[str, list[Any]]:
    """commit 成功后取走待办（踢 socket / 关房）。"""
    return db.info.pop(_EFFECTS_KEY, None) or {"evict": [], "close": []}


def discard_room_effects(db: Session) -> None:
    db.info.pop(_EFFECTS_KEY, None)


def apply_room_effects(effects: dict[str, list[Any]]) -> None:
    """先按人摘 socket（发 member_leave 告别后 4403），再关掉已解散的房间。"""
    from app.services.tarkov.raid_room_hub import hub

    for public_id, user_id in effects.get("evict") or []:
        hub.evict(public_id, user_id)
    for public_id, final_event in effects.get("close") or []:
        hub.close_room(public_id, payload=final_event)


def run_in_room_tx(
    db: Session,
    fn: Callable[[], _T],
    *,
    key: str = "",
    on_commit: Callable[[_T], None] | None = None,
    snapshot_read: bool = False,
    extra_keys: Callable[[], Iterable[str]] | None = None,
) -> _T:
    """跑一次房间事务：失败回滚并丢弃待办；commit 之后才动 WS hub。

    撞唯一键（别的进程刚写了同一座位 / 声明）时整笔重跑一次，读到已存在的行即按幂等成功处理。
    不用 SAVEPOINT：pysqlite 下 SAVEPOINT 若开启了事务，RELEASE 就等于提前 COMMIT。

    同一房间的写入都在 `room_lock` 里串行，但 WS 心跳等旁路仍可能碰到同一行，
    MariaDB 会回 1020；这类瞬时错也整笔重跑一次，不外泄成 500。死锁（1213）同样重跑一次。

    `key` 是房间号：同一房间串行，不同房间并发；建房（房间号未知）传空串走 "create" 桶。
    `extra_keys` 返回**本笔事务还会写到的其他房间号**（换房时旧房）：它们与 `key` 一起按
    房间号排序后再依次上锁，两笔事务就不会以相反顺序互等（死锁）。
    `on_commit` 在 commit 之后、**仍持有房间锁**时调用：广播必须在锁内入队，
    否则两笔并发写的广播会按「谁先抢到 CPU」而不是「谁先提交」的顺序发出，
    后到的旧快照会盖掉新状态。
    `snapshot_read=True` 表示只是读快照：不加写锁、不提交、不跑待办。
    """
    if snapshot_read:
        return fn()
    names = {normalize_public_id(key) or "create"}
    for extra in extra_keys() if extra_keys is not None else ():
        normalized = normalize_public_id(str(extra or ""))
        if normalized:
            names.add(normalized)
    for _round in range(3):
        try:
            return _run_locked(db, fn, sorted(names), on_commit)
        except _MissingRoomLocks as exc:
            # 事务里才发现还要写别的房（换房时旧房刚变）：放掉全部锁，补上后按序重拿再整笔重跑。
            names |= exc.keys
    raise RaidRoomError("房间状态刚变过，请刷新后重试", 409)


class _MissingRoomLocks(Exception):
    """事务要写的房间不在本线程已持有的锁里；由 run_in_room_tx 回滚后补锁重跑。"""

    def __init__(self, keys: Iterable[str]) -> None:
        super().__init__("missing room locks")
        self.keys = {normalize_public_id(str(key)) or "create" for key in keys}


def _require_room_locks(*public_ids: str) -> None:
    """房间事务里要写别的房前先确认锁在手里；直接调服务层（无事务包装）时不检查。"""
    if not _in_room_tx():
        return
    held = _held_room_keys()
    missing = {key for key in (normalize_public_id(pid) for pid in public_ids) if key and key not in held}
    if missing:
        raise _MissingRoomLocks(missing)


def _run_locked(
    db: Session,
    fn: Callable[[], _T],
    names: list[str],
    on_commit: Callable[[_T], None] | None,
) -> _T:
    acquired: list[_RoomLock] = []
    _TLS.tx_depth = int(getattr(_TLS, "tx_depth", 0) or 0) + 1
    try:
        for name in names:
            lock = room_lock(name)
            lock.__enter__()
            acquired.append(lock)
        for attempt in range(2):
            try:
                result = fn()
                db.commit()
                break
            except _MissingRoomLocks:
                db.rollback()
                discard_room_effects(db)
                raise
            except IntegrityError:
                db.rollback()
                discard_room_effects(db)
                if attempt:
                    raise
            except OperationalError as exc:
                db.rollback()
                discard_room_effects(db)
                if attempt or not _is_retryable_error(exc):
                    raise
            except Exception:
                db.rollback()
                discard_room_effects(db)
                raise
        apply_room_effects(take_room_effects(db))
        if on_commit is not None:
            on_commit(result)
        return result
    finally:
        _TLS.tx_depth -= 1
        for lock in reversed(acquired):
            lock.release()


def snapshot_seq(public_id: str) -> int:
    """读数据之前取当前广播序号：快照至少包含 seq 及之前的所有广播。"""
    from app.services.tarkov.raid_room_hub import hub

    return hub.current_seq(public_id)


def _overlap_payload(
    db: Session,
    room: TarkovRaidRoom,
    occupants: list[TarkovRaidRoomMember],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    catalog_ids: set[str] | None = None
    catalogs: dict[str, dict[str, Any]] = {}
    map_order: list[str] = []
    try:
        from app.services.tarkov.tasks import (
            catalog_task_id_set,
            raid_prep_map_task_index,
            raid_prep_room_map_slugs,
        )

        with game_mode_scope(parse_game_mode(room.game_mode or "pvp")):
            catalog_ids = catalog_task_id_set(db)
            catalogs = raid_prep_map_task_index(db)
            map_order = raid_prep_room_map_slugs()
    except Exception:  # noqa: BLE001
        logger.debug("raid room map overlap skipped", exc_info=True)
        catalogs = {}
        map_order = []

    progress: list[dict[str, Any]] = []
    overlap_input: list[dict[str, Any]] = []
    for row in occupants:
        uploaded, started = _load_started_ids(row)
        visible = [tid for tid in started if tid in catalog_ids] if catalog_ids is not None else started
        progress.append(
            {
                "user_id": row.user_id,
                "uploaded": uploaded,
                "started_count": len(visible) if uploaded else 0,
                "uploaded_at": _iso(row.task_progress_at),
            }
        )
        overlap_input.append(
            {
                "user_id": row.user_id,
                "uploaded": uploaded,
                "started_ids": visible if uploaded else [],
            }
        )
    overlap = build_raid_room_map_overlap(overlap_input, catalogs, map_order) if map_order else []
    return progress, overlap


def allocate_public_id(db: Session) -> str:
    for _ in range(12):
        pid = secrets.token_hex(PUBLIC_ID_LEN // 2)
        if pid in RESERVED_PUBLIC_IDS or is_slot_public_id(pid):
            continue
        existing_id = db.scalar(select(TarkovRaidRoom.id).where(TarkovRaidRoom.public_id == pid).limit(1))
        if existing_id is None:
            return pid
    raise RaidRoomError("无法分配房间号", 503)


def _default_room_title(user: User) -> str:
    name = _display_name(user).replace("\n", " ").strip() or "房间"
    title = f"{name}的房间"
    if len(title) > MAX_ROOM_TITLE_LEN:
        title = title[:MAX_ROOM_TITLE_LEN]
    return title


def _clean_room_title(raw: str | None, user: User) -> str:
    text = (raw or "").strip().replace("\n", " ")
    if not text:
        return _default_room_title(user)
    return text[:MAX_ROOM_TITLE_LEN]


def _get_room(db: Session, public_id: str, *, for_update: bool = False) -> TarkovRaidRoom:
    key = normalize_public_id(public_id)
    if not key:
        raise RaidRoomError("房间不存在", 404)
    stmt = select(TarkovRaidRoom).where(TarkovRaidRoom.public_id == key).limit(1)
    if for_update:
        stmt = stmt.with_for_update()
    room = db.scalar(stmt)
    if room is None:
        raise RaidRoomError("房间不存在", 404)
    return room


def _require_view_map(public_id: str, user_id: int) -> str:
    from app.services.tarkov.raid_room_hub import hub

    slug = hub.view_map_of(public_id, int(user_id))
    if not slug:
        raise RaidRoomError("请先选择地图", 409)
    return slug


def note_view_map_from_phase(
    public_id: str,
    user_id: int,
    phase: dict[str, Any],
    *,
    previous: dict[str, Any] | None = None,
) -> bool:
    """进图相位第一次带上这张图时，把这个人的查看图跟过去。退出和取消匹配不清除。

    同一局、同一张图的相位重发（重连后再报、snapshot 后再报）不改查看图，
    否则手动换图会被下一条日志拉回去。
    """
    kind = str(phase.get("kind") or "")
    slug = normalize_room_map_slug(str(phase.get("map_id") or ""))
    if kind not in VIEW_MAP_PHASE_KINDS or not slug:
        return False
    if previous is not None:
        prev_slug = normalize_room_map_slug(str(previous.get("map_id") or ""))
        prev_raid = normalize_raid_id(previous.get("raid_id"))
        raid = normalize_raid_id(phase.get("raid_id"))
        same_raid = (not raid and not prev_raid) or bool(raid and raid == prev_raid)
        if prev_slug == slug and same_raid:
            return False
    from app.services.tarkov.raid_room_hub import hub

    if hub.view_map_of(public_id, int(user_id)) == slug:
        return False
    hub.set_view_map(public_id, int(user_id), slug)
    return True


def _tasks_on_view_map(db: Session, map_slug: str) -> set[str] | None:
    """当前图在 PVP/PVE 目录里的任务 id。没有可用目录时返回 None。"""
    from app.services.tarkov.game_mode import GAME_MODES
    from app.services.tarkov.tasks import raid_prep_task_ids_for_map

    current = current_game_mode()
    modes = (current, *(mode for mode in GAME_MODES if mode != current))
    saw = False
    found: set[str] = set()
    for mode in modes:
        with game_mode_scope(mode):
            ids = raid_prep_task_ids_for_map(db, map_slug)
        if ids is None:
            continue
        saw = True
        found |= set(ids)
    if not saw:
        return None
    return found


def _view_map_task_ids(db: Session, map_slug: str) -> set[str] | None:
    """认领路径每个请求只解析一次本图目录；目录不可用时返回 None，跳过校验也不打上游。"""
    if not map_slug:
        return None
    try:
        return _tasks_on_view_map(db, map_slug)
    except Exception:  # noqa: BLE001
        logger.debug("raid room view map task ids unavailable", exc_info=True)
        return None


def _member_view_maps(public_id: str, member_ids: set[int]) -> list[dict[str, Any]]:
    """只给在座成员的查看图；离座者的进程内状态在 commit 之后才清。"""
    from app.services.tarkov.raid_room_hub import hub

    return [row for row in hub.view_maps(public_id) if int(row["user_id"]) in member_ids]


def _map_key_scope(db: Session, game_mode: str, slug: str) -> set[str]:
    """单张图用得上的钥匙 id（门锁 + 本图任务）。按事务备忘，同一请求里重复序列化只算一次。

    用 upstream 的事务级备忘（`session_memo`，事务结束即清），换 raw 或下一次请求都不会读到旧值。
    """
    from app.services.tarkov import upstream as upstream_svc
    from app.services.tarkov.key_packs import map_key_ids
    from app.services.tarkov.tasks import raid_prep_key_ids_for_map

    memo = upstream_svc.session_memo(db)
    key = ("raid_room_key_scope", game_mode, slug)
    if memo is not None:
        hit = memo.get(key)
        if hit is not None:
            return set(hit)
    with game_mode_scope(parse_game_mode(game_mode)):
        ids = frozenset(map_key_ids(db, slug)) | frozenset(raid_prep_key_ids_for_map(db, slug) or ())
    if memo is not None:
        memo[key] = ids
    return set(ids)


def _key_own_scope(
    db: Session,
    room: TarkovRaidRoom,
    view_maps: list[dict[str, Any]],
    bring_ids: Iterable[str],
) -> set[str]:
    """快照里的「我有」只带在座成员正在看的图用得上的钥匙（门锁 / 本图任务）和已声明携带的。

    每人整份仓库可达上千条，不能随每一帧快照广播；换到新图时由 publish_room_key_owns 补推。
    """
    scope = {str(item_id) for item_id in bring_ids if item_id}
    slugs = sorted({str(row.get("map_slug") or "") for row in view_maps} - {""})
    if not slugs:
        return scope
    mode = parse_game_mode(room.game_mode or "pvp")
    for slug in slugs:
        scope |= _map_key_scope(db, mode, slug)
    return scope


def view_map_is_new(public_id: str, user_id: int) -> bool:
    """这人刚换到的图房里没有别人在看：已推的「我有」还没带这张图的钥匙。"""
    from app.services.tarkov.raid_room_hub import hub

    slug = hub.view_map_of(public_id, int(user_id))
    if not slug:
        return False
    return not any(row["map_slug"] == slug for row in hub.view_maps(public_id) if int(row["user_id"]) != int(user_id))


def _wipe_board(db: Session, room_id: int) -> None:
    db.execute(
        delete(TarkovRaidRoomMark)
        .where(TarkovRaidRoomMark.room_id == room_id)
        .execution_options(synchronize_session=False)
    )
    db.execute(
        delete(TarkovRaidRoomKeyBring)
        .where(TarkovRaidRoomKeyBring.room_id == room_id)
        .execution_options(synchronize_session=False)
    )
    db.execute(
        delete(TarkovRaidRoomObjectiveDone)
        .where(TarkovRaidRoomObjectiveDone.room_id == room_id)
        .execution_options(synchronize_session=False)
    )
    db.execute(
        delete(TarkovRaidRoomTaskClaim)
        .where(TarkovRaidRoomTaskClaim.room_id == room_id)
        .execution_options(synchronize_session=False)
    )


def _dissolve_room(
    db: Session,
    room: TarkovRaidRoom,
    *,
    final_event: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """最后一人离开或房主清空：擦掉画板/声明后删行，不留空桌。commit 后关掉房间所有 socket。"""
    _queue_close(db, room.public_id, final_event)
    _wipe_board(db, room.id)
    db.execute(
        delete(TarkovRaidRoomMember)
        .where(TarkovRaidRoomMember.room_id == room.id)
        .execution_options(synchronize_session=False)
    )
    room.host_user_id = None
    room.host_display_name = ""
    room.map_slug = ""
    room.password_hash = None
    db.flush()
    snap = serialize_room(db, room, viewer=None)
    db.delete(room)
    db.flush()
    return snap


def _room_alive(db: Session, room: TarkovRaidRoom) -> bool:
    return db.scalar(select(TarkovRaidRoom.id).where(TarkovRaidRoom.id == room.id).limit(1)) is not None


def _assign_host(room: TarkovRaidRoom, user: User) -> None:
    room.host_user_id = user.id
    room.host_display_name = _display_name(user)


def _seated_members(db: Session, room_id: int) -> list[TarkovRaidRoomMember]:
    return list(
        db.scalars(
            select(TarkovRaidRoomMember)
            .where(TarkovRaidRoomMember.room_id == room_id)
            .order_by(
                TarkovRaidRoomMember.joined_at.asc(),
                TarkovRaidRoomMember.user_id.asc(),
            )
        ).all()
    )


def _transfer_or_clear(db: Session, room: TarkovRaidRoom) -> dict[str, Any] | None:
    nxt = db.scalar(
        select(TarkovRaidRoomMember)
        .where(TarkovRaidRoomMember.room_id == room.id)
        .order_by(
            TarkovRaidRoomMember.joined_at.asc(),
            TarkovRaidRoomMember.user_id.asc(),
        )
        .limit(1)
    )
    if nxt is None:
        return _dissolve_room(db, room)
    room.host_user_id = nxt.user_id
    room.host_display_name = nxt.display_name
    db.flush()
    return None


def _member(db: Session, room_id: int, user_id: int) -> TarkovRaidRoomMember | None:
    return db.scalar(
        select(TarkovRaidRoomMember)
        .where(
            TarkovRaidRoomMember.room_id == room_id,
            TarkovRaidRoomMember.user_id == user_id,
        )
        .limit(1)
    )


def _active_member_count(db: Session, room_id: int) -> int:
    return int(
        db.scalar(select(func.count()).select_from(TarkovRaidRoomMember).where(TarkovRaidRoomMember.room_id == room_id))
        or 0
    )


def _active_member_counts(db: Session, room_ids: list[int]) -> dict[int, int]:
    if not room_ids:
        return {}
    rows = db.execute(
        select(TarkovRaidRoomMember.room_id, func.count())
        .where(TarkovRaidRoomMember.room_id.in_(room_ids))
        .group_by(TarkovRaidRoomMember.room_id)
    ).all()
    return {int(rid): int(cnt) for rid, cnt in rows}


def _require_active_member(
    db: Session,
    room: TarkovRaidRoom,
    user: User,
    *,
    now: datetime | None = None,
    touch: bool = True,
) -> TarkovRaidRoomMember:
    """要求操作者已入座；写操作顺手刷新 last_seen（HTTP 侧也算活跃）。

    只走 HTTP（反代没开 WS）的成员以前 2 分钟就被回收座位，写操作刷新后就只剩
    「完全不再操作也不轮询」的人会被收。纯读（GET 房间）不刷新，避免读请求放大写库。
    """
    row = _member(db, room.id, user.id)
    if row is None:
        raise RaidRoomError("尚未加入该房间", 403)
    if touch:
        stamp = to_naive(now or now_naive())
        if not row.last_seen_at or to_naive(row.last_seen_at) < stamp:
            row.last_seen_at = stamp
    return row


def _user_names(db: Session, user_ids: set[int], fallback: dict[int, str]) -> dict[int, str]:
    if not user_ids:
        return {}
    rows = db.scalars(select(User).where(User.id.in_(user_ids))).all()
    names = {row.id: _display_name(row) for row in rows}
    for uid in user_ids:
        if uid not in names:
            names[uid] = fallback.get(uid) or f"用户{uid}"
    return names


def serialize_room(
    db: Session,
    room: TarkovRaidRoom,
    *,
    viewer: User | None,
    online_user_ids: set[int] | None = None,
    view_map_pending: tuple[int, str] | None = None,
) -> dict[str, Any]:
    """viewer 是登录用户时，未入座只给预览。viewer=None 是给在座成员广播的全量视图，不能回给 HTTP 调用方。

    `view_map_pending` 是「本事务里刚写入、commit 后才真正生效」的查看图（换图走 on_commit 时才动 hub）；
    不传就照 hub 现读。
    """
    members = list(
        db.scalars(
            select(TarkovRaidRoomMember)
            .where(TarkovRaidRoomMember.room_id == room.id)
            .order_by(TarkovRaidRoomMember.joined_at.asc(), TarkovRaidRoomMember.user_id.asc())
        ).all()
    )
    viewer_id = viewer.id if viewer is not None else None
    viewer_member = next((row for row in members if viewer_id == row.user_id), None)
    is_member = viewer_member is not None
    occupants = members
    is_host = viewer_id is not None and viewer_id == room.host_user_id
    if viewer is not None and not is_member:
        return _serialize_room_preview(
            room,
            member_count=len(occupants),
            is_host=is_host,
        )
    claims = db.scalars(
        select(TarkovRaidRoomTaskClaim)
        .where(TarkovRaidRoomTaskClaim.room_id == room.id)
        .order_by(TarkovRaidRoomTaskClaim.created_at.asc())
    ).all()
    key_brings = db.scalars(
        select(TarkovRaidRoomKeyBring)
        .where(TarkovRaidRoomKeyBring.room_id == room.id)
        .order_by(TarkovRaidRoomKeyBring.created_at.asc())
    ).all()
    objective_dones = db.scalars(
        select(TarkovRaidRoomObjectiveDone)
        .where(TarkovRaidRoomObjectiveDone.room_id == room.id)
        .order_by(TarkovRaidRoomObjectiveDone.created_at.asc())
    ).all()
    marks = db.scalars(
        select(TarkovRaidRoomMark)
        .where(TarkovRaidRoomMark.room_id == room.id)
        .order_by(TarkovRaidRoomMark.created_at.asc(), TarkovRaidRoomMark.id.asc())
    ).all()
    ids: set[int] = set()
    fallback: dict[int, str] = {}
    if room.host_user_id is not None:
        ids.add(room.host_user_id)
        fallback[room.host_user_id] = room.host_display_name
    for row in members:
        ids.add(row.user_id)
        fallback[row.user_id] = row.display_name
    for row in claims:
        ids.add(row.user_id)
    for row in key_brings:
        ids.add(row.user_id)
    for row in objective_dones:
        ids.add(row.user_id)
    for row in marks:
        ids.add(row.author_user_id)
    names = _user_names(db, ids, fallback)
    online = online_user_ids or set()
    member_ids = {int(row.user_id) for row in members}
    view_maps = _member_view_maps(room.public_id, member_ids)
    viewer_map = ""
    if is_member and viewer_id is not None:
        if view_map_pending is not None and int(view_map_pending[0]) == int(viewer_id):
            viewer_map = str(view_map_pending[1] or "")
            view_maps = _with_view_map(view_maps, int(viewer_id), viewer_map)
        else:
            viewer_map = next(
                (str(row.get("map_slug") or "") for row in view_maps if int(row["user_id"]) == int(viewer_id)),
                "",
            )
    can_edit = is_member and bool(viewer_map)
    occupant_ids = [row.user_id for row in occupants]
    key_owns = list_owns_for_users(
        db,
        occupant_ids,
        item_ids=_key_own_scope(db, room, view_maps, (row.item_id for row in key_brings)),
    )
    progress, map_overlap = _overlap_payload(db, room, occupants)
    return {
        "public_id": room.public_id,
        "title": room_display_title(room),
        "map_slug": "",
        "view_maps": view_maps,
        "game_mode": parse_game_mode(room.game_mode or "pvp"),
        "listed": bool(room.listed),
        "has_password": _room_password_set(room),
        "host_user_id": room.host_user_id,
        "host_display_name": (
            names.get(room.host_user_id) or room.host_display_name if room.host_user_id is not None else ""
        ),
        "created_at": _iso(room.created_at),
        "member_count": len(occupants),
        "max_members": MAX_MEMBERS,
        "is_host": is_host,
        "is_member": is_member,
        "can_edit": can_edit,
        "occupants": [
            {
                "user_id": row.user_id,
                "display_name": names.get(row.user_id) or row.display_name,
                "is_host": row.user_id == room.host_user_id,
                "online": row.user_id in online,
                "joined_at": _iso(row.joined_at),
            }
            for row in occupants
        ],
        "members": [
            {
                "user_id": row.user_id,
                "display_name": names.get(row.user_id) or row.display_name,
                "is_host": row.user_id == room.host_user_id,
                "in_room": True,
                "online": row.user_id in online,
                "joined_at": _iso(row.joined_at),
            }
            for row in members
        ],
        "claims": [
            {
                "task_id": row.task_id,
                "user_id": row.user_id,
                "display_name": names.get(row.user_id) or f"用户{row.user_id}",
                "created_at": _iso(row.created_at),
            }
            for row in claims
        ],
        "key_brings": [
            {
                "item_id": row.item_id,
                "user_id": row.user_id,
                "display_name": names.get(row.user_id) or f"用户{row.user_id}",
                "created_at": _iso(row.created_at),
            }
            for row in key_brings
        ],
        "key_owns": [
            {
                "item_id": row.item_id,
                "user_id": row.user_id,
                "display_name": names.get(row.user_id) or f"用户{row.user_id}",
                "created_at": _iso(row.created_at),
            }
            for row in key_owns
        ],
        "objective_dones": [
            {
                "task_id": row.task_id,
                "objective_id": row.objective_id,
                "user_id": row.user_id,
                "display_name": names.get(row.user_id) or f"用户{row.user_id}",
                "created_at": _iso(row.created_at),
            }
            for row in objective_dones
        ],
        "marks": [serialize_mark(row, names.get(row.author_user_id) or f"用户{row.author_user_id}") for row in marks],
        "task_progress": progress,
        "map_overlap": map_overlap,
    }


def _seated_members_by_room(db: Session, room_ids: list[int]) -> dict[int, list[TarkovRaidRoomMember]]:
    """一次 IN 查询拿多间房的在座成员，按入座顺序（大厅列表以前每间房查一遍）。"""
    if not room_ids:
        return {}
    rows = db.scalars(
        select(TarkovRaidRoomMember)
        .where(TarkovRaidRoomMember.room_id.in_(room_ids))
        .order_by(
            TarkovRaidRoomMember.joined_at.asc(),
            TarkovRaidRoomMember.user_id.asc(),
        )
    ).all()
    grouped: dict[int, list[TarkovRaidRoomMember]] = {}
    for row in rows:
        grouped.setdefault(int(row.room_id), []).append(row)
    return grouped


def serialize_lobby_item(
    db: Session,
    room: TarkovRaidRoom,
    *,
    is_member: bool = False,
    member_count: int | None = None,
    online_user_ids: set[int] | None = None,
    occupants: list[TarkovRaidRoomMember] | None = None,
) -> dict[str, Any]:
    """`occupants` 由调用方批量预取（见 `_seated_members_by_room`）；不传就本房查一次。"""
    if occupants is None:
        occupants = list(
            db.scalars(
                select(TarkovRaidRoomMember)
                .where(TarkovRaidRoomMember.room_id == room.id)
                .order_by(
                    TarkovRaidRoomMember.joined_at.asc(),
                    TarkovRaidRoomMember.user_id.asc(),
                )
            ).all()
        )
    online = online_user_ids or set()
    count = int(member_count) if member_count is not None else len(occupants)
    from app.services.tarkov.raid_room_hub import hub

    view_by_user = {
        int(row.get("user_id") or 0): str(row.get("map_slug") or "") for row in hub.view_maps(room.public_id)
    }
    phase_by_user = {int(row.get("user_id") or 0): row for row in hub.log_phases(room.public_id)}
    return {
        "public_id": room.public_id,
        "title": room_display_title(room),
        "map_slug": "",
        "game_mode": parse_game_mode(room.game_mode or "pvp"),
        "listed": bool(room.listed),
        "has_password": _room_password_set(room),
        "host_user_id": room.host_user_id,
        "host_display_name": room.host_display_name if room.host_user_id else "",
        "member_count": count,
        "max_members": MAX_MEMBERS,
        "is_member": bool(is_member),
        "created_at": _iso(room.created_at),
        "occupants": [
            _lobby_occupant(
                row,
                host_id=room.host_user_id,
                online=row.user_id in online,
                phase=phase_by_user.get(row.user_id),
                view_map=view_by_user.get(row.user_id) or "",
            )
            for row in occupants
        ],
    }


def _drop_member_contrib(db: Session, room_id: int, user_id: int) -> None:
    db.execute(
        delete(TarkovRaidRoomTaskClaim)
        .where(
            TarkovRaidRoomTaskClaim.room_id == room_id,
            TarkovRaidRoomTaskClaim.user_id == user_id,
        )
        .execution_options(synchronize_session=False)
    )
    db.execute(
        delete(TarkovRaidRoomKeyBring)
        .where(
            TarkovRaidRoomKeyBring.room_id == room_id,
            TarkovRaidRoomKeyBring.user_id == user_id,
        )
        .execution_options(synchronize_session=False)
    )
    db.execute(
        delete(TarkovRaidRoomObjectiveDone)
        .where(
            TarkovRaidRoomObjectiveDone.room_id == room_id,
            TarkovRaidRoomObjectiveDone.user_id == user_id,
        )
        .execution_options(synchronize_session=False)
    )
    db.execute(
        delete(TarkovRaidRoomMark)
        .where(
            TarkovRaidRoomMark.room_id == room_id,
            TarkovRaidRoomMark.author_user_id == user_id,
        )
        .execution_options(synchronize_session=False)
    )


def _remove_member(db: Session, room: TarkovRaidRoom, row: TarkovRaidRoomMember) -> None:
    """离座的唯一出口（离开 / 踢人 / 回收 / 换房）：删座位和此人的声明、标记；commit 后再摘 socket。"""
    uid = int(row.user_id)
    _drop_member_contrib(db, room.id, uid)
    db.delete(row)
    db.flush()
    _queue_evict(db, room.public_id, uid)


def _settle_room(db: Session, room: TarkovRaidRoom, *, departed: Iterable[int]) -> dict[str, Any] | None:
    """有人离座后：房主走了交给最早入座的人，没人了就解散。解散时返回最后一份快照。"""
    if not _room_alive(db, room):
        return None
    gone = {int(uid) for uid in departed}
    if room.host_user_id is not None and int(room.host_user_id) in gone:
        return _transfer_or_clear(db, room)
    if _active_member_count(db, room.id) <= 0:
        return _dissolve_room(db, room)
    return None


def _live_member_room_ids(db: Session, user_id: int) -> set[int]:
    rows = db.scalars(select(TarkovRaidRoomMember.room_id).where(TarkovRaidRoomMember.user_id == user_id)).all()
    return {int(rid) for rid in rows}


def _vacate_other_slots(
    db: Session,
    user: User,
    keep_room_id: int,
    *,
    now: datetime,
) -> list[dict[str, Any]]:
    """换房：删掉此人在别的房的座位，并按旧房规则收尾（交房主 / 解散）。

    旧房不在本笔调用的目标房锁里：`_require_room_locks` 会要求调用方（`run_in_room_tx`
    的 `extra_keys`）把这些房间的锁按房间号大小一并拿在手里，否则抛 `_MissingRoomLocks`，
    由外层回滚后补锁整笔重跑。处理顺序按房间号排，和上锁顺序一致。
    """
    rows = db.execute(
        select(TarkovRaidRoomMember, TarkovRaidRoom)
        .outerjoin(TarkovRaidRoom, TarkovRaidRoom.id == TarkovRaidRoomMember.room_id)
        .where(
            TarkovRaidRoomMember.user_id == user.id,
            TarkovRaidRoomMember.room_id != keep_room_id,
        )
        .order_by(TarkovRaidRoom.public_id.asc())
    ).all()
    _require_room_locks(*(room.public_id for _row, room in rows if room is not None))
    vacated: list[dict[str, Any]] = []
    for row, room in rows:
        if room is None:
            # 房间行已不在（旧库残留 / 级联之外的孤儿座位）：只清座位。
            db.delete(row)
            db.flush()
            continue
        _remove_member(db, room, row)
        dissolved = _settle_room(db, room, departed=[user.id])
        vacated.append(dissolved if dissolved is not None else serialize_room(db, room, viewer=None))
    return vacated


def touch_member(
    db: Session,
    public_id: str,
    user: User,
    *,
    now: datetime | None = None,
    force: bool = False,
) -> bool:
    """WS 心跳刷新 last_seen，让「连着 WS 但不发写操作」的人不被回收座位。

    必须在房间锁内改这一行：HTTP 写路径的 `_require_active_member` 也会改同一行的
    `last_seen_at`，两个来源并发更新同一行时 MariaDB 会回 1020
    （Record has changed since last read），整笔写事务就变成 500。
    心跳很密（前端 25s、这里最快 15s 一次），所以按 `last_seen_at` 的落库间隔节流，
    没必要每跳一次都写库；仅当最后一条有效连接正常断开时允许 `force=True` 绕过节流。

    走 `run_in_room_tx` 是为了**提交**：以前只 flush 不 commit，心跳与断线的那一下
    全被 session 关掉时丢掉，座位照样 2 分钟被回收，房间还会被拆散。
    """
    stamp = to_naive(now or now_naive())
    changed = False

    def run() -> None:
        nonlocal changed
        try:
            room = _get_room(db, public_id)
        except RaidRoomError:
            return
        row = _member(db, room.id, user.id)
        if row is None:
            return
        seen = to_naive(row.last_seen_at) if row.last_seen_at else None
        if seen is not None and stamp <= seen:
            return
        if not force and seen is not None and stamp - seen < timedelta(seconds=MEMBER_TOUCH_MIN_INTERVAL_SEC):
            return
        row.last_seen_at = stamp
        db.flush()
        changed = True

    run_in_room_tx(db, run, key=public_id)
    return changed


def prune_stale_members(
    db: Session,
    room: TarkovRaidRoom,
    *,
    now: datetime,
    online_user_ids: set[int] | None = None,
) -> list[int]:
    """WS 在线集合里的人不踢；其余看 last_seen（WS 心跳 / 成员写操作），断线满 2 分钟才收座位。

    HTTP 轮询不算心跳，但成员发起的写操作会刷新 last_seen，所以「正在操作的人」不会被收走。
    返回被收走的 user_id 列表；空列表表示本次没有任何写库。
    """
    stamp = to_naive(now)
    cutoff = stamp - timedelta(seconds=MEMBER_IDLE_SECONDS)
    online = online_user_ids or set()
    rows = db.scalars(select(TarkovRaidRoomMember).where(TarkovRaidRoomMember.room_id == room.id)).all()
    dropped: list[int] = []
    for row in rows:
        if row.user_id in online:
            continue
        seen = to_naive(row.last_seen_at) if row.last_seen_at else None
        if seen is not None and seen >= cutoff:
            continue
        dropped.append(row.user_id)
        _remove_member(db, room, row)
    if dropped:
        _settle_room(db, room, departed=dropped)
    return dropped


def get_my_live_room(
    db: Session,
    viewer: User,
    *,
    now: datetime | None = None,
    online_by_public_id: dict[str, set[int]] | None = None,
) -> dict[str, Any] | None:
    del now
    items = get_my_live_rooms(db, viewer, online_by_public_id=online_by_public_id)
    return items[0] if items else None


def get_my_live_rooms(
    db: Session,
    viewer: User,
    *,
    online_by_public_id: dict[str, set[int]] | None = None,
) -> list[dict[str, Any]]:
    """本人跨模式的全部座位，包含私密房。只读，原个人入口仍取第一间。"""
    rows = db.scalars(
        select(TarkovRaidRoom)
        .join(TarkovRaidRoomMember, TarkovRaidRoomMember.room_id == TarkovRaidRoom.id)
        .where(TarkovRaidRoomMember.user_id == viewer.id)
        .order_by(TarkovRaidRoom.id.asc())
    ).all()
    if not rows:
        return []
    grouped = _seated_members_by_room(db, [int(row.id) for row in rows])
    online_map = online_by_public_id or {}
    return [
        serialize_lobby_item(
            db,
            row,
            is_member=True,
            online_user_ids=online_map.get(row.public_id),
            occupants=grouped[row.id],
        )
        for row in rows
        if any(member.user_id == viewer.id for member in grouped.get(row.id, []))
    ]


def keep_seat(
    db: Session, public_id: str, user: User, *, expected_public_ids: list[str]
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """只允许保留确认时本人已在座的房间，不借此进入新房或自动处置变化后的座位。"""
    keep = normalize_public_id(public_id)
    occupied = set(occupant_public_ids(db, user.id))
    _require_room_locks(*occupied)
    if (
        keep not in occupied
        or len(occupied) < 2
        or len(occupied) != len(expected_public_ids)
        or occupied != set(expected_public_ids)
    ):
        raise RaidRoomError("座位已变化，请刷新后重新选择", 409)
    room = _get_room(db, keep, for_update=True)
    _require_active_member(db, room, user)
    vacated = _vacate_other_slots(db, user, room.id, now=now_naive())
    return serialize_room(db, room, viewer=user), vacated


def prune_idle_rooms(
    db: Session,
    *,
    now: datetime,
    online_by_public_id: dict[str, set[int]] | None = None,
) -> None:
    """只加载可能过期的房间，避免大厅列表全表 prune；调用方按 room_prune_due 节流。"""
    stamp = to_naive(now)
    cutoff = stamp - timedelta(seconds=MEMBER_IDLE_SECONDS)
    room_ids = [
        int(rid)
        for rid in db.scalars(
            select(TarkovRaidRoomMember.room_id)
            .where(
                or_(
                    TarkovRaidRoomMember.last_seen_at.is_(None),
                    TarkovRaidRoomMember.last_seen_at < cutoff,
                )
            )
            .distinct()
        ).all()
    ]
    if not room_ids:
        return
    online_map = online_by_public_id or {}
    # 只取标量 (id, public_id)，避免循环内 commit 过期 ORM 对象并在锁外并发删除时抛 ObjectDeletedError。
    targets = [
        (int(rid), str(pid))
        for rid, pid in db.execute(
            select(TarkovRaidRoom.id, TarkovRaidRoom.public_id).where(TarkovRaidRoom.id.in_(room_ids))
        ).all()
    ]
    for room_id, pid in targets:
        _prune_room_by_id(
            db,
            room_id,
            pid,
            stamp=stamp,
            online_user_ids=online_map.get(pid),
        )


def list_live_rooms(
    db: Session,
    *,
    viewer: User | None = None,
    now: datetime | None = None,
    online_by_public_id: dict[str, set[int]] | None = None,
    game_mode: str | None = None,
    page: int | None = None,
    page_size: int | None = None,
    prune: bool = True,
) -> dict[str, Any]:
    stamp = to_naive(now or now_naive())
    mode = parse_game_mode(game_mode) if game_mode is not None else current_game_mode()
    page_n, size_n = _clip_lobby_page(page, page_size)
    online_map = online_by_public_id or {}
    if prune:
        prune_idle_rooms(
            db,
            now=stamp,
            online_by_public_id=online_map,
        )
    has_occupant = exists().where(TarkovRaidRoomMember.room_id == TarkovRaidRoom.id)
    conditions = (
        TarkovRaidRoom.listed.is_(True),
        TarkovRaidRoom.game_mode == mode,
        or_(
            TarkovRaidRoom.password_hash.is_(None),
            TarkovRaidRoom.password_hash == "",
        ),
        has_occupant,
    )
    total = int(db.scalar(select(func.count()).select_from(TarkovRaidRoom).where(*conditions)) or 0)
    start = (page_n - 1) * size_n
    sliced = db.scalars(
        select(TarkovRaidRoom)
        .where(*conditions)
        .order_by(TarkovRaidRoom.created_at.desc(), TarkovRaidRoom.id.desc())
        .offset(start)
        .limit(size_n)
    ).all()
    mine_ids = _live_member_room_ids(db, viewer.id) if viewer is not None else set()
    counts = _active_member_counts(db, [int(row.id) for row in sliced])
    grouped = _seated_members_by_room(db, [int(row.id) for row in sliced])
    mine_item = (
        get_my_live_room(
            db,
            viewer,
            now=stamp,
            online_by_public_id=online_map,
        )
        if viewer is not None
        else None
    )
    return {
        "items": [
            serialize_lobby_item(
                db,
                row,
                is_member=row.id in mine_ids,
                member_count=counts.get(int(row.id), 0),
                online_user_ids=online_map.get(row.public_id),
                occupants=grouped.get(int(row.id), []),
            )
            for row in sliced
        ],
        "page": page_n,
        "page_size": size_n,
        "total": total,
        "mine": mine_item,
    }


def occupant_public_ids(db: Session, user_id: int) -> list[str]:
    rows = db.scalars(
        select(TarkovRaidRoom.public_id)
        .join(TarkovRaidRoomMember, TarkovRaidRoomMember.room_id == TarkovRaidRoom.id)
        .where(TarkovRaidRoomMember.user_id == int(user_id))
    ).all()
    return [str(pid) for pid in rows]


def _room_key_owns(db: Session, room: TarkovRaidRoom) -> list[dict[str, Any]]:
    members = _seated_members(db, room.id)
    fallback = {int(row.user_id): row.display_name for row in members}
    names = _user_names(db, set(fallback), fallback)
    brings = db.scalars(select(TarkovRaidRoomKeyBring.item_id).where(TarkovRaidRoomKeyBring.room_id == room.id)).all()
    scope = _key_own_scope(
        db,
        room,
        _member_view_maps(room.public_id, set(fallback)),
        brings,
    )
    return [
        {
            "item_id": row.item_id,
            "user_id": row.user_id,
            "display_name": names.get(row.user_id) or f"用户{row.user_id}",
            "created_at": _iso(row.created_at),
        }
        for row in list_owns_for_users(db, list(fallback), item_ids=scope)
    ]


def _publish_key_owns(db: Session, room: TarkovRaidRoom) -> None:
    from app.services.tarkov.raid_room_hub import hub

    hub.publish(
        room.public_id,
        {
            "event": "key_own_change",
            "key_owns": _room_key_owns(db, room),
            "online_user_ids": list(hub.online_user_ids(room.public_id)),
            "online_clients": hub.online_clients(room.public_id),
        },
    )


def publish_occupant_key_owns(db: Session, user: User) -> None:
    for public_id in occupant_public_ids(db, user.id):
        try:
            room = _get_room(db, public_id)
        except RaidRoomError:
            continue
        _publish_key_owns(db, room)


def publish_room_key_owns(db: Session, public_id: str) -> None:
    try:
        room = _get_room(db, public_id)
    except RaidRoomError:
        return
    _publish_key_owns(db, room)


ROOM_PRUNE_MIN_INTERVAL_SEC = 20.0
_ROOM_LOCAL_PRUNE_MAX = 512
_ROOM_PRUNE_LOCK = threading.Lock()
_ROOM_PRUNE_LAST = 0.0
_ROOM_LOCAL_PRUNE_LAST: dict[str, float] = {}


def room_prune_due(*, now: float | None = None) -> bool:
    """全进程节流：座位回收是写操作，HTTP 读路径不能每个请求都跑一遍。

    超过 20 秒才允许一次；服务层函数本身不做节流，直接调服务层的测试与任务照常回收。
    """
    global _ROOM_PRUNE_LAST
    stamp = float(now if now is not None else time.monotonic())
    with _ROOM_PRUNE_LOCK:
        if _ROOM_PRUNE_LAST and stamp - _ROOM_PRUNE_LAST < ROOM_PRUNE_MIN_INTERVAL_SEC:
            return False
        _ROOM_PRUNE_LAST = stamp
        return True


def room_prune_due_for(public_id: str, *, now: float | None = None) -> bool:
    """单房局部节流：独立于全局 `room_prune_due`，避免热点单房挤占其他房间的回收资格。"""
    pid = normalize_public_id(public_id) or str(public_id or "").strip().lower()
    if not pid:
        return False
    stamp = float(now if now is not None else time.monotonic())
    with _ROOM_PRUNE_LOCK:
        last = _ROOM_LOCAL_PRUNE_LAST.get(pid)
        if last and stamp - last < ROOM_PRUNE_MIN_INTERVAL_SEC:
            return False
        _ROOM_LOCAL_PRUNE_LAST[pid] = stamp
        if len(_ROOM_LOCAL_PRUNE_LAST) > _ROOM_LOCAL_PRUNE_MAX:
            stale = [k for k, v in _ROOM_LOCAL_PRUNE_LAST.items() if stamp - v >= ROOM_PRUNE_MIN_INTERVAL_SEC]
            for k in stale:
                if len(_ROOM_LOCAL_PRUNE_LAST) <= _ROOM_LOCAL_PRUNE_MAX:
                    break
                _ROOM_LOCAL_PRUNE_LAST.pop(k, None)
            if len(_ROOM_LOCAL_PRUNE_LAST) > _ROOM_LOCAL_PRUNE_MAX:
                for k in sorted(_ROOM_LOCAL_PRUNE_LAST, key=lambda key: _ROOM_LOCAL_PRUNE_LAST[key]):
                    if len(_ROOM_LOCAL_PRUNE_LAST) <= _ROOM_LOCAL_PRUNE_MAX:
                        break
                    if k != pid:
                        _ROOM_LOCAL_PRUNE_LAST.pop(k, None)
        return True


def _publish_idle_prune_leave(
    public_id: str,
    removed: list[int],
    snapshot: dict[str, Any],
) -> None:
    from app.services.tarkov.raid_room_hub import hub

    pid = normalize_public_id(public_id) or str(public_id).strip().lower()
    hub.publish(
        pid,
        {
            "event": "member_leave",
            "snapshot": strip_viewer_flags(snapshot),
            "user_id": int(removed[-1]),
            "user_ids": [int(uid) for uid in removed],
            "reason": "idle",
            "online_user_ids": list(hub.online_user_ids(pid)),
            "online_clients": hub.online_clients(pid),
        },
    )


def _prune_room_members(
    db: Session,
    room: TarkovRaidRoom,
    *,
    stamp: datetime,
    online_user_ids: set[int] | None,
) -> None:
    """回收过期座位；回收不到东西时不写库，读路径才能保持只读。"""
    pid = str(room.public_id)
    removed = prune_stale_members(
        db,
        room,
        now=stamp,
        online_user_ids=online_user_ids,
    )
    if not removed:
        discard_room_effects(db)
        return
    snapshot = serialize_room(db, room, viewer=None, online_user_ids=online_user_ids) if _room_alive(db, room) else None
    db.commit()
    apply_room_effects(take_room_effects(db))
    if snapshot is not None:
        _publish_idle_prune_leave(pid, removed, snapshot)


def _prune_room_by_id(
    db: Session,
    room_id: int,
    public_id: str,
    *,
    stamp: datetime,
    online_user_ids: set[int] | None,
) -> None:
    """按房间锁内重读行并回收过期座位；处理并发删除与 MariaDB 1020/1213 瞬时写冲突。"""
    pid = normalize_public_id(public_id) or str(public_id).strip().lower()
    with room_lock(pid):
        for attempt in range(2):
            room = db.scalar(select(TarkovRaidRoom).where(TarkovRaidRoom.id == room_id).limit(1))
            if room is None:
                discard_room_effects(db)
                return
            try:
                _prune_room_members(
                    db,
                    room,
                    stamp=stamp,
                    online_user_ids=online_user_ids,
                )
                return
            except OperationalError as exc:
                db.rollback()
                discard_room_effects(db)
                if attempt or not _is_retryable_error(exc):
                    logger.warning("prune_idle_rooms skipped room=%s after db conflict", pid, exc_info=True)
                    return
            except Exception:
                db.rollback()
                discard_room_effects(db)
                raise


def get_room(
    db: Session,
    public_id: str,
    user: User | None,
    *,
    now: datetime | None = None,
    online_user_ids: set[int] | None = None,
    prune: bool = True,
) -> dict[str, Any]:
    """取房间视图。`prune=False` 时不回收过期座位（HTTP 路由按 room_prune_due 节流传入）。

    只读路径不刷新 last_seen：GET 房间不是心跳，否则轮询就成了写放大。
    """
    stamp = to_naive(now or now_naive())
    room = _get_room(db, public_id)
    room_id = int(room.id)
    room_pid = str(room.public_id)
    if prune:
        _prune_room_by_id(
            db,
            room_id,
            room_pid,
            stamp=stamp,
            online_user_ids=online_user_ids,
        )
        room = db.scalar(select(TarkovRaidRoom).where(TarkovRaidRoom.id == room_id).limit(1))
        if room is None:
            raise RaidRoomError("房间不存在", 404)
    elif not _room_alive(db, room):
        raise RaidRoomError("房间不存在", 404)
    if user is None:
        return _serialize_room_preview(
            room,
            member_count=_active_member_count(db, room.id),
            is_host=False,
        )
    seq = snapshot_seq(room.public_id)
    data = serialize_room(db, room, viewer=user, online_user_ids=online_user_ids)
    data["seq"] = seq
    return data


def create_room(
    db: Session,
    user: User,
    *,
    now: datetime | None = None,
    title: str | None = None,
    password: str | None = None,
    password_hash: str | None = None,
    listed: bool = True,
    game_mode: str | None = None,
) -> tuple[dict[str, Any], bool, list[dict[str, Any]]]:
    """建房并立刻入座。

    `password_hash` 由调用方在事务外算好（bcrypt 约百毫秒，不能占着房间锁跑）；
    不传则按 `password` 现算。
    """
    stamp = to_naive(now or now_naive())
    mode = parse_game_mode(game_mode) if game_mode is not None else current_game_mode()
    pid = allocate_public_id(db)
    is_listed, raw_password = _clean_create_visibility(bool(listed), password)
    if password_hash is None and raw_password:
        password_hash = hash_password(raw_password)
    room = TarkovRaidRoom(
        public_id=pid,
        title=_clean_room_title(title, user),
        map_slug="",
        game_mode=mode,
        listed=is_listed,
        password_hash=password_hash,
        host_user_id=None,
        host_display_name="",
        created_at=stamp,
    )
    db.add(room)
    db.flush()
    return join_room(
        db,
        pid,
        user,
        now=stamp,
        password=raw_password or None,
        password_checked=True,
    )


def verify_join_password(
    db: Session,
    public_id: str,
    password: str | None,
    *,
    user: User | None = None,
) -> bool:
    """事务外先校验房间口令（bcrypt 很慢，不能占着房间锁跑）。

    已在座成员重入免密时返回 False，若锁内发现座位已丢失，`join_room` 会重新校验口令。
    返回是否真的比对过口令（房间未设密码或已入座时为 False）。密码在建房时确定、之后不可改，
    所以锁外校验过之后，锁内只需要求房间行还在。
    """
    room = _get_room(db, public_id)
    if user is not None and _member(db, room.id, user.id) is not None:
        return False
    if not (room.password_hash or "").strip():
        return False
    _assert_join_password(room, password)
    return True


def join_room(
    db: Session,
    public_id: str,
    user: User,
    *,
    now: datetime | None = None,
    game_mode: str | None = None,
    password: str | None = None,
    password_checked: bool = False,
) -> tuple[dict[str, Any], bool, list[dict[str, Any]]]:
    """入座。目标房间的 `game_mode` 权威，忽略调用方传入的 `game_mode`（DEC-031）。

    `password_checked=True` 表示调用方已在事务外校验过口令（见 verify_join_password）。
    """
    del game_mode
    stamp = to_naive(now or now_naive())
    room = _get_room(db, public_id, for_update=True)
    row = _member(db, room.id, user.id)
    already_in = row is not None
    if not already_in and not password_checked:
        _assert_join_password(room, password)
    if len(occupant_public_ids(db, user.id)) > 1:
        raise RaidRoomError("你已在多个房间入座，请先选择要保留的房间", 409)
    vacated_rooms = _vacate_other_slots(db, user, room.id, now=stamp)
    row = _member(db, room.id, user.id)
    joined_now = False
    if row is None:
        if _locked_member_count(db, room.id) >= MAX_MEMBERS:
            raise RaidRoomError("房间已满", 409)
        _insert_member(db, room, user, stamp)
        joined_now = True
    else:
        row.display_name = _display_name(user)
        row.last_seen_at = stamp
    if room.host_user_id is None:
        _assign_host(room, user)
    db.flush()
    return serialize_room(db, room, viewer=user), joined_now, vacated_rooms


def _locked_member_count(db: Session, room_id: int) -> int:
    """锁定读：多 worker 时也能数到别人刚提交的座位（SQLite 忽略 FOR UPDATE）。"""
    return len(
        db.scalars(
            select(TarkovRaidRoomMember.user_id).where(TarkovRaidRoomMember.room_id == room_id).with_for_update()
        ).all()
    )


def _insert_member(db: Session, room: TarkovRaidRoom, user: User, stamp: datetime) -> None:
    db.add(
        TarkovRaidRoomMember(
            room_id=room.id,
            user_id=user.id,
            display_name=_display_name(user),
            joined_at=stamp,
            last_seen_at=stamp,
        )
    )
    db.flush()


def is_room_member(db: Session, public_id: str, user: User) -> bool:
    try:
        room = _get_room(db, public_id)
    except RaidRoomError:
        return False
    return _member(db, room.id, user.id) is not None


def leave_room(
    db: Session,
    public_id: str,
    user: User,
    *,
    now: datetime | None = None,
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """返回 (给离开者的视图, 给仍在座成员广播的快照)；房间随之解散时第二项为 None。"""
    del now
    room = _get_room(db, public_id)
    row = _member(db, room.id, user.id)
    if row is not None:
        _remove_member(db, room, row)
    dissolved = _settle_room(db, room, departed=[user.id])
    if dissolved is not None:
        return dissolved, None
    return serialize_room(db, room, viewer=user), serialize_room(db, room, viewer=None)


def reset_room(
    db: Session,
    public_id: str,
    user: User,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    del now
    room = _get_room(db, public_id)
    if room.host_user_id != user.id:
        raise RaidRoomError("只有房主可以清空房间", 403)
    return _dissolve_room(db, room, final_event={"event": "reset"})


def remove_member(
    db: Session,
    public_id: str,
    host: User,
    target_user_id: int,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    room = _get_room(db, public_id)
    if room.host_user_id != host.id:
        raise RaidRoomError("只有房主可以移除成员", 403)
    uid = int(target_user_id)
    if uid == host.id:
        raise RaidRoomError("不能移除自己", 400)
    row = _member(db, room.id, uid)
    if row is None:
        raise RaidRoomError("该成员不在房间内", 404)
    _require_active_member(db, room, host, now=now)
    _remove_member(db, room, row)
    return serialize_room(db, room, viewer=host)


def transfer_host(
    db: Session,
    public_id: str,
    host: User,
    target_user_id: int,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    room = _get_room(db, public_id)
    if room.host_user_id != host.id:
        raise RaidRoomError("只有房主可以转让房主", 403)
    uid = int(target_user_id)
    if uid == host.id:
        raise RaidRoomError("不能转让给自己", 400)
    row = _member(db, room.id, uid)
    if row is None:
        raise RaidRoomError("该成员不在房间内", 404)
    _require_active_member(db, room, host, now=now)
    room.host_user_id = row.user_id
    room.host_display_name = row.display_name
    db.flush()
    return serialize_room(db, room, viewer=host)


def set_room_map(
    db: Session,
    public_id: str,
    user: User,
    map_slug: str,
    *,
    now: datetime | None = None,
    online_user_ids: set[int] | None = None,
    log_phases: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """写入这个人自己的查看图。不改房间、不清画板。

    查看图只在进程内存里，但**不能在事务里改**：commit 失败或整笔重跑时改不回来，
    重跑还会把上一次失败的改动当成既成事实。所以在房间里的事务里只标记待办，
    commit 后由 `apply_view_map` 落进 hub（失败重跑时待办随回滚丢掉）。
    直接调用（测试 / 无事务包装）时立刻生效。
    """
    del online_user_ids, log_phases
    room = _get_room(db, public_id)
    _require_active_member(db, room, user, now=now)
    slug = normalize_room_map_slug(map_slug)
    if not slug:
        raise RaidRoomError("地图无效")
    if _in_room_tx():
        return serialize_room(db, room, viewer=user, view_map_pending=(int(user.id), slug))
    apply_view_map(room.public_id, user.id, slug)
    return serialize_room(db, room, viewer=user)


def apply_view_map(public_id: str, user_id: int, map_slug: str) -> None:
    """把查看图写进进程内 hub；由房间写操作在 commit 之后调用。"""
    from app.services.tarkov.raid_room_hub import hub

    hub.set_view_map(public_id, int(user_id), normalize_room_map_slug(map_slug))


def claim_task(
    db: Session,
    public_id: str,
    user: User,
    task_id: str,
    *,
    now: datetime | None = None,
) -> tuple[dict[str, Any], bool]:
    stamp = to_naive(now or now_naive())
    room = _get_room(db, public_id)
    _require_active_member(db, room, user, now=now)
    slug = _require_view_map(room.public_id, user.id)
    tid = _task_id(task_id)
    map_ids = _view_map_task_ids(db, slug)
    if map_ids is not None and tid not in map_ids:
        raise RaidRoomError("任务不属于本地图")
    added = _insert_claim(db, room, user.id, tid, stamp, map_ids=map_ids)
    return serialize_room(db, room, viewer=user), added


def claim_tasks(
    db: Session,
    public_id: str,
    user: User,
    task_ids: list[str],
    *,
    now: datetime | None = None,
) -> tuple[dict[str, Any], int]:
    """批量认领；已在板上的任务可加入，新任务仍受 40 上限。"""
    stamp = to_naive(now or now_naive())
    room = _get_room(db, public_id)
    _require_active_member(db, room, user, now=now)
    slug = _require_view_map(room.public_id, user.id)
    map_ids = _view_map_task_ids(db, slug)
    state = _ClaimState(db, room.id, map_ids)
    added = 0
    seen: set[str] = set()
    for raw in task_ids:
        try:
            tid = _task_id(raw)
        except RaidRoomError:
            continue
        if tid in seen:
            continue
        seen.add(tid)
        if map_ids is not None and tid not in map_ids:
            raise RaidRoomError("任务不属于本地图")
        try:
            was = _insert_claim(db, room, user.id, tid, stamp, map_ids=map_ids, state=state)
        except RaidRoomError as exc:
            if exc.status_code == 409 and "已满" in exc.message:
                continue
            raise
        if was:
            added += 1
    return serialize_room(db, room, viewer=user), added


def set_member_task_progress(
    db: Session,
    public_id: str,
    user: User,
    started_ids: list[str] | None,
    done_ids: list[str] | None,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    stamp = to_naive(now or now_naive())
    room = _get_room(db, public_id)
    row = _require_active_member(db, room, user, now=now)
    active = active_started_ids(started_ids, done_ids)
    row.started_task_ids_json = json.dumps(active, ensure_ascii=False)
    row.task_progress_at = stamp
    db.flush()
    return serialize_room(db, room, viewer=user)


class _ClaimState:
    """一次请求内的房间勾选账：一次查询拿全房 `(task_id, user_id)`。

    批量认领以前每勾一条要查三遍（本人是否已勾、全房去重计数、该任务是否已被人占），
    40 条就是 120 次查询；这里按 `map_ids` 口径建一次，之后在内存里判断。
    """

    def __init__(self, db: Session, room_id: int, map_ids: set[str] | None) -> None:
        rows = db.execute(
            select(
                TarkovRaidRoomTaskClaim.task_id,
                TarkovRaidRoomTaskClaim.user_id,
            ).where(TarkovRaidRoomTaskClaim.room_id == room_id)
        ).all()
        self.pairs: set[tuple[str, int]] = {(str(task_id), int(user_id)) for task_id, user_id in rows}
        self.tasks: set[str] = {task_id for task_id, _user_id in self.pairs}
        self.map_ids = map_ids
        self.unique = self._count_unique()

    def _count_unique(self) -> int:
        if self.map_ids is None:
            return len(self.tasks)
        return sum(1 for tid in self.tasks if tid in self.map_ids)

    def note(self, tid: str, user_id: int) -> None:
        if tid not in self.tasks:
            self.unique += 1
            self.tasks.add(tid)
        self.pairs.add((tid, int(user_id)))


def _insert_claim(
    db: Session,
    room: TarkovRaidRoom,
    user_id: int,
    tid: str,
    stamp: datetime,
    *,
    map_ids: set[str] | None = None,
    state: _ClaimState | None = None,
) -> bool:
    """map_ids 由调用方每次请求解析一次（见 _view_map_task_ids），None 时按全房计数。"""
    if state is None:
        state = _ClaimState(db, room.id, map_ids)
    if (tid, int(user_id)) in state.pairs:
        return False
    if tid not in state.tasks and state.unique >= MAX_UNIQUE_TASKS:
        raise RaidRoomError("本房任务已满", 409)
    db.add(
        TarkovRaidRoomTaskClaim(
            room_id=room.id,
            task_id=tid,
            user_id=user_id,
            created_at=stamp,
        )
    )
    db.flush()
    state.note(tid, user_id)
    return True


def unclaim_task(
    db: Session,
    public_id: str,
    user: User,
    task_id: str,
    *,
    now: datetime | None = None,
) -> tuple[dict[str, Any], bool]:
    room = _get_room(db, public_id)
    _require_active_member(db, room, user, now=now)
    _require_view_map(room.public_id, user.id)
    tid = _task_id(task_id)
    row = db.scalar(
        select(TarkovRaidRoomTaskClaim)
        .where(
            TarkovRaidRoomTaskClaim.room_id == room.id,
            TarkovRaidRoomTaskClaim.task_id == tid,
            TarkovRaidRoomTaskClaim.user_id == user.id,
        )
        .limit(1)
    )
    removed = False
    if row is not None:
        db.delete(row)
        db.flush()
        removed = True
    return serialize_room(db, room, viewer=user), removed


def bring_key(
    db: Session,
    public_id: str,
    user: User,
    item_id: str,
    *,
    now: datetime | None = None,
) -> tuple[dict[str, Any], bool]:
    stamp = to_naive(now or now_naive())
    room = _get_room(db, public_id)
    _require_active_member(db, room, user, now=now)
    _require_view_map(room.public_id, user.id)
    iid = _item_id(item_id)
    existing = db.scalar(
        select(TarkovRaidRoomKeyBring)
        .where(
            TarkovRaidRoomKeyBring.room_id == room.id,
            TarkovRaidRoomKeyBring.item_id == iid,
            TarkovRaidRoomKeyBring.user_id == user.id,
        )
        .limit(1)
    )
    added = False
    if existing is None:
        unique = int(
            db.scalar(
                select(func.count(func.distinct(TarkovRaidRoomKeyBring.item_id))).where(
                    TarkovRaidRoomKeyBring.room_id == room.id
                )
            )
            or 0
        )
        key_taken = db.scalar(
            select(TarkovRaidRoomKeyBring)
            .where(
                TarkovRaidRoomKeyBring.room_id == room.id,
                TarkovRaidRoomKeyBring.item_id == iid,
            )
            .limit(1)
        )
        if key_taken is None and unique >= MAX_UNIQUE_KEYS:
            raise RaidRoomError("本房钥匙声明已满", 409)
        db.add(
            TarkovRaidRoomKeyBring(
                room_id=room.id,
                item_id=iid,
                user_id=user.id,
                created_at=stamp,
            )
        )
        db.flush()
        added = True
    return serialize_room(db, room, viewer=user), added


def unbring_key(
    db: Session,
    public_id: str,
    user: User,
    item_id: str,
    *,
    now: datetime | None = None,
) -> tuple[dict[str, Any], bool]:
    room = _get_room(db, public_id)
    _require_active_member(db, room, user, now=now)
    _require_view_map(room.public_id, user.id)
    iid = _item_id(item_id)
    row = db.scalar(
        select(TarkovRaidRoomKeyBring)
        .where(
            TarkovRaidRoomKeyBring.room_id == room.id,
            TarkovRaidRoomKeyBring.item_id == iid,
            TarkovRaidRoomKeyBring.user_id == user.id,
        )
        .limit(1)
    )
    removed = False
    if row is not None:
        db.delete(row)
        db.flush()
        removed = True
    return serialize_room(db, room, viewer=user), removed


def mark_objectives_done(
    db: Session,
    public_id: str,
    user: User,
    pairs: list[tuple[str, str]],
    *,
    now: datetime | None = None,
) -> tuple[dict[str, Any], list[tuple[str, str]]]:
    stamp = to_naive(now or now_naive())
    room = _get_room(db, public_id)
    _require_active_member(db, room, user, now=now)
    _require_view_map(room.public_id, user.id)
    cleaned: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for task_id, objective_id in pairs:
        tid = _task_id(task_id)
        oid = _objective_id(objective_id)
        if (tid, oid) in seen:
            continue
        seen.add((tid, oid))
        cleaned.append((tid, oid))
    added: list[tuple[str, str]] = []
    if not cleaned:
        return serialize_room(db, room, viewer=user), added
    # 一次查询拿全房记录：以前每对要查两遍（本人是否已记、这对是否已有人记），80 对就是 160 次。
    rows = db.execute(
        select(
            TarkovRaidRoomObjectiveDone.task_id,
            TarkovRaidRoomObjectiveDone.objective_id,
            TarkovRaidRoomObjectiveDone.user_id,
        ).where(TarkovRaidRoomObjectiveDone.room_id == room.id)
    ).all()
    mine: set[tuple[str, str, int]] = {
        (str(task_id), str(objective_id), int(user_id)) for task_id, objective_id, user_id in rows
    }
    unique_pairs: set[tuple[str, str]] = {(task_id, objective_id) for task_id, objective_id, _user_id in mine}
    unique = len(unique_pairs)
    for tid, oid in cleaned:
        if (tid, oid, user.id) in mine:
            continue
        if (tid, oid) not in unique_pairs:
            if unique >= MAX_UNIQUE_OBJECTIVES:
                raise RaidRoomError("本房目标完成记录已满", 409)
            unique += 1
            unique_pairs.add((tid, oid))
        db.add(
            TarkovRaidRoomObjectiveDone(
                room_id=room.id,
                task_id=tid,
                objective_id=oid,
                user_id=user.id,
                created_at=stamp,
            )
        )
        mine.add((tid, oid, user.id))
        added.append((tid, oid))
    if added:
        db.flush()
    return serialize_room(db, room, viewer=user), added


def mark_objective_done(
    db: Session,
    public_id: str,
    user: User,
    task_id: str,
    objective_id: str,
    *,
    now: datetime | None = None,
) -> tuple[dict[str, Any], bool]:
    snap, added = mark_objectives_done(db, public_id, user, [(task_id, objective_id)], now=now)
    return snap, bool(added)


def unmark_objective_done(
    db: Session,
    public_id: str,
    user: User,
    task_id: str,
    objective_id: str,
    *,
    now: datetime | None = None,
) -> tuple[dict[str, Any], bool]:
    room = _get_room(db, public_id)
    _require_active_member(db, room, user, now=now)
    _require_view_map(room.public_id, user.id)
    tid = _task_id(task_id)
    oid = _objective_id(objective_id)
    row = db.scalar(
        select(TarkovRaidRoomObjectiveDone)
        .where(
            TarkovRaidRoomObjectiveDone.room_id == room.id,
            TarkovRaidRoomObjectiveDone.task_id == tid,
            TarkovRaidRoomObjectiveDone.objective_id == oid,
            TarkovRaidRoomObjectiveDone.user_id == user.id,
        )
        .limit(1)
    )
    removed = False
    if row is not None:
        db.delete(row)
        db.flush()
        removed = True
    return serialize_room(db, room, viewer=user), removed
