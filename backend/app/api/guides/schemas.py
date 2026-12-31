from typing import Any, Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, field_validator


def _omit_defaults_for_input(schema: dict[str, Any]) -> None:
    """移除未必填输入字段的 JSON Schema default，避免 openapi-typescript 把可省略字段生成为必填。"""
    required = set(schema.get("required") or ())
    props = schema.get("properties")
    if not isinstance(props, dict):
        return
    for name, prop in props.items():
        if name not in required and isinstance(prop, dict):
            prop.pop("default", None)


_INPUT_SCHEMA_CONFIG = ConfigDict(json_schema_extra=_omit_defaults_for_input)


class TarkovAmmoItemOut(BaseModel):
    id: str
    name: str
    short_name: str = ""
    caliber: str
    ammo_type: str = ""
    damage: int
    projectile_count: int = 1
    penetration: int
    armor_damage: int = 0
    initial_speed: float = 0
    accuracy_modifier: float = 0
    recoil_modifier: float = 0
    light_bleed_modifier: float = 0
    heavy_bleed_modifier: float = 0
    tracer: bool = False
    tracer_color: str = ""
    fragmentation_chance: float = 0
    ricochet_chance: float = 0
    icon_link: str = ""
    pack_icon_link: str = ""
    unknown_fields: list[str] = Field(default_factory=list)


class TarkovAmmoCatalogOut(BaseModel):
    items: list[TarkovAmmoItemOut]
    ammo_count: int
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovItemsSyncOut(BaseModel):
    ammo_count: int
    gun_count: int
    source: str | None = None
    synced_at: str | None = None
    message: str = Field(default="ok")


class TarkovFullSyncStartOut(BaseModel):
    """整站同步已转后台；进度与各栏目结果见任务管理里 run_id 这条执行记录。"""

    accepted: bool = True
    job_id: str
    run_id: int
    status: str = "running"
    message: str = ""


class TarkovGunItemOut(BaseModel):
    id: str
    name: str
    short_name: str = ""
    caliber: str
    weapon_class: str = ""
    fire_rate: int = 0
    ergonomics: float = 0
    recoil_vertical: int = 0
    recoil_horizontal: int = 0
    effective_distance: int = 0
    fire_modes: list[str] = Field(default_factory=list)
    default_ammo_id: str = ""
    allowed_ammo_ids: list[str] = Field(default_factory=list)
    icon_link: str = ""
    unknown_fields: list[str] = Field(default_factory=list)


class TarkovGunCatalogOut(BaseModel):
    items: list[TarkovGunItemOut]
    gun_count: int
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovWorkbenchPartOut(BaseModel):
    id: str
    name: str
    short_name: str = ""
    icon_link: str = ""
    ergonomics: float = 0
    recoil_modifier: float = 0
    weight: float = 0
    price_rub: int | None = None
    sighting_range: int | None = None
    mag_capacity: int | None = None
    conflicting_ids: list[str] = Field(default_factory=list)
    category_ids: list[str] = Field(default_factory=list)


class TarkovWorkbenchPairOut(BaseModel):
    slot_id: str = Field(max_length=64)
    item_id: str = Field(max_length=64)


class TarkovWorkbenchSlotNodeOut(BaseModel):
    id: str
    name: str
    name_id: str = ""
    required: bool = False
    parent_item_id: str = ""
    installed: TarkovWorkbenchPartOut | None = None
    children: list["TarkovWorkbenchSlotNodeOut"] = Field(default_factory=list)


class TarkovWorkbenchStatsOut(BaseModel):
    ergonomics: float = 0
    recoil_vertical: int = 0
    recoil_horizontal: int = 0
    weight: float = 0
    sighting_range: int | None = None
    mag_capacity: int | None = None
    price_rub: int | None = None
    conflicts: list[str] = Field(default_factory=list)
    overswing: bool = False
    ammo_id: str | None = None
    accuracy_moa: float | None = None
    muzzle_velocity: int | None = None
    arm_stamina: float | None = None
    evo_ergo_delta: float = 0
    priced_count: int | None = None
    price_total_count: int | None = None
    price_complete: bool | None = None
    price_partial: bool | None = None
    missing_price_ids: list[str] = Field(default_factory=list)
    unknown_fields: list[str] = Field(default_factory=list)


class TarkovWorkbenchGunOut(BaseModel):
    id: str
    name: str
    short_name: str = ""
    icon_link: str = ""
    image_link: str = ""
    preset_image_link: str = ""
    caliber: str = ""
    slots: list[TarkovWorkbenchSlotNodeOut] = Field(default_factory=list)
    factory_pairs: list[TarkovWorkbenchPairOut] = Field(default_factory=list)
    ammo: list[TarkovWorkbenchPartOut] = Field(default_factory=list)
    default_ammo_id: str = ""
    stats: TarkovWorkbenchStatsOut
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovWorkbenchAllowedIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    slot_ids: list[str] = Field(default_factory=list, max_length=200)


class TarkovWorkbenchAllowedOut(BaseModel):
    slots: dict[str, list[TarkovWorkbenchPartOut]] = Field(default_factory=dict)


class TarkovWorkbenchCalculateIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    gun_id: str = Field(max_length=64)
    pairs: list[TarkovWorkbenchPairOut] = Field(default_factory=list, max_length=200)
    ammo_id: str | None = Field(default=None, max_length=64)


class TarkovWorkbenchRejectedPairOut(BaseModel):
    slot_id: str
    item_id: str
    reason: str


class TarkovWorkbenchDiagnosticsOut(BaseModel):
    rejected_pairs: list[TarkovWorkbenchRejectedPairOut] = Field(default_factory=list)
    duplicate_slots: list[str] = Field(default_factory=list)
    missing_required_slots: list[str] = Field(default_factory=list)
    truncated: bool = False
    complete: bool = True


class TarkovWorkbenchCalculateOut(BaseModel):
    slots: list[TarkovWorkbenchSlotNodeOut] = Field(default_factory=list)
    stats: TarkovWorkbenchStatsOut
    diagnostics: TarkovWorkbenchDiagnosticsOut | None = None


class TarkovWorkbenchImageStatusOut(BaseModel):
    enabled: bool = Field(
        default=True,
        description="兼容旧字段：自定义出图代理开关状态；静态预览图可用性请看 static_available",
    )
    proxy_enabled: bool = Field(
        default=False,
        description="第三方自定义出图代理是否启用（TARKOV_WORKBENCH_IMAGE_GEN）",
    )
    static_available: bool = Field(
        default=True,
        description="dump 静态预览图（裸枪/工厂）是否可用，不受代理开关影响",
    )
    busy: bool = False
    message: str | None = None


class TarkovWorkbenchImageOut(BaseModel):
    kind: str
    image_url: str | None = None
    busy: bool = False
    message: str | None = None
    enabled: bool = Field(
        default=True,
        description="兼容旧字段：裸枪/工厂静图时为 true，自定义组合时反映代理开关状态",
    )
    proxy_enabled: bool = Field(
        default=False,
        description="第三方自定义出图代理是否启用（TARKOV_WORKBENCH_IMAGE_GEN）",
    )
    image_available: bool = Field(
        default=False,
        description="本次响应是否包含可用预览图（含回退静态图）",
    )
    source: Literal["static", "proxy", "none"] = Field(
        default="none",
        description="预览图来源：static=dump 静态图，proxy=第三方出图代理，none=无可用图",
    )


class TarkovWorkbenchCommunityPreviewOut(BaseModel):
    ergonomics: float | None = None
    evo_ergo_delta: float | None = None
    recoil_vertical: int | None = None
    recoil_horizontal: int | None = None
    weight: float | None = None
    price_rub: int | None = None
    overswing: bool = False


class TarkovWorkbenchCommunityImportDiffOut(BaseModel):
    raw_pair_count: int = 0
    kept_pair_count: int = 0
    truncated_pair_count: int = 0
    malformed_pair_count: int = 0
    dropped_pair_count: int = 0
    duplicate_slots: list[str] = Field(default_factory=list)
    unknown_slot_ids: list[str] = Field(default_factory=list)
    unknown_item_ids: list[str] = Field(default_factory=list)
    incompatible_slot_ids: list[str] = Field(default_factory=list)
    unreachable_slot_ids: list[str] = Field(default_factory=list)
    cycle_slot_ids: list[str] = Field(default_factory=list)
    conflict_ids: list[str] = Field(default_factory=list)
    missing_required_slots: list[str] = Field(default_factory=list)
    requested_ammo_id: str | None = None
    ammo_id: str | None = None
    ammo_substituted: bool = False


class TarkovWorkbenchCommunityBuildOut(BaseModel):
    id: str
    name: str
    author: str = ""
    featured: bool = False
    tags: list[str] = Field(default_factory=list)
    published_at: str | None = None
    load_count: int = 0
    ammo_id: str | None = None
    pairs: list[TarkovWorkbenchPairOut] = Field(default_factory=list)
    loadable: bool = False
    dropped_pair_count: int = 0
    import_diff: TarkovWorkbenchCommunityImportDiffOut | None = None
    preview: TarkovWorkbenchCommunityPreviewOut | None = None


class TarkovWorkbenchCommunityBuildsOut(BaseModel):
    source: str
    source_url: str
    gun_id: str
    builds: list[TarkovWorkbenchCommunityBuildOut] = Field(default_factory=list)


class TarkovWorkbenchGunsmithNamedOut(BaseModel):
    id: str
    name: str = ""


class TarkovWorkbenchGunsmithConstraintRuleOut(BaseModel):
    field: str
    name: str
    compare_method: str = ""
    value: float
    source: str = ""


