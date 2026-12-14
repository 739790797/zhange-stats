import { describe, expect, it } from "vitest";
import { POOL_COPIES_BY_COST } from "@/features/autochess/data/economy";
import {
  findEquipmentRecipe,
  getEquipmentDef,
  getEquipmentDisplayName,
} from "@/features/autochess/data/equipment";
import { STOCK_MAP, formatStockOrderStatPreview } from "@/features/autochess/data/freeMarket";
import { getRogueItemDef } from "@/features/autochess/data/items";
import { UNIT_DEFINITIONS, getUnitDef, unitCopiesForStar } from "@/features/autochess/data/units";
import {
  MIHOYO_UNIT_PITY_GOLD,
  MIHOYO_UNIT_SINGLE_COST,
  MIHOYO_UNIT_TEN_COST,
  MIHOYO_WEAPON_PITY_GOLD,
  MIHOYO_WEAPON_SINGLE_COST,
  activateConsumableItem,
  applyMihoyoShard,
  buyShopEquipment,
  buyShopItem,
  buyShopUnit,
  chooseMilestoneReward,
  chooseTargetedRecruit,
  cancelBlockedRecruit,
  isRecruitBlocked,
  closeAllFreeMarketPositions,
  closeFreeMarketPosition,
  combineBagComponents,
  createNewRun,
  enterEndlessMode,
  equipItemToUnit,
  getEffectiveMaxPopulation,
  getFreeMarketEffectsForRun,
  getFreeMarketTier,
  isMihoyoIntelActive,
  mergeMihoyoUnits,
  normalizeRunState,
  openFreeMarketPosition,
  placeBenchUnitOnBoard,
  pullMihoyoGacha,
  refreshShop,
  resolveRoundAfterBattle,
  sellUnit,
  sellMihoyoShard,
  setMihoyoVersionAnswer,
  toggleShopLock,
  unequipItemFromUnit,
} from "@/features/autochess/engine/runManager";
import type { BattleResult, OpponentSnapshotPayload } from "@/features/autochess/engine/types";

function totalPoolAccounting(state: ReturnType<typeof createNewRun>): Record<string, number> {
  const totals: Record<string, number> = { ...state.pool };
  for (const offer of state.shop.units) {
    if (!offer.purchased && offer.unitId) {
      totals[offer.unitId] = (totals[offer.unitId] ?? 0) + 1;
    }
  }
  for (const u of state.board) {
    totals[u.unitId] = (totals[u.unitId] ?? 0) + unitCopiesForStar(u.star);
  }
  for (const u of state.bench) {
    totals[u.unitId] = (totals[u.unitId] ?? 0) + unitCopiesForStar(u.star);
  }
  return totals;
}

function makeBattleResult(
  winner: "ally" | "enemy" | "draw",
  extra: Partial<BattleResult> = {},
): BattleResult {
  return {
    seed: 1,
    winner,
    durationTicks: 100,
    durationSec: 5,
    enteredFrenzy: false,
    allySurvivors: winner === "ally" ? 2 : 0,
    allySurvivorStars: winner === "ally" ? 3 : 0,
    enemySurvivors: winner === "enemy" ? 3 : 0,
    enemySurvivorStars: winner === "enemy" ? 4 : 0,
    allyDamageTotal: 500,
    enemyDamageTotal: 500,
    telemetry: [],
    highlights: [],
    ...extra,
  };
}

const dummyOpponent: OpponentSnapshotPayload = {
  source: "pve",
  opponentName: "测试对手",
  roundNum: 1,
  powerRating: 100,
  board: [],
  itemIds: [],
};

