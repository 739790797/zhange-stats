from __future__ import annotations

import json
from contextlib import nullcontext
from datetime import date, datetime
from types import SimpleNamespace

import pytest

from app.core.timeutil import ensure
from app.services.skland import arknights_operator_resources as resources
from app.services.skland import arknights_releases as releases
from app.services.upstream_repos import REPO_ARKNIGHTS

_MAY = "char_133_mm"
_PATCH = "char_1001_amiya2"


def _character():
    return {
        "appellation": "May",
        "displayNumber": "VC01",
        "subProfessionId": "fastshot",
        "profession": "SNIPER",
        "position": "RANGED",
        "description": "优先攻击<@ba.kw>空中单位</><br>进行索敌",
        "nationId": "victoria",
        "groupId": "victoria",
        "teamId": "unknown",
        "tagList": ["输出", "减速", "输出"],
        "phases": [
            {"maxLevel": 45, "attributesKeyFrames": [{"level": 45, "data": {"maxHp": 900}}]},
            {},
            {
                "maxLevel": 70,
                "attributesKeyFrames": [
                    {"level": 1, "data": {"maxHp": 1400}},
                    {
                        "level": 70,
                        "data": {
                            "maxHp": 1620,
                            "atk": 487,
                            "def": 123,
                            "magicResistance": 0,
                            "respawnTime": 70,
                            "cost": 13,
                            "blockCnt": 1,
                            "baseAttackTime": 1.05,
                        },
                    },
                ],
            },
        ],
        "skills": [{"skillId": "skchr_may_2"}, {"skillId": "unknown"}],
    }


@pytest.fixture
def tables(tmp_path, monkeypatch):
    def path_for(repo_id, relative):
        assert repo_id == REPO_ARKNIGHTS
        return tmp_path / relative

    def write_table(name, data):
        path = tmp_path / "zh_CN/gamedata/excel" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    monkeypatch.setattr(resources, "resolve_repo_file", path_for)
    monkeypatch.setattr(resources, "repo_read_lock", lambda *_: nullcontext())
    return write_table


def test_local_tables_project_highest_phase_stats_and_explicit_forms(tables):
    character = _character()
    tables("character_table.json", {_MAY: character, "char_token": {**character, "isNotObtainable": True}})
    tables(
        "char_patch_table.json", {"patchChars": {_PATCH: {**character, "profession": "WARRIOR", "position": "MELEE"}}}
    )
    tables("uniequip_table.json", {"subProfDict": {"fastshot": {"subProfessionName": "速射手"}}})
    tables("handbook_team_table.json", {"victoria": {"powerName": "维多利亚"}})
    tables("skill_table.json", {"skchr_may_2": {"iconId": "shared[1]", "levels": [{"name": "束缚电击"}]}})

    references = resources.load_operator_references()
    assert set(references) == {_MAY, _PATCH}
    may = references[_MAY]
    assert (may.appellation, may.code, may.branch, may.position) == ("May", "VC01", "速射手", "RANGED")
    assert may.trait == "优先攻击空中单位 进行索敌"
    assert may.affiliations == ["维多利亚"]
    assert may.tags == ["输出", "减速"]
    assert may.max_levels == [45, None, 70]
    assert may.skill_names == {"skchr_may_2": "束缚电击"}
    assert may.skill_icon_urls == {"skchr_may_2": "/api/skland/arknights/assets/skill/skill_icon_shared%5B1%5D.png"}
    assert may.base_stats.model_dump() == {
        "hp": 1620,
        "attack": 487,
        "defense": 123,
        "resistance": 0.0,
        "redeploy_seconds": 70,
        "cost": 13,
        "block": 1,
        "attack_interval_seconds": 1.05,
    }
    assert references[_PATCH].position == "MELEE"


def test_missing_local_values_stay_unknown_and_cache_follows_replaced_assets(tables):
    assert resources.load_operator_references() == {}
    character = _character()
    character["phases"][-1]["attributesKeyFrames"].pop()  # A level-one stat is not the final-phase max.
    tables("character_table.json", {_MAY: character})
    first = resources.load_operator_references()[_MAY]
    assert first.base_stats is None and first.branch is None and first.skill_names == {}
    tables("character_table.json", {_MAY: _character()})
    assert resources.load_operator_references()[_MAY].base_stats.hp == 1620


def test_release_reference_is_joined_by_confirmed_identity(tables, monkeypatch):
    tables("character_table.json", {_MAY: _character()})
    tables("char_patch_table.json", {"patchChars": {_PATCH: {"profession": "WARRIOR", "position": "MELEE"}}})
    synced = ensure(datetime(2026, 11, 30, 8, 0))
    snapshot = releases.ReleaseSnapshot(
        revision=1,
        version_revision=2,
        releases=tuple(
            releases.Release(name, synced, None, acquisition, None, 4)
            for name, acquisition in (("梅", "公开招募"), ("阿米娅（近卫）", "主线奖励"), ("未知干员", None))
        ),
        version_updates=(releases.ClientVersionUpdate("3.0.00", date(2026, 11, 30), "主题活动"),),
    )
    monkeypatch.setattr(releases, "_load_snapshot", lambda *_: (snapshot, synced))
    monkeypatch.setattr(
        releases,
        "list_operators",
        lambda *_: [SimpleNamespace(name="梅", char_id=_MAY, profession="SNIPER", avatar_url="/avatar/may.png")],
    )
    group = releases.list_operator_releases(object())["groups"][0]
    assert group["client_version"] == "3.0.00" and group["client_version_activities"] == ["主题活动"]
    rows = {row["name"]: row for row in group["operators"]}
    assert rows["梅"]["reference"].base_stats.hp == 1620
    assert rows["梅"]["acquisition_method"] == "公开招募"
    assert rows["阿米娅（近卫）"]["char_id"] == _PATCH
    assert rows["阿米娅（近卫）"]["reference"].position == "MELEE"
    assert rows["未知干员"]["reference"] is None and rows["未知干员"]["char_id"] is None
