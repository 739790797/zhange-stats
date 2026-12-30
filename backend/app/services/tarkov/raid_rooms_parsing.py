"""塔科夫联机大厅房间常量、错误、解析校验与纯序列化辅助。"""

from __future__ import annotations

import json
import math
import re
from datetime import datetime
from typing import Any

from app.core.security import verify_password
from app.core.timeutil import to_naive
from app.models.tarkov import (
    TarkovRaidRoom,
    TarkovRaidRoomMark,
    TarkovRaidRoomMember,
)
from app.models.user import User
from app.services.tarkov.game_mode import parse_game_mode
from app.services.tarkov.tasks import MAP_SLUG_EQUIV_GROUPS

MARK_PIN = "pin"
MARK_LINE = "line"
MARK_STROKE = "stroke"
MARK_TEXT = "text"

SLOT_COUNT = 5
SLOT_MODES = ("pvp", "pve")
_SLOT_ID_RE = re.compile(r"^(?:pve-)?([1-5])$")
_PUBLIC_ID_RE = re.compile(r"^(?:(?:pve-)?[1-5]|[a-z0-9]{8,16})$")
RESERVED_PUBLIC_IDS = frozenset({"solo"})
PUBLIC_ID_LEN = 8
MAX_MEMBERS = 8
MEMBER_IDLE_SECONDS = 2 * 60
# WS 心跳最快 15s 一跳：同一个人别再按心跳频率写库，留足余量仍远小于空闲回收窗口。
MEMBER_TOUCH_MIN_INTERVAL_SEC = 45.0
# MariaDB 1020：本事务读过的行被别的事务改掉了，重读重试即可（不是并发冲突，也不是唯一键冲突）。
_RECORD_CHANGED_ERRNO = 1020
# MariaDB 1213：死锁，InnoDB 已回滚本事务，整笔重跑即可。
_DEADLOCK_ERRNO = 1213
MAX_ROOM_TITLE_LEN = 40
MIN_ROOM_PASSWORD_LEN = 4
MAX_ROOM_PASSWORD_LEN = 32
LOBBY_PAGE_SIZE_DEFAULT = 10
LOBBY_PAGE_SIZE_MAX = 50
JOIN_RATE_LIMIT = 10
JOIN_RATE_WINDOW_SEC = 600
LOBBY_RATE_LIMIT = 40
LOBBY_RATE_WINDOW_SEC = 60
ROOM_GET_RATE_LIMIT = 60
ROOM_GET_RATE_WINDOW_SEC = 60
WRITE_RATE_LIMIT = 120
WRITE_RATE_WINDOW_SEC = 60
MAX_ROOM_MARKS = 600
MAX_UNIQUE_TASKS = 40
MAX_STARTED_TASKS = 400
MAX_STARTED_DONE = 800
OVERLAP_TASK_CAP = 80
MAX_UNIQUE_KEYS = 80
MAX_UNIQUE_OBJECTIVES = 200
MAX_PINS = 80
MAX_LINES = 80
MAX_STROKES = 240
MAX_TEXTS = 80
MAX_TEXT_LEN = 40
MAX_STROKE_POINTS = 160
TASK_ID_MAX = 64
FLOOR_MAX = 64
COORD_MIN = -20000.0
COORD_MAX = 20000.0
LINE_MIN_LEN = 0.5
STROKE_ROUND = 2
_MAP_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")


class RaidRoomError(Exception):
    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def _errno_of(exc: Exception) -> int | None:
    orig = getattr(exc, "orig", None)
    args = getattr(orig, "args", None) or ()
    if not args:
        return None
    try:
        return int(args[0])
    except (TypeError, ValueError):
        return None


def _is_record_changed_error(exc: Exception) -> bool:
    """是否 MariaDB 1020：同一行被另一笔事务改过（Record has changed since last read）。

    只按错误号判定，不认文案。这不是数据冲突而是「重读该行再重试即可」的瞬时错，
    但默认会冒成裸 500（starlette 纯文本 Internal Server Error），用户只看到「服务暂时不可用」。
    """
    return _errno_of(exc) == _RECORD_CHANGED_ERRNO


