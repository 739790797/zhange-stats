import {
  BASE_ROUND_INCOME,
  DEFAULT_EQUIPMENT_SLOTS,
  DEFAULT_RUN_RULES,
  INITIAL_GOLD,
  INITIAL_LEVEL,
  INITIAL_PLAYER_HP,
  LOSS_ROUND_GOLD,
  MAIN_STORY_FINAL_ROUND,
  MAIN_STORY_TOTAL_ACTS,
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
  BASE_COMPONENT_IDS,
  EQUIPMENT_DEFINITIONS,
  MAX_CONSTELLATION,
  STANDARD_COMPLETED_EQUIPMENT_IDS,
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
  getRogueItemDef,
  rollExploreRogueItemOptions,
  rollPostBattleRogueItemOptions,
  rollShopNodeOffers,
} from "@/features/autochess/data/items";
import { getNodeBonusGold } from "@/features/autochess/data/pveWaves";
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
  computeNextPursuerDepth,
  generateActMap,
  getCurrentMapNode,
  getMapNodeById,
  getSelectableNextNodeIds,
  isCombatMapNode,
  nudgePursuerOnDefeat,
} from "@/features/autochess/engine/mapGenerator";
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
import { DeterministicRng, mixSeed } from "@/features/autochess/engine/rng";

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
  ActMapState,
  BattleResult,
  BenchUnitInstance,
  BoardUnitInstance,
  CombatContext,
  FreeMarketState,
  MainFactionId,
  MapNode,
  MapNodeKind,
  MihoyoGachaState,
  OpponentSnapshotPayload,
  RewardEntry,
  RewardHubState,
  RunState,
  ShopEquipmentOffer,
  ShopUnitOffer,
  StockId,
  StockLeverage,
  StockPosition,
  StockPositionSide,
  ThreeColumnShop,
  TraitId,
  UnitCost,
  UnitPermanentBuffs,
  UnitStar,
} from "@/features/autochess/engine/types";

export const RUN_STATE_VERSION = 5;

export function isPrepManagementPhase(phase: RunState["phase"]): boolean {
  return phase === "prep" || phase === "shop_node" || phase === "campfire";
}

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
  locket_plate: "crownguard",
  rapid_firecannon: "red_buff",
  runaans_bolt: "krakens_fury",
  nashors_belt: "nashors_tooth",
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

function findDagPathToNode(
  nodes: readonly MapNode[],
  startId: string | undefined,
  targetId: string,
): string[] {
  if (!startId) return [targetId];
  if (startId === targetId) return [startId];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const parent = new Map<string, string | null>([[startId, null]]);
  const queue: string[] = [startId];
  for (let head = 0; head < queue.length; head += 1) {
    const curId = queue[head];
    if (curId === targetId) {
      const path: string[] = [];
      let cursor: string | null | undefined = targetId;
      while (cursor) {
        path.push(cursor);
        cursor = parent.get(cursor);
      }
      path.reverse();
      return path;
    }
    const cur = byId.get(curId);
    if (!cur) continue;
    for (const nxtId of cur.nextIds) {
      if (!parent.has(nxtId)) {
        parent.set(nxtId, curId);
        queue.push(nxtId);
      }
    }
  }
  return [targetId];
}

function normalizeActMap(raw: RunState, mapItemId: (id: string) => string): ActMapState {
  const act =
    typeof raw.act === "number" && raw.act >= 1
      ? Math.floor(raw.act)
      : raw.isEndless
        ? Math.max(4, raw.stage ?? 4)
        : Math.max(1, Math.min(3, raw.stage ?? 1));
  if (
    raw.currentMap &&
    Array.isArray(raw.currentMap.nodes) &&
    raw.currentMap.nodes.length > 0 &&
    raw.currentMap.currentNodeId
  ) {
    const clonedNodes = raw.currentMap.nodes.map((n) => ({ ...n, nextIds: [...n.nextIds] }));
    const needsCombatNode =
      raw.phase === "prep" || raw.phase === "battle" || raw.phase === "reward";
    let currentNodeId = raw.currentMap.currentNodeId;
    let current = clonedNodes.find((n) => n.id === currentNodeId);
    if (!current) {
      current =
        (needsCombatNode ? clonedNodes.find((n) => isCombatMapNode(n.kind)) : undefined) ??
        clonedNodes[0];
      currentNodeId = current.id;
    }
    const maxDepth = raw.currentMap.maxDepth ?? 10;
    const mapAct = raw.currentMap.act ?? act;
    if (needsCombatNode && !isCombatMapNode(current.kind)) {
      current.kind =
        current.depth >= maxDepth
          ? "boss"
          : current.depth === 1 && mapAct === 1
            ? "battle_warmup"
            : "battle_pvp";
    }
    const visitedNodeIds =
      Array.isArray(raw.currentMap.visitedNodeIds) && raw.currentMap.visitedNodeIds.length > 0
        ? [...raw.currentMap.visitedNodeIds]
        : [currentNodeId];
    if (!visitedNodeIds.includes(currentNodeId)) {
      visitedNodeIds.push(currentNodeId);
    }
    return {
      act: mapAct,
      maxDepth,
      nodes: clonedNodes,
      currentNodeId,
      visitedNodeIds,
      pursuerDepth:
        typeof raw.currentMap.pursuerDepth === "number" ? raw.currentMap.pursuerDepth : 0,
      pursuerIntercept: Boolean(raw.currentMap.pursuerIntercept),
    };
  }
  const generated = generateActMap(raw.seed || 1, act);
  const targetDepth = Math.max(
    1,
    Math.min(generated.maxDepth, raw.stepInMap ?? ((raw.round - 1) % 10) + 1),
  );
  const depthNodes = generated.nodes.filter((n) => n.depth === targetDepth);
  const wantShop = raw.phase === "shop_node";
  const wantCampfire = raw.phase === "campfire";
  const targetNode =
    (wantShop
      ? depthNodes.find((n) => n.kind === "shop")
      : wantCampfire
        ? depthNodes.find((n) => n.kind === "campfire")
        : depthNodes.find((n) => isCombatMapNode(n.kind))) ??
    depthNodes.find((n) => n.lane === 1) ??
    depthNodes[0] ??
    generated.nodes[0];

  if (targetNode) {
    if (!wantShop && !wantCampfire && !isCombatMapNode(targetNode.kind)) {
      targetNode.kind =
        targetNode.depth >= generated.maxDepth
          ? "boss"
          : targetNode.depth === 1 && act === 1
            ? "battle_warmup"
            : "battle_pvp";
    } else if (wantShop && targetNode.kind !== "shop") {
      targetNode.kind = "shop";
    } else if (wantCampfire && targetNode.kind !== "campfire") {
      targetNode.kind = "campfire";
    }
  }
  const visited = findDagPathToNode(generated.nodes, generated.nodes[0]?.id, targetNode.id);
  void mapItemId;
  return {
    ...generated,
    currentNodeId: targetNode.id,
    visitedNodeIds: visited,
    pursuerDepth: Math.max(0, targetNode.depth - 2),
  };
}

function normalizeShopEquipment(
  raw: RunState,
  mapEqId: (id: string) => string,
  mapUnitId: (id: string) => string,
  act: number,
  stepInMap: number,
  totalSteps: number,
  board: readonly BoardUnitInstance[],
  items: readonly RunState["items"][number][],
  pool: Record<string, number>,
): ShopEquipmentOffer[] {
  const mapped: ShopEquipmentOffer[] = (raw.shop?.equipment ?? []).slice(0, 6).map((o, idx) => {
    const mappedUnitId = o.unitId ? mapUnitId(o.unitId) : null;
    const mappedEqId = o.equipmentId ? mapEqId(o.equipmentId) : null;
    const isUnitOffer = o.offerKind === "unit" || (!mappedEqId && Boolean(mappedUnitId));
    return {
      slot: idx,
      offerKind: isUnitOffer ? "unit" : "equipment",
      equipmentId: isUnitOffer ? null : mappedEqId,
      unitId: isUnitOffer ? mappedUnitId : null,
      cost: typeof o.cost === "number" ? o.cost : 3,
      purchased: Boolean(o.purchased),
    };
  });
  if (mapped.length >= 6) return mapped;

  const activeItemIds = items.filter((i) => !i.consumed && !i.shattered).map((i) => i.itemId);
  const activeTraits = getActiveShopTraits(board, activeItemIds);
  const rng = new DeterministicRng(
    mixSeed(raw.rngState || raw.seed || 1, act, stepInMap, totalSteps, "norm_eq"),
  );
  const rolled = rollShopEquipment(
    { level: raw.level ?? 1, pool, totalSteps, round: raw.round ?? totalSteps },
    activeTraits,
    rng,
  );
  const basicComponents = BASE_COMPONENT_IDS;
  let spatulaCount = mapped.filter((o) => o.equipmentId === "spatula").length;

  for (let slot = mapped.length; slot < 6; slot += 1) {
    const candidate = rolled[slot];
    if (slot === 0 && candidate && (candidate.offerKind === "unit" || candidate.equipmentId)) {
      mapped.push(candidate);
      if (candidate.equipmentId === "spatula") spatulaCount += 1;
      continue;
    }
    let eqId = candidate?.equipmentId ?? rng.pick(basicComponents);
    if (getEquipmentDef(eqId)?.shopRequiresTrait) {
      eqId = rng.pick(basicComponents);
    } else if (eqId === "spatula" && spatulaCount >= 1) {
      eqId = rng.pick(basicComponents);
    }
    if (eqId === "spatula") {
      spatulaCount += 1;
    }
    const def = getEquipmentDef(eqId);
    mapped.push({
      slot,
      offerKind: "equipment",
      equipmentId: eqId,
      unitId: null,
      cost: def?.cost ?? 3,
      purchased: false,
    });
  }
  return mapped;
}

