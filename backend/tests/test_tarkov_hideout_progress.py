"""藏身处规划器：默认仓库 1、设施前置、降级级联。"""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.models.tarkov import TarkovUserHideoutLevel
from app.services.tarkov import hideout_levels
from app.services.tarkov.hideout_progress import (
    apply_level,
    can_set_level,
    default_level,
    filled_levels,
    parse_game_edition,
    skill_req_met,
    stash_floor_for_edition,
    station_req_met,
    trader_req_met,
)


def _station(ident: str, slug: str, specs: list[dict]) -> dict:
    return {"id": ident, "slug": slug, "levels": specs}


def _catalog() -> list[dict]:
    return [
        _station(
            "stash",
            "stash",
            [
                {"level": 1, "station_requirements": []},
                {
                    "level": 2,
                    "station_requirements": [{"station_id": "gen", "level": 1}],
                },
            ],
        ),
        _station(
            "gen",
            "generator",
            [
                {"level": 1, "station_requirements": []},
                {
                    "level": 2,
                    "station_requirements": [{"station_id": "stash", "level": 2}],
                },
            ],
        ),
        _station(
            "bench",
            "workbench",
            [
                {
                    "level": 1,
                    "station_requirements": [{"station_id": "gen", "level": 1}],
                },
                {
                    "level": 2,
                    "station_requirements": [{"station_id": "gen", "level": 2}],
                },
            ],
        ),
    ]


def test_stash_defaults_to_one_others_zero() -> None:
    levels = filled_levels(_catalog(), {})
    assert levels["stash"] == 1
    assert levels["gen"] == 0
    assert levels["bench"] == 0
    assert default_level({"slug": "stash"}) == 1
    assert default_level({"slug": "workbench"}) == 0


def test_upgrade_blocked_until_station_prereq() -> None:
    stations = _catalog()
    levels = filled_levels(stations, {})
    by_id = {row["id"]: row for row in stations}
    assert can_set_level(by_id["bench"], 1, levels, by_id) is False
    with pytest.raises(ValueError, match="前置"):
        apply_level(stations, levels, "bench", 1)
    next_levels = apply_level(stations, levels, "gen", 1)
    assert next_levels["gen"] == 1
    assert apply_level(stations, next_levels, "bench", 1)["bench"] == 1


def test_downgrade_cascades_dependents() -> None:
    stations = _catalog()
    filled = filled_levels(stations, {"stash": 2, "gen": 2, "bench": 2})
    mid = apply_level(stations, filled, "gen", 1)
    assert mid["gen"] == 1
    assert mid["bench"] == 1
    assert mid["stash"] == 2
    out = apply_level(stations, mid, "gen", 0)
    assert out["gen"] == 0
    assert out["bench"] == 0
    assert out["stash"] == 1


def test_stash_cannot_drop_to_zero() -> None:
    stations = _catalog()
    levels = filled_levels(stations, {"stash": 1})
    assert apply_level(stations, levels, "stash", 0)["stash"] == 1
    assert apply_level(stations, {"stash": 2, "gen": 1, "bench": 0}, "stash", 1)["stash"] == 1


def test_skip_levels_rejected() -> None:
    stations = _catalog()
    with pytest.raises(ValueError, match="逐级"):
        apply_level(stations, {"gen": 0}, "gen", 2)


def test_future_trader_skill_unset_until_user_data() -> None:
    req_t = {"id": "prapor", "slug": "prapor", "level": 2}
    req_s = {"skill_id": "HideoutManagement", "skill": "藏身处管理", "level": 5}
    assert trader_req_met(req_t, None) is None
    assert skill_req_met(req_s, None) is None
    assert trader_req_met(req_t, {"prapor": 2}) is True
    assert trader_req_met(req_t, {"prapor": 1}) is False
    assert trader_req_met(req_t, {"mechanic": 4}) is None
    assert skill_req_met(req_s, {"HideoutManagement": 5}) is True
    assert station_req_met({"station_id": "gen", "level": 1}, {"gen": 1}, {}) is True


