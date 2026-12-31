"""Unit tests for tarkov boss parse / loot / aliases."""

from __future__ import annotations

from copy import deepcopy

import pytest

from app.services.tarkov import bosses as bosses
from app.services.tarkov import sync as full_sync
from app.services.tarkov import upstream
from app.services.tarkov.game_mode import game_mode_scope


def _envelope() -> dict:
    return {
        "maps": {
            "interchange": {
                "id": "interchange",
                "name": "Interchange",
                "normalizedName": "interchange",
                "bosses": [
                    {
                        "mob": "bossKilla",
                        "spawnChance": 0.45,
                        "spawnLocations": [
                            {"name": "ZoneCenterBot", "chance": 0.4},
                            {"name": "ZoneOLI", "chance": 0.2},
                        ],
                        "escorts": [],
                    }
                ],
            },
            "terminal": {
                "id": "terminal",
                "name": "Terminal",
                "normalizedName": "terminal",
                "bosses": [
                    {
                        "mob": "bossKilla",
                        "spawnChance": 0.2,
                        "spawnLocations": [{"name": "Dock", "chance": 1}],
                        "escorts": [],
                    }
                ],
            },
            "customs": {
                "id": "customs",
                "name": "Customs",
                "normalizedName": "customs",
                "bosses": [
                    {
                        "mob": "bossKnight",
                        "spawnChance": 0.15,
                        "spawnLocations": [{"name": "Dorms", "chance": 1}],
                        "escorts": [
                            {
                                "mob": "followerBigPipe",
                                "amount": [{"chance": 1, "count": 1}],
                            },
                            {
                                "mob": "followerBirdEye",
                                "amount": [{"chance": 1, "count": 1}],
                            },
                        ],
                    }
                ],
            },
        },
        "mobs": {
            "bossKilla": {
                "id": "bossKilla",
                "name": "bossKilla",
                "normalizedName": "killa",
                "imagePortraitLink": "https://assets.tarkov.dev/killa-portrait.png",
                "imagePosterLink": "https://assets.tarkov.dev/killa-poster.jpg",
                "health": [
                    {
                        "id": "Chest",
                        "bodyPart": "QuestCondition/Elimination/Kill/BodyPart/Chest",
                        "max": 210,
                    },
                    {
                        "id": "Head",
                        "bodyPart": "QuestCondition/Elimination/Kill/BodyPart/Head",
                        "max": 80,
                    },
                    {
                        "id": "Stomach",
                        "bodyPart": "QuestCondition/Elimination/Kill/BodyPart/Stomach",
                        "max": 140,
                    },
                    {
                        "id": "LeftArm",
                        "bodyPart": "QuestCondition/Elimination/Kill/BodyPart/LeftArm",
                        "max": 120,
                    },
                    {
                        "id": "RightArm",
                        "bodyPart": "QuestCondition/Elimination/Kill/BodyPart/RightArm",
                        "max": 120,
                    },
                    {
                        "id": "LeftLeg",
                        "bodyPart": "QuestCondition/Elimination/Kill/BodyPart/LeftLeg",
                        "max": 110,
                    },
                    {
                        "id": "RightLeg",
                        "bodyPart": "QuestCondition/Elimination/Kill/BodyPart/RightLeg",
                        "max": 110,
                    },
                ],
                "items": ["key-g3"],
                "equipment": [{"item": "cheap-gun", "contains": []}],
            },
            "bossKnight": {
                "id": "bossKnight",
                "name": "bossKnight",
                "normalizedName": "knight",
                "imagePortraitLink": "https://assets.tarkov.dev/knight-portrait.png",
                "imagePosterLink": "",
                "health": [
                    {
                        "id": "Head",
                        "bodyPart": "QuestCondition/Elimination/Kill/BodyPart/Head",
                        "max": 80,
                    }
                ],
                "items": [],
                "equipment": [],
            },
            "followerBigPipe": {
                "id": "followerBigPipe",
                "name": "followerBigPipe",
                "normalizedName": "big-pipe",
                "health": [],
                "items": [],
                "equipment": [],
            },
            "followerBirdEye": {
                "id": "followerBirdEye",
                "name": "followerBirdEye",
                "normalizedName": "birdeye",
                "health": [],
                "items": [],
                "equipment": [],
            },
        },
        "locale": {
            "bossKilla": "Killa",
            "bossKnight": "Knight",
            "followerBigPipe": "Big Pipe",
            "followerBirdEye": "Birdeye",
            "ZoneCenterBot": "Center",
            "ZoneOLI": "OLI",
            "QuestCondition/Elimination/Kill/BodyPart/Chest": "胸腔",
            "QuestCondition/Elimination/Kill/BodyPart/Head": "头部",
        },
    }


def test_parse_boss_rows_from_json_dump():
    env = _envelope()
    dump = {
        "data": {"maps": env["maps"], "mobs": env["mobs"]},
        "locale": env.get("locale") or {},
    }
    dump_rows = bosses.parse_boss_rows(dump)
    env_rows = bosses.parse_boss_rows(env)
    assert dump_rows
    assert [r["slug"] for r in dump_rows] == [r["slug"] for r in env_rows]
    killa = next(r for r in dump_rows if r["slug"] == "killa")
    assert killa["kind"] == "boss"
    assert killa["health_total"] == 890
    assert "立交桥" in killa["maps_label"]


def test_parse_killa_maps_health_and_behavior():
    rows = bosses.parse_boss_rows(_envelope())
    by_slug = {r["slug"]: r for r in rows}
    killa = by_slug["killa"]
    assert killa["name"] == "Killa"
    assert "nickname" not in killa
    assert killa["behavior_zh"] == "巡逻，重装甲"
    assert killa["health_total"] == 890
    assert killa["health"][0]["name"] == "胸腔"
    assert "立交桥" in killa["maps_label"]
    assert "码头" in killa["maps_label"]
    assert "45%（立交桥）" in killa["spawn_label"]
    assert "20%（码头）" in killa["spawn_label"]
    assert killa["description"].startswith("塔科夫的终极猛男")


def test_parse_goons_escorts():
    rows = bosses.parse_boss_rows(_envelope())
    knight = next(r for r in rows if r["slug"] == "knight")
    assert "nickname" not in knight
    slugs = {e["slug"] for e in knight["escorts"]}
    assert slugs == {"big-pipe", "birdeye"}
    assert all("nickname" not in e for e in knight["escorts"])
    by_id = {r["id"]: r for r in rows}
    pipe = by_id["followerBigPipe"]
    bird = by_id["followerBirdEye"]
    assert pipe["parent_ids"] == ["bossKnight"]
    assert bird["parent_ids"] == ["bossKnight"]
    assert "海关" in pipe["maps_label"]
    assert "海关" in bird["maps_label"]
    assert by_id["bossKnight"]["parent_ids"] == []


def test_land_label_covers_raid_overflow():
    assert bosses.land_label(-1) == "开局"
    assert bosses.land_label(-1, random=True) == "开局"
    assert bosses.land_label(900) == "15分钟"
    assert bosses.land_label(5790, raid_duration=50) == "与战局时间无关"
    assert bosses.land_label(9999) == "与战局时间无关"
    assert bosses.land_label(-1, trigger="Switch") == "触发后落地"


