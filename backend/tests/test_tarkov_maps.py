"""Unit tests for tarkov map projection / aliases."""

from __future__ import annotations


from app.services.tarkov.bosses import map_xyz
from app.services.tarkov.maps import (
    FACTORY_EXIT_KEY_ID,
    HUB_SKIP,
    _fill_item_refs,
    classify_map_spawn,
    collect_key_lock_maps,
    enrich_lock_keys,
    factory_exit_key_lock_allowed,
    parse_map_rows,
    resolve_map_slug,
)


def _payload() -> dict:
    return {
        "maps": {
            "factory": {
                "id": "factory",
                "name": "Factory",
                "normalizedName": "factory",
                "raidDuration": 20,
                "players": "4-6",
                "wiki": "https://wiki/factory",
                "extracts": [
                    {"id": "e1", "name": "Gate 3", "faction": "pmc"},
                    {"id": "e2", "name": "Cellars", "faction": "scav"},
                ],
                "transits": [
                    {
                        "id": "15",
                        "description": "WOO_TRANSIT_15_DESC",
                        "position": {"x": 8, "y": 0, "z": 9},
                    }
                ],
                "bosses": [{"mob": "bossTagilla", "spawnChance": 0.3}],
            },
            "night-factory": {
                "id": "night-factory",
                "name": "Factory",
                "normalizedName": "night-factory",
                "raidDuration": 25,
                "players": "4-5",
                "parent": "factory",
            },
            "the-lab": {
                "id": "thelab",
                "name": "The Lab",
                "normalizedName": "the-lab",
                "raidDuration": 40,
                "players": "6-10",
            },
            "streets-of-tarkov": {
                "id": "streets",
                "name": "Streets of Tarkov",
                "normalizedName": "streets-of-tarkov",
                "raidDuration": 50,
                "players": "9-16",
            },
            "openworld": {
                "id": "openworld",
                "name": "Openworld",
                "normalizedName": "openworld",
            },
        },
        "mobs": {
            "bossTagilla": {
                "id": "bossTagilla",
                "name": "Tagilla",
                "normalizedName": "tagilla",
            }
        },
        "locale": {
            "thelab Name": "实验室",
            "Gate 3": "3 号门",
            "WOO_TRANSIT_15_DESC": "前往海关",
        },
    }


def test_resolve_map_slug_aliases() -> None:
    assert resolve_map_slug("lab") == "the-lab"
    assert resolve_map_slug("streets") == "streets-of-tarkov"
    assert resolve_map_slug("labyrinth") == "the-labyrinth"
    assert resolve_map_slug("factory-night") == "night-factory"
    assert resolve_map_slug("customs") == "customs"


def test_parse_map_rows_variants_and_extracts() -> None:
    rows = parse_map_rows(_payload())
    by_slug = {str(r["slug"]): r for r in rows}
    assert "factory" in by_slug
    assert by_slug["night-factory"]["parent_slug"] == "factory"
    assert by_slug["openworld"]["slug"] in HUB_SKIP
    factory = by_slug["factory"]
    assert factory["raid_duration"] == 20
    assert factory["players"] == "4-6"
    assert factory["thumb_link"] == "https://assets.tarkov.dev/maps/svg/Factory.svg"
    assert by_slug["night-factory"]["thumb_link"] == factory["thumb_link"]
    assert by_slug["the-lab"]["thumb_link"].endswith("/labs_v4/1st/0/0/0.png")
    names = {row["name"] for row in factory["extracts"]}
    assert "3 号门" in names
    transit = next(row for row in factory["extracts"] if row["id"] == "transit:15")
    assert transit["name"] == "前往海关"
    assert transit["faction"] == "转图"
    assert transit["x"] == 8
    assert transit["z"] == 9
    bosses = factory["bosses"]
    assert bosses and bosses[0]["slug"] == "tagilla"
    assert bosses[0]["kind"] == "boss"
    assert bosses[0]["spawn_chance"] == 30


def test_map_bosses_mark_soldiers() -> None:
    payload = _payload()
    payload["maps"]["factory"]["bosses"] = [
        {"mob": "bossTagilla", "spawnChance": 0.3},
        {"mob": "vsRF", "spawnChance": 1},
    ]
    payload["mobs"]["vsRF"] = {
        "id": "vsRF",
        "name": "vsRF",
        "normalizedName": "af",
    }
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    by_id = {str(row["id"]): row for row in factory["bosses"]}
    assert by_id["vsRF"]["kind"] == "soldier"
    assert by_id["vsRF"]["slug"] == "vs-rf"
    assert by_id["bossTagilla"]["kind"] == "boss"


def test_map_xyz_nested_and_array() -> None:
    assert map_xyz({"position": {"x": 1, "y": 2, "z": 3}}) == {
        "x": 1.0,
        "y": 2.0,
        "z": 3.0,
    }
    assert map_xyz([10, 4, -2]) == {"x": 10.0, "y": 4.0, "z": -2.0}
    assert map_xyz({"name": "Gate"}) is None


def test_parse_map_rows_keeps_extract_and_boss_coords() -> None:
    payload = _payload()
    payload["maps"]["factory"]["extracts"][0]["position"] = {
        "x": 100.5,
        "y": 2,
        "z": -30,
    }
    payload["maps"]["factory"]["bosses"][0]["spawnLocations"] = [
        {
            "name": "Shop",
            "chance": 1,
            "positions": [{"x": 3, "y": 0, "z": 4}],
        }
    ]
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    gate = next(row for row in factory["extracts"] if row["id"] == "e1")
    assert gate["x"] == 100.5
    assert gate["z"] == -30
    locs = factory["bosses"][0]["locations"]
    assert locs and locs[0]["positions"][0]["x"] == 3


def test_classify_map_spawn_pmc_scav_and_skip_boss() -> None:
    assert (
        classify_map_spawn(
            {
                "categories": ["player"],
                "sides": ["pmc"],
                "position": {"x": 1, "y": 0, "z": 2},
            }
        )
        == "pmc"
    )
    assert (
        classify_map_spawn(
            {
                "categories": ["bot"],
                "sides": ["scav"],
                "position": {"x": 1, "y": 0, "z": 2},
            }
        )
        == "scav"
    )
    assert (
        classify_map_spawn(
            {
                "categories": ["boss"],
                "sides": ["scav"],
                "position": {"x": 1, "y": 0, "z": 2},
            }
        )
        is None
    )
    assert (
        classify_map_spawn(
            {
                "categories": ["sniper"],
                "sides": ["scav"],
                "position": {"x": 1, "y": 0, "z": 2},
            }
        )
        == "sniper"
    )
    assert classify_map_spawn({"categories": ["botpmc", "player"], "sides": ["scav"]}) == "scav"
    assert classify_map_spawn({"categories": ["botpmc"], "sides": ["scav"]}) is None
    assert classify_map_spawn({"categories": ["botpmc"], "sides": ["all"]}) is None
    assert classify_map_spawn({"categories": ["player"], "sides": ["scav"]}) == "scav"
    assert classify_map_spawn({"categories": ["boss", "bot", "player"], "sides": ["scav"]}) == "scav"
    assert classify_map_spawn({"categories": ["boss", "bot"], "sides": ["scav"]}) == "scav"
    assert classify_map_spawn({"categories": ["boss"], "sides": ["pmc"]}) is None
    assert classify_map_spawn({"categories": ["none"], "sides": ["scav"]}) is None


