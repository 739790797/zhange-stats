"""Unit tests for tarkov task parse / filter / pagination."""

from __future__ import annotations

import asyncio

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.guides import tarkov
from app.core.database import get_db
from app.services.tarkov import catalog, guides, upstream
from app.services.tarkov import tasks as tasks
from app.services.tarkov.game_mode import game_mode_scope

PRAPOR = "54cb50c76803fa8b248b4571"
THERAPIST = "54cb57776803fa99248b456e"
STREETS = "5714dc692459777137212e12"
GROUND_ZERO = "653e6760052c01c1c805532f"
CUSTOMS = "56f40101d2720b2a4d8b45d6"
FACTORY = "55f2d3fd4bdc2d5f408b4567"


def _envelope() -> dict:
    return {
        "tasks": {
            "t1": {
                "id": "t1",
                "name": "t1 name",
                "normalizedName": "debut",
                "trader": PRAPOR,
                "map": STREETS,
                "minPlayerLevel": 1,
                "experience": 1200,
                "kappaRequired": True,
                "lightkeeperRequired": False,
                "factionName": "Any",
                "wikiLink": "https://wiki/t1",
                "taskImageLink": "https://img/t1.webp",
                "objectives": [
                    {
                        "id": "o1",
                        "type": "visit",
                        "description": "o1",
                        "optional": False,
                        "requiredKeys": [["key1"]],
                    },
                    {
                        "id": "o2",
                        "type": "giveItem",
                        "description": "o2",
                        "optional": True,
                        "item": "item1",
                        "count": 3,
                    },
                ],
                "taskRequirements": [{"task": "t2", "status": ["complete"]}],
                "traderRequirements": [
                    {
                        "trader": THERAPIST,
                        "requirementType": "level",
                        "value": 2,
                    }
                ],
                "finishRewards": {
                    "items": [{"item": "item1", "count": 2}],
                    "traderStanding": [{"trader": PRAPOR, "standing": 0.05}],
                },
                "neededKeys": [{"map": STREETS, "keys": ["key1"]}],
            },
            "t2": {
                "id": "t2",
                "name": "t2 name",
                "normalizedName": "checking",
                "trader": PRAPOR,
                "map": None,
                "minPlayerLevel": 5,
                "experience": 800,
                "kappaRequired": False,
                "objectives": [],
                "taskRequirements": [],
                "finishRewards": {"items": []},
            },
            "t3": {
                "id": "t3",
                "name": "Shortage",
                "trader": THERAPIST,
                "map": CUSTOMS,
                "minPlayerLevel": 2,
                "kappaRequired": False,
                "objectives": [],
            },
        },
        "locale": {
            "t1 name": "首秀",
            "t2 name": "验收",
            "o1": "前往中心区",
            "o2": "上交物品",
        },
    }


def test_parse_locale_and_trader_map():
    rows = tasks.parse_task_rows(_envelope())
    by_id = {r["id"]: r for r in rows}
    assert by_id["t1"]["name"] == "首秀"
    assert by_id["t1"]["trader_slug"] == "prapor"
    assert by_id["t1"]["trader_name"] == "Prapor"
    assert by_id["t1"]["map_name"] == "塔科夫街区"
    assert by_id["t1"]["objective_types"] == ["visit", "giveItem"]
    assert by_id["t1"]["min_trader_level"] == 1
    assert by_id["t2"]["objective_types"] == []
    assert by_id["t2"]["name"] == "验收"
    assert by_id["t2"]["min_trader_level"] == 1
    assert by_id["t3"]["trader_slug"] == "therapist"
    assert by_id["t3"]["map_name"] == "海关"
    assert by_id["t3"]["min_trader_level"] == 1
    assert by_id["t1"]["line_hint"] == ""
    assert by_id["t1"]["prestige_cycle"] == 0
    assert by_id["t1"]["mutex_ids"] == []
    assert by_id["t1"]["blocked_by"] == []
    assert by_id["t1"]["prereq_ids"] == ["t2"]
    assert by_id["t2"]["prereq_ids"] == []
    assert by_id["t1"]["restartable"] is False


def test_task_search_includes_localized_objectives_and_item_names():
    payload = _envelope()
    payload["locale"]["item1 Name"] = "MP-133"
    rows = tasks.parse_task_rows(payload)

    by_objective = tasks.filter_task_rows(rows, q="前往中心区")
    by_item = tasks.filter_task_rows(rows, q="MP-133")

    assert [row["id"] for row in by_objective] == ["t1"]
    assert [row["id"] for row in by_item] == ["t1"]


def test_garbled_zh_locale_falls_back_to_english_name():
    payload = {
        "tasks": {
            "t1": {
                "id": "t1",
                "name": "Debut",
                "normalizedName": "debut",
                "trader": PRAPOR,
                "map": STREETS,
                "objectives": [],
            }
        },
        "locale": {"t1 name": "????", "t1 Name": "？？？？"},
    }
    rows = tasks.parse_task_rows(payload)
    assert rows[0]["name"] == "Debut"


def test_garbled_graphql_name_uses_normalized():
    raw = {
        "id": "t1",
        "name": "????",
        "normalizedName": "checking",
        "trader": PRAPOR,
        "objectives": [],
    }
    row = tasks.project_task_summary(raw, {})
    assert row is not None
    assert row["name"] == "checking"


def test_task_min_trader_level_uses_own_trader():
    assert (
        tasks.task_min_trader_level(
            {
                "traderRequirements": [
                    {
                        "trader": THERAPIST,
                        "requirementType": "level",
                        "value": 2,
                    },
                    {
                        "trader": PRAPOR,
                        "requirementType": "loyaltyLevel",
                        "value": 3,
                    },
                ]
            },
            PRAPOR,
        )
        == 3
    )


def test_task_min_trader_level_defaults_when_only_other_trader():
    assert (
        tasks.task_min_trader_level(
            {
                "traderRequirements": [
                    {
                        "trader": THERAPIST,
                        "requirementType": "level",
                        "value": 2,
                    }
                ]
            },
            PRAPOR,
        )
        == 1
    )


def test_task_min_trader_level_reads_legacy_level_field():
    assert (
        tasks.task_min_trader_level(
            {
                "traderLevelRequirements": [
                    {"trader": PRAPOR, "level": 4},
                ]
            },
            PRAPOR,
        )
        == 4
    )


def test_task_min_trader_level_ignores_reputation():
    assert (
        tasks.task_min_trader_level(
            {
                "traderRequirements": [
                    {
                        "trader": PRAPOR,
                        "requirementType": "reputation",
                        "value": 2,
                    }
                ]
            },
            PRAPOR,
        )
        == 1
    )


def test_unique_objective_types_skips_blank_and_dupes():
    assert tasks.unique_objective_types(
        [
            {"type": "visit"},
            {"type": "visit"},
            {"type": ""},
            {"type": "shoot"},
            "nope",
        ]
    ) == ["visit", "shoot"]


def test_filter_faction_keeps_any_and_matching():
    rows = [
        {"id": "a", "faction_name": "Any", "name": "shared"},
        {"id": "u", "faction_name": "USEC", "name": "wet usec"},
        {"id": "b", "faction_name": "BEAR", "name": "wet bear"},
    ]
    assert {r["id"] for r in tasks.filter_task_rows(rows, faction="usec")} == {
        "a",
        "u",
    }
    assert {r["id"] for r in tasks.filter_task_rows(rows, faction="BEAR")} == {
        "a",
        "b",
    }
    assert {r["id"] for r in tasks.filter_task_rows(rows, faction="")} == {
        "a",
        "u",
        "b",
    }
    assert {r["id"] for r in tasks.filter_task_rows(rows, faction="pmc")} == {
        "a",
        "u",
        "b",
    }


def test_filter_trader_search():
    rows = tasks.parse_task_rows(_envelope())
    prapor = tasks.filter_task_rows(rows, trader="prapor")
    assert {r["id"] for r in prapor} == {"t1", "t2"}
    hit = tasks.filter_task_rows(rows, q="首秀")
    assert [r["id"] for r in hit] == ["t1"]
    streets = tasks.filter_task_rows(rows, map_slug="streets")
    assert [r["id"] for r in streets] == ["t1"]


def test_filter_search_folds_hyphen_slug():
    rows = [
        {
            "id": "nb2",
            "name": "新起点",
            "normalized_name": "new-beginning-2",
            "wiki_link": "https://escapefromtarkov.fandom.com/de/wiki/Neuanfang",
        },
        {
            "id": "nb5",
            "name": "新起点",
            "normalized_name": "new-beginning-5",
        },
        {
            "id": "debut",
            "name": "首秀",
            "normalized_name": "debut",
        },
    ]
    ids = [r["id"] for r in tasks.filter_task_rows(rows, q="New be")]
    assert ids == ["nb2", "nb5"]
    assert [r["id"] for r in tasks.filter_task_rows(rows, q="New Beginning")] == [
        "nb2",
        "nb5",
    ]
    assert [r["id"] for r in tasks.filter_task_rows(rows, q="新起点")] == ["nb2", "nb5"]


