import type {
  DynamicRunRules,
  MapNodeKind,
  RoundNodeKind,
  UnitCost,
} from "@/features/autochess/engine/types";

export const INITIAL_PLAYER_HP = 100;
export const INITIAL_GOLD = 12;
export const INITIAL_LEVEL = 3;
export const MAX_BENCH_SIZE = 9;
export const DEFAULT_EQUIPMENT_SLOTS = 3;
export const MAIN_STORY_FINAL_ROUND = 20;
export const MAIN_STORY_TOTAL_ACTS = 3;
export const MAP_STEPS_PER_ACT = 10;
export const MAIN_STORY_NOMINAL_STEPS = MAIN_STORY_TOTAL_ACTS * MAP_STEPS_PER_ACT;

export const DEFAULT_RUN_RULES: DynamicRunRules = {
  maxHp: INITIAL_PLAYER_HP,
  maxPopulationBase: 9,
  bonusPopulation: 0,
  interestCap: 5,
  interestStep: 10,
  lossDamageFlatReduction: 0,
  roundBonusGold: 0,
  freeRefreshPerRound: 0,
  shopRefreshCost: 2,
  xpBuyCost: 4,
  xpBuyAmount: 4,
};

/** Pool copies per individual unit by cost tier (independent finite personal pool). */
export const POOL_COPIES_BY_COST: Readonly<Record<UnitCost, number>> = {
  1: 22,
  2: 18,
  3: 16,
  4: 12,
  5: 10,
};

export interface LevelConfig {
  level: number;
  xpToNext: number; // 0 at max level
  shopOdds: readonly [number, number, number, number, number]; // [1c, 2c, 3c, 4c, 5c] sum=100
}

export const LEVEL_TABLE: readonly LevelConfig[] = [
  { level: 3, xpToNext: 6, shopOdds: [75, 25, 0, 0, 0] },
  { level: 4, xpToNext: 10, shopOdds: [55, 30, 15, 0, 0] },
  { level: 5, xpToNext: 16, shopOdds: [40, 33, 22, 5, 0] },
  { level: 6, xpToNext: 24, shopOdds: [28, 32, 26, 12, 2] },
  { level: 7, xpToNext: 36, shopOdds: [20, 26, 28, 20, 6] },
  { level: 8, xpToNext: 48, shopOdds: [15, 20, 26, 26, 13] },
  { level: 9, xpToNext: 64, shopOdds: [10, 15, 22, 30, 23] },
  { level: 10, xpToNext: 0, shopOdds: [8, 12, 18, 30, 32] },
] as const;

export function getLevelConfig(level: number): LevelConfig {
  const clamped = Math.max(INITIAL_LEVEL, Math.min(10, Math.floor(level)));
  return LEVEL_TABLE[clamped - INITIAL_LEVEL];
}

export function getStageForRound(round: number): number {
  if (round <= 5) return 1;
  if (round <= 10) return 2;
  if (round <= 15) return 3;
  if (round <= 20) return 4;
  return 5 + Math.floor((round - 21) / 5);
}

export function getRoundNodeKind(round: number): RoundNodeKind {
  if (round === 1) return "pve_warmup";
  if (round === 5) return "pve_elite";
  if (round === 10) return "pve_mini_boss";
  if (round === 15) return "pve_mid_boss";
  if (round === 20) return "pve_final_boss";
  if (round > 20) {
    return round % 5 === 0 ? "endless_boss" : "endless_pvp";
  }
  return "pvp";
}

export function isPveRound(kind: RoundNodeKind): boolean {
  return (
    kind === "pve_warmup" ||
    kind === "pve_elite" ||
    kind === "pve_mini_boss" ||
    kind === "pve_mid_boss" ||
    kind === "pve_final_boss" ||
    kind === "endless_boss"
  );
}

export function getRoundLabel(round: number): string {
  const kind = getRoundNodeKind(round);
  switch (kind) {
    case "pve_warmup":
      return "热身小怪";
    case "pve_elite":
      return "精英试炼";
    case "pve_mini_boss":
      return "阶段小 Boss";
    case "pve_mid_boss":
      return "强化中 Boss";
    case "pve_final_boss":
      return "最终大 Boss";
    case "endless_boss":
      return "无尽 Boss";
    case "endless_pvp":
      return "无尽镜像对战";
    default:
      return "群友镜像对战";
  }
}

export function getStageBaseLossDamage(stage: number): number {
  if (stage <= 1) return 4;
  if (stage === 2) return 7;
  if (stage === 3) return 10;
  return 13 + (stage - 4) * 3;
}

export function getMapNodeLabelForEconomy(kind: MapNodeKind, act = 1): string {
  switch (kind) {
    case "battle_warmup":
      return "热身小怪";
    case "battle_pvp":
      return act >= 4 ? "无尽镜像对战" : "群友镜像对战";
    case "battle_elite":
      return act >= 4 ? "无尽精英强敌" : "精英试炼";
    case "shop":
      return "神秘商店";
    case "campfire":
      return "营火休整";
    case "boss":
      return act >= 4 ? "无尽 Boss" : `Act ${act} Boss`;
  }
}

export function getStreakBonus(streak: number): number {
  if (streak < 3) return 0;
  if (streak === 3) return 1;
  if (streak === 4) return 2;
  return 3;
}

export const BASE_ROUND_INCOME = 5;
export const WIN_ROUND_GOLD = 2;
export const LOSS_ROUND_GOLD = 1;
export const PASSIVE_XP_PER_ROUND = 2;

export const SCORE_CLEARED_BONUS = 1000;
export const SCORE_PER_ROUND = 100;
export const SCORE_PER_HP = 5;

export function calculateScoreBreakdown(params: {
  cleared: boolean;
  roundReached: number;
  hpRemaining: number;
  act?: number;
}): { clearedBonus: number; roundScore: number; hpScore: number; total: number } {
  // Only the scoring projection is capped; an endless save keeps its real round and HP.
  const canClear =
    (params.act !== undefined && params.act >= MAIN_STORY_TOTAL_ACTS) ||
    params.roundReached >= MAIN_STORY_FINAL_ROUND;
  const clearedBonus = params.cleared && canClear ? SCORE_CLEARED_BONUS : 0;
  const roundScore = Math.min(200, Math.max(0, Math.floor(params.roundReached))) * SCORE_PER_ROUND;
  const hpScore = Math.min(500, Math.max(0, Math.floor(params.hpRemaining))) * SCORE_PER_HP;
  return {
    clearedBonus,
    roundScore,
    hpScore,
    total: clearedBonus + roundScore + hpScore,
  };
}
