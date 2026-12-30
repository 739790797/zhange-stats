"""枪匠任务投影 / 对照 / 求解。"""

from __future__ import annotations

from app.services.tarkov import workbench as wb
from app.services.tarkov import workbench_gunsmith as gs
from tests.test_tarkov_workbench import _payload
from tests.test_tarkov_tasks import PRAPOR


def test_constraints_from_attributes():
    out = gs.constraints_from_attributes(
        [
            {"name": "ergonomics", "compare_method": ">=", "value": 45},
            {"name": "recoil", "compare_method": "<=", "value": 850},
            {"name": "weight", "compare_method": "<=", "value": 3.5},
            {"name": "magazineCapacity", "compare_method": ">=", "value": 30},
            {"name": "magazineCapacity", "compare_method": "<=", "value": 10},
            {"name": "effectiveDistance", "compare_method": ">=", "value": 800},
            {"name": "durability", "compare_method": ">=", "value": 60},
            {"name": "width", "compare_method": "<=", "value": 4},
            {"name": "height", "compare_method": "<=", "value": 2},
            {"name": "accuracy", "compare_method": ">=", "value": 0},
            {"name": "weight", "compare_method": ">=", "value": 0},
            {"name": "width", "compare_method": ">=", "value": 4},
        ]
    )
    assert out["min_ergonomics"] == 45
    assert out["max_recoil_sum"] == 850
    assert out["max_weight"] == 3.5
    assert out["min_mag_capacity"] == 30
    assert out["max_mag_capacity"] == 10
    assert out["min_sighting_range"] == 800
    assert out["min_durability"] == 60
    assert out["max_width"] == 4
    assert out["max_height"] == 2
    assert "min_width" not in out
    assert "min_accuracy" not in out


def test_collect_gunsmith_tasks_from_dump():
    payload = {
        "tasks": {
            "gs": {
                "id": "gs",
                "name": "Gunsmith - Part 1",
                "trader": PRAPOR,
                "objectives": [
                    {
                        "id": "o-b",
                        "type": "buildWeapon",
                        "item": "gun1",
                        "containsAll": ["grip1"],
                        "containsCategory": [
                            ["cat-sight-a", "cat-sight-b"],
                            "cat-silencer",
                        ],
                        "attributes": [
                            {
                                "name": "ergonomics",
                                "requirement": {
                                    "compareMethod": ">=",
                                    "value": 45,
                                },
                            }
                        ],
                    }
                ],
            }
        },
        "locale": {
            "gun1 Name": "测试步枪",
            "grip1 Name": "握把甲",
            "cat-sight-a Name": "红点瞄具",
            "cat-sight-b Name": "全息瞄具",
            "cat-silencer Name": "消音器",
        },
    }
    rows = gs.collect_gunsmith_tasks(payload)
    assert len(rows) == 1
    row = rows[0]
    assert row["task_id"] == "gs"
    assert row["objective_id"] == "o-b"
    assert row["weapon_id"] == "gun1"
    assert row["faction_name"] == "Any"
    assert row["constraints"]["min_ergonomics"] == 45
    assert row["required_items"][0]["id"] == "grip1"
    groups = row["required_category_groups"]
    assert {item["id"] for item in groups[0]} == {"cat-sight-a", "cat-sight-b"}
    assert {item["name"] for item in groups[0]} == {"红点瞄具", "全息瞄具"}
    assert groups[1][0]["id"] == "cat-silencer"
    assert groups[1][0]["name"] == "消音器"
    assert row["required_items"][0]["name"] == "握把甲"


def test_collect_gunsmith_tasks_from_dump_build_attributes():
    payload = {
        "tasks": {
            "gs": {
                "id": "gs",
                "name": "Gunsmith - AK-105",
                "trader": PRAPOR,
                "objectives": [
                    {
                        "id": "o-b",
                        "type": "buildWeapon",
                        "item": "gun1",
                        "containsAll": [],
                        "containsCategory": ["cat-silencer"],
                        "buildAttributes": {
                            "accuracy": {"value": 0, "compareMethod": ">="},
                            "durability": {"value": 60, "compareMethod": ">="},
                            "effectiveDistance": {"value": 800, "compareMethod": ">="},
                            "ergonomics": {"value": 21, "compareMethod": ">="},
                            "height": {"value": 2, "compareMethod": ">="},
                            "magazineCapacity": {"value": 60, "compareMethod": ">="},
                            "muzzleVelocity": {"value": 0, "compareMethod": ">="},
                            "recoil": {"value": 500, "compareMethod": "<="},
                            "weight": {"value": 4.8, "compareMethod": "<="},
                            "width": {"value": 4, "compareMethod": ">="},
                        },
                    }
                ],
            }
        },
        "locale": {
            "gun1 Name": "AK-105",
            "cat-silencer Name": "消音器",
        },
    }
    rows = gs.collect_gunsmith_tasks(payload)
    assert len(rows) == 1
    constraints = rows[0]["constraints"]
    assert constraints["min_ergonomics"] == 21
    assert constraints["max_recoil_sum"] == 500
    assert constraints["max_weight"] == 4.8
    assert constraints["min_mag_capacity"] == 60
    assert constraints["min_sighting_range"] == 800
    assert constraints["min_durability"] == 60
    assert "min_width" not in constraints
    assert "min_height" not in constraints
    assert "min_accuracy" not in constraints


