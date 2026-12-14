import {
  BASE_ROUND_INCOME,
  DEFAULT_EQUIPMENT_SLOTS,
  DEFAULT_RUN_RULES,
  INITIAL_GOLD,
  INITIAL_LEVEL,
  INITIAL_PLAYER_HP,
  LOSS_ROUND_GOLD,
  MAIN_STORY_FINAL_ROUND,
  MAX_BENCH_SIZE,
  PASSIVE_XP_PER_ROUND,
  POOL_COPIES_BY_COST,
  WIN_ROUND_GOLD,
  getLevelConfig,
  getStageBaseLossDamage,
  getStageForRound,
  getStreakBonus,
} from "@/features/autochess/data/economy";
import {
  COMPONENT_IDS,
  EQUIPMENT_DEFINITIONS,
  MAX_CONSTELLATION,
  findEquipmentRecipe,
  formatEquipmentToken,
  getEquipmentDef,
  getEquipmentDisplayName,
  getSignatureWeaponForUnit,
  isComponentEquipment,
  isSignatureEquipment,
  parseEquipmentToken,
} from "@/features/autochess/data/equipment";
import {
  STOCK_DEFINITIONS,
  STOCK_MAP,
  computeFreeMarketTeamEffects,
  computePositionMetrics,
  createInitialFreeMarketState,
  isLeverageUnlocked,
  isSideUnlocked,
  settleFreeMarketAfterBattle,
} from "@/features/autochess/data/freeMarket";
import {
  ROGUE_ITEM_DEFINITIONS,
  getMilestoneRarityPool,
  getRogueItemDef,
} from "@/features/autochess/data/items";
import { getMilestoneBonusGold } from "@/features/autochess/data/pveWaves";
import {
  ALL_TRAIT_IDS,
  MAIN_FACTION_IDS,
  TRAIT_MAP,
  getActiveTraitTier,
} from "@/features/autochess/data/traits";
import {
  UNIT_DEFINITIONS,
  getUnitDef,
  isMihoyoUnit,
  unitCopiesForStar,
  unitSellPrice,
} from "@/features/autochess/data/units";
import { computeBoardTraitCounts } from "@/features/autochess/engine/combat";
import {
  computeTeamPowerRating,
  describePowerMatchup,
  estimateMatchmakingEntryPower,
  evaluateTeamCombatPower,
  type CombatPowerBreakdown,
  type CombatPowerInput,
  type TeamCombatPowerEvaluation,
  type UnitPowerAssessment,
} from "@/features/autochess/engine/powerRating";
import { DeterministicRng } from "@/features/autochess/engine/rng";

export {
  computeTeamPowerRating,
  describePowerMatchup,
  estimateMatchmakingEntryPower,
  evaluateTeamCombatPower,
};
export type {
  CombatPowerBreakdown,
  CombatPowerInput,
  TeamCombatPowerEvaluation,
  UnitPowerAssessment,
};
import type {
  BattleResult,
  BenchUnitInstance,
  BoardUnitInstance,
  CombatContext,
  FreeMarketState,
  ItemRarity,
  MainFactionId,
  MihoyoGachaState,
  OpponentSnapshotPayload,
  RunState,
  ShopEquipmentOffer,
  ShopItemOffer,
  ShopUnitOffer,
  StockId,
  StockLeverage,
  StockPosition,
  StockPositionSide,
  ThreeColumnShop,
  TraitId,
  UnitCost,
  UnitStar,
} from "@/features/autochess/engine/types";

export const RUN_STATE_VERSION = 4;

export const MIHOYO_UNIT_SINGLE_COST = 2;
export const MIHOYO_UNIT_TEN_COST = 12;
export const MIHOYO_UNIT_HIT_RATE = 0.22;
export const MIHOYO_UNIT_PITY_GOLD = 14;

// Even at 100% hit rate, recycling all ten shards must cost more than it returns.
export const MIHOYO_SHARD_REFUND = 1;
export const MIHOYO_WEAPON_SINGLE_COST = 2;
export const MIHOYO_WEAPON_TEN_COST = 15;
export const MIHOYO_WEAPON_HIT_RATE = 0.18;
export const MIHOYO_WEAPON_PITY_GOLD = 21;

export function createDefaultMihoyoGacha(): MihoyoGachaState {
  return {
    unitGoldSpent: 0,
    weaponGoldSpent: 0,
    totalUnitPulls: 0,
    totalWeaponPulls: 0,
    lastPullSummary: null,
  };
}

const LEGACY_UNIT_ID_MAP: Readonly<Record<string, string>> = {
  endfield_caster: "market_analyst",
  endfield_bastion: "market_guard",
  endfield_mechanic: "market_trader",
  endfield_railgunner: "market_hft",
  endfield_relay: "market_banker",
  endfield_sniper: "market_sniper",
  endfield_governor: "market_tycoon",
};

const LEGACY_EQUIP_ID_MAP: Readonly<Record<string, string>> = {
  endfield_emblem: "free_market_emblem",
};

const LEGACY_ITEM_ID_MAP: Readonly<Record<string, string>> = {
  soul_endfield: "soul_free_market",
  endfield_blueprint_crate: "free_market_ipo_crate",
};

function normalizeFreeMarketState(raw?: Partial<FreeMarketState> | null): FreeMarketState {
  const base = createInitialFreeMarketState();
  if (!raw) return base;
  const quotes = { ...base.quotes };
  if (raw.quotes) {
    for (const def of STOCK_DEFINITIONS) {
      const q = raw.quotes[def.id];
      if (q && typeof q.price === "number" && Number.isFinite(q.price)) {
        quotes[def.id] = {
          stockId: def.id,
          price: Math.max(def.minPrice, Math.min(def.maxPrice, q.price)),
          lastPrice: typeof q.lastPrice === "number" ? q.lastPrice : q.price,
          lastChangePct: typeof q.lastChangePct === "number" ? q.lastChangePct : 0,
        };
      }
    }
  }
  const positions: StockPosition[] = Array.isArray(raw.positions)
    ? raw.positions
        .filter((p) => p && STOCK_MAP[p.stockId] && p.margin > 0 && p.shares > 0)
        .map((p) => ({ ...p }))
    : [];
  return {
    quotes,
    positions,
    realizedPnl: typeof raw.realizedPnl === "number" ? raw.realizedPnl : 0,
    liquidatedCount: typeof raw.liquidatedCount === "number" ? raw.liquidatedCount : 0,
    lastSettlementSummary: raw.lastSettlementSummary ?? null,
  };
}

/** Backfills V4 fields & migrates legacy Endfield IDs safely when resuming an older saved RunState. */
export function normalizeRunState(raw: RunState): RunState {
  const pool: Record<string, number> = { ...raw.pool };
  for (const [oldId, newId] of Object.entries(LEGACY_UNIT_ID_MAP)) {
    if (pool[oldId] !== undefined && pool[newId] === undefined) {
      pool[newId] = pool[oldId];
    }
    delete pool[oldId];
  }
  for (const u of UNIT_DEFINITIONS) {
    if (pool[u.id] === undefined) {
      pool[u.id] = POOL_COPIES_BY_COST[u.cost];
    }
  }
  const mapUnitId = (id: string) => LEGACY_UNIT_ID_MAP[id] ?? id;
  const mapEqId = (id: string) => LEGACY_EQUIP_ID_MAP[id] ?? id;
  const mapItemId = (id: string) => LEGACY_ITEM_ID_MAP[id] ?? id;

  const normalized: RunState = {
    ...raw,
    version: RUN_STATE_VERSION,
    pool,
    board: raw.board.map((u) => ({
      ...u,
      unitId: mapUnitId(u.unitId),
      equipmentIds: u.equipmentIds.map(mapEqId),
    })),
    bench: raw.bench.map((u) => ({
      ...u,
      unitId: mapUnitId(u.unitId),
      equipmentIds: u.equipmentIds.map(mapEqId),
    })),
    equipmentBag: raw.equipmentBag.map(mapEqId),
    items: raw.items.map((it) => ({ ...it, itemId: mapItemId(it.itemId) })),
    shop: {
      ...raw.shop,
      units: raw.shop.units.map((o) => ({
        ...o,
        unitId: o.unitId ? mapUnitId(o.unitId) : null,
      })),
      equipment: raw.shop.equipment.map((o) => ({
        ...o,
        equipmentId: o.equipmentId ? mapEqId(o.equipmentId) : null,
      })),
      items: raw.shop.items.map((o) => ({
        ...o,
        itemId: o.itemId ? mapItemId(o.itemId) : null,
      })),
    },
    rules: { ...DEFAULT_RUN_RULES, ...raw.rules },
    pendingRecruit: raw.pendingRecruit ?? null,
    mihoyoGacha: raw.mihoyoGacha
      ? { ...createDefaultMihoyoGacha(), ...raw.mihoyoGacha }
      : createDefaultMihoyoGacha(),
    freeMarket: normalizeFreeMarketState(raw.freeMarket),
    mihoyoShardBag: Array.isArray(raw.mihoyoShardBag) ? [...raw.mihoyoShardBag] : [],
    mihoyoVersionAnswerUid: raw.mihoyoVersionAnswerUid ?? null,
    // Pre-V4 client-only scouting did not persist a matching seed.
    phase: raw.phase === "battle" && !raw.roundLock ? "prep" : raw.phase,
    roundLock: raw.roundLock?.opponent.roundNum === raw.round ? raw.roundLock : null,
    entryPower: raw.entryPower ?? 0,
    pendingResults: raw.pendingResults ?? [],
    nextBattleBuffs: raw.nextBattleBuffs ?? [],
  };
  if (raw.entryPower == null) {
    normalized.entryPower = estimateMatchmakingEntryPower(normalized, combatContext(normalized));
  }
  return normalized;
}

function nextUid(rng: DeterministicRng, prefix: string): string {
  return `${prefix}_${rng.int(100000, 999999)}_${rng.int(1000, 9999)}`;
}