def test_spawn_groups_merge_maps_and_split_on_land():
    payload = {
        "maps": {
            "customs": {
                "id": "customs",
                "normalizedName": "customs",
                "name": "Customs",
                "raidDuration": 45,
                "bosses": [
                    {
                        "mob": "bossKnight",
                        "spawnChance": 0.2,
                        "spawnTime": -1,
                        "spawnTimeRandom": True,
                        "spawnLocations": [
                            {
                                "name": "Dorms",
                                "chance": 1,
                                "positions": [{"x": 10, "y": 2, "z": 30}],
                            }
                        ],
                        "escorts": [
                            {
                                "mob": "followerBigPipe",
                                "amount": [{"chance": 1, "count": 1}],
                            }
                        ],
                    }
                ],
            },
            "woods": {
                "id": "woods",
                "normalizedName": "woods",
                "name": "Woods",
                "raidDuration": 40,
                "bosses": [
                    {
                        "mob": "bossKnight",
                        "spawnChance": 0.2,
                        "spawnTime": -1,
                        "spawnTimeRandom": True,
                        "spawnLocations": [{"name": "Sawmill", "chance": 1}],
                        "escorts": [
                            {
                                "mob": "followerBigPipe",
                                "amount": [{"chance": 1, "count": 1}],
                            }
                        ],
                    }
                ],
            },
            "icebreaker": {
                "id": "icebreaker",
                "normalizedName": "icebreaker",
                "name": "Icebreaker",
                "raidDuration": 40,
                "bosses": [
                    {
                        "mob": "bossKnight",
                        "spawnChance": 1,
                        "spawnTime": 9999,
                        "spawnTimeRandom": False,
                        "spawnLocations": [{"name": "Deck", "chance": 1}],
                        "escorts": [
                            {
                                "mob": "ExUsec",
                                "amount": [{"chance": 1, "count": 2}],
                            }
                        ],
                    }
                ],
            },
        },
        "mobs": {
            "bossKnight": {
                "id": "bossKnight",
                "name": "bossKnight",
                "normalizedName": "knight",
                "health": [],
            },
            "followerBigPipe": {
                "id": "followerBigPipe",
                "name": "followerBigPipe",
                "normalizedName": "big-pipe",
                "health": [],
            },
            "ExUsec": {
                "id": "ExUsec",
                "name": "ExUsec",
                "normalizedName": "rogue",
                "health": [],
            },
        },
        "locale": {
            "customs Name": "海关",
            "woods Name": "森林",
            "icebreaker Name": "破冰船",
            "bossKnight Name": "Knight",
            "followerBigPipe Name": "Big Pipe",
            "ExUsec Name": "游荡者",
        },
    }
    knight = next(r for r in bosses.parse_boss_rows(payload) if r["slug"] == "knight")
    groups = knight["spawn_groups"]
    assert [g["land_label"] for g in groups] == ["开局", "与战局时间无关"]
    assert [m["name"] for m in groups[0]["maps"]] == ["海关", "森林"]
    assert groups[0]["shared_spawn_chance"] == "20%"
    assert groups[0]["locations"][0]["positions"] == [{"x": 10.0, "y": 2.0, "z": 30.0}]
    assert groups[0]["escorts"][0]["slug"] == "big-pipe"
    assert groups[1]["escorts"][0]["count"] == 2
    assert groups[1]["shared_spawn_chance"] == "100%"


def test_aliases():
    assert bosses.resolve_boss_slug("goons") == "knight"
    assert bosses.resolve_boss_slug("cultists") == "cultist-priest"
    assert bosses.resolve_boss_slug("Killa") == "killa"
    assert bosses.resolve_boss_slug("bear") == "bear"
    assert bosses.resolve_boss_slug("usec") == "usec"


def test_classify_boss_kind_splits_soldiers_and_elites():
    assert bosses.classify_boss_kind("bossKilla", "killa") == "boss"
    assert bosses.classify_boss_kind("bossWedge", "the-wedge") == "boss"
    assert bosses.classify_boss_kind("blackDivision", "black-div") == "elite"
    assert bosses.classify_boss_kind("bossBullyBlackDiv", "boss-bully-black-div") == "elite"
    assert bosses.classify_boss_kind("pmcBotBlackDiv", "pmc-bot-black-div") == "elite"
    assert bosses.classify_boss_kind("PmcBot", "raider") == "elite"
    assert bosses.classify_boss_kind("exUsec", "rogue") == "elite"
    assert bosses.classify_boss_kind("ExUsec", "rogue") == "elite"
    assert bosses.classify_boss_kind("exUsecFree", "exusecfree") == "elite"
    assert bosses.classify_boss_kind("sectantPriest", "cultist-priest") == "elite"
    assert bosses.classify_boss_kind("vsRF", "vs-rf") == "soldier"
    assert bosses.classify_boss_kind("vsRFSniper", "vs-rf-sniper") == "soldier"
    assert bosses.classify_boss_kind("Sentry", "sentry") == "soldier"
    assert bosses.classify_boss_kind("pmcBEAR", "bear") == "soldier"
    assert bosses.classify_boss_kind("pmcUSEC", "usec") == "soldier"


def test_fold_black_division_and_rogues_and_keep_wedge_as_boss():
    payload = {
        "maps": {
            "terminal": {
                "id": "terminal",
                "name": "Terminal",
                "normalizedName": "terminal",
                "bosses": [
                    {
                        "mob": "blackDivision",
                        "spawnChance": 1,
                        "spawnLocations": [{"name": "Port", "chance": 1}],
                        "escorts": [],
                    }
                ],
            },
            "icebreaker": {
                "id": "icebreaker",
                "name": "Icebreaker",
                "normalizedName": "icebreaker",
                "bosses": [
                    {
                        "mob": "bossBullyBlackDiv",
                        "spawnChance": 1,
                        "spawnLocations": [{"name": "Deck", "chance": 1}],
                        "escorts": [
                            {
                                "mob": "followerBullyBlackDiv",
                                "amount": [{"chance": 1, "count": 3}],
                            }
                        ],
                    },
                    {
                        "mob": "pmcBotBlackDiv",
                        "spawnChance": 1,
                        "spawnLocations": [{"name": "Hold", "chance": 1}],
                        "escorts": [],
                    },
                    {
                        "mob": "bossWedge",
                        "spawnChance": 1,
                        "spawnLocations": [{"name": "Bow", "chance": 1}],
                        "escorts": [{"mob": "bossWedge", "amount": [{"chance": 1, "count": 1}]}],
                    },
                    {
                        "mob": "ExUsec",
                        "spawnChance": 1,
                        "spawnLocations": [{"name": "Stern", "chance": 1}],
                        "escorts": [],
                    },
                ],
            },
            "lighthouse": {
                "id": "lighthouse",
                "name": "Lighthouse",
                "normalizedName": "lighthouse",
                "bosses": [
                    {
                        "mob": "exUsecFree",
                        "spawnChance": 1,
                        "spawnLocations": [{"name": "Chalet", "chance": 1}],
                        "escorts": [],
                    }
                ],
            },
        },
        "mobs": {
            mob_id: {
                "id": mob_id,
                "name": mob_id,
                "normalizedName": slug,
                "health": [],
                "items": [],
                "equipment": [],
            }
            for mob_id, slug in {
                "blackDivision": "black-division",
                "bossBullyBlackDiv": "boss-bully-black-div",
                "pmcBotBlackDiv": "pmc-bot-black-div",
                "followerBullyBlackDiv": "black-div-guard",
                "bossWedge": "the-wedge",
                "ExUsec": "ex-usec",
                "exUsecFree": "ex-usec-free",
            }.items()
        },
        "locale": {
            "blackDivision": "黑色军团",
            "bossBullyBlackDiv": "黑色军团",
            "pmcBotBlackDiv": "黑色军团",
            "followerBullyBlackDiv": "黑色军团 保镖",
            "bossWedge": "The Wedge",
            "ExUsec": "游荡者",
            "exUsecFree": "游荡者",
            "Terminal": "码头",
            "Icebreaker": "破冰船",
            "Lighthouse": "灯塔",
        },
    }
    rows = bosses.parse_boss_rows(payload)
    by_id = {row["id"]: row for row in rows}
    assert set(by_id) == {
        "blackDivision",
        "bossWedge",
        "exUsecFree",
    }
    black = by_id["blackDivision"]
    assert black["kind"] == "elite"
    assert black["slug"] == "black-division"
    assert black["name"] == "黑色军团"
    assert "码头" in black["maps_label"]
    assert "破冰船" in black["maps_label"]
    locations = {
        (loc.get("map_slug"), loc.get("name"))
        for group in black["spawn_groups"]
        for loc in group.get("locations") or []
    }
    assert ("terminal", "Port") in locations
    assert ("icebreaker", "Deck") in locations
    assert ("icebreaker", "Hold") in locations
    assert bosses.resolve_boss_slug("boss-bully-black-div") == "black-division"
    assert bosses.resolve_boss_slug("follower-bully-black-div") == "black-division"
    assert bosses.resolve_boss_slug("pmc-bot-black-div") == "black-division"
    assert "山地别墅" in by_id["exUsecFree"]["description"]
    wedge = by_id["bossWedge"]
    assert wedge["kind"] == "boss"
    assert wedge["parent_ids"] == []
    rogue = by_id["exUsecFree"]
    assert rogue["kind"] == "elite"
    assert rogue["slug"] == "ex-usec-free"
    assert rogue["name"] == "游荡者"
    assert "灯塔" in rogue["maps_label"]
    assert "破冰船" in rogue["maps_label"]
    rogue_locations = {
        (loc.get("map_slug"), loc.get("name"))
        for group in rogue["spawn_groups"]
        for loc in group.get("locations") or []
    }
    assert ("lighthouse", "Chalet") in rogue_locations
    assert ("icebreaker", "Stern") in rogue_locations
    assert "followerBullyBlackDiv" not in by_id
    # 无损聚合：保留全部上游原始 mob ID 与各波次来源标识
    assert [m["id"] for m in black["folded_mobs"]] == [
        "blackDivision",
        "bossBullyBlackDiv",
        "followerBullyBlackDiv",
        "pmcBotBlackDiv",
    ]
    assert {g["source_mob_id"] for g in black["spawn_groups"]} == {
        "blackDivision",
        "bossBullyBlackDiv",
        "followerBullyBlackDiv",
        "pmcBotBlackDiv",
    }
    assert [m["id"] for m in rogue["folded_mobs"]] == ["exUsecFree", "ExUsec"]
    assert {g["source_mob_id"] for g in rogue["spawn_groups"]} == {"exUsecFree", "ExUsec"}


