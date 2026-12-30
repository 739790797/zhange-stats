"""Tests for Tarkov Steam online players sampling, today/week aggregation, fallback, and API."""

from __future__ import annotations

from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
import sqlalchemy as sa
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session, sessionmaker

from app.core.database import Base, get_db
from app.core.http_client import HttpRequestError
from app.core.rate_limit import platform_limiter
from app.main import app
from app.models.tarkov import TarkovOnlinePlayerSample
from app.services.tarkov import online_players as svc


def _sqlite_factory(tmp_path):
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'online.sqlite'}")
    Base.metadata.create_all(engine, tables=[TarkovOnlinePlayerSample.__table__])
    return engine, sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def _fake_resp(status_code: int, payload):
    return SimpleNamespace(status_code=status_code, json=lambda: payload)


def test_fetch_current_players_parses_steam_payload(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        svc,
        "http_request",
        lambda *_a, **_k: _fake_resp(200, {"response": {"player_count": 34242, "result": 1}}),
    )
    assert svc.fetch_current_players() == 34242


@pytest.mark.parametrize(
    "resp_or_err",
    [
        HttpRequestError("timeout"),
        _fake_resp(503, {}),
        _fake_resp(200, {"response": {"result": 42}}),
        _fake_resp(200, {"response": {"player_count": True, "result": 1}}),
        _fake_resp(200, {"response": {"player_count": -5, "result": 1}}),
        _fake_resp(200, []),
    ],
)
def test_fetch_current_players_rejects_bad_upstream(monkeypatch: pytest.MonkeyPatch, resp_or_err) -> None:
    def _mock(*_a, **_k):
        if isinstance(resp_or_err, Exception):
            raise resp_or_err
        return resp_or_err

    monkeypatch.setattr(svc, "http_request", _mock)
    with pytest.raises(svc.OnlinePlayersError):
        svc.fetch_current_players()


def test_record_sample_prunes_older_than_retention_days(tmp_path) -> None:
    engine, factory = _sqlite_factory(tmp_path)
    try:
        now = datetime(2026, 12, 30, 16, 0, 0)
        with factory() as db:
            svc.record_sample(db, 10000, sampled_at=now - timedelta(days=8))
            svc.record_sample(db, 20000, sampled_at=now - timedelta(days=6, hours=23))
            svc.record_sample(db, 30000, sampled_at=now)
            rows = db.scalars(
                sa.select(TarkovOnlinePlayerSample).order_by(TarkovOnlinePlayerSample.sampled_at.asc())
            ).all()
            assert [r.player_count for r in rows] == [20000, 30000]
    finally:
        engine.dispose()


def test_aggregate_today_keeps_5min_samples_and_filters_yesterday(tmp_path) -> None:
    engine, factory = _sqlite_factory(tmp_path)
    try:
        ref = datetime(2026, 12, 30, 16, 30, 0)  # Wednesday
        with factory() as db:
            db.add_all(
                [
                    TarkovOnlinePlayerSample(sampled_at=datetime(2026, 12, 29, 23, 55), player_count=99999),
                    TarkovOnlinePlayerSample(sampled_at=datetime(2026, 12, 30, 14, 10), player_count=20000),
                    TarkovOnlinePlayerSample(sampled_at=datetime(2026, 12, 30, 14, 15), player_count=24000),
                    TarkovOnlinePlayerSample(sampled_at=datetime(2026, 12, 30, 15, 15), player_count=40000),
                    TarkovOnlinePlayerSample(sampled_at=datetime(2026, 12, 30, 16, 25), player_count=34242),
                ]
            )
            db.commit()
            with factory() as read_db:
                out = svc.get_online_players(read_db, range_mode="today", now=ref)

        assert out["range"] == "today"
        assert out["window_start"].startswith("2026-12-30T00:00:00")
        assert out["window_end"].startswith("2026-12-31T00:00:00")
        assert out["current_players"] == 34242
        assert out["peak"] == 40000
        assert out["avg"] == round((20000 + 24000 + 40000 + 34242) / 4)
        assert out["peak_24h"] == out["peak"]
        assert out["avg_24h"] == out["avg"]
        assert out["point_count"] == 4
        assert [p["player_count"] for p in out["points"]] == [20000, 24000, 40000, 34242]
        assert out["source_status"] == "ok"
        assert out["stale"] is False
    finally:
        engine.dispose()


def test_aggregate_today_empty_falls_back_to_latest_sample_for_current(tmp_path) -> None:
    engine, factory = _sqlite_factory(tmp_path)
    try:
        ref = datetime(2026, 12, 30, 0, 2, 0)
        with factory() as db:
            db.add(TarkovOnlinePlayerSample(sampled_at=datetime(2026, 12, 29, 23, 58), player_count=28000))
            db.commit()
            out = svc.get_online_players(db, range_mode="today", now=ref)

        assert out["range"] == "today"
        assert out["current_players"] == 28000
        assert out["peak"] is None
        assert out["avg"] is None
        assert out["point_count"] == 0
        assert out["points"] == []
        assert out["source_status"] == "ok"
    finally:
        engine.dispose()