def test_parse_map_rows_projects_lock_and_hazard_coords() -> None:
    payload = _payload()
    payload["maps"]["factory"]["locks"] = [
        {
            "lockType": "door",
            "needsPower": True,
            "key": {
                "id": "dorm-114",
                "name": "Dorm 114 Key",
                "shortName": "Dorm 114",
                "iconLink": "https://assets.tarkov.dev/dorm-114-icon.webp",
            },
            "position": {"x": 12.5, "y": 1, "z": -8},
            "top": 4,
            "bottom": 0,
        }
    ]
    payload["maps"]["factory"]["hazards"] = [
        {
            "hazardType": "minefield",
            "name": "Minefield",
            "position": {"x": 3, "y": 0, "z": 4},
        }
    ]
    payload["maps"]["factory"]["artillery"] = {"zones": [{"position": {"x": 9, "y": 2, "z": 7}, "top": 6, "bottom": 1}]}
    payload["maps"]["factory"]["lootLoose"] = [{"items": [{"id": "rouble"}], "position": {"x": 1, "y": 0, "z": 1}}]
    payload["locale"]["Minefield"] = "雷区"
    payload["locale"]["Dorm 114 Key"] = "宿舍 114"
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    lock = factory["locks"][0]
    assert lock["key_id"] == "dorm-114"
    assert lock["key_name"] == "宿舍 114"
    assert lock["key_icon"] == "https://assets.tarkov.dev/dorm-114-icon.webp"
    assert lock["needs_power"] is True
    assert lock["lock_type"] == "door"
    assert lock["x"] == 12.5
    assert lock["z"] == -8
    assert lock["top"] == 4
    assert lock["bottom"] == 0
    hazards = factory["hazards"]
    assert {row["hazard_type"] for row in hazards} == {"minefield", "mortar"}
    mine = next(row for row in hazards if row["hazard_type"] == "minefield")
    assert mine["name"] == "雷区"
    assert mine["x"] == 3
    assert mine["z"] == 4
    mortar = next(row for row in hazards if row["hazard_type"] == "mortar")
    assert mortar["name"] == "迫击炮"
    assert mortar["x"] == 9
    loose = factory["loot_loose"]
    assert len(loose) == 1
    assert loose[0]["items"][0]["id"] == "rouble"
    assert loose[0]["x"] == 1
    assert loose[0]["z"] == 1
    assert "lootLoose" not in factory


def test_parse_map_rows_lock_key_id_without_locale_stays_empty() -> None:
    payload = _payload()
    payload["maps"]["factory"]["locks"] = [
        {
            "lockType": "door",
            "key": "5448ba0b4bdc2d02308b456c",
            "position": {"x": 1, "y": 0, "z": 2},
        }
    ]
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    lock = factory["locks"][0]
    assert lock["key_id"] == "5448ba0b4bdc2d02308b456c"
    assert lock["key_name"] == ""
    assert lock["key_icon"] == ""


def test_parse_map_rows_lock_key_locale_id_name() -> None:
    payload = _payload()
    payload["maps"]["factory"]["locks"] = [
        {
            "lockType": "door",
            "key": "5448ba0b4bdc2d02308b456c",
            "position": {"x": 1, "y": 0, "z": 2},
        }
    ]
    payload["locale"]["5448ba0b4bdc2d02308b456c Name"] = "工厂钥匙"
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    assert factory["locks"][0]["key_name"] == "工厂钥匙"


def test_parse_map_rows_resolves_stationary_weapon_catalog() -> None:
    payload = _payload()
    payload["stationaryWeapons"] = {
        "5d52cc5ba4b9367408500062": {
            "id": "5d52cc5ba4b9367408500062",
            "name": "5d52cc5ba4b9367408500062 Name",
            "shortName": "5d52cc5ba4b9367408500062 ShortName",
            "normalizedName": "ags-30-30x29mm-automatic-grenade-launcher",
        }
    }
    payload["maps"]["factory"]["stationaryWeapons"] = [
        {
            "stationaryWeapon": "5d52cc5ba4b9367408500062",
            "position": {"x": 1, "y": 2, "z": 3},
        }
    ]
    payload["locale"]["5d52cc5ba4b9367408500062 Name"] = "AGS 30x29毫米自动榴弹发射器"
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    gun = factory["stationary_weapons"][0]
    assert gun["id"] == "5d52cc5ba4b9367408500062"
    assert gun["name"] == "AGS 30x29毫米自动榴弹发射器"
    assert gun["x"] == 1
    assert gun["z"] == 3


def test_parse_map_rows_resolves_btr_stop_locale() -> None:
    payload = _payload()
    payload["maps"]["factory"]["btrStops"] = [
        {
            "name": "Trading/Dialog/PlayerTaxi/TarkovStreets/p3/Name",
            "x": 4,
            "y": 0,
            "z": 5,
        }
    ]
    payload["locale"]["Trading/Dialog/PlayerTaxi/TarkovStreets/p3/Name"] = "市中心"
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    stop = factory["btr_stops"][0]
    assert stop["name"] == "市中心"
    assert stop["x"] == 4
    assert stop["z"] == 5


def test_parse_map_rows_btr_untranslated_key_falls_back() -> None:
    payload = _payload()
    payload["maps"]["factory"]["btrStops"] = [
        {"name": "Trading/Dialog/PlayerTaxi/Unknown/p9/Name", "x": 1, "y": 0, "z": 2}
    ]
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    assert factory["btr_stops"][0]["name"] == "BTR"


def test_parse_map_rows_resolves_loot_container_catalog() -> None:
    payload = _payload()
    payload["lootContainers"] = {
        "578f87a3245977356274f2cb": {
            "id": "578f87a3245977356274f2cb",
            "name": "578f87a3245977356274f2cb Name",
            "normalizedName": "duffle-bag",
        }
    }
    payload["maps"]["factory"]["lootContainers"] = [
        {
            "lootContainer": "578f87a3245977356274f2cb",
            "position": {"x": 1, "y": 0, "z": 2},
        }
    ]
    payload["maps"]["factory"]["lootLoose"] = [{"items": [{"id": "rouble"}], "position": {"x": 9, "y": 0, "z": 8}}]
    payload["locale"]["578f87a3245977356274f2cb Name"] = "旅行袋"
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    box = factory["loot_containers"][0]
    assert box["container_id"] == "578f87a3245977356274f2cb"
    assert box["normalized_name"] == "duffle-bag"
    assert box["name"] == "旅行袋"
    assert box["x"] == 1
    assert box["z"] == 2
    loose = factory["loot_loose"]
    assert len(loose) == 1
    assert loose[0]["items"][0]["id"] == "rouble"
    assert loose[0]["x"] == 9
    assert "lootLoose" not in factory


def test_parse_map_rows_can_skip_loot_layers() -> None:
    payload = _payload()
    payload["maps"]["factory"]["lootContainers"] = [{"lootContainer": "box", "position": {"x": 1, "y": 0, "z": 2}}]
    payload["maps"]["factory"]["lootLoose"] = [{"items": [{"id": "rouble"}], "position": {"x": 9, "y": 0, "z": 8}}]
    factory = {str(r["slug"]): r for r in parse_map_rows(payload, loot_loose=False, loot_containers=False)}["factory"]
    assert factory["loot_containers"] == []
    assert factory["loot_loose"] == []


def test_parse_map_rows_only_slugs_skips_other_maps() -> None:
    payload = _payload()
    payload["maps"]["factory"]["lootLoose"] = [
        {"items": [{"id": "factory-item"}], "position": {"x": 1, "y": 0, "z": 2}}
    ]
    payload["maps"]["streets-of-tarkov"]["lootLoose"] = [
        {"items": [{"id": "streets-item"}], "position": {"x": 3, "y": 0, "z": 4}}
    ]
    rows = parse_map_rows(payload, only_slugs={"factory"})
    by_slug = {str(r["slug"]): r for r in rows}
    assert set(by_slug) == {"factory"}
    loose = by_slug["factory"]["loot_loose"]
    assert loose
    assert loose[0]["items"][0]["id"] == "factory-item"


def test_slim_loot_loose_drops_icon_and_types() -> None:
    from app.services.tarkov.maps import slim_loot_loose_layer

    out = slim_loot_loose_layer(
        [
            {
                "id": "p1",
                "items": [
                    {
                        "id": "5448ba0b4bdc2d02308b456c",
                        "name": "钥匙",
                        "short_name": "Key",
                        "icon_link": "https://example/icon.png",
                        "types": ["keys"],
                        "handbook_ids": ["cat1"],
                    }
                ],
            }
        ]
    )
    item = out[0]["items"][0]
    assert item["id"] == "5448ba0b4bdc2d02308b456c"
    assert item["handbook_ids"] == ["cat1"]
    assert "icon_link" not in item
    assert "types" not in item