def _is_deadlock_error(exc: Exception) -> bool:
    """是否 MariaDB 1213 死锁：InnoDB 已经整笔回滚本事务，重跑一次即可。"""
    return _errno_of(exc) == _DEADLOCK_ERRNO


def _is_retryable_error(exc: Exception) -> bool:
    return _is_record_changed_error(exc) or _is_deadlock_error(exc)


def is_retryable_db_error(exc: Exception) -> bool:
    """对外暴露：MariaDB 1020/1213 瞬时写冲突判定。"""
    return _is_retryable_error(exc)


def normalize_room_map_slug(raw: str) -> str:
    """与联机大厅页短 id 对齐（streets / lab / night-factory 等）。"""
    key = (raw or "").strip().lower()
    if not key:
        return ""
    for group in MAP_SLUG_EQUIV_GROUPS:
        if key in group:
            return group[0]
    if _MAP_SLUG_RE.fullmatch(key):
        return key
    return ""


def slot_public_id(slot: int, game_mode: str = "pvp") -> str:
    n = int(slot)
    if n < 1 or n > SLOT_COUNT:
        return ""
    if parse_game_mode(game_mode) == "pve":
        return f"pve-{n}"
    return str(n)


def slot_index(public_id: str) -> int:
    matched = _SLOT_ID_RE.fullmatch((public_id or "").strip().lower())
    return int(matched.group(1)) if matched else 0


SLOT_PUBLIC_IDS = tuple(slot_public_id(n, mode) for mode in SLOT_MODES for n in range(1, SLOT_COUNT + 1))


def is_slot_public_id(public_id: str) -> bool:
    return (public_id or "").strip().lower() in SLOT_PUBLIC_IDS


def normalize_public_id(raw: str) -> str:
    key = (raw or "").strip().lower()
    if not key or key in RESERVED_PUBLIC_IDS:
        return ""
    return key if _PUBLIC_ID_RE.fullmatch(key) else ""


def join_rate_limit_keys(ip: str, user_id: int, public_id: str) -> tuple[str, str]:
    pid = normalize_public_id(public_id) or (public_id or "").strip().lower() or "invalid"
    return (
        f"tarkov-raid-join:ip:{ip}:{pid}",
        f"tarkov-raid-join:uid:{int(user_id)}:{pid}",
    )


def lobby_rate_limit_keys(ip: str, user_id: int) -> tuple[str, str]:
    return (
        f"tarkov-raid-lobby:ip:{ip}",
        f"tarkov-raid-lobby:uid:{int(user_id)}",
    )


def room_display_title(room: TarkovRaidRoom) -> str:
    title = (room.title or "").strip()
    if title:
        return title
    if is_slot_public_id(room.public_id):
        return slot_title(slot_index(room.public_id))
    return "房间"


def _room_password_set(room: TarkovRaidRoom) -> bool:
    return bool((room.password_hash or "").strip())


def _is_public_lobby_room(room: TarkovRaidRoom) -> bool:
    return bool(room.listed) and not _room_password_set(room)


def _clip_lobby_page(page: int | None, page_size: int | None) -> tuple[int, int]:
    p = 1 if page is None else int(page)
    if p < 1:
        p = 1
    size = LOBBY_PAGE_SIZE_DEFAULT if page_size is None else int(page_size)
    if size < 1:
        size = 1
    if size > LOBBY_PAGE_SIZE_MAX:
        size = LOBBY_PAGE_SIZE_MAX
    return p, size


def _clean_create_visibility(listed: bool, password: str | None) -> tuple[bool, str]:
    raw = (password or "").strip()
    if listed:
        if raw:
            raise RaidRoomError("公开房间不能设密码", 400)
        return True, ""
    if raw and len(raw) < MIN_ROOM_PASSWORD_LEN:
        raise RaidRoomError(f"密码至少 {MIN_ROOM_PASSWORD_LEN} 个字符", 400)
    if len(raw) > MAX_ROOM_PASSWORD_LEN:
        raise RaidRoomError(f"密码最多 {MAX_ROOM_PASSWORD_LEN} 个字符", 400)
    return False, raw


def clean_create_visibility(listed: bool, password: str | None) -> tuple[bool, str]:
    """建房时确定公开 / 私密并校验口令长度（供路由在事务外先算密码哈希）。"""
    return _clean_create_visibility(listed, password)


