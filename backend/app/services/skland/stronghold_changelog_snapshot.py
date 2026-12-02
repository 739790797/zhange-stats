"""Resolve one version of the CN game tables into comparable Stronghold gameplay data."""

from __future__ import annotations

import re
from typing import Any

from app.services.skland.arknights_assets import skill_icon_url
from app.services.skland.stronghold_operator_assets import list_values, module_icon_url, skill_reference
from app.services.skland.stronghold_source import _description, _flag, _icon, _key, _label, _number, _obj

SNAPSHOT_VERSION = 1
ICONS = "https://web.hycdn.cn/arknights/game/assets/auto_chess"
PHASES = ("normal", "elite")
BOND_RULES = {
    "count_threshold_upward": "至少指定人数",
    "count_threshold_downward": "至多指定人数",
    "count_threshold_upward_golden": "达到指定精锐人数",
}
_BOND_LOCATIONS = {"BOARD": "场上", "BOARD_AND_DECK": "场上及待命区", "BOARD_ALL_CHESS": "场上全部干员"}
_PROMOTIONS = {"PHASE_0": "未精英化", "PHASE_1": "精一", "PHASE_2": "精二"}
_BOND_MECHANICS = {
    "ex_atk_scale_base": "附加元素损伤基础倍率",
    "ep_break_recover_speed_base": "元素损伤恢复速度基础倍率",
    "ep_break_recover_speed_per_stack": "每层元素损伤恢复速度倍率",
    "ep_break_recover_speed_max": "元素损伤恢复速度倍率上限",
    "act3autochess_bond_eff_sargon_power[tile_buff][mag_damage_2].magic_damage_base": "沙暴法术伤害基础值",
    "act3autochess_bond_eff_sargon_power[tile_buff][mag_damage_2].magic_damage_per_stack": "每层沙暴法术伤害",
}
# Only name parameters whose meaning is verified in the corresponding effect. Unmapped internal values stay private.
_TRAIT_NUMBERS = {
    "atk": "攻击力系数",
    "attack_speed": "攻击速度",
    "attr_duration": "持续时间",
    "bond_add_count": "增加盟约层数",
    "max_add_count_per_battle": "单回合叠加上限",
    "kill_count": "所需击倒数",
    "sp": "技力",
    "sp_recovery_per_sec": "每秒恢复技力",
    "refresh_cnt": "免费刷新次数",
}


class IncompleteStrongholdSnapshot(ValueError):
    """Required data is missing or ambiguous, so omissions cannot be read as removals."""


def _map(source: dict, key: str) -> dict:
    result = source.get(key)
    if not isinstance(result, dict):
        raise IncompleteStrongholdSnapshot(key)
    return result


def _id(value: object) -> str:
    if key := _key(value):
        return key
    raise IncompleteStrongholdSnapshot("invalid identifier")


def _ref(rows: dict, key: str) -> dict:
    if (row := rows.get(key)) and isinstance(row, dict):
        return row
    raise IncompleteStrongholdSnapshot(f"unresolved {key}")


def _ids(row: dict, field: str) -> list[str]:
    raw = row.get(field)
    if raw is None and field in row:
        return []  # The game serializes some known empty lists as null.
    if not isinstance(raw, list):
        raise IncompleteStrongholdSnapshot(field)
    return sorted({_id(value) for value in raw})


def _name(row: dict) -> str:
    if name := _label(row.get("name")):
        return name
    raise IncompleteStrongholdSnapshot("missing name")


def _level(value: object) -> int:
    if level := _number(value):
        return level
    raise IncompleteStrongholdSnapshot("missing level")


def _text(value: object) -> str | None:
    if text := _description(value):
        return "\n".join(re.sub(r"[\t ]+", " ", line).strip() for line in text.splitlines() if line.strip())
    return None


def _unique_insert(rows: dict, key: str, value: dict) -> None:
    if key in rows:
        raise IncompleteStrongholdSnapshot(f"ambiguous identity {key}")
    rows[key] = value


def _choices(ids: list[str], rows: dict) -> list[str]:
    return sorted(_name(_ref(rows, key)) for key in ids)


def _details(**values: Any) -> dict:
    return {label: value for label, value in values.items() if value is not None}


