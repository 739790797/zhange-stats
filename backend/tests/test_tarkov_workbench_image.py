"""工作台改装预览图：SPT 信封、工厂/裸枪短路、代理可注入。"""

from __future__ import annotations

import asyncio
import re

import pytest

from app.services.tarkov import workbench as wb
from app.services.tarkov import workbench_image as img
from app.services.tarkov import workbench_image_pw as pw
from tests.test_tarkov_workbench import CYCLIC_PAIRS, _payload, make_cyclic


@pytest.fixture
def index() -> wb.WorkbenchIndex:
    return wb.build_index("json.tarkov.dev", _payload())


@pytest.fixture(autouse=True)
def _reset_backend() -> None:
    yield
    img.set_image_gen_backend(None)
    img.clear_image_cache()


def _enable_image_gen(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        img,
        "get_settings",
        lambda: type("S", (), {"TARKOV_WORKBENCH_IMAGE_GEN": True})(),
    )


def test_source_name_skips_locale_keys(index: wb.WorkbenchIndex):
    gun = index.items["gun1"]
    assert gun.name == "测试步枪"
    assert gun.name_en == ""
    assert gun.short_name_en == "TR"
    assert img.search_name(gun) == "TR"
    gun.name = "短突击步枪"
    gun.name_en = "Kalashnikov AKS-74U 5.45x39 assault rifle"
    assert img.search_name(gun) == "Kalashnikov AKS-74U 5.45x39 assault rifle"


def test_search_name_falls_back_to_normalized_name_instead_of_hex_id(index: wb.WorkbenchIndex) -> None:
    from dataclasses import replace

    gun = replace(
        index.items["gun1"],
        id="5447a9cd4bdc2dbd208b4567",
        name="M4A1",
        short_name="M4A1",
        name_en="",
        short_name_en="",
        normalized_name="colt-m4a1-556x45-assault-rifle",
    )
    assert img.search_name(gun) == "colt m4a1 556x45 assault rifle"


def test_cookie_button_pattern_matches_image_gen_banner():
    from app.services.tarkov.workbench_image_pw import _COOKIE_RE

    assert _COOKIE_RE.search("Decline")
    assert _COOKIE_RE.search("Accept Analytics")


def test_hex24_is_stable_24_hex():
    first = img._bp_hex24("gun1:root")
    assert first == img._bp_hex24("gun1:root")
    assert len(first) == 24
    assert first != img._bp_hex24("gun2:root")


def test_spt_items_use_game_slot_names(index: wb.WorkbenchIndex):
    gun = wb._require_gun(index, "gun1")
    items = img.build_spt_items(
        index,
        gun,
        [("slot-grip", "grip1"), ("slot-rail", "rail1")],
    )
    assert items[0]["_tpl"] == "gun1"
    assert items[0]["slotId"] == "hideout"
    by_tpl = {row["_tpl"]: row for row in items}
    assert by_tpl["grip1"]["slotId"] == "mod_pistol_grip"
    assert by_tpl["grip1"]["parentId"] == items[0]["_id"]
    assert by_tpl["rail1"]["slotId"] == "mod_tactical"
    assert by_tpl["rail1"]["parentId"] == by_tpl["grip1"]["_id"]


def test_classify_bare_and_factory(index: wb.WorkbenchIndex):
    gun = wb._require_gun(index, "preset1")
    assert img.classify_build(index, gun, []) == "bare"
    factory = wb.map_factory_pairs(index, "preset1")
    assert img.classify_build(index, gun, factory) == "factory"
    assert img.classify_build(index, gun, [("slot-grip", "grip2")]) == "custom"


def test_render_factory_skips_backend(index: wb.WorkbenchIndex, monkeypatch: pytest.MonkeyPatch):
    class Boom:
        busy = False
        last_error = None

        def generate(self, **_kwargs: object) -> str:
            raise AssertionError("factory must not call image-gen")

    monkeypatch.setattr(wb, "load_index", lambda _db: index)
    img.set_image_gen_backend(Boom())
    factory = wb.map_factory_pairs(index, "gun1")
    out = img.render_build_image(None, "gun1", factory)  # type: ignore[arg-type]
    assert out["kind"] == "factory"
    assert out["image_url"] == "https://x/preset-512.png"