def test_lossless_boss_folding_unions_equipment_and_backfills_missing_health():
    payload = {
        "maps": {
            "terminal": {
                "id": "terminal",
                "name": "Terminal",
                "normalizedName": "terminal",
                "bosses": [
                    {
                        "mob": "blackDivision",
                        "spawnChance": 1,
                        "spawnTime": 900,
                        "spawnLocations": [{"name": "Port", "chance": 1}],
                        "escorts": [],
                    }
                ],
            },
            "icebreaker": {
                "id": "icebreaker",
                "name": "Icebreaker",
                "normalizedName": "icebreaker",
                "bosses": [
                    {
                        "mob": "bossBullyBlackDiv",
                        "spawnChance": 0.7,
                        "spawnTime": 9999,
                        "spawnLocations": [{"name": "Engine", "chance": 1}],
                        "escorts": [],
                    },
                    {
                        "mob": "pmcBotBlackDiv",
                        "spawnChance": 1,
                        "spawnTime": 9999,
                        "spawnLocations": [{"name": "Stern", "chance": 1}],
                        "escorts": [],
                    },
                    {
                        "mob": "ExUsec",
                        "spawnChance": 0.5,
                        "spawnTime": -1,
                        "spawnLocations": [{"name": "Front", "chance": 1}],
                        "escorts": [],
                    },
                ],
            },
            "lighthouse": {
                "id": "lighthouse",
                "name": "Lighthouse",
                "normalizedName": "lighthouse",
                "bosses": [
                    {
                        "mob": "exUsecFree",
                        "spawnChance": 1,
                        "spawnTime": -1,
                        "spawnLocations": [{"name": "Chalet", "chance": 1}],
                        "escorts": [],
                    }
                ],
            },
        },
        "mobs": {
            "blackDivision": {
                "id": "blackDivision",
                "normalizedName": "black-div",
                "health": [{"id": "Head", "bodyPart": "Head", "max": 40}],
                "equipment": [{"item": {"id": "eq-bd-1"}, "count": 1}, {"item": {"id": "eq-bd-2"}, "count": 1}],
                "items": ["item-bd-1"],
            },
            "bossBullyBlackDiv": {
                "id": "bossBullyBlackDiv",
                "normalizedName": "black-division",
                "health": [{"id": "Head", "bodyPart": "Head", "max": 40}],
                "equipment": [{"item": {"id": "eq-bully-only"}, "count": 1}],
                "items": ["item-bully-only"],
            },
            "pmcBotBlackDiv": {
                "id": "pmcBotBlackDiv",
                "normalizedName": "black-div",
                "health": [{"id": "Head", "bodyPart": "Head", "max": 40}],
                "equipment": [{"item": {"id": "eq-pmc-only"}, "count": 1}],
                "items": ["item-pmc-only"],
            },
            "exUsecFree": {
                "id": "exUsecFree",
                "normalizedName": "rogue",
                "health": [],
                "equipment": [],
                "items": [],
            },
            "ExUsec": {
                "id": "ExUsec",
                "normalizedName": "rogue",
                "health": [
                    {"id": "Head", "bodyPart": "Head", "max": 35},
                    {"id": "Chest", "bodyPart": "Chest", "max": 180},
                ],
                "equipment": [{"item": {"id": "eq-rogue-1"}, "count": 1}],
                "items": ["item-rogue-1"],
            },
        },
        "locale": {
            "Terminal": "码头",
            "Icebreaker": "破冰船",
            "Lighthouse": "灯塔",
            "blackDivision": "黑色军团",
            "bossBullyBlackDiv": "黑色军团",
            "pmcBotBlackDiv": "黑色军团",
            "ExUsec": "游荡者",
            "exUsecFree": "游荡者",
        },
    }
    by_id = {row["id"]: row for row in bosses.parse_boss_rows(payload)}

    black = by_id["blackDivision"]
    eq_ids = {g["item"] for g in black["equipment"]}
    assert {"eq-bd-1", "eq-bd-2", "eq-bully-only", "eq-pmc-only"}.issubset(eq_ids)
    assert {"item-bd-1", "item-bully-only", "item-pmc-only"}.issubset(set(black["item_ids"]))
    # 同图不同原始 mob ID 保持各自 spawn_group，不混成一条
    ice_sources = [
        g["source_mob_id"] for g in black["spawn_groups"] if any(m["slug"] == "icebreaker" for m in g["maps"])
    ]
    assert sorted(ice_sources) == ["bossBullyBlackDiv", "pmcBotBlackDiv"]

    rogue = by_id["exUsecFree"]
    assert rogue["health_total"] == 215
    assert len(rogue["health"]) == 2
    folded_by_id = {m["id"]: m for m in rogue["folded_mobs"]}
    assert folded_by_id["exUsecFree"]["health_total"] == 0
    assert folded_by_id["ExUsec"]["health_total"] == 215
    assert folded_by_id["ExUsec"]["equipment_count"] == 1


def test_exusec_free_is_elite_rogue_not_named_boss():
    payload = {
        "maps": {
            "lighthouse": {
                "id": "lighthouse",
                "name": "Lighthouse",
                "normalizedName": "lighthouse",
                "bosses": [
                    {
                        "mob": "exUsecFree",
                        "spawnChance": 1,
                        "spawnLocations": [{"name": "Zone_Chalet", "chance": 1}],
                        "escorts": [
                            {
                                "mob": "exUsecFree",
                                "amount": [{"chance": 1, "count": 2}],
                            }
                        ],
                    }
                ],
            }
        },
        "mobs": {
            "exUsecFree": {
                "id": "exUsecFree",
                "name": "exUsecFree",
                "normalizedName": "exusecfree",
                "health": [],
                "items": [],
                "equipment": [],
            }
        },
    }
    rows = bosses.parse_boss_rows(payload)
    assert len(rows) == 1
    row = rows[0]
    assert row["id"] == "exUsecFree"
    assert row["kind"] == "elite"
    assert row["name"] == "游荡者"
    assert row["slug"] == "exusecfree"
    assert row["wiki_link"] == "https://escapefromtarkov.fandom.com/wiki/Rogues"


def test_generic_normalized_name_uses_mob_id_slug():
    payload = {
        "maps": {
            "terminal": {
                "id": "terminal",
                "name": "Terminal",
                "normalizedName": "terminal",
                "bosses": [
                    {
                        "mob": "vsRF",
                        "spawnChance": 1,
                        "spawnLocations": [],
                        "escorts": [],
                    }
                ],
            }
        },
        "mobs": {
            "vsRF": {
                "id": "vsRF",
                "name": "vsRF",
                "normalizedName": "af",
                "health": [],
                "items": [],
                "equipment": [],
            }
        },
    }
    rows = bosses.parse_boss_rows(payload)
    assert len(rows) == 1
    assert rows[0]["slug"] == "vs-rf"
    assert rows[0]["kind"] == "soldier"
    assert rows[0]["name"] == "俄军"