function cloneState(state: RunState): RunState {
  return {
    ...state,
    rules: { ...state.rules },
    pool: { ...state.pool },
    board: state.board.map((u) => ({ ...u, equipmentIds: [...u.equipmentIds] })),
    bench: state.bench.map((u) => ({ ...u, equipmentIds: [...u.equipmentIds] })),
    equipmentBag: [...state.equipmentBag],
    items: state.items.map((i) => ({ ...i })),
    nextBattleBuffs: state.nextBattleBuffs.map((m) => ({ ...m })),
    shop: {
      locked: state.shop.locked,
      units: state.shop.units.map((u) => ({ ...u })),
      equipment: state.shop.equipment.map((e) => ({ ...e })),
      items: state.shop.items.map((i) => ({ ...i })),
    },
    pendingReward: state.pendingReward
      ? { ...state.pendingReward, optionItemIds: [...state.pendingReward.optionItemIds] }
      : null,
    pendingRecruit: state.pendingRecruit
      ? { ...state.pendingRecruit, optionUnitIds: [...state.pendingRecruit.optionUnitIds] }
      : null,
    mihoyoGacha: { ...(state.mihoyoGacha ?? createDefaultMihoyoGacha()) },
    freeMarket: normalizeFreeMarketState(state.freeMarket),
    mihoyoShardBag: [...(state.mihoyoShardBag ?? [])],
  };
}

export function createInitialPool(): Record<string, number> {
  const pool: Record<string, number> = {};
  for (const u of UNIT_DEFINITIONS) {
    pool[u.id] = POOL_COPIES_BY_COST[u.cost];
  }
  return pool;
}

export function countTacticianCrowns(
  state: Pick<RunState, "board" | "bench" | "equipmentBag">,
): number {
  let count = 0;
  for (const eq of state.equipmentBag) {
    if (getEquipmentDef(eq)?.bonusPopulation) count += getEquipmentDef(eq)!.bonusPopulation!;
  }
  for (const u of state.board) {
    for (const eq of u.equipmentIds) {
      if (getEquipmentDef(eq)?.bonusPopulation) count += getEquipmentDef(eq)!.bonusPopulation!;
    }
  }
  for (const u of state.bench) {
    for (const eq of u.equipmentIds) {
      if (getEquipmentDef(eq)?.bonusPopulation) count += getEquipmentDef(eq)!.bonusPopulation!;
    }
  }
  return count;
}

export function getEffectiveMaxPopulation(state: RunState): number {
  const crownBonus = countTacticianCrowns(state);
  const cappedLevel = Math.min(state.level, state.rules.maxPopulationBase);
  return cappedLevel + state.rules.bonusPopulation + crownBonus;
}

export function getActiveItemIds(state: RunState): string[] {
  return state.items.filter((i) => !i.consumed).map((i) => i.itemId);
}

export function isMihoyoIntelActive(state: Pick<RunState, "board" | "items">): boolean {
  const counts = computeBoardTraitCounts(
    state.board,
    state.items.filter((i) => !i.consumed).map((i) => i.itemId),
  );
  return counts.mihoyo >= 2;
}

function returnUnboughtShopUnitsToPool(pool: Record<string, number>, shop: ThreeColumnShop): void {
  for (const offer of shop.units) {
    if (!offer.purchased && offer.unitId) {
      pool[offer.unitId] = (pool[offer.unitId] ?? 0) + 1;
    }
  }
}

function getActiveShopTraits(
  board: readonly BoardUnitInstance[],
  activeItemIds?: readonly string[],
): Set<TraitId> {
  const counts = computeBoardTraitCounts(board, activeItemIds);
  const active = new Set<TraitId>();
  for (const trait of ALL_TRAIT_IDS) {
    if (getActiveTraitTier(trait, counts[trait]) > 0) {
      active.add(trait);
    }
  }
  return active;
}

function drawUnitFromPool(
  pool: Record<string, number>,
  level: number,
  activeTraits: ReadonlySet<TraitId>,
  rng: DeterministicRng,
  excludedHiddenIds?: ReadonlySet<string>,
): string | null {
  const odds = getLevelConfig(level).shopOdds;
  const costIndex = rng.weightedIndex(odds);
  const preferredCost = (costIndex + 1) as UnitCost;

  const isEligible = (u: (typeof UNIT_DEFINITIONS)[number]): boolean =>
    (pool[u.id] ?? 0) > 0 &&
    (!u.shopRequiresTrait ||
      (activeTraits.has(u.shopRequiresTrait) && !excludedHiddenIds?.has(u.id)));

  const tryPickByCost = (cost: UnitCost): string | null => {
    const candidates = UNIT_DEFINITIONS.filter((u) => u.cost === cost && isEligible(u));
    if (candidates.length === 0) return null;
    const weights = candidates.map((u) => pool[u.id] ?? 0);
    const picked = candidates[rng.weightedIndex(weights)];
    pool[picked.id] -= 1;
    return picked.id;
  };

  if (activeTraits.has("agent") && rng.next() < 0.22) {
    const specialCandidates = UNIT_DEFINITIONS.filter(
      (u) =>
        u.shopRequiresTrait === "agent" &&
        !excludedHiddenIds?.has(u.id) &&
        (pool[u.id] ?? 0) > 0 &&
        (u.cost <= 3 || level >= 6),
    );
    if (specialCandidates.length > 0) {
      const weights = specialCandidates.map((u) => pool[u.id] ?? 0);
      const picked = specialCandidates[rng.weightedIndex(weights)];
      pool[picked.id] -= 1;
      return picked.id;
    }
  }

  const direct = tryPickByCost(preferredCost);
  if (direct) return direct;

  for (const fallbackCost of [1, 2, 3, 4, 5] as const) {
    const picked = tryPickByCost(fallbackCost);
    if (picked) return picked;
  }
  return null;
}

function rollShopEquipment(
  round: number,
  activeTraits: ReadonlySet<TraitId>,
  rng: DeterministicRng,
): ShopEquipmentOffer[] {
  const offers: ShopEquipmentOffer[] = [];
  const basicComponents = COMPONENT_IDS.filter((id) => id !== "spatula");
  const spatulaChance = round >= 6 ? 0.14 : 0.05;
  const specialPool = EQUIPMENT_DEFINITIONS.filter(
    (eq) => eq.shopRequiresTrait && activeTraits.has(eq.shopRequiresTrait),
  );
  const chosenSpecial = new Set<string>();

  for (let slot = 0; slot < 3; slot += 1) {
    let eqId: string;
    if (specialPool.length > 0 && (slot === 0 || rng.next() < 0.3)) {
      const availableSpecial = specialPool.filter((s) => !chosenSpecial.has(s.id));
      const picked = rng.pick(availableSpecial.length > 0 ? availableSpecial : specialPool);
      chosenSpecial.add(picked.id);
      eqId = picked.id;
    } else {
      eqId = rng.next() < spatulaChance ? "spatula" : rng.pick(basicComponents);
    }
    const def = getEquipmentDef(eqId);
    offers.push({
      slot,
      equipmentId: eqId,
      cost: def?.cost ?? 3,
      purchased: false,
    });
  }
  return offers;
}

function getItemAffinityFaction(
  item: (typeof ROGUE_ITEM_DEFINITIONS)[number],
): MainFactionId | null {
  if (
    item.grantsTraitPoint &&
    (MAIN_FACTION_IDS as readonly string[]).includes(item.grantsTraitPoint)
  ) {
    return item.grantsTraitPoint as MainFactionId;
  }
  if (
    item.consumableEffect?.kind === "targeted_recruit" &&
    item.consumableEffect.faction !== "any"
  ) {
    return item.consumableEffect.faction;
  }
  if (item.runEffect?.grantEquipmentId) {
    const eqFaction = getEquipmentDef(item.runEffect.grantEquipmentId)?.grantsFaction;
    if (eqFaction && (MAIN_FACTION_IDS as readonly string[]).includes(eqFaction)) {
      return eqFaction as MainFactionId;
    }
  }
  return null;
}

function getItemBoardAffinityMultiplier(
  item: (typeof ROGUE_ITEM_DEFINITIONS)[number],
  boardTraitCounts: Readonly<Record<TraitId, number>>,
  directBoost = 2.5,
): number {
  const affinityFaction = getItemAffinityFaction(item);
  if (affinityFaction && (boardTraitCounts[affinityFaction] ?? 0) >= 2) {
    return directBoost;
  }
  if (
    item.consumableEffect?.kind === "targeted_recruit" &&
    item.consumableEffect.faction === "any" &&
    MAIN_FACTION_IDS.some((f) => (boardTraitCounts[f] ?? 0) >= 3)
  ) {
    return 1.5;
  }
  return 1;
}

function rollShopItems(
  round: number,
  boardTraitCounts: Readonly<Record<TraitId, number>>,
  rng: DeterministicRng,
): ShopItemOffer[] {
  const weightsByRarity: Record<ItemRarity, number> =
    round <= 4
      ? { common: 65, rare: 30, epic: 5, legendary: 0 }
      : round <= 10
        ? { common: 38, rare: 42, epic: 18, legendary: 2 }
        : round <= 15
          ? { common: 20, rare: 38, epic: 32, legendary: 10 }
          : { common: 12, rare: 28, epic: 40, legendary: 20 };

  const chosenIds = new Set<string>();
  const offers: ShopItemOffer[] = [];

  for (let slot = 0; slot < 3; slot += 1) {
    const pool = ROGUE_ITEM_DEFINITIONS.filter(
      (it) => !chosenIds.has(it.id) && weightsByRarity[it.rarity] > 0,
    );
    if (pool.length === 0) {
      offers.push({
        slot,
        itemId: null,
        cost: 0,
        purchased: true,
      });
      continue;
    }
    const weights = pool.map(
      (it) =>
        weightsByRarity[it.rarity] * getItemBoardAffinityMultiplier(it, boardTraitCounts, 2.5),
    );
    const picked = pool[rng.weightedIndex(weights)];
    chosenIds.add(picked.id);
    offers.push({
      slot,
      itemId: picked.id,
      cost: picked.cost,
      purchased: false,
    });
  }
  return offers;
}

