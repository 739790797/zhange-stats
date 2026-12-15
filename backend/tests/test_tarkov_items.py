"""Unit tests for shared tarkov items sync."""

from __future__ import annotations

import json

import pytest

from app.core.timeutil import now_naive
from app.models.tarkov import (
    TarkovAmmo,
    TarkovGun,
    TarkovItemsRaw,
)
from app.services.tarkov import ammo as ammo_svc
from app.services.tarkov import guns as gun_svc
from app.services.tarkov import items as svc
from app.services.tarkov.ammo import SOURCE_GRAPHQL, SOURCE_JSON_API


class _ScalarResult:
    def __init__(self, rows: list):  # noqa: ANN001
        self._rows = rows

    def one_or_none(self):
        return self._rows[0] if self._rows else None

    def first(self):
        return self._rows[0] if self._rows else None

    def all(self):
        return list(self._rows)

    def __iter__(self):
        return iter(self._rows)


class FakeSession:
    def __init__(self):
        self.store: dict = {
            TarkovAmmo: [],
            TarkovGun: [],
            TarkovItemsRaw: [],
        }
        self.committed = False

    def _model_for_table(self, table):  # noqa: ANN001
        for model in self.store:
            if model.__table__ == table:
                return model
        return None

    def _filter_rows(self, model, criteria):  # noqa: ANN001
        rows = list(self.store.get(model, []))
        for expr in criteria:
            left = getattr(expr, "left", None)
            key = getattr(left, "key", None) or getattr(left, "name", None)
            right = getattr(expr, "right", None)
            value = getattr(right, "value", right)
            if key == "icon_link":
                rows = [r for r in rows if str(getattr(r, "icon_link", "") or "")]
                continue
            if key == "tracer":
                rows = [r for r in rows if bool(getattr(r, "tracer", False))]
                continue
            if key in ("id", "mode_id"):
                try:
                    value = int(value)
                except (TypeError, ValueError):
                    pass
            if key == "lang":
                value = value or ""
                rows = [r for r in rows if (getattr(r, "lang", "") or "") == value]
                continue
            if key:
                rows = [r for r in rows if getattr(r, key, None) == value]
        return rows

    def scalars(self, stmt):  # noqa: ANN001
        desc = stmt.column_descriptions[0]
        model = desc["entity"]
        if model is None:
            froms = stmt.get_final_froms()
            model = self._model_for_table(froms[0]) if froms else None
        rows = self._filter_rows(model, getattr(stmt, "_where_criteria", ()))
        expr = desc["expr"]
        if getattr(expr, "name", None) == "count":
            return _ScalarResult([len(rows)])
        if model is not None and expr is not model:
            attr = getattr(expr, "key", None)
            if attr:
                return _ScalarResult([getattr(r, attr, None) for r in rows])
        return _ScalarResult(rows)

    def scalar(self, stmt):  # noqa: ANN001
        return self.scalars(stmt).one_or_none()

    def execute(self, stmt):  # noqa: ANN001
        if getattr(stmt, "is_delete", False):
            model = self._model_for_table(stmt.table)
            if model is not None:
                matched = self._filter_rows(model, getattr(stmt, "_where_criteria", ()))
                drop = {id(r) for r in matched}
                self.store[model] = [r for r in self.store.get(model, []) if id(r) not in drop]
            return None
        return self.scalars(stmt)

    def add(self, obj):  # noqa: ANN001
        bucket = self.store.setdefault(type(obj), [])
        if isinstance(obj, TarkovItemsRaw):
            bucket[:] = [
                x
                for x in bucket
                if not (
                    getattr(x, "mode_id", None) == getattr(obj, "mode_id", None)
                    and (getattr(x, "lang", "") or "") == (getattr(obj, "lang", "") or "")
                )
            ]
        bucket.append(obj)

    def commit(self):
        self.committed = True


