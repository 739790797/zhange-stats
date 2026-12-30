"""Unit tests for tarkov ammo parsers."""

from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.database import Base
from app.models.tarkov import TarkovAmmo
from app.services.tarkov import ammo as svc
from app.services.tarkov import catalog as catalog_svc
from app.services.tarkov.game_mode import game_mode_scope, raw_row_id


def _session() -> Session:
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False)()


def test_normalize_caliber():
    assert svc.normalize_caliber("Caliber545x39") == "5.45x39mm"
    assert svc.normalize_caliber("5.45x39mm") == "5.45x39mm"
    assert svc.normalize_caliber("Caliber9x19PARA") == "9x19mm"
    assert svc.normalize_caliber("Caliber1143x23ACP") == ".45 ACP"
    assert svc.normalize_caliber("Caliber46x30") == "4.6x30mm"
    assert svc.normalize_caliber("Caliber127x108") == "12.7x108mm"
    assert svc.normalize_caliber("Caliber26x75") == "26x75mm"
    assert svc.normalize_caliber("Caliber58x42") == "5.8x42mm"
    assert svc.normalize_caliber("Caliber68x51") == "6.8x51mm"
    assert svc.normalize_caliber("Caliber725") == "72.5mm"
    assert svc.normalize_caliber("Caliber127x99") == ".50 BMG"
    assert svc.normalize_caliber("Caliber784x49") == ".308 Marlin Express"
    assert svc.normalize_caliber("Caliber999x99") == "999x99"
    assert svc.normalize_caliber("") == ""


def test_parse_json_api_ammo():
    payload = {
        "data": {
            "items": {
                "54527a984bdc2d4e668b4567": {
                    "id": "54527a984bdc2d4e668b4567",
                    "name": "54527a984bdc2d4e668b4567 Name",
                    "shortName": "54527a984bdc2d4e668b4567 ShortName",
                    "types": ["ammo"],
                    "properties": {
                        "propertiesType": "ItemPropertiesAmmo",
                        "caliber": "Caliber556x45NATO",
                        "ammoType": "bullet",
                        "damage": 54,
                        "penetrationPower": 31,
                        "armorDamage": 37,
                        "initialSpeed": 922,
                        "accuracyModifier": 0,
                        "recoilModifier": 0,
                        "lightBleedModifier": 0,
                        "heavyBleedModifier": 0,
                        "tracer": False,
                        "tracerColor": "red",
                        "fragmentationChance": 0.4,
                        "ricochetChance": 0.2,
                    },
                }
            }
        }
    }
    locale = {
        "54527a984bdc2d4e668b4567 Name": "5.56x45mm M855",
        "54527a984bdc2d4e668b4567 ShortName": "M855",
    }
    rows = svc.parse_json_api_ammo(payload, locale=locale)
    assert len(rows) == 1
    assert rows[0]["name"] == "5.56x45mm M855"
    assert rows[0]["short_name"] == "M855"
    assert rows[0]["caliber"] == "5.56x45mm"
    assert rows[0]["initial_speed"] == 922
    assert rows[0]["tracer"] is False
    assert rows[0]["tracer_color"] == "red"
    assert rows[0]["fragmentation_chance"] == pytest.approx(0.4)
    assert rows[0]["ricochet_chance"] == pytest.approx(0.2)


def test_ammo_catalog_rows_current_mode_with_pack_icons(monkeypatch):
    db = _session()
    for mode, item_id, caliber, pen in (
        ("pvp", "bs", "5.45x39mm", 51),
        ("pvp", "ps", "5.45x39mm", 21),
        ("pvp", "m855", "5.56x45mm", 31),
        ("pve", "pve-only", "5.45x39mm", 40),
    ):
        db.add(
            TarkovAmmo(
                mode_id=raw_row_id(mode),
                item_id=item_id,
                name=item_id.upper(),
                short_name=item_id,
                caliber=caliber,
                penetration=pen,
                tracer=item_id == "bs",
                tracer_color="",
                icon_link=f"https://img/{item_id}.webp",
            )
        )
    db.commit()
    monkeypatch.setattr(
        catalog_svc,
        "list_ammo_pack_index",
        lambda _db: {"bs": {"pack_icon_link": "https://img/bs-pack.webp", "pack_item_id": "bs-pack"}},
    )

    with game_mode_scope("pvp"):
        rows = svc.ammo_catalog_rows(db)

    assert [r["id"] for r in rows] == ["ps", "bs", "m855"]
    bs = rows[1]
    assert bs["tracer"] is True
    assert bs["pack_icon_link"] == "https://img/bs-pack.webp"
    assert bs["icon_link"] == "https://img/bs.webp"
    assert rows[0]["pack_icon_link"] == ""
    assert rows[0]["tracer"] is False
    assert rows[0]["tracer_color"] == ""
    assert rows[0]["unknown_fields"] == []


