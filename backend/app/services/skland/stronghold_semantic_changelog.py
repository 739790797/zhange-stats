"""Compare resolved gameplay data and collect logs from accepted version snapshots."""

from __future__ import annotations

import logging
import re
from collections import defaultdict
from datetime import datetime

from app.core.biz_logging import clear_log_until_change, log_until_change
from app.core.timeutil import to_naive
from app.models.arknights_stronghold import StrongholdVersion
from app.schemas.stronghold import (
    StrongholdChangelogChangeOut,
    StrongholdChangelogDetailOut,
    StrongholdChangelogFieldOut,
    StrongholdChangelogSectionsOut,
)
from app.services.skland.stronghold_catalog_archive import archive_catalog, read_catalog_revision
from app.services.skland.stronghold_changelog_snapshot import PHASES, SNAPSHOT_VERSION

logger = logging.getLogger(__name__)
HISTORY_KEY = "changelog_snapshots"
GROUPS = ("strategy", "bond", "item", "operator")
KIND_ORDER = {"added": 0, "modified": 1, "removed": 2}
_PHASE_LABELS = {"normal": "普通", "elite": "精锐"}
_PRIMARY_FIELDS = {"名称": 0, "效果说明": 1}


def _comparable(value):
    if isinstance(value, str):
        text = re.sub(r"\s+", " ", value).strip()
        return re.sub(r"(?<=>) (?=[\u3400-\u9fff])|(?<=[\u3400-\u9fff]) (?=[\u3400-\u9fff])", "", text)
    if isinstance(value, list):
        return sorted(_comparable(item) for item in value)
    return value


def _details(old: dict, new: dict) -> list[dict]:
    keys = sorted(old.keys() | new.keys(), key=lambda key: (_PRIMARY_FIELDS.get(key, 2), key))
    return [
        {"label": key, "before": old.get(key), "after": new.get(key)}
        for key in keys
        if _comparable(old.get(key)) != _comparable(new.get(key))
    ]


def _card(key: str, old: dict, new: dict) -> dict:
    current = new or old
    details = _details(
        {"名称": old["name"], **old["fields"]} if old else {},
        {"名称": new["name"], **new["fields"]} if new else {},
    )
    return {
        "item_id": key,
        "name": current["name"],
        "kind": "modified" if old and new else "added" if new else "removed",
        "icon_url": current.get("icon_url"),
        "fields": [field for field in details if field["label"] != "名称" or old and new],
    }


def _substitute_icons(old: dict, new: dict, fields: list[dict], kind: str) -> dict[str, dict[str, list[str]]]:
    old_icons, new_icons = old.get("field_icons", {}), new.get("field_icons", {})
    result = {}
    for field in fields:
        label = field["label"]
        if not label.startswith("替补"):
            continue
        icons = {
            "before": old_icons.get(label, []) if kind != "added" else [],
            "after": new_icons.get(label, []) if kind != "removed" else [],
        }
        if icons["before"] or icons["after"]:
            result[label] = icons
    return result


def separate_substitute_fields(raw_sections: dict) -> dict:
    sections = {**raw_sections}
    other_by_id = {card["item_id"]: {**card} for card in sections.get("other", [])}
    operators = []
    for card in sections.get("operator", []):
        substitute_fields = [field for field in card.get("fields", []) if field["label"].startswith("替补")]
        if not substitute_fields:
            operators.append(card)
            continue

        fields = [field for field in card.get("fields", []) if not field["label"].startswith("替补")]
        icons = card.get("field_icons") or {}
        substitute_labels = {field["label"] for field in substitute_fields}
        operator = {
            **card,
            "fields": fields,
            "field_icons": {label: value for label, value in icons.items() if label not in substitute_labels},
        }
        phase_changed = any(
            phase.get("traits_changed")
            or phase.get("fields")
            or any(bond.get("kind") != "retained" for bond in phase.get("bonds", []))
            for phase in card.get("phases", [])
        )
        if card["kind"] != "modified" or fields or phase_changed:
            operators.append(operator)

        other = other_by_id.get(card["item_id"], {})
        existing_fields = {field["label"]: field for field in other.get("fields", [])}
        existing_fields.update({field["label"]: field for field in substitute_fields})
        existing_icons = other.get("field_icons", {})
        other_by_id[card["item_id"]] = {
            **other,
            "item_id": card["item_id"],
            "name": card["name"],
            "kind": card["kind"],
            "fields": list(existing_fields.values()),
            "field_icons": {
                **existing_icons,
                **{label: value for label, value in icons.items() if label in substitute_labels},
            },
        }

    sections["operator"] = operators
    sections["other"] = list(other_by_id.values())
    return sections


