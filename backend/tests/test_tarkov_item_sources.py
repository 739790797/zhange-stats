"""物品来源：items dump 无来源字段，从 barters/crafts/tasks 反查。"""

from __future__ import annotations

from app.services.tarkov.guides import parse_barters, parse_crafts, parse_hideout_stations
from app.services.tarkov.item_sources import (
    QUEST_KIND_FINISH,
    QUEST_KIND_START,
    attach_item_sources,
    collect_item_drops,
    collect_item_sources,
    collect_item_uses,
    empty_item_sources,
    empty_item_uses,
)
from app.services.tarkov.tasks import TRADER_BY_ID

PRAPOR = next(tid for tid, (slug, _name) in TRADER_BY_ID.items() if slug == "prapor")
STATION_ID = "station-workbench"


def _guides_payload() -> dict:
    return {
        "hideout": {
            STATION_ID: {
                "id": STATION_ID,
                "name": "hideout_workbench",
                "normalizedName": "workbench",
                "levels": [
                    {
                        "id": "lv1",
                        "level": 1,
                        "itemRequirements": [{"item": "bolt", "count": 4}],
                    }
                ],
            }
        },
        "locale": {"hideout_workbench": "工作台"},
        "barters": [
            {
                "id": "b1",
                "trader": PRAPOR,
                "minTraderLevel": 2,
                "taskUnlock": "task-1",
                "requiredItems": [{"item": "bolt", "count": 3}],
                "offeredItem": {"item": "target", "count": 1},
            },
            {
                "id": "b-other",
                "trader": PRAPOR,
                "minTraderLevel": 1,
                "requiredItems": [{"item": "target", "count": 1}],
                "offeredItem": {"item": "other", "count": 1},
            },
        ],
        "crafts": [
            {
                "id": "c1",
                "station": STATION_ID,
                "level": 1,
                "duration": 120,
                "requiredItems": [{"item": "bolt", "count": 2}],
                "productItem": {"item": "target", "count": 1},
            },
            {
                "id": "c-other",
                "station": STATION_ID,
                "level": 2,
                "duration": 10,
                "requiredItems": [{"item": "target", "count": 1}],
                "productItem": {"item": "other", "count": 1},
            },
        ],
    }


def _task_rows() -> list[dict]:
    return [
        {
            "id": "t-finish",
            "name": "t-finish Name",
            "normalizedName": "debut",
            "trader": PRAPOR,
            "startRewards": {"items": []},
            "finishRewards": {"items": [{"item": "target", "count": 2}]},
        },
        {
            "id": "t-start",
            "name": "Starting Out",
            "trader": PRAPOR,
            "startRewards": {"items": [{"item": "target", "count": 1}]},
            "finishRewards": {"items": [{"item": "other", "count": 1}]},
        },
        {
            "id": "t-nested",
            "name": "Pack Drop",
            "trader": PRAPOR,
            "finishRewards": {
                "items": [
                    {
                        "item": "pack",
                        "count": 1,
                        "contains": [{"item": "target", "count": 4}],
                    }
                ]
            },
        },
        {
            "id": "t-miss",
            "name": "Unrelated",
            "trader": PRAPOR,
            "finishRewards": {"items": [{"item": "other", "count": 9}]},
        },
        {
            "id": "t-use",
            "name": "Find Bolts",
            "trader": PRAPOR,
            "objectives": [
                {
                    "id": "o1",
                    "description": "上交螺栓",
                    "item": "bolt",
                    "count": 8,
                    "foundInRaid": True,
                }
            ],
            "neededKeys": [{"map": "factory", "keys": ["target"]}],
        },
        {
            "id": "t-wear",
            "name": "Wear It",
            "trader": PRAPOR,
            "objectives": [{"id": "o2", "description": "穿上目标", "wearing": [[{"id": "target"}]]}],
        },
    ]


