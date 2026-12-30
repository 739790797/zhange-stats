"""地图自定义地名：slug 归并、点/框校验、CRUD / 批量写入。"""

from __future__ import annotations

import pytest
import sqlalchemy as sa
from alembic import command
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.core.database import Base, get_db
from app.core.deps import require_admin
from app.core.migrate import _alembic_config, _run_sqlite_schema, inspect_tarkov_schema_preflight
from app.main import app
from app.models.tarkov import TarkovMapPlace
from app.models.user import User, UserRole
from app.services.tarkov import places as svc


def _session() -> Session:
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False)()


def test_place_map_key_folds_variants() -> None:
    assert svc.place_map_key("night-factory") == "factory"
    assert svc.place_map_key("factory-night") == "factory"
    assert svc.place_map_key("the-lab-dark") == "the-lab"
    assert svc.place_map_key("ground-zero-21") == "ground-zero"
    assert svc.place_map_key("streets") == "streets-of-tarkov"
    assert svc.place_map_key("customs") == "customs"
    with pytest.raises(svc.TarkovMapPlacesError):
        svc.place_map_key("   ")


def test_create_point_and_list_shares_parent() -> None:
    db = _session()
    row = svc.create_place(
        db,
        "factory-night",
        {"kind": "point", "name": "泵房", "x": 10, "z": -4},
    )
    assert row["map_key"] == "factory"
    assert row["kind"] == "point"
    assert row["x2"] is None
    items = svc.list_places(db, "night-factory")
    assert [item["name"] for item in items] == ["泵房"]


def test_box_requires_corners_and_span() -> None:
    db = _session()
    with pytest.raises(svc.TarkovMapPlacesError, match="对角"):
        svc.create_place(
            db,
            "customs",
            {"kind": "box", "name": "宿舍", "x": 1, "z": 1},
        )
    with pytest.raises(svc.TarkovMapPlacesError, match="过小"):
        svc.create_place(
            db,
            "customs",
            {"kind": "box", "name": "宿舍", "x": 1, "z": 1, "x2": 1.1, "z2": 2},
        )
    row = svc.create_place(
        db,
        "customs",
        {"kind": "box", "name": "宿舍", "x": 1, "z": 1, "x2": 8, "z2": 6},
    )
    assert row["kind"] == "box"
    assert row["x2"] == 8
    assert row["z2"] == 6
    assert row["label_x"] is None
    assert row["label_z"] is None
    moved = svc.update_place(
        db,
        "customs",
        row["id"],
        {"label_x": 3.5, "label_z": 2},
    )
    assert moved["x"] == 1
    assert moved["z"] == 1
    assert moved["x2"] == 8
    assert moved["z2"] == 6
    assert moved["label_x"] == 3.5
    assert moved["label_z"] == 2


def test_point_drops_label_and_box_needs_pair() -> None:
    db = _session()
    point = svc.create_place(
        db,
        "woods",
        {"kind": "point", "name": "锯木厂", "x": 1, "z": 2, "label_x": 9, "label_z": 8},
    )
    assert point["label_x"] is None
    assert point["label_z"] is None
    box = svc.create_place(
        db,
        "woods",
        {"kind": "box", "name": "营区", "x": 0, "z": 0, "x2": 4, "z2": 4},
    )
    with pytest.raises(svc.TarkovMapPlacesError, match="成对"):
        svc.update_place(db, "woods", box["id"], {"label_x": 1})


def test_update_move_and_delete() -> None:
    db = _session()
    row = svc.create_place(db, "woods", {"kind": "point", "name": "锯木厂", "x": 0, "z": 0})
    moved = svc.update_place(db, "woods", row["id"], {"x": 12.5, "z": -3})
    assert moved["name"] == "锯木厂"
    assert moved["x"] == 12.5
    assert moved["z"] == -3
    svc.delete_place(db, "woods", row["id"])
    assert svc.list_places(db, "woods") == []
    with pytest.raises(svc.TarkovMapPlacesError) as exc:
        svc.delete_place(db, "woods", row["id"])
    assert exc.value.status_code == 404


