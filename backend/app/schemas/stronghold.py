from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field

StrongholdUid = Annotated[str, Field(pattern=r"^[0-9]{1,32}$")]
StrongholdScopeId = Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9_.-]{0,63}$")]
StrongholdVersionKey = Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9_.-]{0,63}:[A-Za-z0-9_:.\-]{1,128}$")]
StrongholdChannel = Literal["1", "2"]
StrongholdMode = Literal["single", "multi", "local"]
StrongholdCommunityResult = Literal["complete", "interrupted"]
StrongholdResult = Literal["complete", "interrupted", "unknown"]
StrongholdChangelogCategory = Literal["strategy", "bond", "operator", "trait"]
StrongholdChangelogField = Literal[
    "name",
    "description",
    "initial_hp",
    "activation_rule",
    "activation_count",
    "members",
    "character",
    "is_elite",
    "tier",
    "skill_level",
    "module_level",
    "traits",
]
StrongholdChangelogValue = str | int | bool | list[str]


class StrongholdSyncIn(BaseModel):
    uid: StrongholdUid
    channel_id: StrongholdChannel


class StrongholdSyncOut(BaseModel):
    role_id: int
    new_matches: int
    new_records: int
    records_seen: int
    skipped: int = 0
    resources_available: bool
    synced_at: datetime


class StrongholdSyncStatus(BaseModel):
    channel_id: StrongholdChannel | None = None
    uid: str | None = None
    role_name: str | None = None
    state: Literal["queued", "syncing", "idle", "retrying", "reauth", "discovering"]
    last_success_at: datetime | None = None
    next_sync_at: datetime | None = None


class StrongholdRoleOut(BaseModel):
    id: int
    uid: str
    channel_id: StrongholdChannel
    role_name: str
    synced_at: datetime


class StrongholdMemberOut(BaseModel):
    id: int
    nickname: str
    avatar_url: str | None = None
    role_names: list[str] = Field(default_factory=list)


class StrongholdScopeOut(BaseModel):
    season_id: str
    season_label: str
    difficulty_id: str
    difficulty_label: str
    mode_type: StrongholdMode | None = None
    version_key: str | None = None


class StrongholdResourceRevisionOut(BaseModel):
    day: date = Field(description="Beijing calendar day of the display resource revision.")
    observed: bool = Field(description="The start is based on first observation rather than a known effective time.")


class StrongholdVersionOut(BaseModel):
    key: str
    label: str
    starts_at: datetime | None = Field(default=None, description="Known opening time in Beijing time.")
    ends_at: datetime | None = Field(default=None, description="Known exclusive closing time in Beijing time.")
    resource_revision: StrongholdResourceRevisionOut | None = None
    banner_url: str | None = None
    emblem_url: str | None = None
    last_played_date: date | None = None


class StrongholdChangelogFieldOut(BaseModel):
    field: StrongholdChangelogField
    before: StrongholdChangelogValue | None
    after: StrongholdChangelogValue | None


class StrongholdChangelogTraitOwnerOut(BaseModel):
    chess_id: str
    name: str
    is_elite: bool


class StrongholdChangelogTraitOwnersOut(BaseModel):
    before: list[StrongholdChangelogTraitOwnerOut] = Field(default_factory=list)
    after: list[StrongholdChangelogTraitOwnerOut] = Field(default_factory=list)


class StrongholdChangelogChangeOut(BaseModel):
    category: StrongholdChangelogCategory
    item_id: str
    name: str
    kind: Literal["added", "removed", "modified"]
    fields: list[StrongholdChangelogFieldOut]
    icon_url: str | None = None
    description: str | None = Field(default=None, description="Archived effect text for a bond, when available.")
    avatar_char_id: str | None = None
    trait_owners: StrongholdChangelogTraitOwnersOut | None = None
    shop_level: int | None = Field(
        default=None, gt=0, description="Operator shop level after the change, or before removal."
    )


StrongholdChangelogKind = Literal["added", "removed", "modified"]
StrongholdChangelogPhase = Literal["normal", "elite", "both"]
StrongholdChangelogDetailValue = str | int | float | bool | list[str]


class StrongholdChangelogDetailOut(BaseModel):
    label: str
    before: StrongholdChangelogDetailValue | None
    after: StrongholdChangelogDetailValue | None


class StrongholdChangelogCardOut(BaseModel):
    item_id: str
    name: str
    kind: StrongholdChangelogKind
    icon_url: str | None = None
    fields: list[StrongholdChangelogDetailOut] = Field(default_factory=list)


class _StrongholdChangelogBondMember(BaseModel):
    operator_id: str
    char_id: str
    name: str
    shop_level: int
    phase: StrongholdChangelogPhase