class TarkovWorkbenchGunsmithTaskOut(BaseModel):
    id: str
    task_id: str
    objective_id: str = ""
    task_name: str
    trader_slug: str = ""
    trader_name: str = ""
    faction_name: str = "Any"
    weapon_id: str
    weapon_name: str = ""
    weapon_image: str = ""
    constraints: dict[str, float] = Field(default_factory=dict)
    constraint_rules: list[TarkovWorkbenchGunsmithConstraintRuleOut] = Field(default_factory=list)
    constraint_conflicts: list[str] = Field(default_factory=list)
    required_items: list[TarkovWorkbenchGunsmithNamedOut] = Field(default_factory=list)
    required_category_groups: list[list[TarkovWorkbenchGunsmithNamedOut]] = Field(default_factory=list)
    loadable: bool = False


class TarkovWorkbenchGunsmithTasksOut(BaseModel):
    items: list[TarkovWorkbenchGunsmithTaskOut] = Field(default_factory=list)
    task_count: int = 0
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovWorkbenchGunsmithSolveIn(BaseModel):
    task_id: str = Field(max_length=64)
    objective_id: str | None = Field(default=None, max_length=64)
    ammo_id: str | None = Field(default=None, max_length=64)


class TarkovWorkbenchGunsmithChecklistOut(BaseModel):
    ok: bool = False
    missing_items: list[TarkovWorkbenchGunsmithNamedOut] = Field(default_factory=list)
    missing_categories: list[list[TarkovWorkbenchGunsmithNamedOut]] = Field(default_factory=list)
    missing_required_slots: list[str] = Field(default_factory=list)
    satisfied_constraints: list[str] = Field(default_factory=list)
    unmet_constraints: list[str] = Field(default_factory=list)
    unverified_constraints: list[str] = Field(default_factory=list)
    constraint_conflicts: list[str] = Field(default_factory=list)
    verification_status: str = "failed"
    conflicts: list[str] = Field(default_factory=list)
    recoil_sum: int = 0
    stats: TarkovWorkbenchStatsOut | None = None


class TarkovWorkbenchGunsmithSolveOut(BaseModel):
    status: str
    reason: str = ""
    task_id: str
    objective_id: str = ""
    weapon_id: str
    ammo_id: str | None = None
    requested_ammo_id: str | None = None
    ammo_substituted: bool = False
    ammo_substitution_reason: str | None = None
    pairs: list[TarkovWorkbenchPairOut] = Field(default_factory=list)
    stats: TarkovWorkbenchStatsOut | None = None
    checklist: TarkovWorkbenchGunsmithChecklistOut | None = None


class TarkovCatalogItemOut(BaseModel):
    id: str
    name: str
    short_name: str = ""
    icon_link: str = ""
    types: list[str] = Field(default_factory=list)
    handbook_ids: list[str] = Field(default_factory=list)
    properties_type: str = ""
    weight: float | None = None
    width: int | None = None
    height: int | None = None
    base_price: int | None = None
    avg24h_price: int | None = None
    last_low_price: int | None = None
    properties: dict = Field(default_factory=dict)


class TarkovCatalogOut(BaseModel):
    items: list[TarkovCatalogItemOut]
    item_count: int
    page: int = 1
    page_size: int = 50
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovItemKeyLockOut(BaseModel):
    id: str = ""
    lock_type: str = ""
    needs_power: bool = False
    x: float | None = None
    y: float | None = None
    z: float | None = None
    top: float | None = None
    bottom: float | None = None


class TarkovItemKeyLockMapOut(BaseModel):
    slug: str
    name: str
    english: str = ""
    parent_slug: str = ""
    locks: list[TarkovItemKeyLockOut] = Field(default_factory=list)


class TarkovItemDetailOut(BaseModel):
    """通用物品详情：来自 items raw 的完整 item + properties。"""

    id: str
    name: str
    short_name: str = ""
    description: str = ""
    source: str | None = None
    item: dict = Field(default_factory=dict)
    properties: dict = Field(default_factory=dict)
    locks: list[TarkovItemKeyLockMapOut] = Field(default_factory=list)
    sources: "TarkovItemSourcesOut" = Field(default_factory=dict)
    uses: "TarkovItemUsesOut" = Field(default_factory=dict)


class TarkovTaskNamedRefOut(BaseModel):
    id: str
    slug: str = ""
    name: str = ""
    icon_link: str = ""
    types: list[str] = Field(default_factory=list)


class TarkovTaskFailTaskRefOut(BaseModel):
    id: str
    slug: str = ""
    name: str = ""
    trader_id: str = ""
    trader_slug: str = ""
    trader_name: str = ""


class TarkovTaskTraderChipOut(BaseModel):
    id: str
    slug: str
    name: str


class TarkovTaskTraderReqOut(BaseModel):
    id: str = ""
    slug: str = ""
    name: str = ""
    requirement_type: str = ""
    value: float = 0
    compare_method: str = ""


class TarkovTaskPrestigeOut(BaseModel):
    id: str = ""
    name: str = ""
    prestige_level: int = 0
    image_link: str = ""


class TarkovTaskGlobalVariableOut(BaseModel):
    id: str = ""
    compare_method: str = ""
    value: float | None = None


class TarkovTaskOtherRequirementOut(BaseModel):
    id: str = ""
    type: str = ""
    traders: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    variable_id: str = ""
    compare_method: str = ""
    value: float | None = None


class TarkovTaskListItemOut(BaseModel):
    id: str
    name: str
    normalized_name: str = ""
    trader_id: str = ""
    trader_slug: str = ""
    trader_name: str = ""
    map_id: str = ""
    map_slug: str = ""
    map_name: str = ""
    min_player_level: int = 0
    min_trader_level: int = 1
    experience: int = 0
    lightkeeper_required: bool = False
    kappa_required: bool = False
    faction_name: str = "Any"
    task_image_link: str = ""
    wiki_link: str = ""
    objective_types: list[str] = Field(default_factory=list)
    line_hint: str = ""
    prestige_cycle: int = 0
    required_prestige: TarkovTaskPrestigeOut | None = None
    mutex_ids: list[str] = Field(default_factory=list)
    blocked_by: list[str] = Field(default_factory=list)
    prereq_ids: list[str] = Field(default_factory=list)
    fail_prereq_ids: list[str] = Field(default_factory=list)
    fail_or_complete_ids: list[str] = Field(default_factory=list)
    restartable: bool = False


class TarkovTaskCatalogOut(BaseModel):
    items: list[TarkovTaskListItemOut]
    task_count: int
    page: int = 1
    page_size: int = 50
    traders: list[TarkovTaskTraderChipOut] = Field(default_factory=list)
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovTaskNumberCompareOut(BaseModel):
    compare_method: str = ""
    value: float | None = None


class TarkovTaskHealthEffectOut(BaseModel):
    body_parts: list[str] = Field(default_factory=list)
    effects: list[str] = Field(default_factory=list)
    time: TarkovTaskNumberCompareOut | None = None


class TarkovTaskAttributeOut(BaseModel):
    name: str = ""
    compare_method: str = ""
    value: float | None = None
    source: str = ""


class TarkovTaskObjectiveOut(BaseModel):
    id: str
    type: str = ""
    description: str = ""
    optional: bool = False
    count: int | None = None
    maps: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    items: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    found_in_raid: bool | None = None
    required_keys: list[list[TarkovTaskNamedRefOut]] = Field(default_factory=list)
    exit_status: list[str] = Field(default_factory=list)
    exit_name: str = ""
    zones: list["TarkovTaskZoneOut"] = Field(default_factory=list)
    possible_locations: list["TarkovTaskPossibleLocationOut"] = Field(default_factory=list)
    target_names: list[str] = Field(default_factory=list)
    body_parts: list[str] = Field(default_factory=list)
    shot_type: str = ""
    distance: TarkovTaskNumberCompareOut | None = None
    using_weapon: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    using_weapon_mods: list[list[TarkovTaskNamedRefOut]] = Field(default_factory=list)
    wearing: list[list[TarkovTaskNamedRefOut]] = Field(default_factory=list)
    not_wearing: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    use_any: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    contains_all: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    contains_category: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    attributes: list[TarkovTaskAttributeOut] = Field(default_factory=list)
    health_effect: TarkovTaskHealthEffectOut | None = None
    player_health_effect: TarkovTaskHealthEffectOut | None = None
    enemy_health_effect: TarkovTaskHealthEffectOut | None = None
    time_from_hour: int | None = None
    time_until_hour: int | None = None
    dog_tag_level: int | None = None
    min_durability: int | None = None
    max_durability: int | None = None
    skill_name: str = ""
    skill_level: int | None = None
    hideout_station: TarkovTaskNamedRefOut | None = None
    station_level: int | None = None
    trader: TarkovTaskNamedRefOut | None = None
    traders: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    trader_level: int | None = None
    standing: TarkovTaskNumberCompareOut | None = None
    player_level: int | None = None
    global_variable: TarkovTaskGlobalVariableOut | None = None
    effects: list[str] = Field(default_factory=list)
    related_tasks: list[TarkovTaskFailTaskRefOut] = Field(default_factory=list)
    related_status: list[str] = Field(default_factory=list)


class TarkovTaskPointOut(BaseModel):
    x: float
    y: float | None = None
    z: float


class TarkovTaskZoneOut(BaseModel):
    id: str = ""
    name: str = ""
    map_id: str = ""
    map_slug: str = ""
    map_name: str = ""
    x: float | None = None
    y: float | None = None
    z: float | None = None
    outline: list[TarkovTaskPointOut] = Field(default_factory=list)
    top: float | None = None
    bottom: float | None = None


class TarkovTaskPossibleLocationOut(BaseModel):
    map_id: str = ""
    map_slug: str = ""
    map_name: str = ""
    positions: list[TarkovTaskPointOut] = Field(default_factory=list)


