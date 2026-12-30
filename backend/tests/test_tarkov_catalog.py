"""Unit tests for generic tarkov item catalog parse/filter."""

from __future__ import annotations

from app.services.tarkov import catalog as catalog
from app.services.tarkov.ammo import SOURCE_JSON_API
from app.services.tarkov.items import TarkovItemsError


HEADSET_CAT = "5b5f6f3c86f774094242ef87"
ARMOR_CAT = "5b5f701386f774093f2ecf0f"


def _json_envelope() -> dict:
    return {
        "items": {
            "data": {
                "items": {
                    "hs1": {
                        "id": "hs1",
                        "name": "hs1 Name",
                        "shortName": "GSHSS",
                        "types": ["headphones"],
                        "weight": 0.5,
                        "width": 2,
                        "height": 2,
                        "basePrice": 12000,
                        "avg24hPrice": 18000,
                        "lastLowPrice": 16500,
                        "baseImageLink": "https://example/hs.webp",
                        "handbookCategories": {HEADSET_CAT: {"id": HEADSET_CAT}},
                        "properties": {
                            "propertiesType": "ItemPropertiesHeadphones",
                            "distanceModifier": 1.2,
                            "slots": [{"huge": True}],
                        },
                    },
                    "ar1": {
                        "id": "ar1",
                        "name": "ar1 Name",
                        "shortName": "6B13",
                        "types": ["armor"],
                        "handbookCategories": [
                            {"id": ARMOR_CAT},
                        ],
                        "properties": {"propertiesType": "ItemPropertiesArmor"},
                    },
                    "grip1": {
                        "id": "grip1",
                        "name": "grip1 Name",
                        "shortName": "AK grip",
                        "types": ["pistolGrip"],
                        "handbookCategories": {},
                        "properties": {"propertiesType": "ItemPropertiesWeaponMod"},
                    },
                }
            }
        },
        "locale": {
            "hs1 Name": "GSSh-01",
            "ar1 Name": "6B13 装甲",
            "grip1 Name": "AK 握把",
        },
    }


def test_parse_and_filter_by_handbook_category():
    rows = catalog.parse_catalog_items(SOURCE_JSON_API, _json_envelope())
    assert {r["id"] for r in rows} == {"hs1", "ar1", "grip1"}
    headset = catalog.filter_catalog_items(rows, category_ids=[HEADSET_CAT])[0]
    assert headset["id"] == "hs1"
    assert headset["avg24h_price"] == 18000
    assert headset["last_low_price"] == 16500
    assert headset["properties"]["distanceModifier"] == 1.2
    assert "slots" not in headset["properties"]
    assert catalog.filter_catalog_items(rows, category_ids=[ARMOR_CAT])[0]["name"] == "6B13 装甲"


def test_parse_catalog_skips_non_gun_presets_keeps_gun_presets():
    env = _json_envelope()
    env["items"]["data"]["items"]["gun1"] = {
        "id": "gun1",
        "types": ["gun"],
        "handbookCategories": {},
        "properties": {"defaultPreset": "gun1-default"},
    }
    env["items"]["data"]["items"]["gun1-default"] = {
        "id": "gun1-default",
        "types": ["preset"],
        "handbookCategories": {},
        "properties": {"baseItem": "gun1", "default": True},
    }
    env["items"]["data"]["items"]["rig-default"] = {
        "id": "rig-default",
        "types": ["preset"],
        "handbookCategories": {ARMOR_CAT: {"id": ARMOR_CAT}},
        "properties": {"baseItem": "ar1", "default": True},
    }
    env["locale"]["gun1 Name"] = "MCX"
    env["locale"]["gun1-default Name"] = "MCX 默认"
    env["locale"]["rig-default Name"] = "6B13 默认"
    rows = catalog.parse_catalog_items(SOURCE_JSON_API, env)
    assert {r["id"] for r in rows} == {"hs1", "ar1", "grip1", "gun1", "gun1-default"}
    assert catalog.filter_catalog_items(rows, category_ids=[ARMOR_CAT])[0]["id"] == "ar1"