def test_enrich_lock_keys_from_item_catalog() -> None:
    locks = [
        {
            "key_id": "5448ba0b4bdc2d02308b456c",
            "key_name": "",
            "key_short_name": "",
            "key_icon": "",
        }
    ]
    enrich_lock_keys(
        locks,
        {
            "5448ba0b4bdc2d02308b456c": {
                "id": "5448ba0b4bdc2d02308b456c",
                "name": "工厂钥匙",
                "short_name": "工厂",
                "icon_link": "https://assets.tarkov.dev/factory-icon.webp",
            }
        },
    )
    assert locks[0]["key_name"] == "工厂钥匙"
    assert locks[0]["key_icon"] == "https://assets.tarkov.dev/factory-icon.webp"


def test_parse_map_rows_extract_outline_switches_transfer_and_botom() -> None:
    payload = _payload()
    payload["maps"]["factory"]["extracts"] = [
        {
            "id": "zb013",
            "name": "ZB-013",
            "faction": "pmc",
            "position": {"x": 10, "y": 2, "z": 20},
            "top": 6,
            "bottom": 0,
            "outline": [
                {"x": 9, "y": 2, "z": 19},
                {"x": 11, "y": 2, "z": 19},
                {"x": 11, "y": 2, "z": 21},
            ],
            "switches": ["sw-unlock"],
            "switch": "sw-unlock",
            "transferItem": {"item": "roubles", "count": 20000},
        }
    ]
    payload["maps"]["factory"]["switches"] = [
        {
            "id": "sw-unlock",
            "name": "Pumping Station",
            "activatedBy": False,
            "activates": [{"operation": "Unlock", "extract": "zb013"}],
            "position": {"x": 4, "y": 1, "z": 5},
        },
        {
            "id": "sw-slave",
            "name": "Lab Elevator",
            "activatedBy": "sw-unlock",
            "activates": [{"operation": "Activate", "switch": "sw-unlock"}],
            "position": {"x": 1, "y": 0, "z": 2},
        },
    ]
    payload["maps"]["factory"]["artillery"] = {
        "zones": [
            {
                "position": {"x": 9, "y": 2, "z": 7},
                "top": 6,
                "botom": 1,
                "outline": [
                    {"x": 8, "y": 2, "z": 6},
                    {"x": 10, "y": 2, "z": 6},
                    {"x": 10, "y": 2, "z": 8},
                ],
            }
        ]
    }
    payload["maps"]["factory"]["lootLoose"] = [{"items": ["roubles", "bandage"], "position": {"x": 3, "y": 0, "z": 4}}]
    payload["maps"]["factory"]["spawns"] = [
        {
            "categories": ["sniper"],
            "sides": ["scav"],
            "zoneName": "Sniper",
            "position": {"x": 30, "y": 8, "z": 40},
        }
    ]
    payload["locale"]["Pumping Station"] = "泵站"
    payload["locale"]["ZB-013"] = "ZB-013"
    payload["locale"]["roubles Name"] = "卢布"
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    extract = next(row for row in factory["extracts"] if row["id"] == "zb013")
    assert extract["top"] == 6
    assert extract["bottom"] == 0
    assert extract["outline"][0]["x"] == 9
    assert extract["switches"] == [{"id": "sw-unlock", "name": "泵站"}]
    assert extract["transfer_item"]["id"] == "roubles"
    assert extract["transfer_item"]["count"] == 20000
    assert extract["transfer_item"]["name"] == "卢布"
    switch = next(row for row in factory["switches"] if row["id"] == "sw-unlock")
    assert switch["activates"] == [{"operation": "Unlock", "name": "ZB-013", "kind": "extract", "target_id": "zb013"}]
    slave = next(row for row in factory["switches"] if row["id"] == "sw-slave")
    assert slave["activated_by"] == "泵站"
    assert slave["activated_by_id"] == "sw-unlock"
    assert slave["activates"][0]["kind"] == "switch"
    assert slave["activates"][0]["name"] == "泵站"
    assert slave["activates"][0]["target_id"] == "sw-unlock"
    mortar = next(row for row in factory["hazards"] if row["hazard_type"] == "mortar")
    assert mortar["bottom"] == 1
    assert len(mortar["outline"]) == 3
    loose = factory["loot_loose"][0]
    assert [item["id"] for item in loose["items"]] == ["roubles", "bandage"]
    assert loose["items"][0]["name"] == "卢布"
    assert loose["items"][0]["handbook_ids"] == []
    assert factory["spawns"][0]["kind"] == "sniper"
    assert factory["spawns"][0]["x"] == 30


def test_factory_exit_lock_snaps_to_med_tent_gate() -> None:
    payload = _payload()
    payload["maps"]["factory"]["extracts"] = [
        {"id": "e1", "name": "Gate 3", "faction": "pmc", "position": {"x": 58, "y": 3, "z": 63}},
        {
            "id": "7bb46d641d59983a58440a7a58d65933d981c211",
            "name": "Gate m",
            "faction": "pmc",
            "position": {"x": -17.5257778, "y": 1.99233329, "z": -61.27189},
        },
        {
            "id": "cellars",
            "name": "Cellars",
            "faction": "pmc",
            "position": {"x": 73.89422, "y": -3.2876668, "z": -29.0818882},
        },
    ]
    payload["maps"]["factory"]["locks"] = [
        {
            "lockType": "door",
            "key": FACTORY_EXIT_KEY_ID,
            "position": {"x": -19.077774, "y": 1.44520187, "z": -48.57139},
        },
        {
            "lockType": "door",
            "key": FACTORY_EXIT_KEY_ID,
            "position": {"x": 66.8279953, "y": -1.60700011, "z": -29.3244076},
        },
        {
            "lockType": "door",
            "key": FACTORY_EXIT_KEY_ID,
            "position": {"x": 29.1163082, "y": 9.08, "z": 36.51697},
        },
    ]
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    locks = factory["locks"]
    assert locks[0]["x"] == -19.077774
    assert locks[0]["z"] == -48.57139
    assert locks[0]["y"] == 1.44520187
    assert locks[1]["x"] == 66.8279953
    assert locks[1]["z"] == -29.3244076
    assert locks[2]["x"] == 29.1163082
    assert locks[2]["z"] == 36.51697


def test_factory_exit_lock_already_on_med_gate_stays() -> None:
    payload = _payload()
    payload["maps"]["factory"]["extracts"] = [
        {
            "id": "7bb46d641d59983a58440a7a58d65933d981c211",
            "name": "医疗帐篷大门",
            "faction": "pmc",
            "position": {"x": -17.5, "y": 2, "z": -61.3},
        }
    ]
    payload["maps"]["factory"]["locks"] = [
        {
            "lockType": "door",
            "key": FACTORY_EXIT_KEY_ID,
            "position": {"x": -18.0, "y": 1.5, "z": -60.0},
        }
    ]
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    lock = factory["locks"][0]
    assert lock["x"] == -18.0
    assert lock["z"] == -60.0