class TarkovTaskFailConditionOut(BaseModel):
    id: str = ""
    type: str = ""
    description: str = ""
    status: list[str] = Field(default_factory=list)
    tasks: list[TarkovTaskFailTaskRefOut] = Field(default_factory=list)
    exit_status: list[str] = Field(default_factory=list)
    trader: TarkovTaskNamedRefOut | None = None
    maps: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    count: int | None = None
    shot_type: str = ""
    target_names: list[str] = Field(default_factory=list)
    time_from_hour: int | None = None
    time_until_hour: int | None = None
    use_any: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    items: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    wearing: list[list[TarkovTaskNamedRefOut]] = Field(default_factory=list)
    not_wearing: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    zones: list[TarkovTaskZoneOut] = Field(default_factory=list)
    standing: TarkovTaskNumberCompareOut | None = None


class TarkovRaidPrepTaskOut(TarkovTaskListItemOut):
    objectives: list[TarkovTaskObjectiveOut] = Field(default_factory=list)
    needed_keys: list["TarkovTaskNeededKeysOut"] = Field(default_factory=list)
    fail_conditions: list[TarkovTaskFailConditionOut] = Field(default_factory=list)
    has_map_markers: bool = False
    on_this_map: bool = True


class TarkovRaidPrepOut(BaseModel):
    map_slug: str
    map_name: str = ""
    items: list[TarkovRaidPrepTaskOut]
    task_count: int
    traders: list[TarkovTaskTraderChipOut] = Field(default_factory=list)
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovTaskRewardItemOut(BaseModel):
    id: str
    slug: str = ""
    name: str = ""
    count: int = 1
    icon_link: str = ""
    types: list[str] = Field(default_factory=list)


class TarkovTaskStandingOut(BaseModel):
    id: str
    slug: str = ""
    name: str = ""
    standing: float = 0


class TarkovTaskOfferUnlockOut(BaseModel):
    id: str = ""
    trader: TarkovTaskNamedRefOut | None = None
    level: int = 0
    item: TarkovTaskNamedRefOut | None = None


class TarkovTaskSkillRewardOut(BaseModel):
    name: str = ""
    level: int = 0


class TarkovTaskCraftUnlockOut(BaseModel):
    id: str = ""
    station: TarkovTaskNamedRefOut | None = None
    level: int = 0
    item: TarkovTaskNamedRefOut | None = None


class TarkovTaskImageRefOut(BaseModel):
    id: str = ""
    slug: str = ""
    name: str = ""
    image_link: str = ""
    customization_type: str = ""


class TarkovTaskFinishRewardsOut(BaseModel):
    items: list[TarkovTaskRewardItemOut] = Field(default_factory=list)
    trader_standing: list[TarkovTaskStandingOut] = Field(default_factory=list)
    offer_unlock: list[TarkovTaskOfferUnlockOut] = Field(default_factory=list)
    skill_level_reward: list[TarkovTaskSkillRewardOut] = Field(default_factory=list)
    trader_unlock: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    craft_unlock: list[TarkovTaskCraftUnlockOut] = Field(default_factory=list)
    achievement: list[TarkovTaskImageRefOut] = Field(default_factory=list)
    customization: list[TarkovTaskImageRefOut] = Field(default_factory=list)
    trader_dialogue_unlock: list[TarkovTaskNamedRefOut] = Field(default_factory=list)


class TarkovTaskNeededKeysOut(BaseModel):
    map: TarkovTaskNamedRefOut
    keys: list[TarkovTaskNamedRefOut] = Field(default_factory=list)


class TarkovTaskRequirementOut(TarkovTaskFailTaskRefOut):
    status: list[str] = Field(default_factory=list)
    missing: bool = Field(default=False, description="前置任务已禁用或不在当前目录中")


TarkovTaskObjectiveOut.model_rebuild()
TarkovRaidPrepTaskOut.model_rebuild()
TarkovRaidPrepOut.model_rebuild()


class TarkovTaskDetailOut(TarkovTaskListItemOut):
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None
    objectives: list[TarkovTaskObjectiveOut] = Field(default_factory=list)
    trader_requirements: list[TarkovTaskTraderReqOut] = Field(default_factory=list)
    task_requirements: list[TarkovTaskRequirementOut] = Field(default_factory=list)
    unlocks: list[TarkovTaskRequirementOut] = Field(default_factory=list)
    start_rewards: TarkovTaskFinishRewardsOut = Field(default_factory=TarkovTaskFinishRewardsOut)
    finish_rewards: TarkovTaskFinishRewardsOut = Field(default_factory=TarkovTaskFinishRewardsOut)
    fail_rewards: TarkovTaskFinishRewardsOut = Field(default_factory=TarkovTaskFinishRewardsOut)
    needed_keys: list[TarkovTaskNeededKeysOut] = Field(default_factory=list)
    fail_conditions: list[TarkovTaskFailConditionOut] = Field(default_factory=list)
    required_prestige: TarkovTaskPrestigeOut | None = None
    other_requirements: list[TarkovTaskOtherRequirementOut] = Field(default_factory=list)
    available_delay_seconds_min: int | None = None
    available_delay_seconds_max: int | None = None


class TarkovTasksSyncOut(BaseModel):
    task_count: int
    source: str | None = None
    synced_at: str | None = None
    message: str = Field(default="ok")


class TarkovPrestigeConditionOut(BaseModel):
    id: str = ""
    type: str = ""
    description: str = ""
    optional: bool = False
    count: int | None = None
    player_level: int | None = None
    task: TarkovTaskFailTaskRefOut | None = None
    station: TarkovTaskNamedRefOut | None = None
    station_level: int | None = None
    skill_name: str = ""
    skill_level: int | None = None
    items: list[TarkovTaskNamedRefOut] = Field(default_factory=list)
    found_in_raid: bool | None = None


class TarkovPrestigeTransferSettingsOut(BaseModel):
    grid_width: int = 0
    grid_height: int = 0
    allowed_categories_count: int = 0
    allowed_items_count: int = 0
    skills_transfer_rate: float = 0.0
    mastering_transfer_rate: float = 0.0


class TarkovPrestigeTaskItemObjectiveOut(BaseModel):
    id: str = ""
    type: str = ""
    description: str = ""
    count: int = 1
    found_in_raid: bool = False
    items: list[TarkovTaskNamedRefOut] = Field(default_factory=list)


class TarkovPrestigeTaskSpecOut(BaseModel):
    id: str
    name: str = ""
    normalized_name: str = ""
    trader_id: str = ""
    trader_slug: str = ""
    trader_name: str = ""
    faction_name: str = "Any"
    min_player_level: int = 0
    line_hint: str = ""
    prestige_cycle: int = 0
    prereq_ids: list[str] = Field(default_factory=list)
    fail_prereq_ids: list[str] = Field(default_factory=list)
    fail_or_complete_ids: list[str] = Field(default_factory=list)
    mutex_ids: list[str] = Field(default_factory=list)
    blocked_by: list[str] = Field(default_factory=list)
    needed_keys: list[TarkovTaskNeededKeysOut] = Field(default_factory=list)
    item_objectives: list[TarkovPrestigeTaskItemObjectiveOut] = Field(default_factory=list)


class TarkovPrestigeTierOut(BaseModel):
    id: str = ""
    prestige_level: int = 0
    name: str = ""
    icon_link: str = ""
    image_link: str = ""
    conditions: list[TarkovPrestigeConditionOut] = Field(default_factory=list)
    rewards: TarkovTaskFinishRewardsOut = Field(default_factory=TarkovTaskFinishRewardsOut)
    transfer_settings: TarkovPrestigeTransferSettingsOut = Field(default_factory=TarkovPrestigeTransferSettingsOut)


class TarkovPrestigeCatalogOut(BaseModel):
    game_mode: str = "pvp"
    tiers: list[TarkovPrestigeTierOut] = Field(default_factory=list)
    task_specs: dict[str, TarkovPrestigeTaskSpecOut] = Field(default_factory=dict)
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovTraderLevelOut(BaseModel):
    level: int
    required_player_level: int = 0
    required_reputation: float = 0
    required_reputation_known: bool = True
    required_commerce: int = 0
    required_commerce_known: bool = True
    unknown_fields: list[str] = Field(default_factory=list)


class TarkovTraderOfferOut(BaseModel):
    trader_id: str
    item_id: str
    name: str
    short_name: str = ""
    icon_link: str = ""
    types: list[str] = Field(default_factory=list)
    width: int = 1
    height: int = 1
    handbook_ids: list[str] = Field(default_factory=list)
    background_color: str = ""
    avg24h_price: int | None = None
    last_low_price: int | None = None
    price: int = 0
    price_known: bool = True
    price_rub: int = 0
    price_rub_known: bool = True
    currency: str = "RUB"
    currency_known: bool = True
    min_trader_level: int = 1
    min_trader_level_known: bool = True
    buy_limit: int | None = None
    task_unlock_id: str = ""
    task_unlock_name: str = ""
    offer_key: str = ""
    unknown_fields: list[str] = Field(default_factory=list)


class TarkovTraderListItemOut(BaseModel):
    id: str
    slug: str
    english: str
    name: str
    description: str = ""
    image_link: str = ""
    portrait_link: str = ""
    wiki_link: str = ""
    reset_time: str = ""
    currency: str = "RUB"
    levels: list[TarkovTraderLevelOut] = Field(default_factory=list)
    offer_count: int = 0
    resource_status: str = "available"
    warnings: list[str] = Field(default_factory=list)


class TarkovTraderCatalogOut(BaseModel):
    items: list[TarkovTraderListItemOut]
    trader_count: int
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None
    resource_status: str = "available"
    warnings: list[str] = Field(default_factory=list)


class TarkovTraderDetailOut(TarkovTraderListItemOut):
    items: list[TarkovTraderOfferOut] = Field(default_factory=list)
    page: int = 1
    page_size: int = 50
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovTradersSyncOut(BaseModel):
    trader_count: int
    offer_count: int = 0
    source: str | None = None
    synced_at: str | None = None
    message: str = Field(default="ok")