function rollThreeColumnShop(state: RunState, rng: DeterministicRng): ThreeColumnShop {
  const activeItemIds = getActiveItemIds(state);
  const boardTraitCounts = computeBoardTraitCounts(state.board, activeItemIds);
  const activeTraits = getActiveShopTraits(state.board, activeItemIds);
  const units: ShopUnitOffer[] = [];
  const shownHiddenIds = new Set<string>();
  for (let slot = 0; slot < 5; slot += 1) {
    const unitId = drawUnitFromPool(state.pool, state.level, activeTraits, rng, shownHiddenIds);
    const def = unitId ? getUnitDef(unitId) : undefined;
    if (unitId && def?.shopRequiresTrait) {
      shownHiddenIds.add(unitId);
    }
    units.push({
      slot,
      unitId,
      cost: def?.cost ?? 0,
      purchased: unitId === null,
    });
  }
  return {
    units,
    equipment: rollShopEquipment(state.round, activeTraits, rng),
    items: rollShopItems(state.round, boardTraitCounts, rng),
    locked: false,
  };
}

function addXpMut(state: RunState, amount: number): void {
  if (amount <= 0) return;
  state.xp += amount;
  while (state.level < 10) {
    const cfg = getLevelConfig(state.level);
    if (cfg.xpToNext <= 0 || state.xp < cfg.xpToNext) break;
    state.xp -= cfg.xpToNext;
    state.level += 1;
  }
  if (state.level >= 10) state.xp = 0;
}

function grantRandomComponentsMut(state: RunState, count: number, rng: DeterministicRng): void {
  const basicComponents = COMPONENT_IDS.filter((id) => id !== "spatula");
  for (let i = 0; i < count; i += 1) {
    state.equipmentBag.push(rng.pick(basicComponents));
  }
}

function openTargetedRecruitMut(
  state: RunState,
  factionPref: MainFactionId | "any",
  rng: DeterministicRng,
  sourceUid?: string,
): void {
  let targetFaction: MainFactionId = "gongan";
  if (factionPref !== "any") {
    targetFaction = factionPref;
  } else {
    const counts = computeBoardTraitCounts(state.board, getActiveItemIds(state));
    let bestCount = -1;
    for (const f of MAIN_FACTION_IDS) {
      if (counts[f] > bestCount) {
        bestCount = counts[f];
        targetFaction = f;
      }
    }
    if (bestCount <= 0) {
      targetFaction = rng.pick(MAIN_FACTION_IDS);
    }
  }

  const maxCost = Math.min(5, Math.max(2, Math.floor(state.level / 2) + 1));
  let candidates = UNIT_DEFINITIONS.filter(
    (u) =>
      !u.shopRequiresTrait &&
      u.factions.includes(targetFaction) &&
      u.cost <= maxCost &&
      (state.pool[u.id] ?? 0) > 0,
  );
  if (candidates.length < 3) {
    candidates = UNIT_DEFINITIONS.filter(
      (u) =>
        !u.shopRequiresTrait && u.factions.includes(targetFaction) && (state.pool[u.id] ?? 0) > 0,
    );
  }
  const picked = rng.shuffle(candidates).slice(0, 3);
  state.pendingRecruit = {
    sourceUid,
    factionLabel: TRAIT_MAP[targetFaction]?.name ?? targetFaction,
    optionUnitIds: picked.map((u) => u.id),
  };
}

function applyItemOnAcquireMut(state: RunState, itemId: string, rng: DeterministicRng): void {
  const def = getRogueItemDef(itemId);
  if (!def) return;

  if (def.trigger === "passive" || def.trigger === "consumable") {
    state.items.push({ uid: nextUid(rng, "item"), itemId: def.id, consumed: false });
  } else {
    state.items.push({ uid: nextUid(rng, "item"), itemId: def.id, consumed: true });
  }

  const eff = def.runEffect;
  if (!eff) return;

  if (eff.maxHpDelta) {
    state.rules.maxHp = Math.max(10, state.rules.maxHp + eff.maxHpDelta);
  }
  if (eff.healHp) {
    state.hp = Math.min(state.rules.maxHp, state.hp + eff.healHp);
  }
  if (eff.goldGrant) {
    state.gold += eff.goldGrant;
  }
  if (eff.xpGrant) {
    addXpMut(state, eff.xpGrant);
  }
  if (eff.populationCapDelta) {
    state.rules.bonusPopulation += eff.populationCapDelta;
  }
  if (eff.interestCapDelta) {
    state.rules.interestCap = Math.max(0, state.rules.interestCap + eff.interestCapDelta);
  }
  if (eff.lossDamageReduction) {
    state.rules.lossDamageFlatReduction += eff.lossDamageReduction;
  }
  if (eff.roundBonusGold) {
    state.rules.roundBonusGold += eff.roundBonusGold;
  }
  if (eff.freeRefreshPerRound) {
    state.rules.freeRefreshPerRound += eff.freeRefreshPerRound;
    state.freeRefreshesLeft += eff.freeRefreshPerRound;
  }
  if (eff.grantRandomComponent) {
    grantRandomComponentsMut(state, eff.grantRandomComponent, rng);
  }
  if (eff.grantEquipmentId) {
    state.equipmentBag.push(eff.grantEquipmentId);
  }
  if (eff.growthCatalystBonus) {
    state.rules.growthCatalystLevel =
      (state.rules.growthCatalystLevel ?? 0) + eff.growthCatalystBonus;
  }
  if (eff.openTargetedRecruitFaction) {
    openTargetedRecruitMut(state, eff.openTargetedRecruitFaction, rng);
  }
}

/** Merges any duplicate signature weapons inside an equipment list automatically. */
function consolidateSignatureEquipment(equipIds: string[]): string[] {
  const out: string[] = [];
  for (const token of equipIds) {
    if (isSignatureEquipment(token)) {
      const parsed = parseEquipmentToken(token);
      const existingIdx = out.findIndex(
        (t) => isSignatureEquipment(t) && parseEquipmentToken(t).baseId === parsed.baseId,
      );
      if (existingIdx >= 0) {
        const existing = parseEquipmentToken(out[existingIdx]);
        const mergedC = Math.min(
          MAX_CONSTELLATION,
          existing.constellation + parsed.constellation + 1,
        );
        out[existingIdx] = formatEquipmentToken(parsed.baseId, mergedC);
        continue;
      }
    }
    out.push(token);
  }
  return out;
}

/**
 * Resolves 3-to-1 auto star upgrades (1★ -> 2★ -> 3★) across board + bench.
 * Preserves Mihoyo constellations and 1-cost growth stacks across merges.
 */
function resolveAutoMergesMut(state: RunState): void {
  let merged = true;
  while (merged) {
    merged = false;

    for (const star of [1, 2] as const) {
      const counts = new Map<string, { boardIdx: number[]; benchIdx: number[] }>();
      state.board.forEach((u, idx) => {
        if (u.star === star) {
          const entry = counts.get(u.unitId) ?? { boardIdx: [], benchIdx: [] };
          entry.boardIdx.push(idx);
          counts.set(u.unitId, entry);
        }
      });
      state.bench.forEach((u, idx) => {
        if (u.star === star) {
          const entry = counts.get(u.unitId) ?? { boardIdx: [], benchIdx: [] };
          entry.benchIdx.push(idx);
          counts.set(u.unitId, entry);
        }
      });

      for (const [, entry] of counts.entries()) {
        if (entry.boardIdx.length + entry.benchIdx.length < 3) continue;

        const chosenBoard: number[] = [];
        const chosenBench: number[] = [];
        for (const bi of entry.boardIdx) {
          if (chosenBoard.length + chosenBench.length < 3) chosenBoard.push(bi);
        }
        for (const bni of entry.benchIdx) {
          if (chosenBoard.length + chosenBench.length < 3) chosenBench.push(bni);
        }

        const mergedEquipRaw: string[] = [];
        let mergedConstellation = 0;
        let mergedGrowth = 0;
        let hadAnswerUid = false;
        const targetIsBoard = chosenBoard.length > 0;
        const nextStar = (star + 1) as UnitStar;

        if (targetIsBoard) {
          const keepIdx = chosenBoard[0];
          const keepUnit = state.board[keepIdx];
          mergedEquipRaw.push(...keepUnit.equipmentIds);
          mergedConstellation += keepUnit.constellation ?? 0;
          mergedGrowth += keepUnit.growthStacks ?? 0;
          if (state.mihoyoVersionAnswerUid === keepUnit.uid) hadAnswerUid = true;

          for (const bi of chosenBoard.slice(1)) {
            const u = state.board[bi];
            mergedEquipRaw.push(...u.equipmentIds);
            mergedConstellation += u.constellation ?? 0;
            mergedGrowth += u.growthStacks ?? 0;
            if (state.mihoyoVersionAnswerUid === u.uid) hadAnswerUid = true;
          }
          for (const bni of chosenBench) {
            const u = state.bench[bni];
            mergedEquipRaw.push(...u.equipmentIds);
            mergedConstellation += u.constellation ?? 0;
            mergedGrowth += u.growthStacks ?? 0;
          }

          const consolidatedEquip = consolidateSignatureEquipment(mergedEquipRaw);
          keepUnit.star = nextStar;
          if (mergedConstellation > 0) {
            keepUnit.constellation = Math.min(MAX_CONSTELLATION, mergedConstellation);
          }
          if (mergedGrowth > 0) {
            keepUnit.growthStacks = mergedGrowth;
          }
          keepUnit.equipmentIds = consolidatedEquip.slice(0, DEFAULT_EQUIPMENT_SLOTS);
          if (consolidatedEquip.length > DEFAULT_EQUIPMENT_SLOTS) {
            state.equipmentBag.push(...consolidatedEquip.slice(DEFAULT_EQUIPMENT_SLOTS));
          }
          if (hadAnswerUid) {
            state.mihoyoVersionAnswerUid = keepUnit.uid;
          }
          for (const bi of [...chosenBoard.slice(1)].sort((a, b) => b - a)) {
            state.board.splice(bi, 1);
          }
          for (const bni of [...chosenBench].sort((a, b) => b - a)) {
            state.bench.splice(bni, 1);
          }
        } else {
          const keepIdx = chosenBench[0];
          const keepUnit = state.bench[keepIdx];
          mergedEquipRaw.push(...keepUnit.equipmentIds);
          mergedConstellation += keepUnit.constellation ?? 0;
          mergedGrowth += keepUnit.growthStacks ?? 0;
          for (const bni of chosenBench.slice(1)) {
            const u = state.bench[bni];
            mergedEquipRaw.push(...u.equipmentIds);
            mergedConstellation += u.constellation ?? 0;
            mergedGrowth += u.growthStacks ?? 0;
          }
          const consolidatedEquip = consolidateSignatureEquipment(mergedEquipRaw);
          keepUnit.star = nextStar;
          if (mergedConstellation > 0) {
            keepUnit.constellation = Math.min(MAX_CONSTELLATION, mergedConstellation);
          }
          if (mergedGrowth > 0) {
            keepUnit.growthStacks = mergedGrowth;
          }
          keepUnit.equipmentIds = consolidatedEquip.slice(0, DEFAULT_EQUIPMENT_SLOTS);
          if (consolidatedEquip.length > DEFAULT_EQUIPMENT_SLOTS) {
            state.equipmentBag.push(...consolidatedEquip.slice(DEFAULT_EQUIPMENT_SLOTS));
          }
          for (const bni of [...chosenBench.slice(1)].sort((a, b) => b - a)) {
            state.bench.splice(bni, 1);
          }
        }

        merged = true;
        break;
      }
      if (merged) break;
    }
  }
}