def _ids(phase: dict) -> set[str]:
    return set(phase.get("bonds", []))


def _membership(snapshot: dict) -> dict:
    result = defaultdict(lambda: defaultdict(set))
    for operator_id, operator in snapshot["operator"].items():
        for phase, unit in operator["phases"].items():
            for bond_id in _ids(unit):
                result[bond_id][operator_id].add(phase)
    return result


def _phase_label(phases: set[str]) -> str | None:
    return "both" if len(phases) == len(PHASES) else next(iter(phases), None)


def _member_identity(operator_id: str, operator: dict) -> dict:
    return {
        "operator_id": operator_id,
        "char_id": operator["char_id"],
        "name": operator["name"],
        "shop_level": operator["shop_level"],
    }


def _member_changes(old: dict, new: dict, before: dict, after: dict) -> list[dict]:
    result = []
    for operator_id in old.keys() | new.keys():
        left, right = old.get(operator_id, set()), new.get(operator_id, set())
        for kind, phases, snapshot in (("added", right - left, after), ("removed", left - right, before)):
            if not phases:
                continue
            result.append(
                {
                    **_member_identity(operator_id, snapshot["operator"][operator_id]),
                    "kind": kind,
                    "phase": _phase_label(phases),
                }
            )
    return sorted(result, key=lambda member: (member["shop_level"], member["operator_id"], KIND_ORDER[member["kind"]]))


def _member_roster(old: dict, new: dict, before: dict, after: dict) -> list[dict]:
    result = []
    for operator_id in old.keys() | new.keys():
        left, right = old.get(operator_id, set()), new.get(operator_id, set())
        old_operator = before["operator"].get(operator_id) if left else None
        new_operator = after["operator"].get(operator_id) if right else None
        operator = new_operator or old_operator
        member = {
            **_member_identity(operator_id, operator),
            "phase": _phase_label(right or left),
            "added_phase": _phase_label(right - left),
            "removed_phase": _phase_label(left - right),
        }
        if old_operator and new_operator and old_operator["shop_level"] != new_operator["shop_level"]:
            member["previous_shop_level"] = old_operator["shop_level"]
        result.append(member)
    return sorted(result, key=lambda member: (member["shop_level"], member["operator_id"]))


def _compatible_snapshots(before: dict, after: dict) -> bool:
    return before.get("schema_version") == after.get("schema_version") == SNAPSHOT_VERSION


def archived_bond_rosters(before: dict, after: dict, bond_ids: set[str]) -> dict[str, list[dict]]:
    if not bond_ids or not _compatible_snapshots(before, after):
        return {}
    left, right = _membership(before), _membership(after)
    return {
        key: _member_roster(left[key], right[key], before, after)
        for key in bond_ids & (before["bond"].keys() | after["bond"].keys())
    }


def _bond_tags(old: dict, new: dict, before: dict, after: dict) -> list[dict]:
    left, right = _ids(old), _ids(new)
    result = []
    for key in sorted(left | right):
        kind = "retained" if key in left and key in right else "added" if key in right else "removed"
        bond = (after if key in right else before)["bond"][key]
        result.append({"id": key, "name": bond["name"], "icon_url": bond.get("icon_url"), "kind": kind})
    return result


def _trait_numeric_changes(left: dict, right: dict, descriptions: list[str]) -> list[dict]:
    left_values = {_comparable(key): value for key, value in left.get("trait_numbers", {}).items()}
    right_values = {_comparable(key): value for key, value in right.get("trait_numbers", {}).items()}
    result = []
    for text in sorted(left_values.keys() & right_values.keys()):
        old, new = left_values[text], right_values[text]
        for field in _details(old, new):
            if field["before"] is not None and field["after"] is not None:
                field["label"] = f"{text} · {field['label']}" if len(descriptions) > 1 else field["label"]
                result.append(field)
    return result


