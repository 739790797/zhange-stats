from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest

from app.core.timeutil import ensure
from app.models.arknights_stronghold import StrongholdVersion
from app.services.skland import stronghold_catalog_archive as archive
from app.services.skland import stronghold_changelog as changelog_service
from app.services.skland import stronghold_semantic_changelog as logs
from app.services.skland.stronghold_changelog import changelog
from app.services.skland.stronghold_changelog_snapshot import IncompleteStrongholdSnapshot, parse_changelog_snapshot

START = datetime(2026, 12, 1, 12)
OPENING = START + timedelta(days=1)


def _version(version="v1", *, start=START, end=None):
    return StrongholdVersion(
        season_id="season", version_id=version, label="测试", starts_at=start, ends_at=end, catalog={}, assets={}
    )


def _response(*rows):
    db = SimpleNamespace(
        execute=lambda _: [
            (row.season_id, row.version_id, row.label, row.starts_at, row.catalog_history) for row in rows
        ],
        get=lambda _, key: next(row for row in rows if (row.season_id, row.version_id) == key),
    )
    return changelog(db).entries


@pytest.fixture(autouse=True)
def use_test_archive(tmp_path, monkeypatch):
    monkeypatch.setattr(archive, "_directory", lambda: tmp_path)


def _raw_operator(content, slot, char_id, *, tier=2, bonds=None, traits=None):
    gold = f"{slot}_elite"
    content["charShopChessDatas"][slot] = {"charId": char_id, "chessLevel": tier, "goldenChessId": gold}
    for key in (slot, gold):
        content["charChessDataDict"][key] = {"isGolden": key == gold, "bondIds": bonds or [], "garrisonIds": traits}


@pytest.fixture
def raw():
    content = {
        "bandDataListDict": {"band_a": {"bandId": "band_a", "bandDesc": "【测试策略】回血", "totalHp": 24}},
        "bondInfoDict": {"arcane": {"bondId": "arcane", "name": "奥术", "desc": "每回合获得资金"}},
        "charShopChessDatas": {},
        "charChessDataDict": {},
        "trapShopChessDatas": {},
        "trapChessDataDict": {},
        "garrisonDataDict": {
            "trait_1": {"eventTypeDesc": "作战能力", "description": "<获得时>资金<@ba.vup>+1</>"},
            "trait_2": {"eventTypeDesc": "作战能力", "description": "<战斗中> 攻击力+10%"},
        },
    }
    _raw_operator(content, "a", "char_a", bonds=["arcane"], traits=["trait_1"])
    _raw_operator(content, "b", "char_b", traits=["trait_2"])
    characters = {"char_a": {"name": "真理"}, "char_b": {"name": "铸铁"}}
    return content, characters


def _parse(raw):
    content, characters = raw
    return parse_changelog_snapshot({}, content, characters, {}, {})


def test_semantic_diff_matches_operator_identity_after_slot_reuse(raw):
    before = _parse(raw)
    content, _ = raw
    content["garrisonDataDict"]["trait_3"] = {"eventTypeDesc": "作战能力", "description": "售出价格为2"}
    _raw_operator(content, "a", "char_b", bonds=["arcane"], traits=["trait_3"], tier=3)
    _raw_operator(content, "b", "char_a", traits=["trait_1"])
    content["bandDataListDict"]["band_a"].update(totalHp=25, bandDesc="【测试策略】开场回血", victorCount=2)
    after = _parse(raw)
    diff = logs.compare_changelog_snapshots(before, after)
    archived = [archive.read_catalog_revision(archive.archive_catalog(snapshot)) for snapshot in (before, after)]
    assert logs.compare_changelog_snapshots(*archived) == diff
    assert {card.name: card.kind for card in diff.operator} == {"真理": "modified", "铸铁": "modified"}
    truth, cast = diff.operator
    assert (truth.char_id, cast.char_id, cast.shop_level) == ("char_a", "char_b", 3)
    assert truth.phases[0].phase == "both" and not truth.phases[0].traits_changed
    assert cast.phases[0].traits_before == ["<战斗中> 攻击力+10%"]
    assert cast.phases[0].traits_after == ["售出价格为2"]
    assert [(member.name, member.kind, member.phase, member.shop_level) for member in diff.bond[0].members] == [
        ("真理", "removed", "both", 2),
        ("铸铁", "added", "both", 3),
    ]
    assert [
        (member.name, member.shop_level, member.added_phase, member.removed_phase) for member in diff.bond[0].roster
    ] == [
        ("真理", 2, None, "both"),
        ("铸铁", 3, "both", None),
    ]