def test_generic_norm_escorts_use_assigned_slug():
    payload = {
        "maps": {
            "terminal": {
                "id": "terminal",
                "name": "Terminal",
                "normalizedName": "terminal",
                "bosses": [
                    {
                        "mob": "vsRF",
                        "spawnChance": 1,
                        "spawnLocations": [],
                        "escorts": [
                            {
                                "mob": "vsRF",
                                "amount": [{"chance": 1, "count": 1}],
                            }
                        ],
                    }
                ],
            }
        },
        "mobs": {
            "vsRF": {
                "id": "vsRF",
                "name": "vsRF",
                "normalizedName": "af",
                "health": [],
                "items": [],
                "equipment": [],
            }
        },
        "locale": {"vsRF": "俄军"},
    }
    rows = bosses.parse_boss_rows(payload)
    assert len(rows) == 1
    escorts = rows[0]["escorts"]
    assert escorts[0]["slug"] == "vs-rf"
    assert escorts[0]["name"] == "俄军"
    group = rows[0]["spawn_groups"][0]
    assert group["escorts"][0]["slug"] == "vs-rf"


def test_pve_pmc_bear_is_not_the_terminal_vsrf():
    payload = {
        "maps": {
            "customs": {
                "id": "customs",
                "name": "Customs",
                "normalizedName": "customs",
                "bosses": [
                    {
                        "mob": "pmcBEAR",
                        "spawnChance": 0.5,
                        "spawnLocations": [],
                        "escorts": [],
                    }
                ],
            },
            "terminal": {
                "id": "terminal",
                "name": "Terminal",
                "normalizedName": "terminal",
                "bosses": [
                    {
                        "mob": "vsRF",
                        "spawnChance": 1,
                        "spawnLocations": [],
                        "escorts": [],
                    }
                ],
            },
        },
        "mobs": {
            "pmcBEAR": {
                "id": "pmcBEAR",
                "name": "pmcBEAR",
                "normalizedName": "bear",
                "health": [],
                "items": [],
                "equipment": [],
            },
            "vsRF": {
                "id": "vsRF",
                "name": "vsRF",
                "normalizedName": "af",
                "health": [],
                "items": [],
                "equipment": [],
            },
        },
        "locale": {"pmcBEAR": "BEAR", "vsRF": "俄军"},
    }
    rows = bosses.parse_boss_rows(payload)
    by_id = {r["id"]: r for r in rows}
    assert by_id["pmcBEAR"]["slug"] == "bear"
    assert by_id["pmcBEAR"]["kind"] == "soldier"
    assert by_id["pmcBEAR"]["name"] == "BEAR"
    assert by_id["vsRF"]["slug"] == "vs-rf"
    assert by_id["vsRF"]["kind"] == "soldier"
    assert by_id["vsRF"]["name"] == "俄军"
    names = [r["name"] for r in rows]
    assert names.count("BEAR") == 1
    assert bosses._find_boss_row(rows, "bear")["id"] == "pmcBEAR"
    assert bosses._find_boss_row(rows, "vs-rf")["id"] == "vsRF"


def test_copy_missing_map_locks_keeps_old_doors():
    new_maps = {
        "customs": {"normalizedName": "customs", "bosses": []},
        "lab": {"normalizedName": "the-lab", "accessKeys": ["lab-card"]},
    }
    old_maps = {
        "customs": {
            "normalizedName": "customs",
            "locks": [{"key": "dorm-114"}],
        },
        "other": {
            "normalizedName": "the-lab",
            "accessKeys": ["old-card"],
        },
    }
    assert bosses.copy_missing_map_locks(new_maps, old_maps) == 1
    assert new_maps["customs"]["locks"] == [{"key": "dorm-114"}]
    assert new_maps["lab"]["accessKeys"] == ["lab-card"]


def test_parse_keeps_duplicate_normalized_names():
    payload = {
        "maps": {
            "shoreline": {
                "id": "shoreline",
                "name": "Shoreline",
                "normalizedName": "shoreline",
                "bosses": [
                    {
                        "mob": "Sentry",
                        "spawnChance": 1,
                        "spawnLocations": [],
                        "escorts": [],
                    }
                ],
            },
            "terminal": {
                "id": "terminal",
                "name": "Terminal",
                "normalizedName": "terminal",
                "bosses": [
                    {
                        "mob": "vsRF",
                        "spawnChance": 1,
                        "spawnLocations": [],
                        "escorts": [],
                    },
                    {
                        "mob": "vsRFSniper",
                        "spawnChance": 1,
                        "spawnLocations": [],
                        "escorts": [],
                    },
                    {
                        "mob": "blackDivision",
                        "spawnChance": 1,
                        "spawnLocations": [],
                        "escorts": [],
                    },
                ],
            },
            "the-lab": {
                "id": "the-lab",
                "name": "The Lab",
                "normalizedName": "the-lab",
                "bosses": [
                    {
                        "mob": "PmcBot",
                        "spawnChance": 1,
                        "spawnLocations": [],
                        "escorts": [],
                    }
                ],
            },
        },
        "mobs": {
            "Sentry": {
                "id": "Sentry",
                "name": "Sentry",
                "normalizedName": "af",
                "health": [],
                "items": [],
                "equipment": [],
            },
            "vsRF": {
                "id": "vsRF",
                "name": "vsRF",
                "normalizedName": "af",
                "health": [],
                "items": [],
                "equipment": [],
            },
            "vsRFSniper": {
                "id": "vsRFSniper",
                "name": "vsRFSniper",
                "normalizedName": "af",
                "health": [],
                "items": [],
                "equipment": [],
            },
            "blackDivision": {
                "id": "blackDivision",
                "name": "blackDivision",
                "normalizedName": "black-div",
                "health": [],
                "items": [],
                "equipment": [],
            },
            "PmcBot": {
                "id": "PmcBot",
                "name": "PmcBot",
                "normalizedName": "raider",
                "health": [],
                "items": [],
                "equipment": [],
            },
        },
        "locale": {
            "Sentry": "守军",
            "vsRF": "俄军",
            "vsRFSniper": "俄军",
            "blackDivision": "黑色军团",
            "PmcBot": "掠夺者",
        },
    }
    rows = bosses.parse_boss_rows(payload)
    assert len(rows) == 5
    by_id = {r["id"]: r for r in rows}
    assert by_id["Sentry"]["slug"] == "sentry"
    assert by_id["Sentry"]["kind"] == "soldier"
    assert by_id["Sentry"]["name"] == "守军"
    assert by_id["vsRF"]["slug"] == "vs-rf"
    assert by_id["vsRF"]["kind"] == "soldier"
    assert by_id["vsRF"]["name"] == "俄军"
    assert by_id["vsRFSniper"]["slug"] == "vs-rf-sniper"
    assert by_id["vsRFSniper"]["kind"] == "soldier"
    assert by_id["vsRFSniper"]["name"] == "俄军狙击"
    assert by_id["PmcBot"]["slug"] == "raider"
    assert by_id["PmcBot"]["kind"] == "elite"
    assert by_id["PmcBot"]["name"] == "掠夺者"
    assert by_id["blackDivision"]["slug"] == "black-div"
    assert by_id["blackDivision"]["kind"] == "elite"
    assert by_id["blackDivision"]["name"] == "黑色军团"
    assert [r["kind"] for r in rows] == ["elite", "elite", "soldier", "soldier", "soldier"]
    assert by_id["Sentry"]["maps_label"] == "海岸线"
    assert "码头" in by_id["vsRF"]["maps_label"]
    assert "实验室" in by_id["PmcBot"]["maps_label"]


def test_armor_class_reads_plate_properties():
    assert bosses._armor_class({"properties": {"class": 4}}) == 4
    assert bosses._armor_class({"properties": {"armorClass": 6}}) == 6
    assert bosses._armor_class({"properties": {"class": 0}}) is None
    assert bosses._armor_class({}) is None


def test_contains_entries_accepts_legacy_ids_and_dump_objects():
    assert bosses._contains_entries(["ammo-1", {"item": "ammo-2", "count": 30}]) == [
        {"item": "ammo-1", "count": 1},
        {"item": "ammo-2", "count": 30},
    ]
    slim = bosses._slim_equipment(
        [
            {
                "item": "gun-1",
                "count": 1,
                "containsItems": [{"item": "ammo-2", "quantity": 60}],
            }
        ]
    )
    assert slim == [
        {
            "item": "gun-1",
            "count": 1,
            "contains": [{"item": "ammo-2", "count": 60}],
        }
    ]
    with_slot = bosses._slim_equipment(
        [
            {
                "item": "korund",
                "attributes": {"slot": "ArmorVest"},
            },
            {
                "item": "plate",
                "attributes": {"slot": "Front_plate"},
            },
        ]
    )
    assert with_slot == [
        {"item": "korund", "count": 1, "contains": [], "slot": "ArmorVest"},
        {"item": "plate", "count": 1, "contains": [], "slot": "Front_plate"},
    ]


