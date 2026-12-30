"""Unit tests for tarkov trader parse / filter / pagination."""

from __future__ import annotations

from app.services.tarkov import traders as traders
from app.services.tarkov.ammo import SOURCE_JSON_API

PRAPOR = "54cb50c76803fa8b248b4571"
THERAPIST = "54cb57776803fa99248b456e"


def _envelope() -> dict:
    return {
        "traders": {
            PRAPOR: {
                "normalizedName": "prapor",
                "name": "Prapor",
                "description": f"{PRAPOR} Description",
                "resetTime": "2026-08-13T12:00:00.000Z",
                "imageLink": "https://assets.tarkov.dev/prapor.webp",
                "currency": {"name": "RUB"},
                "levels": [
                    {
                        "level": 1,
                        "requiredPlayerLevel": 1,
                        "requiredReputation": 0,
                        "requiredCommerce": 0,
                    },
                    {
                        "level": 2,
                        "requiredPlayerLevel": 15,
                        "requiredReputation": 0.2,
                        "requiredCommerce": 1_000_000,
                    },
                ],
            },
            THERAPIST: {
                "normalizedName": "therapist",
                "name": "Therapist",
                "levels": [{"level": 1, "requiredPlayerLevel": 1}],
            },
            "extra-id": {
                "normalizedName": "taran",
                "name": "Taran",
                "levels": [],
            },
        },
        "locale": {
            f"{PRAPOR} Description": "普拉普尔负责向 BEAR 提供武器与弹药。",
        },
        "offers": [
            {
                "trader_id": PRAPOR,
                "item_id": "i1",
                "name": "VKBO军用背包",
                "short_name": "VKBO",
                "icon_link": "",
                "types": ["backpack"],
                "avg24h_price": 60000,
                "last_low_price": 55000,
                "price": 49222,
                "price_rub": 49222,
                "currency": "RUB",
                "min_trader_level": 1,
                "buy_limit": None,
                "task_unlock_id": "",
                "task_unlock_name": "",
            },
            {
                "trader_id": PRAPOR,
                "item_id": "i2",
                "name": "AK-74N",
                "short_name": "AK-74N",
                "icon_link": "",
                "types": ["gun"],
                "avg24h_price": 80000,
                "last_low_price": 70000,
                "price": 100,
                "price_rub": 100,
                "currency": "RUB",
                "min_trader_level": 2,
                "buy_limit": 1,
                "task_unlock_id": "t1",
                "task_unlock_name": "Debut",
            },
            {
                "trader_id": THERAPIST,
                "item_id": "i3",
                "name": "AI-2",
                "short_name": "AI-2",
                "icon_link": "",
                "types": ["meds"],
                "avg24h_price": 2000,
                "last_low_price": 1500,
                "price": 12,
                "price_rub": 1400,
                "currency": "EUR",
                "min_trader_level": 1,
                "buy_limit": None,
                "task_unlock_id": "",
                "task_unlock_name": "",
            },
        ],
    }


def test_parse_locale_and_english_names():
    rows = traders.parse_trader_rows(_envelope())
    by_slug = {r["slug"]: r for r in rows}
    # 0 报价的剧情 NPC（如 taran）不再进入常规商人目录
    assert [r["slug"] for r in rows] == ["prapor", "therapist"]
    assert "taran" not in by_slug
    assert by_slug["prapor"]["english"] == "Prapor"
    assert "chinese" not in by_slug["prapor"]
    assert by_slug["prapor"]["name"] == "Prapor"
    assert by_slug["prapor"]["search_alias"] == "俄商 售货员"
    assert by_slug["prapor"]["description"].startswith("普拉普尔")
    assert by_slug["prapor"]["offer_count"] == 2
    assert by_slug["prapor"]["wiki_link"].endswith("/Prapor")
    assert by_slug["therapist"]["name"] == "Therapist"
    # 有报价的自定义商人会保留，并优先使用 traders_zh 译名与上游 imageLink
    env = _envelope()
    env["locale"]["extra-id Nickname"] = "塔兰"
    env["traders"]["extra-id"]["imageLink"] = "https://assets.tarkov.dev/taran.webp"
    env["offers"].append(
        {
            "trader_id": "extra-id",
            "item_id": "i_custom",
            "name": "Custom",
            "price": 100,
            "price_rub": 100,
            "currency": "RUB",
            "min_trader_level": 1,
        }
    )
    rows_with_offer = traders.parse_trader_rows(env)
    custom = {r["slug"]: r for r in rows_with_offer}["taran"]
    assert custom["english"] == "塔兰"
    assert custom["portrait_link"] == "https://assets.tarkov.dev/taran.webp"


