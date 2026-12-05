"""Phase 2 Step 2 回归与加固测试（CR-043 ~ CR-047、后端 CR-049）。"""

from __future__ import annotations

import asyncio
import hashlib
import inspect
import threading
import time
from datetime import date, datetime
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.guides import tarkov_raid_rooms as raid_rooms_api
from app.core.database import Base, get_db
from app.core.url_safety import safe_http_url
from app.models.articles import Article, ArticleComment
from app.models.guide_raw import GuideRaw
from app.models.member import Member
from app.models.skland import SklandBind, SklandCheckinLog
from app.models.tarkov import TarkovRaidRoom, TarkovRaidRoomMember
from app.models.user import User
from app.services.articles import sanitize as art_sanitize
from app.services.articles import service as art_service
from app.services.articles import texteller
from app.services.checkin.common import (
    STATUS_ERROR,
    STATUS_OK,
    STATUS_PENDING,
    STATUS_UNKNOWN,
    CheckinResult,
    is_mariadb_transient_write_error,
    upsert_day_checkin_logs,
)
from app.services.checkin.orchestrator import _member_locks, member_lock
from app.services.guide_raw.pipeline import GuideRawPipeline, RawSpec, upsert_raw
from app.services.mihoyo.calendar import select_today_awards
from app.services.skland import arknights_assets
from app.services.tarkov import ammo as tarkov_ammo
from app.services.tarkov import catalog as tarkov_catalog
from app.services.tarkov import goon_tracker, places as tarkov_places
from app.services.tarkov import raid_rooms as raid_rooms_svc
from app.services.tarkov.raid_room_hub import hub as raid_room_hub
from app.services.tarkov import search as tarkov_search
from app.services.tarkov import tasks as tarkov_tasks
from app.services.tarkov import workbench_image, workbench_image_pw
from app.services.tarkov.goon_tracker_hub import GoonTrackerHub
from app.services.tarkov.http import (
    TARKOV_DUMP_MAX_BYTES,
    download_bytes,
    download_bytes_with_meta,
    download_response,
)
from app.services.tarkov.ws_limits import InvalidFrame, receive_json_bounded
from app.services.upstream_repos import _RWLock


def _make_session_factory() -> sessionmaker[Session]:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False)


# ---------------------------------------------------------------------------
# CR-043: 签到奖励索引、已签行保护、MariaDB 1020 检测与成员互斥锁
# ---------------------------------------------------------------------------


def test_mihoyo_select_today_awards_uses_total_sign_day_not_calendar_day() -> None:
    awards = [{"name": f"奖励{i}", "cnt": i} for i in range(1, 32)]
    # 公历 15 号（today_index=14），但本月累计刚签 3 天：应领第 3 档（索引 2），而非第 15 档
    signed_res = select_today_awards(awards, signed=True, total_sign_day=3, today_index=14)
    assert len(signed_res) == 1
    assert signed_res[0]["name"] == "奖励3"

    # 未签且累计已签 3 天：今日待领第 4 档（索引 3）
    pending_res = select_today_awards(awards, signed=False, total_sign_day=3, today_index=14)
    assert len(pending_res) == 1
    assert pending_res[0]["name"] == "奖励4"

    # 上游异常 signed=True 且 total_sign_day=0 时才回退 today_index
    fallback_res = select_today_awards(awards, signed=True, total_sign_day=0, today_index=4)
    assert len(fallback_res) == 1
    assert fallback_res[0]["name"] == "奖励5"


def test_is_mariadb_transient_write_error_matches_1020_1205_1213() -> None:
    for errno in (1020, 1205, 1213):
        exc = OperationalError("stmt", {}, Exception(errno, "transient"))
        assert is_mariadb_transient_write_error(exc) is True

    non_transient = OperationalError("stmt", {}, Exception(1062, "dup"))
    assert is_mariadb_transient_write_error(non_transient) is False
    assert is_mariadb_transient_write_error(ValueError("not op")) is False


