"""战鸽自走棋 Pydantic 请求与响应 Schema。"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, FiniteFloat


class AutochessUnitBuffs(BaseModel):
    critChance: FiniteFloat | None = Field(default=None, ge=0, le=100)
    critDamage: FiniteFloat | None = Field(default=None, ge=0, le=100)
    armorPenPct: FiniteFloat | None = Field(default=None, ge=0, le=100)
    magicPenPct: FiniteFloat | None = Field(default=None, ge=0, le=100)
    adPct: FiniteFloat | None = Field(default=None, ge=-0.95, le=100)
    apPct: FiniteFloat | None = Field(default=None, ge=-0.95, le=100)
    maxHpPct: FiniteFloat | None = Field(default=None, ge=-0.95, le=100)
    ironDiscipline: int | None = Field(default=None, ge=0, le=1000)


class AutochessBoardUnitIn(BaseModel):
    uid: str = Field(max_length=64)
    unitId: str = Field(min_length=1, max_length=64)
    star: int = Field(ge=1, le=3)
    col: int = Field(ge=1, le=5)
    row: int = Field(ge=1, le=5)
    equipmentIds: list[str] = Field(default_factory=list, max_length=12)
    constellation: int = Field(default=0, ge=0, le=6)
    growthStacks: int = Field(default=0, ge=0, le=2_147_483_647)
    buffs: AutochessUnitBuffs | None = None


class AutochessModifier(BaseModel):
    """战斗加成白名单；不接收股票、账户或自定义棋子数据。"""

    maxHp: FiniteFloat | None = None
    armor: FiniteFloat | None = None
    mr: FiniteFloat | None = None
    ad: FiniteFloat | None = None
    ap: FiniteFloat | None = None
    attackSpeedPct: FiniteFloat | None = None
    armorPenPct: FiniteFloat | None = None
    magicPenPct: FiniteFloat | None = None
    damageDealtPct: FiniteFloat | None = None


class AutochessCombatContext(BaseModel):
    freeMarketMod: AutochessModifier
    extraBuffs: list[AutochessModifier] = Field(default_factory=list)
    versionAnswerUid: str | None = Field(default=None, max_length=64)
    gold: int = Field(default=0, ge=0, le=999_999)


class AutochessRoundResult(BaseModel):
    round_num: int = Field(ge=1, le=2_147_483_647)
    winner: Literal["ally", "enemy", "draw"]


class AutochessStartRunIn(BaseModel):
    run_id: str | None = Field(default=None, max_length=64)
    initial_state: dict[str, Any] | None = None
    abandon_previous: bool = True
    resume_if_active: bool = False


class AutochessRunSummaryOut(BaseModel):
    run_id: str
    game_version: str
    status: str
    round_reached: int
    hp_remaining: int
    cleared: bool
    is_endless: bool
    score: int
    created_at: datetime
    updated_at: datetime
    finished_at: datetime | None = None


class AutochessActiveRunOut(AutochessRunSummaryOut):
    revision: str | None = None
    active_state: dict[str, Any] | None = None


class AutochessActiveRunResponse(BaseModel):
    run: AutochessActiveRunOut | None = None


class AutochessSaveStateIn(BaseModel):
    expected_revision: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")
    revision: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")
    round_reached: int = Field(ge=1, le=2_147_483_647)
    hp_remaining: int = Field(ge=0, le=2_147_483_647)
    cleared: bool = False
    is_endless: bool = False
    act: int | None = Field(default=None, ge=1, le=2_147_483_647)
    state: dict[str, Any]
    round_results: list[AutochessRoundResult] = Field(default_factory=list, max_length=200)


AutochessNodeKind = Literal[
    "battle_warmup",
    "battle_pvp",
    "battle_elite",
    "boss",
    "shop",
    "campfire",
    "endless_pvp",
]


class AutochessMatchIn(BaseModel):
    action: Literal["lock", "start"] = "start"
    combat_context: AutochessCombatContext | None = None
    battle_save: AutochessSaveStateIn | None = None
    run_id: str = Field(min_length=1, max_length=64)
    round_num: int = Field(ge=1, le=2_147_483_647)
    node_kind: AutochessNodeKind | None = None
    pool_version: int = Field(default=1, ge=1, le=10)
    power_rating: int = Field(ge=0, le=2_147_483_647)
    board: list[AutochessBoardUnitIn] = Field(default_factory=list, max_length=25)
    items: list[str] = Field(default_factory=list)
    last_snapshot_id: int | None = None
    last_battle_winner: Literal["ally", "enemy", "draw"] | None = None


class AutochessMatchOut(BaseModel):
    combat_context: AutochessCombatContext | None = None
    source: Literal["pvp", "pve"]
    seed: int
    round_num: int
    snapshot_id: int | None = None
    opponent_name: str | None = None
    opponent_avatar_url: str | None = None
    power_rating: int
    board: list[AutochessBoardUnitIn] = Field(default_factory=list)
    items: list[str] = Field(default_factory=list)


class AutochessFinishRunIn(BaseModel):
    expected_revision: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")
    final_context: AutochessCombatContext | None = None
    round_results: list[AutochessRoundResult] = Field(default_factory=list, max_length=200)
    round_reached: int = Field(ge=1, le=2_147_483_647)
    hp_remaining: int = Field(ge=0, le=2_147_483_647)
    cleared: bool = False
    is_endless: bool = False
    act: int | None = Field(default=None, ge=1, le=2_147_483_647)
    final_board: list[AutochessBoardUnitIn] = Field(default_factory=list, max_length=25)
    final_items: list[str] = Field(default_factory=list)
    last_snapshot_id: int | None = None
    last_battle_winner: Literal["ally", "enemy", "draw"] | None = None


class AutochessLeaderboardEntryOut(BaseModel):
    rank: int
    run_id: str
    game_version: str
    user_id: int
    display_name: str
    avatar_url: str | None = None
    score: int
    round_reached: int
    hp_remaining: int
    cleared: bool
    is_endless: bool
    unit_count: int
    finished_at: datetime | None = None


class AutochessLeaderboardOut(BaseModel):
    version: str
    available_versions: list[str] = Field(default_factory=list)
    items: list[AutochessLeaderboardEntryOut] = Field(default_factory=list)


class AutochessRunDetailOut(BaseModel):
    final_context: AutochessCombatContext | None = None
    run_id: str
    game_version: str
    user_id: int
    display_name: str
    avatar_url: str | None = None
    status: str
    score: int
    round_reached: int
    hp_remaining: int
    cleared: bool
    is_endless: bool
    final_board: list[AutochessBoardUnitIn] = Field(default_factory=list)
    final_items: list[str] = Field(default_factory=list)
    created_at: datetime
    finished_at: datetime | None = None
