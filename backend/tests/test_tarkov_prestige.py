"""塔科夫转生（Prestige）解析与任务新字段投影测试（本地 fixture，不访问外网）。"""

from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.database import Base
from app.services.tarkov import items as items_svc
from app.services.tarkov import prestige as prestige_svc
from app.services.tarkov import tasks as tasks_svc
from app.services.tarkov import upstream as upstream_svc
from app.services.tarkov.ammo import SOURCE_JSON_API
from app.services.tarkov.game_mode import game_mode_scope
from app.services.tarkov.tasks_projection import project_task_detail

PRAPOR = "54cb50c76803fa8b248b4571"
THERAPIST = "54cb57776803fa99248b456e"
JAEGER = "5c0647fdd443bc2504c2d371"


@pytest.fixture
def db(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'prestige.db'}")
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autoflush=False)
    with Session() as session:
        yield session
    engine.dispose()


def _sample_pvp_payload() -> dict:
    return {
        "data": {
            "prestige": [
                {
                    "id": "p1",
                    "name": "p1 name",
                    "prestigeLevel": 1,
                    "imageLink": "https://assets.tarkov.dev/p1.webp",
                    "conditions": [
                        {"id": "c1", "type": "playerLevel", "playerLevel": 25},
                        {"id": "c2", "type": "taskStatus", "task": "nb1", "status": ["complete"]},
                    ],
                    "rewards": {"items": [{"item": "rouble", "count": 100}]},
                    "transferSettings": [
                        {
                            "gridWidth": 8,
                            "gridHeight": 3,
                            "itemFilters": {"allowedCategories": ["a"], "allowedItems": ["x", "y"]},
                        },
                        {"skillType": "skills", "transferRate": 0.05},
                        {"skillType": "mastering", "transferRate": 0.1},
                    ],
                },
                {
                    "id": "p2",
                    "name": "p2 name",
                    "prestigeLevel": 2,
                    "conditions": [
                        {"id": "c3", "type": "taskStatus", "task": "nb2", "status": ["complete"]},
                    ],
                    "rewards": {},
                    "transferSettings": [],
                },
                {
                    "id": "p5",
                    "name": "p5 name",
                    "prestigeLevel": 5,
                    "conditions": [
                        {"id": "c5", "type": "taskStatus", "task": "col", "status": ["complete"]},
                    ],
                    "rewards": {},
                    "transferSettings": [],
                },
                {
                    "id": "p6",
                    "name": "p6 name",
                    "prestigeLevel": 6,
                    "conditions": [
                        {"id": "c6", "type": "taskStatus", "task": "col", "status": ["complete"]},
                    ],
                    "rewards": {},
                    "transferSettings": [],
                },
            ],
            "tasks": {
                "pre_col": {
                    "id": "pre_col",
                    "name": "前置任务",
                    "normalizedName": "pre-col",
                    "trader": PRAPOR,
                    "objectives": [
                        {"id": "o_sell", "type": "sellItem", "description": "sell", "count": 5, "items": ["i1", "i2"]},
                        {
                            "id": "o_give",
                            "type": "giveItem",
                            "description": "give",
                            "count": 2,
                            "foundInRaid": True,
                            "items": ["i1"],
                        },
                        {
                            "id": "o_opt",
                            "type": "giveItem",
                            "description": "opt",
                            "optional": True,
                            "count": 1,
                            "items": ["i2"],
                        },
                        {"id": "o_qi", "type": "giveQuestItem", "description": "qi", "count": 1, "questItem": "qi1"},
                    ],
                },
                "col": {
                    "id": "col",
                    "name": "收藏家",
                    "normalizedName": "collector",
                    "trader": THERAPIST,
                    "taskRequirements": [{"task": "pre_col", "status": ["complete"]}],
                    "objectives": [
                        {
                            "id": "oc1",
                            "type": "giveItem",
                            "description": "col item",
                            "count": 1,
                            "foundInRaid": True,
                            "items": ["i3"],
                        },
                    ],
                },
                "nb1": {
                    "id": "nb1",
                    "name": "新起点",
                    "normalizedName": "new-beginning",
                    "trader": PRAPOR,
                    "objectives": [
                        {"id": "onb1", "type": "giveItem", "description": "doll", "count": 1, "items": ["d1", "d2"]},
                    ],
                },
                "nb2": {
                    "id": "nb2",
                    "name": "新起点",
                    "normalizedName": "new-beginning-2",
                    "trader": PRAPOR,
                    "requiredPrestige": "p1",
                    "objectives": [],
                },
            },
        },
        "locale": {
            "p1 name": "Prestige 1",
            "p2 name": "",
        },
    }