def test_semantic_diff_ignores_slot_reassignments_trait_keys_and_formatting(raw):
    before = _parse(raw)
    content, _ = raw
    _raw_operator(content, "b", "char_a", bonds=["arcane"], traits=["trait_4"])
    _raw_operator(content, "a", "char_b", traits=["trait_2"])
    content["garrisonDataDict"]["trait_4"] = {"description": "<获得时> 资金+1"}
    content["bandDataListDict"]["band_a"]["sortId"] = 300
    assert not any(logs.compare_changelog_snapshots(before, _parse(raw)).model_dump().values())


def test_bond_member_change_in_one_phase_keeps_its_label(raw):
    before = _parse(raw)
    content, _ = raw
    content["charChessDataDict"]["b_elite"]["bondIds"] = ["arcane"]
    diff = logs.compare_changelog_snapshots(before, _parse(raw))
    assert [(member.name, member.phase) for member in diff.bond[0].members] == [("铸铁", "elite")]
    assert [(member.name, member.phase, member.added_phase) for member in diff.bond[0].roster] == [
        ("真理", "both", None),
        ("铸铁", "elite", "elite"),
    ]
    assert [p.phase for p in diff.operator[0].phases if any(bond.kind == "added" for bond in p.bonds)] == ["elite"]


def test_bond_roster_marks_same_member_shop_level_changes(raw):
    before = _parse(raw)
    content, _ = raw
    content["charShopChessDatas"]["a"]["chessLevel"] = 3
    after = _parse(raw)

    (member,) = logs.archived_bond_rosters(before, after, {"arcane"})["arcane"]

    assert member["name"] == "真理"
    assert member["shop_level"] == 3
    assert member["previous_shop_level"] == 2
    assert member["added_phase"] is None and member["removed_phase"] is None


def test_elite_and_normal_traits_use_resolved_descriptions(raw):
    before = _parse(raw)
    content, _ = raw
    content["garrisonDataDict"].update(
        {
            "sale_normal": {"description": "售出价格为2"},
            "sale_elite": {"description": "售出价格为4"},
        }
    )
    content["charChessDataDict"]["b"]["garrisonIds"] = ["sale_normal"]
    content["charChessDataDict"]["b_elite"]["garrisonIds"] = ["sale_elite"]
    (unit,) = logs.compare_changelog_snapshots(before, _parse(raw)).operator
    assert [(p.phase, p.traits_after) for p in unit.phases] == [("normal", ["售出价格为2"]), ("elite", ["售出价格为4"])]


def test_trait_live_counter_does_not_turn_formatting_into_a_change(raw):
    content, _ = raw
    content["garrisonDataDict"]["trait_2"]["description"] = "<休整期结束时>每消耗3资金（已消耗{showtag_value_1}资金）"
    for key in ("b", "b_elite"):
        content["charChessDataDict"][key]["desc"] = "<休整期结束时> 每消耗3资金"
    before = _parse(raw)
    for key in ("b", "b_elite"):
        content["charChessDataDict"][key]["desc"] = "<休整期结束时>每消耗3资金"
        content["charChessDataDict"][key]["bondIds"] = ["arcane"]
    (unit,) = logs.compare_changelog_snapshots(before, _parse(raw)).operator
    assert all(not phase.traits_changed for phase in unit.phases)


@pytest.mark.parametrize("missing", ["operator_bond", "trait_row", "item_group", "ambiguous_identity"])
def test_incomplete_game_sources_do_not_become_empty_lists_or_slot_matches(raw, missing):
    content, _ = raw
    if missing == "operator_bond":
        del content["charChessDataDict"]["b"]["bondIds"]
    elif missing == "trait_row":
        del content["garrisonDataDict"]["trait_1"]
    elif missing == "item_group":
        del content["trapShopChessDatas"]
    else:
        _raw_operator(content, "duplicate", "char_a")
    with pytest.raises(IncompleteStrongholdSnapshot):
        _parse(raw)