def _json_envelope() -> dict:
    return {
        "items": {
            "data": {
                "items": {
                    "ammo1": {
                        "id": "ammo1",
                        "name": "ammo1 Name",
                        "shortName": "ammo1 ShortName",
                        "types": ["ammo"],
                        "properties": {
                            "propertiesType": "ItemPropertiesAmmo",
                            "caliber": "Caliber545x39",
                            "ammoType": "bullet",
                            "damage": 40,
                            "penetrationPower": 50,
                            "armorDamage": 55,
                            "tracer": True,
                            "tracerColor": "green",
                            "fragmentationChance": 0.17,
                            "ricochetChance": 0.05,
                        },
                    },
                    "gun1": {
                        "id": "gun1",
                        "name": "gun1 Name",
                        "shortName": "gun1 ShortName",
                        "types": ["gun"],
                        "categories": ["5447b5f14bdc2d61278b4567"],
                        "properties": {
                            "propertiesType": "ItemPropertiesWeapon",
                            "caliber": "Caliber545x39",
                            "fireRate": 650,
                            "ergonomics": 30,
                            "recoilVertical": 90,
                            "recoilHorizontal": 200,
                            "effectiveDistance": 500,
                            "fireModes": ["single"],
                            "defaultAmmo": "ammo1",
                            "allowedAmmo": ["ammo1"],
                        },
                    },
                },
                "itemCategories": {
                    "5447b5f14bdc2d61278b4567": {"normalizedName": "assault-rifle"},
                },
            }
        },
        "locale": {
            "ammo1 Name": "5.45 BS",
            "ammo1 ShortName": "BS",
            "gun1 Name": "AK-74N",
            "gun1 ShortName": "AK-74N",
        },
    }


def test_parse_json_items_both():
    ammo_rows, gun_rows = svc.parse_items_payload(SOURCE_JSON_API, _json_envelope())
    assert len(ammo_rows) == 1
    assert len(gun_rows) == 1
    assert ammo_rows[0]["item_id"] == "ammo1"
    assert ammo_rows[0]["tracer"] is True
    assert ammo_rows[0]["fragmentation_chance"] == pytest.approx(0.17)
    assert gun_rows[0]["item_id"] == "gun1"