def _assert_join_password(room: TarkovRaidRoom, password: str | None) -> None:
    hashed = (room.password_hash or "").strip()
    if not hashed:
        return
    plain = (password or "").strip()
    if not plain:
        raise RaidRoomError("需要房间密码", 403)
    try:
        ok = verify_password(plain, hashed)
    except Exception:  # noqa: BLE001
        ok = False
    if not ok:
        raise RaidRoomError("房间密码错误", 403)


def slot_title(slot: int) -> str:
    return f"{slot}号房"


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return to_naive(dt).isoformat(timespec="seconds")


def _load_started_ids(row: TarkovRaidRoomMember) -> tuple[bool, list[str]]:
    uploaded = row.task_progress_at is not None
    raw_text = getattr(row, "started_task_ids_json", None) or "[]"
    try:
        parsed = json.loads(raw_text)
    except (TypeError, json.JSONDecodeError):
        parsed = []
    ids = _task_id_list(parsed if isinstance(parsed, list) else [], cap=MAX_STARTED_TASKS)
    return uploaded, ids


def _display_name(user: User) -> str:
    name = (user.display_name or "").strip()
    return name or user.username


def _task_id(raw: str) -> str:
    text = (raw or "").strip()
    if not text or len(text) > TASK_ID_MAX:
        raise RaidRoomError("任务无效")
    return text


def _task_id_list(raw: list[str] | None, *, cap: int) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for item in raw or []:
        tid = str(item or "").strip()
        if not tid or len(tid) > TASK_ID_MAX or tid in seen:
            continue
        seen.add(tid)
        out.append(tid)
        if len(out) >= cap:
            break
    return out


def active_started_ids(
    started_ids: list[str] | None,
    done_ids: list[str] | None,
) -> list[str]:
    """进行中去掉已完成，保序。"""
    done = set(_task_id_list(done_ids, cap=MAX_STARTED_DONE))
    return [tid for tid in _task_id_list(started_ids, cap=MAX_STARTED_TASKS) if tid not in done]


def catalog_task_meta(raw: Any, tid: str) -> tuple[str, str]:
    """目录项：旧格式是任务名，新格式是 {name, trader_slug}。"""
    if isinstance(raw, dict):
        name = str(raw.get("name") or "").strip() or tid
        trader = str(raw.get("trader_slug") or "").strip()
        return name, trader
    text = str(raw or "").strip()
    return (text or tid), ""


def build_raid_room_map_overlap(
    occupants: list[dict[str, Any]],
    catalogs: dict[str, dict[str, Any]],
    map_order: list[str],
) -> list[dict[str, Any]]:
    """按图汇总各人进行中任务数。occupants: user_id / uploaded / started_ids。"""
    occupant_count = len(occupants)
    rows: list[dict[str, Any]] = []
    order_index = {slug: i for i, slug in enumerate(map_order)}
    for slug in map_order:
        names = catalogs.get(slug) or {}
        catalog_ids = set(names)
        cells: list[dict[str, Any]] = []
        task_users: dict[str, list[int]] = {}
        with_tasks = 0
        synced = 0
        for occ in occupants:
            uid = int(occ.get("user_id") or 0)
            uploaded = bool(occ.get("uploaded"))
            if uploaded:
                synced += 1
            started = _task_id_list(occ.get("started_ids"), cap=MAX_STARTED_TASKS)
            hit = [tid for tid in started if tid in catalog_ids] if uploaded else []
            if uploaded and hit:
                with_tasks += 1
            cells.append(
                {
                    "user_id": uid,
                    "count": len(hit),
                    "uploaded": uploaded,
                }
            )
            if uploaded:
                for tid in hit:
                    task_users.setdefault(tid, []).append(uid)
        ranked = sorted(
            task_users.items(),
            key=lambda item: (
                catalog_task_meta(names.get(item[0]), item[0])[0],
                item[0],
            ),
        )
        tasks_out = []
        for tid, uids in ranked[:OVERLAP_TASK_CAP]:
            name, trader_slug = catalog_task_meta(names.get(tid), tid)
            tasks_out.append(
                {
                    "id": tid,
                    "name": name,
                    "trader_slug": trader_slug,
                    "user_ids": uids,
                }
            )
        rows.append(
            {
                "map_slug": slug,
                "with_tasks_count": with_tasks,
                "synced_count": synced,
                "occupant_count": occupant_count,
                "cells": cells,
                "tasks": tasks_out,
            }
        )
    rows.sort(
        key=lambda row: (
            -int(row["with_tasks_count"]),
            -sum(int(cell["count"]) for cell in row["cells"]),
            order_index.get(str(row["map_slug"]), 99),
            str(row["map_slug"]),
        )
    )
    return rows