class TarkovBossHealthPartOut(BaseModel):
    id: str
    name: str
    max: int = 0


class TarkovBossMapOut(BaseModel):
    id: str = ""
    slug: str = ""
    name: str
    spawn_chance: str = ""
    spawn_chance_known: bool | None = None
    spawn_chance_status: str = Field(
        default="",
        description="known | missing | invalid | partial（为空表示旧投影未标注）",
    )
    wave_count: int | None = None


class TarkovBossSpawnPointOut(BaseModel):
    x: float
    y: float | None = None
    z: float


class TarkovBossSpawnLocationOut(BaseModel):
    map: str = ""
    map_slug: str = ""
    name: str = ""
    chance: float = 0
    chance_known: bool | None = None
    chance_status: str = Field(
        default="",
        description="known | missing | invalid",
    )
    chance_value: float | None = Field(
        default=None,
        description="解析后的地点概率 [0, 1]；显式 0 为 0.0，缺失/无效为 null",
    )
    chance_inherited: bool | None = Field(
        default=None,
        description="地点原始权重 >= 0.999 并沿用父波次概率时为 true",
    )
    positions: list[TarkovBossSpawnPointOut] = Field(default_factory=list)


class TarkovBossEscortOut(BaseModel):
    mob_id: str = ""
    slug: str = ""
    name: str = ""
    count: int = 0
    count_known: bool | None = None
    count_status: str = Field(
        default="",
        description="known | missing | invalid",
    )
    count_value: int | None = Field(
        default=None,
        description="解析后的随从数量；显式 0 为 0，缺失/无效为 null",
    )
    chance: float = 0
    chance_known: bool | None = None
    chance_status: str = Field(
        default="",
        description="known | missing | invalid",
    )
    chance_value: float | None = Field(
        default=None,
        description="解析后的随从数量档位概率 [0, 1]；显式 0 为 0.0，缺失/无效为 null",
    )
    map: str = ""
    map_slug: str = ""


class TarkovBossSpawnGroupMapOut(BaseModel):
    id: str = ""
    slug: str = ""
    name: str = ""
    spawn_chance: str = ""
    spawn_chance_known: bool | None = None
    spawn_chance_status: str = Field(
        default="",
        description="known | missing | invalid | partial",
    )
    wave_count: int | None = None


class TarkovBossSpawnGroupOut(BaseModel):
    maps: list[TarkovBossSpawnGroupMapOut] = Field(default_factory=list)
    shared_spawn_chance: str = ""
    spawn_chance_known: bool | None = None
    spawn_chance_status: str = Field(
        default="",
        description="known | missing | invalid | partial",
    )
    land_label: str = ""
    spawn_time: int | None = Field(
        default=None,
        description="原始 spawnTime（秒）；显式 -1 表示开局；缺失或无效为 null",
    )
    spawn_time_known: bool | None = None
    spawn_time_status: str = Field(
        default="",
        description="known | missing | invalid",
    )
    spawn_time_random: bool = False
    spawn_trigger: str = ""
    locations: list[TarkovBossSpawnLocationOut] = Field(default_factory=list)
    escorts: list[TarkovBossEscortOut] = Field(default_factory=list)
    escort_amounts: list[TarkovBossEscortOut] = Field(
        default_factory=list,
        description="护卫波次（is_escort_wave=true）下的随从数量条件，独立于父波次概率，不直接相乘",
    )
    is_escort_wave: bool = False
    parent_mob_id: str = ""
    parent_slug: str = ""
    parent_name: str = ""
    parent_wave_key: str = ""
    parent_spawn_chance: str = ""
    parent_spawn_chance_known: bool | None = None
    parent_spawn_chance_status: str = Field(
        default="",
        description="known | missing | invalid | partial",
    )
    source_mob_id: str = Field(
        default="",
        description="该波次对应的上游原始 mob ID（聚合条目下用于区分各子单位刷法）",
    )
    source_mob_name: str = Field(
        default="",
        description="该波次对应的上游原始 mob 展示名",
    )
    show_location_chance: bool = False


class TarkovBossGearContainedOut(BaseModel):
    item_id: str
    name: str
    short_name: str = ""
    icon_link: str = ""
    types: list[str] = Field(default_factory=list)
    count: int = 1
    kind: str = Field(
        default="",
        description="magazine | ammo | plate | other",
    )
    damage: int | None = None
    penetration: int | None = None
    armor_damage: int | None = None
    armor_class: int | None = Field(
        default=None,
        description="防弹插板护甲等级（1–6）",
    )


class TarkovBossGearItemOut(BaseModel):
    item_id: str
    name: str
    short_name: str = ""
    icon_link: str = ""
    types: list[str] = Field(default_factory=list)
    count: int = 1
    armor_class: int | None = Field(
        default=None,
        description="防弹插板护甲等级（1–6）",
    )
    contains: list[TarkovBossGearContainedOut] = Field(default_factory=list)


class TarkovBossGearSlotOut(BaseModel):
    key: str
    label: str
    items: list[TarkovBossGearItemOut] = Field(default_factory=list)


class TarkovBossFoldedMobOut(BaseModel):
    """聚合 BOSS 条目中无损保留的上游原始子单位摘要。"""

    id: str
    slug: str = ""
    name: str = ""
    health_total: int = 0
    maps_label: str = ""
    spawn_label: str = ""
    equipment_count: int = 0
    item_count: int = 0
    is_escort_only: bool = False


class TarkovBossListItemOut(BaseModel):
    id: str
    slug: str
    name: str
    kind: str = Field(
        default="boss",
        description="boss=具名 BOSS；elite=掠夺者/游荡者/邪教徒等；soldier=BEAR/USEC/守军等小兵",
    )
    behavior: str = ""
    behavior_zh: str = ""
    maps_label: str = ""
    spawn_label: str = ""
    health_total: int = 0
    portrait_link: str = ""
    poster_link: str = ""
    wiki_link: str = ""
    parent_ids: list[str] = Field(
        default_factory=list,
        description="护卫所属父级 mob id（如 bossGluhar）；具名 BOSS 为空",
    )
    folded_mobs: list[TarkovBossFoldedMobOut] = Field(
        default_factory=list,
        description="聚合条目包含的全部上游原始 mob ID 及各自刷新/生命/装备统计；非聚合条目为空",
    )
    spawn_groups: list[TarkovBossSpawnGroupOut] = Field(
        default_factory=list,
        description="同一套刷法（随从+落地）合并多图；地点横向、随从只写一次",
    )


class TarkovBossCatalogOut(BaseModel):
    items: list[TarkovBossListItemOut]
    boss_count: int
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovBossDetailOut(TarkovBossListItemOut):
    description: str = ""
    bio: str = ""
    health: list[TarkovBossHealthPartOut] = Field(default_factory=list)
    maps: list[TarkovBossMapOut] = Field(default_factory=list)
    spawn_locations: list[TarkovBossSpawnLocationOut] = Field(default_factory=list)
    escorts: list[TarkovBossEscortOut] = Field(default_factory=list)
    equipment_slots: list[TarkovBossGearSlotOut] = Field(
        default_factory=list,
        description="完整配装：按装备栏分组，枪内弹药/配件在 contains",
    )
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovBossesSyncOut(BaseModel):
    boss_count: int
    source: str | None = None
    synced_at: str | None = None
    message: str = Field(default="ok")


class TarkovSearchHitOut(BaseModel):
    id: str
    name: str
    extra: str = ""
    icon_link: str = ""
    types: list[str] = Field(default_factory=list)
    slug: str = ""


class TarkovSiteSearchOut(BaseModel):
    q: str
    items: list[TarkovSearchHitOut] = Field(default_factory=list)
    tasks: list[TarkovSearchHitOut] = Field(default_factory=list)
    traders: list[TarkovSearchHitOut] = Field(default_factory=list)
    bosses: list[TarkovSearchHitOut] = Field(default_factory=list)
    item_count: int = 0
    task_count: int = 0
    trader_count: int = 0
    boss_count: int = 0
    resource_status: dict[str, str] = Field(default_factory=dict)


class TarkovMapPointOut(BaseModel):
    x: float
    y: float | None = None
    z: float


class TarkovMapBossLocationOut(BaseModel):
    name: str = ""
    chance: float = 0
    positions: list[TarkovMapPointOut] = Field(default_factory=list)


class TarkovMapExtractSwitchOut(BaseModel):
    id: str = ""
    name: str = ""


class TarkovMapBossOut(BaseModel):
    id: str = ""
    slug: str = ""
    name: str = ""
    kind: str = Field(
        default="boss",
        description="boss=具名 BOSS；elite=掠夺者/游荡者/邪教徒等；soldier=BEAR/USEC/守军等小兵",
    )
    portrait_link: str = ""
    spawn_chance: int = 0
    spawn_chance_label: str = ""
    locations: list[TarkovMapBossLocationOut] = Field(default_factory=list)
    switches: list[TarkovMapExtractSwitchOut] = Field(default_factory=list)
    spawn_triggers: list[str] = Field(default_factory=list)


class TarkovMapItemRefOut(BaseModel):
    id: str = ""
    name: str = ""
    short_name: str = ""
    icon_link: str = ""
    types: list[str] = Field(default_factory=list)
    handbook_ids: list[str] = Field(default_factory=list)
    count: int = 1


class TarkovMapExtractOut(BaseModel):
    id: str = ""
    name: str = ""
    faction: str = ""
    x: float | None = None
    y: float | None = None
    z: float | None = None
    top: float | None = None
    bottom: float | None = None
    outline: list[TarkovTaskPointOut] = Field(default_factory=list)
    switches: list[TarkovMapExtractSwitchOut] = Field(default_factory=list)
    transfer_item: TarkovMapItemRefOut | None = None
    target_map_id: str = ""
    target_map_slug: str = ""
    target_map_name: str = ""
    conditions: str = ""