def test_collect_item_sources_from_barter_craft_and_quest() -> None:
    payload = _guides_payload()
    sources = collect_item_sources(
        "target",
        barters=parse_barters(payload),
        crafts=parse_crafts(payload),
        tasks=_task_rows(),
        locale={"t-finish Name": "首秀"},
    )
    assert [row["id"] for row in sources["barters"]] == ["b1"]
    assert sources["barters"][0]["required_items"][0]["id"] == "bolt"
    assert [row["id"] for row in sources["crafts"]] == ["c1"]
    assert sources["crafts"][0]["station_slug"] == "workbench"
    kinds = {(row["id"], row["kind"], row["count"]) for row in sources["quest_rewards"]}
    assert kinds == {
        ("t-finish", QUEST_KIND_FINISH, 2),
        ("t-start", QUEST_KIND_START, 1),
        ("t-nested", QUEST_KIND_FINISH, 4),
    }
    finish = next(row for row in sources["quest_rewards"] if row["id"] == "t-finish")
    assert finish["name"] == "首秀"
    assert finish["trader_slug"] == "prapor"
    assert finish["steps"] == [
        {
            "id": "t-finish-finish",
            "type": QUEST_KIND_FINISH,
            "count": 2,
            "found_in_raid": None,
            "text": "",
        }
    ]


def test_collect_item_sources_merges_start_and_finish_steps() -> None:
    sources = collect_item_sources(
        "gift",
        tasks=[
            {
                "id": "t-both",
                "name": "Both Ends",
                "trader": PRAPOR,
                "startRewards": {"items": [{"item": "gift", "count": 1}]},
                "finishRewards": {"items": [{"item": "gift", "count": 2}]},
            }
        ],
    )
    assert len(sources["quest_rewards"]) == 1
    assert [step["type"] for step in sources["quest_rewards"][0]["steps"]] == [
        QUEST_KIND_START,
        QUEST_KIND_FINISH,
    ]
    assert [step["count"] for step in sources["quest_rewards"][0]["steps"]] == [1, 2]


def test_collect_item_sources_ignores_requirement_side() -> None:
    payload = _guides_payload()
    sources = collect_item_sources(
        "bolt",
        barters=parse_barters(payload),
        crafts=parse_crafts(payload),
        tasks=_task_rows(),
    )
    assert sources["barters"] == []
    assert sources["crafts"] == []
    assert sources["quest_rewards"] == []


def test_collect_item_sources_empty_id() -> None:
    assert collect_item_sources("") == empty_item_sources()


def test_collect_item_barters_fill_task_unlock_name() -> None:
    payload = _guides_payload()
    payload["barters"][0]["taskUnlock"] = "t-finish"
    barters = parse_barters(payload)
    locale = {"t-finish Name": "首秀"}
    sources = collect_item_sources(
        "target",
        barters=barters,
        tasks=_task_rows(),
        locale=locale,
    )
    assert sources["barters"][0]["task_unlock"] == "t-finish"
    assert sources["barters"][0]["task_unlock_name"] == "首秀"
    uses = collect_item_uses(
        "bolt",
        barters=barters,
        tasks=_task_rows(),
        locale=locale,
    )
    assert uses["barters"][0]["task_unlock_name"] == "首秀"
    unnamed = collect_item_sources("target", barters=parse_barters(_guides_payload()))
    assert unnamed["barters"][0]["task_unlock"] == "task-1"
    assert unnamed["barters"][0]["task_unlock_name"] == ""


def test_collect_item_crafts_fill_task_unlock_name() -> None:
    payload = _guides_payload()
    payload["crafts"][0]["taskUnlock"] = "t-finish"
    crafts = parse_crafts(payload)
    locale = {"t-finish Name": "首秀"}
    sources = collect_item_sources(
        "target",
        crafts=crafts,
        tasks=_task_rows(),
        locale=locale,
    )
    assert sources["crafts"][0]["task_unlock"] == "t-finish"
    assert sources["crafts"][0]["task_unlock_name"] == "首秀"
    uses = collect_item_uses(
        "bolt",
        crafts=crafts,
        tasks=_task_rows(),
        locale=locale,
    )
    assert uses["crafts"][0]["task_unlock_name"] == "首秀"
    unnamed = collect_item_sources("target", crafts=parse_crafts(_guides_payload()))
    assert unnamed["crafts"][0]["task_unlock_name"] == ""