def test_upsert_day_checkin_logs_protects_signed_rows_against_error_and_unknown() -> None:
    SessionLocal = _make_session_factory()
    db = SessionLocal()
    try:
        member = Member(nickname="m1")
        db.add(member)
        db.flush()
        bind = SklandBind(member_id=member.id, token_enc="tok")
        db.add(bind)
        db.commit()

        today = date(2026, 12, 4)
        now = datetime(2026, 12, 4, 10, 0, 0)
        signed = CheckinResult(
            game_code="ys",
            game_name="原神",
            role_uid="10001",
            role_name="旅行者",
            channel_name="官服",
            status=STATUS_OK,
            message="已签到",
            awards_text="原石×20",
        )
        upsert_day_checkin_logs(
            db,
            SklandCheckinLog,
            member_id=member.id,
            bind_id=bind.id,
            checkin_date=today,
            results=[signed],
            now=now,
            source="action",
        )
        db.commit()

        for bad_status in (STATUS_ERROR, STATUS_UNKNOWN, STATUS_PENDING):
            degraded = CheckinResult(
                game_code="ys",
                game_name="原神",
                role_uid="10001",
                role_name="旅行者",
                channel_name="官服",
                status=bad_status,
                message="临时错误",
            )
            upsert_day_checkin_logs(
                db,
                SklandCheckinLog,
                member_id=member.id,
                bind_id=bind.id,
                checkin_date=today,
                results=[degraded],
                now=now,
                source="status",
            )
            db.commit()
            row = db.query(SklandCheckinLog).one()
            assert row.status == STATUS_OK
            assert row.awards_text == "原石×20"
    finally:
        db.close()


def test_member_lock_serializes_concurrent_calls_and_cleans_up() -> None:
    key = ("test-platform", 999991)
    events: list[str] = []
    entered = threading.Event()
    release = threading.Event()

    def worker_a() -> None:
        with member_lock(*key):
            events.append("a-enter")
            entered.set()
            release.wait(timeout=2.0)
            events.append("a-exit")

    def worker_b() -> None:
        entered.wait(timeout=2.0)
        with member_lock(*key):
            events.append("b-enter")
            events.append("b-exit")

    ta = threading.Thread(target=worker_a)
    tb = threading.Thread(target=worker_b)
    ta.start()
    tb.start()
    entered.wait(timeout=2.0)
    time.sleep(0.05)
    assert events == ["a-enter"]
    release.set()
    ta.join(timeout=2.0)
    tb.join(timeout=2.0)
    assert events == ["a-enter", "a-exit", "b-enter", "b-exit"]
    assert key not in _member_locks


# ---------------------------------------------------------------------------
# CR-044: 读写锁、方舟 PNG 体积上限与 ETag/304
# ---------------------------------------------------------------------------


def test_rwlock_allows_concurrent_readers_and_blocks_writer() -> None:
    rw = _RWLock()
    both_reading = threading.Barrier(2, timeout=2.0)
    writer_entered = threading.Event()
    release_readers = threading.Event()
    order: list[str] = []

    def reader(tag: str) -> None:
        with rw.read_lock():
            both_reading.wait()
            order.append(f"r-{tag}")
            release_readers.wait(timeout=2.0)

    def writer() -> None:
        with rw.write_lock():
            writer_entered.set()
            order.append("w")

    r1 = threading.Thread(target=reader, args=("1",))
    r2 = threading.Thread(target=reader, args=("2",))
    r1.start()
    r2.start()
    # 等待两个读者都进入临界区（证明读锁非独占）
    time.sleep(0.08)
    w = threading.Thread(target=writer)
    w.start()
    time.sleep(0.06)
    assert not writer_entered.is_set()
    release_readers.set()
    r1.join(timeout=2.0)
    r2.join(timeout=2.0)
    w.join(timeout=2.0)
    assert writer_entered.is_set()
    assert order[-1] == "w"