def _item_id(raw: str) -> str:
    text = (raw or "").strip()
    if not text or len(text) > TASK_ID_MAX:
        raise RaidRoomError("钥匙无效")
    return text


def _objective_id(raw: str) -> str:
    text = (raw or "").strip()
    if not text or len(text) > TASK_ID_MAX:
        raise RaidRoomError("目标无效")
    return text


def _floor(raw: str | None) -> str:
    text = (raw or "").strip()
    if len(text) > FLOOR_MAX:
        raise RaidRoomError("楼层无效")
    return text


def _coord(value: Any, name: str) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise RaidRoomError(f"{name} 无效") from exc
    if not math.isfinite(number) or number < COORD_MIN or number > COORD_MAX:
        raise RaidRoomError(f"{name} 无效")
    return number


def _round_coord(value: float) -> float:
    return round(value, STROKE_ROUND)


_MARK_LABEL_CTRL_RE = re.compile(r"[\x00-\x1f\x7f]")


def normalize_mark_label(raw: Any) -> str:
    if raw is None:
        raw = ""
    if not isinstance(raw, str):
        raise RaidRoomError("文字无效")
    text = _MARK_LABEL_CTRL_RE.sub(" ", raw)
    text = re.sub(r"\s+", " ", text).strip()
    if not text:
        raise RaidRoomError("文字不能为空")
    if len(text) > MAX_TEXT_LEN:
        raise RaidRoomError("文字过长")
    return text


def normalize_stroke_points(raw: Any) -> list[list[float]]:
    if not isinstance(raw, list) or not raw:
        raise RaidRoomError("笔画无效")
    if len(raw) > MAX_STROKE_POINTS:
        raise RaidRoomError("笔画点过多", 409)
    points: list[list[float]] = []
    for item in raw:
        if not isinstance(item, (list, tuple)) or len(item) < 2:
            raise RaidRoomError("笔画无效")
        points.append([_round_coord(_coord(item[0], "x")), _round_coord(_coord(item[1], "z"))])
    return points


def parse_draw_draft(payload: dict[str, Any]) -> dict[str, Any] | None:
    """校验实时涂鸦草稿；空 points 表示抬笔。无效输入返回 None。"""
    try:
        floor = _floor(str(payload.get("floor") or ""))
    except RaidRoomError:
        return None
    raw_points = payload.get("points")
    if raw_points is None or raw_points == []:
        return {"floor": floor, "points": []}
    try:
        return {"floor": floor, "points": normalize_stroke_points(raw_points)}
    except RaidRoomError:
        return None


def parse_player_fix(payload: dict[str, Any]) -> dict[str, Any] | None:
    """校验截图坐标广播；只传数字与地图 ID，忽略旧版 file_name。无效输入返回 None。"""
    try:
        x = _round_coord(_coord(payload.get("x"), "x"))
        y = _round_coord(_coord(payload.get("y"), "y"))
        z = _round_coord(_coord(payload.get("z"), "z"))
    except RaidRoomError:
        return None
    yaw_raw = payload.get("yaw")
    yaw: float | None
    if yaw_raw is None or yaw_raw == "":
        yaw = None
    else:
        try:
            yaw_num = float(yaw_raw)
        except (TypeError, ValueError):
            return None
        if not math.isfinite(yaw_num):
            return None
        yaw = round(yaw_num, STROKE_ROUND)
    map_id = normalize_room_map_slug(str(payload.get("map_id") or ""))
    if not map_id:
        return None
    return {
        "x": x,
        "y": y,
        "z": z,
        "yaw": yaw,
        "map_id": map_id,
    }


