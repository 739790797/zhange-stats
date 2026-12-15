import { modifierEntries } from "./statInfo";
import {
  COMPONENT_IDS,
  EQUIPMENT_DEFINITIONS,
  EQUIPMENT_MAP,
  MAX_CONSTELLATION,
  findEquipmentRecipe,
  getConstellationStatModifier,
  getSignatureWeaponForUnit,
} from "@/features/autochess/data/equipment";
import { ROGUE_ITEM_DEFINITIONS } from "@/features/autochess/data/items";
import { TRAIT_DEFINITIONS, TRAIT_MAP } from "@/features/autochess/data/traits";
import {
  UNIT_DEFINITIONS,
  isMihoyoUnit,
  starStatMultiplier,
} from "@/features/autochess/data/units";
import { clamp01, computeAttackSpeed } from "@/features/autochess/engine/formulas";
import type {
  EquipmentDefinition,
  GrowthUnitKind,
  ItemRarity,
  RogueItemDefinition,
  RogueItemTrigger,
  RoleId,
  StatModifier,
  TraitCategory,
  TraitDefinition,
  TraitId,
  UnitCost,
  UnitDefinition,
  UnitStar,
} from "@/features/autochess/engine/types";

export type AutochessWorkspaceTab = "play" | "codex";

export type CodexSection = "units" | "traits" | "equipment" | "items" | "mechanics";

export const CODEX_SECTION_ORDER: readonly CodexSection[] = [
  "units",
  "traits",
  "equipment",
  "items",
  "mechanics",
] as const;

export const CODEX_SECTION_LABELS: Readonly<Record<CodexSection, string>> = {
  units: "棋子图鉴",
  traits: "羁绊图鉴",
  equipment: "装备与配方",
  items: "肉鸽道具",
  mechanics: "系统与机制",
};

export function parseAutochessTab(raw: string | null | undefined): AutochessWorkspaceTab {
  return raw === "codex" ? "codex" : "play";
}

export function parseCodexSection(raw: string | null | undefined): CodexSection {
  if (
    raw === "units" ||
    raw === "traits" ||
    raw === "equipment" ||
    raw === "items" ||
    raw === "mechanics"
  ) {
    return raw;
  }
  return "units";
}

export type CodexUnitSpecialFilter = "all" | "friend" | "growth" | "mihoyo" | "hidden";

export interface CodexUnitFilter {
  search?: string;
  cost?: UnitCost | "all";
  trait?: TraitId | "all";
  role?: RoleId | "all";
  special?: CodexUnitSpecialFilter;
}

export interface CodexUnitPreviewStats {
  maxHp: number;
  ad: number;
  ap: number;
  attackSpeed: number;
  critChance: number;
  critDamage: number;
  armor: number;
  mr: number;
  range: number;
  moveSpeed: number;
  startMana: number;
  maxMana: number;
  manaPerAttack: number;
  manaOnHit: number;
  tenacity: number;
  healShieldPower: number;
  lifesteal: number;
  omnivamp: number;
}

export const GROWTH_KIND_META: Readonly<Record<GrowthUnitKind, { label: string; detail: string }>> =
  {
    hp_per_round: {
      label: "每回合生长生命",
      detail:
        "每回合结束时（含商店与营火节点），永久 +25 最大生命值（含【萌新特训营】每件额外翻倍）。",
    },
    ad_per_kill: {
      label: "击杀叠加攻击",
      detail:
        "每次在战斗中完成击杀后，永久 +4 攻击力（含【萌新特训营】每件额外翻倍；非战斗节点不触发）。",
    },
    gold_every_2_rounds: {
      label: "战后打金机器",
      detail:
        "每经历 2 场战斗后，战后额外产出 1 金币（含【萌新特训营】每件额外 +1 金；商店/营火节点不计场次）。",
    },
    ad_per_round: {
      label: "每回合生长攻击",
      detail: "每回合结束时（含商店与营火节点），永久 +3 攻击力（含【萌新特训营】每件额外翻倍）。",
    },
  };

export const EQUIPMENT_KIND_ORDER: readonly EquipmentDefinition["kind"][] = [
  "component",
  "completed",
  "emblem",
  "crown",
  "special",
  "signature",
] as const;

export const EQUIPMENT_KIND_LABELS: Readonly<Record<EquipmentDefinition["kind"], string>> = {
  component: "基础散件 & 金铲铲",
  completed: "合成大件",
  emblem: "阵营纹章",
  crown: "双铲冠冕",
  special: "特工专属装备",
  signature: "米卫兵专武",
};

export const ITEM_TRIGGER_LABELS: Readonly<Record<RogueItemTrigger, string>> = {
  passive: "常驻遗物",
  consumable: "主动消耗品",
  instant: "获取即效",
};

/**
 * Mirrors combat.ts runtime scaling for star multiplier + Mihoyo constellation levels (+0..+6).
 */