def test_render_bare_uses_receiver_image(index: wb.WorkbenchIndex, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(wb, "load_index", lambda _db: index)
    out = img.render_build_image(None, "gun1", [])  # type: ignore[arg-type]
    assert out["kind"] == "bare"
    assert out["image_url"] == "https://x/gun-512.png"


def test_render_custom_uses_backend(index: wb.WorkbenchIndex, monkeypatch: pytest.MonkeyPatch):
    class Fake:
        busy = False
        last_error = None
        seen: dict | None = None

        def generate(self, **kwargs: object) -> str:
            self.seen = kwargs
            return "https://image-gen.tarkov-changes.com/gen.png"

    fake = Fake()
    monkeypatch.setattr(wb, "load_index", lambda _db: index)
    _enable_image_gen(monkeypatch)
    img.set_image_gen_backend(fake)
    out = img.render_build_image(  # type: ignore[arg-type]
        None,
        "preset1",
        [("slot-grip", "grip2")],
    )
    assert out["kind"] == "generated"
    assert out["image_url"] == "https://image-gen.tarkov-changes.com/gen.png"
    assert fake.seen is not None
    assert fake.seen["gun_id"] == "gun1"
    assert fake.seen["weapon_name"] == "TR"
    items = fake.seen["items"]
    assert items[0]["_tpl"] == "gun1"
    assert any(row["_tpl"] == "grip2" for row in items)


def test_render_custom_falls_back_when_backend_fails(index: wb.WorkbenchIndex, monkeypatch: pytest.MonkeyPatch):
    class Fake:
        busy = False
        last_error = "down"

        def generate(self, **_kwargs: object) -> str:
            raise RuntimeError("down")

    monkeypatch.setattr(wb, "load_index", lambda _db: index)
    _enable_image_gen(monkeypatch)
    img.set_image_gen_backend(Fake())
    out = img.render_build_image(  # type: ignore[arg-type]
        None, "gun1", [("slot-grip", "grip2")]
    )
    assert out["kind"] == "unavailable"
    assert out["image_url"] == "https://x/preset-512.png"
    assert out["message"]
    assert out["busy"] is False


def test_render_respects_env_disable(index: wb.WorkbenchIndex, monkeypatch: pytest.MonkeyPatch):
    calls = 0

    class Boom:
        busy = False
        last_error = None

        def generate(self, **_kwargs: object) -> str:
            nonlocal calls
            calls += 1
            raise AssertionError("disabled must not call image-gen")

    monkeypatch.setattr(wb, "load_index", lambda _db: index)
    monkeypatch.setattr(
        img,
        "get_settings",
        lambda: type("S", (), {"TARKOV_WORKBENCH_IMAGE_GEN": False})(),
    )
    img.set_image_gen_backend(Boom())

    status = img.image_status()
    assert status["enabled"] is False
    assert status["proxy_enabled"] is False
    assert status["static_available"] is True
    assert status["busy"] is False

    bare = img.render_build_image(None, "gun1", [])  # type: ignore[arg-type]
    assert bare["kind"] == "bare"
    assert bare["enabled"] is True
    assert bare["proxy_enabled"] is False
    assert bare["image_available"] is True
    assert bare["source"] == "static"
    assert bare["image_url"] == "https://x/gun-512.png"

    factory = wb.map_factory_pairs(index, "gun1")
    fac = img.render_build_image(None, "gun1", factory)  # type: ignore[arg-type]
    assert fac["kind"] == "factory"
    assert fac["enabled"] is True
    assert fac["proxy_enabled"] is False
    assert fac["image_available"] is True
    assert fac["source"] == "static"
    assert fac["image_url"] == "https://x/preset-512.png"

    out = img.render_build_image(  # type: ignore[arg-type]
        None, "gun1", [("slot-grip", "grip2")]
    )
    assert out["kind"] == "unavailable"
    assert out["enabled"] is False
    assert out["proxy_enabled"] is False
    assert out["image_available"] is True
    assert out["source"] == "static"
    assert out["image_url"] == "https://x/preset-512.png"
    assert calls == 0


def test_render_proxy_enabled_reports_source_and_status(index: wb.WorkbenchIndex, monkeypatch: pytest.MonkeyPatch):
    class Fake:
        busy = False
        last_error = None

        def generate(self, **_kwargs: object) -> str:
            return "https://image-gen.tarkov-changes.com/stub.png"

    monkeypatch.setattr(wb, "load_index", lambda _db: index)
    _enable_image_gen(monkeypatch)
    img.set_image_gen_backend(Fake())

    status = img.image_status()
    assert status["enabled"] is True
    assert status["proxy_enabled"] is True
    assert status["static_available"] is True

    out = img.render_build_image(None, "preset1", [("slot-grip", "grip2")])  # type: ignore[arg-type]
    assert out["kind"] == "generated"
    assert out["enabled"] is True
    assert out["proxy_enabled"] is True
    assert out["image_available"] is True
    assert out["source"] == "proxy"


def test_render_busy_returns_without_waiting(index: wb.WorkbenchIndex, monkeypatch: pytest.MonkeyPatch):
    class Busy:
        busy = True
        last_error = None

        def generate(self, **_kwargs: object) -> str:
            raise img.ImageGenBusy()

    monkeypatch.setattr(wb, "load_index", lambda _db: index)
    _enable_image_gen(monkeypatch)
    img.set_image_gen_backend(Busy())
    out = img.render_build_image(  # type: ignore[arg-type]
        None, "gun1", [("slot-grip", "grip2")]
    )
    assert out["kind"] == "unavailable"
    assert out["busy"] is True
    assert out["image_url"] == "https://x/preset-512.png"


def test_accept_generated_image_url_is_same_origin():
    assert img.accept_generated_image_url("/gen.png") == ("https://image-gen.tarkov-changes.com/gen.png")
    assert (
        img.accept_generated_image_url("https://image-gen.tarkov-changes.com/gen.png")
        == "https://image-gen.tarkov-changes.com/gen.png"
    )
    assert img.accept_generated_image_url("https://evil.example/x.png") is None
    assert img.accept_generated_image_url("//evil.example/x.png") is None
    assert img.accept_generated_image_url("http://image-gen.tarkov-changes.com/gen.png") is None
    assert img.accept_generated_image_url("https://image-gen.tarkov-changes.com:8443/gen.png") is None
    assert img.accept_generated_image_url("https://user:pass@image-gen.tarkov-changes.com/gen.png") is None


def test_render_custom_rejects_off_origin_url(index: wb.WorkbenchIndex, monkeypatch: pytest.MonkeyPatch):
    class Fake:
        busy = False
        last_error = None

        def generate(self, **_kwargs: object) -> str:
            return "https://evil.example/phish.png"

    monkeypatch.setattr(wb, "load_index", lambda _db: index)
    _enable_image_gen(monkeypatch)
    img.set_image_gen_backend(Fake())
    out = img.render_build_image(  # type: ignore[arg-type]
        None, "preset1", [("slot-grip", "grip2")]
    )
    assert out["kind"] == "unavailable"
    assert out["image_url"] == "https://x/preset-512.png"


def test_ordered_pairs_cuts_cycles(index: wb.WorkbenchIndex):
    make_cyclic(index)
    gun = wb._require_gun(index, "gun1")
    ordered = img.ordered_pairs(index, gun, CYCLIC_PAIRS)
    assert ordered == [("slot-grip", "grip1"), ("slot-rail", "rail1")]
    assert img.classify_build(index, gun, CYCLIC_PAIRS) == "custom"
    tpls = [row["_tpl"] for row in img.build_spt_items(index, gun, CYCLIC_PAIRS)]
    assert tpls == ["gun1", "grip1", "rail1"]


class _FakeCloser:
    def __init__(self, calls: list[str], name: str, *, hang: bool = False, fail: bool = False):
        self.calls = calls
        self.name = name
        self.hang = hang
        self.fail = fail

    async def _run(self) -> None:
        self.calls.append(self.name)
        if self.hang:
            await asyncio.sleep(3600)
        if self.fail:
            raise RuntimeError(f"{self.name} boom")

    async def close(self) -> None:
        await self._run()

    async def stop(self) -> None:
        await self._run()


def test_pw_reset_closes_everything_even_if_context_hangs(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(pw, "_CLOSE_TIMEOUT", 0.05)
    calls: list[str] = []
    backend = pw.PatchrightImageBackend()
    backend._pw_page = object()
    backend._pw_context = _FakeCloser(calls, "context", hang=True)
    backend._pw_browser = _FakeCloser(calls, "browser", fail=True)
    backend._pw_instance = _FakeCloser(calls, "playwright")
    asyncio.run(backend._reset_page())
    assert calls == ["context", "browser", "playwright"]
    assert backend._pw_page is None
    assert backend._pw_context is None
    assert backend._pw_browser is None
    assert backend._pw_instance is None


def test_pw_generate_failure_stops_driver_and_kills_profile(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(pw, "_CLOSE_TIMEOUT", 0.05)
    calls: list[str] = []
    monkeypatch.setattr(pw, "_kill_profile_chrome", lambda: calls.append("kill"))
    backend = pw.PatchrightImageBackend()

    async def _boom(*_args: object) -> dict:
        raise RuntimeError("等待出图服务超时")

    monkeypatch.setattr(backend, "_do_request", _boom)
    backend._pw_page = object()
    backend._pw_context = _FakeCloser(calls, "context", hang=True)
    backend._pw_instance = _FakeCloser(calls, "playwright")
    try:
        with pytest.raises(RuntimeError, match="超时"):
            backend.generate(gun_id="gun1", items=[], weapon_name="TR")
        # 旧实现：reset 失败就直接置空句柄，driver/Chrome 没人关
        assert calls == ["context", "playwright", "kill"]
        assert backend._pw_context is None
        assert backend._pw_instance is None
        assert backend.last_error == "等待出图服务超时"
    finally:
        backend.shutdown()


def test_pw_posix_kill_targets_only_profile(monkeypatch: pytest.MonkeyPatch, tmp_path):
    profile = tmp_path / "a.b (x)" / pw._PROFILE_NAME
    seen: list[list[str]] = []

    def _fake_run(args: list[str], **kwargs: object) -> None:
        assert "shell" not in kwargs
        seen.append(args)

    monkeypatch.setattr(pw.sys, "platform", "linux")
    monkeypatch.setattr(pw, "_profile_dir", lambda: profile)
    monkeypatch.setattr(pw.subprocess, "run", _fake_run)
    pw._kill_profile_chrome()
    assert len(seen) == 1
    args = seen[0]
    assert args[:3] == ["pkill", "-KILL", "-f"]
    pattern = args[3]
    assert not pattern.startswith("-")
    assert pattern.endswith(pw._PROFILE_NAME)
    # ERE 元字符已转义：'.' '(' ')' 不会误匹配别的路径
    assert r"a\.b \(x\)" in pattern
    assert re.search(pattern, f"chrome --user-data-dir={profile} --headless=new")
    assert not re.search(pattern, "chrome --user-data-dir=/home/u/.config/google-chrome")


def test_biz_logging_sanitizes_urls_and_errors() -> None:
    from app.core.biz_logging import format_safe_event, safe_error_type, safe_url_label

    allowed = frozenset({img._IMAGE_GEN_HOST})
    assert (
        safe_url_label(
            "https://user:secret@evil.example/private/path?token=synth_tok#frag",
            allowed_hosts=allowed,
        )
        == "https:external"
    )
    assert safe_url_label("http://user:pass@127.0.0.1:9000/admin?api_key=k1#x") == "http:loopback"
    assert safe_url_label("file:///etc/passwd") == "file"
    assert (
        safe_url_label(
            "https://image-gen.tarkov-changes.com/gen.png?sig=synth_sig",
            allowed_hosts=allowed,
        )
        == "https:allowed"
    )
    assert safe_error_type(RuntimeError("boom https://secret.example?token=1")) == "RuntimeError"
    line = format_safe_event(
        "workbench_image_gen_failed",
        stage="generate",
        source="image_gen",
        error=RuntimeError("https://user:pass@secret.example/x?token=synth"),
    )
    assert "event=workbench_image_gen_failed" in line
    assert "stage=generate" in line
    assert "source=image_gen" in line
    assert "error_type=RuntimeError" in line
    for leaked in ("secret.example", "user:pass", "token=synth"):
        assert leaked not in line


def test_render_failure_and_reject_logs_minimize_fields_across_buffer_and_json(
    index: wb.WorkbenchIndex,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import json
    import logging

    from app.core.runtime_log_buffer import RuntimeLogBuffer

    raw_secret_url = "https://user:pass@evil.example/phish.png?token=synth_url_tok#frag"
    raw_exc_msg = "failed fetching http://127.0.0.1:9000/internal?api_key=synth_exc_key"

    buf = RuntimeLogBuffer(capacity=100, level=logging.WARNING)
    target_logger = logging.getLogger("app.services.tarkov.workbench_image")
    target_logger.addHandler(buf)
    prev_level = target_logger.level
    target_logger.setLevel(logging.WARNING)

    class FailBackend:
        busy = False
        last_error = raw_exc_msg

        def generate(self, **_kwargs: object) -> str:
            raise RuntimeError(raw_exc_msg)

    class RejectBackend:
        busy = False
        last_error = None

        def generate(self, **_kwargs: object) -> str:
            return raw_secret_url

    try:
        monkeypatch.setattr(wb, "load_index", lambda _db: index)
        _enable_image_gen(monkeypatch)
        img.set_image_gen_backend(FailBackend())
        out_fail = img.render_build_image(None, "gun1", [("slot-grip", "grip2")])  # type: ignore[arg-type]
        assert out_fail["kind"] == "unavailable"
        assert out_fail["message"] == "改装预览图暂时不可用"

        img.set_image_gen_backend(RejectBackend())
        out_rej = img.render_build_image(None, "preset1", [("slot-grip", "grip2")])  # type: ignore[arg-type]
        assert out_rej["kind"] == "unavailable"

        _total, lines = buf.snapshot(limit=20, min_level="WARNING")
        assert len(lines) >= 2
        serialized = json.dumps(
            [{"level": row.level, "biz": row.biz, "message": row.message} for row in lines],
            ensure_ascii=False,
        )
        for leaked in (
            "evil.example",
            "user:pass",
            "synth_url_tok",
            "phish.png",
            "#frag",
            "127.0.0.1",
            "9000",
            "synth_exc_key",
            "/internal",
        ):
            assert leaked not in serialized
        assert "workbench_image_gen_failed" in serialized
        assert "error_type=RuntimeError" in serialized
        assert "workbench_image_gen_rejected" in serialized
        assert "source=https:external" in serialized
    finally:
        target_logger.removeHandler(buf)
        target_logger.setLevel(prev_level)


def test_pw_blocked_url_and_cleanup_logs_do_not_leak_raw_url_or_exception(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import logging

    from app.core.runtime_log_buffer import RuntimeLogBuffer

    buf = RuntimeLogBuffer(capacity=100, level=logging.WARNING)
    target_logger = logging.getLogger("app.services.tarkov.workbench_image_pw")
    target_logger.addHandler(buf)
    prev_level = target_logger.level
    target_logger.setLevel(logging.WARNING)

    monkeypatch.setattr(pw, "_CLOSE_TIMEOUT", 0.05)

    class BoomCloser:
        async def close(self) -> None:
            raise RuntimeError("close failed C:\\Users\\secret\\token=synth_close")

    try:
        backend = pw.PatchrightImageBackend()
        backend._pw_context = BoomCloser()
        asyncio.run(backend._reset_page())

        _total, lines = buf.snapshot(limit=20, min_level="WARNING")
        assert len(lines) >= 1
        joined = "\n".join(row.message for row in lines)
        assert "synth_close" not in joined
        assert "secret" not in joined
        assert "workbench_image_gen_close_failed" in joined
        assert "error_type=RuntimeError" in joined
    finally:
        target_logger.removeHandler(buf)
        target_logger.setLevel(prev_level)