export function createNewRun(seed: number, runId: string | null = null): RunState {
  const rng = new DeterministicRng(seed);
  const pool = createInitialPool();

  // Give 1 starter frontline 1-cost unit on board (Col 5, Row 3) deducted from personal pool
  const starterCandidates = [
    "gongan_rookie",
    "wol_squire",
    "uesugi_apprentice",
    "tarkov_hatchet",
    "mihoyo_traveler",
  ] as const;
  const starterUnitId = rng.pick(starterCandidates);
  pool[starterUnitId] = Math.max(0, (pool[starterUnitId] ?? 0) - 1);

  const initialBoard: BoardUnitInstance[] = [
    {
      uid: nextUid(rng, "u"),
      unitId: starterUnitId,
      star: 1,
      col: 5,
      row: 3,
      equipmentIds: [],
    },
  ];

  const baseState: RunState = {
    version: RUN_STATE_VERSION,
    runId,
    seed,
    rngState: rng.getState(),
    status: "active",
    phase: "prep",
    round: 1,
    stage: 1,
    cleared: false,
    isEndless: false,
    hp: INITIAL_PLAYER_HP,
    gold: INITIAL_GOLD,
    level: INITIAL_LEVEL,
    xp: 0,
    winStreak: 0,
    lossStreak: 0,
    freeRefreshesLeft: 0,
    rules: { ...DEFAULT_RUN_RULES },
    pool,
    board: initialBoard,
    bench: [],
    equipmentBag: [rng.pick(["sword", "rod", "bow", "vest", "cloak", "belt"])],
    items: [],
    nextBattleBuffs: [],
    shop: { units: [], equipment: [], items: [], locked: false },
    pendingReward: null,
    pendingRecruit: null,
    mihoyoGacha: createDefaultMihoyoGacha(),
    freeMarket: createInitialFreeMarketState(),
    mihoyoShardBag: [],
    mihoyoVersionAnswerUid: null,
    roundLock: null,
    entryPower: 0,
    pendingResults: [],
    lastBattle: null,
    lastOpponent: null,
    totalWins: 0,
    totalLosses: 0,
    totalDraws: 0,
  };

  baseState.entryPower = estimateMatchmakingEntryPower(baseState, combatContext(baseState));
  baseState.shop = rollThreeColumnShop(baseState, rng);
  baseState.rngState = rng.getState();
  return baseState;
}

export function refreshShop(state: RunState): { state: RunState; error?: string } {
  if (state.phase !== "prep") return { state, error: "只能在备战阶段刷新商店" };
  const useFree = state.freeRefreshesLeft > 0;
  const cost = useFree ? 0 : state.rules.shopRefreshCost;
  if (state.gold < cost) return { state, error: "金币不足，无法刷新商店" };

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  if (useFree) {
    next.freeRefreshesLeft -= 1;
  } else {
    next.gold -= cost;
  }

  returnUnboughtShopUnitsToPool(next.pool, next.shop);
  next.shop = rollThreeColumnShop(next, rng);
  next.rngState = rng.getState();
  return { state: next };
}

export function toggleShopLock(state: RunState): RunState {
  if (state.phase !== "prep") return state;
  const next = cloneState(state);
  next.shop.locked = !next.shop.locked;
  return next;
}

export function buyXp(state: RunState): { state: RunState; error?: string } {
  if (state.phase !== "prep") return { state, error: "只能在备战阶段购买经验" };
  if (state.level >= 10) return { state, error: "已达到最高等级" };
  if (state.gold < state.rules.xpBuyCost) return { state, error: "金币不足" };

  const next = cloneState(state);
  next.gold -= next.rules.xpBuyCost;
  addXpMut(next, next.rules.xpBuyAmount);
  return { state: next };
}

function canAddRecruit(state: RunState, unitId: string): boolean {
  return (
    state.bench.length < MAX_BENCH_SIZE ||
    [...state.board, ...state.bench].filter((u) => u.unitId === unitId && u.star === 1).length >= 2
  );
}

export function buyShopUnit(state: RunState, slot: number): { state: RunState; error?: string } {
  if (state.phase !== "prep") return { state, error: "只能在备战阶段购买棋子" };
  const offer = state.shop.units[slot];
  if (!offer || offer.purchased || !offer.unitId) return { state, error: "该槽位无棋子可买" };
  if (state.gold < offer.cost) return { state, error: "金币不足" };

  if (!canAddRecruit(state, offer.unitId)) {
    return { state, error: "备战席已满" };
  }

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  next.gold -= offer.cost;
  next.shop.units[slot].purchased = true;

  const newUnit: BenchUnitInstance = {
    uid: nextUid(rng, "u"),
    unitId: offer.unitId,
    star: 1,
    equipmentIds: [],
  };
  next.bench.push(newUnit);
  resolveAutoMergesMut(next);
  next.rngState = rng.getState();
  return { state: next };
}

export function buyShopEquipment(
  state: RunState,
  slot: number,
): { state: RunState; error?: string } {
  if (state.phase !== "prep") return { state, error: "只能在备战阶段购买装备" };
  const offer = state.shop.equipment[slot];
  if (!offer || offer.purchased || !offer.equipmentId) return { state, error: "该槽位无装备可买" };
  if (state.gold < offer.cost) return { state, error: "金币不足" };

  const next = cloneState(state);
  next.gold -= offer.cost;
  next.shop.equipment[slot].purchased = true;
  next.equipmentBag.push(offer.equipmentId);
  return { state: next };
}

export function buyShopItem(state: RunState, slot: number): { state: RunState; error?: string } {
  if (state.phase !== "prep") return { state, error: "只能在备战阶段购买道具" };
  const offer = state.shop.items[slot];
  if (!offer || offer.purchased || !offer.itemId) return { state, error: "该槽位无道具可买" };
  if (state.gold < offer.cost) return { state, error: "金币不足" };

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  next.gold -= offer.cost;
  next.shop.items[slot].purchased = true;
  applyItemOnAcquireMut(next, offer.itemId, rng);
  next.rngState = rng.getState();
  return { state: next };
}

export function activateConsumableItem(
  state: RunState,
  ownedUid: string,
): { state: RunState; error?: string } {
  if (state.phase !== "prep") return { state, error: "只能在备战阶段使用消耗品" };
  const idx = state.items.findIndex((i) => i.uid === ownedUid && !i.consumed);
  if (idx < 0) return { state, error: "未找到可用道具" };
  const def = getRogueItemDef(state.items[idx].itemId);
  if (!def || def.trigger !== "consumable" || !def.consumableEffect) {
    return { state, error: "该道具不是可主动使用的消耗品" };
  }

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  next.items[idx].consumed = true;

  const eff = def.consumableEffect;
  switch (eff.kind) {
    case "grant_gold":
      next.gold += eff.amount;
      break;
    case "heal_player":
      next.hp = Math.min(next.rules.maxHp, next.hp + eff.amount);
      break;
    case "grant_xp":
      addXpMut(next, eff.amount);
      break;
    case "grant_random_component":
      grantRandomComponentsMut(next, eff.count, rng);
      break;
    case "next_battle_buff":
      next.nextBattleBuffs.push({ ...eff.stats });
      break;
    case "targeted_recruit":
      if (state.pendingRecruit) return { state, error: "请先完成当前招募" };
      openTargetedRecruitMut(next, eff.faction, rng, ownedUid);
      if (!next.pendingRecruit?.optionUnitIds.length)
        return { state, error: "该阵营暂无可招募棋子，道具未消耗" };
      if (isRecruitBlocked(next))
        return { state, error: "备战席已满，请先腾出 1 个位置，道具未消耗" };
      break;
  }
  next.rngState = rng.getState();
  return { state: next };
}

export function canChooseRecruit(state: RunState, unitId: string): boolean {
  return (
    Boolean(getUnitDef(unitId)) && (state.pool[unitId] ?? 0) > 0 && canAddRecruit(state, unitId)
  );
}

export function isRecruitBlocked(state: RunState): boolean {
  return (
    !!state.pendingRecruit &&
    !state.pendingRecruit.optionUnitIds.some((id) => canChooseRecruit(state, id))
  );
}

