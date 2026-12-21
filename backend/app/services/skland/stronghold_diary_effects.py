"""Project the overlapping resource catalogs into the diary's bounded effect histories."""

from collections import deque
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime

from app.core.timeutil import ensure, to_naive
from app.models.arknights_stronghold import StrongholdVersion
from app.schemas.stronghold import (
    StrongholdBondOperatorOut,
    StrongholdDiaryEffectHistoryOut,
    StrongholdDiaryEffectRevisionOut,
    StrongholdDiaryEffectVersionOut,
    StrongholdDiaryOperatorBondOut,
    StrongholdTraitOut,
)
from app.services.skland.stronghold_catalog_archive import CatalogPeriod
from app.services.skland.stronghold_resources import catalog_entry_ids, display_entry, revision_out

_DISPLAY_LIMIT = 3
_DISPLAY_FIELDS = ("name", "description", "icon_url")
_OPERATOR_FIELDS = ("name", "icon_url", "profession", "branch_id", "branch_name", "tier")


def _revision_ref(card: StrongholdDiaryEffectVersionOut) -> StrongholdDiaryEffectRevisionOut:
    return StrongholdDiaryEffectRevisionOut(
        version_id=card.version_id,
        resource_revision=card.resource_revision,
        revision_at=card.revision_at,
    )


def _revision_key(ref: StrongholdDiaryEffectRevisionOut) -> tuple:
    return (
        ref.version_id,
        ref.resource_revision.day if ref.resource_revision else None,
        ref.resource_revision.observed if ref.resource_revision else None,
    )


def _merge_revisions(
    current: StrongholdDiaryEffectRevisionOut, existing: list[StrongholdDiaryEffectRevisionOut]
) -> list[StrongholdDiaryEffectRevisionOut]:
    key = _revision_key(current)
    return [current, *(item for item in existing if _revision_key(item) != key)]


def _trait_sig(traits: list[StrongholdTraitOut] | None) -> tuple | None:
    if traits is None:
        return None
    return tuple((t.id, t.name, t.description, t.icon_url) for t in traits)


def _bond_sig(bonds: list[StrongholdDiaryOperatorBondOut] | None) -> tuple | None:
    if bonds is None:
        return None
    return tuple((b.bond_id, b.name, b.icon_url) for b in bonds)


def _same_operator(a: StrongholdDiaryEffectVersionOut, b: StrongholdDiaryEffectVersionOut) -> bool:
    return (
        all(getattr(a, field) == getattr(b, field) for field in _OPERATOR_FIELDS)
        and _bond_sig(a.bonds) == _bond_sig(b.bonds)
        and _trait_sig(a.normal_traits) == _trait_sig(b.normal_traits)
        and _trait_sig(a.elite_traits) == _trait_sig(b.elite_traits)
    )


@dataclass
class _Timeline:
    versions: deque[StrongholdDiaryEffectVersionOut] = field(default_factory=lambda: deque(maxlen=_DISPLAY_LIMIT))
    count: int = 0
    last_period: int = -2
    has_gap: bool = False
    covered_incomplete_periods: int = 0

    def add(
        self,
        card: StrongholdDiaryEffectVersionOut,
        period: int,
        *,
        catalog_complete: bool,
        operator: bool = False,
    ) -> None:
        previous = self.versions[-1] if self.versions else None
        roster = _roster(card)
        self.has_gap |= card.partial
        current_ref = _revision_ref(card)
        if not card.revisions:
            card.revisions = [current_ref]

        merge = False
        if previous and self.last_period == period - 1 and not (previous.partial or card.partial):
            if operator:
                merge = _same_operator(card, previous)
            else:
                old_roster = _roster(previous)
                if old_roster is not None and roster is not None:
                    card.added_operators = [roster[key] for key in sorted(roster.keys() - old_roster.keys())]
                    card.removed_operators = [old_roster[key] for key in sorted(old_roster.keys() - roster.keys())]
                merge = (
                    (card.show_operators is False) == (previous.show_operators is False)
                    and (None if roster is None else roster.keys())
                    == (None if old_roster is None else old_roster.keys())
                    and all(getattr(card, field) == getattr(previous, field) for field in _DISPLAY_FIELDS)
                )

        if (
            previous
            and card.version_id == previous.version_id
            and (
                card.revision_at is None
                or (previous.revision_at is not None and card.revision_at <= previous.revision_at)
            )
        ):
            # Losing a source can expose older content. Keep the last confirmed display and timestamp.
            if merge:
                self.last_period = period
                return
            if card.partial or not catalog_complete:
                self.has_gap = True
                return

        if merge:
            card.added_operators = previous.added_operators
            card.removed_operators = previous.removed_operators
            card.revisions = _merge_revisions(current_ref, previous.revisions)
            self.versions[-1] = card
        else:
            self.versions.append(card)
            self.count += 1
        self.last_period = period


def _roster(card: StrongholdDiaryEffectVersionOut) -> dict[str, StrongholdBondOperatorOut] | None:
    if card.show_operators is False or card.operators is None:
        return None
    # Membership is by character, independent of shop IDs, tiers and upstream ordering.
    return {operator.char_id: operator for operator in card.operators}


