"""账号级个人资料：阵营 / 版本 / 等级 / 商人好感；蓝边抬仓库。"""

from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.database import Base
from app.models.tarkov import TarkovUserHideoutLevel, TarkovUserProfile
from app.models.user import User, UserRole
from app.services.tarkov import hideout_levels as levels_svc
from app.services.tarkov import profile as profile_svc
from app.services.tarkov.game_mode import reset_game_mode, use_game_mode


def _session() -> Session:
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False)()


def _user(db: Session, username: str) -> User:
    row = User(
        username=username,
        display_name=username,
        password_hash="x",
        role=UserRole.user,
    )
    db.add(row)
    db.flush()
    return row


def _stations() -> list[dict]:
    return [
        {
            "id": "stash",
            "slug": "stash",
            "levels": [
                {"level": 1, "station_requirements": []},
                {
                    "level": 2,
                    "station_requirements": [{"station_id": "gen", "level": 1}],
                },
                {
                    "level": 3,
                    "station_requirements": [{"station_id": "gen", "level": 2}],
                },
                {
                    "level": 4,
                    "station_requirements": [{"station_id": "gen", "level": 3}],
                },
            ],
        },
        {
            "id": "gen",
            "slug": "generator",
            "levels": [{"level": 1, "station_requirements": []}],
        },
    ]


def test_empty_profile_defaults() -> None:
    db = _session()
    user = _user(db, "a")
    token = use_game_mode("pvp")
    try:
        row = profile_svc.get_profile(db, user.id)
        assert row == {
            "pmc_faction": "",
            "game_edition": "standard",
            "player_level": 1,
            "trader_levels": {},
            "account_id": "",
            "prestige_level": 0,
            "prestige_source": "",
            "prestige_observed_at": None,
            "game_mode": "pvp",
        }
        assert db.query(TarkovUserProfile).count() == 0
    finally:
        reset_game_mode(token)


def test_put_faction_traders_and_level() -> None:
    db = _session()
    user = _user(db, "a")
    token = use_game_mode("pvp")
    try:
        out = profile_svc.update_profile(
            db,
            user,
            {
                "pmc_faction": "USEC",
                "player_level": 42,
                "trader_levels": {"prapor": 3, "btr-driver": 4},
            },
            _stations(),
        )
        assert out["pmc_faction"] == "usec"
        assert out["player_level"] == 42
        assert out["trader_levels"] == {"prapor": 3}
        again = profile_svc.update_profile(db, user, {"trader_levels": {"therapist": 2}}, _stations())
        assert again["trader_levels"] == {"prapor": 3, "therapist": 2}
    finally:
        reset_game_mode(token)


def test_eod_raises_stash_to_four() -> None:
    db = _session()
    user = _user(db, "a")
    stations = _stations()
    token = use_game_mode("pvp")
    try:
        rows = {r["station_id"]: r["level"] for r in levels_svc.list_levels(db, user.id, stations)}
        assert rows["stash"] == 1
        profile_svc.update_profile(db, user, {"game_edition": "eod"}, stations)
        rows = {r["station_id"]: r["level"] for r in levels_svc.list_levels(db, user.id, stations)}
        assert rows["stash"] == 4
        stored = {(r.station_id, r.level) for r in db.query(TarkovUserHideoutLevel).all()}
        assert ("stash", 4) in stored
        still = {r["station_id"]: r["level"] for r in levels_svc.set_level(db, user, stations, "stash", 3)}
        assert still["stash"] == 4
        profile_svc.update_profile(db, user, {"game_edition": "standard"}, stations)
        kept = {r["station_id"]: r["level"] for r in levels_svc.list_levels(db, user.id, stations)}
        assert kept["stash"] == 4
    finally:
        reset_game_mode(token)