def test_source_url_for_mode_is_controlled():
    assert svc.source_url_for_mode(svc.SOURCE_JSON_API, game_mode="pvp") == "https://json.tarkov.dev/regular/items"
    assert svc.source_url_for_mode(svc.SOURCE_JSON_API, game_mode="pve") == "https://json.tarkov.dev/pve/items"
    assert svc.source_url_for_mode("evil.example", game_mode="pve") is None
    assert svc.source_url_for_mode(svc.SOURCE_JSON_API, game_mode="unknown") is None
    assert svc.source_url_for_mode(svc.SOURCE_JSON_API, game_mode="pvp", resource="../secret") is None


def test_parse_json_api_ammo_tracks_unknown_fields_and_preserves_zero_and_negatives():
    from app.api.guides.schemas import TarkovAmmoItemOut

    payload = {
        "data": {
            "items": {
                "a1": {
                    "id": "a1",
                    "name": "Test Ammo",
                    "types": ["ammo"],
                    "properties": {
                        "propertiesType": "ItemPropertiesAmmo",
                        "caliber": "Caliber556x45NATO",
                        "damage": None,
                        "penetrationPower": "",
                        # armorDamage omitted
                        "initialSpeed": "bad",
                        "accuracyModifier": -0.15,
                        "recoilModifier": 0,
                        "lightBleedModifier": float("nan"),
                        "heavyBleedModifier": float("inf"),
                        "fragmentationChance": True,
                        "ricochetChance": 0.0,
                    },
                }
            }
        }
    }
    rows = svc.parse_json_api_ammo(payload)
    assert len(rows) == 1
    row = rows[0]
    assert row["accuracy_modifier"] == pytest.approx(-0.15)
    assert row["recoil_modifier"] == 0.0
    assert row["ricochet_chance"] == 0.0
    assert set(row["unknown_fields"]) == {
        "damage",
        "projectile_count",
        "penetration",
        "armor_damage",
        "initial_speed",
        "light_bleed_modifier",
        "heavy_bleed_modifier",
        "fragmentation_chance",
    }
    validated = TarkovAmmoItemOut.model_validate({**row, "id": row["item_id"]})
    assert set(validated.unknown_fields) == set(row["unknown_fields"])


def test_parse_json_api_ammo_projectile_count_and_gap_detection() -> None:
    payload = {
        "data": {
            "items": {
                "buckshot": {
                    "id": "buckshot",
                    "name": "12/70 7mm buckshot",
                    "types": ["ammo"],
                    "properties": {
                        "propertiesType": "ItemPropertiesAmmo",
                        "caliber": "Caliber12g",
                        "damage": 39,
                        "projectileCount": 8,
                        "penetrationPower": 3,
                        "armorDamage": 26,
                    },
                },
                "bad_count": {
                    "id": "bad_count",
                    "name": "Bad count",
                    "types": ["ammo"],
                    "properties": {
                        "propertiesType": "ItemPropertiesAmmo",
                        "caliber": "Caliber9x19PARA",
                        "damage": 50,
                        "projectileCount": 0,
                        "penetrationPower": 10,
                        "armorDamage": 20,
                    },
                },
                "missing_count": {
                    "id": "missing_count",
                    "name": "Missing count",
                    "types": ["ammo"],
                    "properties": {
                        "propertiesType": "ItemPropertiesAmmo",
                        "caliber": "Caliber9x19PARA",
                        "damage": 50,
                        "penetrationPower": 10,
                        "armorDamage": 20,
                    },
                },
            }
        }
    }
    by_id = {row["item_id"]: row for row in svc.parse_json_api_ammo(payload)}
    assert by_id["buckshot"]["projectile_count"] == 8
    assert "projectile_count" not in by_id["buckshot"]["unknown_fields"]
    assert by_id["bad_count"]["projectile_count"] == 1
    assert "projectile_count" in by_id["bad_count"]["unknown_fields"]
    assert by_id["missing_count"]["projectile_count"] == 1
    assert "projectile_count" in by_id["missing_count"]["unknown_fields"]

    db = _session()
    with game_mode_scope("pvp"):
        db.add(
            TarkovAmmo(
                mode_id=raw_row_id("pvp"),
                item_id="a1",
                name="A1",
                short_name="A1",
                caliber="9x19mm",
                damage=50,
                projectile_count=1,
            )
        )
        db.commit()
        assert svc.ammo_projectile_count_unpopulated(db) is True
        db.add(
            TarkovAmmo(
                mode_id=raw_row_id("pvp"),
                item_id="buck",
                name="Buck",
                short_name="Buck",
                caliber="12/70",
                damage=39,
                projectile_count=8,
            )
        )
        db.commit()
        assert svc.ammo_projectile_count_unpopulated(db) is False