def test_aggregate_week_uses_monday_to_sunday_and_hourly_buckets(tmp_path) -> None:
    engine, factory = _sqlite_factory(tmp_path)
    try:
        ref = datetime(2026, 12, 30, 16, 30, 0)  # Wednesday; Monday is 2026-12-28
        with factory() as db:
            db.add_all(
                [
                    TarkovOnlinePlayerSample(sampled_at=datetime(2026, 12, 27, 23, 55), player_count=88888),
                    TarkovOnlinePlayerSample(sampled_at=datetime(2026, 12, 28, 10, 10), player_count=21000),
                    TarkovOnlinePlayerSample(sampled_at=datetime(2026, 12, 28, 10, 50), player_count=25000),
                    TarkovOnlinePlayerSample(sampled_at=datetime(2026, 12, 29, 15, 20), player_count=41000),
                    TarkovOnlinePlayerSample(sampled_at=datetime(2026, 12, 30, 16, 25), player_count=34242),
                ]
            )
            db.commit()
            out = svc.get_online_players(db, range_mode="week", now=ref)

        assert out["range"] == "week"
        assert out["window_start"].startswith("2026-12-28T00:00:00")
        assert out["window_end"].startswith("2027-01-04T00:00:00")
        assert out["current_players"] == 34242
        assert out["peak"] == 41000
        assert out["point_count"] == 3
        assert [p["player_count"] for p in out["points"]] == [25000, 41000, 34242]
    finally:
        engine.dispose()


def test_aggregate_empty_and_single_point_cold_start() -> None:
    ref = datetime(2026, 12, 30, 16, 30, 0)
    empty = svc.aggregate_online_players([], range_mode="today", now=ref, fetch_status="unsynced")
    assert empty["current_players"] is None
    assert empty["peak"] is None
    assert empty["avg"] is None
    assert empty["point_count"] == 0
    assert empty["points"] == []
    assert empty["source_status"] == "unsynced"

    empty_err = svc.aggregate_online_players([], range_mode="today", now=ref, fetch_status="error")
    assert empty_err["source_status"] == "error"

    single = svc.aggregate_online_players(
        [TarkovOnlinePlayerSample(id=1, sampled_at=ref - timedelta(minutes=2), player_count=12345)],
        range_mode="today",
        now=ref,
        fetch_status="ok",
    )
    assert single["current_players"] == 12345
    assert single["peak"] == 12345
    assert single["avg"] == 12345
    assert single["point_count"] == 1
    assert single["source_status"] == "ok"


def test_poll_once_failure_preserves_history_and_marks_degraded(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    svc.reset_state_for_tests()
    engine, factory = _sqlite_factory(tmp_path)
    try:
        monkeypatch.setattr(svc, "fetch_current_players", lambda: 31000)
        assert svc.poll_once(db_factory=factory) == 31000

        def _boom() -> int:
            raise svc.OnlinePlayersError("steam down")

        monkeypatch.setattr(svc, "fetch_current_players", _boom)
        assert svc.poll_once(db_factory=factory) is None

        with factory() as db:
            out = svc.get_online_players(db)
        assert out["current_players"] == 31000
        assert out["source_status"] == "degraded"
        assert out["last_attempt_at"] is not None
        assert out["last_success_at"] is not None
    finally:
        svc.reset_state_for_tests()
        engine.dispose()


def test_api_online_players_range_mode_independent_feature_gate_and_rate_limit(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    svc.reset_state_for_tests()
    engine, factory = _sqlite_factory(tmp_path)
    try:
        with factory() as db:
            svc.record_sample(db, 34242, sampled_at=svc.now_naive())

        monkeypatch.setattr("app.core.setup_middleware.is_setup_complete_cached", lambda: True)
        monkeypatch.setattr("app.core.platform_deps.is_feature_enabled", lambda *_a, **_k: True)
        hits: list[str] = []
        monkeypatch.setattr(platform_limiter, "hit", lambda key, **_k: hits.append(key))

        def _override_db():
            s: Session = factory()
            try:
                yield s
            finally:
                s.close()

        app.dependency_overrides[get_db] = _override_db
        try:
            client = TestClient(app)
            r_default = client.get("/api/guides/tarkov/online-players?game_mode=pvp")
            r_week = client.get("/api/guides/tarkov/online-players?range=week&game_mode=pve")
            r_bad = client.get("/api/guides/tarkov/online-players?range=month")
            assert r_default.status_code == 200
            assert r_week.status_code == 200
            assert r_bad.status_code == 422
            assert r_default.headers["cache-control"] == "no-store"
            assert r_default.json()["range"] == "today"
            assert r_week.json()["range"] == "week"
            assert r_default.json()["current_players"] == 34242
            assert r_week.json()["current_players"] == 34242
            assert any("tarkov-online-players" in k for k in hits)

            monkeypatch.setattr("app.core.platform_deps.is_feature_enabled", lambda *_a, **_k: False)
            assert client.get("/api/guides/tarkov/online-players").status_code == 403
        finally:
            app.dependency_overrides.pop(get_db, None)
    finally:
        svc.reset_state_for_tests()
        engine.dispose()
