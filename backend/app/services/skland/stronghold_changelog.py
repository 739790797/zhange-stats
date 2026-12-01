"""Summarize changes between accepted, same-version Stronghold game catalogs."""

from __future__ import annotations

import re
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.timeutil import ensure
from app.models.arknights_stronghold import StrongholdVersion
from app.schemas.stronghold import (
    StrongholdChangelogCategory,
    StrongholdChangelogChangeOut,
    StrongholdChangelogEntryOut,
    StrongholdChangelogField,
    StrongholdChangelogFieldOut,
    StrongholdChangelogOut,
    StrongholdChangelogValue,
)
from app.services.skland.stronghold_catalog_archive import read_catalog_revision, sealed_game_baseline, source_catalog

_FIELDS: dict[StrongholdChangelogCategory, tuple[StrongholdChangelogField, ...]] = {
    "strategy": ("name", "description", "initial_hp"),
    "bond": ("name", "description", "activation_rule", "activation_count", "members"),
    "operator": ("character", "is_elite", "tier", "skill_level", "module_level", "traits"),
    "trait": ("name", "description"),
}


def complete_game_catalog(catalog: dict) -> bool:
    # Display catalogs can still contain useful partial data. The diff needs all four source groups.
    if any(not isinstance(catalog.get(group), dict) or not catalog[group] for group in _FIELDS):
        return False
    if any(not isinstance(item, dict) for group in _FIELDS for item in catalog[group].values()):
        return False
    operators = catalog["operator"].values()
    return (
        all(type(strategy.get("initial_hp")) is int for strategy in catalog["strategy"].values())
        and all(
            bond.get("show_operators") is False or isinstance(bond.get("operators"), list)
            for bond in catalog["bond"].values()
        )
        and any(unit.get("primary_char_id") for unit in operators)
        and all(
            isinstance(unit.get("is_elite"), bool)
            and isinstance(unit.get("traits"), list)
            and (not unit.get("primary_char_id") or unit.get("name"))
            for unit in operators
        )
    )


def _text(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    return value.strip() or None


def _ids(values: list) -> list[str]:
    return sorted({value for value in values if isinstance(value, str) and value})


def _fields(
    category: StrongholdChangelogCategory, item: dict, catalog: dict
) -> tuple[dict[StrongholdChangelogField, StrongholdChangelogValue | None], dict[str, str]]:
    fields: dict[StrongholdChangelogField, StrongholdChangelogValue | None] = {}
    names: dict[str, str] = {}
    for field in _FIELDS[category]:
        if field == "members":
            members = item.get("operators")
            if isinstance(members, list):
                names = {
                    member["char_id"]: member.get("name") or member["char_id"]
                    for member in members
                    if isinstance(member, dict) and isinstance(member.get("char_id"), str)
                }
                fields[field] = sorted(names)
            continue
        if field == "traits":
            if isinstance(traits := item.get("traits"), list):
                fields[field] = _ids(traits)
                names = {key: catalog["trait"].get(key, {}).get("name") or key for key in fields[field]}
            continue
        value = item.get("primary_char_id") if field == "character" else item.get(field)
        if isinstance(value, str):
            value = _text(value)
        if isinstance(value, (str, int, bool)):
            fields[field] = value
        elif field == "description" and field in item and value is None:
            fields[field] = None  # The game projection records an explicitly empty description as null.
    return fields, names


def _display_value(
    field: StrongholdChangelogField, value: StrongholdChangelogValue | None, item: dict, names: dict[str, str]
) -> StrongholdChangelogValue | None:
    if field in ("members", "traits") and isinstance(value, list):
        return [names[key] for key in value]
    if field == "character" and value:
        return item.get("name") or value
    return value


def _comparison_value(value: StrongholdChangelogValue | None) -> StrongholdChangelogValue | None:
    return re.sub(r"\s+", " ", value) if isinstance(value, str) else value


def catalog_changes(before: dict, after: dict) -> list[StrongholdChangelogChangeOut]:
    changes = []
    for category, fields in _FIELDS.items():
        old_items = before[category]
        new_items = after[category]
        for key in sorted(old_items.keys() | new_items.keys()):
            old = old_items.get(key, {})
            new = new_items.get(key, {})
            left, left_names = _fields(category, old, before)
            right, right_names = _fields(category, new, after)
            kind = "added" if key not in old_items else "removed" if key not in new_items else "modified"
            differences = []
            for field in fields:
                # An unresolved field in an existing item cannot establish a change.
                if kind == "modified" and (field not in left or field not in right):
                    continue
                old_value, new_value = left.get(field), right.get(field)
                if _comparison_value(old_value) == _comparison_value(new_value):
                    continue
                before_value = _display_value(field, old_value, old, left_names)
                after_value = _display_value(field, new_value, new, right_names)
                if before_value == after_value:
                    before_value, after_value = old_value, new_value
                differences.append(StrongholdChangelogFieldOut(field=field, before=before_value, after=after_value))
            if differences or kind != "modified":
                name = _text(new.get("name") or old.get("name")) or key
                if category == "operator" and (new or old).get("is_elite"):
                    name += "（精锐）"
                changes.append(
                    StrongholdChangelogChangeOut(
                        category=category, item_id=key, name=name, kind=kind, fields=differences
                    )
                )
    return changes


def collect_changelog(row: StrongholdVersion) -> None:
    """Persist differences on their revision, including verified pairs from older installs."""
    history = row.catalog_history or {}
    revisions = history.get("game", [])
    updated = list(revisions)

    def snapshot(index: int) -> dict:
        if index < 0:
            return sealed_game_baseline(row)
        if digest := revisions[index].get("digest"):
            return read_catalog_revision(digest)
        return source_catalog(row.catalog, "game") if index == len(revisions) - 1 else {}

    for index, revision in enumerate(revisions):
        if "changelog" in revision:
            continue
        before = snapshot(index - 1)
        if not complete_game_catalog(before):
            continue
        after = snapshot(index)
        if not complete_game_catalog(after):
            continue
        changes = catalog_changes(before, after)
        collected_at = revision.get("first_seen") or (revision.get("from") if revision.get("observed") else None)
        updated[index] = {
            **revision,
            "changelog": {
                "collected_at": collected_at,
                "changes": [change.model_dump() for change in changes],
            }
            if changes
            else None,
        }

    if updated != revisions:
        row.catalog_history = {**history, "game": updated}


def changelog(db: Session) -> StrongholdChangelogOut:
    entries = []
    # The saved diff is independent of the checkout and of the archived snapshot's availability.
    rows = db.execute(
        select(
            StrongholdVersion.season_id,
            StrongholdVersion.version_id,
            StrongholdVersion.label,
            StrongholdVersion.catalog_history,
        )
    )
    for activity, version, label, history in rows:
        for index, revision in enumerate((history or {}).get("game", [])):
            if entry := revision.get("changelog"):
                collected_at = entry["collected_at"]
                entries.append(
                    StrongholdChangelogEntryOut(
                        id=f"{activity}:{version}:{index}",
                        version_id=version,
                        version_label=label,
                        collected_at=ensure(datetime.fromisoformat(collected_at)) if collected_at else None,
                        changes=entry["changes"],
                    )
                )
    entries.sort(key=lambda entry: (entry.collected_at or ensure(datetime.min), entry.id), reverse=True)
    return StrongholdChangelogOut(entries=entries)
