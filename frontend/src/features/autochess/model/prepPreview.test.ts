import { describe, expect, it } from "vitest";
import { MAX_BENCH_SIZE } from "../data/economy";
import { getUnitDef } from "../data/units";
import { createEmptyTraitCounts } from "../engine/combat";
import { createNewRun, sellUnit } from "../engine/runManager";
import { computeUnitPreviewStats } from "./codexModel";
import {
  computeAttackRangeTiles,
  computeEffectiveBoardUnitRange,
  computePrepIronAuraCells,
  getEffectiveUnitTraitIds,
  previewGoods,
  previewItemTarget,
  previewRecruit,
  previewUnitSell,
} from "./prepPreview";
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
    expect(sword.targets.get("ready")?.combinedName).toBe("夜之锋刃");
    expect(sword.targets.get("blocked")?.error).toContain("装备栏已满");
    expect(sword.recipes.get(1)).toBe("夜之锋刃");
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
      { id: "magicPenFlat", text: "+10 固定法术穿透" },
      { id: "damageTakenPct", text: "-12% 受到伤害" },
    ]);
  });

  it("previews unit sell value with auto-unequip count and refunds gear cleanly", () => {
    const run = createNewRun(456);
    run.gold = 10;
    run.equipmentBag = ["sword"];
    run.board = [
      {
        uid: "u_carry",
        unitId: "mihoyo_archon",
        star: 2,
        col: 4,
        row: 3,
        constellation: 2,
        equipmentIds: ["sig_archon+1", "deathblade"],
      },
    ];
    const before = structuredClone(run);

    const preview = previewUnitSell(run, "u_carry");
    expect(preview).toMatchObject({
      uid: "u_carry",
      unitId: "mihoyo_archon",
      displayName: "旅行者+2",
      star: 2,
      cost: 3,
      sellGold: 8,
      equipmentIds: ["sig_archon+1", "deathblade"],
      error: undefined,
    });
    expect(run).toEqual(before);

    const sold = sellUnit(run, "u_carry");
    expect(sold.error).toBeUndefined();
    expect(sold.state.board).toHaveLength(0);
    expect(sold.state.gold).toBe(18);
    expect(sold.state.equipmentBag).toEqual(["sword", "sig_archon+1", "deathblade"]);

    const shopRun = { ...run, phase: "shop_node" as const };
    expect(previewUnitSell(shopRun, "u_carry")?.error).toBeUndefined();
    const campfireRun = { ...run, phase: "campfire" as const };
    expect(previewUnitSell(campfireRun, "u_carry")?.error).toBeUndefined();

    const battleRun = { ...run, phase: "battle" as const };
    expect(previewUnitSell(battleRun, "u_carry")?.error).toContain("当前阶段无法出售");
  });

  it("computes effective unit attack range including signature range equipment and sniper synergy", () => {
    const archer = {
      uid: "u_archer",
      unitId: "mihoyo_quick_archer",
      star: 2 as const,
      col: 5,
      row: 3,
      equipmentIds: ["red_buff", "sig_quick_archer+2"],
    };
    const teammateSniper = {
      uid: "u_scout",
      unitId: "agent_scout",
      star: 1 as const,
      col: 1,
      row: 1,
      equipmentIds: [],
    };
    const meleeGuard = {
      uid: "u_tank",
      unitId: "gongan_rookie",
      star: 1 as const,
      col: 5,
      row: 2,
      equipmentIds: [],
    };

    const rangedWith2Sniper = computeEffectiveBoardUnitRange({
      unit: archer,
      board: [archer, teammateSniper, meleeGuard],
    });
    // base 4.3 + sig_quick_archer (0.8) + 2-sniper (+0.6) = 5.7
    expect(rangedWith2Sniper).toEqual({
      baseRange: 4.3,
      equipRangeBonus: 0.8,
      sniperRangeBonus: 0.6,
      teamRangeBonus: 0,
      effectiveRange: 5.7,
    });

    const meleeRange = computeEffectiveBoardUnitRange({
      unit: meleeGuard,
      board: [archer, teammateSniper, meleeGuard],
    });
    expect(meleeRange.sniperRangeBonus).toBe(0);
    expect(meleeRange.effectiveRange).toBe(1.25);

    const withExtraBuff = computeEffectiveBoardUnitRange({
      unit: meleeGuard,
      board: [meleeGuard],
      extraBuffs: [{ range: 0.75 }],
    });
    expect(withExtraBuff.teamRangeBonus).toBe(0.75);
    expect(withExtraBuff.effectiveRange).toBe(2);
  });

  it("maps Euclidean 12x5 attack range tiles for both melee and sniper ally/enemy units", () => {
    // Ally melee unit at frontline c5 r3 (x=4.5, y=2.5) with range 1.25 reaches orthogonal neighbors only
    const meleeTiles = computeAttackRangeTiles({
      side: "ally",
      col: 5,
      row: 3,
      range: 1.25,
    });
    expect([...meleeTiles.allyCells].sort()).toEqual([
      "ally:4-3",
      "ally:5-2",
      "ally:5-3",
      "ally:5-4",
    ]);
    expect([...meleeTiles.bufferCells]).toEqual(["buf:1-3"]);
    expect(meleeTiles.enemyCells.size).toBe(0);

    // Ally frontline ranged unit at c5 r3 (x=4.5, y=2.5) with range 3.1 reaches buffer + enemy frontline c5 r3 (x=7.5, dist=3.0)
    const allyFrontSniper = computeAttackRangeTiles({
      side: "ally",
      col: 5,
      row: 3,
      range: 3.1,
    });
    expect(allyFrontSniper.bufferCells.has("buf:1-3")).toBe(true);
    expect(allyFrontSniper.bufferCells.has("buf:2-3")).toBe(true);
    expect(allyFrontSniper.enemyCells.has("enemy:5-3")).toBe(true);
    expect(allyFrontSniper.enemyCells.has("enemy:4-3")).toBe(false);

    // Enemy frontline unit at enemy col=5 row=3 (x=7.5, y=2.5) mirrors symmetrically across buffer to ally:5-3
    const enemyFrontSniper = computeAttackRangeTiles({
      side: "enemy",
      col: 5,
      row: 3,
      range: 3.1,
    });
    expect(enemyFrontSniper.bufferCells.has("buf:2-3")).toBe(true);
    expect(enemyFrontSniper.bufferCells.has("buf:1-3")).toBe(true);
    expect(enemyFrontSniper.allyCells.has("ally:5-3")).toBe(true);
    expect(enemyFrontSniper.enemyCells.has("enemy:5-3")).toBe(true);
    expect(enemyFrontSniper.allyCells.has("ally:4-3")).toBe(false);
  });

  it("formats lifesteal/omnivamp preview stats and resolves effective unit traits with emblems", () => {
    expect(statValue("lifesteal", 0.15)).toBe("15%");
    expect(statValue("omnivamp", 0.125)).toBe("12.5%");

    const def = getUnitDef("dandan")!;
    const stats = computeUnitPreviewStats(def, 1);
    expect(stats.lifesteal).toBe(0);
    expect(stats.omnivamp).toBe(0);

    expect(
      getEffectiveUnitTraitIds({
        unitId: "dandan",
        equipmentIds: ["uesugi_emblem", "gongan_emblem"],
      }),
    ).toEqual(["gongan", "guardian", "uesugi"]);
  });

  it("previews unit-targeted consumables and computes 3x3 iron discipline defense floor aura", () => {
    const run = createNewRun(777);
    run.board = [
      {
        uid: "b_front",
        unitId: "dandan",
        star: 3,
        col: 5,
        row: 1,
        equipmentIds: [],
        buffs: { ironDiscipline: 1 },
      },
      {
        uid: "b_summon",
        unitId: "mecha_turret",
        star: 1,
        col: 3,
        row: 3,
        equipmentIds: [],
      },
    ];
    run.bench = [{ uid: "bench_u", unitId: "kaibao", star: 2, equipmentIds: [] }];
    run.items = [
      { uid: "it_promo", itemId: "promotion_letter" },
      { uid: "it_iron", itemId: "iron_discipline" },
      { uid: "it_glass", itemId: "glass_cannon" },
    ];

    const promoPreview = previewItemTarget(run, "it_promo");
    expect(promoPreview.get("b_front")?.error).toBeUndefined();
    expect(promoPreview.get("b_summon")?.error).toContain("召唤物");
    expect(promoPreview.get("bench_u")?.error).toBeUndefined();

    // Full bench blocks duplicating a unit without 2× 1★ copies, while still allowing a 3-to-1 merge target
    const fullBenchRun = createNewRun(778);
    fullBenchRun.board = [
      { uid: "fb_pair1", unitId: "dandan", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "fb_pair2", unitId: "dandan", star: 1, col: 5, row: 2, equipmentIds: [] },
      { uid: "fb_solo", unitId: "kaibao", star: 2, col: 4, row: 1, equipmentIds: [] },
    ];
    fullBenchRun.bench = Array.from({ length: 9 }, (_, i) => ({
      uid: `fb_b${i}`,
      unitId: "wol_squire",
      star: 1 as const,
      equipmentIds: [],
    }));
    fullBenchRun.items = [{ uid: "it_promo", itemId: "promotion_letter" }];
    const fullPromoPreview = previewItemTarget(fullBenchRun, "it_promo");
    expect(fullPromoPreview.get("fb_solo")?.error).toContain("备战席已满");
    expect(fullPromoPreview.get("fb_pair1")?.error).toBeUndefined();

    const glassPreview = previewItemTarget(run, "it_glass");
    expect(glassPreview.get("b_front")?.error).toBeUndefined();
    expect(glassPreview.get("bench_u")?.error).toBeUndefined();

    const auraCells = computePrepIronAuraCells(run.board);
    // Center (5,1) clamped within 1..5 yields (4,1), (4,2), (5,1), (5,2)
    expect([...auraCells].sort()).toEqual(["ally:4-1", "ally:4-2", "ally:5-1", "ally:5-2"]);
  });
});