def test_equipment_slot_prefers_handbook_then_types():
    assert bosses.equipment_slot_for_item({"types": ["helmet"]}) == (
        "headwear",
        "头部装备",
    )
    assert bosses.equipment_slot_for_item({"types": ["armor", "rig"]}) == (
        "armor",
        "身体护甲",
    )
    assert bosses.equipment_slot_for_item({"types": ["armorPlate"]}) == (
        "armor",
        "身体护甲",
    )
    assert bosses.equipment_slot_for_item(
        {
            "types": ["armorPlate"],
            "properties_type": "ItemPropertiesArmorAttachment",
        }
    ) == ("armor", "身体护甲")
    assert bosses.equipment_slot_for_item({"types": ["rig"]}) == ("rig", "战术胸挂")
    assert bosses.equipment_slot_for_item({"types": ["gun"], "handbook_ids": [bosses.HB_PISTOL]}) == ("pistol", "手枪")
    assert bosses.equipment_slot_for_item({"types": ["gun"]}) == ("gun", "武器")
    assert bosses.equipment_slot_for_item({"handbook_ids": [bosses.HB_FACE]}) == ("face", "面部装备")
    assert bosses.equipment_slot_for_item(
        {
            "types": ["glasses", "wearable"],
            "properties_type": "ItemPropertiesArmorAttachment",
        }
    ) == ("face", "面部装备")
    assert bosses.equipment_slot_for_item({"types": ["barter"]}) == (
        bosses.EQUIPMENT_SLOT_OTHER,
        bosses.EQUIPMENT_SLOT_OTHER_LABEL,
    )
    assert bosses.skip_equipment_slot_item({"types": ["mods"], "properties_type": "ItemPropertiesMagazine"})
    assert bosses.skip_equipment_slot_item({"types": ["ammo"]})
    assert not bosses.skip_equipment_slot_item(
        {"types": ["ammo", "grenade"], "properties_type": "ItemPropertiesGrenade"}
    )


def test_build_equipment_slots_groups_nests_and_dedupes():
    row = {
        "equipment": [
            {"item": "helm-a", "count": 1, "contains": []},
            {"item": "helm-b", "contains": []},
            {"item": "helm-a", "contains": []},
            {
                "item": "rpk",
                "contains": [
                    {"item": "grip", "count": 1},
                    {"item": "mag", "count": 1},
                    {"item": "bp", "count": 60},
                    {"item": "bp", "count": 30},
                ],
            },
            {
                "item": "rpk",
                "contains": ["bt"],
            },
            {"item": "korund", "contains": [{"item": "plate"}]},
            {"item": "plate", "contains": []},
            {"item": "mag", "contains": []},
        ]
    }
    items = {
        "helm-a": {
            "id": "helm-a",
            "name": "Altyn",
            "icon_link": "a.png",
            "types": ["helmet"],
            "handbook_ids": [bosses.HB_HEADWEAR],
        },
        "helm-b": {
            "id": "helm-b",
            "name": "Vulkan-5",
            "types": ["helmet"],
        },
        "rpk": {
            "id": "rpk",
            "name": "RPK-16",
            "types": ["gun", "preset"],
        },
        "grip": {
            "id": "grip",
            "name": "AK grip",
            "types": ["mods"],
            "properties_type": "ItemPropertiesWeaponMod",
        },
        "mag": {
            "id": "mag",
            "name": "60-round mag",
            "types": ["mods"],
            "properties_type": "ItemPropertiesMagazine",
        },
        "bp": {
            "id": "bp",
            "name": "5.45 BP",
            "types": ["ammo"],
            "properties_type": "ItemPropertiesAmmo",
            "properties": {
                "damage": 46,
                "penetrationPower": 45,
                "armorDamage": 57,
            },
        },
        "bt": {
            "id": "bt",
            "name": "5.45 BT",
            "types": ["ammo"],
        },
        "korund": {
            "id": "korund",
            "name": "Korund-VM",
            "types": ["armor", "rig"],
        },
        "plate": {
            "id": "plate",
            "name": "Granit",
            "types": ["armorPlate"],
            "properties": {"class": 5},
        },
    }
    slots = bosses.build_equipment_slots(row, items)
    by_key = {s["key"]: s for s in slots}
    assert [s["key"] for s in slots] == ["headwear", "armor", "gun"]
    assert by_key["armor"]["label"] == "身体护甲"
    assert by_key["headwear"]["label"] == "头部装备"
    assert [it["item_id"] for it in by_key["headwear"]["items"]] == ["helm-a", "helm-b"]
    gun = by_key["gun"]["items"][0]
    assert gun["name"] == "RPK-16"
    assert [c["item_id"] for c in gun["contains"]] == ["mag", "bp", "bt"]
    assert gun["contains"][0]["kind"] == "magazine"
    assert gun["contains"][1]["kind"] == "ammo"
    assert gun["contains"][1]["count"] == 60
    assert gun["contains"][1]["damage"] == 46
    assert gun["contains"][1]["penetration"] == 45
    assert gun["contains"][1]["armor_damage"] == 57
    assert gun["contains"][2]["kind"] == "ammo"
    assert gun["contains"][2]["damage"] is None
    armor = by_key["armor"]["items"][0]
    assert armor["name"] == "Korund-VM"
    assert armor["contains"][0]["item_id"] == "plate"
    assert armor["contains"][0]["kind"] == "plate"
    assert armor["contains"][0]["armor_class"] == 5
    assert [it["item_id"] for it in by_key["armor"]["items"]] == ["korund"]


def _gear_catalog() -> dict:
    return {
        "korund": {
            "id": "korund",
            "name": "Korund-VM",
            "types": ["armor"],
        },
        "avs": {
            "id": "avs",
            "name": "AVS",
            "types": ["rig"],
        },
        "front": {
            "id": "front",
            "name": "Granit Br4",
            "types": ["armorPlate"],
            "properties": {"class": 4},
        },
        "back": {
            "id": "back",
            "name": "Granit Br5",
            "types": ["armorPlate"],
            "properties": {"class": 5},
        },
        "gun": {
            "id": "gun",
            "name": "RPK",
            "types": ["gun"],
        },
    }


def test_build_equipment_slots_nests_dump_plate_slots_under_armor():
    items = _gear_catalog()
    slots = bosses.build_equipment_slots(
        {
            "equipment": [
                {
                    "item": "avs",
                    "slot": "TacticalVest",
                    "contains": [],
                },
                {"item": "gun", "slot": "FirstPrimaryWeapon", "contains": []},
                {
                    "item": "korund",
                    "slot": "ArmorVest",
                    "contains": [],
                },
                {
                    "item": "front",
                    "slot": "Front_plate",
                    "contains": [],
                },
                {
                    "item": "back",
                    "slot": "Back_plate",
                    "contains": [],
                },
            ]
        },
        items,
    )
    by_key = {s["key"]: s for s in slots}
    assert [it["item_id"] for it in by_key["armor"]["items"]] == ["korund"]
    assert [c["item_id"] for c in by_key["armor"]["items"][0]["contains"]] == [
        "front",
        "back",
    ]
    assert by_key["armor"]["items"][0]["contains"][0]["kind"] == "plate"
    assert by_key["armor"]["items"][0]["contains"][0]["armor_class"] == 4
    assert by_key["rig"]["items"][0]["contains"] == []
    assert "armorPlate" not in [s["key"] for s in slots]


def test_build_equipment_slots_nests_plates_under_tactical_vest():
    items = _gear_catalog()
    slots = bosses.build_equipment_slots(
        {
            "equipment": [
                {
                    "item": "avs",
                    "attributes": {"slot": "TacticalVest"},
                    "contains": [],
                },
                {
                    "item": "front",
                    "attributes": {"slot": "front_plate"},
                    "contains": [],
                },
            ]
        },
        items,
    )
    by_key = {s["key"]: s for s in slots}
    assert list(by_key) == ["rig"]
    assert [c["item_id"] for c in by_key["rig"]["items"][0]["contains"]] == ["front"]


def test_build_equipment_slots_keeps_orphan_plates_top_level():
    items = _gear_catalog()
    slots = bosses.build_equipment_slots(
        {
            "equipment": [
                {"item": "front", "slot": "Front_plate", "contains": []},
            ]
        },
        items,
    )
    by_key = {s["key"]: s for s in slots}
    assert [it["item_id"] for it in by_key["armor"]["items"]] == ["front"]
    assert by_key["armor"]["items"][0]["contains"] == []