class StrongholdChangelogBondMemberOut(_StrongholdChangelogBondMember):
    kind: Literal["added", "removed"]


class StrongholdChangelogBondRosterMemberOut(_StrongholdChangelogBondMember):
    added_phase: StrongholdChangelogPhase | None = None
    removed_phase: StrongholdChangelogPhase | None = None
    previous_shop_level: int | None = Field(
        default=None, description="Prior shop level when the operator moved levels within the same bond."
    )


class StrongholdChangelogBondOut(StrongholdChangelogCardOut):
    description: str | None = Field(default=None, description="The new effect text, or the prior text on removal.")
    members: list[StrongholdChangelogBondMemberOut] = Field(default_factory=list)
    roster: list[StrongholdChangelogBondRosterMemberOut] | None = Field(
        default=None,
        description="All assigned operators across both revisions. Null when historical data is unavailable.",
    )


class StrongholdChangelogItemOut(StrongholdChangelogCardOut):
    skill_icon_id: str | None = None


class StrongholdChangelogBondTagOut(BaseModel):
    id: str
    name: str
    icon_url: str | None = None
    kind: Literal["added", "removed", "retained"]
    description: str | None = Field(default=None, description="The archived effect text for this membership.")


class StrongholdChangelogOperatorPhaseOut(BaseModel):
    phase: StrongholdChangelogPhase
    bonds: list[StrongholdChangelogBondTagOut]
    traits_before: list[str]
    traits_after: list[str]
    traits_changed: bool
    fields: list[StrongholdChangelogDetailOut]
    current_fields: dict[str, StrongholdChangelogDetailValue | None] | None = Field(
        default=None, description="All display fields from the new snapshot, when available."
    )
    current_traits: list[str] | None = Field(
        default=None, description="All traits from the new snapshot, when available."
    )


class StrongholdChangelogFieldIconsOut(BaseModel):
    before: list[str] = Field(default_factory=list)
    after: list[str] = Field(default_factory=list)


class StrongholdChangelogOperatorOut(StrongholdChangelogCardOut):
    char_id: str
    shop_level: int
    phases: list[StrongholdChangelogOperatorPhaseOut]
    current_fields: dict[str, StrongholdChangelogDetailValue | None] | None = Field(
        default=None, description="All shared display fields from the new snapshot, when available."
    )
    field_icons: dict[str, StrongholdChangelogFieldIconsOut] | None = Field(
        default=None, description="Archived display icons by field label, in preferred source order."
    )


class StrongholdChangelogOtherOut(StrongholdChangelogCardOut):
    field_icons: dict[str, StrongholdChangelogFieldIconsOut] = Field(
        default_factory=dict, description="Archived icons for substitute loadout changes."
    )


class StrongholdChangelogSectionsOut(BaseModel):
    strategy: list[StrongholdChangelogCardOut]
    bond: list[StrongholdChangelogBondOut]
    item: list[StrongholdChangelogItemOut]
    operator: list[StrongholdChangelogOperatorOut]
    other: list[StrongholdChangelogOtherOut] = Field(default_factory=list)


class StrongholdChangelogEntryOut(BaseModel):
    id: str
    version_id: str
    version_label: str
    effective_at: datetime | None = Field(
        description="Official version start time, when a cross-version update is available."
    )
    collected_at: datetime | None = Field(description="First collection time in Beijing time, when recorded.")
    changes: list[StrongholdChangelogChangeOut]
    previous_version_id: str | None = None
    sections: StrongholdChangelogSectionsOut | None = None


class StrongholdChangelogOut(BaseModel):
    entries: list[StrongholdChangelogEntryOut]


class StrongholdEquipmentOut(BaseModel):
    id: str
    name: str | None = None
    tier: int | None = None
    description: str | None = None
    icon_url: str | None = None


class StrongholdTraitOut(BaseModel):
    id: str
    name: str | None = None
    description: str | None = None
    icon_url: str | None = None


class StrongholdOperatorEffectOut(BaseModel):
    name: str | None = None
    description: str | None = None
    icon_url: str | None = None
    config_level: int | None = Field(
        default=None, description="Same-version chess configuration, not a live measurement."
    )
    reference_level: int | None = Field(default=None, description="Level of the reference description.")


class StrongholdOperatorOut(BaseModel):
    id: str
    normal_chess_id: str | None = Field(default=None, description="Normal chess ID in this battle's game version.")
    is_elite: bool | None = Field(default=None, description="Stronghold golden state, independent of evolve phase.")
    char_id: str | None = None
    name: str | None = None
    level: int | None = None
    phase: int | None = None
    tier: int | None = None
    skill_id: str | None = None
    skill_icon_url: str | None = Field(default=None, description="Local PNG fallback for the recorded skill ID.")
    module_id: str | None = None
    skill: StrongholdOperatorEffectOut | None = None
    module: StrongholdOperatorEffectOut | None = None
    profession: str | None = None
    branch_id: str | None = None
    branch_name: str | None = None
    merge_level: int | None = None
    equipment: list[StrongholdEquipmentOut] | None = None
    traits: list[StrongholdTraitOut] | None = None