def test_filter_level_and_search():
    offers = traders._offers_list(_envelope())
    lv1 = traders.filter_offers(offers, trader_id=PRAPOR, level=1)
    assert [r["item_id"] for r in lv1] == ["i1"]
    hit = traders.filter_offers(offers, trader_id=PRAPOR, q="vkbo")
    assert [r["item_id"] for r in hit] == ["i1"]
    therapist = traders.filter_offers(offers, trader_id=THERAPIST)
    assert [r["item_id"] for r in therapist] == ["i3"]


def test_paginate_clamps_page():
    rows = [{"id": str(i)} for i in range(5)]
    paged = traders.paginate_offers(rows, page=9, page_size=2)
    assert paged["offer_count"] == 5
    assert paged["page"] == 3
    assert paged["page_size"] == 2
    assert [r["id"] for r in paged["items"]] == ["4"]

    empty = traders.paginate_offers([], page=3, page_size=50)
    assert empty["items"] == []
    assert empty["page"] == 1


def test_extract_offers_from_items():
    payload = {
        "items": {
            "i1": {
                "id": "i1",
                "name": "VKBO",
                "shortName": "VKBO",
                "types": ["backpack"],
                "width": 4,
                "height": 2,
                "handbookCategories": ["5b5f6f6c86f774093f2ecf0b", {"id": "5b47574386f77428ca22b33f"}],
                "backgroundColor": "Blue",
                "avg24hPrice": 60000,
                "lastLowPrice": 55000,
                "baseImageLink": "https://img/i1.webp",
                "buyFromTrader": [
                    {
                        "trader": PRAPOR,
                        "price": 49222,
                        "priceRUB": 49222,
                        "currency": "RUB",
                        "minTraderLevel": 1,
                        "buyLimit": None,
                        "taskUnlock": None,
                    }
                ],
            },
            "i2": {
                "id": "i2",
                "name": "no offers",
                "buyFromTrader": [],
            },
        },
        "locale": {"i1 Name": "VKBO军用背包"},
    }
    offers = traders.extract_offers_from_items(SOURCE_JSON_API, payload)
    assert len(offers) == 1
    row = offers[0]
    assert row["trader_id"] == PRAPOR
    assert row["item_id"] == "i1"
    assert row["name"] == "VKBO军用背包"
    assert row["width"] == 4
    assert row["height"] == 2
    assert row["handbook_ids"] == ["5b5f6f6c86f774093f2ecf0b", "5b47574386f77428ca22b33f"]
    assert row["background_color"] == "blue"
    assert row["price"] == 49222
    assert row["min_trader_level"] == 1
    assert row["avg24h_price"] == 60000
    assert row["price_known"] is True
    assert row["price_rub_known"] is True
    assert row["currency_known"] is True
    assert row["min_trader_level_known"] is True
    assert row["unknown_fields"] == []
    assert row["offer_key"]


def test_extract_offers_dimensions_fallback_and_schema_defaults():
    from app.api.guides.schemas import TarkovTraderOfferOut

    bad_cases = [
        ("missing", None, None),
        ("zero", 0, 0),
        ("negative", -2, -1),
        ("string", "bad", "2.5"),
        ("bool", True, False),
    ]
    items = {}
    for key, w, h in bad_cases:
        raw = {
            "id": key,
            "name": key,
            "buyFromTrader": [{"trader": PRAPOR, "price": 100, "currency": "RUB", "minTraderLevel": 1}],
        }
        if w is not None:
            raw["width"] = w
        if h is not None:
            raw["height"] = h
        items[key] = raw

    offers = traders.extract_offers_from_items(SOURCE_JSON_API, {"items": items})
    assert len(offers) == len(bad_cases)
    for row in offers:
        assert row["width"] == 1
        assert row["height"] == 1
        assert row["handbook_ids"] == []
        assert row["background_color"] == ""

    # Legacy offer dict without new fields remains compatible with schema defaults
    legacy = TarkovTraderOfferOut.model_validate(
        {
            "trader_id": PRAPOR,
            "item_id": "legacy",
            "name": "Legacy",
        }
    )
    assert legacy.width == 1
    assert legacy.height == 1
    assert legacy.handbook_ids == []
    assert legacy.background_color == ""