def test_build_prestige_index_hydrates_string_id_and_pve_reverse_cycle() -> None:
    pvp = _sample_pvp_payload()
    by_id, exclusive = prestige_svc.build_prestige_index(pvp, pvp["locale"])
    assert by_id["p1"]["name"] == "Prestige 1"
    # 空译文兜底「声望 {prestigeLevel}」
    assert by_id["p2"]["name"] == "声望 2"
    # collector 被 5/6 转共用，不得标成单转独占
    assert "col" not in exclusive
    assert exclusive["nb1"] == 1
    assert exclusive["nb2"] == 2

    rows = {row["id"]: row for row in tasks_svc.parse_task_rows(pvp)}
    assert rows["nb2"]["required_prestige"]["prestige_level"] == 1
    assert rows["nb2"]["required_prestige"]["name"] == "Prestige 1"
    assert rows["nb2"]["prestige_cycle"] == 2
    assert rows["nb1"]["prestige_cycle"] == 1
    assert rows["col"]["prestige_cycle"] == 0


def test_pve_reverse_index_assigns_cycle_when_required_prestige_is_empty() -> None:
    pve = {
        "data": {
            "prestige": [
                {
                    "id": "pv2",
                    "name": "pv2 name",
                    "prestigeLevel": 2,
                    "conditions": [{"id": "c1", "type": "taskStatus", "task": "nb_pve_2", "status": ["complete"]}],
                    "rewards": {},
                    "transferSettings": [],
                },
                {
                    "id": "pv3",
                    "name": "pv3 name",
                    "prestigeLevel": 3,
                    "conditions": [{"id": "c2", "type": "taskStatus", "task": "nb_pve_3", "status": ["complete"]}],
                    "rewards": {},
                    "transferSettings": [],
                },
            ],
            "tasks": {
                "nb_pve_2": {
                    "id": "nb_pve_2",
                    "name": "新起点",
                    "normalizedName": "new-beginning-pve-2",
                    "trader": PRAPOR,
                },
                "nb_pve_3": {
                    "id": "nb_pve_3",
                    "name": "新起点",
                    "normalizedName": "new-beginning-pve-3",
                    "trader": PRAPOR,
                },
            },
        },
        "locale": {"pv2 name": "", "pv3 name": ""},
    }
    rows = {row["id"]: row for row in tasks_svc.parse_task_rows(pve)}
    assert rows["nb_pve_2"]["prestige_cycle"] == 2
    assert rows["nb_pve_3"]["prestige_cycle"] == 3
    by_id, _ = prestige_svc.build_prestige_index(pve, pve["locale"])
    assert by_id["pv2"]["name"] == "声望 2"
    assert by_id["pv3"]["name"] == "声望 3"