def test_filter_by_type():
    rows = catalog.parse_catalog_items(SOURCE_JSON_API, _json_envelope())
    grips = catalog.filter_catalog_items(rows, types=["pistolGrip"])
    assert [r["id"] for r in grips] == ["grip1"]


def test_filter_type_aliases_silencer_and_headset():
    rows = [
        {"id": "sup1", "types": ["suppressor"], "handbook_ids": []},
        {"id": "hp1", "types": ["headphones"], "handbook_ids": []},
    ]
    assert [r["id"] for r in catalog.filter_catalog_items(rows, types=["silencer"])] == ["sup1"]
    assert [r["id"] for r in catalog.filter_catalog_items(rows, types=["headset"])] == ["hp1"]


def test_extract_detail_uses_locale():
    detail = catalog.extract_item_detail(SOURCE_JSON_API, _json_envelope(), "hs1")
    assert detail is not None
    assert detail["name"] == "GSSh-01"
    assert detail["item"]["shortName"] == "GSHSS"
    assert detail["properties"]["propertiesType"] == "ItemPropertiesHeadphones"


def test_extract_detail_hydrates_item_and_category_refs():
    payload = {
        "items": {
            "data": {
                "items": {
                    "gun1": {
                        "id": "gun1",
                        "name": "gun1 Name",
                        "shortName": "G",
                        "types": ["gun"],
                        "categories": [
                            "5447b5f14bdc2d61278b4567",
                            "54009119af1c881c07000029",
                        ],
                        "handbookCategories": ["5b5f78fc86f77409407a7f90"],
                        "containsItems": [{"item": "ammo1", "count": 30}],
                        "conflictingItems": ["plate1"],
                        "properties": {
                            "propertiesType": "ItemPropertiesWeapon",
                            "defaultAmmo": "ammo1",
                            "allowedAmmo": ["ammo1"],
                            "defaultPreset": "preset1",
                            "presets": ["preset1"],
                            "content": ["tape1", "missing-key"],
                            "armorSlots": [
                                {"name": "Front", "allowedPlates": ["plate1"]},
                            ],
                        },
                    },
                    "ammo1": {
                        "id": "ammo1",
                        "types": ["ammo"],
                        "baseImageLink": "https://example/ammo.webp",
                    },
                    "preset1": {
                        "id": "preset1",
                        "types": ["preset"],
                        "containsItems": [{"item": "plate1", "count": 1}],
                        "properties": {"default": True, "baseItem": "gun1"},
                    },
                    "plate1": {
                        "id": "plate1",
                        "types": ["armorPlate"],
                        "weight": 1.25,
                        "lastLowPrice": 42000,
                        "properties": {
                            "class": 4,
                            "durability": 40,
                            "maxDurability": 40,
                            "armorType": "Light",
                            "material": {"id": "aramid", "name": "Aramid"},
                            "ergoPenalty": -0.01,
                            "speedPenalty": -0.02,
                            "turnPenalty": -0.03,
                        },
                    },
                },
                "itemCategories": {
                    "5447b5f14bdc2d61278b4567": {
                        "normalizedName": "assault-rifle",
                    }
                },
                "handbookCategories": {
                    "5b5f78fc86f77409407a7f90": {
                        "normalizedName": "assault-rifles",
                    }
                },
            }
        },
        "locale": {
            "gun1 Name": "MCX",
            "ammo1 Name": ".300 BPZ FMJ",
            "ammo1 ShortName": "BPZ",
            "preset1 Name": "MCX 默认",
            "plate1 Name": "SAPI",
            "5447b5f14bdc2d61278b4567 Name": "突击步枪",
            "5b5f78fc86f77409407a7f90": "突击步枪",
            "tape1": "<b>A.P.:</b> 开始会议<br>第二句",
        },
    }
    detail = catalog.extract_item_detail(SOURCE_JSON_API, payload, "gun1")
    assert detail is not None
    props = detail["properties"]
    assert props["defaultAmmo"]["name"] == ".300 BPZ FMJ"
    assert props["defaultAmmo"]["types"] == ["ammo"]
    assert props["allowedAmmo"][0]["name"] == ".300 BPZ FMJ"
    assert props["defaultPreset"]["name"] == "MCX 默认"
    assert props["defaultPreset"]["default"] is True
    assert props["defaultPreset"]["containsItems"][0]["item"]["id"] == "plate1"
    assert props["presets"][0]["name"] == "MCX 默认"
    assert props["content"] == ["A.P.: 开始会议\n第二句"]
    plate = props["armorSlots"][0]["allowedPlates"][0]
    assert plate["name"] == "SAPI"
    assert plate["class"] == 4
    assert plate["durability"] == 40
    assert plate["weight"] == 1.25
    assert plate["lastLowPrice"] == 42000
    assert plate["armorType"] == "Light"
    assert plate["material"] == {"id": "aramid", "name": "Aramid"}
    assert plate["ergoPenalty"] == -0.01
    assert plate["speedPenalty"] == -0.02
    assert plate["turnPenalty"] == -0.03
    assert detail["item"]["containsItems"][0]["item"]["name"] == ".300 BPZ FMJ"
    assert detail["item"]["containsItems"][0]["count"] == 30
    assert detail["item"]["conflictingItems"][0]["name"] == "SAPI"
    assert detail["item"]["categories"] == [
        {
            "id": "5447b5f14bdc2d61278b4567",
            "name": "突击步枪",
            "normalizedName": "assault-rifle",
        }
    ]
    assert detail["item"]["handbookCategories"][0]["name"] == "突击步枪"


