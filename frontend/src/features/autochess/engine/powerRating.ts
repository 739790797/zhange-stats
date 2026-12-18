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
  AGENT_HIVE_HEAL_PCT,
  AGENT_SCAN_DAMAGE_BONUS,
  MIHOYO_SPLASH_RATIO,
  MIHOYO_XIAO_AD_PER_STACK,
  MIHOYO_XIAO_MAX_STACKS,
  RHODES_AP_MAX_STACKS,
  RHODES_AP_STACK_PCT,
  RHODES_ORIGINIUM_BURST_AP_RATIO,
  RHODES_ORIGINIUM_CAST_THRESHOLD,
  UESUGI_TIER2_RATIO,
  UESUGI_TIER4_RATIO,
  UESUGI_TIER6_RATIO,
  computeBoardTraitCounts,
  selectVersionAnswer,
} from "@/features/autochess/engine/combat";
import {
  BASE_CRIT_DAMAGE,
  clamp01,
  computeAttackSpeed,
  resistanceDamageMultiplier,
} from "@/features/autochess/engine/formulas";
import {
  DEFAULT_FALLBACK_SKILL,
  MECHA_TURRET_SKILL,
  resolveSkillSpecForStar,
} from "@/features/autochess/engine/skillScaling";
import type {
  BaseUnitStats,
  BoardUnitInstance,
  CombatContext,
  FactionId,
  RoleId,
  RunState,
  StatModifier,
  TraitId,
  UnitCost,
  UnitPermanentBuffs,
  UnitSkillSpec,
  UnitStar,
} from "@/features/autochess/engine/types";

const REF_RESIST = 42;
const REF_MITIGATION = resistanceDamageMultiplier(REF_RESIST);
const CANONICAL_FIGHT_SEC = 14;
const POWER_SCALE = 0.92;