def test_paginate_clamps_page():
    rows = [{"id": str(i)} for i in range(5)]
    paged = tasks.paginate_task_rows(rows, page=9, page_size=2)
    assert paged["task_count"] == 5
    assert paged["page"] == 3
    assert paged["page_size"] == 2
    assert [r["id"] for r in paged["items"]] == ["4"]

    empty = tasks.paginate_task_rows([], page=3, page_size=50)
    assert empty["items"] == []
    assert empty["task_count"] == 0
    assert empty["page"] == 1

    capped = tasks.paginate_task_rows(rows, page=1, page_size=1000)
    assert capped["page_size"] == tasks.TASKS_PAGE_SIZE_MAX


def test_project_detail_resolves_locale():
    payload = _envelope()
    raw = payload["tasks"]["t1"]
    detail = tasks.project_task_detail(
        raw,
        payload["locale"],
    )
    assert detail is not None
    assert detail["name"] == "首秀"
    assert detail["objectives"][0]["description"] == "前往中心区"
    assert detail["objectives"][1]["optional"] is True
    assert detail["objectives"][1]["count"] == 3
    assert detail["objectives"][1]["items"][0]["id"] == "item1"
    assert detail["trader_requirements"][0]["slug"] == "therapist"
    assert detail["trader_requirements"][0]["requirement_type"] == "level"
    assert detail["trader_requirements"][0]["value"] == 2
    assert detail["finish_rewards"]["items"][0]["count"] == 2
    assert detail["finish_rewards"]["trader_standing"][0]["slug"] == "prapor"
    assert detail["needed_keys"][0]["map"]["name"] == "塔科夫街区"
    assert detail["objectives"][0]["required_keys"][0][0]["id"] == "key1"
    assert detail["fail_conditions"] == []


def test_project_fail_conditions_resolves_conflict_tasks_and_extract():
    payload = {
        "tasks": {
            "chem": {
                "id": "chem",
                "name": "Chemical - Part 4",
                "normalizedName": "chemical-part-4",
                "trader": PRAPOR,
                "map": STREETS,
                "objectives": [{"id": "o1", "type": "visit", "maps": [STREETS]}],
                "failConditions": [
                    {
                        "id": "f-curio",
                        "type": "taskStatus",
                        "task": "curio",
                        "status": ["complete"],
                    },
                    {
                        "id": "f-big",
                        "type": "taskStatus",
                        "task": "big",
                        "status": ["complete"],
                    },
                    {
                        "id": "f-die",
                        "type": "extract",
                        "description": "f-die",
                        "exitStatus": [
                            "ExpBonusKilled",
                            "ExpBonusLeft",
                            "ExpBonusMissingInAction",
                        ],
                    },
                ],
            },
            "curio": {
                "id": "curio",
                "name": "Out of Curiosity",
                "normalizedName": "out-of-curiosity",
                "trader": PRAPOR,
                "objectives": [],
            },
            "big": {
                "id": "big",
                "name": "Big Customer",
                "normalizedName": "big-customer",
                "trader": PRAPOR,
                "objectives": [],
            },
        },
        "locale": {
            "chem name": "化学-第4部分",
            "curio name": "好奇心",
            "big name": "大客户",
            "f-die": "任务进行中不得阵亡",
        },
    }
    tasks_map = payload["tasks"]
    detail = tasks.project_task_detail(
        tasks_map["chem"],
        payload["locale"],
        tasks_by_id=tasks_map,
    )
    assert detail is not None
    fails = detail["fail_conditions"]
    assert [row["type"] for row in fails] == ["taskStatus", "taskStatus", "extract"]
    assert [row["tasks"][0]["name"] for row in fails[:2]] == ["好奇心", "大客户"]
    assert [row["tasks"][0]["trader_slug"] for row in fails[:2]] == [
        "prapor",
        "prapor",
    ]
    assert fails[2]["exit_status"] == ["Killed", "Left", "MissingInAction"]
    assert fails[2]["description"] == "任务进行中不得阵亡"
    _name, rows = tasks.collect_raid_prep_rows(payload, "streets")
    by_id = {row["id"]: row for row in rows}
    assert [row["type"] for row in by_id["chem"]["fail_conditions"]] == [
        "taskStatus",
        "taskStatus",
        "extract",
    ]
    stripped = tasks.strip_raid_prep_catalog(by_id["chem"])
    assert stripped["objectives"] == []
    assert stripped["fail_conditions"][0]["tasks"][0]["name"] == "好奇心"


def test_objective_ids_from_raw_uses_id_or_index():
    assert tasks.objective_ids_from_raw(
        {
            "objectives": [
                {"id": "o1", "type": "visit"},
                {"id": "  ", "type": "plantItem"},
                "skip",
                {"id": "o1", "type": "dup"},
            ]
        }
    ) == ["o1", "i:1"]
    assert tasks.objective_ids_from_raw({"objectives": []}) == []
    assert tasks.objective_ids_from_raw({}) == []


def test_required_keys_or_groups_and_fallback_needed_keys():
    raw = {
        "id": "t4",
        "name": "Need keys",
        "trader": PRAPOR,
        "map": STREETS,
        "objectives": [
            {
                "id": "o3",
                "type": "visit",
                "description": "enter",
                "maps": [STREETS],
                "requiredKeys": [
                    ["keyA", "keyB"],
                    ["keyC"],
                ],
            }
        ],
    }
    detail = tasks.project_task_detail(raw, {})
    assert detail is not None
    groups = detail["objectives"][0]["required_keys"]
    assert [r["id"] for r in groups[0]] == ["keyA", "keyB"]
    assert [r["id"] for r in groups[1]] == ["keyC"]
    needed_ids = [k["id"] for k in detail["needed_keys"][0]["keys"]]
    assert needed_ids == ["keyA", "keyB", "keyC"]


def test_needed_keys_resolve_name_from_quest_items():
    detail = tasks.project_task_detail(
        {
            "id": "t-keys",
            "name": "Keys",
            "trader": PRAPOR,
            "map": STREETS,
            "neededKeys": [
                {"map": STREETS, "keys": ["5a9f913a86f77472bf74a592"]},
            ],
            "objectives": [],
        },
        {},
        quest_items={
            "5a9f913a86f77472bf74a592": {
                "id": "5a9f913a86f77472bf74a592",
                "name": "宿舍 114 钥匙",
                "iconLink": "https://example/k.webp",
            }
        },
    )
    assert detail is not None
    key = detail["needed_keys"][0]["keys"][0]
    assert key["name"] == "宿舍 114 钥匙"
    assert key["icon_link"] == "https://example/k.webp"


def test_apply_item_hits_fills_placeholder_key_names():
    rows = [
        {
            "needed_keys": [
                {
                    "map": {"id": STREETS},
                    "keys": [
                        {
                            "id": "5a9f913a86f77472bf74a592",
                            "name": "5a9f913a86f77472bf74a592",
                            "icon_link": "",
                            "types": [],
                        }
                    ],
                }
            ],
            "objectives": [{"items": [{"id": "gold", "name": "gold", "icon_link": "", "types": []}]}],
        }
    ]
    tasks.apply_item_hits_to_details(
        rows,
        {
            "5a9f913a86f77472bf74a592": {
                "name": "宿舍 114 钥匙",
                "icon_link": "https://example/k.webp",
                "types": ["keys"],
            },
            "gold": {"name": "金项链", "icon_link": "g.png", "types": ["barter"]},
        },
    )
    key = rows[0]["needed_keys"][0]["keys"][0]
    item = rows[0]["objectives"][0]["items"][0]
    assert key["name"] == "宿舍 114 钥匙"
    assert key["icon_link"] == "https://example/k.webp"
    assert key["types"] == ["keys"]
    assert item["name"] == "金项链"
    assert item["types"] == ["barter"]


def test_graphql_list_envelope():
    payload = {
        "format": "graphql",
        "data": {
            "tasks": [
                {
                    "id": "g1",
                    "name": "Debut",
                    "normalizedName": "debut",
                    "trader": {
                        "id": PRAPOR,
                        "name": "Prapor",
                        "normalizedName": "prapor",
                    },
                    "map": {
                        "id": STREETS,
                        "name": "Streets of Tarkov",
                        "normalizedName": "streets-of-tarkov",
                    },
                    "minPlayerLevel": 1,
                    "kappaRequired": True,
                    "objectives": [],
                }
            ]
        },
        "locale": {},
    }
    rows = tasks.parse_task_rows(payload)
    assert len(rows) == 1
    assert rows[0]["name"] == "Debut"
    assert rows[0]["trader_slug"] == "prapor"
    assert rows[0]["map_name"] == "塔科夫街区"