def test_fill_gunsmith_names_from_index():
    index = wb.build_index("json.tarkov.dev", _payload())
    rows = [
        {
            "required_items": [{"id": "grip1", "name": "grip1"}],
            "required_category_groups": [],
        }
    ]
    gs._fill_gunsmith_display_names(None, rows, index)
    assert rows[0]["required_items"][0]["name"] == "握把甲"


def test_lookup_category_names_from_items_dump():
    from app.services.tarkov import catalog as catalog

    cat_id = "59ba36404bdc2d1c198b456c"
    names = catalog.lookup_category_names(
        {
            "itemCategories": {cat_id: {"normalizedName": "silencer"}},
            "locale": {f"{cat_id} Name": "消音器"},
        },
        {cat_id},
    )
    assert names[cat_id] == "消音器"


def test_evaluate_and_solve_required_item():
    index = wb.build_index("json.tarkov.dev", _payload())
    gun = index.items["gun1"]
    spec = {
        "required_items": [{"id": "grip2", "name": "握把乙"}],
        "required_category_groups": [],
        "constraints": {"min_ergonomics": 40},
    }
    factory = wb._pairs_map(wb.map_factory_pairs(index, "gun1"))
    before = gs.evaluate_build(index, gun, factory, spec)
    assert before["missing_items"][0]["id"] == "grip2"
    result = gs.solve_spec(index, gun, spec)
    assert result["status"] == "optimal"
    installed = {slot: item for slot, item in result["pairs"]}
    assert installed.get("slot-grip") == "grip2"
    assert result["checklist"]["ok"] is True


def test_evaluate_skips_durability_and_flags_max_mag():
    index = wb.build_index("json.tarkov.dev", _payload())
    gun = index.items["gun1"]
    factory = wb._pairs_map(wb.map_factory_pairs(index, "gun1"))
    check = gs.evaluate_build(
        index,
        gun,
        factory,
        {
            "required_items": [],
            "required_category_groups": [],
            "constraints": {
                "min_durability": 60,
                "max_width": 3,
                "max_mag_capacity": 5,
            },
        },
    )
    assert "min_durability" not in check["unmet_constraints"]
    assert "max_width" not in check["unmet_constraints"]
    assert "max_mag_capacity" in check["unmet_constraints"]


def test_gunsmith_tasks_reuse_cached_projection(monkeypatch):
    """GET 与求解共用一份投影：任务 raw 表头没变就不再解析任务 dump。"""
    from datetime import datetime

    class _Row:
        source = "json.tarkov.dev"
        note = "note"
        synced_at = datetime(2026, 1, 1, 12, 0, 0)

    calls = {"load": 0}

    def fake_load(_db):  # noqa: ANN001
        calls["load"] += 1
        return "json.tarkov.dev", _gunsmith_payload(), "2026-01-01T12:00:00", "note"

    gs._tasks_cache.clear()
    monkeypatch.setattr(gs.tasks_svc, "ensure_tasks", lambda _db: None)
    monkeypatch.setattr(gs.tasks_svc, "get_tasks_raw", lambda _db: _Row())
    monkeypatch.setattr(gs.tasks_svc, "_load_payload", fake_load)

    first = gs.collect_gunsmith_tasks_cached(object())
    second = gs.collect_gunsmith_tasks_cached(object())

    assert calls["load"] == 1
    assert first[0] == second[0]
    assert [row["task_id"] for row in first[3]] == ["gs"]
    # 取出来的是副本：就地改名字不该污染缓存里的那份
    first[3][0]["task_name"] = "脏"
    third = gs.collect_gunsmith_tasks_cached(object())
    gs._tasks_cache.clear()
    assert third[3][0]["task_name"] == "Gunsmith - Part 1"


def _gunsmith_payload() -> dict:
    return {
        "tasks": {
            "gs": {
                "id": "gs",
                "name": "Gunsmith - Part 1",
                "trader": PRAPOR,
                "objectives": [
                    {
                        "id": "o-b",
                        "type": "buildWeapon",
                        "item": "gun1",
                        "containsAll": ["grip1"],
                    }
                ],
            }
        },
        "locale": {"gun1 Name": "测试步枪", "grip1 Name": "握把甲"},
    }