/** Only unblock impossible saves; a playable selection must not be rerolled for free. */
export function cancelBlockedRecruit(state: RunState): RunState {
  const pending = state.pendingRecruit;
  if (state.phase !== "prep" || !pending || !isRecruitBlocked(state)) return state;
  const next = cloneState(state);
  // Old saves had no source UID. Restore at most one consumed ticket for this faction.
  const ticket = [...next.items].reverse().find((item) => {
    if (!item.consumed) return false;
    const effect = getRogueItemDef(item.itemId)?.consumableEffect;
    if (effect?.kind !== "targeted_recruit") return false;
    return pending.sourceUid
      ? item.uid === pending.sourceUid
      : effect.faction === "any" || TRAIT_MAP[effect.faction].name === pending.factionLabel;
  });
  if (ticket) ticket.consumed = false;
  next.pendingRecruit = null;
  return next;
}

export function chooseTargetedRecruit(
  state: RunState,
  unitId: string,
): { state: RunState; error?: string } {
  if (state.phase !== "prep" || !state.pendingRecruit) {
    return { state, error: "当前没有待选择的定向招募" };
  }
  if (!state.pendingRecruit.optionUnitIds.includes(unitId)) {
    return { state, error: "无效的定向招募选项" };
  }
  if (!getUnitDef(unitId) || !(state.pool[unitId] > 0)) return { state, error: "牌库中已无该棋子" };
  if (!canAddRecruit(state, unitId)) {
    return { state, error: "备战席已满，请先腾出 1 个位置再定向招募" };
  }

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  next.pool[unitId] -= 1;
  next.bench.push({
    uid: nextUid(rng, "u"),
    unitId,
    star: 1,
    equipmentIds: [],
  });
  next.pendingRecruit = null;
  resolveAutoMergesMut(next);
  next.rngState = rng.getState();
  return { state: next };
}

// =========================================================================
// 米卫兵专属系统：双卡池抽卡（保底 + 8 羁绊必出货）、拖拽合命座、命座碎片、版本答案
// =========================================================================

export interface MihoyoGachaPullResult {
  state: RunState;
  hits: string[];
  pityTriggered: boolean;
  summary: string;
  error?: string;
}

export function pullMihoyoGacha(
  state: RunState,
  banner: "unit" | "weapon",
  count: 1 | 10,
): MihoyoGachaPullResult {
  if (state.phase !== "prep") {
    return { state, hits: [], pityTriggered: false, summary: "", error: "只能在备战阶段抽卡" };
  }
  const traits = computeBoardTraitCounts(state.board, getActiveItemIds(state));
  const mihoyoTier = getActiveTraitTier("mihoyo", traits.mihoyo);
  if (mihoyoTier < 2) {
    return {
      state,
      hits: [],
      pityTriggered: false,
      summary: "",
      error: "需激活【米卫兵(2)】才可解锁米卫兵专属卡池",
    };
  }

  const boardMihoyoUnits = state.board.filter((u) => isMihoyoUnit(u.unitId));
  if (boardMihoyoUnits.length === 0) {
    return {
      state,
      hits: [],
      pityTriggered: false,
      summary: "",
      error: "场上至少需要 1 名米卫兵棋子才能抽取对应命座或专武",
    };
  }

  const cost =
    banner === "unit"
      ? count === 10
        ? MIHOYO_UNIT_TEN_COST
        : MIHOYO_UNIT_SINGLE_COST
      : count === 10
        ? MIHOYO_WEAPON_TEN_COST
        : MIHOYO_WEAPON_SINGLE_COST;

  if (state.gold < cost) {
    return {
      state,
      hits: [],
      pityTriggered: false,
      summary: "",
      error: `金币不足（需要 ${cost}g）`,
    };
  }

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  next.gold -= cost;

  const baseRate = banner === "unit" ? MIHOYO_UNIT_HIT_RATE : MIHOYO_WEAPON_HIT_RATE;
  const pityThreshold = banner === "unit" ? MIHOYO_UNIT_PITY_GOLD : MIHOYO_WEAPON_PITY_GOLD;
  const guaranteedEveryPull = mihoyoTier >= 8;

  // Distribute exact integer gold cost across pulls cleanly for accurate pity accounting
  const basePerPull = Math.floor(cost / count);
  const remainder = cost - basePerPull * count;

  const hits: string[] = [];
  let pityTriggered = false;

  for (let i = 0; i < count; i += 1) {
    const thisPullGold = basePerPull + (i < remainder ? 1 : 0);
    const currentSpent =
      banner === "unit" ? next.mihoyoGacha.unitGoldSpent : next.mihoyoGacha.weaponGoldSpent;
    const nextSpent = currentSpent + thisPullGold;
    const hitByPity = !guaranteedEveryPull && nextSpent >= pityThreshold;
    const isHit = guaranteedEveryPull || hitByPity || rng.next() < baseRate;

    if (banner === "unit") {
      next.mihoyoGacha.totalUnitPulls += 1;
    } else {
      next.mihoyoGacha.totalWeaponPulls += 1;
    }

    if (isHit) {
      if (hitByPity) pityTriggered = true;
      if (banner === "unit") {
        next.mihoyoGacha.unitGoldSpent = 0;
        const needConst = boardMihoyoUnits.filter(
          (u) => (u.constellation ?? 0) < MAX_CONSTELLATION,
        );
        const poolTargets = needConst.length > 0 ? needConst : boardMihoyoUnits;
        const picked = rng.pick(poolTargets);
        next.mihoyoShardBag.push(picked.unitId);
        const name = getUnitDef(picked.unitId)?.name ?? picked.unitId;
        hits.push(`${name}·命座`);
      } else {
        next.mihoyoGacha.weaponGoldSpent = 0;
        const sigCandidates = boardMihoyoUnits
          .map((u) => getSignatureWeaponForUnit(u.unitId))
          .filter((eq): eq is NonNullable<typeof eq> => Boolean(eq));
        if (sigCandidates.length > 0) {
          const pickedEq = rng.pick(sigCandidates);
          next.equipmentBag.push(pickedEq.id);
          hits.push(pickedEq.name);
        }
      }
    } else if (banner === "unit") {
      next.mihoyoGacha.unitGoldSpent = nextSpent;
    } else {
      next.mihoyoGacha.weaponGoldSpent = nextSpent;
    }
  }

  const bannerName = banner === "unit" ? "角色命座池" : "专武装备池";
  const summary =
    hits.length > 0
      ? `${bannerName}${count === 10 ? "十连" : "单抽"}出货×${hits.length}${pityTriggered ? "（保底）" : guaranteedEveryPull ? "（8米卫兵必出）" : ""}：${hits.slice(0, 4).join("、")}${hits.length > 4 ? ` 等 ${hits.length} 件` : ""}`
      : `${bannerName}${count === 10 ? "十连" : "单抽"}未出货（已累计保底 ${banner === "unit" ? next.mihoyoGacha.unitGoldSpent : next.mihoyoGacha.weaponGoldSpent}/${pityThreshold}g）`;

  next.mihoyoGacha.lastPullSummary = summary;
  next.rngState = rng.getState();
  return { state: next, hits, pityTriggered, summary };
}

/**
 * Drag-merges two identical Mihoyo units (board or bench) so target gains +1 (+ source constellation), up to +6.
 */
export function mergeMihoyoUnits(
  state: RunState,
  sourceUid: string,
  targetUid: string,
): { state: RunState; newConstellation?: number; error?: string } {
  if (state.phase !== "prep") return { state, error: "只能在备战阶段合并命座" };
  if (sourceUid === targetUid) return { state, error: "不能与自身合并" };

  const next = cloneState(state);
  const findUnit = (uid: string) => {
    const bIdx = next.board.findIndex((u) => u.uid === uid);
    if (bIdx >= 0) return { loc: "board" as const, idx: bIdx, unit: next.board[bIdx] };
    const bnIdx = next.bench.findIndex((u) => u.uid === uid);
    if (bnIdx >= 0) return { loc: "bench" as const, idx: bnIdx, unit: next.bench[bnIdx] };
    return null;
  };

  const src = findUnit(sourceUid);
  const dst = findUnit(targetUid);
  if (!src || !dst) return { state, error: "未找到待合并的棋子" };
  if (src.unit.unitId !== dst.unit.unitId)
    return { state, error: "只有相同的米卫兵棋子才能合并命座" };
  if (!isMihoyoUnit(dst.unit.unitId)) return { state, error: "只有米卫兵棋子支持拖拽合并命座" };

  const curC = dst.unit.constellation ?? 0;
  if (curC >= MAX_CONSTELLATION) return { state, error: "目标棋子已达满命（+6）" };

  const gained = 1 + (src.unit.constellation ?? 0);
  const newConstellation = Math.min(MAX_CONSTELLATION, curC + gained);
  dst.unit.constellation = newConstellation;
  if (src.unit.growthStacks) {
    dst.unit.growthStacks = (dst.unit.growthStacks ?? 0) + src.unit.growthStacks;
  }
  if (src.unit.equipmentIds.length > 0) {
    next.equipmentBag.push(...src.unit.equipmentIds);
  }
  if (next.mihoyoVersionAnswerUid === src.unit.uid) {
    next.mihoyoVersionAnswerUid = dst.loc === "board" ? dst.unit.uid : null;
  }

  if (src.loc === "board") {
    next.board.splice(src.idx, 1);
  } else {
    next.bench.splice(src.idx, 1);
  }

  return { state: next, newConstellation };
}

/** Applies a pulled Mihoyo constellation shard from mihoyoShardBag onto a matching board/bench unit (+1, max +6). */
export function applyMihoyoShard(
  state: RunState,
  shardIndex: number,
  targetUid: string,
): { state: RunState; newConstellation?: number; error?: string } {
  if (state.phase !== "prep") return { state, error: "只能在备战阶段使用命座" };
  if (shardIndex < 0 || shardIndex >= state.mihoyoShardBag.length) {
    return { state, error: "无效的命座索引" };
  }
  const shardUnitId = state.mihoyoShardBag[shardIndex];
  const next = cloneState(state);
  const target =
    next.board.find((u) => u.uid === targetUid) ?? next.bench.find((u) => u.uid === targetUid);
  if (!target) return { state, error: "未找到目标棋子" };
  if (target.unitId !== shardUnitId) {
    const expectedName = getUnitDef(shardUnitId)?.name ?? shardUnitId;
    return { state, error: `该命座仅能用于【${expectedName}】` };
  }
  const curC = target.constellation ?? 0;
  if (curC >= MAX_CONSTELLATION) {
    return { state, error: "该棋子已达满命（+6）" };
  }

  target.constellation = curC + 1;
  next.mihoyoShardBag.splice(shardIndex, 1);
  return { state: next, newConstellation: target.constellation };
}

