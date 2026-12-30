import { describe, expect, it } from "vitest";
import {
  ARMOR_EFFECT_ESTIMATED_TITLE,
  ARMOR_EFFECT_LABELS,
  armorEffectLevel,
  armorEffectsForAmmo,
} from "./tarkovAmmoArmorEffect";

describe("tarkovAmmoArmorEffect", () => {
  it("exposes Chinese labels for wiki levels 0–6", () => {
    expect(ARMOR_EFFECT_LABELS[0]).toBe("无效");
    expect(ARMOR_EFFECT_LABELS[5]).toBe("很好");
    expect(ARMOR_EFFECT_LABELS[6]).toBe("无视");
    expect(ARMOR_EFFECT_ESTIMATED_TITLE).toBe("对护甲效果（估）");
  });

  it("rates high-pen ammo well against low armor", () => {
    // SSA AP ~57 pen：低甲应接近无视
    const levels = armorEffectsForAmmo(57, 58);
    expect(levels).not.toBeNull();
    expect(levels![0]).toBeGreaterThanOrEqual(5);
    expect(levels![1]).toBeGreaterThanOrEqual(5);
    expect(levels![5]).toBeGreaterThanOrEqual(4);
  });

  it("rates soft ammo poorly against high armor", () => {
    expect(armorEffectLevel(7, 4, 27)).toBe(0);
    expect(armorEffectLevel(7, 6, 27)).toBe(0);
  });

  it("returns six class ratings", () => {
    expect(armorEffectsForAmmo(31, 37)).toHaveLength(6);
  });

  it("returns null instead of coercing missing, non-finite, negative, or unknown inputs to 0", () => {
    expect(armorEffectLevel(null, 4, 30)).toBeNull();
    expect(armorEffectLevel(undefined, 4, 30)).toBeNull();
    expect(armorEffectLevel(Number.NaN, 4, 30)).toBeNull();
    expect(armorEffectLevel(Number.POSITIVE_INFINITY, 4, 30)).toBeNull();
    expect(armorEffectLevel(-1, 4, 30)).toBeNull();
    expect(armorEffectLevel(30, 4, null)).toBeNull();
    expect(armorEffectLevel(30, 4, Number.NaN)).toBeNull();
    expect(armorEffectLevel(30, 4, 30, { unknownPenetration: true })).toBeNull();
    expect(armorEffectLevel(30, 4, 30, { unknownArmorDamage: true })).toBeNull();
    expect(armorEffectsForAmmo(null, 30)).toBeNull();
    expect(armorEffectsForAmmo(30, undefined)).toBeNull();
    expect(armorEffectsForAmmo(30, 30, { unknownPenetration: true })).toBeNull();
    expect(armorEffectsForAmmo(30, 30, { unknownArmorDamage: true })).toBeNull();
  });

  it("preserves explicit zero values when known", () => {
    expect(armorEffectLevel(0, 4, 0)).toBe(0);
    expect(armorEffectsForAmmo(0, 0)).toHaveLength(6);
  });
});
