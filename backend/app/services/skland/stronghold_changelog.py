"""Serve published Stronghold logs, including entries written by earlier versions."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.timeutil import ensure
from app.models.arknights_stronghold import StrongholdVersion
from app.schemas.stronghold import (
    StrongholdChangelogBondRosterMemberOut,
    StrongholdChangelogChangeOut,
    StrongholdChangelogEntryOut,
    StrongholdChangelogFieldIconsOut,
    StrongholdChangelogOperatorOut,
    StrongholdChangelogOut,
    StrongholdChangelogSectionsOut,
    StrongholdChangelogTraitOwnerOut,
    StrongholdChangelogTraitOwnersOut,
)
from app.services.skland.stronghold_catalog_archive import read_catalog_revision, sealed_game_baseline, source_catalog
from app.services.skland.stronghold_changelog_snapshot import PHASES, SNAPSHOT_VERSION
from app.services.skland.stronghold_semantic_changelog import (
    HISTORY_KEY,
    archived_bond_rosters,
    legacy_changes,
    separate_substitute_fields,
)
from app.services.skland.stronghold_source import _icon, _key, _number, _obj


def _text(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    return value.strip() or None


def _trait_owner_index(catalog: dict) -> dict[str, list[StrongholdChangelogTraitOwnerOut]]:
    index = defaultdict(list)
    for chess_id, unit in sorted(_obj(catalog.get("operator")).items()):
        unit = _obj(unit)
        name = _text(unit.get("name"))
        is_elite = unit.get("is_elite")
        traits = unit.get("traits")
        if not name or not _key(unit.get("primary_char_id")) or not isinstance(is_elite, bool):
            continue
        if isinstance(traits, list):
            owner = StrongholdChangelogTraitOwnerOut(chess_id=chess_id, name=name, is_elite=is_elite)
            for trait_id in sorted({value for value in traits if isinstance(value, str) and value}):
                index[trait_id].append(owner)
    return index


def _with_display_metadata(
    changes: list[StrongholdChangelogChangeOut], before: dict, after: dict
) -> list[StrongholdChangelogChangeOut]:
    old_owners = _trait_owner_index(before)
    new_owners = _trait_owner_index(after)
    enriched = []
    for change in changes:
        # A removal must use its prior snapshot, even if the ID exists in a later revision.
        catalog = before if change.kind == "removed" else after
        item = _obj(_obj(catalog.get(change.category)).get(change.item_id))
        trait_owners = None
        if change.category == "trait":
            previous = old_owners.get(change.item_id, []) if change.kind != "added" else []
            current = new_owners.get(change.item_id, []) if change.kind != "removed" else []
            if previous or current:
                trait_owners = StrongholdChangelogTraitOwnersOut(before=previous, after=current)
        metadata: dict[str, object] = {
            "icon_url": change.icon_url or _icon(item.get("icon_url")),
            "trait_owners": change.trait_owners or trait_owners,
        }
        if change.category == "bond":
            metadata["description"] = change.description or _text(item.get("description"))
        if change.category == "operator":
            metadata["avatar_char_id"] = change.avatar_char_id or _key(item.get("primary_char_id"))
            metadata["shop_level"] = change.shop_level or _number(item.get("tier")) or None
        enriched.append(change.model_copy(update=metadata))
    return enriched


def _revision_catalog(row: StrongholdVersion, revisions: list[dict], index: int) -> dict:
    if index < 0:
        return sealed_game_baseline(row)
    if digest := revisions[index].get("digest"):
        return read_catalog_revision(digest)
    return source_catalog(row.catalog, "game") if index == len(revisions) - 1 else {}


def changelog(db: Session) -> StrongholdChangelogOut:
    entries = []
    # Published differences remain readable even when an old snapshot is unavailable.
    rows = db.execute(
        select(
            StrongholdVersion.season_id,
            StrongholdVersion.version_id,
            StrongholdVersion.label,
            StrongholdVersion.starts_at,
            StrongholdVersion.catalog_history,
        )
    )
    for activity, version, label, starts_at, history in rows:
        revisions = (history or {}).get("game", [])
        row = None
        for index, revision in enumerate(revisions):
            if entry := revision.get("changelog"):
                collected_at = entry["collected_at"]
                if sections := entry.get("sections"):
                    snapshots = _obj(entry.get("semantic_snapshots"))
                    entries.append(
                        _semantic_entry(
                            f"{activity}:{version}:{index}",
                            version,
                            label,
                            collected_at,
                            entry.get("previous_version_id"),
                            sections,
                            version_starts_at=starts_at,
                            before_digest=snapshots.get("before_digest"),
                            after_digest=snapshots.get("after_digest"),
                        )
                    )
                    continue
                raw_changes = entry["changes"]
                changes = [StrongholdChangelogChangeOut.model_validate(change) for change in raw_changes]
                # A manual cross-version comparison has different snapshots, supplied when it is published.
                if not entry.get("source") and any(
                    "icon_url" not in change
                    or (change["category"] == "operator" and "shop_level" not in change)
                    or (change["category"] == "bond" and "description" not in change)
                    for change in raw_changes
                ):
                    if row is None:
                        row = db.get(StrongholdVersion, (activity, version))
                    if row is not None:
                        changes = _with_display_metadata(
                            changes,
                            _revision_catalog(row, revisions, index - 1),
                            _revision_catalog(row, revisions, index),
                        )
                entries.append(
                    StrongholdChangelogEntryOut(
                        id=f"{activity}:{version}:{index}",
                        version_id=version,
                        version_label=label,
                        effective_at=_effective_at(
                            version,
                            _obj(_obj(entry.get("source")).get("before")).get("version_id"),
                            starts_at,
                        ),
                        collected_at=ensure(datetime.fromisoformat(collected_at)) if collected_at else None,
                        changes=changes,
                        previous_version_id=_obj(_obj(entry.get("source")).get("before")).get("version_id"),
                    )
                )
        for index, revision in enumerate((history or {}).get(HISTORY_KEY, [])):
            comparison = revision.get("comparison") or {}
            if sections := comparison.get("sections"):
                entries.append(
                    _semantic_entry(
                        f"{activity}:{version}:semantic:{index}",
                        version,
                        label,
                        revision["observed_at"],
                        comparison["previous_version_id"],
                        sections,
                        version_starts_at=starts_at,
                        before_digest=comparison.get("before_digest"),
                        after_digest=revision.get("digest"),
                    )
                )
    entries.sort(key=lambda entry: (entry.collected_at or ensure(datetime.min), entry.id), reverse=True)
    return StrongholdChangelogOut(entries=entries)


def _semantic_snapshot(digest: str | None) -> dict:
    snapshot = read_catalog_revision(digest) if digest else {}
    return snapshot if snapshot.get("schema_version") == SNAPSHOT_VERSION else {}


def _bond_description(snapshot: dict, bond_id: str) -> str | None:
    bond = snapshot.get("bond", {}).get(bond_id, {})
    return _text(bond.get("fields", {}).get("效果说明"))


_OPERATOR_FIELDS = ("商店等级", "预设技能", "预设模组")
_PHASE_FIELDS = ("精英化", "干员等级", "技能等级", "模组等级", "装备槽数")


def _display_fields(values: dict, labels: tuple[str, ...]) -> dict:
    return {**dict.fromkeys(labels), **values}


def _with_operator_details(
    card: StrongholdChangelogOperatorOut, before: dict, after: dict
) -> StrongholdChangelogOperatorOut:
    current = after.get("operator", {}).get(card.item_id)
    current_phases = current["phases"] if current else {}
    phases = []
    for phase in card.phases:
        tags = [
            tag.model_copy(
                update={
                    "description": _bond_description(before if tag.kind == "removed" else after, tag.id)
                    or tag.description,
                }
            )
            for tag in phase.bonds
        ]
        # Old differences can collapse both forms even when their unchanged stats differ.
        names = tuple(name for name in PHASES if name in current_phases) if phase.phase == "both" else ()
        for name in names or (phase.phase,):
            updates = {"phase": name, "bonds": tags}
            if name in current_phases:
                unit = current_phases[name]
                labels = (*_PHASE_FIELDS, "升级所需数量") if name == "normal" else _PHASE_FIELDS
                updates.update(current_fields=_display_fields(unit["fields"], labels), current_traits=unit["traits"])
            elif current and name != "both":
                updates.update(current_fields={}, current_traits=[])
            phases.append(phase.model_copy(update=updates))
    current_values = current["fields"] if current else card.current_fields
    fields = (
        _display_fields(
            {label: value for label, value in current_values.items() if not label.startswith("替补")},
            _OPERATOR_FIELDS,
        )
        if current_values is not None
        else None
    )
    previous = before.get("operator", {}).get(card.item_id, {})
    old_icons = {
        label: icons for label, icons in previous.get("field_icons", {}).items() if not label.startswith("替补")
    }
    new_icons = (
        {label: icons for label, icons in current.get("field_icons", {}).items() if not label.startswith("替补")}
        if current
        else {}
    )
    changed_labels = {field.label for field in card.fields} if card.kind == "modified" else set()
    field_icons = {
        label: StrongholdChangelogFieldIconsOut(
            before=old_icons.get(label, []) if label in changed_labels else [],
            after=new_icons.get(label, []),
        )
        for label in sorted(new_icons.keys() | (old_icons.keys() & changed_labels))
    }
    return card.model_copy(
        update={"phases": phases, "current_fields": fields, "field_icons": field_icons or card.field_icons}
    )


def _with_other_field_icons(card, before: dict, after: dict):
    previous = before.get("operator", {}).get(card.item_id, {})
    current = after.get("operator", {}).get(card.item_id, {})
    old_icons = previous.get("field_icons", {})
    new_icons = current.get("field_icons", {})
    field_icons = dict(card.field_icons)
    for field in card.fields:
        if not field.label.startswith("替补"):
            continue
        icons = {
            "before": old_icons.get(field.label, []) if card.kind != "added" else [],
            "after": new_icons.get(field.label, []) if card.kind != "removed" else [],
        }
        if icons["before"] or icons["after"]:
            field_icons[field.label] = StrongholdChangelogFieldIconsOut.model_validate(icons)
    return card.model_copy(update={"field_icons": field_icons})


def _with_archived_details(
    sections: StrongholdChangelogSectionsOut, before_digest: str | None, after_digest: str | None
) -> StrongholdChangelogSectionsOut:
    if not sections.bond and not sections.operator and not sections.other:
        return sections
    before, after = _semantic_snapshot(before_digest), _semantic_snapshot(after_digest)
    if not before and not after:
        return sections
    rosters = archived_bond_rosters(before, after, {card.item_id for card in sections.bond if card.roster is None})
    bonds = [
        card.model_copy(
            update={
                "description": _bond_description(before if card.kind == "removed" else after, card.item_id)
                or card.description,
                "roster": [
                    StrongholdChangelogBondRosterMemberOut.model_validate(member) for member in rosters[card.item_id]
                ]
                if card.item_id in rosters
                else card.roster,
            }
        )
        for card in sections.bond
    ]
    return sections.model_copy(
        update={
            "bond": bonds,
            "operator": [_with_operator_details(card, before, after) for card in sections.operator],
            "other": [_with_other_field_icons(card, before, after) for card in sections.other],
        }
    )


def _semantic_entry(
    entry_id: str,
    version: str,
    label: str,
    collected_at: str | None,
    previous_version: str | None,
    raw_sections: dict,
    *,
    version_starts_at: datetime | None = None,
    before_digest: str | None,
    after_digest: str | None,
) -> StrongholdChangelogEntryOut:
    sections = StrongholdChangelogSectionsOut.model_validate(separate_substitute_fields(raw_sections))
    return StrongholdChangelogEntryOut(
        id=entry_id,
        version_id=version,
        version_label=label,
        effective_at=_effective_at(version, previous_version, version_starts_at),
        collected_at=ensure(datetime.fromisoformat(collected_at)) if collected_at else None,
        previous_version_id=previous_version if previous_version != version else None,
        changes=legacy_changes(sections),
        sections=_with_archived_details(sections, before_digest, after_digest),
    )


def _effective_at(version: str, previous_version: str | None, starts_at: datetime | None) -> datetime | None:
    if previous_version and previous_version != version and starts_at:
        return ensure(starts_at)
    return None