def test_import_once_and_reject_second() -> None:
    db = _session()
    items = svc.import_places(
        db,
        "customs",
        [
            {"kind": "point", "name": "大红房", "x": 1, "z": 2, "size": 90},
            {"kind": "point", "name": "宿舍", "x": 3, "z": 4},
        ],
    )
    assert [row["name"] for row in items] == ["大红房", "宿舍"]
    assert items[0]["size"] == 90
    with pytest.raises(svc.TarkovMapPlacesError) as exc:
        svc.import_places(db, "customs", [{"kind": "point", "name": "再来", "x": 0, "z": 0}])
    assert exc.value.status_code == 409


def test_name_keeps_centered_lines() -> None:
    db = _session()
    row = svc.create_place(
        db,
        "woods",
        {"kind": "point", "name": "  锯木厂  \n\n  北营  ", "x": 1, "z": 1},
    )
    assert row["name"] == "锯木厂\n北营"


def test_reject_blank_name_and_bad_kind() -> None:
    db = _session()
    with pytest.raises(svc.TarkovMapPlacesError, match="名称"):
        svc.create_place(db, "woods", {"kind": "point", "name": "  ", "x": 1, "z": 1})
    with pytest.raises(svc.TarkovMapPlacesError, match="类型"):
        svc.create_place(db, "woods", {"kind": "tile", "name": "瓦", "x": 1, "z": 1})


def test_shoreline_seed_matches_community_overlay() -> None:
    names = [row["name"] for row in svc.SHORELINE_SEED]
    assert "疗养院" in names
    assert "真别墅" in names
    assert "假别墅" in names
    assert "蓝铁皮" in names
    assert len(names) == len(set(names))
    assert len(svc.SHORELINE_SEED) == 22


def test_upstream_seed_covers_interactive_maps() -> None:
    seed = svc.UPSTREAM_PLACE_SEED
    assert "shoreline" not in seed
    assert "streets-of-tarkov" not in seed
    customs = [row["name"] for row in seed["customs"]]
    assert "宿舍" in customs
    assert "大红房" in customs
    factory = seed["factory"]
    lockers = next(row for row in factory if row["name"] == "更衣室")
    assert lockers.get("top") is not None or lockers.get("bottom") is not None
    rows = svc.place_seed_rows("factory", factory, now=None)
    assert rows[0]["map_key"] == "factory"
    assert any(row.get("top") is not None or row.get("bottom") is not None for row in rows)


def test_create_keeps_height_span() -> None:
    db = _session()
    row = svc.create_place(
        db,
        "factory",
        {
            "kind": "point",
            "name": "更衣室",
            "x": 1,
            "z": 2,
            "top": 8.5,
            "bottom": 3.2,
        },
    )
    assert row["top"] == 8.5
    assert row["bottom"] == 3.2
    listed = svc.list_places(db, "night-factory")
    assert listed[0]["top"] == 8.5
    assert listed[0]["bottom"] == 3.2


def test_streets_seed_matches_dev_overlay() -> None:
    names = [row["name"] for row in svc.STREETS_OF_TARKOV_SEED]
    assert "Cardinal公寓" in names
    assert "小黄楼" in names
    assert "显卡房" in names
    assert "Klimov Mall 交易中心" in names
    assert any("滨海大道" in name for name in names)
    assert any("大康科迪亚" in name for name in names)
    assert len(svc.STREETS_OF_TARKOV_SEED) == 57
    rows = svc.place_seed_rows("streets-of-tarkov", svc.STREETS_OF_TARKOV_SEED, now=None)
    assert rows[0]["map_key"] == "streets-of-tarkov"
    assert rows[0]["sort_order"] == 1
    assert rows[-1]["sort_order"] == 57


def test_source_provenance_manual_and_preserves_unknown() -> None:
    db = _session()
    legacy = TarkovMapPlace(
        map_key="woods",
        kind="point",
        name="旧标点",
        x=1.0,
        z=2.0,
        size=80,
        floor="",
        sort_order=1,
        source="unknown",
    )
    db.add(legacy)
    db.flush()

    created = svc.create_place(db, "woods", {"kind": "point", "name": "新增点", "x": 3, "z": 4})
    assert created["source"] == "manual"

    listed = svc.list_places(db, "woods")
    by_name = {item["name"]: item for item in listed}
    assert by_name["旧标点"]["source"] == "unknown"
    assert by_name["新增点"]["source"] == "manual"

    updated = svc.update_place(db, "woods", legacy.id, {"name": "改名旧标点"})
    assert updated["source"] == "manual"

    imported = svc.import_places(
        db,
        "customs",
        [{"kind": "point", "name": "手动导入点", "x": 10, "z": 20}],
    )
    assert imported[0]["source"] == "manual"