def _period_sort_key(item: tuple[StrongholdVersion, CatalogPeriod, bool, int]) -> tuple:
    row, _, _, index = item
    version_start = to_naive(row.starts_at) if row.starts_at else None
    return (
        version_start is not None,
        version_start or datetime.min,
        row.version_id,
        index,
    )


def _finalize_timelines(
    timelines: dict[str, dict[str, _Timeline]],
    incomplete_periods: int,
    *,
    reference: bool,
) -> dict[str, dict[str, StrongholdDiaryEffectHistoryOut]]:
    return {
        group: {
            entry_id: StrongholdDiaryEffectHistoryOut(
                versions=list(reversed(timeline.versions)),
                older_count=timeline.count - len(timeline.versions),
                # A missing entry in an incomplete catalog cannot be confirmed as absent.
                has_gap=timeline.has_gap or timeline.covered_incomplete_periods < incomplete_periods,
                reference=reference,
            )
            for entry_id, timeline in entries.items()
        }
        for group, entries in timelines.items()
    }


def _resolve_traits(row: StrongholdVersion, catalog: dict, trait_ids: list[str]) -> list[StrongholdTraitOut]:
    seen = set()
    resolved = []
    for trait_id in trait_ids:
        if trait_id in seen:
            continue
        seen.add(trait_id)
        entry = display_entry(row, "trait", trait_id, catalog=catalog)
        resolved.append(
            StrongholdTraitOut(
                id=trait_id,
                name=entry.get("name"),
                description=entry.get("description"),
                icon_url=entry.get("icon_url"),
            )
        )
    return resolved


def _build_operator_index(row: StrongholdVersion, catalog: dict) -> dict:
    game_ops = catalog.get("game", {}).get("operator", {})
    by_primary: dict[str, list[tuple[str, dict]]] = {}
    by_chess: dict[str, dict] = {}
    for chess_id, unit in game_ops.items():
        if not isinstance(unit, dict):
            continue
        by_chess[chess_id] = unit
        keys = {k for k in (unit.get("char_id"), unit.get("primary_char_id")) if k}
        for key in keys:
            by_primary.setdefault(key, []).append((chess_id, unit))
    bond_ids = catalog_entry_ids(catalog, "bond")
    bond_by_chess: dict[str, dict[str, StrongholdDiaryOperatorBondOut]] = {}
    bond_by_char: dict[str, dict[str, StrongholdDiaryOperatorBondOut]] = {}
    any_bond_roster = False
    for bond_id in bond_ids:
        bond = display_entry(row, "bond", bond_id, catalog=catalog)
        operators = bond.get("operators")
        if not isinstance(operators, list):
            continue
        any_bond_roster = True
        bond_out = StrongholdDiaryOperatorBondOut(
            bond_id=bond_id,
            name=bond.get("name"),
            icon_url=bond.get("icon_url"),
        )
        for op in operators:
            if not isinstance(op, dict):
                continue
            if op_id := op.get("id"):
                bond_by_chess.setdefault(op_id, {})[bond_id] = bond_out
            if op_char := op.get("char_id"):
                bond_by_char.setdefault(op_char, {})[bond_id] = bond_out
    return {
        "by_primary": by_primary,
        "by_chess": by_chess,
        "bond_by_chess": bond_by_chess,
        "bond_by_char": bond_by_char,
        "any_bond_roster": any_bond_roster,
    }