class StrongholdBondOperatorOut(BaseModel):
    id: str
    char_id: str
    name: str | None = None
    tier: int | None = None


class StrongholdBondOut(BaseModel):
    bond_id: str
    name: str | None = None
    description: str | None = None
    icon_url: str | None = None
    active: bool | None = None
    layer: int | None = None
    layer_scope: Literal["role", "team", "unknown"] | None = None
    is_core: bool | None = None
    activation_count: int | None = None
    activation_rule: Literal["at_least", "at_most", "golden"] | None = None
    operators: list[StrongholdBondOperatorOut] | None = None
    show_operators: bool | None = None


class StrongholdBossOut(BaseModel):
    id: str
    enemy_id: str | None = None
    name: str | None = None
    hidden: bool | None = None
    killed: bool | None = None


class StrongholdBattleData(BaseModel):
    started_at: datetime | None = None
    team_completed: bool | None = None
    strategy_icon_url: str | None = None
    strategy_description: str | None = None
    trophy_before: int | None = None
    trophy_after: int | None = None
    coin_cost: int | None = None
    sync_count: int | None = None
    kill_count: int | None = None
    title: str | None = None
    bosses: list[StrongholdBossOut] | None = None


class StrongholdRecordOut(StrongholdScopeOut):
    id: str
    resource_revision: StrongholdResourceRevisionOut | None = None
    match_id: str
    ended_at: datetime
    completed: bool | None
    pass_round: int | None
    strategy_id: str | None
    strategy_name: str | None
    strategy_icon_url: str | None = None
    strategy_description: str | None = None


class StrongholdRecordDetailOut(StrongholdRecordOut):
    roster: list[StrongholdOperatorOut] | None
    bonds: list[StrongholdBondOut] | None
    available_bonds: list[StrongholdBondOut] | None = Field(
        default=None,
        description="Additional roster affiliations from the same-version catalog, without recorded layers.",
    )
    battle: StrongholdBattleData
    author: StrongholdMemberOut | None = None
    role_name: str | None = None
    player_group_id: str | None = Field(default=None, description="Opaque player key scoped to this match.")
    is_own: bool = False
    own_role_id: int | None = Field(default=None, description="Local role ID, only for the viewer's own record.")
    strategy_promoter: str | None = None
    strategy_initial_hp: int | None = None
    version: StrongholdVersionOut | None = None


class StrongholdMatchOut(StrongholdScopeOut):
    id: str
    ended_at: datetime
    success: bool | None
    version: StrongholdVersionOut | None = None
    participants: list[StrongholdMemberOut]
    views: list[StrongholdRecordDetailOut] = Field(default_factory=list)
    my_record_id: str | None = None


class StrongholdHistoryEntryOut(StrongholdScopeOut):
    id: str
    ended_at: datetime
    success: bool | None
    preview: StrongholdRecordOut | None = Field(description="A visible perspective to preview and open.")


class StrongholdHistoryOut(BaseModel):
    matches: list[StrongholdHistoryEntryOut]
    total: int
    scopes: list[StrongholdScopeOut]
    versions: list[StrongholdVersionOut]
    selected_version_key: StrongholdVersionKey | None = None
    today: date


class StrongholdRankOut(BaseModel):
    rank: int
    member: StrongholdMemberOut
    matches: int
    wins: int
    rounds: int | None


class StrongholdPopularBondOut(BaseModel):
    bond_id: str
    name: str | None
    description: str | None = None
    icon_url: str | None = None
    version_key: str | None = None
    version_label: str | None = None
    matches: int


class StrongholdStrategyMemberOut(BaseModel):
    member: StrongholdMemberOut
    count: int = Field(description="Number of distinct role views attributed to this site member.")


class StrongholdDiaryEffectRevisionOut(BaseModel):
    version_id: str
    resource_revision: StrongholdResourceRevisionOut | None = None
    revision_at: datetime | None = Field(default=None, description="Revision timestamp in Beijing time, when known.")


class StrongholdDiaryOperatorBondOut(BaseModel):
    bond_id: str
    name: str | None = None
    icon_url: str | None = None


