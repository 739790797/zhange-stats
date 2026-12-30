"""Unit tests for tarkov gun parsers."""

from __future__ import annotations

from app.services.tarkov import guns as svc
from app.services.tarkov.ammo import SOURCE_JSON_API


def test_parse_json_api_guns():
    payload = {
        "data": {
            "items": {
                "g1": {
                    "id": "g1",
                    "name": "g1 Name",
                    "shortName": "g1 ShortName",
                    "types": ["gun"],
                    "categories": ["5447b5e04bdc2d62278b4567"],
                    "iconLink": "https://example/g1.webp",
                    "properties": {
                        "propertiesType": "ItemPropertiesWeapon",
                        "caliber": "Caliber9x19PARA",
                        "fireRate": 900,
                        "ergonomics": 40,
                        "recoilVertical": 50,
                        "recoilHorizontal": 200,
                        "effectiveDistance": 200,
                        "fireModes": ["fullauto"],
                        "defaultAmmo": "a1",
                        "allowedAmmo": ["a1", "a2"],
                    },
                },
                "notgun": {
                    "id": "notgun",
                    "types": ["ammo"],
                    "properties": {"propertiesType": "ItemPropertiesAmmo"},
                },
            },
            "itemCategories": {
                "5447b5e04bdc2d62278b4567": {"normalizedName": "smg"},
            },
        }
    }
    locale = {"g1 Name": "MP5", "g1 ShortName": "MP5"}
    rows = svc.parse_json_api_guns(payload, locale=locale)
    assert len(rows) == 1
    assert rows[0]["short_name"] == "MP5"
    assert rows[0]["caliber"] == "9x19mm"
    assert rows[0]["weapon_class"] == "smg"


def test_parse_json_api_guns_uses_default_preset():
    payload = {
        "data": {
            "items": {
                "g1": {
                    "id": "g1",
                    "name": "g1 Name",
                    "shortName": "g1 ShortName",
                    "types": ["gun"],
                    "categories": ["5447b5e04bdc2d62278b4567"],
                    "iconLink": "https://example/g1.webp",
                    "properties": {
                        "propertiesType": "ItemPropertiesWeapon",
                        "caliber": "Caliber9x19PARA",
                        "fireRate": 900,
                        "ergonomics": 40,
                        "recoilVertical": 50,
                        "recoilHorizontal": 200,
                        "effectiveDistance": 200,
                        "fireModes": ["fullauto"],
                        "defaultAmmo": "a1",
                        "allowedAmmo": ["a1", "a2"],
                        "defaultPreset": "g1-default",
                    },
                },
                "g1-default": {
                    "id": "g1-default",
                    "name": "g1-default Name",
                    "shortName": "g1-default ShortName",
                    "types": ["preset"],
                    "baseImageLink": "https://example/g1-default.webp",
                    "properties": {
                        "propertiesType": "ItemPropertiesPreset",
                        "baseItem": "g1",
                        "ergonomics": 55.5,
                        "recoilVertical": 42,
                        "recoilHorizontal": 180,
                    },
                },
                "g1-zenit": {
                    "id": "g1-zenit",
                    "types": ["preset"],
                    "properties": {
                        "propertiesType": "ItemPropertiesPreset",
                        "baseItem": "g1",
                        "ergonomics": 80,
                    },
                },
            },
            "itemCategories": {
                "5447b5e04bdc2d62278b4567": {"normalizedName": "smg"},
            },
        }
    }
    locale = {
        "g1 Name": "MP5",
        "g1 ShortName": "MP5",
        "g1-default Name": "MP5 默认",
        "g1-default ShortName": "MP5 Default",
    }
    rows = svc.parse_json_api_guns(payload, locale=locale)
    assert len(rows) == 1
    assert rows[0]["item_id"] == "g1-default"
    assert rows[0]["name"] == "MP5 默认"
    assert rows[0]["short_name"] == "MP5 Default"
    assert rows[0]["icon_link"] == "https://example/g1-default.webp"
    assert rows[0]["caliber"] == "9x19mm"
    assert rows[0]["fire_rate"] == 900
    assert rows[0]["ergonomics"] == 55.5
    assert rows[0]["recoil_vertical"] == 42
    assert rows[0]["weapon_class"] == "smg"