def test_collect_item_uses_from_requirement_hideout_and_tasks() -> None:
    payload = _guides_payload()
    uses = collect_item_uses(
        "bolt",
        barters=parse_barters(payload),
        crafts=parse_crafts(payload),
        stations=parse_hideout_stations(payload),
        tasks=_task_rows(),
    )
    assert [row["id"] for row in uses["barters"]] == ["b1"]
    assert [row["id"] for row in uses["crafts"]] == ["c1"]
    assert uses["hideout"] == [
        {
            "station_id": STATION_ID,
            "station_slug": "workbench",
            "station_name": "工作台",
            "level": 1,
            "count": 4,
            "found_in_raid": False,
        }
    ]
    assert uses["tasks"][0]["id"] == "t-use"
    assert uses["tasks"][0]["count"] == 8
    assert uses["tasks"][0]["notes"] == ["上交螺栓"]
    assert uses["tasks"][0]["found_in_raid"] is True
    assert uses["tasks"][0]["steps"] == [
        {
            "id": "o1",
            "type": "",
            "count": 8,
            "found_in_raid": True,
            "text": "上交螺栓",
        }
    ]


def test_collect_item_uses_does_not_double_count_find_and_give() -> None:
    """找到 + 上交是同一批物品，需求数量取上交，不把两条 count 相加。"""
    uses = collect_item_uses(
        "battery",
        tasks=[
            {
                "id": "t-pair",
                "name": "管制材料",
                "trader": PRAPOR,
                "objectives": [
                    {
                        "id": "find",
                        "type": "findItem",
                        "description": "在战局中找到物品",
                        "item": "battery",
                        "count": 1,
                        "foundInRaid": True,
                    },
                    {
                        "id": "give",
                        "type": "giveItem",
                        "description": "上交物品",
                        "item": "battery",
                        "count": 1,
                    },
                    {
                        "id": "find-other",
                        "type": "findItem",
                        "item": "shell",
                        "count": 1,
                    },
                ],
            }
        ],
    )
    assert uses["tasks"][0]["id"] == "t-pair"
    assert uses["tasks"][0]["count"] == 1
    assert uses["tasks"][0]["found_in_raid"] is True
    assert [(step["type"], step["count"]) for step in uses["tasks"][0]["steps"]] == [
        ("findItem", 1),
        ("giveItem", 1),
    ]
    assert [step["text"] for step in uses["tasks"][0]["steps"]] == [
        "在战局中找到物品",
        "上交物品",
    ]

    find_only = collect_item_uses(
        "battery",
        tasks=[
            {
                "id": "t-find",
                "name": "只找",
                "trader": PRAPOR,
                "objectives": [
                    {
                        "id": "find",
                        "type": "findItem",
                        "item": "battery",
                        "count": 3,
                    }
                ],
            }
        ],
    )
    assert find_only["tasks"][0]["count"] == 3


def test_collect_item_uses_resolves_objective_locale_text() -> None:
    """dump 目标 description 是 locale key 时，步骤 text 用中文原文，不当成空。"""
    uses = collect_item_uses(
        "gpu",
        tasks=[
            {
                "id": "t-sell",
                "name": "奠定基石",
                "trader": PRAPOR,
                "objectives": [
                    {
                        "id": "sell-prapor",
                        "type": "sellItem",
                        "description": "sell-prapor description",
                        "item": "gpu",
                        "count": 50,
                    }
                ],
            }
        ],
        locale={"sell-prapor description": "卖任何物品给Prapor"},
    )
    assert uses["tasks"][0]["steps"][0]["text"] == "卖任何物品给Prapor"
    missing = collect_item_uses(
        "gpu",
        tasks=[
            {
                "id": "t-sell",
                "name": "奠定基石",
                "trader": PRAPOR,
                "objectives": [
                    {
                        "id": "sell-prapor",
                        "type": "sellItem",
                        "description": "sell-prapor description",
                        "item": "gpu",
                        "count": 50,
                    }
                ],
            }
        ],
    )
    assert missing["tasks"][0]["steps"][0]["text"] == ""