def test_factory_exit_key_preserves_upstream_locks_on_all_maps() -> None:
    assert factory_exit_key_lock_allowed("factory", FACTORY_EXIT_KEY_ID) is True
    assert factory_exit_key_lock_allowed("night-factory", FACTORY_EXIT_KEY_ID) is True
    assert factory_exit_key_lock_allowed("customs", FACTORY_EXIT_KEY_ID) is True
    assert factory_exit_key_lock_allowed("interchange", FACTORY_EXIT_KEY_ID) is True
    assert factory_exit_key_lock_allowed("shoreline", FACTORY_EXIT_KEY_ID) is True
    assert factory_exit_key_lock_allowed("lighthouse", FACTORY_EXIT_KEY_ID) is True
    assert factory_exit_key_lock_allowed("streets-of-tarkov", FACTORY_EXIT_KEY_ID) is True
    assert factory_exit_key_lock_allowed("lighthouse", "other-key") is True

    payload = _payload()
    payload["maps"]["lighthouse"] = {
        "id": "lighthouse",
        "name": "Lighthouse",
        "normalizedName": "lighthouse",
        "raidDuration": 40,
        "players": "9-12",
        "locks": [
            {
                "lockType": "trunk",
                "key": FACTORY_EXIT_KEY_ID,
                "position": {"x": 206.0, "y": 3.8, "z": 521.8},
            },
            {
                "lockType": "door",
                "key": "police-truck",
                "position": {"x": 1, "y": 0, "z": 2},
            },
        ],
    }
    payload["locale"]["Lighthouse"] = "灯塔"
    rows = {str(r["slug"]): r for r in parse_map_rows(payload)}
    locks = rows["lighthouse"]["locks"]
    assert [row["key_id"] for row in locks] == [FACTORY_EXIT_KEY_ID, "police-truck"]
    assert locks[0]["x"] == 206.0
    assert locks[1]["x"] == 1
    assert locks[1]["z"] == 2


def test_collect_key_lock_maps_groups_and_skips_variants() -> None:
    payload = _payload()
    payload["maps"]["factory"]["locks"] = [
        {
            "lockType": "door",
            "key": FACTORY_EXIT_KEY_ID,
            "position": {"x": 29.1, "y": 9.0, "z": 36.5},
        }
    ]
    payload["maps"]["night-factory"]["locks"] = [
        {
            "lockType": "door",
            "key": FACTORY_EXIT_KEY_ID,
            "position": {"x": 29.1, "y": 9.0, "z": 36.5},
        }
    ]
    payload["maps"]["lighthouse"] = {
        "id": "lighthouse",
        "normalizedName": "lighthouse",
        "name": "Lighthouse",
        "locks": [
            {
                "lockType": "trunk",
                "key": FACTORY_EXIT_KEY_ID,
                "position": {"x": 206.0, "y": 3.8, "z": 521.8},
            },
            {
                "lockType": "door",
                "key": "police-truck",
                "needsPower": True,
                "position": {"x": 1, "y": 0, "z": 2},
            },
        ],
    }
    payload["locale"]["Factory"] = "工厂"
    payload["locale"]["Lighthouse"] = "灯塔"

    factory_maps = collect_key_lock_maps(payload, FACTORY_EXIT_KEY_ID)
    assert [row["slug"] for row in factory_maps] == ["factory", "lighthouse"]
    assert len(factory_maps[0]["locks"]) == 1
    assert factory_maps[0]["locks"][0]["lock_type"] == "door"
    assert factory_maps[0]["locks"][0]["x"] == 29.1
    assert factory_maps[1]["locks"][0]["lock_type"] == "trunk"
    assert factory_maps[1]["locks"][0]["x"] == 206.0

    police = collect_key_lock_maps(payload, "police-truck")
    assert [row["slug"] for row in police] == ["lighthouse"]
    assert police[0]["name"] == "灯塔"
    lock = police[0]["locks"][0]
    assert lock["lock_type"] == "door"
    assert lock["needs_power"] is True
    assert lock["x"] == 1
    assert lock["z"] == 2
    assert collect_key_lock_maps(payload, "missing") == []


def test_factory_exit_lock_does_not_pull_office_across_map() -> None:
    payload = _payload()
    payload["maps"]["factory"]["extracts"] = [
        {
            "name": "Gate m",
            "faction": "pmc",
            "position": {"x": -17.5, "y": 2, "z": -61.3},
        }
    ]
    payload["maps"]["factory"]["locks"] = [
        {
            "lockType": "door",
            "key": FACTORY_EXIT_KEY_ID,
            "position": {"x": 29.1, "y": 9.08, "z": 36.5},
        }
    ]
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    lock = factory["locks"][0]
    assert lock["x"] == 29.1
    assert lock["z"] == 36.5


def test_fill_item_refs_copies_handbook_ids() -> None:
    refs = [{"id": "roubles", "name": "", "types": [], "handbook_ids": []}]
    _fill_item_refs(
        refs,
        {
            "roubles": {
                "id": "roubles",
                "name": "卢布",
                "short_name": "RUB",
                "icon_link": "https://icon",
                "types": ["money"],
                "handbook_ids": ["5b47574386f77428ca22b2f1"],
            }
        },
    )
    assert refs[0]["name"] == "卢布"
    assert refs[0]["types"] == ["money"]
    assert refs[0]["handbook_ids"] == ["5b47574386f77428ca22b2f1"]


def _bundle_db(monkeypatch):
    """一个只够 maps_bundle 用的最小 session：get_maps_raw 给表头，load_maps_payload 计数。"""
    from datetime import datetime

    from app.services.tarkov import maps as maps_svc

    class _Row:
        synced_at = datetime(2026, 1, 1, 12, 0, 0)

    calls: list[int] = []

    def fake_load(_db):  # noqa: ANN001
        calls.append(1)
        return "json.tarkov.dev", _payload(), "2026-01-01T12:00:00", "note"

    monkeypatch.setattr(maps_svc, "get_maps_raw", lambda _db: _Row())
    monkeypatch.setattr(maps_svc, "load_maps_payload", fake_load)
    maps_svc.clear_maps_caches()
    return calls


def test_maps_bundle_decodes_the_dump_once_per_header(monkeypatch) -> None:
    """列表 + 详情 + 图层：同一份 maps raw 只解码一次（8.6MB 每请求解码是原故障）。"""
    from app.services.tarkov import maps as maps_svc

    calls = _bundle_db(monkeypatch)
    try:
        first = maps_svc.list_maps(object())
        detail = maps_svc.get_map_detail(object(), "factory")
        layers = maps_svc.get_map_loot_layers(object(), "factory", loot_loose=True, loot_containers=False)
    finally:
        maps_svc.clear_maps_caches()
    assert len(calls) == 1
    assert first["map_count"] >= 1
    assert detail["slug"] == "factory"
    assert isinstance(layers["loot_loose"], list)


def test_map_detail_mutations_do_not_leak_into_the_cache(monkeypatch) -> None:
    """详情会就地补标点 / 坐标；缓存的行必须是副本，否则第二次请求带脏数据。"""
    from app.services.tarkov import maps as maps_svc

    calls = _bundle_db(monkeypatch)
    try:
        first = maps_svc.get_map_detail(object(), "factory", loot_containers=True)
        first["locks"].append({"__poison__": True})
        second = maps_svc.get_map_detail(object(), "factory", loot_containers=True)
    finally:
        maps_svc.clear_maps_caches()
    assert len(calls) == 1
    assert all("__poison__" not in row for row in second["locks"])


def test_maps_bundle_cold_cache_miss_is_single_flight(monkeypatch) -> None:
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier, Event

    from app.services.tarkov import maps as maps_svc

    calls = _bundle_db(monkeypatch)
    entered = Event()
    release = Event()
    gate = Barrier(6)

    def slow_load(_db):  # noqa: ANN001
        calls.append(1)
        entered.set()
        assert release.wait(timeout=5)
        return "json.tarkov.dev", _payload(), "2026-01-01T12:00:00", "note"

    monkeypatch.setattr(maps_svc, "load_maps_payload", slow_load)
    maps_svc.clear_maps_caches()

    def load_bundle():
        gate.wait(timeout=3)
        return maps_svc.maps_bundle(object())

    try:
        with ThreadPoolExecutor(max_workers=6) as pool:
            futures = [pool.submit(load_bundle) for _ in range(6)]
            assert entered.wait(timeout=2)
            release.set()
            bundles = [future.result(timeout=3) for future in futures]
    finally:
        release.set()
        maps_svc.clear_maps_caches()

    assert len(calls) == 1
    assert all(bundle.source == "json.tarkov.dev" for bundle in bundles)