def test_eod_stash_floor_skips_prereqs() -> None:
    assert parse_game_edition("blue") == "eod"
    assert stash_floor_for_edition("eod") == 4
    stations = [
        _station(
            "stash",
            "stash",
            [
                {"level": 1, "station_requirements": []},
                {
                    "level": 2,
                    "station_requirements": [{"station_id": "gen", "level": 1}],
                },
                {
                    "level": 3,
                    "station_requirements": [{"station_id": "gen", "level": 2}],
                },
                {
                    "level": 4,
                    "station_requirements": [{"station_id": "gen", "level": 3}],
                },
            ],
        ),
        _station(
            "gen",
            "generator",
            [{"level": 1, "station_requirements": []}],
        ),
    ]
    levels = filled_levels(stations, {}, stash_floor=4)
    assert levels["stash"] == 4
    assert default_level(stations[0], stash_floor=4) == 4
    assert apply_level(stations, levels, "stash", 3, stash_floor=4)["stash"] == 4
    by_id = {row["id"]: row for row in stations}
    assert can_set_level(by_id["stash"], 3, levels, by_id, stash_floor=4) is False


def _make_hideout_db() -> Session:
    engine = create_engine("sqlite:///:memory:")
    TarkovUserHideoutLevel.__table__.create(engine)
    return Session(engine)


def _rows_map(db: Session, user_id: int, game_mode: str) -> dict[str, int]:
    rows = db.scalars(
        select(TarkovUserHideoutLevel).where(
            TarkovUserHideoutLevel.user_id == user_id,
            TarkovUserHideoutLevel.game_mode == game_mode,
        )
    ).all()
    return {str(row.station_id): int(row.level) for row in rows}


def _eod_catalog() -> list[dict]:
    return [
        _station(
            "stash",
            "stash",
            [
                {"level": 1, "station_requirements": []},
                {"level": 2, "station_requirements": []},
                {"level": 3, "station_requirements": []},
                {"level": 4, "station_requirements": []},
            ],
        ),
        _station("station_a", "heating", [{"level": 1, "station_requirements": []}]),
        _station("station_b", "workbench", [{"level": 1, "station_requirements": []}]),
    ]


