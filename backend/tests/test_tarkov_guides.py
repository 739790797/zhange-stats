"""Unit tests for tarkov hideout / barter / craft parse."""

from __future__ import annotations

from app.services.tarkov.guides import (
    assemble_guides_envelope,
    parse_barters,
    parse_crafts,
    parse_hideout_stations,
)
from app.services.tarkov.tasks import TRADER_BY_ID

PRAPOR = next(tid for tid, (slug, _name) in TRADER_BY_ID.items() if slug == "prapor")
STATION_ID = "station-workbench"


def _payload() -> dict:
    return {
        "hideout": {
            STATION_ID: {
                "id": STATION_ID,
                "name": "hideout_workbench",
                "normalizedName": "workbench",
                "imageLink": "https://assets.tarkov.dev/workbench.png",
                "levels": [
                    {
                        "id": "lv1",
                        "level": 1,
                        "constructionTime": 3600,
                        "description": "workbench_lv1",
                        "itemRequirements": [
                            {
                                "item": "item1",
                                "count": 2,
                                "attributes": {"foundInRaid": True},
                            }
                        ],
                        "stationLevelRequirements": [{"station": "station-generator", "level": 1}],
                        "traderRequirements": [{"trader": PRAPOR, "level": 2}],
                        "skillRequirements": [{"skill": "hideout_mgmt", "level": 3}],
                        "bonuses": [
                            {
                                "type": "ExperienceRate",
                                "name": "hideout_ExperienceRate",
                                "value": 0.15,
                                "passive": True,
                                "production": False,
                            }
                        ],
                    }
                ],
            },
            "station-generator": {
                "id": "station-generator",
                "name": "hideout_generator",
                "normalizedName": "generator",
                "imageLink": "",
                "levels": [
                    {
                        "id": "g1",
                        "level": 1,
                        "constructionTime": 0,
                        "itemRequirements": [{"item": "fuel", "count": 1}],
                    }
                ],
            },
        },
        "locale": {
            "hideout_workbench": "工作台",
            "hideout_generator": "发电机",
            "workbench_lv1": "解锁制作",
            "hideout_mgmt": "藏身处管理",
            "hideout_ExperienceRate": "额外经验",
        },
        "barters": [
            {
                "id": "b1",
                "trader": PRAPOR,
                "minTraderLevel": 2,
                "taskUnlock": "task-1",
                "requiredItems": [{"item": "item1", "count": 3}],
                "offeredItem": {"item": "item2", "count": 1},
            },
            {
                "id": "skip",
                "trader": PRAPOR,
                "requiredItems": [{"item": "item1", "count": 1}],
                "offeredItem": {},
            },
        ],
        "crafts": [
            {
                "id": "c1",
                "station": STATION_ID,
                "level": 1,
                "duration": 120,
                "requiredItems": [{"item": "item1", "count": 1.5}],
                "productItem": {"item": "item2", "count": 1},
            }
        ],
    }


def test_assemble_guides_envelope_from_dumps() -> None:
    src = _payload()
    envelope = assemble_guides_envelope(
        {"data": src["hideout"]},
        barters_payload={"data": src["barters"]},
        crafts_payload={"data": src["crafts"]},
        locale=src["locale"],
    )
    rows = parse_hideout_stations(envelope)
    assert any(r["name"] == "工作台" for r in rows)
    assert len(parse_barters(envelope)) == 1
    assert parse_crafts(envelope)[0]["station_slug"] == "workbench"


def test_parse_hideout_stations() -> None:
    rows = parse_hideout_stations(_payload())
    by_slug = {str(r["slug"]): r for r in rows}
    bench = by_slug["workbench"]
    assert bench["name"] == "工作台"
    level = bench["levels"][0]
    assert level["construction_time"] == 3600
    assert level["description"] == "解锁制作"
    assert level["item_requirements"][0] == {
        "id": "item1",
        "count": 2,
        "found_in_raid": True,
        "tool": False,
        "functional": False,
        "min_level": None,
        "base_id": "",
    }
    assert level["trader_requirements"][0]["slug"] == "prapor"
    assert level["trader_requirements"][0]["level"] == 2
    assert level["station_requirements"][0]["station_slug"] == "generator"
    assert level["station_requirements"][0]["station_name"] == "发电机"
    assert level["skill_requirements"][0]["skill_id"] == "hideout_mgmt"
    assert level["skill_requirements"][0]["skill"] == "藏身处管理"
    assert level["bonuses"][0]["type"] == "ExperienceRate"
    assert level["bonuses"][0]["name"] == "额外经验"


def test_parse_barters_skips_empty_offer() -> None:
    rows = parse_barters(_payload())
    assert len(rows) == 1
    row = rows[0]
    assert row["trader_slug"] == "prapor"
    assert row["min_trader_level"] == 2
    assert row["task_unlock"] == "task-1"
    assert row["offered_item"]["id"] == "item2"
    assert row["required_items"][0]["count"] == 3


def test_parse_crafts_resolves_station() -> None:
    rows = parse_crafts(_payload())
    assert len(rows) == 1
    row = rows[0]
    assert row["station_slug"] == "workbench"
    assert row["station_name"] == "工作台"
    assert row["duration"] == 120
    assert row["required_items"][0]["count"] == 1.5
    assert row["product_item"]["id"] == "item2"


def test_parse_crafts_tools_quest_items_and_editions() -> None:
    payload = _payload()
    payload["crafts"][0].update(
        {
            "requiredItems": [
                {"item": "wrench", "count": 1, "attributes": {"tool": True}},
                {"item": "wire", "count": 2, "attributes": {"functional": True}},
            ],
            "requiredQuestItems": [
                {"item": "qi1", "count": 1, "consumed": False},
                {"item": "qi2", "count": 2, "consumed": True},
            ],
            "gameEditions": ["eod", "unheard"],
        }
    )
    row = parse_crafts(payload)[0]
    assert row["required_items"][0]["tool"] is True
    assert row["required_items"][0]["functional"] is False
    assert row["required_items"][1]["tool"] is False
    assert row["required_items"][1]["functional"] is True
    assert row["required_quest_items"] == [
        {"id": "qi1", "count": 1, "consumed": False},
        {"id": "qi2", "count": 2, "consumed": True},
    ]
    assert row["game_editions"] == ["eod", "unheard"]


def test_parse_barters_limits_min_level_and_base_id() -> None:
    payload = _payload()
    payload["barters"][0].update(
        {
            "buyLimit": 2,
            "restockAmount": 100,
            "requiredItems": [{"item": "dogtag", "count": 3, "attributes": {"minLevel": 25}}],
            "offeredItem": {"item": "preset1", "count": 1, "baseId": "gun1"},
        }
    )
    row = parse_barters(payload)[0]
    assert row["buy_limit"] == 2
    assert row["restock_amount"] == 100
    assert row["required_items"][0]["min_level"] == 25
    assert row["offered_item"]["base_id"] == "gun1"