def test_unique_traders_keeps_home_order():
    rows = tasks.parse_task_rows(_envelope())
    traders = tasks.unique_traders(rows)
    assert [t["slug"] for t in traders] == ["prapor", "therapist"]


def test_sort_task_rows_trader_then_level():
    rows = [
        {"id": "b", "trader_slug": "b", "min_player_level": 1, "name": "z"},
        {"id": "a2", "trader_slug": "a", "min_player_level": 10, "name": "y"},
        {"id": "a1", "trader_slug": "a", "min_player_level": 1, "name": "x"},
    ]
    ordered = tasks.sort_task_rows(rows)
    assert [r["id"] for r in ordered] == ["a1", "a2", "b"]


def test_project_localizes_objective_tokens_from_locale():
    locale = {
        "Any": "任意目标：",
        "Savage": "Scav：",
        "marathon Name": "转移",
        "QuestCondition/Elimination/Kill/BodyPart/Head": "头部",
        "Dehydration": "脱水",
        "5448f3a64bdc2d60728b456a Name": "兴奋剂",
        "StressResistance": "抗压",
        "TroubleShooting": "TroubleShooting",
        "WOO_TRANSIT_17": "转移点03",
    }
    detail = tasks.project_task_detail(
        {
            "id": "t-loc",
            "name": "Loc",
            "trader": PRAPOR,
            "objectives": [
                {
                    "id": "o",
                    "type": "shoot",
                    "description": "still english",
                    "targetNames": ["Any", "Savage", "any boss"],
                    "bodyParts": [
                        "QuestCondition/Elimination/Kill/BodyPart/Head",
                        "head",
                    ],
                    "exitStatus": ["ExpBonusmarathon Name", "Survived"],
                    "exitName": "WOO_TRANSIT_17",
                    "healthEffect": {"effects": ["Dehydration", "5448f3a64bdc2d60728b456a Name"]},
                    "containsCategory": [{"id": "550aa4cd4bdc2dd8348b456c"}],
                }
            ],
            "finishRewards": {
                "skillLevelReward": [
                    {"name": "StressResistance", "level": 1},
                    {"name": "TroubleShooting", "level": 1},
                ],
                "customization": [{"id": "c1", "name": "标", "customizationType": "Floor"}],
            },
        },
        locale,
        maps_locale={"WOO_TRANSIT_17_DESC": "前往灯塔"},
        items_locale={"550aa4cd4bdc2dd8348b456c Name": "消音器"},
        include_unlocks=False,
    )
    assert detail is not None
    obj = detail["objectives"][0]
    assert obj["description"] == "still english"
    assert obj["target_names"] == ["任意目标", "Scav", "任意 Boss"]
    assert obj["body_parts"] == ["头部"]
    assert obj["exit_status"] == ["转移", "Survived"]
    assert obj["exit_name"] == "转移点03（前往灯塔）"
    assert obj["health_effect"]["effects"] == ["脱水", "兴奋剂"]
    assert obj["contains_category"][0]["name"] == "消音器"
    rewards = detail["finish_rewards"]
    assert [row["name"] for row in rewards["skill_level_reward"]] == [
        "抗压",
        "TroubleShooting",
    ]
    assert rewards["customization"][0]["customization_type"] == "地板"
    assert detail["faction_name"] == "Any"


def test_localize_exit_name_space_alias_and_plain_extract():
    assert (
        tasks._localize_exit_name(
            "V-Ex_light",
            {" V-Ex_light": "通往军事基地的载具撤离点"},
        )
        == "通往军事基地的载具撤离点"
    )
    assert (
        tasks._localize_exit_name(
            "customs_sniper_exit",
            {},
            {"ex_customs_pmc_flare": "铁路通道（信号弹）"},
        )
        == "铁路通道（信号弹）"
    )
    assert (
        tasks._localize_exit_name(
            "Gate_o",
            {"Gate_o": "庭院大门"},
            {"Gate_o": "庭院大门"},
        )
        == "庭院大门"
    )
    assert (
        tasks._localize_exit_name(
            "SAN_TRANSIT_1",
            {"SAN_TRANSIT_1": "转移点01"},
            {"SAN_TRANSIT_1_DESC": "前往塔科夫街区"},
        )
        == "转移点01（前往塔科夫街区）"
    )


def test_normalize_objective_exit_exp_bonus_is_status_not_extract():
    statuses, name = tasks.normalize_objective_exit(
        {
            "exitStatus": ["Survived", "Runner"],
            "exitName": "ExpBonusSurvived&ExpBonusRunner",
        }
    )
    assert statuses == ["Survived", "Runner"]
    assert name == ""


def test_project_extract_and_quest_item():
    detail = tasks.project_task_detail(
        {
            "id": "t5",
            "name": "Privacy",
            "trader": THERAPIST,
            "objectives": [
                {
                    "id": "find",
                    "type": "findQuestItem",
                    "description": "find docs",
                    "questItem": "qi1",
                },
                {
                    "id": "extract",
                    "type": "extract",
                    "description": "leave",
                    "exitStatus": ["Survived"],
                    "exitName": "ExpBonusSurvived&ExpBonusRunner",
                    "count": 1,
                },
            ],
        },
        {},
        quest_items={
            "qi1": {
                "id": "qi1",
                "name": "TerraGroup docs",
                "iconLink": "https://example/qi1.webp",
            }
        },
    )
    assert detail is not None
    find, extract = detail["objectives"]
    assert find["items"][0]["id"] == "qi1"
    assert find["items"][0]["icon_link"] == "https://example/qi1.webp"
    assert extract["exit_status"] == ["Survived", "Runner"]
    assert extract["exit_name"] == ""


def test_map_match_keys_aliases():
    keys, ids = tasks.map_match_keys("streets")
    assert "streets" in keys
    assert "streets-of-tarkov" in keys
    assert STREETS in ids
    lab_keys, _ids = tasks.map_match_keys("lab")
    assert "the-lab" in lab_keys
    customs_keys, customs_ids = tasks.map_match_keys("customs")
    assert "bigmap" in customs_keys
    assert CUSTOMS in customs_ids
    bigmap_keys, bigmap_ids = tasks.map_match_keys("bigmap")
    assert "customs" in bigmap_keys
    assert CUSTOMS in bigmap_ids


def test_map_ids_do_not_swap_streets_and_ground_zero():
    assert tasks.map_info(STREETS) == ("streets", "塔科夫街区")
    assert tasks.map_info(GROUND_ZERO) == ("ground-zero", "中心区")
    _keys, street_ids = tasks.map_match_keys("streets")
    _keys, gz_ids = tasks.map_match_keys("ground-zero")
    assert STREETS in street_ids
    assert GROUND_ZERO not in street_ids
    assert GROUND_ZERO in gz_ids
    assert STREETS not in gz_ids
    payload = {
        "tasks": {
            "gz": {
                "id": "gz",
                "name": "First in Line",
                "trader": PRAPOR,
                "map": GROUND_ZERO,
                "objectives": [{"id": "v", "type": "visit", "maps": [GROUND_ZERO]}],
            },
            "st": {
                "id": "st",
                "name": "Revision Streets",
                "trader": PRAPOR,
                "map": STREETS,
                "objectives": [{"id": "v2", "type": "visit", "maps": [STREETS]}],
            },
        },
        "locale": {},
    }
    _name, streets_rows = tasks.collect_raid_prep_rows(payload, "streets")
    _name, gz_rows = tasks.collect_raid_prep_rows(payload, "ground-zero")
    assert {r["id"] for r in streets_rows} == {"st", "gz"}
    assert [r["id"] for r in streets_rows if r.get("on_this_map")] == ["st"]
    assert {r["id"] for r in gz_rows} == {"st", "gz"}
    assert [r["id"] for r in gz_rows if r.get("on_this_map")] == ["gz"]


def test_project_zones_and_possible_locations():
    detail = tasks.project_task_detail(
        {
            "id": "t-zone",
            "name": "Visit",
            "trader": PRAPOR,
            "map": STREETS,
            "objectives": [
                {
                    "id": "o-visit",
                    "type": "visit",
                    "description": "go",
                    "maps": [STREETS],
                    "zones": [
                        {
                            "id": "z1",
                            "map": STREETS,
                            "position": {"x": 1.0, "y": 2.0, "z": 3.0},
                            "outline": [
                                {"x": 0, "y": 2, "z": 0},
                                {"x": 2, "y": 2, "z": 0},
                                {"x": 2, "y": 2, "z": 2},
                            ],
                        }
                    ],
                },
                {
                    "id": "o-find",
                    "type": "findQuestItem",
                    "description": "hdd",
                    "possibleLocations": [
                        {
                            "map": STREETS,
                            "positions": [{"x": 10, "z": 20}],
                        }
                    ],
                },
            ],
        },
        {},
    )
    assert detail is not None
    zone = detail["objectives"][0]["zones"][0]
    assert zone["map_slug"] == "streets"
    assert zone["x"] == 1.0
    assert len(zone["outline"]) == 3
    loc = detail["objectives"][1]["possible_locations"][0]
    assert loc["positions"][0]["z"] == 20
    assert tasks.task_hits_map(detail, "streets-of-tarkov") is True
    assert tasks.task_has_map_markers(detail, "streets") is True
    assert tasks.task_hits_map(detail, "customs") is False