def test_seed_preview_is_read_only_and_reports_impact() -> None:
    db = _session()
    db.add(
        TarkovMapPlace(
            map_key="customs",
            kind="point",
            name="已有自定义",
            x=1.0,
            z=2.0,
            size=80,
            floor="",
            sort_order=1,
            source="unknown",
        )
    )
    db.commit()

    preview_a = svc.preview_seed_snapshots(db)
    preview_b = svc.preview_seed_snapshots(db)
    assert preview_a == preview_b

    by_key = {row["map_key"]: row for row in preview_a}
    assert "shoreline" in by_key
    assert "streets-of-tarkov" in by_key
    assert "customs" in by_key
    assert "factory" in by_key

    assert by_key["customs"]["is_empty"] is False
    assert by_key["customs"]["existing_row_count"] == 1
    assert by_key["customs"]["impact"] == "occupied_protected"

    assert by_key["factory"]["is_empty"] is True
    assert by_key["factory"]["existing_row_count"] == 0
    assert by_key["factory"]["impact"] == "empty_eligible"
    assert len(by_key["factory"]["snapshot_version"]) == 64

    # Preview performs zero writes.
    assert svc.list_places(db, "factory") == []
    assert svc.list_places(db, "customs")[0]["source"] == "unknown"


def test_seed_map_places_requires_confirm_version_and_empty_map() -> None:
    db = _session()
    preview = {row["map_key"]: row for row in svc.preview_seed_snapshots(db)}
    factory_ver = preview["factory"]["snapshot_version"]

    with pytest.raises(svc.TarkovMapPlacesError) as exc_confirm:
        svc.seed_map_places(db, "factory", snapshot_version=factory_ver, confirm=False)
    assert exc_confirm.value.status_code == 400

    with pytest.raises(svc.TarkovMapPlacesError) as exc_missing:
        svc.seed_map_places(db, "no-such-map", snapshot_version=factory_ver, confirm=True)
    assert exc_missing.value.status_code == 404

    with pytest.raises(svc.TarkovMapPlacesError) as exc_ver:
        svc.seed_map_places(db, "factory", snapshot_version="0" * 64, confirm=True)
    assert exc_ver.value.status_code == 409
    assert svc.list_places(db, "factory") == []

    # Empty map + matching version succeeds and stamps source="seed" (variant folded to parent).
    seeded = svc.seed_map_places(db, "night-factory", snapshot_version=factory_ver, confirm=True)
    assert seeded["map_key"] == "factory"
    assert seeded["snapshot_version"] == factory_ver
    assert seeded["source"] == "seed"
    assert seeded["inserted_count"] == len(svc.UPSTREAM_PLACE_SEED["factory"])
    assert all(row["source"] == "seed" for row in seeded["items"])

    # Second seed attempt on now-occupied map returns 409 without overwriting.
    with pytest.raises(svc.TarkovMapPlacesError) as exc_occ:
        svc.seed_map_places(db, "factory", snapshot_version=factory_ver, confirm=True)
    assert exc_occ.value.status_code == 409

    # Occupied map with legacy "unknown" row is also protected.
    db.add(
        TarkovMapPlace(
            map_key="woods",
            kind="point",
            name="玩家手标",
            x=5.0,
            z=6.0,
            size=80,
            floor="",
            sort_order=1,
            source="unknown",
        )
    )
    db.flush()
    woods_ver = preview["woods"]["snapshot_version"]
    with pytest.raises(svc.TarkovMapPlacesError) as exc_legacy:
        svc.seed_map_places(db, "woods", snapshot_version=woods_ver, confirm=True)
    assert exc_legacy.value.status_code == 409
    assert [row["name"] for row in svc.list_places(db, "woods")] == ["玩家手标"]
    assert svc.list_places(db, "woods")[0]["source"] == "unknown"


