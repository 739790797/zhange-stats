"""Raid room hub: in-memory screenshot positions for late-joining devices."""

import asyncio
import functools

import pytest

from app.services.tarkov import raid_room_hub as hub_mod
from app.services.tarkov import ws_limits
from app.services.tarkov.raid_room_hub import RaidRoomHub


class _FakeSocket:
    def __init__(self, *, stall: bool = False) -> None:
        self.sent: list[dict] = []
        self.closed: int | None = None
        self.stall = stall

    async def send_json(self, payload: dict) -> None:
        if self.stall:
            await asyncio.sleep(3600)
        if self.closed is not None:
            raise RuntimeError("closed")
        self.sent.append(payload)

    async def close(self, code: int = 1000) -> None:
        self.closed = code


async def _drain(hub: RaidRoomHub) -> None:
    for _ in range(20):
        await asyncio.sleep(0)
        pending = list(hub._tasks)
        if pending:
            await asyncio.gather(*pending)


def test_publish_sends_frames_in_seq_order() -> None:
    """乱序入队的帧必须按 seq 升序到达，否则前端会被旧快照盖掉。"""
    hub = RaidRoomHub()
    ws = _FakeSocket()

    async def run() -> None:
        await hub.join("room", ws, 7)  # type: ignore[arg-type]
        hub.publish("room", {"event": "snapshot", "seq": 2, "snapshot": {"public_id": "room"}})
        hub.publish("room", {"event": "snapshot", "seq": 1, "snapshot": {"public_id": "room"}})
        await _drain(hub)
        assert [row["seq"] for row in ws.sent] == [1, 2]

    asyncio.run(run())


def test_publish_drops_already_sent_seq() -> None:
    """比已发过的更旧的帧直接丢，重连补推时不回退状态。"""
    hub = RaidRoomHub()
    ws = _FakeSocket()

    async def run() -> None:
        await hub.join("room", ws, 7)  # type: ignore[arg-type]
        hub.publish("room", {"event": "snapshot", "seq": 5, "snapshot": {"public_id": "room"}})
        await _drain(hub)
        hub.publish("room", {"event": "snapshot", "seq": 3, "snapshot": {"public_id": "room"}})
        await _drain(hub)
        assert [row["seq"] for row in ws.sent] == [5]

    asyncio.run(run())


def test_hub_remembers_player_fix_for_snapshot() -> None:
    hub = RaidRoomHub()
    stored = hub.set_player_fix(
        "abc12345",
        12,
        {
            "x": 175.3,
            "y": 1.37,
            "z": 150.68,
            "yaw": -12.45,
            "map_id": "customs",
            "file_name": "shot.png",
        },
    )
    assert stored["user_id"] == 12
    assert stored["x"] == 175.3
    assert stored["map_id"] == "customs"
    assert isinstance(stored["at"], int) and stored["at"] > 0
    rows = hub.player_fixes("abc12345")
    assert len(rows) == 1
    assert rows[0]["user_id"] == 12
    assert rows[0]["file_name"] == "shot.png"

    hub.set_player_fix("abc12345", 3, {"x": 1, "y": 2, "z": 3, "map_id": "customs"})
    hub.drop_offline_player_fixes("abc12345", {12})
    left = hub.player_fixes("abc12345")
    assert [row["user_id"] for row in left] == [12]

    hub.drop_offline_player_fixes("abc12345", set())
    assert hub.player_fixes("abc12345") == []


def test_user_stays_online_while_either_client_is_connected() -> None:
    hub = RaidRoomHub()
    web = object()
    desktop = object()

    async def run() -> None:
        await hub.join("room", web, 7, "web")  # type: ignore[arg-type]
        await hub.join("room", desktop, 7, "desktop")  # type: ignore[arg-type]
        assert hub.online_user_ids("room") == {7}
        assert hub.online_clients("room") == [{"user_id": 7, "clients": ["desktop", "web"]}]
        left = await hub.leave("room", web)  # type: ignore[arg-type]
        assert left == {7}
        assert hub.online_clients("room") == [{"user_id": 7, "clients": ["desktop"]}]
        await hub.leave("room", desktop)  # type: ignore[arg-type]
        assert hub.online_user_ids("room") == set()
        assert hub.online_clients("room") == []
        page_a = object()
        page_b = object()
        await hub.join("room", page_a, 7, "web")  # type: ignore[arg-type]
        await hub.join("room", page_b, 7, "web")  # type: ignore[arg-type]
        assert hub.online_clients("room") == [{"user_id": 7, "clients": ["web", "web"]}]
        await hub.leave("room", page_a)  # type: ignore[arg-type]
        assert hub.online_clients("room") == [{"user_id": 7, "clients": ["web"]}]

    asyncio.run(run())