def _strategy_skill_fields(content: dict, band: dict, bonds: dict) -> dict:
    skill = _obj(_obj(content.get("skillInfoDataDict")).get(band.get("effectId")))
    params = list_values(skill.get("unlockParam"))
    rule = skill.get("unlockType")
    unlock = None
    if rule == "band_skill_load":
        unlock = "开局可用"
    elif rule == "band_skill_load_by_bond_act_count" and len(params) == 2:
        if name := _label(_obj(bonds.get(params[0])).get("name")):
            unlock = f"【{name}】激活人数达到 {params[1]}"
    elif len(params) == 1:
        label = {
            "band_skill_load_by_round": "到达回合",
            "band_skill_load_by_shop_lv": "达到商店等级",
            "band_skill_load_by_coin_cost": "累计消耗资金",
        }.get(rule)
        if label:
            unlock = f"{label} {params[0]}"
    return _details(
        解锁条件=unlock,
        使用消耗=_number(skill.get("skillCost")) if skill.get("skillType") == "ACTIVE" else None,
        每回合使用次数=_number(skill.get("skillAvailCount")) if skill.get("skillAvailType") == "ROUND_RESET" else None,
    )


def _strategy_rows(shared: dict, content: dict, bonds: dict) -> dict:
    result = {}
    meta = _obj(shared.get("bandDataDict"))
    modes = {**_obj(shared.get("modeDataDict")), **_obj(content.get("modeDataDict"))}
    for key, band in _map(content, "bandDataListDict").items():
        if _id(_obj(band).get("bandId")) != key:
            raise IncompleteStrongholdSnapshot("strategy identity")
        text = _text(band.get("bandDesc")) or ""
        title, end, description = text.partition("】")
        title = _label(title[1:]) if end and title.startswith("【") else None
        promoter = _label(_obj(meta.get(key)).get("bandName"))
        if not title and not promoter:
            raise IncompleteStrongholdSnapshot(f"missing strategy name {key}")
        result[key] = {
            "name": title or promoter,
            "icon_url": _icon(f"{ICONS}/band_icon/{key}.png"),
            "fields": _details(
                效果说明=description.strip() or None if title else text or None,
                初始生命值=_level(band.get("totalHp")),
                发起者=promoter,
                关联盟约=_choices(_ids(band, "relateBondList"), bonds) if "relateBondList" in band else None,
                不可使用的玩法=_choices(_ids(band, "inactiveModeIdList"), modes)
                if "inactiveModeIdList" in band
                else None,
                普通胜利场次=_number(band.get("victorCount")),
                大师胜利场次=_number(band.get("masterVictorCount")),
                奖励倍率=band.get("bandRewardModulus"),
                **_strategy_skill_fields(content, band, bonds),
            ),
        }
    return result


def _bond_mechanics(content: dict, row: dict) -> dict:
    effect_id = row.get("effectId")
    if effect_id not in ("bondeffect_yan_2", "bondeffect_sargon_2"):
        return {}
    effects = _map(content, "effectBuffInfoDataDict")
    if not isinstance(buffs := effects.get(effect_id), list):
        raise IncompleteStrongholdSnapshot("missing bond mechanics")
    return {
        label: entry["value"]
        for buff in map(_obj, buffs)
        for entry in map(_obj, list_values(buff.get("blackboard")))
        if (label := _BOND_MECHANICS.get(entry.get("key"))) and type(entry.get("value")) in (int, float)
    }


def _bond_rows(shared: dict, content: dict) -> dict:
    result = {}
    meta = _obj(shared.get("bondInfoDict"))
    for key, row in _map(content, "bondInfoDict").items():
        if _id(_obj(row).get("bondId")) != key:
            raise IncompleteStrongholdSnapshot("bond identity")
        params = row.get("activeParamList")
        result[key] = {
            "name": _name(row),
            "icon_url": _icon(f"{ICONS}/bond_icon/{key}.png"),
            "show_members": _flag(_obj(meta.get(key)).get("isHiddenCharList")) is not True,
            "fields": _details(
                效果说明=_text(row.get("desc")),
                激活条件=BOND_RULES.get(row.get("activeConditionTemplate")),
                激活人数=" / ".join(params)
                if isinstance(params, list) and all(isinstance(p, str) for p in params)
                else _number(row.get("activeCount")),
                激活范围=_BOND_LOCATIONS.get(row.get("activeCondition")),
                可叠加=not row["noStack"] if type(row.get("noStack")) is bool else None,
                **_bond_mechanics(content, row),
            ),
        }
    return result