class StrongholdDiaryEffectVersionOut(BaseModel):
    name: str | None = None
    description: str | None = None
    icon_url: str | None = None
    version_id: str
    resource_revision: StrongholdResourceRevisionOut | None = None
    revision_at: datetime | None = Field(default=None, description="Revision timestamp in Beijing time, when known.")
    revisions: list[StrongholdDiaryEffectRevisionOut] = Field(
        default_factory=list,
        description="Merged version revisions sharing identical content, newest first.",
    )
    partial: bool = Field(description="At least one expected resource source is unverified for this revision.")
    operators: list[StrongholdBondOperatorOut] | None = None
    show_operators: bool | None = None
    added_operators: list[StrongholdBondOperatorOut] = Field(default_factory=list)
    removed_operators: list[StrongholdBondOperatorOut] = Field(default_factory=list)
    profession: str | None = None
    branch_id: str | None = None
    branch_name: str | None = None
    tier: int | None = None
    bonds: list[StrongholdDiaryOperatorBondOut] | None = None
    normal_traits: list[StrongholdTraitOut] | None = None
    elite_traits: list[StrongholdTraitOut] | None = None


class StrongholdDiaryEffectHistoryOut(BaseModel):
    versions: list[StrongholdDiaryEffectVersionOut] = Field(description="Up to three newest runs of identical content.")
    older_count: int = Field(description="Number of older content runs omitted from versions.")
    has_gap: bool = Field(description="Part of the applicable date range lacks catalog or roster evidence.")
    reference: bool = Field(description="The selected native version opened after the queried date range.")


class StrongholdDiaryOperatorOut(BaseModel):
    char_id: str
    name: str | None = None
    icon_url: str | None = None
    profession: str | None = None
    branch_id: str | None = None
    branch_name: str | None = None
    tier: int | None = None
    version_key: str | None = None
    version_label: str | None = None
    count: int = Field(description="Number of chess appearances across distinct role views in the diary scope.")
    effect_history: StrongholdDiaryEffectHistoryOut | None = None


class StrongholdDiaryStrategyOut(BaseModel):
    strategy_id: str
    name: str | None = None
    description: str | None = None
    icon_url: str | None = None
    version_key: str | None = None
    version_label: str | None = None
    count: int = Field(description="Number of distinct role views with this strategy in the diary scope.")
    contributors: list[StrongholdStrategyMemberOut]
    unattributed_count: int = Field(description="Role views shared by multiple site members, counted only once.")
    effect_history: StrongholdDiaryEffectHistoryOut | None = None


class StrongholdDiaryBondOut(StrongholdPopularBondOut):
    count: int = Field(description="Number of distinct role views with this covenant active in the diary scope.")
    contributors: list[StrongholdStrategyMemberOut]
    unattributed_count: int = Field(description="Role views shared by multiple site members, counted only once.")
    layers: int | None = Field(description="Recorded role-view layer sum; null if active without a usable value.")
    effect_history: StrongholdDiaryEffectHistoryOut | None = None


class StrongholdLayerMemberOut(BaseModel):
    member: StrongholdMemberOut
    layers: int = Field(description="Sum of layer values recorded in this member's role views.")


class StrongholdLayerOut(BaseModel):
    bond_id: str
    name: str | None
    description: str | None = None
    icon_url: str | None = None
    version_key: str | None = None
    version_label: str | None = None
    layers: int = Field(description="Sum of recorded role-view values, not the team's actual layer total.")
    contributors: list[StrongholdLayerMemberOut]
    unattributed_layers: int
    team_layers: int | None = Field(default=None, description="Separate sum of explicitly reported team values.")


class StrongholdCoverageOut(BaseModel):
    records: int
    roles_with_bonds: int
    roles_with_layers: int
    matches: int
    records_with_unknown_layers: int = Field(description="Views with a numeric layer value of unspecified scope.")
    roles_with_conflicting_layers: int = 0


class StrongholdCommunityOut(BaseModel):
    matches: list[StrongholdMatchOut]
    total: int
    scopes: list[StrongholdScopeOut]
    versions: list[StrongholdVersionOut]
    selected_version_key: StrongholdVersionKey | None = None
    date: date
    start_date: date
    end_date: date
    today: date
    ranking: list[StrongholdRankOut]
    filtered_role_names: list[str] = Field(default_factory=list)
    popular_bonds: list[StrongholdPopularBondOut]
    layers: list[StrongholdLayerOut]
    coverage: StrongholdCoverageOut
    strategies: list[StrongholdDiaryStrategyOut]
    covenants: list[StrongholdDiaryBondOut]
    operators: list[StrongholdDiaryOperatorOut] = Field(default_factory=list)


class StrongholdOwnOut(BaseModel):
    records: list[StrongholdRecordOut]
    total: int
    scopes: list[StrongholdScopeOut]
    versions: list[StrongholdVersionOut]
    roles: list[StrongholdRoleOut]
    sync_available: bool
    sync_status: list[StrongholdSyncStatus]
    wins: int
    known_results: int
    scoped_total: int