def test_evict_from_worker_thread_stops_broadcasts_then_closes() -> None:
    hub = RaidRoomHub()
    stay = _FakeSocket()
    gone_web = _FakeSocket()
    gone_desktop = _FakeSocket()

    async def run() -> None:
        await hub.join("room", stay, 7, "web")  # type: ignore[arg-type]
        await hub.join("room", gone_web, 8, "web")  # type: ignore[arg-type]
        await hub.join("room", gone_desktop, 8, "desktop")  # type: ignore[arg-type]
        hub.set_view_map("room", 8, "customs")
        hub.set_log_phase("room", 8, {"kind": "raid_started", "map_id": "customs"})
        hub.set_player_fix("room", 8, {"x": 1, "y": 2, "z": 3, "map_id": "customs"})

        evicted = await asyncio.to_thread(hub.evict, "room", 8)
        assert evicted == 2
        assert not hub.is_connected("room", gone_web)  # type: ignore[arg-type]
        assert hub.online_user_ids("room") == {7}
        assert hub.view_map_of("room", 8) == ""
        assert hub.log_phases("room") == []
        assert hub.player_fixes("room") == []

        await hub.broadcast("room", {"event": "claim_add"})
        await _drain(hub)
        assert [row["event"] for row in stay.sent] == ["claim_add"]
        for ws in (gone_web, gone_desktop):
            assert ws.sent == [{"event": "member_leave", "user_id": 8}]
            assert ws.closed == hub_mod.CLOSE_EVICTED

    asyncio.run(run())


def test_close_room_sends_final_event_and_forgets_room_state() -> None:
    hub = RaidRoomHub()
    a = _FakeSocket()
    b = _FakeSocket()

    async def run() -> None:
        await hub.join("room", a, 7)  # type: ignore[arg-type]
        await hub.join("room", b, 8)  # type: ignore[arg-type]
        hub.set_view_map("room", 7, "woods")
        hub.set_log_phase("room", 8, {"kind": "matching"})
        await hub.broadcast("room", {"event": "presence"})
        assert hub.close_room("room", payload={"event": "reset"}) == 2
        assert "room" not in hub.known_public_ids()
        assert hub.view_maps("room") == []
        assert hub.log_phases("room") == []
        assert "room" not in hub._seq
        await _drain(hub)
        for ws in (a, b):
            assert ws.sent[-1] == {"event": "reset"}
            assert ws.closed == hub_mod.CLOSE_ROOM_GONE

    asyncio.run(run())


def test_last_socket_leaving_keeps_seq_and_view_maps() -> None:
    """最后一条 socket 走了但房间还在：seq 与查看图必须留下。

    seq 清零会让重连的客户端把新快照当旧帧丢掉；查看图是座位属性，
    只走 HTTP 的成员没有 socket，丢了就变成「请先选择地图」。
    """
    hub = RaidRoomHub()
    ws = _FakeSocket()

    async def run() -> None:
        await hub.join("room", ws, 7)  # type: ignore[arg-type]
        hub.set_view_map("room", 7, "woods")
        hub.set_log_phase("room", 7, {"kind": "matching"})
        hub.set_player_fix("room", 7, {"x": 1, "y": 2, "z": 3, "map_id": "woods"})
        await hub.broadcast("room", {"event": "presence"})
        assert hub._seq["room"] == 1
        await hub.leave("room", ws)  # type: ignore[arg-type]
        assert "room" not in hub._rooms
        for bucket in (hub._log_phases, hub._player_fixes):
            assert "room" not in bucket
        assert hub._seq["room"] == 1
        assert hub.view_map_of("room", 7) == "woods"

    asyncio.run(run())