def test_collect_raid_prep_rows_filters_map():
    payload = {
        "tasks": {
            "on-map": {
                "id": "on-map",
                "name": "On streets",
                "trader": PRAPOR,
                "map": STREETS,
                "objectives": [{"id": "v", "type": "visit", "maps": [STREETS]}],
            },
            "other": {
                "id": "other",
                "name": "On customs",
                "trader": PRAPOR,
                "map": CUSTOMS,
                "objectives": [{"id": "v2", "type": "visit", "maps": [CUSTOMS]}],
            },
        },
        "locale": {},
    }
    name, rows = tasks.collect_raid_prep_rows(payload, "streets")
    assert name == "塔科夫街区"
    by_id = {r["id"]: r for r in rows}
    assert set(by_id) == {"on-map", "other"}
    assert by_id["on-map"]["on_this_map"] is True
    assert by_id["other"]["on_this_map"] is False
    assert [r["id"] for r in rows if r["on_this_map"]] == ["on-map"]


def test_project_zones_graphql_map_object():
    detail = tasks.project_task_detail(
        {
            "id": "t-gql",
            "name": "GQL",
            "trader": PRAPOR,
            "objectives": [
                {
                    "id": "o",
                    "type": "shoot",
                    "description": "kill",
                    "zoneNames": ["Dorms"],
                    "zones": [
                        {
                            "id": "zone-a",
                            "map": {
                                "id": STREETS,
                                "name": "Streets of Tarkov",
                                "normalizedName": "streets-of-tarkov",
                            },
                            "position": {"x": 5, "y": 0, "z": 9},
                        }
                    ],
                }
            ],
        },
        {},
    )
    assert detail is not None
    zone = detail["objectives"][0]["zones"][0]
    assert zone["map_id"] == STREETS
    assert zone["map_slug"] == "streets"
    assert zone["x"] == 5
    assert tasks.task_hits_map(detail, "streets-of-tarkov") is True
    assert tasks.task_has_map_markers(detail, "streets") is True


def test_project_zones_drops_duplicate_copies():
    shoreline = "5704e554d2720bac5b8b456e"
    truck = {
        "id": "place_peacemaker_005_N1",
        "map": shoreline,
        "position": {"x": -234.48999, "y": -3.47, "z": -164.42},
        "outline": [
            {"x": -236.8, "y": -3.47, "z": -169.5},
            {"x": -229.3, "y": -3.47, "z": -166.7},
            {"x": -232.1, "y": -3.47, "z": -159.2},
        ],
    }
    flyer_a = {
        "id": "place_flyers1",
        "map": CUSTOMS,
        "position": {"x": 10.1, "z": 20.2},
    }
    flyer_b = {
        "id": "place_flyers1",
        "map": CUSTOMS,
        "position": {"x": 80.0, "z": 90.0},
    }
    detail = tasks.project_task_detail(
        {
            "id": "t-dup",
            "name": "Dup",
            "trader": PRAPOR,
            "objectives": [
                {
                    "id": "o-mark",
                    "type": "mark",
                    "zones": [truck, dict(truck)],
                },
                {
                    "id": "o-fly",
                    "type": "plantItem",
                    "zones": [flyer_a, flyer_b],
                },
            ],
        },
        {},
    )
    assert detail is not None
    assert len(detail["objectives"][0]["zones"]) == 1
    assert detail["objectives"][0]["zones"][0]["id"] == "place_peacemaker_005_N1"
    assert [z["x"] for z in detail["objectives"][1]["zones"]] == [10.1, 80.0]


def test_collect_raid_prep_includes_zone_only_task():
    payload = {
        "tasks": {
            "zonly": {
                "id": "zonly",
                "name": "Zone only",
                "trader": PRAPOR,
                "map": None,
                "objectives": [
                    {
                        "id": "o",
                        "type": "visit",
                        "zones": [
                            {
                                "id": "z",
                                "map": STREETS,
                                "position": {"x": 1, "z": 2},
                            }
                        ],
                    }
                ],
            },
            "nomark": {
                "id": "nomark",
                "name": "Name only",
                "trader": PRAPOR,
                "map": STREETS,
                "objectives": [{"id": "v", "type": "visit", "maps": [STREETS]}],
            },
        },
        "locale": {},
    }
    _name, rows = tasks.collect_raid_prep_rows(payload, "streets")
    assert [r["id"] for r in rows] == ["zonly", "nomark"]
    assert rows[0]["has_map_markers"] is True
    assert rows[1]["has_map_markers"] is False


def test_crop_raid_prep_detail_keeps_other_map_stubs():
    detail = tasks.project_task_detail(
        {
            "id": "multi",
            "name": "Multi",
            "trader": PRAPOR,
            "map": STREETS,
            "objectives": [
                {
                    "id": "o1",
                    "type": "visit",
                    "maps": [STREETS, CUSTOMS],
                    "zones": [
                        {
                            "id": "zs",
                            "map": STREETS,
                            "position": {"x": 1, "z": 2},
                        },
                        {
                            "id": "zc",
                            "map": CUSTOMS,
                            "position": {"x": 9, "z": 9},
                        },
                    ],
                },
                {
                    "id": "o2",
                    "type": "visit",
                    "maps": [CUSTOMS],
                    "zones": [
                        {
                            "id": "only-c",
                            "map": CUSTOMS,
                            "position": {"x": 3, "z": 3},
                        }
                    ],
                },
            ],
        },
        {},
    )
    assert detail is not None
    cropped = tasks.crop_raid_prep_detail_for_map(detail, "streets")
    assert [o["id"] for o in cropped["objectives"]] == ["o1", "o2"]
    o1 = cropped["objectives"][0]
    assert [z["id"] for z in o1["zones"]] == ["zs"]
    assert {m.get("slug") for m in o1["maps"]} >= {"streets", "customs"}
    o2 = cropped["objectives"][1]
    assert o2["zones"] == []
    assert o2["possible_locations"] == []
    assert any((m.get("slug") == "customs") for m in o2["maps"])


def test_crop_raid_prep_keeps_dump_objective_order():
    detail = tasks.project_task_detail(
        {
            "id": "polikhim",
            "name": "Secrets of Polikhim",
            "normalizedName": "secrets-of-polikhim",
            "trader": PRAPOR,
            "objectives": [
                {
                    "id": "ex",
                    "type": "extract",
                    "maps": [CUSTOMS],
                },
                {
                    "id": "find",
                    "type": "findQuestItem",
                    "maps": [CUSTOMS],
                },
                {
                    "id": "plant",
                    "type": "plantQuestItem",
                    "maps": [FACTORY],
                },
            ],
        },
        {},
    )
    assert detail is not None
    cropped = tasks.crop_raid_prep_detail_for_map(detail, "factory")
    assert [o["id"] for o in cropped["objectives"]] == ["ex", "find", "plant"]
    assert cropped["objectives"][0]["zones"] == []
    assert cropped["objectives"][2]["id"] == "plant"


def test_strip_raid_prep_geometry_keeps_items():
    row = {
        "id": "t1",
        "objectives": [
            {
                "id": "o1",
                "type": "findQuestItem",
                "zones": [{"id": "z1"}],
                "possible_locations": [{"map_slug": "customs"}],
                "items": [{"name": "hdd", "count": 1}],
            }
        ],
    }
    out = tasks.strip_raid_prep_geometry(row)
    assert out["objectives"][0]["zones"] == []
    assert out["objectives"][0]["possible_locations"] == []
    assert out["objectives"][0]["items"] == [{"name": "hdd", "count": 1}]
    assert row["objectives"][0]["zones"] == [{"id": "z1"}]


def test_strip_raid_prep_catalog_drops_objectives():
    row = {
        "id": "t1",
        "name": "Debut",
        "normalized_name": "debut",
        "trader_slug": "prapor",
        "trader_name": "Prapor",
        "has_map_markers": True,
        "min_player_level": 2,
        "objective_count": 1,
        "objective_types": ["visit"],
        "wiki_link": "https://example.test",
        "objectives": [{"id": "o1", "description": "go", "items": [{"name": "hdd"}]}],
        "needed_keys": [{"item_id": "k1"}],
        "fail_conditions": [{"type": "extract", "description": "别死"}],
    }
    out = tasks.strip_raid_prep_catalog(row)
    assert out["id"] == "t1"
    assert out["name"] == "Debut"
    assert out["trader_slug"] == "prapor"
    assert out["has_map_markers"] is True
    assert out["objectives"] == []
    assert out["needed_keys"] == []
    assert out["fail_conditions"] == [{"type": "extract", "description": "别死"}]
    assert "wiki_link" not in out
    assert row["objectives"][0]["description"] == "go"


