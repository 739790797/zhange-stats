"""Goon tracker WebSocket: origin check, off-loop auth, frame cap, stalled-client drop."""

from __future__ import annotations

import asyncio
import functools

import pytest
from fastapi import FastAPI, WebSocketDisconnect
from fastapi.testclient import TestClient

from app.api.guides import tarkov_goons as goons_api
from app.services.tarkov import goon_tracker_hub as goon_hub_mod
from app.services.tarkov import goon_tracker_ws as goon_ws_svc
from app.services.tarkov import ws_limits
from app.services.tarkov.goon_tracker_hub import GoonTrackerHub


class _FakeSocket:
    def __init__(self, *, stall: bool = False) -> None:
        self.sent: list[dict] = []
        self.closed: int | None = None
        self.stall = stall

    async def send_json(self, payload: dict) -> None:
        if self.stall:
            await asyncio.sleep(3600)
        self.sent.append(payload)

    async def close(self, code: int = 1000) -> None:
        self.closed = code


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(goons_api.router)
    return TestClient(app)


def test_goons_ws_rejects_cross_site_origin(monkeypatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(goon_ws_svc, "_load_user", lambda token: calls.append(token))
    with _client().websocket_connect("/goons/ws", headers={"origin": "https://evil.example"}) as ws:
        with pytest.raises(WebSocketDisconnect) as caught:
            ws.receive_json()
    assert caught.value.code == 4403
    assert calls == []


def test_goons_ws_loads_user_off_the_event_loop(monkeypatch) -> None:
    on_loop: list[bool] = []

    def load_user(token: str) -> None:
        try:
            asyncio.get_running_loop()
            on_loop.append(True)
        except RuntimeError:
            on_loop.append(False)
        raise PermissionError("unauth")

    monkeypatch.setattr(goon_ws_svc, "_load_user", load_user)
    with _client().websocket_connect("/goons/ws") as ws:
        ws.send_json({"event": "auth", "token": "t"})
        with pytest.raises(WebSocketDisconnect) as caught:
            ws.receive_json()
    assert caught.value.code == goon_ws_svc.CLOSE_UNAUTHORIZED
    assert on_loop == [False]


def test_goons_ws_closes_when_snapshot_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(goon_ws_svc, "_load_user", lambda _token: None)

    def boom() -> dict:
        raise RuntimeError("db down")

    monkeypatch.setattr(goon_ws_svc.goon_svc, "snapshot_payload", boom)
    with _client().websocket_connect("/goons/ws") as ws:
        ws.send_json({"event": "auth", "token": "t"})
        with pytest.raises(WebSocketDisconnect) as caught:
            ws.receive_json()
    assert caught.value.code == goon_ws_svc.CLOSE_INTERNAL


def test_goons_ws_closes_oversized_frame() -> None:
    with _client().websocket_connect("/goons/ws") as ws:
        ws.send_text("x" * (goon_ws_svc.MAX_FRAME_CHARS + 1))
        with pytest.raises(WebSocketDisconnect) as caught:
            ws.receive_json()
    assert caught.value.code == ws_limits.CLOSE_TOO_LARGE


def test_goon_hub_drops_stalled_client_without_blocking_others(monkeypatch) -> None:
    monkeypatch.setattr(
        goon_hub_mod,
        "send_json_timeout",
        functools.partial(ws_limits.send_json_timeout, timeout=0.05),
    )
    hub = GoonTrackerHub()
    fast = _FakeSocket()
    slow = _FakeSocket(stall=True)

    async def run() -> None:
        await hub.join(fast)  # type: ignore[arg-type]
        await hub.join(slow)  # type: ignore[arg-type]
        await asyncio.to_thread(hub.publish, {"event": "goons"})
        for _ in range(20):
            await asyncio.sleep(0)
            pending = list(hub._tasks)
            if pending:
                await asyncio.wait_for(asyncio.gather(*pending), timeout=2)
        assert fast.sent == [{"event": "goons"}]
        assert slow.closed == goon_hub_mod.CLOSE_SLOW_CONSUMER
        assert hub._clients == {fast}

    asyncio.run(run())


def test_goons_ws_closes_on_idle_recheck_when_feature_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    state = {"enabled": True}

    def fake_load(_token: str) -> None:
        if not state["enabled"]:
            raise PermissionError("feature")
        return None

    monkeypatch.setattr(goon_ws_svc, "AUTH_RECHECK_SEC", 0.05)
    monkeypatch.setattr(goon_ws_svc, "_load_user", fake_load)
    monkeypatch.setattr(goon_ws_svc.goon_svc, "snapshot_payload", lambda: {"event": "goons", "maps": []})
    with _client().websocket_connect("/goons/ws") as ws:
        ws.send_json({"event": "auth", "token": "t"})
        assert ws.receive_json()["event"] == "goons"
        state["enabled"] = False
        with pytest.raises(WebSocketDisconnect) as caught:
            ws.receive_json()
    assert caught.value.code == goon_ws_svc.CLOSE_FORBIDDEN


def test_goons_ws_noop_frames_cannot_bypass_periodic_auth_recheck(monkeypatch: pytest.MonkeyPatch) -> None:
    """持续发送 {} 帧不能推迟三狗推送 WS 的周期性鉴权重验。"""
    import time

    state = {"authed": True}

    def fake_load(_token: str) -> None:
        if not state["authed"]:
            raise PermissionError("unauth")
        return None

    monkeypatch.setattr(goon_ws_svc, "AUTH_RECHECK_SEC", 0.05)
    monkeypatch.setattr(goon_ws_svc, "_load_user", fake_load)
    monkeypatch.setattr(goon_ws_svc.goon_svc, "snapshot_payload", lambda: {"event": "goons", "maps": []})
    with _client().websocket_connect("/goons/ws") as ws:
        ws.send_json({"event": "auth", "token": "t"})
        assert ws.receive_json()["event"] == "goons"
        state["authed"] = False
        for _ in range(5):
            ws.send_json({})
            time.sleep(0.02)
        with pytest.raises(WebSocketDisconnect) as caught:
            ws.receive_json()
    assert caught.value.code == goon_ws_svc.CLOSE_UNAUTHORIZED


def test_rf125_goons_ws_closes_when_pong_send_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    """发送 pong 失败时服务端必须按慢消费者关闭连接并从 hub 移除。"""

    class _PongFailSocket:
        def __init__(self) -> None:
            self._frames = [
                {"type": "websocket.receive", "text": '{"event": "auth", "token": "t"}'},
                {"type": "websocket.receive", "text": '{"event": "ping"}'},
            ]
            self.cookies: dict[str, str] = {}
            self.sent: list[dict] = []
            self.closed: int | None = None

        async def receive(self) -> dict:
            if self._frames:
                return self._frames.pop(0)
            return {"type": "websocket.disconnect", "code": 1000}

        async def send_json(self, payload: dict) -> None:
            if payload.get("event") == "pong":
                raise RuntimeError("broken pipe")
            self.sent.append(payload)

        async def close(self, code: int = 1000) -> None:
            self.closed = code

    monkeypatch.setattr(goon_ws_svc, "_load_user", lambda _token: None)
    monkeypatch.setattr(goon_ws_svc.goon_svc, "snapshot_payload", lambda: {"event": "goons"})
    sock = _PongFailSocket()

    asyncio.run(goon_ws_svc.run_goon_session(sock))  # type: ignore[arg-type]
    assert sock.closed == goon_hub_mod.CLOSE_SLOW_CONSUMER
    assert sock not in goon_ws_svc.hub._clients


def test_rf126_rest_and_ws_omit_external_username(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.services.tarkov import goon_tracker as goons

    secret_user = "fictional_ws_reporter_77"
    goons.reset_cache_for_tests()
    monkeypatch.setattr(goons.hub, "publish", lambda _payload: None)
    monkeypatch.setattr(
        goons,
        "_fetch_bundle",
        lambda: goons.parse_stammtisch_bundle(
            {
                "pvp": [
                    {
                        "map": {"name": "Woods", "normalizedName": "woods"},
                        "timestamp": "2026-09-01T08:00:00.000Z",
                        "source": "killcounter",
                        "username": secret_user,
                    }
                ],
                "pve": [],
            }
        ),
    )
    goons.refresh_all()

    monkeypatch.setattr(goon_ws_svc, "_load_user", lambda _token: None)
    app = FastAPI()
    app.include_router(goons_api.router)
    app.dependency_overrides[goons_api._FEATURE.dependency] = lambda: None
    client = TestClient(app)

    rest_resp = client.get("/goons")
    assert rest_resp.status_code == 200
    assert secret_user not in rest_resp.text
    assert "_dedupe_key" not in rest_resp.text
    assert rest_resp.json()["report_id"].startswith("goon-")

    with client.websocket_connect("/goons/ws") as ws:
        ws.send_json({"event": "auth", "token": "t"})
        msg = ws.receive_json()
    assert msg["event"] == "goons"
    assert secret_user not in str(msg)
    assert "_dedupe_key" not in str(msg)
    assert msg["pvp"]["report_id"].startswith("goon-")


def test_rf152_require_feature_sets_disabled_header(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core import platform_deps

    monkeypatch.setattr(platform_deps, "is_feature_enabled", lambda _db, _fid: False)
    app = FastAPI()
    app.include_router(goons_api.router)
    app.dependency_overrides[platform_deps.get_db] = lambda: None
    client = TestClient(app)

    resp = client.get("/goons")
    assert resp.status_code == 403
    assert resp.json()["detail"] == "该功能未启用"
    assert resp.headers.get("x-feature-disabled") == "guides.tarkov"