/** Backfills V5 fields & migrates legacy Endfield / V4 saves safely when resuming an older saved RunState. */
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

  const currentMap = normalizeActMap(raw, mapItemId);
  const currentNode = getCurrentMapNode(currentMap);
  const act = typeof raw.act === "number" && raw.act >= 1 ? raw.act : currentMap.act;
  const stepInMap =
    typeof raw.stepInMap === "number" && raw.stepInMap >= 1
      ? raw.stepInMap
      : (currentNode?.depth ?? 1);
  const totalSteps =
    typeof raw.totalSteps === "number" && raw.totalSteps >= 1
      ? raw.totalSteps
      : Math.max(1, raw.round ?? 1);
  const battlesFought =
    typeof raw.battlesFought === "number" && raw.battlesFought >= 1
      ? raw.battlesFought
      : totalSteps;

  let rewardHub: RewardHubState | null = raw.rewardHub
    ? {
        ...raw.rewardHub,
        entries: raw.rewardHub.entries.map((entry) => ({
          ...entry,
          optionItemIds: entry.optionItemIds?.map(mapItemId),
          optionUnitIds: entry.optionUnitIds?.map(mapUnitId),
        })),
      }
    : null;

  if (!rewardHub && raw.phase === "reward" && raw.pendingReward) {
    rewardHub = {
      act,
      stepInMap,
      totalSteps,
      nodeKind: currentNode?.kind ?? "boss",
      battleWinner: raw.lastBattle?.winner ?? "ally",
      entries: [
        {
          id: "rew_item",
          kind: "rogue_item_choice",
          title: "选择一个道具",
          subtitle: `战利品道具三选一（${raw.pendingReward.rarityLabel}）`,
          claimed: false,
          rarityLabel: raw.pendingReward.rarityLabel,
          optionItemIds: raw.pendingReward.optionItemIds.map(mapItemId),
        },
      ],
      activeEntryId: "rew_item",
    };
  }

  const rawLockRound = raw.roundLock?.opponent.roundNum;
  const keepRoundLock =
    raw.roundLock &&
    (rawLockRound === battlesFought || rawLockRound === totalSteps || rawLockRound === raw.round);

  const normalizedBoard = raw.board.map((u) => ({
    ...u,
    unitId: mapUnitId(u.unitId),
    equipmentIds: u.equipmentIds.map(mapEqId),
    ...(u.buffs ? { buffs: { ...u.buffs } } : {}),
  }));
  const normalizedBench = raw.bench.map((u) => ({
    ...u,
    unitId: mapUnitId(u.unitId),
    equipmentIds: u.equipmentIds.map(mapEqId),
    ...(u.buffs ? { buffs: { ...u.buffs } } : {}),
  }));
  const normalizedItems = raw.items.map((it) => ({
    ...it,
    itemId: mapItemId(it.itemId),
    shattered: Boolean(it.shattered),
    turnsHeld: typeof it.turnsHeld === "number" ? Math.max(0, Math.floor(it.turnsHeld)) : 0,
  }));
  const normalizedEquipmentShop = normalizeShopEquipment(
    raw,
    mapEqId,
    mapUnitId,
    act,
    stepInMap,
    totalSteps,
    normalizedBoard,
    normalizedItems,
    pool,
  );

  const normalized: RunState = {
    ...raw,
    version: RUN_STATE_VERSION,
    round: totalSteps,
    stage: act,
    act,
    stepInMap,
    totalSteps,
    battlesFought,
    pool,
    board: normalizedBoard,
    bench: normalizedBench,
    equipmentBag: raw.equipmentBag.map(mapEqId),
    items: normalizedItems,
    shop: {
      locked: Boolean(raw.shop.locked),
      equipmentLocked:
        typeof raw.shop.equipmentLocked === "boolean"
          ? raw.shop.equipmentLocked
          : Boolean(raw.shop.locked),
      units: raw.shop.units.map((o) => ({
        ...o,
        unitId: o.unitId ? mapUnitId(o.unitId) : null,
      })),
      equipment: normalizedEquipmentShop,
      ...(Array.isArray(raw.shop.items)
        ? {
            items: raw.shop.items.map((o) => ({
              ...o,
              itemId: o.itemId ? mapItemId(o.itemId) : null,
            })),
          }
        : {}),
    },
    currentMap,
    shopNodeOffers: Array.isArray(raw.shopNodeOffers)
      ? raw.shopNodeOffers.map((o) => ({
          ...o,
          itemId: o.itemId ? mapItemId(o.itemId) : null,
        }))
      : [],
    rewardHub,
    campfireState: raw.campfireState
      ? {
          ...raw.campfireState,
          optionItemIds: raw.campfireState.optionItemIds?.map(mapItemId),
          optionUnitIds: raw.campfireState.optionUnitIds?.map(mapUnitId),
        }
      : null,
    rules: {
      ...DEFAULT_RUN_RULES,
      ...raw.rules,
      shopRefreshCost: Math.max(1, raw.rules?.shopRefreshCost ?? DEFAULT_RUN_RULES.shopRefreshCost),
    },
    pendingReward: raw.pendingReward ?? null,
    pendingRecruit: raw.pendingRecruit ?? null,
    pendingForge: raw.pendingForge
      ? {
          sourceUid: raw.pendingForge.sourceUid,
          optionEquipmentIds: raw.pendingForge.optionEquipmentIds.map(mapEqId),
        }
      : null,
    mihoyoGacha: raw.mihoyoGacha
      ? { ...createDefaultMihoyoGacha(), ...raw.mihoyoGacha }
      : createDefaultMihoyoGacha(),
    freeMarket: normalizeFreeMarketState(raw.freeMarket),
    mihoyoShardBag: Array.isArray(raw.mihoyoShardBag) ? [...raw.mihoyoShardBag] : [],
    mihoyoVersionAnswerUid: raw.mihoyoVersionAnswerUid ?? null,
    // Pre-V4 client-only scouting did not persist a matching seed.
    phase: raw.phase === "battle" && !keepRoundLock ? "prep" : raw.phase,
    roundLock: keepRoundLock ? raw.roundLock : null,
    entryPower: raw.entryPower ?? 0,
    pendingResults: raw.pendingResults ?? [],
    nextBattleBuffs: raw.nextBattleBuffs ?? [],
  };
  syncAgentSlotZeroOfferMut(normalized);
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
    board: state.board.map((u) => ({
      ...u,
      equipmentIds: [...u.equipmentIds],
      ...(u.buffs ? { buffs: { ...u.buffs } } : {}),
    })),
    bench: state.bench.map((u) => ({
      ...u,
      equipmentIds: [...u.equipmentIds],
      ...(u.buffs ? { buffs: { ...u.buffs } } : {}),
    })),
    equipmentBag: [...state.equipmentBag],
    items: state.items.map((i) => ({ ...i })),
    nextBattleBuffs: state.nextBattleBuffs.map((m) => ({ ...m })),
    shop: {
      locked: state.shop.locked,
      equipmentLocked: state.shop.equipmentLocked,
      units: state.shop.units.map((u) => ({ ...u })),
      equipment: state.shop.equipment.map((e) => ({ ...e })),
      ...(state.shop.items ? { items: state.shop.items.map((i) => ({ ...i })) } : {}),
    },
    currentMap: {
      ...state.currentMap,
      nodes: state.currentMap.nodes.map((n) => ({ ...n, nextIds: [...n.nextIds] })),
      visitedNodeIds: [...state.currentMap.visitedNodeIds],
    },
    shopNodeOffers: (state.shopNodeOffers ?? []).map((o) => ({ ...o })),
    rewardHub: state.rewardHub
      ? {
          ...state.rewardHub,
          entries: state.rewardHub.entries.map((entry) => ({
            ...entry,
            ...(entry.optionItemIds ? { optionItemIds: [...entry.optionItemIds] } : {}),
            ...(entry.optionUnitIds ? { optionUnitIds: [...entry.optionUnitIds] } : {}),
          })),
        }
      : null,
    campfireState: state.campfireState
      ? {
          ...state.campfireState,
          ...(state.campfireState.optionItemIds
            ? { optionItemIds: [...state.campfireState.optionItemIds] }
            : {}),
          ...(state.campfireState.optionUnitIds
            ? { optionUnitIds: [...state.campfireState.optionUnitIds] }
            : {}),
        }
      : null,
    pendingReward: state.pendingReward
      ? { ...state.pendingReward, optionItemIds: [...state.pendingReward.optionItemIds] }
      : null,
    pendingRecruit: state.pendingRecruit
      ? { ...state.pendingRecruit, optionUnitIds: [...state.pendingRecruit.optionUnitIds] }
      : null,
    pendingForge: state.pendingForge
      ? {
          sourceUid: state.pendingForge.sourceUid,
          optionEquipmentIds: [...state.pendingForge.optionEquipmentIds],
        }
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
  return state.items.filter((i) => !i.consumed && !i.shattered).map((i) => i.itemId);
}