def _trait_profile(unit: dict, traits: dict) -> tuple[list[str], dict]:
    texts = []
    mechanics = {}
    summary = _text(unit.get("desc"))
    linked = [_ref(traits, key) for key in _ids(unit, "garrisonIds")]
    visible = [
        (text, trait)
        for trait in linked
        if (text := _text(trait.get("description")) or _text(trait.get("garrisonDesc")))
    ]
    for text, trait in visible:
        if "{showtag_" in text:
            # A single player-facing trait also has a description without live counters on the unit.
            if len(visible) == 1 and summary and "{showtag_" not in summary:
                text = summary
            else:
                text = re.sub(r"[(（][^(（)）]*\{showtag_\w+\}[^()（）]*[)）]", "", text)
                text = re.sub(r"\{showtag_\w+\}", "…", text)
        texts.append(text)
        values = {
            label: entry["value"]
            for entry in map(_obj, list_values(trait.get("blackboard")))
            if (label := _TRAIT_NUMBERS.get(entry.get("key"))) and type(entry.get("value")) in (int, float)
        }
        if values and text not in mechanics:
            mechanics[text] = values
    if not texts and summary:
        texts.append(summary)
    return sorted(texts), mechanics


def _selected_skill(character: dict, index: object, skills: dict) -> tuple[str | None, dict]:
    entries = list_values(character.get("skills"))
    if type(index) is not int or index < 0:
        return None, {}
    if not entries:
        return None, {}
    if index >= len(entries):
        raise IncompleteStrongholdSnapshot("invalid skill slot")
    skill_id = _obj(entries[index]).get("skillId")
    if not _key(skill_id) and not (isinstance(skill_id, str) and re.fullmatch(r"[a-zA-Z0-9_]+\[[0-9]+\]", skill_id)):
        raise IncompleteStrongholdSnapshot("invalid skill reference")
    skill = skill_reference(_ref(skills, skill_id))
    if not skill.get("name"):
        raise IncompleteStrongholdSnapshot(f"missing skill name {skill_id}")
    return skill_id, skill


def _loadout(
    char: dict, skill_index: object, module_id: object, skills: dict, modules: dict
) -> tuple[dict, dict[str, list[str]]]:
    skill_id, skill = _selected_skill(char, skill_index, skills)
    module = _ref(modules, _id(module_id)) if module_id else {}
    fields = _details(预设技能=skill.get("name"), 预设模组=_label(module.get("uniEquipName")))
    icons = {}
    if skill_id:
        icon_id = _label(_obj(skills.get(skill_id)).get("iconId"))
        sources = [url for key in dict.fromkeys((icon_id, skill_id)) if key and (url := skill_icon_url(key))]
        if sources:
            icons["预设技能"] = sources
    if "预设模组" in fields and (url := module_icon_url(module)):
        icons["预设模组"] = [url]
    return fields, icons


def _operator_rows(content: dict, characters: dict, patches: dict, skills: dict, modules: dict, bonds: dict) -> dict:
    result = {}
    units = _map(content, "charChessDataDict")
    traits = _map(content, "garrisonDataDict")
    for slot, shop in _map(content, "charShopChessDatas").items():
        shop = _obj(shop)
        if shop.get("chessType") == "DIY" and shop.get("charId") is None:
            continue
        char_id = _id(shop.get("charId"))
        form_id = _id(shop["tmplId"]) if shop.get("tmplId") else None
        operator_id = f"{char_id}:{form_id}" if form_id else char_id
        character = _ref(patches, form_id) if form_id else _ref(characters, char_id)
        loadout, field_icons = _loadout(
            character, shop.get("defaultSkillIndex"), shop.get("defaultUniEquipId"), skills, modules
        )
        backup_id = shop.get("backupCharId")
        backup_form = shop.get("backupTmplId")
        if backup_id and (backup_id != char_id or backup_form != form_id):
            backup = _ref(patches, _id(backup_form)) if backup_form else _ref(characters, _id(backup_id))
            backup_kit, backup_icons = _loadout(
                backup, shop.get("backupCharSkillIndex"), shop.get("backupCharUniEquipId"), skills, modules
            )
            loadout.update({"替补干员": _name(backup), **{f"替补{key}": value for key, value in backup_kit.items()}})
            field_icons.update({f"替补{key}": value for key, value in backup_icons.items()})
        phases = {}
        slots = {"normal": _id(slot), "elite": _id(shop["goldenChessId"]) if shop.get("goldenChessId") else None}
        for phase, phase_slot in slots.items():
            if phase_slot is None:
                continue
            unit = _ref(units, phase_slot)
            if _flag(unit.get("isGolden")) is not (phase == "elite"):
                raise IncompleteStrongholdSnapshot("invalid operator phase")
            bond_ids = _ids(unit, "bondIds")
            for bond_id in bond_ids:
                _ref(bonds, bond_id)
            texts, mechanics = _trait_profile(unit, traits)
            status = _obj(unit.get("status"))
            phases[phase] = {
                "bonds": bond_ids,
                "traits": texts,
                "trait_numbers": mechanics,
                "fields": _details(
                    精英化=_PROMOTIONS.get(status.get("evolvePhase")),
                    干员等级=_number(status.get("charLevel")),
                    技能等级=_number(status.get("skillLevel")),
                    模组等级=_number(status.get("equipLevel")),
                    装备槽数=_number(unit.get("equipSlotNum")),
                    升级所需数量=_number(unit.get("upgradeNum")) if phase == "normal" else None,
                ),
            }
        _unique_insert(
            result,
            operator_id,
            {
                "name": _name(character),
                "char_id": form_id or char_id,
                "shop_level": _level(shop.get("chessLevel")),
                "fields": {"商店等级": _level(shop.get("chessLevel")), **loadout},
                # Visual metadata is kept outside the compared gameplay fields.
                **({"field_icons": field_icons} if field_icons else {}),
                "phases": phases,
            },
        )
    return result


