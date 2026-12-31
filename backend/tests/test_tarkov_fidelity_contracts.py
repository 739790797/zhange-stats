"""逃离塔科夫上游数据保真契约测试矩阵（纯离线、零网络）。

覆盖：
1. 底图缩略图单一事实源（后端 maps._thumb_url 与前端 tarkov-dev-maps.json 双向一致）。
2. maps.py 保真不变量：原始门锁坐标不吸附篡改、跨图门锁不删除、撤离点开关与独立 ID 不静默裁剪、
   变体图不伪造阵营、HUB_SKIP / VARIANT_PARENT 显式边界、未知字段不破坏解析。
3. key_packs.py 保真不变量：跨图钥匙在每张图完整保留、未知字段不影响分组。
4. scripts/common/tarkov_assets_sync.py 离线同步/漂移/探活判定纯函数。
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from typing import Any

from app.services.tarkov import key_packs, maps

REPO_ROOT = Path(__file__).resolve().parents[2]
MAPS_JSON_PATH = REPO_ROOT / "frontend" / "src" / "features" / "guides" / "tarkov" / "data" / "tarkov-dev-maps.json"
SYNC_SCRIPT_PATH = REPO_ROOT / "scripts" / "common" / "tarkov_assets_sync.py"


def _load_sync_module() -> Any:
    spec = importlib.util.spec_from_file_location("tarkov_assets_sync", SYNC_SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_backend_thumbs_match_tarkov_dev_maps_json_single_source_of_truth() -> None:
    groups = json.loads(MAPS_JSON_PATH.read_text(encoding="utf-8"))
    expected = maps.derive_map_thumbs_from_config(groups)
    assert len(expected) >= 13

    for group in groups:
        slug = str(group.get("normalizedName") or "").strip().lower()
        interactive = next(
            (m for m in (group.get("maps") or []) if isinstance(m, dict) and m.get("projection") == "interactive"),
            None,
        )
        if interactive is None:
            assert maps._thumb_url(slug) == ""
            continue
        expected_url = maps.derive_interactive_map_thumb(interactive)
        assert expected_url
        assert maps._thumb_url(slug) == expected_url
        for alt in interactive.get("altMaps") or []:
            alt_slug = str(alt or "").strip().lower()
            if alt_slug:
                assert maps._thumb_url(alt_slug) == expected_url

    for variant, parent in maps.VARIANT_PARENT.items():
        assert maps._thumb_url(variant) == maps._thumb_url(parent)

    for no_thumb in ("end-of-the-line", "openworld", "transits", "future-unreleased-map"):
        assert maps._thumb_url(no_thumb) == ""


def test_maps_fidelity_invariants_and_hub_skip_boundaries() -> None:
    orig_lock_coords = {"x": 12.345, "y": 2.5, "z": -67.89}
    payload = {
        "maps": {
            "factory": {
                "id": "map-factory",
                "normalizedName": "factory",
                "name": "Factory",
                "unknownFutureField": {"nested": [1, 2, 3]},
                "switches": [
                    {"id": "sw-1", "name": "Power Switch", "position": {"x": 1, "y": 0, "z": 2}, "extraFlag": True}
                ],
                "extracts": [
                    {
                        "id": "ext-1",
                        "name": "Gate 3",
                        "faction": "pmc",
                        "position": {"x": 10, "y": 0, "z": 20},
                        "switches": ["sw-1"],
                        "extraExtractMeta": "ignored-safely",
                    },
                    {
                        "id": "ext-2",
                        "name": "Gate 3",
                        "faction": "pmc",
                        "position": {"x": 15, "y": 0, "z": 25},
                    },
                ],
                "locks": [
                    {
                        "id": "lock-factory-exit",
                        "key": maps.FACTORY_EXIT_KEY_ID,
                        "lockType": "door",
                        "position": dict(orig_lock_coords),
                        "unknownLockField": 42,
                    }
                ],
            },
            "lighthouse": {
                "id": "map-lighthouse",
                "normalizedName": "lighthouse",
                "name": "Lighthouse",
                "locks": [
                    {
                        "id": "lock-lh-exit-key",
                        "key": maps.FACTORY_EXIT_KEY_ID,
                        "lockType": "container",
                        "position": {"x": 99.1, "y": 4.2, "z": -12.3},
                    }
                ],
            },
            "night-factory": {
                "id": "map-night-factory",
                "normalizedName": "night-factory",
                "name": "Night Factory",
                "extracts": [
                    {
                        "id": "nf-ext-1",
                        "name": "Gate 3",
                        "faction": None,
                        "position": {"x": 10, "y": 0, "z": 20},
                    }
                ],
            },
            "openworld": {
                "id": "map-openworld",
                "normalizedName": "openworld",
                "name": "Open World",
            },
            "ground-zero-tutorial": {
                "id": "map-gz-tut",
                "normalizedName": "ground-zero-tutorial",
                "name": "Ground Zero Tutorial",
            },
        },
        "mobs": {},
        "locale": {},
    }

    rows = maps.parse_map_rows(payload, loot_loose=False, loot_containers=False)
    by_slug = {row["slug"]: row for row in rows}

    # 1. 门锁原始坐标绝不被吸附篡改
    factory_lock = by_slug["factory"]["locks"][0]
    assert factory_lock["x"] == orig_lock_coords["x"]
    assert factory_lock["y"] == orig_lock_coords["y"]
    assert factory_lock["z"] == orig_lock_coords["z"]

    # 2. 跨图门锁（如工厂紧急出口钥匙在灯塔）绝不被静默删除
    assert len(by_slug["lighthouse"]["locks"]) == 1
    assert by_slug["lighthouse"]["locks"][0]["key_id"] == maps.FACTORY_EXIT_KEY_ID
    lock_maps = maps.collect_key_lock_maps(payload, maps.FACTORY_EXIT_KEY_ID)
    assert {entry["slug"] for entry in lock_maps} == {"factory", "lighthouse"}

    # 3. 撤离点开关与不同 ID 撤离点完整保留
    factory_extracts = by_slug["factory"]["extracts"]
    assert {ext["id"] for ext in factory_extracts} == {"ext-1", "ext-2"}
    ext1 = next(ext for ext in factory_extracts if ext["id"] == "ext-1")
    assert [sw["id"] for sw in ext1["switches"]] == ["sw-1"]

    # 4. 变体图缺失阵营保留 "—"，不从母图伪造
    nf_ext = by_slug["night-factory"]["extracts"][0]
    assert nf_ext["faction"] == "—"

    # 5. HUB_SKIP / VARIANT_PARENT 边界明确：parse_map_rows 保留直查能力，Hub 列表过滤它们
    assert "openworld" in by_slug
    assert "ground-zero-tutorial" in by_slug
    assert by_slug["night-factory"]["parent_slug"] == "factory"
    hub_slugs = {row["slug"] for row in rows if row["slug"] not in maps.HUB_SKIP and not row["parent_slug"]}
    assert hub_slugs == {"factory", "lighthouse"}


def test_key_packs_fidelity_keeps_cross_map_locks_and_tolerates_unknown_fields() -> None:
    map_rows = [
        {
            "normalizedName": "factory",
            "name": "工厂",
            "locks": [
                {
                    "key": {"id": maps.FACTORY_EXIT_KEY_ID, "name": "Factory Exit Key"},
                    "lockType": "door",
                    "needsPower": False,
                    "futureField": "keep-calm",
                }
            ],
            "accessKeys": [],
            "extraMapProp": {"v": 1},
        },
        {
            "normalizedName": "lighthouse",
            "name": "灯塔",
            "locks": [
                {
                    "key": {"id": maps.FACTORY_EXIT_KEY_ID, "name": "Factory Exit Key"},
                    "lockType": "container",
                    "needsPower": False,
                }
            ],
            "accessKeys": [],
        },
    ]
    out = key_packs.group_key_packs(map_rows, [])
    by_slug = {pack["slug"]: {k["id"] for k in pack["keys"]} for pack in out["maps"]}
    assert maps.FACTORY_EXIT_KEY_ID in by_slug["factory"]
    assert maps.FACTORY_EXIT_KEY_ID in by_slug["lighthouse"]
    assert out["unbound"] == []


def test_tarkov_assets_sync_script_offline_contracts() -> None:
    mod = _load_sync_module()

    # 1. 本地仓库 tarkov-dev-maps.json 与 FLOOR_ZH 离线校验必须全绿
    groups = json.loads(MAPS_JSON_PATH.read_text(encoding="utf-8"))
    floor_keys = mod.extract_floor_zh_keys(mod.MAP_IMAGES_TS_PATH.read_text(encoding="utf-8"))
    assert len(floor_keys) >= 30
    assert mod.validate_local_maps_config(groups, floor_keys) == []

    # 2. 结构化变更摘要能捕获新增/移除地图、字段变化与未翻译楼层
    old_sample = [
        {
            "normalizedName": "customs",
            "maps": [
                {
                    "projection": "interactive",
                    "tilePath": "https://assets.tarkov.dev/old/{z}/{x}/{y}.png",
                    "bounds": [[0, 0], [100, 100]],
                    "layers": [{"name": "1st Floor", "tilePath": "https://assets.tarkov.dev/old/1/{z}/{x}/{y}.png"}],
                }
            ],
        },
        {"normalizedName": "removed-map", "maps": []},
    ]
    new_sample = [
        {
            "normalizedName": "customs",
            "maps": [
                {
                    "projection": "interactive",
                    "tilePath": "https://assets.tarkov.dev/new/{z}/{x}/{y}.png",
                    "bounds": [[0, 0], [120, 120]],
                    "heightRange": [-5, 10],
                    "layers": [
                        {"name": "1st Floor", "tilePath": "https://assets.tarkov.dev/new/1/{z}/{x}/{y}.png"},
                        {"name": "Untranslated Attic", "tilePath": "https://assets.tarkov.dev/new/2/{z}/{x}/{y}.png"},
                    ],
                }
            ],
        },
        {"normalizedName": "brand-new-map", "maps": []},
    ]
    diff = mod.summarize_maps_diff(old_sample, new_sample, floor_keys)
    assert diff["added_maps"] == ["brand-new-map"]
    assert diff["removed_maps"] == ["removed-map"]
    assert "customs" in diff["changed_maps"]
    assert any("tilePath:" in line for line in diff["changed_maps"]["customs"])
    assert any("heightRange:" in line for line in diff["changed_maps"]["customs"])
    assert diff["untranslated_floors"] == ["Untranslated Attic"]

    # 3. dump 比对能暴露缺底图的新地图与正确识别变体/跳过项
    dump = {
        "data": {
            "maps": {
                "1": {"normalizedName": "factory"},
                "2": {"normalizedName": "night-factory"},
                "3": {"normalizedName": "ground-zero-tutorial"},
                "4": {"normalizedName": "end-of-the-line"},
            }
        }
    }
    dump_diff = mod.diff_dump_against_maps_json(dump, groups)
    assert "factory" in dump_diff["covered_maps"]
    assert "night-factory" in dump_diff["covered_variants"]
    assert dump_diff["skipped_dump_maps"] == ["ground-zero-tutorial"]
    assert dump_diff["missing_basemap_maps"] == ["end-of-the-line"]

    # 4. 探活响应校验：通过真 PNG/SVG，拦截 404 与 text/html 软 404
    assert mod.validate_live_response("https://x/0/0/0.png", 200, "image/png", b"\x89PNG\r\n", "tile")[0] is True
    assert (
        mod.validate_live_response("https://x/Map.svg", 200, "image/svg+xml; charset=utf-8", b"<svg>", "svg")[0] is True
    )
    assert mod.validate_live_response("https://x/0/0/0.png", 404, "text/html", b"<html>404</html>", "tile")[0] is False
    assert (
        mod.validate_live_response("https://x/0/0/0.png", 200, "text/html; charset=utf-8", b"<!doctype html>", "tile")[
            0
        ]
        is False
    )
    assert (
        mod.validate_live_response("https://x/Map.svg", 200, "text/html", b"<html>not found</html>", "svg")[0] is False
    )


def test_tarkov_assets_sync_marker_drift_audit_detects_new_upstream_types() -> None:
    mod = _load_sync_module()

    container_icons = mod.extract_container_icon_keys(mod.MAP_MARKERS_TS_PATH.read_text(encoding="utf-8"))
    handbook_roots = mod.extract_handbook_root_ids(mod.ITEM_TYPES_TS_PATH.read_text(encoding="utf-8"))
    loose_order = mod.extract_loose_kind_order_ids(mod.MAP_LOOT_LOOSE_TS_PATH.read_text(encoding="utf-8"))

    assert "weapon-box" in container_icons
    assert "6a35427afc3f27b15905a876" in handbook_roots
    assert "6564b96a189fe36f356d177c" not in handbook_roots
    assert "6a35427afc3f27b15905a876" in loose_order

    maps_dump = {
        "data": {
            "lootContainers": {
                "c1": {"id": "c1", "normalizedName": "weapon-box"},
                "c2": {"id": "c2", "normalizedName": "future-alien-crate"},
            },
            "maps": {
                "customs": {
                    "normalizedName": "customs",
                    "futureZiplines": [{"id": "z1"}],
                    "extracts": [{"faction": "pmc"}, {"faction": "secret-coop"}],
                    "hazards": [{"hazardType": "minefield"}, {"hazardType": "radiation"}],
                    "locks": [{"lockType": "door"}, {"lockType": "biometric"}],
                    "switches": [{"activates": [{"operation": "Unlock"}, {"operation": "Detonate"}]}],
                    "spawns": [
                        {"categories": ["player"], "sides": ["pmc"]},
                        {"categories": ["boss"], "sides": ["scav"]},
                        {"categories": ["season02untar"], "sides": ["scav"]},
                    ],
                    "lootContainers": [{"lootContainer": "c1"}, {"lootContainer": "c2"}],
                    "lootLoose": [{"items": ["item-season", "item-new-root"]}],
                }
            },
        }
    }
    items_dump = {
        "data": {
            "handbookCategories": {
                "6a35427afc3f27b15905a876": {
                    "id": "6a35427afc3f27b15905a876",
                    "normalizedName": "battle-pass-documents",
                    "parent": None,
                },
                "777777777777777777777777": {
                    "id": "777777777777777777777777",
                    "normalizedName": "secret-extraction-items",
                    "parent": None,
                },
            },
            "items": {
                "item-season": {"handbookCategories": ["6a35427afc3f27b15905a876"]},
                "item-new-root": {"handbookCategories": ["777777777777777777777777"]},
            },
        },
        "locale": {
            "6a35427afc3f27b15905a876": "[!] Battle Pass 文件",
            "777777777777777777777777": "隐藏撤离点物品 [!]",
        },
    }

    drift = mod.audit_tarkov_marker_drift(
        maps_dump,
        items_dump,
        known_container_icons=container_icons,
        known_handbook_root_ids={"6a35427afc3f27b15905a876", "deadbeef0000000000000000"},
        known_loose_order_ids=loose_order,
    )
    assert drift["unknown_map_fields"] == ["futureZiplines"]
    assert drift["unmapped_container_icons"] == ["future-alien-crate"]
    assert drift["unclassified_spawn_categories"] == ["season02untar"]
    assert drift["unknown_extract_factions"] == ["secret-coop"]
    assert drift["unknown_hazard_types"] == ["radiation"]
    assert drift["unknown_lock_types"] == ["biometric"]
    assert drift["unknown_switch_operations"] == ["detonate"]
    assert drift["uncovered_loose_handbook_kinds"] == ["777777777777777777777777 (隐藏撤离点物品 [!])"]
    assert drift["missing_upstream_handbook_roots"] == ["777777777777777777777777 (隐藏撤离点物品 [!])"]
    assert drift["stale_local_handbook_roots"] == ["deadbeef0000000000000000"]
