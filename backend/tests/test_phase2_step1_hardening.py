"""Phase 2 Step 1 (CR-038 ~ CR-042) regression tests."""

from __future__ import annotations

import logging
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import pytest
from alembic import command as alembic_command
from alembic.config import Config as AlembicConfig
from fastapi import HTTPException
from sqlalchemy import create_engine, inspect

from app.api.auth.change_password import _normalize_username
from app.api.setup import _redact_db_error
from app.core import biz_logging, database, ephemeral_kv, file_config, rate_limit, redis_client
from app.core.config import get_settings
from app.core.session_cookies import (
    QQ_OAUTH_NONCE_COOKIE,
    STEAM_OPENID_NONCE_COOKIE,
    clear_session_cookies,
)
from app.core.timeutil import BEIJING, to_naive
from app.models.arknights_gacha import ArknightsGachaProfile, ArknightsGachaSyncState
from app.models.arknights_stronghold import StrongholdMatch, StrongholdRecord
from app.models.user_files import UserFile
from app.services import csp_report, email_config, game_schedule, qq_oauth, rum, runtime_health, upstream_repos
from app.services.steam.openid import extract_steam_id64


def test_malformed_ipv6_urls_do_not_crash_csp_or_rum() -> None:
    assert csp_report.summarize_blocked_uri("https://[::1/bad") == "https"
    assert rum.normalize_api_url("https://[::1/api/ping") == ("", "")
    assert rum.normalize_img_url("https://[::1/img.png") == ("", "")


def test_biz_logging_repeat_cache_is_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    biz_logging.clear_log_until_change()
    monkeypatch.setattr(biz_logging, "MAX_REPEAT_KEYS", 5)
    log = logging.getLogger("zhange.test.repeat")
    try:
        for i in range(12):
            biz_logging.log_until_change(log, f"k:{i}", "msg %s", i)
        assert len(biz_logging._REPEAT_LAST) <= 5
    finally:
        biz_logging.clear_log_until_change()