def test_parse_normalizes_dump_equipment_objects():
    payload = {
        "maps": {
            "factory": {
                "id": "factory",
                "normalizedName": "factory",
                "name": "Factory",
                "bosses": [
                    {
                        "mob": "bossTagilla",
                        "spawnChance": 1,
                        "spawnLocations": [{"name": "Shop", "chance": 1}],
                        "escorts": [],
                    }
                ],
            }
        },
        "mobs": {
            "bossTagilla": {
                "id": "bossTagilla",
                "normalizedName": "tagilla",
                "equipment": [
                    {
                        "item": {"id": "helm-1"},
                        "containsItems": [{"item": {"id": "ammo-1"}, "count": 20}],
                    }
                ],
                "items": [],
                "health": [],
            }
        },
        "locale": {"bossTagilla": "Tagilla"},
    }
    tagilla = next(r for r in bosses.parse_boss_rows(payload) if r["slug"] == "tagilla")
    assert tagilla["equipment"] == [
        {
            "item": "helm-1",
            "count": 1,
            "contains": [{"item": "ammo-1", "count": 20}],
        }
    ]


def test_mob_loot_item_ids_includes_items_and_contains() -> None:
    ids = bosses.mob_loot_item_ids(
        {
            "item_ids": ["gun", {"id": "helmet"}],
            "equipment": [
                {
                    "item": "armor",
                    "contains": [{"item": "plate", "count": 1}, "extra"],
                }
            ],
        }
    )
    assert ids == {"gun", "helmet", "armor", "plate", "extra"}
    assert bosses.mob_loot_item_ids(None) == set()


@pytest.fixture
def map_db(tmp_path):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session

    engine = create_engine(f"sqlite:///{tmp_path / 'maps.db'}")
    for model in upstream.RAW_MODELS.values():
        model.__table__.create(engine)
    with game_mode_scope("pvp"), Session(engine, autoflush=False) as session:
        yield session
    engine.dispose()


def _maps_file(**maps):
    return {"data": {"maps": maps, "mobs": _envelope()["mobs"]}}


def _sync_maps(db, monkeypatch, payload, path):
    if path == "bosses":
        bundle = bosses.BossesUpstreamBundle("json", payload, "maps")
        monkeypatch.setattr(bosses, "download_json_api_maps", lambda **_: bundle)
        return bosses.sync_from_upstream(db, game_mode="pvp")
    stamp = "2026-12-29T00:00:00+00:00"
    site = upstream.SiteDump(files={"maps": payload}, upstream_times={"maps": stamp})
    monkeypatch.setattr(upstream, "download_site_json", lambda **_: site)
    out = full_sync.sync_all_from_upstream(db, game_mode="pvp")
    return {row["id"]: row for row in out["domains"]}


@pytest.mark.parametrize("path", ["bosses", "full"])
@pytest.mark.parametrize(
    "fields",
    [
        {},
        {"locks": []},
        {"accessKeys": []},
        {"locks": [], "accessKeys": []},
        {"accessKeys": ["new-card"]},
        {"locks": [{"key": "new-key"}], "accessKeys": []},
    ],
)
def test_map_lock_sync_distinguishes_missing_empty_and_supplied(map_db, monkeypatch, path, fields):
    old = {"locks": [{"key": "old-key"}], "accessKeys": ["old-card"]}
    previous = _maps_file(customs={"normalizedName": "customs", **old})
    upstream.persist_raw(map_db, "maps", previous, source="json", note="old")
    fresh = {**_envelope()["maps"]["customs"], **fields}
    payload = _maps_file(customs=fresh)
    original = deepcopy(payload)
    result = _sync_maps(map_db, monkeypatch, payload, path)
    stored = upstream.load_raw(map_db, "maps")
    assert stored["data"]["maps"]["customs"] == {**original["data"]["maps"]["customs"], **(fields or old)}
    assert payload == original
    note = bosses.list_bosses(map_db, ensure=False)["note"]
    assert ("沿用旧门锁" in note) == (not fields)
    if path == "full":
        assert result["dump:maps"]["ok"] and result["maps"]["ok"] and result["locks"]["ok"]
        assert upstream.stored_dump_validators(map_db)["maps"] == "2026-12-29T00:00:00+00:00"
    else:
        assert result["note"] == note


@pytest.mark.parametrize("path", ["bosses", "full"])
def test_map_lock_sync_respects_variants_and_changed_ids(map_db, monkeypatch, path):
    previous = _maps_file(
        day={"normalizedName": "factory", "locks": [{"key": "day"}]},
        night={"normalizedName": "night-factory", "accessKeys": ["night"]},
        base={"normalizedName": "ground-zero", "accessKeys": ["base"]},
    )
    upstream.persist_raw(map_db, "maps", previous, source="json", note="old")
    payload = _maps_file(
        new={"normalizedName": " NIGHT-FACTORY "},
        day={"normalizedName": "factory"},
        higher={"normalizedName": "ground-zero-21"},
        customs=_envelope()["maps"]["customs"],
    )
    result = _sync_maps(map_db, monkeypatch, payload, path)
    rows = upstream.load_raw(map_db, "maps")["data"]["maps"]
    assert rows["new"] == {"normalizedName": " NIGHT-FACTORY ", "accessKeys": ["night"]}
    assert rows["day"]["locks"] == [{"key": "day"}]
    assert rows["higher"] == {"normalizedName": "ground-zero-21"}
    if path == "full":
        assert result["locks"]["ok"]


def test_map_lock_sync_does_not_guess_ambiguous_or_conflicting_id():
    old = {
        "a": {"normalizedName": "factory", "accessKeys": ["a"]},
        "b": {"normalizedName": "factory", "accessKeys": ["b"]},
    }
    new = {"c": {"normalizedName": "factory"}, "a": {"normalizedName": "night-factory"}}
    assert bosses.copy_missing_map_locks(new, old) == 0
    assert new == {"c": {"normalizedName": "factory"}, "a": {"normalizedName": "night-factory"}}


def test_map_lock_sync_does_not_project_rejected_map(map_db, monkeypatch):
    previous = _maps_file(customs={"normalizedName": "customs", "accessKeys": ["old"]})
    upstream.persist_raw(map_db, "maps", previous, source="json", note="old")
    payload = _maps_file(customs={**_envelope()["maps"]["customs"], "accessKeys": ["oversize"]})
    pack = upstream._pack_raw_json

    def limited(text):
        if "oversize" in text:
            raise upstream.TarkovUpstreamError("单包上限")
        return pack(text)

    monkeypatch.setattr(upstream, "_pack_raw_json", limited)
    with pytest.raises(full_sync.TarkovFullSyncError) as exc_info:
        _sync_maps(map_db, monkeypatch, payload, "full")
    result = {row["id"]: row for row in exc_info.value.domains}
    assert "单包上限" in result["dump:maps"]["error"]
    assert not result["maps"]["ok"] and not result["locks"]["ok"]
    assert upstream.load_raw(map_db, "maps") == previous


@pytest.mark.parametrize("path", ["bosses", "full"])
def test_map_lock_sync_updates_token_only_when_provenance_changes(map_db, monkeypatch, path):
    from app.services.tarkov.maps import maps_cache_token

    fresh = _envelope()["maps"]["customs"]
    explicit = _maps_file(customs={**fresh, "accessKeys": ["card"]})
    missing = _maps_file(customs=fresh)
    tokens = []
    for payload in (explicit, missing, missing, explicit):
        _sync_maps(map_db, monkeypatch, payload, path)
        assert upstream.load_raw(map_db, "maps") == explicit
        tokens.append(maps_cache_token(map_db))
    assert tokens[0] != tokens[1] == tokens[2] != tokens[3]


# --- RF-099: missing / invalid / explicit 0 / explicit -1 ---


