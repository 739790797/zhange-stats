from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.skland import ArknightsCharEquipOut, ArknightsCharSkillOut


class ArknightsOperatorBaseStatsOut(BaseModel):
    hp: int | None = None
    attack: int | None = None
    defense: int | None = None
    resistance: float | None = None
    redeploy_seconds: int | None = None
    cost: int | None = None
    block: int | None = None
    attack_interval_seconds: float | None = None


class ArknightsOperatorReferenceOut(BaseModel):
    appellation: str | None = None
    code: str | None = None
    branch: str | None = None
    position: Literal["MELEE", "RANGED"] | None = None
    trait: str | None = None
    affiliations: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    base_stats: ArknightsOperatorBaseStatsOut | None = None
    max_levels: list[int | None] = Field(default_factory=list)
    skill_names: dict[str, str] = Field(default_factory=dict)
    skill_icon_urls: dict[str, str] = Field(default_factory=dict)


class ArknightsReleaseOperatorOut(BaseModel):
    char_id: str | None
    name: str
    avatar_url: str | None
    profession: str | None
    profession_label: str | None
    rarity: int | None = Field(ge=1, le=6)
    released_at: datetime
    preview_theme: str | None
    first_up_pool: str | None
    acquisition_method: str | None
    upcoming: bool
    reference: ArknightsOperatorReferenceOut | None = None


class ArknightsReleaseGroupOut(BaseModel):
    key: str
    client_version: str | None
    client_version_released_on: date | None
    client_version_activities: list[str]
    first_release_at: datetime
    last_release_at: datetime
    operators: list[ArknightsReleaseOperatorOut]


class ArknightsOperatorReleasesOut(BaseModel):
    source_url: str
    client_version_source_url: str
    source_revision: int | None
    client_version_revision: int | None
    synced_at: datetime | None
    groups: list[ArknightsReleaseGroupOut]


class ArknightsOwnershipRoleOut(BaseModel):
    uid: str
    role_name: str
    channel_name: str


class ArknightsOperatorProgressOut(BaseModel):
    level: int | None = None
    evolve_phase: int | None = None
    potential_rank: int | None = None
    favor_percent: int | None = None
    main_skill_lvl: int | None = None
    skills: list[ArknightsCharSkillOut] | None = None
    equips: list[ArknightsCharEquipOut] | None = None


class ArknightsOperatorOwnershipOut(BaseModel):
    status: Literal["ok", "unbound", "no_role", "unavailable"]
    roles: list[ArknightsOwnershipRoleOut] = Field(default_factory=list)
    uid: str | None = None
    synced_at: datetime | None = None
    owned: dict[str, ArknightsOperatorProgressOut] = Field(default_factory=dict)