def test_canonical_raid_map_slug():
    assert tasks.canonical_raid_map_slug("streets-of-tarkov") == "streets"
    assert tasks.canonical_raid_map_slug("bigmap") == "customs"
    assert tasks.canonical_raid_map_slug("nope") == "nope"


def test_task_hits_map_customs_name_and_bigmap():
    assert (
        tasks.task_hits_map(
            {
                "id": "t-bigmap",
                "map_id": "",
                "map_slug": "bigmap",
                "map_name": "",
                "objectives": [],
            },
            "customs",
        )
        is True
    )
    assert (
        tasks.task_hits_map(
            {
                "id": "t-name",
                "map_id": "",
                "map_slug": "",
                "map_name": "海关",
                "objectives": [],
            },
            "customs",
        )
        is True
    )
    named_obj = {
        "id": "t-obj",
        "map_id": "",
        "map_slug": "",
        "map_name": "",
        "objectives": [
            {
                "maps": [{"name": "海关"}],
                "zones": [],
                "possible_locations": [],
            }
        ],
    }
    assert tasks.task_hits_map(named_obj, "customs") is True
    assert tasks.task_hits_map(named_obj, "woods") is False


def test_collect_raid_prep_rows_bigmap_alias():
    payload = {
        "tasks": {
            "on-customs": {
                "id": "on-customs",
                "name": "On customs",
                "trader": PRAPOR,
                "map": CUSTOMS,
                "objectives": [{"id": "v", "type": "visit", "maps": [CUSTOMS]}],
            }
        },
        "locale": {},
    }
    name, rows = tasks.collect_raid_prep_rows(payload, "bigmap")
    assert name == "海关"
    assert [r["id"] for r in rows] == ["on-customs"]


def test_collect_raid_prep_task_index_buckets_maps():
    payload = {
        "tasks": {
            "on-map": {
                "id": "on-map",
                "name": "On streets",
                "trader": PRAPOR,
                "map": STREETS,
                "objectives": [{"id": "v", "type": "visit", "maps": [STREETS]}],
            },
            "other": {
                "id": "other",
                "name": "On customs",
                "trader": PRAPOR,
                "map": CUSTOMS,
                "objectives": [{"id": "v2", "type": "visit", "maps": [CUSTOMS]}],
            },
        },
        "locale": {},
    }
    index = tasks.collect_raid_prep_task_index(payload)
    slugs = tasks.raid_prep_room_map_slugs()
    assert "streets" in slugs
    assert "night-factory" in slugs
    assert index["streets"]["on-map"]["name"] == "On streets"
    assert index["streets"]["on-map"]["trader_slug"] == "prapor"
    assert "on-map" not in index["customs"]
    assert index["customs"]["other"]["name"] == "On customs"


def test_project_detail_kappa_prereqs_and_unlocks():
    payload = {
        "tasks": {
            "t1": {
                "id": "t1",
                "name": "Debut",
                "trader": PRAPOR,
                "kappaRequired": True,
                "restartable": True,
                "availableDelaySecondsMin": 3600,
                "availableDelaySecondsMax": 7200,
                "requiredPrestige": {"id": "p1", "name": "Prestige 1", "prestigeLevel": 1},
                "taskRequirements": [],
                "startRewards": {
                    "items": [{"item": "item1", "count": 1}],
                    "offerUnlock": [
                        {
                            "id": "off1",
                            "trader": PRAPOR,
                            "level": 2,
                            "item": "gun1",
                        }
                    ],
                    "skillLevelReward": [{"name": "Endurance", "level": 1}],
                    "traderUnlock": [THERAPIST],
                    "craftUnlock": [
                        {
                            "id": "craft1",
                            "station": {
                                "id": "st1",
                                "name": "Workbench",
                                "normalizedName": "workbench",
                            },
                            "level": 1,
                            "rewardItems": [{"item": "ammo1", "count": 1}],
                        }
                    ],
                    "achievement": [{"id": "ach1", "name": "Welcome", "imageLink": "a.png"}],
                    "customization": [{"id": "c1", "name": "Hat"}],
                },
                "finishRewards": {
                    "items": [{"item": "item1", "count": 2}],
                    "traderStanding": [{"trader": PRAPOR, "standing": 0.05}],
                },
                "failureOutcome": {
                    "traderStanding": [{"trader": PRAPOR, "standing": -0.2}],
                },
                "objectives": [],
            },
            "t2": {
                "id": "t2",
                "name": "Checking",
                "trader": PRAPOR,
                "taskRequirements": [{"task": "t1", "status": ["complete"]}],
                "objectives": [],
            },
        },
        "locale": {"t1 name": "首秀", "t2 name": "验收"},
    }
    detail = tasks.project_task_detail(
        payload["tasks"]["t1"],
        payload["locale"],
        tasks_by_id=payload["tasks"],
    )
    assert detail is not None
    assert detail["kappa_required"] is True
    assert detail["restartable"] is True
    assert detail["available_delay_seconds_min"] == 3600
    assert detail["available_delay_seconds_max"] == 7200
    assert detail["required_prestige"]["prestige_level"] == 1
    assert detail["unlocks"][0]["id"] == "t2"
    assert detail["unlocks"][0]["name"] == "验收"
    assert detail["unlocks"][0]["status"] == ["complete"]
    start = detail["start_rewards"]
    assert start["items"][0]["id"] == "item1"
    assert start["offer_unlock"][0]["level"] == 2
    assert start["offer_unlock"][0]["item"]["id"] == "gun1"
    assert start["skill_level_reward"][0] == {"name": "Endurance", "level": 1}
    assert start["trader_unlock"][0]["slug"] == "therapist"
    assert start["craft_unlock"][0]["station"]["slug"] == "workbench"
    assert start["craft_unlock"][0]["item"]["id"] == "ammo1"
    assert start["achievement"][0]["name"] == "Welcome"
    assert start["customization"][0]["id"] == "c1"
    assert detail["fail_rewards"]["trader_standing"][0]["standing"] == -0.2
    later = tasks.project_task_detail(
        payload["tasks"]["t2"],
        payload["locale"],
        tasks_by_id=payload["tasks"],
    )
    assert later is not None
    assert later["task_requirements"][0]["id"] == "t1"
    assert later["task_requirements"][0]["name"] == "首秀"


def test_project_objective_structured_fields():
    detail = tasks.project_task_detail(
        {
            "id": "shoot",
            "name": "Shoot",
            "trader": PRAPOR,
            "objectives": [
                {
                    "id": "o-s",
                    "type": "shoot",
                    "description": "kill",
                    "targetNames": ["Scavs"],
                    "bodyParts": ["Head"],
                    "shotType": "Kill",
                    "distance": {"compareMethod": ">=", "value": 40},
                    "usingWeapon": ["gun1"],
                    "usingWeaponMods": [["mod1"]],
                    "wearing": [["hat1", "hat2"]],
                    "notWearing": ["mask1"],
                    "timeFromHour": 22,
                    "timeUntilHour": 6,
                    "enemyHealthEffect": {
                        "bodyParts": ["Head"],
                        "effects": ["Pain"],
                    },
                },
                {
                    "id": "o-b",
                    "type": "buildWeapon",
                    "description": "build",
                    "containsAll": ["grip1"],
                    "containsCategory": [{"id": "cat1", "name": "Sights", "normalizedName": "sights"}],
                    "attributes": [
                        {
                            "name": "ergonomics",
                            "requirement": {"compareMethod": ">=", "value": 30},
                        }
                    ],
                },
                {
                    "id": "o-h",
                    "type": "hideoutStation",
                    "hideoutStation": {
                        "id": "st1",
                        "name": "Workbench",
                        "normalizedName": "workbench",
                    },
                    "stationLevel": 2,
                },
                {
                    "id": "o-t",
                    "type": "taskStatus",
                    "task": "t2",
                    "status": ["complete"],
                },
                {
                    "id": "o-i",
                    "type": "giveItem",
                    "item": "dog",
                    "dogTagLevel": 4,
                    "minDurability": 0,
                    "maxDurability": 50,
                },
            ],
        },
        {"t2 name": "验收"},
        tasks_by_id={
            "t2": {
                "id": "t2",
                "name": "Checking",
                "trader": PRAPOR,
                "normalizedName": "checking",
            }
        },
    )
    assert detail is not None
    shoot, build, hideout, related, item = detail["objectives"]
    assert shoot["target_names"] == ["Scavs"]
    assert shoot["body_parts"] == ["头部"]
    assert shoot["distance"]["value"] == 40
    assert shoot["using_weapon"][0]["id"] == "gun1"
    assert shoot["using_weapon_mods"][0][0]["id"] == "mod1"
    assert [r["id"] for r in shoot["wearing"][0]] == ["hat1", "hat2"]
    assert shoot["time_from_hour"] == 22
    assert shoot["enemy_health_effect"]["effects"] == ["疼痛"]
    assert build["contains_all"][0]["id"] == "grip1"
    assert build["contains_category"][0]["slug"] == "sights"
    assert build["attributes"][0]["name"] == "ergonomics"
    assert hideout["hideout_station"]["slug"] == "workbench"
    assert hideout["station_level"] == 2
    assert related["related_tasks"][0]["name"] == "验收"
    assert related["related_status"] == ["complete"]
    assert item["dog_tag_level"] == 4
    assert item["max_durability"] == 50


