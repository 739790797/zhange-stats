import type { EquipmentDefinition, StatModifier } from "@/features/autochess/engine/types";

export const COMPONENT_IDS = ["sword", "rod", "bow", "vest", "cloak", "belt", "spatula"] as const;
export type ComponentId = (typeof COMPONENT_IDS)[number];

export const MAX_CONSTELLATION = 6;

export interface ParsedEquipmentToken {
  baseId: string;
  constellation: number;
}

/** Parses equipment tokens like "sig_kaibao" (c=0) or "sig_kaibao+4" (c=4). */
export function parseEquipmentToken(token: string): ParsedEquipmentToken {
  const plusIdx = token.lastIndexOf("+");
  if (plusIdx > 0) {
    const num = Number(token.slice(plusIdx + 1));
    if (Number.isInteger(num) && num >= 1 && num <= MAX_CONSTELLATION) {
      return { baseId: token.slice(0, plusIdx), constellation: num };
    }
  }
  return { baseId: token, constellation: 0 };
}

export function formatEquipmentToken(baseId: string, constellation = 0): string {
  const clamped = Math.max(0, Math.min(MAX_CONSTELLATION, Math.floor(constellation)));
  return clamped > 0 ? `${baseId}+${clamped}` : baseId;
}

/**
 * Cumulative combat stat modifier for a Mihoyo unit OR signature weapon constellation (+1..+6):
 * +1: +10% 最大生命值
 * +2: +20% 攻击力
 * +3: +30% 攻击速度
 * +4: +40% 攻击力 (cumulative +60% 攻击力)
 * +5: +50% 韧性
 * +6: +60% victory economy income (handled in runManager round settlement)
 */
export function getConstellationStatModifier(constellation: number): StatModifier {
  const c = Math.max(0, Math.min(MAX_CONSTELLATION, Math.floor(constellation)));
  if (c <= 0) return {};
  const mod: StatModifier = {};
  if (c >= 1) mod.maxHpPct = 0.1;
  if (c >= 2) mod.adPct = 0.2;
  if (c >= 3) mod.attackSpeedPct = 0.3;
  if (c >= 4) mod.adPct = (mod.adPct ?? 0) + 0.4;
  if (c >= 5) mod.tenacity = 0.5;
  return mod;
}

export const CONSTELLATION_TIER_LABELS: readonly string[] = [
  "+1 命：+10% 最大生命值",
  "+2 命：+20% 攻击力",
  "+3 命：+30% 攻击速度",
  "+4 命：+40% 攻击力",
  "+5 命：+50% 韧性",
  "+6 命：获胜时 +60% 经济收益",
] as const;