def test_pve_profile_separate() -> None:
    db = _session()
    user = _user(db, "a")
    pvp = use_game_mode("pvp")
    try:
        profile_svc.update_profile(db, user, {"pmc_faction": "bear", "game_edition": "eod"}, _stations())
    finally:
        reset_game_mode(pvp)
    pve = use_game_mode("pve")
    try:
        row = profile_svc.get_profile(db, user.id)
        assert row["pmc_faction"] == ""
        assert row["game_edition"] == "standard"
        profile_svc.update_profile(db, user, {"pmc_faction": "usec"}, _stations())
    finally:
        reset_game_mode(pve)
    pvp_row = profile_svc.get_profile(db, user.id, game_mode="pvp")
    assert pvp_row["pmc_faction"] == "bear"
    assert pvp_row["game_edition"] == "eod"


def test_invalid_faction_and_edition() -> None:
    db = _session()
    user = _user(db, "a")
    with pytest.raises(profile_svc.TarkovProfileError, match="阵营"):
        profile_svc.update_profile(db, user, {"pmc_faction": "scav"}, _stations())
    with pytest.raises(profile_svc.TarkovProfileError, match="版本"):
        profile_svc.update_profile(db, user, {"game_edition": "unheard"}, _stations())


def test_profile_openapi_requires_login() -> None:
    from app.main import app

    schema = app.openapi()
    paths = (schema.get("paths") or {}).get("/api/guides/tarkov/profile") or {}
    assert paths.get("get", {}).get("security")
    assert paths.get("put", {}).get("security")


def test_map_filters_defaults_save_normalize_and_user_isolation() -> None:
    from app.services.tarkov import map_filters as filters_svc

    db = _session()
    user_a = _user(db, "map-a")
    user_b = _user(db, "map-b")

    assert filters_svc.get_map_filters(db, user_a.id) == {
        "saved": False,
        "prefs": None,
        "updated_at": None,
    }

    saved = filters_svc.save_map_filters(
        db,
        user_a,
        {
            "style": "tile",
            "showLabels": False,
            "filterGroupsCollapsed": {"extracts": True, "unknown": True},
            "floorsByMap": {"customs": "2"},
        },
    )
    assert saved["saved"] is True
    assert saved["updated_at"] is not None
    assert saved["prefs"]["style"] == "tile"
    assert saved["prefs"]["showLabels"] is False
    assert saved["prefs"]["filterGroupsCollapsed"] == {"extracts": True}
    assert saved["prefs"]["floorsByMap"] == {"customs": "2"}

    # Other user remains isolated.
    assert filters_svc.get_map_filters(db, user_b.id)["saved"] is False

    # Oversized payload raises TarkovMapFiltersError.
    huge_kinds = {f"k{i}": True for i in range(filters_svc.MAX_KINDS + 20)}
    normalized = filters_svc.normalize_map_filters({"hazardKinds": huge_kinds})
    assert len(normalized["hazardKinds"]) == filters_svc.MAX_KINDS

    with pytest.raises(filters_svc.TarkovMapFiltersError):
        huge_map_filters = {
            "floorsByMap": {f"map-{i}-" + "x" * 50: "y" * 64 for i in range(40)},
        }
        # Force > MAX_PREFS_CHARS via monkeypatch.
        orig = filters_svc.MAX_PREFS_CHARS
        filters_svc.MAX_PREFS_CHARS = 100
        try:
            filters_svc.normalize_map_filters(huge_map_filters)
        finally:
            filters_svc.MAX_PREFS_CHARS = orig


def test_account_id_and_manual_prestige_calibration() -> None:
    db = _session()
    user = _user(db, "prestige-u1")
    token = use_game_mode("pvp")
    try:
        out = profile_svc.update_profile(
            db,
            user,
            {"account_id": "12345678", "prestige_level": 4},
            _stations(),
        )
        assert out["account_id"] == "12345678"
        assert out["prestige_level"] == 4
        assert out["prestige_source"] == "manual"
        assert out["prestige_observed_at"] is not None

        # Manual calibration can also lower prestige level.
        lowered = profile_svc.update_profile(db, user, {"prestige_level": 2}, _stations())
        assert lowered["prestige_level"] == 2
        assert lowered["prestige_source"] == "manual"

        with pytest.raises(profile_svc.TarkovProfileError, match="账号 ID"):
            profile_svc.update_profile(db, user, {"account_id": "abc-123"}, _stations())
        with pytest.raises(profile_svc.TarkovProfileError, match="转生次数"):
            profile_svc.update_profile(db, user, {"prestige_level": 7}, _stations())
        with pytest.raises(profile_svc.TarkovProfileError, match="转生次数"):
            profile_svc.update_profile(db, user, {"prestige_level": True}, _stations())
    finally:
        reset_game_mode(token)