def test_seed_preview_and_seed_endpoints_http(monkeypatch: pytest.MonkeyPatch) -> None:
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=sa.pool.StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False)

    def _override_db():
        db = SessionLocal()
        try:
            yield db
        finally:
            db.close()

    admin_user = User(id=1, username="admin", display_name="管理员", password_hash="x", role=UserRole.admin)
    monkeypatch.setattr("app.core.setup_middleware.is_setup_complete_cached", lambda: True)
    monkeypatch.setattr("app.core.platform_deps.is_feature_enabled", lambda *_a, **_k: True)
    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[require_admin] = lambda: admin_user
    try:
        client = TestClient(app)
        resp = client.get("/api/guides/tarkov/maps/places/seed-preview")
        assert resp.status_code == 200
        items = {row["map_key"]: row for row in resp.json()["items"]}
        assert items["shoreline"]["impact"] == "empty_eligible"
        shoreline_ver = items["shoreline"]["snapshot_version"]

        bad_ver = client.post(
            "/api/guides/tarkov/maps/shoreline/places/seed",
            json={"snapshot_version": "bad", "confirm": True},
        )
        assert bad_ver.status_code == 409

        ok = client.post(
            "/api/guides/tarkov/maps/shoreline/places/seed",
            json={"snapshot_version": shoreline_ver, "confirm": True},
        )
        assert ok.status_code == 200
        body = ok.json()
        assert body["map_key"] == "shoreline"
        assert body["source"] == "seed"
        assert body["inserted_count"] == len(svc.SHORELINE_SEED)
        assert all(item["source"] == "seed" for item in body["items"])

        again = client.post(
            "/api/guides/tarkov/maps/shoreline/places/seed",
            json={"snapshot_version": shoreline_ver, "confirm": True},
        )
        assert again.status_code == 409

        preview_after = client.get("/api/guides/tarkov/maps/places/seed-preview").json()["items"]
        after_map = {row["map_key"]: row for row in preview_after}
        assert after_map["shoreline"]["impact"] == "occupied_protected"
        assert after_map["shoreline"]["existing_row_count"] == len(svc.SHORELINE_SEED)
    finally:
        app.dependency_overrides.pop(get_db, None)
        app.dependency_overrides.pop(require_admin, None)
        engine.dispose()