export const EQUIPMENT_DEFINITIONS: readonly EquipmentDefinition[] = [
  // 6 base components + 1 spatula
  {
    id: "sword",
    name: "暴风大剑",
    kind: "component",
    cost: 3,
    description: "+15 攻击力",
    stats: { ad: 15 },
  },
  {
    id: "rod",
    name: "无用大棒",
    kind: "component",
    cost: 3,
    description: "+15 法术强度",
    stats: { ap: 15 },
  },
  {
    id: "bow",
    name: "反曲之弓",
    kind: "component",
    cost: 3,
    description: "+15% 攻击速度",
    stats: { attackSpeedPct: 0.15 },
  },
  {
    id: "vest",
    name: "锁子甲",
    kind: "component",
    cost: 3,
    description: "+20 护甲",
    stats: { armor: 20 },
  },
  {
    id: "cloak",
    name: "负极斗篷",
    kind: "component",
    cost: 3,
    description: "+20 魔法抗性",
    stats: { mr: 20 },
  },
  {
    id: "belt",
    name: "巨人腰带",
    kind: "component",
    cost: 3,
    description: "+160 生命值",
    stats: { maxHp: 160 },
  },
  {
    id: "spatula",
    name: "金铲铲",
    kind: "component",
    cost: 6,
    description: "与任意散件合成转职/冠冕大件（双铲 +1 人口上限）",
    stats: {},
  },

  // 21 component + component recipes (C(6,2) + 6 = 21)
  {
    id: "deathblade",
    name: "死亡之刃",
    kind: "completed",
    cost: 6,
    recipe: ["sword", "sword"],
    description: "+45 攻击力，+10% 造成伤害",
    stats: { ad: 45, damageDealtPct: 0.1 },
  },
  {
    id: "gunblade",
    name: "海克斯科技枪",
    kind: "completed",
    cost: 6,
    recipe: ["sword", "rod"],
    description: "+22 攻击力，+22 法术强度，普攻回复 28 点生命值",
    stats: { ad: 22, ap: 22, healShieldPower: 0.1 },
    effect: { kind: "heal_on_attack", flatHeal: 28 },
  },
  {
    id: "giant_slayer",
    name: "巨人杀手",
    kind: "completed",
    cost: 6,
    recipe: ["sword", "bow"],
    description: "+25 攻击力，+20% 攻击速度，+18% 护甲穿透",
    stats: { ad: 25, attackSpeedPct: 0.2, armorPenPct: 0.18 },
  },
  {
    id: "edge_of_night",
    name: "守护战刃",
    kind: "completed",
    cost: 6,
    recipe: ["sword", "vest"],
    description: "+22 攻击力，+30 护甲，开战获得 20% 最大生命值的护盾值",
    stats: { ad: 22, armor: 30 },
    effect: { kind: "start_shield", shieldPctMaxHp: 0.2, durationSec: 8 },
  },
  {
    id: "bloodthirster",
    name: "饮血剑",
    kind: "completed",
    cost: 6,
    recipe: ["sword", "cloak"],
    description: "+25 攻击力，+25 魔法抗性，普攻回复 36 点生命值",
    stats: { ad: 25, mr: 25 },
    effect: { kind: "heal_on_attack", flatHeal: 36 },
  },
  {
    id: "steraks_gage",
    name: "斯特拉克的挑战护手",
    kind: "completed",
    cost: 6,
    recipe: ["sword", "belt"],
    description: "+25 攻击力，+260 最大生命值，+15% 韧性",
    stats: { ad: 25, maxHp: 260, tenacity: 0.15 },
  },
  {
    id: "rabadons_cap",
    name: "灭世者的死亡之帽",
    kind: "completed",
    cost: 6,
    recipe: ["rod", "rod"],
    description: "+55 法术强度，+15% 造成伤害",
    stats: { ap: 55, damageDealtPct: 0.15 },
  },
  {
    id: "guinsoos_blade",
    name: "鬼索的狂暴之刃",
    kind: "completed",
    cost: 6,
    recipe: ["rod", "bow"],
    description: "+20 法术强度，+30% 攻击速度，施法额外 +12 法术强度",
    stats: { ap: 20, attackSpeedPct: 0.3 },
    effect: { kind: "spell_amp_on_cast", apGain: 12 },
  },
  {
    id: "locket_plate",
    name: "钢铁烈阳护盾",
    kind: "completed",
    cost: 6,
    recipe: ["rod", "vest"],
    description: "+22 法术强度，+30 护甲，+18% 治疗与护盾强度，开战获得护盾值",
    stats: { ap: 22, armor: 30, healShieldPower: 0.18 },
    effect: { kind: "start_shield", shieldPctMaxHp: 0.24, durationSec: 10 },
  },
  {
    id: "ionic_spark",
    name: "离子火花",
    kind: "completed",
    cost: 6,
    recipe: ["rod", "cloak"],
    description: "+25 法术强度，+30 魔法抗性，+25% 法术穿透",
    stats: { ap: 25, mr: 30, magicPenPct: 0.25 },
  },
  {
    id: "morellonomicon",
    name: "莫雷洛秘典",
    kind: "completed",
    cost: 6,
    recipe: ["rod", "belt"],
    description: "+25 法术强度，+240 最大生命值，攻击附带灼烧（每秒 24 点魔法伤害，4 秒）",
    stats: { ap: 25, maxHp: 240 },
    effect: { kind: "burn_on_hit", dps: 24, durationSec: 4 },
  },
  {
    id: "rapid_firecannon",
    name: "疾射火炮",
    kind: "completed",
    cost: 6,
    recipe: ["bow", "bow"],
    description: "+45% 攻击速度，+1 攻击范围，+15% 暴击率",
    stats: { attackSpeedPct: 0.45, range: 1, critChance: 0.15 },
  },
  {
    id: "titans_resolve",
    name: "泰坦的坚决",
    kind: "completed",
    cost: 6,
    recipe: ["bow", "vest"],
    description: "+20% 攻击速度，+30 护甲，+15 攻击力，+15% 韧性",
    stats: { attackSpeedPct: 0.2, armor: 30, ad: 15, tenacity: 0.15 },
  },
  {
    id: "runaans_bolt",
    name: "飓风破甲弩",
    kind: "completed",
    cost: 6,
    recipe: ["bow", "cloak"],
    description: "+25% 攻击速度，+25 魔法抗性，普攻附带 26 点真实伤害",
    stats: { attackSpeedPct: 0.25, mr: 25 },
    effect: { kind: "bonus_true_hit", damage: 26 },
  },
  {
    id: "nashors_belt",
    name: "纳什狂战束带",
    kind: "completed",
    cost: 6,
    recipe: ["bow", "belt"],
    description: "+25% 攻击速度，+240 最大生命值，+20 法术强度",
    stats: { attackSpeedPct: 0.25, maxHp: 240, ap: 20 },
  },
  {
    id: "bramble_vest",
    name: "棘刺背心",
    kind: "completed",
    cost: 6,
    recipe: ["vest", "vest"],
    description: "+60 护甲，+120 最大生命值，受击反弹 32 点魔法伤害",
    stats: { armor: 60, maxHp: 120 },
    effect: { kind: "thorns", damage: 32 },
  },
  {
    id: "gargoyle_plate",
    name: "石像鬼板甲",
    kind: "completed",
    cost: 6,
    recipe: ["vest", "cloak"],
    description: "+38 护甲，+38 魔法抗性，+20% 韧性",
    stats: { armor: 38, mr: 38, tenacity: 0.2 },
  },
  {
    id: "sunfire_cape",
    name: "日炎斗篷",
    kind: "completed",
    cost: 6,
    recipe: ["vest", "belt"],
    description: "+32 护甲，+280 最大生命值，攻击附带灼烧（每秒 22 点魔法伤害，4 秒）",
    stats: { armor: 32, maxHp: 280 },
    effect: { kind: "burn_on_hit", dps: 22, durationSec: 4 },
  },
  {
    id: "dragons_claw",
    name: "巨龙之爪",
    kind: "completed",
    cost: 6,
    recipe: ["cloak", "cloak"],
    description: "+65 魔法抗性，+25% 韧性，-8% 受到伤害",
    stats: { mr: 65, tenacity: 0.25, damageTakenPct: -0.08 },
  },
  {
    id: "spirit_visage",
    name: "振奋盔甲",
    kind: "completed",
    cost: 6,
    recipe: ["cloak", "belt"],
    description: "+30 魔法抗性，+260 最大生命值，+30% 治疗与护盾强度",
    stats: { mr: 30, maxHp: 260, healShieldPower: 0.3 },
  },
  {
    id: "warmogs_armor",
    name: "狂徒铠甲",
    kind: "completed",
    cost: 6,
    recipe: ["belt", "belt"],
    description: "+520 最大生命值，+8% 最大生命值加成",
    stats: { maxHp: 520, maxHpPct: 0.08 },
  },

  // Spatula emblems & Tactician's Crown
  {
    id: "gongan_emblem",
    name: "公安兄弟警徽",
    kind: "emblem",
    cost: 9,
    recipe: ["spatula", "vest"],
    grantsFaction: "gongan",
    description: "携带者获得【公安兄弟】阵营羁绊，+25 护甲，+120 最大生命值",
    stats: { armor: 25, maxHp: 120 },
  },
  {
    id: "uesugi_emblem",
    name: "上杉家族家纹",
    kind: "emblem",
    cost: 9,
    recipe: ["spatula", "sword"],
    grantsFaction: "uesugi",
    description: "携带者获得【上杉家族】阵营羁绊，+22 攻击力，+10% 攻击速度",
    stats: { ad: 22, attackSpeedPct: 0.1 },
  },
  {
    id: "rhodes_emblem",
    name: "罗德岛干员证",
    kind: "emblem",
    cost: 9,
    recipe: ["spatula", "rod"],
    grantsFaction: "rhodes",
    description: "携带者获得【罗德岛】阵营羁绊，+28 法术强度，+10 初始法力值",
    stats: { ap: 28, startMana: 10 },
  },
  {
    id: "agent_emblem",
    name: "国土战略局腕表",
    kind: "emblem",
    cost: 9,
    recipe: ["spatula", "bow"],
    grantsFaction: "agent",
    description: "携带者获得【特工】阵营羁绊，+25% 攻击速度，+15% 暴击率",
    stats: { attackSpeedPct: 0.25, critChance: 0.15 },
  },
  {
    id: "wol_emblem",
    name: "光之水晶",
    kind: "emblem",
    cost: 9,
    recipe: ["spatula", "cloak"],
    grantsFaction: "wol",
    description: "携带者获得【光之战士】阵营羁绊，+25 法术强度，+30 魔法抗性",
    stats: { ap: 25, mr: 30 },
  },
  {
    id: "tarkov_emblem",
    name: "塔科夫搜刮袖标",
    kind: "emblem",
    cost: 9,
    recipe: ["spatula", "belt"],
    grantsFaction: "tarkov",
    description: "携带者获得【塔科夫】阵营羁绊，+240 最大生命值，+15% 护甲穿透",
    stats: { maxHp: 240, armorPenPct: 0.15 },
  },
  {
    id: "free_market_emblem",
    name: "华尔街席位证",
    kind: "emblem",
    cost: 9,
    grantsFaction: "free_market",
    description:
      "携带者获得【自由市场】阵营羁绊，+200 最大生命值，+25% 攻击速度，+20 护甲与魔法抗性",
    stats: { maxHp: 200, attackSpeedPct: 0.25, armor: 20, mr: 20 },
  },
  {
    id: "mihoyo_emblem",
    name: "原石纠缠之缘",
    kind: "emblem",
    cost: 9,
    grantsFaction: "mihoyo",
    description: "携带者获得【米卫兵】阵营羁绊，+30 攻击力，+15% 暴击率（可用于解锁 8 米卫兵）",
    stats: { ad: 30, critChance: 0.15 },
  },
  {
    id: "tactician_crown",
    name: "金铲铲冠冕",
    kind: "crown",
    cost: 12,
    recipe: ["spatula", "spatula"],
    bonusPopulation: 1,
    description: "上场人口上限 +1（装备在场上棋子或背包中均可在备战期生效）",
    stats: { maxHp: 120, ad: 12, ap: 12 },
  },

  // Agent-exclusive special equipment (unlocked in shop when Agent trait is active)
  {
    id: "shd_exo_rifle",
    name: "奇特突击步枪·圣艾尔摩",
    kind: "special",
    cost: 8,
    shopRequiresTrait: "agent",
    description: "【特工专属】+42 攻击力，+30% 攻击速度，+20% 护甲穿透，普攻附带 24 点真实伤害",
    stats: { ad: 42, attackSpeedPct: 0.3, armorPenPct: 0.2 },
    effect: { kind: "bonus_true_hit", damage: 24 },
  },
  {
    id: "shd_memento_pack",
    name: "奇特背包·追悼",
    kind: "special",
    cost: 8,
    shopRequiresTrait: "agent",
    description:
      "【特工专属】+360 最大生命值，+32 攻击力，+32 法术强度，+30 护甲与魔法抗性，开战获得 25% 最大生命值的护盾值",
    stats: { maxHp: 360, ad: 32, ap: 32, armor: 30, mr: 30 },
    effect: { kind: "start_shield", shieldPctMaxHp: 0.25, durationSec: 12 },
  },
  {
    id: "shd_capacitor",
    name: "奇特电容步枪",
    kind: "special",
    cost: 8,
    shopRequiresTrait: "agent",
    description:
      "【特工专属】+55 法术强度，+25% 攻击速度，+25% 法术穿透，每次施法额外 +18 法术强度",
    stats: { ap: 55, attackSpeedPct: 0.25, magicPenPct: 0.25 },
    effect: { kind: "spell_amp_on_cast", apGain: 18 },
  },
  {
    id: "shd_watch_core",
    name: "特工核心模块",
    kind: "special",
    cost: 9,
    shopRequiresTrait: "agent",
    grantsFaction: "agent",
    description:
      "【特工专属】携带者获得【特工】羁绊，+25 攻击力，+25 法术强度，+25% 攻击速度，+180 最大生命值",
    stats: { ad: 25, ap: 25, attackSpeedPct: 0.25, maxHp: 180 },
  },

  // ========== 7 件米卫兵专属武器（专武，1 对 1 绑定，支持 +1~+6 命座合并） ==========
  {
    id: "sig_traveler",
    name: "专武·无锋重刃",
    kind: "signature",
    cost: 6,
    exclusiveUnitId: "mihoyo_traveler",
    description:
      "【社管专武】+28 攻击力、+180 最大生命值、+15% 攻击速度；同名专武拖拽合并提升 +1~+6 命座",
    stats: { ad: 28, maxHp: 180, attackSpeedPct: 0.15 },
  },
  {
    id: "sig_geo_guard",
    name: "专武·贯虹岩枪",
    kind: "signature",
    cost: 6,
    exclusiveUnitId: "mihoyo_geo_guard",
    description:
      "【岩盾护法专武】+320 最大生命值、+30 护甲与魔法抗性、+22 攻击力，开战获得 22% 最大生命值的护盾值；可合并至 +6 命",
    stats: { maxHp: 320, armor: 30, mr: 30, ad: 22 },
    effect: { kind: "start_shield", shieldPctMaxHp: 0.22, durationSec: 10 },
  },
  {
    id: "sig_quick_archer",
    name: "专武·阿莫斯长弓",
    kind: "signature",
    cost: 6,
    exclusiveUnitId: "mihoyo_quick_archer",
    description:
      "【速射弓手专武】+32 攻击力、+25% 攻击速度、+0.8 攻击范围、+15% 暴击率；可合并至 +6 命",
    stats: { ad: 32, attackSpeedPct: 0.25, range: 0.8, critChance: 0.15 },
  },
  {
    id: "sig_fangkuairen",
    name: "专武·夜隙",
    kind: "signature",
    cost: 9,
    exclusiveUnitId: "fangkuairen",
    description:
      "【方块人专武】+55 攻击力、+25% 攻击速度、+25% 暴击率、+40% 暴击伤害，普攻附带 30 点真实伤害；可合并至 +6 命",
    stats: { ad: 55, attackSpeedPct: 0.25, critChance: 0.25, critDamage: 0.4 },
    effect: { kind: "bonus_true_hit", damage: 30 },
  },
  {
    id: "sig_xiaolang",
    name: "专武·冬极白星弓",
    kind: "signature",
    cost: 7,
    exclusiveUnitId: "xiaolang",
    description:
      "【小浪专武】+36 攻击力、+30% 攻击速度、+20% 暴击率、+20% 护甲穿透；可合并至 +6 命",
    stats: { ad: 36, attackSpeedPct: 0.3, critChance: 0.2, armorPenPct: 0.2 },
  },
  {
    id: "sig_kaibao",
    name: "专武·狼的末路",
    kind: "signature",
    cost: 8,
    exclusiveUnitId: "kaibao",
    description: "【凯宝专武】+48 攻击力、+15% 攻击力、+220 最大生命值、+15% 韧性；可合并至 +6 命",
    stats: { ad: 48, adPct: 0.15, maxHp: 220, tenacity: 0.15 },
  },
  {
    id: "sig_archon",
    name: "专武·版本答案大剑",
    kind: "signature",
    cost: 7,
    exclusiveUnitId: "mihoyo_archon",
    description:
      "【旅行者专武】+38 攻击力、+25 护甲、+35% 暴击伤害，普攻回复 32 点生命值；可合并至 +6 命",
    stats: { ad: 38, armor: 25, critDamage: 0.35 },
    effect: { kind: "heal_on_attack", flatHeal: 32 },
  },
] as const;

