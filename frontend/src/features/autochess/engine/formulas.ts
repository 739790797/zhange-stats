import type { DamageType } from "@/features/autochess/engine/types";

export const BASE_CRIT_DAMAGE = 2.0;

/**
 * LOL-style effective resistance calculation:
 * 1. Flat/percent resistance shred (can drop resistance below 0)
 * 2. Percent penetration (only applies while resistance > 0)
 * 3. Flat penetration (cannot reduce resistance below 0)
 */
export function computeEffectiveResistance(params: {
  baseResistance: number;
  flatShred?: number;
  pctShred?: number;
  pctPen?: number;
  flatPen?: number;
}): number {
  const flatShred = Math.max(0, params.flatShred ?? 0);
  const pctShred = clamp01(params.pctShred ?? 0);
  const pctPen = clamp01(params.pctPen ?? 0);
  const flatPen = Math.max(0, params.flatPen ?? 0);

  // Step 1: resistance reduction / shred (can go negative)
  let eff = params.baseResistance - flatShred;
  if (eff > 0) {
    eff *= 1 - pctShred;
  }

  // Step 2 & 3: penetration only applies above 0 and never drops below 0
  if (eff > 0) {
    eff *= 1 - pctPen;
    eff = Math.max(0, eff - flatPen);
  }
  return eff;
}

/**
 * LOL damage multiplier from effective resistance R:
 * - R >= 0: 100 / (100 + R)
 * - R < 0:  2 - 100 / (100 - R)
 */
export function resistanceDamageMultiplier(effectiveResistance: number): number {
  if (effectiveResistance >= 0) {
    return 100 / (100 + effectiveResistance);
  }
  return 2 - 100 / (100 - effectiveResistance);
}

export interface DamageCalculationInput {
  baseDamage: number;
  damageType: DamageType;
  isCrit: boolean;
  critDamage?: number;
  targetArmor: number;
  targetMr: number;
  armorShredFlat?: number;
  armorShredPct?: number;
  mrShredFlat?: number;
  mrShredPct?: number;
  armorPenPct?: number;
  armorPenFlat?: number;
  magicPenPct?: number;
  magicPenFlat?: number;
  damageDealtMultiplier?: number;
  damageTakenMultiplier?: number;
}

export interface DamageCalculationOutput {
  preMitigation: number;
  effectiveResistance: number;
  mitigationMultiplier: number;
  finalDamage: number;
}

/**
 * Pipeline:
 * baseDamage -> crit(200%+) -> true skips / phys & magic use LOL penetration + resistance ->
 * global damage dealt/taken multipliers.
 */
export function computeDamage(input: DamageCalculationInput): DamageCalculationOutput {
  const critMult = input.isCrit ? Math.max(1, input.critDamage ?? BASE_CRIT_DAMAGE) : 1;
  const preMitigation = Math.max(0, input.baseDamage) * critMult;

  let effectiveResistance = 0;
  let mitigationMultiplier = 1;
  if (input.damageType === "physical") {
    effectiveResistance = computeEffectiveResistance({
      baseResistance: input.targetArmor,
      flatShred: input.armorShredFlat,
      pctShred: input.armorShredPct,
      pctPen: input.armorPenPct,
      flatPen: input.armorPenFlat,
    });
    mitigationMultiplier = resistanceDamageMultiplier(effectiveResistance);
  } else if (input.damageType === "magic") {
    effectiveResistance = computeEffectiveResistance({
      baseResistance: input.targetMr,
      flatShred: input.mrShredFlat,
      pctShred: input.mrShredPct,
      pctPen: input.magicPenPct,
      flatPen: input.magicPenFlat,
    });
    mitigationMultiplier = resistanceDamageMultiplier(effectiveResistance);
  }

  const dealtMult = Math.max(0, input.damageDealtMultiplier ?? 1);
  const takenMult = Math.max(0, input.damageTakenMultiplier ?? 1);
  const finalDamage = Math.max(0, preMitigation * mitigationMultiplier * dealtMult * takenMult);

  return {
    preMitigation,
    effectiveResistance,
    mitigationMultiplier,
    finalDamage,
  };
}

/**
 * Tenacity multiplicatively reduces standard CC duration.
 * Banish (e.g. 公安兄弟监狱) and knockup ignore tenacity.
 */
export function applyTenacity(
  durationSec: number,
  tenacity: number,
  kind: "stun" | "root" | "slow" | "silence" | "banish" | "knockup",
): number {
  if (durationSec <= 0) return 0;
  if (kind === "banish" || kind === "knockup") return durationSec;
  const t = clamp01(tenacity);
  return Math.max(0.1, durationSec * (1 - t));
}

/** Heal & shield power amplifies healing/shields granted by the caster. */
export function amplifyHealOrShield(
  baseAmount: number,
  casterHealShieldPower: number,
  frenzyPenaltyMultiplier = 1,
): number {
  if (baseAmount <= 0) return 0;
  return Math.max(
    0,
    baseAmount * (1 + Math.max(0, casterHealShieldPower)) * frenzyPenaltyMultiplier,
  );
}

/** Attack speed = baseAS * (1 + bonusAS%), clamped to sane bounds. */
export function computeAttackSpeed(baseAttackSpeed: number, bonusAttackSpeedPct: number): number {
  return Math.max(0.2, Math.min(5.0, baseAttackSpeed * Math.max(0.25, 1 + bonusAttackSpeedPct)));
}

export function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}