def test_get_trader_detail_all_rows_and_task_unlock_enrichment(tmp_path):
    import json

    import sqlalchemy as sa
    from sqlalchemy.orm import sessionmaker

    from app.core.database import Base
    from app.models.tarkov import TarkovItemsRaw, TarkovTasksRaw, TarkovTradersRaw
    from app.services.tarkov.game_mode import game_mode_scope
    from app.services.tarkov import item_sources as item_sources_svc

    engine = sa.create_engine(f"sqlite:///{tmp_path / 'traders_all.sqlite'}")
    Base.metadata.create_all(
        engine,
        tables=[TarkovTradersRaw.__table__, TarkovItemsRaw.__table__, TarkovTasksRaw.__table__],
    )
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)

    items_map = {}
    for idx in range(120):
        iid = f"item-{idx:03d}"
        items_map[iid] = {
            "id": iid,
            "name": f"Part {idx}",
            "shortName": f"P{idx}",
            "width": 2 if idx % 2 == 0 else 1,
            "height": 1,
            "handbookCategories": ["5b5f75c686f774094242f19f"],
            "backgroundColor": "blue",
            "buyFromTrader": [
                {
                    "trader": PRAPOR,
                    "price": 1000 + idx,
                    "priceRUB": 1000 + idx,
                    "currency": "RUB",
                    "minTraderLevel": 1,
                    "taskUnlock": "task-1" if idx == 0 else None,
                }
            ],
        }
    tasks_payload = {
        "tasks": {
            "task-1": {
                "id": "task-1",
                "name": "Gunsmith Part 1",
                "normalizedName": "gunsmith-part-1",
            }
        }
    }
    traders_payload = {
        "data": {
            PRAPOR: {
                "normalizedName": "prapor",
                "name": "Prapor",
                "levels": [{"level": 1, "requiredPlayerLevel": 1}],
            }
        }
    }

    try:
        traders._parsed_cache.clear()
        item_sources_svc._task_source_cache.clear()
        with factory() as db:
            db.add(
                TarkovTradersRaw(
                    mode_id=1,
                    lang="",
                    source=SOURCE_JSON_API,
                    raw_json=json.dumps(traders_payload),
                )
            )
            db.add(
                TarkovItemsRaw(
                    mode_id=1,
                    lang="",
                    source=SOURCE_JSON_API,
                    raw_json=json.dumps({"items": items_map, "locale": {}}),
                )
            )
            db.add(
                TarkovTasksRaw(
                    mode_id=1,
                    lang="",
                    source=SOURCE_JSON_API,
                    raw_json=json.dumps(tasks_payload),
                )
            )
            db.commit()
            with game_mode_scope("pvp"):
                full = traders.get_trader_detail(db, "prapor", all_rows=True)
                assert full["offer_count"] == 120
                assert len(full["items"]) == 120
                assert full["page"] == 1
                assert full["page_size"] == 120
                unlocked = next(r for r in full["items"] if r["item_id"] == "item-000")
                assert unlocked["task_unlock_name"] == "Gunsmith Part 1"

                paged = traders.get_trader_detail(db, "prapor", all_rows=False, page=1, page_size=200)
                assert paged["offer_count"] == 120
                assert len(paged["items"]) == 100
                assert paged["page_size"] == 100
    finally:
        traders._parsed_cache.clear()
        item_sources_svc._task_source_cache.clear()
        engine.dispose()


def test_extract_offers_preserves_unknown_fields_and_multiple_conditions():
    from app.api.guides.schemas import TarkovTraderOfferOut

    payload = {
        "items": {
            "i1": {
                "id": "i1",
                "name": "Ammo",
                "shortName": "Ammo",
                "types": ["ammo"],
                "buyFromTrader": [
                    {
                        "trader": PRAPOR,
                        "price": 0,
                        "priceRUB": 0,
                        "currency": "RUB",
                        "minTraderLevel": 1,
                        "buyLimit": 60,
                        "taskUnlock": {"id": "task-a", "name": "Task A"},
                    },
                    {
                        "trader": PRAPOR,
                        "price": None,
                        "priceRUB": "bad",
                        "currency": "",
                        "minTraderLevel": None,
                        "buyLimit": 120,
                        "taskUnlock": "task-b",
                    },
                ],
            }
        }
    }
    offers = traders.extract_offers_from_items(SOURCE_JSON_API, payload)
    assert len(offers) == 2
    assert offers[0]["offer_key"] != offers[1]["offer_key"]
    assert offers[0]["price_known"] is True
    assert offers[0]["price"] == 0
    assert offers[0]["buy_limit"] == 60
    assert offers[0]["task_unlock_id"] == "task-a"

    unknown = offers[1]
    assert unknown["price_known"] is False
    assert unknown["price_rub_known"] is False
    assert unknown["currency_known"] is False
    assert unknown["min_trader_level_known"] is False
    assert set(unknown["unknown_fields"]) == {
        "price",
        "price_rub",
        "currency",
        "min_trader_level",
    }
    # Unknown min_trader_level MUST NOT match level=1 filter
    assert len(traders.filter_offers(offers, trader_id=PRAPOR, level=1)) == 1
    assert len(traders.filter_offers(offers, trader_id=PRAPOR, level=None)) == 2
    validated = TarkovTraderOfferOut.model_validate(unknown)
    assert validated.min_trader_level_known is False
    assert validated.buy_limit == 120
    assert validated.task_unlock_id == "task-b"


