import {
  THIEFS_GLOVES_ELIGIBLE_IDS,
  getConstellationStatModifier,
  getEquipmentDef,
  getEquipmentEffects,
  parseEquipmentToken,
} from "@/features/autochess/data/equipment";
import { buildFreeMarketMirrorFallbackModifier } from "@/features/autochess/data/freeMarket";
import { getRogueItemDef } from "@/features/autochess/data/items";
import { ALL_TRAIT_IDS, getActiveTraitTier } from "@/features/autochess/data/traits";
import {
  formatUnitDisplayName,
  getUnitDef,
  starStatMultiplier,
} from "@/features/autochess/data/units";
import {
  BASE_CRIT_DAMAGE,
  amplifyHealOrShield,
  applyTenacity,
  clamp01,
  computeAttackSpeed,
  computeDamage,
} from "@/features/autochess/engine/formulas";
import { DeterministicRng } from "@/features/autochess/engine/rng";
import {
  DEFAULT_FALLBACK_SKILL,
  MECHA_TURRET_SKILL,
  resolveSkillSpecForStar,
} from "@/features/autochess/engine/skillScaling";
import type {
  AutochessSfxKey,
  AutochessVfxId,
  BaseUnitStats,
  BattleResult,
  BattleUnitTelemetry,
  BoardUnitInstance,
  CombatVfxEvent,
  DamageType,
  EquipmentEffectSpec,
  FactionId,
  RoleId,
  StatModifier,
  TeamSide,
  TraitId,
  UnitCost,
  UnitPermanentBuffs,
  UnitSkillSpec,
  UnitStar,
} from "@/features/autochess/engine/types";

export const TPS = 20;
export const DT = 1 / TPS;
export const BOARD_WIDTH = 12;
export const BOARD_HEIGHT = 5;
export const NORMAL_DURATION_SEC = 60;
export const FRENZY_DURATION_SEC = 30;
export const MAX_DURATION_SEC = NORMAL_DURATION_SEC + FRENZY_DURATION_SEC;
export const MAX_TICKS = MAX_DURATION_SEC * TPS;
export const FRENZY_START_TICK = NORMAL_DURATION_SEC * TPS;
export const GONGAN_PRISON_TICK = 10 * TPS;
export const AGENT_SUPPORT_INTERVAL_DEFAULT_TICKS = 10 * TPS;
export const AGENT_SUPPORT_INTERVAL_FAST_TICKS = 5 * TPS;
export const AGENT_SCAN_DAMAGE_BONUS = 0.2;
export const AGENT_FOAM_ROOT_SEC = 3;
export const AGENT_HIVE_HEAL_PCT = 0.1;
export const RHODES_AP_STACK_PCT = 0.06;
export const RHODES_AP_MAX_STACKS = 5;
export const RHODES_ORIGINIUM_CAST_THRESHOLD = 5;
export const RHODES_ORIGINIUM_BURST_AP_RATIO = 1.25;
export const WOL_LIMIT_BREAK_INITIAL = 20;
export const WOL_LIMIT_BREAK_PER_SEC = 2;
export const WOL_LIMIT_BREAK_PER_CAST = 8;
export const WOL_LIMIT_BREAK_MAX = 100;
export const WOL_SHIELD_DURATION_SEC = 10;
export const MEDIC_HEAL_INTERVAL_TICKS = 4 * TPS;
export const NIGHTOWL_STACK_INTERVAL_TICKS = 4 * TPS;
export const NIGHTOWL_MAX_STACKS = 10;
export const MIHOYO_XIAO_AD_PER_STACK = 0.04;
export const MIHOYO_XIAO_MAX_STACKS = 20;
export const MIHOYO_SPLASH_RATIO = 0.5;
export const MIHOYO_SPLASH_RADIUS = 1.15;
export const UESUGI_TIER2_RATIO = 0.3;
export const UESUGI_TIER4_RATIO = 0.6;
export const UESUGI_TIER6_RATIO = 0.85;

const UNIT_RADIUS = 0.36;
const MIN_SEPARATION = UNIT_RADIUS * 2;
const ATTACK_MODE_DURATION_SEC = 5;
const ATTACK_MODE_STAT_MULT = 0.3;

interface QueuedDamageEvent {
  /** Null sourceUid represents sourceless environmental/trait damage (e.g. Rhodes Originium Burst, WoL Limit Break). */
  sourceUid: string | null;
  sourceSide: TeamSide;
  targetUid: string;
  baseDamage: number;
  damageType: DamageType;
  canCrit: boolean;
  bonusCritChance?: number;
  isBasicAttack: boolean;
  isReflected: boolean;
  isThorns?: boolean;
  isSkill?: boolean;
  skillNativelyCrits?: boolean;
  floatingLabel?: string;
  floatingColor?: string;
}

export interface RenderProjectile {
  id: number;
  side: TeamSide;
  sourceUid?: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  progress: number; // <0 = queued stagger, 0..1 = in flight
  color: string;
}

export interface RenderFloatingText {
  id: number;
  x: number;
  y: number;
  text: string;
  color: string;
  ttl: number;
  maxTtl: number;
}

export interface CombatUnitRuntime {
  uid: string;
  sourceBoardUid: string;
  unitId: string;
  name: string;
  side: TeamSide;
  cost: UnitCost;
  star: UnitStar;
  constellation: number;
  role: RoleId;
  primaryFaction: FactionId | null;
  factions: Set<FactionId>;
  skill: UnitSkillSpec;
  spriteKey?: string;
  avatarUrl?: string;
  isSummon: boolean;
  initCol: number;
  initRow: number;
  tieRank: number;
  x: number;
  y: number;
  facing: 1 | -1;
  alive: boolean;

  hp: number;
  maxHp: number;
  shield: number;
  shieldTimer: number;
  mana: number;
  maxMana: number;
  manaPerAttack: number;
  manaOnHit: number;

  // Base + equipment + inherited stats (snowballing for Uesugi)
  ad: number;
  ap: number;
  baseAttackSpeed: number;
  bonusAttackSpeedPct: number;
  critChance: number;
  critDamage: number;
  armor: number;
  mr: number;
  armorPenFlat: number;
  armorPenPct: number;
  magicPenFlat: number;
  magicPenPct: number;
  tenacity: number;
  healShieldPower: number;
  lifesteal: number;
  omnivamp: number;
  range: number;
  moveSpeed: number;
  damageDealtPct: number;
  damageTakenPct: number;

  equipmentIds: string[];
  attackCooldown: number;
  targetUid: string | null;
  attackModeTimer: number;
  attackModeBuffRatio: number;
  banishTimer: number;
  rootTimer: number;
  /** Which side currently has Pulse Scan active on this unit (enemy of the scanning team). */
  pulseScannedBy: TeamSide | null;
  rhodesApStacks: number;
  /** Mihoyo (4): designated 「版本答案」 carry & accumulated 「孝」 stacks. */
  isMihoyoVersionAnswer: boolean;
  mihoyoXiaoStacks: number;
  /** Tarkov (6): whether Insurance Extract has already saved this unit once. */
  tarkovInsuranceUsed: boolean;
  /** Gunner (2/4/6): basic attack counter for 4th-shot volley. */
  basicAttackCount: number;
  /** Nightowl (1/2/3): periodic stacking counter. */
  nightowlStacks: number;
  burnTimer: number;
  burnDps: number;
  burnPctMaxHpPerSec: number;
  burnSourceUid: string | null;
  woundTimer: number;
  woundPct: number;
  armorShredTimer: number;
  armorShredPct: number;
  magicShredTimer: number;
  magicShredPct: number;
  untargetableTimer: number;
  ccImmuneTimer: number;
  quicksilverAsTicks: number;
  archangelTimer: number;
  regenTimers: Record<number, number>;
  sunfireTimer: number;
  startShieldDurationRemaining: number;
  postShieldApTotal: number;
  evenshroudBonusTimer: number;
  evenshroudArmorBonus: number;
  evenshroudMrBonus: number;
  triggeredThresholds: Set<number>;
  guinsooStacks: number;
  titanStacks: number;
  krakenStacks: number;
  nashorAsTimer: number;
  nashorAsBonus: number;
  critAmpStacks: { expiresAtSec: number; dmgPct: number }[];
  attackerCount: number;
  permanentBuffs?: UnitPermanentBuffs;
  /** Effective equipment tokens including Thief's Gloves temporary picks for this battle. */
  effectiveEquipmentIds: string[];

  damageDealt: number;
  damageTaken: number;
  kills: number;
  lastDamagerUid: string | null;
  lastAttackTick: number;
  lastCastTick: number;
  /** Trail endpoints are frozen at cast time, independent of later movement. */
  lastBlink?: { fromX: number; fromY: number; toX: number; toY: number; facing: 1 | -1 };
  lastHitTick: number;
  lastCritTick: number;
  deathTick: number;
  inheritedCount: number;
}

export interface TeamSpecialGaugeState {
  /** Light of Warrior Limit Break bar (active when team has >= 1 WoL). */
  wolActive: boolean;
  wolTier: number;
  wolGauge: number;
  wolMax: number;
  wolUsed: boolean;
  /** Rhodes Island Originium Burst progress (active when team has >= 8 Rhodes). */
  rhodesBurstActive: boolean;
  rhodesCastProgress: number;
  rhodesBurstThreshold: number;
  rhodesBurstCount: number;
  /** Agent off-map support status (active when team has >= 2 Agent). */
  agentTier: number;
  agentIntervalSec: number;
  agentMarkedUid: string | null;
  /** Mihoyo (4/6): designated 「版本答案」 runtime UID and current 「孝」 stacks. */
  mihoyoTier: number;
  mihoyoAnswerUid: string | null;
  mihoyoAnswerName: string | null;
  mihoyoXiaoStacks: number;
  /** Tarkov (2+): loot crates collected during battle. */
  tarkovTier: number;
  tarkovLootCount: number;
  /** Free Market (2/4/6): active trading tier & live stat summary tags. */
  freeMarketTier: number;
  freeMarketBadges: readonly string[];
}

export interface IronDisciplineAuraCell {
  side: TeamSide;
  /** Arena 0..11 col index */
  col: number;
  /** Arena 0..4 row index */
  row: number;
}

export interface CombatRenderSnapshot {
  tick: number;
  timeSec: number;
  frenzy: boolean;
  finished: boolean;
  winner: TeamSide | "draw" | null;
  units: readonly CombatUnitRuntime[];
  projectiles: readonly RenderProjectile[];
  floatingTexts: readonly RenderFloatingText[];
  vfxEvents: readonly CombatVfxEvent[];
  ironAuraCells: readonly IronDisciplineAuraCell[];
  allyTraitCounts: Record<TraitId, number>;
  enemyTraitCounts: Record<TraitId, number>;
  allyGauge: TeamSpecialGaugeState;
  enemyGauge: TeamSpecialGaugeState;
  highlights: readonly string[];
}

export interface CombatSimulationInput {
  allyBoard: readonly BoardUnitInstance[];
  enemyBoard: readonly BoardUnitInstance[];
  allyItemIds?: readonly string[];
  enemyItemIds?: readonly string[];
  allyExtraBuffs?: readonly StatModifier[];
  enemyExtraBuffs?: readonly StatModifier[];
  allyGold?: number;
  enemyGold?: number;
  /** {} means a real account with no effective positions; undefined is a legacy snapshot. */
  enemyFreeMarketMod?: StatModifier;
  /** Team-wide stat modifier computed from active Free Market stock positions (only applied when free_market >= 2). */
  allyFreeMarketMod?: StatModifier | null;
  allyFreeMarketBadges?: readonly string[];
  /** Board UID (without "ally:" prefix) chosen by player as Mihoyo (4) 「版本答案」. */
  allyMihoyoVersionAnswerUid?: string | null;
  enemyMihoyoVersionAnswerUid?: string | null;
  seed: number;
}

export interface CombatSimulation {
  step: () => boolean;
  runToEnd: () => BattleResult;
  isFinished: () => boolean;
  getResult: () => BattleResult | null;
  getRenderSnapshot: () => CombatRenderSnapshot;
}

export function createEmptyTraitCounts(): Record<TraitId, number> {
  return {
    gongan: 0,
    uesugi: 0,
    agent: 0,
    rhodes: 0,
    wol: 0,
    tarkov: 0,
    free_market: 0,
    mihoyo: 0,
    guardian: 0,
    brawler: 0,
    vanguard: 0,
    sniper: 0,
    gunner: 0,
    arcanist: 0,
    shadow: 0,
    medic: 0,
    chief: 0,
    nightowl: 0,
    gacha: 0,
    mecha: 0,
  };
}

/**
 * Counts unique unit types per trait on a team board, supporting multi-trait units,
 * faction emblems, and passive roguelike Trait Soul relics (+1 trait point without equipment slot).
 */
export function computeBoardTraitCounts(
  board: readonly BoardUnitInstance[],
  activeItemIds?: readonly string[],
): Record<TraitId, number> {
  const uniqueByTrait = Object.fromEntries(
    ALL_TRAIT_IDS.map((t) => [t, new Set<string>()]),
  ) as Record<TraitId, Set<string>>;

  for (const inst of board) {
    const def = getUnitDef(inst.unitId);
    const unitTraits: readonly TraitId[] =
      inst.customFactions && inst.customFactions.length > 0
        ? inst.customFactions
        : inst.customFaction
          ? [inst.customFaction]
          : (def?.factions ?? (def?.faction ? [def.faction] : []));
    for (const f of unitTraits) {
      if (uniqueByTrait[f]) {
        uniqueByTrait[f].add(inst.unitId);
      }
    }
    for (const eqToken of inst.equipmentIds) {
      const eq = getEquipmentDef(eqToken);
      if (eq?.grantsFaction && uniqueByTrait[eq.grantsFaction]) {
        uniqueByTrait[eq.grantsFaction].add(`${inst.uid}:emblem:${eq.grantsFaction}`);
      }
    }
  }

  if (activeItemIds) {
    activeItemIds.forEach((itemId, idx) => {
      const def = getRogueItemDef(itemId);
      if (def?.grantsTraitPoint && uniqueByTrait[def.grantsTraitPoint]) {
        uniqueByTrait[def.grantsTraitPoint].add(`soul:${itemId}:${idx}`);
      }
    });
  }

  const out = createEmptyTraitCounts();
  for (const f of ALL_TRAIT_IDS) {
    out[f] = uniqueByTrait[f].size;
  }
  return out;
}

function applyModifierToUnit(
  unit: CombatUnitRuntime,
  mod: StatModifier,
  includeMaxHp = true,
  includeInheritedCoreStats = true,
): void {
  if (includeMaxHp) {
    if (mod.maxHp) {
      unit.maxHp += mod.maxHp;
      unit.hp += mod.maxHp;
    }
    if (mod.maxHpPct) {
      const delta = unit.maxHp * mod.maxHpPct;
      unit.maxHp += delta;
      unit.hp += delta;
    }
  }
  if (includeInheritedCoreStats) {
    if (mod.ad) unit.ad += mod.ad;
    if (mod.adPct) unit.ad *= 1 + mod.adPct;
    if (mod.ap) unit.ap += mod.ap;
    if (mod.apPct) unit.ap *= 1 + mod.apPct;
  }
  if (mod.attackSpeedPct) unit.bonusAttackSpeedPct += mod.attackSpeedPct;
  if (mod.critChance) unit.critChance += mod.critChance;
  if (mod.critDamage) unit.critDamage += mod.critDamage;
  if (includeInheritedCoreStats) {
    if (mod.armor) unit.armor += mod.armor;
    if (mod.armorPct) unit.armor *= 1 + mod.armorPct;
    if (mod.mr) unit.mr += mod.mr;
    if (mod.mrPct) unit.mr *= 1 + mod.mrPct;
  }
  if (mod.armorPenFlat) unit.armorPenFlat += mod.armorPenFlat;
  if (mod.armorPenPct) unit.armorPenPct = clamp01(unit.armorPenPct + mod.armorPenPct);
  if (mod.magicPenFlat) unit.magicPenFlat += mod.magicPenFlat;
  if (mod.magicPenPct) unit.magicPenPct = clamp01(unit.magicPenPct + mod.magicPenPct);
  if (mod.tenacity) unit.tenacity = clamp01(unit.tenacity + mod.tenacity);
  if (mod.healShieldPower) unit.healShieldPower += mod.healShieldPower;
  if (mod.lifesteal) unit.lifesteal = Math.max(0, unit.lifesteal + mod.lifesteal);
  if (mod.omnivamp) unit.omnivamp = Math.max(0, unit.omnivamp + mod.omnivamp);
  if (mod.range) unit.range += mod.range;
  if (mod.moveSpeedPct) unit.moveSpeed *= 1 + mod.moveSpeedPct;
  if (mod.damageDealtPct) unit.damageDealtPct += mod.damageDealtPct;
  if (mod.damageTakenPct) unit.damageTakenPct += mod.damageTakenPct;
  if (mod.startMana) unit.mana = Math.min(unit.maxMana, unit.mana + mod.startMana);
}

