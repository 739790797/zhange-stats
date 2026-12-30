"""联机大厅房间 WebSocket：首包 JWT 鉴权，之后只推送。"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect
from sqlalchemy.orm import Session

from app.core.database import SessionLocal
from app.core.deps import load_user_by_access_token
from app.core.session_cookies import access_token_from_websocket
from app.models.user import User
from app.services.platform_features import is_feature_enabled
from app.services.tarkov import raid_rooms as rooms_svc
from app.services.tarkov.raid_room_hub import (
    CLOSE_SLOW_CONSUMER,
    CLOSE_TOO_MANY_SOCKETS,
    RoomSocketLimit,
    hub,
    presence_client,
)
from app.services.tarkov.ws_limits import (
    CLOSE_INVALID_DATA,
    CLOSE_TOO_LARGE,
    FrameTooLarge,
    InvalidFrame,
    TokenBucket,
    close_quietly,
    receive_json_bounded,
    send_json_timeout,
)

logger = logging.getLogger(__name__)

CLOSE_UNAUTHORIZED = 4401
CLOSE_FORBIDDEN = 4403
CLOSE_NOT_FOUND = 4404
# 笔画草稿最多 160 点，正常帧只有几 KB。
MAX_FRAME_CHARS = 256 * 1024
SEAT_RECHECK_SEC = 10.0
TOUCH_MIN_INTERVAL_SEC = 15.0


def _load_user(token: str) -> User:
    db: Session = SessionLocal()
    try:
        if not is_feature_enabled(db, "guides.tarkov"):
            raise PermissionError("feature")
        user = load_user_by_access_token(db, token, with_member=True)
        if user is None:
            raise PermissionError("unauth")
        db.expunge(user)
        return user
    finally:
        db.close()


def _snapshot(public_id: str, user: User) -> dict[str, Any]:
    db: Session = SessionLocal()
    try:
        data = rooms_svc.run_in_room_tx(
            db,
            lambda: rooms_svc.get_room(
                db,
                public_id,
                user,
                online_user_ids=hub.online_user_ids(public_id),
                # 座位回收按房间局部节流，避免热点单房挤占全局回收资格。
                prune=rooms_svc.room_prune_due_for(public_id),
            ),
            key=public_id,
            snapshot_read=True,
        )
        if isinstance(data, dict):
            data.setdefault("server_epoch", hub.server_epoch)
        return data
    finally:
        db.close()


def _session() -> Session | None:
    """心跳、入座复核、补推钥匙都是旁路：库没配好或暂时打不开时不能拆掉这条连接。"""
    try:
        return SessionLocal()
    except Exception:  # noqa: BLE001
        logger.debug("raid room db unavailable", exc_info=True)
        return None


def _touch_ws_member(public_id: str, user: User, *, force: bool = False) -> None:
    db = _session()
    if db is None:
        return
    try:
        rooms_svc.touch_member(db, public_id, user, force=force)
    except Exception:  # noqa: BLE001
        db.rollback()
    finally:
        db.close()


def _is_member(public_id: str, user: User) -> bool:
    db = _session()
    if db is None:
        raise RuntimeError("database session unavailable")
    try:
        ok = rooms_svc.is_room_member(db, public_id, user)
        db.commit()
        return ok
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def _recheck_session(public_id: str, token: str, user: User) -> str:
    """周期性复查功能开关、JWT/账号注销状态与房间座位。

    返回 ``"ok"`` / ``"unauth"`` / ``"forbidden"``；数据库瞬时不可用时保守返回 ``"db_error"``，
    仅对明确失效的凭证或座位主动断连。
    """
    try:
        loaded = _load_user(token)
    except PermissionError as exc:
        return "forbidden" if str(exc) == "feature" else "unauth"
    except Exception:  # noqa: BLE001
        logger.debug("raid room session recheck db unavailable", exc_info=True)
        return "db_error"
    if loaded is not None and int(loaded.id) != int(user.id):
        return "unauth"
    try:
        seated = _is_member(public_id, user)
    except Exception:  # noqa: BLE001
        logger.debug("raid room seat recheck db unavailable", exc_info=True)
        return "db_error"
    if not seated:
        return "forbidden"
    return "ok"


def _publish_key_owns(public_id: str) -> None:
    db = _session()
    if db is None:
        return
    try:
        rooms_svc.publish_room_key_owns(db, public_id)
    except Exception:  # noqa: BLE001
        logger.debug("raid room key owns publish failed", exc_info=True)
    finally:
        db.close()


def _presence(public_id: str) -> dict[str, Any]:
    return {
        "event": "presence",
        "online_user_ids": list(hub.online_user_ids(public_id)),
        "online_clients": hub.online_clients(public_id),
    }


def _event_buckets() -> dict[str, TokenBucket]:
    """前端草稿约 48ms 一帧、心跳 25s 一次；超出的帧直接丢弃。"""
    return {
        "ping": TokenBucket(0.5, 4),
        "view_map": TokenBucket(2, 10),
        "draw_draft": TokenBucket(25, 40),
        "player_fix": TokenBucket(1, 5),
        "log_phase": TokenBucket(2, 10),
    }


class _SeatCheck:
    """单连接的会话与入座复核。离座/改密/注销/关开关时在周期复查内以 4401/4403 主动断连。"""

    def __init__(self, public_id: str, user: User, token: str) -> None:
        self.public_id = public_id
        self.user = user
        self.token = token
        self._ok_until = 0.0
        self._touched_at = 0.0
        self.close_code: int | None = None

    def mark_ok(self) -> None:
        self._ok_until = time.monotonic() + SEAT_RECHECK_SEC
        self.close_code = None

    def seconds_until_recheck(self) -> float:
        return max(0.0, self._ok_until - time.monotonic())

    async def ok(self, *, force: bool = False) -> bool:
        now = time.monotonic()
        if not force and now < self._ok_until:
            return True
        verdict = await asyncio.to_thread(_recheck_session, self.public_id, self.token, self.user)
        if verdict == "ok":
            self._ok_until = now + SEAT_RECHECK_SEC
            self.close_code = None
            return True
        if verdict == "db_error":
            self._ok_until = now + min(SEAT_RECHECK_SEC, 2.0)
            return True
        self._ok_until = 0.0
        self.close_code = CLOSE_UNAUTHORIZED if verdict == "unauth" else CLOSE_FORBIDDEN
        return False

    async def touch(self, *, force: bool = False, db_force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - self._touched_at < TOUCH_MIN_INTERVAL_SEC:
            return
        self._touched_at = now
        if db_force:
            await asyncio.to_thread(_touch_ws_member, self.public_id, self.user, force=True)
        else:
            await asyncio.to_thread(_touch_ws_member, self.public_id, self.user)


async def _drop_session(client: WebSocket, public_id: str, code: int) -> None:
    await hub.leave(public_id, client)
    hub.publish(public_id, _presence(public_id))
    await close_quietly(client, code)


async def _receive_auth_frame(client: WebSocket) -> dict[str, Any] | None:
    try:
        first = await asyncio.wait_for(receive_json_bounded(client, max_chars=MAX_FRAME_CHARS), timeout=10)
    except TimeoutError:
        await client.close(code=CLOSE_UNAUTHORIZED)
        return None
    except WebSocketDisconnect:
        return None
    except FrameTooLarge:
        await client.close(code=CLOSE_TOO_LARGE)
        return None
    except Exception:  # noqa: BLE001
        await client.close(code=CLOSE_UNAUTHORIZED)
        return None
    if not isinstance(first, dict) or str(first.get("event") or "") != "auth":
        await client.close(code=CLOSE_UNAUTHORIZED)
        return None
    return first


async def _authenticate_room_session(
    client: WebSocket,
    public_id: str,
) -> tuple[Any, str, dict[str, Any], Any, _SeatCheck] | None:
    first = await _receive_auth_frame(client)
    if first is None:
        return None
    token = access_token_from_websocket(client, first)
    try:
        user = await asyncio.to_thread(_load_user, token)
    except PermissionError as exc:
        code = CLOSE_FORBIDDEN if str(exc) == "feature" else CLOSE_UNAUTHORIZED
        await client.close(code=code)
        return None
    try:
        snapshot = await asyncio.to_thread(_snapshot, public_id, user)
    except rooms_svc.RaidRoomError as exc:
        code = CLOSE_NOT_FOUND if exc.status_code == 404 else CLOSE_FORBIDDEN
        await client.close(code=code)
        return None
    if not snapshot.get("is_member"):
        await client.close(code=CLOSE_FORBIDDEN)
        return None
    try:
        online = await hub.join(public_id, client, user.id, presence_client(first.get("client")))
    except RoomSocketLimit:
        # 同一账号或同一房间的 socket 太多：每条连接各有一套令牌桶，不限量就是 N 倍画笔速率。
        await client.close(code=CLOSE_TOO_MANY_SOCKETS)
        return None

    seat = _SeatCheck(public_id, user, token)
    await seat.touch(force=True)
    try:
        snapshot = await asyncio.to_thread(_snapshot, public_id, user)
    except rooms_svc.RaidRoomError as exc:
        code = CLOSE_NOT_FOUND if exc.status_code == 404 else CLOSE_FORBIDDEN
        await _drop_session(client, public_id, code)
        return None
    if not snapshot.get("is_member") or not hub.is_connected(public_id, client):
        await _drop_session(client, public_id, CLOSE_FORBIDDEN)
        return None
    seat.mark_ok()
    return user, token, snapshot, online, seat


async def _handle_view_map_event(public_id: str, user_id: int, raw: dict[str, Any]) -> None:
    slug = rooms_svc.normalize_room_map_slug(str(raw.get("map_id") or raw.get("map") or ""))
    if not slug:
        return
    moved = hub.view_map_of(public_id, user_id) != slug
    hub.set_view_map(public_id, user_id, slug)
    hub.publish(
        public_id,
        {
            "event": "view_map",
            "user_id": user_id,
            "map_slug": slug,
            "view_maps": hub.view_maps(public_id),
        },
    )
    if moved and rooms_svc.view_map_is_new(public_id, user_id):
        await asyncio.to_thread(_publish_key_owns, public_id)


def _handle_draw_draft_event(public_id: str, user_id: int, raw: dict[str, Any]) -> None:
    view_map = hub.view_map_of(public_id, user_id)
    if not view_map:
        return
    draft = rooms_svc.parse_draw_draft(raw)
    if draft is None:
        return
    hub.publish(
        public_id,
        {
            "event": "draw_draft",
            "user_id": user_id,
            "floor": draft["floor"],
            "points": draft["points"],
            "map_id": view_map,
        },
    )


def _handle_player_fix_event(public_id: str, user_id: int, raw: dict[str, Any]) -> None:
    if not hub.view_map_of(public_id, user_id):
        return
    fix = rooms_svc.parse_player_fix(raw)
    if fix is None:
        return
    # 兼容旧客户端传入的 file_name，但不写入 Hub、广播或后续快照。
    fix.pop("file_name", None)
    stored = hub.set_player_fix(public_id, user_id, fix)
    stored.pop("file_name", None)
    hub.publish(public_id, {"event": "player_fix", **stored})


async def _handle_log_phase_event(public_id: str, user_id: int, raw: dict[str, Any]) -> None:
    phase = rooms_svc.parse_log_phase(raw)
    if phase is None:
        return
    previous = hub.log_phase_of(public_id, user_id)
    accepted, phases = hub.try_set_log_phase(public_id, user_id, phase)
    if not accepted:
        return
    changed = rooms_svc.note_view_map_from_phase(public_id, user_id, phase, previous=previous)
    payload: dict[str, Any] = {
        "event": "log_phase",
        "user_id": user_id,
        "log_phases": phases,
        **phase,
    }
    if changed:
        payload["view_maps"] = hub.view_maps(public_id)
    hub.publish(public_id, payload)
    if changed and rooms_svc.view_map_is_new(public_id, user_id):
        await asyncio.to_thread(_publish_key_owns, public_id)


async def _dispatch_room_event(
    client: WebSocket,
    public_id: str,
    user_id: int,
    seat: _SeatCheck,
    event: str,
    raw: dict[str, Any],
) -> None:
    if event == "ping":
        await seat.touch()
        await send_json_timeout(client, {"event": "pong"})
    elif event == "view_map":
        await _handle_view_map_event(public_id, user_id, raw)
    elif event == "draw_draft":
        _handle_draw_draft_event(public_id, user_id, raw)
    elif event == "player_fix":
        _handle_player_fix_event(public_id, user_id, raw)
    elif event == "log_phase":
        await _handle_log_phase_event(public_id, user_id, raw)


async def run_room_session(client: WebSocket, public_id: str) -> None:
    public_id = rooms_svc.normalize_public_id(public_id) or str(public_id or "").strip().lower()
    auth = await _authenticate_room_session(client, public_id)
    if auth is None:
        return
    user, _token, snapshot, online, seat = auth

    sent = await send_json_timeout(
        client,
        {
            "event": "snapshot",
            "seq": 0,
            "server_epoch": hub.server_epoch,
            "is_handshake": True,
            "snapshot": snapshot,
            "online_user_ids": list(online),
            "online_clients": hub.online_clients(public_id),
            "log_phases": hub.log_phases(public_id),
            "player_fixes": hub.player_fixes(public_id),
            "view_maps": hub.view_maps(public_id),
        },
    )
    if not sent:
        await _drop_session(client, public_id, CLOSE_SLOW_CONSUMER)
        return
    hub.publish(public_id, _presence(public_id))
    buckets = _event_buckets()
    revoked = False
    try:
        while True:
            wait_sec = seat.seconds_until_recheck()
            if wait_sec <= 0:
                if hub.is_connected(public_id, client) and not await seat.ok(force=True):
                    revoked = True
                    await _drop_session(client, public_id, seat.close_code or CLOSE_FORBIDDEN)
                    return
                wait_sec = max(0.05, seat.seconds_until_recheck())
            try:
                raw = await asyncio.wait_for(
                    receive_json_bounded(client, max_chars=MAX_FRAME_CHARS),
                    timeout=max(0.05, wait_sec),
                )
            except TimeoutError:
                if not hub.is_connected(public_id, client):
                    continue
                if not await seat.ok(force=True):
                    revoked = True
                    await _drop_session(client, public_id, seat.close_code or CLOSE_FORBIDDEN)
                    return
                continue
            # 被 evict 的连接等 hub 发来关闭帧即可，期间的入站帧一律不处理。
            if not hub.is_connected(public_id, client) or not isinstance(raw, dict):
                continue
            event = str(raw.get("event") or "").strip()
            bucket = buckets.get(event)
            if bucket is None or not bucket.take():
                continue
            if not await seat.ok():
                revoked = True
                await _drop_session(client, public_id, seat.close_code or CLOSE_FORBIDDEN)
                return
            await _dispatch_room_event(client, public_id, user.id, seat, event, raw)
    except WebSocketDisconnect:
        pass
    except FrameTooLarge:
        await close_quietly(client, CLOSE_TOO_LARGE)
    except InvalidFrame:
        await close_quietly(client, CLOSE_INVALID_DATA)
    except Exception:  # noqa: BLE001
        logger.debug("raid room ws ended", exc_info=True)
        await close_quietly(client, 1011)
    finally:
        remaining = await hub.leave(public_id, client)
        if not revoked and int(user.id) not in remaining:
            await seat.touch(force=True, db_force=True)
        hub.publish(public_id, _presence(public_id))
