from copy import deepcopy
from datetime import datetime, timedelta

import pytest

from app.models.arknights_stronghold import StrongholdVersion
from app.services.skland import stronghold_catalog_archive as archive
from app.services.skland.stronghold_changelog import collect_changelog
from app.services.skland.stronghold_resources import _game_catalog, save_game_catalog

START = datetime(2026, 12, 2, 13)


@pytest.fixture
def catalog(tmp_path, monkeypatch):
    monkeypatch.setattr(archive, "_directory", lambda: tmp_path)
    return {
        "strategy": {
            "a": {"name": "策略甲", "description": "每回合\n获得资金", "initial_hp": 24},
            "b": {"name": "策略乙", "description": "恢复生命值", "initial_hp": 21},
        },
        "bond": {
            "a": {
                "name": "盟约甲",
                "operators": [
                    {"id": "a", "char_id": "char_a", "name": "棋子甲"},
                    {"id": "b", "char_id": "char_b", "name": "棋子乙"},
                ],
            }
        },
        "operator": {
            "a": {"name": "棋子甲", "primary_char_id": "char_a", "is_elite": False, "traits": ["x", "y"]},
            "b": {"name": "棋子乙", "primary_char_id": "char_b", "is_elite": False, "traits": []},
        },
        "trait": {"x": {"name": "特质甲", "description": "增益"}, "y": {"name": "特质乙"}},
    }


def _version(activity="s1", version="v1"):
    return StrongholdVersion(season_id=activity, version_id=version, label="测试", catalog={}, assets={})


def _logs(row):
    return [revision["changelog"] for revision in row.catalog_history["game"] if revision.get("changelog")]


def test_changelog_ignores_text_formatting_and_list_order_then_records_semantic_changes(catalog):
    row = _version()
    save_game_catalog(row, catalog, START)
    assert _logs(row) == []
    reflow = deepcopy(catalog)
    reflow["strategy"]["a"]["description"] = "每回合   获得资金"
    reflow["bond"]["a"]["operators"].reverse()
    reflow["operator"]["a"]["traits"].reverse()
    save_game_catalog(row, reflow, START + timedelta(hours=1))
    assert _logs(row) == []

    changed = deepcopy(reflow)
    changed["strategy"]["a"]["initial_hp"] = 18
    changed["strategy"]["c"] = {"name": "策略丙", "initial_hp": 16}
    del changed["strategy"]["b"]
    changed["bond"]["a"]["operators"].pop(0)
    changed["operator"]["b"]["traits"] = ["y"]
    changed["trait"]["x"]["description"] = "持续增益"
    save_game_catalog(row, changed, START + timedelta(hours=2))
    save_game_catalog(row, deepcopy(changed), START + timedelta(hours=3))
    (entry,) = _logs(row)
    assert entry["collected_at"] == (START + timedelta(hours=2)).isoformat()
    assert [(item["category"], item["item_id"], item["kind"]) for item in entry["changes"]] == [
        ("strategy", "a", "modified"),
        ("strategy", "b", "removed"),
        ("strategy", "c", "added"),
        ("bond", "a", "modified"),
        ("operator", "b", "modified"),
        ("trait", "x", "modified"),
    ]
    assert entry["changes"][3]["fields"] == [{"field": "members", "before": ["棋子甲", "棋子乙"], "after": ["棋子甲"]}]
    assert entry["changes"][4]["fields"] == [{"field": "traits", "before": [], "after": ["特质乙"]}]


def test_unresolved_bond_member_does_not_publish_a_removal(catalog):
    def project(member_ids):
        return _game_catalog(
            {},
            {
                "bondInfoDict": {"a": {"bondId": "a", "chessIdList": member_ids}},
                "charShopChessDatas": {"a": {"charId": "char_a"}, "b": {"charId": "char_b"}},
                "charChessDataDict": {key: {"isGolden": False, "garrisonIds": []} for key in ("a", "b")},
            },
            {"char_a": {"name": "棋子甲"}, "char_b": {"name": "棋子乙"}},
            {},
            {},
            {},
            {},
        )["bond"]

    row = _version()
    catalog["bond"] = project(["a", "b"])
    save_game_catalog(row, catalog, START)
    save_game_catalog(row, {**catalog, "bond": project(["a", "unknown"])}, START + timedelta(hours=1))
    assert row.catalog["game"] == catalog
    assert _logs(row) == []

    save_game_catalog(row, {**catalog, "bond": project(["a"])}, START + timedelta(hours=2))
    (entry,) = _logs(row)
    (change,) = entry["changes"]
    assert change["fields"] == [{"field": "members", "before": ["棋子甲", "棋子乙"], "after": ["棋子甲"]}]