export function sellMihoyoShard(
  state: RunState,
  shardIndex: number,
): { state: RunState; goldGained?: number; error?: string } {
  if (state.phase !== "prep") return { state, error: "只能在备战阶段分解命座" };
  if (shardIndex < 0 || shardIndex >= state.mihoyoShardBag.length) {
    return { state, error: "无效的命座索引" };
  }
  const next = cloneState(state);
  next.mihoyoShardBag.splice(shardIndex, 1);
  next.gold += MIHOYO_SHARD_REFUND;
  return { state: next, goldGained: MIHOYO_SHARD_REFUND };
}

export function setMihoyoVersionAnswer(
  state: RunState,
  boardUid: string,
): { state: RunState; error?: string } {
  if (state.phase !== "prep") return { state, error: "只能在备战阶段指定版本答案" };
  const target = state.board.find((u) => u.uid === boardUid);
  if (!target) return { state, error: "只能指定场上的米卫兵棋子为版本答案" };
  if (!isMihoyoUnit(target.unitId)) return { state, error: "该棋子不是米卫兵" };
  const next = cloneState(state);
  next.mihoyoVersionAnswerUid = boardUid;
  return { state: next };
}

export function sellUnit(state: RunState, uid: string): { state: RunState; error?: string } {
  if (state.phase !== "prep") return { state, error: "只能在备战阶段出售棋子" };
  const next = cloneState(state);

  const boardIdx = next.board.findIndex((u) => u.uid === uid);
  if (boardIdx >= 0) {
    const unit = next.board[boardIdx];
    const def = getUnitDef(unit.unitId);
    next.board.splice(boardIdx, 1);
    next.gold += unitSellPrice(def?.cost ?? 1, unit.star);
    next.pool[unit.unitId] = (next.pool[unit.unitId] ?? 0) + unitCopiesForStar(unit.star);
    next.equipmentBag.push(...unit.equipmentIds);
    if (next.mihoyoVersionAnswerUid === uid) next.mihoyoVersionAnswerUid = null;
    return { state: next };
  }

  const benchIdx = next.bench.findIndex((u) => u.uid === uid);
  if (benchIdx >= 0) {
    const unit = next.bench[benchIdx];
    const def = getUnitDef(unit.unitId);
    next.bench.splice(benchIdx, 1);
    next.gold += unitSellPrice(def?.cost ?? 1, unit.star);
    next.pool[unit.unitId] = (next.pool[unit.unitId] ?? 0) + unitCopiesForStar(unit.star);
    next.equipmentBag.push(...unit.equipmentIds);
    return { state: next };
  }

  return { state, error: "未找到该棋子" };
}

export function placeBenchUnitOnBoard(
  state: RunState,
  benchUid: string,
  col: number,
  row: number,
): { state: RunState; error?: string } {
  if (state.phase !== "prep") return { state, error: "只能在备战阶段调整站位" };
  if (col < 1 || col > 5 || row < 1 || row > 5) return { state, error: "站位超出己方 5×5 备战区" };

  const next = cloneState(state);
  const benchIdx = next.bench.findIndex((u) => u.uid === benchUid);
  if (benchIdx < 0) return { state, error: "备战席未找到该棋子" };

  const occupantIdx = next.board.findIndex((u) => u.col === col && u.row === row);
  const maxPop = getEffectiveMaxPopulation(next);

  if (occupantIdx < 0 && next.board.length >= maxPop) {
    return { state, error: `人口已满（${next.board.length}/${maxPop}），请先升本或替换场上棋子` };
  }

  const [fromBench] = next.bench.splice(benchIdx, 1);
  if (occupantIdx >= 0) {
    const [replaced] = next.board.splice(occupantIdx, 1);
    if (next.mihoyoVersionAnswerUid === replaced.uid) {
      next.mihoyoVersionAnswerUid = null;
    }
    next.bench.push({
      uid: replaced.uid,
      unitId: replaced.unitId,
      star: replaced.star,
      equipmentIds: replaced.equipmentIds,
      constellation: replaced.constellation,
      growthStacks: replaced.growthStacks,
    });
  }

  next.board.push({
    uid: fromBench.uid,
    unitId: fromBench.unitId,
    star: fromBench.star,
    col,
    row,
    equipmentIds: fromBench.equipmentIds,
    constellation: fromBench.constellation,
    growthStacks: fromBench.growthStacks,
  });
  return { state: next };
}

export function moveBoardUnit(
  state: RunState,
  boardUid: string,
  col: number,
  row: number,
): { state: RunState; error?: string } {
  if (state.phase !== "prep") return { state, error: "只能在备战阶段调整站位" };
  if (col < 1 || col > 5 || row < 1 || row > 5) return { state, error: "站位超出己方 5×5 备战区" };

  const next = cloneState(state);
  const unit = next.board.find((u) => u.uid === boardUid);
  if (!unit) return { state, error: "场上未找到该棋子" };

  const targetOccupant = next.board.find(
    (u) => u.col === col && u.row === row && u.uid !== boardUid,
  );
  if (targetOccupant) {
    targetOccupant.col = unit.col;
    targetOccupant.row = unit.row;
  }
  unit.col = col;
  unit.row = row;
  return { state: next };
}

export function moveBoardUnitToBench(
  state: RunState,
  boardUid: string,
): { state: RunState; error?: string } {
  if (state.phase !== "prep") return { state, error: "只能在备战阶段调整站位" };
  if (state.bench.length >= MAX_BENCH_SIZE) return { state, error: "备战席已满" };

  const next = cloneState(state);
  const idx = next.board.findIndex((u) => u.uid === boardUid);
  if (idx < 0) return { state, error: "场上未找到该棋子" };

  const [removed] = next.board.splice(idx, 1);
  if (next.mihoyoVersionAnswerUid === removed.uid) {
    next.mihoyoVersionAnswerUid = null;
  }
  next.bench.push({
    uid: removed.uid,
    unitId: removed.unitId,
    star: removed.star,
    equipmentIds: removed.equipmentIds,
    constellation: removed.constellation,
    growthStacks: removed.growthStacks,
  });
  return { state: next };
}

/**
 * Equips an equipment item from the bag onto a board or bench unit.
 * - Enforces exclusiveUnitId binding on Mihoyo signature weapons.
 * - Auto-merges duplicate signature weapons on the unit into +1..+6 constellation!
 * - Auto-combines base component pairs into completed equipment.
 */
export function equipItemToUnit(
  state: RunState,
  bagIndex: number,
  unitUid: string,
): { state: RunState; combinedName?: string; error?: string } {
  if (state.phase !== "prep") return { state, error: "战斗阶段禁止穿戴或合成装备" };
  if (bagIndex < 0 || bagIndex >= state.equipmentBag.length)
    return { state, error: "装备背包索引无效" };

  const next = cloneState(state);
  const target =
    next.board.find((u) => u.uid === unitUid) ?? next.bench.find((u) => u.uid === unitUid);
  if (!target) return { state, error: "未找到目标棋子" };

  const eqToken = next.equipmentBag[bagIndex];
  const eqDef = getEquipmentDef(eqToken);

  if (eqDef?.exclusiveUnitId && eqDef.exclusiveUnitId !== target.unitId) {
    const ownerName = getUnitDef(eqDef.exclusiveUnitId)?.name ?? eqDef.exclusiveUnitId;
    return { state, error: `该专武仅限【${ownerName}】装备` };
  }

  // Auto-merge identical signature weapon already equipped on this unit
  if (eqDef?.kind === "signature") {
    const incoming = parseEquipmentToken(eqToken);
    const existingSigIdx = target.equipmentIds.findIndex(
      (id) => isSignatureEquipment(id) && parseEquipmentToken(id).baseId === incoming.baseId,
    );
    if (existingSigIdx >= 0) {
      const existing = parseEquipmentToken(target.equipmentIds[existingSigIdx]);
      if (existing.constellation >= MAX_CONSTELLATION) {
        return { state, error: "该专武已达满命（+6）" };
      }
      const nextC = Math.min(
        MAX_CONSTELLATION,
        existing.constellation + incoming.constellation + 1,
      );
      const mergedToken = formatEquipmentToken(incoming.baseId, nextC);
      target.equipmentIds[existingSigIdx] = mergedToken;
      next.equipmentBag.splice(bagIndex, 1);
      return { state: next, combinedName: getEquipmentDisplayName(mergedToken) };
    }
  }

  if (isComponentEquipment(eqToken)) {
    const existingCompIdx = target.equipmentIds.findIndex(
      (id) => isComponentEquipment(id) && findEquipmentRecipe(id, eqToken) !== undefined,
    );
    if (existingCompIdx >= 0) {
      const combined = findEquipmentRecipe(target.equipmentIds[existingCompIdx], eqToken)!;
      target.equipmentIds[existingCompIdx] = combined.id;
      next.equipmentBag.splice(bagIndex, 1);
      return { state: next, combinedName: combined.name };
    }
  }

  if (target.equipmentIds.length >= DEFAULT_EQUIPMENT_SLOTS) {
    return { state, error: `该棋子装备栏已满（${DEFAULT_EQUIPMENT_SLOTS} 件）` };
  }

  target.equipmentIds.push(eqToken);
  next.equipmentBag.splice(bagIndex, 1);
  return { state: next };
}

/** Lossless equipment removal during prep phase. */
export function unequipItemFromUnit(
  state: RunState,
  unitUid: string,
  equipIndex: number,
): { state: RunState; error?: string } {
  if (state.phase !== "prep") return { state, error: "战斗阶段禁止卸下装备" };
  const next = cloneState(state);
  const target =
    next.board.find((u) => u.uid === unitUid) ?? next.bench.find((u) => u.uid === unitUid);
  if (!target) return { state, error: "未找到目标棋子" };
  if (equipIndex < 0 || equipIndex >= target.equipmentIds.length) {
    return { state, error: "装备槽位无效" };
  }

  const [removed] = target.equipmentIds.splice(equipIndex, 1);
  next.equipmentBag.push(removed);
  return { state: next };
}