def test_parse_json_api_guns_missing_preset_falls_back_to_receiver():
    payload = {
        "data": {
            "items": {
                "g1": {
                    "id": "g1",
                    "name": "g1 Name",
                    "types": ["gun"],
                    "categories": ["5447b5e04bdc2d62278b4567"],
                    "properties": {
                        "propertiesType": "ItemPropertiesWeapon",
                        "caliber": "Caliber9x19PARA",
                        "fireRate": 900,
                        "ergonomics": 40,
                        "recoilVertical": 50,
                        "recoilHorizontal": 200,
                        "effectiveDistance": 200,
                        "fireModes": ["fullauto"],
                        "defaultPreset": "missing",
                    },
                }
            },
            "itemCategories": {
                "5447b5e04bdc2d62278b4567": {"normalizedName": "smg"},
            },
        }
    }
    rows = svc.parse_json_api_guns(payload, locale={"g1 Name": "MP5"})
    assert len(rows) == 1
    assert rows[0]["item_id"] == "g1"
    assert rows[0]["name"] == "MP5"


def test_parse_gun_raw_json_envelope():
    envelope = {
        "items": {
            "data": {
                "items": {
                    "g1": {
                        "id": "g1",
                        "name": "g1 Name",
                        "shortName": "G",
                        "types": ["gun"],
                        "categories": ["5447b5cf4bdc2d65278b4567"],
                        "properties": {
                            "propertiesType": "ItemPropertiesWeapon",
                            "caliber": "Caliber9x18PM",
                            "fireRate": 30,
                            "ergonomics": 70,
                            "recoilVertical": 400,
                            "recoilHorizontal": 300,
                            "effectiveDistance": 50,
                            "fireModes": ["single"],
                            "defaultAmmo": "x",
                            "allowedAmmo": ["x"],
                        },
                    }
                }
            }
        },
        "locale": {"g1 Name": "PM"},
    }
    rows = svc.parse_gun_raw(SOURCE_JSON_API, envelope)
    assert len(rows) == 1
    assert rows[0]["name"] == "PM"
    assert rows[0]["weapon_class"] == "handgun"


def test_parse_json_api_guns_tracks_unknown_fields_and_keeps_default_ammo_distinct():
    from app.api.guides.schemas import TarkovGunItemOut

    payload = {
        "data": {
            "items": {
                "g1": {
                    "id": "g1",
                    "name": "Test Gun",
                    "types": ["gun"],
                    "categories": ["5447b5cf4bdc2d65278b4567"],
                    "properties": {
                        "propertiesType": "ItemPropertiesWeapon",
                        "caliber": "Caliber9x19PARA",
                        "fireRate": None,
                        "ergonomics": "",
                        "recoilVertical": 0,
                        "recoilHorizontal": float("nan"),
                        # effectiveDistance omitted
                        "defaultAmmo": "ammo-default",
                        "allowedAmmo": ["ammo-other"],
                        "defaultPreset": "g1-preset",
                    },
                },
                "g1-preset": {
                    "id": "g1-preset",
                    "types": ["preset"],
                    "properties": {
                        "propertiesType": "ItemPropertiesPreset",
                        "baseItem": "g1",
                        "ergonomics": 55,
                    },
                },
            }
        }
    }
    rows = svc.parse_json_api_guns(payload)
    assert len(rows) == 1
    row = rows[0]
    assert row["ergonomics"] == 55
    assert row["recoil_vertical"] == 0
    assert row["default_ammo_id"] == "ammo-default"
    assert row["allowed_ammo_ids"] == ["ammo-other"]
    assert set(row["unknown_fields"]) == {
        "fire_rate",
        "recoil_horizontal",
        "effective_distance",
    }
    validated = TarkovGunItemOut.model_validate({**row, "id": row["item_id"]})
    assert set(validated.unknown_fields) == {"fire_rate", "recoil_horizontal", "effective_distance"}