def test_seq_survives_reconnect_and_never_restarts_at_zero() -> None:
    """断线重连后新快照的 seq 必须比客户端手上的大，否则更新会被整份丢掉。"""
    hub = RaidRoomHub()
    first = _FakeSocket()
    second = _FakeSocket()

    async def run() -> None:
        await hub.join("room", first, 7)  # type: ignore[arg-type]
        hub.publish("room", {"event": "presence"})
        await _drain(hub)
        seen = first.sent[-1]["seq"]
        await hub.leave("room", first)  # type: ignore[arg-type]
        await hub.join("room", second, 7)  # type: ignore[arg-type]
        hub.publish("room", {"event": "presence"})
        await _drain(hub)
        assert second.sent[-1]["seq"] > seen

    asyncio.run(run())


def test_reserve_seq_skips_rooms_nobody_listens_to() -> None:
    """没人听的房间不占号：否则每次写都往 _seq 里留一条，删了房也留着。"""
    hub = RaidRoomHub()
    assert hub.reserve_seq("nobody") == 0
    assert "nobody" not in hub._seq

    ws = _FakeSocket()

    async def run() -> None:
        await hub.join("room", ws, 7)  # type: ignore[arg-type]
        assert hub.reserve_seq("room") > 0
        assert hub.current_seq("room") == 1

    asyncio.run(run())


def test_room_socket_caps_reject_extra_connections() -> None:
    """每条连接一套令牌桶：不限量就是 N 倍画笔速率。"""
    hub = RaidRoomHub()

    async def run() -> None:
        sockets = [_FakeSocket() for _ in range(hub_mod.MAX_SOCKETS_PER_USER)]
        for ws in sockets:
            await hub.join("room", ws, 7)  # type: ignore[arg-type]
        with pytest.raises(hub_mod.RoomSocketLimit) as caught:
            await hub.join("room", _FakeSocket(), 7)  # type: ignore[arg-type]
        assert caught.value.scope == "user"
        # 别人的连接照常；整房上限以内。
        await hub.join("room", _FakeSocket(), 8)  # type: ignore[arg-type]

    asyncio.run(run())


def test_room_socket_cap_rejects_extra_users() -> None:
    hub = RaidRoomHub()

    async def run() -> None:
        for uid in range(hub_mod.MAX_SOCKETS_PER_ROOM):
            await hub.join("room", _FakeSocket(), uid + 1)  # type: ignore[arg-type]
        with pytest.raises(hub_mod.RoomSocketLimit) as caught:
            await hub.join("room", _FakeSocket(), 99)  # type: ignore[arg-type]
        assert caught.value.scope == "room"

    asyncio.run(run())


def test_broadcast_drops_socket_that_cannot_keep_up(monkeypatch) -> None:
    monkeypatch.setattr(
        hub_mod,
        "send_json_timeout",
        functools.partial(ws_limits.send_json_timeout, timeout=0.05),
    )
    hub = RaidRoomHub()
    fast = _FakeSocket()
    slow = _FakeSocket(stall=True)

    async def run() -> None:
        await hub.join("room", fast, 7)  # type: ignore[arg-type]
        await hub.join("room", slow, 8)  # type: ignore[arg-type]
        await asyncio.wait_for(hub.broadcast("room", {"event": "presence"}), timeout=2)
        assert [row["event"] for row in fast.sent] == ["presence"]
        assert hub.online_user_ids("room") == {7}
        assert slow.closed == hub_mod.CLOSE_SLOW_CONSUMER

    asyncio.run(run())


def test_broadcast_to_room_without_sockets_keeps_no_state() -> None:
    hub = RaidRoomHub()

    async def run() -> None:
        await hub.broadcast("nobody", {"event": "presence"})
        hub.publish("nobody", {"event": "presence"})
        await _drain(hub)

    asyncio.run(run())
    assert "nobody" not in hub._seq
    assert hub.known_public_ids() == set()


def test_publish_from_worker_thread_keeps_order() -> None:
    hub = RaidRoomHub()
    ws = _FakeSocket()

    async def run() -> None:
        await hub.join("room", ws, 7)  # type: ignore[arg-type]

        def burst() -> None:
            for n in range(5):
                hub.publish("room", {"event": "mark_add", "n": n})

        await asyncio.to_thread(burst)
        await _drain(hub)
        assert [row["n"] for row in ws.sent] == [0, 1, 2, 3, 4]
        assert [row["seq"] for row in ws.sent] == [1, 2, 3, 4, 5]

    asyncio.run(run())


