"""Aggregate the site's records for a date range, merged by entry ID across versions."""

from collections import Counter, defaultdict
from collections.abc import Iterable

from app.core.timeutil import to_naive
from app.schemas.stronghold import (
    StrongholdCoverageOut,
    StrongholdDiaryBondOut,
    StrongholdDiaryOperatorOut,
    StrongholdDiaryStrategyOut,
    StrongholdLayerMemberOut,
    StrongholdLayerOut,
    StrongholdMemberOut,
    StrongholdPopularBondOut,
    StrongholdRankOut,
    StrongholdStrategyMemberOut,
)
from app.services.skland.arknights_identity import RoleKey


def _collect_diary_views(
    views: Iterable,
    *,
    selected_member: int | None,
    names: dict[RoleKey, str | None],
) -> dict:
    members: dict[int, StrongholdMemberOut] = {}
    role_names = defaultdict(set)
    member_names = defaultdict(set)
    member_matches = defaultdict(set)
    match_ids = set()
    selected_names = set()
    owners = defaultdict(set)
    roles_with_bonds = set()
    wins = defaultdict(dict)
    strategy_views = defaultdict(set)
    strategy_fallbacks: dict[str, dict] = defaultdict(dict)
    strategy_versions: dict[str, tuple[str, str | None]] = {}
    role_rosters: dict[tuple, tuple[tuple, list[dict]]] = {}
    for row in views:
        identity = (row.match_id, row.channel_id, row.uid)
        members.setdefault(
            row.member_id,
            StrongholdMemberOut(id=row.member_id, nickname=row.nickname, avatar_url=row.avatar_url),
        )
        owners[identity].add(row.member_id)
        member_matches[row.member_id].add(row.match_id)
        match_ids.add(row.match_id)
        name = names.get((row.member_id, row.channel_id, row.uid))
        if name:
            role_names[identity].add(name)
            member_names[row.member_id].add(name)
            if row.member_id == selected_member:
                selected_names.add(name)
        if row.bonds_known:
            roles_with_bonds.add(identity)
        if row.strategy_id:
            strategy_id = row.strategy_id
            strategy_views[identity].add(strategy_id)
            fallback = strategy_fallbacks[strategy_id]
            for field in ("name", "icon_url", "description"):
                if value := getattr(row, f"strategy_{field}"):
                    fallback[field] = min(fallback.get(field, value), value)
            if row.version_id:
                strategy_versions[strategy_id] = (row.season_id, row.version_id)
        if row.roster:
            snapshot_order = (to_naive(row.ended_at), row.source_view_key or "")
            previous = role_rosters.get(identity)
            if previous is None or snapshot_order > previous[0]:
                role_rosters[identity] = (snapshot_order, row.roster)
        if row.complete_state is True:
            previous = wins[row.member_id].get(row.match_id)
            if previous is None or (row.pass_round is not None and row.pass_round > previous):
                wins[row.member_id][row.match_id] = row.pass_round

    for member_id, member in members.items():
        member.role_names = sorted(member_names[member_id])

    return {
        "members": members,
        "role_names": role_names,
        "member_matches": member_matches,
        "match_ids": match_ids,
        "selected_names": selected_names,
        "owners": owners,
        "roles_with_bonds": roles_with_bonds,
        "wins": wins,
        "strategy_views": strategy_views,
        "strategy_fallbacks": strategy_fallbacks,
        "strategy_versions": strategy_versions,
        "role_rosters": role_rosters,
    }


def _collect_diary_operators(
    role_rosters: dict[tuple, tuple[tuple, str | None, list[dict]]],
) -> tuple[Counter, dict, dict]:
    counts: Counter[str] = Counter()
    chess_by_version_char: dict[tuple[str | None, str], set[str]] = defaultdict(set)
    fallbacks: dict[str, dict] = defaultdict(dict)
    for _, version_id, roster in role_rosters.values():
        for unit in roster:
            if not isinstance(unit, dict):
                continue
            chess_id = unit.get("id")
            char_id = unit.get("char_id") or chess_id
            if not isinstance(char_id, str) or not char_id:
                continue
            counts[char_id] += 1
            if isinstance(chess_id, str) and chess_id:
                chess_by_version_char[(version_id, char_id)].add(chess_id)
            fallback = fallbacks[char_id]
            for field in ("name", "profession", "branch_id", "branch_name", "tier"):
                value = unit.get(field)
                if value is not None and field not in fallback:
                    fallback[field] = value
    return counts, chess_by_version_char, fallbacks