export const EQUIPMENT_MAP: Readonly<Record<string, EquipmentDefinition>> = Object.fromEntries(
  EQUIPMENT_DEFINITIONS.map((e) => [e.id, e]),
);

export const SIGNATURE_BY_UNIT_ID: Readonly<Record<string, EquipmentDefinition>> =
  Object.fromEntries(
    EQUIPMENT_DEFINITIONS.filter((e) => e.kind === "signature" && e.exclusiveUnitId).map((e) => [
      e.exclusiveUnitId!,
      e,
    ]),
  );

const RECIPE_LOOKUP: Record<string, EquipmentDefinition> = {};
for (const eq of EQUIPMENT_DEFINITIONS) {
  if (eq.recipe) {
    const key1 = `${eq.recipe[0]}+${eq.recipe[1]}`;
    const key2 = `${eq.recipe[1]}+${eq.recipe[0]}`;
    RECIPE_LOOKUP[key1] = eq;
    RECIPE_LOOKUP[key2] = eq;
  }
}

export function getEquipmentDef(token: string): EquipmentDefinition | undefined {
  const { baseId } = parseEquipmentToken(token);
  return EQUIPMENT_MAP[baseId];
}

export function getEquipmentDisplayName(token: string): string {
  const { baseId, constellation } = parseEquipmentToken(token);
  const name = EQUIPMENT_MAP[baseId]?.name ?? baseId;
  return constellation > 0 ? `${name}+${constellation}` : name;
}

