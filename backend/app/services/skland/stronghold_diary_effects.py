"""Project the overlapping resource catalogs into the diary's bounded effect histories."""

from collections import deque
from collections.abc import Iterable
from dataclasses import dataclass, field

from app.core.timeutil import ensure
from app.models.arknights_stronghold import StrongholdVersion
from app.schemas.stronghold import (
    StrongholdBondOperatorOut,
    StrongholdDiaryEffectHistoryOut,
    StrongholdDiaryEffectVersionOut,
)
from app.services.skland.stronghold_catalog_archive import CatalogPeriod
from app.services.skland.stronghold_resources import catalog_entry_ids, display_entry, revision_out

_DISPLAY_LIMIT = 3
_DISPLAY_FIELDS = ("name", "description", "icon_url")


@dataclass
class _Timeline:
    versions: deque[StrongholdDiaryEffectVersionOut] = field(default_factory=lambda: deque(maxlen=_DISPLAY_LIMIT))
    count: int = 0
    last_period: int = -2
    has_gap: bool = False

    def add(self, card: StrongholdDiaryEffectVersionOut, period: int, *, is_bond: bool) -> None:
        previous = self.versions[-1] if self.versions else None
        roster = _roster(card)
        roster_unknown = is_bond and card.show_operators is not False and roster is None
        self.has_gap |= roster_unknown
        if (
            previous
            and card.partial
            and (
                card.revision_at is None
                or (previous.revision_at is not None and card.revision_at <= previous.revision_at)
            )
        ):
            # A source gap can expose an older stamp from the remaining source. Keep the last verified card.
            return

        merge = False
        if previous and self.last_period == period - 1 and not (previous.partial or card.partial):
            old_roster = _roster(previous)
            if old_roster is not None and roster is not None:
                card.added_operators = [roster[key] for key in sorted(roster.keys() - old_roster.keys())]
                card.removed_operators = [old_roster[key] for key in sorted(old_roster.keys() - roster.keys())]
            merge = (
                not roster_unknown
                and (card.show_operators is False) == (previous.show_operators is False)
                and (None if roster is None else roster.keys()) == (None if old_roster is None else old_roster.keys())
                and all(getattr(card, field) == getattr(previous, field) for field in _DISPLAY_FIELDS)
            )

        if merge:
            card.added_operators = previous.added_operators
            card.removed_operators = previous.removed_operators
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


def diary_effects(
    row: StrongholdVersion, periods: Iterable[CatalogPeriod], *, reference: bool = False
) -> dict[str, dict[str, StrongholdDiaryEffectHistoryOut]]:
    timelines: dict[str, dict[str, _Timeline]] = {"strategy": {}, "bond": {}}
    has_gap = False
    for index, period in enumerate(periods):
        catalog, revision = period.snapshot
        has_gap |= not period.complete
        revision_at = ensure(revision.starts_at) if revision else None
        for group, entries in timelines.items():
            for entry_id in catalog_entry_ids(catalog, group):
                timeline = entries.get(entry_id)
                if timeline is None:
                    entries[entry_id] = timeline = _Timeline()
                entry = display_entry(row, group, entry_id, catalog=catalog)
                card = StrongholdDiaryEffectVersionOut(
                    **{key: entry[key] for key in _DISPLAY_FIELDS if key in entry},
                    version_id=row.version_id,
                    resource_revision=revision_out(revision),
                    revision_at=revision_at,
                    operators=entry.get("operators") if group == "bond" else None,
                    show_operators=entry.get("show_operators") if group == "bond" else None,
                    partial=not period.complete,
                )
                timeline.add(card, index, is_bond=group == "bond")

    return {
        group: {
            entry_id: StrongholdDiaryEffectHistoryOut(
                versions=list(reversed(timeline.versions)),
                older_count=timeline.count - len(timeline.versions),
                has_gap=has_gap or timeline.has_gap,
                reference=reference,
            )
            for entry_id, timeline in entries.items()
        }
        for group, entries in timelines.items()
    }