def test_ephemeral_kv_evicts_over_cap_and_handles_expired_incr(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REDIS_URL", "")
    get_settings.cache_clear()
    ephemeral_kv.reset_ephemeral_kv_for_tests()
    monkeypatch.setattr(ephemeral_kv, "MAX_MEMORY_ENTRIES", 10)
    clock = {"now": 1000.0}
    monkeypatch.setattr(ephemeral_kv.time, "time", lambda: clock["now"])
    try:
        for i in range(25):
            ephemeral_kv.ephemeral_set(f"k:{i}", "v", ttl_sec=60 + i)
        assert len(ephemeral_kv._memory) <= 10

        assert ephemeral_kv.ephemeral_incr("counter", ttl_sec=5) == 1
        clock["now"] += 10.0
        # Even without triggering periodic purge, expired key resets to 1
        assert ephemeral_kv.ephemeral_incr("counter", ttl_sec=5) == 1
    finally:
        ephemeral_kv.reset_ephemeral_kv_for_tests()
        get_settings.cache_clear()


def test_rate_limiter_memory_cap_and_redis_lua(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REDIS_URL", "")
    get_settings.cache_clear()
    monkeypatch.setattr(rate_limit, "MAX_MEMORY_BUCKETS", 10)
    lim = rate_limit.RateLimiter()
    for i in range(25):
        lim.hit(f"bucket:{i}", limit=5, window_sec=60)
    assert len(lim._hits) <= 10

    class FakeLuaRedis:
        def __init__(self) -> None:
            self.calls = 0
            self.zrem_called = False

        def eval(self, script, numkeys, *args):
            self.calls += 1
            assert numkeys == 1
            assert "ZCARD" in script
            return 1 if self.calls <= 2 else 0

        def zrem(self, *_args):
            self.zrem_called = True

    fake = FakeLuaRedis()
    monkeypatch.setattr(rate_limit, "_get_redis", lambda: fake)
    lim.hit("lua:key", limit=2, window_sec=60)
    lim.hit("lua:key", limit=2, window_sec=60)
    with pytest.raises(HTTPException) as exc:
        lim.hit("lua:key", limit=2, window_sec=60)
    assert exc.value.status_code == 429
    assert fake.zrem_called is False


def test_redaction_strips_query_passwords() -> None:
    for raw_url in (
        "mysql+pymysql://u:pw@host:3306/db?password=topsecret&charset=utf8mb4",
        "redis://:pw@host:6379/0?password=topsecret",
    ):
        err = RuntimeError(raw_url)
        for fn in (
            redis_client._redact,
            runtime_health.redact_conn_error,
            file_config._redact_db_exc,
        ):
            redacted = fn(err)
            assert "topsecret" not in redacted
            assert "pw@" not in redacted
    setup_redacted = _redact_db_error(
        RuntimeError("mysql+pymysql://u:pw@host/db?password=topsecret"),
        "mysql+pymysql://u:pw@host/db?password=topsecret",
    )
    assert "topsecret" not in setup_redacted
    assert "pw@" not in setup_redacted


def test_deleted_prefix_username_rejected() -> None:
    with pytest.raises(HTTPException) as exc:
        _normalize_username("deleted_123")
    assert exc.value.status_code == 400
    with pytest.raises(HTTPException):
        _normalize_username("DELETED_abc")
    assert _normalize_username("valid_user") == "valid_user"


def test_email_config_clears_password_on_host_or_port_change(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(file_config, "_config_dir_override", tmp_path)
    file_config.clear_cache()
    try:
        saved = email_config.save_email_config(
            None,
            {
                "enabled": True,
                "smtp_host": "smtp.a.example",
                "smtp_port": 465,
                "smtp_user": "bot@a.example",
                "smtp_password": "secret-password",
                "encryption": "SSL",
            },
        )
        assert saved["smtp_password"] == "secret-password"

        # Same host/port without password preserves it
        same = email_config.save_email_config(
            None,
            {
                "enabled": True,
                "smtp_host": "SMTP.A.EXAMPLE",
                "smtp_port": 465,
                "smtp_user": "bot@a.example",
                "display_name": "Updated Name",
                "encryption": "SSL",
            },
        )
        assert same["smtp_password"] == "secret-password"

        # Changing host without password clears it
        changed_host = email_config.save_email_config(
            None,
            {
                "enabled": False,
                "smtp_host": "smtp.evil.example",
                "smtp_port": 465,
                "smtp_user": "bot@a.example",
                "encryption": "SSL",
            },
        )
        assert changed_host["smtp_password"] == ""

        # Re-save password then change port -> clears it
        email_config.save_email_config(
            None,
            {
                "enabled": True,
                "smtp_host": "smtp.a.example",
                "smtp_port": 465,
                "smtp_user": "bot@a.example",
                "smtp_password": "secret-password",
                "encryption": "SSL",
            },
        )
        changed_port = email_config.save_email_config(
            None,
            {
                "enabled": False,
                "smtp_host": "smtp.a.example",
                "smtp_port": 587,
                "smtp_user": "bot@a.example",
                "encryption": "STARTTLS",
            },
        )
        assert changed_port["smtp_password"] == ""
    finally:
        file_config.clear_cache()


def test_qq_oauth_state_jti_single_use(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REDIS_URL", "")
    get_settings.cache_clear()
    ephemeral_kv.reset_ephemeral_kv_for_tests()
    try:
        nonce = qq_oauth.new_oauth_nonce()
        token = qq_oauth.create_qq_oauth_state(nonce=nonce, purpose=qq_oauth.PURPOSE_LOGIN)
        data = qq_oauth.decode_qq_oauth_state(token)
        assert data.get("jti")
        assert qq_oauth.claim_qq_oauth_state(data) is True
        assert qq_oauth.claim_qq_oauth_state(data) is False
    finally:
        ephemeral_kv.reset_ephemeral_kv_for_tests()
        get_settings.cache_clear()


def test_steam_claimed_id_rejects_trailing_newline() -> None:
    assert extract_steam_id64("https://steamcommunity.com/openid/id/76561198000000001") == "76561198000000001"
    # Direct match on CLAIMED_ID_RE (without strip) must reject trailing newline
    from app.services.steam.openid import CLAIMED_ID_RE

    assert CLAIMED_ID_RE.match("https://steamcommunity.com/openid/id/76561198000000001\n") is None


def test_clear_session_cookies_also_clears_oauth_nonces() -> None:
    from fastapi import Response

    req = SimpleNamespace(url=SimpleNamespace(scheme="http"), headers={})
    resp = Response()
    clear_session_cookies(resp, req)  # type: ignore[arg-type]
    cookies_header = "\n".join(v.decode("latin1") for k, v in resp.raw_headers if k.lower() == b"set-cookie")
    assert QQ_OAUTH_NONCE_COOKIE in cookies_header
    assert STEAM_OPENID_NONCE_COOKIE in cookies_header


def test_model_datetime_timezone_and_defaults() -> None:
    assert ArknightsGachaProfile.__table__.c.created_at.type.timezone is True
    assert ArknightsGachaProfile.__table__.c.updated_at.type.timezone is True
    assert ArknightsGachaSyncState.__table__.c.next_attempt_at.type.timezone is True
    assert ArknightsGachaSyncState.__table__.c.last_synced_at.type.timezone is True
    assert UserFile.__table__.c.created_at.default is not None
    assert StrongholdMatch.__table__.c.identity_kind.default is not None
    assert StrongholdRecord.__table__.c.bonds_known.default is not None


def test_migration_0138_adds_fk_indexes_drops_redundant_and_downgrades(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import app.models  # noqa: F401
    from app.core.database import Base

    db_file = tmp_path / "mig_test.db"
    url = f"sqlite:///{db_file.as_posix()}"
    monkeypatch.setenv("DATABASE_URL", url)
    get_settings.cache_clear()

    backend_root = Path(__file__).resolve().parents[1]
    cfg = AlembicConfig(str(backend_root / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_root / "alembic"))
    cfg.attributes["configure_logger"] = False

    try:
        # SQLite uses create_all + stamp head; exercise 0138 downgrade -> upgrade -> idempotent upgrade.
        eng = create_engine(url)
        try:
            Base.metadata.create_all(eng)
        finally:
            eng.dispose()

        alembic_command.stamp(cfg, "head")
        alembic_command.downgrade(cfg, "20261204_0137")
        eng = create_engine(url)
        try:
            insp = inspect(eng)
            assert "ix_article_category_links_category_id" not in {
                i["name"] for i in insp.get_indexes("article_category_links")
            }
            assert "ix_tarkov_raid_room_marks_author_user_id" not in {
                i["name"] for i in insp.get_indexes("tarkov_raid_room_marks")
            }
            assert "ix_arknights_gacha_pull_profile_ts" in {
                i["name"] for i in insp.get_indexes("arknights_gacha_pulls")
            }
            assert "ix_skland_attendance_raws_member_id" in {
                i["name"] for i in insp.get_indexes("skland_attendance_raws")
            }
        finally:
            eng.dispose()

        alembic_command.upgrade(cfg, "head")
        alembic_command.upgrade(cfg, "head")
        eng = create_engine(url)
        try:
            insp = inspect(eng)
            assert "ix_article_category_links_category_id" in {
                i["name"] for i in insp.get_indexes("article_category_links")
            }
            assert "ix_tarkov_raid_room_marks_author_user_id" in {
                i["name"] for i in insp.get_indexes("tarkov_raid_room_marks")
            }
            assert "ix_arknights_gacha_pull_profile_ts" not in {
                i["name"] for i in insp.get_indexes("arknights_gacha_pulls")
            }
            assert "ix_skland_attendance_raws_member_id" not in {
                i["name"] for i in insp.get_indexes("skland_attendance_raws")
            }
        finally:
            eng.dispose()

        # Offline (--sql) mode fails cleanly
        with pytest.raises(RuntimeError, match="不支持 --sql 离线模式"):
            alembic_command.upgrade(cfg, "head", sql=True)
    finally:
        get_settings.cache_clear()


def test_upstream_repos_git_env_and_non_arknights_lock(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    env = upstream_repos._git_env()
    count = int(env["GIT_CONFIG_COUNT"])
    pairs = {(env[f"GIT_CONFIG_KEY_{i}"], env[f"GIT_CONFIG_VALUE_{i}"]) for i in range(count)}
    assert ("core.symlinks", "false") in pairs
    assert ("core.fsmonitor", "false") in pairs
    assert ("protocol.file.allow", "never") in pairs

    monkeypatch.setattr(upstream_repos, "resolve_install_dir", lambda: tmp_path)
    root = tmp_path / "data" / "repos"
    root.mkdir(parents=True)
    monkeypatch.setattr(upstream_repos, "_CHECKOUT_LOCK_WAIT_SECONDS", 0)
    with upstream_repos.local_file_lock(root / f".{upstream_repos.REPO_ENDFIELD}.lock"):
        with (
            pytest.raises(upstream_repos.RepoError, match="本地仓库正在检出"),
            upstream_repos.repo_read_lock(upstream_repos.REPO_ENDFIELD),
        ):
            pytest.fail("endfield read should block while lock is held")


def test_game_schedule_invalid_date_and_unsafe_banner() -> None:
    assert game_schedule._parse_schedule_time("2026-02-30 12:00") is None
    assert game_schedule._parse_schedule_time("2026-13-01 00:00") is None
    ev = game_schedule._normalize_event(
        {
            "title": "活动",
            "banner": "javascript:alert(1)",
            "linkUrl": "https://example.com/ok",
        },
        game="arknights",
    )
    assert ev is not None
    assert ev["banner"] is None
    assert ev["link_url"] == "https://example.com/ok"


def test_checkin_queries_naive_sort_key_handles_none_and_aware() -> None:
    rows = [
        SimpleNamespace(id=1, checked_at=None),
        SimpleNamespace(id=2, checked_at=datetime(2026, 12, 4, 10, 0, 0)),
        SimpleNamespace(id=3, checked_at=datetime(2026, 12, 4, 11, 0, 0, tzinfo=BEIJING)),
    ]
    rows.sort(
        key=lambda r: (to_naive(r.checked_at) if r.checked_at is not None else datetime.min, r.id),
        reverse=True,
    )
    assert [r.id for r in rows] == [3, 2, 1]


def test_reset_engine_clears_state(monkeypatch: pytest.MonkeyPatch) -> None:
    prev_engine = database._engine
    prev_factory = database._SessionLocal
    try:
        database.configure_engine("sqlite:///:memory:")
        assert database._engine is not None
        database.reset_engine()
        assert database._engine is None
        assert database._SessionLocal is None
        monkeypatch.setattr(database, "database_is_configured", lambda: False)
        with pytest.raises(database.DatabaseNotConfigured):
            database.get_sessionmaker()
    finally:
        database._engine = prev_engine
        database._SessionLocal = prev_factory