/**
 * Combines two items in the equipment bag:
 * - Two identical Mihoyo signature weapons merge into +1..+6 constellation!
 * - Two base components with a recipe combine into a completed item / emblem / crown!
 */
export function combineBagComponents(
  state: RunState,
  indexA: number,
  indexB: number,
): { state: RunState; combinedName?: string; error?: string } {
  if (state.phase !== "prep") return { state, error: "战斗阶段禁止合成装备" };
  if (
    indexA === indexB ||
    indexA < 0 ||
    indexB < 0 ||
    indexA >= state.equipmentBag.length ||
    indexB >= state.equipmentBag.length
  ) {
    return { state, error: "无效的装备选择" };
  }

  const tokenA = state.equipmentBag[indexA];
  const tokenB = state.equipmentBag[indexB];

  // Check identical signature weapon constellation merge
  if (isSignatureEquipment(tokenA) && isSignatureEquipment(tokenB)) {
    const pA = parseEquipmentToken(tokenA);
    const pB = parseEquipmentToken(tokenB);
    if (pA.baseId === pB.baseId) {
      if (pA.constellation >= MAX_CONSTELLATION && pB.constellation >= MAX_CONSTELLATION) {
        return { state, error: "该专武已达满命（+6）" };
      }
      const next = cloneState(state);
      const [hi, lo] = indexA > indexB ? [indexA, indexB] : [indexB, indexA];
      next.equipmentBag.splice(hi, 1);
      next.equipmentBag.splice(lo, 1);
      const mergedToken = formatEquipmentToken(
        pA.baseId,
        Math.min(MAX_CONSTELLATION, pA.constellation + pB.constellation + 1),
      );
      next.equipmentBag.push(mergedToken);
      return { state: next, combinedName: getEquipmentDisplayName(mergedToken) };
    }
  }

  const recipe = findEquipmentRecipe(tokenA, tokenB);
  if (!recipe) return { state, error: "这两件装备无法合成" };

  const next = cloneState(state);
  const [hi, lo] = indexA > indexB ? [indexA, indexB] : [indexB, indexA];
  next.equipmentBag.splice(hi, 1);
  next.equipmentBag.splice(lo, 1);
  next.equipmentBag.push(recipe.id);
  return { state: next, combinedName: recipe.name };
}

function rollMilestoneRewardOptions(
  round: number,
  boardTraitCounts: Readonly<Record<TraitId, number>>,
  rng: DeterministicRng,
): { rarityLabel: string; optionItemIds: string[] } {
  const { label, allowed } = getMilestoneRarityPool(round);
  const allowMihoyoR10Transfer = round === 10 && (boardTraitCounts.mihoyo ?? 0) >= 2;
  const remaining = ROGUE_ITEM_DEFINITIONS.filter(
    (item) =>
      allowed.includes(item.rarity) ||
      (allowMihoyoR10Transfer && (item.id === "mihoyo_emblem_pack" || item.id === "soul_mihoyo")),
  );
  const optionItemIds: string[] = [];
  while (optionItemIds.length < 3 && remaining.length > 0) {
    const weights = remaining.map((it) => {
      const base = getItemBoardAffinityMultiplier(it, boardTraitCounts, 2.2);
      if (allowMihoyoR10Transfer && (it.id === "mihoyo_emblem_pack" || it.id === "soul_mihoyo")) {
        return base * 2.5;
      }
      return base;
    });
    const idx = rng.weightedIndex(weights);
    optionItemIds.push(remaining[idx].id);
    remaining.splice(idx, 1);
  }
  return {
    rarityLabel: label,
    optionItemIds,
  };
}

export interface RoundSettlementSummary {
  hpDelta: number;
  baseIncome: number;
  resultGold: number;
  streakGold: number;
  interestGold: number;
  bonusGold: number;
  milestoneGold: number;
  mihoyoWinGold: number;
  tarkovGold: number;
  tarkovComponentGranted: boolean;
  growthGold: number;
  gachaBonusGold: number;
  gachaFreeRefreshes: number;
  freeMarketSummary: string;
  freeMarketLiquidatedCount: number;
  totalGoldGained: number;
  openedRewardModal: boolean;
  retryingR20: boolean;
}

// =========================================================================
// 自由市场股票交易：2 羁绊开户做多 / 4 羁绊 2x~3x 杠杆 / 6 羁绊做空（可叠杠杆）
// 羁绊 <2 时停盘冻结（停止涨跌与属性生效，但随时可按冻结价平仓卖出）
// =========================================================================

export function getFreeMarketTier(state: Pick<RunState, "board" | "items">): number {
  const counts = computeBoardTraitCounts(
    state.board,
    state.items.filter((i) => !i.consumed).map((i) => i.itemId),
  );
  return getActiveTraitTier("free_market", counts.free_market);
}

export function getFreeMarketEffectsForRun(
  state: Pick<RunState, "board" | "items" | "freeMarket">,
) {
  const tier = getFreeMarketTier(state);
  return computeFreeMarketTeamEffects(state.freeMarket, tier >= 2);
}

export function combatContext(run: RunState): CombatContext {
  return {
    freeMarketMod: getFreeMarketEffectsForRun(run).modifier,
    extraBuffs: run.nextBattleBuffs,
    versionAnswerUid: run.mihoyoVersionAnswerUid,
  };
}

export function openFreeMarketPosition(
  state: RunState,
  stockId: StockId,
  side: StockPositionSide,
  leverage: StockLeverage,
  margin: number,
): { state: RunState; position?: StockPosition; error?: string } {
  if (state.phase !== "prep") {
    return { state, error: "只能在备战阶段交易股票" };
  }
  const tier = getFreeMarketTier(state);
  if (tier < 2) {
    return { state, error: "需激活【自由市场(2)】才可开仓交易（当前已停盘冻结）" };
  }
  if (!isLeverageUnlocked(tier, leverage)) {
    return { state, error: "需激活【自由市场(4)】才可使用 2x / 3x 杠杆" };
  }
  if (!isSideUnlocked(tier, side)) {
    return { state, error: "需激活【自由市场(6)】才可进行做空交易" };
  }
  const def = STOCK_MAP[stockId];
  if (!def) {
    return { state, error: "无效的股票标的" };
  }
  const cleanMargin = Math.floor(margin);
  if (cleanMargin <= 0) {
    return { state, error: "下单保证金必须大于 0" };
  }
  if (state.gold < cleanMargin) {
    return { state, error: `金币不足（需要 ${cleanMargin} 金保证金）` };
  }

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  const quote = next.freeMarket.quotes[stockId];
  const entryPrice = quote?.price ?? def.initialPrice;
  const shares = (cleanMargin * leverage) / entryPrice;

  const pos: StockPosition = {
    uid: nextUid(rng, "stk"),
    stockId,
    side,
    leverage,
    margin: cleanMargin,
    entryPrice,
    shares,
    openedRound: next.round,
  };

  next.gold -= cleanMargin;
  next.freeMarket.positions.push(pos);
  next.rngState = rng.getState();
  return { state: next, position: pos };
}

export function closeFreeMarketPosition(
  state: RunState,
  positionUid: string,
): { state: RunState; returnedGold?: number; pnl?: number; error?: string } {
  if (state.phase !== "prep") {
    return { state, error: "只能在备战阶段平仓" };
  }
  const idx = state.freeMarket.positions.findIndex((p) => p.uid === positionUid);
  if (idx < 0) {
    return { state, error: "未找到对应股票仓位" };
  }

  const next = cloneState(state);
  const [pos] = next.freeMarket.positions.splice(idx, 1);
  const currentPrice = next.freeMarket.quotes[pos.stockId]?.price ?? pos.entryPrice;
  const metrics = computePositionMetrics(pos, currentPrice);
  // Floor settlement prevents zero-move rounding arbitrage
  const returnedGold = Math.max(0, Math.floor(metrics.equity + 1e-6));
  const realized = returnedGold - pos.margin;

  next.gold += returnedGold;
  next.freeMarket.realizedPnl += realized;
  return { state: next, returnedGold, pnl: realized };
}

export function closeAllFreeMarketPositions(state: RunState): {
  state: RunState;
  returnedGold?: number;
  closedCount?: number;
  error?: string;
} {
  if (state.phase !== "prep") {
    return { state, error: "只能在备战阶段一键平仓" };
  }
  if (state.freeMarket.positions.length === 0) {
    return { state, error: "当前持仓账户为空" };
  }
  const next = cloneState(state);
  let totalReturned = 0;
  let totalRealized = 0;
  const count = next.freeMarket.positions.length;

  for (const pos of next.freeMarket.positions) {
    const currentPrice = next.freeMarket.quotes[pos.stockId]?.price ?? pos.entryPrice;
    const metrics = computePositionMetrics(pos, currentPrice);
    const returned = Math.max(0, Math.floor(metrics.equity + 1e-6));
    totalReturned += returned;
    totalRealized += returned - pos.margin;
  }

  next.freeMarket.positions = [];
  next.gold += totalReturned;
  next.freeMarket.realizedPnl += totalRealized;
  return { state: next, returnedGold: totalReturned, closedCount: count };
}

/**
 * Counts active +6 constellation sources on the deployed board (Mihoyo units +6 and equipped signature weapons +6).
 */
export function countMihoyoSixConstellationSources(board: readonly BoardUnitInstance[]): number {
  let count = 0;
  for (const u of board) {
    if (isMihoyoUnit(u.unitId) && (u.constellation ?? 0) >= MAX_CONSTELLATION) {
      count += 1;
    }
    for (const eqToken of u.equipmentIds) {
      if (
        isSignatureEquipment(eqToken) &&
        parseEquipmentToken(eqToken).constellation >= MAX_CONSTELLATION
      ) {
        count += 1;
      }
    }
  }
  return count;
}