def _item_rows(content: dict, characters: dict, skills: dict, bonds: dict) -> dict:
    result = {}
    variants = _map(content, "trapChessDataDict")
    effects = _map(content, "effectInfoDataDict") if variants else {}
    shops = _map(content, "trapShopChessDatas")
    if not shops and variants:
        raise IncompleteStrongholdSnapshot("unindexed items")

    def item_name(slot: str) -> str:
        return _name(_ref(characters, _id(_ref(variants, slot).get("charId"))))

    covered = set()
    for slot, shop in shops.items():
        item_id = _id(_obj(shop).get("trapId"))
        name = _name(_ref(characters, item_id))
        phases = {}
        icon = None
        for phase, phase_slot in (("normal", slot), ("elite", shop.get("goldenItemId"))):
            if not phase_slot:
                continue
            item = _ref(variants, _id(phase_slot))
            if phase == "elite" and _flag(item.get("isGolden")) is not True:
                raise IncompleteStrongholdSnapshot("invalid linked item phase")
            covered.add(phase_slot)
            character = _ref(characters, _id(item.get("charId")))
            status = _obj(item.get("status"))
            skill_id, skill = _selected_skill(character, status.get("skillIndex"), skills)
            effect = _ref(effects, _id(item["effectId"])) if item.get("effectId") else {}
            skill_level = _number(status.get("skillLevel"))
            skill_text = _text(_obj(skill.get("levels")).get(str(skill_level)))
            text = _text(effect.get("effectDesc")) or skill_text
            if text and "{showtag_" in text:
                if not skill_text:
                    raise IncompleteStrongholdSnapshot(f"unresolved effect parameters for {item_id}")
                text = skill_text  # The matching game skill level contains the initial values of the live counters.
            if phase == "normal":
                icon = _key(_obj(skills.get(skill_id)).get("iconId")) or skill_id
            bond_id = _id(item["giveBondId"]) if item.get("canGiveBond") and item.get("giveBondId") else None
            phases[phase] = _details(
                效果说明=text,
                购买价格=_number(item.get("purchasePrice")),
                升级所需数量=_number(item.get("upgradeNum")),
                持续时间=_number(item.get("trapDuration")),
                可赋予盟约=_name(_ref(bonds, bond_id)) if bond_id else None,
                合成搭配=item_name(_id(item["fuseWith"])) if item.get("fuseWith") else None,
                合成结果=item_name(_id(item["fuseResult"])) if item.get("fuseResult") else None,
            )
        _unique_insert(
            result,
            item_id,
            {
                "name": name,
                "skill_icon_id": icon,
                "fields": _details(
                    商店等级=_number(shop.get("itemLevel")),
                    商店可购买=not shop["hideInShop"] if type(shop.get("hideInShop")) is bool else None,
                ),
                "phases": phases,
            },
        )
    if covered != variants.keys():
        raise IncompleteStrongholdSnapshot("unindexed item phases")
    return result


def parse_changelog_snapshot(
    shared: dict, content: dict, characters: dict, skills: dict, equipment: dict, patches: dict | None = None
) -> dict:
    bonds = _bond_rows(shared, content)
    return {
        "schema_version": SNAPSHOT_VERSION,
        "strategy": _strategy_rows(shared, content, bonds),
        "bond": bonds,
        "item": _item_rows(content, characters, skills, bonds),
        "operator": _operator_rows(
            content, characters, _obj(_obj(patches).get("patchChars")), skills, _obj(equipment.get("equipDict")), bonds
        ),
    }
