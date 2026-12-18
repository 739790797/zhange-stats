import { getEquipmentDef } from "../data/equipment";
import { getRogueItemDef } from "../data/items";
import { formatUnitDisplayName, getUnitDef, unitSellPrice } from "../data/units";
import { getActiveTraitTier, TRAIT_MAP } from "../data/traits";
import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  computeBoardTraitCounts,
  getSniperTraitRangeBonus,
} from "../engine/combat";
import {
  applyMihoyoShard,
  buyShopUnit,
  combineBagComponents,
  equipItemToUnit,
  isPrepManagementPhase,
  sellUnit,
  applyItemToUnit,
} from "../engine/runManager";
import type {
  BenchUnitInstance,
  BoardUnitInstance,
  RunState,
  ShopUnitOffer,
  StatModifier,
  TeamSide,
  TraitId,
  UnitCost,
  UnitStar,
} from "../engine/types";

const DEFAULT_FALLBACK_RANGE = 1.35;
const RANGE_EPSILON = 1e-6;

function roundRange(value: number): number {
  return Math.max(0.5, Math.round(value * 100) / 100);
}

/**
 * Resolves all active trait IDs belonging to an owned unit, combining intrinsic traits
 * with any equipped emblem (`grantsFaction`).
 */
export function getEffectiveUnitTraitIds(
  unit: Pick<BoardUnitInstance | BenchUnitInstance, "unitId" | "equipmentIds"> & {
    customFaction?: TraitId;
    customFactions?: readonly TraitId[];
  },
): TraitId[] {
  const def = getUnitDef(unit.unitId);
  const resolved = new Set<TraitId>(
    unit.customFactions && unit.customFactions.length > 0
      ? unit.customFactions
      : unit.customFaction
        ? [unit.customFaction]
        : (def?.factions ?? (def?.faction ? [def.faction] : [])),
  );
  for (const token of unit.equipmentIds) {
    const eq = getEquipmentDef(token);
    if (eq?.grantsFaction) {
      resolved.add(eq.grantsFaction);
    }
  }
  return [...resolved];
}

function roundTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

// All previews use the same immutable transitions as a real action, never a second set of slot rules.
export function previewGoods(run: RunState, bag: number | null, shard: number | null) {
  const targets = new Map<string, { error?: string; combinedName?: string }>();
  const recipes = new Map<number, string>();
  if (!isPrepManagementPhase(run.phase)) return { targets, recipes };
  if (bag !== null || shard !== null) {
    for (const unit of [...run.bench, ...run.board]) {
      if (bag !== null) {
        const { error, combinedName } = equipItemToUnit(run, bag, unit.uid);
        targets.set(unit.uid, { error, combinedName });
      } else if (shard !== null) {
        const { error } = applyMihoyoShard(run, shard, unit.uid);
        targets.set(unit.uid, { error, combinedName: error ? undefined : "命座 +1" });
      }
    }
    if (bag !== null)
      run.equipmentBag.forEach((_, idx) => {
        const { combinedName } = combineBagComponents(run, bag, idx);
        if (combinedName) recipes.set(idx, combinedName);
      });
  }
  return { targets, recipes };
}
export type GoodsTargets = ReturnType<typeof previewGoods>["targets"];

export function previewItemTarget(
  run: RunState,
  ownedUid: string | null,
): Map<string, { error?: string }> {
  const targets = new Map<string, { error?: string }>();
  if (!ownedUid || !isPrepManagementPhase(run.phase)) return targets;
  for (const unit of [...run.bench, ...run.board]) {
    const { error } = applyItemToUnit(run, ownedUid, unit.uid);
    targets.set(unit.uid, { error });
  }
  return targets;
}

export function computePrepIronAuraCells(board: readonly BoardUnitInstance[]): Set<string> {
  const cells = new Set<string>();
  for (const unit of board) {
    if ((unit.buffs?.ironDiscipline ?? 0) <= 0) continue;
    for (const dc of [-1, 0, 1]) {
      for (const dr of [-1, 0, 1]) {
        const nc = unit.col + dc;
        const nr = unit.row + dr;
        if (nc >= 1 && nc <= 5 && nr >= 1 && nr <= 5) {
          cells.add(`ally:${nc}-${nr}`);
        }
      }
    }
  }
  return cells;
}
export function previewRecruit(
  run: RunState,
  offer: ShopUnitOffer,
  counts: Record<TraitId, number>,
) {
  const def = offer.unitId ? getUnitDef(offer.unitId) : undefined;
  if (!def || offer.purchased) return null;
  const owned = [...run.board, ...run.bench].filter((u) => u.unitId === def.id);
  const promoted = owned.filter((u) => u.star === 1).length >= 2;
  const gain = run.board.some((u) => u.unitId === def.id)
    ? []
    : def.factions.map((id) => {
        const current = counts[id];
        const activates = getActiveTraitTier(id, current + 1) > getActiveTraitTier(id, current);
        return `${TRAIT_MAP[id].name} ${current} → ${current + 1}${activates ? "（激活）" : ""}`;
      });
  const { error } = buyShopUnit(run, offer.slot);
  return { owned: owned.length, promoted, gain, error };
}

