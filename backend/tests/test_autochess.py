"""战鸽自走棋 API、异步 PVP 匹配、权威计分与权限/开关测试。"""

from __future__ import annotations

from pathlib import Path

import pytest
from alembic import command
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

from app.api.autochess import router as autochess_router
from app.core.database import Base, get_db
from app.core.migrate import _alembic_config
from app.core.rate_limit import platform_limiter
from app.core.security import create_user_access_token, hash_password
from app.models.autochess import AutochessRound, AutochessSnapshot
from app.models.member import Member
from app.models.user import User, UserRole
from app.services.autochess.service import _pick_opponent
from app.services.platform_features import invalidate_feature_cache, save_feature_flags


def _build_client(tmp_path: Path):
    db_path = tmp_path / "autochess.sqlite"
    engine = create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    app = FastAPI()
    app.include_router(autochess_router, prefix="/api")

    def _override_db():
        db = SessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override_db
    client = TestClient(app)
    return client, SessionLocal, engine


def _create_user_token(
    SessionLocal, username: str, display_name: str, avatar_url: str | None = None
) -> tuple[int, str]:
    with SessionLocal() as db:
        u = User(
            username=username,
            display_name=display_name,
            password_hash=hash_password("pass123456"),
            role=UserRole.user,
            email_verified=True,
        )
        db.add(u)
        db.flush()
        db.add(Member(nickname=display_name, user_id=u.id, avatar_url=avatar_url))
        db.commit()
        token = create_user_access_token(u)
        return u.id, token


def test_autochess_requires_auth_and_respects_feature_toggle(tmp_path: Path) -> None:
    platform_limiter.reset()
    client, SessionLocal, engine = _build_client(tmp_path)
    try:
        # Anonymous rejected with 401
        r_anon = client.get("/api/autochess/leaderboard")
        assert r_anon.status_code == 401

        _, token = _create_user_token(SessionLocal, "alice", "爱丽丝")
        headers = {"Authorization": f"Bearer {token}"}

        # Enabled by default
        r_ok = client.get("/api/autochess/leaderboard", headers=headers)
        assert r_ok.status_code == 200
        assert r_ok.json() == {"version": "v0.2", "available_versions": ["v0.2"], "items": []}

        # Master toggle off -> 403
        with SessionLocal() as db:
            save_feature_flags(db, {"guides.autochess": False})
        r_off = client.get("/api/autochess/leaderboard", headers=headers)
        assert r_off.status_code == 403
    finally:
        invalidate_feature_cache()
        engine.dispose()


def test_autochess_full_run_async_pvp_and_authoritative_leaderboard(tmp_path: Path) -> None:
    platform_limiter.reset()
    invalidate_feature_cache()
    client, SessionLocal, engine = _build_client(tmp_path)
    try:
        _, token_a = _create_user_token(SessionLocal, "p1", "蛋蛋本人", "/uploads/avatars/1.jpg")
        _, token_b = _create_user_token(SessionLocal, "p2", "吴老板本人", "/uploads/avatars/2.jpg")
        h_a = {"Authorization": f"Bearer {token_a}"}
        h_b = {"Authorization": f"Bearer {token_b}"}

        # Start run for player A (idempotent on same run_id)
        r_start = client.post(
            "/api/autochess/runs",
            headers=h_a,
            json={"run_id": "run_a_1", "initial_state": {"round": 1, "gold": 12}},
        )
        assert r_start.status_code == 200
        assert r_start.json()["run_id"] == "run_a_1"

        r_start_dup = client.post("/api/autochess/runs", headers=h_a, json={"run_id": "run_a_1"})
        assert r_start_dup.status_code == 200
        assert r_start_dup.json()["run_id"] == "run_a_1"

        # Active run retrieval & state save
        r_save = client.put(
            "/api/autochess/runs/run_a_1/state",
            headers=h_a,
            json={
                "round_reached": 4,
                "hp_remaining": 86,
                "cleared": False,
                "is_endless": False,
                "state": {"round": 4, "hp": 86, "gold": 25},
            },
        )
        assert r_save.status_code == 200
        r_active = client.get("/api/autochess/runs/active", headers=h_a)
        assert r_active.status_code == 200
        assert r_active.json()["run"]["active_state"]["round"] == 4

        board_a = [
            {"uid": "u1", "unitId": "dandan", "star": 2, "col": 5, "row": 3, "equipmentIds": ["warmogs_armor"]},
            {"uid": "u2", "unitId": "bingbing", "star": 1, "col": 1, "row": 2, "equipmentIds": ["sword"]},
        ]

        # Cold-start match for A at round 4 -> no other snapshot yet -> PVE fallback + stores A's snapshot
        r_match_a = client.post(
            "/api/autochess/match",
            headers=h_a,
            json={
                "run_id": "run_a_1",
                "round_num": 4,
                "power_rating": 520,
                "board": board_a,
                "items": ["pigeon_fund"],
            },
        )
        assert r_match_a.status_code == 200
        match_a = r_match_a.json()
        assert match_a["source"] == "pve"
        assert match_a["seed"] > 0

        # Player B starts run and matches at round 4 -> matches A's real snapshot (never own run)
        r_start_b = client.post("/api/autochess/runs", headers=h_b, json={"run_id": "run_b_1"})
        assert r_start_b.status_code == 200

        board_b = [{"uid": "b1", "unitId": "wulaoban", "star": 2, "col": 1, "row": 3, "equipmentIds": ["deathblade"]}]
        r_match_b = client.post(
            "/api/autochess/match",
            headers=h_b,
            json={
                "run_id": "run_b_1",
                "round_num": 4,
                "power_rating": 500,
                "board": board_b,
                "items": ["late_night_ramen"],
            },
        )
        assert r_match_b.status_code == 200
        match_b = r_match_b.json()
        assert match_b["source"] == "pvp"
        assert match_b["opponent_name"] == "蛋蛋本人"
        assert match_b["opponent_avatar_url"] == "/uploads/avatars/1.jpg"
        assert len(match_b["board"]) == 2
        snap_id_a = match_b["snapshot_id"]
        assert snap_id_a is not None

        # Finish B reporting enemy (defender A) won -> increments defender_wins, computes authoritative score
        # Note: cleared=True on round 12 MUST be rejected by server (requires round >= 20)
        r_fin_b = client.post(
            "/api/autochess/runs/run_b_1/finish",
            headers=h_b,
            json={
                "round_reached": 12,
                "hp_remaining": 0,
                "cleared": True,
                "is_endless": True,
                "final_board": board_b,
                "final_items": ["late_night_ramen"],
                "last_snapshot_id": snap_id_a,
                "last_battle_winner": "enemy",
            },
        )
        assert r_fin_b.status_code == 200
        fin_b = r_fin_b.json()
        assert fin_b["cleared"] is False
        assert fin_b["is_endless"] is False
        assert fin_b["score"] == 12 * 100

        with SessionLocal() as db:
            snap_row = db.query(AutochessSnapshot).filter(AutochessSnapshot.id == snap_id_a).one()
            assert snap_row.defender_wins == 1

        # Finish A with genuine R20 clear + 40 HP -> 1000 + 2000 + 200 = 3200
        r_fin_a = client.post(
            "/api/autochess/runs/run_a_1/finish",
            headers=h_a,
            json={
                "round_reached": 20,
                "hp_remaining": 40,
                "cleared": True,
                "is_endless": False,
                "final_board": board_a,
                "final_items": ["pigeon_fund"],
            },
        )
        assert r_fin_a.status_code == 200
        assert r_fin_a.json()["score"] == 3200

        # Idempotent second finish call returns same score without error
        r_fin_a_again = client.post(
            "/api/autochess/runs/run_a_1/finish",
            headers=h_a,
            json={
                "round_reached": 99,
                "hp_remaining": 500,
                "cleared": True,
                "is_endless": True,
                "final_board": [],
                "final_items": [],
            },
        )
        assert r_fin_a_again.status_code == 200
        assert r_fin_a_again.json()["score"] == 3200

        # Leaderboard ordered by score desc & run detail inspection works across logged-in users
        r_lb = client.get("/api/autochess/leaderboard", headers=h_b)
        assert r_lb.status_code == 200
        lb_items = r_lb.json()["items"]
        assert [row["run_id"] for row in lb_items] == ["run_a_1", "run_b_1"]
        assert lb_items[0]["score"] == 3200
        assert lb_items[0]["rank"] == 1

        r_detail = client.get("/api/autochess/runs/run_a_1", headers=h_b)
        assert r_detail.status_code == 200
        detail = r_detail.json()
        assert detail["display_name"] == "蛋蛋本人"
        assert detail["final_items"] == ["pigeon_fund"]
        assert len(detail["final_board"]) == 2
    finally:
        engine.dispose()