describe("autochess runManager state machine", () => {
  it("conserves personal finite card pool across init, refresh, buy, merge, and sell", () => {
    let state = createNewRun(2026);
    state.gold = 200;

    const verifyConservation = () => {
      const totals = totalPoolAccounting(state);
      for (const def of UNIT_DEFINITIONS) {
        expect(totals[def.id]).toBe(POOL_COPIES_BY_COST[def.cost]);
      }
    };

    verifyConservation();
    for (let i = 0; i < 6; i += 1) {
      state = refreshShop(state).state;
      verifyConservation();
      const buyableIdx = state.shop.units.findIndex((o) => !o.purchased && o.unitId);
      if (buyableIdx >= 0) {
        state = buyShopUnit(state, buyableIdx).state;
        verifyConservation();
      }
    }

    if (state.bench.length > 0) {
      state = sellUnit(state, state.bench[0].uid).state;
      verifyConservation();
    }
  });

  it("auto-merges 3 identical 1-star units into a 2-star unit while preserving Mihoyo constellation", () => {
    let state = createNewRun(77);
    state.gold = 50;
    state.board = [
      {
        uid: "b1",
        unitId: "kaibao",
        star: 1,
        col: 1,
        row: 1,
        constellation: 2,
        equipmentIds: ["sword"],
      },
    ];
    state.bench = [
      { uid: "bn1", unitId: "kaibao", star: 1, constellation: 1, equipmentIds: ["bow"] },
    ];
    state.shop.units[0] = { slot: 0, unitId: "kaibao", cost: 4, purchased: false };

    const res = buyShopUnit(state, 0);
    expect(res.error).toBeUndefined();
    expect(res.state.board.length).toBe(1);
    expect(res.state.board[0].star).toBe(2);
    expect(res.state.board[0].constellation).toBe(3); // Preserved sum of constellations (2 + 1)
    expect(res.state.board[0].equipmentIds).toEqual(["sword", "bow"]);
    expect(res.state.bench.length).toBe(0);
  });

  it("combines equipment components on unit and allows lossless unequip in prep phase", () => {
    let state = createNewRun(88);
    const unitUid = state.board[0].uid;
    state.equipmentBag = ["sword", "bow", "spatula", "spatula"];

    let r = equipItemToUnit(state, 0, unitUid);
    state = r.state;
    expect(state.board[0].equipmentIds).toEqual(["sword"]);

    r = equipItemToUnit(state, 0, unitUid);
    state = r.state;
    expect(r.combinedName).toBe(findEquipmentRecipe("sword", "bow")?.name);
    expect(state.board[0].equipmentIds).toEqual(["giant_slayer"]);

    const uRes = unequipItemFromUnit(state, unitUid, 0);
    expect(uRes.state.board[0].equipmentIds).toEqual([]);
    expect(uRes.state.equipmentBag).toContain("giant_slayer");

    const popBefore = getEffectiveMaxPopulation(state);
    state.equipmentBag = ["tactician_crown"];
    expect(getEffectiveMaxPopulation(state)).toBe(popBefore + 1);

    state.gold = 20;
    state.shop.equipment[0] = { slot: 0, equipmentId: "vest", cost: 3, purchased: false };
    state = buyShopEquipment(state, 0).state;
    expect(state.equipmentBag).toContain("vest");
  });

  it("handles draw with 0 HP loss and unchanged streak, and preserves locked shop", () => {
    let state = createNewRun(123);
    state.winStreak = 3;
    state.hp = 85;
    state = toggleShopLock(state);
    const prevUnits = state.shop.units.map((u) => u.unitId);

    const { state: next, summary } = resolveRoundAfterBattle(
      state,
      makeBattleResult("draw"),
      dummyOpponent,
    );
    expect(summary.hpDelta).toBe(0);
    expect(next.hp).toBe(85);
    expect(next.winStreak).toBe(3);
    expect(next.shop.units.map((u) => u.unitId)).toEqual(prevUnits);
    expect(next.shop.locked).toBe(false);
  });

  it("keeps player on R20 on boss loss while alive, and opens reward -> endless choice on R20 win", () => {
    let state = createNewRun(555);
    state.round = 20;
    state.stage = 4;
    state.hp = 60;

    const afterLoss = resolveRoundAfterBattle(state, makeBattleResult("enemy"), dummyOpponent);
    expect(afterLoss.summary.retryingR20).toBe(true);
    expect(afterLoss.state.round).toBe(20);
    expect(afterLoss.state.cleared).toBe(false);
    expect(afterLoss.state.hp).toBeLessThan(60);

    const afterWin = resolveRoundAfterBattle(
      afterLoss.state,
      makeBattleResult("ally"),
      dummyOpponent,
    );
    expect(afterWin.state.phase).toBe("reward");
    expect(afterWin.state.cleared).toBe(true);
    expect(afterWin.state.pendingReward?.optionItemIds.length).toBe(3);

    const pickedId = afterWin.state.pendingReward!.optionItemIds[0];
    const afterReward = chooseMilestoneReward(afterWin.state, pickedId);
    expect(afterReward.state.phase).toBe("endless_choice");

    const endlessState = enterEndlessMode(afterReward.state);
    expect(endlessState.isEndless).toBe(true);
    expect(endlessState.round).toBe(21);
    expect(endlessState.phase).toBe("prep");
  });

  it("enforces dynamic population cap when placing bench units on board", () => {
    let state = createNewRun(321);
    state.level = 3;
    state.board = [
      { uid: "a", unitId: "dandan", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "b", unitId: "bingbing", star: 1, col: 1, row: 1, equipmentIds: [] },
      { uid: "c", unitId: "kaibao", star: 1, col: 5, row: 2, equipmentIds: [] },
    ];
    state.bench = [{ uid: "d", unitId: "xiangshao", star: 1, equipmentIds: [] }];

    const blocked = placeBenchUnitOnBoard(state, "d", 4, 4);
    expect(blocked.error).toContain("人口已满");

    const swapped = placeBenchUnitOnBoard(state, "d", 5, 1);
    expect(swapped.error).toBeUndefined();
    expect(swapped.state.board.some((u) => u.uid === "d")).toBe(true);
    expect(swapped.state.bench.some((u) => u.uid === "a")).toBe(true);
  });

  it("unlocks Agent-exclusive equipment and special units in shop only when Agent trait is active", () => {
    let state = createNewRun(909);
    state.gold = 300;
    state.level = 8;
    state.board = [{ uid: "g1", unitId: "dandan", star: 1, col: 5, row: 1, equipmentIds: [] }];
    for (let i = 0; i < 15; i += 1) {
      state = refreshShop(state).state;
      for (const u of state.shop.units) {
        if (u.unitId) expect(getUnitDef(u.unitId)?.shopRequiresTrait).not.toBe("agent");
      }
      for (const e of state.shop.equipment) {
        if (e.equipmentId)
          expect(getEquipmentDef(e.equipmentId)?.shopRequiresTrait).not.toBe("agent");
      }
    }

    // Activate Agent (2): Crime17 + 陆离
    state.board = [
      { uid: "a1", unitId: "luli", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "a2", unitId: "crime17", star: 1, col: 1, row: 1, equipmentIds: [] },
    ];
    let sawSpecialEquip = false;
    let sawSpecialUnit = false;
    for (let i = 0; i < 25; i += 1) {
      state = refreshShop(state).state;
      if (
        state.shop.equipment.some(
          (e) => getEquipmentDef(e.equipmentId ?? "")?.shopRequiresTrait === "agent",
        )
      ) {
        sawSpecialEquip = true;
      }
      if (state.shop.units.some((u) => getUnitDef(u.unitId ?? "")?.shopRequiresTrait === "agent")) {
        sawSpecialUnit = true;
      }
    }
    expect(sawSpecialEquip).toBe(true);
    expect(sawSpecialUnit).toBe(true);
  });

  it("supports Mihoyo dual gacha banners, gold-spent pity, 8-tier 100% hit rate, drag-merge units & exclusive signature weapons (+1..+6), and +6 win economy", () => {
    let state = createNewRun(202601);
    state.gold = 500;
    state.board = [
      { uid: "m1", unitId: "kaibao", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "m2", unitId: "xiaolang", star: 1, col: 1, row: 1, equipmentIds: [] },
    ];
    expect(isMihoyoIntelActive(state)).toBe(true);

    // Pull unit banner repeatedly up to pity threshold -> guaranteed at least 1 hit
    let totalUnitHits = 0;
    const maxSinglePulls = Math.ceil(MIHOYO_UNIT_PITY_GOLD / MIHOYO_UNIT_SINGLE_COST);
    for (let i = 0; i < maxSinglePulls; i += 1) {
      const pull = pullMihoyoGacha(state, "unit", 1);
      expect(pull.error).toBeUndefined();
      state = pull.state;
      totalUnitHits += pull.hits.length;
    }
    expect(totalUnitHits).toBeGreaterThanOrEqual(1);
    expect(state.mihoyoShardBag.length).toBe(totalUnitHits);

    // Apply pulled shard onto matching board unit
    const shardUnitId = state.mihoyoShardBag[0];
    const matchingUnit = state.board.find((u) => u.unitId === shardUnitId)!;
    const applied = applyMihoyoShard(state, 0, matchingUnit.uid);
    expect(applied.error).toBeUndefined();
    expect(applied.newConstellation).toBe(1);
    state = applied.state;

    // Drag-merge identical Mihoyo units (bench -> board)
    state.bench.push({
      uid: "m_dup",
      unitId: "kaibao",
      star: 1,
      constellation: 1,
      equipmentIds: [],
    });
    const merged = mergeMihoyoUnits(state, "m_dup", "m1");
    expect(merged.error).toBeUndefined();
    expect(merged.newConstellation).toBeGreaterThanOrEqual(2);
    state = merged.state;

    // Pull weapon banner up to pity threshold -> guaranteed signature weapon for board Mihoyo
    let totalWeaponHits = 0;
    const maxWeaponPulls = Math.ceil(MIHOYO_WEAPON_PITY_GOLD / MIHOYO_WEAPON_SINGLE_COST);
    for (let i = 0; i < maxWeaponPulls; i += 1) {
      const pull = pullMihoyoGacha(state, "weapon", 1);
      expect(pull.error).toBeUndefined();
      state = pull.state;
      totalWeaponHits += pull.hits.length;
    }
    expect(totalWeaponHits).toBeGreaterThanOrEqual(1);

    // Signature weapon binding + bag/unit merge (+1..+6)
    state.equipmentBag = ["sig_kaibao", "sig_kaibao"];
    const wrongEquip = equipItemToUnit(state, 0, "m2"); // xiaolang cannot equip kaibao's signature
    expect(wrongEquip.error).toContain("仅限");

    const bagMerged = combineBagComponents(state, 0, 1);
    expect(bagMerged.error).toBeUndefined();
    expect(bagMerged.combinedName).toBe(getEquipmentDisplayName("sig_kaibao+1"));
    state = bagMerged.state;

    const eq1 = equipItemToUnit(state, 0, "m1");
    expect(eq1.error).toBeUndefined();
    state = eq1.state;
    state.equipmentBag.push("sig_kaibao+4");
    const eq2 = equipItemToUnit(state, state.equipmentBag.length - 1, "m1");
    expect(eq2.error).toBeUndefined();
    expect(eq2.state.board.find((u) => u.uid === "m1")!.equipmentIds).toContain("sig_kaibao+6");
    state = eq2.state;

    // Version Answer assignment
    const va = setMihoyoVersionAnswer(state, "m1");
    expect(va.error).toBeUndefined();
    expect(va.state.mihoyoVersionAnswerUid).toBe("m1");
    state = va.state;

    // +6 signature weapon grants +60% victory economy bonus on win
    const settled = resolveRoundAfterBattle(state, makeBattleResult("ally"), dummyOpponent);
    expect(settled.summary.mihoyoWinGold).toBeGreaterThan(0);

    // Activate 8 Mihoyo (all 7 units + soul_mihoyo) -> 10-pull MUST hit 10/10!
    state.board = [
      { uid: "u1", unitId: "mihoyo_traveler", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "u2", unitId: "mihoyo_geo_guard", star: 1, col: 5, row: 2, equipmentIds: [] },
      { uid: "u3", unitId: "mihoyo_quick_archer", star: 1, col: 1, row: 1, equipmentIds: [] },
      { uid: "u4", unitId: "fangkuairen", star: 1, col: 5, row: 3, equipmentIds: [] },
      { uid: "u5", unitId: "xiaolang", star: 1, col: 1, row: 2, equipmentIds: [] },
      { uid: "u6", unitId: "kaibao", star: 1, col: 4, row: 1, equipmentIds: [] },
      { uid: "u7", unitId: "mihoyo_archon", star: 1, col: 4, row: 2, equipmentIds: [] },
    ];
    state.items = [{ uid: "s1", itemId: "soul_mihoyo" }];
    state.gold = 200;
    const guaranteed10 = pullMihoyoGacha(state, "unit", 10);
    expect(guaranteed10.error).toBeUndefined();
    expect(guaranteed10.hits.length).toBe(10);
  });

  it("supports roguelike Targeted Faction Recruit modal, 1-cost growth stacks, and V1->V2 save normalization", () => {
    let state = createNewRun(4040);
    state.items.push({ uid: "rec_1", itemId: "recruit_order_mihoyo" });

    const opened = activateConsumableItem(state, "rec_1");
    expect(opened.error).toBeUndefined();
    expect(opened.state.pendingRecruit?.optionUnitIds.length).toBe(3);

    const chosenId = opened.state.pendingRecruit!.optionUnitIds[0];
    expect(getUnitDef(chosenId)?.factions.includes("mihoyo")).toBe(true);

    const recruited = chooseTargetedRecruit(opened.state, chosenId);
    expect(recruited.error).toBeUndefined();
    expect(recruited.state.pendingRecruit).toBeNull();
    expect(recruited.state.bench.some((u) => u.unitId === chosenId)).toBe(true);

    // Free Market targeted recruit consumable (华尔街猎头令)
    const fmRecruitState = recruited.state;
    fmRecruitState.items.push({ uid: "rec_fm", itemId: "recruit_order_free_market" });
    const openedFm = activateConsumableItem(fmRecruitState, "rec_fm");
    expect(openedFm.error).toBeUndefined();
    expect(openedFm.state.pendingRecruit?.optionUnitIds.length).toBe(3);
    expect(
      openedFm.state.pendingRecruit!.optionUnitIds.every((id) =>
        getUnitDef(id)?.factions.includes("free_market"),
      ),
    ).toBe(true);
    expect(formatStockOrderStatPreview("stock_hp", "long", 20)).toBe("+240 生命");
    expect(formatStockOrderStatPreview("stock_pen", "short", 20)).toBe("伤害 -8%");

    // 1-cost growth unit gains permanent stacks after round settlement
    let growthState = createNewRun(5050);
    growthState.board = [
      { uid: "g_hp", unitId: "wol_squire", star: 1, col: 5, row: 1, equipmentIds: [] },
    ];
    const afterRound = resolveRoundAfterBattle(
      growthState,
      makeBattleResult("ally"),
      dummyOpponent,
    );
    expect(afterRound.state.board[0].growthStacks).toBe(1);

    // normalizeRunState backfills V2/V3 fields & migrates legacy Endfield IDs cleanly
    const legacy = { ...growthState } as unknown as Record<string, unknown>;
    delete legacy.mihoyoGacha;
    delete legacy.mihoyoShardBag;
    delete legacy.pendingRecruit;
    delete legacy.freeMarket;
    legacy.board = [
      {
        uid: "old_ef",
        unitId: "endfield_caster",
        star: 1,
        col: 1,
        row: 1,
        equipmentIds: ["endfield_emblem"],
      },
    ];
    legacy.items = [{ uid: "old_soul", itemId: "soul_endfield" }];
    const normalized = normalizeRunState(legacy as unknown as typeof growthState);
    expect(normalized.mihoyoGacha.unitGoldSpent).toBe(0);
    expect(normalized.mihoyoShardBag).toEqual([]);
    expect(normalized.pendingRecruit).toBeNull();
    expect(normalized.freeMarket.positions).toEqual([]);
    expect(normalized.freeMarket.quotes.stock_hp.price).toBe(STOCK_MAP.stock_hp.initialPrice);
    expect(normalized.board[0].unitId).toBe("market_analyst");
    expect(normalized.board[0].equipmentIds).toEqual(["free_market_emblem"]);
    expect(normalized.items[0].itemId).toBe("soul_free_market");
  });

  it("supports Free Market (2/4/6) trading, leveraged shorting, damage-scaled quotes, forced liquidation, and <2 halt/freeze", () => {
    let state = createNewRun(8888);
    state.gold = 120;
    state.board = [
      { uid: "f0", unitId: "market_analyst", star: 1, col: 1, row: 1, equipmentIds: [] },
    ];
    // <2 Free Market: cannot open positions
    expect(getFreeMarketTier(state)).toBe(0);
    expect(openFreeMarketPosition(state, "stock_hp", "long", 1, 10).error).toContain("自由市场(2)");

    // Activate (2): spot long unlocked; leverage & short still locked
    state.board.push({
      uid: "f1",
      unitId: "market_guard",
      star: 1,
      col: 5,
      row: 1,
      equipmentIds: [],
    });
    expect(getFreeMarketTier(state)).toBe(2);
    expect(openFreeMarketPosition(state, "stock_ad", "long", 2, 10).error).toContain("自由市场(4)");
    expect(openFreeMarketPosition(state, "stock_ad", "short", 1, 10).error).toContain(
      "自由市场(6)",
    );

    const openLong = openFreeMarketPosition(state, "stock_ad", "long", 1, 10);
    expect(openLong.error).toBeUndefined();
    expect(openLong.state.gold).toBe(110);
    state = openLong.state;

    // Immediate close at 0% move returns exact margin (no rounding arbitrage)
    const closedZero = closeFreeMarketPosition(state, openLong.position!.uid);
    expect(closedZero.error).toBeUndefined();
    expect(closedZero.returnedGold).toBe(10);
    expect(closedZero.pnl).toBe(0);
    state = closedZero.state;

    // Activate (6): unlocks 2x/3x leverage AND leveraged shorting with no circuit breaker
    state.board.push(
      { uid: "f2", unitId: "market_trader", star: 1, col: 4, row: 1, equipmentIds: [] },
      { uid: "f3", unitId: "market_hft", star: 1, col: 1, row: 2, equipmentIds: [] },
      { uid: "f4", unitId: "market_banker", star: 1, col: 2, row: 2, equipmentIds: [] },
      { uid: "f5", unitId: "tarkov_killa", star: 1, col: 5, row: 2, equipmentIds: [] },
    );
    expect(getFreeMarketTier(state)).toBe(6);

    // Open a 3x long on high-volatility HFT (stock_as) and a 3x short on ATK (stock_ad)
    const levLong = openFreeMarketPosition(state, "stock_as", "long", 3, 10);
    expect(levLong.error).toBeUndefined();
    state = levLong.state;
    const levShort = openFreeMarketPosition(state, "stock_ad", "short", 3, 10);
    expect(levShort.error).toBeUndefined();
    state = levShort.state;
    expect(state.freeMarket.positions.length).toBe(2);

    // Battle draw -> 0% price movement
    const afterDraw = resolveRoundAfterBattle(state, makeBattleResult("draw"), dummyOpponent);
    expect(afterDraw.state.freeMarket.quotes.stock_as.price).toBe(10);
    expect(afterDraw.state.freeMarket.quotes.stock_ad.price).toBe(10);
    state = afterDraw.state;

    // 1st heavy defeat in Stage 4 (hp loss >= 22) -> stock_as (-22% -> 7.8g), stock_ad (-16% -> 8.4g)
    // 3x long on stock_as survives 1 bad loss (equity = 10 + (7.8 - 10) * 3 = 3.4g > 1.0g)
    state.round = 16;
    state.stage = 4;
    state.hp = 90;
    const loss1 = resolveRoundAfterBattle(
      state,
      makeBattleResult("enemy", { enemySurvivors: 8, enemySurvivorStars: 16 }),
      dummyOpponent,
    );
    expect(loss1.state.freeMarket.quotes.stock_as.price).toBe(7.8);
    expect(loss1.state.freeMarket.quotes.stock_ad.price).toBe(8.4);
    expect(loss1.summary.freeMarketLiquidatedCount).toBe(0);
    expect(loss1.state.freeMarket.positions.length).toBe(2);
    state = loss1.state;

    // 2nd consecutive heavy defeat -> stock_as drops another -22% (7.8 -> 6.1g), equity <= 1.0g -> FORCED LIQUIDATION!
    // Meanwhile 3x short on stock_ad drops another -16% (8.4 -> 7.1g) and profits!
    const loss2 = resolveRoundAfterBattle(
      state,
      makeBattleResult("enemy", { enemySurvivors: 8, enemySurvivorStars: 16 }),
      dummyOpponent,
    );
    expect(loss2.state.freeMarket.quotes.stock_as.price).toBe(6.1);
    expect(loss2.state.freeMarket.quotes.stock_ad.price).toBe(7.1);
    expect(loss2.summary.freeMarketLiquidatedCount).toBe(1);
    expect(loss2.state.freeMarket.liquidatedCount).toBe(1);
    // Only the profitable 3x short survives
    expect(loss2.state.freeMarket.positions.length).toBe(1);
    expect(loss2.state.freeMarket.positions[0].stockId).toBe("stock_ad");
    expect(loss2.state.gold).toBeGreaterThanOrEqual(0);
    state = loss2.state;

    // Close the profitable 3x short: entry 10 -> 7.1, shares = 3, pnl = +8.7 -> equity 18.7 -> floor 18g
    const closedShort = closeFreeMarketPosition(state, state.freeMarket.positions[0].uid);
    expect(closedShort.error).toBeUndefined();
    expect(closedShort.returnedGold).toBe(18);
    expect(closedShort.pnl).toBe(8);
    state = closedShort.state;

    // Open a 3x short on stock_as at 6.1g: 1st heavy win (+22% -> 7.4g) survives; 2nd consecutive heavy win (+22% -> 9.0g) liquidates!
    state.round = 16;
    state.stage = 4;
    const shortAs = openFreeMarketPosition(state, "stock_as", "short", 3, 10);
    expect(shortAs.error).toBeUndefined();
    state = shortAs.state;
    const win1 = resolveRoundAfterBattle(
      state,
      makeBattleResult("ally", { allySurvivors: 8, allySurvivorStars: 16 }),
      dummyOpponent,
    );
    expect(win1.state.freeMarket.quotes.stock_as.price).toBe(7.4);
    expect(win1.summary.freeMarketLiquidatedCount).toBe(0);
    state = win1.state;

    const win2 = resolveRoundAfterBattle(
      state,
      makeBattleResult("ally", { allySurvivors: 8, allySurvivorStars: 16 }),
      dummyOpponent,
    );
    expect(win2.state.freeMarket.quotes.stock_as.price).toBe(9);
    expect(win2.summary.freeMarketLiquidatedCount).toBe(1);
    expect(win2.state.freeMarket.positions.length).toBe(0);
    state = win2.state;

    // Price clamping: repeatedly winning caps stock_hp at maxPrice (25g)
    state.round = 16;
    state.stage = 4;
    state.freeMarket.quotes.stock_hp.price = 24;
    const cappedWin = resolveRoundAfterBattle(
      state,
      makeBattleResult("ally", { allySurvivors: 8, allySurvivorStars: 16 }),
      dummyOpponent,
    );
    expect(cappedWin.state.freeMarket.quotes.stock_hp.price).toBe(STOCK_MAP.stock_hp.maxPrice);
    state = cappedWin.state;

    // Halt / freeze (<2 Free Market): prices stop moving, team effects pause, manual close still works
    const openHp = openFreeMarketPosition(state, "stock_hp", "long", 1, 10);
    expect(openHp.error).toBeUndefined();
    state = openHp.state;
    expect(getFreeMarketEffectsForRun(state).modifier.maxHp).toBeGreaterThan(0);

    // Drop down to 1 Free Market unit -> market halts & freezes
    state.board = [state.board[0]];
    expect(getFreeMarketTier(state)).toBe(0);
    expect(getFreeMarketEffectsForRun(state).modifier).toEqual({});

    const frozenPrice = state.freeMarket.quotes.stock_hp.price;
    const afterFrozenBattle = resolveRoundAfterBattle(
      state,
      makeBattleResult("ally", { allySurvivors: 6, allySurvivorStars: 12 }),
      dummyOpponent,
    );
    expect(afterFrozenBattle.state.freeMarket.quotes.stock_hp.price).toBe(frozenPrice);
    expect(afterFrozenBattle.summary.freeMarketSummary).toContain("停盘冻结");

    // Manual close all still works while halted/frozen
    const closedAll = closeAllFreeMarketPositions(afterFrozenBattle.state);
    expect(closedAll.error).toBeUndefined();
    expect(closedAll.closedCount).toBe(1);
    expect(closedAll.returnedGold).toBe(10);
    expect(closedAll.state.freeMarket.positions.length).toBe(0);
  });

  it("caps Tarkov post-battle loot gold at 8 while still granting loot components", () => {
    let state = createNewRun(7171);
    state.board = [
      { uid: "t1", unitId: "tarkov_hatchet", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "t2", unitId: "tarkov_scav", star: 1, col: 5, row: 2, equipmentIds: [] },
    ];
    const bagBefore = state.equipmentBag.length;
    const { state: next, summary } = resolveRoundAfterBattle(
      state,
      makeBattleResult("ally", { allyTarkovLoot: 15 }),
      dummyOpponent,
    );
    expect(summary.tarkovGold).toBe(8);
    expect(summary.tarkovComponentGranted).toBe(true);
    expect(next.equipmentBag.length).toBe(bagBefore + 1);
  });

  it("sets Mihoyo unit 10-pull cost to 12g and enables R10 milestone Mihoyo transfer items when >=2 Mihoyo are on board", () => {
    expect(MIHOYO_UNIT_TEN_COST).toBe(12);

    let state = createNewRun(7272);
    state.gold = 30;
    state.board = [
      { uid: "m1", unitId: "kaibao", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "m2", unitId: "xiaolang", star: 1, col: 1, row: 1, equipmentIds: [] },
    ];
    const pull10 = pullMihoyoGacha(state, "unit", 10);
    expect(pull10.error).toBeUndefined();
    expect(pull10.state.gold).toBe(30 - 12);

    // Without Mihoyo(2+), epic Mihoyo transfer items never appear in R10 (common/rare pool)
    let seenTransferWithoutMihoyo = 0;
    let seenTransferWithMihoyo = 0;
    for (let s = 1; s <= 40; s += 1) {
      const noMihoyo = createNewRun(9000 + s);
      noMihoyo.round = 10;
      noMihoyo.stage = 2;
      noMihoyo.board = [{ uid: "g1", unitId: "dandan", star: 2, col: 5, row: 3, equipmentIds: [] }];
      const rNo = resolveRoundAfterBattle(noMihoyo, makeBattleResult("ally"), dummyOpponent);
      if (
        rNo.state.pendingReward?.optionItemIds.some(
          (id) => id === "mihoyo_emblem_pack" || id === "soul_mihoyo",
        )
      ) {
        seenTransferWithoutMihoyo += 1;
      }

      const withMihoyo = createNewRun(9000 + s);
      withMihoyo.round = 10;
      withMihoyo.stage = 2;
      withMihoyo.board = [
        { uid: "m1", unitId: "kaibao", star: 2, col: 5, row: 2, equipmentIds: [] },
        { uid: "m2", unitId: "xiaolang", star: 2, col: 1, row: 2, equipmentIds: [] },
      ];
      const rYes = resolveRoundAfterBattle(withMihoyo, makeBattleResult("ally"), dummyOpponent);
      if (
        rYes.state.pendingReward?.optionItemIds.some(
          (id) => id === "mihoyo_emblem_pack" || id === "soul_mihoyo",
        )
      ) {
        seenTransferWithMihoyo += 1;
      }
    }
    expect(seenTransferWithoutMihoyo).toBe(0);
    expect(seenTransferWithMihoyo).toBeGreaterThan(0);
  });

  it("never duplicates the same Agent hidden unit within a single shop refresh", () => {
    let state = createNewRun(7373);
    state.gold = 500;
    state.level = 6;
    state.board = [
      { uid: "a1", unitId: "luli", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "a2", unitId: "crime17", star: 1, col: 1, row: 1, equipmentIds: [] },
    ];
    let hiddenAppearances = 0;
    for (let i = 0; i < 60; i += 1) {
      state = refreshShop(state).state;
      const hiddenInShop = state.shop.units
        .map((o) => o.unitId)
        .filter((id): id is string => Boolean(id && getUnitDef(id)?.shopRequiresTrait === "agent"));
      hiddenAppearances += hiddenInShop.length;
      expect(new Set(hiddenInShop).size).toBe(hiddenInShop.length);
    }
    expect(hiddenAppearances).toBeGreaterThan(10);
  });

  it("yields exact +2 net gold from cash consumables red_envelope and quick_cash_bag", () => {
    const redEnv = getRogueItemDef("red_envelope")!;
    const cashBag = getRogueItemDef("quick_cash_bag")!;
    expect(redEnv.cost).toBe(3);
    expect(cashBag.cost).toBe(4);

    let state = createNewRun(7474);
    state.gold = 20;
    state.shop.items[0] = { slot: 0, itemId: "red_envelope", cost: redEnv.cost, purchased: false };
    state.shop.items[1] = {
      slot: 1,
      itemId: "quick_cash_bag",
      cost: cashBag.cost,
      purchased: false,
    };

    const r1 = buyShopItem(state, 0);
    expect(r1.error).toBeUndefined();
    expect(r1.state.gold).toBe(22);

    const r2 = buyShopItem(r1.state, 1);
    expect(r2.error).toBeUndefined();
    expect(r2.state.gold).toBe(18);
    const cashBagInst = r2.state.items.find((i) => i.itemId === "quick_cash_bag" && !i.consumed)!;
    const r3 = activateConsumableItem(r2.state, cashBagInst.uid);
    expect(r3.error).toBeUndefined();
    expect(r3.state.gold).toBe(24);
  });
});