export interface UnitSellPreview {
  uid: string;
  unitId: string;
  displayName: string;
  star: UnitStar;
  cost: UnitCost;
  sellGold: number;
  equipmentIds: readonly string[];
  error?: string;
}

export function previewUnitSell(run: RunState, uid: string): UnitSellPreview | null {
  const unit = run.board.find((u) => u.uid === uid) ?? run.bench.find((u) => u.uid === uid);
  if (!unit) return null;
  const def = getUnitDef(unit.unitId);
  const cost = def?.cost ?? 1;
  const { error } = sellUnit(run, uid);
  return {
    uid: unit.uid,
    unitId: unit.unitId,
    displayName: formatUnitDisplayName(def?.name ?? unit.unitId, unit.constellation),
    star: unit.star,
    cost,
    sellGold: unitSellPrice(cost, unit.star),
    equipmentIds: unit.equipmentIds,
    error,
  };
}

export interface EffectiveBoardUnitRange {
  baseRange: number;
  equipRangeBonus: number;
  sniperRangeBonus: number;
  teamRangeBonus: number;
  effectiveRange: number;
}

export function computeEffectiveBoardUnitRange(params: {
  unit: BoardUnitInstance;
  board: readonly BoardUnitInstance[];
  activeItemIds?: readonly string[];
  extraBuffs?: readonly StatModifier[];
}): EffectiveBoardUnitRange {
  const { unit, board, activeItemIds = [], extraBuffs = [] } = params;
  const def = getUnitDef(unit.unitId);
  const baseRange = unit.customStats?.range ?? def?.stats.range ?? DEFAULT_FALLBACK_RANGE;

  const factions = new Set<TraitId>();
  const baseFactions: readonly TraitId[] =
    unit.customFactions && unit.customFactions.length > 0
      ? unit.customFactions
      : unit.customFaction
        ? [unit.customFaction]
        : (def?.factions ?? (def?.faction ? [def.faction] : []));
  for (const faction of baseFactions) {
    factions.add(faction);
  }

  let equipRangeBonus = 0;
  for (const eqToken of unit.equipmentIds) {
    const eq = getEquipmentDef(eqToken);
    if (!eq) continue;
    if (eq.grantsFaction) factions.add(eq.grantsFaction);
    if (eq.stats.range) equipRangeBonus += eq.stats.range;
  }

  const traitCounts = computeBoardTraitCounts(board, activeItemIds);
  const sniperTier = getActiveTraitTier("sniper", traitCounts.sniper);
  const sniperRangeBonus = factions.has("sniper") ? getSniperTraitRangeBonus(sniperTier) : 0;

  let teamRangeBonus = 0;
  for (const itemId of activeItemIds) {
    const itemDef = getRogueItemDef(itemId);
    if (itemDef?.trigger === "passive" && itemDef.teamStats?.range) {
      teamRangeBonus += itemDef.teamStats.range;
    }
  }
  for (const mod of extraBuffs) {
    if (mod.range) teamRangeBonus += mod.range;
  }

  return {
    baseRange: roundRange(baseRange),
    equipRangeBonus: roundTwoDecimals(equipRangeBonus),
    sniperRangeBonus: roundTwoDecimals(sniperRangeBonus),
    teamRangeBonus: roundTwoDecimals(teamRangeBonus),
    effectiveRange: roundRange(baseRange + equipRangeBonus + sniperRangeBonus + teamRangeBonus),
  };
}

export interface AttackRangeTilesResult {
  allyCells: Set<string>;
  bufferCells: Set<string>;
  enemyCells: Set<string>;
}

/**
 * Computes all 12x5 arena tiles whose center falls within Euclidean attack range
 * of a unit at the given local `(col, row)` position before battle movement starts.
 */
export function computeAttackRangeTiles(params: {
  side: TeamSide;
  col: number;
  row: number;
  range: number;
}): AttackRangeTilesResult {
  const originCol = Math.max(1, Math.min(5, Math.round(params.col)));
  const originRow = Math.max(1, Math.min(5, Math.round(params.row)));
  const ux = params.side === "ally" ? originCol - 0.5 : BOARD_WIDTH + 0.5 - originCol;
  const uy = originRow - 0.5;
  const limit = params.range + RANGE_EPSILON;

  const allyCells = new Set<string>();
  const bufferCells = new Set<string>();
  const enemyCells = new Set<string>();

  for (let r = 1; r <= BOARD_HEIGHT; r += 1) {
    const ty = r - 0.5;
    for (let c = 1; c <= 5; c += 1) {
      if (Math.hypot(c - 0.5 - ux, ty - uy) <= limit) {
        allyCells.add(`ally:${c}-${r}`);
      }
      if (Math.hypot(BOARD_WIDTH + 0.5 - c - ux, ty - uy) <= limit) {
        enemyCells.add(`enemy:${c}-${r}`);
      }
    }
    for (let b = 1; b <= 2; b += 1) {
      if (Math.hypot(4.5 + b - ux, ty - uy) <= limit) {
        bufferCells.add(`buf:${b}-${r}`);
      }
    }
  }

  return { allyCells, bufferCells, enemyCells };
}
