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


def test_parse_graphql_ammo():
    payload = {
        "data": {
            "ammo": [
                {
                    "caliber": "5.45x39mm",
                    "damage": 40,
                    "penetrationPower": 51,
                    "armorDamage": 57,
                    "ammoType": "bullet",
                    "initialSpeed": 830,
                    "accuracyModifier": 0.05,
                    "recoilModifier": -0.1,
                    "lightBleedModifier": 0.2,
                    "heavyBleedModifier": 0.1,
                    "tracer": True,
                    "tracerColor": "green",
                    "fragmentationChance": 0.17,
                    "ricochetChance": 0.05,
                    "item": {
                        "id": "56dff4ecd2720b5d7b8b456b",
                        "name": "5.45x39mm BS gs",
                        "shortName": "BS",
                    },
                }
            ]
        }
    }
    rows = svc.parse_graphql_ammo(payload)
    assert len(rows) == 1
    assert rows[0]["item_id"] == "56dff4ecd2720b5d7b8b456b"
    assert rows[0]["caliber"] == "5.45x39mm"
    assert rows[0]["ammo_type"] == "bullet"
    assert rows[0]["penetration"] == 51
    assert rows[0]["damage"] == 40
    assert rows[0]["initial_speed"] == 830
    assert rows[0]["accuracy_modifier"] == pytest.approx(0.05)
    assert rows[0]["recoil_modifier"] == pytest.approx(-0.1)
    assert rows[0]["light_bleed_modifier"] == pytest.approx(0.2)
    assert rows[0]["heavy_bleed_modifier"] == pytest.approx(0.1)
    assert rows[0]["tracer"] is True
    assert rows[0]["tracer_color"] == "green"
    assert rows[0]["fragmentation_chance"] == pytest.approx(0.17)
    assert rows[0]["ricochet_chance"] == pytest.approx(0.05)


def test_parse_graphql_ammo_errors():
    with pytest.raises(svc.TarkovAmmoError):
        svc.parse_graphql_ammo({"errors": ["GraphQL server unavailable"]})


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
    assert bs["pack_item_id"] == "bs-pack"
    assert bs["icon_link"] == "https://img/bs.webp"
    assert rows[0]["pack_icon_link"] == ""
    assert rows[0]["pack_item_id"] == ""
    assert rows[0]["tracer"] is False
    assert rows[0]["tracer_color"] == ""