function rollThiefsGlovesCompletedIds(rng: DeterministicRng): string[] {
  const pool = THIEFS_GLOVES_ELIGIBLE_IDS;
  if (pool.length < 2) return [...pool];
  const i1 = rng.int(0, pool.length - 1);
  let i2 = rng.int(0, pool.length - 1);
  if (pool.length > 1 && i2 === i1) {
    i2 = (i1 + 1 + rng.int(0, pool.length - 2)) % pool.length;
  }
  return [pool[i1], pool[i2]];
}

function unitHasEquipmentEffect(
  unit: CombatUnitRuntime,
  kind: EquipmentEffectSpec["kind"],
): boolean {
  return unit.effectiveEquipmentIds.some((tok) =>
    getEquipmentEffects(getEquipmentDef(tok)).some((ef) => ef.kind === kind),
  );
}

function getEffectiveAd(unit: CombatUnitRuntime): number {
  const modeMult = unit.attackModeTimer > 0 ? 1 + unit.attackModeBuffRatio : 1;
  const xiaoMult =
    unit.isMihoyoVersionAnswer && unit.mihoyoXiaoStacks > 0
      ? 1 + unit.mihoyoXiaoStacks * MIHOYO_XIAO_AD_PER_STACK
      : 1;
  let extraAd = unit.ad * (unit.krakenStacks * 0.035 + unit.titanStacks * 0.02);
  let steraksTriggeredCount = 0;
  for (const tok of unit.effectiveEquipmentIds) {
    for (const ef of getEquipmentEffects(getEquipmentDef(tok))) {
      if (ef.kind === "hand_of_justice" && unit.hp >= unit.maxHp * 0.5) {
        extraAd += 15;
      } else if (ef.kind === "threshold_shield" && ef.adPct) {
        // Trigger index stored sequentially; checked via triggeredThresholds set with negative keys for thresholds
        if (
          unit.triggeredThresholds.has(
            Math.round(ef.hpThresholdPct * 1000) + Math.round(ef.adPct * 100),
          )
        ) {
          steraksTriggeredCount += ef.adPct;
        }
      }
    }
  }
  return (unit.ad * (1 + steraksTriggeredCount) + extraAd) * modeMult * xiaoMult;
}

function getEffectiveAp(unit: CombatUnitRuntime): number {
  const modeMult = unit.attackModeTimer > 0 ? 1 + unit.attackModeBuffRatio : 1;
  const rhodesMult = 1 + unit.rhodesApStacks * RHODES_AP_STACK_PCT;
  let extraAp = unit.titanStacks * 2;
  for (const tok of unit.effectiveEquipmentIds) {
    for (const ef of getEquipmentEffects(getEquipmentDef(tok))) {
      if (ef.kind === "hand_of_justice" && unit.hp >= unit.maxHp * 0.5) {
        extraAp += 15;
      }
    }
  }
  return (unit.ap + extraAp) * modeMult * rhodesMult;
}

function getNightowlPerStack(tier: number, isFrenzy: boolean): number {
  const base = tier >= 3 ? 0.2 : tier >= 2 ? 0.12 : tier >= 1 ? 0.06 : 0;
  return isFrenzy ? base * 2 : base;
}

export function getSniperTraitRangeBonus(sniperTier: number): number {
  return sniperTier >= 6 ? 2.0 : sniperTier >= 4 ? 1.2 : sniperTier >= 2 ? 0.6 : 0;
}

function buildRuntimeUnit(
  inst: BoardUnitInstance,
  side: TeamSide,
  teamMods: readonly StatModifier[],
  rng: DeterministicRng,
  mihoyoVirtualConstellation = 0,
): CombatUnitRuntime {
  const def = getUnitDef(inst.unitId);
  const starMult = inst.customStats ? 1.0 : starStatMultiplier(inst.star);
  const baseStats: BaseUnitStats = inst.customStats ??
    def?.stats ?? {
      maxHp: 600,
      ad: 50,
      ap: 30,
      attackSpeed: 0.75,
      critChance: 0.15,
      critDamage: BASE_CRIT_DAMAGE,
      armor: 25,
      mr: 25,
      armorPenFlat: 0,
      armorPenPct: 0,
      magicPenFlat: 0,
      magicPenPct: 0,
      tenacity: 0,
      healShieldPower: 0,
      lifesteal: 0,
      omnivamp: 0,
      range: 1.35,
      moveSpeed: 1.9,
      maxMana: 100,
      startMana: 50,
      manaPerAttack: 10,
      manaOnHit: 0,
    };

  const col = Math.max(1, Math.min(5, Math.round(inst.col)));
  const row = Math.max(1, Math.min(5, Math.round(inst.row)));
  const x = side === "ally" ? col - 0.5 : BOARD_WIDTH + 0.5 - col;
  const y = row - 0.5;

  const factions = new Set<FactionId>();
  const baseFactions: readonly FactionId[] =
    inst.customFactions && inst.customFactions.length > 0
      ? inst.customFactions
      : inst.customFaction
        ? [inst.customFaction]
        : (def?.factions ?? (def?.faction ? [def.faction] : []));
  for (const f of baseFactions) {
    factions.add(f);
  }
  const primaryFaction = baseFactions[0] ?? null;

  const baseConstellation = Math.max(0, Math.min(6, Math.floor(inst.constellation ?? 0)));
  const isMihoyoUnit = factions.has("mihoyo");
  const constellation = isMihoyoUnit
    ? Math.max(0, Math.min(6, baseConstellation + mihoyoVirtualConstellation))
    : baseConstellation;
  const growthStacks = Math.max(0, Math.floor(inst.growthStacks ?? 0));

  const effectiveEquipmentIds: string[] = [];
  for (const eqToken of inst.equipmentIds) {
    effectiveEquipmentIds.push(eqToken);
    if (parseEquipmentToken(eqToken).baseId === "thiefs_gloves") {
      effectiveEquipmentIds.push(...rollThiefsGlovesCompletedIds(rng));
    }
  }

  let maxHp = Math.round(baseStats.maxHp * starMult);
  let ad = baseStats.ad * starMult;
  if (def?.growthKind === "hp_per_round" && growthStacks > 0) {
    maxHp += growthStacks * 25;
  } else if (def?.growthKind === "ad_per_kill" && growthStacks > 0) {
    ad += growthStacks * 4;
  } else if (def?.growthKind === "ad_per_round" && growthStacks > 0) {
    ad += growthStacks * 3;
  }

  const baseDisplayName = inst.customName ?? def?.name ?? inst.unitId;
  const unit: CombatUnitRuntime = {
    uid: `${side}:${inst.uid}`,
    sourceBoardUid: inst.uid,
    unitId: inst.unitId,
    name: formatUnitDisplayName(baseDisplayName, constellation),
    side,
    cost: inst.customCost ?? def?.cost ?? 1,
    star: inst.star,
    constellation,
    role: inst.customRole ?? def?.role ?? "warrior",
    primaryFaction,
    factions,
    skill: resolveSkillSpecForStar(def?.skill ?? DEFAULT_FALLBACK_SKILL, inst.star),
    spriteKey: inst.spriteKey ?? def?.spriteKey,
    avatarUrl: def?.avatarUrl,
    isSummon: false,
    initCol: col,
    initRow: row,
    tieRank: rng.next(),
    x,
    y,
    facing: side === "ally" ? 1 : -1,
    alive: true,

    hp: maxHp,
    maxHp,
    shield: 0,
    shieldTimer: 0,
    mana: baseStats.startMana,
    maxMana: baseStats.maxMana,
    manaPerAttack: baseStats.manaPerAttack,
    manaOnHit: baseStats.manaOnHit,

    ad,
    ap: baseStats.ap * starMult,
    baseAttackSpeed: baseStats.attackSpeed,
    bonusAttackSpeedPct: 0,
    critChance: baseStats.critChance,
    critDamage: baseStats.critDamage,
    armor: baseStats.armor,
    mr: baseStats.mr,
    armorPenFlat: baseStats.armorPenFlat,
    armorPenPct: baseStats.armorPenPct,
    magicPenFlat: baseStats.magicPenFlat,
    magicPenPct: baseStats.magicPenPct,
    tenacity: baseStats.tenacity,
    healShieldPower: baseStats.healShieldPower,
    lifesteal: baseStats.lifesteal,
    omnivamp: baseStats.omnivamp,
    range: baseStats.range,
    moveSpeed: baseStats.moveSpeed,
    damageDealtPct: 0,
    damageTakenPct: 0,

    equipmentIds: [...inst.equipmentIds],
    attackCooldown: 0,
    targetUid: null,
    attackModeTimer: 0,
    attackModeBuffRatio: ATTACK_MODE_STAT_MULT,
    banishTimer: 0,
    rootTimer: 0,
    pulseScannedBy: null,
    rhodesApStacks: 0,
    isMihoyoVersionAnswer: false,
    mihoyoXiaoStacks: 0,
    tarkovInsuranceUsed: false,
    basicAttackCount: 0,
    nightowlStacks: 0,
    burnTimer: 0,
    burnDps: 0,
    burnPctMaxHpPerSec: 0,
    burnSourceUid: null,
    woundTimer: 0,
    woundPct: 0,
    armorShredTimer: 0,
    armorShredPct: 0,
    magicShredTimer: 0,
    magicShredPct: 0,
    untargetableTimer: 0,
    ccImmuneTimer: 0,
    quicksilverAsTicks: 0,
    archangelTimer: 0,
    regenTimers: {},
    sunfireTimer: 0,
    startShieldDurationRemaining: 0,
    postShieldApTotal: 0,
    evenshroudBonusTimer: 0,
    evenshroudArmorBonus: 0,
    evenshroudMrBonus: 0,
    triggeredThresholds: new Set<number>(),
    guinsooStacks: 0,
    titanStacks: 0,
    krakenStacks: 0,
    nashorAsTimer: 0,
    nashorAsBonus: 0,
    critAmpStacks: [],
    attackerCount: 0,
    permanentBuffs: inst.buffs ? { ...inst.buffs } : undefined,
    effectiveEquipmentIds,

    damageDealt: 0,
    damageTaken: 0,
    kills: 0,
    lastDamagerUid: null,
    lastAttackTick: -99,
    lastCastTick: -99,
    lastHitTick: -99,
    lastCritTick: -99,
    deathTick: -1,
    inheritedCount: 0,
  };

  // Apply unit's own Mihoyo constellation bonuses (+1..+5 combat stats; +6 is victory gold)
  if (constellation > 0) {
    applyModifierToUnit(unit, getConstellationStatModifier(constellation), true);
  }

  for (const eqToken of effectiveEquipmentIds) {
    const eq = getEquipmentDef(eqToken);
    if (!eq) continue;
    if (eq.grantsFaction) unit.factions.add(eq.grantsFaction);
    applyModifierToUnit(unit, eq.stats, true);
    for (const ef of getEquipmentEffects(eq)) {
      if (ef.kind === "adaptive_helm") {
        if (col >= 4) {
          applyModifierToUnit(unit, { armor: 35, mr: 35 }, true);
          unit.manaOnHit += 2;
        } else {
          applyModifierToUnit(unit, { ap: 25, attackSpeedPct: 0.15 }, true);
        }
      } else if (ef.kind === "aura_shred" && (ef.armor || ef.mr)) {
        applyModifierToUnit(unit, { armor: ef.armor, mr: ef.mr }, true);
      }
    }
    const { constellation: eqConst } = parseEquipmentToken(eqToken);
    if (eq.kind === "signature" && eqConst > 0) {
      applyModifierToUnit(unit, getConstellationStatModifier(eqConst), true);
    }
  }

  // Apply permanent unit consumable buffs (inherited across merges)
  if (inst.buffs) {
    const b = inst.buffs;
    applyModifierToUnit(
      unit,
      {
        adPct: b.adPct,
        apPct: b.apPct,
        maxHpPct: b.maxHpPct,
        critChance: b.critChance,
        critDamage: b.critDamage,
        armorPenPct: b.armorPenPct,
        magicPenPct: b.magicPenPct,
      },
      true,
    );
  }

  const preTeamMaxHp = unit.maxHp;
  const preTeamAd = unit.ad;
  const preTeamAp = unit.ap;

  for (const mod of teamMods) {
    applyModifierToUnit(unit, mod, true);
  }

  // Safety floors when shorting Free Market stocks reduces team stats
  const minSafeHp = Math.max(1, Math.round(preTeamMaxHp * 0.35));
  unit.maxHp = Math.max(minSafeHp, Math.round(unit.maxHp));
  unit.hp = unit.maxHp;
  unit.ad = Math.max(preTeamAd * 0.3, unit.ad);
  unit.ap = Math.max(preTeamAp * 0.3, unit.ap);
  unit.armor = Math.max(-45, unit.armor);
  unit.mr = Math.max(-45, unit.mr);
  unit.damageDealtPct = Math.max(-0.5, unit.damageDealtPct);
  return unit;
}

/**
 * Trigger priority order:
 * 1. Column closest to opponent first (Col 5 -> Col 1)
 * 2. Row top to bottom (Row 1 -> Row 5)
 * 3. Higher effective attack speed / move speed
 * 4. Deterministic RNG tieRank
 */
export function compareUnitPriority(a: CombatUnitRuntime, b: CombatUnitRuntime): number {
  if (a.initCol !== b.initCol) return b.initCol - a.initCol;
  if (a.initRow !== b.initRow) return a.initRow - b.initRow;
  const asA = computeAttackSpeed(a.baseAttackSpeed, a.bonusAttackSpeedPct);
  const asB = computeAttackSpeed(b.baseAttackSpeed, b.bonusAttackSpeedPct);
  if (Math.abs(asA - asB) > 1e-6) return asB - asA;
  if (Math.abs(a.moveSpeed - b.moveSpeed) > 1e-6) return b.moveSpeed - a.moveSpeed;
  return a.tieRank - b.tieRank;
}

/** A manual pick wins; otherwise use effective pre-battle AD, then board initiative. */
export function selectVersionAnswer<T extends { ad: number }>(
  candidates: T[],
  preferredUid: string | null | undefined,
  uid: (unit: T) => string,
  priority: (a: T, b: T) => number,
): T | undefined {
  const preferred = preferredUid ? candidates.find((u) => uid(u) === preferredUid) : undefined;
  return (
    preferred ??
    candidates.sort((a, b) => (Math.abs(b.ad - a.ad) > 1e-6 ? b.ad - a.ad : priority(a, b)))[0]
  );
}

// Directly behind, then the two rear diagonals, finally the flanks.
const BLINK_OFFSETS = [
  [1, 0],
  [0.75, -0.75],
  [0.75, 0.75],
  [0, -1],
  [0, 1],
] as const;

function findBlinkLanding(caster: CombatUnitRuntime, active: readonly CombatUnitRuntime[]) {
  if (caster.rootTimer > 0) return null;
  // Col 1 is the rear for either side. No additional RNG for selection or placement.
  const enemies = active.filter((other) => other.side !== caster.side);
  enemies.sort((a, b) => {
    if (a.initCol !== b.initCol) return a.initCol - b.initCol;
    const diff =
      Math.hypot(a.x - caster.x, a.y - caster.y) - Math.hypot(b.x - caster.x, b.y - caster.y);
    return Math.abs(diff) > 1e-6 ? diff : compareUnitPriority(a, b);
  });
  const target = enemies[0];
  if (!target) return null;

  for (const [back, lateral] of BLINK_OFFSETS) {
    const x = target.x - target.facing * back;
    const y = target.y + lateral;
    if (
      x < UNIT_RADIUS ||
      x > BOARD_WIDTH - UNIT_RADIUS ||
      y < UNIT_RADIUS ||
      y > BOARD_HEIGHT - UNIT_RADIUS
    )
      continue;
    if (active.some((u) => u !== caster && Math.hypot(x - u.x, y - u.y) < MIN_SEPARATION)) continue;
    return { target, x, y };
  }
  return null;
}