export function isMihoyoIntelActive(state: Pick<RunState, "board" | "items">): boolean {
  const counts = computeBoardTraitCounts(
    state.board,
    state.items.filter((i) => !i.consumed && !i.shattered).map((i) => i.itemId),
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

function returnUnboughtShopEquipmentDronesToPool(
  pool: Record<string, number>,
  shop: ThreeColumnShop,
): void {
  for (const offer of shop.equipment) {
    if (!offer.purchased && offer.unitId && (offer.offerKind === "unit" || !offer.equipmentId)) {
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
  rng: DeterministicRng,
): string | null {
  const odds = getLevelConfig(level).shopOdds;
  const costIndex = rng.weightedIndex(odds);
  const preferredCost = (costIndex + 1) as UnitCost;

  const isEligible = (u: (typeof UNIT_DEFINITIONS)[number]): boolean =>
    !u.shopRequiresTrait && (pool[u.id] ?? 0) > 0;

  const tryPickByCost = (cost: UnitCost): string | null => {
    const candidates = UNIT_DEFINITIONS.filter((u) => u.cost === cost && isEligible(u));
    if (candidates.length === 0) return null;
    const weights = candidates.map((u) => pool[u.id] ?? 0);
    const picked = candidates[rng.weightedIndex(weights)];
    pool[picked.id] -= 1;
    return picked.id;
  };

  const direct = tryPickByCost(preferredCost);
  if (direct) return direct;

  for (const fallbackCost of [1, 2, 3, 4, 5] as const) {
    const picked = tryPickByCost(fallbackCost);
    if (picked) return picked;
  }
  return null;
}

function rollShopUnits(state: RunState, rng: DeterministicRng): ShopUnitOffer[] {
  const units: ShopUnitOffer[] = [];
  for (let slot = 0; slot < 5; slot += 1) {
    const unitId = drawUnitFromPool(state.pool, state.level, rng);
    const def = unitId ? getUnitDef(unitId) : undefined;
    units.push({
      slot,
      unitId,
      cost: def?.cost ?? 0,
      purchased: unitId === null,
    });
  }
  return units;
}

type AgentSlotZeroCandidate =
  | { offerKind: "equipment"; equipmentId: string; cost: number }
  | { offerKind: "unit"; unitId: string; cost: number };

function getAgentSlotZeroCandidates(
  pool: Readonly<Record<string, number>>,
  level: number,
): AgentSlotZeroCandidate[] {
  const equipCandidates: AgentSlotZeroCandidate[] = EQUIPMENT_DEFINITIONS.filter(
    (eq) => eq.shopRequiresTrait === "agent",
  ).map((eq) => ({
    offerKind: "equipment",
    equipmentId: eq.id,
    cost: eq.cost,
  }));

  const unitCandidates: AgentSlotZeroCandidate[] = UNIT_DEFINITIONS.filter(
    (u) => u.shopRequiresTrait === "agent" && (pool[u.id] ?? 0) > 0 && (u.cost <= 3 || level >= 6),
  ).map((u) => ({
    offerKind: "unit",
    unitId: u.id,
    cost: u.cost,
  }));

  return [...equipCandidates, ...unitCandidates];
}

function buildAgentSlotZeroOffer(
  pool: Record<string, number>,
  candidate: AgentSlotZeroCandidate,
): ShopEquipmentOffer {
  if (candidate.offerKind === "unit") {
    pool[candidate.unitId] = Math.max(0, (pool[candidate.unitId] ?? 0) - 1);
    return {
      slot: 0,
      offerKind: "unit",
      equipmentId: null,
      unitId: candidate.unitId,
      cost: candidate.cost,
      purchased: false,
    };
  }
  return {
    slot: 0,
    offerKind: "equipment",
    equipmentId: candidate.equipmentId,
    unitId: null,
    cost: candidate.cost,
    purchased: false,
  };
}

function isAgentSlotZeroExclusiveOffer(offer: ShopEquipmentOffer | undefined): boolean {
  if (!offer) return false;
  if (offer.offerKind === "unit" || (!offer.equipmentId && offer.unitId)) {
    return Boolean(offer.unitId && getUnitDef(offer.unitId)?.shopRequiresTrait === "agent");
  }
  return Boolean(
    offer.equipmentId && getEquipmentDef(offer.equipmentId)?.shopRequiresTrait === "agent",
  );
}

function rollShopEquipment(
  state: Pick<RunState, "level" | "pool" | "totalSteps" | "round">,
  activeTraits: ReadonlySet<TraitId>,
  rng: DeterministicRng,
): ShopEquipmentOffer[] {
  const offers: ShopEquipmentOffer[] = [];
  const basicComponents = BASE_COMPONENT_IDS;
  const progressionStep = state.totalSteps ?? state.round;
  const spatulaChance = progressionStep >= 6 ? 0.14 : 0.05;
  const agentCandidates = activeTraits.has("agent")
    ? getAgentSlotZeroCandidates(state.pool, state.level)
    : [];
  let spatulaCount = 0;

  for (let slot = 0; slot < 6; slot += 1) {
    if (slot === 0 && agentCandidates.length > 0) {
      const picked = rng.pick(agentCandidates);
      offers.push(buildAgentSlotZeroOffer(state.pool, picked));
      continue;
    }

    let eqId: string;
    if (spatulaCount < 1 && rng.next() < spatulaChance) {
      spatulaCount += 1;
      eqId = "spatula";
    } else {
      eqId = rng.pick(basicComponents);
    }
    const def = getEquipmentDef(eqId);
    offers.push({
      slot,
      offerKind: "equipment",
      equipmentId: eqId,
      unitId: null,
      cost: def?.cost ?? 3,
      purchased: false,
    });
  }
  return offers;
}

/**
 * Ensures equipment shop Slot 0 carries an Agent-exclusive item or Agent hidden drone whenever
 * the Agent trait is active, the equipment shop is unlocked, and Slot 0 has not already been purchased.
 * Uses a local deterministic RNG so mid-turn activations never disturb main run RNG streams.
 */
function syncAgentSlotZeroOfferMut(state: RunState): void {
  if (state.shop.equipmentLocked) return;
  const slot0 = state.shop.equipment[0];
  if (!slot0 || slot0.purchased) return;
  const activeTraits = getActiveShopTraits(state.board, getActiveItemIds(state));
  if (!activeTraits.has("agent")) return;
  if (isAgentSlotZeroExclusiveOffer(slot0)) return;

  const candidates = getAgentSlotZeroCandidates(state.pool, state.level);
  if (candidates.length === 0) return;

  const localRng = new DeterministicRng(
    mixSeed(
      state.rngState || state.seed || 1,
      state.totalSteps ?? state.round,
      state.board.length,
      "agent_slot0",
    ),
  );
  const picked = localRng.pick(candidates);
  state.shop.equipment[0] = buildAgentSlotZeroOffer(state.pool, picked);
}

function advanceShopForNewRoundMut(next: RunState, rng: DeterministicRng): void {
  const activeTraits = getActiveShopTraits(next.board, getActiveItemIds(next));
  if (!next.shop.locked) {
    returnUnboughtShopUnitsToPool(next.pool, next.shop);
    next.shop.units = rollShopUnits(next, rng);
  } else {
    next.shop.locked = false;
  }

  if (!next.shop.equipmentLocked) {
    returnUnboughtShopEquipmentDronesToPool(next.pool, next.shop);
    next.shop.equipment = rollShopEquipment(next, activeTraits, rng);
  } else {
    next.shop.equipmentLocked = false;
  }
}

function rollThreeColumnShop(state: RunState, rng: DeterministicRng): ThreeColumnShop {
  const activeItemIds = getActiveItemIds(state);
  const activeTraits = getActiveShopTraits(state.board, activeItemIds);
  return {
    units: rollShopUnits(state, rng),
    equipment: rollShopEquipment(state, activeTraits, rng),
    locked: false,
    equipmentLocked: false,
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
  const basicComponents = BASE_COMPONENT_IDS;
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
    state.items.push({
      uid: nextUid(rng, "item"),
      itemId: def.id,
      consumed: false,
      shattered: false,
      turnsHeld: 0,
    });
  } else {
    state.items.push({
      uid: nextUid(rng, "item"),
      itemId: def.id,
      consumed: true,
      shattered: false,
      turnsHeld: 0,
    });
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
  if (eff.shopRefreshDiscount) {
    state.rules.shopRefreshCost = Math.max(
      1,
      state.rules.shopRefreshCost - eff.shopRefreshDiscount,
    );
  }
  if (eff.xpBuyBonus) {
    state.rules.xpBuyAmount += eff.xpBuyBonus;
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
  syncAgentSlotZeroOfferMut(state);
}

function mergeUnitBuffs(
  list: readonly (UnitPermanentBuffs | undefined)[],
): UnitPermanentBuffs | undefined {
  const acc: UnitPermanentBuffs = {};
  let hasAny = false;
  const round6 = (v: number) => Math.round(v * 1_000_000) / 1_000_000;
  for (const b of list) {
    if (!b) continue;
    if (b.adPct) {
      acc.adPct = round6((acc.adPct ?? 0) + b.adPct);
      hasAny = true;
    }
    if (b.apPct) {
      acc.apPct = round6((acc.apPct ?? 0) + b.apPct);
      hasAny = true;
    }
    if (b.maxHpPct) {
      acc.maxHpPct = round6((acc.maxHpPct ?? 0) + b.maxHpPct);
      hasAny = true;
    }
    if (b.critChance) {
      acc.critChance = round6((acc.critChance ?? 0) + b.critChance);
      hasAny = true;
    }
    if (b.critDamage) {
      acc.critDamage = round6((acc.critDamage ?? 0) + b.critDamage);
      hasAny = true;
    }
    if (b.armorPenPct) {
      acc.armorPenPct = round6((acc.armorPenPct ?? 0) + b.armorPenPct);
      hasAny = true;
    }
    if (b.magicPenPct) {
      acc.magicPenPct = round6((acc.magicPenPct ?? 0) + b.magicPenPct);
      hasAny = true;
    }
    if (b.ironDiscipline) {
      acc.ironDiscipline = (acc.ironDiscipline ?? 0) + b.ironDiscipline;
      hasAny = true;
    }
  }
  return hasAny ? acc : undefined;
}

function assignMergedEquipmentRespectingSlotRules(
  keepUnit: { equipmentIds: string[] },
  consolidatedEquip: string[],
  equipmentBag: string[],
): void {
  const exclusive = consolidatedEquip.filter((id) => getEquipmentDef(id)?.occupiesAllSlots);
  const regular = consolidatedEquip.filter((id) => !getEquipmentDef(id)?.occupiesAllSlots);
  if (exclusive.length > 0 && regular.length === 0) {
    keepUnit.equipmentIds = [exclusive[0]];
    equipmentBag.push(...exclusive.slice(1));
  } else {
    keepUnit.equipmentIds = regular.slice(0, DEFAULT_EQUIPMENT_SLOTS);
    equipmentBag.push(...regular.slice(DEFAULT_EQUIPMENT_SLOTS), ...exclusive);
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
        const mergedBuffSources: (UnitPermanentBuffs | undefined)[] = [];
        let mergedConstellation = 0;
        let mergedGrowth = 0;
        let mergedNonPoolCopies = 0;
        let hadAnswerUid = false;
        const targetIsBoard = chosenBoard.length > 0;
        const nextStar = (star + 1) as UnitStar;

        if (targetIsBoard) {
          const keepIdx = chosenBoard[0];
          const keepUnit = state.board[keepIdx];
          mergedEquipRaw.push(...keepUnit.equipmentIds);
          mergedBuffSources.push(keepUnit.buffs);
          mergedConstellation += keepUnit.constellation ?? 0;
          mergedGrowth += keepUnit.growthStacks ?? 0;
          mergedNonPoolCopies += keepUnit.nonPoolCopies ?? 0;
          if (state.mihoyoVersionAnswerUid === keepUnit.uid) hadAnswerUid = true;

          for (const bi of chosenBoard.slice(1)) {
            const u = state.board[bi];
            mergedEquipRaw.push(...u.equipmentIds);
            mergedBuffSources.push(u.buffs);
            mergedConstellation += u.constellation ?? 0;
            mergedGrowth += u.growthStacks ?? 0;
            mergedNonPoolCopies += u.nonPoolCopies ?? 0;
            if (state.mihoyoVersionAnswerUid === u.uid) hadAnswerUid = true;
          }
          for (const bni of chosenBench) {
            const u = state.bench[bni];
            mergedEquipRaw.push(...u.equipmentIds);
            mergedBuffSources.push(u.buffs);
            mergedConstellation += u.constellation ?? 0;
            mergedGrowth += u.growthStacks ?? 0;
            mergedNonPoolCopies += u.nonPoolCopies ?? 0;
          }

          const consolidatedEquip = consolidateSignatureEquipment(mergedEquipRaw);
          keepUnit.star = nextStar;
          if (mergedConstellation > 0) {
            keepUnit.constellation = Math.min(MAX_CONSTELLATION, mergedConstellation);
          }
          if (mergedGrowth > 0) {
            keepUnit.growthStacks = mergedGrowth;
          }
          if (mergedNonPoolCopies > 0) {
            keepUnit.nonPoolCopies = Math.min(unitCopiesForStar(nextStar), mergedNonPoolCopies);
          }
          const mergedBuffs = mergeUnitBuffs(mergedBuffSources);
          if (mergedBuffs) {
            keepUnit.buffs = mergedBuffs;
          }
          assignMergedEquipmentRespectingSlotRules(keepUnit, consolidatedEquip, state.equipmentBag);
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
          mergedBuffSources.push(keepUnit.buffs);
          mergedConstellation += keepUnit.constellation ?? 0;
          mergedGrowth += keepUnit.growthStacks ?? 0;
          mergedNonPoolCopies += keepUnit.nonPoolCopies ?? 0;
          for (const bni of chosenBench.slice(1)) {
            const u = state.bench[bni];
            mergedEquipRaw.push(...u.equipmentIds);
            mergedBuffSources.push(u.buffs);
            mergedConstellation += u.constellation ?? 0;
            mergedGrowth += u.growthStacks ?? 0;
            mergedNonPoolCopies += u.nonPoolCopies ?? 0;
          }
          const consolidatedEquip = consolidateSignatureEquipment(mergedEquipRaw);
          keepUnit.star = nextStar;
          if (mergedConstellation > 0) {
            keepUnit.constellation = Math.min(MAX_CONSTELLATION, mergedConstellation);
          }
          if (mergedGrowth > 0) {
            keepUnit.growthStacks = mergedGrowth;
          }
          if (mergedNonPoolCopies > 0) {
            keepUnit.nonPoolCopies = Math.min(unitCopiesForStar(nextStar), mergedNonPoolCopies);
          }
          const mergedBuffs = mergeUnitBuffs(mergedBuffSources);
          if (mergedBuffs) {
            keepUnit.buffs = mergedBuffs;
          }
          assignMergedEquipmentRespectingSlotRules(keepUnit, consolidatedEquip, state.equipmentBag);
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
  const initialMap = generateActMap(seed, 1);

  const baseState: RunState = {
    version: RUN_STATE_VERSION,
    runId,
    seed,
    rngState: rng.getState(),
    status: "active",
    phase: "prep",
    round: 1,
    stage: 1,
    act: 1,
    stepInMap: 1,
    totalSteps: 1,
    battlesFought: 1,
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
    equipmentBag: [rng.pick(BASE_COMPONENT_IDS)],
    items: [],
    nextBattleBuffs: [],
    shop: { units: [], equipment: [], locked: false, equipmentLocked: false },
    currentMap: initialMap,
    shopNodeOffers: [],
    rewardHub: null,
    campfireState: null,
    pendingReward: null,
    pendingRecruit: null,
    pendingForge: null,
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
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段无法刷新商店" };
  if (state.shop.locked && state.shop.equipmentLocked) {
    return { state, error: "棋子商店与装备商店已全部锁定" };
  }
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

  const activeTraits = getActiveShopTraits(next.board, getActiveItemIds(next));
  if (!next.shop.locked) {
    returnUnboughtShopUnitsToPool(next.pool, next.shop);
    next.shop.units = rollShopUnits(next, rng);
  }
  if (!next.shop.equipmentLocked) {
    returnUnboughtShopEquipmentDronesToPool(next.pool, next.shop);
    next.shop.equipment = rollShopEquipment(next, activeTraits, rng);
  }
  next.rngState = rng.getState();
  return { state: next };
}

export function toggleShopLock(state: RunState, target: "units" | "equipment" = "units"): RunState {
  if (!isPrepManagementPhase(state.phase)) return state;
  const next = cloneState(state);
  if (target === "equipment") {
    next.shop.equipmentLocked = !next.shop.equipmentLocked;
  } else {
    next.shop.locked = !next.shop.locked;
  }
  return next;
}

export function buyXp(state: RunState): { state: RunState; error?: string } {
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段无法购买经验" };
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
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段无法购买棋子" };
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
): { state: RunState; purchasedUnitId?: string; error?: string } {
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段无法购买装备" };
  const offer = state.shop.equipment[slot];
  if (!offer || offer.purchased) return { state, error: "该槽位无装备可买" };

  if (offer.offerKind === "unit" || (!offer.equipmentId && offer.unitId)) {
    const unitId = offer.unitId;
    if (!unitId || !getUnitDef(unitId)) return { state, error: "该槽位无棋子可买" };
    if (state.gold < offer.cost) return { state, error: "金币不足" };
    if (!canAddRecruit(state, unitId)) {
      return { state, error: "备战席已满" };
    }

    const next = cloneState(state);
    const rng = new DeterministicRng(next.rngState);
    next.gold -= offer.cost;
    next.shop.equipment[slot].purchased = true;
    next.bench.push({
      uid: nextUid(rng, "u"),
      unitId,
      star: 1,
      equipmentIds: [],
    });
    resolveAutoMergesMut(next);
    next.rngState = rng.getState();
    return { state: next, purchasedUnitId: unitId };
  }

  if (!offer.equipmentId) return { state, error: "该槽位无装备可买" };
  if (state.gold < offer.cost) return { state, error: "金币不足" };

  const next = cloneState(state);
  next.gold -= offer.cost;
  next.shop.equipment[slot].purchased = true;
  next.equipmentBag.push(offer.equipmentId);
  return { state: next };
}

/** Pure shop-node reroll hook reserved for future reroll consumables/relics. */
export function refreshShopNodeOffersMut(state: RunState, rng: DeterministicRng): void {
  const ownedItemIds = state.items.map((i) => i.itemId);
  const activeTraits = computeBoardTraitCounts(state.board, getActiveItemIds(state));
  state.shopNodeOffers = rollShopNodeOffers({
    ownedItemIds,
    boardTraitCounts: activeTraits,
    rng,
  });
}

export function buyShopNodeItem(
  state: RunState,
  slot: number,
): { state: RunState; error?: string } {
  if (state.phase !== "shop_node") return { state, error: "只能在神秘商店节点购买货架道具" };
  const idx = state.shopNodeOffers.findIndex((o) => o.slot === slot);
  const offer = idx >= 0 ? state.shopNodeOffers[idx] : undefined;
  if (!offer || offer.purchased || !offer.itemId) return { state, error: "该道具已售罄" };
  if (state.gold < offer.cost) return { state, error: "金币不足" };

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  next.gold -= offer.cost;
  next.shopNodeOffers[idx].purchased = true;
  applyItemOnAcquireMut(next, offer.itemId, rng);
  next.entryPower = estimateMatchmakingEntryPower(next, combatContext(next));
  next.rngState = rng.getState();
  return { state: next };
}

/**
 * Shared non-combat settlement used when leaving `shop_node` or finishing `campfire`:
 * - 0 combat gold (no base income, win/loss, streak, interest, roundBonusGold, Tarkov/Gacha/Free Market, and no tarkov_hatchet battle counter)
 * - +PASSIVE_XP_PER_ROUND (+2 XP)
 * - ONLY per-round growth traits (`hp_per_round`, `ad_per_round`) advance
 * - Respects shop lock / refreshes bottom shop and advances to `map_choice`
 */
export function settleNonCombatNodeAndAdvanceMut(
  next: RunState,
  rng: DeterministicRng,
  excludeItemUid?: string,
): void {
  addXpMut(next, PASSIVE_XP_PER_ROUND);

  for (const item of next.items) {
    if (!item.consumed && !item.shattered && item.uid !== excludeItemUid) {
      item.turnsHeld = (item.turnsHeld ?? 0) + 1;
    }
  }

  const catalystMult = 1 + (next.rules.growthCatalystLevel ?? 0);
  for (const u of next.board) {
    const def = getUnitDef(u.unitId);
    if (!def?.growthKind) continue;
    if (def.growthKind === "hp_per_round" || def.growthKind === "ad_per_round") {
      u.growthStacks = (u.growthStacks ?? 0) + catalystMult;
    }
  }

  next.freeRefreshesLeft = next.rules.freeRefreshPerRound;
  advanceShopForNewRoundMut(next, rng);

  next.shopNodeOffers = [];
  next.campfireState = null;
  next.rewardHub = null;
  next.pendingReward = null;
  next.roundLock = null;
  next.phase = "map_choice";
  next.entryPower = estimateMatchmakingEntryPower(next, combatContext(next));
  next.rngState = rng.getState();
}

export function leaveShopNode(state: RunState): { state: RunState; error?: string } {
  if (state.phase !== "shop_node") return { state, error: "当前不在神秘商店节点" };
  if (state.pendingRecruit) return { state, error: "请先完成当前的定向招募" };

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  settleNonCombatNodeAndAdvanceMut(next, rng);
  return { state: next };
}

function pickWeightedDistinctUnitsFromPool(
  state: RunState,
  count: number,
  rng: DeterministicRng,
): string[] {
  const odds = getLevelConfig(state.level).shopOdds;
  const picked: string[] = [];
  const chosenSet = new Set<string>();

  for (let i = 0; i < count; i += 1) {
    const preferredCost = (rng.weightedIndex(odds) + 1) as UnitCost;
    const isEligible = (u: (typeof UNIT_DEFINITIONS)[number]) =>
      !u.shopRequiresTrait && !chosenSet.has(u.id) && (state.pool[u.id] ?? 0) > 0;

    let candidates = UNIT_DEFINITIONS.filter((u) => u.cost === preferredCost && isEligible(u));
    if (candidates.length === 0) {
      candidates = UNIT_DEFINITIONS.filter(isEligible).sort(
        (a, b) => Math.abs(a.cost - preferredCost) - Math.abs(b.cost - preferredCost),
      );
      if (candidates.length > 0) {
        const bestDist = Math.abs(candidates[0].cost - preferredCost);
        candidates = candidates.filter((u) => Math.abs(u.cost - preferredCost) === bestDist);
      }
    }
    if (candidates.length === 0) break;

    const weights = candidates.map((u) => Math.max(1, state.pool[u.id] ?? 0));
    const unit = candidates[rng.weightedIndex(weights)];
    chosenSet.add(unit.id);
    picked.push(unit.id);
  }
  return picked;
}

export function chooseCampfireAction(
  state: RunState,
  action: "rest" | "explore" | "recruit",
): { state: RunState; error?: string } {
  if (state.phase !== "campfire" || !state.campfireState) {
    return { state, error: "当前不在营火休整节点" };
  }
  if (state.campfireState.mode !== "hub") {
    return { state, error: "营火行动已选择，请完成或跳过当前选择" };
  }
  if (state.pendingRecruit) {
    return { state, error: "请先完成当前的定向招募" };
  }

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);

  if (action === "rest") {
    const heal = Math.max(18, next.campfireState!.healAmount);
    next.hp = Math.min(next.rules.maxHp, next.hp + heal);
    settleNonCombatNodeAndAdvanceMut(next, rng);
    return { state: next };
  }

  if (action === "explore") {
    const activeTraits = computeBoardTraitCounts(next.board, getActiveItemIds(next));
    const optionItemIds = rollExploreRogueItemOptions({
      act: next.act,
      ownedItemIds: next.items.map((i) => i.itemId),
      boardTraitCounts: activeTraits,
      rng,
    });
    if (optionItemIds.length === 0) {
      settleNonCombatNodeAndAdvanceMut(next, rng);
      return { state: next };
    }
    next.campfireState = {
      ...next.campfireState!,
      mode: "explore_pick",
      resolvedAction: "explore",
      optionItemIds,
    };
    next.rngState = rng.getState();
    return { state: next };
  }

  const optionUnitIds = pickWeightedDistinctUnitsFromPool(next, 3, rng);
  if (optionUnitIds.length === 0) {
    settleNonCombatNodeAndAdvanceMut(next, rng);
    return { state: next };
  }
  next.campfireState = {
    ...next.campfireState!,
    mode: "recruit_pick",
    resolvedAction: "recruit",
    optionUnitIds,
  };
  next.rngState = rng.getState();
  return { state: next };
}

export function pickCampfireOption(
  state: RunState,
  optionId: string,
): { state: RunState; error?: string } {
  if (state.phase !== "campfire" || !state.campfireState) {
    return { state, error: "当前不在营火休整节点" };
  }
  const cf = state.campfireState;

  if (cf.mode === "explore_pick") {
    if (!cf.optionItemIds?.includes(optionId)) {
      return { state, error: "无效的探索道具选项" };
    }
    const next = cloneState(state);
    const rng = new DeterministicRng(next.rngState);
    const prevItemCount = next.items.length;
    applyItemOnAcquireMut(next, optionId, rng);
    const acquiredUid =
      next.items.length > prevItemCount ? next.items[next.items.length - 1]?.uid : undefined;
    settleNonCombatNodeAndAdvanceMut(next, rng, acquiredUid);
    return { state: next };
  }

  if (cf.mode === "recruit_pick") {
    if (!cf.optionUnitIds?.includes(optionId)) {
      return { state, error: "无效的营火招募选项" };
    }
    if (!getUnitDef(optionId) || (state.pool[optionId] ?? 0) <= 0) {
      return { state, error: "牌库中已无该棋子" };
    }
    if (!canAddRecruit(state, optionId)) {
      return { state, error: "备战席已满，请先出售 1 个备战棋子或选择跳过" };
    }
    const next = cloneState(state);
    const rng = new DeterministicRng(next.rngState);
    next.pool[optionId] -= 1;
    next.bench.push({
      uid: nextUid(rng, "u"),
      unitId: optionId,
      star: 1,
      equipmentIds: [],
    });
    resolveAutoMergesMut(next);
    settleNonCombatNodeAndAdvanceMut(next, rng);
    return { state: next };
  }

  return { state, error: "当前营火状态无待选选项" };
}

export function skipCampfirePicker(state: RunState): { state: RunState; error?: string } {
  if (state.phase !== "campfire" || !state.campfireState) {
    return { state, error: "当前不在营火休整节点" };
  }
  if (state.campfireState.mode !== "explore_pick" && state.campfireState.mode !== "recruit_pick") {
    return { state, error: "请先选择休息、探索或招募" };
  }
  if (state.pendingRecruit) {
    return { state, error: "请先完成当前的定向招募" };
  }
  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  settleNonCombatNodeAndAdvanceMut(next, rng);
  return { state: next };
}

export function activateConsumableItem(
  state: RunState,
  ownedUid: string,
): { state: RunState; error?: string } {
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段无法使用消耗品" };
  const idx = state.items.findIndex((i) => i.uid === ownedUid && !i.consumed && !i.shattered);
  if (idx < 0) return { state, error: "未找到可用道具" };
  const def = getRogueItemDef(state.items[idx].itemId);
  if (!def || def.trigger !== "consumable" || !def.consumableEffect) {
    return { state, error: "该道具不是可主动使用的消耗品" };
  }

  const eff = def.consumableEffect;
  if (eff.kind === "apply_unit_buff" || eff.kind === "duplicate_unit") {
    return { state, error: "请选择目标友方棋子使用" };
  }
  if (eff.kind === "open_forge" && state.pendingForge) {
    return { state, error: "请先完成当前的铁匠铺锻造选择" };
  }

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  next.items[idx].consumed = true;

  switch (eff.kind) {
    case "grant_gold": {
      const bonus = Math.max(0, next.items[idx].turnsHeld ?? 0) * (eff.perTurnBonus ?? 0);
      next.gold += eff.amount + bonus;
      break;
    }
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
    case "open_forge":
      next.pendingForge = {
        sourceUid: ownedUid,
        optionEquipmentIds: [...STANDARD_COMPLETED_EQUIPMENT_IDS],
      };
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
  next.entryPower = estimateMatchmakingEntryPower(next, combatContext(next));
  next.rngState = rng.getState();
  return { state: next };
}

export function applyItemToUnit(
  state: RunState,
  ownedUid: string,
  targetUid: string,
): { state: RunState; error?: string } {
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段无法对棋子使用道具" };
  const idx = state.items.findIndex((i) => i.uid === ownedUid && !i.consumed && !i.shattered);
  if (idx < 0) return { state, error: "未找到可用道具" };
  const def = getRogueItemDef(state.items[idx].itemId);
  const eff = def?.consumableEffect;
  if (!def || def.trigger !== "consumable" || !eff) {
    return { state, error: "该道具不是可对棋子使用的消耗品" };
  }
  if (eff.kind !== "apply_unit_buff" && eff.kind !== "duplicate_unit") {
    return { state, error: "该消耗品不需要指定棋子目标" };
  }

  const next = cloneState(state);
  const boardTarget = next.board.find((u) => u.uid === targetUid);
  const benchTarget = next.bench.find((u) => u.uid === targetUid);
  const target = boardTarget ?? benchTarget;
  if (!target) return { state, error: "未找到目标棋子" };

  if (eff.kind === "apply_unit_buff") {
    if (eff.allowBench === false && !boardTarget) {
      return { state, error: "该道具仅可用于场上棋子" };
    }
    target.buffs = mergeUnitBuffs([target.buffs, eff.buffs]);
    next.items[idx].consumed = true;
    next.entryPower = estimateMatchmakingEntryPower(next, combatContext(next));
    return { state: next };
  }

  // duplicate_unit: create a 1★ copy on bench without consuming card pool stock
  if (target.unitId === "mecha_turret" || !getUnitDef(target.unitId)) {
    return { state, error: "无法对召唤物使用高级调度函" };
  }
  if (!canAddRecruit(next, target.unitId)) {
    return { state, error: "备战席已满，请先腾出 1 个位置" };
  }

  const rng = new DeterministicRng(next.rngState);
  next.bench.push({
    uid: nextUid(rng, "u"),
    unitId: target.unitId,
    star: 1,
    equipmentIds: [],
    nonPoolCopies: 1,
  });
  next.items[idx].consumed = true;
  resolveAutoMergesMut(next);
  syncAgentSlotZeroOfferMut(next);
  next.entryPower = estimateMatchmakingEntryPower(next, combatContext(next));
  next.rngState = rng.getState();
  return { state: next };
}

export function chooseForgeEquipment(
  state: RunState,
  equipmentId: string,
): { state: RunState; error?: string } {
  if (!isPrepManagementPhase(state.phase) || !state.pendingForge) {
    return { state, error: "当前没有待选择的铁匠铺锻造" };
  }
  if (!state.pendingForge.optionEquipmentIds.includes(equipmentId)) {
    return { state, error: "无效的锻造装备选项" };
  }
  const eqDef = getEquipmentDef(equipmentId);
  if (!eqDef || eqDef.kind !== "completed") {
    return { state, error: "只能选择常规合成成装" };
  }
  const next = cloneState(state);
  next.equipmentBag.push(equipmentId);
  next.pendingForge = null;
  next.entryPower = estimateMatchmakingEntryPower(next, combatContext(next));
  return { state: next };
}

export function cancelForgeChoice(state: RunState): RunState {
  if (!isPrepManagementPhase(state.phase) || !state.pendingForge) return state;
  const next = cloneState(state);
  const ticket = [...next.items]
    .reverse()
    .find((item) => item.consumed && item.uid === next.pendingForge!.sourceUid);
  if (ticket) ticket.consumed = false;
  next.pendingForge = null;
  return next;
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
  if (!isPrepManagementPhase(state.phase) || !pending || !isRecruitBlocked(state)) return state;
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
  if (!isPrepManagementPhase(state.phase) || !state.pendingRecruit) {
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
  if (!isPrepManagementPhase(state.phase)) {
    return { state, hits: [], pityTriggered: false, summary: "", error: "当前阶段无法抽卡" };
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
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段无法合并命座" };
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
  const mergedBuffs = mergeUnitBuffs([dst.unit.buffs, src.unit.buffs]);
  if (mergedBuffs) {
    dst.unit.buffs = mergedBuffs;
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
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段无法使用命座" };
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
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段无法分解命座" };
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
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段无法指定版本答案" };
  const target = state.board.find((u) => u.uid === boardUid);
  if (!target) return { state, error: "只能指定场上的米卫兵棋子为版本答案" };
  if (!isMihoyoUnit(target.unitId)) return { state, error: "该棋子不是米卫兵" };
  const next = cloneState(state);
  next.mihoyoVersionAnswerUid = boardUid;
  return { state: next };
}

export function sellUnit(state: RunState, uid: string): { state: RunState; error?: string } {
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段无法出售棋子" };
  const next = cloneState(state);

  const boardIdx = next.board.findIndex((u) => u.uid === uid);
  if (boardIdx >= 0) {
    const unit = next.board[boardIdx];
    const def = getUnitDef(unit.unitId);
    next.board.splice(boardIdx, 1);
    next.gold += unitSellPrice(def?.cost ?? 1, unit.star);
    const copiesToReturn = Math.max(0, unitCopiesForStar(unit.star) - (unit.nonPoolCopies ?? 0));
    if (copiesToReturn > 0) {
      next.pool[unit.unitId] = (next.pool[unit.unitId] ?? 0) + copiesToReturn;
    }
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
    const copiesToReturn = Math.max(0, unitCopiesForStar(unit.star) - (unit.nonPoolCopies ?? 0));
    if (copiesToReturn > 0) {
      next.pool[unit.unitId] = (next.pool[unit.unitId] ?? 0) + copiesToReturn;
    }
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
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段无法调整站位" };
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
      ...(replaced.buffs ? { buffs: { ...replaced.buffs } } : {}),
      ...(replaced.nonPoolCopies ? { nonPoolCopies: replaced.nonPoolCopies } : {}),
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
    ...(fromBench.buffs ? { buffs: { ...fromBench.buffs } } : {}),
    ...(fromBench.nonPoolCopies ? { nonPoolCopies: fromBench.nonPoolCopies } : {}),
  });
  syncAgentSlotZeroOfferMut(next);
  return { state: next };
}

export function moveBoardUnit(
  state: RunState,
  boardUid: string,
  col: number,
  row: number,
): { state: RunState; error?: string } {
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段无法调整站位" };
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
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段无法调整站位" };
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
    ...(removed.buffs ? { buffs: { ...removed.buffs } } : {}),
    ...(removed.nonPoolCopies ? { nonPoolCopies: removed.nonPoolCopies } : {}),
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
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段禁止穿戴或合成装备" };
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
      if (combined.occupiesAllSlots && target.equipmentIds.length > 1) {
        return { state, error: `【${combined.name}】需占用全部 3 个装备栏，请先卸下其它装备` };
      }
      target.equipmentIds[existingCompIdx] = combined.id;
      next.equipmentBag.splice(bagIndex, 1);
      syncAgentSlotZeroOfferMut(next);
      return { state: next, combinedName: combined.name };
    }
  }

  const hasExclusiveEquipped = target.equipmentIds.some(
    (id) => getEquipmentDef(id)?.occupiesAllSlots,
  );
  if (hasExclusiveEquipped) {
    return { state, error: "该棋子已装备独占全格装备（如窃贼手套），无法再装备其它装备" };
  }
  if (eqDef?.occupiesAllSlots && target.equipmentIds.length > 0) {
    return { state, error: `【${eqDef.name}】需占用全部 3 个装备栏，请先清空该棋子装备栏` };
  }

  if (target.equipmentIds.length >= DEFAULT_EQUIPMENT_SLOTS) {
    return { state, error: `该棋子装备栏已满（${DEFAULT_EQUIPMENT_SLOTS} 件）` };
  }

  target.equipmentIds.push(eqToken);
  next.equipmentBag.splice(bagIndex, 1);
  syncAgentSlotZeroOfferMut(next);
  return { state: next };
}

/** Lossless equipment removal during prep / node management phase. */
export function unequipItemFromUnit(
  state: RunState,
  unitUid: string,
  equipIndex: number,
): { state: RunState; error?: string } {
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段禁止卸下装备" };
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
  if (!isPrepManagementPhase(state.phase)) return { state, error: "当前阶段禁止合成装备" };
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

export interface RoundSettlementSummary {
  hpDelta: number;
  baseIncome: number;
  resultGold: number;
  streakGold: number;
  interestGold: number;
  bonusGold: number;
  winBonusGold: number;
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
  steelNerveRevived: boolean;
  steelNerveHeal: number;
  freeMarketInsured: boolean;
}

// =========================================================================
// 自由市场股票交易：2 羁绊开户做多 / 4 羁绊 2x~3x 杠杆 / 6 羁绊做空（可叠杠杆）
// 羁绊 <2 时停盘冻结（停止涨跌与属性生效，但随时可按冻结价平仓卖出）
// =========================================================================

export function getFreeMarketTier(state: Pick<RunState, "board" | "items">): number {
  const counts = computeBoardTraitCounts(
    state.board,
    state.items.filter((i) => !i.consumed && !i.shattered).map((i) => i.itemId),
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
    gold: run.gold,
  };
}

export function openFreeMarketPosition(
  state: RunState,
  stockId: StockId,
  side: StockPositionSide,
  leverage: StockLeverage,
  margin: number,
): { state: RunState; position?: StockPosition; error?: string } {
  if (!isPrepManagementPhase(state.phase)) {
    return { state, error: "当前阶段无法交易股票" };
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
    openedRound: next.totalSteps ?? next.round,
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
  if (!isPrepManagementPhase(state.phase)) {
    return { state, error: "当前阶段无法平仓" };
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
  if (!isPrepManagementPhase(state.phase)) {
    return { state, error: "当前阶段无法一键平仓" };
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
export function countMihoyoSixConstellationSources(
  board: readonly BoardUnitInstance[],
  virtualConstellation = 0,
): number {
  let count = 0;
  for (const u of board) {
    const effC = Math.min(MAX_CONSTELLATION, (u.constellation ?? 0) + virtualConstellation);
    if (isMihoyoUnit(u.unitId) && effC >= MAX_CONSTELLATION) {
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
 * XP, StS2-style post-battle reward hub, Boss retry protection, and shop roll.
 */
export function resolveRoundAfterBattle(
  state: RunState,
  result: BattleResult,
  opponent: OpponentSnapshotPayload,
): { state: RunState; summary: RoundSettlementSummary } {
  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);

  const currentNode = getCurrentMapNode(next.currentMap);
  const nodeKind: MapNodeKind =
    currentNode?.kind ?? (next.round === MAIN_STORY_FINAL_ROUND ? "boss" : "battle_pvp");
  const isBossRetryableLoss = nodeKind === "boss" && !next.isEndless && result.winner !== "ally";

  next.lastBattle = result;
  next.lastCombatContext = combatContext(state);
  if (result.allyVersionAnswerUid !== undefined)
    next.lastCombatContext.versionAnswerUid = result.allyVersionAnswerUid;
  next.lastOpponent = opponent;
  next.nextBattleBuffs = [];
  if (state.runId && opponent.source === "pvp") {
    next.pendingResults = [
      ...state.pendingResults,
      { round_num: next.battlesFought, winner: result.winner },
    ];
  }
  if (!isBossRetryableLoss) {
    next.roundLock = null;
  }

  const stageForDamage = next.act || getStageForRound(next.round);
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
    milestoneGold = getNodeBonusGold(next.act, nodeKind);
  } else if (result.winner === "enemy") {
    next.totalLosses += 1;
    next.lossStreak += 1;
    next.winStreak = 0;
    resultGold = LOSS_ROUND_GOLD;

    const rawDamage =
      getStageBaseLossDamage(stageForDamage) +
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
  let freeMarketInsured = false;
  if (result.winner === "enemy" && freeMarketTier >= 2) {
    const insItem = next.items.find(
      (i) =>
        !i.consumed &&
        !i.shattered &&
        Boolean(getRogueItemDef(i.itemId)?.runEffect?.preventFreeMarketDropOnce),
    );
    if (insItem) {
      insItem.shattered = true;
      freeMarketInsured = true;
    }
  }
  const settlementDamage =
    result.winner === "ally"
      ? Math.max(
          1,
          getStageBaseLossDamage(stageForDamage) +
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
    preventDrop: freeMarketInsured,
  });
  next.freeMarket = marketReport.nextMarket;

  // 1-cost growth units permanent progression (all 4 advance on actual combat rounds)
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

  let winBonusGold = 0;
  let mihoyoVirtualConstellation = 0;
  for (const owned of next.items) {
    if (owned.consumed || owned.shattered) continue;
    const itemDef = getRogueItemDef(owned.itemId);
    if (result.winner === "ally" && itemDef?.runEffect?.winBonusGold) {
      winBonusGold += itemDef.runEffect.winBonusGold;
    }
    if (itemDef?.runEffect?.mihoyoVirtualConstellation) {
      mihoyoVirtualConstellation += itemDef.runEffect.mihoyoVirtualConstellation;
    }
  }

  const baseVictoryEconomy =
    baseIncome + resultGold + streakGold + interestGold + bonusGold + winBonusGold + milestoneGold;

  // Mihoyo +6 Constellation: +60% victory economy income per active +6 unit / +6 signature weapon on board
  let mihoyoWinGold = 0;
  if (result.winner === "ally") {
    const sixSources = countMihoyoSixConstellationSources(next.board, mihoyoVirtualConstellation);
    if (sixSources > 0) {
      mihoyoWinGold = Math.round(baseVictoryEconomy * 0.6 * sixSources);
    }
  }

  const totalGoldGained =
    baseVictoryEconomy + mihoyoWinGold + tarkovGold + growthGold + gachaBonusGold;

  next.gold += totalGoldGained;
  addXpMut(next, PASSIVE_XP_PER_ROUND);
  next.freeRefreshesLeft = next.rules.freeRefreshPerRound + gachaFreeRefreshes;

  for (const item of next.items) {
    if (!item.consumed && !item.shattered) {
      item.turnsHeld = (item.turnsHeld ?? 0) + 1;
    }
  }

  let steelNerveRevived = false;
  let steelNerveHeal = 0;
  if (next.hp <= 0) {
    const reviveItem = next.items.find(
      (i) =>
        !i.consumed &&
        !i.shattered &&
        (getRogueItemDef(i.itemId)?.runEffect?.lethalRevivePct ?? 0) > 0,
    );
    if (reviveItem) {
      const revivePct = getRogueItemDef(reviveItem.itemId)!.runEffect!.lethalRevivePct!;
      reviveItem.shattered = true;
      const revivedHp = Math.max(
        1,
        Math.min(next.rules.maxHp, Math.round(next.rules.maxHp * revivePct)),
      );
      next.hp = revivedHp;
      steelNerveRevived = true;
      steelNerveHeal = revivedHp;
    }
  }

  const summary: RoundSettlementSummary = {
    hpDelta,
    baseIncome,
    resultGold,
    streakGold,
    interestGold,
    bonusGold,
    winBonusGold,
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
    steelNerveRevived,
    steelNerveHeal,
    freeMarketInsured,
  };

  if (next.hp <= 0) {
    next.hp = 0;
    next.phase = "game_over";
    next.status = "finished";
    next.roundLock = null;
    next.rngState = rng.getState();
    return { state: next, summary };
  }

  if (isBossRetryableLoss) {
    // Boss retry protection: stay on Boss node in prep phase with locked opponent and 0 rewards
    retryingR20 = true;
    next.phase = "prep";
    next.rewardHub = null;
    next.pendingReward = null;
  } else {
    if (nodeKind !== "boss" && result.winner === "enemy") {
      next.currentMap = nudgePursuerOnDefeat(next.currentMap);
    }
    if (
      nodeKind === "boss" &&
      !next.isEndless &&
      next.act >= MAIN_STORY_TOTAL_ACTS &&
      result.winner === "ally"
    ) {
      next.cleared = true;
    }

    const itemRoll = rollPostBattleRogueItemOptions({
      act: next.act,
      nodeKind,
      winner: result.winner,
      ownedItemIds: next.items.map((i) => i.itemId),
      boardTraitCounts: activeTraits,
      rng,
    });
    const entries: RewardEntry[] = [
      {
        id: "rew_rogue_item",
        kind: "rogue_item_choice",
        title: "选择一个道具",
        subtitle: `${itemRoll.rarityLabel}（三选一）`,
        claimed: false,
        rarityLabel: itemRoll.rarityLabel,
        optionItemIds: itemRoll.optionItemIds,
      },
    ];
    if (result.winner === "ally" && (nodeKind === "battle_elite" || nodeKind === "boss")) {
      entries.push({
        id: "rew_bonus_component",
        kind: "component_grant",
        title:
          nodeKind === "boss" ? "首领战利品 · 随机基础散件 ×1" : "精英战利品 · 随机基础散件 ×1",
        subtitle: "点击直接领取 1 件基础散件至装备背包",
        claimed: false,
        componentCount: 1,
      });
    }

    next.rewardHub = {
      act: next.act,
      stepInMap: next.stepInMap,
      totalSteps: next.totalSteps,
      nodeKind,
      battleWinner: result.winner,
      entries,
      activeEntryId: null,
    };
    next.pendingReward = null;
    next.phase = "reward";
    openedRewardModal = true;
  }

  advanceShopForNewRoundMut(next, rng);

  next.entryPower = estimateMatchmakingEntryPower(next, combatContext(next));
  next.rngState = rng.getState();
  summary.openedRewardModal = openedRewardModal;
  summary.retryingR20 = retryingR20;

  return { state: next, summary };
}

function finalizeRewardAndAdvanceMut(next: RunState, rng: DeterministicRng): void {
  const hubNodeKind =
    next.rewardHub?.nodeKind ?? getCurrentMapNode(next.currentMap)?.kind ?? "battle_pvp";
  next.rewardHub = null;
  next.pendingReward = null;

  if (hubNodeKind === "boss" && next.act >= MAIN_STORY_TOTAL_ACTS && !next.isEndless) {
    next.cleared = true;
    next.status = "cleared_choice";
    next.phase = "endless_choice";
  } else if (hubNodeKind === "boss") {
    next.act += 1;
    next.stage = next.act;
    next.stepInMap = 1;
    next.totalSteps += 1;
    next.round = next.totalSteps;
    next.battlesFought += 1;
    next.currentMap = generateActMap(next.seed, next.act);
    next.phase = "prep";
  } else {
    next.phase = "map_choice";
  }

  next.entryPower = estimateMatchmakingEntryPower(next, combatContext(next));
  next.rngState = rng.getState();
}

export function clickRewardEntry(
  state: RunState,
  entryId: string,
): { state: RunState; error?: string } {
  if (state.phase !== "reward" || !state.rewardHub) {
    return { state, error: "当前不在战后奖励阶段" };
  }
  const idx = state.rewardHub.entries.findIndex((e) => e.id === entryId);
  const entry = idx >= 0 ? state.rewardHub.entries[idx] : undefined;
  if (!entry || entry.claimed) {
    return { state, error: "该奖励已领取或不可用" };
  }

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  const target = next.rewardHub!.entries[idx];

  if (target.kind === "rogue_item_choice" || target.kind === "recruit_unit_choice") {
    next.rewardHub!.activeEntryId = target.id;
    return { state: next };
  }

  if (target.kind === "component_grant") {
    grantRandomComponentsMut(next, Math.max(1, target.componentCount ?? 1), rng);
    target.claimed = true;
  } else if (target.kind === "gold_bundle") {
    next.gold += Math.max(0, target.goldAmount ?? 0);
    target.claimed = true;
  }

  if (next.rewardHub!.entries.every((e) => e.claimed)) {
    finalizeRewardAndAdvanceMut(next, rng);
  } else {
    next.rewardHub!.activeEntryId = null;
    next.entryPower = estimateMatchmakingEntryPower(next, combatContext(next));
    next.rngState = rng.getState();
  }
  return { state: next };
}

export function closeActiveRewardEntry(state: RunState): RunState {
  if (state.phase !== "reward" || !state.rewardHub?.activeEntryId) return state;
  const next = cloneState(state);
  next.rewardHub!.activeEntryId = null;
  return next;
}

export function pickRewardOption(
  state: RunState,
  optionId: string,
  entryId?: string,
): { state: RunState; error?: string } {
  if (state.phase !== "reward" || !state.rewardHub) {
    return { state, error: "当前不在战后奖励阶段" };
  }

  const entries = state.rewardHub.entries;
  const targetId =
    entryId ??
    state.rewardHub.activeEntryId ??
    entries.find(
      (e) => !e.claimed && (e.kind === "rogue_item_choice" || e.kind === "recruit_unit_choice"),
    )?.id;
  const idx = targetId ? entries.findIndex((e) => e.id === targetId) : -1;
  const entry = idx >= 0 ? entries[idx] : undefined;
  if (!entry || entry.claimed) {
    return { state, error: "当前没有待领取的三选一奖励" };
  }

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  const nextEntry = next.rewardHub!.entries[idx];

  if (nextEntry.kind === "rogue_item_choice") {
    if (!nextEntry.optionItemIds?.includes(optionId)) {
      return { state, error: "无效的道具奖励选项" };
    }
    applyItemOnAcquireMut(next, optionId, rng);
    nextEntry.claimed = true;
    next.rewardHub!.activeEntryId = null;
  } else if (nextEntry.kind === "recruit_unit_choice") {
    if (!nextEntry.optionUnitIds?.includes(optionId)) {
      return { state, error: "无效的棋子招募选项" };
    }
    if (!getUnitDef(optionId) || (state.pool[optionId] ?? 0) <= 0) {
      return { state, error: "牌库中已无该棋子" };
    }
    if (!canAddRecruit(state, optionId)) {
      return { state, error: "备战席已满，请先放弃该奖励或腾出空位" };
    }
    next.pool[optionId] -= 1;
    next.bench.push({
      uid: nextUid(rng, "u"),
      unitId: optionId,
      star: 1,
      equipmentIds: [],
    });
    resolveAutoMergesMut(next);
    nextEntry.claimed = true;
    next.rewardHub!.activeEntryId = null;
  } else {
    return { state, error: "该奖励条目无需三选一" };
  }

  if (next.rewardHub!.entries.every((e) => e.claimed)) {
    finalizeRewardAndAdvanceMut(next, rng);
  } else {
    next.entryPower = estimateMatchmakingEntryPower(next, combatContext(next));
    next.rngState = rng.getState();
  }
  return { state: next };
}

export function skipAllRewards(state: RunState): { state: RunState; error?: string } {
  if (state.phase !== "reward") {
    return { state, error: "当前不在战后奖励阶段" };
  }
  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  finalizeRewardAndAdvanceMut(next, rng);
  return { state: next };
}

export function enterMapNode(
  state: RunState,
  nextNodeId: string,
): { state: RunState; error?: string } {
  if (state.phase !== "map_choice") {
    return { state, error: "当前不在路线选择阶段" };
  }
  const selection = getSelectableNextNodeIds(state.currentMap);
  if (!selection.selectableIds.includes(nextNodeId)) {
    return { state, error: "该路线节点当前不可前往" };
  }
  const target = getMapNodeById(state.currentMap, nextNodeId);
  if (!target) {
    return { state, error: "目标地图节点不存在" };
  }

  const next = cloneState(state);
  const rng = new DeterministicRng(next.rngState);
  const nextPursuerDepth = computeNextPursuerDepth({
    prevPursuerDepth: next.currentMap.pursuerDepth,
    enteredDepth: target.depth,
    maxDepth: next.currentMap.maxDepth,
  });

  next.currentMap = {
    ...next.currentMap,
    currentNodeId: target.id,
    visitedNodeIds: [...next.currentMap.visitedNodeIds, target.id],
    pursuerDepth: nextPursuerDepth,
    pursuerIntercept: selection.pursuerIntercept,
  };
  next.stepInMap = target.depth;
  next.totalSteps += 1;
  next.round = next.totalSteps;
  next.roundLock = null;
  next.rewardHub = null;
  next.pendingReward = null;

  if (target.kind === "shop") {
    refreshShopNodeOffersMut(next, rng);
    next.campfireState = null;
    next.phase = "shop_node";
  } else if (target.kind === "campfire") {
    next.shopNodeOffers = [];
    next.campfireState = {
      mode: "hub",
      healAmount: Math.max(18, Math.round(next.rules.maxHp * 0.3)),
    };
    next.phase = "campfire";
  } else if (isCombatMapNode(target.kind)) {
    next.battlesFought += 1;
    next.shopNodeOffers = [];
    next.campfireState = null;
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
  next.act = MAIN_STORY_TOTAL_ACTS + 1;
  next.stage = next.act;
  next.stepInMap = 1;
  next.totalSteps += 1;
  next.round = next.totalSteps;
  next.battlesFought += 1;
  next.currentMap = generateActMap(next.seed, next.act);
  next.shopNodeOffers = [];
  next.rewardHub = null;
  next.campfireState = null;
  next.pendingReward = null;
  next.roundLock = null;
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
