import { describe, expect, it } from "vitest";
import { buildPveOpponentForRound } from "@/features/autochess/data/pveWaves";
import {
  computeTeamPowerRating,
  describePowerMatchup,
  estimateMatchmakingEntryPower,
  evaluateTeamCombatPower,
} from "@/features/autochess/engine/powerRating";
import { createNewRun } from "@/features/autochess/engine/runManager";
import type { BoardUnitInstance } from "@/features/autochess/engine/types";

describe("autochess combat power evaluation system", () => {
  it("returns zero evaluation for empty board", () => {
    const res = evaluateTeamCombatPower({ board: [] });
    expect(res.total).toBe(0);
    expect(res.totalEhp).toBe(0);
    expect(res.totalEdps).toBe(0);
    expect(res.breakdown).toEqual({
      units: 0,
      equipment: 0,
      traits: 0,
      itemsAndContext: 0,
    });
    expect(res.unitPowers).toEqual([]);
    expect(computeTeamPowerRating([])).toBe(0);
  });

  it("maintains exact additive breakdown identity and determinism", () => {
    const board: BoardUnitInstance[] = [
      {
        uid: "u1",
        unitId: "dandan",
        star: 2,
        col: 5,
        row: 3,
        equipmentIds: ["warmogs_armor", "gargoyle_plate"],
      },
      {
        uid: "u2",
        unitId: "bingbing",
        star: 2,
        col: 1,
        row: 2,
        equipmentIds: ["deathblade", "giant_slayer"],
      },
      {
        uid: "u3",
        unitId: "xiangshao",
        star: 2,
        col: 3,
        row: 4,
        equipmentIds: ["infinity_edge"],
      },
      {
        uid: "u4",
        unitId: "wulaoban",
        star: 2,
        col: 1,
        row: 4,
        equipmentIds: ["rabadons_cap"],
      },
    ];
    const input = {
      board,
      activeItemIds: ["iron_discipline", "crit_dice", "soul_gongan"],
      context: {
        freeMarketMod: { ad: 18, maxHp: 180 },
        extraBuffs: [{ attackSpeedPct: 0.25, damageDealtPct: 0.2 }],
      },
    };
    const a = evaluateTeamCombatPower(input);
    const b = evaluateTeamCombatPower(input);
    expect(a).toEqual(b);

    const sum =
      a.breakdown.units + a.breakdown.equipment + a.breakdown.traits + a.breakdown.itemsAndContext;
    expect(sum).toBe(a.total);
    expect(a.breakdown.units).toBeGreaterThan(0);
    expect(a.breakdown.equipment).toBeGreaterThan(0);
    expect(a.breakdown.traits).toBeGreaterThan(0);
    expect(a.breakdown.itemsAndContext).toBeGreaterThan(0);
    expect(computeTeamPowerRating(board, input.activeItemIds, input.context)).toBe(a.total);
  });

  it("increases monotonically with star level, Mihoyo constellation, signature level, and 1-cost growth stacks", () => {
    const star1 = computeTeamPowerRating([
      { uid: "a", unitId: "bingbing", star: 1, col: 1, row: 3, equipmentIds: [] },
    ]);
    const star2 = computeTeamPowerRating([
      { uid: "a", unitId: "bingbing", star: 2, col: 1, row: 3, equipmentIds: [] },
    ]);
    const star3 = computeTeamPowerRating([
      { uid: "a", unitId: "bingbing", star: 3, col: 1, row: 3, equipmentIds: [] },
    ]);
    expect(star2).toBeGreaterThan(star1);
    expect(star3).toBeGreaterThan(star2);

    const c0 = computeTeamPowerRating([
      { uid: "m", unitId: "kaibao", star: 2, col: 5, row: 3, constellation: 0, equipmentIds: [] },
    ]);
    const c3 = computeTeamPowerRating([
      { uid: "m", unitId: "kaibao", star: 2, col: 5, row: 3, constellation: 3, equipmentIds: [] },
    ]);
    const c6 = computeTeamPowerRating([
      { uid: "m", unitId: "kaibao", star: 2, col: 5, row: 3, constellation: 6, equipmentIds: [] },
    ]);
    expect(c3).toBeGreaterThan(c0);
    expect(c6).toBeGreaterThan(c3);

    const sig0 = computeTeamPowerRating([
      { uid: "m", unitId: "kaibao", star: 2, col: 5, row: 3, equipmentIds: ["sig_kaibao"] },
    ]);
    const sig4 = computeTeamPowerRating([
      { uid: "m", unitId: "kaibao", star: 2, col: 5, row: 3, equipmentIds: ["sig_kaibao+4"] },
    ]);
    expect(sig4).toBeGreaterThan(sig0);

    const grow0 = computeTeamPowerRating([
      {
        uid: "g",
        unitId: "wol_squire",
        star: 2,
        col: 5,
        row: 3,
        growthStacks: 0,
        equipmentIds: [],
      },
    ]);
    const grow15 = computeTeamPowerRating([
      {
        uid: "g",
        unitId: "wol_squire",
        star: 2,
        col: 5,
        row: 3,
        growthStacks: 15,
        equipmentIds: [],
      },
    ]);
    expect(grow15).toBeGreaterThan(grow0);
  });

  it("models major traits including Mecha turret summons, Uesugi cascade, and Free Market context", () => {
    // Mecha (1) adds autonomous turret into unitPowers
    const mechaBoard: BoardUnitInstance[] = [
      { uid: "m1", unitId: "luli", star: 2, col: 5, row: 3, equipmentIds: [] },
      { uid: "m2", unitId: "dandan", star: 2, col: 5, row: 2, equipmentIds: [] },
    ];
    const mechaEval = evaluateTeamCombatPower({ board: mechaBoard });
    expect(mechaEval.unitPowers.some((u) => u.unitId === "mecha_turret")).toBe(true);
    expect(mechaEval.breakdown.traits).toBeGreaterThan(0);

    // Free Market: explicit empty modifier != mirror fallback; long > neutral > short
    const fmBoard: BoardUnitInstance[] = [
      { uid: "f1", unitId: "market_guard", star: 2, col: 5, row: 3, equipmentIds: [] },
      { uid: "f2", unitId: "market_analyst", star: 2, col: 1, row: 3, equipmentIds: [] },
    ];
    const fmEmpty = computeTeamPowerRating(fmBoard, [], { freeMarketMod: {} });
    const fmLong = computeTeamPowerRating(fmBoard, [], {
      freeMarketMod: { maxHp: 300, ad: 30, attackSpeedPct: 0.2 },
    });
    const fmShort = computeTeamPowerRating(fmBoard, [], {
      freeMarketMod: { ad: -25, attackSpeedPct: -0.2, damageDealtPct: -0.15 },
    });
    const fmFallback = evaluateTeamCombatPower({
      board: fmBoard,
      useMirrorMarketFallback: true,
    }).total;
    expect(fmLong).toBeGreaterThan(fmEmpty);
    expect(fmEmpty).toBeGreaterThan(fmShort);
    expect(fmFallback).toBeGreaterThan(fmEmpty);
  });

  it("rewards proper frontline/backline and Col-3 assassin positioning", () => {
    const proper: BoardUnitInstance[] = [
      { uid: "t", unitId: "dandan", star: 2, col: 5, row: 3, equipmentIds: [] },
      { uid: "c", unitId: "bingbing", star: 2, col: 1, row: 3, equipmentIds: [] },
    ];
    const reversed: BoardUnitInstance[] = [
      { uid: "t", unitId: "dandan", star: 2, col: 1, row: 3, equipmentIds: [] },
      { uid: "c", unitId: "bingbing", star: 2, col: 5, row: 3, equipmentIds: [] },
    ];
    const evalProper = evaluateTeamCombatPower({ board: proper });
    const evalReversed = evaluateTeamCombatPower({ board: reversed });
    expect(evalProper.formationFactor).toBeGreaterThan(evalReversed.formationFactor);
    expect(evalProper.total).toBeGreaterThan(evalReversed.total);

    const assassinMid = computeTeamPowerRating([
      { uid: "t", unitId: "dandan", star: 2, col: 5, row: 3, equipmentIds: [] },
      { uid: "a", unitId: "xiangshao", star: 2, col: 3, row: 3, equipmentIds: [] },
    ]);
    const assassinFront = computeTeamPowerRating([
      { uid: "t", unitId: "dandan", star: 2, col: 5, row: 3, equipmentIds: [] },
      { uid: "a", unitId: "xiangshao", star: 2, col: 5, row: 2, equipmentIds: [] },
    ]);
    expect(assassinMid).toBeGreaterThan(assassinFront);
  });

  it("computes strictly scaling dynamic PVE milestone wave power ratings", () => {
    const milestoneRounds = [1, 5, 10, 15, 20, 25, 30, 40] as const;
    const powers = milestoneRounds.map((r) => {
      const wave = buildPveOpponentForRound(r, 2026);
      expect(wave.powerRating).toBe(computeTeamPowerRating(wave.board, []));
      return wave.powerRating;
    });
    for (let i = 1; i < powers.length; i += 1) {
      expect(powers[i]).toBeGreaterThan(powers[i - 1]);
    }
  });

  it("projects matchmaking entry power above current board power and classifies matchup labels", () => {
    const run = createNewRun(20261214);
    run.round = 6;
    run.gold = 20;
    const current = computeTeamPowerRating(run.board, []);
    const entryLowGold = estimateMatchmakingEntryPower({ ...run, gold: 2, equipmentBag: [] });
    const entryHighGold = estimateMatchmakingEntryPower({ ...run, gold: 25, equipmentBag: [] });
    const entryWithBag = estimateMatchmakingEntryPower({
      ...run,
      gold: 25,
      equipmentBag: ["deathblade", "sword"],
    });

    expect(entryLowGold).toBeGreaterThanOrEqual(current);
    expect(entryHighGold).toBeGreaterThan(entryLowGold);
    expect(entryWithBag).toBeGreaterThan(entryHighGold);

    expect(describePowerMatchup(1250, 1000).label).toBe("战力占优");
    expect(describePowerMatchup(1000, 1000).label).toBe("势均力敌");
    expect(describePowerMatchup(820, 1000).label).toBe("略有压力");
    expect(describePowerMatchup(600, 1000).label).toBe("高压强敌");
    expect(describePowerMatchup(500, 0).label).toBe("未知");
  });

  it("accounts for lifesteal and omnivamp modifiers in team ehp and total power", () => {
    const board: BoardUnitInstance[] = [
      { uid: "u1", unitId: "dandan", star: 2, col: 5, row: 3, equipmentIds: [] },
      { uid: "u2", unitId: "rhodes_caster", star: 2, col: 1, row: 3, equipmentIds: [] },
    ];
    const baseline = evaluateTeamCombatPower({ board });
    const withLifesteal = evaluateTeamCombatPower({
      board,
      context: { extraBuffs: [{ lifesteal: 0.25 }] },
    });
    const withOmnivamp = evaluateTeamCombatPower({
      board,
      context: { extraBuffs: [{ omnivamp: 0.25 }] },
    });

    expect(withLifesteal.totalEhp).toBeGreaterThan(baseline.totalEhp);
    expect(withLifesteal.total).toBeGreaterThan(baseline.total);
    expect(withOmnivamp.totalEhp).toBeGreaterThan(baseline.totalEhp);
    expect(withOmnivamp.total).toBeGreaterThan(baseline.total);
  });

  it("evaluates v0.2 roguelike items, unit buffs, Thief's Gloves, and Mihoyo virtual constellation", () => {
    const baseBoard: BoardUnitInstance[] = [
      { uid: "u1", unitId: "kaibao", star: 2, col: 5, row: 3, equipmentIds: [] },
      { uid: "u2", unitId: "bingbing", star: 2, col: 1, row: 3, equipmentIds: [] },
    ];
    const basePower = computeTeamPowerRating(baseBoard, []);

    expect(computeTeamPowerRating(baseBoard, ["shield_brooch"])).toBeGreaterThan(basePower);
    expect(computeTeamPowerRating(baseBoard, ["crowbar"])).toBeGreaterThan(basePower);
    expect(computeTeamPowerRating(baseBoard, ["will_o_wisp"])).toBeGreaterThan(basePower);
    expect(computeTeamPowerRating(baseBoard, ["recruit_order_mihoyo"])).toBeGreaterThan(basePower);

    const piggyLowGold = computeTeamPowerRating(baseBoard, ["piggy_bank"], { gold: 0 });
    const piggyHighGold = computeTeamPowerRating(baseBoard, ["piggy_bank"], { gold: 100 });
    expect(piggyHighGold).toBeGreaterThan(piggyLowGold);

    const buffedBoard: BoardUnitInstance[] = [
      { ...baseBoard[0], buffs: { ironDiscipline: 1 } },
      baseBoard[1],
    ];
    expect(computeTeamPowerRating(buffedBoard, [])).toBeGreaterThan(basePower);

    const tgBoard: BoardUnitInstance[] = [
      { ...baseBoard[0], equipmentIds: ["thiefs_gloves"] },
      baseBoard[1],
    ];
    expect(computeTeamPowerRating(tgBoard, [])).toBeGreaterThan(basePower);
  });
});
