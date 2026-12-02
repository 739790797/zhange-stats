"""Read-only projection of locally synced game tables for the Arknights operator catalog."""

from __future__ import annotations

import json
import re
from functools import lru_cache
from html import unescape
from math import isfinite
from pathlib import Path
from typing import Any

from app.schemas.arknights_releases import ArknightsOperatorBaseStatsOut, ArknightsOperatorReferenceOut
from app.services.skland.arknights_assets import skill_icon_url
from app.services.skland.arknights_catalog import CHARACTER_TABLE_REL, EXCEL_DIR, OPERATOR_PROFESSIONS
from app.services.skland.arknights_icon_ids import SKILL_TABLE_REL
from app.services.upstream_repos import REPO_ARKNIGHTS, RepoError, repo_read_lock, resolve_repo_file

_TABLES = (
    CHARACTER_TABLE_REL,
    f"{EXCEL_DIR}/char_patch_table.json",
    f"{EXCEL_DIR}/uniequip_table.json",
    f"{EXCEL_DIR}/handbook_team_table.json",
    SKILL_TABLE_REL,
)
_TRAIT_MARKUP = re.compile(r"<[@$][\w.-]+>|</>")
_TRAIT_BREAK = re.compile(r"<br\s*/?>|\\n", re.IGNORECASE)
_Fingerprint = tuple[Path, int, int]


def _obj(value: object) -> dict:
    return value if isinstance(value, dict) else {}


def _items(value: object) -> list:
    return value if isinstance(value, list) else []


def _text(value: object) -> str | None:
    return (value.strip() or None) if isinstance(value, str) else None


def _int(value: object) -> int | None:
    return value if type(value) is int else None


def _float(value: Any) -> float | None:
    return float(value) if type(value) in (int, float) and abs(value) <= 1e9 and isfinite(value) else None


def _base_stats(phase: dict) -> ArknightsOperatorBaseStatsOut | None:
    max_level = _int(phase.get("maxLevel"))
    if max_level is None or max_level < 1:
        return None
    frame = next(
        (frame for frame in map(_obj, _items(phase.get("attributesKeyFrames"))) if frame.get("level") == max_level),
        {},
    )
    stats = _obj(frame.get("data"))
    if not stats:
        return None
    return ArknightsOperatorBaseStatsOut(
        hp=_int(stats.get("maxHp")),
        attack=_int(stats.get("atk")),
        defense=_int(stats.get("def")),
        resistance=_float(stats.get("magicResistance")),
        redeploy_seconds=_int(stats.get("respawnTime")),
        cost=_int(stats.get("cost")),
        block=_int(stats.get("blockCnt")),
        attack_interval_seconds=_float(stats.get("baseAttackTime")),
    )


def _project_tables(
    characters: dict, patches: dict, equipment: dict, teams: dict, skills: dict
) -> dict[str, ArknightsOperatorReferenceOut]:
    branches = _obj(equipment.get("subProfDict"))
    projected: dict[str, ArknightsOperatorReferenceOut] = {}
    for char_id, value in {**characters, **_obj(patches.get("patchChars"))}.items():
        char = _obj(value)
        if not char_id.startswith("char_") or _text(char.get("profession")) not in OPERATOR_PROFESSIONS:
            continue
        if char.get("isNotObtainable") is True:
            continue

        phases = list(map(_obj, _items(char.get("phases"))))
        skill_names = {}
        skill_icons = {}
        for skill in map(_obj, _items(char.get("skills"))):
            if not (skill_id := _text(skill.get("skillId"))):
                continue
            entry = _obj(skills.get(skill_id))
            levels = _items(entry.get("levels"))
            if levels and (name := _text(_obj(levels[0]).get("name"))):
                skill_names[skill_id] = name
            if (icon_id := _text(entry.get("iconId"))) and (url := skill_icon_url(icon_id)):
                skill_icons[skill_id] = url
        affiliations = dict.fromkeys(
            name
            for key in ("nationId", "groupId", "teamId")
            if (ref := _text(char.get(key)))
            and ref != "none"
            and (name := _text(_obj(teams.get(ref)).get("powerName")))
        )
        position = char.get("position")
        trait = _text(char.get("description"))
        if trait:
            trait = " ".join(_TRAIT_MARKUP.sub("", _TRAIT_BREAK.sub(" ", unescape(trait))).split()) or None
        projected[char_id] = ArknightsOperatorReferenceOut(
            appellation=_text(char.get("appellation")),
            code=_text(char.get("displayNumber")),
            branch=_text(_obj(branches.get(_text(char.get("subProfessionId")))).get("subProfessionName")),
            position=position if position in ("MELEE", "RANGED") else None,
            trait=trait,
            affiliations=list(affiliations),
            tags=list(dict.fromkeys(tag for value in _items(char.get("tagList")) if (tag := _text(value)))),
            base_stats=_base_stats(phases[-1]) if phases else None,
            max_levels=[_int(phase.get("maxLevel")) for phase in phases],
            skill_names=skill_names,
            skill_icon_urls=skill_icons,
        )
    return projected


def _fingerprint(relative: str) -> _Fingerprint | None:
    try:
        path = resolve_repo_file(REPO_ARKNIGHTS, relative)
        stat = path.stat()
        return path, stat.st_mtime_ns, stat.st_size
    except (OSError, RepoError):
        return None


def _read_table(source: _Fingerprint | None) -> dict:
    if source is None:
        return {}
    try:
        return _obj(json.loads(source[0].read_text(encoding="utf-8")))
    except (OSError, ValueError):
        return {}


@lru_cache(maxsize=1)
def _operator_references(sources: tuple[_Fingerprint | None, ...]) -> dict[str, ArknightsOperatorReferenceOut]:
    return _project_tables(*map(_read_table, sources))


def load_operator_references() -> dict[str, ArknightsOperatorReferenceOut]:
    try:
        with repo_read_lock(REPO_ARKNIGHTS):
            return _operator_references(tuple(map(_fingerprint, _TABLES)))
    except (OSError, RepoError):
        return {}