class TarkovMapSpawnOut(BaseModel):
    """PMC / Scav / 狙击 Scav 出生点；Boss 仍走 bosses.locations。"""

    kind: str = ""
    zone_name: str = ""
    x: float
    y: float | None = None
    z: float


class TarkovMapLockOut(BaseModel):
    id: str = ""
    lock_type: str = ""
    needs_power: bool = False
    key_id: str = ""
    key_name: str = ""
    key_short_name: str = ""
    key_icon: str = ""
    x: float | None = None
    y: float | None = None
    z: float | None = None
    top: float | None = None
    bottom: float | None = None
    outline: list[TarkovTaskPointOut] = Field(default_factory=list)


class TarkovMapHazardOut(BaseModel):
    id: str = ""
    hazard_type: str = ""
    name: str = ""
    x: float | None = None
    y: float | None = None
    z: float | None = None
    top: float | None = None
    bottom: float | None = None
    outline: list[TarkovTaskPointOut] = Field(default_factory=list)


class TarkovMapSwitchActivateOut(BaseModel):
    operation: str = ""
    name: str = ""
    kind: str = ""
    target_id: str = ""


class TarkovMapSwitchOut(BaseModel):
    id: str = ""
    name: str = ""
    switch_type: str = ""
    activated_by: str = ""
    activated_by_id: str = ""
    activates: list[TarkovMapSwitchActivateOut] = Field(default_factory=list)
    x: float | None = None
    y: float | None = None
    z: float | None = None
    top: float | None = None
    bottom: float | None = None
    outline: list[TarkovTaskPointOut] = Field(default_factory=list)


class TarkovMapStationaryWeaponOut(BaseModel):
    id: str = ""
    name: str = ""
    x: float | None = None
    y: float | None = None
    z: float | None = None
    top: float | None = None
    bottom: float | None = None


class TarkovMapBtrStopOut(BaseModel):
    id: str = ""
    name: str = ""
    x: float | None = None
    y: float | None = None
    z: float | None = None


class TarkovMapLootContainerOut(BaseModel):
    id: str = ""
    container_id: str = ""
    name: str = ""
    normalized_name: str = ""
    x: float | None = None
    y: float | None = None
    z: float | None = None
    top: float | None = None
    bottom: float | None = None


class TarkovMapLootLooseCategoryOut(BaseModel):
    """散落物实际用到的手册分类元数据（来自 items raw 的 handbookCategories + locale）。"""

    id: str
    name: str = ""
    parent_id: str = ""
    normalized_name: str = ""
    icon_link: str = ""


class TarkovMapLootLooseOut(BaseModel):
    id: str = ""
    items: list[TarkovMapItemRefOut] = Field(default_factory=list)
    x: float | None = None
    y: float | None = None
    z: float | None = None
    top: float | None = None
    bottom: float | None = None


class TarkovMapListItemOut(BaseModel):
    id: str
    slug: str
    name: str
    english: str = ""
    raid_duration: int = 0
    players: str = ""
    thumb_link: str = ""
    parent_slug: str = ""
    min_player_level: int = 0
    max_player_level: int = 0


class TarkovMapCatalogOut(BaseModel):
    items: list[TarkovMapListItemOut] = Field(default_factory=list)
    map_count: int = 0
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovMapVariantOut(BaseModel):
    slug: str = ""
    name: str = ""
    raid_duration: int = 0
    players: str = ""


class TarkovMapPlaceOut(BaseModel):
    id: int
    map_key: str
    kind: str
    name: str
    x: float
    z: float
    x2: float | None = None
    z2: float | None = None
    label_x: float | None = None
    label_z: float | None = None
    size: int = 80
    floor: str = ""
    top: float | None = None
    bottom: float | None = None
    sort_order: int = 0
    source: str = "unknown"  # "unknown" | "seed" | "manual"


class TarkovMapPlaceIn(BaseModel):
    kind: str = "point"
    name: str = Field(min_length=1, max_length=64)
    x: float
    z: float
    x2: float | None = None
    z2: float | None = None
    label_x: float | None = None
    label_z: float | None = None
    size: int | None = None
    floor: str = ""
    top: float | None = None
    bottom: float | None = None


class TarkovMapPlacePatchIn(BaseModel):
    kind: str | None = None
    name: str | None = Field(default=None, min_length=1, max_length=64)
    x: float | None = None
    z: float | None = None
    x2: float | None = None
    z2: float | None = None
    label_x: float | None = None
    label_z: float | None = None
    size: int | None = None
    floor: str | None = None
    top: float | None = None
    bottom: float | None = None


class TarkovMapPlaceImportIn(BaseModel):
    items: list[TarkovMapPlaceIn] = Field(default_factory=list, max_length=200)


class TarkovMapPlacesOut(BaseModel):
    map_key: str
    items: list[TarkovMapPlaceOut] = Field(default_factory=list)


class TarkovMapPlaceSeedPreviewItemOut(BaseModel):
    map_key: str
    snapshot_version: str
    snapshot_row_count: int
    is_empty: bool
    existing_row_count: int
    impact: Literal["empty_eligible", "occupied_protected"]


class TarkovMapPlaceSeedPreviewOut(BaseModel):
    items: list[TarkovMapPlaceSeedPreviewItemOut] = Field(default_factory=list)


class TarkovMapPlaceSeedIn(BaseModel):
    snapshot_version: str = Field(min_length=1, max_length=64)
    confirm: bool = Field(...)


class TarkovMapPlaceSeedOut(BaseModel):
    map_key: str
    snapshot_version: str
    inserted_count: int
    source: str = "seed"
    items: list[TarkovMapPlaceOut] = Field(default_factory=list)


class TarkovMapPadlockOut(BaseModel):
    id: str = ""
    x: float
    y: float | None = None
    z: float


class TarkovMapDetailOut(TarkovMapListItemOut):
    description: str = ""
    wiki_link: str = ""
    access_keys: list[TarkovMapItemRefOut] = Field(default_factory=list)
    access_keys_min_player_level: int = 0
    extracts: list[TarkovMapExtractOut] = Field(default_factory=list)
    bosses: list[TarkovMapBossOut] = Field(default_factory=list)
    spawns: list[TarkovMapSpawnOut] = Field(default_factory=list)
    locks: list[TarkovMapLockOut] = Field(default_factory=list)
    padlocks: list[TarkovMapPadlockOut] = Field(default_factory=list)
    hazards: list[TarkovMapHazardOut] = Field(default_factory=list)
    switches: list[TarkovMapSwitchOut] = Field(default_factory=list)
    stationary_weapons: list[TarkovMapStationaryWeaponOut] = Field(default_factory=list)
    btr_stops: list[TarkovMapBtrStopOut] = Field(default_factory=list)
    loot_containers: list[TarkovMapLootContainerOut] = Field(default_factory=list)
    loot_loose: list[TarkovMapLootLooseOut] = Field(default_factory=list)
    loot_loose_categories: list[TarkovMapLootLooseCategoryOut] = Field(default_factory=list)
    variants: list[TarkovMapVariantOut] = Field(default_factory=list)
    places: list[TarkovMapPlaceOut] = Field(default_factory=list)
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovMapLootOut(BaseModel):
    loot_containers: list[TarkovMapLootContainerOut] = Field(default_factory=list)
    loot_loose: list[TarkovMapLootLooseOut] = Field(default_factory=list)
    loot_loose_categories: list[TarkovMapLootLooseCategoryOut] = Field(default_factory=list)
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovGuideItemRefOut(BaseModel):
    id: str
    name: str = ""
    short_name: str = ""
    icon_link: str = ""
    types: list[str] = Field(default_factory=list)
    count: float = 1
    found_in_raid: bool = False
    flea_price: int | None = None
    tool: bool = False
    functional: bool = False
    min_level: int | None = None
    base_id: str = ""


class TarkovCraftQuestItemOut(BaseModel):
    id: str
    name: str = ""
    short_name: str = ""
    icon_link: str = ""
    count: float = 1
    consumed: bool = True


class TarkovHideoutStationReqOut(BaseModel):
    station_id: str = ""
    station_slug: str = ""
    station_name: str = ""
    level: int = 0


class TarkovHideoutTraderReqOut(BaseModel):
    id: str = ""
    slug: str = ""
    name: str = ""
    level: int = 0


class TarkovHideoutSkillReqOut(BaseModel):
    skill: str = ""
    skill_id: str = ""
    level: int = 0


class TarkovHideoutBonusOut(BaseModel):
    type: str = ""
    name: str = ""
    value: float = 0
    passive: bool = True
    skill: str = ""
    skill_id: str = ""
    slot_items: list[TarkovGuideItemRefOut] = Field(default_factory=list)


class TarkovHideoutLevelOut(BaseModel):
    id: str = ""
    level: int = 0
    construction_time: int = 0
    description: str = ""
    item_requirements: list[TarkovGuideItemRefOut] = Field(default_factory=list)
    station_requirements: list[TarkovHideoutStationReqOut] = Field(default_factory=list)
    trader_requirements: list[TarkovHideoutTraderReqOut] = Field(default_factory=list)
    skill_requirements: list[TarkovHideoutSkillReqOut] = Field(default_factory=list)
    bonuses: list[TarkovHideoutBonusOut] = Field(default_factory=list)


class TarkovHideoutStationOut(BaseModel):
    id: str
    slug: str
    name: str
    image_link: str = ""
    levels: list[TarkovHideoutLevelOut] = Field(default_factory=list)