describe("recruit recovery and banner economy", () => {
  function fullBench() {
    const run = createNewRun(71);
    run.board = [];
    run.bench = UNIT_DEFINITIONS.filter((u) => !u.factions.includes("mihoyo"))
      .slice(0, 9)
      .map((u, i) => ({ uid: `b${i}`, unitId: u.id, star: 1, equipmentIds: [] }));
    run.items = [{ uid: "ticket", itemId: "recruit_order_mihoyo" }];
    return run;
  }

  it("keeps the ticket and RNG when no choice fits on a full bench", () => {
    const run = fullBench();
    const before = structuredClone(run);
    const denied = activateConsumableItem(run, "ticket");
    expect(denied.error).toContain("备战席已满");
    expect(denied.state).toEqual(before);
    const afterSale = sellUnit(denied.state, "b0").state;
    expect(
      activateConsumableItem(afterSale, "ticket").state.pendingRecruit?.optionUnitIds,
    ).toHaveLength(3);
  });

  it("allows a full-bench promotion but cannot reroll a playable recruitment", () => {
    const run = fullBench();
    run.bench[0].unitId = run.bench[1].unitId = "mihoyo_traveler";
    const opened = activateConsumableItem(run, "ticket").state;
    expect(opened.pendingRecruit?.optionUnitIds).toContain("mihoyo_traveler");
    expect(cancelBlockedRecruit(opened).pendingRecruit).toEqual(opened.pendingRecruit);
    const picked = chooseTargetedRecruit(opened, "mihoyo_traveler");
    expect(picked.error).toBeUndefined();
    expect(picked.state.bench).toHaveLength(8);
    expect(picked.state.bench.find((u) => u.unitId === "mihoyo_traveler")?.star).toBe(2);
  });

  it("lets a saved impossible selection return to prep with just the consumed ticket", () => {
    const run = fullBench();
    run.items[0].consumed = true;
    run.items.push({ uid: "other", itemId: "recruit_order_free_market", consumed: true });
    run.pendingRecruit = {
      factionLabel: "米卫兵",
      optionUnitIds: ["mihoyo_geo_guard", "mihoyo_quick_archer", "mihoyo_traveler"],
    };
    expect(isRecruitBlocked(run)).toBe(true);
    const unblocked = cancelBlockedRecruit(normalizeRunState(run));
    expect(unblocked.pendingRecruit).toBeNull();
    expect(unblocked.items.filter((i) => !i.consumed).map((i) => i.uid)).toEqual(["ticket"]);
    expect(cancelBlockedRecruit(unblocked)).toEqual(unblocked);
  });

  function guaranteed() {
    const run = createNewRun(1234);
    run.level = 8;
    run.round = 18;
    run.gold = 12;
    run.board = UNIT_DEFINITIONS.filter((u) => u.factions.includes("mihoyo")).map((u, i) => ({
      uid: `u${i}`,
      unitId: u.id,
      star: 1,
      equipmentIds: [],
      col: 1 + (i % 5),
      row: 2 + Math.floor(i / 5),
    }));
    run.items = [{ uid: "s", itemId: "soul_mihoyo" }];
    return run;
  }

  it("cannot earn gold by recycling a guaranteed ten-pull", () => {
    const pull = pullMihoyoGacha(guaranteed(), "unit", 10);
    expect(pull.hits).toHaveLength(10);
    let run = pull.state;
    for (let i = 0; i < 10; i++) run = sellMihoyoShard(run, 0).state;
    expect(run.gold).toBe(10);
    expect(pullMihoyoGacha(run, "unit", 10).error).toContain("金币不足");
  });

  it.each([
    [1, 2],
    [10, 15],
  ] as const)("charges the documented price for %i weapon pulls", (count, cost) => {
    const run = guaranteed();
    run.gold = cost - 1;
    expect(pullMihoyoGacha(run, "weapon", count).error).toContain("金币不足");
    run.gold = cost;
    const result = pullMihoyoGacha(run, "weapon", count);
    expect(result.state.gold).toBe(0);
    expect(result.hits).toHaveLength(count);
  });
});
