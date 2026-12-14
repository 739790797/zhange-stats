import { getUnitDef } from "../data/units";
import { getActiveTraitTier, TRAIT_MAP } from "../data/traits";
import {
  applyMihoyoShard,
  buyShopUnit,
  combineBagComponents,
  equipItemToUnit,
} from "../engine/runManager";
import type { RunState, ShopUnitOffer, TraitId } from "../engine/types";

// All previews use the same immutable transitions as a real action, never a second set of slot rules.
export function previewGoods(run: RunState, bag: number | null, shard: number | null) {
  const targets = new Map<string, { error?: string; combinedName?: string }>();
  const recipes = new Map<number, string>();
  if (run.phase !== "prep") return { targets, recipes };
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