export function computeUnitPreviewStats(
  unit: UnitDefinition,
  star: UnitStar,
  constellation = 0,
): CodexUnitPreviewStats {
  const starMult = starStatMultiplier(star);
  let maxHp = Math.round(unit.stats.maxHp * starMult);
  let ad = unit.stats.ad * starMult;
  const ap = Math.round(unit.stats.ap * starMult);
  let bonusAs = 0;
  let tenacity = unit.stats.tenacity;

  if (isMihoyoUnit(unit.id) && constellation > 0) {
    const clampedC = Math.max(0, Math.min(MAX_CONSTELLATION, Math.floor(constellation)));
    const mod = getConstellationStatModifier(clampedC);
    if (mod.maxHpPct) maxHp = Math.round(maxHp * (1 + mod.maxHpPct));
    if (mod.adPct) ad *= 1 + mod.adPct;
    if (mod.attackSpeedPct) bonusAs += mod.attackSpeedPct;
    if (mod.tenacity) tenacity = clamp01(tenacity + mod.tenacity);
  }

  return {
    maxHp,
    ad: Math.round(ad),
    ap,
    attackSpeed: Number(computeAttackSpeed(unit.stats.attackSpeed, bonusAs).toFixed(2)),
    critChance: unit.stats.critChance,
    critDamage: unit.stats.critDamage,
    armor: unit.stats.armor,
    mr: unit.stats.mr,
    range: unit.stats.range,
    moveSpeed: unit.stats.moveSpeed,
    startMana: unit.stats.startMana,
    maxMana: unit.stats.maxMana,
    manaPerAttack: unit.stats.manaPerAttack,
    manaOnHit: unit.stats.manaOnHit,
    tenacity,
    healShieldPower: unit.stats.healShieldPower,
    lifesteal: unit.stats.lifesteal,
    omnivamp: unit.stats.omnivamp,
  };
}