const DEFAULT_STATS: BaseUnitStats = {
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

export interface CombatPowerInput {
  board: readonly BoardUnitInstance[];
  activeItemIds?: readonly string[];
  context?: Partial<CombatContext> | null;
  /** True only for legacy mirror snapshots lacking an explicit freeMarketMod. */
  useMirrorMarketFallback?: boolean;
}

export interface UnitPowerAssessment {
  uid: string;
  unitId: string;
  name: string;
  role: RoleId;
  ehp: number;
  edps: number;
  power: number;
}

export interface CombatPowerBreakdown {
  /** Bare board units (base stats, star, constellation, growthStacks). */
  units: number;
  /** Marginal power gain from equipment and signature weapon constellations. */
  equipment: number;
  /** Marginal power gain from active traits (stats, summons, passives & synergy mechanics). */
  traits: number;
  /** Marginal power change from passive roguelike items, Free Market positions & next-battle buffs. */
  itemsAndContext: number;
}

export interface TeamCombatPowerEvaluation {
  versionAnswerUid: string | null;
  /** Deterministic non-negative integer rating used for matchmaking and display. */
  total: number;
  /** Effective survivability pool (HP + shields + resistance mitigation + sustain). */
  totalEhp: number;
  /** Effective sustained + burst DPS (basic attacks + skills + trait bursts). */
  totalEdps: number;
  /** Positioning and frontline-coverage multiplier. */
  formationFactor: number;
  /** Additive attribution breakdown whose fields sum to `total`. */
  breakdown: CombatPowerBreakdown;
  /** Per-unit combat assessment (including Mecha Turret summon when active). */
  unitPowers: readonly UnitPowerAssessment[];
}

interface EvaluatedUnit {
  uid: string;
  unitId: string;
  name: string;
  cost: UnitCost;
  role: RoleId;
  col: number;
  row: number;
  factions: Set<FactionId>;
  skill: UnitSkillSpec;
  isSummon: boolean;
  maxHp: number;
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
  maxMana: number;
  startMana: number;
  manaPerAttack: number;
  manaOnHit: number;
  damageDealtPct: number;
  damageTakenPct: number;
  equipmentIds: readonly string[];
  isVersionAnswer: boolean;
  buffs?: UnitPermanentBuffs;
}

function applyModifier(unit: EvaluatedUnit, mod: StatModifier): void {
  if (mod.maxHp) unit.maxHp += mod.maxHp;
  if (mod.maxHpPct) unit.maxHp += unit.maxHp * mod.maxHpPct;
  if (mod.ad) unit.ad += mod.ad;
  if (mod.adPct) unit.ad *= 1 + mod.adPct;
  if (mod.ap) unit.ap += mod.ap;
  if (mod.apPct) unit.ap *= 1 + mod.apPct;
  if (mod.attackSpeedPct) unit.bonusAttackSpeedPct += mod.attackSpeedPct;
  if (mod.critChance) unit.critChance += mod.critChance;
  if (mod.critDamage) unit.critDamage += mod.critDamage;
  if (mod.armor) unit.armor += mod.armor;
  if (mod.armorPct) unit.armor *= 1 + mod.armorPct;
  if (mod.mr) unit.mr += mod.mr;
  if (mod.mrPct) unit.mr *= 1 + mod.mrPct;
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
  if (mod.startMana) unit.startMana = Math.min(unit.maxMana, unit.startMana + mod.startMana);
}

function buildEvaluatedUnit(
  inst: BoardUnitInstance,
  teamMods: readonly StatModifier[],
  includeEquipment: boolean,
  mihoyoVirtualConstellation = 0,
): EvaluatedUnit {
  const def = getUnitDef(inst.unitId);
  const starMult = inst.customStats ? 1.0 : starStatMultiplier(inst.star);
  const base = inst.customStats ?? def?.stats ?? DEFAULT_STATS;
  const col = Math.max(1, Math.min(5, Math.round(inst.col)));
  const growthStacks = Math.max(0, Math.floor(inst.growthStacks ?? 0));

  const factions = new Set<FactionId>();
  const baseFactions: readonly FactionId[] =
    inst.customFactions && inst.customFactions.length > 0
      ? inst.customFactions
      : inst.customFaction
        ? [inst.customFaction]
        : (def?.factions ?? (def?.faction ? [def.faction] : []));
  for (const f of baseFactions) factions.add(f);
  const baseConstellation = Math.max(0, Math.min(6, Math.floor(inst.constellation ?? 0)));
  const constellation = factions.has("mihoyo")
    ? Math.max(0, Math.min(6, baseConstellation + mihoyoVirtualConstellation))
    : baseConstellation;

  let maxHp = Math.round(base.maxHp * starMult);
  let ad = base.ad * starMult;
  if (def?.growthKind === "hp_per_round" && growthStacks > 0) {
    maxHp += growthStacks * 25;
  } else if (def?.growthKind === "ad_per_kill" && growthStacks > 0) {
    ad += growthStacks * 4;
  } else if (def?.growthKind === "ad_per_round" && growthStacks > 0) {
    ad += growthStacks * 3;
  }

  const unit: EvaluatedUnit = {
    uid: inst.uid,
    unitId: inst.unitId,
    name: formatUnitDisplayName(inst.customName ?? def?.name ?? inst.unitId, constellation),
    cost: inst.customCost ?? def?.cost ?? 1,
    role: inst.customRole ?? def?.role ?? "warrior",
    col,
    row: inst.row,
    factions,
    skill: resolveSkillSpecForStar(def?.skill ?? DEFAULT_FALLBACK_SKILL, inst.star),
    isSummon: false,
    maxHp,
    ad,
    ap: base.ap * starMult,
    baseAttackSpeed: base.attackSpeed,
    bonusAttackSpeedPct: 0,
    critChance: base.critChance,
    critDamage: base.critDamage,
    armor: base.armor,
    mr: base.mr,
    armorPenFlat: base.armorPenFlat,
    armorPenPct: base.armorPenPct,
    magicPenFlat: base.magicPenFlat,
    magicPenPct: base.magicPenPct,
    tenacity: base.tenacity,
    healShieldPower: base.healShieldPower,
    lifesteal: base.lifesteal,
    omnivamp: base.omnivamp,
    range: base.range,
    moveSpeed: base.moveSpeed,
    maxMana: base.maxMana,
    startMana: base.startMana,
    manaPerAttack: base.manaPerAttack,
    manaOnHit: base.manaOnHit,
    damageDealtPct: 0,
    damageTakenPct: 0,
    equipmentIds: includeEquipment ? inst.equipmentIds : [],
    isVersionAnswer: false,
    buffs: inst.buffs,
  };

  if (constellation > 0) {
    applyModifier(unit, getConstellationStatModifier(constellation));
  }

  if (includeEquipment) {
    for (const eqToken of inst.equipmentIds) {
      const eq = getEquipmentDef(eqToken);
      if (!eq) continue;
      if (eq.grantsFaction) unit.factions.add(eq.grantsFaction);
      applyModifier(unit, eq.stats);
      for (const ef of getEquipmentEffects(eq)) {
        if (ef.kind === "adaptive_helm") {
          if (col >= 4) {
            applyModifier(unit, { armor: 35, mr: 35 });
            unit.manaOnHit += 2;
          } else {
            applyModifier(unit, { ap: 25, attackSpeedPct: 0.15 });
          }
        } else if (ef.kind === "aura_shred" && (ef.armor || ef.mr)) {
          applyModifier(unit, { armor: ef.armor, mr: ef.mr });
        } else if (ef.kind === "thiefs_gloves" && THIEFS_GLOVES_ELIGIBLE_IDS.length > 0) {
          // Expected value of 2 random completed items (approx +350 maxHp, +25 AD, +25 AP, +20% AS, +25 armor/mr)
          applyModifier(unit, {
            maxHp: 350,
            ad: 25,
            ap: 25,
            attackSpeedPct: 0.2,
            armor: 25,
            mr: 25,
          });
        }
      }
      const { constellation: eqConst } = parseEquipmentToken(eqToken);
      if (eq.kind === "signature" && eqConst > 0) {
        applyModifier(unit, getConstellationStatModifier(eqConst));
      }
    }
  }

  if (inst.buffs) {
    const b = inst.buffs;
    applyModifier(unit, {
      adPct: b.adPct,
      apPct: b.apPct,
      maxHpPct: b.maxHpPct,
      critChance: b.critChance,
      critDamage: b.critDamage,
      armorPenPct: b.armorPenPct,
      magicPenPct: b.magicPenPct,
    });
  }

  const preTeamMaxHp = unit.maxHp;
  const preTeamAd = unit.ad;
  const preTeamAp = unit.ap;

  for (const mod of teamMods) {
    applyModifier(unit, mod);
  }

  unit.maxHp = Math.max(Math.max(1, Math.round(preTeamMaxHp * 0.35)), Math.round(unit.maxHp));
  unit.ad = Math.max(preTeamAd * 0.3, unit.ad);
  unit.ap = Math.max(preTeamAp * 0.3, unit.ap);
  unit.armor = Math.max(-45, unit.armor);
  unit.mr = Math.max(-45, unit.mr);
  unit.damageDealtPct = Math.max(-0.5, unit.damageDealtPct);
  return unit;
}

function buildMechaTurret(mechaTier: number): EvaluatedUnit {
  const hp = mechaTier >= 3 ? 1900 : mechaTier >= 2 ? 1250 : 780;
  const ad = mechaTier >= 3 ? 145 : mechaTier >= 2 ? 98 : 66;
  const resist = mechaTier >= 3 ? 65 : mechaTier >= 2 ? 45 : 30;
  const mkLabel = mechaTier >= 3 ? "Mk.III" : mechaTier >= 2 ? "Mk.II" : "Mk.I";
  const turretStar: UnitStar = mechaTier >= 3 ? 3 : mechaTier >= 2 ? 2 : 1;
  return {
    uid: "mecha_turret",
    unitId: "mecha_turret",
    name: `机甲炮台 ${mkLabel}`,
    cost: 5,
    role: "marksman",
    col: 5,
    row: 3,
    factions: new Set<FactionId>(["mecha"]),
    skill: resolveSkillSpecForStar(MECHA_TURRET_SKILL, turretStar),
    isSummon: true,
    maxHp: hp,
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
    maxMana: 100,
    startMana: 40,
    manaPerAttack: 12,
    manaOnHit: 5,
    damageDealtPct: 0,
    damageTakenPct: 0,
    equipmentIds: [],
    isVersionAnswer: false,
  };
}

function aoeTargetFactor(radius: number): number {
  return Math.min(3.8, 1 + Math.max(0, radius - 0.65) * 1.45);
}

function penMultiplier(penPct: number, penFlat: number): number {
  const effResist = Math.max(-45, REF_RESIST * (1 - clamp01(penPct)) - Math.max(0, penFlat));
  return resistanceDamageMultiplier(effResist) / REF_MITIGATION;
}

function resistEhpMultiplier(armor: number, mr: number): number {
  const mixedMit = 0.6 * resistanceDamageMultiplier(armor) + 0.4 * resistanceDamageMultiplier(mr);
  return 1 / Math.max(0.15, mixedMit);
}

/**
 * Expected Lanchester alive-stat multiplier for Uesugi recursive deathrattle chains.
 * Compares total active team stats across sequential deaths (baseline n..1) against
 * a Uesugi chain where each fallen ally transfers `ratio` of its stats to the next heir.
 */
function uesugiCascadeStats(
  uesugiCount: number,
  tier: number,
  avgEquipCount: number,
): {
  statMult: number;
  healEhpPct: number;
  equipTransferBonus: number;
} {
  if (tier < 2 || uesugiCount < 2) {
    return { statMult: 1, healEhpPct: 0, equipTransferBonus: 0 };
  }
  const ratio =
    tier >= 6 ? UESUGI_TIER6_RATIO : tier >= 4 ? UESUGI_TIER4_RATIO : UESUGI_TIER2_RATIO;

  const baselineSum = (uesugiCount * (uesugiCount + 1)) / 2;
  let uesugiAliveSum = 0;
  let chain = 1;
  for (let k = 0; k < uesugiCount; k += 1) {
    const remainingNonHeir = uesugiCount - 1 - k;
    uesugiAliveSum += remainingNonHeir + chain;
    chain = 1 + chain * ratio;
  }
  const rawGain = uesugiAliveSum / Math.max(1, baselineSum) - 1;
  const statMult = 1 + rawGain * 0.78;
  const healEhpPct = tier >= 4 ? ((uesugiCount - 1) / uesugiCount) * 0.2 : 0;
  const equipTransferBonus =
    tier >= 6 && avgEquipCount > 0
      ? Math.min(0.18, avgEquipCount * 0.025 * Math.min(uesugiCount - 1, 5))
      : 0;
  return { statMult, healEhpPct, equipTransferBonus };
}

interface InternalEvalOptions {
  includeEquipment: boolean;
  includeTraits: boolean;
  includeItemsAndContext: boolean;
}

function evaluateCore(
  input: CombatPowerInput,
  opts: InternalEvalOptions,
): {
  total: number;
  totalEhp: number;
  totalEdps: number;
  formationFactor: number;
  unitPowers: UnitPowerAssessment[];
  versionAnswerUid: string | null;
} {
  if (input.board.length === 0) {
    return {
      total: 0,
      totalEhp: 0,
      totalEdps: 0,
      formationFactor: 1,
      unitPowers: [],
      versionAnswerUid: null,
    };
  }

  const itemIds = opts.includeItemsAndContext ? (input.activeItemIds ?? []) : [];
  const context = opts.includeItemsAndContext ? input.context : null;

  const traitCounts = opts.includeTraits
    ? computeBoardTraitCounts(
        opts.includeEquipment ? input.board : input.board.map((u) => ({ ...u, equipmentIds: [] })),
        itemIds,
      )
    : null;

  const tiers = Object.fromEntries(
    ALL_TRAIT_IDS.map((t) => [t, traitCounts ? getActiveTraitTier(t, traitCounts[t]) : 0]),
  ) as Record<TraitId, number>;

  let mihoyoVirtualConstellation = 0;
  let itemStartShieldPct = 0;
  let itemHighHpAmp = 0;
  let itemWispPct = 0;
  const teamMods: StatModifier[] = [];
  if (opts.includeItemsAndContext) {
    for (const id of itemIds) {
      const def = getRogueItemDef(id);
      if (!def) continue;
      if (def.trigger === "passive" && def.teamStats) {
        teamMods.push(def.teamStats);
      }
      if (def.runEffect?.mihoyoVirtualConstellation) {
        mihoyoVirtualConstellation += def.runEffect.mihoyoVirtualConstellation;
      }
      if (def.combatEffect?.kind === "piggy_bank") {
        const stacks = Math.floor(Math.max(0, context?.gold ?? 0) / 10);
        const dmg = Math.min(def.combatEffect.maxDmgPct, stacks * def.combatEffect.dmgPer10Gold);
        if (dmg > 0) teamMods.push({ damageDealtPct: dmg });
      } else if (def.combatEffect?.kind === "start_shield") {
        itemStartShieldPct += def.combatEffect.shieldPctMaxHp;
      } else if (def.combatEffect?.kind === "high_hp_dmg_amp") {
        itemHighHpAmp += def.combatEffect.dmgAmp * 0.28;
      } else if (def.combatEffect?.kind === "will_o_wisp") {
        itemWispPct += def.combatEffect.pctMaxHp;
      }
    }
    if (context?.extraBuffs) {
      teamMods.push(...context.extraBuffs);
    }
  }

  if (opts.includeTraits) {
    if (tiers.rhodes >= 2) {
      const mod: StatModifier = { startMana: 15 };
      if (tiers.rhodes >= 4) mod.attackSpeedPct = 0.1;
      if (tiers.rhodes >= 6) mod.apPct = 0.2;
      if (tiers.rhodes >= 10) mod.damageDealtPct = 0.3;
      teamMods.push(mod);
    }
    if (tiers.chief >= 1) {
      const tenacity = tiers.chief >= 3 ? 0.45 : tiers.chief >= 2 ? 0.3 : 0.15;
      teamMods.push({ tenacity });
    }
    if (opts.includeItemsAndContext && tiers.free_market >= 2) {
      const fmMod =
        context?.freeMarketMod !== undefined
          ? context.freeMarketMod
          : input.useMirrorMarketFallback
            ? buildFreeMarketMirrorFallbackModifier(tiers.free_market)
            : null;
      if (fmMod) teamMods.push(fmMod);
    }
  }

  const units: EvaluatedUnit[] = input.board.map((inst) =>
    buildEvaluatedUnit(inst, teamMods, opts.includeEquipment, mihoyoVirtualConstellation),
  );

  if (opts.includeItemsAndContext) {
    for (const itemId of itemIds) {
      const ce = getRogueItemDef(itemId)?.combatEffect;
      if (ce?.kind === "rookie_camp") {
        for (const u of units) {
          if (u.cost < ce.maxCostExclusive) {
            applyModifier(u, { maxHp: ce.maxHpBonus });
          }
        }
      }
    }
  }

  // Iron Discipline 3x3 aura (+20 armor & mr per stack)
  for (const bearer of units) {
    const stacks = bearer.buffs?.ironDiscipline ?? 0;
    if (stacks <= 0) continue;
    for (const ally of units) {
      if (Math.abs(ally.col - bearer.col) <= 1 && Math.abs(ally.row - bearer.row) <= 1) {
        applyModifier(ally, { armor: 20 * stacks, mr: 20 * stacks });
      }
    }
  }

  if (opts.includeTraits) {
    for (const u of units) {
      if (tiers.mihoyo >= 2 && u.factions.has("mihoyo")) {
        applyModifier(u, { armorPct: 0.1, mrPct: 0.1 });
      }
      if (tiers.mihoyo >= 4 && u.factions.has("mihoyo")) {
        applyModifier(u, { adPct: 0.1 });
      }
      if (tiers.tarkov >= 4 && u.factions.has("tarkov")) {
        applyModifier(u, { armorPenPct: 0.15 });
      }
      if (tiers.tarkov >= 8 && u.factions.has("tarkov")) {
        applyModifier(u, { damageDealtPct: 0.25 });
      }
      if (tiers.guardian >= 2 && u.factions.has("guardian")) {
        const resist = tiers.guardian >= 6 ? 80 : tiers.guardian >= 4 ? 45 : 20;
        const hpPct = tiers.guardian >= 6 ? 0.38 : tiers.guardian >= 4 ? 0.24 : 0.12;
        applyModifier(u, { armor: resist, mr: resist, maxHpPct: hpPct });
      }
      if (tiers.brawler >= 2 && u.factions.has("brawler")) {
        const adPct = tiers.brawler >= 6 ? 0.42 : tiers.brawler >= 4 ? 0.25 : 0.12;
        const lifesteal = tiers.brawler >= 6 ? 0.28 : tiers.brawler >= 4 ? 0.18 : 0.1;
        applyModifier(u, { adPct, lifesteal });
      }
      if (tiers.vanguard >= 2 && u.factions.has("vanguard")) {
        const ms = tiers.vanguard >= 6 ? 0.45 : tiers.vanguard >= 4 ? 0.28 : 0.15;
        const dmg = tiers.vanguard >= 6 ? 0.4 : tiers.vanguard >= 4 ? 0.24 : 0.12;
        const mana = tiers.vanguard >= 6 ? 45 : tiers.vanguard >= 4 ? 30 : 15;
        applyModifier(u, { moveSpeedPct: ms, damageDealtPct: dmg, startMana: mana });
      }
      if (tiers.sniper >= 2 && u.factions.has("sniper")) {
        const range = tiers.sniper >= 6 ? 2.0 : tiers.sniper >= 4 ? 1.2 : 0.6;
        applyModifier(u, { range });
      }
      if (tiers.gunner >= 2 && u.factions.has("gunner")) {
        const as = tiers.gunner >= 6 ? 0.55 : tiers.gunner >= 4 ? 0.3 : 0.15;
        applyModifier(u, { attackSpeedPct: as });
      }
      if (tiers.arcanist >= 2 && u.factions.has("arcanist")) {
        const apPct = tiers.arcanist >= 6 ? 0.8 : tiers.arcanist >= 4 ? 0.45 : 0.2;
        const mpen = tiers.arcanist >= 6 ? 0.45 : tiers.arcanist >= 4 ? 0.28 : 0.15;
        applyModifier(u, { apPct, magicPenPct: mpen });
      }
      if (tiers.shadow >= 2 && u.factions.has("shadow")) {
        const cc = tiers.shadow >= 6 ? 0.5 : tiers.shadow >= 4 ? 0.3 : 0.15;
        const cd = tiers.shadow >= 6 ? 0.95 : tiers.shadow >= 4 ? 0.55 : 0.25;
        applyModifier(u, { critChance: cc, critDamage: cd });
      }
      if (tiers.medic >= 2 && u.factions.has("medic")) {
        const hsp = tiers.medic >= 6 ? 0.8 : tiers.medic >= 4 ? 0.45 : 0.2;
        applyModifier(u, { healShieldPower: hsp });
      }
      if (tiers.mecha >= 1 && u.factions.has("mecha")) {
        const resist = tiers.mecha >= 3 ? 70 : tiers.mecha >= 2 ? 40 : 20;
        const as = tiers.mecha >= 3 ? 0.5 : tiers.mecha >= 2 ? 0.3 : 0.15;
        applyModifier(u, { armor: resist, mr: resist, attackSpeedPct: as });
      }
      u.maxHp = Math.max(1, Math.round(u.maxHp));
    }

    if (tiers.mecha >= 1) {
      units.push(buildMechaTurret(tiers.mecha));
    }

    if (tiers.mihoyo >= 4) {
      const mihoyoUnits = units.filter((u) => !u.isSummon && u.factions.has("mihoyo"));
      const chosen = selectVersionAnswer(
        mihoyoUnits,
        context?.versionAnswerUid,
        (u) => u.uid,
        (a, b) => b.col - a.col || a.row - b.row,
      );
      if (chosen) {
        chosen.isVersionAnswer = true;
        applyModifier(chosen, { adPct: 0.2 });
      }
    }
  }

  for (const u of units) {
    if (u.critChance > 1) {
      u.critDamage += u.critChance - 1;
      u.critChance = 1;
    } else {
      u.critChance = clamp01(u.critChance);
    }
  }

  // Uesugi cascade statistics across living Uesugi units
  const uesugiUnits = units.filter((u) => u.factions.has("uesugi"));
  const avgUesugiEquip =
    uesugiUnits.length > 0
      ? uesugiUnits.reduce((acc, u) => acc + u.equipmentIds.length, 0) / uesugiUnits.length
      : 0;
  const uesugiCascade = uesugiCascadeStats(uesugiUnits.length, tiers.uesugi, avgUesugiEquip);
  const mihoyoHelpers = units.filter(
    (u) => !u.isSummon && u.factions.has("mihoyo") && !u.isVersionAnswer,
  ).length;

  // Frontline coverage & positioning factor
  const hasFrontline = units.some((u) => (u.role === "tank" || u.role === "warrior") && u.col >= 4);
  const hasBackline = units.some(
    (u) => u.role === "marksman" || u.role === "mage" || u.role === "support",
  );
  let mispositionedCount = 0;
  for (const u of units) {
    if (u.isSummon) continue;
    if ((u.role === "marksman" || u.role === "mage" || u.role === "support") && u.col >= 5) {
      mispositionedCount += 1;
    } else if ((u.role === "tank" || u.role === "warrior") && u.col <= 2) {
      mispositionedCount += 1;
    } else if (u.role === "assassin" && u.col >= 5) {
      mispositionedCount += 0.8;
    }
  }
  const misposRatio = mispositionedCount / Math.max(1, units.length);
  const synergyCoverBonus = hasFrontline && hasBackline ? 1.03 : 1.0;
  const formationFactor = Math.max(0.86, synergyCoverBonus - misposRatio * 0.14);

  let teamEhp = 0;
  let teamEdps = 0;
  let teamSupportSustainRaw = 0;
  let totalTeamCastsPerSec = 0;
  let sumResistMult = 0;
  let sumTeamAp = 0;
  let sumWolAp = 0;
  let sumMaxHp = 0;
  let sumHspWeightedHp = 0;
  const unitPowers: UnitPowerAssessment[] = [];

  const teamSize = units.length;
  const nightowlPerStack =
    tiers.nightowl >= 3 ? 0.2 : tiers.nightowl >= 2 ? 0.12 : tiers.nightowl >= 1 ? 0.06 : 0;
  const avgNightowlStacks = tiers.nightowl >= 1 ? 1.8 : 0;

  for (const u of units) {
    const isUesugiMember = tiers.uesugi >= 2 && u.factions.has("uesugi");
    const uesugiStatMult = isUesugiMember ? uesugiCascade.statMult : 1;

    // Effective armor/mr (with Uesugi cascade on Armor/MR)
    const effArmor = u.armor >= 0 ? u.armor * uesugiStatMult : u.armor;
    const effMr = u.mr >= 0 ? u.mr * uesugiStatMult : u.mr;
    const rMult = resistEhpMultiplier(effArmor, effMr);
    const hspMult = 1 + Math.max(0, u.healShieldPower);
    sumMaxHp += u.maxHp;
    sumHspWeightedHp += u.maxHp * hspMult;

    // Equipment passive aggregation
    let startShieldPct = itemStartShieldPct;
    let healOnAttackFlat = 0;
    let bonusTrueHit = 0;
    let maxBurnDps = 0;
    let thornsDmg = 0;
    let spellAmpPerCast = 0;
    let manaOnAttackExtra = 0;
    let manaRefundOnCast = 0;
    let highHpEquipAmp = 0;
    let periodicApGain = 0;
    let stackAsGain = 0;
    let stackAdGain = 0;
    let stackApGain = 0;
    let onCastAsBonus = 0;
    let hasSpellCrit = false;
    let hasHandOfJustice = false;
    let hasHealthyReduction = false;
    let gargoyleResist = 0;
    let auraShredArmor = 0;
    let auraShredMagic = 0;
    let regenPctPerSec = 0;
    let thresholdBonusResist = 0;
    let thresholdAdPct = 0;
    let critAmpDmgPct = 0;

    for (const eqToken of u.equipmentIds) {
      const eq = getEquipmentDef(eqToken);
      for (const ef of getEquipmentEffects(eq)) {
        if (ef.kind === "start_shield") startShieldPct += ef.shieldPctMaxHp;
        else if (ef.kind === "heal_on_attack") healOnAttackFlat += ef.flatHeal;
        else if (ef.kind === "bonus_true_hit") bonusTrueHit += ef.damage;
        else if (ef.kind === "burn_on_hit") {
          maxBurnDps = Math.max(maxBurnDps, (ef.dps ?? 0) + (ef.pctMaxHpPerSec ?? 0) * 900);
        } else if (ef.kind === "thorns") thornsDmg += ef.damage;
        else if (ef.kind === "spell_amp_on_cast") spellAmpPerCast += ef.apGain;
        else if (ef.kind === "mana_on_attack") manaOnAttackExtra += ef.extraMana;
        else if (ef.kind === "mana_refund_on_cast") manaRefundOnCast += ef.mana;
        else if (ef.kind === "high_hp_dmg_amp") highHpEquipAmp += ef.dmgAmp * 0.28;
        else if (ef.kind === "periodic_ap") periodicApGain += (ef.apGain / ef.intervalSec) * 4.5;
        else if (ef.kind === "stacking_as_on_attack") stackAsGain += ef.asPct * 6.5;
        else if (ef.kind === "stacking_ad_on_attack") {
          stackAdGain += ef.adPct * 8;
          stackApGain += (ef.apPerStack ?? 0) * 8;
        } else if (ef.kind === "on_cast_as") onCastAsBonus += ef.asPct * 0.48;
        else if (ef.kind === "spell_crit") hasSpellCrit = true;
        else if (ef.kind === "hand_of_justice") hasHandOfJustice = true;
        else if (ef.kind === "healthy_dmg_reduction") hasHealthyReduction = true;
        else if (ef.kind === "armor_mr_per_attacker") {
          gargoyleResist +=
            ef.resistPerTarget * (u.role === "tank" || u.role === "warrior" ? 2.2 : 0.7);
        } else if (ef.kind === "aura_shred") {
          if (ef.armorShredPct) auraShredArmor = Math.max(auraShredArmor, ef.armorShredPct * 0.75);
          if (ef.magicShredPct) auraShredMagic = Math.max(auraShredMagic, ef.magicShredPct * 0.75);
        } else if (ef.kind === "sunder_on_hit") {
          if (ef.damageType === "physical")
            auraShredArmor = Math.max(auraShredArmor, ef.shredPct * 0.75);
          else auraShredMagic = Math.max(auraShredMagic, ef.shredPct * 0.75);
        } else if (ef.kind === "regen_pct_max_hp") {
          regenPctPerSec += ef.pctPerInterval / Math.max(0.5, ef.intervalSec);
        } else if (ef.kind === "threshold_shield") {
          startShieldPct += ef.shieldPctMaxHp * 0.8;
          if (ef.armor || ef.mr) thresholdBonusResist += ((ef.armor ?? 0) + (ef.mr ?? 0)) * 0.25;
          if (ef.adPct) thresholdAdPct += ef.adPct * 0.4;
        } else if (ef.kind === "amp_on_crit") {
          critAmpDmgPct += ef.dmgPct * Math.min(ef.maxStacks, Math.max(1, u.critChance * 4));
        }
      }
    }

    const rMultEff =
      gargoyleResist > 0 || thresholdBonusResist > 0
        ? resistEhpMultiplier(
            effArmor + gargoyleResist + thresholdBonusResist,
            effMr + gargoyleResist + thresholdBonusResist,
          )
        : rMult;
    const takenMultEff =
      1 / Math.max(0.25, (1 + u.damageTakenPct) * (hasHealthyReduction ? 0.89 : 1));
    sumResistMult += rMultEff * takenMultEff;

    if (tiers.tarkov >= 2 && u.factions.has("tarkov")) {
      startShieldPct +=
        tiers.tarkov >= 8 ? 0.55 : tiers.tarkov >= 6 ? 0.4 : tiers.tarkov >= 4 ? 0.28 : 0.15;
    }

    // Effective attack speed & expected survival window
    const nightowlAs =
      tiers.nightowl >= 1 && u.factions.has("nightowl") ? avgNightowlStacks * nightowlPerStack : 0;
    const effAs = computeAttackSpeed(
      u.baseAttackSpeed,
      u.bonusAttackSpeedPct + nightowlAs + stackAsGain + onCastAsBonus,
    );

    const isFrontRole = u.role === "tank" || u.role === "warrior";
    const survivalSec =
      u.role === "assassin"
        ? u.col >= 5
          ? 5.8
          : 9.8
        : isFrontRole
          ? 10.8
          : u.col >= 5
            ? 8.5
            : CANONICAL_FIGHT_SEC;

    // Cast frequency model
    const hitManaRate =
      u.manaOnHit > 0 ? u.manaOnHit * (isFrontRole && u.col >= 4 ? 1.55 : 0.55) : 0;
    const rhodesBattery = tiers.rhodes >= 10 ? 5.2 : tiers.rhodes >= 4 ? 2.9 : 0;
    const manaRate = effAs * (u.manaPerAttack + manaOnAttackExtra) + hitManaRate + rhodesBattery;
    const effMaxMana = Math.max(20, u.maxMana - Math.min(manaRefundOnCast, u.maxMana * 0.6));
    const tFirst = Math.max(
      0.4,
      (u.maxMana - Math.min(u.maxMana, u.startMana)) / Math.max(1, manaRate),
    );
    const tCycle = effMaxMana / Math.max(1, manaRate);
    const expCasts = Math.min(
      5.5,
      survivalSec > tFirst
        ? 1 + (survivalSec - tFirst) / Math.max(0.5, tCycle)
        : (survivalSec / Math.max(0.5, tFirst)) * 0.28,
    );
    const castsPerSec = expCasts / Math.max(CANONICAL_FIGHT_SEC * 0.72, survivalSec);
    totalTeamCastsPerSec += castsPerSec;

    // Effective AD/AP over combat duration
    const modeDuration =
      u.skill.kind === "attack_mode"
        ? (u.skill.durationSec ?? 5)
        : u.skill.kind === "fortify_shield" || u.skill.kind === "cleave_strike"
          ? 3.5
          : 0;
    const modeUptime = modeDuration > 0 ? Math.min(0.72, castsPerSec * modeDuration) : 0;
    const modeRatio = u.skill.kind === "attack_mode" ? (u.skill.ratio ?? 0.3) : 0.3;
    const modeMult = 1 + modeRatio * modeUptime;
    const rhodesApMult =
      tiers.rhodes >= 6
        ? 1 + Math.min(RHODES_AP_MAX_STACKS, expCasts * 0.55) * RHODES_AP_STACK_PCT
        : 1;
    const xiaoStacks =
      u.isVersionAnswer && tiers.mihoyo >= 4
        ? Math.min(MIHOYO_XIAO_MAX_STACKS, mihoyoHelpers * 2.1)
        : 0;
    const xiaoMult = 1 + xiaoStacks * MIHOYO_XIAO_AD_PER_STACK;

    const hojStatBonus = hasHandOfJustice ? 7.5 : 0;
    const effAd =
      (u.ad * (1 + thresholdAdPct + stackAdGain) * uesugiStatMult + hojStatBonus) *
      modeMult *
      xiaoMult;
    const effAp =
      (u.ap * uesugiStatMult +
        spellAmpPerCast * expCasts * 0.5 +
        periodicApGain +
        stackApGain +
        hojStatBonus) *
      modeMult *
      rhodesApMult;
    sumTeamAp += effAp;
    if (u.factions.has("wol")) sumWolAp += effAp;

    const physPen = penMultiplier(clamp01(u.armorPenPct + auraShredArmor), u.armorPenFlat);
    const magPen = penMultiplier(clamp01(u.magicPenPct + auraShredMagic), u.magicPenFlat);
    const critMult = 1 + clamp01(u.critChance) * Math.max(0, u.critDamage - 1);
    const effOverflow25 = Math.max(0, u.critChance + 0.25 - 1);
    const critMultSkill25 =
      1 + clamp01(u.critChance + 0.25) * Math.max(0, u.critDamage + effOverflow25 - 1);

    // Basic Attack EDPS
    const isMagicAttacker = u.role === "mage" || u.role === "support";
    const aaBase = isMagicAttacker ? effAd * 0.35 + effAp * 0.85 : effAd;
    const aaPen = isMagicAttacker ? magPen : physPen;
    const gunnerBonus =
      tiers.gunner >= 2 && u.factions.has("gunner")
        ? 1 + (tiers.gunner >= 6 ? 1.3 : tiers.gunner >= 4 ? 0.9 : 0.6) / 4
        : 1;
    const mihoyoSplash =
      u.isVersionAnswer && tiers.mihoyo >= 6 ? 1 + MIHOYO_SPLASH_RATIO * 0.72 : 1;
    const aaDps = effAs * aaBase * critMult * aaPen * gunnerBonus * mihoyoSplash;
    let rawDps = aaDps;

    // Equipment damage passives
    if (bonusTrueHit > 0) {
      rawDps += (effAs * bonusTrueHit) / REF_MITIGATION;
    }
    if (maxBurnDps > 0) {
      rawDps += maxBurnDps * magPen * 0.85;
    }
    const thornsRawDps = thornsDmg > 0 ? thornsDmg * (isFrontRole ? 1.5 : 0.45) * magPen : 0;
    rawDps += thornsRawDps;

    // Skill EDPS & Sustain
    let selfSkillShieldRaw = 0;
    const sk = u.skill;
    switch (sk.kind) {
      case "snipe_shot":
      case "rapid_volley": {
        rawDps += castsPerSec * effAd * (sk.ratio ?? 2.0) * critMult * physPen;
        break;
      }
      case "shadow_strike":
      case "blink_strike": {
        const blinkReachBonus = sk.kind === "blink_strike" ? 1.08 : 1.0;
        rawDps +=
          castsPerSec * effAd * (sk.ratio ?? 2.3) * critMultSkill25 * physPen * blinkReachBonus;
        break;
      }
      case "cleave_strike": {
        const aoe = aoeTargetFactor(sk.radius ?? 1.5);
        rawDps += castsPerSec * effAd * (sk.ratio ?? 1.8) * aoe * critMult * physPen;
        break;
      }
      case "arcane_blast": {
        const aoe = aoeTargetFactor(sk.radius ?? 1.65);
        rawDps +=
          castsPerSec * effAp * (sk.ratio ?? 2.1) * aoe * magPen * (hasSpellCrit ? critMult : 1);
        break;
      }
      case "fortify_shield": {
        selfSkillShieldRaw +=
          u.maxHp * (sk.ratio ?? 0.28) * hspMult * Math.min(2.2, expCasts * 0.72);
        break;
      }
      case "ally_heal": {
        teamSupportSustainRaw +=
          effAp * (sk.ratio ?? 2.8) * hspMult * Math.min(2.6, expCasts * 0.74);
        break;
      }
      case "team_barrier": {
        const ratio = sk.ratio ?? 2.0;
        const barrierPerCast = effAp * ratio * hspMult * (Math.max(1, teamSize * 0.72) + 0.55);
        teamSupportSustainRaw += barrierPerCast * Math.min(2.5, expCasts * 0.74);
        break;
      }
      case "team_heal_barrier": {
        const ratio = sk.ratio ?? 1.45;
        const perCast = effAp * ratio * hspMult * Math.max(1, teamSize * 0.72) * 1.8;
        teamSupportSustainRaw += perCast * Math.min(2.6, expCasts * 0.76);
        break;
      }
      default:
        break;
    }

    // Combat damage multipliers (Sniper, Agent Scan, Nightowl, Gacha, Global damageDealtPct)
    let sniperMult = 1;
    if (tiers.sniper >= 2 && u.factions.has("sniper")) {
      const perCell = tiers.sniper >= 6 ? 0.14 : tiers.sniper >= 4 ? 0.09 : 0.05;
      sniperMult = 1 + Math.min(5.2, u.range * 0.85) * perCell;
    }
    const agentScanMult =
      tiers.agent >= 2 && u.factions.has("agent")
        ? 1 + AGENT_SCAN_DAMAGE_BONUS * (tiers.agent >= 8 ? 0.45 : 0.14)
        : 1;
    const nightowlDmg =
      tiers.nightowl >= 1 && u.factions.has("nightowl") ? avgNightowlStacks * nightowlPerStack : 0;
    let gachaMult = 1;
    if (tiers.gacha >= 1 && u.factions.has("gacha")) {
      const chance = tiers.gacha >= 3 ? 0.85 : tiers.gacha >= 2 ? 0.5 : 0.25;
      gachaMult = 1 + 0.5 * chance * (0.5 * clamp01(u.critChance) + 0.32);
    }
    const uesugiEquipTransferMult = isUesugiMember ? 1 + uesugiCascade.equipTransferBonus : 1;

    const unitEdps =
      rawDps *
      Math.max(
        0.15,
        1 + u.damageDealtPct + nightowlDmg + itemHighHpAmp + highHpEquipAmp + critAmpDmgPct,
      ) *
      sniperMult *
      agentScanMult *
      gachaMult *
      uesugiEquipTransferMult;

    // Effective HP (base HP + shields + sustain + regen + Tarkov 6 insurance + Uesugi 4 heal + Agent 6 hive)
    const startShieldRaw = u.maxHp * startShieldPct * hspMult * 0.85;
    const healOnAttackRaw = healOnAttackFlat * effAs * survivalSec * 0.68 * hspMult;
    const regenRaw = u.maxHp * regenPctPerSec * survivalSec * 0.65 * hspMult;
    const totalDmgMult = rawDps > 0 ? unitEdps / rawDps : 1;
    const lifestealRate = Math.max(0, u.lifesteal);
    const omnivampRate = Math.max(0, u.omnivamp + (hasHandOfJustice ? 0.06 : 0));
    const lifestealRaw =
      lifestealRate > 0 ? aaDps * REF_MITIGATION * lifestealRate * survivalSec * 0.68 * hspMult : 0;
    const nonThornsRawDps = Math.max(0, rawDps - thornsRawDps);
    const omnivampRaw =
      omnivampRate > 0
        ? nonThornsRawDps *
          totalDmgMult *
          REF_MITIGATION *
          omnivampRate *
          survivalSec *
          0.68 *
          hspMult
        : 0;
    const tarkovInsuranceRaw =
      tiers.tarkov >= 6 && u.factions.has("tarkov") ? u.maxHp * 0.52 * hspMult : 0;
    const agentHiveRaw =
      tiers.agent >= 6 && u.factions.has("agent")
        ? u.maxHp * AGENT_HIVE_HEAL_PCT * (tiers.agent >= 8 ? 1.1 : 0.42) * hspMult
        : 0;
    const uesugiHealRaw = isUesugiMember ? u.maxHp * uesugiCascade.healEhpPct * hspMult : 0;

    const rawHp =
      u.maxHp +
      startShieldRaw +
      selfSkillShieldRaw +
      healOnAttackRaw +
      regenRaw +
      lifestealRaw +
      omnivampRaw +
      tarkovInsuranceRaw +
      agentHiveRaw +
      uesugiHealRaw;
    const unitEhp = rawHp * rMultEff * takenMultEff * (1 + clamp01(u.tenacity) * 0.1);

    teamEhp += unitEhp;
    teamEdps += unitEdps;
    unitPowers.push({
      uid: u.uid,
      unitId: u.unitId,
      name: u.name,
      role: u.role,
      ehp: Math.round(unitEhp),
      edps: Math.round(unitEdps),
      power: Math.round(POWER_SCALE * Math.sqrt(Math.max(0, unitEhp * unitEdps))),
    });
  }

  // Team-level sustain & trait mechanics
  const avgResistTaken = sumResistMult / Math.max(1, teamSize);
  const avgMaxHp = sumMaxHp / Math.max(1, teamSize);

  if (tiers.medic >= 2) {
    const medicPct = tiers.medic >= 6 ? 0.22 : tiers.medic >= 4 ? 0.14 : 0.08;
    teamSupportSustainRaw += avgMaxHp * medicPct * 2.4;
  }
  if (tiers.wol >= 4) {
    const wolShieldPct = tiers.wol >= 8 ? 0.3 : 0.2;
    teamSupportSustainRaw += sumHspWeightedHp * wolShieldPct * 0.85;
  }
  teamEhp += teamSupportSustainRaw * avgResistTaken;

  // Team-level defensive / control multipliers (Chief, Gongan, Agent root)
  if (tiers.chief >= 1) {
    const enemyDebuff = tiers.chief >= 3 ? 0.28 : tiers.chief >= 2 ? 0.18 : 0.1;
    teamEhp /= 1 - enemyDebuff;
  }
  if (tiers.gongan >= 3) {
    const gonganMult = tiers.gongan >= 7 ? 1.18 : tiers.gongan >= 5 ? 1.1 : 1.06;
    teamEhp *= gonganMult;
  }
  if (tiers.agent >= 4) {
    teamEhp *= tiers.agent >= 8 ? 1.05 : 1.015;
  }

  // Team-level trait damage bursts (WoL Limit Break & Rhodes Originium Burst)
  if (tiers.wol >= 1 && sumWolAp > 0) {
    const lbMult = tiers.wol >= 8 ? 3.0 : tiers.wol >= 4 ? 2.0 : 1.5;
    const lbTargets = Math.max(2.5, teamSize * 0.75);
    teamEdps += (sumWolAp * lbMult * lbTargets) / 10.5;
  }
  if (tiers.rhodes >= 8 && teamSize > 0) {
    const avgAp = sumTeamAp / teamSize;
    const burstsPerSec = totalTeamCastsPerSec / RHODES_ORIGINIUM_CAST_THRESHOLD;
    const burstTargets = Math.max(2.8, teamSize * 0.75);
    const burstBonus = tiers.rhodes >= 10 ? 1.18 : 1.0;
    teamEdps += avgAp * RHODES_ORIGINIUM_BURST_AP_RATIO * burstTargets * burstsPerSec * burstBonus;
  }
  if (itemWispPct > 0 && teamSize > 0) {
    const expectedEnemyKillsPerSec = Math.max(0.25, teamSize * 0.055);
    teamEdps += avgMaxHp * itemWispPct * expectedEnemyKillsPerSec * 1.45;
  }

  // Lanchester combat power aggregation:
  // Team-level sqrt(EHP * EDPS) captures tank + support + carry synergy; small unit term stabilizes sparse boards.
  const unitSqrtSum = unitPowers.reduce(
    (acc, p) => acc + Math.sqrt(Math.max(0, p.ehp * p.edps)),
    0,
  );
  const teamSqrt = Math.sqrt(Math.max(0, teamEhp * teamEdps));
  const combined = (0.9 * teamSqrt + 0.1 * unitSqrtSum) * formationFactor;
  const total = Math.max(0, Math.round(POWER_SCALE * combined));

  return {
    total,
    totalEhp: Math.round(teamEhp),
    totalEdps: Math.round(teamEdps),
    formationFactor: Number(formationFactor.toFixed(3)),
    unitPowers,
    versionAnswerUid: units.find((u) => u.isVersionAnswer)?.uid ?? null,
  };
}

/**
 * Evaluates a team's deterministic combat power using the combat engine's actual
 * EHP × EDPS physics, returning both the scalar rating and an exact additive breakdown.
 */
export function evaluateTeamCombatPower(input: CombatPowerInput): TeamCombatPowerEvaluation {
  const full = evaluateCore(input, {
    includeEquipment: true,
    includeTraits: true,
    includeItemsAndContext: true,
  });
  const baseUnits = evaluateCore(input, {
    includeEquipment: false,
    includeTraits: false,
    includeItemsAndContext: false,
  }).total;
  const withEquip = evaluateCore(input, {
    includeEquipment: true,
    includeTraits: false,
    includeItemsAndContext: false,
  }).total;
  const withTraits = evaluateCore(input, {
    includeEquipment: true,
    includeTraits: true,
    includeItemsAndContext: false,
  }).total;

  return {
    total: full.total,
    versionAnswerUid: full.versionAnswerUid,
    totalEhp: full.totalEhp,
    totalEdps: full.totalEdps,
    formationFactor: full.formationFactor,
    breakdown: {
      units: baseUnits,
      equipment: withEquip - baseUnits,
      traits: withTraits - withEquip,
      itemsAndContext: full.total - withTraits,
    },
    unitPowers: full.unitPowers,
  };
}

export function resolveVersionAnswerUid(input: CombatPowerInput): string | null {
  return evaluateCore(input, {
    includeEquipment: true,
    includeTraits: true,
    includeItemsAndContext: true,
  }).versionAnswerUid;
}

/**
 * Computes a deterministic integer team combat power rating for matchmaking, snapshot
 * indexing, and PVE wave calibration.
 */
export function computeTeamPowerRating(
  board: readonly BoardUnitInstance[],
  activeItemIds: readonly string[] = [],
  context?: Partial<CombatContext> | null,
): number {
  return evaluateCore(
    { board, activeItemIds, context },
    { includeEquipment: true, includeTraits: true, includeItemsAndContext: true },
  ).total;
}

/**
 * Projects a player's ready-for-battle combat power at the start of a prep phase so
 * round-entry matchmaking (`action: "lock"`) aligns fairly with opponents' post-prep
 * battle snapshots without letting players manipulate matchmaking during prep.
 */
export function estimateMatchmakingEntryPower(
  state: Pick<RunState, "round" | "gold" | "board" | "equipmentBag" | "items">,
  context?: Partial<CombatContext> | null,
): number {
  const activeItemIds = state.items.filter((i) => !i.consumed && !i.shattered).map((i) => i.itemId);
  const currentPower = computeTeamPowerRating(state.board, activeItemIds, context);
  if (currentPower <= 0) return 0;

  // Expected single-round power expansion when entering prep with unspent round income.
  // Calibrated to empirical pre-prep -> post-prep combat power ratios across R2..R24.
  const r = Math.max(1, state.round);
  const isPostMilestone = r === 11 || r === 16 || (r > 20 && r % 5 === 1);
  const baseGrowthPct =
    r <= 2
      ? 0.24
      : r === 3
        ? 0.27
        : r === 4
          ? 0.22
          : r === 6
            ? 0.2
            : isPostMilestone
              ? 0.11
              : r <= 9
                ? 0.075
                : r <= 14
                  ? 0.03
                  : 0.045;

  // Scale projection by deployable cash (capped at single-round budget so savers are not over-penalized)
  const expectedSpendBudget = r <= 4 ? 12 : r === 6 || isPostMilestone ? 20 : 14;
  const goldReadiness = Math.min(1.12, Math.max(0.25, state.gold / expectedSpendBudget));

  // Unequipped items already sitting in bag at round entry
  let bagEquipRatio = 0;
  for (const token of state.equipmentBag) {
    const eq = getEquipmentDef(token);
    if (!eq) continue;
    bagEquipRatio += eq.kind === "component" ? 0.03 : 0.07;
  }
  bagEquipRatio = Math.min(0.22, bagEquipRatio);

  const projected = currentPower * (1 + baseGrowthPct * goldReadiness + bagEquipRatio);
  return Math.max(currentPower, Math.round(projected));
}

/**
 * Formats a concise human-readable combat power comparison verdict between ally and opponent.
 */
export function describePowerMatchup(
  allyPower: number,
  enemyPower: number,
): { label: string; color: string; ratioPct: number } {
  if (enemyPower <= 0) {
    return { label: "未知", color: "default", ratioPct: 100 };
  }
  const ratio = allyPower / enemyPower;
  const ratioPct = Math.round(ratio * 100);
  if (ratio >= 1.2) return { label: "战力占优", color: "green", ratioPct };
  if (ratio >= 0.92) return { label: "势均力敌", color: "blue", ratioPct };
  if (ratio >= 0.75) return { label: "略有压力", color: "orange", ratioPct };
  return { label: "高压强敌", color: "red", ratioPct };
}