def test_collect_item_uses_splits_hideout_found_in_raid() -> None:
    payload = _guides_payload()
    payload["hideout"][STATION_ID]["levels"].append(
        {
            "id": "lv2",
            "level": 2,
            "itemRequirements": [
                {"item": "bolt", "count": 1},
                {
                    "item": "bolt",
                    "count": 3,
                    "attributes": {"foundInRaid": True},
                },
            ],
        }
    )
    uses = collect_item_uses(
        "bolt",
        stations=parse_hideout_stations(payload),
    )
    assert uses["hideout"] == [
        {
            "station_id": STATION_ID,
            "station_slug": "workbench",
            "station_name": "工作台",
            "level": 1,
            "count": 4,
            "found_in_raid": False,
        },
        {
            "station_id": STATION_ID,
            "station_slug": "workbench",
            "station_name": "工作台",
            "level": 2,
            "count": 1,
            "found_in_raid": False,
        },
        {
            "station_id": STATION_ID,
            "station_slug": "workbench",
            "station_name": "工作台",
            "level": 2,
            "count": 3,
            "found_in_raid": True,
        },
    ]


def test_collect_item_uses_needed_keys_and_wearing() -> None:
    payload = _guides_payload()
    uses = collect_item_uses(
        "target",
        barters=parse_barters(payload),
        crafts=parse_crafts(payload),
        stations=parse_hideout_stations(payload),
        tasks=_task_rows(),
    )
    assert [row["id"] for row in uses["barters"]] == ["b-other"]
    assert [row["id"] for row in uses["crafts"]] == ["c-other"]
    assert uses["hideout"] == []
    assert {row["id"] for row in uses["tasks"]} == {"t-use", "t-wear"}
    by_id = {row["id"]: row for row in uses["tasks"]}
    assert [step["type"] for step in by_id["t-use"]["steps"]] == ["neededKeys"]
    assert [step["type"] for step in by_id["t-wear"]["steps"]] == ["wearing"]


def test_collect_item_uses_empty_id() -> None:
    assert collect_item_uses("") == empty_item_uses()


def test_collect_item_drops_boss_and_non_boss() -> None:
    rows = [
        {
            "id": "bossKilla",
            "slug": "killa",
            "name": "Killa",
            "kind": "boss",
            "maps_label": "立交桥",
            "portrait_link": "killa.png",
            "parent_ids": [],
            "item_ids": ["target"],
            "equipment": [],
        },
        {
            "id": "pmcBot",
            "slug": "raider",
            "name": "Raider",
            "kind": "elite",
            "maps_label": "实验室",
            "portrait_link": "",
            "parent_ids": [],
            "equipment": [{"item": "other", "contains": [{"item": "target", "count": 1}]}],
        },
        {
            "id": "assault",
            "slug": "scav",
            "name": "Scav",
            "kind": "soldier",
            "maps_label": "海关",
            "item_ids": ["other"],
            "equipment": [],
        },
        {
            "id": "bossKilla",
            "slug": "killa",
            "name": "Killa dup",
            "kind": "boss",
            "item_ids": ["target"],
            "equipment": [],
        },
    ]
    drops = collect_item_drops("target", rows)
    assert [row["slug"] for row in drops] == ["killa", "raider"]
    assert drops[0]["kind"] == "boss"
    assert drops[1]["kind"] == "elite"
    assert drops[1]["name"] == "Raider"
    assert collect_item_drops("", rows) == []
    assert collect_item_drops("target", None) == []