def test_rf071_map_xyz_and_copy_point_keep_unknown_y_as_none() -> None:
    from app.services.tarkov.maps import _copy_point

    assert map_xyz({"x": 1, "y": 0, "z": 2}) == {"x": 1.0, "y": 0.0, "z": 2.0}
    assert map_xyz({"x": 1, "y": -4.2, "z": 2}) == {"x": 1.0, "y": -4.2, "z": 2.0}
    assert map_xyz({"x": 1, "z": 2}) == {"x": 1.0, "y": None, "z": 2.0}
    assert map_xyz({"x": 1, "y": "oops", "z": 2}) == {"x": 1.0, "y": None, "z": 2.0}
    assert map_xyz({"x": 1, "y": float("nan"), "z": 2}) == {"x": 1.0, "y": None, "z": 2.0}
    assert map_xyz({"x": 1, "y": True, "z": 2}) == {"x": 1.0, "y": None, "z": 2.0}
    assert map_xyz([1, 2]) == {"x": 1.0, "y": None, "z": 2.0}
    assert map_xyz([1, 0, 2]) == {"x": 1.0, "y": 0.0, "z": 2.0}
    assert map_xyz([1, None, 2]) == {"x": 1.0, "y": None, "z": 2.0}
    assert map_xyz([1, "bad", 2]) == {"x": 1.0, "y": None, "z": 2.0}

    dst: dict = {}
    assert _copy_point(dst, {"x": 5, "z": 6, "top": 12, "bottom": 8}) is True
    assert dst["y"] is None
    assert dst["top"] == 12.0
    assert dst["bottom"] == 8.0

    dst_zero: dict = {}
    assert _copy_point(dst_zero, {"x": 5, "y": 0, "z": 6}) is True
    assert dst_zero["y"] == 0.0


def test_maps_transits_boss_switches_padlocks_and_end_of_the_line_thumb() -> None:
    payload = _payload()
    payload["maps"]["factory"]["transits"][0].update(
        {
            "map": "thelab",
            "conditions": "FAC_TRANSIT_COND",
        }
    )
    payload["maps"]["factory"]["switches"] = [{"id": "sw1", "name": "Lever", "position": {"x": 2, "y": 0, "z": 3}}]
    payload["maps"]["factory"]["bosses"][0].update(
        {
            "switches": ["sw1"],
            "spawnTrigger": "Switch",
        }
    )
    payload["maps"]["factory"]["padlocks"] = [{"id": "pad1", "position": {"x": 7, "y": 0, "z": 8}, "key": "key1"}]
    payload["maps"]["end-of-the-line"] = {
        "id": "6abfb97d7cf98258c40ebf11",
        "name": "End of the Line",
        "normalizedName": "end-of-the-line",
        "raidDuration": 45,
        "players": "1-10",
    }
    payload["locale"]["FAC_TRANSIT_COND"] = "需要拉闸"

    by_slug = {str(r["slug"]): r for r in parse_map_rows(payload)}
    factory = by_slug["factory"]
    transit = next(row for row in factory["extracts"] if row["id"] == "transit:15")
    assert transit["target_map_id"] == "thelab"
    assert transit["target_map_slug"] == "the-lab"
    assert transit["target_map_name"] == "实验室"
    assert transit["conditions"] == "需要拉闸"

    boss = factory["bosses"][0]
    assert boss["switches"] and boss["switches"][0]["id"] == "sw1"
    assert boss["spawn_triggers"] == ["拉闸触发"]

    assert factory["padlocks"] and factory["padlocks"][0]["id"] == "pad1"
    assert by_slug["end-of-the-line"]["thumb_link"] == ""


def test_boss_switch_id_resolution_drops_orphan_sha1_and_is_idempotent() -> None:
    from app.services.tarkov.maps import _link_extracts_and_switches

    h_hermetic = "cbd8f56af5db8a61af31a025066c370773c732f7"
    h_d2 = "f80645e94a217039eba5d122e6465985b501430f"
    h_real_hermetic = "2c4a9ff1d031afefbd0965b189f58e3834cdb367"
    h_real_d2 = "9cad024bc31223f02f7296c3cb1834c5f6fa2fe2"
    h_orphan_1 = "ec86d288cd4e0226773e9fe42079ccbf11e05729"
    h_orphan_2 = "20beeb86aa59963ba1d04ef3517b9af2a2bdd2d6"
    h_orphan_extract = "1111111111111111111111111111111111111111"
    h_orphan_act = "2222222222222222222222222222222222222222"
    h_orphan_ab = "3333333333333333333333333333333333333333"

    payload = {
        "maps": {
            "reserve": {
                "id": "reserve",
                "name": "Reserve",
                "normalizedName": "reserve",
                "extracts": [
                    {"id": "e1", "name": "Gate", "faction": "pmc", "switches": [h_real_hermetic, h_orphan_extract]}
                ],
                "switches": [
                    {
                        "id": h_real_hermetic,
                        "name": "switch_autoId_00632_EXFIL_reserve_electric_switcher_lever",
                        "activatedBy": h_orphan_ab,
                        "activates": [
                            {"operation": "Unlock", "extract": "e1"},
                            {"operation": "Unlock", "switch": h_orphan_act},
                        ],
                    },
                    {
                        "id": h_real_d2,
                        "name": "switch_autoId_00000_D2_LEVER_reserve_electric_switcher_lever",
                    },
                    {
                        "id": "4444444444444444444444444444444444444444",
                        "name": "switch_autoId_000070_EXFIL_Decoy",
                    },
                ],
                "bosses": [
                    {
                        "mob": "PmcBot",
                        "spawnChance": 0.5,
                        "switch": h_hermetic,
                        "switch_id": "autoId_00632_EXFIL",
                        "spawnTrigger": "Switch",
                    },
                    {
                        "mob": "PmcBot",
                        "spawnChance": 0.4,
                        "switch": h_d2,
                        "switch_id": "autoId_00000_D2_LEVER",
                        "spawnTrigger": "autoId_00000_D2_LEVER",
                    },
                    {
                        "mob": "PmcBot",
                        "spawnChance": 0.3,
                        "switch": h_orphan_1,
                        "switch_id": "autoId_00007",
                        "spawnTrigger": "Switch",
                    },
                    {
                        "mob": "ExUsec",
                        "spawnChance": 0.2,
                        "switch": h_orphan_2,
                        "switch_id": "autoId_00009_EXFIL",
                        "spawnTrigger": "autoId_00009_EXFIL",
                    },
                ],
            }
        },
        "mobs": {
            "PmcBot": {"id": "PmcBot", "name": "Raider", "normalizedName": "raider"},
            "ExUsec": {"id": "ExUsec", "name": "Rogue", "normalizedName": "rogue"},
        },
        "locale": {
            "switch_autoId_00632_EXFIL_reserve_electric_switcher_lever": "Bunker Hermetic Door Power Switch",
            "switch_autoId_00000_D2_LEVER_reserve_electric_switcher_lever": "D-2 Power Switch",
            "switch_autoId_000070_EXFIL_Decoy": "Decoy Switch",
        },
    }

    row = parse_map_rows(payload)[0]
    by_mob = {b["id"]: b for b in row["bosses"]}
    raider = by_mob["PmcBot"]
    assert raider["switches"] == [
        {"id": h_real_hermetic, "name": "Bunker Hermetic Door Power Switch"},
        {"id": h_real_d2, "name": "D-2 Power Switch"},
    ]
    assert all("_switch_id" not in sw for sw in raider["switches"])
    assert raider["spawn_triggers"] == ["拉闸触发"]

    rogue = by_mob["ExUsec"]
    assert rogue["switches"] == []
    assert rogue["spawn_triggers"] == []

    extract = row["extracts"][0]
    assert extract["switches"] == [{"id": h_real_hermetic, "name": "Bunker Hermetic Door Power Switch"}]

    sw_hermetic = next(s for s in row["switches"] if s["id"] == h_real_hermetic)
    assert sw_hermetic["activated_by"] == ""
    assert [a["name"] for a in sw_hermetic["activates"]] == ["Gate"]

    # Second pass without raw_switches (simulating _attach_map_loot_layers) must be idempotent.
    snapshot = (
        [dict(sw) for sw in raider["switches"]],
        list(rogue["switches"]),
        [dict(sw) for sw in extract["switches"]],
        [dict(a) for a in sw_hermetic["activates"]],
    )
    _link_extracts_and_switches(row["extracts"], row["switches"], row["bosses"])
    assert (raider["switches"], rogue["switches"], extract["switches"], sw_hermetic["activates"]) == snapshot