def test_rf099_distinguishes_missing_invalid_zero_and_explicit_minus_one():
    payload = {
        "maps": {
            "customs": {
                "id": "customs",
                "normalizedName": "customs",
                "name": "Customs",
                "bosses": [
                    {
                        # 全部缺失
                        "mob": "bossMissing",
                        "spawnLocations": [{"name": "LocMissing"}],
                        "escorts": [{"mob": "guardA"}],
                    },
                    {
                        # 显式 null / 空串 / 非法文本 / 越界 / 布尔
                        "mob": "bossInvalid",
                        "spawnChance": "not-a-number",
                        "spawnTime": "bad-time",
                        "spawnLocations": [
                            {"name": "LocInvalid", "chance": 1.5},
                            {"name": "LocBool", "chance": True},
                            {"name": "LocOne", "chance": 1},
                        ],
                        "escorts": [
                            {"mob": "guardA", "amount": [{"chance": "bad", "count": -2}]},
                        ],
                    },
                    {
                        # 显式 0 与显式 -1
                        "mob": "bossZero",
                        "spawnChance": 0,
                        "spawnTime": -1,
                        "spawnLocations": [
                            {"name": "LocZero", "chance": 0},
                            {"name": "LocWave", "chance": 1},
                        ],
                        "escorts": [
                            {"mob": "guardA", "amount": [{"chance": 0, "count": 0}]},
                        ],
                    },
                    {
                        # 显式 spawnTime=0 与波次概率 0.4，地点显式 0 不得回退 0.4
                        "mob": "bossTimeZero",
                        "spawnChance": 0.4,
                        "spawnTime": 0,
                        "spawnLocations": [
                            {"name": "LocExplicitZero", "chance": 0},
                            {"name": "LocInherit", "chance": 1},
                        ],
                        "escorts": [],
                    },
                ],
            }
        },
        "mobs": {
            mob_id: {"id": mob_id, "name": mob_id, "normalizedName": mob_id.lower(), "health": []}
            for mob_id in ("bossMissing", "bossInvalid", "bossZero", "bossTimeZero", "guardA")
        },
        "locale": {"customs Name": "海关"},
    }
    rows = bosses.parse_boss_rows(payload)
    by_id = {r["id"]: r for r in rows}

    missing = by_id["bossMissing"]
    mg = missing["spawn_groups"][0]
    assert mg["spawn_chance_known"] is False
    assert mg["spawn_chance_status"] == "missing"
    assert mg["maps"][0]["spawn_chance"] == ""
    assert mg["spawn_time"] is None
    assert mg["spawn_time_known"] is False
    assert mg["spawn_time_status"] == "missing"
    assert mg["land_label"] == "时间未知"
    assert "未知（海关）" in missing["spawn_label"]
    assert mg["locations"][0]["chance_known"] is False
    assert mg["locations"][0]["chance_status"] == "missing"
    assert mg["locations"][0]["chance_value"] is None
    assert mg["escorts"][0]["count_known"] is False
    assert mg["escorts"][0]["count_status"] == "missing"
    assert mg["escorts"][0]["count_value"] is None
    assert mg["escorts"][0]["chance_known"] is False
    assert mg["escorts"][0]["chance_status"] == "missing"

    invalid = by_id["bossInvalid"]
    ig = invalid["spawn_groups"][0]
    assert ig["spawn_chance_known"] is False
    assert ig["spawn_chance_status"] == "invalid"
    assert ig["spawn_time"] is None
    assert ig["spawn_time_known"] is False
    assert ig["spawn_time_status"] == "invalid"
    assert ig["land_label"] == "时间无效"
    assert "无效（海关）" in invalid["spawn_label"]
    loc_by_name = {loc["name"]: loc for loc in ig["locations"]}
    assert loc_by_name["LocInvalid"]["chance_status"] == "invalid"
    assert loc_by_name["LocBool"]["chance_status"] == "invalid"
    # 地点 1.0 但波次概率无效时，不得伪造 100%
    assert loc_by_name["LocOne"]["chance_known"] is False
    assert loc_by_name["LocOne"]["chance_status"] == "invalid"
    assert loc_by_name["LocOne"]["chance_inherited"] is True
    assert loc_by_name["LocOne"]["chance_value"] is None
    assert ig["escorts"][0]["count_status"] == "invalid"
    assert ig["escorts"][0]["chance_status"] == "invalid"

    zero = by_id["bossZero"]
    zg = zero["spawn_groups"][0]
    assert zg["spawn_chance_known"] is True
    assert zg["spawn_chance_status"] == "known"
    assert zg["maps"][0]["spawn_chance"] == "0%"
    assert zg["spawn_time"] == -1
    assert zg["spawn_time_known"] is True
    assert zg["land_label"] == "开局"
    assert "0%（海关）" in zero["spawn_label"]
    assert zg["escorts"][0]["count_known"] is True
    assert zg["escorts"][0]["count_value"] == 0
    assert zg["escorts"][0]["chance_known"] is True
    assert zg["escorts"][0]["chance_value"] == 0.0

    tz = by_id["bossTimeZero"]
    tg = tz["spawn_groups"][0]
    assert tg["spawn_time"] == 0
    assert tg["spawn_time_known"] is True
    assert tg["land_label"] == "0秒"
    tlocs = {loc["name"]: loc for loc in tg["locations"]}
    # 地点显式 0 保留为 0，不再回退波次 0.4
    assert tlocs["LocExplicitZero"]["chance_known"] is True
    assert tlocs["LocExplicitZero"]["chance_value"] == 0.0
    assert tlocs["LocExplicitZero"]["chance_inherited"] is False
    # 地点 1.0 继承波次 0.4
    assert tlocs["LocInherit"]["chance_known"] is True
    assert tlocs["LocInherit"]["chance_value"] == 0.4
    assert tlocs["LocInherit"]["chance_inherited"] is True


def test_rf099_land_label_random_trigger_and_unknown():
    assert bosses.land_label(None) == "时间未知"
    assert bosses.land_label(None, spawn_time_status="missing") == "时间未知"
    assert bosses.land_label(None, spawn_time_status="invalid") == "时间无效"
    assert bosses.land_label(None, random=True) == "开局"
    assert bosses.land_label(None, trigger="Switch") == "触发后落地"
    assert bosses.land_label(None, random=True, trigger="Switch") == "触发后落地"
    assert bosses.land_label(9999, random=True) == "与战局时间无关"
    assert bosses.land_label(0) == "0秒"


# --- RF-100: preserve distinct wave probabilities on the same map ---


def test_rf100_keeps_distinct_wave_chances_on_same_map_and_never_flattens_to_100():
    payload = {
        "maps": {
            "customs": {
                "id": "customs",
                "normalizedName": "customs",
                "name": "Customs",
                "bosses": [
                    {
                        "mob": "bossWave",
                        "spawnChance": 0.2,
                        "spawnTime": -1,
                        "spawnLocations": [{"name": "Dorms", "chance": 1}],
                        "escorts": [],
                    },
                    {
                        "mob": "bossWave",
                        "spawnChance": 1.0,
                        "spawnTime": -1,
                        "spawnLocations": [{"name": "Gas", "chance": 1}],
                        "escorts": [],
                    },
                    {
                        "mob": "bossPartial",
                        "spawnChance": 0.3,
                        "spawnTime": -1,
                        "spawnLocations": [{"name": "BigRed", "chance": 1}],
                        "escorts": [],
                    },
                    {
                        "mob": "bossPartial",
                        "spawnTime": -1,
                        "spawnLocations": [{"name": "OldGas", "chance": 1}],
                        "escorts": [],
                    },
                ],
            }
        },
        "mobs": {
            "bossWave": {"id": "bossWave", "name": "bossWave", "normalizedName": "boss-wave", "health": []},
            "bossPartial": {"id": "bossPartial", "name": "bossPartial", "normalizedName": "boss-partial", "health": []},
        },
        "locale": {"customs Name": "海关"},
    }
    by_id = {r["id"]: r for r in bosses.parse_boss_rows(payload)}

    wave = by_id["bossWave"]
    assert "20–100%（海关）" in wave["spawn_label"]
    groups = wave["spawn_groups"]
    assert len(groups) == 2
    by_pct = {g["maps"][0]["spawn_chance"]: [loc["name"] for loc in g["locations"]] for g in groups}
    assert by_pct == {"20%": ["Dorms"], "100%": ["Gas"]}

    partial = by_id["bossPartial"]
    assert "30%·含未知（海关）" in partial["spawn_label"]
    assert len(partial["spawn_groups"]) == 2
    statuses = {g["spawn_chance_status"] for g in partial["spawn_groups"]}
    assert statuses == {"known", "missing"}
    assert bosses._map_detail_summary(partial["maps"][0])["spawn_chance_status"] == "partial"
    assert bosses._map_detail_summary(partial["maps"][0])["spawn_chance_known"] is False
    assert bosses._spawn_percent([0.2, 1.0]) == "20–100%"