def test_project_task_detail_includes_new_upstream_fields() -> None:
    raw = {
        "id": "t_new",
        "name": "新字段任务",
        "trader": PRAPOR,
        "otherRequirements": [
            {"id": "or1", "type": "dialogue", "traders": [THERAPIST]},
            {"id": "or2", "type": "globalVariable", "variableId": "var_1", "compareMethod": ">=", "value": 5},
        ],
        "objectives": [
            {"id": "od", "type": "dialogue", "description": "talk", "traders": [THERAPIST, JAEGER]},
            {
                "id": "ogv",
                "type": "globalVariable",
                "description": "gv",
                "globalVariable": {"id": "gv_1", "compareMethod": "==", "value": 2},
            },
            {"id": "oef", "type": "shoot", "description": "pain", "effects": ["Dehydration", "Tremor"]},
            {
                "id": "osell",
                "type": "sellItem",
                "description": "sell",
                "count": 50,
                "items": [f"it{i}" for i in range(60)],
            },
        ],
        "finishRewards": {
            "traderDialogueUnlock": [JAEGER],
        },
    }
    detail = project_task_detail(raw, {})
    assert detail is not None
    assert detail["other_requirements"][0]["type"] == "dialogue"
    assert detail["other_requirements"][0]["traders"][0]["slug"] == "therapist"
    assert detail["other_requirements"][1] == {
        "id": "or2",
        "type": "globalVariable",
        "traders": [],
        "variable_id": "var_1",
        "compare_method": ">=",
        "value": 5.0,
    }
    objs = {obj["id"]: obj for obj in detail["objectives"]}
    assert [t["slug"] for t in objs["od"]["traders"]] == ["therapist", "jaeger"]
    assert objs["ogv"]["global_variable"] == {"id": "gv_1", "compare_method": "==", "value": 2.0}
    assert objs["oef"]["effects"] == ["脱水", "震颤"]
    assert objs["osell"]["type"] == "sellItem"
    # 超大 sellItem 不进搜索索引
    assert "it55" not in detail["objective_search_text"]
    assert [t["slug"] for t in detail["finish_rewards"]["trader_dialogue_unlock"]] == ["jaeger"]


def test_list_prestige_builds_closure_and_excludes_sell_and_quest_items(db, monkeypatch) -> None:
    monkeypatch.setattr(items_svc, "ensure_items", lambda _db: None)
    monkeypatch.setattr(prestige_svc, "_read_item_hits", lambda _db, _wanted: {})
    pvp = _sample_pvp_payload()
    with game_mode_scope("pvp"):
        upstream_svc.persist_raw(db, "tasks", {"data": pvp["data"]}, source=SOURCE_JSON_API, note="n")
        upstream_svc.persist_raw(db, "tasks", {"data": pvp["locale"]}, lang="zh", source=SOURCE_JSON_API, note="zh")
        data, parts = prestige_svc.list_prestige(db)
    assert parts is not None
    assert [t["prestige_level"] for t in data["tiers"]] == [1, 2, 5, 6]
    t1 = data["tiers"][0]
    assert t1["transfer_settings"] == {
        "grid_width": 8,
        "grid_height": 3,
        "allowed_categories_count": 1,
        "allowed_items_count": 2,
        "skills_transfer_rate": 0.05,
        "mastering_transfer_rate": 0.1,
    }
    specs = data["task_specs"]
    assert {"nb1", "nb2", "col", "pre_col"} <= set(specs.keys())
    # pre_col 只保留非可选 giveItem，排除 sellItem、optional、giveQuestItem
    assert [o["id"] for o in specs["pre_col"]["item_objectives"]] == ["o_give"]
    # nb1 保留 OR 任选物品组
    assert len(specs["nb1"]["item_objectives"][0]["items"]) == 2


def test_list_prestige_skips_cache_when_reward_enrichment_fails(db, monkeypatch: pytest.MonkeyPatch) -> None:
    prestige_svc.clear_prestige_cache()
    monkeypatch.setattr(items_svc, "ensure_items", lambda _db: None)
    monkeypatch.setattr(prestige_svc, "_read_item_hits", lambda _db, _wanted: {})
    pvp = _sample_pvp_payload()
    with game_mode_scope("pvp"):
        upstream_svc.persist_raw(db, "tasks", {"data": pvp["data"]}, source=SOURCE_JSON_API, note="n")
        upstream_svc.persist_raw(db, "tasks", {"data": pvp["locale"]}, lang="zh", source=SOURCE_JSON_API, note="zh")
        monkeypatch.setattr(prestige_svc, "_enrich_crafts_from_guides", lambda *_a, **_k: False)
        _data, parts = prestige_svc.list_prestige(db)
        assert parts is None
        assert prestige_svc._prestige_cache.get("|".join(prestige_svc.prestige_cache_parts(db))) is None
    prestige_svc.clear_prestige_cache()