def _operator_card(
    row: StrongholdVersion,
    period: CatalogPeriod,
    char_id: str,
    observed_chess: set[str],
    op_index: dict,
    trait_cache: dict[str, StrongholdTraitOut],
) -> StrongholdDiaryEffectVersionOut | None:
    catalog, revision = period.snapshot
    matched_primary = op_index["by_primary"].get(char_id, [])
    matched_backup = [
        (chess_id, op_index["by_chess"][chess_id])
        for chess_id in observed_chess
        if chess_id in op_index["by_chess"] and op_index["by_chess"][chess_id].get("char_id") is None
    ]
    matched = matched_primary or matched_backup
    if not matched:
        return None
    branch = display_entry(row, "operator_branch", char_id, catalog=catalog)
    name = profession = tier = None
    normal_chess_ids: set[str] = set()
    normal_trait_ids: list[str] = []
    elite_trait_ids: list[str] = []
    has_normal_traits = False
    has_elite_traits = False
    normal_trait_unknown = False
    elite_trait_unknown = False
    for chess_id, unit in matched:
        normal_id = unit.get("normal_chess_id") or chess_id
        normal_chess_ids.add(normal_id)
        if unit.get("tier") is not None and tier is None:
            tier = unit.get("tier")
        if matched_primary:
            if unit.get("name") and name is None:
                name = unit.get("name")
            if unit.get("profession") and profession is None:
                profession = unit.get("profession")
        traits = unit.get("traits")
        is_elite = unit.get("is_elite")
        if is_elite is True:
            if isinstance(traits, list):
                has_elite_traits = True
                elite_trait_ids.extend(traits)
            else:
                elite_trait_unknown = True
        else:
            if isinstance(traits, list):
                has_normal_traits = True
                normal_trait_ids.extend(traits)
            else:
                normal_trait_unknown = True

    bond_map: dict[str, StrongholdDiaryOperatorBondOut] = {}
    for normal_id in normal_chess_ids:
        bond_map.update(op_index["bond_by_chess"].get(normal_id, {}))
    bond_map.update(op_index["bond_by_char"].get(char_id, {}))
    bonds = [bond_map[bid] for bid in sorted(bond_map)]

    def resolve_cached(trait_ids: list[str]) -> list[StrongholdTraitOut]:
        seen = set()
        result = []
        for trait_id in trait_ids:
            if trait_id in seen:
                continue
            seen.add(trait_id)
            if trait_id not in trait_cache:
                entry = display_entry(row, "trait", trait_id, catalog=catalog)
                trait_cache[trait_id] = StrongholdTraitOut(
                    id=trait_id,
                    name=entry.get("name"),
                    description=entry.get("description"),
                    icon_url=entry.get("icon_url"),
                )
            result.append(trait_cache[trait_id])
        return result

    normal_traits = resolve_cached(normal_trait_ids) if has_normal_traits else None
    elite_traits = resolve_cached(elite_trait_ids) if has_elite_traits else None
    revision_at = ensure(revision.starts_at) if revision else None
    return StrongholdDiaryEffectVersionOut(
        name=name,
        version_id=row.version_id,
        resource_revision=revision_out(revision),
        revision_at=revision_at,
        partial=not matched
        or (normal_trait_unknown and not has_normal_traits)
        or (elite_trait_unknown and not has_elite_traits),
        profession=profession,
        branch_id=branch.get("branch_id"),
        branch_name=branch.get("branch_name"),
        tier=tier,
        bonds=bonds if bonds or op_index["any_bond_roster"] else None,
        normal_traits=normal_traits,
        elite_traits=elite_traits,
    )


def merge_diary_effects(
    version_periods: Sequence[tuple[StrongholdVersion, Iterable[CatalogPeriod], bool]],
    *,
    operator_ids: Iterable[str] = (),
    operator_chess: Mapping[tuple[str | None, str], set[str]] | None = None,
) -> dict[str, dict[str, StrongholdDiaryEffectHistoryOut]]:
    """Build cross-version merged effect histories for strategies, bonds, and requested operators."""
    flattened = [
        (row, period, reference, idx)
        for row, periods, reference in version_periods
        for idx, period in enumerate(periods)
    ]
    flattened.sort(key=_period_sort_key)
    all_reference = bool(flattened) and all(item[2] for item in flattened)
    timelines: dict[str, dict[str, _Timeline]] = {"strategy": {}, "bond": {}, "operator": {}}
    requested_ops = tuple(dict.fromkeys(operator_ids))
    chess_map = operator_chess or {}
    incomplete_periods = 0
    for index, (row, period, _, _) in enumerate(flattened):
        catalog, revision = period.snapshot
        incomplete_periods += not period.complete
        revision_at = ensure(revision.starts_at) if revision else None
        for group in ("strategy", "bond"):
            entries = timelines[group]
            for entry_id in catalog_entry_ids(catalog, group):
                timeline = entries.get(entry_id)
                if timeline is None:
                    entries[entry_id] = timeline = _Timeline()
                entry = display_entry(row, group, entry_id, catalog=catalog)
                is_bond = group == "bond"
                roster_unknown = is_bond and entry.get("show_operators") is not False and "operators" not in entry
                timeline.covered_incomplete_periods += not period.complete
                card = StrongholdDiaryEffectVersionOut(
                    **{key: entry[key] for key in _DISPLAY_FIELDS if key in entry},
                    version_id=row.version_id,
                    resource_revision=revision_out(revision),
                    revision_at=revision_at,
                    operators=entry.get("operators") if is_bond else None,
                    show_operators=entry.get("show_operators") if is_bond else None,
                    # The other source may supply all the relevant fields for this effect.
                    partial=not entry.get("description") or roster_unknown,
                )
                timeline.add(card, index, catalog_complete=period.complete)
        if requested_ops:
            op_index = _build_operator_index(row, catalog)
            trait_cache: dict[str, StrongholdTraitOut] = {}
            op_entries = timelines["operator"]
            for char_id in requested_ops:
                card = _operator_card(
                    row, period, char_id, chess_map.get((row.version_id, char_id), set()), op_index, trait_cache
                )
                if card is None:
                    continue
                timeline = op_entries.get(char_id)
                if timeline is None:
                    op_entries[char_id] = timeline = _Timeline()
                timeline.covered_incomplete_periods += not period.complete
                timeline.add(card, index, catalog_complete=period.complete, operator=True)
    return _finalize_timelines(timelines, incomplete_periods, reference=all_reference)


def diary_effects(
    row: StrongholdVersion, periods: Iterable[CatalogPeriod], *, reference: bool = False
) -> dict[str, dict[str, StrongholdDiaryEffectHistoryOut]]:
    result = merge_diary_effects([(row, periods, reference)])
    return {"strategy": result["strategy"], "bond": result["bond"]}
