import { describe, expect, it } from "vitest";
import { POOL_COPIES_BY_COST } from "@/features/autochess/data/economy";
import {
  COMPONENT_IDS,
  findEquipmentRecipe,
  getEquipmentDef,
  getEquipmentDisplayName,
  getEquipmentRecipesForItem,
} from "@/features/autochess/data/equipment";
import { STOCK_MAP, formatStockOrderStatPreview } from "@/features/autochess/data/freeMarket";
import { BOSS_ONLY_TRAIT_ITEM_IDS, getRogueItemDef } from "@/features/autochess/data/items";
import { UNIT_DEFINITIONS, getUnitDef, unitCopiesForStar } from "@/features/autochess/data/units";
import {
  ACT_MAP_MAX_DEPTH,
  getCurrentMapNode,
  getSelectableNextNodeIds,
  isCombatMapNode,
} from "@/features/autochess/engine/mapGenerator";
import {
  MIHOYO_UNIT_PITY_GOLD,
  MIHOYO_UNIT_SINGLE_COST,
  MIHOYO_UNIT_TEN_COST,
  MIHOYO_WEAPON_PITY_GOLD,
  MIHOYO_WEAPON_SINGLE_COST,
  activateConsumableItem,
  applyMihoyoShard,
  buyShopEquipment,
  buyShopNodeItem,
  buyShopUnit,
  buyXp,
  cancelBlockedRecruit,
  cancelForgeChoice,
  chooseCampfireAction,
  chooseForgeEquipment,
  clickRewardEntry,
  closeActiveRewardEntry,
  closeAllFreeMarketPositions,
  closeFreeMarketPosition,
  combineBagComponents,
  createNewRun,
  enterEndlessMode,
  enterMapNode,
  equipItemToUnit,
  getEffectiveMaxPopulation,
  getFreeMarketEffectsForRun,
  getFreeMarketTier,
  isMihoyoIntelActive,
  isPrepManagementPhase,
  isRecruitBlocked,
  leaveShopNode,
  mergeMihoyoUnits,
  normalizeRunState,
  openFreeMarketPosition,
  pickCampfireOption,
  pickRewardOption,
  placeBenchUnitOnBoard,
  pullMihoyoGacha,
  refreshShop,
  resolveRoundAfterBattle,
  sellMihoyoShard,
  sellUnit,
  setMihoyoVersionAnswer,
  skipAllRewards,
  skipCampfirePicker,
  toggleShopLock,
  unequipItemFromUnit,
  applyItemToUnit,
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

  it("handles draw with 0 HP loss and unchanged streak, and preserves locked shop across reward -> map_choice -> next node", () => {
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
    expect(next.phase).toBe("reward");
    expect(next.shop.units.map((u) => u.unitId)).toEqual(prevUnits);
    expect(next.shop.locked).toBe(false);

    const skipped = skipAllRewards(next);
    expect(skipped.error).toBeUndefined();
    expect(skipped.state.phase).toBe("map_choice");
    const nextIds = getSelectableNextNodeIds(skipped.state.currentMap).selectableIds;
    const entered = enterMapNode(skipped.state, nextIds[0]);
    expect(entered.error).toBeUndefined();
    expect(entered.state.shop.units.map((u) => u.unitId)).toEqual(prevUnits);
  });

  it("retries Act Boss on defeat with 0 reward choices, and unlocks endless mode upon clearing Act 3 Boss even via shortcut", () => {
    let state = createNewRun(555);
    state.act = 3;
    state.stage = 3;
    state.stepInMap = ACT_MAP_MAX_DEPTH;
    state.totalSteps = 26;
    state.round = 26;
    state.hp = 60;
    state.currentMap = {
      ...state.currentMap,
      act: 3,
      currentNodeId: "a3_d10_l1",
      nodes: [
        ...state.currentMap.nodes.slice(0, -1),
        { id: "a3_d10_l1", act: 3, depth: 10, lane: 1, kind: "boss", nextIds: [] },
      ],
    };
    state.roundLock = { seed: 999, opponent: { ...dummyOpponent, opponentName: "Act3Boss" } };

    // Boss loss while alive returns directly to prep with SAME roundLock and 0 reward choices
    const afterLoss = resolveRoundAfterBattle(
      state,
      makeBattleResult("enemy"),
      state.roundLock.opponent,
    );
    expect(afterLoss.summary.retryingR20).toBe(true);
    expect(afterLoss.state.phase).toBe("prep");
    expect(afterLoss.state.rewardHub).toBeNull();
    expect(afterLoss.state.roundLock?.seed).toBe(999);
    expect(afterLoss.state.cleared).toBe(false);
    expect(afterLoss.state.hp).toBeLessThan(60);

    // Boss victory opens StS2 rewardHub with rogue item 3-choice + bonus component entry
    const afterWin = resolveRoundAfterBattle(
      afterLoss.state,
      makeBattleResult("ally"),
      state.roundLock.opponent,
    );
    expect(afterWin.state.phase).toBe("reward");
    expect(afterWin.state.cleared).toBe(true);
    expect(afterWin.state.rewardHub?.entries.length).toBe(2);
    expect(afterWin.state.rewardHub?.activeEntryId).toBeNull();

    // Clicking first entry opens 3-choice; closing returns to hub
    const itemEntry = afterWin.state.rewardHub!.entries.find(
      (e) => e.kind === "rogue_item_choice",
    )!;
    const opened = clickRewardEntry(afterWin.state, itemEntry.id).state;
    expect(opened.rewardHub?.activeEntryId).toBe(itemEntry.id);
    expect(opened.rewardHub?.entries[0].optionItemIds?.length).toBe(3);
    const closed = closeActiveRewardEntry(opened);
    expect(closed.rewardHub?.activeEntryId).toBeNull();

    // Pick rogue item -> returns to hub because component_grant is still unclaimed; claim component -> endless_choice
    const pickedItemId = itemEntry.optionItemIds![0];
    const afterPick = pickRewardOption(opened, pickedItemId, itemEntry.id);
    expect(afterPick.error).toBeUndefined();
    expect(afterPick.state.phase).toBe("reward");
    const compEntry = afterPick.state.rewardHub!.entries.find((e) => e.kind === "component_grant")!;
    const bagBefore = afterPick.state.equipmentBag.length;
    const afterComp = clickRewardEntry(afterPick.state, compEntry.id);
    expect(afterComp.error).toBeUndefined();
    expect(afterComp.state.equipmentBag.length).toBe(bagBefore + 1);
    expect(afterComp.state.phase).toBe("endless_choice");

    const endlessState = enterEndlessMode(afterComp.state);
    expect(endlessState.isEndless).toBe(true);
    expect(endlessState.act).toBe(4);
    expect(endlessState.stepInMap).toBe(1);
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

  it("routes Agent-exclusive equipment and hidden drones exclusively through equipment shop Slot 0 when Agent(2+) is active, never in unit shop or Slots 1..5", () => {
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
        expect(e.offerKind).not.toBe("unit");
        expect(e.unitId ?? null).toBeNull();
        if (e.equipmentId)
          expect(getEquipmentDef(e.equipmentId)?.shopRequiresTrait).not.toBe("agent");
      }
    }

    // Activate Agent (2): Crime17 + 陆离 -> Slot 0 yields BOTH Agent equips and Agent drones, Slots 1..5 and shop.units yield ZERO
    state.board = [
      { uid: "a1", unitId: "luli", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "a2", unitId: "crime17", star: 1, col: 1, row: 1, equipmentIds: [] },
    ];
    let sawSpecialEquipInSlot0 = false;
    let sawAssaultDroneInSlot0 = false;
    let sawHealDroneInSlot0 = false;
    for (let i = 0; i < 45; i += 1) {
      state = refreshShop(state).state;
      for (const u of state.shop.units) {
        if (u.unitId) expect(getUnitDef(u.unitId)?.shopRequiresTrait).not.toBe("agent");
      }
      const slot0 = state.shop.equipment[0];
      if (slot0.offerKind === "unit") {
        if (slot0.unitId === "shd_drone") sawAssaultDroneInSlot0 = true;
        if (slot0.unitId === "shd_hunter") sawHealDroneInSlot0 = true;
      } else if (getEquipmentDef(slot0.equipmentId ?? "")?.shopRequiresTrait === "agent") {
        sawSpecialEquipInSlot0 = true;
      }
      for (const e of state.shop.equipment.slice(1)) {
        expect(e.offerKind).toBe("equipment");
        expect(e.unitId ?? null).toBeNull();
        expect(getEquipmentDef(e.equipmentId ?? "")?.shopRequiresTrait).not.toBe("agent");
      }
    }
    expect(sawSpecialEquipInSlot0).toBe(true);
    expect(sawAssaultDroneInSlot0).toBe(true);
    expect(sawHealDroneInSlot0).toBe(true);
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

  it("supports v0.2 Mihoyo invite relic (+1 virtual constellation, +6 win economy), Free Market insurance shatter, 1-cost growth stacks, and V1->V2 save normalization", () => {
    let state = createNewRun(4040);
    state.board = [
      { uid: "m5", unitId: "kaibao", star: 1, col: 5, row: 1, constellation: 5, equipmentIds: [] },
    ];
    state.items.push({ uid: "inv_1", itemId: "recruit_order_mihoyo", consumed: false });
    const winWithInvite = resolveRoundAfterBattle(state, makeBattleResult("ally"), dummyOpponent);
    // kaibao +5 + recruit_order_mihoyo(+1) reaches +6 (+60% victory economy)
    expect(winWithInvite.summary.mihoyoWinGold).toBeGreaterThan(0);

    // 保险 (recruit_order_free_market): prevents one Free Market drop on defeat when tier >= 2 and shatters once
    let fmState = createNewRun(4041);
    fmState.board = [
      { uid: "fm1", unitId: "market_guard", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "fm2", unitId: "market_analyst", star: 1, col: 1, row: 1, equipmentIds: [] },
    ];
    fmState.items = [
      { uid: "ins_1", itemId: "recruit_order_free_market", consumed: false, shattered: false },
    ];
    const insuredLoss = resolveRoundAfterBattle(
      fmState,
      makeBattleResult("enemy", { enemySurvivors: 5, enemySurvivorStars: 8 }),
      dummyOpponent,
    );
    expect(insuredLoss.summary.freeMarketInsured).toBe(true);
    expect(insuredLoss.state.items[0].shattered).toBe(true);
    expect(insuredLoss.state.freeMarket.quotes.stock_hp.price).toBe(
      STOCK_MAP.stock_hp.initialPrice,
    );

    // Shattered insurance does not protect a second defeat
    const secondLoss = resolveRoundAfterBattle(
      insuredLoss.state,
      makeBattleResult("enemy", { enemySurvivors: 5, enemySurvivorStars: 8 }),
      dummyOpponent,
    );
    expect(secondLoss.summary.freeMarketInsured).toBe(false);
    expect(secondLoss.state.freeMarket.quotes.stock_hp.price).toBeLessThan(
      STOCK_MAP.stock_hp.initialPrice,
    );

    expect(formatStockOrderStatPreview("stock_hp", "long", 20)).toBe("+240 最大生命值");
    expect(formatStockOrderStatPreview("stock_pen", "short", 20)).toBe("-8% 造成伤害");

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
    state = { ...afterDraw.state, phase: "prep" };

    // 1st heavy defeat in Stage 4 / Act 4 (hp loss >= 22) -> stock_as (-22% -> 7.8g), stock_ad (-16% -> 8.4g)
    // 3x long on stock_as survives 1 bad loss (equity = 10 + (7.8 - 10) * 3 = 3.4g > 1.0g)
    state.round = 16;
    state.stage = 4;
    state.act = 4;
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
    state = { ...loss1.state, phase: "prep" };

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
    state = { ...loss2.state, phase: "prep" };

    // Close the profitable 3x short: entry 10 -> 7.1, shares = 3, pnl = +8.7 -> equity 18.7 -> floor 18g
    const closedShort = closeFreeMarketPosition(state, state.freeMarket.positions[0].uid);
    expect(closedShort.error).toBeUndefined();
    expect(closedShort.returnedGold).toBe(18);
    expect(closedShort.pnl).toBe(8);
    state = closedShort.state;

    // Open a 3x short on stock_as at 6.1g: 1st heavy win (+22% -> 7.4g) survives; 2nd consecutive heavy win (+22% -> 9.0g) liquidates!
    state.round = 16;
    state.stage = 4;
    state.act = 4;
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
    state = { ...win1.state, phase: "prep" };

    const win2 = resolveRoundAfterBattle(
      state,
      makeBattleResult("ally", { allySurvivors: 8, allySurvivorStars: 16 }),
      dummyOpponent,
    );
    expect(win2.state.freeMarket.quotes.stock_as.price).toBe(9);
    expect(win2.summary.freeMarketLiquidatedCount).toBe(1);
    expect(win2.state.freeMarket.positions.length).toBe(0);
    state = { ...win2.state, phase: "prep" };

    // Price clamping: repeatedly winning caps stock_hp at maxPrice (25g)
    state.round = 16;
    state.stage = 4;
    state.act = 4;
    state.freeMarket.quotes.stock_hp.price = 24;
    const cappedWin = resolveRoundAfterBattle(
      state,
      makeBattleResult("ally", { allySurvivors: 8, allySurvivorStars: 16 }),
      dummyOpponent,
    );
    expect(cappedWin.state.freeMarket.quotes.stock_hp.price).toBe(STOCK_MAP.stock_hp.maxPrice);
    state = { ...cappedWin.state, phase: "prep" };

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

    // Manual close all still works while halted/frozen (after claiming/leaving reward to next prep/node)
    const closedAll = closeAllFreeMarketPositions({ ...afterFrozenBattle.state, phase: "prep" });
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

  it("sets Mihoyo unit 10-pull cost to 12g, keeps 11 Boss-only trait items exclusive to Boss victories, and favors board faction affinity", () => {
    expect(MIHOYO_UNIT_TEN_COST).toBe(12);
    expect(BOSS_ONLY_TRAIT_ITEM_IDS.size).toBe(11);
    expect(BOSS_ONLY_TRAIT_ITEM_IDS.has("recruit_order_mihoyo")).toBe(false);
    expect(BOSS_ONLY_TRAIT_ITEM_IDS.has("recruit_order_any")).toBe(false);
    expect(BOSS_ONLY_TRAIT_ITEM_IDS.has("recruit_order_free_market")).toBe(false);

    let state = createNewRun(7272);
    state.gold = 30;
    state.board = [
      { uid: "m1", unitId: "kaibao", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "m2", unitId: "xiaolang", star: 1, col: 1, row: 1, equipmentIds: [] },
    ];
    const pull10 = pullMihoyoGacha(state, "unit", 10);
    expect(pull10.error).toBeUndefined();
    expect(pull10.state.gold).toBe(30 - 12);

    // Non-Boss PVP combats across 80 seeds NEVER drop the 11 Boss-only trait relics
    let seenBossItemInNormalBattle = 0;
    let seenBossItemInBossVictory = 0;
    let seenMihoyoInBossVictory = 0;
    const rarityScore = { common: 1, rare: 2, epic: 3, legendary: 4 } as const;
    let winTotalRarity = 0;
    let lossTotalRarity = 0;

    for (let s = 1; s <= 60; s += 1) {
      const normalRun = createNewRun(9000 + s);
      normalRun.act = 2;
      normalRun.currentMap = {
        ...normalRun.currentMap,
        currentNodeId: "n_pvp",
        nodes: [{ id: "n_pvp", act: 2, depth: 3, lane: 1, kind: "battle_pvp", nextIds: [] }],
      };
      normalRun.board = [
        { uid: "m1", unitId: "kaibao", star: 2, col: 5, row: 2, equipmentIds: [] },
        { uid: "m2", unitId: "xiaolang", star: 2, col: 1, row: 2, equipmentIds: [] },
      ];
      const rWin = resolveRoundAfterBattle(normalRun, makeBattleResult("ally"), dummyOpponent);
      const rLoss = resolveRoundAfterBattle(normalRun, makeBattleResult("enemy"), dummyOpponent);
      const winItems =
        rWin.state.rewardHub?.entries.find((e) => e.kind === "rogue_item_choice")?.optionItemIds ??
        [];
      const lossItems =
        rLoss.state.rewardHub?.entries.find((e) => e.kind === "rogue_item_choice")?.optionItemIds ??
        [];
      if (winItems.some((id) => BOSS_ONLY_TRAIT_ITEM_IDS.has(id))) {
        seenBossItemInNormalBattle += 1;
      }
      winTotalRarity += winItems.reduce(
        (acc, id) => acc + rarityScore[getRogueItemDef(id)!.rarity],
        0,
      );
      lossTotalRarity += lossItems.reduce(
        (acc, id) => acc + rarityScore[getRogueItemDef(id)!.rarity],
        0,
      );

      // Boss win DOES include Boss-only trait relics with Mihoyo affinity boost
      const bossRun = createNewRun(9000 + s);
      bossRun.act = 1;
      bossRun.currentMap = {
        ...bossRun.currentMap,
        currentNodeId: "n_boss",
        nodes: [{ id: "n_boss", act: 1, depth: 10, lane: 1, kind: "boss", nextIds: [] }],
      };
      bossRun.board = [
        { uid: "m1", unitId: "kaibao", star: 2, col: 5, row: 2, equipmentIds: [] },
        { uid: "m2", unitId: "xiaolang", star: 2, col: 1, row: 2, equipmentIds: [] },
      ];
      const rBoss = resolveRoundAfterBattle(bossRun, makeBattleResult("ally"), dummyOpponent);
      const bossItems =
        rBoss.state.rewardHub?.entries.find((e) => e.kind === "rogue_item_choice")?.optionItemIds ??
        [];
      if (bossItems.some((id) => BOSS_ONLY_TRAIT_ITEM_IDS.has(id))) {
        seenBossItemInBossVictory += 1;
      }
      if (bossItems.some((id) => id === "mihoyo_emblem_pack" || id === "soul_mihoyo")) {
        seenMihoyoInBossVictory += 1;
      }
    }
    expect(seenBossItemInNormalBattle).toBe(0);
    expect(seenBossItemInBossVictory).toBe(60);
    expect(seenMihoyoInBossVictory).toBeGreaterThan(10);
    expect(winTotalRarity).toBeGreaterThan(lossTotalRarity);
  });

  it("enforces 6-slot equipment shop caps, removes bottom shop.items, supports Shop Node Scheme A (4/3/2/1), red_envelope win scaling, quick_cash_bag turnsHeld, zero combat gold, +2 XP & per-round-only growth", () => {
    const redEnv = getRogueItemDef("red_envelope")!;
    const cashBag = getRogueItemDef("quick_cash_bag")!;
    expect(redEnv.cost).toBe(4);
    expect(redEnv.trigger).toBe("passive");
    expect(cashBag.cost).toBe(4);
    expect(cashBag.unique).toBe(true);

    let state = createNewRun(7474);
    expect(state.shop.items).toBeUndefined();
    expect(state.shop.equipment).toHaveLength(6);

    // Equipment shop cap check across refreshes (Slot 0 exclusive to Agent offer; Slots 1..5 regular only; <=1 spatula)
    state.gold = 300;
    state.board = [
      { uid: "a1", unitId: "luli", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "a2", unitId: "crime17", star: 1, col: 1, row: 1, equipmentIds: [] },
    ];
    for (let i = 0; i < 40; i += 1) {
      state = refreshShop(state).state;
      expect(state.shop.equipment).toHaveLength(6);
      const slot0 = state.shop.equipment[0];
      const slot0IsAgent =
        slot0.offerKind === "unit"
          ? getUnitDef(slot0.unitId ?? "")?.shopRequiresTrait === "agent"
          : getEquipmentDef(slot0.equipmentId ?? "")?.shopRequiresTrait === "agent";
      expect(slot0IsAgent).toBe(true);
      for (const rest of state.shop.equipment.slice(1)) {
        expect(rest.offerKind).toBe("equipment");
        expect(rest.unitId ?? null).toBeNull();
        expect(getEquipmentDef(rest.equipmentId ?? "")?.shopRequiresTrait).not.toBe("agent");
      }
      const spatulas = state.shop.equipment.filter((e) => e.equipmentId === "spatula");
      expect(spatulas.length).toBeLessThanOrEqual(1);
    }

    // Transition to a Shop Node via map_choice
    state.phase = "map_choice";
    state.currentMap = {
      ...state.currentMap,
      currentNodeId: "cur_battle",
      nodes: [
        { id: "cur_battle", act: 1, depth: 4, lane: 1, kind: "battle_pvp", nextIds: ["shop_d5"] },
        { id: "shop_d5", act: 1, depth: 5, lane: 1, kind: "shop", nextIds: ["next_d6"] },
        { id: "next_d6", act: 1, depth: 6, lane: 1, kind: "battle_pvp", nextIds: [] },
      ],
    };
    const battlesBefore = state.battlesFought;
    const enteredShop = enterMapNode(state, "shop_d5");
    expect(enteredShop.error).toBeUndefined();
    state = enteredShop.state;
    expect(state.phase).toBe("shop_node");
    expect(state.battlesFought).toBe(battlesBefore);
    expect(isPrepManagementPhase(state.phase)).toBe(true);
    expect(state.shopNodeOffers).toHaveLength(10);

    // Scheme A distribution: 4 common, 3 rare, 2 epic, 1 legendary; ZERO Boss-only items
    const counts = { common: 0, rare: 0, epic: 0, legendary: 0 };
    for (const offer of state.shopNodeOffers) {
      counts[offer.rarity] += 1;
      expect(BOSS_ONLY_TRAIT_ITEM_IDS.has(offer.itemId ?? "")).toBe(false);
    }
    expect(counts).toEqual({ common: 4, rare: 3, epic: 2, legendary: 1 });

    // Buy red_envelope (passive win bonus) and quick_cash_bag (consumable: 5g base + turnsHeld)
    state.gold = 20;
    state.shopNodeOffers[0] = {
      slot: 0,
      itemId: "red_envelope",
      cost: redEnv.cost,
      rarity: "common",
      purchased: false,
    };
    state.shopNodeOffers[1] = {
      slot: 1,
      itemId: "quick_cash_bag",
      cost: cashBag.cost,
      rarity: "common",
      purchased: false,
    };

    const r1 = buyShopNodeItem(state, 0);
    expect(r1.error).toBeUndefined();
    expect(r1.state.gold).toBe(16);
    expect(r1.state.shopNodeOffers[0].purchased).toBe(true);
    expect(buyShopNodeItem(r1.state, 0).error).toContain("售罄");

    const r2 = buyShopNodeItem(r1.state, 1);
    expect(r2.error).toBeUndefined();
    expect(r2.state.gold).toBe(12);
    const cashBagInst = r2.state.items.find((i) => i.itemId === "quick_cash_bag" && !i.consumed)!;
    const r3 = activateConsumableItem(r2.state, cashBagInst.uid);
    expect(r3.error).toBeUndefined();
    expect(r3.state.gold).toBe(17); // 12 + 5 (0 turnsHeld)
    state = r3.state;

    // Verify red_envelope counts into baseVictoryEconomy so Mihoyo +6 amplifies it
    const envBattleRun = createNewRun(7475);
    envBattleRun.gold = 0;
    envBattleRun.board = [
      { uid: "m6", unitId: "kaibao", star: 1, col: 5, row: 1, constellation: 6, equipmentIds: [] },
    ];
    envBattleRun.items = [{ uid: "env_1", itemId: "red_envelope", consumed: false }];
    const withEnv = resolveRoundAfterBattle(envBattleRun, makeBattleResult("ally"), dummyOpponent);
    const withoutEnv = resolveRoundAfterBattle(
      { ...envBattleRun, items: [] },
      makeBattleResult("ally"),
      dummyOpponent,
    );
    expect(withEnv.summary.winBonusGold).toBe(2);
    expect(withEnv.summary.mihoyoWinGold - withoutEnv.summary.mihoyoWinGold).toBeGreaterThanOrEqual(
      1,
    );
    expect(withEnv.summary.totalGoldGained - withoutEnv.summary.totalGoldGained).toBe(
      2 + (withEnv.summary.mihoyoWinGold - withoutEnv.summary.mihoyoWinGold),
    );

    // Put pigeon_fund + all growth units on board to verify exact non-combat settlement
    state.gold = 50;
    state.winStreak = 5;
    state.rules.roundBonusGold = 4;
    state.items.push({ uid: "pf", itemId: "pigeon_fund" });
    state.board = [
      {
        uid: "g1",
        unitId: "wol_squire",
        star: 1,
        col: 5,
        row: 1,
        equipmentIds: [],
        growthStacks: 0,
      },
      {
        uid: "g2",
        unitId: "mihoyo_traveler",
        star: 1,
        col: 1,
        row: 1,
        equipmentIds: [],
        growthStacks: 0,
      },
      {
        uid: "g3",
        unitId: "tarkov_hatchet",
        star: 1,
        col: 5,
        row: 2,
        equipmentIds: [],
        growthStacks: 1,
      },
      {
        uid: "g4",
        unitId: "uesugi_apprentice",
        star: 1,
        col: 4,
        row: 1,
        equipmentIds: [],
        growthStacks: 2,
      },
    ];
    const xpBefore = state.xp;
    const left = leaveShopNode(state);
    expect(left.error).toBeUndefined();
    expect(left.state.phase).toBe("map_choice");
    // STRICTLY 0 combat/round gold!
    expect(left.state.gold).toBe(50);
    // +2 XP
    expect(left.state.xp).toBe(xpBefore + 2);
    // Per-round growth units increment; per-battle/per-kill units stay frozen
    expect(left.state.board.find((u) => u.uid === "g1")?.growthStacks).toBe(1);
    expect(left.state.board.find((u) => u.uid === "g2")?.growthStacks).toBe(1);
    expect(left.state.board.find((u) => u.uid === "g3")?.growthStacks).toBe(1);
    expect(left.state.board.find((u) => u.uid === "g4")?.growthStacks).toBe(2);
  });

  it("supports Campfire Rest / Explore / Recruit actions with non-combat settlement and extra_seat_pass cap = 1", () => {
    let state = createNewRun(8181);
    state.phase = "map_choice";
    state.hp = 50;
    state.gold = 40;
    state.currentMap = {
      ...state.currentMap,
      currentNodeId: "b4",
      nodes: [
        { id: "b4", act: 2, depth: 5, lane: 1, kind: "battle_pvp", nextIds: ["camp6", "shop6"] },
        { id: "camp6", act: 2, depth: 6, lane: 0, kind: "campfire", nextIds: ["b7"] },
        { id: "shop6", act: 2, depth: 6, lane: 2, kind: "shop", nextIds: ["b7"] },
        { id: "b7", act: 2, depth: 7, lane: 1, kind: "battle_pvp", nextIds: [] },
      ],
    };

    // Campfire Rest heals >= 30% maxHp, gives +2 XP, 0 combat gold, advances to map_choice
    const atCamp = enterMapNode(state, "camp6").state;
    expect(atCamp.phase).toBe("campfire");
    expect(atCamp.campfireState?.mode).toBe("hub");
    const xpBefore = atCamp.xp;
    const rested = chooseCampfireAction(atCamp, "rest");
    expect(rested.error).toBeUndefined();
    expect(rested.state.hp).toBe(80);
    expect(rested.state.gold).toBe(40);
    expect(rested.state.xp).toBe(xpBefore + 2);
    expect(rested.state.phase).toBe("map_choice");

    // Campfire Explore excludes Boss-only items AND enforces extra_seat_pass cap = 1
    const baseCap = { ...atCamp, items: [{ uid: "pass1", itemId: "extra_seat_pass" }] };
    for (let s = 0; s < 30; s += 1) {
      const testRun = { ...baseCap, rngState: 1000 + s };
      const explore = chooseCampfireAction(testRun, "explore");
      expect(explore.error).toBeUndefined();
      const opts = explore.state.campfireState?.optionItemIds ?? [];
      expect(opts).toHaveLength(3);
      for (const id of opts) {
        expect(BOSS_ONLY_TRAIT_ITEM_IDS.has(id)).toBe(false);
        expect(id).not.toBe("extra_seat_pass");
      }
      if (s === 0) {
        const picked = pickCampfireOption(explore.state, opts[0]);
        expect(picked.error).toBeUndefined();
        expect(picked.state.phase).toBe("map_choice");
      }
    }

    // Campfire Recruit respects pool conservation and offers 3 distinct units; skip works cleanly
    const rec = chooseCampfireAction(atCamp, "recruit");
    expect(rec.error).toBeUndefined();
    const unitOpts = rec.state.campfireState?.optionUnitIds ?? [];
    expect(unitOpts).toHaveLength(3);
    expect(new Set(unitOpts).size).toBe(3);

    const poolCountBefore = rec.state.pool[unitOpts[0]];
    const pickedUnit = pickCampfireOption(rec.state, unitOpts[0]);
    expect(pickedUnit.error).toBeUndefined();
    expect(pickedUnit.state.phase).toBe("map_choice");
    expect(pickedUnit.state.pool[unitOpts[0]]).toBe(poolCountBefore - 1);

    const skippedRec = skipCampfirePicker(rec.state);
    expect(skippedRec.error).toBeUndefined();
    expect(skippedRec.state.phase).toBe("map_choice");
  });

  it("gates 5g shd_hunter behind Lv6 in Slot 0, excludes hidden drones from Campfire recruit, and conserves drone pool across roll/refresh/buy/sell/lock", () => {
    let lowLv = createNewRun(7373);
    lowLv.gold = 500;
    lowLv.level = 5;
    lowLv.board = [
      { uid: "a1", unitId: "luli", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "a2", unitId: "crime17", star: 1, col: 1, row: 1, equipmentIds: [] },
    ];
    let sawDroneAtLv5 = false;
    for (let i = 0; i < 40; i += 1) {
      lowLv = refreshShop(lowLv).state;
      const slot0 = lowLv.shop.equipment[0];
      expect(slot0.unitId).not.toBe("shd_hunter");
      if (slot0.offerKind === "unit" && slot0.unitId === "shd_drone") {
        sawDroneAtLv5 = true;
      }
      for (const u of lowLv.shop.units) {
        expect(getUnitDef(u.unitId ?? "")?.shopRequiresTrait).not.toBe("agent");
      }
    }
    expect(sawDroneAtLv5).toBe(true);

    // Campfire recruit never offers hidden Agent drones even with Agent(2) active
    lowLv.phase = "campfire";
    lowLv.campfireState = { mode: "hub", healAmount: 20 };
    for (let seed = 0; seed < 20; seed += 1) {
      const rec = chooseCampfireAction({ ...lowLv, level: 8, rngState: 4000 + seed }, "recruit");
      for (const id of rec.state.campfireState?.optionUnitIds ?? []) {
        expect(getUnitDef(id)?.shopRequiresTrait).not.toBe("agent");
      }
    }

    // Pool conservation on Slot 0 drone roll, unbought refresh refund, purchase/bench-full/star-up, and sell
    let state = createNewRun(7374);
    state.gold = 500;
    state.level = 6;
    state.board = [
      { uid: "a1", unitId: "luli", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "a2", unitId: "crime17", star: 1, col: 1, row: 1, equipmentIds: [] },
    ];
    const initialHunterPool = state.pool.shd_hunter;
    let rolledHunterState: typeof state | null = null;
    for (let i = 0; i < 60; i += 1) {
      state = refreshShop(state).state;
      const slot0 = state.shop.equipment[0];
      if (slot0.offerKind === "unit" && slot0.unitId === "shd_hunter") {
        rolledHunterState = state;
        expect(state.pool.shd_hunter).toBe(initialHunterPool - 1);
        break;
      }
      expect(state.pool.shd_hunter).toBe(initialHunterPool);
    }
    expect(rolledHunterState).not.toBeNull();

    // Unbought drone returns to pool on refresh
    const afterRefundRefresh = refreshShop(rolledHunterState!).state;
    const stillOffered = afterRefundRefresh.shop.equipment[0].unitId === "shd_hunter";
    expect(afterRefundRefresh.pool.shd_hunter).toBe(
      stillOffered ? initialHunterPool - 1 : initialHunterPool,
    );

    // Locked equipment shop preserves unbought Slot 0 drone without double-returning to pool
    const lockedHunter = toggleShopLock(rolledHunterState!, "equipment");
    const refreshedWhileLocked = refreshShop(lockedHunter).state;
    expect(refreshedWhileLocked.shop.equipment[0].unitId).toBe("shd_hunter");
    expect(refreshedWhileLocked.pool.shd_hunter).toBe(initialHunterPool - 1);

    // Purchasing Slot 0 drone fails cleanly when bench is full, unless merging 2 existing 1★ copies
    const fullBenchState = {
      ...rolledHunterState!,
      bench: Array.from({ length: 9 }, (_, idx) => ({
        uid: `fill_${idx}`,
        unitId: "dandan",
        star: 1 as const,
        equipmentIds: [],
      })),
    };
    const blockedBuy = buyShopEquipment(fullBenchState, 0);
    expect(blockedBuy.error).toContain("备战席已满");
    expect(blockedBuy.state.shop.equipment[0].purchased).toBe(false);

    const mergeReadyState = {
      ...fullBenchState,
      bench: [
        { uid: "h_1", unitId: "shd_hunter", star: 1 as const, equipmentIds: [] },
        { uid: "h_2", unitId: "shd_hunter", star: 1 as const, equipmentIds: [] },
        ...fullBenchState.bench.slice(2),
      ],
    };
    const goldBeforeMerge = mergeReadyState.gold;
    const boughtMerge = buyShopEquipment(mergeReadyState, 0);
    expect(boughtMerge.error).toBeUndefined();
    expect(boughtMerge.purchasedUnitId).toBe("shd_hunter");
    expect(boughtMerge.state.gold).toBe(goldBeforeMerge - 5);
    expect(boughtMerge.state.shop.equipment[0].purchased).toBe(true);
    const mergedHunter = boughtMerge.state.bench.find(
      (u) => u.unitId === "shd_hunter" && u.star === 2,
    );
    expect(mergedHunter).toBeDefined();

    // Selling 2★ shd_hunter restores 3 copies back to pool
    const poolBeforeSell = boughtMerge.state.pool.shd_hunter;
    const sold = sellUnit(boughtMerge.state, mergedHunter!.uid);
    expect(sold.error).toBeUndefined();
    expect(sold.state.pool.shd_hunter).toBe(poolBeforeSell + 3);
  });

  it("ensures post-battle reward abandonment skips unclaimed items cleanly", () => {
    const state = createNewRun(9900);
    const { state: afterBattle } = resolveRoundAfterBattle(
      state,
      makeBattleResult("ally"),
      dummyOpponent,
    );
    expect(afterBattle.phase).toBe("reward");
    const itemsBefore = afterBattle.items.length;
    const abandoned = skipAllRewards(afterBattle);
    expect(abandoned.error).toBeUndefined();
    expect(abandoned.state.items.length).toBe(itemsBefore);
    expect(abandoned.state.phase).toBe("map_choice");
  });

  it("pads legacy V4 3-slot equipment shops to 6 valid slots on normalizeRunState", () => {
    const v4Save = createNewRun(8842);
    v4Save.version = 4;
    v4Save.shop.equipment = [
      { slot: 0, equipmentId: "sword", cost: 3, purchased: false },
      { slot: 1, equipmentId: "endfield_emblem", cost: 5, purchased: false },
      { slot: 2, equipmentId: "bow", cost: 3, purchased: true },
    ];
    const migrated = normalizeRunState(v4Save);
    expect(migrated.version).toBe(5);
    expect(migrated.shop.equipment).toHaveLength(6);
    expect(migrated.shop.equipment.map((o) => o.slot)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(migrated.shop.equipment[1].equipmentId).toBe("free_market_emblem");
    expect(migrated.shop.equipment[2].purchased).toBe(true);
    for (const offer of migrated.shop.equipment.slice(3)) {
      expect(offer.purchased).toBe(false);
      expect(offer.equipmentId && getEquipmentDef(offer.equipmentId)).toBeTruthy();
    }
    const buyPadded = buyShopEquipment({ ...migrated, gold: 20 }, 5);
    expect(buyPadded.error).toBeUndefined();
    expect(buyPadded.state.shop.equipment[5].purchased).toBe(true);
  });

  it("migrates active V4 saves onto combat map nodes across all depths and repairs prep/non-combat mismatches", () => {
    const template = createNewRun(8842);
    // Test across seeds (covering shopLayoutVariant 0/1/2) & rounds that map to d4/d5/d6/d7/d9
    for (let seed = 1; seed <= 18; seed += 1) {
      for (const round of [4, 5, 6, 7, 9, 14, 15, 16, 17, 19]) {
        const legacy = {
          ...template,
          version: 4,
          seed,
          round,
          stage: round <= 5 ? 1 : round <= 15 ? 2 : 3,
          phase: round % 2 === 0 ? ("prep" as const) : ("battle" as const),
          roundLock: round % 2 === 0 ? null : template.roundLock,
        } as unknown as Record<string, unknown>;
        delete legacy.act;
        delete legacy.stepInMap;
        delete legacy.totalSteps;
        delete legacy.battlesFought;
        delete legacy.currentMap;

        const migrated = normalizeRunState(legacy as unknown as typeof template);
        const node = getCurrentMapNode(migrated.currentMap);
        expect(node).toBeDefined();
        expect(isCombatMapNode(node!.kind)).toBe(true);
        expect(migrated.currentMap.visitedNodeIds[0]).toBe(migrated.currentMap.nodes[0].id);
        expect(
          migrated.currentMap.visitedNodeIds[migrated.currentMap.visitedNodeIds.length - 1],
        ).toBe(node!.id);
        for (let i = 1; i < migrated.currentMap.visitedNodeIds.length; i += 1) {
          const prevNode = migrated.currentMap.nodes.find(
            (n) => n.id === migrated.currentMap.visitedNodeIds[i - 1],
          );
          expect(prevNode?.nextIds).toContain(migrated.currentMap.visitedNodeIds[i]);
        }
      }
    }

    // Legacy save with pendingReward on Depth 5 (even if Variant 0 is all-shop) stays combat & progresses cleanly
    const v4Reward = {
      ...createNewRun(3),
      version: 4,
      round: 5,
      stage: 1,
      phase: "reward" as const,
      pendingReward: { rarityLabel: "胜方奖励", optionItemIds: ["red_envelope"] },
    } as unknown as Record<string, unknown>;
    delete v4Reward.act;
    delete v4Reward.stepInMap;
    delete v4Reward.totalSteps;
    delete v4Reward.battlesFought;
    delete v4Reward.currentMap;
    const migratedReward = normalizeRunState(v4Reward as unknown as typeof template);
    expect(isCombatMapNode(getCurrentMapNode(migratedReward.currentMap)!.kind)).toBe(true);
    expect(isCombatMapNode(migratedReward.rewardHub!.nodeKind)).toBe(true);
    const chosen = skipAllRewards(migratedReward);
    expect(chosen.error).toBeUndefined();
    expect(chosen.state.phase).toBe("map_choice");
    const nextChoice = getSelectableNextNodeIds(chosen.state.currentMap).selectableIds[0];
    expect(enterMapNode(chosen.state, nextChoice).error).toBeUndefined();

    // Corrupted V5 state with phase === "prep" on a shop/campfire node repairs to combat without affecting map_choice
    const stuckShop = createNewRun(99);
    const shopNode = stuckShop.currentMap.nodes.find((n) => n.kind === "shop")!;
    stuckShop.currentMap.currentNodeId = shopNode.id;
    stuckShop.phase = "prep";
    const repaired = normalizeRunState(stuckShop);
    expect(isCombatMapNode(getCurrentMapNode(repaired.currentMap)!.kind)).toBe(true);

    const validMapChoice = createNewRun(99);
    const campNode = validMapChoice.currentMap.nodes.find((n) => n.kind === "campfire")!;
    validMapChoice.currentMap.currentNodeId = campNode.id;
    validMapChoice.phase = "map_choice";
    const preserved = normalizeRunState(validMapChoice);
    expect(getCurrentMapNode(preserved.currentMap)?.kind).toBe("campfire");
  });

  it("supports independent unit/equipment shop locks, both-locked refresh guard, round carry-over, and V5 equipmentLocked migration", () => {
    let state = createNewRun(3131);
    state.gold = 100;
    const origUnits = state.shop.units.map((u) => u.unitId);
    const origEquip = state.shop.equipment.map((e) => e.equipmentId);

    // 1. Lock only equipment -> refreshShop updates units while keeping equipment intact
    state = toggleShopLock(state, "equipment");
    expect(state.shop.locked).toBe(false);
    expect(state.shop.equipmentLocked).toBe(true);
    const partialUnitRefresh = refreshShop(state);
    expect(partialUnitRefresh.error).toBeUndefined();
    state = partialUnitRefresh.state;
    expect(state.shop.units.map((u) => u.unitId)).not.toEqual(origUnits);
    expect(state.shop.equipment.map((e) => e.equipmentId)).toEqual(origEquip);
    expect(state.shop.equipmentLocked).toBe(true);

    // 2. Lock both -> refreshShop refuses without deducting gold
    state = toggleShopLock(state, "units");
    expect(state.shop.locked).toBe(true);
    expect(state.shop.equipmentLocked).toBe(true);
    const goldBeforeBlocked = state.gold;
    const blocked = refreshShop(state);
    expect(blocked.error).toContain("全部锁定");
    expect(blocked.state.gold).toBe(goldBeforeBlocked);

    // 3. Unlock equipment only -> refreshShop refreshes equipment while keeping locked units
    state = toggleShopLock(state, "equipment");
    expect(state.shop.locked).toBe(true);
    expect(state.shop.equipmentLocked).toBe(false);
    const lockedUnitsNow = state.shop.units.map((u) => u.unitId);
    let sawEquipmentChange = false;
    for (let i = 0; i < 4; i += 1) {
      state = refreshShop(state).state;
      expect(state.shop.units.map((u) => u.unitId)).toEqual(lockedUnitsNow);
      if (state.shop.equipment.some((e, idx) => e.equipmentId !== origEquip[idx])) {
        sawEquipmentChange = true;
      }
    }
    expect(sawEquipmentChange).toBe(true);

    // 4. Round transition preserves locked half and auto-clears that lock flag, while refreshing unlocked half
    const roundUnitsBefore = state.shop.units.map((u) => u.unitId);
    const afterBattle = resolveRoundAfterBattle(state, makeBattleResult("ally"), dummyOpponent);
    expect(afterBattle.state.shop.units.map((u) => u.unitId)).toEqual(roundUnitsBefore);
    expect(afterBattle.state.shop.locked).toBe(false);
    expect(afterBattle.state.shop.equipmentLocked).toBe(false);

    // 5. Legacy snapshot missing equipmentLocked normalizes cleanly to false
    const legacyNoEquipLock = createNewRun(3132);
    const rawShop = { ...legacyNoEquipLock.shop } as unknown as Record<string, unknown>;
    delete rawShop.equipmentLocked;
    const migrated = normalizeRunState({
      ...legacyNoEquipLock,
      shop: rawShop as unknown as typeof legacyNoEquipLock.shop,
    });
    expect(migrated.shop.equipmentLocked).toBe(false);
  });

  it("guarantees Agent-exclusive equipment or hidden drone in equipment shop Slot 0 when Agent(2+) is active unless locked or purchased", () => {
    const isAgentSlotZero = (slot0: {
      offerKind?: string;
      equipmentId: string | null;
      unitId?: string | null;
    }) =>
      slot0.offerKind === "unit"
        ? getUnitDef(slot0.unitId ?? "")?.shopRequiresTrait === "agent"
        : getEquipmentDef(slot0.equipmentId ?? "")?.shopRequiresTrait === "agent";

    let state = createNewRun(4242);
    state.gold = 300;
    state.board = [
      { uid: "a1", unitId: "luli", star: 1, col: 5, row: 1, equipmentIds: [] },
      { uid: "a2", unitId: "crime17", star: 1, col: 1, row: 1, equipmentIds: [] },
    ];
    for (let i = 0; i < 30; i += 1) {
      state = refreshShop(state).state;
      const slot0 = state.shop.equipment[0];
      expect(slot0.purchased).toBe(false);
      expect(isAgentSlotZero(slot0)).toBe(true);
    }

    // Mid-turn activation via placing 2nd Agent onto board populates Slot 0 immediately
    let midTurn = createNewRun(4243);
    midTurn.board = [{ uid: "a1", unitId: "luli", star: 1, col: 5, row: 1, equipmentIds: [] }];
    midTurn.bench = [{ uid: "a2", unitId: "crime17", star: 1, equipmentIds: [] }];
    midTurn.shop.equipment[0] = {
      slot: 0,
      offerKind: "equipment",
      equipmentId: "sword",
      unitId: null,
      cost: 3,
      purchased: false,
    };
    const placed = placeBenchUnitOnBoard(midTurn, "a2", 1, 1);
    expect(placed.error).toBeUndefined();
    expect(isAgentSlotZero(placed.state.shop.equipment[0])).toBe(true);

    // Must NOT overwrite Slot 0 when equipment shop is locked or Slot 0 is already purchased
    let lockedCase = createNewRun(4244);
    lockedCase.board = [{ uid: "a1", unitId: "luli", star: 1, col: 5, row: 1, equipmentIds: [] }];
    lockedCase.bench = [{ uid: "a2", unitId: "crime17", star: 1, equipmentIds: [] }];
    lockedCase.shop.equipment[0] = { slot: 0, equipmentId: "sword", cost: 3, purchased: false };
    lockedCase = toggleShopLock(lockedCase, "equipment");
    const placedWhileLocked = placeBenchUnitOnBoard(lockedCase, "a2", 1, 1);
    expect(placedWhileLocked.state.shop.equipment[0].equipmentId).toBe("sword");

    let purchasedCase = createNewRun(4245);
    purchasedCase.board = [
      { uid: "a1", unitId: "luli", star: 1, col: 5, row: 1, equipmentIds: [] },
    ];
    purchasedCase.bench = [{ uid: "a2", unitId: "crime17", star: 1, equipmentIds: [] }];
    purchasedCase.shop.equipment[0] = { slot: 0, equipmentId: "sword", cost: 3, purchased: true };
    const placedWhilePurchased = placeBenchUnitOnBoard(purchasedCase, "a2", 1, 1);
    expect(placedWhilePurchased.state.shop.equipment[0].purchased).toBe(true);
    expect(placedWhilePurchased.state.shop.equipment[0].equipmentId).toBe("sword");
  });

  it("lists all 9 crafting recipes per component, 1 recipe per craftable item (including all emblems), and empty for specials/signatures", () => {
    for (const compId of COMPONENT_IDS) {
      const recipes = getEquipmentRecipesForItem(compId);
      expect(recipes).toHaveLength(COMPONENT_IDS.length);
      expect(recipes.every((r) => r.left.id === compId && r.result.description.length > 0)).toBe(
        true,
      );
    }
    const giantSlayer = getEquipmentRecipesForItem("giant_slayer");
    expect(giantSlayer).toHaveLength(1);
    expect([giantSlayer[0].left.id, giantSlayer[0].partner.id].sort()).toEqual(["bow", "sword"]);

    const gonganEmblem = getEquipmentRecipesForItem("gongan_emblem");
    expect(gonganEmblem).toHaveLength(1);
    expect([gonganEmblem[0].left.id, gonganEmblem[0].partner.id].sort()).toEqual([
      "spatula",
      "vest",
    ]);

    const mihoyoEmblem = getEquipmentRecipesForItem("mihoyo_emblem");
    expect(mihoyoEmblem).toHaveLength(1);
    expect([mihoyoEmblem[0].left.id, mihoyoEmblem[0].partner.id].sort()).toEqual([
      "gloves",
      "spatula",
    ]);

    const fmEmblem = getEquipmentRecipesForItem("free_market_emblem");
    expect(fmEmblem).toHaveLength(1);
    expect([fmEmblem[0].left.id, fmEmblem[0].partner.id].sort()).toEqual(["spatula", "tear"]);

    expect(getEquipmentRecipesForItem("shd_exo_rifle")).toEqual([]);
    expect(getEquipmentRecipesForItem("sig_kaibao+3")).toEqual([]);
  });
});

describe("legacy recruit recovery, v0.2 items, forge, and banner economy", () => {
  function fullBench() {
    const run = createNewRun(71);
    run.board = [];
    run.bench = UNIT_DEFINITIONS.filter((u) => !u.factions.includes("mihoyo"))
      .slice(0, 9)
      .map((u, i) => ({ uid: `b${i}`, unitId: u.id, star: 1, equipmentIds: [] }));
    return run;
  }

  it("clears legacy impossible pendingRecruit cleanly without restoring non-consumable relics", () => {
    const run = fullBench();
    run.items = [{ uid: "legacy_fm", itemId: "recruit_order_free_market", consumed: false }];
    run.pendingRecruit = {
      factionLabel: "米卫兵",
      optionUnitIds: ["mihoyo_geo_guard", "mihoyo_quick_archer", "mihoyo_traveler"],
    };
    expect(isRecruitBlocked(run)).toBe(true);
    const unblocked = cancelBlockedRecruit(normalizeRunState(run));
    expect(unblocked.pendingRecruit).toBeNull();
    expect(cancelBlockedRecruit(unblocked)).toEqual(unblocked);
  });

  it("supports v0.2 unique pools, quick_cash_bag turn scaling, steel_nerve_shield revive, supply_crate, xp_scroll, black_card, golden_pigeon_statue, forge_voucher, unit consumables, and thiefs_gloves slot rule", () => {
    // 1. Unique items never re-appear in rewards, explore, or shop_node even when consumed/shattered
    const ownedUniqueState = createNewRun(501);
    ownedUniqueState.gold = 200;
    ownedUniqueState.items = [
      { uid: "u_pig", itemId: "piggy_bank", consumed: false },
      { uid: "u_cash", itemId: "quick_cash_bag", consumed: true },
      { uid: "u_heart", itemId: "steel_nerve_shield", consumed: false, shattered: true },
      { uid: "u_blk", itemId: "black_card", consumed: false },
      { uid: "u_promo", itemId: "promotion_letter", consumed: true },
      { uid: "u_gold", itemId: "golden_pigeon_statue", consumed: false },
      { uid: "u_glass", itemId: "glass_cannon", consumed: true },
    ];
    for (let s = 0; s < 30; s += 1) {
      const rWin = resolveRoundAfterBattle(
        { ...ownedUniqueState, rngState: 100 + s },
        makeBattleResult("ally"),
        dummyOpponent,
      );
      const opts =
        rWin.state.rewardHub?.entries.find((e) => e.kind === "rogue_item_choice")?.optionItemIds ??
        [];
      for (const forbidden of [
        "piggy_bank",
        "quick_cash_bag",
        "steel_nerve_shield",
        "black_card",
        "promotion_letter",
        "golden_pigeon_statue",
        "glass_cannon",
      ]) {
        expect(opts).not.toContain(forbidden);
      }
    }

    // 2. quick_cash_bag gains +1g across combat AND non-combat turns, excluding explore acquisition turn
    let cashRun = createNewRun(502);
    cashRun.items = [{ uid: "cb", itemId: "quick_cash_bag", consumed: false, turnsHeld: 0 }];
    cashRun = resolveRoundAfterBattle(cashRun, makeBattleResult("ally"), dummyOpponent).state;
    expect(cashRun.items.find((i) => i.uid === "cb")?.turnsHeld).toBe(1);
    cashRun = skipAllRewards(cashRun).state;
    const shopNextId = cashRun.currentMap.nodes.find((n) => n.kind === "shop")?.id;
    if (shopNextId) {
      cashRun.currentMap.nodes.find((n) => n.id === cashRun.currentMap.currentNodeId)!.nextIds = [
        shopNextId,
      ];
      cashRun = enterMapNode(cashRun, shopNextId).state;
      cashRun = leaveShopNode(cashRun).state;
      expect(cashRun.items.find((i) => i.uid === "cb")?.turnsHeld).toBe(2);
    }
    cashRun.phase = "prep";
    const goldBeforeOpen = cashRun.gold;
    const turnsNow = cashRun.items.find((i) => i.uid === "cb")?.turnsHeld ?? 0;
    const cashed = activateConsumableItem(cashRun, "cb");
    expect(cashed.error).toBeUndefined();
    expect(cashed.state.gold).toBe(goldBeforeOpen + 5 + turnsNow);

    // 3. steel_nerve_shield heals on defeat reaching hp <= 0 once per run & shatters
    let reviveRun = createNewRun(503);
    reviveRun.items = [
      { uid: "sn", itemId: "steel_nerve_shield", consumed: false, shattered: false },
    ];
    reviveRun.rules.maxHp = 120;
    reviveRun.hp = 3;
    const firstLethal = resolveRoundAfterBattle(
      reviveRun,
      makeBattleResult("enemy", { enemySurvivors: 5, enemySurvivorStars: 8 }),
      dummyOpponent,
    );
    expect(firstLethal.summary.steelNerveRevived).toBe(true);
    expect(firstLethal.state.hp).toBe(60);
    expect(firstLethal.state.phase).not.toBe("game_over");
    expect(firstLethal.state.items[0].shattered).toBe(true);

    // Second lethal defeat finishes run normally
    firstLethal.state.hp = 2;
    const secondLethal = resolveRoundAfterBattle(
      { ...firstLethal.state, phase: "prep" },
      makeBattleResult("enemy", { enemySurvivors: 5, enemySurvivorStars: 8 }),
      dummyOpponent,
    );
    expect(secondLethal.summary.steelNerveRevived).toBe(false);
    expect(secondLethal.state.phase).toBe("game_over");

    // 4. black_card reduces refresh cost (floor 1g), golden_pigeon_statue adds +3 cap & +3 round gold,
    // xp_scroll gives +1 XP per buyXp, supply_crate grants 4 components
    let econRun = createNewRun(504);
    econRun.gold = 50;
    econRun.phase = "reward";
    econRun.rewardHub = {
      act: 1,
      stepInMap: 1,
      totalSteps: 1,
      nodeKind: "battle_pvp",
      battleWinner: "ally",
      entries: [
        {
          id: "rew_1",
          kind: "rogue_item_choice",
          title: "t",
          subtitle: "s",
          claimed: false,
          rarityLabel: "r",
          optionItemIds: ["black_card", "golden_pigeon_statue", "xp_scroll"],
        },
      ],
      activeEntryId: "rew_1",
    };
    const bagStart = econRun.equipmentBag.length;
    const rBlack = pickRewardOption(econRun, "black_card", "rew_1");
    expect(rBlack.error).toBeUndefined();
    econRun = rBlack.state;
    expect(econRun.rules.shopRefreshCost).toBe(1);
    econRun.rewardHub = {
      act: 1,
      stepInMap: 1,
      totalSteps: 1,
      nodeKind: "battle_pvp",
      battleWinner: "ally",
      entries: [
        {
          id: "rew_2",
          kind: "rogue_item_choice",
          title: "t",
          subtitle: "s",
          claimed: false,
          rarityLabel: "r",
          optionItemIds: ["golden_pigeon_statue", "xp_scroll", "supply_crate"],
        },
      ],
      activeEntryId: "rew_2",
    };
    econRun.phase = "reward";
    const rGold = pickRewardOption(econRun, "golden_pigeon_statue", "rew_2");
    expect(rGold.error).toBeUndefined();
    econRun = rGold.state;
    expect(econRun.rules.interestCap).toBe(8);
    expect(econRun.rules.roundBonusGold).toBe(3);

    econRun.rewardHub = {
      act: 1,
      stepInMap: 1,
      totalSteps: 1,
      nodeKind: "battle_pvp",
      battleWinner: "ally",
      entries: [
        {
          id: "rew_3",
          kind: "rogue_item_choice",
          title: "t",
          subtitle: "s",
          claimed: false,
          rarityLabel: "r",
          optionItemIds: ["xp_scroll", "supply_crate", "focus_lens"],
        },
      ],
      activeEntryId: "rew_3",
    };
    econRun.phase = "reward";
    const rXp = pickRewardOption(econRun, "xp_scroll", "rew_3");
    expect(rXp.error).toBeUndefined();
    econRun = rXp.state;
    expect(econRun.rules.xpBuyAmount).toBe(5);
    const xpBeforeBuy = econRun.xp;
    econRun = buyXp({ ...econRun, phase: "prep" }).state;
    expect(econRun.xp).toBe(xpBeforeBuy + 5);

    econRun.rewardHub = {
      act: 1,
      stepInMap: 1,
      totalSteps: 1,
      nodeKind: "battle_pvp",
      battleWinner: "ally",
      entries: [
        {
          id: "rew_4",
          kind: "rogue_item_choice",
          title: "t",
          subtitle: "s",
          claimed: false,
          rarityLabel: "r",
          optionItemIds: ["supply_crate", "focus_lens", "crowbar"],
        },
      ],
      activeEntryId: "rew_4",
    };
    econRun.phase = "reward";
    const rCrate = pickRewardOption(econRun, "supply_crate", "rew_4");
    expect(rCrate.error).toBeUndefined();
    econRun = rCrate.state;
    expect(econRun.equipmentBag.length).toBe(bagStart + 4);

    // 5. forge_voucher opens 36-completed selection, supports cancel & pick
    let forgeRun = createNewRun(505);
    forgeRun.items = [{ uid: "fg_1", itemId: "forge_voucher", consumed: false }];
    const openedForge = activateConsumableItem(forgeRun, "fg_1");
    expect(openedForge.error).toBeUndefined();
    expect(openedForge.state.pendingForge?.optionEquipmentIds).toHaveLength(36);
    const canceledForge = cancelForgeChoice(openedForge.state);
    expect(canceledForge.pendingForge).toBeNull();
    expect(canceledForge.items[0].consumed).toBe(false);
    const reopenedForge = activateConsumableItem(canceledForge, "fg_1").state;
    const bagBeforeForge = reopenedForge.equipmentBag.length;
    const forged = chooseForgeEquipment(reopenedForge, "infinity_edge");
    expect(forged.error).toBeUndefined();
    expect(forged.state.pendingForge).toBeNull();
    expect(forged.state.equipmentBag.length).toBe(bagBeforeForge + 1);
    expect(forged.state.equipmentBag[forged.state.equipmentBag.length - 1]).toBe("infinity_edge");

    // 6. Unit-targeted consumables (crit_dice, iron_discipline, glass_cannon, promotion_letter) & bench/merge inheritance
    let buffRun = createNewRun(506);
    buffRun.board = [
      { uid: "u_b1", unitId: "dandan", star: 1, col: 5, row: 3, equipmentIds: [] },
      { uid: "u_b2", unitId: "dandan", star: 1, col: 5, row: 2, equipmentIds: [] },
      { uid: "u_turret", unitId: "mecha_turret", star: 1, col: 4, row: 3, equipmentIds: [] },
    ];
    buffRun.bench = [
      { uid: "u_bench", unitId: "dandan", star: 1, equipmentIds: [] },
      { uid: "u_3star", unitId: "kaibao", star: 3, equipmentIds: [] },
    ];
    buffRun.items = [
      { uid: "i_cd", itemId: "crit_dice", consumed: false },
      { uid: "i_iron", itemId: "iron_discipline", consumed: false },
      { uid: "i_gc", itemId: "glass_cannon", consumed: false },
      { uid: "i_promo", itemId: "promotion_letter", consumed: false },
    ];
    buffRun = applyItemToUnit(buffRun, "i_cd", "u_b1").state;
    buffRun = applyItemToUnit(buffRun, "i_iron", "u_b1").state;
    // Also works on bench copy & preserves buffs across 3-to-1 merge
    buffRun = applyItemToUnit(buffRun, "i_gc", "u_bench").state;
    expect(buffRun.bench[0].buffs).toEqual({ adPct: 0.5, apPct: 0.5, maxHpPct: -0.5 });

    // Promotion letter (Champion Duplicator) rejects summon, spawns 1★ copy without consuming card pool,
    // works even when pool is empty or target is 3★, and triggers 3-to-1 auto-merge even when bench is full
    expect(applyItemToUnit(buffRun, "i_promo", "u_turret").error).toContain("召唤物");

    // 1) Duplicate a 3★ target when its pool count is 0 -> spawns a bare 1★ copy on bench, pool remains 0,
    //    and selling that non-pool copy does not inflate the pool above 0
    buffRun.pool.kaibao = 0;
    const dup3Star = applyItemToUnit(buffRun, "i_promo", "u_3star");
    expect(dup3Star.error).toBeUndefined();
    expect(dup3Star.state.pool.kaibao).toBe(0);
    const clonedKaibao = dup3Star.state.bench.find((u) => u.unitId === "kaibao" && u.star === 1);
    expect(clonedKaibao).toBeDefined();
    expect(clonedKaibao?.nonPoolCopies).toBe(1);
    expect(clonedKaibao?.equipmentIds).toEqual([]);
    const soldClone = sellUnit(dup3Star.state, clonedKaibao!.uid);
    expect(soldClone.error).toBeUndefined();
    expect(soldClone.state.pool.kaibao).toBe(0);

    // 2) Full bench rejects non-merging duplicate, but allows duplicating when 2× 1★ copies exist to auto-merge
    let dupMergeRun = createNewRun(5061);
    dupMergeRun.pool.dandan = 0;
    dupMergeRun.board = [
      { uid: "d_1", unitId: "dandan", star: 1, col: 5, row: 3, equipmentIds: ["sword"] },
      { uid: "d_2", unitId: "dandan", star: 1, col: 5, row: 2, equipmentIds: [] },
      { uid: "k_1", unitId: "kaibao", star: 1, col: 4, row: 3, equipmentIds: [] },
    ];
    dupMergeRun.bench = Array.from({ length: 9 }, (_, i) => ({
      uid: `fill_${i}`,
      unitId: "wol_squire",
      star: 1 as const,
      equipmentIds: [],
    }));
    dupMergeRun.items = [{ uid: "i_dup", itemId: "promotion_letter", consumed: false }];
    expect(applyItemToUnit(dupMergeRun, "i_dup", "k_1").error).toContain("备战席已满");
    const dupMerged = applyItemToUnit(dupMergeRun, "i_dup", "d_1");
    expect(dupMerged.error).toBeUndefined();
    expect(dupMerged.state.pool.dandan).toBe(0);
    const mergedFromDup = dupMerged.state.board.find((u) => u.unitId === "dandan" && u.star === 2);
    expect(mergedFromDup).toBeDefined();
    expect(mergedFromDup?.nonPoolCopies).toBe(1);
    // Selling a 2★ unit built from 2 pool copies + 1 non-pool duplicate returns exactly 2 copies to pool
    const soldMerged = sellUnit(dupMerged.state, mergedFromDup!.uid);
    expect(soldMerged.error).toBeUndefined();
    expect(soldMerged.state.pool.dandan).toBe(2);

    // Trigger 3-to-1 auto-merge of u_b1 + u_bench + new shop copy -> inherits both crit_dice/iron_discipline & glass_cannon
    buffRun.shop.units[0] = { slot: 0, unitId: "dandan", cost: 3, purchased: false };
    buffRun.gold = 20;
    const mergedRun = buyShopUnit(buffRun, 0).state;
    const mergedDandan = mergedRun.board.find((u) => u.unitId === "dandan" && u.star === 2)!;
    expect(mergedDandan.buffs).toMatchObject({
      critChance: 0.2,
      critDamage: 0.5,
      ironDiscipline: 1,
      adPct: 0.5,
      apPct: 0.5,
      maxHpPct: -0.5,
    });

    // 7. Thief's Gloves 3-slot exclusivity on equip & merge
    let tgRun = createNewRun(507);
    tgRun.board = [
      { uid: "t1", unitId: "dandan", star: 1, col: 5, row: 3, equipmentIds: ["sword"] },
      { uid: "t2", unitId: "dandan", star: 1, col: 5, row: 2, equipmentIds: ["thiefs_gloves"] },
    ];
    tgRun.equipmentBag = ["thiefs_gloves", "bow"];
    expect(equipItemToUnit(tgRun, 0, "t1").error).toContain("3 个装备栏");
    expect(equipItemToUnit(tgRun, 1, "t2").error).toContain("窃贼手套");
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
