import { describe, expect, it } from "vitest";
import {
  BASE_CRIT_DAMAGE,
  amplifyHealOrShield,
  applyTenacity,
  computeAttackSpeed,
  computeDamage,
  computeEffectiveResistance,
  resistanceDamageMultiplier,
} from "@/features/autochess/engine/formulas";

describe("autochess LOL combat formulas", () => {
  it("computes effective resistance strictly as shred -> pct pen -> flat pen without penetrating below 0", () => {
    // 100 armor - 20 flat shred = 80 -> * (1 - 0.25 pct pen) = 60 -> - 15 flat pen = 45
    expect(
      computeEffectiveResistance({
        baseResistance: 100,
        flatShred: 20,
        pctPen: 0.25,
        flatPen: 15,
      }),
    ).toBeCloseTo(45, 6);

    // Penetration cannot push effective resistance below 0
    expect(
      computeEffectiveResistance({
        baseResistance: 20,
        pctPen: 0.5,
        flatPen: 99,
      }),
    ).toBe(0);

    // Shred CAN drop resistance below 0
    expect(
      computeEffectiveResistance({
        baseResistance: 10,
        flatShred: 35,
        pctPen: 0.5,
        flatPen: 20,
      }),
    ).toBe(-25);
  });

  it("applies LOL damage multiplier for positive, zero, and negative resistance", () => {
    expect(resistanceDamageMultiplier(0)).toBe(1);
    expect(resistanceDamageMultiplier(100)).toBeCloseTo(0.5, 6);
    expect(resistanceDamageMultiplier(-100)).toBeCloseTo(1.5, 6);
  });

  it("handles 200% base crit and true damage bypassing armor/mr", () => {
    expect(BASE_CRIT_DAMAGE).toBe(2.0);
    const physCrit = computeDamage({
      baseDamage: 100,
      damageType: "physical",
      isCrit: true,
      targetArmor: 100,
      targetMr: 200,
    });
    expect(physCrit.preMitigation).toBe(200);
    expect(physCrit.finalDamage).toBeCloseTo(100, 6);

    const trueHit = computeDamage({
      baseDamage: 80,
      damageType: "true",
      isCrit: false,
      targetArmor: 999,
      targetMr: 999,
      damageDealtMultiplier: 1.25,
    });
    expect(trueHit.mitigationMultiplier).toBe(1);
    expect(trueHit.finalDamage).toBeCloseTo(100, 6);
  });

  it("reduces standard CC with tenacity while banish and knockup ignore tenacity", () => {
    expect(applyTenacity(4, 0.5, "stun")).toBeCloseTo(2, 6);
    expect(applyTenacity(4, 0.5, "banish")).toBe(4);
    expect(applyTenacity(2, 0.8, "knockup")).toBe(2);
  });

  it("amplifies heal/shield with healShieldPower and scales attack speed", () => {
    expect(amplifyHealOrShield(100, 0.3, 0.25)).toBeCloseTo(32.5, 6);
    expect(computeAttackSpeed(0.8, 0.5)).toBeCloseTo(1.2, 6);
  });
});