/**
 * Settles battle outcome, HP loss, streaks, economy (+6 Mihoyo +60% win gold, Tarkov loot, 1c growth, Gacha proc),
 * XP, milestone rewards, R20 clear/retry, and shop roll.
 */
export function resolveRoundAfterBattle(
  state: RunState,
  result: BattleResult,
  opponent: OpponentSnapshotPayload,
): { state: RunState; summary: RoundSettlementSummary } {
  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);

  next.lastBattle = result;
  next.lastCombatContext = combatContext(state);
  if (result.allyVersionAnswerUid !== undefined)
    next.lastCombatContext.versionAnswerUid = result.allyVersionAnswerUid;
  next.lastOpponent = opponent;
  next.nextBattleBuffs = [];
  if (state.runId && opponent.source === "pvp") {
    next.pendingResults = [
      ...state.pendingResults,
      { round_num: state.round, winner: result.winner },
    ];
  }
  if (state.round !== MAIN_STORY_FINAL_ROUND || result.winner === "ally") next.roundLock = null;

  const stage = getStageForRound(next.round);
  const activeTraits = computeBoardTraitCounts(next.board, getActiveItemIds(next));
  let hpDelta = 0;
  let milestoneGold = 0;
  let resultGold = 0;
  let openedRewardModal = false;
  let retryingR20 = false;

  if (result.winner === "ally") {
    next.totalWins += 1;
    next.winStreak += 1;
    next.lossStreak = 0;
    resultGold = WIN_ROUND_GOLD;
    milestoneGold = getMilestoneBonusGold(next.round);
  } else if (result.winner === "enemy") {
    next.totalLosses += 1;
    next.lossStreak += 1;
    next.winStreak = 0;
    resultGold = LOSS_ROUND_GOLD;

    const rawDamage =
      getStageBaseLossDamage(stage) +
      result.enemySurvivors +
      Math.floor(result.enemySurvivorStars * 0.5) -
      next.rules.lossDamageFlatReduction;
    const damage = Math.max(1, rawDamage);
    hpDelta = -damage;
    next.hp = Math.max(0, next.hp - damage);
  } else {
    next.totalDraws += 1;
    resultGold = LOSS_ROUND_GOLD;
  }

  // Free Market stock quote settlement & forced liquidations
  const freeMarketTier = getActiveTraitTier("free_market", activeTraits.free_market);
  const settlementDamage =
    result.winner === "ally"
      ? Math.max(
          1,
          getStageBaseLossDamage(stage) +
            result.allySurvivors +
            Math.floor(result.allySurvivorStars * 0.5),
        )
      : result.winner === "enemy"
        ? Math.abs(hpDelta)
        : 0;
  const marketReport = settleFreeMarketAfterBattle(next.freeMarket, {
    isTradingActive: freeMarketTier >= 2,
    winner: result.winner,
    settlementDamage,
  });
  next.freeMarket = marketReport.nextMarket;

  // 1-cost growth units permanent progression
  const catalystMult = 1 + (next.rules.growthCatalystLevel ?? 0);
  let growthGold = 0;
  for (const u of next.board) {
    const def = getUnitDef(u.unitId);
    if (!def?.growthKind) continue;
    if (def.growthKind === "hp_per_round" || def.growthKind === "ad_per_round") {
      u.growthStacks = (u.growthStacks ?? 0) + catalystMult;
    } else if (def.growthKind === "ad_per_kill") {
      const tel = result.telemetry.find((t) => t.uid === `ally:${u.uid}`);
      if (tel && tel.kills > 0) {
        u.growthStacks = (u.growthStacks ?? 0) + tel.kills * catalystMult;
      }
    } else if (def.growthKind === "gold_every_2_rounds") {
      u.growthStacks = (u.growthStacks ?? 0) + 1;
      if (u.growthStacks % 2 === 0) {
        growthGold += catalystMult;
      }
    }
  }

  // Tarkov loot settlement
  const tarkovTier = getActiveTraitTier("tarkov", activeTraits.tarkov);
  const tarkovCrates = result.allyTarkovLoot ?? 0;
  const tarkovGold = Math.min(8, tarkovCrates);
  let tarkovComponentGranted = false;
  if (tarkovTier >= 2 && (tarkovCrates >= 4 || tarkovTier >= 8)) {
    grantRandomComponentsMut(next, 1, rng);
    tarkovComponentGranted = true;
  }

  // Gacha (欧皇赌狗) post-battle luck proc
  const gachaTier = getActiveTraitTier("gacha", activeTraits.gacha);
  let gachaBonusGold = 0;
  let gachaFreeRefreshes = 0;
  if (gachaTier >= 3) {
    gachaFreeRefreshes = 2;
    gachaBonusGold = 4;
    if (rng.next() < 0.3) grantRandomComponentsMut(next, 1, rng);
  } else if (gachaTier >= 2) {
    gachaFreeRefreshes = 1;
    gachaBonusGold = 2;
  } else if (gachaTier >= 1) {
    if (rng.next() < 0.5) gachaFreeRefreshes = 1;
  }

  // Economy calculation (interest calculated on gold before round income)
  const interestStep = Math.max(1, next.rules.interestStep);
  const interestGold = Math.min(next.rules.interestCap, Math.floor(next.gold / interestStep));
  const activeStreak = Math.max(next.winStreak, next.lossStreak);
  const streakGold = getStreakBonus(activeStreak);
  const baseIncome = BASE_ROUND_INCOME;
  const bonusGold = next.rules.roundBonusGold;

  const baseVictoryEconomy =
    baseIncome + resultGold + streakGold + interestGold + bonusGold + milestoneGold;

  // Mihoyo +6 Constellation: +60% victory economy income per active +6 unit / +6 signature weapon on board
  let mihoyoWinGold = 0;
  if (result.winner === "ally") {
    const sixSources = countMihoyoSixConstellationSources(next.board);
    if (sixSources > 0) {
      mihoyoWinGold = Math.round(baseVictoryEconomy * 0.6 * sixSources);
    }
  }

  const totalGoldGained =
    baseVictoryEconomy + mihoyoWinGold + tarkovGold + growthGold + gachaBonusGold;

  next.gold += totalGoldGained;
  addXpMut(next, PASSIVE_XP_PER_ROUND);
  next.freeRefreshesLeft = next.rules.freeRefreshPerRound + gachaFreeRefreshes;

  const summary: RoundSettlementSummary = {
    hpDelta,
    baseIncome,
    resultGold,
    streakGold,
    interestGold,
    bonusGold,
    milestoneGold,
    mihoyoWinGold,
    tarkovGold,
    tarkovComponentGranted,
    growthGold,
    gachaBonusGold,
    gachaFreeRefreshes,
    freeMarketSummary: marketReport.summaryText,
    freeMarketLiquidatedCount: marketReport.liquidatedPositions.length,
    totalGoldGained,
    openedRewardModal: false,
    retryingR20: false,
  };

  if (next.hp <= 0) {
    next.hp = 0;
    next.phase = "game_over";
    next.status = "finished";
    next.rngState = rng.getState();
    return { state: next, summary };
  }

  const isRewardRound =
    result.winner === "ally" &&
    (next.round === 10 ||
      next.round === 15 ||
      next.round === MAIN_STORY_FINAL_ROUND ||
      (next.round > 20 && next.round % 5 === 0));

  if (next.round === MAIN_STORY_FINAL_ROUND && result.winner !== "ally") {
    retryingR20 = true;
    next.phase = "prep";
  } else if (isRewardRound) {
    if (next.round === MAIN_STORY_FINAL_ROUND) {
      next.cleared = true;
    }
    const { rarityLabel, optionItemIds } = rollMilestoneRewardOptions(
      next.round,
      activeTraits,
      rng,
    );
    next.pendingReward = {
      round: next.round,
      rarityLabel,
      optionItemIds,
    };
    next.phase = "reward";
    openedRewardModal = true;
  } else {
    next.round += 1;
    next.stage = getStageForRound(next.round);
    next.phase = "prep";
  }

  if (!next.shop.locked) {
    returnUnboughtShopUnitsToPool(next.pool, next.shop);
    next.shop = rollThreeColumnShop(next, rng);
  } else {
    next.shop.locked = false;
  }

  next.entryPower = estimateMatchmakingEntryPower(next, combatContext(next));
  next.rngState = rng.getState();
  summary.openedRewardModal = openedRewardModal;
  summary.retryingR20 = retryingR20;

  return { state: next, summary };
}

export function chooseMilestoneReward(
  state: RunState,
  itemId: string,
): { state: RunState; error?: string } {
  if (state.phase !== "reward" || !state.pendingReward) {
    return { state, error: "当前没有待领取的里程碑奖励" };
  }
  if (!state.pendingReward.optionItemIds.includes(itemId)) {
    return { state, error: "无效的奖励选项" };
  }

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  const rewardRound = next.pendingReward!.round;

  applyItemOnAcquireMut(next, itemId, rng);
  next.pendingReward = null;

  if (rewardRound === MAIN_STORY_FINAL_ROUND && !next.isEndless) {
    next.cleared = true;
    next.status = "cleared_choice";
    next.phase = "endless_choice";
  } else {
    next.round += 1;
    next.stage = getStageForRound(next.round);
    next.phase = "prep";
  }

  next.entryPower = estimateMatchmakingEntryPower(next, combatContext(next));
  next.rngState = rng.getState();
  return { state: next };
}

export function enterEndlessMode(state: RunState): RunState {
  if (state.phase !== "endless_choice") return state;
  const next = cloneState(state);
  next.cleared = true;
  next.isEndless = true;
  next.status = "active";
  next.round = MAIN_STORY_FINAL_ROUND + 1;
  next.stage = getStageForRound(next.round);
  next.phase = "prep";
  next.entryPower = estimateMatchmakingEntryPower(next, combatContext(next));
  return next;
}

export function markRunFinished(state: RunState): RunState {
  const next = cloneState(state);
  next.status = "finished";
  next.phase = "game_over";
  return next;
}