class TarkovHideoutCatalogOut(BaseModel):
    items: list[TarkovHideoutStationOut] = Field(default_factory=list)
    station_count: int = 0
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovBarterOut(BaseModel):
    id: str
    trader_id: str = ""
    trader_slug: str = ""
    trader_name: str = ""
    min_trader_level: int = 0
    buy_limit: int | None = None
    restock_amount: int | None = None
    task_unlock: str | None = None
    task_unlock_name: str = ""
    required_items: list[TarkovGuideItemRefOut] = Field(default_factory=list)
    offered_item: TarkovGuideItemRefOut


class TarkovCraftOut(BaseModel):
    id: str
    station_id: str = ""
    station_slug: str = ""
    station_name: str = ""
    level: int = 0
    duration: int = 0
    task_unlock: str | None = None
    task_unlock_name: str = ""
    required_items: list[TarkovGuideItemRefOut] = Field(default_factory=list)
    required_quest_items: list[TarkovCraftQuestItemOut] = Field(default_factory=list)
    game_editions: list[str] = Field(default_factory=list)
    product_item: TarkovGuideItemRefOut


class TarkovItemTaskStepOut(BaseModel):
    """物品在该任务里的单条相关步骤（找到 / 上交 / 接取奖励等）。"""

    id: str = ""
    type: str = ""
    count: float | None = None
    found_in_raid: bool | None = None
    text: str = ""


class TarkovItemQuestRewardOut(BaseModel):
    id: str
    name: str = ""
    trader_id: str = ""
    trader_slug: str = ""
    trader_name: str = ""
    kind: str = "finish"
    count: float = 1
    steps: list[TarkovItemTaskStepOut] = Field(default_factory=list)


class TarkovItemDropSourceOut(BaseModel):
    """maps/mobs 配装反查：会掉这件物品的 Boss 或非 Boss。"""

    id: str
    slug: str = ""
    name: str = ""
    kind: str = Field(
        default="boss",
        description="boss=具名 BOSS；elite=掠夺者/游荡者/邪教徒等；soldier=BEAR/USEC/守军等小兵",
    )
    maps_label: str = ""
    portrait_link: str = ""
    parent_ids: list[str] = Field(default_factory=list)


class TarkovItemSourcesOut(BaseModel):
    """物品获取途径：从 barters / crafts / tasks / maps.mobs dump 反查，items dump 本身没有这些字段。"""

    barters: list[TarkovBarterOut] = Field(default_factory=list)
    crafts: list[TarkovCraftOut] = Field(default_factory=list)
    quest_rewards: list[TarkovItemQuestRewardOut] = Field(default_factory=list)
    drops: list[TarkovItemDropSourceOut] = Field(default_factory=list)
    resource_status: dict[str, str] = Field(default_factory=dict)


class TarkovItemHideoutUseOut(BaseModel):
    station_id: str = ""
    station_slug: str = ""
    station_name: str = ""
    level: int = 0
    count: float = 1
    found_in_raid: bool = False


class TarkovItemTaskUseOut(BaseModel):
    id: str
    name: str = ""
    trader_id: str = ""
    trader_slug: str = ""
    trader_name: str = ""
    notes: list[str] = Field(default_factory=list)
    count: float | None = None
    found_in_raid: bool | None = None
    steps: list[TarkovItemTaskStepOut] = Field(default_factory=list)


class TarkovItemUsesOut(BaseModel):
    """物品用途：从交换材料 / 制作材料 / 藏身处建造 / 任务目标反查。"""

    barters: list[TarkovBarterOut] = Field(default_factory=list)
    crafts: list[TarkovCraftOut] = Field(default_factory=list)
    hideout: list[TarkovItemHideoutUseOut] = Field(default_factory=list)
    tasks: list[TarkovItemTaskUseOut] = Field(default_factory=list)
    resource_status: dict[str, str] = Field(default_factory=dict)


TarkovItemDetailOut.model_rebuild()


class TarkovStationChipOut(BaseModel):
    slug: str
    name: str


class TarkovCraftCatalogOut(BaseModel):
    items: list[TarkovCraftOut] = Field(default_factory=list)
    craft_count: int = 0
    page: int = 1
    page_size: int = 50
    total: int = 0
    stations: list[TarkovStationChipOut] = Field(default_factory=list)
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovGuidesSyncOut(BaseModel):
    station_count: int = 0
    barter_count: int = 0
    craft_count: int = 0
    source: str | None = None
    synced_at: str | None = None
    message: str = Field(default="ok")


class TarkovKeyPackBarterOut(BaseModel):
    trader_slug: str = ""
    trader_name: str = ""
    min_trader_level: int = 0


class TarkovKeyPackCraftOut(BaseModel):
    station_slug: str = ""
    station_name: str = ""
    level: int = 0


class TarkovKeyPackTaskOut(BaseModel):
    id: str
    name: str = ""


class TarkovKeyPackUsedInOut(BaseModel):
    id: str
    name: str = ""
    notes: list[str] = Field(default_factory=list)


class TarkovKeyPackFleaOut(BaseModel):
    price: int | None = None


class TarkovKeyPackSourcesOut(BaseModel):
    barters: list[TarkovKeyPackBarterOut] = Field(default_factory=list)
    crafts: list[TarkovKeyPackCraftOut] = Field(default_factory=list)
    tasks: list[TarkovKeyPackTaskOut] = Field(default_factory=list)
    flea: TarkovKeyPackFleaOut | None = None


class TarkovKeyPackKeyOut(BaseModel):
    id: str
    name: str
    short_name: str = ""
    icon_link: str = ""
    types: list[str] = Field(default_factory=list)
    lock_count: int = 0
    access: bool = False
    community: bool = False
    uses: int | None = None
    description: str = ""
    lock_types: list[str] = Field(default_factory=list)
    needs_power: bool = False
    used_in_tasks: list[TarkovKeyPackUsedInOut] = Field(default_factory=list)
    sources: TarkovKeyPackSourcesOut = Field(default_factory=TarkovKeyPackSourcesOut)


class TarkovKeyPackMapOut(BaseModel):
    slug: str
    name: str
    english: str = ""
    keys: list[TarkovKeyPackKeyOut] = Field(default_factory=list)


class TarkovKeyPacksOut(BaseModel):
    maps: list[TarkovKeyPackMapOut] = Field(default_factory=list)
    unbound: list[TarkovKeyPackKeyOut] = Field(default_factory=list)
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovRaidRoomMapIn(BaseModel):
    map: str = Field(min_length=1, max_length=64)


class TarkovRaidRoomJoinIn(BaseModel):
    game_mode: str | None = Field(
        default=None,
        deprecated=True,
        description="已废弃（DEC-031）：目标房间的 game_mode 为权威值；兼容旧客户端传入但服务端忽略。",
    )
    password: str | None = Field(default=None, max_length=32)


class TarkovRaidRoomKeepIn(BaseModel):
    user_id: int = Field(ge=1)
    expected_public_ids: list[str] = Field(min_length=2)


class TarkovRaidRoomCreateIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    title: str | None = Field(default=None, max_length=40)
    password: str | None = Field(default=None, max_length=32)
    listed: bool = Field(default=True, description="默认 true；设为 false 时不在公开大厅展示")
    game_mode: str | None = None


class TarkovRaidRoomHostIn(BaseModel):
    user_id: int = Field(ge=1)


class TarkovRaidRoomClaimsIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    task_ids: list[str] = Field(default_factory=list, max_length=40)


class TarkovRaidRoomTaskProgressIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    started_ids: list[str] = Field(default_factory=list, max_length=400)
    done_ids: list[str] = Field(default_factory=list, max_length=800)


class TarkovRaidRoomOverlapTaskOut(BaseModel):
    id: str
    name: str = ""
    trader_slug: str = ""
    user_ids: list[int] = Field(default_factory=list)


class TarkovRaidRoomOverlapCellOut(BaseModel):
    user_id: int
    count: int = 0
    uploaded: bool = False


class TarkovRaidRoomMapOverlapOut(BaseModel):
    map_slug: str
    with_tasks_count: int = 0
    synced_count: int = 0
    occupant_count: int = 0
    cells: list[TarkovRaidRoomOverlapCellOut] = Field(default_factory=list)
    tasks: list[TarkovRaidRoomOverlapTaskOut] = Field(default_factory=list)


class TarkovRaidRoomMemberProgressOut(BaseModel):
    user_id: int
    uploaded: bool = False
    started_count: int = 0
    uploaded_at: str | None = None


class TarkovRaidRoomMarkMoveIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    x: float
    z: float
    label: str | None = Field(default=None, max_length=40, description="可选：同步修改文字或钉点备注")


class TarkovRaidRoomMarkIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    kind: str = Field(min_length=1, max_length=8)
    floor: str = Field(default="", description="默认空串")
    x: float
    z: float
    x2: float | None = None
    z2: float | None = None
    points: list[list[float]] | None = None
    label: str = Field(default="", max_length=40, description="默认空串")


class TarkovRaidRoomMemberOut(BaseModel):
    user_id: int
    display_name: str
    is_host: bool = False
    in_room: bool = True
    online: bool = False
    joined_at: str | None = None


class TarkovRaidRoomClaimOut(BaseModel):
    task_id: str
    user_id: int
    display_name: str
    created_at: str | None = None


class TarkovRaidRoomKeyBringOut(BaseModel):
    item_id: str
    user_id: int
    display_name: str
    created_at: str | None = None


class TarkovKeyOwnOut(BaseModel):
    item_id: str
    user_id: int
    display_name: str
    created_at: str | None = None


class TarkovKeyOwnsOut(BaseModel):
    item_ids: list[str] = Field(default_factory=list)


class TarkovKeyOwnsIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    item_ids: list[str] = Field(default_factory=list, max_length=400)


class TarkovCollectionTaskOut(BaseModel):
    id: str
    name: str = ""
    normalized_name: str = ""
    trader_slug: str = ""
    trader_name: str = ""