export function filterCodexUnits(filter: CodexUnitFilter): UnitDefinition[] {
  const query = (filter.search ?? "").trim().toLowerCase();
  const list = UNIT_DEFINITIONS.filter((unit) => {
    if (filter.cost && filter.cost !== "all" && unit.cost !== filter.cost) return false;
    if (filter.role && filter.role !== "all" && unit.role !== filter.role) return false;
    if (filter.trait && filter.trait !== "all" && !unit.factions.includes(filter.trait)) {
      return false;
    }
    if (filter.special === "friend" && !unit.isFriendUnit) return false;
    if (filter.special === "growth" && !unit.growthKind) return false;
    if (filter.special === "mihoyo" && !isMihoyoUnit(unit.id)) return false;
    if (filter.special === "hidden" && !unit.shopRequiresTrait) return false;

    if (query) {
      const traitNames = unit.factions
        .map((fid) => TRAIT_MAP[fid]?.name ?? fid)
        .join(" ")
        .toLowerCase();
      const sigName = getSignatureWeaponForUnit(unit.id)?.name.toLowerCase() ?? "";
      const haystack =
        `${unit.id} ${unit.name} ${unit.skill.name} ${unit.skill.summary} ${traitNames} ${sigName}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  return [...list].sort((a, b) => {
    const aHidden = a.shopRequiresTrait ? 1 : 0;
    const bHidden = b.shopRequiresTrait ? 1 : 0;
    if (aHidden !== bHidden) return aHidden - bHidden;
    if (a.cost !== b.cost) return a.cost - b.cost;
    return a.name.localeCompare(b.name, "zh-Hans-CN");
  });
}

export function filterCodexTraits(params: {
  category?: TraitCategory | "all";
  search?: string;
}): TraitDefinition[] {
  const query = (params.search ?? "").trim().toLowerCase();
  return TRAIT_DEFINITIONS.filter((tr) => {
    if (params.category && params.category !== "all" && tr.category !== params.category) {
      return false;
    }
    if (query) {
      const tiersText = tr.tiers.map((t) => t.summary).join(" ");
      const haystack = `${tr.id} ${tr.name} ${tr.description} ${tiersText}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

export function getUnitsForTrait(traitId: TraitId): UnitDefinition[] {
  return UNIT_DEFINITIONS.filter((u) => u.factions.includes(traitId)).sort((a, b) => {
    const aHidden = a.shopRequiresTrait ? 1 : 0;
    const bHidden = b.shopRequiresTrait ? 1 : 0;
    if (aHidden !== bHidden) return aHidden - bHidden;
    if (a.cost !== b.cost) return a.cost - b.cost;
    return a.name.localeCompare(b.name, "zh-Hans-CN");
  });
}

export function getEmblemsForTrait(traitId: TraitId): EquipmentDefinition[] {
  return EQUIPMENT_DEFINITIONS.filter((eq) => eq.grantsFaction === traitId);
}

export function getSoulsForTrait(traitId: TraitId): RogueItemDefinition[] {
  return ROGUE_ITEM_DEFINITIONS.filter((item) => item.grantsTraitPoint === traitId);
}

export interface CraftOption {
  component: EquipmentDefinition;
  partner: EquipmentDefinition;
  result: EquipmentDefinition;
}

export function findCraftOptionsForComponent(componentId: string): CraftOption[] {
  const base = EQUIPMENT_MAP[componentId];
  if (!base || base.kind !== "component") return [];
  const options: CraftOption[] = [];
  for (const partnerId of COMPONENT_IDS) {
    const partner = EQUIPMENT_MAP[partnerId];
    const result = findEquipmentRecipe(componentId, partnerId);
    if (partner && result) {
      options.push({ component: base, partner, result });
    }
  }
  return options;
}

export type CodexEquipmentCategory =
  | "all"
  | "component"
  | "completed"
  | "emblem_crown"
  | "special"
  | "signature";

export function filterCodexEquipment(params: {
  category?: CodexEquipmentCategory;
  search?: string;
  componentId?: string | "all";
}): EquipmentDefinition[] {
  const query = (params.search ?? "").trim().toLowerCase();
  return EQUIPMENT_DEFINITIONS.filter((eq) => {
    if (params.category && params.category !== "all") {
      if (params.category === "emblem_crown") {
        if (eq.kind !== "emblem" && eq.kind !== "crown") return false;
      } else if (eq.kind !== params.category) {
        return false;
      }
    }
    if (params.componentId && params.componentId !== "all") {
      const hasComp =
        eq.id === params.componentId ||
        Boolean(eq.recipe && eq.recipe.includes(params.componentId));
      if (!hasComp) return false;
    }
    if (query) {
      const recipeNames = (eq.recipe ?? [])
        .map((id) => EQUIPMENT_MAP[id]?.name ?? id)
        .join(" ")
        .toLowerCase();
      const ownerName = eq.exclusiveUnitId
        ? (UNIT_DEFINITIONS.find((u) => u.id === eq.exclusiveUnitId)?.name ?? eq.exclusiveUnitId)
        : "";
      const traitName = eq.grantsFaction ? (TRAIT_MAP[eq.grantsFaction]?.name ?? "") : "";
      const haystack =
        `${eq.id} ${eq.name} ${eq.description} ${recipeNames} ${ownerName} ${traitName}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

export interface CodexItemFilter {
  trigger?: RogueItemTrigger | "all";
  rarity?: ItemRarity | "all";
  soulsOnly?: boolean;
  search?: string;
}

export function filterCodexItems(filter: CodexItemFilter): RogueItemDefinition[] {
  const query = (filter.search ?? "").trim().toLowerCase();
  return ROGUE_ITEM_DEFINITIONS.filter((item) => {
    if (filter.trigger && filter.trigger !== "all" && item.trigger !== filter.trigger) {
      return false;
    }
    if (filter.rarity && filter.rarity !== "all" && item.rarity !== filter.rarity) {
      return false;
    }
    if (filter.soulsOnly && !item.grantsTraitPoint) {
      return false;
    }
    if (query) {
      const traitName = item.grantsTraitPoint ? (TRAIT_MAP[item.grantsTraitPoint]?.name ?? "") : "";
      const haystack = `${item.id} ${item.name} ${item.description} ${traitName}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

export function formatStatModifierChips(stats: StatModifier): string[] {
  return modifierEntries(stats).map((entry) => entry.text);
}

export function formatEquipmentEffectBadge(
  effect: NonNullable<EquipmentDefinition["effect"]>,
): string {
  switch (effect.kind) {
    case "start_shield":
      return `开战获得 ${Math.round(effect.shieldPctMaxHp * 100)}% 最大生命值的护盾值 (${effect.durationSec}s)`;
    case "heal_on_attack":
      return `普攻回复 ${effect.flatHeal} 点生命值`;
    case "bonus_true_hit":
      return `普攻附带 ${effect.damage} 点真实伤害`;
    case "burn_on_hit":
      return `攻击灼烧（每秒 ${effect.dps} 点魔法伤害，持续 ${effect.durationSec} 秒）`;
    case "thorns":
      return `受击反伤 ${effect.damage} 点魔法伤害`;
    case "spell_amp_on_cast":
      return `施法叠加 +${effect.apGain} 法术强度`;
  }
}

export function getRogueItemKindSummary(item: RogueItemDefinition): string {
  if (item.grantsTraitPoint) {
    const tr = TRAIT_MAP[item.grantsTraitPoint];
    return `阵营之魂 · ${tr?.name ?? item.grantsTraitPoint} +1`;
  }
  if (item.runEffect?.grantEquipmentId) {
    const eq = EQUIPMENT_MAP[item.runEffect.grantEquipmentId];
    return `直赠装备 · ${eq?.name ?? item.runEffect.grantEquipmentId}`;
  }
  if (item.consumableEffect?.kind === "targeted_recruit") {
    return "定向招募 3 选 1";
  }
  return ITEM_TRIGGER_LABELS[item.trigger];
}
