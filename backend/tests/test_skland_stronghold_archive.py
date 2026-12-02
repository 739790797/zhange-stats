from __future__ import annotations

import gzip
import hashlib
from datetime import datetime, timedelta

from app.models.arknights_stronghold import StrongholdVersion
from app.services.skland import stronghold_catalog_archive as archive
from app.services.skland.stronghold_diary_effects import diary_effects
from app.services.skland.stronghold_resources import save_game_catalog


def _version():
    return StrongholdVersion(season_id="activity-a", version_id="version-a", label="测试", catalog={}, assets={})


def test_archives_share_one_compressed_file_for_identical_catalogs(tmp_path, monkeypatch):
    monkeypatch.setattr(archive, "resolve_install_dir", lambda: tmp_path)
    original = {"bond": {"old": {"description": "旧效果" * 100}}}
    updated = {"bond": {"new": {"description": "新效果" * 100}}}
    start = datetime(2026, 11, 23, 12)
    for version_id in ("version-a", "version-b"):
        version = _version()
        version.version_id = version_id
        save_game_catalog(version, original, start)
        save_game_catalog(version, original, start + timedelta(hours=1))
        save_game_catalog(version, updated, start + timedelta(hours=2))
        assert archive.catalog_for_battle(version, start, start + timedelta(hours=3)) == {"game": original}
    (path,) = (tmp_path / "data/runtime/stronghold/catalogs").glob("*.json.gz")
    decoded = gzip.decompress(path.read_bytes())
    assert path.name == f"{hashlib.sha256(decoded).hexdigest()}.json.gz"
    assert path.stat().st_size < len(decoded)


def test_archive_failure_preserves_the_previous_catalog(monkeypatch):
    version = _version()
    original = {"bond": {"old": {"description": "旧效果"}}}
    start = datetime(2026, 11, 23, 12)
    save_game_catalog(version, original, start)
    previous = version.catalog_history

    def fail(*_args):
        raise PermissionError("archive not writable")

    monkeypatch.setattr(archive, "archive_catalog", fail)
    save_game_catalog(version, {"bond": {"new": {"description": "新效果"}}}, start + timedelta(hours=2))
    assert version.catalog == {"game": original} and version.catalog_history == previous


def test_v31_old_battle_never_uses_the_new_catalog(tmp_path, monkeypatch):
    monkeypatch.setattr(archive, "resolve_install_dir", lambda: tmp_path)
    version = StrongholdVersion(season_id="act3autochess", version_id="V3_1", label="规程", catalog={}, assets={})
    old_bond = {"bond": {"iberiaShip": {"operators": [{"id": "irene"}]}}}
    new_bond = {"bond": {"preciShip": {"operators": [{"id": "irene"}]}}}
    monkeypatch.setattr(archive, "_old_v31_game", lambda catalog: catalog == old_bond)
    before = datetime(2026, 12, 2, 5)
    after = datetime(2026, 12, 2, 13)
    save_game_catalog(version, old_bond, before)
    save_game_catalog(version, new_bond, before)  # Early game data from the predownload.
    assert archive.catalog_for_battle(version, before, before) == {"game": old_bond}
    assert archive.catalog_for_battle(version, after, after) == {}
    save_game_catalog(version, new_bond, after)
    save_game_catalog(version, old_bond, after + timedelta(hours=1))
    assert archive.catalog_for_battle(version, before, after) == {"game": old_bond}
    assert archive.catalog_for_battle(version, after, after) == {"game": new_bond}
    assert archive.catalog_for_battle(version, None, after) == {}


def test_v31_affiliations_survive_upgrade_without_an_install_archive(tmp_path, monkeypatch):
    monkeypatch.setattr(archive, "_directory", lambda: tmp_path)
    version = StrongholdVersion(
        season_id="act3autochess",
        version_id="V3_1",
        label="规程",
        catalog={"game": {"bond": {"new": {"description": "维护后效果"}}}},
        assets={},
    )
    before = datetime(2026, 12, 2, 5)
    after = datetime(2026, 12, 2, 13)
    archive.remember_catalog(version, "official", {"strategy": {"band_pith": {"description": "优等生效果"}}}, before)
    snapshot = archive.snapshot_for_battle(version, before, after)
    iberia = snapshot.catalog["game"]["bond"]["iberiaShip"]
    assert "char_4009_irene" in {operator["char_id"] for operator in iberia["operators"]}
    assert "description" not in iberia
    assert "new" not in snapshot.catalog["game"]["bond"]
    (period,) = archive.catalog_periods(version, before, before + timedelta(minutes=30))
    assert period.snapshot == snapshot and not period.complete
    effects = diary_effects(version, [period])
    strategy = effects["strategy"]["band_pith"]
    assert not strategy.has_gap and not strategy.versions[0].partial
    bond = effects["bond"]["iberiaShip"]
    assert bond.has_gap and bond.versions[0].partial


def test_legacy_catalog_is_saved_before_its_first_refresh(tmp_path, monkeypatch):
    monkeypatch.setattr(archive, "resolve_install_dir", lambda: tmp_path)
    original = {"bond": {"old": {"description": "旧效果"}}}
    updated = {"bond": {"new": {"description": "新效果"}}}
    start = datetime(2026, 11, 23, 12)
    effective = start + timedelta(hours=2)
    refreshed = start + timedelta(hours=4)

    for has_effective_time in (False, True):
        version = _version()
        version.starts_at = start
        version.catalog = {"game": original}
        metadata = {"startTime": effective.isoformat()} if has_effective_time else None
        save_game_catalog(version, updated, refreshed, metadata)
        (legacy, current) = version.catalog_history["game"]
        assert (tmp_path / "data/runtime/stronghold/catalogs" / f"{legacy['digest']}.json.gz").is_file()
        assert current["from"] == (effective if has_effective_time else refreshed).isoformat()
        expected = {"game": original} if has_effective_time else {}
        assert archive.catalog_for_battle(version, start, effective) == expected
        current_stamp = archive.CatalogRevision(effective if has_effective_time else refreshed, not has_effective_time)
        assert archive.current_catalog_revision(version) == current_stamp
        assert archive.snapshot_for_battle(version, refreshed, refreshed) == ({"game": updated}, current_stamp)