def test_persist_preserves_missing_catalog_station_when_editing_another(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = _make_hideout_db()
    user = SimpleNamespace(id=1)
    monkeypatch.setattr(hideout_levels, "get_stash_floor", lambda *_a, **_kw: 1)

    full = _eod_catalog()
    hideout_levels.set_level(db, user, full, "station_a", 1, game_mode="pvp")
    assert _rows_map(db, 1, "pvp") == {"station_a": 1}

    # A 暂时从目录中消失，编辑 B 后再恢复 A，A 的等级应保留
    partial = [s for s in full if s["id"] != "station_a"]
    hideout_levels.set_level(db, user, partial, "station_b", 1, game_mode="pvp")
    assert _rows_map(db, 1, "pvp") == {"station_a": 1, "station_b": 1}

    restored = {item["station_id"]: item["level"] for item in hideout_levels.list_levels(db, 1, full, game_mode="pvp")}
    assert restored["station_a"] == 1
    assert restored["station_b"] == 1
    assert restored["stash"] == 1


def test_persist_preserves_existing_rows_on_empty_catalog(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = _make_hideout_db()
    user = SimpleNamespace(id=1)
    monkeypatch.setattr(hideout_levels, "get_stash_floor", lambda *_a, **_kw: 1)

    full = _eod_catalog()
    hideout_levels.set_level(db, user, full, "station_a", 1, game_mode="pvp")
    assert _rows_map(db, 1, "pvp") == {"station_a": 1}

    hideout_levels._persist(db, user, [], {}, game_mode="pvp")
    assert _rows_map(db, 1, "pvp") == {"station_a": 1}

    hideout_levels._persist(db, user, None, {}, game_mode="pvp")
    assert _rows_map(db, 1, "pvp") == {"station_a": 1}

    hideout_levels.ensure_stash_floor(db, user, [], game_mode="pvp")
    assert _rows_map(db, 1, "pvp") == {"station_a": 1}

    with pytest.raises(hideout_levels.TarkovHideoutLevelsError):
        hideout_levels.set_level(db, user, [], "station_a", 0, game_mode="pvp")
    assert _rows_map(db, 1, "pvp") == {"station_a": 1}


def test_persist_preserves_missing_station_across_eod_stash_floor_changes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = _make_hideout_db()
    user = SimpleNamespace(id=1)
    full = _eod_catalog()
    partial = [s for s in full if s["id"] != "station_a"]

    floor = {"value": 1}
    monkeypatch.setattr(hideout_levels, "get_stash_floor", lambda *_a, **_kw: floor["value"])

    hideout_levels.set_level(db, user, full, "station_a", 1, game_mode="pvp")
    assert _rows_map(db, 1, "pvp") == {"station_a": 1}

    # 切为蓝边（地板 4）并在残缺目录下补地板：stash 抬到 4，但 A 不得被删除
    floor["value"] = 4
    hideout_levels.ensure_stash_floor(db, user, partial, game_mode="pvp")
    assert _rows_map(db, 1, "pvp") == {"station_a": 1, "stash": 4}

    # 切回标准版（地板 1）并在残缺目录下调用 ensure_stash_floor：A 仍不得被删除
    floor["value"] = 1
    hideout_levels.ensure_stash_floor(db, user, partial, game_mode="pvp")
    assert _rows_map(db, 1, "pvp") == {"station_a": 1, "stash": 4}


def test_active_downgrade_of_known_station_still_deletes_row(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = _make_hideout_db()
    user = SimpleNamespace(id=1)
    monkeypatch.setattr(hideout_levels, "get_stash_floor", lambda *_a, **_kw: 1)

    full = _eod_catalog()
    hideout_levels.set_level(db, user, full, "station_a", 1, game_mode="pvp")
    hideout_levels.set_level(db, user, full, "station_b", 1, game_mode="pvp")
    hideout_levels.set_level(db, user, full, "stash", 2, game_mode="pvp")
    assert _rows_map(db, 1, "pvp") == {"station_a": 1, "station_b": 1, "stash": 2}

    # 即使 station_a 暂时不在目录里，主动将已知的 station_b / stash 降回默认仍应删除各自的行
    partial = [s for s in full if s["id"] != "station_a"]
    hideout_levels.set_level(db, user, partial, "station_b", 0, game_mode="pvp")
    assert _rows_map(db, 1, "pvp") == {"station_a": 1, "stash": 2}

    hideout_levels.set_level(db, user, partial, "stash", 1, game_mode="pvp")
    assert _rows_map(db, 1, "pvp") == {"station_a": 1}


def test_persist_keeps_pvp_and_pve_isolated_with_partial_catalog(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = _make_hideout_db()
    user = SimpleNamespace(id=1)
    monkeypatch.setattr(hideout_levels, "get_stash_floor", lambda *_a, **_kw: 1)

    full = _eod_catalog()
    partial = [s for s in full if s["id"] != "station_a"]

    hideout_levels.set_level(db, user, full, "station_a", 1, game_mode="pvp")
    hideout_levels.set_level(db, user, full, "station_a", 1, game_mode="pve")
    hideout_levels.set_level(db, user, full, "station_b", 1, game_mode="pve")

    # PvP 下以残缺目录编辑 station_b，不删除 PvP 的 A，也不影响 PvE 的任何行
    hideout_levels.set_level(db, user, partial, "station_b", 1, game_mode="pvp")
    assert _rows_map(db, 1, "pvp") == {"station_a": 1, "station_b": 1}
    assert _rows_map(db, 1, "pve") == {"station_a": 1, "station_b": 1}


# --- RF-068 (DEC-025 Option A): preserve exact counts & explicit 0 ---


def test_guides_item_req_and_enrich_preserve_zero_and_floats() -> None:
    from app.services.tarkov import guides as guides_svc

    assert guides_svc._item_req({"item": "a", "count": 0}) == {
        "id": "a",
        "count": 0.0,
        "found_in_raid": False,
        "tool": False,
        "functional": False,
        "min_level": None,
        "base_id": "",
    }
    assert isinstance(guides_svc._item_req({"item": "a", "count": 0})["count"], float)
    assert guides_svc._item_req({"item": "a", "count": 0.0})["count"] == 0.0
    assert isinstance(guides_svc._item_req({"item": "a", "count": "0"})["count"], float)
    assert guides_svc._item_req({"item": "a", "count": 0.5})["count"] == 0.5
    assert guides_svc._item_req({"item": "a", "count": 1.5})["count"] == 1.5
    assert guides_svc._item_req({"item": "a"})["count"] == 1
    assert guides_svc._item_req({"item": "a", "count": None})["count"] == 1
    assert guides_svc._item_req({"item": "a", "count": ""})["count"] == 1
    assert guides_svc._item_req({"item": "a", "count": False})["count"] == 1
    assert guides_svc._item_req({"item": "a", "count": -2})["count"] == 1
    assert guides_svc._item_req({"item": "a", "count": float("nan")})["count"] == 1

    enriched_zero = guides_svc._enrich_item({"id": "a", "count": 0.0}, {"a": {"name": "A", "last_low_price": 500}})
    assert enriched_zero["count"] == 0.0
    assert isinstance(enriched_zero["count"], float)
    assert guides_svc._enrich_item({"id": "a", "count": 0.5}, {})["count"] == 0.5
    assert guides_svc._enrich_item({"id": "a", "count": None}, {})["count"] == 1

    parsed_stations = guides_svc.parse_hideout_stations(
        {
            "hideout": {
                "st1": {
                    "id": "st1",
                    "normalizedName": "st1",
                    "name": "St1",
                    "levels": [
                        {
                            "level": 1,
                            "itemRequirements": [
                                {"item": "zero", "count": 0},
                                {"item": "half", "count": 0.5},
                                {"item": "onehalf", "count": 1.5},
                                {"item": "missing"},
                                {"item": "none_val", "count": None},
                            ],
                        }
                    ],
                }
            }
        }
    )
    reqs = {r["id"]: r["count"] for r in parsed_stations[0]["levels"][0]["item_requirements"]}
    assert reqs == {"zero": 0.0, "half": 0.5, "onehalf": 1.5, "missing": 1, "none_val": 1}
    assert isinstance(reqs["zero"], float)


def test_item_req_met_handles_zero_and_floats() -> None:
    from app.services.tarkov.hideout_progress import item_req_met

    assert item_req_met({"id": "a", "count": 0}, {}) is True
    assert item_req_met({"id": "a", "count": 0.0}, {"a": 0}) is True
    assert item_req_met({"id": "a", "count": 0.5}, {"a": 0.4}) is False
    assert item_req_met({"id": "a", "count": 0.5}, {"a": 0.5}) is True
    assert item_req_met({"id": "a", "count": 1.5}, {"a": 1.5}) is True
    assert item_req_met({"id": "a"}, {"a": 1}) is True
    assert item_req_met({"id": "a", "count": None}, {"a": 0}) is False
    assert item_req_met({"id": "a", "count": 0}, None) is None


# --- RF-069 (DEC-026 Option A): longest valid prefix invariant ---


def _non_monotonic_catalog() -> list[dict]:
    return [
        _station(
            "gen",
            "generator",
            [
                {"level": 1, "station_requirements": []},
                {"level": 2, "station_requirements": []},
            ],
        ),
        _station(
            "bench",
            "workbench",
            [
                {"level": 1, "station_requirements": [{"station_id": "gen", "level": 2}]},
                {"level": 2, "station_requirements": [{"station_id": "gen", "level": 1}]},
            ],
        ),
        _station(
            "intel",
            "intelligence-center",
            [
                {"level": 1, "station_requirements": [{"station_id": "bench", "level": 1}]},
                {"level": 2, "station_requirements": [{"station_id": "bench", "level": 2}]},
            ],
        ),
    ]


def test_longest_valid_prefix_non_monotonic_and_indirect_chain() -> None:
    stations = _non_monotonic_catalog()
    by_id = {row["id"]: row for row in stations}
    start = filled_levels(stations, {"gen": 2, "bench": 2, "intel": 2})

    # bench L1 needs gen L2; downgrading gen 2 -> 1 invalidates bench L1,
    # so bench cascades 2 -> 0 and intel cascades 2 -> 0.
    dropped = apply_level(stations, start, "gen", 1)
    assert dropped == {"gen": 1, "bench": 0, "intel": 0}

    # Historical state (bench=1, gen=1) cannot upgrade bench to L2 even though L2 only needs gen L1.
    hist = filled_levels(stations, {"gen": 1, "bench": 1, "intel": 0})
    assert hist == {"gen": 1, "bench": 1, "intel": 0}  # no auto-downgrade on read
    assert can_set_level(by_id["bench"], 2, hist, by_id) is False
    with pytest.raises(ValueError, match="前置"):
        apply_level(stations, hist, "bench", 2)


def test_longest_valid_prefix_multiple_prereqs_missing_level_and_cycles() -> None:
    # Multiple prereqs: L1 needs both a>=1 and b>=1; L2 needs only a>=1
    multi = [
        _station("a", "generator", [{"level": 1, "station_requirements": []}]),
        _station("b", "vents", [{"level": 1, "station_requirements": []}]),
        _station(
            "c",
            "workbench",
            [
                {
                    "level": 1,
                    "station_requirements": [
                        {"station_id": "a", "level": 1},
                        {"station_id": "b", "level": 1},
                    ],
                },
                {"level": 2, "station_requirements": [{"station_id": "a", "level": 1}]},
            ],
        ),
    ]
    assert apply_level(multi, {"a": 1, "b": 1, "c": 2}, "b", 0) == {"a": 1, "b": 0, "c": 0}

    # Missing intermediate level: L1 valid, L2 missing, L3 valid -> prefix stops at 1
    gapped = [
        _station("a", "generator", [{"level": 1, "station_requirements": []}]),
        _station(
            "gap",
            "workbench",
            [
                {"level": 1, "station_requirements": []},
                {"level": 3, "station_requirements": []},
            ],
        ),
    ]
    by_gap = {row["id"]: row for row in gapped}
    assert can_set_level(by_gap["gap"], 3, {"a": 1, "gap": 1}, by_gap) is False
    assert apply_level(gapped, {"a": 1, "gap": 3}, "a", 0) == {"a": 0, "gap": 1}

    # Cycles terminate cleanly
    cyclic = [
        _station(
            "x",
            "generator",
            [
                {"level": 1, "station_requirements": [{"station_id": "y", "level": 1}]},
                {"level": 2, "station_requirements": [{"station_id": "y", "level": 1}]},
            ],
        ),
        _station(
            "y",
            "vents",
            [
                {"level": 1, "station_requirements": [{"station_id": "x", "level": 1}]},
            ],
        ),
    ]
    assert apply_level(cyclic, {"x": 2, "y": 1}, "x", 1) == {"x": 1, "y": 1}
    assert apply_level(cyclic, {"x": 1, "y": 1}, "x", 0) == {"x": 0, "y": 0}


def test_longest_valid_prefix_eod_stash_floor_and_catalog_update() -> None:
    stations = [
        _station(
            "stash",
            "stash",
            [
                {"level": 1, "station_requirements": []},
                {"level": 2, "station_requirements": [{"station_id": "gen", "level": 1}]},
                {"level": 3, "station_requirements": [{"station_id": "gen", "level": 2}]},
                {"level": 4, "station_requirements": [{"station_id": "gen", "level": 3}]},
                {"level": 5, "station_requirements": [{"station_id": "gen", "level": 1}]},
            ],
        ),
        _station(
            "gen",
            "generator",
            [
                {"level": 1, "station_requirements": []},
                {"level": 2, "station_requirements": []},
                {"level": 3, "station_requirements": []},
            ],
        ),
    ]
    by_id = {row["id"]: row for row in stations}
    # EOD floor protects levels 1..4; level 5 only checks level 5 prereq (gen >= 1).
    assert can_set_level(by_id["stash"], 5, {"stash": 4, "gen": 1}, by_id, stash_floor=4) is True
    assert apply_level(stations, {"stash": 5, "gen": 1}, "gen", 0, stash_floor=4) == {
        "stash": 4,
        "gen": 0,
    }


# --- RF-146: list_crafts paginates before collecting/enriching on non-search path ---


def _make_crafts_parsed(count: int) -> tuple[dict, dict]:
    stations = [
        {"id": "st-0", "slug": "workbench", "name": "工作台"},
        {"id": "st-1", "slug": "medstation", "name": "医疗站"},
    ]
    crafts = []
    items_db = {}
    for idx in range(count):
        st = stations[idx % 2]
        prod_id = f"prod-{idx:04d}"
        req_a = f"mat-{idx:04d}-a"
        req_b = f"mat-{idx:04d}-b"
        reqs = [{"id": req_a, "count": 1, "found_in_raid": False}, {"id": req_b, "count": 0.5, "found_in_raid": True}]
        if idx % 5 == 0:
            reqs.append({"id": req_a, "count": 0.0, "found_in_raid": False})
        if idx % 17 != 0:
            items_db[prod_id] = {
                "name": f"产物{idx}",
                "short_name": f"P{idx}",
                "icon_link": "",
                "types": [],
                "last_low_price": 100 + idx,
            }
        items_db[req_a] = {
            "name": f"材料A{idx}",
            "short_name": f"A{idx}",
            "icon_link": "",
            "types": [],
            "last_low_price": 50,
        }
        items_db[req_b] = {
            "name": f"材料B{idx}",
            "short_name": f"B{idx}",
            "icon_link": "",
            "types": [],
            "last_low_price": 70,
        }
        crafts.append(
            {
                "id": f"craft-{idx:04d}",
                "station_id": st["id"],
                "station_slug": st["slug"],
                "station_name": st["name"],
                "level": (idx % 3) + 1,
                "duration": 60 + idx,
                "task_unlock": None,
                "required_items": reqs,
                "product_item": {"id": prod_id, "count": 1, "found_in_raid": False},
            }
        )
    return {"stations": stations, "barters": [], "crafts": crafts}, items_db


def test_list_crafts_paginates_before_enriching_and_preserves_search_semantics(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.tarkov import guides as guides_svc

    parsed, items_db = _make_crafts_parsed(101)
    seen_lookup_ids: list[set[str]] = []
    enrich_calls = {"n": 0}
    orig_enrich = guides_svc._enrich_item

    def fake_lookup(_db, item_ids):  # noqa: ANN001
        seen_lookup_ids.append(set(item_ids))
        return {k: items_db[k] for k in item_ids if k in items_db}

    def counting_enrich(req, items):  # noqa: ANN001
        enrich_calls["n"] += 1
        return orig_enrich(req, items)

    monkeypatch.setattr(guides_svc, "ensure_guides", lambda _db: None)
    monkeypatch.setattr(
        guides_svc,
        "load_parsed_guides",
        lambda _db: ("json", parsed, "2026-12-30T00:00:00", "overlay-v1"),
    )
    monkeypatch.setattr(guides_svc, "_lookup_items", fake_lookup)
    monkeypatch.setattr(guides_svc, "_enrich_item", counting_enrich)

    # Non-search last page (101 items, page_size=50 -> 1 item on page 3)
    out_last = guides_svc.list_crafts(None, page=3, page_size=50)
    assert out_last["total"] == 101
    assert out_last["craft_count"] == 101
    assert out_last["page"] == 3
    assert out_last["source"] == "json"
    assert out_last["note"] == "overlay-v1"
    assert len(out_last["items"]) == 1
    assert out_last["items"][0]["id"] == "craft-0100"
    assert len(seen_lookup_ids[-1]) == 3  # only craft-0100's 3 unique item IDs (duplicate deduped)
    assert enrich_calls["n"] == 4  # 3 required (incl. duplicate) + 1 product
    assert out_last["items"][0]["required_items"][1]["count"] == 0.5
    assert out_last["items"][0]["required_items"][2]["count"] == 0.0

    # Empty station filter
    seen_lookup_ids.clear()
    enrich_calls["n"] = 0
    out_empty = guides_svc.list_crafts(None, station="no-such-station")
    assert out_empty["total"] == 0
    assert out_empty["items"] == []
    assert enrich_calls["n"] == 0
    assert seen_lookup_ids[-1] == set()

    # Station filter by slug and id match identically
    out_slug = guides_svc.list_crafts(None, station="medstation", page=1, page_size=10)
    out_id = guides_svc.list_crafts(None, station="st-1", page=1, page_size=10)
    assert out_slug["total"] == 50
    assert out_slug["items"] == out_id["items"]

    # Missing item falls back to its id
    out_missing = guides_svc.list_crafts(None, page=1, page_size=1)
    assert out_missing["items"][0]["product_item"]["name"] == "prod-0000"

    # Search path still matches full set (item at index 100), while only enriching matched page
    seen_lookup_ids.clear()
    enrich_calls["n"] = 0
    out_search = guides_svc.list_crafts(None, q="材料B100", page=1, page_size=50)
    assert out_search["total"] == 1
    assert out_search["items"][0]["id"] == "craft-0100"
    assert len(seen_lookup_ids[-1]) == 303  # full lookup for search
    assert enrich_calls["n"] == 4  # only matched page enriched