def test_item_parameter_is_resolved_at_the_selected_skill_level(raw):
    content, characters = raw
    characters["trap_book"] = {"name": "定期存折", "skills": [{"skillId": "skill_book"}]}
    content["trapShopChessDatas"] = {"item_slot": {"trapId": "trap_book", "itemLevel": 3}}
    content["trapChessDataDict"] = {
        "item_slot": {
            "charId": "trap_book",
            "status": {"skillIndex": 0, "skillLevel": 2},
            "effectId": "effect_book",
            "identifier": 10,
        }
    }
    content["effectInfoDataDict"] = {"effect_book": {"effectDesc": "装备时销毁，获得{showtag_value_1}资金"}}
    level = {"name": "定期存折", "description": "装备时销毁，获得0资金"}
    skills = {"skill_book": {"levels": [{"name": "定期存折", "description": "忽略非所选等级"}, level]}}
    before = parse_changelog_snapshot({}, content, characters, skills, {})
    content["trapChessDataDict"]["item_slot"]["identifier"] += 100
    level["description"] = "装备时销毁，获得1资金"
    after = parse_changelog_snapshot({}, content, characters, skills, {})
    (item,) = logs.compare_changelog_snapshots(before, after).item
    assert item.name == "定期存折"
    assert [field.model_dump() for field in item.fields] == [
        {"label": "效果说明", "before": "装备时销毁，获得0资金", "after": "装备时销毁，获得1资金"}
    ]


def test_same_version_and_cross_version_collection_are_idempotent(raw):
    old, new = _version(end=OPENING), _version("v2", start=OPENING)
    content, _ = raw
    logs.accept_changelog_snapshot(old, _parse(raw), START)
    content["bandDataListDict"]["band_a"]["totalHp"] = 20
    logs.accept_changelog_snapshot(old, _parse(raw), OPENING - timedelta(hours=1))
    content["bandDataListDict"]["band_a"]["totalHp"] = 18
    next_snapshot = _parse(raw)
    logs.accept_changelog_snapshot(new, next_snapshot, OPENING - timedelta(minutes=1))
    logs.collect_semantic_changelog(new, old)
    assert _response(new) == []
    logs.accept_changelog_snapshot(old, next_snapshot, OPENING)  # Old checkout content can no longer be observed.
    logs.accept_changelog_snapshot(new, next_snapshot, OPENING)
    logs.collect_semantic_changelog(old, None)
    logs.collect_semantic_changelog(new, old)
    logs.accept_changelog_snapshot(new, next_snapshot, OPENING + timedelta(hours=1))
    logs.collect_semantic_changelog(new, old)
    cross, same = _response(old, new)
    assert cross.previous_version_id == "v1" and cross.version_id == "v2"
    assert cross.effective_at == ensure(OPENING)
    assert same.previous_version_id is None and same.version_id == "v1"
    assert same.effective_at is None
    assert [
        (entry.sections.strategy[0].fields[0].before, entry.sections.strategy[0].fields[0].after)
        for entry in (cross, same)
    ] == [(20, 18), (24, 20)]


def test_missing_archive_waits_and_reuses_the_same_baseline(raw, tmp_path):
    old, new = _version(end=OPENING), _version("v2", start=OPENING)
    content, _ = raw
    logs.accept_changelog_snapshot(old, _parse(raw), START)
    content["bandDataListDict"]["band_a"]["totalHp"] = 18
    logs.accept_changelog_snapshot(new, _parse(raw), OPENING)
    (stored,) = old.catalog_history[logs.HISTORY_KEY]
    file = tmp_path / "catalogs" / f"{stored['digest']}.json.gz"
    original = file.read_bytes()
    file.write_bytes(b"corrupt")
    archive._read_archive.cache_clear()
    logs.collect_semantic_changelog(new, old)
    assert _response(new) == []
    file.write_bytes(original)
    logs.collect_semantic_changelog(new, old)
    (entry,) = _response(new)
    assert entry.sections.strategy[0].fields[0].before == 24