def _operator_phases(old: dict, new: dict, before: dict, after: dict) -> list[dict]:
    phases = []
    for phase in PHASES:
        left, right = old.get(phase, {}), new.get(phase, {})
        if not left and not right:
            continue
        old_text, new_text = left.get("traits", []), right.get("traits", [])
        traits_changed = _comparable(old_text) != _comparable(new_text)
        fields = _details(left.get("fields", {}), right.get("fields", {}))
        fields.extend(_trait_numeric_changes(left, right, new_text))
        if bool(left) != bool(right) and old and new:
            fields.insert(0, {"label": "可用状态", "before": bool(left), "after": bool(right)})
        phases.append(
            {
                "phase": phase,
                "bonds": _bond_tags(left, right, before, after),
                "traits_before": old_text if traits_changed else [],
                "traits_after": new_text if traits_changed else [],
                "traits_changed": traits_changed,
                "fields": fields,
            }
        )
    # Ignore rendering-only whitespace when determining whether both phases share a line.
    if len(phases) == 2:
        normal, elite = phases
        if all(normal[key] == elite[key] for key in normal if key != "phase"):
            return [{**normal, "phase": "both"}]
    return phases


def _item_details(old: dict, new: dict) -> list[dict]:
    before, after = old.get("phases", {}), new.get("phases", {})
    normal, elite = [_details(before.get(phase, {}), after.get(phase, {})) for phase in PHASES]
    if normal == elite or not ("elite" in before or "elite" in after):
        return normal
    return [
        {**field, "label": f"{_PHASE_LABELS[phase]} · {field['label']}"}
        for phase, fields in zip(PHASES, (normal, elite), strict=True)
        for field in fields
    ]


def compare_changelog_snapshots(before: dict, after: dict) -> StrongholdChangelogSectionsOut:
    if not _compatible_snapshots(before, after):
        raise ValueError("Incompatible Stronghold changelog snapshots")
    sections = {}
    members_before, members_after = _membership(before), _membership(after)
    for group in GROUPS:
        left, right = before[group], after[group]
        cards = []
        for key in sorted(left.keys() | right.keys()):
            old, new = left.get(key, {}), right.get(key, {})
            card = _card(key, old, new)
            changed = bool(card["fields"])
            if group == "bond":
                card["members"] = (
                    _member_changes(members_before[key], members_after[key], before, after)
                    if (new or old).get("show_members")
                    else []
                )
                changed |= bool(card["members"])
            elif group == "item":
                card["skill_icon_id"] = (new or old).get("skill_icon_id")
                card["fields"].extend(_item_details(old, new))
                changed = bool(card["fields"])
            elif group == "operator":
                phases = _operator_phases(old.get("phases", {}), new.get("phases", {}), before, after)
                card.update(
                    char_id=(new or old)["char_id"],
                    shop_level=(new or old)["shop_level"],
                    phases=phases,
                    field_icons=_substitute_icons(old, new, card["fields"], card["kind"]),
                )
                changed |= any(
                    phase["traits_changed"]
                    or phase["fields"]
                    or any(tag["kind"] != "retained" for tag in phase["bonds"])
                    for phase in phases
                )
            if changed or card["kind"] != "modified":
                if group == "bond":
                    card["roster"] = _member_roster(members_before[key], members_after[key], before, after)
                cards.append(card)
        sections[group] = sorted(
            cards, key=lambda row: (KIND_ORDER[row["kind"]], row.get("shop_level", 0), row["item_id"])
        )
    sections["other"] = []
    return StrongholdChangelogSectionsOut.model_validate(separate_substitute_fields(sections))


# The original API remains readable to clients that do not yet support sections.
_LEGACY_LABELS = {"名称": "name", "效果说明": "description", "初始生命值": "initial_hp", "商店等级": "tier"}


def _legacy_fields(fields: list[StrongholdChangelogDetailOut]) -> list[StrongholdChangelogFieldOut]:
    return [
        StrongholdChangelogFieldOut(field=_LEGACY_LABELS[field.label], before=field.before, after=field.after)
        for field in fields
        if field.label in _LEGACY_LABELS
    ]