def test_autochess_alembic_migration_creates_tables_cleanly(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "migrated.sqlite"
    url = f"sqlite:///{db_path}"
    engine = create_engine(url)
    try:
        # SQLite starts from Base.metadata.create_all and stamps prior revision, then tests 20261208_0139 up/down/up
        Base.metadata.create_all(bind=engine)
        with engine.begin() as conn:
            conn.exec_driver_sql("DROP TABLE IF EXISTS autochess_rounds")
            conn.exec_driver_sql("DROP TABLE IF EXISTS autochess_snapshots")
            conn.exec_driver_sql("DROP TABLE IF EXISTS autochess_runs")

        monkeypatch.setenv("DATABASE_URL", url)
        from app.core.config import get_settings

        get_settings.cache_clear()
        cfg = _alembic_config()
        command.stamp(cfg, "20261204_0138")
        command.upgrade(cfg, "head")

        with engine.connect() as conn:
            tables = {
                row[0] for row in conn.exec_driver_sql("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
            }
            assert "autochess_rounds" in tables
            assert "autochess_runs" in tables
            assert "autochess_snapshots" in tables
            ddl_runs = conn.exec_driver_sql(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'autochess_runs'"
            ).scalar_one()
            ddl_snaps = conn.exec_driver_sql(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'autochess_snapshots'"
            ).scalar_one()
            assert "AUTOINCREMENT" in ddl_runs
            assert "AUTOINCREMENT" in ddl_snaps
            assert "revision" in {row[1] for row in conn.exec_driver_sql("PRAGMA table_info(autochess_runs)")}
            assert "game_version" in {row[1] for row in conn.exec_driver_sql("PRAGMA table_info(autochess_runs)")}
            assert "pool_version" in {row[1] for row in conn.exec_driver_sql("PRAGMA table_info(autochess_snapshots)")}
            snap_indexes = {row[1] for row in conn.exec_driver_sql("PRAGMA index_list(autochess_snapshots)")}
            assert "ix_autochess_snapshots_pool_round_power" in snap_indexes

        command.downgrade(cfg, "20261215_0142")
        with engine.connect() as conn:
            assert "game_version" not in {row[1] for row in conn.exec_driver_sql("PRAGMA table_info(autochess_runs)")}
        command.downgrade(cfg, "20261214_0141")
        with engine.connect() as conn:
            assert "pool_version" not in {
                row[1] for row in conn.exec_driver_sql("PRAGMA table_info(autochess_snapshots)")
            }
        command.downgrade(cfg, "20261214_0140")
        with engine.connect() as conn:
            assert "revision" not in {row[1] for row in conn.exec_driver_sql("PRAGMA table_info(autochess_runs)")}
        command.downgrade(cfg, "20261208_0139")
        with engine.connect() as conn:
            assert not conn.exec_driver_sql("SELECT 1 FROM sqlite_master WHERE name='autochess_rounds'").first()
            assert "combat_context_json" not in {
                r[1] for r in conn.exec_driver_sql("PRAGMA table_info(autochess_snapshots)")
            }
        command.upgrade(cfg, "head")
        command.downgrade(cfg, "20261204_0138")
        command.upgrade(cfg, "head")
    finally:
        engine.dispose()


def test_fixed_opponent_round_trip_and_final_board(tmp_path: Path) -> None:
    client, sessions, engine = _build_client(tmp_path)
    try:

        def start(name):
            _, token = _create_user_token(sessions, name, name)
            headers = {"Authorization": f"Bearer {token}"}
            assert client.post("/api/autochess/runs", headers=headers, json={"run_id": name}).is_success
            return headers

        a, b = start("one"), start("two")
        base = {"round_num": 4, "power_rating": 240, "action": "lock"}
        board = [
            {
                "uid": "x",
                "unitId": "mihoyo_traveler",
                "col": 5,
                "row": 2,
                "star": 2,
                "equipmentIds": ["sig_traveler+3"],
                "constellation": 3,
                "growthStacks": 8,
                "buffs": {"critChance": 0.2, "adPct": 0.5, "apPct": 0.5, "maxHpPct": -0.5, "ironDiscipline": 1},
            }
        ]
        context = {
            "freeMarketMod": {"ad": 30, "armorPenPct": -0.18},
            "extraBuffs": [{"damageDealtPct": 0.2}],
            "versionAnswerUid": "x",
            "gold": 42,
        }

        def match(headers, name, **kw):
            response = client.post("/api/autochess/match", headers=headers, json={**base, "run_id": name, **kw})
            assert response.status_code == 200, response.text
            return response.json()

        first = match(a, "one", board=board)
        assert first["source"] == "pve"
        with sessions() as db:
            assert db.query(AutochessSnapshot).count() == 0
        board[0]["row"] = 4
        saved = {
            "round_reached": 4,
            "hp_remaining": 84,
            "state": {"version": 4, "phase": "battle", "round": 4, "board": board},
        }
        assert (
            match(
                a,
                "one",
                action="start",
                board=board,
                combat_context={**context, "positions": ["private"]},
                battle_save=saved,
            )
            == first
        )
        assert client.get("/api/autochess/runs/active", headers=a).json()["run"]["active_state"] == saved["state"]
        second = match(b, "two")
        assert len(second["board"]) == 1
        assert second["board"][0]["uid"] == board[0]["uid"]
        assert second["board"][0]["buffs"]["critChance"] == 0.2
        assert second["board"][0]["buffs"]["adPct"] == 0.5
        assert second["board"][0]["buffs"]["maxHpPct"] == -0.5
        assert second["board"][0]["buffs"]["ironDiscipline"] == 1
        assert second["combat_context"]["versionAnswerUid"] == "x"
        assert second["combat_context"]["gold"] == 42
        assert second["combat_context"]["freeMarketMod"]["armorPenPct"] == -0.18
        assert second["combat_context"]["extraBuffs"][0]["damageDealtPct"] == 0.2
        assert "positions" not in second["combat_context"]
        assert match(b, "two", action="start", board=board, power_rating=510) == second
        assert match(a, "one", power_rating=1000) == first
        assert match(a, "one", action="start", board=board, battle_save=saved) == first
        late = client.put(
            "/api/autochess/runs/one/state", headers=a, json={**saved, "state": {**saved["state"], "phase": "prep"}}
        )
        assert late.status_code == 409
        changed = {**saved, "state": {**saved["state"], "gold": 20}}
        response = client.post(
            "/api/autochess/match",
            headers=a,
            json={**base, "run_id": "one", "action": "start", "board": board, "battle_save": changed},
        )
        assert response.status_code == 409
        assert match(a, "one", action="start", board=[{**board[0], "row": 2}]) == first
        assert match(b, "two") == second
        boss = match(b, "two", round_num=5, action="start", board=board)
        assert boss["source"] == "pve" and match(b, "two", round_num=5) == boss
        result = {"round_num": 4, "winner": "ally"}
        for _ in range(2):
            response = client.put(
                "/api/autochess/runs/two/state",
                headers=b,
                json={**saved, "round_reached": 5, "round_results": [result]},
            )
            assert response.is_success
        with sessions() as db:
            assert db.query(AutochessSnapshot).count() == 2
            assert db.query(AutochessSnapshot).filter_by(run_id="one").one().defender_losses == 1
            assert db.query(AutochessRound).count() == 3
        assert client.post(
            "/api/autochess/runs/one/finish",
            headers=a,
            json={"round_reached": 4, "hp_remaining": 0, "final_board": board, "final_context": context},
        ).is_success
        detail = client.get("/api/autochess/runs/one", headers=b).json()
        assert detail["final_board"][0]["buffs"]["ironDiscipline"] == 1
        assert detail["final_context"] == second["combat_context"]
    finally:
        engine.dispose()


def test_endless_mirror_preserves_all_items_and_actual_progress_without_extra_score(tmp_path: Path) -> None:
    client, sessions, engine = _build_client(tmp_path)
    try:
        _, token = _create_user_token(sessions, "endless", "长局")
        headers = {"Authorization": f"Bearer {token}"}
        board = [
            {
                "uid": f"u{i}",
                "unitId": "wol_squire",
                "col": 1 + i % 5,
                "row": 1 + i // 5,
                "star": 2,
                "growthStacks": 1001,
            }
            for i in range(17)
        ]
        items = ["pigeon_fund"] * 66
        for key in ("endless1", "endless2"):
            assert client.post("/api/autochess/runs", headers=headers, json={"run_id": key}).is_success
            r = client.post(
                "/api/autochess/match",
                headers=headers,
                json={"run_id": key, "round_num": 201, "power_rating": 14000, "board": board, "items": items},
            )
            assert r.is_success
        assert r.json()["items"] == items
        assert len(r.json()["board"]) == 17 and r.json()["board"][0]["growthStacks"] == 1001
        data = {"round_reached": 201, "hp_remaining": 520, "cleared": True, "is_endless": True}
        assert (
            client.put(
                "/api/autochess/runs/endless2/state", headers=headers, json={**data, "state": {"round": 201}}
            ).json()["round_reached"]
            == 201
        )
        finish = client.post(
            "/api/autochess/runs/endless2/finish",
            headers=headers,
            json={**data, "final_board": board, "final_items": items},
        )
        assert finish.json()["score"] == 23500
        detail = client.get("/api/autochess/runs/endless2", headers=headers).json()
        assert (detail["round_reached"], detail["hp_remaining"], detail["final_items"]) == (201, 520, items)
    finally:
        engine.dispose()


def test_adaptive_power_band_matchmaking_prefers_band_and_other_users(tmp_path: Path) -> None:
    """验证自适应相对战力带匹配（±12%紧带 / ±25%宽带 / 兜底最近3份 / 优先异玩家镜像）。"""
    _, SessionLocal, engine = _build_client(tmp_path)
    try:
        uid_self, _ = _create_user_token(SessionLocal, "self_u", "本人")
        uid_other, _ = _create_user_token(SessionLocal, "other_u", "群友")
        board = [{"uid": "u1", "unitId": "dandan", "star": 2, "col": 5, "row": 3, "equipmentIds": []}]

        with SessionLocal() as db:
            # 1) Tight band (±12% of 2000 = ±240) excludes extreme outliers (500, 4500) and prefers other user over self
            db.add_all(
                [
                    AutochessSnapshot(
                        run_id="r_self_tight",
                        user_id=uid_self,
                        round_num=8,
                        power_rating=2010,
                        board_json=board,
                        items_json=[],
                    ),
                    AutochessSnapshot(
                        run_id="r_other_tight",
                        user_id=uid_other,
                        round_num=8,
                        power_rating=2120,
                        board_json=board,
                        items_json=[],
                    ),
                    AutochessSnapshot(
                        run_id="r_extreme_low",
                        user_id=uid_other,
                        round_num=8,
                        power_rating=500,
                        board_json=board,
                        items_json=[],
                    ),
                    AutochessSnapshot(
                        run_id="r_extreme_high",
                        user_id=uid_other,
                        round_num=8,
                        power_rating=4500,
                        board_json=board,
                        items_json=[],
                    ),
                ]
            )
            db.commit()

            for _ in range(15):
                picked = _pick_opponent(db, "r_current", 8, 2000, user_id=uid_self)
                assert picked is not None
                assert picked["user_id"] == uid_other
                assert picked["power_rating"] == 2120

            # 2) Wide band (±25% of 2000 = ±500) kicks in when tight band is empty
            db.add_all(
                [
                    AutochessSnapshot(
                        run_id="r_wide",
                        user_id=uid_other,
                        round_num=9,
                        power_rating=2420,
                        board_json=board,
                        items_json=[],
                    ),
                    AutochessSnapshot(
                        run_id="r_far",
                        user_id=uid_other,
                        round_num=9,
                        power_rating=3800,
                        board_json=board,
                        items_json=[],
                    ),
                ]
            )
            db.commit()
            for _ in range(10):
                picked_w = _pick_opponent(db, "r_current", 9, 2000, user_id=uid_self)
                assert picked_w is not None
                assert picked_w["power_rating"] == 2420

            # 3) Fallback nearest-3 when all candidates are outside ±25%, and PVE rounds return None
            db.add(
                AutochessSnapshot(
                    run_id="r_only_far",
                    user_id=uid_other,
                    round_num=11,
                    power_rating=5000,
                    board_json=board,
                    items_json=[],
                )
            )
            db.commit()
            picked_fb = _pick_opponent(db, "r_current", 11, 2000, user_id=uid_self)
            assert picked_fb is not None
            assert picked_fb["power_rating"] == 5000
            assert _pick_opponent(db, "r_current", 10, 2000, user_id=uid_self) is None
    finally:
        engine.dispose()


@pytest.fixture
def active_player(tmp_path):
    platform_limiter.reset()
    invalidate_feature_cache()
    client, sessions, engine = _build_client(tmp_path)
    try:
        _, token = _create_user_token(sessions, "pilot", "领航员")
        client.headers["Authorization"] = f"Bearer {token}"
        assert client.post("/api/autochess/runs", json={"run_id": "test"}).status_code == 200
        yield client
    finally:
        client.close()
        engine.dispose()
        invalidate_feature_cache()


_STATE = "/api/autochess/runs/test/state"
_MATCH = "/api/autochess/match"
_FINISH = "/api/autochess/runs/test/finish"
_ACTIVE = "/api/autochess/runs/active"


def _save(number, phase, previous, revision, **changes):
    state = {"version": 4, "phase": phase, "round": number, "gold": 12, **changes}
    return {
        "expected_revision": previous,
        "revision": revision,
        "round_reached": number,
        "hp_remaining": 75,
        "cleared": state.get("cleared", False),
        "state": state,
    }


def _battle_request(save):
    return {
        "run_id": "test",
        "round_num": save["round_reached"],
        "action": "start",
        "power_rating": 120,
        "board": [{"uid": "a", "unitId": "gongan_rookie", "star": 1, "col": 4, "row": 3}],
        "battle_save": save,
    }


@pytest.mark.parametrize("number", [1, 2, 5, 10, 15, 20, 25])
def test_autochess_same_checkpoint_replay_is_safe_and_other_tab_cannot_replace_it(active_player, number):
    client = active_player
    initial = _save(number, "prep", None, "a" * 32)
    assert client.put(_STATE, json=initial).is_success
    checkpoint = _save(number, "battle", "a" * 32, "b" * 32)
    start = client.post(_MATCH, json=_battle_request(checkpoint))
    assert start.status_code == 200
    replay = client.post(_MATCH, json=_battle_request(checkpoint))
    assert replay.status_code == 200 and replay.json() == start.json()
    for expected in (None, "a" * 32, "b" * 32):
        other = _save(number, "battle", expected, "c" * 32, gold=4)
        assert client.post(_MATCH, json=_battle_request(other)).status_code == 409
        late = _save(number, "prep", expected, "d" * 32, gold=3)
        assert client.put(_STATE, json=late).status_code == 409
    current = client.get(_ACTIVE).json()["run"]
    assert current["revision"] == "b" * 32
    assert current["active_state"] == checkpoint["state"]


@pytest.mark.parametrize("number", [10, 15, 20, 25])
def test_milestone_cannot_revert_to_prep_or_battle_even_for_unversioned_saves(active_player, number):
    client = active_player
    checkpoint = _save(number, "battle", None, None)
    assert client.post(_MATCH, json=_battle_request(checkpoint)).is_success
    assert client.post(_MATCH, json=_battle_request(_save(number, "battle", None, None, gold=1))).status_code == 409
    reward = _save(number, "reward", None, None, cleared=number >= 20)
    assert client.put(_STATE, json=reward).is_success
    assert client.put(_STATE, json=_save(number, "prep", None, None)).status_code == 409
    assert client.post(_MATCH, json=_battle_request(checkpoint)).status_code == 409
    assert client.get(_ACTIVE).json()["run"]["active_state"] == reward["state"]


@pytest.mark.parametrize(("winner", "counter"), [("enemy", "totalLosses"), ("draw", "totalDraws")])
@pytest.mark.parametrize("save_prep", [True, False])
def test_boss_retry_retains_seed_but_old_preparation_cannot_erase_new_attempt(
    active_player, winner, counter, save_prep
):
    client = active_player
    lock = client.post(_MATCH, json={"action": "lock", "run_id": "test", "round_num": 20, "power_rating": 400}).json()
    state = {"roundLock": {"seed": lock["seed"]}, counter: 1}
    first = _save(20, "battle", None, "a" * 32, **state)
    assert client.post(_MATCH, json=_battle_request(first)).is_success
    result = {**state, counter: 2, "lastBattle": {"winner": winner, "seed": lock["seed"]}}
    prep = _save(20, "prep", "a" * 32, "b" * 32, **result)
    if save_prep:
        assert client.put(_STATE, json=prep).is_success
    second = _save(20, "battle", ("b" if save_prep else "a") * 32, "c" * 32, **result)
    retry = client.post(_MATCH, json=_battle_request(second))
    assert retry.status_code == 200 and retry.json()["seed"] == lock["seed"]
    assert client.put(_STATE, json=prep).status_code == 409
    assert client.put(_STATE, json={**prep, "expected_revision": "c" * 32, "revision": "d" * 32}).status_code == 409
    reward = _save(20, "reward", "c" * 32, "d" * 32, cleared=True)
    assert client.put(_STATE, json=reward).is_success
    assert client.put(_STATE, json=_save(20, "endless_choice", "d" * 32, "e" * 32, cleared=True)).is_success
    assert client.put(_STATE, json=_save(20, "reward", "e" * 32, "f" * 32, cleared=True)).status_code == 409
    assert client.put(_STATE, json=_save(21, "prep", "e" * 32, "f" * 32, cleared=True)).is_success


def test_older_tab_cannot_replace_same_round_or_finish_newer_preparation(active_player):
    client = active_player
    payload = _save(2, "prep", None, "a" * 32, gold=10)
    assert client.put(_STATE, json=payload).is_success
    assert client.put(_STATE, json=payload).is_success
    assert client.put(_STATE, json=_save(2, "prep", None, "a" * 32, gold=11)).status_code == 409
    assert client.put(_STATE, json=_save(2, "prep", None, None)).status_code == 409
    assert client.put(_STATE, json=_save(2, "prep", "a" * 32, "b" * 32, gold=8)).is_success
    assert client.put(_STATE, json=_save(2, "prep", "a" * 32, "c" * 32, gold=9)).status_code == 409
    finish = {"round_reached": 2, "hp_remaining": 0, "expected_revision": "a" * 32}
    assert client.post(_FINISH, json=finish).status_code == 409
    assert client.get(_ACTIVE).json()["run"]["active_state"]["gold"] == 8
    finish["expected_revision"] = "b" * 32
    assert client.post(_FINISH, json=finish).is_success
    assert client.post(_FINISH, json=finish).json()["score"] == 200


def test_automatic_start_resumes_another_tabs_new_game_without_abandoning_it(active_player):
    client = active_player
    saved = _save(2, "prep", None, "a" * 32, gold=6)
    assert client.put(_STATE, json=saved).is_success
    auto = {"resume_if_active": True, "abandon_previous": False, "initial_state": {"round": 1, "gold": 12}}
    resumed = client.post("/api/autochess/runs", json=auto).json()
    assert resumed["run_id"] == "test"
    assert resumed["active_state"] == saved["state"]
    assert resumed["revision"] == saved["revision"]
    manual = client.post("/api/autochess/runs", json={"abandon_previous": True}).json()
    assert manual["run_id"] != "test"
    assert client.get(_ACTIVE).json()["run"]["run_id"] == manual["run_id"]
    assert (
        client.post(
            _FINISH, json={"round_reached": 2, "hp_remaining": 0, "expected_revision": saved["revision"]}
        ).status_code
        == 409
    )


@pytest.mark.parametrize(("errno", "conflicts", "expected"), [(1020, 1, 200), (1213, 1, 200), (1020, 2, 409)])
def test_autochess_mariadb_write_conflicts_are_retried_once(tmp_path, errno, conflicts, expected):
    client, sessions, engine = _build_client(tmp_path)
    try:
        _, token = _create_user_token(sessions, "pilot", "领航员")
        client.headers["Authorization"] = f"Bearer {token}"
        client.post("/api/autochess/runs", json={"run_id": "test"}).raise_for_status()

        @event.listens_for(engine, "before_cursor_execute")
        def simulate_contention(conn, cursor, statement, parameters, context, executemany):
            nonlocal conflicts
            if conflicts and statement.startswith("UPDATE autochess_runs SET"):
                conflicts -= 1
                raise OperationalError(statement, parameters, RuntimeError(errno, "fixture"))

        saved = _save(1, "prep", None, "a" * 32, gold=6)
        assert client.put(_STATE, json=saved).status_code == expected
        current = client.get(_ACTIVE).json()["run"]
        assert current["revision"] == (saved["revision"] if expected == 200 else None)
        assert current["active_state"] == (saved["state"] if expected == 200 else None)
    finally:
        client.close()
        engine.dispose()


def test_v5_pool_version_isolation_and_node_kind_pvp_routing(tmp_path: Path) -> None:
    platform_limiter.reset()
    invalidate_feature_cache()
    client, sessions, engine = _build_client(tmp_path)
    try:
        _, token_v4 = _create_user_token(sessions, "v4p", "V4玩家")
        _, token_v5a = _create_user_token(sessions, "v5a", "V5甲")
        _, token_v5b = _create_user_token(sessions, "v5b", "V5乙")
        h_v4 = {"Authorization": f"Bearer {token_v4}"}
        h_v5a = {"Authorization": f"Bearer {token_v5a}"}
        h_v5b = {"Authorization": f"Bearer {token_v5b}"}

        for hdr, rid in ((h_v4, "run_v4"), (h_v5a, "run_v5a"), (h_v5b, "run_v5b")):
            assert client.post("/api/autochess/runs", headers=hdr, json={"run_id": rid}).status_code == 200

        board = [{"uid": "u1", "unitId": "dandan", "star": 2, "col": 5, "row": 3, "equipmentIds": []}]

        # 1) Legacy V4 publishes round 4 to pool_version=1
        assert (
            client.post(
                "/api/autochess/match",
                headers=h_v4,
                json={"run_id": "run_v4", "round_num": 4, "power_rating": 450, "board": board, "items": []},
            ).status_code
            == 200
        )

        # 2) V5a asks for battle_pvp on battlesFought=4 (with totalSteps=5 after a shop node) in pool_version=2:
        # must NOT match V4's pool_version=1 snapshot -> PVE cold start, and rejects mismatched round_num != battlesFought
        r_mismatch = client.post(
            "/api/autochess/match",
            headers=h_v5a,
            json={
                "run_id": "run_v5a",
                "round_num": 5,
                "node_kind": "battle_pvp",
                "pool_version": 2,
                "power_rating": 450,
                "board": board,
                "items": [],
                "battle_save": {
                    "round_reached": 5,
                    "hp_remaining": 90,
                    "act": 1,
                    "state": {"version": 5, "phase": "battle", "round": 5, "totalSteps": 5, "battlesFought": 4},
                },
            },
        )
        assert r_mismatch.status_code == 422

        r_v5a_lock = client.post(
            "/api/autochess/match",
            headers=h_v5a,
            json={
                "action": "lock",
                "run_id": "run_v5a",
                "round_num": 4,
                "node_kind": "battle_pvp",
                "pool_version": 2,
                "power_rating": 450,
            },
        )
        assert r_v5a_lock.status_code == 200 and r_v5a_lock.json()["source"] == "pve"

        r_v5a_start = client.post(
            "/api/autochess/match",
            headers=h_v5a,
            json={
                "action": "start",
                "run_id": "run_v5a",
                "round_num": 4,
                "node_kind": "battle_pvp",
                "pool_version": 2,
                "power_rating": 450,
                "board": board,
                "items": ["pigeon_fund"],
                "battle_save": {
                    "round_reached": 5,
                    "hp_remaining": 90,
                    "act": 1,
                    "revision": "1" * 32,
                    "state": {
                        "version": 5,
                        "phase": "battle",
                        "round": 5,
                        "totalSteps": 5,
                        "battlesFought": 4,
                        "act": 1,
                    },
                },
            },
        )
        assert r_v5a_start.status_code == 200

        # 3) V5b matching at round_num=4 in pool_version=2 matches V5a; matching at round_num=5 with node_kind="battle_pvp"
        # ALSO runs PVP (ignoring V4 _is_pve(5)), whereas "battle_elite" / "boss" on round_num=6 stay PVE & never publish.
        r_v5b_pvp4 = client.post(
            "/api/autochess/match",
            headers=h_v5b,
            json={
                "action": "lock",
                "run_id": "run_v5b",
                "round_num": 4,
                "node_kind": "battle_pvp",
                "pool_version": 2,
                "power_rating": 450,
            },
        )
        assert r_v5b_pvp4.status_code == 200
        assert r_v5b_pvp4.json()["source"] == "pvp"
        assert r_v5b_pvp4.json()["opponent_name"] == "V5甲"

        r_v5b_pvp5 = client.post(
            "/api/autochess/match",
            headers=h_v5b,
            json={
                "action": "start",
                "run_id": "run_v5b",
                "round_num": 5,
                "node_kind": "battle_pvp",
                "pool_version": 2,
                "power_rating": 520,
                "board": board,
                "items": [],
            },
        )
        assert r_v5b_pvp5.status_code == 200
        assert (
            client.post(
                "/api/autochess/match",
                headers=h_v5a,
                json={
                    "action": "lock",
                    "run_id": "run_v5a",
                    "round_num": 5,
                    "node_kind": "battle_pvp",
                    "pool_version": 2,
                    "power_rating": 520,
                },
            ).json()["source"]
            == "pvp"
        )

        for non_pvp_round, kind in ((6, "battle_elite"), (7, "boss")):
            r_np = client.post(
                "/api/autochess/match",
                headers=h_v5b,
                json={
                    "action": "start",
                    "run_id": "run_v5b",
                    "round_num": non_pvp_round,
                    "node_kind": kind,
                    "pool_version": 2,
                    "power_rating": 600,
                    "board": board,
                    "items": [],
                },
            )
            assert r_np.status_code == 200 and r_np.json()["source"] == "pve"

        for non_combat in ("shop", "campfire"):
            assert (
                client.post(
                    "/api/autochess/match",
                    headers=h_v5b,
                    json={
                        "action": "lock",
                        "run_id": "run_v5b",
                        "round_num": 8,
                        "node_kind": non_combat,
                        "pool_version": 2,
                        "power_rating": 600,
                    },
                ).status_code
                == 422
            )

        with sessions() as db:
            v2_rounds = {
                s.round_num for s in db.query(AutochessSnapshot).filter(AutochessSnapshot.pool_version == 2).all()
            }
            assert v2_rounds == {4, 5}
    finally:
        engine.dispose()


def test_v5_state_transitions_act_boss_retry_and_shortcut_clear_score(tmp_path: Path) -> None:
    platform_limiter.reset()
    invalidate_feature_cache()
    client, sessions, engine = _build_client(tmp_path)
    try:
        _, token = _create_user_token(sessions, "v5pilot", "V5领航员")
        client.headers["Authorization"] = f"Bearer {token}"
        assert client.post("/api/autochess/runs", json={"run_id": "v5run"}).status_code == 200

        def v5save(step: int, phase: str, prev: str | None, rev: str, **extra):
            act = extra.pop("act", 1)
            battles = extra.pop("battlesFought", step)
            cur_map = extra.pop(
                "currentMap",
                {
                    "act": act,
                    "currentNodeId": f"a{act}_n{step}",
                    "nodes": [
                        {
                            "id": f"a{act}_n{step}",
                            "act": act,
                            "depth": step,
                            "lane": 1,
                            "kind": "battle_pvp",
                            "nextIds": [],
                        }
                    ],
                },
            )
            state = {
                "version": 5,
                "phase": phase,
                "round": step,
                "totalSteps": step,
                "battlesFought": battles,
                "act": act,
                "stage": act,
                "gold": 15,
                "currentMap": cur_map,
                **extra,
            }
            return {
                "expected_revision": prev,
                "revision": rev,
                "round_reached": step,
                "hp_remaining": extra.get("hp", 80),
                "cleared": state.get("cleared", False),
                "is_endless": state.get("isEndless", False),
                "act": act,
                "state": state,
            }

        r1 = "1" * 32
        r2 = "2" * 32
        r3 = "3" * 32
        r4 = "4" * 32
        r5 = "5" * 32
        r6 = "6" * 32
        r7 = "7" * 32
        r8 = "8" * 32
        r9 = "9" * 32
        ra = "a" * 32
        rb = "b" * 32
        rc = "c" * 32
        state_url = "/api/autochess/runs/v5run/state"

        # Step 1 combat -> reward -> map_choice; reverting from map_choice back to reward/prep gets 409
        battle1 = v5save(1, "battle", None, r1, battlesFought=1)
        assert (
            client.post(
                _MATCH,
                json={
                    "run_id": "v5run",
                    "round_num": 1,
                    "node_kind": "battle_warmup",
                    "pool_version": 2,
                    "action": "start",
                    "power_rating": 100,
                    "board": [{"uid": "a", "unitId": "gongan_rookie", "star": 1, "col": 4, "row": 3}],
                    "battle_save": battle1,
                },
            ).status_code
            == 200
        )
        assert client.put(state_url, json=v5save(1, "reward", r1, r2, battlesFought=1)).status_code == 200
        assert client.put(state_url, json=v5save(1, "map_choice", r2, r3, battlesFought=1)).status_code == 200
        assert client.put(state_url, json=v5save(1, "reward", r3, r4, battlesFought=1)).status_code == 409

        # Coalesced fast skip: V5 allows battle -> map_choice on same step without intermediate reward PUT
        assert (
            client.post(
                _MATCH,
                json={
                    "run_id": "v5run",
                    "round_num": 2,
                    "node_kind": "battle_pvp",
                    "pool_version": 2,
                    "action": "start",
                    "power_rating": 100,
                    "board": [{"uid": "a", "unitId": "gongan_rookie", "star": 1, "col": 4, "row": 3}],
                    "battle_save": v5save(2, "battle", r3, r4, battlesFought=2),
                },
            ).status_code
            == 200
        )
        r4b = "4" * 31 + "b"
        r4c = "4" * 31 + "c"
        assert (
            client.put(
                state_url,
                json=v5save(2, "map_choice", r4, r4b, battlesFought=2),
            ).status_code
            == 200
        )
        assert client.put(state_url, json=v5save(2, "reward", r4b, r4c, battlesFought=2)).status_code == 409
        r3 = r4b

        # Step 2 shop_node -> stays shop_node -> map_choice; reverting gets 409
        assert client.put(state_url, json=v5save(3, "shop_node", r3, r4, battlesFought=2)).status_code == 200
        assert client.put(state_url, json=v5save(3, "shop_node", r4, r5, battlesFought=2, gold=9)).status_code == 200
        assert client.put(state_url, json=v5save(3, "map_choice", r5, r6, battlesFought=2, gold=9)).status_code == 200
        assert client.put(state_url, json=v5save(3, "shop_node", r6, r7, battlesFought=2, gold=9)).status_code == 409

        # Step 3 campfire -> explore -> map_choice
        assert client.put(state_url, json=v5save(4, "campfire", r6, r7, battlesFought=2)).status_code == 200
        assert client.put(state_url, json=v5save(4, "map_choice", r7, r8, battlesFought=2)).status_code == 200

        # Step 8 Act 1 Boss retry protection (defeat retains same Boss seed, late prep gets 409)
        boss_map = {
            "act": 1,
            "currentNodeId": "a1_boss",
            "nodes": [{"id": "a1_boss", "act": 1, "depth": 8, "lane": 1, "kind": "boss", "nextIds": []}],
        }
        lock_boss = client.post(
            _MATCH,
            json={
                "run_id": "v5run",
                "round_num": 6,
                "node_kind": "boss",
                "pool_version": 2,
                "action": "lock",
                "power_rating": 400,
            },
        ).json()
        boss_save1 = v5save(
            8,
            "battle",
            r8,
            r9,
            act=1,
            battlesFought=6,
            currentMap=boss_map,
            roundLock={"seed": lock_boss["seed"]},
            totalLosses=0,
        )
        assert (
            client.post(
                _MATCH,
                json={
                    "run_id": "v5run",
                    "round_num": 6,
                    "node_kind": "boss",
                    "pool_version": 2,
                    "action": "start",
                    "power_rating": 400,
                    "board": [{"uid": "a", "unitId": "gongan_rookie", "star": 1, "col": 4, "row": 3}],
                    "battle_save": boss_save1,
                },
            ).status_code
            == 200
        )
        boss_prep_retry = v5save(
            8,
            "prep",
            r9,
            ra,
            act=1,
            battlesFought=6,
            currentMap=boss_map,
            roundLock={"seed": lock_boss["seed"]},
            totalLosses=1,
            lastBattle={"winner": "enemy", "seed": lock_boss["seed"]},
        )
        assert client.put(state_url, json=boss_prep_retry).status_code == 200
        boss_battle_retry = v5save(
            8,
            "battle",
            ra,
            rb,
            act=1,
            battlesFought=6,
            currentMap=boss_map,
            roundLock={"seed": lock_boss["seed"]},
            totalLosses=1,
            lastBattle={"winner": "enemy", "seed": lock_boss["seed"]},
        )
        retry_res = client.post(
            _MATCH,
            json={
                "run_id": "v5run",
                "round_num": 6,
                "node_kind": "boss",
                "pool_version": 2,
                "action": "start",
                "power_rating": 400,
                "board": [{"uid": "a", "unitId": "gongan_rookie", "star": 1, "col": 4, "row": 3}],
                "battle_save": boss_battle_retry,
            },
        )
        assert retry_res.status_code == 200 and retry_res.json()["seed"] == lock_boss["seed"]
        assert (
            client.put(state_url, json={**boss_prep_retry, "expected_revision": rb, "revision": rc}).status_code == 409
        )

        # Act 3 Boss shortcut clear (< 20 totalSteps, e.g. round_reached=18) grants +1000 cleared bonus
        assert (
            client.put(state_url, json=v5save(18, "endless_choice", rb, rc, act=3, cleared=True, hp=50)).status_code
            == 200
        )
        fin = client.post(
            "/api/autochess/runs/v5run/finish",
            headers=client.headers,
            json={
                "expected_revision": rc,
                "round_reached": 18,
                "hp_remaining": 50,
                "cleared": True,
                "is_endless": False,
                "act": 3,
                "final_board": [{"uid": "a", "unitId": "gongan_rookie", "star": 2, "col": 4, "row": 3}],
                "final_items": ["soul_gongan"],
            },
        )
        assert fin.status_code == 200
        assert fin.json()["cleared"] is True
        assert fin.json()["score"] == 1000 + 18 * 100 + 50 * 5
    finally:
        engine.dispose()


def test_autochess_short_window_rate_limits_and_retry_after(tmp_path: Path, monkeypatch) -> None:
    from types import SimpleNamespace

    clock = {"now": 10_000.0}
    platform_limiter.reset()
    invalidate_feature_cache()
    monkeypatch.setattr("app.core.rate_limit._get_redis", lambda: None)
    monkeypatch.setattr("app.core.rate_limit.rate_limit_enabled", lambda: True)
    monkeypatch.setattr(
        "app.core.rate_limit.time",
        SimpleNamespace(monotonic=lambda: clock["now"], time=lambda: clock["now"]),
    )

    client, sessions, engine = _build_client(tmp_path)
    try:
        _, token = _create_user_token(sessions, "speedrun", "速通玩家")
        client.headers["Authorization"] = f"Bearer {token}"
        assert client.post("/api/autochess/runs", json={"run_id": "fast1"}).status_code == 200

        # Rapid state updates: 180 hits within 60s are all accepted without blocking
        prev_rev = None
        for idx in range(1, 181):
            next_rev = f"{idx:032x}"
            resp = client.put(
                "/api/autochess/runs/fast1/state",
                json={
                    "expected_revision": prev_rev,
                    "revision": next_rev,
                    "round_reached": idx,
                    "hp_remaining": 100,
                    "state": {"version": 5, "phase": "prep", "round": idx, "gold": idx},
                },
            )
            assert resp.status_code == 200
            prev_rev = next_rev

        clock["now"] += 15
        blocked_state = client.put(
            "/api/autochess/runs/fast1/state",
            json={
                "expected_revision": prev_rev,
                "revision": f"{181:032x}",
                "round_reached": 181,
                "hp_remaining": 100,
                "state": {"version": 5, "phase": "prep", "round": 181, "gold": 181},
            },
        )
        assert blocked_state.status_code == 429
        assert blocked_state.headers["Retry-After"] == "45"

        clock["now"] += 46
        assert (
            client.put(
                "/api/autochess/runs/fast1/state",
                json={
                    "expected_revision": prev_rev,
                    "revision": f"{181:032x}",
                    "round_reached": 181,
                    "hp_remaining": 100,
                    "state": {"version": 5, "phase": "prep", "round": 181, "gold": 181},
                },
            ).status_code
            == 200
        )

        # Rapid Endless battle matches: 120 hits (60 lock + 60 start) in 60s are allowed
        assert client.post("/api/autochess/runs", json={"run_id": "fast_match"}).status_code == 200
        for rnd in range(1, 61):
            for act in ("lock", "start"):
                m = client.post(
                    _MATCH,
                    json={
                        "run_id": "fast_match",
                        "round_num": rnd,
                        "node_kind": "battle_pvp",
                        "pool_version": 2,
                        "action": act,
                        "power_rating": 500,
                        "board": [{"uid": "u1", "unitId": "gongan_rookie", "star": 2, "col": 4, "row": 3}],
                    },
                )
                assert m.status_code == 200

        clock["now"] += 10
        blocked_match = client.post(
            _MATCH,
            json={
                "run_id": "fast_match",
                "round_num": 61,
                "node_kind": "battle_pvp",
                "pool_version": 2,
                "action": "lock",
                "power_rating": 500,
                "board": [],
            },
        )
        assert blocked_match.status_code == 429
        assert blocked_match.headers["Retry-After"] == "50"
    finally:
        platform_limiter.reset()
        engine.dispose()


def test_v02_migration_backfills_v01_clears_snapshots_and_filters_leaderboard(tmp_path: Path, monkeypatch) -> None:
    from alembic.autogenerate import compare_metadata
    from alembic.migration import MigrationContext
    from app.core.config import get_settings
    from app.core.migrate import compare_server_default
    from app.models.autochess import AutochessRun

    platform_limiter.reset()
    invalidate_feature_cache()
    db_path = tmp_path / "v02_upgrade.sqlite"
    url = f"sqlite:///{db_path}"
    engine = create_engine(url, connect_args={"check_same_thread": False})
    try:
        Base.metadata.create_all(bind=engine)
        monkeypatch.setenv("DATABASE_URL", url)
        get_settings.cache_clear()
        cfg = _alembic_config()
        command.stamp(cfg, "head")
        command.downgrade(cfg, "20261215_0142")

        with engine.begin() as conn:
            conn.exec_driver_sql(
                "INSERT INTO users (id, username, display_name, password_hash, role, email_verified, token_version) "
                "VALUES (1, 'old_u', '旧玩家', 'x', 'user', 1, 0)"
            )
            conn.exec_driver_sql(
                "INSERT INTO autochess_runs "
                "(run_id, user_id, status, round_reached, hp_remaining, cleared, is_endless, score, "
                "created_at, updated_at, finished_at, active_state_json) VALUES "
                "('v01_fin', 1, 'finished', 20, 50, 1, 0, 3250, '2026-12-10 10:00:00', '2026-12-10 10:30:00', "
                "'2026-12-10 10:30:00', NULL), "
                "('v01_act', 1, 'active', 5, 80, 0, 0, 0, '2026-12-10 11:00:00', '2026-12-10 11:05:00', NULL, "
                "'{\"round\": 5}')"
            )
            conn.exec_driver_sql(
                "INSERT INTO autochess_snapshots "
                "(run_id, user_id, pool_version, round_num, power_rating, board_json, items_json, "
                "defender_wins, defender_losses, created_at) VALUES "
                "('v01_fin', 1, 2, 4, 300, '[]', '[]', 0, 0, '2026-12-10 10:00:00')"
            )

        command.upgrade(cfg, "head")

        with engine.connect() as conn:
            ctx = MigrationContext.configure(
                conn,
                opts={
                    "compare_type": True,
                    "compare_server_default": compare_server_default,
                    "target_metadata": Base.metadata,
                },
            )
            assert compare_metadata(ctx, Base.metadata) == []
            assert conn.exec_driver_sql("SELECT COUNT(*) FROM autochess_snapshots").scalar_one() == 0
            rows = conn.exec_driver_sql(
                "SELECT run_id, game_version, status, active_state_json FROM autochess_runs ORDER BY id"
            ).fetchall()
            assert [tuple(r) for r in rows] == [
                ("v01_fin", "v0.1", "finished", None),
                ("v01_act", "v0.1", "abandoned", None),
            ]
            ddl_runs = conn.exec_driver_sql(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'autochess_runs'"
            ).scalar_one()
            assert "AUTOINCREMENT" in ddl_runs

        SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
        app = FastAPI()
        app.include_router(autochess_router, prefix="/api")
        app.dependency_overrides[get_db] = lambda: (db := SessionLocal()) and (yield from [db])
        with SessionLocal() as db:
            u = db.get(User, 1)
            assert u is not None
            token = create_user_access_token(u)
            db.add(
                AutochessRun(
                    run_id="v02_fin",
                    user_id=u.id,
                    game_version="v0.2",
                    status="finished",
                    round_reached=18,
                    hp_remaining=20,
                    cleared=False,
                    is_endless=False,
                    score=1900,
                )
            )
            db.commit()

        # Rebind cleanly with a generator dependency
        def _db_dep():
            db = SessionLocal()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = _db_dep
        client = TestClient(app)
        h = {"Authorization": f"Bearer {token}"}

        # Active v0.1 was abandoned; no active run returned
        assert client.get("/api/autochess/runs/active", headers=h).json()["run"] is None

        # Default leaderboard filters v0.2 only
        lb_default = client.get("/api/autochess/leaderboard", headers=h).json()
        assert lb_default["version"] == "v0.2"
        assert lb_default["available_versions"] == ["v0.2", "v0.1"]
        assert [r["run_id"] for r in lb_default["items"]] == ["v02_fin"]
        assert lb_default["items"][0]["game_version"] == "v0.2"

        # Can inspect v0.1 or all
        lb_v01 = client.get("/api/autochess/leaderboard?version=v0.1", headers=h).json()
        assert [r["run_id"] for r in lb_v01["items"]] == ["v01_fin"]
        assert lb_v01["items"][0]["game_version"] == "v0.1"

        lb_all = client.get("/api/autochess/leaderboard?version=all", headers=h).json()
        assert [r["run_id"] for r in lb_all["items"]] == ["v01_fin", "v02_fin"]
    finally:
        get_settings.cache_clear()
        engine.dispose()