def test_peer_prestige_observations_rules_and_isolation() -> None:
    from datetime import datetime, timedelta

    db = _session()
    reporter = _user(db, "reporter")
    teammate = _user(db, "teammate")
    now = datetime(2026, 12, 30, 18, 0, 0)
    older = (now - timedelta(hours=2)).isoformat(sep=" ", timespec="seconds")
    newer = (now - timedelta(minutes=15)).isoformat(sep=" ", timespec="seconds")
    future = (now + timedelta(minutes=25)).isoformat(sep=" ", timespec="seconds")

    pvp = use_game_mode("pvp")
    try:
        profile_svc.update_profile(db, reporter, {"account_id": "10001"}, _stations())
        profile_svc.update_profile(db, teammate, {"account_id": "20002"}, _stations())
        db.flush()

        # Initial peer log upgrades teammate from 0 -> 2.
        res1 = profile_svc.apply_peer_prestige_observations(
            db,
            reporter,
            [
                {"aid": "20002", "prestige_level": 2, "observed_at": older},
                {"aid": "10001", "prestige_level": 5, "observed_at": newer},  # self ignored
                {"aid": "bad-aid", "prestige_level": 3, "observed_at": newer},
                {"aid": "20002", "prestige_level": 9, "observed_at": newer},  # out of range
                {"aid": "20002", "prestige_level": 6, "observed_at": future},  # future skew
            ],
            now=now,
        )
        assert res1 == {"received": 5, "matched": 1, "updated": 1, "skipped": 1, "ignored": 3}
        t_row = profile_svc.get_profile(db, teammate.id)
        assert t_row["prestige_level"] == 2
        assert t_row["prestige_source"] == "peer_log"
        r_row = profile_svc.get_profile(db, reporter.id)
        assert r_row["prestige_level"] == 0

        # Higher level with older timestamp must NOT overwrite.
        res2 = profile_svc.apply_peer_prestige_observations(
            db,
            reporter,
            [{"aid": "20002", "prestige_level": 4, "observed_at": (now - timedelta(hours=3)).isoformat(sep=" ")}],
            now=now,
        )
        assert res2["updated"] == 0
        assert res2["skipped"] == 1
        assert profile_svc.get_profile(db, teammate.id)["prestige_level"] == 2

        # Newer timestamp with lower level must NOT downgrade.
        res3 = profile_svc.apply_peer_prestige_observations(
            db,
            reporter,
            [{"aid": "20002", "prestige_level": 1, "observed_at": newer}],
            now=now,
        )
        assert res3["updated"] == 0
        assert res3["skipped"] == 1
        assert profile_svc.get_profile(db, teammate.id)["prestige_level"] == 2

        # Newer timestamp with higher level upgrades.
        res4 = profile_svc.apply_peer_prestige_observations(
            db,
            reporter,
            [
                {"aid": "20002", "prestige_level": 3, "observed_at": older},
                {"aid": "20002", "prestige_level": 5, "observed_at": newer},
            ],
            now=now,
        )
        assert res4["updated"] == 1
        assert profile_svc.get_profile(db, teammate.id)["prestige_level"] == 5
    finally:
        reset_game_mode(pvp)

    # PvE mode is isolated.
    pve = use_game_mode("pve")
    try:
        profile_svc.update_profile(db, teammate, {"account_id": "20002"}, _stations())
        db.flush()
        assert profile_svc.get_profile(db, teammate.id)["prestige_level"] == 0
    finally:
        reset_game_mode(pve)


def test_peer_observations_openapi_requires_login() -> None:
    from app.main import app

    schema = app.openapi()
    paths = (schema.get("paths") or {}).get("/api/guides/tarkov/prestige/observations") or {}
    assert paths.get("post", {}).get("security")
