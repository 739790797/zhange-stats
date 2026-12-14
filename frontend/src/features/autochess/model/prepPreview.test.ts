import { describe, expect, it } from "vitest";
import { MAX_BENCH_SIZE } from "../data/economy";
import { createEmptyTraitCounts } from "../engine/combat";
import { createNewRun } from "../engine/runManager";
import { previewGoods, previewRecruit } from "./prepPreview";
import { modifierEntries, statValue } from "./statInfo";

const unit = (uid: string, unitId: string, equipmentIds: string[] = []) => ({
  uid,
  unitId,
  star: 1 as const,
  equipmentIds,
});

describe("bridge previews", () => {
  it("uses the real bench rules to distinguish blocked and immediate-merge offers", () => {
    const run = createNewRun(123);
    run.gold = 20;
    run.board = [];
    const offer = { slot: 0, unitId: "dandan", cost: 3, purchased: false };
    run.shop.units[0] = offer;
    run.bench = Array.from({ length: MAX_BENCH_SIZE }, (_, i) => unit(`b${i}`, "runchang"));
    let counts = createEmptyTraitCounts();
    expect(previewRecruit(run, offer, counts)?.error).toBe("备战席已满");
    run.bench[0].unitId = "dandan";
    run.bench[1].unitId = "dandan";
    counts = { ...counts, gongan: 2 };
    const before = structuredClone(run);
    const result = previewRecruit(run, offer, counts);
    expect(result).toMatchObject({ owned: 2, promoted: true, error: undefined });
    expect(result?.gain).toContain("公安兄弟 2 → 3（激活）");
    expect(run).toEqual(before);
  });

  it("previews a recipe before enforcing slot limits and rejects an incompatible signature", () => {
    const run = createNewRun(123);
    run.bench = [
      unit("ready", "dandan", ["vest", "deathblade", "gunblade"]),
      unit("blocked", "runchang", ["deathblade", "gunblade", "tactician_crown"]),
    ];
    run.equipmentBag = ["sword", "vest", "sig_fangkuairen"];
    const before = structuredClone(run);
    const sword = previewGoods(run, 0, null);
    expect(sword.targets.get("ready")?.combinedName).toBe("守护战刃");
    expect(sword.targets.get("blocked")?.error).toContain("装备栏已满");
    expect(sword.recipes.get(1)).toBe("守护战刃");
    expect(previewGoods(run, 2, null).targets.get("ready")?.error).toContain("方块人");
    expect(run).toEqual(before);
  });

  it("preserves signed values and differentiates flat and percent stats", () => {
    expect(statValue("attackSpeed", 0.84)).toBe("0.84/s");
    expect(
      modifierEntries({
        armor: -4,
        armorPct: 0.075,
        magicPenFlat: 10,
        maxHp: null,
        damageTakenPct: -0.12,
      }),
    ).toEqual([
      { id: "armor", text: "-4 护甲" },
      { id: "armorPct", text: "+7.5% 护甲" },
      { id: "magicPenFlat", text: "+10 固法穿" },
      { id: "damageTakenPct", text: "-12% 受到伤害" },
    ]);
  });
});