def test_rf100_folded_boss_keeps_distinct_icebreaker_probabilities():
    payload = {
        "maps": {
            "icebreaker": {
                "id": "icebreaker",
                "normalizedName": "icebreaker",
                "name": "Icebreaker",
                "bosses": [
                    {
                        "mob": "blackDivision",
                        "spawnChance": 1.0,
                        "spawnTime": 9999,
                        "spawnLocations": [{"name": "Deck", "chance": 1}],
                        "escorts": [],
                    },
                    {
                        "mob": "pmcBotBlackDiv",
                        "spawnChance": 0.3,
                        "spawnTime": 9999,
                        "spawnLocations": [{"name": "Hold", "chance": 1}],
                        "escorts": [],
                    },
                ],
            }
        },
        "mobs": {
            "blackDivision": {"id": "blackDivision", "normalizedName": "black-division", "health": []},
            "pmcBotBlackDiv": {"id": "pmcBotBlackDiv", "normalizedName": "pmc-bot-black-div", "health": []},
        },
        "locale": {"icebreaker Name": "破冰船", "blackDivision": "黑色军团", "pmcBotBlackDiv": "黑色军团"},
    }
    rows = bosses.parse_boss_rows(payload)
    assert len(rows) == 1
    black = rows[0]
    assert "30–100%（破冰船）" in black["spawn_label"]
    by_pct = {g["maps"][0]["spawn_chance"]: [loc["name"] for loc in g["locations"]] for g in black["spawn_groups"]}
    assert by_pct == {"100%": ["Deck"], "30%": ["Hold"]}


# --- RF-101: escort inherits parent wave timing, trigger, locations & traceability ---


def test_rf101_escort_inherits_delay_trigger_locations_and_multi_parent():
    payload = {
        "maps": {
            "reserve": {
                "id": "reserve",
                "normalizedName": "reserve",
                "name": "Reserve",
                "raidDuration": 40,
                "bosses": [
                    {
                        "mob": "bossA",
                        "spawnChance": 0.3,
                        "spawnTime": 900,
                        "spawnLocations": [{"name": "Depot", "chance": 1}],
                        "escorts": [
                            {
                                "mob": "guardShared",
                                "amount": [
                                    {"chance": 0.5, "count": 2},
                                    {"chance": 0.5, "count": 3},
                                ],
                            }
                        ],
                    },
                    {
                        "mob": "bossB",
                        "spawnChance": 0.5,
                        "spawnTime": -1,
                        "spawnTrigger": "Switch",
                        "spawnLocations": [{"name": "Bunker", "chance": 1}],
                        "escorts": [
                            {
                                "mob": "guardShared",
                                "amount": [{"chance": 1.0, "count": 1}],
                            }
                        ],
                    },
                    {
                        # 双重身份：既可独立刷新，又作为 bossA 的护卫
                        "mob": "dualUnit",
                        "spawnChance": 0.4,
                        "spawnTime": -1,
                        "spawnLocations": [{"name": "Yard", "chance": 1}],
                        "escorts": [{"mob": "dualUnit", "amount": [{"chance": 1, "count": 1}]}],
                    },
                    {
                        "mob": "bossC",
                        "spawnChance": 0.15,
                        "spawnTime": 1200,
                        "spawnLocations": [{"name": "Tower", "chance": 1}],
                        "escorts": [{"mob": "dualUnit", "amount": [{"chance": 0.5, "count": 2}]}],
                    },
                ],
            }
        },
        "mobs": {
            mob_id: {"id": mob_id, "name": mob_id, "normalizedName": mob_id.lower(), "health": []}
            for mob_id in ("bossA", "bossB", "bossC", "guardShared", "dualUnit")
        },
        "locale": {"reserve Name": "储备站"},
    }
    by_id = {r["id"]: r for r in bosses.parse_boss_rows(payload)}

    guard = by_id["guardShared"]
    assert guard["parent_ids"] == ["bossA", "bossB"]
    assert len(guard["spawn_groups"]) == 2
    by_parent = {g["parent_mob_id"]: g for g in guard["spawn_groups"]}

    ga = by_parent["bossA"]
    assert ga["is_escort_wave"] is True
    assert ga["land_label"] == "15分钟"
    assert ga["spawn_time"] == 900
    assert ga["parent_spawn_chance"] == "30%"
    assert ga["maps"][0]["spawn_chance"] == "30%"  # 不得与护卫数量概率 0.5 相乘成 15%
    assert [loc["name"] for loc in ga["locations"]] == ["Depot"]
    assert [(a["count_value"], a["chance_value"]) for a in ga["escort_amounts"]] == [(2, 0.5), (3, 0.5)]
    assert ga["parent_wave_key"] == "reserve:bossA:0"

    gb = by_parent["bossB"]
    assert gb["is_escort_wave"] is True
    assert gb["land_label"] == "触发后落地"
    assert gb["spawn_trigger"] == "Switch"
    assert gb["parent_spawn_chance"] == "50%"
    assert [loc["name"] for loc in gb["locations"]] == ["Bunker"]

    dual = by_id["dualUnit"]
    assert dual["parent_ids"] == ["bossC"]  # 不含自护卫 dualUnit
    independent_groups = [g for g in dual["spawn_groups"] if not g["is_escort_wave"]]
    escort_groups = [g for g in dual["spawn_groups"] if g["is_escort_wave"]]
    assert len(independent_groups) == 1
    assert independent_groups[0]["land_label"] == "开局"
    assert independent_groups[0]["maps"][0]["spawn_chance"] == "40%"
    assert len(escort_groups) == 1
    assert escort_groups[0]["land_label"] == "20分钟"
    assert escort_groups[0]["parent_mob_id"] == "bossC"
    assert escort_groups[0]["parent_spawn_chance"] == "15%"
    assert escort_groups[0]["escort_amounts"][0]["count_value"] == 2
    assert escort_groups[0]["escort_amounts"][0]["chance_value"] == 0.5


def test_rf101_folded_parent_updates_escort_parent_slug_and_keeps_raw_parent_id():
    payload = {
        "maps": {
            "icebreaker": {
                "id": "icebreaker",
                "normalizedName": "icebreaker",
                "name": "Icebreaker",
                "bosses": [
                    {
                        "mob": "blackDivision",
                        "spawnChance": 1.0,
                        "spawnTime": 9999,
                        "spawnLocations": [{"name": "Port", "chance": 1}],
                        "escorts": [],
                    },
                    {
                        "mob": "bossBullyBlackDiv",
                        "spawnChance": 0.6,
                        "spawnTime": 900,
                        "spawnLocations": [{"name": "Deck", "chance": 1}],
                        "escorts": [{"mob": "followerUnfoldedGuard", "amount": [{"chance": 1, "count": 3}]}],
                    },
                ],
            }
        },
        "mobs": {
            "blackDivision": {"id": "blackDivision", "normalizedName": "black-division", "health": []},
            "bossBullyBlackDiv": {"id": "bossBullyBlackDiv", "normalizedName": "boss-bully-black-div", "health": []},
            "followerUnfoldedGuard": {"id": "followerUnfoldedGuard", "normalizedName": "unfolded-guard", "health": []},
        },
        "locale": {"icebreaker Name": "破冰船"},
    }
    by_id = {r["id"]: r for r in bosses.parse_boss_rows(payload)}
    guard = by_id["followerUnfoldedGuard"]
    assert guard["parent_ids"] == ["bossBullyBlackDiv"]
    eg = guard["spawn_groups"][0]
    assert eg["is_escort_wave"] is True
    assert eg["parent_mob_id"] == "bossBullyBlackDiv"
    assert eg["parent_slug"] == "black-division"
    assert eg["land_label"] == "15分钟"
    assert eg["parent_spawn_chance"] == "60%"
    assert [loc["name"] for loc in eg["locations"]] == ["Deck"]


def test_rf101_goons_escorts_inherit_parent_wave_conditions():
    env = _envelope()
    env["maps"]["customs"]["bosses"][0]["spawnTime"] = 600
    rows = bosses.parse_boss_rows(env)
    by_id = {r["id"]: r for r in rows}
    pipe = by_id["followerBigPipe"]
    assert pipe["parent_ids"] == ["bossKnight"]
    pg = pipe["spawn_groups"][0]
    assert pg["is_escort_wave"] is True
    assert pg["parent_mob_id"] == "bossKnight"
    assert pg["parent_slug"] == "knight"
    assert pg["land_label"] == "10分钟"
    assert pg["parent_spawn_chance"] == "15%"
    assert [loc["name"] for loc in pg["locations"]] == ["Dorms"]