export function getSignatureWeaponForUnit(unitId: string): EquipmentDefinition | undefined {
  return SIGNATURE_BY_UNIT_ID[unitId];
}

export function isSignatureEquipment(token: string): boolean {
  return getEquipmentDef(token)?.kind === "signature";
}

export function isComponentEquipment(token: string): boolean {
  return getEquipmentDef(token)?.kind === "component";
}

export function findEquipmentRecipe(idA: string, idB: string): EquipmentDefinition | undefined {
  const a = parseEquipmentToken(idA).baseId;
  const b = parseEquipmentToken(idB).baseId;
  return RECIPE_LOOKUP[`${a}+${b}`];
}

export interface EquipmentRecipeEntry {
  left: EquipmentDefinition;
  partner: EquipmentDefinition;
  result: EquipmentDefinition;
}

/**
 * Returns crafting recipes relevant to an equipment token:
 * - Components (and spatula): all 7 combinations with COMPONENT_IDS.
 * - Craftable completed / emblem / crown items: their [left] + [partner] = [result] recipe.
 * - Special / non-craftable emblems / signatures: empty array.
 */
export function getEquipmentRecipesForItem(token: string): EquipmentRecipeEntry[] {
  const { baseId } = parseEquipmentToken(token);
  const def = EQUIPMENT_MAP[baseId];
  if (!def) return [];

  if (def.kind === "component") {
    const entries: EquipmentRecipeEntry[] = [];
    for (const candidateId of COMPONENT_IDS) {
      const result = findEquipmentRecipe(baseId, candidateId);
      const partner = EQUIPMENT_MAP[candidateId];
      if (result && partner) {
        entries.push({ left: def, partner, result });
      }
    }
    return entries;
  }

  if (def.recipe) {
    const [aId, bId] = def.recipe;
    const left = EQUIPMENT_MAP[aId];
    const partner = EQUIPMENT_MAP[bId];
    if (left && partner) {
      return [{ left, partner, result: def }];
    }
  }

  return [];
}