def test_project_build_weapon_build_attributes():
    detail = tasks.project_task_detail(
        {
            "id": "gs",
            "name": "Gunsmith",
            "trader": PRAPOR,
            "objectives": [
                {
                    "id": "o-b",
                    "type": "buildWeapon",
                    "item": "gun1",
                    "buildAttributes": {
                        "accuracy": {"value": 0, "compareMethod": ">="},
                        "durability": {"value": 60, "compareMethod": ">="},
                        "ergonomics": {"value": 21, "compareMethod": ">="},
                        "recoil": {"value": 500, "compareMethod": "<="},
                        "weight": {"value": 4.8, "compareMethod": "<="},
                        "width": {"value": 4, "compareMethod": ">="},
                        "height": {"value": 2, "compareMethod": ">="},
                    },
                }
            ],
        },
        {},
    )
    assert detail is not None
    attrs = {row["name"]: row for row in detail["objectives"][0]["attributes"]}
    assert attrs["ergonomics"]["value"] == 21
    assert attrs["recoil"]["compare_method"] == "<="
    assert attrs["durability"]["value"] == 60
    assert "accuracy" not in attrs
    assert "width" not in attrs
    assert "height" not in attrs


def test_named_ref_category_uses_locale():
    ref = tasks._named_ref(
        "59ba36404bdc2d1c198b456c",
        {"59ba36404bdc2d1c198b456c Name": "消音器"},
        kind="category",
    )
    assert ref["name"] == "消音器"
    assert ref["id"] == "59ba36404bdc2d1c198b456c"


def test_collect_raid_prep_includes_gunsmith_and_other_maps():
    mechanic = "5a7c2eca46aef81a7ca2145d"
    payload = {
        "tasks": {
            "on-map": {
                "id": "on-map",
                "name": "On streets",
                "trader": PRAPOR,
                "map": STREETS,
                "objectives": [{"id": "v", "type": "visit", "maps": [STREETS]}],
            },
            "gunsmith": {
                "id": "gunsmith",
                "name": "Gunsmith - Part 1",
                "trader": mechanic,
                "objectives": [
                    {
                        "id": "o-b",
                        "type": "buildWeapon",
                        "item": "gun1",
                        "containsAll": ["grip1"],
                    }
                ],
            },
        },
        "locale": {},
    }
    _name, rows = tasks.collect_raid_prep_rows(payload, "streets")
    by_id = {r["id"]: r for r in rows}
    assert by_id["on-map"]["on_this_map"] is True
    assert by_id["gunsmith"]["on_this_map"] is False
    assert by_id["gunsmith"]["has_map_markers"] is False
    stripped = tasks.strip_raid_prep_catalog(by_id["gunsmith"])
    assert "buildWeapon" in stripped["objective_types"]
    assert stripped["on_this_map"] is False


def test_task_detail_fills_images_from_tasks_dump(tmp_path) -> None:
    """成就 / 声望 / 外观目录读 json.tarkov.dev 的 tasks 文件，不另查补集表。"""
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from app.core.database import Base
    from app.services.tarkov import upstream as upstream_svc
    from app.services.tarkov.game_mode import game_mode_scope

    eng = create_engine(f"sqlite:///{tmp_path / 'tarkov.db'}")
    Base.metadata.create_all(bind=eng)
    db = sessionmaker(bind=eng, autoflush=False)()
    try:
        with game_mode_scope("pvp"):
            upstream_svc.persist_raw(
                db,
                "tasks",
                {
                    "data": {
                        "tasks": {
                            "t1": {
                                "id": "t1",
                                "name": "Debut",
                                "trader": PRAPOR,
                                "objectives": [],
                                "requiredPrestige": {"id": "p1"},
                                "startRewards": {
                                    "achievement": [{"id": "ach1"}],
                                },
                                "finishRewards": {
                                    "customization": [{"id": "c1"}],
                                },
                            }
                        },
                        "achievements": {
                            "ach1": {
                                "id": "ach1",
                                "name": "欢迎",
                                "imageLink": "https://img/a.png",
                            }
                        },
                        "prestige": {
                            "p1": {
                                "id": "p1",
                                "name": "声望 1",
                                "prestigeLevel": 1,
                                "imageLink": "https://img/p.png",
                            }
                        },
                        "customization": {
                            "c1": {
                                "id": "c1",
                                "name": "帽子",
                                "imageLink": "https://img/c.png",
                            }
                        },
                    }
                },
                source="json.tarkov.dev",
                note="tasks",
            )
            detail = tasks.get_task_detail(db, "t1")
    finally:
        db.close()
        eng.dispose()
    achievement = detail["start_rewards"]["achievement"][0]
    assert achievement["name"] == "欢迎"
    assert achievement["image_link"] == "https://img/a.png"
    assert detail["required_prestige"]["name"] == "声望 1"
    assert detail["required_prestige"]["prestige_level"] == 1
    assert detail["required_prestige"]["image_link"] == "https://img/p.png"
    customization = detail["finish_rewards"]["customization"][0]
    assert customization["name"] == "帽子"
    assert customization["image_link"] == "https://img/c.png"


@pytest.fixture
def detail_engine(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'detail.db'}")
    for model in upstream.RAW_MODELS.values():
        model.__table__.create(engine)
    monkeypatch.setattr("app.core.platform_deps.is_feature_enabled", lambda _db, _feature: True)
    try:
        with Session(engine) as db:
            for mode in ("pvp", "pve"):
                with game_mode_scope(mode):
                    rows = _envelope()["tasks"]
                    rows["station"] = {
                        "id": "station",
                        "name": "Upgrade",
                        "trader": PRAPOR,
                        "objectives": [{"id": "s", "type": "hideoutStation", "hideoutStation": "bench"}],
                    }
                    rows["craft"] = {
                        "id": "craft",
                        "name": "Craft",
                        "trader": PRAPOR,
                        "finishRewards": {"craftUnlock": ["recipe"]},
                    }
                    rows["exit"] = {
                        "id": "exit",
                        "name": "Travel",
                        "trader": PRAPOR,
                        "objectives": [{"id": "e", "type": "extract", "exitName": "WOO_TRANSIT_17"}],
                    }
                    for key, value in {
                        "tasks": {"tasks": rows},
                        "items": {"items": {"item1": {"id": "item1", "name": mode + " reward"}}},
                        "maps_zh": {"WOO_TRANSIT_17_DESC": "前往灯塔"},
                    }.items():
                        resource, _, lang = key.partition("_")
                        upstream.persist_raw(
                            db, resource, {"data": value}, lang=lang, source="json.tarkov.dev", note="fixture"
                        )
        yield engine
    finally:
        tasks._task_detail_cache.clear()
        engine.dispose()


def _unavailable(*args, **kwargs):
    raise RuntimeError("fixture temporarily unavailable")


def _reward(detail):
    return detail["finish_rewards"]["items"][0]["name"]


@pytest.mark.parametrize("failure", ["peek_items_index", "_row_from_raw"])
def test_task_detail_recovers_item_with_same_version(detail_engine, monkeypatch, failure):
    with Session(detail_engine) as db, game_mode_scope("pvp"):
        parts = tasks.task_detail_cache_parts(db)
        with monkeypatch.context() as patch:
            patch.setattr(catalog, failure, _unavailable)
            assert _reward(tasks.get_task_detail(db, "t1")) != "pvp reward"
        assert tasks.task_detail_cache_parts(db) == parts
        recovered = tasks.get_task_detail(db, "t1")
        assert _reward(recovered) == "pvp reward"
        recovered["finish_rewards"]["items"].clear()
        monkeypatch.setattr(catalog, "peek_items_index", _unavailable)
        assert _reward(tasks.get_task_detail(db, "t1")) == "pvp reward"