def test_migration_0150_upgrade_downgrade_reupgrade(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    url = f"sqlite:///{tmp_path / 'places_0150.sqlite'}"
    monkeypatch.setenv("DATABASE_URL", url)
    get_settings.cache_clear()
    engine = create_engine(url)
    cfg = _alembic_config()
    try:
        with engine.begin() as conn:
            conn.execute(
                text(
                    """
                    CREATE TABLE tarkov_map_places (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        map_key VARCHAR(64) NOT NULL,
                        kind VARCHAR(8) NOT NULL,
                        name VARCHAR(64) NOT NULL,
                        x FLOAT NOT NULL,
                        z FLOAT NOT NULL,
                        x2 FLOAT,
                        z2 FLOAT,
                        label_x FLOAT,
                        label_z FLOAT,
                        size INTEGER NOT NULL,
                        floor VARCHAR(64) NOT NULL,
                        top FLOAT,
                        bottom FLOAT,
                        sort_order INTEGER NOT NULL,
                        created_at DATETIME NOT NULL,
                        updated_at DATETIME NOT NULL
                    )
                    """
                )
            )
            conn.execute(text("CREATE INDEX ix_tarkov_map_places_map_key ON tarkov_map_places (map_key, sort_order)"))
            conn.execute(
                text(
                    """
                    INSERT INTO tarkov_map_places
                    (map_key, kind, name, x, z, size, floor, sort_order, created_at, updated_at)
                    VALUES ('customs', 'point', '遗留点', 1.0, 2.0, 80, '', 1, '2026-09-01 00:00:00', '2026-09-01 00:00:00')
                    """
                )
            )
        command.stamp(cfg, "20261229_0149")

        # Upgrade 0149 -> 0150: legacy row defaults to "unknown".
        command.upgrade(cfg, "20261230_0150")
        cols = {c["name"] for c in inspect(engine).get_columns("tarkov_map_places")}
        assert "source" in cols
        with Session(engine) as db:
            rows = db.scalars(select(TarkovMapPlace)).all()
            assert [(r.name, r.source) for r in rows] == [("遗留点", "unknown")]

        # Idempotent re-run after re-stamping 0149.
        command.stamp(cfg, "20261229_0149")
        command.upgrade(cfg, "20261230_0150")
        with Session(engine) as db:
            assert db.scalar(select(TarkovMapPlace.source)) == "unknown"

        # Downgrade drops source column while keeping row intact.
        command.downgrade(cfg, "20261229_0149")
        cols_after_down = {c["name"] for c in inspect(engine).get_columns("tarkov_map_places")}
        assert "source" not in cols_after_down
        with engine.connect() as conn:
            assert conn.execute(text("SELECT name FROM tarkov_map_places")).scalar_one() == "遗留点"

        # Re-upgrade cleanly re-adds source="unknown".
        command.upgrade(cfg, "20261230_0150")
        with Session(engine) as db:
            assert db.scalar(select(TarkovMapPlace.source)) == "unknown"
    finally:
        engine.dispose()
        get_settings.cache_clear()


def test_fresh_sqlite_schema_does_not_auto_seed_places(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    url = f"sqlite:///{tmp_path / 'fresh.sqlite'}"
    monkeypatch.setenv("DATABASE_URL", url)
    get_settings.cache_clear()
    engine = create_engine(url)
    try:
        _run_sqlite_schema(engine)
        with engine.connect() as conn:
            count = conn.execute(text("SELECT COUNT(*) FROM tarkov_map_places")).scalar_one()
        assert count == 0
        report = inspect_tarkov_schema_preflight(engine)
        assert report["ok"] is True
        assert report["finding_count"] == 0
        assert report["current_revision"] == report["head_revision"]
        assert report["head_revision"] >= "20261230_0150"
    finally:
        engine.dispose()
        get_settings.cache_clear()


def test_preflight_detects_missing_indexes_and_unsupported_sqlite_shapes() -> None:
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        # 0069 missing indexes
        conn.execute(
            text(
                """
                CREATE TABLE tarkov_raid_rooms (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    public_id VARCHAR(16) NOT NULL,
                    host_user_id INTEGER,
                    listed BOOLEAN NOT NULL,
                    game_mode VARCHAR(8) NOT NULL,
                    created_at DATETIME NOT NULL
                )
                """
            )
        )
        conn.execute(
            text(
                "CREATE TABLE tarkov_raid_room_marks (id INTEGER PRIMARY KEY, room_id INTEGER NOT NULL, created_at DATETIME NOT NULL)"
            )
        )
        # 0077 missing index
        conn.execute(
            text(
                "CREATE TABLE tarkov_user_raid_logs (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, started_at VARCHAR(64) NOT NULL)"
            )
        )
        # 0080 legacy SQLite raw schema
        conn.execute(text("CREATE TABLE tarkov_items_raws (id INTEGER PRIMARY KEY, source VARCHAR(64), raw_json TEXT)"))
        conn.execute(text("CREATE TABLE tarkov_bosses_raws (id INTEGER PRIMARY KEY, raw_json TEXT)"))
        conn.execute(text("CREATE TABLE tarkov_ammo (item_id VARCHAR(64) PRIMARY KEY, name VARCHAR(64))"))
        # 0083 legacy SQLite room member schema
        conn.execute(
            text(
                "CREATE TABLE tarkov_raid_room_members (room_id INTEGER NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY (room_id, user_id))"
            )
        )
        # 0088 / 0099 / 0150 missing index & columns
        conn.execute(
            text(
                "CREATE TABLE tarkov_map_places (id INTEGER PRIMARY KEY, map_key VARCHAR(64) NOT NULL, sort_order INTEGER NOT NULL)"
            )
        )

    tables_before = sorted(inspect(engine).get_table_names())
    report = inspect_tarkov_schema_preflight(engine)
    tables_after = sorted(inspect(engine).get_table_names())
    assert tables_before == tables_after
    assert report["ok"] is False
    codes = {f["code"] for f in report["findings"]}
    assert "missing_index_0069" in codes
    assert "missing_index_0077" in codes
    assert "unsupported_legacy_sqlite_0080" in codes
    assert "unsupported_legacy_sqlite_0083" in codes
    assert "missing_index_0088" in codes
    assert "missing_column_0099" in codes
    assert "missing_column_0150" in codes
    assert report["recovery_guidance"]
    engine.dispose()