def test_parse_catalog_items_from_json_dump():
    env = _json_envelope()
    dump = {**env["items"], "locale": env["locale"]}
    rows = catalog.parse_catalog_items(SOURCE_JSON_API, dump)
    assert {r["id"] for r in rows} == {"hs1", "ar1", "grip1"}
    assert catalog.payload_has_full_items(SOURCE_JSON_API, dump) is True


def test_payload_has_full_items():
    assert catalog.payload_has_full_items(SOURCE_JSON_API, _json_envelope()) is True
    assert catalog.payload_has_full_items(SOURCE_JSON_API, {}) is False


def test_list_catalog_requires_filter():
    try:
        catalog.filter_catalog_items([], category_ids=[], types=[])
    except TarkovItemsError:
        raise AssertionError("pure filter with empty should return all empty")
    assert catalog.filter_catalog_items([], category_ids=[], types=[]) == []


def test_search_catalog_items_matches_name_short_id():
    rows = catalog.parse_catalog_items(SOURCE_JSON_API, _json_envelope())
    assert [r["id"] for r in catalog.search_catalog_items(rows, "6B13")] == ["ar1"]
    assert [r["id"] for r in catalog.search_catalog_items(rows, "gsh")] == ["hs1"]
    assert [r["id"] for r in catalog.search_catalog_items(rows, "grip1")] == ["grip1"]
    assert catalog.search_catalog_items(rows, "  ") == rows


def test_compact_properties_keeps_grids_drops_slots():
    compact = catalog._compact_properties(
        {
            "capacity": 20,
            "grids": [{"width": 4, "height": 5, "cells": [1, 2]}],
            "slots": [{"id": "x"}],
            "material": {"id": "m1", "name": "Aramid"},
        }
    )
    assert compact["capacity"] == 20
    assert compact["grids"] == [{"width": 4, "height": 5}]
    assert "slots" not in compact
    assert compact["material"] == {"id": "m1", "name": "Aramid"}
    assert "armored" not in compact