def test_failed_archive_keeps_published_comparison_and_retries(raw, monkeypatch):
    row = _version()
    content, _ = raw
    logs.accept_changelog_snapshot(row, _parse(raw), START)
    for hours, hp in ((1, 18), (2, 20)):
        content["bandDataListDict"]["band_a"]["totalHp"] = hp
        when = START + timedelta(hours=hours)
        if hours == 2:

            def fail(_snapshot):
                raise OSError("archive unavailable")

            with monkeypatch.context() as m:
                m.setattr(logs, "archive_catalog", fail)
                logs.accept_changelog_snapshot(row, _parse(raw), when)
            (previous,) = _response(row)
            assert previous.sections.strategy[0].fields[0].after == 18
        logs.accept_changelog_snapshot(row, _parse(raw), when)
        logs.collect_semantic_changelog(row, None)
    latest, _ = _response(row)
    assert latest.sections.strategy[0].fields[0].after == 20


def test_published_legacy_log_is_still_readable_without_a_verified_pair():
    row = _version()
    row.catalog_history = {
        "game": [
            {
                "changelog": {
                    "collected_at": START.isoformat(),
                    "changes": [
                        {
                            "category": "trait",
                            "item_id": "legacy",
                            "name": "作战能力",
                            "kind": "removed",
                            "icon_url": None,
                            "fields": [{"field": "description", "before": "效果", "after": None}],
                        }
                    ],
                }
            }
        ]
    }
    (entry,) = _response(row)
    assert entry.sections is None
    assert entry.changes[0].item_id == "legacy"


@pytest.mark.parametrize("source", ["manual", "discovery"])
def test_old_bond_cards_recover_roster_and_unchanged_effect_from_their_own_archive(raw, source):
    content, _ = raw
    before = _parse(raw)
    content["bondInfoDict"]["arcane"]["activeCount"] = 3
    after = _parse(raw)
    sections = logs.compare_changelog_snapshots(before, after).model_dump()
    saved_bond = sections["bond"][0]
    roster = saved_bond.pop("roster")
    assert not saved_bond["members"] and [m["name"] for m in roster] == ["真理"]
    assert [field["label"] for field in saved_bond["fields"]] == ["激活人数"]
    before_digest, after_digest = (archive.archive_catalog(snapshot) for snapshot in (before, after))
    row = _version("v2", start=OPENING)
    if source == "manual":
        refs = {"before_digest": before_digest, "after_digest": after_digest}
        row.catalog_history = {
            "game": [
                {
                    "changelog": {
                        "collected_at": OPENING.isoformat(),
                        "previous_version_id": "v1",
                        "semantic_snapshots": refs,
                        "sections": sections,
                    }
                }
            ]
        }
    else:
        refs = {"before_digest": before_digest, "previous_version_id": "v1", "sections": sections}
        row.catalog_history = {
            logs.HISTORY_KEY: [{"digest": after_digest, "observed_at": OPENING.isoformat(), "comparison": refs}]
        }
    (published,) = _response(row)
    assert published.sections.bond[0].model_dump() == {**saved_bond, "roster": roster, "description": "每回合获得资金"}
    refs["before_digest"] = "0" * 64  # An incomplete archive must leave the published change available.
    (published,) = _response(row)
    assert published.sections.bond[0].model_dump() == {**saved_bond, "roster": None, "description": "每回合获得资金"}
    (published,) = _response(row)
    assert published.sections.bond[0].fields[0].after == 3