@pytest.mark.parametrize("task_id", ["station", "craft"])
def test_task_detail_recovers_guide_with_same_version(detail_engine, monkeypatch, task_id):
    def value(detail):
        if task_id == "station":
            return detail["objectives"][0]["hideout_station"]["name"]
        return detail["finish_rewards"]["craft_unlock"][0]["level"]

    parsed = {"stations": [{"id": "bench", "name": "工作台"}], "crafts": [{"id": "recipe", "level": 3}]}
    expected = "工作台" if task_id == "station" else 3
    with Session(detail_engine) as db, game_mode_scope("pve"):
        monkeypatch.setattr(guides, "load_parsed_guides", _unavailable)
        assert value(tasks.get_task_detail(db, task_id)) != expected
        monkeypatch.setattr(guides, "load_parsed_guides", lambda db: ("fixture", parsed, None, None))
        assert value(tasks.get_task_detail(db, task_id)) == expected


def test_task_detail_recovers_map_locale_with_same_version(detail_engine, monkeypatch):
    load = upstream.load_locale_map

    def fail_maps(db, resource, **kwargs):
        if resource == "maps":
            return _unavailable()
        return load(db, resource, **kwargs)

    with Session(detail_engine) as db, game_mode_scope("pvp"):
        with monkeypatch.context() as patch:
            patch.setattr(upstream, "load_locale_map", fail_maps)
            assert "前往灯塔" not in tasks.get_task_detail(db, "exit")["objectives"][0]["exit_name"]
        assert "前往灯塔" in tasks.get_task_detail(db, "exit")["objectives"][0]["exit_name"]


@pytest.mark.parametrize("mode", ["pvp", "pve"])
@pytest.mark.parametrize("conditional", [False, True])
def test_task_detail_http_recovery(detail_engine, monkeypatch, mode, conditional):
    def request_db():
        with Session(detail_engine) as db:
            yield db

    app = FastAPI()
    app.include_router(tarkov.router)
    app.dependency_overrides[get_db] = request_db

    async def check():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            path = f"/tarkov/tasks/t1?game_mode={mode}"
            headers = {}
            if conditional:
                first = await client.get(path)
                assert _reward(first.json()) == mode + " reward"
                headers = {"If-None-Match": first.headers["etag"]}
                tasks._task_detail_cache.clear()
            with monkeypatch.context() as patch:
                patch.setattr(catalog, "peek_items_index", _unavailable)
                partial = await client.get(path, headers=headers)
                assert partial.status_code == 200
                assert _reward(partial.json()) != mode + " reward"
                assert "etag" not in partial.headers
                assert "no-store" in partial.headers["cache-control"]
            full = await client.get(path)
            assert full.status_code == 200
            assert _reward(full.json()) == mode + " reward"
            cached = await client.get(path, headers={"If-None-Match": full.headers["etag"]})
            assert cached.status_code == 304 and not cached.content
            assert (await client.get(f"/tarkov/tasks/unknown?game_mode={mode}")).status_code == 404

    asyncio.run(check())


def test_task_detail_empty_references_remain_cacheable(detail_engine, monkeypatch):
    from fastapi import Request, Response

    with Session(detail_engine) as db, game_mode_scope("pvp"):
        monkeypatch.setattr(catalog, "peek_items_index", _unavailable)
        response = Response()
        request = Request({"type": "http", "headers": []})
        body = tarkov.guides_tarkov_task_detail("t2", request, response, db)
        assert body.id == "t2" and response.headers["etag"]


def test_rf060_prereqs_unlocks_and_task_lines_agree() -> None:
    from app.services.tarkov.task_lines import index_task_lines

    tasks_by_id = {
        "a": {
            "id": "a",
            "name": "Task A",
            "normalizedName": "task-a",
            "trader": PRAPOR,
            "objectives": [],
            "taskRequirements": [],
        },
        "by_task_id": {
            "id": "by_task_id",
            "name": "By TaskId",
            "normalizedName": "by-task-id",
            "trader": PRAPOR,
            "objectives": [],
            "taskRequirements": [{"taskId": "a", "status": ["completed"]}],
        },
        "empty_status": {
            "id": "empty_status",
            "name": "Empty Status",
            "normalizedName": "empty-status",
            "trader": PRAPOR,
            "objectives": [],
            "taskRequirements": [{"task": "a", "status": []}],
        },
        "dup_active_complete": {
            "id": "dup_active_complete",
            "name": "Dup Active Complete",
            "normalizedName": "dup-active-complete",
            "trader": PRAPOR,
            "objectives": [],
            "taskRequirements": [
                {"task": "a", "status": ["active"]},
                {"task": "a", "status": ["complete"]},
            ],
        },
        "dup_flex": {
            "id": "dup_flex",
            "name": "Dup Flex",
            "normalizedName": "dup-flex",
            "trader": PRAPOR,
            "objectives": [],
            "taskRequirements": [
                {"task": "a", "status": ["complete"]},
                {"task": {"id": "a"}, "status": ["fail"]},
            ],
        },
        "unknown_status": {
            "id": "unknown_status",
            "name": "Unknown Status",
            "normalizedName": "unknown-status",
            "trader": PRAPOR,
            "objectives": [],
            "taskRequirements": [{"task": "a", "status": ["Mystery"]}],
        },
    }
    line_idx = index_task_lines(tasks_by_id, {})
    detail_a = tasks.project_task_detail(tasks_by_id["a"], {}, tasks_by_id=tasks_by_id)
    assert detail_a is not None
    unlock_by_id = {row["id"]: row for row in detail_a["unlocks"]}

    for tid in ("by_task_id", "empty_status", "dup_active_complete", "dup_flex", "unknown_status"):
        detail = tasks.project_task_detail(tasks_by_id[tid], {}, tasks_by_id=tasks_by_id)
        assert detail is not None
        assert [r["id"] for r in detail["task_requirements"]] == ["a"], tid
        assert tid in unlock_by_id, tid
        assert unlock_by_id[tid]["status"] == detail["task_requirements"][0]["status"], tid

    assert line_idx["by_task_id"]["prereq_ids"] == ["a"]
    assert line_idx["empty_status"]["prereq_ids"] == ["a"]
    assert line_idx["dup_active_complete"]["prereq_ids"] == ["a"]
    assert line_idx["dup_flex"]["fail_or_complete_ids"] == ["a"]
    assert line_idx["dup_flex"]["prereq_ids"] == []
    assert line_idx["dup_flex"]["fail_prereq_ids"] == []
    assert line_idx["unknown_status"]["prereq_ids"] == []
    assert unlock_by_id["by_task_id"]["status"] == ["complete"]
    assert unlock_by_id["empty_status"]["status"] == ["complete"]
    assert unlock_by_id["dup_active_complete"]["status"] == ["active", "complete"]
    assert unlock_by_id["dup_flex"]["status"] == ["complete", "failed"]
    assert unlock_by_id["unknown_status"]["status"] == ["Mystery"]


def test_rf070_zone_dedupe_includes_map_geometry_height_and_order() -> None:
    from app.services.tarkov.tasks_projection import _project_zones, _zone_dedupe_key

    factory = {"id": "factory-id", "normalizedName": "factory", "name": "Factory"}
    customs = {"id": "customs-id", "normalizedName": "customs", "name": "Customs"}

    k_fac = _zone_dedupe_key("z1", {"x": 10.1, "y": 1.0, "z": 20.0}, [], map_key="factory-id")
    k_cus = _zone_dedupe_key("z2", {"x": 10.2, "y": 1.0, "z": 20.0}, [], map_key="customs-id")
    assert k_fac != k_cus

    # Cross-map near-identical points, sub-meter distinct points, same-centroid different outlines,
    # different height bands, genuine 0 vs unknown y, and exact duplicate / rotated polygon.
    square = [
        {"x": 0, "y": 1, "z": 0},
        {"x": 4, "y": 1, "z": 0},
        {"x": 4, "y": 1, "z": 4},
        {"x": 0, "y": 1, "z": 4},
    ]
    square_rot_rev = [square[2], square[1], square[0], square[3]]
    diamond = [
        {"x": 2, "y": 1, "z": -1},
        {"x": 5, "y": 1, "z": 2},
        {"x": 2, "y": 1, "z": 5},
        {"x": -1, "y": 1, "z": 2},
    ]
    zones = [
        {"id": "z_fac", "map": factory, "position": {"x": 10.1, "y": 1, "z": 20}},
        {"id": "z_cus", "map": customs, "position": {"x": 10.2, "y": 1, "z": 20}},
        {"id": "z_near", "map": factory, "position": {"x": 10.2, "y": 1, "z": 20}},
        {"id": "z_sq", "map": factory, "outline": square, "bottom": 0, "top": 3},
        {"id": "z_sq", "map": factory, "outline": square_rot_rev, "bottom": 0, "top": 3},
        {"id": "z_dia", "map": factory, "outline": diamond, "bottom": 0, "top": 3},
        {"id": "z_sq_f2", "map": factory, "outline": square, "bottom": 4, "top": 7},
        {"id": "z_y0", "map": factory, "position": {"x": 30, "y": 0, "z": 30}},
        {"id": "z_ynone", "map": factory, "position": {"x": 30, "z": 30}},
    ]
    out_fwd = _project_zones(zones, {})
    out_rev = _project_zones(list(reversed(zones)), {})
    assert len(out_fwd) == 8
    assert len(out_rev) == 8
    assert {r["id"] for r in out_fwd} == {r["id"] for r in out_rev}