def test_compact_properties_marks_armored_rigs():
    plain = catalog._compact_properties({"capacity": 12, "armorSlots": []})
    assert "armored" not in plain

    sewn = catalog._compact_properties({"class": 4, "capacity": 10})
    assert sewn["armored"] is True
    assert "armorSlots" not in sewn

    plates = catalog._compact_properties(
        {
            "capacity": 8,
            "class": 0,
            "armorSlots": [{"name": "Front_plate", "allowedPlates": ["plate1"]}],
        }
    )
    assert plates["armored"] is True
    assert "armorSlots" not in plates

    soft_slot = catalog._compact_properties({"armorSlots": [{"name": "Soft_armor", "durability": 80}]})
    assert soft_slot["armored"] is True


def test_compact_properties_prefers_locale_armor_labels():
    compact = catalog._compact_properties(
        {
            "zones": ["Collider Type RibcageUp", "Chest"],
            "armorType": "Light",
            "material": "Aramid",
        },
        {
            "Collider Type RibcageUp": "胸腔上部",
            "Chest": "胸廓",
            "Light": "轻甲",
            "Aramid": "芳香族聚酰胺",
        },
    )
    assert compact["zones"] == ["胸腔上部", "胸廓"]
    assert compact["armorType"] == "轻甲"
    assert compact["material"] == "芳香族聚酰胺"


def test_locale_enum_label_ignores_echo_and_garbled():
    assert catalog._locale_enum_label({"RibcageUp": "RibcageUp"}, "RibcageUp") == "RibcageUp"
    assert catalog._locale_enum_label({"RibcageUp": "????"}, "RibcageUp") == "RibcageUp"
    assert catalog._locale_enum_label({"RibcageUp": "上肋骨"}, "Collider Type RibcageUp") == "上肋骨"


def test_extract_detail_uses_locale_for_armor_slots():
    payload = {
        "items": {
            "data": {
                "items": {
                    "rig1": {
                        "id": "rig1",
                        "types": ["rig"],
                        "properties": {
                            "zones": ["Collider Type RibcageUp"],
                            "armorSlots": [
                                {
                                    "name": "Front_plate",
                                    "zones": ["Collider Type RibcageUp"],
                                    "allowedPlates": [],
                                }
                            ],
                        },
                    }
                }
            }
        },
        "locale": {
            "rig1 Name": "测试挂",
            "Front_plate": "前部插板",
            "Collider Type RibcageUp": "胸腔上部",
        },
    }
    detail = catalog.extract_item_detail(SOURCE_JSON_API, payload, "rig1")
    assert detail is not None
    props = detail["properties"]
    assert props["zones"] == ["胸腔上部"]
    assert props["armorSlots"][0]["name"] == "前部插板"
    assert props["armorSlots"][0]["zones"] == ["胸腔上部"]


def test_paginate_catalog_items_clamps_page():
    rows = [{"id": str(i)} for i in range(5)]
    paged = catalog.paginate_catalog_items(rows, page=9, page_size=2)
    assert paged["item_count"] == 5
    assert paged["page"] == 3
    assert paged["page_size"] == 2
    assert [r["id"] for r in paged["items"]] == ["4"]

    empty = catalog.paginate_catalog_items([], page=3, page_size=50)
    assert empty["items"] == []
    assert empty["item_count"] == 0
    assert empty["page"] == 1
    assert empty["page_size"] == 50

    capped = catalog.paginate_catalog_items(rows, page=1, page_size=1000)
    assert capped["page_size"] == catalog.CATALOG_PAGE_SIZE_MAX
    assert len(capped["items"]) == 5


