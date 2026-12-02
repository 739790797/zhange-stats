"""Serve published Stronghold logs, including entries written by earlier versions."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.timeutil import ensure
from app.models.arknights_stronghold import StrongholdVersion
from app.schemas.stronghold import (
    StrongholdChangelogChangeOut,
    StrongholdChangelogEntryOut,
    StrongholdChangelogOut,
    StrongholdChangelogSectionsOut,
    StrongholdChangelogTraitOwnerOut,
    StrongholdChangelogTraitOwnersOut,
)
from app.services.skland.stronghold_catalog_archive import read_catalog_revision, sealed_game_baseline, source_catalog
from app.services.skland.stronghold_semantic_changelog import HISTORY_KEY, archived_bond_rosters, legacy_changes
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
            StrongholdVersion.catalog_history,
        )
    )
    for activity, version, label, history in rows:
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
                            before_digest=snapshots.get("before_digest"),
                            after_digest=snapshots.get("after_digest"),
                        )
                    )
                    continue
                raw_changes = entry["changes"]
                changes = [StrongholdChangelogChangeOut.model_validate(change) for change in raw_changes]
                # A manual cross-version comparison has different snapshots, supplied when it is published.
                if not entry.get("source") and any(
                    "icon_url" not in change or (change["category"] == "operator" and "shop_level" not in change)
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
                        before_digest=comparison.get("before_digest"),
                        after_digest=revision.get("digest"),
                    )
                )
    entries.sort(key=lambda entry: (entry.collected_at or ensure(datetime.min), entry.id), reverse=True)
    return StrongholdChangelogOut(entries=entries)


def _with_archived_rosters(raw_sections: dict, before_digest: str | None, after_digest: str | None) -> dict:
    bonds = raw_sections.get("bond", [])
    missing = {card["item_id"] for card in bonds if card.get("roster") is None}
    if not missing or not before_digest or not after_digest:
        return raw_sections
    rosters = archived_bond_rosters(read_catalog_revision(before_digest), read_catalog_revision(after_digest), missing)
    return {
        **raw_sections,
        "bond": [
            {**card, "roster": rosters[card["item_id"]]} if card["item_id"] in rosters else card for card in bonds
        ],
    }


def _semantic_entry(
    entry_id: str,
    version: str,
    label: str,
    collected_at: str | None,
    previous_version: str | None,
    raw_sections: dict,
    *,
    before_digest: str | None,
    after_digest: str | None,
) -> StrongholdChangelogEntryOut:
    sections = StrongholdChangelogSectionsOut.model_validate(
        _with_archived_rosters(raw_sections, before_digest, after_digest)
    )
    return StrongholdChangelogEntryOut(
        id=entry_id,
        version_id=version,
        version_label=label,
        collected_at=ensure(datetime.fromisoformat(collected_at)) if collected_at else None,
        previous_version_id=previous_version if previous_version != version else None,
        changes=legacy_changes(sections),
        sections=sections,
    )