@pytest.fixture
def loadout(raw):
    content, characters = raw
    characters["char_a"]["skills"] = [{"skillId": "skill_old"}, {"skillId": "skill_new[1]"}]
    characters["char_b"]["skills"] = [{"skillId": "skill_backup"}]
    shop = content["charShopChessDatas"]["a"]
    shop.update(
        defaultSkillIndex=0,
        defaultUniEquipId="equip_old",
        backupCharId="char_b",
        backupCharSkillIndex=0,
        backupCharUniEquipId="equip_backup",
    )
    skills = {
        "skill_old": {"iconId": "shared_old", "levels": [{"name": "旧技能"}]},
        "skill_new[1]": {"levels": [{"name": "新技能"}]},
        "skill_backup": {"levels": [{"name": "替补技能"}]},
    }
    equipment = {
        "equipDict": {
            "equip_old": {"uniEquipName": "旧模组", "uniEquipIcon": "module_old"},
            "equip_new": {"uniEquipName": "新模组", "uniEquipIcon": "module_new"},
            "equip_backup": {"uniEquipName": "替补模组", "uniEquipIcon": "module_backup"},
        }
    }
    return content, characters, shop, skills, equipment


def test_published_operator_uses_each_versions_skill_and_module_images(loadout):
    content, characters, shop, skills, equipment = loadout
    row = _version()
    logs.accept_changelog_snapshot(row, parse_changelog_snapshot({}, content, characters, skills, equipment), START)
    shop.update(defaultSkillIndex=1, defaultUniEquipId="equip_new")
    logs.accept_changelog_snapshot(row, parse_changelog_snapshot({}, content, characters, skills, equipment), OPENING)
    logs.collect_semantic_changelog(row, None)
    (published,) = _response(row)
    (operator,) = published.sections.operator
    assert not any(label.startswith("替补") for label in (operator.current_fields or {}))
    assert [(field.label, field.before, field.after) for field in operator.fields] == [
        ("预设技能", "旧技能", "新技能"),
        ("预设模组", "旧模组", "新模组"),
    ]
    assert operator.field_icons["预设技能"].model_dump() == {
        "before": [
            "/api/skland/arknights/assets/skill/skill_icon_shared_old.png",
            "/api/skland/arknights/assets/skill/skill_icon_skill_old.png",
        ],
        "after": ["/api/skland/arknights/assets/skill/skill_icon_skill_new%5B1%5D.png"],
    }
    assert operator.field_icons["预设模组"].model_dump() == {
        "before": ["https://web.hycdn.cn/arknights/game/assets/uniequip/module_old.png"],
        "after": ["https://web.hycdn.cn/arknights/game/assets/uniequip/module_new.png"],
    }
    assert not operator.field_icons.keys() & {"替补预设技能", "替补预设模组"}


def test_substitute_only_changes_are_separated_from_operator_updates(loadout):
    content, characters, _, skills, equipment = loadout
    before = parse_changelog_snapshot({}, content, characters, skills, equipment)
    skills["skill_backup"]["levels"][0]["name"] = "替补技能新"
    equipment["equipDict"]["equip_backup"]["uniEquipName"] = "替补模组新"
    after = parse_changelog_snapshot({}, content, characters, skills, equipment)

    sections = logs.compare_changelog_snapshots(before, after)

    assert sections.operator == []
    (other,) = sections.other
    assert other.name == "真理"
    assert [(field.label, field.before, field.after) for field in other.fields] == [
        ("替补预设技能", "替补技能", "替补技能新"),
        ("替补预设模组", "替补模组", "替补模组新"),
    ]
    assert other.field_icons["替补预设技能"].before == [
        "/api/skland/arknights/assets/skill/skill_icon_skill_backup.png"
    ]
    assert other.field_icons["替补预设模组"].after == [
        "https://web.hycdn.cn/arknights/game/assets/uniequip/module_backup.png"
    ]


def test_archived_substitute_fields_are_moved_to_other_when_reading_old_logs():
    entry = changelog_service._semantic_entry(
        "activity:v2:semantic:0",
        "v2",
        "规程",
        None,
        "v1",
        {
            "strategy": [],
            "bond": [],
            "item": [],
            "operator": [
                {
                    "item_id": "char_a",
                    "name": "真理",
                    "kind": "modified",
                    "icon_url": None,
                    "fields": [{"label": "替补干员", "before": "铸铁", "after": "风笛"}],
                    "char_id": "char_a",
                    "shop_level": 2,
                    "phases": [],
                }
            ],
        },
        before_digest=None,
        after_digest=None,
    )

    assert entry.sections.operator == []
    (other,) = entry.sections.other
    assert other.name == "真理"
    assert [(field.label, field.before, field.after) for field in other.fields] == [("替补干员", "铸铁", "风笛")]