def test_attach_item_sources_fills_detail(monkeypatch) -> None:
    payload = _guides_payload()
    barters = parse_barters(payload)
    crafts = parse_crafts(payload)

    monkeypatch.setattr(
        "app.services.tarkov.item_sources._load_guide_rows_with_status",
        lambda db: (barters, crafts, parse_hideout_stations(payload), "available"),
    )
    monkeypatch.setattr(
        "app.services.tarkov.item_sources._load_task_rows_with_status",
        lambda db: (_task_rows(), {"t-finish Name": "首秀"}, "available"),
    )
    monkeypatch.setattr(
        "app.services.tarkov.guides._lookup_items",
        lambda db, ids: {
            "bolt": {
                "id": "bolt",
                "name": "螺栓",
                "short_name": "bolt",
                "icon_link": "bolt.png",
                "types": ["barter"],
                "last_low_price": 1000,
                "avg24h_price": 1100,
            },
            "target": {
                "id": "target",
                "name": "目标物",
                "short_name": "tgt",
                "icon_link": "tgt.png",
                "types": ["loot"],
                "last_low_price": 5000,
                "avg24h_price": 5200,
            },
        },
    )
    monkeypatch.setattr(
        "app.services.tarkov.item_sources._load_boss_rows_with_status",
        lambda db: (
            [
                {
                    "id": "bossKilla",
                    "slug": "killa",
                    "name": "Killa",
                    "kind": "boss",
                    "maps_label": "立交桥",
                    "portrait_link": "killa.png",
                    "parent_ids": [],
                    "item_ids": ["target"],
                    "equipment": [],
                }
            ],
            "available",
        ),
    )
    detail = {"id": "target"}
    attach_item_sources(object(), detail)
    assert detail["sources"]["barters"][0]["required_items"][0]["name"] == "螺栓"
    assert detail["sources"]["crafts"][0]["product_item"]["name"] == "目标物"
    assert detail["sources"]["quest_rewards"][0]["kind"] == QUEST_KIND_FINISH
    assert detail["sources"]["drops"][0]["slug"] == "killa"
    assert detail["sources"]["resource_status"] == {
        "barters": "available",
        "crafts": "available",
        "quest_rewards": "available",
        "drops": "available",
    }
    assert [row["id"] for row in detail["uses"]["barters"]] == ["b-other"]
    assert [row["id"] for row in detail["uses"]["crafts"]] == ["c-other"]


def test_attach_item_sources_swallows_errors(monkeypatch) -> None:
    def boom(_db):
        raise RuntimeError("boom")

    monkeypatch.setattr(
        "app.services.tarkov.item_sources._load_guide_rows_with_status",
        boom,
    )
    detail = {"id": "target"}
    attach_item_sources(object(), detail)
    for key in ("barters", "crafts", "quest_rewards", "drops"):
        assert detail["sources"][key] == []
        assert detail["sources"]["resource_status"][key] == "error"
    for key in ("barters", "crafts", "hideout", "tasks"):
        assert detail["uses"][key] == []
        assert detail["uses"]["resource_status"][key] == "error"


def test_attach_item_sources_keeps_trades_if_drops_fail(monkeypatch) -> None:
    from app.api.guides.schemas import TarkovItemSourcesOut, TarkovItemUsesOut

    payload = _guides_payload()
    barters = parse_barters(payload)
    crafts = parse_crafts(payload)

    monkeypatch.setattr(
        "app.services.tarkov.item_sources._load_guide_rows_with_status",
        lambda db: (barters, crafts, parse_hideout_stations(payload), "available"),
    )
    monkeypatch.setattr(
        "app.services.tarkov.item_sources._load_task_rows_with_status",
        lambda db: ([], {}, "unsynced"),
    )
    monkeypatch.setattr(
        "app.services.tarkov.guides._lookup_items",
        lambda db, ids: {},
    )
    monkeypatch.setattr(
        "app.services.tarkov.item_sources._load_boss_rows_with_status",
        lambda db: (_ for _ in ()).throw(RuntimeError("no maps")),
    )
    detail = {"id": "target"}
    attach_item_sources(object(), detail)
    assert detail["sources"]["barters"]
    assert detail["sources"]["drops"] == []
    sources_out = TarkovItemSourcesOut.model_validate(detail["sources"])
    uses_out = TarkovItemUsesOut.model_validate(detail["uses"])
    assert sources_out.resource_status == {
        "barters": "available",
        "crafts": "available",
        "quest_rewards": "unsynced",
        "drops": "error",
    }
    assert uses_out.resource_status == {
        "barters": "available",
        "crafts": "available",
        "hideout": "available",
        "tasks": "unsynced",
    }