def _build_member_ranking(members: dict[int, StrongholdMemberOut], member_matches: dict, wins: dict) -> list:
    ranked_members = sorted(member_matches, key=lambda member_id: (-len(member_matches[member_id]), member_id))
    ranking = []
    for index, member_id in enumerate(ranked_members[:3], 1):
        rounds = wins.get(member_id, {})
        ranking.append(
            StrongholdRankOut(
                rank=index,
                member=members[member_id],
                matches=len(member_matches[member_id]),
                wins=len(rounds),
                rounds=sum(rounds.values()) if rounds and None not in rounds.values() else None,
            )
        )
    return ranking


def _count_role_views(roles: Iterable, owners: dict, members: dict[int, StrongholdMemberOut]) -> dict:
    member_counts = Counter()
    unattributed_count = 0
    for role in roles:
        # Several site members may sync the same role view. Count the view once without assigning an owner.
        if len(owners[role]) == 1:
            (member_id,) = owners[role]
            member_counts[member_id] += 1
        else:
            unattributed_count += 1
    return {
        "count": len(roles),
        "contributors": [
            StrongholdStrategyMemberOut(member=members[member_id], count=count)
            for member_id, count in sorted(member_counts.items(), key=lambda item: (-item[1], item[0]))
        ],
        "unattributed_count": unattributed_count,
    }


def _collect_diary_bonds(bonds: Iterable) -> dict:
    bond_names: dict[str, str] = {}
    icons: dict[str, str] = {}
    bond_roles = defaultdict(set)
    role_layers = defaultdict(set)
    team_layers = defaultdict(set)
    unknown_layers = set()
    bond_versions: dict[str, tuple[str, str | None]] = {}
    for row in bonds:
        bond_id = row.bond_id
        if row.name:
            bond_names[bond_id] = min(bond_names.get(bond_id, row.name), row.name)
        if row.icon_url:
            icons[bond_id] = min(icons.get(bond_id, row.icon_url), row.icon_url)
        if row.version_id:
            bond_versions[bond_id] = (row.season_id, row.version_id)
        if row.active is not True:
            continue
        role = (row.match_id, row.channel_id, row.uid)
        bond_roles[bond_id].add(role)
        if row.layer is None:
            continue
        if row.layer_scope == "team":
            team_layers[(row.match_id, bond_id)].add(row.layer)
        else:
            # Count the recorded view without inferring who produced the layers.
            role_layers[(*role, bond_id)].add(row.layer)
            if row.layer_scope != "role":
                unknown_layers.add(role)
    return {
        "bond_names": bond_names,
        "icons": icons,
        "bond_roles": bond_roles,
        "role_layers": role_layers,
        "team_layers": team_layers,
        "unknown_layers": unknown_layers,
        "bond_versions": bond_versions,
    }


def _aggregate_bond_layers(
    role_layers: dict,
    team_layers: dict,
    owners: dict,
    role_names: dict,
    members: dict[int, StrongholdMemberOut],
    bond_display,
) -> tuple[Counter, list[StrongholdLayerOut], set, set]:
    layers = Counter()
    unattributed = Counter()
    contributors = defaultdict(Counter)
    contributor_names = defaultdict(set)
    roles_with_layers = set()
    conflicting_roles = set()
    for role_bond, values in role_layers.items():
        role, bond_id = role_bond[:3], role_bond[-1]
        if len(values) != 1:
            conflicting_roles.add(role)
            continue
        value = next(iter(values))
        roles_with_layers.add(role)
        layers[bond_id] += value
        if len(owners[role]) == 1:
            member_id = next(iter(owners[role]))
            contributors[bond_id][member_id] += value
            contributor_names[bond_id, member_id].update(role_names[role])
        else:
            unattributed[bond_id] += value
    team_totals = Counter()
    for (_, bond_id), values in team_layers.items():
        if len(values) == 1:
            team_totals[bond_id] += next(iter(values))
    layer_stats = [
        StrongholdLayerOut(
            **bond_display(bond_id),
            layers=layers[bond_id],
            unattributed_layers=unattributed[bond_id],
            team_layers=team_totals.get(bond_id),
            contributors=[
                StrongholdLayerMemberOut(
                    member=members[member_id].model_copy(
                        update={"role_names": sorted(contributor_names[bond_id, member_id])}
                    ),
                    layers=member_layers,
                )
                for member_id, member_layers in sorted(
                    contributors[bond_id].items(), key=lambda item: (-item[1], item[0])
                )
            ],
        )
        for bond_id in sorted(layers.keys() | team_totals.keys(), key=lambda bond: (-layers[bond], bond))
    ]
    return layers, layer_stats, roles_with_layers, conflicting_roles