def test_legacy_snapshot_only_uses_resources_after_the_version_started():
    version = _version()
    version.starts_at = start = datetime(2026, 11, 23, 12)
    version.catalog = {"game": {"bond": {"a": {"description": "本版效果"}}}}

    earlier = start - timedelta(seconds=1)
    assert archive.snapshot_for_battle(version, earlier, earlier) == ({}, None)
    assert archive.snapshot_for_battle(version, start, start) == (version.catalog, archive.CatalogRevision(start))


def test_missing_archive_breaks_equal_content_runs(tmp_path, monkeypatch):
    monkeypatch.setattr(archive, "_directory", lambda: tmp_path)
    row = _version()
    row.starts_at = start = datetime(2026, 11, 23, 12)
    middle, last = start + timedelta(hours=1), start + timedelta(hours=2)
    original = {"strategy": {"a": {"name": "策略", "description": "相同的前后效果"}}}
    changed = {"strategy": {"a": {"name": "策略", "description": "遗失的中间效果"}}}
    archive.remember_catalog(row, "game", original, start)
    archive.remember_catalog(row, "game", changed, middle, period_start=middle)
    archive.remember_catalog(row, "game", original, last, period_start=last)
    archive._archive_path(row.catalog_history["game"][1]["digest"]).write_bytes(b"unreadable")

    periods = list(archive.catalog_periods(row, start, last + timedelta(hours=1)))
    assert [period.complete for period in periods] == [True, False, True]
    history = diary_effects(row, periods)["strategy"]["a"]
    assert history.has_gap and not history.older_count
    assert [item.description for item in history.versions] == ["相同的前后效果"] * 2
    assert [item.revision_at.hour for item in history.versions] == [14, 12]


def test_effect_gaps_are_specific_to_available_details_even_with_a_missing_source(tmp_path, monkeypatch):
    monkeypatch.setattr(archive, "_directory", lambda: tmp_path)
    row = _version()
    row.starts_at = datetime(2026, 11, 8, 16)
    before = datetime(2026, 12, 1)
    refresh = before + timedelta(hours=9)
    game = {
        "strategy": {"stable": {"description": "同一策略"}},
        "bond": {
            "known_empty": {"description": "空名单", "operators": []},
            "not_shown": {"description": "不显示名单", "show_operators": False},
            "unarchived_roster": {"description": "只有说明"},
            "unarchived_description": {"operators": []},
        },
    }
    archive.remember_catalog(row, "game", game, row.starts_at)
    archive.remember_catalog(row, "official", {"strategy": {"removed": {"description": "旧策略"}}}, row.starts_at)
    archive.remember_catalog(
        row, "official", {"strategy": {"replacement": {"description": "新策略"}}}, refresh, period_start=refresh
    )
    archive._archive_path(row.catalog_history["official"][0]["digest"]).unlink()

    periods = list(archive.catalog_periods(row, before, refresh + timedelta(hours=1)))
    assert [period.complete for period in periods] == [False, True]
    effects = diary_effects(row, periods)
    for effect in (effects["strategy"]["stable"], effects["bond"]["known_empty"], effects["bond"]["not_shown"]):
        assert not effect.has_gap and not effect.older_count
        (card,) = effect.versions
        assert not card.partial and card.resource_revision.day == refresh.date()

    for key in ("unarchived_roster", "unarchived_description"):
        effect = effects["bond"][key]
        assert effect.has_gap and effect.versions[0].partial

    replacement = effects["strategy"]["replacement"]
    assert replacement.has_gap and not replacement.versions[0].partial


def test_missing_source_does_not_relabel_older_fallback_as_the_next_effect(tmp_path, monkeypatch):
    monkeypatch.setattr(archive, "_directory", lambda: tmp_path)
    row = _version()
    before = datetime(2026, 12, 1)
    row.starts_at = opening = before - timedelta(days=1)
    seen = before + timedelta(hours=8)
    after = seen + timedelta(hours=4)
    archive.remember_catalog(
        row, "game", {"strategy": {"a": {"description": "游戏表文本"}, "b": {"description": "相同效果"}}}, opening
    )
    archive.remember_catalog(row, "official", {"strategy": {"a": {"description": "前一天的文本"}}}, opening)
    initial = {"strategy": {"a": {"description": "森空岛文本"}, "b": {"description": "相同效果"}}}
    archive.remember_catalog(row, "official", initial, before, period_start=before)
    archive.remember_catalog(row, "official", initial, seen)
    archive.remember_catalog(row, "official", {"strategy": {"a": {"description": "新文本"}}}, after)

    history = diary_effects(row, archive.catalog_periods(row, before, after))["strategy"]
    effect = history["a"]
    assert effect.has_gap
    (card,) = effect.versions
    assert card.description == "森空岛文本" and card.revision_at.date() == before.date()
    effect = history["b"]
    assert not effect.has_gap
    (card,) = effect.versions
    assert card.description == "相同效果" and card.revision_at.date() == before.date()
