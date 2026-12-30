"""Tests for Tarkov trader restock lightweight polling, 304, fallback, and API."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
import sqlalchemy as sa
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from app.core.database import Base, get_db
from app.core.rate_limit import platform_limiter
from app.main import app
from app.models.tarkov import TarkovItemsRaw, TarkovTradersRaw
from app.services.tarkov import trader_restock as svc
from app.services.tarkov import traders as traders_svc
from app.services.tarkov.game_mode import game_mode_scope


def _traders_payload(reset_iso: str) -> dict:
    return {
        "data": {
            "54cb50c76803fa8b248b4571": {
                "normalizedName": "prapor",
                "name": "Prapor",
                "resetTime": reset_iso,
                "imageLink": "https://assets.tarkov.dev/prapor.webp",
            },
            "54cb57776803fa99248b456e": {
                "normalizedName": "therapist",
                "name": "Therapist",
                "resetTime": reset_iso,
                "imageLink": "https://assets.tarkov.dev/therapist.webp",
            },
            "story-npc-id": {
                "normalizedName": "taran",
                "name": "Taran",
                "resetTime": reset_iso,
            },
        }
    }


def _mock_response(status_code: int, body: dict | None = None, headers: dict | None = None):
    raw = json.dumps(body).encode("utf-8") if body is not None else b""
    return SimpleNamespace(status_code=status_code, content=raw, headers=headers or {})


def test_parse_restock_items_filters_to_11_regular_traders() -> None:
    reset_iso = "2026-12-30T10:00:00.000Z"
    items = svc.parse_restock_items(_traders_payload(reset_iso))
    slugs = [row["slug"] for row in items]
    assert slugs == list(traders_svc.TRADER_SLUG_ORDER)
    assert len(items) == 11
    assert "taran" not in slugs
    by_slug = {row["slug"]: row for row in items}
    assert by_slug["prapor"]["reset_time"] == "2026-12-30T10:00:00Z"
    assert by_slug["mechanic"]["reset_time"] == ""


def test_refresh_supports_if_modified_since_304_and_mode_isolation(monkeypatch: pytest.MonkeyPatch) -> None:
    svc.reset_cache_for_tests()
    calls: list[tuple[str, dict]] = []
    t0 = datetime(2026, 12, 30, 8, 0, 0, tzinfo=timezone.utc)
    pvp_reset = "2026-12-30T09:00:00Z"
    pve_reset = "2026-12-30T10:00:00Z"

    def _fake_download(url: str, *, headers=None, **_kwargs):
        req_headers = dict(headers or {})
        calls.append((url, req_headers))
        if "/regular/traders" in url:
            if "If-Modified-Since" in req_headers:
                return _mock_response(304)
            return _mock_response(
                200,
                _traders_payload(pvp_reset),
                headers={"Last-Modified": "Wed, 30 Dec 2026 07:59:00 GMT"},
            )
        return _mock_response(
            200,
            _traders_payload(pve_reset),
            headers={"Last-Modified": "Wed, 30 Dec 2026 07:58:00 GMT"},
        )

    monkeypatch.setattr(svc, "download_response", _fake_download)

    try:
        assert svc.refresh_mode("pvp", now=t0) is True
        assert svc.refresh_mode("pve", now=t0) is True
        assert svc.get_cached_reset_time("pvp", "prapor") == pvp_reset
        assert svc.get_cached_reset_time("pve", "prapor") == pve_reset

        # Second PVP refresh sends If-Modified-Since and handles 304 without wiping cache.
        assert svc.refresh_mode("pvp", now=t0 + timedelta(minutes=3)) is True
        assert "If-Modified-Since" in calls[2][1]
        assert svc.get_cached_reset_time("pvp", "prapor") == pvp_reset
        assert svc.get_restock_status("pvp", now=t0 + timedelta(minutes=3))["source_status"] == "ok"
    finally:
        svc.reset_cache_for_tests()


def test_expired_reset_refreshes_after_cooldown_and_failure_degrades(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    svc.reset_cache_for_tests()
    t0 = datetime(2026, 12, 30, 8, 0, 0, tzinfo=timezone.utc)
    past_reset = "2026-12-30T07:59:00Z"
    next_reset = "2026-12-30T09:30:00Z"
    attempts = {"count": 0}

    def _fake_download(_url: str, **_kwargs):
        attempts["count"] += 1
        if attempts["count"] == 1:
            return _mock_response(200, _traders_payload(past_reset))
        if attempts["count"] == 2:
            raise svc.TraderRestockError("network blip")
        return _mock_response(200, _traders_payload(next_reset))

    monkeypatch.setattr(svc, "download_response", _fake_download)
    try:
        # Cold fetch returns past_reset
        first = svc.get_restock_status("pvp", now=t0)
        assert attempts["count"] == 1
        assert first["items"][0]["reset_time"] == past_reset

        # Within cooldown (5s): does not hammer upstream
        svc.get_restock_status("pvp", now=t0 + timedelta(seconds=5))
        assert attempts["count"] == 1

        # After cooldown (25s): retries, fails, keeps cache and marks degraded
        degraded = svc.get_restock_status("pvp", now=t0 + timedelta(seconds=25))
        assert attempts["count"] == 2
        assert degraded["source_status"] == "degraded"
        assert degraded["items"][0]["reset_time"] == past_reset

        # After another cooldown: recovers with fresh reset time
        recovered = svc.get_restock_status("pvp", now=t0 + timedelta(seconds=50))
        assert attempts["count"] == 3
        assert recovered["source_status"] == "ok"
        assert recovered["items"][0]["reset_time"] == next_reset
    finally:
        svc.reset_cache_for_tests()


def test_cold_failure_falls_back_to_db_raw(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    svc.reset_cache_for_tests()
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'traders.sqlite'}")
    Base.metadata.create_all(engine, tables=[TarkovTradersRaw.__table__, TarkovItemsRaw.__table__])
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)

    def _boom(*_a, **_k):
        raise svc.TraderRestockError("offline")

    monkeypatch.setattr(svc, "download_response", _boom)
    try:
        with factory() as db:
            db.add(
                TarkovTradersRaw(
                    mode_id=1,
                    lang="",
                    source="json.tarkov.dev",
                    raw_json=json.dumps(_traders_payload("2026-12-30T11:00:00Z")),
                )
            )
            db.commit()
            out = svc.get_restock_status("pvp", db=db)
        assert out["source"] == svc.SOURCE_RAW_FALLBACK
        assert out["source_status"] == "degraded"
        assert out["stale"] is True
        assert out["items"][0]["reset_time"] == "2026-12-30T11:00:00Z"
    finally:
        svc.reset_cache_for_tests()
        engine.dispose()


def test_trader_detail_overlays_live_cached_reset_time(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    svc.reset_cache_for_tests()
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'detail.sqlite'}")
    Base.metadata.create_all(engine, tables=[TarkovTradersRaw.__table__, TarkovItemsRaw.__table__])
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)

    monkeypatch.setattr(
        svc,
        "download_response",
        lambda *_a, **_k: _mock_response(200, _traders_payload("2026-12-30T12:00:00Z")),
    )
    try:
        assert svc.refresh_mode("pvp") is True
        with factory() as db:
            db.add(
                TarkovTradersRaw(
                    mode_id=1,
                    lang="",
                    source="json.tarkov.dev",
                    raw_json=json.dumps(_traders_payload("2026-12-30T06:00:00Z")),
                )
            )
            db.commit()
            with game_mode_scope("pvp"):
                detail = traders_svc.get_trader_detail(db, "prapor")
        assert detail["reset_time"] == "2026-12-30T12:00:00Z"
    finally:
        svc.reset_cache_for_tests()
        traders_svc._parsed_cache.clear()
        engine.dispose()


def test_restock_route_not_shadowed_and_checks_feature_and_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    svc.reset_cache_for_tests()
    monkeypatch.setattr("app.core.setup_middleware.is_setup_complete_cached", lambda: True)
    monkeypatch.setattr("app.core.platform_deps.is_feature_enabled", lambda *_a, **_k: True)
    hits: list[str] = []
    monkeypatch.setattr(platform_limiter, "hit", lambda key, **_k: hits.append(key))
    monkeypatch.setattr(
        svc,
        "download_response",
        lambda url, **_k: _mock_response(
            200,
            _traders_payload("2026-12-30T15:00:00Z" if "/pve/" in url else "2026-12-30T14:00:00Z"),
        ),
    )

    def _empty_db():
        yield None

    app.dependency_overrides[get_db] = _empty_db
    try:
        client = TestClient(app)
        r_pvp = client.get("/api/guides/tarkov/traders/restock?game_mode=pvp")
        r_pve = client.get("/api/guides/tarkov/traders/restock?game_mode=pve")
        assert r_pvp.status_code == 200
        assert r_pve.status_code == 200
        assert r_pvp.headers["cache-control"] == "no-store"
        assert r_pvp.json()["items"][0]["reset_time"] == "2026-12-30T14:00:00Z"
        assert r_pve.json()["items"][0]["reset_time"] == "2026-12-30T15:00:00Z"
        assert any("tarkov-trader-restock" in k for k in hits)

        monkeypatch.setattr("app.core.platform_deps.is_feature_enabled", lambda *_a, **_k: False)
        assert client.get("/api/guides/tarkov/traders/restock").status_code == 403
    finally:
        app.dependency_overrides.pop(get_db, None)
        svc.reset_cache_for_tests()


def test_cold_cache_failure_respects_cooldown(monkeypatch: pytest.MonkeyPatch) -> None:
    svc.reset_cache_for_tests()
    calls = 0

    def boom(*_args, **_kwargs):
        nonlocal calls
        calls += 1
        raise svc.TraderRestockError("upstream down")

    monkeypatch.setattr(svc, "download_response", boom)
    t0 = datetime(2026, 12, 30, 12, 0, 0, tzinfo=timezone.utc)
    try:
        first = svc.get_restock_status("pvp", now=t0)
        second = svc.get_restock_status("pvp", now=t0 + timedelta(seconds=5))
        assert first["source_status"] == "error"
        assert second["source_status"] == "error"
        assert calls == 1

        svc.get_restock_status("pvp", now=t0 + timedelta(seconds=svc.EXPIRED_REFRESH_COOLDOWN_SEC + 1))
        assert calls == 2
    finally:
        svc.reset_cache_for_tests()