def test_parse_ammo_pack_index_picks_largest_box():
    pack_cat = catalog.AMMO_PACK_HANDBOOK_ID
    payload = {
        "items": {
            "data": {
                "items": {
                    "ammo1": {
                        "id": "ammo1",
                        "types": ["ammo"],
                        "properties": {"propertiesType": "ItemPropertiesAmmo"},
                    },
                    "pack30": {
                        "id": "pack30",
                        "types": ["ammoBox"],
                        "iconLink": "https://example/pack30-icon.webp",
                        "containsItems": [{"item": "ammo1", "count": 30}],
                    },
                    "pack50": {
                        "id": "pack50",
                        "types": ["ammoBox"],
                        "baseImageLink": "https://example/pack50-base-image.webp",
                        "handbookCategories": {pack_cat: {"id": pack_cat}},
                        "containsItems": [{"item": {"id": "ammo1"}, "count": 50}],
                    },
                    "other": {
                        "id": "other",
                        "types": ["container"],
                        "containsItems": [{"item": "ammo1", "count": 99}],
                    },
                }
            }
        }
    }
    index = catalog.parse_ammo_pack_index(SOURCE_JSON_API, payload)
    assert index["ammo1"]["pack_item_id"] == "pack50"
    assert index["ammo1"]["pack_icon_link"] == "https://example/pack50-base-image.webp"
    assert index["ammo1"]["pack_count"] == 50
    assert "other" not in {row["pack_item_id"] for row in index.values()}


def test_parse_ammo_pack_index_reads_properties_contains():
    payload = {
        "items": {
            "data": {
                "items": {
                    "pack1": {
                        "id": "pack1",
                        "properties": {
                            "propertiesType": "ItemPropertiesAmmoBox",
                            "containsItems": [{"item": "ammo2", "count": 20}],
                        },
                    }
                }
            }
        }
    }
    index = catalog.parse_ammo_pack_index(SOURCE_JSON_API, payload)
    assert index["ammo2"]["pack_item_id"] == "pack1"
    assert index["ammo2"]["pack_count"] == 20


def test_attach_item_key_locks_skips_non_keys(monkeypatch) -> None:
    detail = {
        "id": "hs1",
        "item": {"types": ["headphones"], "handbookCategories": []},
    }
    catalog.attach_item_key_locks(object(), detail)
    assert detail["locks"] == []


def test_attach_item_key_locks_for_key(monkeypatch) -> None:
    called = {}

    def fake_collect(db, key_id):
        called["db"] = db
        called["key_id"] = key_id
        return [{"slug": "factory", "name": "工厂", "locks": [{"x": 1, "z": 2}]}]

    monkeypatch.setattr("app.services.tarkov.maps.key_lock_maps", fake_collect)
    detail = {
        "id": "k1",
        "item": {
            "types": ["keys"],
            "handbookCategories": [{"id": "5c518ec986f7743b68682ce2"}],
        },
    }
    catalog.attach_item_key_locks(object(), detail)
    assert called["key_id"] == "k1"
    assert detail["locks"][0]["slug"] == "factory"


