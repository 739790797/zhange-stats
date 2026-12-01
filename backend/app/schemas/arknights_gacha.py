"""Contracts for private Arknights gacha import and historical analysis."""

from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator


class ArknightsGachaPreviewRequest(BaseModel):
    uid: str = Field(min_length=1, max_length=32, pattern=r"^[0-9A-Za-z_-]+$")
    data: dict[str, Any] | None = None
    url: str | None = Field(default=None, min_length=1, max_length=2048)

    @model_validator(mode="after")
    def require_one_source(self):
        if (self.data is None) == (self.url is None):
            raise ValueError("请提供导出 JSON 或小黑盒分享链接")
        return self


class ArknightsGachaConfirmRequest(BaseModel):
    uid: str = Field(min_length=1, max_length=32, pattern=r"^[0-9A-Za-z_-]+$")
    preview_id: str = Field(min_length=20, max_length=128)


class ArknightsGachaDeleteRequest(BaseModel):
    uid: str = Field(min_length=1, max_length=32, pattern=r"^[0-9A-Za-z_-]+$")


class ArknightsGachaProfileOut(BaseModel):
    uid: str
    role_name: str
    channel_name: str


class ArknightsGachaRolesOut(BaseModel):
    bound: bool
    roles: list[ArknightsGachaProfileOut]


class ArknightsGachaPreviewOut(BaseModel):
    preview_id: str
    uid: str
    role_name: str
    channel_name: str
    total_pulls: int
    new_pulls: int
    duplicate_pulls: int
    first_gacha_ts: int
    last_gacha_ts: int
    unknown_operators: list[str]


class ArknightsGachaConfirmOut(BaseModel):
    uid: str
    imported_pulls: int
    total_pulls: int


class ArknightsGachaRarityOut(BaseModel):
    rarity: int
    count: int
    observed_rate: float


class ArknightsGachaPoolOut(BaseModel):
    pool_name: str
    total_pulls: int
    six_star_count: int
    observed_six_star_rate: float
    average_six_star_gap: float | None


class ArknightsGachaMonthOut(BaseModel):
    month: str
    total_pulls: int
    six_star_count: int


class ArknightsGachaSixStarOut(BaseModel):
    operator_name: str
    pool_name: str
    gacha_ts: int
    gap_pulls: int | None


class ArknightsGachaSyncRequest(BaseModel):
    uid: str = Field(min_length=1, max_length=32, pattern=r"^[0-9A-Za-z_-]+$")


class ArknightsGachaSyncOut(BaseModel):
    status: Literal[
        "disabled", "not_joined", "pending", "partial", "ok", "retry", "reauth", "not_bound", "limited", "paused"
    ]
    last_synced_at: int | None


class ArknightsGachaSummaryOut(BaseModel):
    profile: ArknightsGachaProfileOut | None
    official_sync: ArknightsGachaSyncOut
    total_pulls: int
    six_star_count: int
    observed_six_star_rate: float
    average_six_star_gap: float | None
    rarity_distribution: list[ArknightsGachaRarityOut]
    pools: list[ArknightsGachaPoolOut]
    timeline: list[ArknightsGachaMonthOut]
    latest_six_stars: list[ArknightsGachaSixStarOut]


class ArknightsGachaDeleteOut(BaseModel):
    uid: str
    deleted_pulls: int