def test_parse_trader_rows_degrades_malformed_reputation_and_keeps_negative_and_zero():
    import math

    from app.api.guides.schemas import TarkovTraderCatalogOut

    payload = {
        "traders": {
            PRAPOR: {
                "normalizedName": "prapor",
                "name": "Prapor",
                "levels": [
                    {"level": 1, "requiredReputation": 0},
                    {"level": 2, "requiredReputation": -0.5},
                    {"level": 3, "requiredReputation": "bad-rep"},
                    {"level": 4, "requiredReputation": {"nested": 1}},
                ],
            },
            THERAPIST: {
                "normalizedName": "therapist",
                "name": "Therapist",
                "levels": [
                    {"level": 1, "requiredReputation": math.nan},
                    {"level": 2, "requiredReputation": math.inf},
                ],
            },
        }
    }
    rows, status, warnings = traders.parse_trader_rows_with_warnings(payload)
    assert len(rows) == 2
    assert status == "partial"
    assert len(warnings) == 4
    by_slug = {r["slug"]: r for r in rows}
    prapor_levels = {lvl["level"]: lvl for lvl in by_slug["prapor"]["levels"]}
    assert prapor_levels[1]["required_reputation_known"] is True
    assert prapor_levels[1]["required_reputation"] == 0.0
    assert prapor_levels[2]["required_reputation_known"] is True
    assert prapor_levels[2]["required_reputation"] == -0.5
    assert prapor_levels[3]["required_reputation_known"] is False
    assert "required_reputation" in prapor_levels[3]["unknown_fields"]
    assert prapor_levels[4]["required_reputation_known"] is False
    out = TarkovTraderCatalogOut.model_validate(
        {
            "items": rows,
            "trader_count": len(rows),
            "resource_status": status,
            "warnings": warnings,
        }
    )
    assert out.resource_status == "partial"
    assert len(out.warnings) == 4


def test_rf098_required_commerce_known_distinguishes_missing_zero_and_malformed():
    payload = {
        "traders": {
            PRAPOR: {
                "normalizedName": "prapor",
                "name": "Prapor",
                "currency": {"name": "RUB"},
                "levels": [
                    {"level": 1, "requiredPlayerLevel": 1, "requiredReputation": 0, "requiredCommerce": 0},
                    {"level": 2, "requiredPlayerLevel": 15, "requiredReputation": 0.2, "requiredCommerce": 1_000_000},
                    {"level": 3, "requiredPlayerLevel": 26, "requiredReputation": 0.3},
                    {"level": 4, "requiredPlayerLevel": 36, "requiredReputation": 0.5, "requiredCommerce": "bad"},
                ],
            }
        }
    }
    rows, status, warnings = traders.parse_trader_rows_with_warnings(payload)
    assert status == "partial"
    assert len(warnings) == 1
    levels = {lvl["level"]: lvl for lvl in rows[0]["levels"]}
    assert levels[1]["required_commerce"] == 0
    assert levels[1]["required_commerce_known"] is True
    assert "required_commerce" not in levels[1]["unknown_fields"]

    assert levels[2]["required_commerce"] == 1_000_000
    assert levels[2]["required_commerce_known"] is True
    assert "required_commerce" not in levels[2]["unknown_fields"]

    assert levels[3]["required_commerce"] == 0
    assert levels[3]["required_commerce_known"] is False
    assert "required_commerce" in levels[3]["unknown_fields"]

    assert levels[4]["required_commerce"] == 0
    assert levels[4]["required_commerce_known"] is False
    assert "required_commerce" in levels[4]["unknown_fields"]