def test_rf080_preserves_strict_comparators_duplicate_bounds_and_sources():
    # 重复下限/上限应取更严格交集，而非后者覆盖前者。
    merged = gs.constraints_from_attributes(
        [
            {"name": "ergonomics", "compare_method": ">=", "value": 50},
            {"name": "ergonomics", "compare_method": ">=", "value": 40},
            {"name": "weight", "compare_method": "<=", "value": 3.2},
            {"name": "weight", "compare_method": "<=", "value": 4.5},
            {"name": "magazineCapacity", "compare_method": "==", "value": 30},
            {"name": "sightingRange", "compare_method": ">", "value": 0},
        ]
    )
    assert merged["min_ergonomics"] == 50
    assert merged["max_weight"] == 3.2
    assert merged["min_mag_capacity"] == 30
    assert merged["max_mag_capacity"] == 30
    assert merged["min_sighting_range"] == 0

    details = gs.constraint_details_from_attributes(
        [
            {"name": "ergonomics", "compare_method": ">", "value": 45, "source": "attributes"},
            {"name": "ergonomics", "compare_method": "<=", "value": 45, "source": "buildAttributes"},
        ]
    )
    assert details["constraint_conflicts"]
    assert any(rule["compare_method"] == ">" for rule in details["constraint_rules"])


def test_rf080_mixed_sources_in_collect_gunsmith_tasks():
    payload = {
        "tasks": {
            "gs": {
                "id": "gs",
                "name": "Gunsmith Mixed",
                "trader": PRAPOR,
                "objectives": [
                    {
                        "id": "o-mix",
                        "type": "buildWeapon",
                        "item": "gun1",
                        "attributes": [
                            {"name": "ergonomics", "requirement": {"compareMethod": ">=", "value": 45}},
                        ],
                        "buildAttributes": {
                            "ergonomics": {"compareMethod": ">=", "value": 35},
                            "weight": {"compareMethod": "<=", "value": 4.0},
                        },
                    }
                ],
            }
        },
        "locale": {"gun1 Name": "测试步枪"},
    }
    rows = gs.collect_gunsmith_tasks(payload)
    row = rows[0]
    assert row["constraints"]["min_ergonomics"] == 45
    assert row["constraints"]["max_weight"] == 4.0
    assert any(c for c in row["constraint_conflicts"] if "ergonomics" in c)


def test_rf081_unverified_constraints_do_not_report_verified_pass():
    index = wb.build_index("json.tarkov.dev", _payload())
    gun = index.items["gun1"]
    factory = wb._pairs_map(wb.map_factory_pairs(index, "gun1"))
    only_unverified = gs.evaluate_build(
        index,
        gun,
        factory,
        {
            "required_items": [],
            "required_category_groups": [],
            "constraints": {"min_durability": 60, "max_width": 4},
        },
    )
    assert only_unverified["verification_status"] == "partial"
    assert set(only_unverified["unverified_constraints"]) == {"min_durability", "max_width"}
    assert only_unverified["satisfied_constraints"] == []

    mixed = gs.evaluate_build(
        index,
        gun,
        factory,
        {
            "required_items": [],
            "required_category_groups": [],
            "constraints": {"min_ergonomics": 40, "min_durability": 60},
        },
    )
    assert mixed["verification_status"] == "partial"
    assert mixed["satisfied_constraints"] == ["min_ergonomics"]
    assert mixed["unverified_constraints"] == ["min_durability"]


def test_rf085_solve_ammo_matches_computed_ammo_even_when_incompatible_and_no_default():
    index = wb.build_index("json.tarkov.dev", _payload())
    gun = index.items["gun1"]
    gun.default_ammo_id = ""
    spec = {
        "task_id": "gs",
        "objective_id": "o1",
        "weapon_id": "gun1",
        "loadable": True,
        "required_items": [{"id": "missing-item", "name": "缺件"}],
        "required_category_groups": [],
        "constraints": {},
    }
    res = gs.solve_spec(index, gun, spec, ammo_id="ammo-invalid")
    assert res["ammo_id"] is None
    assert res["checklist"]["stats"]["ammo_id"] is None
    assert res["ammo_substituted"] is True
    assert res["requested_ammo_id"] == "ammo-invalid"
    wb.validate_build(index, gun, res["pairs"], res["ammo_id"])
    recalc = wb.calculate_stats(index, gun.id, res["pairs"], res["ammo_id"])
    assert recalc == res["checklist"]["stats"]


def test_rf085_solve_gunsmith_task_does_not_echo_invalid_ammo(monkeypatch):
    index = wb.build_index("json.tarkov.dev", _payload())
    gun = index.items["gun1"]
    gun.default_ammo_id = ""
    spec = {
        "id": "gs:o1",
        "task_id": "gs",
        "objective_id": "o1",
        "weapon_id": "gun1",
        "loadable": True,
        "required_items": [],
        "required_category_groups": [[{"id": "missing-cat", "name": "缺类"}]],
        "constraints": {},
    }
    monkeypatch.setattr(gs, "get_gunsmith_task", lambda _db, _t, _o=None: spec)
    monkeypatch.setattr(wb, "load_index", lambda _db: index)
    out = gs.solve_gunsmith_task(object(), "gs", "o1", ammo_id="ammo-invalid")
    assert out["ammo_id"] is None
    assert out["stats"]["ammo_id"] is None
    assert out["ammo_substituted"] is True
    wb.validate_build(index, gun, [(p["slot_id"], p["item_id"]) for p in out["pairs"]], out["ammo_id"])