def test_hub_normalizes_mixed_case_public_id() -> None:
    """CR-022: Hub 所有公开方法对大小写不同的 public_id 必须命中同一房间桶。"""
    hub = RaidRoomHub()
    ws = _FakeSocket()

    async def run() -> None:
        await hub.join("AB12CD34", ws, 7)  # type: ignore[arg-type]
        assert hub.online_user_ids("ab12cd34") == {7}
        hub.set_view_map("Ab12Cd34", 7, "customs")
        assert hub.view_map_of("ab12cd34", 7) == "customs"
        hub.publish("ab12cd34", {"event": "presence"})
        await _drain(hub)
        assert [row["event"] for row in ws.sent] == ["presence"]
        assert hub.evict("  ab12cd34 ", 7) == 1
        assert hub.online_user_ids("AB12CD34") == set()

    asyncio.run(run())


def test_rf108_hub_exposes_server_epoch_and_stamps_publish() -> None:
    """RF-108: 不同 hub 实例拥有不同 server_epoch，并在 publish 帧上携带。"""
    h1 = RaidRoomHub()
    h2 = RaidRoomHub()
    assert isinstance(h1.server_epoch, str) and h1.server_epoch
    assert h1.server_epoch != h2.server_epoch
    ws = _FakeSocket()

    async def run() -> None:
        await h1.join("room", ws, 7)  # type: ignore[arg-type]
        h1.publish("room", {"event": "presence"})
        await _drain(h1)
        assert ws.sent[-1]["server_epoch"] == h1.server_epoch

    asyncio.run(run())


def test_rf110_last_connection_leave_drops_member_log_phase_preserving_view_map() -> None:
    """RF-110: 成员最后一条连接断开且他人仍在线时，清除该成员瞬态相位与定位，保留查看图。"""
    hub = RaidRoomHub()
    web = _FakeSocket()
    desktop = _FakeSocket()
    other = _FakeSocket()

    async def run() -> None:
        await hub.join("room", web, 7, "web")  # type: ignore[arg-type]
        await hub.join("room", desktop, 7, "desktop")  # type: ignore[arg-type]
        await hub.join("room", other, 8, "web")  # type: ignore[arg-type]
        hub.set_view_map("room", 7, "customs")
        hub.set_log_phase("room", 7, {"kind": "raid_started", "map_id": "customs", "raid_id": "R1"})
        hub.set_player_fix("room", 7, {"x": 1, "y": 2, "z": 3, "map_id": "customs"})
        hub.set_log_phase("room", 8, {"kind": "matching", "map_id": "woods", "raid_id": "R2"})

        # 断开第一条连接：还有 desktop 在线，不得清相位
        await hub.leave("room", web)  # type: ignore[arg-type]
        assert hub.log_phase_of("room", 7) is not None
        assert hub.view_map_of("room", 7) == "customs"

        # 断开最后一条连接（8 仍在线）：清 7 的相位与定位，保留查看图与 8 的相位
        await hub.leave("room", desktop)  # type: ignore[arg-type]
        assert hub.log_phase_of("room", 7) is None
        assert hub.player_fixes("room") == []
        assert hub.view_map_of("room", 7) == "customs"
        assert hub.log_phase_of("room", 8) is not None

    asyncio.run(run())


def test_rf110_slow_consumer_drop_clears_member_log_phase(monkeypatch) -> None:
    """RF-110: 慢消费者被剔除且为该账号最后一条连接时同样清理瞬态相位。"""
    monkeypatch.setattr(
        hub_mod,
        "send_json_timeout",
        functools.partial(ws_limits.send_json_timeout, timeout=0.05),
    )
    hub = RaidRoomHub()
    fast = _FakeSocket()
    slow = _FakeSocket(stall=True)

    async def run() -> None:
        await hub.join("room", fast, 7)  # type: ignore[arg-type]
        await hub.join("room", slow, 8)  # type: ignore[arg-type]
        hub.set_log_phase("room", 8, {"kind": "raid_started", "map_id": "customs"})
        hub.set_view_map("room", 8, "customs")
        await asyncio.wait_for(hub.broadcast("room", {"event": "presence"}), timeout=2)
        assert hub.log_phase_of("room", 8) is None
        assert hub.view_map_of("room", 8) == "customs"

    asyncio.run(run())