def test_failed_archive_keeps_published_log_and_retries_the_same_change(catalog, monkeypatch):
    row = _version()
    save_game_catalog(row, catalog, START)
    changed = deepcopy(catalog)
    changed["strategy"]["a"]["initial_hp"] = 18
    save_game_catalog(row, changed, START + timedelta(hours=1))
    intermediate_log = deepcopy(_logs(row))

    def fail(_):
        raise PermissionError("archive not writable")

    with monkeypatch.context() as context:
        context.setattr(archive, "_archive", fail)
        save_game_catalog(row, catalog, START + timedelta(hours=2))
        assert row.catalog["game"] == changed
        assert _logs(row) == intermediate_log
    save_game_catalog(row, catalog, START + timedelta(hours=3))
    first, second = _logs(row)
    assert [first] == intermediate_log
    assert second["changes"][0]["fields"] == [{"field": "initial_hp", "before": 18, "after": 24}]


def test_cleared_description_is_a_change_and_missing_legacy_field_is_unknown(catalog):
    row = _version()
    save_game_catalog(row, catalog, START)
    changed = deepcopy(catalog)
    changed["strategy"]["a"]["description"] = None
    del changed["strategy"]["b"]["description"]
    save_game_catalog(row, changed, START + timedelta(hours=1))
    (entry,) = _logs(row)
    (change,) = entry["changes"]
    assert change["item_id"] == "a"
    assert change["fields"] == [{"field": "description", "before": "每回合\n获得资金", "after": None}]


def test_frozen_catalog_enrichment_does_not_publish_a_legacy_partial_revision(catalog):
    row = _version()
    row.ends_at = START + timedelta(hours=3)
    save_game_catalog(row, catalog, START)
    changed = deepcopy(catalog)
    changed["strategy"]["a"]["initial_hp"] = 23
    save_game_catalog(row, changed, START + timedelta(hours=1))
    published = deepcopy(_logs(row))

    partial = deepcopy(changed)
    partial["strategy"]["a"]["initial_hp"] = 18
    del partial["trait"]
    archive.remember_catalog(row, "game", partial, START + timedelta(hours=2))
    save_game_catalog(row, catalog, START + timedelta(hours=4))
    assert row.catalog["game"]["trait"] == catalog["trait"]
    assert row.catalog["game"]["strategy"]["a"]["initial_hp"] == 18
    collect_changelog(row)
    assert _logs(row) == published


def test_missing_historical_snapshot_does_not_bridge_the_gap(catalog, monkeypatch, tmp_path):
    row = _version()
    changed = deepcopy(catalog)
    changed["strategy"]["a"]["initial_hp"] = 18
    later = deepcopy(changed)
    later["strategy"]["a"]["initial_hp"] = 17
    for hour, value in enumerate((catalog, changed, later)):
        archive.remember_catalog(row, "game", value, START + timedelta(hours=hour))
    missing = row.catalog_history["game"][1]["digest"]
    path = tmp_path / "catalogs" / f"{missing}.json.gz"
    contents = path.read_bytes()
    path.write_bytes(b"corrupt")

    collect_changelog(row)
    assert _logs(row) == []
    path.write_bytes(contents)
    collect_changelog(row)
    first, second = _logs(row)
    assert first["changes"][0]["fields"][0]["after"] == 18
    assert second["changes"][0]["fields"][0]["before"] == 18


def test_first_v31_revision_can_compare_with_the_sealed_baseline(catalog, monkeypatch):
    row = _version("act3autochess", "V3_1")
    changed = deepcopy(catalog)
    changed["strategy"]["a"]["initial_hp"] = 18
    monkeypatch.setattr("app.services.skland.stronghold_changelog.sealed_game_baseline", lambda _: catalog)
    save_game_catalog(row, changed, START - timedelta(hours=2))
    assert not row.catalog
    save_game_catalog(row, changed, START)
    (entry,) = _logs(row)
    assert entry["changes"][0]["fields"] == [{"field": "initial_hp", "before": 24, "after": 18}]


def test_legacy_backfill_uses_observation_time_when_known(catalog):
    row = _version()
    earlier = deepcopy(catalog)
    earlier["strategy"]["a"]["initial_hp"] = 18
    archive.remember_catalog(row, "game", earlier, START)
    archive.remember_catalog(row, "game", catalog, START + timedelta(hours=1))
    current = row.catalog_history["game"][-1]
    current.pop("first_seen")  # Simulate an install from before first-collection times were recorded.
    archive.remember_catalog(row, "game", catalog, START + timedelta(hours=2))
    collect_changelog(row)
    (entry,) = _logs(row)
    assert entry["collected_at"] == (START + timedelta(hours=1)).isoformat()