LOG_PHASE_KINDS = frozenset(
    {
        "map_loading",
        "matching",
        "match_found",
        "raid_starting",
        "raid_started",
        "matching_aborted",
        "raid_exited",
    }
)
LOG_PHASE_KIND_MAX = 32
LOG_PHASE_AT_MAX = 32
LOG_PHASE_RAID_ID_MAX = 16
LOG_PHASE_MAP_LABEL_MAX = 32
LOG_PHASE_SOURCE_ID_MAX = 48

_LOG_PHASE_STAGE_ORDER = {
    "map_loading": 1,
    "matching": 2,
    "match_found": 3,
    "raid_starting": 4,
    "raid_started": 5,
    "matching_aborted": 6,
    "raid_exited": 6,
}

VIEWER_SNAPSHOT_FIELDS = ("is_host", "is_member", "can_edit")


def strip_viewer_flags(snapshot: dict[str, Any]) -> dict[str, Any]:
    """快照按发起人视角生成；广播给全员前去掉顶层视角字段，各端按 user_id 推导。"""
    if not isinstance(snapshot, dict):
        return snapshot
    return {key: value for key, value in snapshot.items() if key not in VIEWER_SNAPSHOT_FIELDS}


LIVE_RAID_PHASE_KINDS = frozenset({"match_found", "raid_starting", "raid_started"})
VIEW_MAP_PHASE_KINDS = frozenset(
    {
        "map_loading",
        "matching",
        "match_found",
        "raid_starting",
        "raid_started",
    }
)
ENDED_RAID_PHASE_KINDS = frozenset({"matching_aborted", "raid_exited"})


def normalize_raid_id(raw: Any) -> str:
    return str(raw or "").strip().upper()[:LOG_PHASE_RAID_ID_MAX]


def _nonneg_int(raw: Any) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return None
    return value if value >= 0 else None


def parse_log_phase(payload: dict[str, Any]) -> dict[str, Any] | None:
    """校验本机日志相位广播。无效 kind 返回 None。"""
    kind = str(payload.get("kind") or "").strip()
    if kind not in LOG_PHASE_KINDS or len(kind) > LOG_PHASE_KIND_MAX:
        return None
    raid_id = str(payload.get("raid_id") or "").strip().upper()[:LOG_PHASE_RAID_ID_MAX]
    at = str(payload.get("at") or "").strip()[:LOG_PHASE_AT_MAX]
    map_id = normalize_room_map_slug(str(payload.get("map_id") or ""))
    map_label = str(payload.get("map_label") or "").strip().replace("\n", " ")
    if len(map_label) > LOG_PHASE_MAP_LABEL_MAX:
        map_label = map_label[:LOG_PHASE_MAP_LABEL_MAX]
    out: dict[str, Any] = {
        "kind": kind,
        "map_id": map_id,
        "map_label": map_label,
        "raid_id": raid_id,
        "at": at,
    }
    source_id = str(payload.get("source_id") or "").strip()[:LOG_PHASE_SOURCE_ID_MAX]
    if source_id:
        out["source_id"] = source_id
    source_epoch = _nonneg_int(payload.get("source_epoch"))
    if source_epoch is not None:
        out["source_epoch"] = source_epoch
    event_seq = _nonneg_int(payload.get("event_seq"))
    if event_seq is not None:
        out["event_seq"] = event_seq
    return out