def test_icon_only_changes_do_not_create_operator_updates(loadout):
    content, characters, _, skills, equipment = loadout
    before = parse_changelog_snapshot({}, content, characters, skills, equipment)
    skills["skill_old"]["iconId"] = "replacement_art"
    equipment["equipDict"]["equip_old"]["uniEquipIcon"] = "replacement_module_art"
    after = parse_changelog_snapshot({}, content, characters, skills, equipment)
    assert not logs.compare_changelog_snapshots(before, after).operator


def test_reading_the_log_fills_both_operator_forms_when_only_the_covenant_changed(raw):
    content, _ = raw
    for key, level, trait in (("b", 60, "trait_2"), ("b_elite", 55, "trait_1")):
        content["charChessDataDict"][key].update(
            status={"charLevel": level, "skillLevel": 4}, garrisonIds=[trait], equipSlotNum=2
        )
    row = _version()
    logs.accept_changelog_snapshot(row, _parse(raw), START)
    for key in ("b", "b_elite"):
        content["charChessDataDict"][key]["bondIds"] = ["arcane"]
    logs.accept_changelog_snapshot(row, _parse(raw), OPENING)
    logs.collect_semantic_changelog(row, None)
    saved = row.catalog_history[logs.HISTORY_KEY][-1]["comparison"]["sections"]["operator"][0]
    assert [phase["phase"] for phase in saved["phases"]] == ["both"]

    (entry,) = _response(row)
    (operator,) = entry.sections.operator
    assert operator.current_fields == {"商店等级": 2, "预设技能": None, "预设模组": None}
    assert operator.fields == []
    normal, elite = operator.phases
    assert [
        (phase.phase, phase.current_fields["干员等级"], phase.current_fields["装备槽数"]) for phase in (normal, elite)
    ] == [
        ("normal", 60, 2),
        ("elite", 55, 2),
    ]
    assert normal.current_traits == ["<战斗中> 攻击力+10%"]
    assert elite.current_traits == ["<获得时>资金+1"]
    assert all(not phase.traits_changed and phase.fields == [] for phase in operator.phases)
    assert all(phase.bonds[0].description == "每回合获得资金" for phase in operator.phases)


def test_a_removed_bond_and_its_operator_tag_keep_the_old_effect(raw):
    content, _ = raw
    row = _version()
    logs.accept_changelog_snapshot(row, _parse(raw), START)
    content["bondInfoDict"].clear()
    for key in ("a", "a_elite"):
        content["charChessDataDict"][key]["bondIds"] = []
    logs.accept_changelog_snapshot(row, _parse(raw), OPENING)
    logs.collect_semantic_changelog(row, None)

    (entry,) = _response(row)
    (bond,) = entry.sections.bond
    assert bond.kind == "removed" and bond.description == "每回合获得资金"
    (operator,) = entry.sections.operator
    assert [(tag.kind, tag.description) for phase in operator.phases for tag in phase.bonds] == [
        ("removed", "每回合获得资金"),
        ("removed", "每回合获得资金"),
    ]


def test_manually_published_release_pair_is_not_duplicated(raw):
    old, new = _version(end=OPENING), _version("v2", start=OPENING)
    content, _ = raw
    before = _parse(raw)
    logs.accept_changelog_snapshot(old, before, START)
    content["bandDataListDict"]["band_a"]["totalHp"] = 18
    after = _parse(raw)
    new.catalog_history = {
        "game": [
            {
                "changelog": {
                    "collected_at": OPENING.isoformat(),
                    "previous_version_id": "v1",
                    "source": {"method": "manual_cross_version", "before": {"version_id": "v1"}},
                    "sections": logs.compare_changelog_snapshots(before, after).model_dump(),
                }
            }
        ]
    }
    logs.accept_changelog_snapshot(new, after, OPENING)
    logs.collect_semantic_changelog(new, old)
    (entry,) = _response(new)
    assert entry.id == "season:v2:0" and entry.previous_version_id == "v1"