def test_rf071_project_point_and_schemas_preserve_unknown_height() -> None:
    from app.api.guides.schemas import (
        TarkovBossSpawnPointOut,
        TarkovMapPointOut,
        TarkovMapSpawnOut,
        TarkovTaskPointOut,
    )
    from app.services.tarkov.tasks_projection import _project_point

    assert _project_point({"x": 1, "y": 0, "z": 2}) == {"x": 1.0, "y": 0.0, "z": 2.0}
    assert _project_point({"x": 1, "y": -3.5, "z": 2}) == {"x": 1.0, "y": -3.5, "z": 2.0}
    assert _project_point({"x": 1, "z": 2}) == {"x": 1.0, "y": None, "z": 2.0}
    assert _project_point({"x": 1, "y": "bad", "z": 2}) == {"x": 1.0, "y": None, "z": 2.0}
    assert _project_point({"x": 1, "y": float("nan"), "z": 2}) == {"x": 1.0, "y": None, "z": 2.0}

    assert TarkovTaskPointOut(x=1, y=None, z=2).y is None
    assert TarkovTaskPointOut(x=1, y=0, z=2).y == 0.0
    assert TarkovBossSpawnPointOut(x=1, y=None, z=2).y is None
    assert TarkovMapPointOut(x=1, y=None, z=2).y is None
    assert TarkovMapSpawnOut(kind="pmc", x=1, y=None, z=2).y is None


def test_rf061_task_requirement_schema_preserves_missing_flag() -> None:
    from app.api.guides.schemas import TarkovTaskDetailOut, TarkovTaskRequirementOut
    from app.services.tarkov.tasks_projection import _project_task_requirements

    reqs = _project_task_requirements(
        [
            {"task": "known_t", "status": ["complete"]},
            {"task": "disabled_t", "status": ["complete"]},
        ],
        {},
        tasks_by_id={"known_t": {"id": "known_t", "name": "已知任务", "trader": PRAPOR}},
    )
    assert reqs[0]["missing"] is False
    assert reqs[1]["missing"] is True
    validated = [TarkovTaskRequirementOut.model_validate(item) for item in reqs]
    assert [item.missing for item in validated] == [False, True]
    detail = TarkovTaskDetailOut.model_validate({"id": "cur", "name": "当前任务", "task_requirements": reqs})
    assert [item.missing for item in detail.task_requirements] == [False, True]
    assert TarkovTaskRequirementOut(id="legacy").missing is False


def test_rf062_project_task_detail_trader_requirements_three_state() -> None:
    legacy_reqs = [{"trader": PRAPOR, "requirementType": "level", "value": 3}]
    absent = tasks.project_task_detail(
        {"id": "t-absent", "name": "Absent", "trader": PRAPOR, "traderLevelRequirements": legacy_reqs},
        {},
    )
    assert absent is not None
    assert len(absent["trader_requirements"]) == 1
    assert absent["trader_requirements"][0]["value"] == 3
    assert absent["min_trader_level"] == 3

    cleared = tasks.project_task_detail(
        {
            "id": "t-cleared",
            "name": "Cleared",
            "trader": PRAPOR,
            "traderRequirements": [],
            "traderLevelRequirements": legacy_reqs,
        },
        {},
    )
    assert cleared is not None
    assert cleared["trader_requirements"] == []
    assert cleared["min_trader_level"] == 1

    overridden = tasks.project_task_detail(
        {
            "id": "t-overridden",
            "name": "Overridden",
            "trader": PRAPOR,
            "traderRequirements": [
                {"trader": PRAPOR, "requirementType": "level", "value": 2},
                {"trader": THERAPIST, "requirementType": "reputation", "value": 0.5, "compareMethod": ">="},
            ],
            "traderLevelRequirements": legacy_reqs,
        },
        {},
    )
    assert overridden is not None
    assert [(r["slug"], r["value"]) for r in overridden["trader_requirements"]] == [
        ("prapor", 2.0),
        ("therapist", 0.5),
    ]
    assert overridden["min_trader_level"] == 2


def test_rf065_fail_conditions_keyed_by_task_id_with_missing_id_fallback() -> None:
    from app.services.tarkov.tasks_projection import _project_fail_conditions

    tasks_by_id = {
        "price1": {"id": "price1", "name": "The Price of Independence", "trader": PRAPOR},
        "price2": {"id": "price2", "name": "The Price of Independence", "trader": PRAPOR},
        "curio": {"id": "curio", "name": "Out of Curiosity", "trader": PRAPOR},
    }
    raw_conditions = [
        {"id": "f1", "type": "taskStatus", "task": "price1", "status": ["complete"]},
        {"id": "f2", "type": "taskStatus", "task": "price2", "status": ["complete"]},
        {"id": "f3", "type": "taskStatus", "task": "curio", "status": ["complete"]},
        {"id": "f4", "type": "taskStatus", "task": {"id": "CURIO", "name": "Duplicate"}, "status": ["complete"]},
        {"id": "f5", "type": "taskStatus", "task": {"name": "Mystery Task"}, "status": ["complete"]},
        {"id": "f6", "type": "taskStatus", "task": {"name": "  mystery   task  "}, "status": ["complete"]},
        {"id": "f7", "type": "taskStatus", "task": {"name": "Mystery Task"}, "status": ["fail"]},
    ]
    zh_locale = {
        "price1 name": "独立的代价",
        "price2 name": "独立的代价",
        "curio name": "好奇心",
    }
    en_locale = {
        "price1 name": "The Price of Independence",
        "price2 name": "The Price of Independence",
        "curio name": "Out of Curiosity",
    }

    zh_out = _project_fail_conditions(raw_conditions, zh_locale, tasks_by_id=tasks_by_id)
    en_out = _project_fail_conditions(raw_conditions, en_locale, tasks_by_id=tasks_by_id)

    # Same-name distinct IDs preserved; duplicate same ID deduped; missing ID deduped by name+condition.
    zh_task_ids = [row["tasks"][0]["id"] for row in zh_out]
    en_task_ids = [row["tasks"][0]["id"] for row in en_out]
    assert zh_task_ids == ["price1", "price2", "curio", "", ""]
    assert en_task_ids == zh_task_ids
    assert [row["tasks"][0]["name"] for row in zh_out[:2]] == ["独立的代价", "独立的代价"]
    assert [row["tasks"][0]["name"] for row in en_out[:2]] == [
        "The Price of Independence",
        "The Price of Independence",
    ]
    assert [row["status"] for row in zh_out[3:]] == [["complete"], ["fail"]]


def test_new_map_ids_resolve_without_hex_ids() -> None:
    from app.services.tarkov.tasks_localize import MAP_BY_ID

    assert MAP_BY_ID["6abfb97d7cf98258c40ebf11"] == ("end-of-the-line", "末路")
    assert MAP_BY_ID["6a294a5b5eb5f9a1700417b7"] == ("the-lab-dark", "暗室")


def test_zones_name_and_non_task_fail_condition_details() -> None:
    from app.services.tarkov.tasks_projection import _project_fail_conditions, _project_zones

    locale = {
        "zone_alpha": "宿舍区",
        "item1 Name": "头盔",
        "item2 Name": "医疗包",
    }
    zones = _project_zones(
        [{"id": "z1", "name": "zone_alpha", "map": CUSTOMS, "position": {"x": 1, "y": 2, "z": 3}}],
        locale,
    )
    assert zones[0]["name"] == "宿舍区"

    raw_conditions = [
        {
            "id": "f_shoot",
            "type": "shoot",
            "shotType": "headshot",
            "count": 1,
            "targetNames": ["PMC"],
            "maps": [CUSTOMS],
            "timeFromHour": 22,
            "timeUntilHour": 5,
            "notWearing": ["item1"],
        },
        {
            "id": "f_use",
            "type": "useItem",
            "useAny": ["item2"],
            "maps": ["6abfb97d7cf98258c40ebf11"],
        },
    ]
    out = _project_fail_conditions(raw_conditions, locale)
    assert len(out) == 2
    assert out[0]["shot_type"] == "headshot"
    assert out[0]["count"] == 1
    assert out[0]["time_from_hour"] == 22
    assert out[0]["time_until_hour"] == 5
    assert out[0]["not_wearing"][0]["name"] == "头盔"
    assert out[0]["maps"][0]["slug"] == "customs"
    assert out[1]["use_any"][0]["name"] == "医疗包"
    assert out[1]["maps"][0]["name"] == "末路"