export function createCombatSimulation(input: CombatSimulationInput): CombatSimulation {
  const rng = new DeterministicRng(input.seed);

  const collectTeamMods = (
    itemIds?: readonly string[],
    extra?: readonly StatModifier[],
    gold?: number,
  ): StatModifier[] => {
    const mods: StatModifier[] = [];
    for (const id of itemIds ?? []) {
      const def = getRogueItemDef(id);
      if (def?.trigger === "passive" && def.teamStats) {
        mods.push(def.teamStats);
      }
      if (def?.combatEffect?.kind === "piggy_bank") {
        const stacks = Math.floor(Math.max(0, gold ?? 0) / 10);
        const dmg = Math.min(def.combatEffect.maxDmgPct, stacks * def.combatEffect.dmgPer10Gold);
        if (dmg > 0) mods.push({ damageDealtPct: dmg });
      }
    }
    if (extra) mods.push(...extra);
    return mods;
  };

  const countMihoyoVirtualConstellation = (itemIds?: readonly string[]): number => {
    let total = 0;
    for (const id of itemIds ?? []) {
      total += getRogueItemDef(id)?.runEffect?.mihoyoVirtualConstellation ?? 0;
    }
    return total;
  };

  const allyMods = collectTeamMods(input.allyItemIds, input.allyExtraBuffs, input.allyGold);
  const enemyMods = collectTeamMods(input.enemyItemIds, input.enemyExtraBuffs, input.enemyGold);
  const allyMihoyoVirtual = countMihoyoVirtualConstellation(input.allyItemIds);
  const enemyMihoyoVirtual = countMihoyoVirtualConstellation(input.enemyItemIds);

  const allyTraitCounts = computeBoardTraitCounts(input.allyBoard, input.allyItemIds);
  const enemyTraitCounts = computeBoardTraitCounts(input.enemyBoard, input.enemyItemIds);

  const tierOf = (counts: Record<TraitId, number>, trait: TraitId): number =>
    getActiveTraitTier(trait, counts[trait]);

  const allyTiers = Object.fromEntries(
    ALL_TRAIT_IDS.map((t) => [t, tierOf(allyTraitCounts, t)]),
  ) as Record<TraitId, number>;
  const enemyTiers = Object.fromEntries(
    ALL_TRAIT_IDS.map((t) => [t, tierOf(enemyTraitCounts, t)]),
  ) as Record<TraitId, number>;

  const getTeamTier = (side: TeamSide, trait: TraitId): number =>
    side === "ally" ? allyTiers[trait] : enemyTiers[trait];

  // Team-wide buffs from Rhodes Island & Chief (群主威压)
  const buildRhodesTeamMod = (tier: number): StatModifier | null => {
    if (tier < 2) return null;
    const mod: StatModifier = { startMana: 15 };
    if (tier >= 4) mod.attackSpeedPct = 0.1;
    if (tier >= 6) mod.apPct = 0.2;
    if (tier >= 10) mod.damageDealtPct = 0.3;
    return mod;
  };
  const allyRhodesMod = buildRhodesTeamMod(allyTiers.rhodes);
  const enemyRhodesMod = buildRhodesTeamMod(enemyTiers.rhodes);
  if (allyRhodesMod) allyMods.push(allyRhodesMod);
  if (enemyRhodesMod) enemyMods.push(enemyRhodesMod);

  // Chief (群主威压): allies gain tenacity, enemies lose damage dealt
  const chiefTenacity = (t: number) => (t >= 3 ? 0.45 : t >= 2 ? 0.3 : t >= 1 ? 0.15 : 0);
  const chiefEnemyDebuff = (t: number) => (t >= 3 ? -0.28 : t >= 2 ? -0.18 : t >= 1 ? -0.1 : 0);
  if (allyTiers.chief >= 1) {
    allyMods.push({ tenacity: chiefTenacity(allyTiers.chief) });
    enemyMods.push({ damageDealtPct: chiefEnemyDebuff(allyTiers.chief) });
  }
  if (enemyTiers.chief >= 1) {
    enemyMods.push({ tenacity: chiefTenacity(enemyTiers.chief) });
    allyMods.push({ damageDealtPct: chiefEnemyDebuff(enemyTiers.chief) });
  }

  // Free Market (2/4/6): team-wide stock attribute buffs/debuffs (halted/inactive when tier < 2)
  const allyFreeMarketActive = allyTiers.free_market >= 2;
  if (allyFreeMarketActive && input.allyFreeMarketMod) {
    allyMods.push(input.allyFreeMarketMod);
  }
  if (enemyTiers.free_market >= 2) {
    const modifier =
      input.enemyFreeMarketMod ?? buildFreeMarketMirrorFallbackModifier(enemyTiers.free_market);
    if (modifier) enemyMods.push(modifier);
  }

  const units: CombatUnitRuntime[] = [
    ...input.allyBoard.map((u) => buildRuntimeUnit(u, "ally", allyMods, rng, allyMihoyoVirtual)),
    ...input.enemyBoard.map((u) =>
      buildRuntimeUnit(u, "enemy", enemyMods, rng, enemyMihoyoVirtual),
    ),
  ];

  // Dynamic rogue passive combat effects: rookie_training_camp (<3 cost +200 maxHp per copy)
  for (const [side, itemIds] of [
    ["ally", input.allyItemIds ?? []],
    ["enemy", input.enemyItemIds ?? []],
  ] as const) {
    for (const itemId of itemIds) {
      const ce = getRogueItemDef(itemId)?.combatEffect;
      if (ce?.kind === "rookie_camp") {
        for (const u of units) {
          if (u.side === side && u.cost < ce.maxCostExclusive) {
            applyModifierToUnit(u, { maxHp: ce.maxHpBonus }, true);
          }
        }
      }
    }
  }

  // Iron Discipline (铁血防线) 3x3 aura at combat start: grants +20 armor & mr per stack to self and surrounding 8 cells
  const ironAuraCells: IronDisciplineAuraCell[] = [];
  const ironSeenCell = new Set<string>();
  for (const bearer of units) {
    const stacks = bearer.permanentBuffs?.ironDiscipline ?? 0;
    if (stacks <= 0) continue;
    for (const dc of [-1, 0, 1]) {
      for (const dr of [-1, 0, 1]) {
        const nc = bearer.initCol + dc;
        const nr = bearer.initRow + dr;
        if (nc < 1 || nc > 5 || nr < 1 || nr > 5) continue;
        const arenaCol = bearer.side === "ally" ? nc - 1 : BOARD_WIDTH - nc;
        const arenaRow = nr - 1;
        const key = `${bearer.side}:${arenaCol}:${arenaRow}`;
        if (!ironSeenCell.has(key)) {
          ironSeenCell.add(key);
          ironAuraCells.push({ side: bearer.side, col: arenaCol, row: arenaRow });
        }
      }
    }
    for (const ally of units) {
      if (ally.side !== bearer.side) continue;
      if (
        Math.abs(ally.initCol - bearer.initCol) <= 1 &&
        Math.abs(ally.initRow - bearer.initRow) <= 1
      ) {
        applyModifierToUnit(ally, { armor: 20 * stacks, mr: 20 * stacks }, true);
      }
    }
  }

  // Apply trait-specific unit buffs (Mihoyo, Tarkov, 8 regular classes, Mecha)
  for (const u of units) {
    const side = u.side;

    // Mihoyo (2/4)
    const mihoyoTier = getTeamTier(side, "mihoyo");
    if (mihoyoTier >= 2 && u.factions.has("mihoyo")) {
      applyModifierToUnit(u, { armorPct: 0.1, mrPct: 0.1 }, true);
    }
    if (mihoyoTier >= 4 && u.factions.has("mihoyo")) {
      applyModifierToUnit(u, { adPct: 0.1 }, true);
    }

    // Tarkov (4/8)
    const tarkovTier = getTeamTier(side, "tarkov");
    if (tarkovTier >= 4 && u.factions.has("tarkov")) {
      applyModifierToUnit(u, { armorPenPct: 0.15 }, true);
    }
    if (tarkovTier >= 8 && u.factions.has("tarkov")) {
      applyModifierToUnit(u, { damageDealtPct: 0.25 }, true);
    }

    // 8 Regular Classes
    const guardianTier = getTeamTier(side, "guardian");
    if (guardianTier >= 2 && u.factions.has("guardian")) {
      const resist = guardianTier >= 6 ? 80 : guardianTier >= 4 ? 45 : 20;
      const hpPct = guardianTier >= 6 ? 0.38 : guardianTier >= 4 ? 0.24 : 0.12;
      applyModifierToUnit(u, { armor: resist, mr: resist, maxHpPct: hpPct }, true);
    }

    const brawlerTier = getTeamTier(side, "brawler");
    if (brawlerTier >= 2 && u.factions.has("brawler")) {
      const adPct = brawlerTier >= 6 ? 0.42 : brawlerTier >= 4 ? 0.25 : 0.12;
      const lifesteal = brawlerTier >= 6 ? 0.28 : brawlerTier >= 4 ? 0.18 : 0.1;
      applyModifierToUnit(u, { adPct, lifesteal }, true);
    }

    const vanguardTier = getTeamTier(side, "vanguard");
    if (vanguardTier >= 2 && u.factions.has("vanguard")) {
      const ms = vanguardTier >= 6 ? 0.45 : vanguardTier >= 4 ? 0.28 : 0.15;
      const dmg = vanguardTier >= 6 ? 0.4 : vanguardTier >= 4 ? 0.24 : 0.12;
      const mana = vanguardTier >= 6 ? 45 : vanguardTier >= 4 ? 30 : 15;
      applyModifierToUnit(u, { moveSpeedPct: ms, damageDealtPct: dmg, startMana: mana }, true);
    }

    const sniperTier = getTeamTier(side, "sniper");
    if (sniperTier >= 2 && u.factions.has("sniper")) {
      const range = getSniperTraitRangeBonus(sniperTier);
      applyModifierToUnit(u, { range }, true);
    }

    const gunnerTier = getTeamTier(side, "gunner");
    if (gunnerTier >= 2 && u.factions.has("gunner")) {
      const as = gunnerTier >= 6 ? 0.55 : gunnerTier >= 4 ? 0.3 : 0.15;
      applyModifierToUnit(u, { attackSpeedPct: as }, true);
    }

    const arcanistTier = getTeamTier(side, "arcanist");
    if (arcanistTier >= 2 && u.factions.has("arcanist")) {
      const apPct = arcanistTier >= 6 ? 0.8 : arcanistTier >= 4 ? 0.45 : 0.2;
      const mpen = arcanistTier >= 6 ? 0.45 : arcanistTier >= 4 ? 0.28 : 0.15;
      applyModifierToUnit(u, { apPct, magicPenPct: mpen }, true);
    }

    const shadowTier = getTeamTier(side, "shadow");
    if (shadowTier >= 2 && u.factions.has("shadow")) {
      const cc = shadowTier >= 6 ? 0.5 : shadowTier >= 4 ? 0.3 : 0.15;
      const cd = shadowTier >= 6 ? 0.95 : shadowTier >= 4 ? 0.55 : 0.25;
      applyModifierToUnit(u, { critChance: cc, critDamage: cd }, true);
    }

    const medicTier = getTeamTier(side, "medic");
    if (medicTier >= 2 && u.factions.has("medic")) {
      const hsp = medicTier >= 6 ? 0.8 : medicTier >= 4 ? 0.45 : 0.2;
      applyModifierToUnit(u, { healShieldPower: hsp }, true);
    }

    // Mecha (1/2/3) stat bonus on Mecha units
    const mechaTier = getTeamTier(side, "mecha");
    if (mechaTier >= 1 && u.factions.has("mecha")) {
      const resist = mechaTier >= 3 ? 70 : mechaTier >= 2 ? 40 : 20;
      const as = mechaTier >= 3 ? 0.5 : mechaTier >= 2 ? 0.3 : 0.15;
      applyModifierToUnit(u, { armor: resist, mr: resist, attackSpeedPct: as }, true);
    }

    u.maxHp = Math.max(1, Math.round(u.maxHp));
    u.hp = u.maxHp;
    if (u.critChance > 1) {
      u.critDamage += u.critChance - 1;
      u.critChance = 1;
    } else {
      u.critChance = clamp01(u.critChance);
    }
  }

  // Mecha (1/2/3): summon autonomous Mech Turret on frontline for each team with mecha >= 1
  for (const side of ["ally", "enemy"] as const) {
    const mechaTier = getTeamTier(side, "mecha");
    if (mechaTier < 1) continue;
    const mkLabel = mechaTier >= 3 ? "Mk.III" : mechaTier >= 2 ? "Mk.II" : "Mk.I";
    const turretStar: UnitStar = mechaTier >= 3 ? 3 : mechaTier >= 2 ? 2 : 1;
    const hp = mechaTier >= 3 ? 1900 : mechaTier >= 2 ? 1250 : 780;
    const ad = mechaTier >= 3 ? 145 : mechaTier >= 2 ? 98 : 66;
    const resist = mechaTier >= 3 ? 65 : mechaTier >= 2 ? 45 : 30;
    const x = side === "ally" ? 4.5 : BOARD_WIDTH - 4.5;
    const turret: CombatUnitRuntime = {
      uid: `${side}:mecha_turret`,
      sourceBoardUid: "mecha_turret",
      unitId: "mecha_turret",
      name: `机甲炮台 ${mkLabel}`,
      side,
      cost: 5,
      star: turretStar,
      constellation: 0,
      role: "marksman",
      primaryFaction: "mecha",
      factions: new Set<FactionId>(["mecha"]),
      skill: resolveSkillSpecForStar(MECHA_TURRET_SKILL, turretStar),
      spriteKey: "mecha_turret",
      isSummon: true,
      initCol: 5,
      initRow: 3,
      tieRank: rng.next(),
      x,
      y: 2.5,
      facing: side === "ally" ? 1 : -1,
      alive: true,
      hp,
      maxHp: hp,
      shield: 0,
      shieldTimer: 0,
      mana: 40,
      maxMana: 100,
      manaPerAttack: 12,
      manaOnHit: 5,
      ad,
      ap: 40,
      baseAttackSpeed: mechaTier >= 3 ? 1.15 : mechaTier >= 2 ? 0.98 : 0.85,
      bonusAttackSpeedPct: 0,
      critChance: 0.2,
      critDamage: BASE_CRIT_DAMAGE,
      armor: resist,
      mr: resist,
      armorPenFlat: 0,
      armorPenPct: 0.15,
      magicPenFlat: 0,
      magicPenPct: 0,
      tenacity: 0.25,
      healShieldPower: 0,
      lifesteal: 0,
      omnivamp: 0,
      range: 4.2,
      moveSpeed: 1.4,
      damageDealtPct: 0,
      damageTakenPct: 0,
      equipmentIds: [],
      attackCooldown: 0,
      targetUid: null,
      attackModeTimer: 0,
      attackModeBuffRatio: ATTACK_MODE_STAT_MULT,
      banishTimer: 0,
      rootTimer: 0,
      pulseScannedBy: null,
      rhodesApStacks: 0,
      isMihoyoVersionAnswer: false,
      mihoyoXiaoStacks: 0,
      tarkovInsuranceUsed: false,
      basicAttackCount: 0,
      nightowlStacks: 0,
      burnTimer: 0,
      burnDps: 0,
      burnPctMaxHpPerSec: 0,
      burnSourceUid: null,
      woundTimer: 0,
      woundPct: 0,
      armorShredTimer: 0,
      armorShredPct: 0,
      magicShredTimer: 0,
      magicShredPct: 0,
      untargetableTimer: 0,
      ccImmuneTimer: 0,
      quicksilverAsTicks: 0,
      archangelTimer: 0,
      regenTimers: {},
      sunfireTimer: 0,
      startShieldDurationRemaining: 0,
      postShieldApTotal: 0,
      evenshroudBonusTimer: 0,
      evenshroudArmorBonus: 0,
      evenshroudMrBonus: 0,
      triggeredThresholds: new Set<number>(),
      guinsooStacks: 0,
      titanStacks: 0,
      krakenStacks: 0,
      nashorAsTimer: 0,
      nashorAsBonus: 0,
      critAmpStacks: [],
      attackerCount: 0,
      effectiveEquipmentIds: [],
      damageDealt: 0,
      damageTaken: 0,
      kills: 0,
      lastDamagerUid: null,
      lastAttackTick: -99,
      lastCastTick: -99,
      lastHitTick: -99,
      lastCritTick: -99,
      deathTick: -1,
      inheritedCount: 0,
    };
    units.push(turret);
  }

  // Mihoyo (4+): designate 1 Mihoyo unit per qualifying team as 「版本答案」 (+20% AD)
  const pickVersionAnswer = (
    side: TeamSide,
    preferredBoardUid?: string | null,
  ): CombatUnitRuntime | null => {
    if (getTeamTier(side, "mihoyo") < 4) return null;
    const candidates = units.filter(
      (u) => u.side === side && u.factions.has("mihoyo") && !u.isSummon,
    );
    const chosen = selectVersionAnswer(
      candidates,
      preferredBoardUid,
      (u) => u.sourceBoardUid,
      compareUnitPriority,
    );
    if (!chosen) return null;
    chosen.isMihoyoVersionAnswer = true;
    applyModifierToUnit(chosen, { adPct: 0.2 }, true);
    return chosen;
  };

  const allyVersionAnswer = pickVersionAnswer("ally", input.allyMihoyoVersionAnswerUid);
  const enemyVersionAnswer = pickVersionAnswer("enemy", input.enemyMihoyoVersionAnswerUid);

  units.sort(compareUnitPriority);

  const unitByUid = new Map<string, CombatUnitRuntime>(units.map((u) => [u.uid, u]));
  const projectiles: RenderProjectile[] = [];
  const floatingTexts: RenderFloatingText[] = [];
  const vfxEvents: CombatVfxEvent[] = [];
  const highlights: string[] = [];

  const createTeamGauge = (
    side: TeamSide,
    answer: CombatUnitRuntime | null,
  ): TeamSpecialGaugeState => {
    const wolTier = getTeamTier(side, "wol");
    const rhodesTier = getTeamTier(side, "rhodes");
    const agentTier = getTeamTier(side, "agent");
    const mihoyoTier = getTeamTier(side, "mihoyo");
    const tarkovTier = getTeamTier(side, "tarkov");
    const freeMarketTier = getTeamTier(side, "free_market");
    return {
      wolActive: wolTier >= 1,
      wolTier,
      wolGauge: wolTier >= 1 ? WOL_LIMIT_BREAK_INITIAL : 0,
      wolMax: WOL_LIMIT_BREAK_MAX,
      wolUsed: false,
      rhodesBurstActive: rhodesTier >= 8,
      rhodesCastProgress: 0,
      rhodesBurstThreshold: RHODES_ORIGINIUM_CAST_THRESHOLD,
      rhodesBurstCount: 0,
      agentTier,
      agentIntervalSec: agentTier >= 8 ? 5 : 10,
      agentMarkedUid: null,
      mihoyoTier,
      mihoyoAnswerUid: answer?.uid ?? null,
      mihoyoAnswerName: answer?.name ?? null,
      mihoyoXiaoStacks: 0,
      tarkovTier,
      tarkovLootCount: 0,
      freeMarketTier,
      freeMarketBadges:
        side === "ally" && freeMarketTier >= 2 ? [...(input.allyFreeMarketBadges ?? [])] : [],
    };
  };

  const allyGauge = createTeamGauge("ally", allyVersionAnswer);
  const enemyGauge = createTeamGauge("enemy", enemyVersionAnswer);

  const getTeamGauge = (side: TeamSide): TeamSpecialGaugeState =>
    side === "ally" ? allyGauge : enemyGauge;

  let nextFxId = 1;
  let tick = 0;
  let frenzy = false;
  let finished = false;
  let winner: TeamSide | "draw" | null = null;
  let cachedResult: BattleResult | null = null;

  const pushHighlight = (text: string) => {
    if (highlights.length < 28) highlights.push(text);
  };

  const addFloatingText = (x: number, y: number, text: string, color: string, ttl = 0.75) => {
    if (floatingTexts.length > 56) floatingTexts.shift();
    floatingTexts.push({ id: nextFxId++, x, y, text, color, ttl, maxTtl: ttl });
  };

  const emitVfx = (params: {
    vfxId: AutochessVfxId;
    sfxKey?: AutochessSfxKey;
    sourceUid?: string;
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    radius?: number;
    scale?: number;
    durationSec?: number;
    elapsedSec?: number;
    color?: string;
    followUnitUid?: string;
  }) => {
    if (vfxEvents.length > 72) vfxEvents.shift();
    vfxEvents.push({
      id: nextFxId++,
      tick,
      vfxId: params.vfxId,
      sfxKey: params.sfxKey,
      sourceUid: params.sourceUid,
      fromX: params.fromX,
      fromY: params.fromY,
      toX: params.toX,
      toY: params.toY,
      radius: params.radius,
      scale: params.scale ?? 1,
      durationSec: params.durationSec ?? 0.35,
      elapsedSec: params.elapsedSec ?? 0,
      color: params.color,
      followUnitUid: params.followUnitUid,
    });
  };

  for (const unit of units) {
    if (unit.isSummon) {
      emitVfx({
        vfxId: "vfx_mecha_summon",
        sfxKey: "mecha_summon",
        fromX: unit.x,
        fromY: unit.y,
        toX: unit.x,
        toY: unit.y,
        scale: 1.25,
        durationSec: 0.45,
        followUnitUid: unit.uid,
      });
    }
  }

  if (allyVersionAnswer) {
    pushHighlight(
      `我方米卫兵(${allyTiers.mihoyo}) 选定【${allyVersionAnswer.name}】为版本答案（+20% 攻击力）`,
    );
  }
  if (allyFreeMarketActive && (input.allyFreeMarketBadges?.length ?? 0) > 0) {
    pushHighlight(
      `自由市场(${allyTiers.free_market}) 全队属性生效：${input.allyFreeMarketBadges!.join("、")}`,
    );
  }
  if (enemyVersionAnswer) {
    pushHighlight(`敌方米卫兵(${enemyTiers.mihoyo}) 选定【${enemyVersionAnswer.name}】为版本答案`);
  }

  // Pre-combat triggers (equipment start shields, shield_brooch, & Tarkov armor-plate start shields)
  for (const unit of units) {
    const teamItems = unit.side === "ally" ? (input.allyItemIds ?? []) : (input.enemyItemIds ?? []);
    for (const itemId of teamItems) {
      const ce = getRogueItemDef(itemId)?.combatEffect;
      if (ce?.kind === "start_shield") {
        const amount = amplifyHealOrShield(unit.maxHp * ce.shieldPctMaxHp, unit.healShieldPower, 1);
        unit.shield += amount;
        unit.shieldTimer = Math.max(unit.shieldTimer, ce.durationSec);
      }
    }
    for (const eqToken of unit.effectiveEquipmentIds) {
      const eq = getEquipmentDef(eqToken);
      for (const ef of getEquipmentEffects(eq)) {
        if (ef.kind === "start_shield") {
          const amount = amplifyHealOrShield(
            unit.maxHp * ef.shieldPctMaxHp,
            unit.healShieldPower,
            1,
          );
          unit.shield += amount;
          unit.shieldTimer = Math.max(unit.shieldTimer, ef.durationSec);
          unit.startShieldDurationRemaining = Math.max(
            unit.startShieldDurationRemaining,
            ef.durationSec,
          );
          if (ef.postShieldAp) {
            unit.postShieldApTotal += ef.postShieldAp;
          }
        } else if (ef.kind === "cc_immune") {
          unit.ccImmuneTimer = Math.max(unit.ccImmuneTimer, ef.durationSec);
        } else if (ef.kind === "aura_shred" && ef.bonusDurationSec) {
          unit.evenshroudBonusTimer = Math.max(unit.evenshroudBonusTimer, ef.bonusDurationSec);
          unit.evenshroudArmorBonus += ef.armor ?? 0;
          unit.evenshroudMrBonus += ef.mr ?? 0;
        }
      }
    }
    const tarkovTier = getTeamTier(unit.side, "tarkov");
    if (tarkovTier >= 2 && unit.factions.has("tarkov")) {
      const shieldPct =
        tarkovTier >= 8 ? 0.55 : tarkovTier >= 6 ? 0.4 : tarkovTier >= 4 ? 0.28 : 0.15;
      const amount = amplifyHealOrShield(unit.maxHp * shieldPct, unit.healShieldPower, 1);
      unit.shield += amount;
      unit.shieldTimer = Math.max(unit.shieldTimer, 10);
    }
  }

  const checkEarlyPrisonRelease = () => {
    for (const side of ["ally", "enemy"] as const) {
      const aliveSide = units.filter((u) => u.alive && u.side === side);
      if (aliveSide.length === 0) continue;
      const activeNonBanished = aliveSide.filter((u) => u.banishTimer <= 0);
      if (activeNonBanished.length === 0) {
        for (const u of aliveSide) {
          if (u.banishTimer > 0) {
            u.banishTimer = 0;
            addFloatingText(u.x, u.y - 0.35, "提前出狱", "#38bdf8", 1.0);
          }
        }
        pushHighlight(`${side === "ally" ? "我方" : "敌方"}仅剩被关押棋子，监狱提前释放！`);
      }
    }
  };

  const triggerGonganPrison = (casterSide: TeamSide, tier: number) => {
    if (tier < 3) return;
    const duration = tier >= 5 ? 6 : 4;
    const enemySide: TeamSide = casterSide === "ally" ? "enemy" : "ally";
    const candidates = units.filter((u) => u.alive && u.side === enemySide && u.banishTimer <= 0);
    if (candidates.length === 0) return;

    const byDealt = [...candidates].sort((a, b) => {
      if (Math.abs(b.damageDealt - a.damageDealt) > 1e-6) return b.damageDealt - a.damageDealt;
      return compareUnitPriority(a, b);
    });
    const targets: CombatUnitRuntime[] = [byDealt[0]];

    if (tier >= 7 && candidates.length >= 2) {
      const byTaken = [...candidates].sort((a, b) => {
        if (Math.abs(b.damageTaken - a.damageTaken) > 1e-6) return b.damageTaken - a.damageTaken;
        return compareUnitPriority(a, b);
      });
      const second = byTaken.find((u) => u.uid !== targets[0].uid);
      if (second) targets.push(second);
    }

    for (const t of targets) {
      if (t.ccImmuneTimer > 0) {
        addFloatingText(t.x, t.y - 0.4, "免控!", "#fde047", 0.9);
        continue;
      }
      t.banishTimer = duration;
      t.targetUid = null;
      addFloatingText(t.x, t.y - 0.4, `入狱 ${duration}s`, "#38bdf8", 1.2);
      emitVfx({
        vfxId: "vfx_cc_gongan_prison",
        sfxKey: "cc_prison",
        fromX: t.x,
        fromY: t.y,
        toX: t.x,
        toY: t.y,
        scale: 1.2,
        durationSec: 0.45,
        followUnitUid: t.uid,
      });
    }
    const label = casterSide === "ally" ? "我方公安兄弟" : "敌方公安兄弟";
    pushHighlight(
      `${label}(${tier}) 触发：关押 ${targets.map((t) => t.name).join("、")} ${duration} 秒`,
    );
  };

  const triggerUesugiDeathrattle = (dead: CombatUnitRuntime, frenzyHealMult: number) => {
    const tier = getTeamTier(dead.side, "uesugi");
    if (tier < 2 || !dead.factions.has("uesugi")) return;

    const livingHeirs = units.filter(
      (u) => u.alive && u.uid !== dead.uid && u.side === dead.side && u.factions.has("uesugi"),
    );
    if (livingHeirs.length === 0) return;

    livingHeirs.sort((a, b) => {
      const da = Math.hypot(a.x - dead.x, a.y - dead.y);
      const db = Math.hypot(b.x - dead.x, b.y - dead.y);
      if (Math.abs(da - db) > 1e-6) return da - db;
      return compareUnitPriority(a, b);
    });
    const heir = livingHeirs[0];
    const ratio =
      tier >= 6 ? UESUGI_TIER6_RATIO : tier >= 4 ? UESUGI_TIER4_RATIO : UESUGI_TIER2_RATIO;

    heir.ad += dead.ad * ratio;
    heir.ap += dead.ap * ratio;
    heir.armor += dead.armor * ratio;
    heir.mr += dead.mr * ratio;
    heir.inheritedCount += 1;

    if (tier >= 4) {
      const healAmount = amplifyHealOrShield(
        heir.maxHp * 0.25,
        heir.healShieldPower,
        frenzyHealMult,
      );
      heir.hp = Math.min(heir.maxHp, heir.hp + healAmount);
      addFloatingText(heir.x, heir.y - 0.45, `+${Math.round(healAmount)}`, "#4ade80", 0.9);
    }

    if (tier >= 6 && dead.equipmentIds.length > 0) {
      const transferred = [...dead.equipmentIds];
      dead.equipmentIds = [];
      for (const eqToken of transferred) {
        heir.equipmentIds.push(eqToken);
        const eq = getEquipmentDef(eqToken);
        if (eq) {
          if (eq.grantsFaction) heir.factions.add(eq.grantsFaction);
          // Core AD/AP/Armor/MR from dead's equipment are already baked into dead.* * ratio above.
          applyModifierToUnit(heir, eq.stats, false, false);
        }
      }
    }

    addFloatingText(heir.x, heir.y - 0.25, `继承 ${Math.round(ratio * 100)}%`, "#fb7185", 1.1);
    emitVfx({
      vfxId: "vfx_ally_heal",
      sfxKey: tier >= 4 ? "heal" : "skill_cast",
      fromX: dead.x,
      fromY: dead.y,
      toX: heir.x,
      toY: heir.y,
      scale: 1.15,
      durationSec: 0.38,
      followUnitUid: heir.uid,
    });
    pushHighlight(
      `${dead.side === "ally" ? "我方" : "敌方"}上杉家族(${tier})：${heir.name} 继承了 ${dead.name} ${Math.round(ratio * 100)}% 属性${tier >= 6 ? "与全部装备" : ""}`,
    );
  };

  const findHighestHpEnemy = (casterSide: TeamSide): CombatUnitRuntime | null => {
    const enemySide: TeamSide = casterSide === "ally" ? "enemy" : "ally";
    const candidates = units.filter((u) => u.alive && u.side === enemySide && u.banishTimer <= 0);
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      if (Math.abs(b.hp - a.hp) > 1e-6) return b.hp - a.hp;
      return compareUnitPriority(a, b);
    });
    return candidates[0];
  };

  const triggerAgentSupport = (casterSide: TeamSide, tier: number, frenzyHealMult: number) => {
    if (tier < 2) return;
    const gauge = getTeamGauge(casterSide);
    const enemySide: TeamSide = casterSide === "ally" ? "enemy" : "ally";
    const label = casterSide === "ally" ? "我方特工" : "敌方特工";
    const triggeredParts: string[] = [];

    for (const u of units) {
      if (u.side === enemySide && u.pulseScannedBy === casterSide) {
        u.pulseScannedBy = null;
      }
    }
    const highestHpTarget = findHighestHpEnemy(casterSide);
    if (highestHpTarget) {
      highestHpTarget.pulseScannedBy = casterSide;
      gauge.agentMarkedUid = highestHpTarget.uid;
      addFloatingText(highestHpTarget.x, highestHpTarget.y - 0.45, "脉冲标记!", "#f97316", 1.0);
      triggeredParts.push(`脉冲扫描(${highestHpTarget.name})`);
      emitVfx({
        vfxId: "vfx_status_agent_scan",
        sfxKey: "agent_scan",
        fromX: highestHpTarget.x,
        fromY: highestHpTarget.y,
        toX: highestHpTarget.x,
        toY: highestHpTarget.y,
        scale: 1.15,
        durationSec: 0.4,
        followUnitUid: highestHpTarget.uid,
      });

      if (tier >= 4) {
        if (highestHpTarget.ccImmuneTimer > 0) {
          addFloatingText(highestHpTarget.x, highestHpTarget.y - 0.65, "水银免控!", "#fde047", 0.9);
        } else {
          const rootDuration = applyTenacity(AGENT_FOAM_ROOT_SEC, highestHpTarget.tenacity, "root");
          highestHpTarget.rootTimer = Math.max(highestHpTarget.rootTimer, rootDuration);
          addFloatingText(
            highestHpTarget.x,
            highestHpTarget.y - 0.65,
            `镇爆禁锢 ${rootDuration.toFixed(1)}s`,
            "#fdba74",
            1.1,
          );
          triggeredParts.push("镇爆泡沫");
          emitVfx({
            vfxId: "vfx_cc_agent_foam",
            sfxKey: "cc_foam",
            fromX: highestHpTarget.x,
            fromY: highestHpTarget.y,
            toX: highestHpTarget.x,
            toY: highestHpTarget.y,
            scale: 1.2,
            durationSec: 0.42,
            followUnitUid: highestHpTarget.uid,
          });
        }
      }
    } else {
      gauge.agentMarkedUid = null;
    }

    if (tier >= 6) {
      const livingAgents = units.filter(
        (u) => u.alive && u.side === casterSide && u.banishTimer <= 0 && u.factions.has("agent"),
      );
      for (const agentUnit of livingAgents) {
        const healAmount = amplifyHealOrShield(
          agentUnit.maxHp * AGENT_HIVE_HEAL_PCT,
          agentUnit.healShieldPower,
          frenzyHealMult,
        );
        agentUnit.hp = Math.min(agentUnit.maxHp, agentUnit.hp + healAmount);
        addFloatingText(
          agentUnit.x,
          agentUnit.y - 0.4,
          `+${Math.round(healAmount)}`,
          "#4ade80",
          0.85,
        );
        emitVfx({
          vfxId: "vfx_ally_heal",
          sfxKey: "heal",
          fromX: agentUnit.x,
          fromY: agentUnit.y,
          toX: agentUnit.x,
          toY: agentUnit.y,
          scale: 1.0,
          durationSec: 0.35,
          followUnitUid: agentUnit.uid,
        });
      }
      if (livingAgents.length > 0) {
        triggeredParts.push(`治疗蜂窝(×${livingAgents.length})`);
      }
    }

    if (triggeredParts.length > 0) {
      pushHighlight(`${label}(${tier}) 场外支援：${triggeredParts.join(" + ")}`);
    }
  };

  const triggerRhodesOriginiumBurst = (
    casterSide: TeamSide,
    tier: number,
    triggeringCasterAp: number,
    eventQueue: QueuedDamageEvent[],
  ) => {
    const gauge = getTeamGauge(casterSide);
    const livingAllies = units.filter(
      (u) => u.alive && u.side === casterSide && u.banishTimer <= 0,
    );
    const livingEnemies = units.filter(
      (u) => u.alive && u.side !== casterSide && u.banishTimer <= 0,
    );
    const burstDamage = Math.max(0, triggeringCasterAp * RHODES_ORIGINIUM_BURST_AP_RATIO);
    gauge.rhodesBurstCount += 1;

    for (const [idx, enemy] of livingEnemies.entries()) {
      emitVfx({
        vfxId: "vfx_arcane_blast",
        sfxKey: idx === 0 ? "skill_cast" : undefined,
        fromX: enemy.x,
        fromY: enemy.y,
        toX: enemy.x,
        toY: enemy.y,
        scale: 1.35,
        durationSec: 0.4,
        followUnitUid: enemy.uid,
      });
      eventQueue.push({
        sourceUid: null,
        sourceSide: casterSide,
        targetUid: enemy.uid,
        baseDamage: burstDamage,
        damageType: "magic",
        canCrit: false,
        isBasicAttack: false,
        isReflected: true,
        floatingLabel: `源石 ${Math.round(burstDamage)}`,
        floatingColor: "#22d3ee",
      });
    }

    if (tier >= 10) {
      for (const ally of livingAllies) {
        ally.mana = Math.min(ally.maxMana, ally.mana + 15);
        addFloatingText(ally.x, ally.y - 0.48, "+15 法力值", "#38bdf8", 0.85);
      }
    }

    pushHighlight(
      `${casterSide === "ally" ? "我方" : "敌方"}罗德岛(${tier}) 触发源石爆发（无来源 ${Math.round(burstDamage)} 点魔法伤害${tier >= 10 ? "，全队 +15 法力值" : ""}）`,
    );
  };

  const triggerWolLimitBreak = (
    casterSide: TeamSide,
    frenzyHealMult: number,
    eventQueue: QueuedDamageEvent[],
  ) => {
    const gauge = getTeamGauge(casterSide);
    const tier = getTeamTier(casterSide, "wol");
    if (!gauge.wolActive || gauge.wolUsed || tier < 1) return;

    gauge.wolUsed = true;
    gauge.wolGauge = WOL_LIMIT_BREAK_MAX;

    const livingWolUnits = units.filter(
      (u) => u.alive && u.side === casterSide && u.factions.has("wol"),
    );
    const totalWolAp = livingWolUnits.reduce((sum, u) => sum + getEffectiveAp(u), 0);
    const dmgMultiplier = tier >= 8 ? 3.0 : tier >= 4 ? 2.0 : 1.5;
    const shieldPct = tier >= 8 ? 0.3 : tier >= 4 ? 0.2 : 0;
    const lbLevel = tier >= 8 ? "III" : tier >= 4 ? "II" : "I";
    const baseDamage = totalWolAp * dmgMultiplier;

    const livingEnemies = units.filter(
      (u) => u.alive && u.side !== casterSide && u.banishTimer <= 0,
    );
    for (const enemy of livingEnemies) {
      eventQueue.push({
        sourceUid: null,
        sourceSide: casterSide,
        targetUid: enemy.uid,
        baseDamage,
        damageType: "magic",
        canCrit: false,
        isBasicAttack: false,
        isReflected: true,
        floatingLabel: `LB${lbLevel}!`,
        floatingColor: "#facc15",
      });
    }

    emitVfx({
      vfxId: "vfx_wol_limitbreak",
      sfxKey: "wol_limitbreak",
      fromX: BOARD_WIDTH / 2,
      fromY: BOARD_HEIGHT / 2,
      toX: BOARD_WIDTH / 2,
      toY: BOARD_HEIGHT / 2,
      scale: 2.4,
      durationSec: 0.55,
    });

    if (shieldPct > 0) {
      const livingAllies = units.filter(
        (u) => u.alive && u.side === casterSide && u.banishTimer <= 0,
      );
      for (const ally of livingAllies) {
        const shieldAmount = amplifyHealOrShield(
          ally.maxHp * shieldPct,
          ally.healShieldPower,
          frenzyHealMult,
        );
        ally.shield += shieldAmount;
        ally.shieldTimer = Math.max(ally.shieldTimer, WOL_SHIELD_DURATION_SEC);
        addFloatingText(
          ally.x,
          ally.y - 0.5,
          `护盾值 +${Math.round(shieldAmount)}`,
          "#fde047",
          1.0,
        );
        emitVfx({
          vfxId: "vfx_fortify_shield",
          fromX: ally.x,
          fromY: ally.y,
          toX: ally.x,
          toY: ally.y,
          scale: 1.1,
          durationSec: 0.35,
          followUnitUid: ally.uid,
        });
      }
    }

    pushHighlight(
      `${casterSide === "ally" ? "我方" : "敌方"}光之战士(${tier}) 释放【极限技 ${lbLevel}】！（基础 ${Math.round(baseDamage)} 点魔法伤害${shieldPct > 0 ? `，全体获得 ${Math.round(shieldPct * 100)}% 最大生命值的护盾值` : ""}）`,
    );
  };

  const executeUnitSkill = (
    u: CombatUnitRuntime,
    frenzyHealMult: number,
    eventQueue: QueuedDamageEvent[],
  ) => {
    const sk = u.skill;
    const target = u.targetUid ? unitByUid.get(u.targetUid) : null;
    const livingEnemies = units.filter(
      (e) => e.alive && e.side !== u.side && e.banishTimer <= 0 && e.untargetableTimer <= 0,
    );
    const primaryTarget =
      target && target.alive && target.banishTimer <= 0 && target.untargetableTimer <= 0
        ? target
        : (livingEnemies[0] ?? null);

    switch (sk.kind) {
      case "fortify_shield": {
        const amount = amplifyHealOrShield(
          u.maxHp * (sk.ratio ?? 0.28),
          u.healShieldPower,
          frenzyHealMult,
        );
        u.shield += amount;
        u.shieldTimer = Math.max(u.shieldTimer, sk.durationSec ?? 6);
        u.attackModeBuffRatio =
          u.attackModeTimer > 0
            ? Math.max(u.attackModeBuffRatio, ATTACK_MODE_STAT_MULT)
            : ATTACK_MODE_STAT_MULT;
        u.attackModeTimer = Math.max(u.attackModeTimer, 3.5);
        addFloatingText(u.x, u.y - 0.4, `护盾值 +${Math.round(amount)}`, "#60a5fa", 0.9);
        emitVfx({
          vfxId: "vfx_fortify_shield",
          sfxKey: "shield_up",
          fromX: u.x,
          fromY: u.y,
          toX: u.x,
          toY: u.y,
          scale: 1.15,
          durationSec: 0.38,
          followUnitUid: u.uid,
        });
        break;
      }
      case "cleave_strike": {
        u.attackModeBuffRatio =
          u.attackModeTimer > 0
            ? Math.max(u.attackModeBuffRatio, ATTACK_MODE_STAT_MULT)
            : ATTACK_MODE_STAT_MULT;
        u.attackModeTimer = Math.max(u.attackModeTimer, 3.5);
        if (primaryTarget) {
          const radius = sk.radius ?? 1.5;
          const dmg = getEffectiveAd(u) * (sk.ratio ?? 1.8);
          emitVfx({
            vfxId: "vfx_slash_red",
            sfxKey: "skill_cast",
            fromX: u.x,
            fromY: u.y,
            toX: primaryTarget.x,
            toY: primaryTarget.y,
            radius,
            scale: 1.35,
            durationSec: 0.32,
          });
          const hits = livingEnemies.filter(
            (e) =>
              e.uid === primaryTarget.uid ||
              Math.hypot(e.x - primaryTarget.x, e.y - primaryTarget.y) <= radius,
          );
          for (const h of hits) {
            eventQueue.push({
              sourceUid: u.uid,
              sourceSide: u.side,
              targetUid: h.uid,
              baseDamage: dmg,
              damageType: "physical",
              canCrit: true,
              isBasicAttack: false,
              isReflected: false,
              isSkill: true,
              skillNativelyCrits: true,
              floatingLabel: sk.name,
              floatingColor: "#fb923c",
            });
          }
        }
        break;
      }
      case "snipe_shot": {
        if (primaryTarget) {
          emitVfx({
            vfxId: "vfx_snipe_shot",
            sfxKey: "skill_cast",
            sourceUid: u.uid,
            fromX: u.x,
            fromY: u.y,
            toX: primaryTarget.x,
            toY: primaryTarget.y,
            scale: 1.25,
            durationSec: 0.32,
          });
          projectiles.push({
            id: nextFxId++,
            side: u.side,
            sourceUid: u.uid,
            fromX: u.x,
            fromY: u.y,
            toX: primaryTarget.x,
            toY: primaryTarget.y,
            progress: 0.05,
            color: "#fde047",
          });
          eventQueue.push({
            sourceUid: u.uid,
            sourceSide: u.side,
            targetUid: primaryTarget.uid,
            baseDamage: getEffectiveAd(u) * (sk.ratio ?? 2.1),
            damageType: "physical",
            canCrit: true,
            isBasicAttack: false,
            isReflected: false,
            isSkill: true,
            skillNativelyCrits: true,
            floatingLabel: "狙杀",
            floatingColor: "#fde047",
          });
        }
        break;
      }
      case "rapid_volley": {
        if (primaryTarget) {
          const halfDmg = getEffectiveAd(u) * ((sk.ratio ?? 2.0) * 0.5);
          emitVfx({
            vfxId: "vfx_snipe_shot",
            sfxKey: "atk_shot",
            sourceUid: u.uid,
            fromX: u.x,
            fromY: u.y,
            toX: primaryTarget.x,
            toY: primaryTarget.y,
            scale: 1.05,
            durationSec: 0.28,
          });
          emitVfx({
            vfxId: "vfx_proj_bullet",
            sourceUid: u.uid,
            fromX: u.x,
            fromY: u.y + 0.08,
            toX: primaryTarget.x,
            toY: primaryTarget.y,
            scale: 0.95,
            durationSec: 0.26,
            elapsedSec: -0.09,
          });
          for (let shot = 0; shot < 2; shot += 1) {
            projectiles.push({
              id: nextFxId++,
              side: u.side,
              sourceUid: u.uid,
              fromX: u.x,
              fromY: u.y + (shot === 0 ? -0.1 : 0.1),
              toX: primaryTarget.x,
              toY: primaryTarget.y,
              progress: shot === 0 ? 0.05 : -0.22,
              color: "#fbbf24",
            });
            eventQueue.push({
              sourceUid: u.uid,
              sourceSide: u.side,
              targetUid: primaryTarget.uid,
              baseDamage: halfDmg,
              damageType: "physical",
              canCrit: true,
              isBasicAttack: false,
              isReflected: false,
              isSkill: true,
              skillNativelyCrits: true,
              floatingLabel: shot === 0 ? "连射" : undefined,
              floatingColor: "#fbbf24",
            });
          }
        }
        break;
      }
      case "arcane_blast": {
        if (primaryTarget) {
          const radius = sk.radius ?? 1.65;
          const dmg = getEffectiveAp(u) * (sk.ratio ?? 2.1);
          const hits = livingEnemies.filter(
            (e) =>
              e.uid === primaryTarget.uid ||
              Math.hypot(e.x - primaryTarget.x, e.y - primaryTarget.y) <= radius,
          );
          projectiles.push({
            id: nextFxId++,
            side: u.side,
            sourceUid: u.uid,
            fromX: u.x,
            fromY: u.y,
            toX: primaryTarget.x,
            toY: primaryTarget.y,
            progress: 0.05,
            color: "#c084fc",
          });
          emitVfx({
            vfxId: "vfx_arcane_blast",
            sfxKey: "skill_cast",
            sourceUid: u.uid,
            fromX: u.x,
            fromY: u.y,
            toX: primaryTarget.x,
            toY: primaryTarget.y,
            radius,
            scale: 1.4,
            durationSec: 0.38,
          });
          for (const h of hits) {
            eventQueue.push({
              sourceUid: u.uid,
              sourceSide: u.side,
              targetUid: h.uid,
              baseDamage: dmg,
              damageType: "magic",
              canCrit: unitHasEquipmentEffect(u, "spell_crit"),
              isBasicAttack: false,
              isReflected: false,
              isSkill: true,
              floatingLabel: "奥爆",
              floatingColor: "#d8b4fe",
            });
          }
        }
        break;
      }
      case "blink_strike":
      case "shadow_strike": {
        if (primaryTarget) {
          emitVfx({
            vfxId: "vfx_shadow_strike",
            sfxKey: "atk_slash",
            fromX: u.x,
            fromY: u.y,
            toX: primaryTarget.x,
            toY: primaryTarget.y,
            scale: 1.2,
            durationSec: 0.3,
          });
          eventQueue.push({
            sourceUid: u.uid,
            sourceSide: u.side,
            targetUid: primaryTarget.uid,
            baseDamage: getEffectiveAd(u) * (sk.ratio ?? 2.3),
            damageType: "physical",
            canCrit: true,
            bonusCritChance: 0.25,
            isBasicAttack: false,
            isReflected: false,
            isSkill: true,
            skillNativelyCrits: true,
            floatingLabel: sk.kind === "blink_strike" ? sk.name : "瞬杀",
            floatingColor: "#fb7185",
          });
        }
        break;
      }
      case "ally_heal": {
        const allies = units.filter((a) => a.alive && a.side === u.side && a.banishTimer <= 0);
        if (allies.length > 0) {
          allies.sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp);
          const patient = allies[0];
          const heal = amplifyHealOrShield(
            getEffectiveAp(u) * (sk.ratio ?? 2.8),
            u.healShieldPower,
            frenzyHealMult,
          );
          patient.hp = Math.min(patient.maxHp, patient.hp + heal);
          addFloatingText(patient.x, patient.y - 0.4, `+${Math.round(heal)}`, "#4ade80", 0.9);
          emitVfx({
            vfxId: "vfx_ally_heal",
            sfxKey: "heal",
            fromX: u.x,
            fromY: u.y,
            toX: patient.x,
            toY: patient.y,
            scale: 1.1,
            durationSec: 0.38,
            followUnitUid: patient.uid,
          });
        }
        break;
      }
      case "team_barrier": {
        const allies = units.filter((a) => a.alive && a.side === u.side && a.banishTimer <= 0);
        const shieldAmount = amplifyHealOrShield(
          getEffectiveAp(u) * (sk.ratio ?? 2.0),
          u.healShieldPower,
          frenzyHealMult,
        );
        for (const [idx, ally] of allies.entries()) {
          ally.shield += shieldAmount;
          ally.shieldTimer = Math.max(ally.shieldTimer, sk.durationSec ?? 6);
          emitVfx({
            vfxId: "vfx_team_barrier",
            sfxKey: idx === 0 ? "shield_up" : undefined,
            fromX: ally.x,
            fromY: ally.y,
            toX: ally.x,
            toY: ally.y,
            scale: 1.15,
            durationSec: 0.42,
            followUnitUid: ally.uid,
          });
        }
        if (allies.length > 0) {
          allies.sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp);
          const patient = allies[0];
          const heal = amplifyHealOrShield(
            getEffectiveAp(u) * ((sk.ratio ?? 2.0) * 0.55),
            u.healShieldPower,
            frenzyHealMult,
          );
          patient.hp = Math.min(patient.maxHp, patient.hp + heal);
          addFloatingText(
            u.x,
            u.y - 0.42,
            `全队护盾值 +${Math.round(shieldAmount)}`,
            "#2dd4bf",
            0.95,
          );
        }
        break;
      }
      case "team_heal_barrier": {
        const allies = units.filter((a) => a.alive && a.side === u.side && a.banishTimer <= 0);
        const amount = amplifyHealOrShield(
          getEffectiveAp(u) * (sk.ratio ?? 1.45),
          u.healShieldPower,
          frenzyHealMult,
        );
        const duration = sk.durationSec ?? 6;
        for (const [idx, ally] of allies.entries()) {
          ally.hp = Math.min(ally.maxHp, ally.hp + amount);
          ally.shield += amount;
          ally.shieldTimer = Math.max(ally.shieldTimer, duration);
          addFloatingText(ally.x, ally.y - 0.36, `+${Math.round(amount)}`, "#4ade80", 0.85);
          emitVfx({
            vfxId: "vfx_team_barrier",
            sfxKey: idx === 0 ? "heal" : undefined,
            fromX: u.x,
            fromY: u.y,
            toX: ally.x,
            toY: ally.y,
            scale: 1.15,
            durationSec: 0.42,
            followUnitUid: ally.uid,
          });
        }
        if (allies.length > 0) {
          addFloatingText(u.x, u.y - 0.56, `全队疗盾 +${Math.round(amount)}`, "#38bdf8", 0.95);
        }
        break;
      }
      default: {
        u.attackModeBuffRatio = sk.ratio ?? ATTACK_MODE_STAT_MULT;
        u.attackModeTimer = sk.durationSec ?? ATTACK_MODE_DURATION_SEC;
        addFloatingText(u.x, u.y - 0.38, "攻击模式!", "#fbbf24", 0.9);
        emitVfx({
          vfxId: "vfx_slash_red",
          sfxKey: "skill_cast",
          fromX: u.x,
          fromY: u.y,
          toX: u.x,
          toY: u.y,
          scale: 1.15,
          durationSec: 0.32,
          followUnitUid: u.uid,
        });
        break;
      }
    }
  };

  const finalizeResult = (resolvedWinner: TeamSide | "draw"): BattleResult => {
    finished = true;
    winner = resolvedWinner;
    const allyUnits = units.filter((u) => u.side === "ally");
    const enemyUnits = units.filter((u) => u.side === "enemy");
    const aliveAllies = allyUnits.filter((u) => u.alive && !u.isSummon);
    const aliveEnemies = enemyUnits.filter((u) => u.alive && !u.isSummon);

    const telemetry: BattleUnitTelemetry[] = units.map((u) => ({
      uid: u.uid,
      unitId: u.unitId,
      name: u.name,
      side: u.side,
      star: u.star,
      cost: u.cost,
      role: u.role,
      faction: u.primaryFaction,
      constellation: u.constellation,
      alive: u.alive,
      hp: Math.max(0, Math.round(u.hp)),
      maxHp: Math.round(u.maxHp),
      damageDealt: Math.round(u.damageDealt),
      damageTaken: Math.round(u.damageTaken),
      kills: u.kills,
    }));

    const result: BattleResult = {
      seed: input.seed,
      winner: resolvedWinner,
      durationTicks: tick,
      durationSec: Number((tick * DT).toFixed(2)),
      enteredFrenzy: frenzy,
      allySurvivors: aliveAllies.length,
      allySurvivorStars: aliveAllies.reduce((acc, u) => acc + u.star, 0),
      enemySurvivors: aliveEnemies.length,
      enemySurvivorStars: aliveEnemies.reduce((acc, u) => acc + u.star, 0),
      allyDamageTotal: Math.round(allyUnits.reduce((acc, u) => acc + u.damageDealt, 0)),
      enemyDamageTotal: Math.round(enemyUnits.reduce((acc, u) => acc + u.damageDealt, 0)),
      allyTarkovLoot: allyGauge.tarkovLootCount,
      allyMihoyoXiaoStacks: allyGauge.mihoyoXiaoStacks,
      allyVersionAnswerUid: allyVersionAnswer?.sourceBoardUid ?? null,
      telemetry,
      highlights,
    };
    cachedResult = result;
    return result;
  };

  // Immediate check in case one side has 0 units
  const initAllyCount = units.filter((u) => u.side === "ally" && u.alive).length;
  const initEnemyCount = units.filter((u) => u.side === "enemy" && u.alive).length;
  if (initAllyCount === 0 && initEnemyCount === 0) {
    finalizeResult("draw");
  } else if (initAllyCount === 0) {
    finalizeResult("enemy");
  } else if (initEnemyCount === 0) {
    finalizeResult("ally");
  }

  const pickTarget = (unit: CombatUnitRuntime): CombatUnitRuntime | null => {
    const enemies = units.filter(
      (u) => u.alive && u.side !== unit.side && u.banishTimer <= 0 && u.untargetableTimer <= 0,
    );
    if (enemies.length === 0) return null;

    if (unit.factions.has("agent") && getTeamTier(unit.side, "agent") >= 2) {
      const marked = enemies.find((e) => e.pulseScannedBy === unit.side);
      if (marked) return marked;
    }

    if (unit.targetUid) {
      const current = unitByUid.get(unit.targetUid);
      if (current && current.alive && current.banishTimer <= 0 && current.untargetableTimer <= 0) {
        const d = Math.hypot(current.x - unit.x, current.y - unit.y);
        if (d <= unit.range + 0.15) return current;
      }
    }

    if (unit.role === "assassin" && tick < 60) {
      enemies.sort((a, b) => {
        if (a.initCol !== b.initCol) return a.initCol - b.initCol;
        const da = Math.hypot(a.x - unit.x, a.y - unit.y);
        const db = Math.hypot(b.x - unit.x, b.y - unit.y);
        return da - db;
      });
      return enemies[0];
    }

    enemies.sort((a, b) => {
      const da = Math.hypot(a.x - unit.x, a.y - unit.y);
      const db = Math.hypot(b.x - unit.x, b.y - unit.y);
      if (Math.abs(da - db) > 1e-6) return da - db;
      return compareUnitPriority(a, b);
    });
    return enemies[0];
  };

  const step = (): boolean => {
    if (finished) return false;

    tick += 1;
    if (!frenzy && tick >= FRENZY_START_TICK) {
      frenzy = true;
      pushHighlight(
        "战斗超过 60 秒，进入狂暴模式！（全员造成伤害与攻击速度翻倍，治疗与护盾强度 -75%）",
      );
    }

    const frenzyDamageMult = frenzy ? 2.0 : 1.0;
    const frenzyAsMult = frenzy ? 2.0 : 1.0;
    const frenzyHealMult = frenzy ? 0.25 : 1.0;

    for (let i = projectiles.length - 1; i >= 0; i -= 1) {
      projectiles[i].progress += 0.28;
      if (projectiles[i].progress >= 1) projectiles.splice(i, 1);
    }
    for (let i = floatingTexts.length - 1; i >= 0; i -= 1) {
      floatingTexts[i].ttl -= DT;
      floatingTexts[i].y -= 0.018;
      if (floatingTexts[i].ttl <= 0) floatingTexts.splice(i, 1);
    }
    for (let i = vfxEvents.length - 1; i >= 0; i -= 1) {
      vfxEvents[i].elapsedSec += DT;
      if (vfxEvents[i].elapsedSec >= vfxEvents[i].durationSec) {
        vfxEvents.splice(i, 1);
      }
    }

    const eventQueue: QueuedDamageEvent[] = [];

    // 1. Timers & DoTs & Equipment Periodic Effects
    for (const u of units) {
      if (!u.alive) continue;
      if (u.attackModeTimer > 0) u.attackModeTimer = Math.max(0, u.attackModeTimer - DT);
      if (u.shieldTimer > 0) {
        u.shieldTimer = Math.max(0, u.shieldTimer - DT);
        if (u.shieldTimer <= 0) u.shield = 0;
      }
      if (u.startShieldDurationRemaining > 0) {
        u.startShieldDurationRemaining = Math.max(0, u.startShieldDurationRemaining - DT);
        if (u.startShieldDurationRemaining <= 0 && u.postShieldApTotal > 0) {
          u.ap += u.postShieldApTotal;
          u.postShieldApTotal = 0;
        }
      }
      if (u.evenshroudBonusTimer > 0) {
        u.evenshroudBonusTimer = Math.max(0, u.evenshroudBonusTimer - DT);
        if (u.evenshroudBonusTimer <= 0) {
          u.armor -= u.evenshroudArmorBonus;
          u.mr -= u.evenshroudMrBonus;
          u.evenshroudArmorBonus = 0;
          u.evenshroudMrBonus = 0;
        }
      }
      if (u.untargetableTimer > 0) u.untargetableTimer = Math.max(0, u.untargetableTimer - DT);
      if (u.ccImmuneTimer > 0) u.ccImmuneTimer = Math.max(0, u.ccImmuneTimer - DT);
      if (u.banishTimer > 0) u.banishTimer = Math.max(0, u.banishTimer - DT);
      if (u.rootTimer > 0) u.rootTimer = Math.max(0, u.rootTimer - DT);
      if (u.woundTimer > 0) {
        u.woundTimer = Math.max(0, u.woundTimer - DT);
        if (u.woundTimer <= 0) u.woundPct = 0;
      }
      if (u.armorShredTimer > 0) {
        u.armorShredTimer = Math.max(0, u.armorShredTimer - DT);
        if (u.armorShredTimer <= 0) u.armorShredPct = 0;
      }
      if (u.magicShredTimer > 0) {
        u.magicShredTimer = Math.max(0, u.magicShredTimer - DT);
        if (u.magicShredTimer <= 0) u.magicShredPct = 0;
      }
      if (u.nashorAsTimer > 0) {
        u.nashorAsTimer = Math.max(0, u.nashorAsTimer - DT);
        if (u.nashorAsTimer <= 0) u.nashorAsBonus = 0;
      }
      const nowSec = tick * DT;
      if (u.critAmpStacks.length > 0) {
        u.critAmpStacks = u.critAmpStacks.filter((s) => s.expiresAtSec > nowSec);
      }

      // Equipment periodic hooks (Archangel's Staff, Quicksilver AS, Regen %, Sunfire Aura)
      for (const eqToken of u.effectiveEquipmentIds) {
        const eq = getEquipmentDef(eqToken);
        for (const ef of getEquipmentEffects(eq)) {
          if (ef.kind === "periodic_ap" && tick % Math.round(ef.intervalSec * TPS) === 0) {
            u.ap += ef.apGain;
          } else if (
            ef.kind === "cc_immune" &&
            ef.periodicAsIntervalSec &&
            ef.periodicAsPct &&
            nowSec <= ef.durationSec &&
            tick % Math.round(ef.periodicAsIntervalSec * TPS) === 0
          ) {
            u.quicksilverAsTicks += 1;
            u.bonusAttackSpeedPct += ef.periodicAsPct;
          } else if (
            ef.kind === "regen_pct_max_hp" &&
            tick % Math.max(1, Math.round(ef.intervalSec * TPS)) === 0
          ) {
            const heal = amplifyHealOrShield(
              u.maxHp * ef.pctPerInterval,
              u.healShieldPower,
              frenzyHealMult * (u.woundTimer > 0 ? 1 - u.woundPct : 1),
            );
            u.hp = Math.min(u.maxHp, u.hp + heal);
          } else if (
            eq?.id === "sunfire_cape" &&
            ef.kind === "burn_on_hit" &&
            tick % TPS === 0 &&
            u.banishTimer <= 0
          ) {
            const sunfireTarget = units
              .filter(
                (e) =>
                  e.alive &&
                  e.side !== u.side &&
                  e.banishTimer <= 0 &&
                  Math.hypot(e.x - u.x, e.y - u.y) <= 2.2,
              )
              .sort((a, b) => a.burnTimer - b.burnTimer || compareUnitPriority(a, b))[0];
            if (sunfireTarget) {
              sunfireTarget.burnTimer = Math.max(sunfireTarget.burnTimer, ef.durationSec);
              sunfireTarget.burnDps = Math.max(sunfireTarget.burnDps, ef.dps ?? 0);
              sunfireTarget.burnPctMaxHpPerSec = Math.max(
                sunfireTarget.burnPctMaxHpPerSec,
                ef.pctMaxHpPerSec ?? 0,
              );
              if (ef.woundPct) {
                sunfireTarget.woundTimer = Math.max(sunfireTarget.woundTimer, ef.durationSec);
                sunfireTarget.woundPct = Math.max(sunfireTarget.woundPct, ef.woundPct);
              }
              sunfireTarget.burnSourceUid = u.uid;
            }
          }
        }
      }

      if (u.burnTimer > 0 && u.banishTimer <= 0) {
        u.burnTimer = Math.max(0, u.burnTimer - DT);
        if (tick % 10 === 0) {
          emitVfx({
            vfxId: "vfx_status_burn",
            fromX: u.x,
            fromY: u.y,
            toX: u.x,
            toY: u.y,
            scale: 0.95,
            durationSec: 0.35,
            followUnitUid: u.uid,
          });
        }
        const totalBurnDps = u.burnDps + u.maxHp * u.burnPctMaxHpPerSec;
        if (totalBurnDps > 0 && u.burnSourceUid) {
          const burnSrc = unitByUid.get(u.burnSourceUid);
          eventQueue.push({
            sourceUid: u.burnSourceUid,
            sourceSide: burnSrc?.side ?? (u.side === "ally" ? "enemy" : "ally"),
            targetUid: u.uid,
            baseDamage: totalBurnDps * DT,
            damageType: "magic",
            canCrit: false,
            isBasicAttack: false,
            isReflected: true,
          });
        }
      }
    }

    // Recompute attacker counts for Gargoyle Stoneplate (every tick before damage pipeline)
    for (const u of units) u.attackerCount = 0;
    for (const u of units) {
      if (!u.alive || u.banishTimer > 0 || !u.targetUid) continue;
      const t = unitByUid.get(u.targetUid);
      if (t && t.alive && t.banishTimer <= 0 && t.untargetableTimer <= 0) t.attackerCount += 1;
    }

    // Periodic Agent support (every 10s; 5s at Agent 8)
    for (const side of (rng.next() < 0.5 ? ["ally", "enemy"] : ["enemy", "ally"]) as TeamSide[]) {
      const agentTier = getTeamTier(side, "agent");
      if (agentTier >= 2) {
        const intervalTicks =
          agentTier >= 8 ? AGENT_SUPPORT_INTERVAL_FAST_TICKS : AGENT_SUPPORT_INTERVAL_DEFAULT_TICKS;
        if (tick % intervalTicks === 0) {
          triggerAgentSupport(side, agentTier, frenzyHealMult);
        }
      }
    }

    // Periodic Medic class heal (every 4s)
    if (tick % MEDIC_HEAL_INTERVAL_TICKS === 0) {
      for (const side of ["ally", "enemy"] as const) {
        const medicTier = getTeamTier(side, "medic");
        if (medicTier < 2) continue;
        const pct = medicTier >= 6 ? 0.22 : medicTier >= 4 ? 0.14 : 0.08;
        const livingAllies = units.filter((a) => a.alive && a.side === side && a.banishTimer <= 0);
        if (livingAllies.length === 0) continue;
        livingAllies.sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp);
        const patient = livingAllies[0];
        const heal = amplifyHealOrShield(
          patient.maxHp * pct,
          0,
          frenzyHealMult * (patient.woundTimer > 0 ? 1 - patient.woundPct : 1),
        );
        patient.hp = Math.min(patient.maxHp, patient.hp + heal);
        addFloatingText(patient.x, patient.y - 0.35, `支援 +${Math.round(heal)}`, "#2dd4bf", 0.75);
        emitVfx({
          vfxId: "vfx_ally_heal",
          sfxKey: "heal",
          fromX: patient.x,
          fromY: patient.y,
          toX: patient.x,
          toY: patient.y,
          scale: 1.0,
          durationSec: 0.35,
          followUnitUid: patient.uid,
        });
      }
    }

    // Periodic Nightowl stacking (every 4s, max 10 stacks)
    if (tick % NIGHTOWL_STACK_INTERVAL_TICKS === 0) {
      for (const u of units) {
        if (!u.alive || u.banishTimer > 0) continue;
        if (u.factions.has("nightowl") && getTeamTier(u.side, "nightowl") >= 1) {
          if (u.nightowlStacks < NIGHTOWL_MAX_STACKS) {
            u.nightowlStacks += 1;
          }
        }
      }
    }

    // Warrior of Light passive Limit Break gauge regen (+2/sec, max 100, once per battle)
    for (const side of (rng.next() < 0.5 ? ["ally", "enemy"] : ["enemy", "ally"]) as TeamSide[]) {
      const gauge = getTeamGauge(side);
      if (gauge.wolActive && !gauge.wolUsed) {
        gauge.wolGauge = Math.min(
          WOL_LIMIT_BREAK_MAX,
          gauge.wolGauge + WOL_LIMIT_BREAK_PER_SEC * DT,
        );
        if (gauge.wolGauge >= WOL_LIMIT_BREAK_MAX) {
          triggerWolLimitBreak(side, frenzyHealMult, eventQueue);
        }
      }
    }

    if (tick === GONGAN_PRISON_TICK) {
      const allyFirst = rng.next() < 0.5;
      if (allyFirst) {
        triggerGonganPrison("ally", allyTiers.gongan);
        triggerGonganPrison("enemy", enemyTiers.gongan);
      } else {
        triggerGonganPrison("enemy", enemyTiers.gongan);
        triggerGonganPrison("ally", allyTiers.gongan);
      }
    }
    checkEarlyPrisonRelease();

    // 2. Targeting & continuous movement + circular anti-overlap pushout
    const activeUnits = units.filter((u) => u.alive && u.banishTimer <= 0);
    for (const u of activeUnits) {
      const target = pickTarget(u);
      u.targetUid = target?.uid ?? null;
      if (!target) continue;

      const dx = target.x - u.x;
      const dy = target.y - u.y;
      if (Math.abs(dx) > 0.01) u.facing = dx >= 0 ? 1 : -1;

      const dist = Math.hypot(dx, dy);
      if (dist > u.range && u.rootTimer <= 0) {
        const moveStep = Math.min(dist - u.range * 0.92, u.moveSpeed * DT);
        if (dist > 1e-6 && moveStep > 0) {
          u.x += (dx / dist) * moveStep;
          u.y += (dy / dist) * moveStep;
        }
      }
    }

    for (let pass = 0; pass < 2; pass += 1) {
      for (let i = 0; i < activeUnits.length; i += 1) {
        const a = activeUnits[i];
        for (let j = i + 1; j < activeUnits.length; j += 1) {
          const b = activeUnits[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy);
          if (dist < MIN_SEPARATION) {
            const overlap = (MIN_SEPARATION - dist) * 0.5;
            const nx = dist > 1e-5 ? dx / dist : a.side === "ally" ? 1 : -1;
            const ny = dist > 1e-5 ? dy / dist : (a.initRow <= b.initRow ? 1 : -1) * 0.35;
            a.x -= nx * overlap;
            a.y -= ny * overlap;
            b.x += nx * overlap;
            b.y += ny * overlap;
          }
        }
      }
      for (const u of activeUnits) {
        u.x = Math.max(UNIT_RADIUS, Math.min(BOARD_WIDTH - UNIT_RADIUS, u.x));
        u.y = Math.max(UNIT_RADIUS, Math.min(BOARD_HEIGHT - UNIT_RADIUS, u.y));
      }
    }

    // 3. Actions (mana cast > basic attack)
    for (const u of activeUnits) {
      u.attackCooldown = Math.max(0, u.attackCooldown - DT);

      const ready = u.mana >= u.maxMana;
      const needsBlink = u.skill.kind === "blink_strike";
      const blink = ready && needsBlink ? findBlinkLanding(u, activeUnits) : null;
      // A blocked blink can still basic-attack, but must not spend mana or fire any cast hooks.
      if (ready && (!needsBlink || blink)) {
        if (blink) {
          u.lastBlink = { fromX: u.x, fromY: u.y, toX: blink.x, toY: blink.y, facing: u.facing };
          u.x = blink.x;
          u.y = blink.y;
          u.targetUid = blink.target.uid;
          u.facing = u.x < blink.target.x ? 1 : u.x > blink.target.x ? -1 : u.facing;
        }
        u.mana = 0;
        u.lastCastTick = tick;
        for (const eqToken of u.effectiveEquipmentIds) {
          for (const ef of getEquipmentEffects(getEquipmentDef(eqToken))) {
            if (ef.kind === "spell_amp_on_cast") {
              u.ap += ef.apGain;
            } else if (ef.kind === "mana_refund_on_cast") {
              u.mana = Math.min(u.maxMana, u.mana + ef.mana);
            } else if (ef.kind === "on_cast_as") {
              u.nashorAsTimer = ef.durationSec;
              u.nashorAsBonus = ef.asPct;
            }
          }
        }

        // Execute unit's configured active skill
        executeUnitSkill(u, frenzyHealMult, eventQueue);

        // Mihoyo (4+): whenever another Mihoyo unit casts, grant +1 stack of 「孝」 (+4% AD, max 20) to 「版本答案」
        const mihoyoTier = getTeamTier(u.side, "mihoyo");
        if (mihoyoTier >= 4 && u.factions.has("mihoyo") && !u.isMihoyoVersionAnswer) {
          const gauge = getTeamGauge(u.side);
          if (gauge.mihoyoAnswerUid) {
            const answerUnit = unitByUid.get(gauge.mihoyoAnswerUid);
            if (
              answerUnit &&
              answerUnit.alive &&
              answerUnit.mihoyoXiaoStacks < MIHOYO_XIAO_MAX_STACKS
            ) {
              answerUnit.mihoyoXiaoStacks += 1;
              gauge.mihoyoXiaoStacks = answerUnit.mihoyoXiaoStacks;
              addFloatingText(
                answerUnit.x,
                answerUnit.y - 0.52,
                `孝×${answerUnit.mihoyoXiaoStacks}`,
                "#f472b6",
                0.85,
              );
            }
          }
        }

        // Rhodes Island on-cast hooks
        const rhodesTier = getTeamTier(u.side, "rhodes");
        if (rhodesTier >= 4) {
          const otherAllies = units.filter(
            (a) => a.alive && a.side === u.side && a.uid !== u.uid && a.banishTimer <= 0,
          );
          if (otherAllies.length > 0) {
            otherAllies.sort((a, b) => {
              if (Math.abs(a.mana - b.mana) > 1e-6) return a.mana - b.mana;
              return compareUnitPriority(a, b);
            });
            const receiver = otherAllies[0];
            receiver.mana = Math.min(receiver.maxMana, receiver.mana + 10);
            addFloatingText(receiver.x, receiver.y - 0.45, "+10 法力值", "#38bdf8", 0.7);
          }
        }
        if (rhodesTier >= 6 && u.rhodesApStacks < RHODES_AP_MAX_STACKS) {
          u.rhodesApStacks += 1;
        }
        if (rhodesTier >= 8) {
          const gauge = getTeamGauge(u.side);
          gauge.rhodesCastProgress += 1;
          if (gauge.rhodesCastProgress >= RHODES_ORIGINIUM_CAST_THRESHOLD) {
            gauge.rhodesCastProgress = 0;
            triggerRhodesOriginiumBurst(u.side, rhodesTier, getEffectiveAp(u), eventQueue);
          }
        }

        // Warrior of Light on-cast hook (+8 Limit Break gauge when a WoL unit casts)
        if (u.factions.has("wol")) {
          const gauge = getTeamGauge(u.side);
          if (gauge.wolActive && !gauge.wolUsed) {
            gauge.wolGauge = Math.min(
              WOL_LIMIT_BREAK_MAX,
              gauge.wolGauge + WOL_LIMIT_BREAK_PER_CAST,
            );
            if (gauge.wolGauge >= WOL_LIMIT_BREAK_MAX) {
              triggerWolLimitBreak(u.side, frenzyHealMult, eventQueue);
            }
          }
        }
        continue;
      }

      if (!u.targetUid || u.attackCooldown > 0) continue;
      const target = unitByUid.get(u.targetUid);
      if (!target || !target.alive || target.banishTimer > 0 || target.untargetableTimer > 0)
        continue;

      const dist = Math.hypot(target.x - u.x, target.y - u.y);
      if (dist > u.range + 0.18) continue;

      const nightowlBonusAs =
        u.nightowlStacks > 0
          ? u.nightowlStacks * getNightowlPerStack(getTeamTier(u.side, "nightowl"), frenzy)
          : 0;
      const effAs =
        computeAttackSpeed(
          u.baseAttackSpeed,
          u.bonusAttackSpeedPct + nightowlBonusAs + (u.nashorAsTimer > 0 ? u.nashorAsBonus : 0),
        ) * frenzyAsMult;
      u.attackCooldown = 1 / effAs;
      u.lastAttackTick = tick;
      u.basicAttackCount += 1;
      let extraManaGain = 0;
      for (const eqToken of u.effectiveEquipmentIds) {
        for (const ef of getEquipmentEffects(getEquipmentDef(eqToken))) {
          if (ef.kind === "mana_on_attack") extraManaGain += ef.extraMana;
        }
      }
      u.mana = Math.min(u.maxMana, u.mana + u.manaPerAttack + extraManaGain);

      const isMagicAttacker = u.role === "mage" || u.role === "support";
      const baseDmg = isMagicAttacker
        ? getEffectiveAd(u) * 0.35 + getEffectiveAp(u) * 0.85
        : getEffectiveAd(u);
      const dmgType: DamageType = isMagicAttacker ? "magic" : "physical";

      if (u.range >= 2.2) {
        projectiles.push({
          id: nextFxId++,
          side: u.side,
          sourceUid: u.uid,
          fromX: u.x,
          fromY: u.y,
          toX: target.x,
          toY: target.y,
          progress: 0.05,
          color: u.isMihoyoVersionAnswer
            ? "#f472b6"
            : isMagicAttacker
              ? "#c084fc"
              : u.side === "ally"
                ? "#38bdf8"
                : "#fb7185",
        });
        emitVfx({
          vfxId: isMagicAttacker ? "vfx_proj_arcane" : "vfx_proj_bullet",
          sfxKey: isMagicAttacker ? "atk_arcane" : "atk_shot",
          sourceUid: u.uid,
          fromX: u.x,
          fromY: u.y,
          toX: target.x,
          toY: target.y,
          scale: 0.9,
          durationSec: 0.28,
        });
      } else {
        emitVfx({
          vfxId: "vfx_atk_slash",
          sfxKey: "atk_slash",
          sourceUid: u.uid,
          fromX: u.x,
          fromY: u.y,
          toX: target.x,
          toY: target.y,
          scale: 0.95,
          durationSec: 0.25,
        });
      }

      eventQueue.push({
        sourceUid: u.uid,
        sourceSide: u.side,
        targetUid: target.uid,
        baseDamage: baseDmg,
        damageType: dmgType,
        canCrit: true,
        isBasicAttack: true,
        isReflected: false,
      });

      // Mihoyo (6) 「米卫兵爆典」: 「版本答案」 basic attack deals 50% splash damage to enemies within 1 cell of target
      if (u.isMihoyoVersionAnswer && getTeamTier(u.side, "mihoyo") >= 6) {
        const splashTargets = units.filter(
          (e) =>
            e.alive &&
            e.side !== u.side &&
            e.uid !== target.uid &&
            e.banishTimer <= 0 &&
            Math.hypot(e.x - target.x, e.y - target.y) <= MIHOYO_SPLASH_RADIUS,
        );
        for (const st of splashTargets) {
          eventQueue.push({
            sourceUid: u.uid,
            sourceSide: u.side,
            targetUid: st.uid,
            baseDamage: baseDmg * MIHOYO_SPLASH_RATIO,
            damageType: "physical",
            canCrit: true,
            isBasicAttack: false,
            isReflected: true,
            floatingLabel: "爆典溅射",
            floatingColor: "#f472b6",
          });
        }
      }

      // Gunner (2/4/6): every 4th basic attack fires a bonus rapid shot
      const gunnerTier = getTeamTier(u.side, "gunner");
      if (gunnerTier >= 2 && u.factions.has("gunner") && u.basicAttackCount % 4 === 0) {
        const bonusRatio = gunnerTier >= 6 ? 1.3 : gunnerTier >= 4 ? 0.9 : 0.6;
        eventQueue.push({
          sourceUid: u.uid,
          sourceSide: u.side,
          targetUid: target.uid,
          baseDamage: getEffectiveAd(u) * bonusRatio,
          damageType: "physical",
          canCrit: true,
          isBasicAttack: false,
          isReflected: true,
          floatingLabel: "神射连发",
          floatingColor: "#fbbf24",
        });
      }

      for (const eqToken of u.effectiveEquipmentIds) {
        const eq = getEquipmentDef(eqToken);
        for (const ef of getEquipmentEffects(eq)) {
          if (eq?.id === "sunfire_cape" && ef.kind === "burn_on_hit") continue;
          if (ef.kind === "heal_on_attack") {
            const heal = amplifyHealOrShield(
              ef.flatHeal,
              u.healShieldPower,
              frenzyHealMult * (u.woundTimer > 0 ? 1 - u.woundPct : 1),
            );
            u.hp = Math.min(u.maxHp, u.hp + heal);
          } else if (ef.kind === "bonus_true_hit") {
            eventQueue.push({
              sourceUid: u.uid,
              sourceSide: u.side,
              targetUid: target.uid,
              baseDamage: ef.damage,
              damageType: "true",
              canCrit: false,
              isBasicAttack: false,
              isReflected: true,
            });
          } else if (ef.kind === "burn_on_hit") {
            target.burnTimer = Math.max(target.burnTimer, ef.durationSec);
            target.burnDps = Math.max(target.burnDps, ef.dps ?? 0);
            target.burnPctMaxHpPerSec = Math.max(target.burnPctMaxHpPerSec, ef.pctMaxHpPerSec ?? 0);
            if (ef.woundPct) {
              target.woundTimer = Math.max(target.woundTimer, ef.durationSec);
              target.woundPct = Math.max(target.woundPct, ef.woundPct);
            }
            target.burnSourceUid = u.uid;
          } else if (ef.kind === "stacking_as_on_attack") {
            if (!ef.maxStacks || u.guinsooStacks < ef.maxStacks) {
              u.guinsooStacks += 1;
              u.bonusAttackSpeedPct += ef.asPct;
            }
          } else if (ef.kind === "stacking_ad_on_attack") {
            if (ef.adPct >= 0.03) {
              if (u.krakenStacks < ef.maxStacks) u.krakenStacks += 1;
            } else {
              if (u.titanStacks < ef.maxStacks) {
                u.titanStacks += 1;
                if (u.titanStacks === ef.maxStacks) {
                  u.armor += ef.maxStackArmor ?? 0;
                  u.mr += ef.maxStackMr ?? 0;
                }
              }
            }
          } else if (ef.kind === "sunder_on_hit") {
            if (ef.damageType === "physical") {
              target.armorShredTimer = Math.max(target.armorShredTimer, ef.durationSec);
              target.armorShredPct = Math.max(target.armorShredPct, ef.shredPct);
            } else {
              target.magicShredTimer = Math.max(target.magicShredTimer, ef.durationSec);
              target.magicShredPct = Math.max(target.magicShredPct, ef.shredPct);
            }
          }
        }
      }
    }

    // 4. FIFO damage event pipeline
    let queueHead = 0;
    while (queueHead < eventQueue.length) {
      const ev = eventQueue[queueHead++];
      const source = ev.sourceUid ? unitByUid.get(ev.sourceUid) : null;
      const target = unitByUid.get(ev.targetUid);
      if (
        (ev.sourceUid !== null && !source) ||
        !target ||
        !target.alive ||
        target.banishTimer > 0
      ) {
        continue;
      }

      const rawCritChance = source ? source.critChance + (ev.bonusCritChance ?? 0) : 0;
      const critOverflow = Math.max(0, rawCritChance - 1);
      const critRollChance = clamp01(rawCritChance);
      const isCrit = Boolean(source && ev.canCrit && rng.next() < critRollChance);

      let extraCritDmgBonus = critOverflow;
      let highHpAmp = 0;
      let dynamicOmnivamp = 0;
      if (source) {
        if (ev.isSkill && ev.skillNativelyCrits) {
          for (const tok of source.effectiveEquipmentIds) {
            for (const ef of getEquipmentEffects(getEquipmentDef(tok))) {
              if (ef.kind === "spell_crit" && ef.critDmgIfAlreadyCrit) {
                extraCritDmgBonus += ef.critDmgIfAlreadyCrit;
              }
            }
          }
        }
        for (const tok of source.effectiveEquipmentIds) {
          for (const ef of getEquipmentEffects(getEquipmentDef(tok))) {
            if (ef.kind === "high_hp_dmg_amp" && target.hp > target.maxHp * ef.thresholdPct) {
              highHpAmp += ef.dmgAmp;
            } else if (ef.kind === "hand_of_justice" && source.hp < source.maxHp * 0.5) {
              dynamicOmnivamp += 0.12;
            }
          }
        }
        const srcItems =
          source.side === "ally" ? (input.allyItemIds ?? []) : (input.enemyItemIds ?? []);
        for (const itemId of srcItems) {
          const ce = getRogueItemDef(itemId)?.combatEffect;
          if (ce?.kind === "high_hp_dmg_amp" && target.hp > target.maxHp * ce.thresholdPct) {
            highHpAmp += ce.dmgAmp;
          }
        }
      }

      const agentScanMult =
        source &&
        source.factions.has("agent") &&
        target.pulseScannedBy === source.side &&
        getTeamTier(source.side, "agent") >= 2
          ? 1 + AGENT_SCAN_DAMAGE_BONUS
          : 1;

      // Sniper distance bonus (+5%/+9%/+14% per grid cell)
      let sniperMult = 1;
      if (source && source.factions.has("sniper")) {
        const sniperTier = getTeamTier(source.side, "sniper");
        if (sniperTier >= 2) {
          const perCell = sniperTier >= 6 ? 0.14 : sniperTier >= 4 ? 0.09 : 0.05;
          const dist = Math.hypot(target.x - source.x, target.y - source.y);
          sniperMult = 1 + dist * perCell;
        }
      }

      // Nightowl periodic damage bonus
      const nightowlDmgPct =
        source && source.nightowlStacks > 0
          ? source.nightowlStacks *
            getNightowlPerStack(getTeamTier(source.side, "nightowl"), frenzy)
          : 0;

      // Gacha (欧皇赌狗) 1.5x jackpot roll on crits or skill hits
      let gachaJackpotMult = 1;
      if (source && source.factions.has("gacha") && (isCrit || ev.isSkill)) {
        const gachaTier = getTeamTier(source.side, "gacha");
        const chance = gachaTier >= 3 ? 0.85 : gachaTier >= 2 ? 0.5 : gachaTier >= 1 ? 0.25 : 0;
        if (chance > 0 && rng.next() < chance) {
          gachaJackpotMult = 1.5;
          addFloatingText(target.x, target.y - 0.55, "欧皇1.5x!", "#f472b6", 0.75);
        }
      }

      const sourceCritAmp = source ? source.critAmpStacks.reduce((acc, s) => acc + s.dmgPct, 0) : 0;
      const sourceDealtPct = source
        ? source.damageDealtPct + nightowlDmgPct + highHpAmp + sourceCritAmp
        : 0;

      // Aura armor/magic-resist shred from Ionic Spark / Evenshroud + Gargoyle Stoneplate + Steadfast Heart
      let effectiveTargetArmor = target.armor;
      let effectiveTargetMr = target.mr;
      for (const tok of target.effectiveEquipmentIds) {
        for (const ef of getEquipmentEffects(getEquipmentDef(tok))) {
          if (ef.kind === "armor_mr_per_attacker") {
            const extraRes = ef.resistPerTarget * target.attackerCount;
            effectiveTargetArmor += extraRes;
            effectiveTargetMr += extraRes;
          }
        }
      }
      let auraArmorShred = target.armorShredPct;
      let auraMagicShred = target.magicShredPct;
      for (const foe of units) {
        if (!foe.alive || foe.side === target.side || foe.banishTimer > 0) continue;
        for (const tok of foe.effectiveEquipmentIds) {
          for (const ef of getEquipmentEffects(getEquipmentDef(tok))) {
            if (
              ef.kind === "aura_shred" &&
              Math.hypot(foe.x - target.x, foe.y - target.y) <= ef.radius
            ) {
              if (ef.armorShredPct) auraArmorShred = Math.max(auraArmorShred, ef.armorShredPct);
              if (ef.magicShredPct) auraMagicShred = Math.max(auraMagicShred, ef.magicShredPct);
            }
          }
        }
      }
      if (auraArmorShred > 0) effectiveTargetArmor *= 1 - auraArmorShred;
      if (auraMagicShred > 0) effectiveTargetMr *= 1 - auraMagicShred;

      let critDmgTakenMult = 1;
      let healthyTakenMult = 1;
      for (const tok of target.effectiveEquipmentIds) {
        for (const ef of getEquipmentEffects(getEquipmentDef(tok))) {
          if (isCrit && ef.kind === "thorns" && ef.critDmgReductionPct) {
            critDmgTakenMult *= 1 - ef.critDmgReductionPct;
          } else if (ef.kind === "healthy_dmg_reduction") {
            const red =
              target.hp >= target.maxHp * ef.hpThresholdPct
                ? ef.healthyReductionPct
                : ef.baseReductionPct;
            healthyTakenMult *= 1 - red;
          }
        }
      }

      const calc = computeDamage({
        baseDamage: ev.baseDamage,
        damageType: ev.damageType,
        isCrit,
        critDamage: (source?.critDamage ?? BASE_CRIT_DAMAGE) + extraCritDmgBonus,
        targetArmor: effectiveTargetArmor,
        targetMr: effectiveTargetMr,
        armorPenPct: source?.armorPenPct ?? 0,
        armorPenFlat: source?.armorPenFlat ?? 0,
        magicPenPct: source?.magicPenPct ?? 0,
        magicPenFlat: source?.magicPenFlat ?? 0,
        damageDealtMultiplier:
          Math.max(0.15, 1 + sourceDealtPct) *
          agentScanMult *
          sniperMult *
          gachaJackpotMult *
          frenzyDamageMult,
        damageTakenMultiplier:
          Math.max(0.1, 1 + target.damageTakenPct) * critDmgTakenMult * healthyTakenMult,
      });

      const dmg = calc.finalDamage;
      if (dmg <= 0) continue;

      if (source) {
        source.damageDealt += dmg;
        target.lastDamagerUid = source.uid;
      }
      target.damageTaken += dmg;
      target.lastHitTick = tick;
      if (isCrit) {
        if (source) {
          source.lastCritTick = tick;
          for (const tok of source.effectiveEquipmentIds) {
            for (const ef of getEquipmentEffects(getEquipmentDef(tok))) {
              if (ef.kind === "amp_on_crit") {
                const nowSec = tick * DT;
                source.critAmpStacks.push({
                  expiresAtSec: nowSec + ef.durationSec,
                  dmgPct: ef.dmgPct,
                });
                while (source.critAmpStacks.length > ef.maxStacks) {
                  source.critAmpStacks.shift();
                }
              }
            }
          }
        }
        emitVfx({
          vfxId: "vfx_crit_burst",
          sfxKey: "crit_hit",
          fromX: target.x,
          fromY: target.y,
          toX: target.x,
          toY: target.y,
          scale: 1.15,
          durationSec: 0.28,
          followUnitUid: target.uid,
        });
      }

      let remaining = dmg;
      if (target.shield > 0) {
        const absorbed = Math.min(target.shield, remaining);
        target.shield -= absorbed;
        remaining -= absorbed;
      }
      if (remaining > 0) {
        target.hp -= remaining;
      }

      // Equipment threshold shields (Edge of Night / Bloodthirster / Sterak's Gage / Protector's Vow)
      if (target.alive && target.hp > 0) {
        for (const tok of target.effectiveEquipmentIds) {
          for (const ef of getEquipmentEffects(getEquipmentDef(tok))) {
            if (ef.kind !== "threshold_shield") continue;
            const key = Math.round(ef.hpThresholdPct * 1000) + Math.round((ef.adPct ?? 0) * 100);
            if (
              !target.triggeredThresholds.has(key) &&
              target.hp <= target.maxHp * ef.hpThresholdPct
            ) {
              target.triggeredThresholds.add(key);
              const sAmt = amplifyHealOrShield(
                target.maxHp * ef.shieldPctMaxHp,
                target.healShieldPower,
                frenzyHealMult,
              );
              target.shield += sAmt;
              target.shieldTimer = Math.max(target.shieldTimer, ef.shieldDurationSec);
              if (ef.armor) target.armor += ef.armor;
              if (ef.mr) target.mr += ef.mr;
              if (ef.bonusMana) target.mana = Math.min(target.maxMana, target.mana + ef.bonusMana);
              if (ef.untargetableSec) {
                target.untargetableTimer = Math.max(target.untargetableTimer, ef.untargetableSec);
              }
              if (ef.cleanse) {
                target.burnTimer = 0;
                target.woundTimer = 0;
                target.rootTimer = 0;
              }
              addFloatingText(
                target.x,
                target.y - 0.5,
                `护盾 +${Math.round(sAmt)}`,
                "#60a5fa",
                0.9,
              );
            }
          }
        }
      }

      // Lifesteal (basic attacks) & Omnivamp (all non-thorns damage dealt)
      if (source && source.alive && dmg > 0) {
        const vampRate =
          (ev.isBasicAttack ? Math.max(0, source.lifesteal) : 0) +
          (!ev.isThorns ? Math.max(0, source.omnivamp + dynamicOmnivamp) : 0);
        if (vampRate > 0) {
          const woundMult = source.woundTimer > 0 ? 1 - source.woundPct : 1;
          const heal = amplifyHealOrShield(
            dmg * vampRate,
            source.healShieldPower,
            frenzyHealMult * woundMult,
          );
          source.hp = Math.min(source.maxHp, source.hp + heal);
        }
      }

      if (ev.floatingLabel) {
        addFloatingText(
          target.x + (rng.next() - 0.5) * 0.25,
          target.y - 0.35,
          `${ev.floatingLabel} -${Math.round(dmg)}`,
          ev.floatingColor ?? "#fde047",
          0.85,
        );
      } else if (ev.isBasicAttack && dmg >= 10) {
        const color =
          ev.damageType === "true"
            ? "#f8fafc"
            : isCrit
              ? "#fde047"
              : ev.damageType === "magic"
                ? "#d8b4fe"
                : "#fca5a5";
        addFloatingText(
          target.x + (rng.next() - 0.5) * 0.25,
          target.y - 0.25,
          `${isCrit ? "CRIT! " : ""}${Math.round(dmg)}`,
          color,
          0.55,
        );
      }

      if (target.manaOnHit > 0 && target.hp > 0 && ev.isBasicAttack) {
        target.mana = Math.min(target.maxMana, target.mana + target.manaOnHit);
      }

      if (
        source &&
        ev.isBasicAttack &&
        !ev.isReflected &&
        source.alive &&
        source.banishTimer <= 0
      ) {
        for (const eqToken of target.effectiveEquipmentIds) {
          for (const ef of getEquipmentEffects(getEquipmentDef(eqToken))) {
            if (ef.kind === "thorns") {
              eventQueue.push({
                sourceUid: target.uid,
                sourceSide: target.side,
                targetUid: source.uid,
                baseDamage: ef.damage,
                damageType: "magic",
                canCrit: false,
                isBasicAttack: false,
                isReflected: true,
                isThorns: true,
              });
            }
          }
        }
      }
    }

    // 5. Tarkov (6+) Insurance Extract (prevents first lethal hit once per Tarkov unit)
    for (const u of units) {
      if (
        u.alive &&
        u.hp <= 0 &&
        u.factions.has("tarkov") &&
        !u.tarkovInsuranceUsed &&
        getTeamTier(u.side, "tarkov") >= 6
      ) {
        u.tarkovInsuranceUsed = true;
        const heal = amplifyHealOrShield(u.maxHp * 0.35, u.healShieldPower, frenzyHealMult);
        u.hp = Math.max(1, heal);
        u.shield += amplifyHealOrShield(u.maxHp * 0.15, u.healShieldPower, frenzyHealMult);
        u.shieldTimer = Math.max(u.shieldTimer, 3);
        u.rootTimer = 0;
        u.burnTimer = 0;
        addFloatingText(u.x, u.y - 0.45, "保险撤离!", "#84cc16", 1.1);
        emitVfx({
          vfxId: "vfx_tarkov_insurance",
          sfxKey: "tarkov_insurance",
          fromX: u.x,
          fromY: u.y,
          toX: u.x,
          toY: u.y,
          scale: 1.25,
          durationSec: 0.45,
          followUnitUid: u.uid,
        });
        pushHighlight(
          `${u.side === "ally" ? "我方" : "敌方"}塔科夫(${getTeamTier(u.side, "tarkov")})：【${u.name}】触发保险撤离免死！`,
        );
      }
    }

    // 6. Batch death check & deathrattles + Tarkov loot drops
    const newlyDead = units.filter((u) => u.alive && u.hp <= 0);
    if (newlyDead.length > 0) {
      for (const dead of newlyDead) {
        dead.alive = false;
        dead.deathTick = tick;
        dead.hp = 0;
        dead.shield = 0;
        dead.banishTimer = 0;
        dead.rootTimer = 0;
        emitVfx({
          vfxId: "vfx_unit_death",
          sfxKey: "unit_death",
          fromX: dead.x,
          fromY: dead.y,
          toX: dead.x,
          toY: dead.y,
          scale: 1.2,
          durationSec: 0.45,
        });
        if (dead.pulseScannedBy) {
          const scannerGauge = getTeamGauge(dead.pulseScannedBy);
          if (scannerGauge.agentMarkedUid === dead.uid) {
            scannerGauge.agentMarkedUid = null;
          }
          dead.pulseScannedBy = null;
        }
        if (dead.lastDamagerUid) {
          const killer = unitByUid.get(dead.lastDamagerUid);
          if (killer) killer.kills += 1;
        }
        // Tarkov (2+) loot drop on enemy death
        const victorSide: TeamSide = dead.side === "ally" ? "enemy" : "ally";
        const victorTarkovTier = getTeamTier(victorSide, "tarkov");
        if (victorTarkovTier >= 2 && !dead.isSummon) {
          const dropChance =
            victorTarkovTier >= 8
              ? 1.0
              : victorTarkovTier >= 6
                ? 0.8
                : victorTarkovTier >= 4
                  ? 0.6
                  : 0.35;
          if (rng.next() < dropChance) {
            getTeamGauge(victorSide).tarkovLootCount += 1;
            addFloatingText(dead.x, dead.y - 0.3, "战利品箱+1", "#a3e635", 0.9);
          }
        }
      }
      for (const dead of newlyDead) {
        triggerUesugiDeathrattle(dead, frenzyHealMult);
        // Will-o-Wisp (鬼火): when an enemy unit dies, deals 12% of its maxHp as magic damage to nearby enemies within 1.5 cells
        const slayerSide: TeamSide = dead.side === "ally" ? "enemy" : "ally";
        const slayerItems =
          slayerSide === "ally" ? (input.allyItemIds ?? []) : (input.enemyItemIds ?? []);
        let wispPct = 0;
        let wispRadius = 1.5;
        for (const itemId of slayerItems) {
          const ce = getRogueItemDef(itemId)?.combatEffect;
          if (ce?.kind === "will_o_wisp") {
            wispPct += ce.pctMaxHp;
            wispRadius = Math.max(wispRadius, ce.radius);
          }
        }
        if (wispPct > 0 && !dead.isSummon) {
          const burstDmg = dead.maxHp * wispPct;
          const nearbyFoes = units.filter(
            (e) =>
              e.alive &&
              e.side === dead.side &&
              e.banishTimer <= 0 &&
              Math.hypot(e.x - dead.x, e.y - dead.y) <= wispRadius,
          );
          for (const foe of nearbyFoes) {
            eventQueue.push({
              sourceUid: null,
              sourceSide: slayerSide,
              targetUid: foe.uid,
              baseDamage: burstDmg,
              damageType: "magic",
              canCrit: false,
              isBasicAttack: false,
              isReflected: true,
              floatingLabel: "鬼火",
              floatingColor: "#34d399",
            });
          }
        }
      }
      // Execute immediately so Will-o-Wisp triggers resolve even on the final kill tick
      let postDeathHead = 0;
      while (postDeathHead < eventQueue.length) {
        const ev = eventQueue[postDeathHead++];
        const target = unitByUid.get(ev.targetUid);
        if (!target || !target.alive || target.banishTimer > 0) continue;
        const calc = computeDamage({
          baseDamage: ev.baseDamage,
          damageType: ev.damageType,
          isCrit: false,
          critDamage: BASE_CRIT_DAMAGE,
          targetArmor: target.armor,
          targetMr: target.mr,
          armorPenPct: 0,
          armorPenFlat: 0,
          magicPenPct: 0,
          magicPenFlat: 0,
          damageDealtMultiplier: frenzyDamageMult,
          damageTakenMultiplier: Math.max(0.1, 1 + target.damageTakenPct),
        });
        const dmg = calc.finalDamage;
        if (dmg <= 0) continue;
        target.damageTaken += dmg;
        let rem = dmg;
        if (target.shield > 0) {
          const absorbed = Math.min(target.shield, rem);
          target.shield -= absorbed;
          rem -= absorbed;
        }
        if (rem > 0) target.hp -= rem;
        if (ev.floatingLabel) {
          addFloatingText(
            target.x,
            target.y - 0.35,
            `${ev.floatingLabel} -${Math.round(dmg)}`,
            ev.floatingColor ?? "#34d399",
            0.85,
          );
        }
        if (target.hp <= 0) {
          target.alive = false;
          target.hp = 0;
          target.shield = 0;
          target.deathTick = tick;
        }
      }
      checkEarlyPrisonRelease();
    }

    // 7. Victory / timeout adjudication
    const allyAlive = units.some((u) => u.side === "ally" && u.alive);
    const enemyAlive = units.some((u) => u.side === "enemy" && u.alive);
    if (!allyAlive && !enemyAlive) {
      finalizeResult("draw");
      return false;
    }
    if (!enemyAlive) {
      finalizeResult("ally");
      return false;
    }
    if (!allyAlive) {
      finalizeResult("enemy");
      return false;
    }
    if (tick >= MAX_TICKS) {
      pushHighlight("狂暴 30 秒仍未分胜负，判定平局（玩家不扣血，连胜/连败保持不变）。");
      finalizeResult("draw");
      return false;
    }

    return true;
  };

  const runToEnd = (): BattleResult => {
    while (!finished) {
      step();
    }
    return cachedResult!;
  };

  return {
    step,
    runToEnd,
    isFinished: () => finished,
    getResult: () => cachedResult,
    getRenderSnapshot: () => ({
      tick,
      timeSec: tick * DT,
      frenzy,
      finished,
      winner,
      units,
      projectiles,
      floatingTexts,
      vfxEvents,
      ironAuraCells,
      allyTraitCounts,
      enemyTraitCounts,
      allyGauge: { ...allyGauge },
      enemyGauge: { ...enemyGauge },
      highlights,
    }),
  };
}

export function simulateBattleToEnd(input: CombatSimulationInput): BattleResult {
  return createCombatSimulation(input).runToEnd();
}