def test_arknights_read_asset_with_meta_enforces_limit_and_etag(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    asset_dir = tmp_path / "avatar"
    asset_dir.mkdir(parents=True)
    png_file = asset_dir / "char_002_amiya.png"
    png_file.write_bytes(b"\x89PNG\r\n\x1a\n" + b"a" * 32)

    from contextlib import contextmanager

    @contextmanager
    def _fake_asset_path(_kind: str, _name: str):
        yield png_file

    monkeypatch.setattr(arknights_assets, "_asset_path", _fake_asset_path)

    content, size, etag, not_modified = arknights_assets.read_asset_with_meta("avatar", "char_002_amiya.png")
    assert size == len(content) == 40
    assert etag.startswith('W/"')
    assert not_modified is False

    content304, size304, etag304, not_modified304 = arknights_assets.read_asset_with_meta(
        "avatar", "char_002_amiya.png", if_none_match=etag
    )
    assert content304 == b""
    assert size304 == 40
    assert etag304 == etag
    assert not_modified304 is True

    monkeypatch.setattr(arknights_assets, "MAX_ASSET_BYTES", 16)
    with pytest.raises(arknights_assets.RepoError, match="超过大小限制"):
        arknights_assets.read_asset_with_meta("avatar", "char_002_amiya.png")


# ---------------------------------------------------------------------------
# CR-045: 塔科夫房间错误映射/清理/Goon 连接帽/单飞/WS 畸形帧/Playwright SSRF 与脱敏
# ---------------------------------------------------------------------------


def test_raid_rooms_create_invalid_visibility_returns_400_not_500() -> None:
    SessionLocal = _make_session_factory()
    db = SessionLocal()
    try:
        user = User(
            username="u1",
            display_name="U1",
            email="u1@example.com",
            password_hash="x",
            role="user",
            email_verified=True,
        )
        db.add(user)
        db.commit()
    finally:
        db.close()

    app = FastAPI()
    app.include_router(raid_rooms_api.router, prefix="/api/guides/tarkov")

    def _override_db():
        s = SessionLocal()
        try:
            yield s
        finally:
            s.close()

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[raid_rooms_api.get_current_user] = lambda: SimpleNamespace(
        id=1, username="u1", display_name="U1", role="user"
    )
    app.dependency_overrides[raid_rooms_api._FEATURE.dependency] = lambda: None

    client = TestClient(app, raise_server_exceptions=False)
    # listed=True 同时设密码会被 clean_create_visibility 拒绝，必须返 400 而非未捕获 500
    resp = client.post(
        "/api/guides/tarkov/raid-rooms",
        json={"listed": True, "password": "secret"},
    )
    assert resp.status_code == 400


def test_raid_rooms_action_maps_mariadb_1020_to_409(monkeypatch: pytest.MonkeyPatch) -> None:
    SessionLocal = _make_session_factory()
    app = FastAPI()
    app.include_router(raid_rooms_api.router, prefix="/api/guides/tarkov")

    def _override_db():
        s = SessionLocal()
        try:
            yield s
        finally:
            s.close()

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[raid_rooms_api.get_current_user] = lambda: SimpleNamespace(
        id=1, username="u1", role="member"
    )
    app.dependency_overrides[raid_rooms_api._FEATURE.dependency] = lambda: None

    def _raise_1020(*_args, **_kwargs):
        raise OperationalError("UPDATE ...", {}, Exception(1020, "Record has changed since last read"))

    monkeypatch.setattr(raid_rooms_svc, "run_in_room_tx", _raise_1020)

    client = TestClient(app, raise_server_exceptions=False)
    resp = client.put("/api/guides/tarkov/raid-rooms/ABCDEF/key-brings/item1")
    assert resp.status_code == 409


def test_prune_idle_rooms_publishes_member_leave_and_survives_deleted_room(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    SessionLocal = _make_session_factory()
    db = SessionLocal()
    try:
        u1 = User(
            username="host1",
            display_name="Host1",
            email="h1@example.com",
            password_hash="x",
            role="user",
            email_verified=True,
        )
        u2 = User(
            username="guest1",
            display_name="Guest1",
            email="g1@example.com",
            password_hash="x",
            role="user",
            email_verified=True,
        )
        db.add_all([u1, u2])
        db.commit()

        now = datetime(2026, 12, 4, 12, 0, 0)
        stale = datetime(2026, 12, 4, 10, 0, 0)
        room = TarkovRaidRoom(
            public_id="ROOM01",
            host_user_id=u1.id,
            host_display_name="Host1",
            listed=False,
            map_slug="customs",
            game_mode="pvp",
            created_at=stale,
        )
        db.add(room)
        db.flush()
        db.add_all(
            [
                TarkovRaidRoomMember(
                    room_id=room.id,
                    user_id=u1.id,
                    display_name="Host1",
                    joined_at=stale,
                    last_seen_at=now,
                ),
                TarkovRaidRoomMember(
                    room_id=room.id,
                    user_id=u2.id,
                    display_name="Guest1",
                    joined_at=stale,
                    last_seen_at=stale,
                ),
            ]
        )
        db.commit()

        published: list[tuple[str, dict]] = []
        monkeypatch.setattr(
            raid_room_hub,
            "publish",
            lambda pid, event: published.append((pid, event)),
        )
        monkeypatch.setattr(raid_room_hub, "online_user_ids", lambda _pid: {u1.id})

        # 不应抛异常，且应清理掉过期的 u2 并广播 member_leave
        raid_rooms_svc.prune_idle_rooms(db, now=now)
        remaining = db.query(TarkovRaidRoomMember).filter(TarkovRaidRoomMember.room_id == room.id).all()
        assert [m.user_id for m in remaining] == [u1.id]
        assert any(ev.get("event") == "member_leave" and ev.get("user_id") == u2.id for _pid, ev in published)
    finally:
        db.close()


def test_goon_tracker_hub_enforces_max_clients() -> None:
    async def _run() -> None:
        test_hub = GoonTrackerHub(max_clients=2)
        ws1, ws2, ws3 = object(), object(), object()
        assert await test_hub.join(ws1) is True  # type: ignore[arg-type]
        assert await test_hub.join(ws2) is True  # type: ignore[arg-type]
        assert await test_hub.join(ws3) is False  # type: ignore[arg-type]
        await test_hub.leave(ws1)  # type: ignore[arg-type]
        assert await test_hub.join(ws3) is True  # type: ignore[arg-type]

    asyncio.run(_run())


def test_goon_tracker_singleflight_and_invalid_utf8(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = 0
    started = threading.Event()
    release = threading.Event()

    def _slow_fetch():
        nonlocal calls
        calls += 1
        started.set()
        release.wait(timeout=2.0)
        return {
            "pvp": [{"map": "Customs", "timestamp": "2026-12-04T10:00:00Z"}],
            "pve": [{"map": "Woods", "timestamp": "2026-12-04T10:00:00Z"}],
        }

    goon_tracker.reset_cache_for_tests()
    monkeypatch.setattr(goon_tracker, "_fetch_bundle", _slow_fetch)

    results: list[dict] = []
    t1 = threading.Thread(target=lambda: results.append(goon_tracker.get_status("pvp")))
    t2 = threading.Thread(target=lambda: results.append(goon_tracker.get_status("pvp")))
    t1.start()
    started.wait(timeout=2.0)
    t2.start()
    time.sleep(0.05)
    release.set()
    t1.join(timeout=2.0)
    t2.join(timeout=2.0)
    assert calls == 1
    assert len(results) == 2

    # 非法 UTF-8 响应应转换为 GoonTrackerError，而非未捕获 UnicodeDecodeError
    monkeypatch.undo()
    monkeypatch.setattr(goon_tracker, "download_bytes", lambda *_a, **_kw: b"\xff\xfe\xfd")
    with pytest.raises(goon_tracker.GoonTrackerError):
        goon_tracker._fetch_bundle()
    goon_tracker.reset_cache_for_tests()


def test_ws_receive_json_bounded_raises_invalid_frame_on_bad_utf8_or_json() -> None:
    class _FakeWS:
        def __init__(self, msg: dict):
            self._msg = msg

        async def receive(self):
            return self._msg

    with pytest.raises(InvalidFrame):
        asyncio.run(receive_json_bounded(_FakeWS({"type": "websocket.receive", "bytes": b"\xff\xfe"}), max_chars=128))  # type: ignore[arg-type]

    with pytest.raises(InvalidFrame):
        asyncio.run(receive_json_bounded(_FakeWS({"type": "websocket.receive", "text": "{not json"}), max_chars=128))  # type: ignore[arg-type]


def test_workbench_sanitize_status_message_and_ssrf_guard() -> None:
    raw = r"BrowserType.launch: Executable doesn't exist at C:\Users\Admin\AppData\Local\ms-playwright\chromium-123\chrome.exe (see /home/ops/.cache/ms-playwright)"
    cleaned = workbench_image.sanitize_status_message(raw)
    assert cleaned is not None
    assert "AppData" not in cleaned
    assert "/home/ops" not in cleaned
    assert "C:\\Users" not in cleaned

    # SSRF guard
    for blocked in (
        "file:///etc/passwd",
        "http://127.0.0.1/",
        "http://[::1]/",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.1/admin",
        "http://localhost/secret",
        "https://image-gen.tarkov-changes.com:8443/build",
        "javascript:alert(1)",
    ):
        assert workbench_image_pw.is_safe_browser_url(blocked, resolve_dns=False) is False

    assert (
        workbench_image_pw.is_safe_browser_url("https://image-gen.tarkov-changes.com/build", resolve_dns=False) is True
    )
    assert workbench_image_pw.is_safe_browser_url("data:image/png;base64,AAAA", resolve_dns=False) is True


# ---------------------------------------------------------------------------
# CR-046 & CR-049: Tarkov 缓存、不回源、NaN 拒绝、pipeline 竞争/指纹、默认体积帽、ammo 去重、外链白名单
# ---------------------------------------------------------------------------


def test_safe_http_url_allows_only_http_https() -> None:
    assert safe_http_url("https://escapefromtarkov.fandom.com/wiki/Customs") == (
        "https://escapefromtarkov.fandom.com/wiki/Customs"
    )
    assert safe_http_url("http://example.com/path") == "http://example.com/path"
    for bad in (
        None,
        "",
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox(1)",
        "//evil.com/x",
        "https://example.com/\r\nInjected: 1",
        "https://[broken",
        "https://example.com:999999/badport",
    ):
        assert safe_http_url(bad) == ""


def test_tarkov_http_defaults_max_bytes() -> None:
    for fn in (download_response, download_bytes, download_bytes_with_meta):
        sig = inspect.signature(fn)
        assert sig.parameters["max_bytes"].default == TARKOV_DUMP_MAX_BYTES


def test_tarkov_places_rejects_nan_inf_and_bool() -> None:
    for bad in (float("nan"), float("inf"), float("-inf"), "NaN", "Infinity", True, False):
        with pytest.raises(tarkov_places.TarkovMapPlacesError):
            tarkov_places._as_float(bad, "x")
    assert tarkov_places._as_float(12.5, "x") == 12.5


def test_tarkov_ammo_deduplicates_item_id() -> None:
    graphql_payload = {
        "data": {
            "ammo": [
                {
                    "item": {"id": "ammo-1", "name": "M855A1"},
                    "caliber": "Caliber556x45NATO",
                    "damage": 45,
                    "penetrationPower": 44,
                },
                {
                    "item": {"id": "ammo-1", "name": "M855A1 dup"},
                    "caliber": "Caliber556x45NATO",
                    "damage": 45,
                    "penetrationPower": 44,
                },
            ]
        }
    }
    parsed_gql = tarkov_ammo.parse_graphql_ammo(graphql_payload)
    assert len(parsed_gql) == 1

    json_payload = {
        "items": [
            {
                "id": "ammo-2",
                "name": "BP",
                "properties": {
                    "propertiesType": "ItemPropertiesAmmo",
                    "caliber": "Caliber762x39",
                    "damage": 58,
                    "penetrationPower": 47,
                },
            },
            {
                "id": "ammo-2",
                "name": "BP dup",
                "properties": {
                    "propertiesType": "ItemPropertiesAmmo",
                    "caliber": "Caliber762x39",
                    "damage": 58,
                    "penetrationPower": 47,
                },
            },
        ]
    }
    parsed_json = tarkov_ammo.parse_json_api_ammo(json_payload)
    assert len(parsed_json) == 1


def test_guide_raw_pipeline_revision_distinguishes_subsecond_changes_and_survives_race(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    SessionLocal = _make_session_factory()
    db = SessionLocal()
    try:
        fixed_now = datetime(2026, 12, 4, 12, 0, 0)
        monkeypatch.setattr("app.services.guide_raw.pipeline.now_naive", lambda: fixed_now)
        spec = RawSpec(resource="demo", source="local", fetch=lambda: "v1", accept=lambda _s: None)
        pipe = GuideRawPipeline("demo_game", (spec,))

        upsert_raw(db, "demo_game", "demo", "local", "body-v1")
        rev1 = pipe.revision(db)
        upsert_raw(db, "demo_game", "demo", "local", "body-v2")
        rev2 = pipe.revision(db)
        assert rev1 != rev2

        # 模拟并发插入抛出 IntegrityError 时通过 savepoint 回滚并转为更新
        real_load_row = __import__("app.services.guide_raw.pipeline", fromlist=["load_row"]).load_row
        calls = {"n": 0}

        def _racy_load_row(session, game, resource, *, with_body=False):
            calls["n"] += 1
            if calls["n"] == 1:
                return None  # 假装首次未查到，触发插入冲突
            return real_load_row(session, game, resource, with_body=with_body)

        monkeypatch.setattr("app.services.guide_raw.pipeline.load_row", _racy_load_row)
        res = upsert_raw(db, "demo_game", "demo", "local", "body-v3")
        assert res["changed"] is True
        row = db.query(GuideRaw).filter(GuideRaw.game == "demo_game", GuideRaw.resource == "demo").one()
        assert row.content_fingerprint == hashlib.sha256(b"body-v3").hexdigest()
    finally:
        db.close()


def test_tarkov_search_and_peek_catalog_never_trigger_sync(monkeypatch: pytest.MonkeyPatch) -> None:
    SessionLocal = _make_session_factory()
    db = SessionLocal()
    try:

        def _forbid_sync(*_args, **_kwargs):
            raise AssertionError("读路径不应触发上游同步")

        monkeypatch.setattr(tarkov_catalog.items_svc, "ensure_items", _forbid_sync)
        monkeypatch.setattr(tarkov_catalog, "_load_payload", _forbid_sync)
        monkeypatch.setattr(tarkov_tasks, "ensure_tasks", _forbid_sync)

        assert tarkov_catalog.peek_catalog_items(db) == []
        res = tarkov_search.search_site(db, "ak")
        assert isinstance(res, dict)
    finally:
        db.close()


# ---------------------------------------------------------------------------
# CR-047: 酒馆 rgba 健壮性、HTML 解析器 class 过滤、封面 URL、删评 IDOR、TexTeller 完整性
# ---------------------------------------------------------------------------


def test_article_sanitize_rgba_and_class_filter_preserves_code_block() -> None:
    # 非法 alpha 不再抛 ValueError 500
    assert art_sanitize.parse_css_color("rgba(1, 2, 3, 1.2.3)") is None
    assert art_sanitize.parse_css_color("rgba(1, 2, 3, 0.5)") == (1, 2, 3)

    # <pre><code> 内嵌的 HTML 示例文本原样保留，真实元素的非法 class 被剥离
    html = (
        '<div class="evil article-align-center">'
        '<pre><code class="language-html evil">&lt;div class="evil"&gt;hello&lt;/div&gt;</code></pre>'
        "</div>"
    )
    filtered = art_sanitize.filter_article_classes(html)
    assert '<div class="article-align-center">' in filtered
    assert '<code class="language-html">' in filtered
    assert '&lt;div class="evil"&gt;hello&lt;/div&gt;' in filtered


def test_article_normalize_cover_url_hardening() -> None:
    assert art_sanitize.normalize_cover_url("/uploads/articles/a.png") == "/uploads/articles/a.png"
    assert art_sanitize.normalize_cover_url("/api/uploads/articles/a.png") == "/api/uploads/articles/a.png"
    assert art_sanitize.normalize_cover_url("https://example.com/c.jpg") == "https://example.com/c.jpg"

    for bad in (
        "/api/settings/runtime",
        "/\t/evil.com/a.png",
        "https://example.com/a.png\r\nX: 1",
        "javascript:alert(1)",
        "https://example.com/" + "a" * 600,
        "https://[bad",
    ):
        with pytest.raises(art_sanitize.ArticleError):
            art_sanitize.normalize_cover_url(bad)


def test_article_delete_comment_prevents_cross_article_idor() -> None:
    SessionLocal = _make_session_factory()
    db = SessionLocal()
    try:
        u = User(
            username="author",
            display_name="Author",
            email="a@example.com",
            password_hash="x",
            role="user",
            email_verified=True,
        )
        db.add(u)
        db.flush()
        a1 = Article(author_user_id=u.id, title="A1", slug="a1", status="published", body="<p>1</p>")
        a2 = Article(author_user_id=u.id, title="A2", slug="a2", status="published", body="<p>2</p>")
        db.add_all([a1, a2])
        db.flush()
        c2 = ArticleComment(article_id=a2.id, user_id=u.id, body="hi")
        db.add(c2)
        db.commit()

        # 经由文章 A1 删除属于 A2 的评论必须返回 404，不得跨文章删除
        with pytest.raises(art_service.ArticleError) as exc_info:
            art_service.delete_comment(db, c2.id, article_id=a1.id)
        assert exc_info.value.status_code == 404
        assert db.query(ArticleComment).filter(ArticleComment.id == c2.id).one_or_none() is not None

        # 正确归属文章 A2 允许删除
        art_service.delete_comment(db, c2.id, article_id=a2.id)
        assert db.query(ArticleComment).filter(ArticleComment.id == c2.id).one_or_none() is None
    finally:
        db.close()


def test_texteller_models_ready_and_download_sha256_atomicity(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # 仅放 encoder 没有 decoder/tokenizer 不可视为 ready
    (tmp_path / "REVISION").write_text("rev1", encoding="utf-8")
    (tmp_path / "config.json").write_text("{}", encoding="utf-8")
    (tmp_path / "encoder_model.onnx").write_bytes(b"enc")
    assert texteller.models_ready(tmp_path) is False

    (tmp_path / "tokenizer.json").write_text("{}", encoding="utf-8")
    (tmp_path / "decoder_model.onnx").write_bytes(b"dec")
    assert texteller.models_ready(tmp_path) is True

    # 下载时 SHA256 不匹配：拒绝且不破坏已有权重文件，也不留 .part 残留
    good_payload = b"new-config"
    wrong_sha = "0" * 64

    monkeypatch.setattr(
        texteller,
        "fetch_remote_meta",
        lambda _rev, **_kw: ("rev2", [("config.json", len(good_payload), wrong_sha)]),
    )

    from contextlib import contextmanager

    @contextmanager
    def _fake_stream(*_args, **_kwargs):
        yield SimpleNamespace(status_code=200, iter_bytes=lambda chunk_size=0: [good_payload])

    monkeypatch.setattr(texteller, "http_stream", _fake_stream)

    with pytest.raises(texteller.ArticleError, match="校验"):
        texteller.download_models("rev2", tmp_path)

    # 原 config.json 与 REVISION 保持未受损，无 .part 残留
    assert (tmp_path / "config.json").read_text(encoding="utf-8") == "{}"
    assert (tmp_path / "REVISION").read_text(encoding="utf-8") == "rev1"
    assert list(tmp_path.glob("*.part")) == []


def test_longtext_compiles_to_longtext_on_both_mysql_and_mariadb_dialects() -> None:
    """SQLAlchemy mariadb+pymysql:// 方言也必须编译为 LONGTEXT，而非降级成 64KB TEXT。"""
    from sqlalchemy.dialects import mysql as mysql_dialect
    from sqlalchemy.dialects import sqlite as sqlite_dialect
    from sqlalchemy.engine import make_url

    from app.core.sqltypes import LongText

    mariadb_dialect = make_url("mariadb+pymysql://u:p@127.0.0.1/db").get_dialect()()
    assert mariadb_dialect.name == "mariadb"
    assert LongText.compile(dialect=mysql_dialect.dialect()) == "LONGTEXT"
    assert LongText.compile(dialect=mariadb_dialect) == "LONGTEXT"
    assert LongText.compile(dialect=sqlite_dialect.dialect()) == "TEXT"