def test_transit_conditions_filter_internal_keys_and_keep_readable_text() -> None:
    payload = _payload()
    payload["maps"]["factory"]["transits"] = [
        {"id": "14", "description": "to_woods", "conditions": "FAC_TRANSIT_14_COND"},
        {"id": "15", "description": "to_ice", "conditions": "tr_lighthouse_icebreaker_cond"},
        {"id": "16", "description": "to_streets", "conditions": "STR_TRANSIT_5_COND"},
        {"id": "17", "description": "to_customs", "conditions": "Requires power switch"},
    ]
    payload["locale"]["STR_TRANSIT_5_COND"] = "需要电源开关"
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    by_id = {r["id"]: r for r in factory["extracts"]}
    assert "conditions" not in by_id["transit:14"]
    assert "conditions" not in by_id["transit:15"]
    assert by_id["transit:16"]["conditions"] == "需要电源开关"
    assert by_id["transit:17"]["conditions"] == "Requires power switch"


def test_maps_cache_token_includes_version(monkeypatch) -> None:
    from datetime import datetime

    from app.services.tarkov import maps as maps_svc, upstream as upstream_svc

    row = type("Row", (), {"synced_at": datetime(2026, 12, 30, 12, 0, 0)})()
    monkeypatch.setattr(maps_svc, "get_maps_raw", lambda _db: row)
    monkeypatch.setattr(upstream_svc, "locale_synced", lambda _db, _res: "2026-12-30T12:01:00")
    token = maps_svc.maps_cache_token(object())
    assert maps_svc._MAPS_CACHE_VER in token
    assert "2026-12-30T12:00:00" in token
    assert "2026-12-30T12:01:00" in token


def test_map_bosses_merge_multi_wave_locations_chances_and_portrait() -> None:
    payload = _payload()
    payload["mobs"]["PmcBot"] = {
        "id": "PmcBot",
        "name": "Raider",
        "normalizedName": "raider",
        "imagePortraitLink": "https://assets.tarkov.dev/raider-portrait.webp",
    }
    payload["mobs"]["pmcBEAR"] = {
        "id": "pmcBEAR",
        "name": "BEAR",
        "normalizedName": "pmc-bear",
        "imagePortraitLink": "javascript:alert(1)",
    }
    payload["maps"]["factory"]["bosses"] = [
        {
            "mob": "PmcBot",
            "spawnChance": 0.4,
            "spawnLocations": [
                {"name": "ZoneA", "chance": 0.5, "positions": [{"x": 1, "y": 0, "z": 2}]},
            ],
        },
        {
            "mob": "PmcBot",
            "spawnChance": 0.3,
            "spawnLocations": [
                {
                    "name": "ZoneA",
                    "chance": 0.8,
                    "positions": [{"x": 1, "y": 0, "z": 2}, {"x": 3, "y": 1, "z": 4}],
                },
                {"name": "ZoneB", "chance": 1.0, "positions": [{"x": 5, "y": 2, "z": 6}]},
            ],
        },
        {"mob": "pmcBEAR", "spawnChance": 1.0, "spawnLocations": []},
        {
            "mob": "pmcBEAR",
            "spawnChance": 0.5,
            "spawnLocations": [{"name": "Chalet", "chance": 1.0, "positions": [{"x": 9, "y": 0, "z": 8}]}],
        },
    ]
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    by_id = {row["id"]: row for row in factory["bosses"]}
    raider = by_id["PmcBot"]
    assert raider["portrait_link"] == "https://assets.tarkov.dev/raider-portrait.webp"
    assert raider["spawn_chance"] == 40
    assert raider["spawn_chance_label"] == "30–40%"
    loc_by_name = {loc["name"]: loc for loc in raider["locations"]}
    assert set(loc_by_name) == {"ZoneA", "ZoneB"}
    assert loc_by_name["ZoneA"]["chance"] == 0.8
    assert len(loc_by_name["ZoneA"]["positions"]) == 2
    assert len(loc_by_name["ZoneB"]["positions"]) == 1

    bear = by_id["pmcBEAR"]
    assert bear["portrait_link"] == ""
    assert bear["spawn_chance"] == 100
    assert bear["spawn_chance_label"] == "50–100%"
    assert len(bear["locations"]) == 1
    assert bear["locations"][0]["positions"][0]["x"] == 9


def test_extracts_keep_distinct_factions_and_preserve_upstream_variant_factions() -> None:
    payload = _payload()
    payload["maps"]["factory"]["extracts"] = [
        {"id": "g3-scav", "name": "Gate 3", "faction": "scav", "position": {"x": 58.7, "y": 1.6, "z": 60.9}},
        {"id": "g3-pmc", "name": "Gate 3", "faction": "pmc", "position": {"x": 58.4, "y": 3.2, "z": 63.3}},
        {"id": "cel", "name": "Cellars", "faction": "pmc", "position": {"x": 73.9, "y": -3.3, "z": -29.1}},
    ]
    payload["maps"]["night-factory"]["extracts"] = [
        {"id": "nf-g3-a", "name": "Gate 3", "faction": None, "position": {"x": 58.71, "y": 1.6, "z": 60.87}},
        {"id": "nf-g3-b", "name": "Gate 3", "faction": None, "position": {"x": 58.43, "y": 3.2, "z": 63.30}},
        {"id": "nf-cel", "name": "Cellars", "faction": None, "position": {"x": 73.9, "y": -3.3, "z": -29.1}},
    ]
    by_slug = {str(r["slug"]): r for r in parse_map_rows(payload)}
    f_gate3 = [e for e in by_slug["factory"]["extracts"] if e["name"] == "3 号门"]
    assert {e["faction"] for e in f_gate3} == {"PMC", "Scav"}
    nf_exts = by_slug["night-factory"]["extracts"]
    nf_gate3 = [e for e in nf_exts if e["name"] == "3 号门"]
    assert len(nf_gate3) == 2
    assert {e["faction"] for e in nf_gate3} == {"—"}
    nf_cel = next(e for e in nf_exts if e["name"] == "Cellars")
    assert nf_cel["faction"] == "—"


def test_upstream_extract_switches_are_preserved_and_transit_keys_fallback() -> None:
    payload = _payload()
    payload["maps"]["end-of-the-line"] = {
        "id": "6abfb97d7cf98258c40ebf11",
        "name": "End of the Line",
        "normalizedName": "end-of-the-line",
    }
    payload["maps"]["factory"]["extracts"] = [
        {"id": f"e{i}", "name": f"Exit {i}", "faction": "pmc", "switches": ["sw-polluted"]} for i in range(5)
    ]
    payload["maps"]["factory"]["switches"] = [
        {"id": "sw-polluted", "name": "ZB-013 Power Switch", "position": {"x": 1, "y": 0, "z": 2}},
    ]
    payload["maps"]["factory"]["transits"] = [
        {
            "id": "101",
            "description": "tr_woods_eol_01_DESC",
            "map": "6abfb97d7cf98258c40ebf11",
            "position": {"x": -268, "y": 8, "z": -411},
        },
        {
            "id": "102",
            "description": "tr_woods_eol_02_DESC",
            "map": "6abfb97d7cf98258c40ebf11",
            "position": {"x": -156, "y": 52, "z": -271},
        },
    ]
    payload["maps"]["factory"]["hazards"] = [
        {"hazardType": "hazard", "name": "Hazard", "position": {"x": 1, "y": 0, "z": 2}},
    ]
    payload["locale"]["Hazard"] = "Hazard"
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    regular_exts = [e for e in factory["extracts"] if not e["id"].startswith("transit:")]
    assert len(regular_exts) == 5
    assert all(e.get("switches") == [{"id": "sw-polluted", "name": "ZB-013 Power Switch"}] for e in regular_exts)
    transits = [e for e in factory["extracts"] if e["id"].startswith("transit:")]
    assert len(transits) == 2
    assert all(t["name"] == "前往末路" for t in transits)
    assert factory["hazards"][0]["name"] == "危险区"