def test_sync_json_once_writes_both(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(
        svc,
        "download_json_api_items",
        lambda **_k: svc.ItemsUpstreamBundle(
            source=SOURCE_JSON_API,
            payload=_json_envelope(),
            note="json.tarkov.dev/regular/items",
        ),
    )

    db = FakeSession()
    result = svc.sync_from_upstream(db)
    assert result["ammo_count"] == 1
    assert result["gun_count"] == 1
    assert db.committed is True
    assert {row.mode_id for row in db.store[TarkovItemsRaw] if not (row.lang or "")} == {1, 2}
    assert {row.mode_id for row in db.store[TarkovAmmo]} == {1, 2}
    assert {row.mode_id for row in db.store[TarkovGun]} == {1, 2}


def test_ensure_items_rebuilds_once(monkeypatch: pytest.MonkeyPatch):
    db = FakeSession()
    payload = {
        "format": svc.GRAPHQL_SPLIT_FORMAT,
        "ammo": {
            "data": {
                "ammo": [
                    {
                        "caliber": "9x19mm",
                        "damage": 50,
                        "penetrationPower": 20,
                        "armorDamage": 27,
                        "item": {"id": "a", "name": "PST", "shortName": "PST"},
                    }
                ]
            }
        },
        "guns": {
            "data": {
                "items": [
                    {
                        "id": "g",
                        "name": "Gun",
                        "shortName": "G",
                        "types": ["gun"],
                        "categories": [
                            {
                                "id": "5447b5f14bdc2d61278b4567",
                                "normalizedName": "assault-rifle",
                            }
                        ],
                        "properties": {
                            "__typename": "ItemPropertiesWeapon",
                            "caliber": "5.56x45mm",
                            "fireRate": 800,
                            "ergonomics": 50,
                            "recoilVertical": 70,
                            "recoilHorizontal": 200,
                            "effectiveDistance": 500,
                            "fireModes": ["single"],
                            "defaultAmmo": {"id": "a"},
                            "allowedAmmo": [{"id": "a"}],
                        },
                    }
                ]
            }
        },
    }
    db.add(
        TarkovItemsRaw(
            mode_id=1,
            lang="",
            source=SOURCE_GRAPHQL,
            raw_json=json.dumps(payload, ensure_ascii=False),
            synced_at=now_naive(),
            note="saved",
        )
    )

    calls = {"sync": 0}

    def boom(_db=None, **_k):  # noqa: ANN001
        calls["sync"] += 1
        raise AssertionError("should not sync upstream")

    monkeypatch.setattr(svc, "sync_from_upstream", boom)
    svc.ensure_items(db)
    assert calls["sync"] == 0
    assert len(db.store[TarkovAmmo]) == 1
    assert len(db.store[TarkovGun]) == 1

    # second ensure: both derived filled → no rebuild needed beyond count check
    svc.ensure_items(db)


def test_ensure_ammo_and_guns_share_sync(monkeypatch: pytest.MonkeyPatch):
    calls = {"n": 0}

    def fake_sync(db, **_k):  # noqa: ANN001
        calls["n"] += 1
        now = now_naive()
        db.add(
            TarkovItemsRaw(
                mode_id=1,
                lang="",
                source=SOURCE_JSON_API,
                raw_json="{}",
                synced_at=now,
                note="t",
            )
        )
        ammo_svc.replace_derived_ammo_rows(
            db,
            [
                {
                    "item_id": "a",
                    "name": "A",
                    "short_name": "A",
                    "caliber": "9x19mm",
                    "ammo_type": "bullet",
                    "damage": 1,
                    "penetration": 1,
                    "armor_damage": 1,
                    "tracer": True,
                }
            ],
            source=SOURCE_JSON_API,
            note="t",
            synced_at=now,
        )
        gun_svc.replace_derived_gun_rows(
            db,
            [
                {
                    "item_id": "g",
                    "name": "G",
                    "short_name": "G",
                    "caliber": "5.56x45mm",
                    "weapon_class": "assault-rifle",
                    "fire_rate": 1,
                    "ergonomics": 1.0,
                    "recoil_vertical": 1,
                    "recoil_horizontal": 1,
                    "effective_distance": 1,
                    "fire_modes": ["single"],
                    "default_ammo_id": "a",
                    "allowed_ammo_ids": ["a"],
                    "icon_link": "",
                }
            ],
            source=SOURCE_JSON_API,
            note="t",
            synced_at=now,
        )
        db.commit()
        return {"ammo_count": 1, "gun_count": 1, "source": SOURCE_JSON_API}

    monkeypatch.setattr(svc, "sync_from_upstream", fake_sync)

    db = FakeSession()
    ammo_svc.ensure_ammo(db)
    gun_svc.ensure_guns(db)
    assert calls["n"] == 1


def test_extract_ammo_item_detail_from_json_envelope():
    item_id = "ammo1"
    payload = {
        "items": {
            "data": {
                "items": {
                    item_id: {
                        "id": item_id,
                        "name": f"{item_id} Name",
                        "shortName": f"{item_id} ShortName",
                        "weight": 0.01,
                        "properties": {
                            "propertiesType": "ItemPropertiesAmmo",
                            "caliber": "Caliber9x19PARA",
                            "damage": 102,
                            "penetrationPower": 2,
                            "initialSpeed": 381,
                        },
                    }
                }
            }
        },
        "locale": {
            f"{item_id} Name": "9x19mm RIP",
            f"{item_id} ShortName": "RIP",
            f"{item_id} Description": "desc",
        },
    }
    detail = svc._extract_ammo_item_detail(SOURCE_JSON_API, payload, item_id)
    assert detail is not None
    assert detail["name"] == "9x19mm RIP"
    assert detail["short_name"] == "RIP"
    assert detail["description"] == "desc"
    assert detail["properties"]["damage"] == 102
    assert detail["item"]["weight"] == 0.01
    assert "properties" not in detail["item"]


def test_pve_ammo_write_does_not_wipe_pvp_rows() -> None:
    from app.services.tarkov.game_mode import game_mode_scope

    now = now_naive()
    db = FakeSession()

    def _row(item_id: str) -> dict:
        return {
            "item_id": item_id,
            "name": item_id,
            "short_name": item_id,
            "caliber": "9x19mm",
            "ammo_type": "bullet",
            "damage": 1,
            "penetration": 1,
            "armor_damage": 1,
        }

    with game_mode_scope("pvp"):
        ammo_svc.replace_derived_ammo_rows(
            db,
            [_row("pvp-ammo")],
            source=SOURCE_JSON_API,
            note="pvp",
            synced_at=now,
        )
    with game_mode_scope("pve"):
        ammo_svc.replace_derived_ammo_rows(
            db,
            [_row("pve-ammo")],
            source=SOURCE_JSON_API,
            note="pve",
            synced_at=now,
        )

    by_mode = {}
    for row in db.store[TarkovAmmo]:
        by_mode.setdefault(row.mode_id, set()).add(row.item_id)
    assert by_mode[1] == {"pvp-ammo"}
    assert by_mode[2] == {"pve-ammo"}
