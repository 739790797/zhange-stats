"""地图筛选喜好与网页默认值对齐，并按账号整份保存。"""

from app.services.tarkov.map_filters import normalize_map_filters


def test_missing_fields_match_web_defaults() -> None:
    prefs = normalize_map_filters({})
    assert prefs["style"] == "svg"
    assert prefs["filterPanelOpen"] is True
    assert prefs["showLabels"] is True
    assert prefs["showQuests"] is True
    assert prefs["showLocks"] is True
    assert prefs["showPadlocks"] is False
    assert prefs["showLootContainers"] is False
    assert prefs["showLootLoose"] is False
    assert prefs["extractKinds"] == {"pmc": True, "scav": True, "shared": True, "unknown": True, "transit": True}
    assert prefs["spawnKinds"]["boss"] is True
    assert prefs["bossKinds"] == {}
    assert prefs["floorsByMap"] == {}
    assert prefs["hazardKinds"] == {}
    assert prefs["alwaysShowSnipers"] is True
    assert prefs["alwaysShowExtracts"] is False
    assert prefs["alwaysShowHazardBounds"] is False


def test_keeps_display_settings_flags() -> None:
    prefs = normalize_map_filters(
        {
            "alwaysShowSnipers": False,
            "alwaysShowExtracts": True,
            "alwaysShowHazardBounds": True,
        }
    )
    assert prefs["alwaysShowSnipers"] is False
    assert prefs["alwaysShowExtracts"] is True
    assert prefs["alwaysShowHazardBounds"] is True


def test_keeps_boss_kinds_padlocks_and_bosses_collapse() -> None:
    prefs = normalize_map_filters(
        {
            "showPadlocks": True,
            "bossKinds": {"bossBully": False, "bossKnight": True, "": False},
            "filterGroupsCollapsed": {"bosses": True, "spawns": False},
        }
    )
    assert prefs["showPadlocks"] is True
    assert prefs["bossKinds"] == {"bossBully": False, "bossKnight": True}
    assert prefs["filterGroupsCollapsed"] == {"bosses": True}


def test_keeps_per_map_floor_and_tile_style() -> None:
    prefs = normalize_map_filters(
        {
            "style": "tile",
            "floorsByMap": {"customs": "1st Floor", "factory": "", "bad": 3},
            "showLootContainers": True,
            "lootContainerKinds": {"wooden-crate": True, "": False, "x" * 80: True},
        }
    )
    assert prefs["style"] == "tile"
    assert prefs["floorsByMap"] == {"customs": "1st Floor", "factory": ""}
    assert prefs["showLootContainers"] is True
    assert prefs["lootContainerKinds"] == {"wooden-crate": True}


def test_collapsed_groups_keep_only_known_closed_ones() -> None:
    prefs = normalize_map_filters({"filterGroupsCollapsed": {"lootable": True, "extracts": False, "nope": True}})
    assert prefs["filterGroupsCollapsed"] == {"lootable": True}


def test_caps_kind_maps() -> None:
    kinds = {f"kind-{index}": True for index in range(150)}
    prefs = normalize_map_filters({"hazardKinds": kinds})
    assert len(prefs["hazardKinds"]) == 120


def test_caps_kind_maps_prefers_enabled_keys_over_false_entries() -> None:
    kinds: dict[str, bool] = {f"disabled-{index:03d}": False for index in range(130)}
    for index in range(5):
        kinds[f"enabled-{index}"] = True
    prefs = normalize_map_filters({"lootLooseKinds": kinds})
    assert len(prefs["lootLooseKinds"]) == 120
    for index in range(5):
        assert prefs["lootLooseKinds"][f"enabled-{index}"] is True