def test_map_access_keys_and_switch_lock_outlines_are_parsed() -> None:
    payload = _payload()
    payload["maps"]["factory"]["accessKeys"] = ["5c94bbff86f7747ee735c08f", "5c94bbff86f7747ee735c08f"]
    payload["maps"]["factory"]["accessKeysMinPlayerLevel"] = 15
    payload["locale"]["5c94bbff86f7747ee735c08f Name"] = "实验室进入钥匙卡"
    payload["maps"]["factory"]["switches"] = [
        {
            "id": "sw-1",
            "name": "Power Switch",
            "position": {"x": 10, "y": 1, "z": 20},
            "outline": [
                {"x": 9, "z": 19},
                {"x": 11, "z": 19},
                {"x": 11, "z": 21},
            ],
        }
    ]
    payload["maps"]["factory"]["locks"] = [
        {
            "id": "lk-1",
            "lockType": "door",
            "key": {"id": "k1", "name": "Key 1"},
            "position": {"x": 3, "y": 1, "z": 4},
            "outline": [
                {"x": 2, "z": 3},
                {"x": 4, "z": 3},
                {"x": 4, "z": 5},
            ],
        }
    ]
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    assert factory["access_keys_min_player_level"] == 15
    assert len(factory["access_keys"]) == 1
    assert factory["access_keys"][0]["id"] == "5c94bbff86f7747ee735c08f"
    assert factory["access_keys"][0]["name"] == "实验室进入钥匙卡"
    assert len(factory["switches"][0]["outline"]) == 3
    assert len(factory["locks"][0]["outline"]) == 3


def test_build_loot_loose_categories_includes_seasonal_docs_and_ancestors() -> None:
    from app.services.tarkov import maps as maps_svc

    rows = [
        {
            "id": "loose:0",
            "items": [
                {"id": "doc1", "handbook_ids": ["6a35427afc3f27b15905a876"]},
                {"id": "key1", "handbook_ids": ["6ae9afa6101e42b73806ad5b", "5c518ec986f7743b68682ce2"]},
                {"id": "new1", "handbook_ids": ["777777777777777777777777"]},
            ],
        }
    ]
    handbook_cats = {
        "6a35427afc3f27b15905a876": {
            "id": "6a35427afc3f27b15905a876",
            "normalizedName": "battle-pass-documents",
            "parent": None,
            "imageLink": "https://assets.tarkov.dev/handbook-category-6a35427afc3f27b15905a876-icon.webp",
        },
        "6ae9afa6101e42b73806ad5b": {
            "id": "6ae9afa6101e42b73806ad5b",
            "normalizedName": "customs",
            "parent": "5c518ec986f7743b68682ce2",
            "imageLink": "https://assets.tarkov.dev/handbook-category-6ae9afa6101e42b73806ad5b-icon.webp",
        },
        "5c518ec986f7743b68682ce2": {
            "id": "5c518ec986f7743b68682ce2",
            "normalizedName": "mechanical-keys",
            "parent": "5b47574386f77428ca22b342",
            "imageLink": "https://assets.tarkov.dev/handbook-category-5c518ec986f7743b68682ce2-icon.webp",
        },
        "5b47574386f77428ca22b342": {
            "id": "5b47574386f77428ca22b342",
            "normalizedName": "keys",
            "parent": None,
        },
        "777777777777777777777777": {
            "id": "777777777777777777777777",
            "normalizedName": "future-relics",
            "parent": None,
            "imageLink": "javascript:alert(1)",
        },
    }
    locale = {
        "6a35427afc3f27b15905a876": "[!] Battle Pass 文件",
        "6ae9afa6101e42b73806ad5b": "[!] 海关",
        "5c518ec986f7743b68682ce2": "机械钥匙",
        "5b47574386f77428ca22b342": "钥匙",
        "777777777777777777777777": "神秘遗物 [!]",
    }

    cats = maps_svc.build_loot_loose_categories(rows, handbook_cats, locale)
    by_id = {c["id"]: c for c in cats}

    # 赛季文件使用产品精选别名「赛季文件」，保留合法 icon_link
    assert by_id["6a35427afc3f27b15905a876"] == {
        "id": "6a35427afc3f27b15905a876",
        "name": "赛季文件",
        "parent_id": "",
        "normalized_name": "battle-pass-documents",
        "icon_link": "https://assets.tarkov.dev/handbook-category-6a35427afc3f27b15905a876-icon.webp",
    }
    # 清理 [!] 标记，且即使物品 handbook_ids 缺根分类，也能沿 parent 链补齐祖先
    assert by_id["6ae9afa6101e42b73806ad5b"]["name"] == "海关"
    assert by_id["5c518ec986f7743b68682ce2"]["parent_id"] == "5b47574386f77428ca22b342"
    assert by_id["5b47574386f77428ca22b342"]["name"] == "钥匙"
    assert by_id["5b47574386f77428ca22b342"]["parent_id"] == ""
    # 未来新增根分类自动清理 [!] 并过滤不安全 URL
    assert by_id["777777777777777777777777"]["name"] == "神秘遗物"
    assert by_id["777777777777777777777777"]["icon_link"] == ""


def test_maps_items_cache_token_tracks_items_raw_and_locale(monkeypatch) -> None:
    from datetime import datetime

    from app.services.tarkov import items as items_svc, maps as maps_svc, upstream as upstream_svc

    row = type("Row", (), {"synced_at": datetime(2026, 12, 30, 12, 0, 0)})()
    monkeypatch.setattr(maps_svc, "get_maps_raw", lambda _db: row)
    monkeypatch.setattr(items_svc, "items_raw_header", lambda _db: ("json", "2026-12-31T01:20:00", None))
    monkeypatch.setattr(
        upstream_svc,
        "locale_synced",
        lambda _db, res: "2026-12-31T01:21:00" if res == "items" else "2026-12-30T12:01:00",
    )
    token = maps_svc.maps_items_cache_token(object())
    assert "2026-12-30T12:00:00" in token
    assert "2026-12-31T01:20:00" in token
    assert "2026-12-31T01:21:00" in token