def legacy_changes(sections: StrongholdChangelogSectionsOut) -> list[StrongholdChangelogChangeOut]:
    changes = []
    for category in ("strategy", "bond", "operator"):
        for card in getattr(sections, category):
            fields = _legacy_fields(card.fields)
            if category == "operator":
                traits_before = list(dict.fromkeys(text for phase in card.phases for text in phase.traits_before))
                traits_after = list(dict.fromkeys(text for phase in card.phases for text in phase.traits_after))
                if any(phase.traits_changed for phase in card.phases):
                    fields.append(StrongholdChangelogFieldOut(field="traits", before=traits_before, after=traits_after))
            changes.append(
                StrongholdChangelogChangeOut(
                    category=category,
                    item_id=card.item_id,
                    name=card.name,
                    kind=card.kind,
                    fields=fields,
                    icon_url=card.icon_url,
                    avatar_char_id=getattr(card, "char_id", None),
                    shop_level=getattr(card, "shop_level", None),
                )
            )
    return changes


def _snapshots(row: StrongholdVersion) -> list[dict]:
    return (row.catalog_history or {}).get(HISTORY_KEY, [])


def _save_snapshots(row: StrongholdVersion, snapshots: list[dict]) -> None:
    row.catalog_history = {**(row.catalog_history or {}), HISTORY_KEY: snapshots}


def accept_changelog_snapshot(
    row: StrongholdVersion, snapshot: dict, now: datetime, *, activity_digest: str | None = None
) -> None:
    now = to_naive(now)
    if not row.starts_at or now < to_naive(row.starts_at) or row.ends_at and now >= to_naive(row.ends_at):
        return
    key = "stronghold.changelog.archive"
    try:
        digest = archive_catalog(snapshot)
    except (OSError, ValueError) as exc:
        log_until_change(logger, key, "Stronghold changelog archive failed: %s", type(exc).__name__)
        return
    clear_log_until_change(key)
    revisions = _snapshots(row)
    if not revisions or revisions[-1]["digest"] != digest:
        _save_snapshots(
            row,
            [
                *revisions,
                {
                    "digest": digest,
                    "observed_at": now.isoformat(),
                    "schema_version": SNAPSHOT_VERSION,
                    "activity_digest": activity_digest,
                },
            ],
        )


def _preceding_release(row: StrongholdVersion, previous: StrongholdVersion | None) -> dict | None:
    if not previous or not row.starts_at or not previous.ends_at or previous.season_id != row.season_id:
        return None
    boundary = to_naive(previous.ends_at)
    if boundary > to_naive(row.starts_at):
        return None
    eligible = [
        revision for revision in _snapshots(previous) if datetime.fromisoformat(revision["observed_at"]) < boundary
    ]
    return eligible[-1] if eligible else None


def _manual_pair_exists(row: StrongholdVersion, previous_version_id: str) -> bool:
    for revision in (row.catalog_history or {}).get("game", []):
        entry = revision.get("changelog") or {}
        source = entry.get("source") or {}
        if (
            source.get("method") == "manual_cross_version"
            and (source.get("before") or {}).get("version_id") == previous_version_id
        ):
            return True
    return False


def collect_semantic_changelog(row: StrongholdVersion, previous: StrongholdVersion | None) -> None:
    revisions = _snapshots(row)
    if not revisions:
        return
    updated = list(revisions)
    for index, revision in enumerate(revisions):
        if "comparison" in revision:
            continue
        baseline = revisions[index - 1] if index else _preceding_release(row, previous)
        if baseline is None:
            continue
        previous_version_id = row.version_id if index else previous.version_id
        if not index and _manual_pair_exists(row, previous_version_id):
            continue
        if not baseline.get("schema_version") == revision.get("schema_version") == SNAPSHOT_VERSION:
            continue
        before, after = (read_catalog_revision(entry["digest"]) for entry in (baseline, revision))
        if not before or not after:
            continue
        sections = compare_changelog_snapshots(before, after).model_dump()
        updated[index] = {
            **revision,
            "comparison": {
                "previous_version_id": previous_version_id,
                "before_digest": baseline["digest"],
                "sections": sections if any(sections.values()) else None,
            },
        }
    if updated != revisions:
        _save_snapshots(row, updated)