def test_bilingual_names_and_unified_catalog_search_preserves_order() -> None:
    from app.api.guides.schemas import TarkovCatalogItemOut

    env = {
        "items": {
            "data": {
                "items": {
                    "i_alpha": {
                        "id": "i_alpha",
                        "name": "i_alpha Name",
                        "shortName": "i_alpha ShortName",
                        "normalizedName": "health-care-privacy-kit",
                        "types": ["barter"],
                        "handbookCategories": {},
                        "properties": {},
                    },
                    "i_beta": {
                        "id": "i_beta",
                        "name": "i_beta Name",
                        "shortName": "i_beta ShortName",
                        "normalizedName": "beta-kit",
                        "types": ["barter"],
                        "handbookCategories": {},
                        "properties": {},
                    },
                    "i_exact": {
                        "id": "i_exact",
                        "name": "i_exact Name",
                        "shortName": "i_exact ShortName",
                        "normalizedName": "medical-kit",
                        "types": ["meds"],
                        "handbookCategories": {},
                        "properties": {},
                    },
                }
            }
        },
        "locale": {
            "i_alpha Name": "医疗隐私包",
            "i_alpha ShortName": "医疗包",
            "i_beta Name": "医疗隐私-1",
            "i_exact Name": "医疗隐私",
        },
    }
    rows = catalog.parse_catalog_items(SOURCE_JSON_API, env)
    by_id = {r["id"]: r for r in rows}
    assert by_id["i_alpha"]["name"] == "医疗隐私包"
    assert by_id["i_alpha"]["normalized_name"] == "health-care-privacy-kit"
    assert "name_en" not in by_id["i_alpha"]
    assert "short_name_en" not in by_id["i_alpha"]

    validated = TarkovCatalogItemOut.model_validate(by_id["i_alpha"])
    assert validated.name == "医疗隐私包"

    # Matches readable normalized_name even when display name is localized Chinese and raw name is placeholder
    assert [r["id"] for r in catalog.search_catalog_items(rows, "Health Care")] == ["i_alpha"]
    assert [r["id"] for r in catalog.search_catalog_items(rows, "health-care-privacy")] == ["i_alpha"]
    # Compact hyphen-insensitive matching works AND preserves catalog stable order (not relevance rank)
    expected_order = [r["id"] for r in rows if r["id"] in {"i_beta", "i_exact"}]
    assert [r["id"] for r in catalog.search_catalog_items(rows, "医疗隐私")] == [
        r["id"] for r in rows if r["id"] in {"i_alpha", "i_beta", "i_exact"}
    ]
    assert [r["id"] for r in catalog.search_catalog_items(rows, "医疗隐私1")] == ["i_beta"]
    assert len(expected_order) == 2


def test_detail_localizes_stim_effects_armor_slot_type_slots_and_fire_modes() -> None:
    env = {
        "items": {
            "data": {
                "items": {
                    "stim1": {
                        "id": "stim1",
                        "name": "stim1 Name",
                        "shortName": "stim1 ShortName",
                        "types": ["injectors"],
                        "properties": {
                            "stimEffects": [
                                {
                                    "type": "Skill",
                                    "skill": "Intellect",
                                    "value": 1,
                                    "duration": 60,
                                    "delay": 1,
                                    "percent": False,
                                    "chance": 1,
                                }
                            ]
                        },
                    },
                    "armor1": {
                        "id": "armor1",
                        "name": "armor1 Name",
                        "types": ["armor"],
                        "properties": {
                            "armorSlots": [
                                {"name": "Front_plate", "armorType": "Heavy", "zones": ["RibcageUp"]},
                            ]
                        },
                    },
                    "gun1": {
                        "id": "gun1",
                        "name": "gun1 Name",
                        "types": ["gun"],
                        "properties": {
                            "fireModes": ["single", "fullauto"],
                            "slots": [{"name": "MOD_BARREL"}],
                        },
                    },
                }
            }
        },
        "locale": {
            "stim1 Name": "智力针",
            "Skill": "技能",
            "Intellect": "智力",
            "Heavy": "重型",
            "Front_plate": "前胸插板",
            "RibcageUp": "上胸",
            "single": "单发",
            "fullauto": "全自动",
            "MOD_BARREL": "枪管",
        },
    }
    stim_detail = catalog.extract_item_detail(SOURCE_JSON_API, env, "stim1")
    assert stim_detail is not None
    eff = stim_detail["properties"]["stimEffects"][0]
    assert eff["type"] == "技能"
    assert eff["skill"] == "智力"

    armor_detail = catalog.extract_item_detail(SOURCE_JSON_API, env, "armor1")
    assert armor_detail is not None
    slot = armor_detail["properties"]["armorSlots"][0]
    assert slot["armorType"] == "重型"
    assert slot["name"] == "前胸插板"

    gun_detail = catalog.extract_item_detail(SOURCE_JSON_API, env, "gun1")
    assert gun_detail is not None
    assert gun_detail["properties"]["fireModes"] == ["单发", "全自动"]
    assert gun_detail["properties"]["slots"][0]["name"] == "枪管"