def test_classify_map_spawn_and_boss_coords_align_tarkov_dev_pvp_and_pve() -> None:
    # PvP: Boss 刷点不重复落入 Scav；无 Boss 匹配的 boss+bot+scav 才降级 Scav；Boss 坐标取自 map.spawns(boss)
    pvp_payload = {
        "maps": {
            "factory": {
                "id": "factory",
                "name": "Factory",
                "normalizedName": "factory",
                "bosses": [
                    {
                        "mob": "bossTagilla",
                        "spawnChance": 0.35,
                        "spawnLocations": [
                            {
                                "spawnKey": "BotZone",
                                "name": "BotZone",
                                "chance": 1.0,
                                "positions": [
                                    {"x": 10, "y": 0, "z": 20},
                                    {"x": 31.8, "y": 0, "z": 21.2},
                                    {"x": 15.2, "y": 0, "z": 41.2},
                                ],
                            }
                        ],
                    }
                ],
                "spawns": [
                    # 真正 Boss 点（同时含 boss + bot + scav），不应重复进入 scav
                    {
                        "zoneName": "BotZone",
                        "categories": ["boss", "bot"],
                        "sides": ["scav"],
                        "position": {"x": 10, "y": 0, "z": 20},
                    },
                    # 无对应 Boss 的 boss+bot+scav 降级为 scav
                    {
                        "zoneName": "OtherZone",
                        "categories": ["boss", "bot"],
                        "sides": ["scav"],
                        "position": {"x": 20, "y": 0, "z": 25},
                    },
                    # 普通 all+scav（不含 boss），归入 scav，不应算 Tagilla
                    {
                        "zoneName": "BotZone",
                        "categories": ["all"],
                        "sides": ["scav"],
                        "position": {"x": 31.8, "y": 0, "z": 21.2},
                    },
                    # PvP 下 player+botpmc+scav 仍归 scav
                    {
                        "zoneName": "BotZone",
                        "categories": ["player", "botpmc"],
                        "sides": ["scav"],
                        "position": {"x": 18.1, "y": 0, "z": -19.5},
                    },
                    # player+scav+sniper 归 sniper
                    {
                        "zoneName": "Roof",
                        "categories": ["player", "sniper"],
                        "sides": ["scav"],
                        "position": {"x": 5, "y": 10, "z": 5},
                    },
                ],
            }
        },
        "mobs": {
            "bossTagilla": {"id": "bossTagilla", "name": "Tagilla", "normalizedName": "tagilla"},
        },
        "locale": {},
    }
    pvp_factory = parse_map_rows(pvp_payload)[0]
    pvp_scavs = [s for s in pvp_factory["spawns"] if s["kind"] == "scav"]
    pvp_snipers = [s for s in pvp_factory["spawns"] if s["kind"] == "sniper"]
    assert len(pvp_scavs) == 3
    assert all(not (s["x"] == 10 and s["z"] == 20) for s in pvp_scavs)
    assert len(pvp_snipers) == 1
    tagilla = pvp_factory["bosses"][0]
    assert len(tagilla["locations"][0]["positions"]) == 1
    assert tagilla["locations"][0]["positions"][0]["x"] == 10

    # PvE: 存在 pmcBEAR 时，含 botpmc 且不含 bot 的点位跳过，不误入 scav；且 pmcBEAR 不拦截普通 boss+bot 降级
    pve_payload = {
        "maps": {
            "customs": {
                "id": "customs",
                "name": "Customs",
                "normalizedName": "customs",
                "bosses": [
                    {
                        "mob": "pmcBEAR",
                        "spawnChance": 1.0,
                        "spawnLocations": [{"spawnKey": "ZoneDorm", "name": "ZoneDorm", "chance": 1.0}],
                    }
                ],
                "spawns": [
                    {
                        "zoneName": "ZoneDorm",
                        "categories": ["player", "botpmc"],
                        "sides": ["scav"],
                        "position": {"x": 1, "y": 0, "z": 2},
                    },
                    {
                        "zoneName": "ZoneDorm",
                        "categories": ["bot", "botpmc"],
                        "sides": ["scav"],
                        "position": {"x": 3, "y": 0, "z": 4},
                    },
                    {
                        "zoneName": "ZoneDorm",
                        "categories": ["boss", "bot"],
                        "sides": ["scav"],
                        "position": {"x": 5, "y": 0, "z": 6},
                    },
                ],
            }
        },
        "mobs": {
            "pmcBEAR": {"id": "pmcBEAR", "name": "BEAR", "normalizedName": "bear"},
        },
        "locale": {},
    }
    pve_customs = parse_map_rows(pve_payload)[0]
    pve_scavs = [s for s in pve_customs["spawns"] if s["kind"] == "scav"]
    # player+botpmc 被跳过；bot+botpmc 与 boss+bot（仅 AI PMC 不算非 AI Boss）归入 scav
    assert {(s["x"], s["z"]) for s in pve_scavs} == {(3.0, 4.0), (5.0, 6.0)}
    # AI PMC 仍保留在 bosses 中（供默认关闭的侧栏按需勾选）且有坐标
    bear = pve_customs["bosses"][0]
    assert bear["id"] == "pmcBEAR"
    assert len(bear["locations"][0]["positions"]) == 1


def test_switch_links_preserve_poi_ids_and_enrich_lock_keys_filters_unknown() -> None:
    payload = _payload()
    payload["maps"]["factory"]["switches"] = [
        {
            "id": "sw-main",
            "name": "Main Power",
            "position": {"x": 1, "y": 0, "z": 2},
            "activates": [
                {"operation": "Unlock", "switch": "sw-sub"},
                {"operation": "Activate", "extract": "e1"},
            ],
        },
        {
            "id": "sw-sub",
            "name": "Sub Switch",
            "activatedBy": "sw-main",
            "position": {"x": 3, "y": 0, "z": 4},
            "activates": [{"operation": "Activate", "extract": "e1"}],
        },
    ]
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    by_sw = {s["id"]: s for s in factory["switches"]}
    assert by_sw["sw-sub"]["activated_by_id"] == "sw-main"
    assert by_sw["sw-sub"]["activated_by"] == "Main Power"
    assert by_sw["sw-main"]["activates"] == [
        {"operation": "Unlock", "name": "Sub Switch", "kind": "switch", "target_id": "sw-sub"},
        {"operation": "Activate", "name": "3 号门", "kind": "extract", "target_id": "e1"},
    ]

    locks = [
        {"id": "l1", "key_id": "k-valid", "key_name": ""},
        {"id": "l2", "key_id": "k-invalid", "key_name": ""},
    ]
    enrich_lock_keys(
        locks,
        {"k-valid": {"id": "k-valid", "name": "有效钥匙", "short_name": "有效", "icon_link": ""}},
        filter_unknown=True,
    )
    assert [lk["id"] for lk in locks] == ["l1"]
    assert locks[0]["key_name"] == "有效钥匙"


def test_boss_locations_fallback_to_explicit_positions_when_spawns_lack_boss_entries() -> None:
    payload = _payload()
    payload["maps"]["factory"]["spawns"] = [
        {"zoneName": "BotZone", "categories": ["player"], "sides": ["pmc"], "position": {"x": 1, "y": 0, "z": 2}},
    ]
    payload["maps"]["factory"]["bosses"] = [
        {
            "mob": "bossTagilla",
            "spawnChance": 0.4,
            "spawnLocations": [
                {"spawnKey": "BotZone", "name": "BotZone", "chance": 1.0, "positions": [{"x": 12, "y": 1, "z": 34}]}
            ],
        }
    ]
    factory = {str(r["slug"]): r for r in parse_map_rows(payload)}["factory"]
    assert factory["bosses"][0]["locations"][0]["positions"] == [{"x": 12.0, "y": 1.0, "z": 34.0}]


def test_get_map_detail_peeks_catalog_items_once(monkeypatch) -> None:
    from app.services.tarkov import catalog as catalog_svc
    from app.services.tarkov import maps as maps_svc

    payload = _payload()
    payload["maps"]["factory"]["accessKeys"] = ["k-valid"]
    payload["maps"]["factory"]["locks"] = [
        {
            "id": "l1",
            "key": {"id": "k-valid", "name": "Key 1"},
            "lockType": "door",
            "position": {"x": 1, "y": 0, "z": 2},
        }
    ]
    bundle = maps_svc.MapsBundle(
        source="json",
        synced_at="2026-12-31T00:00:00",
        note=None,
        payload=payload,
        hub_rows=maps_svc.parse_map_rows(payload, loot_loose=False, loot_containers=False),
    )
    calls = 0

    def fake_peek(_db):
        nonlocal calls
        calls += 1
        return [{"id": "k-valid", "name": "有效钥匙", "short_name": "有效", "icon_link": ""}]

    monkeypatch.setattr(maps_svc, "maps_bundle", lambda _db: bundle)
    monkeypatch.setattr(catalog_svc, "peek_catalog_items", fake_peek)
    detail = maps_svc.get_map_detail(object(), "factory")
    assert calls == 1
    assert detail["locks"][0]["key_name"] == "有效钥匙"
    assert detail["access_keys"][0]["name"] == "有效钥匙"