def should_accept_log_phase(
    previous: dict[str, Any] | None,
    incoming: dict[str, Any],
    *,
    ended_raid_ids: set[str] | frozenset[str] = frozenset(),
) -> bool:
    """判定新上报相位是否应覆盖当前相位。

    不使用客户端时间戳排序（避免时钟差）：结合来源代次、事件序号、战局 ID 与已知已结束战局
    判定新鲜度，显式允许合法新局重新开始。
    """
    in_kind = str(incoming.get("kind") or "")
    in_raid = normalize_raid_id(incoming.get("raid_id"))
    if in_raid and in_raid in ended_raid_ids and in_kind in VIEW_MAP_PHASE_KINDS:
        return False
    if previous is None:
        return True

    prev_source = str(previous.get("source_id") or "").strip()
    in_source = str(incoming.get("source_id") or "").strip()
    prev_epoch = _nonneg_int(previous.get("source_epoch"))
    in_epoch = _nonneg_int(incoming.get("source_epoch"))
    prev_seq = _nonneg_int(previous.get("event_seq"))
    in_seq = _nonneg_int(incoming.get("event_seq"))

    if prev_source and in_source and prev_source == in_source:
        if prev_epoch is not None and in_epoch is not None and in_epoch != prev_epoch:
            return in_epoch > prev_epoch
        if prev_seq is not None and in_seq is not None:
            return in_seq > prev_seq
        return True

    prev_kind = str(previous.get("kind") or "")
    prev_raid = normalize_raid_id(previous.get("raid_id"))

    if prev_kind in LIVE_RAID_PHASE_KINDS and prev_raid:
        if in_kind in ENDED_RAID_PHASE_KINDS and in_raid and in_raid != prev_raid:
            return False
        if not in_raid and in_kind in ("map_loading", "matching", "matching_aborted"):
            return False

    if prev_raid and in_raid and prev_raid == in_raid:
        prev_stage = _LOG_PHASE_STAGE_ORDER.get(prev_kind, 0)
        in_stage = _LOG_PHASE_STAGE_ORDER.get(in_kind, 0)
        if prev_stage and in_stage and in_stage < prev_stage:
            return False

    return True


def serialize_mark(row: TarkovRaidRoomMark, author_name: str) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "id": row.id,
        "kind": row.kind,
        "map_slug": row.map_slug or "",
        "floor": row.floor or "",
        "x": row.x,
        "z": row.z,
        "author_user_id": row.author_user_id,
        "author_display_name": author_name,
        "created_at": _iso(row.created_at),
        "label": row.label or "",
    }
    if row.kind == MARK_LINE:
        payload["x2"] = row.x2
        payload["z2"] = row.z2
    if row.kind == MARK_STROKE:
        payload["x2"] = row.x2
        payload["z2"] = row.z2
        payload["points"] = row.points_json or [[row.x, row.z]]
    return payload


def _serialize_room_preview(
    room: TarkovRaidRoom,
    *,
    member_count: int,
    is_host: bool,
) -> dict[str, Any]:
    """非成员可读字段：标题 / 模式 / 人数 / 是否要密码。不含地图、查看图、棋盘与人员名单。"""
    return {
        "public_id": room.public_id,
        "title": room_display_title(room),
        "map_slug": "",
        "view_maps": [],
        "game_mode": parse_game_mode(room.game_mode or "pvp"),
        "listed": bool(room.listed),
        "has_password": _room_password_set(room),
        "host_user_id": None,
        "host_display_name": "",
        "created_at": _iso(room.created_at),
        "member_count": int(member_count),
        "max_members": MAX_MEMBERS,
        "is_host": bool(is_host),
        "is_member": False,
        "can_edit": False,
        "occupants": [],
        "members": [],
        "claims": [],
        "key_brings": [],
        "key_owns": [],
        "objective_dones": [],
        "marks": [],
        "task_progress": [],
        "map_overlap": [],
    }


def _with_view_map(rows: list[dict[str, Any]], user_id: int, map_slug: str) -> list[dict[str, Any]]:
    """把某人的查看图换成新值后重排；payload 与 hub 自己返回的形状一致。"""
    out = [row for row in rows if int(row["user_id"]) != int(user_id)]
    if map_slug:
        out.append({"user_id": int(user_id), "map_slug": str(map_slug)})
    out.sort(key=lambda row: int(row["user_id"]))
    return out


_LOBBY_RAID = frozenset({"match_found", "raid_starting", "raid_started"})
_LOBBY_MATCHING = frozenset({"map_loading", "matching"})


def _lobby_occupant(
    row: TarkovRaidRoomMember,
    *,
    host_id: int | None,
    online: bool,
    phase: dict[str, Any] | None,
    view_map: str,
) -> dict[str, Any]:
    kind = str((phase or {}).get("kind") or "")
    phase_map = str((phase or {}).get("map_id") or "")
    if kind in _LOBBY_RAID or kind in _LOBBY_MATCHING:
        shown = phase_map or view_map
    else:
        shown = view_map
    return {
        "user_id": row.user_id,
        "display_name": row.display_name,
        "is_host": row.user_id == host_id,
        "online": online,
        "joined_at": _iso(row.joined_at),
        "map_slug": shown,
        "phase_kind": kind,
    }