class TarkovCollectionItemOut(BaseModel):
    id: str
    name: str = ""
    short_name: str = ""
    icon_link: str = ""
    types: list[str] = Field(default_factory=list)
    handbook_ids: list[str] = Field(default_factory=list)
    width: int = 1
    height: int = 1
    found_in_raid: bool | None = None
    count: int = 1
    objective_id: str = ""


class TarkovCollectionOut(BaseModel):
    task: TarkovCollectionTaskOut | None = None
    grid_width: int = 3
    grid_height: int = 4
    items: list[TarkovCollectionItemOut] = Field(default_factory=list)
    item_count: int = 0
    source: str | None = None
    synced_at: str | None = None
    note: str | None = None


class TarkovCollectionOwnsOut(BaseModel):
    item_ids: list[str] = Field(default_factory=list)


class TarkovCollectionOwnsIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    item_ids: list[str] = Field(default_factory=list, max_length=200)


class TarkovHideoutLevelRowOut(BaseModel):
    station_id: str
    level: int = 0


class TarkovHideoutLevelsOut(BaseModel):
    levels: list[TarkovHideoutLevelRowOut] = Field(default_factory=list)
    game_mode: str = "pvp"


class TarkovHideoutLevelSetIn(BaseModel):
    station_id: str = Field(min_length=1, max_length=64)
    level: int = Field(ge=0, le=20)


class TarkovProfileOut(BaseModel):
    pmc_faction: str = ""
    game_edition: str = "standard"
    player_level: int = 1
    trader_levels: dict[str, int] = Field(default_factory=dict)
    account_id: str = ""
    prestige_level: int = 0
    prestige_source: str = ""
    prestige_observed_at: str | None = None
    game_mode: str = "pvp"


class TarkovProfileIn(BaseModel):
    pmc_faction: str | None = Field(default=None, max_length=8)
    game_edition: str | None = Field(default=None, max_length=16)
    player_level: int | None = Field(default=None, ge=1, le=79)
    trader_levels: dict[str, int] | None = None
    account_id: str | None = Field(default=None, max_length=32)
    prestige_level: int | None = Field(default=None, ge=0, le=6)


class TarkovPeerPrestigeObservationIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    aid: str = Field(min_length=1, max_length=32)
    prestige_level: int = Field(strict=True, ge=0, le=6)
    observed_at: str = Field(min_length=10, max_length=64)


class TarkovPeerPrestigeObservationsIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    observations: list[TarkovPeerPrestigeObservationIn] = Field(default_factory=list, max_length=100)


class TarkovPeerPrestigeObservationsOut(BaseModel):
    received: int = 0
    matched: int = 0
    updated: int = 0
    skipped: int = 0
    ignored: int = 0


class TarkovMapFiltersOut(BaseModel):
    saved: bool = False
    prefs: dict[str, Any] | None = None
    updated_at: str | None = None


class TarkovMapFiltersIn(BaseModel):
    prefs: dict[str, Any]


class TarkovCollectionPlacementOut(BaseModel):
    item_id: str
    col: int
    row: int
    rotated: bool = False


class TarkovCollectionLayoutOut(BaseModel):
    placements: list[TarkovCollectionPlacementOut] = Field(default_factory=list)
    saved: bool = False
    legacy_item_ids: list[str] | None = Field(
        default=None,
        description="仅在没有布局标记和摆放时返回历史勾选。首次保存前须确认将移除的项。",
    )
    revision: int = Field(
        default=0,
        ge=0,
        description="账号与模式下的收集布局版本。历史无 marker 的布局按 0 处理。",
    )


class TarkovCollectionPlacementIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    item_id: str = Field(min_length=1, max_length=64)
    col: int = Field(strict=True, ge=0, lt=14)
    row: int = Field(strict=True, ge=0, lt=14)
    rotated: bool = Field(default=False, strict=True, description="默认 false（不旋转）")


class TarkovCollectionLayoutIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    placements: list[TarkovCollectionPlacementIn] = Field(
        max_length=200, description="完整摆放列表。仅显式传空数组表示清空，任一项无效时拒绝整份布局。"
    )
    confirmed_remove_item_ids: list[str] = Field(
        default_factory=list,
        max_length=400,
        description="首次保存时玩家已确认移除的历史勾选 ID，须与实际移除项完全一致。",
    )
    expected_revision: int | None = Field(
        default=None,
        strict=True,
        ge=0,
        le=2**31 - 1,
        description="本次编辑依据的布局版本。缺失或过期返回 409，请重新读取。",
    )

    @field_validator("confirmed_remove_item_ids")
    @classmethod
    def validate_confirmed_removals(cls, ids: list[str]) -> list[str]:
        if len(set(ids)) != len(ids) or any(not value or len(value) > 64 or value.strip() != value for value in ids):
            raise ValueError("确认清单中的道具 ID 无效或重复")
        return ids


class TarkovTaskObjectiveDonePair(BaseModel):
    task_id: str = Field(min_length=1, max_length=64)
    objective_id: str = Field(min_length=1, max_length=64)


class TarkovTaskClearedOut(BaseModel):
    task_id: str
    cleared_at: str


class TarkovTaskMutexConflictOut(BaseModel):
    task_id: str
    conflicting_task_id: str


class TarkovTaskDonesOut(BaseModel):
    ledger_revision: str = Field(
        default="", description="账号与模式下的完整任务账版本，写入任务、小步骤和确认清空时与 reset_epoch 一起回传。"
    )
    task_ids: list[str] = Field(default_factory=list)
    started_ids: list[str] = Field(default_factory=list)
    failed_ids: list[str] = Field(default_factory=list)
    objective_dones: list[TarkovTaskObjectiveDonePair] = Field(default_factory=list)
    mutex_conflicts: list[TarkovTaskMutexConflictOut] = Field(
        default_factory=list,
        description="仅在任务目录可用时诊断的直接互斥已完成冲突对（复用 task_lines 直接互斥边，不做连通分量、不自动删行）。",
    )
    reset_at: str | None = Field(
        default=None,
        description="回放下限（北京墙钟）。早于它的游戏日志任务事件一律不写回；清空进度 / 转生后只增不减。",
    )
    pending_clear_at: str | None = Field(
        default=None,
        description="玩家点了清空、还没被带日志的同步定成下限的时刻；有值时本机账以空为准。",
    )
    reset_profile_id: str = Field(default="", description="定下 reset_at 时日志里当前模式的游戏 ProfileId。")
    reset_epoch: int = Field(
        default=0,
        description="每次清空或推进下限加 1。批量写入带上它；对不上回 409，说明本机账已过期。",
    )
    cleared: list[TarkovTaskClearedOut] = Field(
        default_factory=list,
        description="手动从已完成改走的任务与时刻；日志里更早的完成不得把它粘回去。",
    )


class TarkovTaskDonesIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    task_ids: list[str] = Field(default_factory=list, max_length=800)
    started_ids: list[str] | None = Field(default=None, max_length=800)
    failed_ids: list[str] | None = Field(default=None, max_length=800)
    objective_dones: list[TarkovTaskObjectiveDonePair] | None = Field(default=None, max_length=8000)
    remove_ids: list[str] | None = Field(
        default=None,
        max_length=800,
        description="本次同事务取消的任务 ID（原已完成会记清除时刻），与合并写入原子提交",
    )
    remove_objectives: list[TarkovTaskObjectiveDonePair] | None = Field(
        default=None,
        max_length=8000,
        description="本次同事务取消勾选的小步骤，与任务状态变更原子提交",
    )
    replace: bool = False
    expect_epoch: int | None = Field(default=None, ge=0, description="本次操作基于的 reset_epoch，缺失或过期回 409。")
    expect_revision: str | None = Field(default=None, description="本次操作基于的 ledger_revision，缺失或过期回 409。")


class TarkovTaskProfileIn(BaseModel):
    profile_id: str = Field(min_length=1, max_length=64)
    expect_epoch: int | None = Field(
        default=None,
        ge=0,
        description="本次写入基于的 reset_epoch；提供且不匹配时回 409。",
    )


class TarkovTaskResetIn(BaseModel):
    """带日志的同步定下回放下限，并用回放结果整表替换本模式进度账。"""

    model_config = _INPUT_SCHEMA_CONFIG

    reset_at: str = Field(min_length=10, max_length=40)
    profile_id: str = Field(default="", max_length=64)
    reason: str = Field(pattern="^(clear|prestige|profile)$")
    expect_epoch: int
    task_ids: list[str] = Field(default_factory=list, max_length=800)
    started_ids: list[str] = Field(default_factory=list, max_length=800)
    failed_ids: list[str] = Field(default_factory=list, max_length=800)
    objective_dones: list[TarkovTaskObjectiveDonePair] = Field(default_factory=list, max_length=8000)


class TarkovRaidLogIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    folder: str = Field(default="", max_length=256)
    raid_id: str = Field(default="", max_length=64)
    location: str = Field(
        default="",
        max_length=1024,
        description="安全 ASCII 地点标签（[A-Za-z0-9 _-()]，禁控制字符/路径片段/逗号）；超长（>128）或非法值清空为 ''",
    )
    map_id: str = Field(
        default="",
        max_length=64,
        description="小写地图 slug（[a-z0-9_-]）；转小写后超长按无效行跳过以免截断去重键",
    )
    map_label: str = Field(default="", max_length=64)
    raid_mode: str = Field(default="", max_length=32)
    session_mode: str = Field(default="", max_length=32)
    started_at: str = Field(default="", max_length=64)
    ended_at: str = Field(default="", max_length=64)
    reconnected: bool = False
    aborted: bool = False


class TarkovRaidLogsIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    raids: list[TarkovRaidLogIn] = Field(default_factory=list, max_length=500)
    replace: bool = Field(
        default=False,
        description="默认 false 为补齐更新（省略字段、空串或布尔 false 不覆盖已有非空/true 摘要）；true 时按请求显式提供的字段替换，可用于明确清空或纠错",
    )


class TarkovRaidLogsImportOut(BaseModel):
    inserted: int = 0
    updated: int = 0
    unchanged: int = Field(default=0, description="已有且内容无变化")
    skipped: int = Field(
        default=0, description="无效摘要（含模式或地图 ID 转小写后超长）或批内重复项（以首条有效摘要为准）"
    )
    total: int = Field(default=0, description="本次变更数：inserted + updated")
    pruned: int = Field(
        default=0,
        ge=0,
        description="本次导入后按开局时间最旧顺序清理的条数（RF-045）",
    )
    retained: int | None = Field(
        default=None,
        ge=0,
        description="本次导入及裁剪后当前用户实际保留的局数（RF-045）",
    )
    retention_limit: int = Field(
        default=2000,
        ge=1,
        description="每名用户云端战局摘要保留上限（RF-045）",
    )
    location_cleared: int = Field(
        default=0,
        ge=0,
        description="本次因字符集/路径/控制字符/超长/非字符串被清空为 '' 的 location 条数（RF-046）",
    )
    map_id_cleared: int = Field(
        default=0,
        ge=0,
        description="本次因字符集/路径/控制字符/超长/非字符串被清空为 '' 的 map_id 条数（RF-046）",
    )


class TarkovRaidLogOut(TarkovRaidLogIn):
    model_config = ConfigDict(json_schema_extra=None)

    id: int | None = None
    weak_identity: bool = Field(
        default=False,
        description="是否为既无 raid_id 又无 started_at 的弱身份记录（RF-044 / DEC-021 Option C）",
    )
    created_at: str | None = None
    updated_at: str | None = None


class TarkovRaidLogsOut(BaseModel):
    items: list[TarkovRaidLogOut] = Field(default_factory=list)


class TarkovRaidRoomObjectiveDoneOut(BaseModel):
    task_id: str
    objective_id: str
    user_id: int
    display_name: str
    created_at: str | None = None


class TarkovRaidRoomViewMapOut(BaseModel):
    user_id: int
    map_slug: str = ""


class TarkovRaidRoomMarkOut(BaseModel):
    id: int
    kind: str
    map_slug: str = ""
    floor: str = ""
    x: float
    z: float
    x2: float | None = None
    z2: float | None = None
    points: list[list[float]] | None = None
    label: str = ""
    author_user_id: int
    author_display_name: str = ""
    created_at: str | None = None


class TarkovRaidRoomOccupantOut(BaseModel):
    user_id: int
    display_name: str
    is_host: bool = False
    online: bool = False
    map_slug: str = ""
    phase_kind: str = ""


class TarkovRaidRoomLobbyItemOut(BaseModel):
    public_id: str
    title: str = ""
    map_slug: str = ""
    game_mode: str = "pvp"
    listed: bool = True
    has_password: bool = False
    host_user_id: int | None = None
    host_display_name: str = ""
    member_count: int = 0
    max_members: int = 8
    is_member: bool = False
    created_at: str | None = None
    occupants: list[TarkovRaidRoomOccupantOut] = Field(default_factory=list)


class TarkovRaidRoomLobbyOut(BaseModel):
    items: list[TarkovRaidRoomLobbyItemOut] = Field(default_factory=list)
    page: int = 1
    page_size: int = 10
    total: int = 0
    mine: TarkovRaidRoomLobbyItemOut | None = None


class TarkovRaidRoomSeatOut(BaseModel):
    public_id: str
    title: str
    game_mode: str
    member_count: int
    host_user_id: int | None = None


class TarkovRaidRoomMineOut(BaseModel):
    item: TarkovRaidRoomLobbyItemOut | None = None
    conflicts: list[TarkovRaidRoomSeatOut] = Field(default_factory=list)


# 与单实例进程内 hub 同寿命。只用于判等，不能推断先后或作为凭据。
ROOM_SERVICE_GENERATION = uuid4().hex


class TarkovRaidRoomDetailOut(TarkovRaidRoomLobbyItemOut):
    service_generation: str = Field(default_factory=lambda: ROOM_SERVICE_GENERATION)
    # 广播序号：客户端据此丢弃比手上更旧的帧。
    seq: int = 0
    is_host: bool = False
    is_member: bool = False
    can_edit: bool = False
    view_maps: list[TarkovRaidRoomViewMapOut] = Field(default_factory=list)
    members: list[TarkovRaidRoomMemberOut] = Field(default_factory=list)
    claims: list[TarkovRaidRoomClaimOut] = Field(default_factory=list)
    key_brings: list[TarkovRaidRoomKeyBringOut] = Field(default_factory=list)
    key_owns: list[TarkovKeyOwnOut] = Field(default_factory=list)
    objective_dones: list[TarkovRaidRoomObjectiveDoneOut] = Field(default_factory=list)
    marks: list[TarkovRaidRoomMarkOut] = Field(default_factory=list)
    task_progress: list[TarkovRaidRoomMemberProgressOut] = Field(default_factory=list)
    map_overlap: list[TarkovRaidRoomMapOverlapOut] = Field(default_factory=list)


class TarkovRaidPrepObjectiveDoneIn(BaseModel):
    task_id: str = Field(min_length=1, max_length=64)
    objective_id: str = Field(min_length=1, max_length=64)


class TarkovRaidRoomObjectiveDonesIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    items: list[TarkovRaidPrepObjectiveDoneIn] = Field(default_factory=list, max_length=80)


def _clip_str_ids(value: object, limit: int) -> list[str]:
    if not isinstance(value, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in value:
        text = str(item or "").strip()
        if not text or text in seen or len(text) > 64:
            continue
        seen.add(text)
        out.append(text)
        if len(out) >= limit:
            break
    return out


class TarkovUserRaidPrepStateIn(BaseModel):
    model_config = _INPUT_SCHEMA_CONFIG

    selected: list[str] = Field(default_factory=list, max_length=40)
    objective_dones: list[TarkovRaidPrepObjectiveDoneIn] = Field(default_factory=list, max_length=200)
    key_brings: list[str] = Field(default_factory=list, max_length=80)

    @field_validator("selected", mode="before")
    @classmethod
    def _clip_selected(cls, value: object) -> list[str]:
        return _clip_str_ids(value, 40)

    @field_validator("key_brings", mode="before")
    @classmethod
    def _clip_key_brings(cls, value: object) -> list[str]:
        return _clip_str_ids(value, 80)

    @field_validator("objective_dones", mode="before")
    @classmethod
    def _clip_objective_dones(cls, value: object) -> list[dict[str, str]]:
        if not isinstance(value, list):
            return []
        out: list[dict[str, str]] = []
        seen: set[tuple[str, str]] = set()
        for item in value:
            if not isinstance(item, dict):
                continue
            task_id = str(item.get("task_id") or "").strip()
            objective_id = str(item.get("objective_id") or "").strip()
            if not task_id or not objective_id or len(task_id) > 64 or len(objective_id) > 64:
                continue
            key = (task_id, objective_id)
            if key in seen:
                continue
            seen.add(key)
            out.append({"task_id": task_id, "objective_id": objective_id})
            if len(out) >= 200:
                break
        return out


class TarkovUserRaidPrepStateOut(BaseModel):
    map: str = ""
    game_mode: str = "pvp"
    selected: list[str] = Field(default_factory=list)
    objective_dones: list[TarkovRaidPrepObjectiveDoneIn] = Field(default_factory=list)
    key_brings: list[str] = Field(default_factory=list)
    updated_at: str | None = None


class TarkovGoonTrackerOut(BaseModel):
    """社区上报的三狗最近出现地图（PVP / PVE 分开）。"""

    game_mode: str = "pvp"
    map_slug: str = ""
    map_name: str = ""
    seen_at: str | None = None
    report_id: str = ""
    source: str = "tarkov-stammtisch"
    last_attempt_at: str | None = None
    last_success_at: str | None = None
    source_status: Literal["ok", "empty", "error", "unsynced"] = "unsynced"
    stale: bool = False
    future_skew: bool = False


class TarkovOnlinePlayerPointOut(BaseModel):
    sampled_at: str
    player_count: int


class TarkovOnlinePlayersOut(BaseModel):
    """逃离塔科夫 Steam 全服实时在线人数与今天/本周趋势（模式无关）。"""

    range: Literal["today", "week"] = "today"
    window_start: str = ""
    window_end: str = ""
    current_players: int | None = None
    peak: int | None = None
    avg: int | None = None
    peak_24h: int | None = None
    avg_24h: int | None = None
    point_count: int = 0
    points: list[TarkovOnlinePlayerPointOut] = Field(default_factory=list)
    source: str = "steam"
    app_id: int = 3932890
    updated_at: str | None = None
    last_attempt_at: str | None = None
    last_success_at: str | None = None
    source_status: Literal["ok", "degraded", "error", "unsynced"] = "unsynced"
    stale: bool = False


class TarkovTraderRestockItemOut(BaseModel):
    id: str = ""
    slug: str
    english: str
    portrait_link: str = ""
    image_link: str = ""
    reset_time: str = ""


class TarkovTraderRestockOut(BaseModel):
    """11 位常规商人实时补货倒计时（PVP / PVE 分开，源自 json.tarkov.dev）。"""

    game_mode: str = "pvp"
    items: list[TarkovTraderRestockItemOut] = Field(default_factory=list)
    source: str = "json.tarkov.dev"
    upstream_at: str | None = None
    last_attempt_at: str | None = None
    last_success_at: str | None = None
    source_status: Literal["ok", "degraded", "error", "unsynced"] = "unsynced"
    stale: bool = False