def aggregate_diary(
    views: Iterable,
    bonds: Iterable,
    display_entry,
    *,
    entry_history,
    catalog_bonds: set[str],
    catalog_strategies: set[str],
    selected_member: int | None,
    names: dict[RoleKey, str | None],
    operator_counts: Counter[str] | None = None,
    operator_fallbacks: dict[str, dict] | None = None,
    operator_display=None,
    operator_history=None,
):
    collected = _collect_diary_views(views, selected_member=selected_member, names=names)
    members = collected["members"]
    owners = collected["owners"]
    ranking = _build_member_ranking(members, collected["member_matches"], collected["wins"])

    strategy_roles = defaultdict(set)
    for role, ids in collected["strategy_views"].items():
        if len(ids) == 1:
            (strategy_id,) = ids
            strategy_roles[strategy_id].add(role)
    strategies = [
        StrongholdDiaryStrategyOut(
            strategy_id=strategy_id,
            effect_history=entry_history(strategy_id, "strategy"),
            **_count_role_views(strategy_roles.get(strategy_id, ()), owners, members),
            **{**collected["strategy_fallbacks"][strategy_id], **display_entry(strategy_id, "strategy")},
        )
        for strategy_id in sorted(
            catalog_strategies | strategy_roles.keys(),
            key=lambda item: (-len(strategy_roles.get(item, ())), item),
        )
    ]

    bond_data = _collect_diary_bonds(bonds)
    bond_roles = bond_data["bond_roles"]

    def bond_display(bond_id: str):
        return {
            "bond_id": bond_id,
            "name": bond_data["bond_names"].get(bond_id),
            "icon_url": bond_data["icons"].get(bond_id),
            **display_entry(bond_id, "bond"),
        }

    matches_by_bond = {bond_id: len({role[0] for role in roles}) for bond_id, roles in bond_roles.items()}
    most_used = max(matches_by_bond.values(), default=0)
    popular = [
        StrongholdPopularBondOut(**bond_display(bond_id), matches=matches_by_bond[bond_id])
        for bond_id in sorted(matches_by_bond)
        if matches_by_bond[bond_id] == most_used
    ]
    layers, layer_stats, roles_with_layers, conflicting_roles = _aggregate_bond_layers(
        bond_data["role_layers"],
        bond_data["team_layers"],
        owners,
        collected["role_names"],
        members,
        bond_display,
    )
    covenants = [
        StrongholdDiaryBondOut(
            **bond_display(bond_id),
            matches=matches_by_bond.get(bond_id, 0),
            layers=layers.get(bond_id) if bond_id in bond_roles else 0,
            effect_history=entry_history(bond_id, "bond"),
            **_count_role_views(bond_roles.get(bond_id, ()), owners, members),
        )
        for bond_id in sorted(catalog_bonds | bond_roles.keys(), key=lambda bond: (-layers[bond], bond))
    ]
    operators: list[StrongholdDiaryOperatorOut] = []
    if operator_counts:
        fallbacks = operator_fallbacks or {}
        for char_id, count in sorted(operator_counts.items(), key=lambda item: (-item[1], item[0])):
            if count <= 0:
                continue
            display = operator_display(char_id) if operator_display else {}
            merged = {**fallbacks.get(char_id, {}), **display}
            operators.append(
                StrongholdDiaryOperatorOut(
                    char_id=char_id,
                    count=count,
                    effect_history=operator_history(char_id) if operator_history else None,
                    name=merged.get("name"),
                    icon_url=merged.get("icon_url"),
                    profession=merged.get("profession"),
                    branch_id=merged.get("branch_id"),
                    branch_name=merged.get("branch_name"),
                    tier=merged.get("tier"),
                    version_key=merged.get("version_key"),
                    version_label=merged.get("version_label"),
                )
            )
    return {
        "ranking": ranking,
        "popular_bonds": popular,
        "layers": layer_stats,
        "strategies": strategies,
        "covenants": covenants,
        "operators": operators,
        "coverage": StrongholdCoverageOut(
            records=len(owners),
            roles_with_bonds=len(collected["roles_with_bonds"]),
            roles_with_layers=len(roles_with_layers),
            matches=len(collected["match_ids"]),
            records_with_unknown_layers=len(bond_data["unknown_layers"]),
            roles_with_conflicting_layers=len(conflicting_roles),
        ),
        "filtered_role_names": sorted(collected["selected_names"]),
    }
