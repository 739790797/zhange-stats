import type {
  EquipmentDefinition,
  EquipmentEffectSpec,
  StatModifier,
} from "@/features/autochess/engine/types";

export const BASE_COMPONENT_IDS = [
  "sword",
  "bow",
  "rod",
  "tear",
  "vest",
  "cloak",
  "belt",
  "gloves",
] as const;
export type BaseComponentId = (typeof BASE_COMPONENT_IDS)[number];

export const COMPONENT_IDS = [...BASE_COMPONENT_IDS, "spatula"] as const;
export type ComponentId = (typeof COMPONENT_IDS)[number];

export function getEquipmentEffects(
  def: Pick<EquipmentDefinition, "effect" | "effects"> | undefined,
): EquipmentEffectSpec[] {
  if (!def) return [];
  const list: EquipmentEffectSpec[] = [];
  if (def.effect) list.push(def.effect);
  if (def.effects) list.push(...def.effects);
  return list;
}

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
  // 8 base components (all cost 3) + 1 spatula (cost 6)
  {
    id: "sword",
    name: "暴风大剑",
    kind: "component",
    cost: 3,
    description: "+15 攻击力",
    stats: { ad: 15 },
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
    id: "rod",
    name: "无用大棒",
    kind: "component",
    cost: 3,
    description: "+15 法术强度",
    stats: { ap: 15 },
  },
  {
    id: "tear",
    name: "女神之泪",
    kind: "component",
    cost: 3,
    description: "+15 初始法力值",
    stats: { startMana: 15 },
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
    description: "+160 最大生命值",
    stats: { maxHp: 160 },
  },
  {
    id: "gloves",
    name: "拳套",
    kind: "component",
    cost: 3,
    description: "+20% 暴击率",
    stats: { critChance: 0.2 },
  },
  {
    id: "spatula",
    name: "金铲铲",
    kind: "component",
    cost: 6,
    description: "与任意散件合成转职/冠冕大件（双铲 +1 人口上限）",
    stats: {},
  },

  // ========== 36 张常规合成大件（8 × 8 对称矩阵，全部 6 金币） ==========
  // 暴风大剑 支线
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
    id: "giant_slayer",
    name: "巨人杀手",
    kind: "completed",
    cost: 6,
    recipe: ["sword", "bow"],
    description: "+20 攻击力，+15% 攻击速度；对生命值高于 75% 的目标额外 +20% 造成伤害",
    stats: { ad: 20, attackSpeedPct: 0.15 },
    effect: { kind: "high_hp_dmg_amp", thresholdPct: 0.75, dmgAmp: 0.2 },
  },
  {
    id: "gunblade",
    name: "海克斯科技枪刃",
    kind: "completed",
    cost: 6,
    recipe: ["sword", "rod"],
    description: "+22 攻击力，+22 法术强度，+15% 全能吸血，+15% 治疗与护盾强度，普攻额外回复 25 点生命值",
    stats: { ad: 22, ap: 22, omnivamp: 0.15, healShieldPower: 0.15 },
    effect: { kind: "heal_on_attack", flatHeal: 25 },
  },
  {
    id: "spear_of_shojin",
    name: "朔极之矛",
    kind: "completed",
    cost: 6,
    recipe: ["sword", "tear"],
    description: "+18 攻击力，+15 法术强度，+15 初始法力值，每次普攻额外回复 5 点法力值",
    stats: { ad: 18, ap: 15, startMana: 15 },
    effect: { kind: "mana_on_attack", extraMana: 5 },
  },
  {
    id: "edge_of_night",
    name: "夜之锋刃",
    kind: "completed",
    cost: 6,
    recipe: ["sword", "vest"],
    description:
      "+22 攻击力，+25 护甲；生命值首次降至 60% 以下时净化负面状态、进入 1.5 秒不可选中并获得 25% 最大生命值的护盾值",
    stats: { ad: 22, armor: 25 },
    effect: {
      kind: "threshold_shield",
      hpThresholdPct: 0.6,
      shieldPctMaxHp: 0.25,
      shieldDurationSec: 5,
      untargetableSec: 1.5,
      cleanse: true,
    },
  },
  {
    id: "bloodthirster",
    name: "饮血剑",
    kind: "completed",
    cost: 6,
    recipe: ["sword", "cloak"],
    description: "+20 攻击力，+20 魔法抗性，+20% 全能吸血；生命值首次低于 40% 时获得 25% 最大生命值的护盾值",
    stats: { ad: 20, mr: 20, omnivamp: 0.2 },
    effect: {
      kind: "threshold_shield",
      hpThresholdPct: 0.4,
      shieldPctMaxHp: 0.25,
      shieldDurationSec: 5,
    },
  },
  {
    id: "steraks_gage",
    name: "斯特拉克的挑战护手",
    kind: "completed",
    cost: 6,
    recipe: ["sword", "belt"],
    description: "+20 攻击力，+220 最大生命值；生命值首次降至 60% 以下时获得 35% 最大生命值的护盾值并提升 +35% 攻击力",
    stats: { ad: 20, maxHp: 220 },
    effect: {
      kind: "threshold_shield",
      hpThresholdPct: 0.6,
      shieldPctMaxHp: 0.35,
      shieldDurationSec: 6,
      adPct: 0.35,
    },
  },
  {
    id: "infinity_edge",
    name: "无尽之刃",
    kind: "completed",
    cost: 6,
    recipe: ["sword", "gloves"],
    description: "+35 攻击力，+35% 暴击率；携带者技能可以触发暴击，若技能原本即可暴击则额外 +10% 暴击伤害",
    stats: { ad: 35, critChance: 0.35 },
    effect: { kind: "spell_crit", critDmgIfAlreadyCrit: 0.1 },
  },

  // 反曲之弓 支线
  {
    id: "red_buff",
    name: "红霸符",
    kind: "completed",
    cost: 6,
    recipe: ["bow", "bow"],
    description: "+45% 攻击速度，+8% 造成伤害；攻击附加灼烧（每秒 1.5% 目标最大生命值的魔法伤害，重伤 33%，持续 5 秒）",
    stats: { attackSpeedPct: 0.45, damageDealtPct: 0.08 },
    effect: { kind: "burn_on_hit", dps: 0, pctMaxHpPerSec: 0.015, woundPct: 0.33, durationSec: 5 },
  },
  {
    id: "guinsoos_blade",
    name: "鬼索的狂暴之刃",
    kind: "completed",
    cost: 6,
    recipe: ["bow", "rod"],
    description: "+20% 攻击速度，+20 法术强度；每次普攻永久叠加 +6% 攻击速度直到战斗结束",
    stats: { attackSpeedPct: 0.2, ap: 20 },
    effect: { kind: "stacking_as_on_attack", asPct: 0.06 },
  },
  {
    id: "void_staff",
    name: "虚空之杖",
    kind: "completed",
    cost: 6,
    recipe: ["bow", "tear"],
    description: "+20% 攻击速度，+20 法术强度，+15 初始法力值；攻击对目标施加 30% 魔法抗性削减（持续 5 秒）",
    stats: { attackSpeedPct: 0.2, ap: 20, startMana: 15 },
    effect: { kind: "sunder_on_hit", damageType: "magic", shredPct: 0.3, durationSec: 5 },
  },
  {
    id: "titans_resolve",
    name: "泰坦的坚决",
    kind: "completed",
    cost: 6,
    recipe: ["bow", "vest"],
    description: "+20% 攻击速度，+25 护甲；攻击叠加 +2% 攻击力与 +2 法术强度（上限 25 层），满层额外 +20 护甲与魔法抗性",
    stats: { attackSpeedPct: 0.2, armor: 25 },
    effect: {
      kind: "stacking_ad_on_attack",
      adPct: 0.02,
      apPerStack: 2,
      maxStacks: 25,
      maxStackArmor: 20,
      maxStackMr: 20,
    },
  },
  {
    id: "krakens_fury",
    name: "海妖之怒",
    kind: "completed",
    cost: 6,
    recipe: ["bow", "cloak"],
    description: "+25% 攻击速度，+20 魔法抗性，+15 攻击力；每次普攻叠加 +3.5% 攻击力（上限 20 层）",
    stats: { attackSpeedPct: 0.25, mr: 20, ad: 15 },
    effect: { kind: "stacking_ad_on_attack", adPct: 0.035, maxStacks: 20 },
  },
  {
    id: "nashors_tooth",
    name: "纳什之牙",
    kind: "completed",
    cost: 6,
    recipe: ["bow", "belt"],
    description: "+20% 攻击速度，+220 最大生命值，+25 法术强度；每次施放技能获得 +45% 攻击速度，持续 5 秒",
    stats: { attackSpeedPct: 0.2, maxHp: 220, ap: 25 },
    effect: { kind: "on_cast_as", asPct: 0.45, durationSec: 5 },
  },
  {
    id: "last_whisper",
    name: "最后的轻语",
    kind: "completed",
    cost: 6,
    recipe: ["bow", "gloves"],
    description: "+25% 攻击速度，+20% 暴击率，+15 攻击力；攻击对目标施加 30% 护甲削减（持续 5 秒）",
    stats: { attackSpeedPct: 0.25, critChance: 0.2, ad: 15 },
    effect: { kind: "sunder_on_hit", damageType: "physical", shredPct: 0.3, durationSec: 5 },
  },

  // 无用大棒 支线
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
    id: "archangels_staff",
    name: "大天使之杖",
    kind: "completed",
    cost: 6,
    recipe: ["rod", "tear"],
    description: "+25 法术强度，+15 初始法力值；战斗中每 4 秒获得 +18 法术强度",
    stats: { ap: 25, startMana: 15 },
    effect: { kind: "periodic_ap", intervalSec: 4, apGain: 18 },
  },
  {
    id: "crownguard",
    name: "冕卫",
    kind: "completed",
    cost: 6,
    recipe: ["rod", "vest"],
    description: "+25 法术强度，+25 护甲，+150 最大生命值；开战获得 25% 最大生命值的护盾值（8 秒），护盾结束后额外 +20 法术强度",
    stats: { ap: 25, armor: 25, maxHp: 150 },
    effect: { kind: "start_shield", shieldPctMaxHp: 0.25, durationSec: 8, postShieldAp: 20 },
  },
  {
    id: "ionic_spark",
    name: "离子火花",
    kind: "completed",
    cost: 6,
    recipe: ["rod", "cloak"],
    description: "+25 法术强度，+30 魔法抗性，+180 最大生命值；削减周围 2.5 格内敌人 30% 魔法抗性",
    stats: { ap: 25, mr: 30, maxHp: 180 },
    effect: { kind: "aura_shred", radius: 2.5, magicShredPct: 0.3 },
  },
  {
    id: "morellonomicon",
    name: "莫雷洛秘典",
    kind: "completed",
    cost: 6,
    recipe: ["rod", "belt"],
    description: "+25 法术强度，+240 最大生命值，+10% 攻击速度；攻击附加灼烧（每秒 24 点 + 1.5% 最大生命值的魔法伤害，重伤 33%，持续 5 秒）",
    stats: { ap: 25, maxHp: 240, attackSpeedPct: 0.1 },
    effect: { kind: "burn_on_hit", dps: 24, pctMaxHpPerSec: 0.015, woundPct: 0.33, durationSec: 5 },
  },
  {
    id: "jeweled_gauntlet",
    name: "珠光护手",
    kind: "completed",
    cost: 6,
    recipe: ["rod", "gloves"],
    description: "+35 法术强度，+35% 暴击率；携带者技能可以触发暴击，若技能原本即可暴击则额外 +10% 暴击伤害",
    stats: { ap: 35, critChance: 0.35 },
    effect: { kind: "spell_crit", critDmgIfAlreadyCrit: 0.1 },
  },

  // 女神之泪 支线
  {
    id: "blue_buff",
    name: "蓝霸符",
    kind: "completed",
    cost: 6,
    recipe: ["tear", "tear"],
    description: "+35 初始法力值，+15 攻击力，+15 法术强度；每次施放技能后返还 15 点法力值",
    stats: { startMana: 35, ad: 15, ap: 15 },
    effect: { kind: "mana_refund_on_cast", mana: 15 },
  },
  {
    id: "protectors_vow",
    name: "凛冬之临",
    kind: "completed",
    cost: 6,
    recipe: ["tear", "vest"],
    description: "+20 初始法力值，+25 护甲；生命值首次低于 40% 时回复 15 点法力值并获得 25% 最大生命值的护盾值与 +25 护甲与魔法抗性",
    stats: { startMana: 20, armor: 25 },
    effect: {
      kind: "threshold_shield",
      hpThresholdPct: 0.4,
      shieldPctMaxHp: 0.25,
      shieldDurationSec: 5,
      armor: 25,
      mr: 25,
      bonusMana: 15,
    },
  },
  {
    id: "adaptive_helm",
    name: "适应性头盔",
    kind: "completed",
    cost: 6,
    recipe: ["tear", "cloak"],
    description: "+15 初始法力值，+25 魔法抗性；站在前两排时 +35 护甲与魔法抗性并每次受击额外回复 2 点法力值；站在后三排时 +25 法术强度与 +15% 攻击速度",
    stats: { startMana: 15, mr: 25 },
    effect: { kind: "adaptive_helm" },
  },
  {
    id: "spirit_visage",
    name: "振奋盔甲",
    kind: "completed",
    cost: 6,
    recipe: ["tear", "belt"],
    description: "+15 初始法力值，+280 最大生命值，+30% 治疗与护盾强度；每秒回复 2.5% 最大生命值",
    stats: { startMana: 15, maxHp: 280, healShieldPower: 0.3 },
    effect: { kind: "regen_pct_max_hp", pctPerInterval: 0.025, intervalSec: 1 },
  },
  {
    id: "hand_of_justice",
    name: "正义之手",
    kind: "completed",
    cost: 6,
    recipe: ["tear", "gloves"],
    description: "+15 初始法力值，+20% 暴击率，+15 攻击力，+15 法术强度，+12% 全能吸血；生命值高于 50% 时攻击力与法术强度效果翻倍，低于 50% 时全能吸血效果翻倍",
    stats: { startMana: 15, critChance: 0.2, ad: 15, ap: 15, omnivamp: 0.12 },
    effect: { kind: "hand_of_justice" },
  },

  // 锁子甲 支线
  {
    id: "bramble_vest",
    name: "棘刺背心",
    kind: "completed",
    cost: 6,
    recipe: ["vest", "vest"],
    description: "+55 护甲，+120 最大生命值，减少 25% 受到的暴击伤害，受击反弹 32 点魔法伤害",
    stats: { armor: 55, maxHp: 120 },
    effect: { kind: "thorns", damage: 32, critDmgReductionPct: 0.25 },
  },
  {
    id: "gargoyle_plate",
    name: "石像鬼石板甲",
    kind: "completed",
    cost: 6,
    recipe: ["vest", "cloak"],
    description: "+30 护甲，+30 魔法抗性，+15% 韧性；每多一名敌方棋子以自身为目标额外 +10 护甲与魔法抗性",
    stats: { armor: 30, mr: 30, tenacity: 0.15 },
    effect: { kind: "armor_mr_per_attacker", resistPerTarget: 10 },
  },
  {
    id: "sunfire_cape",
    name: "日炎斗篷",
    kind: "completed",
    cost: 6,
    recipe: ["vest", "belt"],
    description: "+30 护甲，+280 最大生命值；灼烧周围敌人（每秒 22 点 + 1.5% 最大生命值的魔法伤害，重伤 33%，持续 4 秒）",
    stats: { armor: 30, maxHp: 280 },
    effect: { kind: "burn_on_hit", dps: 22, pctMaxHpPerSec: 0.015, woundPct: 0.33, durationSec: 4 },
  },
  {
    id: "steadfast_heart",
    name: "坚定之心",
    kind: "completed",
    cost: 6,
    recipe: ["vest", "gloves"],
    description: "+25 护甲，+20% 暴击率，+200 最大生命值；减免 8% 受到伤害，生命值高于 50% 时减伤提高至 15%",
    stats: { armor: 25, critChance: 0.2, maxHp: 200 },
    effect: {
      kind: "healthy_dmg_reduction",
      hpThresholdPct: 0.5,
      baseReductionPct: 0.08,
      healthyReductionPct: 0.15,
    },
  },

  // 负极斗篷 支线
  {
    id: "dragons_claw",
    name: "巨龙之爪",
    kind: "completed",
    cost: 6,
    recipe: ["cloak", "cloak"],
    description: "+65 魔法抗性，+25% 韧性，-8% 受到伤害；每 2 秒回复 2.5% 最大生命值",
    stats: { mr: 65, tenacity: 0.25, damageTakenPct: -0.08 },
    effect: { kind: "regen_pct_max_hp", pctPerInterval: 0.025, intervalSec: 2 },
  },
  {
    id: "evenshroud",
    name: "薄暮法袍",
    kind: "completed",
    cost: 6,
    recipe: ["cloak", "belt"],
    description: "+30 魔法抗性，+260 最大生命值；开战前 10 秒 +20 护甲与魔法抗性，并削减周围 2.5 格内敌人 30% 护甲",
    stats: { mr: 30, maxHp: 260 },
    effect: {
      kind: "aura_shred",
      radius: 2.5,
      armorShredPct: 0.3,
      armor: 20,
      mr: 20,
      bonusDurationSec: 10,
    },
  },
  {
    id: "quicksilver",
    name: "水银",
    kind: "completed",
    cost: 6,
    recipe: ["cloak", "gloves"],
    description: "+25 魔法抗性，+20% 暴击率，+20% 攻击速度，+25% 韧性；开战 15 秒内免疫控制并每 2 秒叠加 +3% 攻击速度",
    stats: { mr: 25, critChance: 0.2, attackSpeedPct: 0.2, tenacity: 0.25 },
    effect: { kind: "cc_immune", durationSec: 15, periodicAsIntervalSec: 2, periodicAsPct: 0.03 },
  },

  // 巨人腰带 支线
  {
    id: "warmogs_armor",
    name: "狂徒铠甲",
    kind: "completed",
    cost: 6,
    recipe: ["belt", "belt"],
    description: "+520 最大生命值，+8% 最大生命值加成",
    stats: { maxHp: 520, maxHpPct: 0.08 },
  },
  {
    id: "strikers_flail",
    name: "强袭者的链枷",
    kind: "completed",
    cost: 6,
    recipe: ["belt", "gloves"],
    description: "+240 最大生命值，+20% 暴击率，+15% 攻击速度，+10% 造成伤害；每次暴击叠加 +5% 造成伤害（持续 5 秒，上限 4 层）",
    stats: { maxHp: 240, critChance: 0.2, attackSpeedPct: 0.15, damageDealtPct: 0.1 },
    effect: { kind: "amp_on_crit", dmgPct: 0.05, durationSec: 5, maxStacks: 4 },
  },

  // 拳套 支线
  {
    id: "thiefs_gloves",
    name: "窃贼手套",
    kind: "completed",
    cost: 6,
    recipe: ["gloves", "gloves"],
    occupiesAllSlots: true,
    description: "+20% 暴击率，+200 最大生命值；占据全部 3 个装备格，每回合临时随机提供 2 件成装效果",
    stats: { critChance: 0.2, maxHp: 200 },
    effect: { kind: "thiefs_gloves" },
  },

  // Spatula emblems & Tactician's Crown (8+1 = 9)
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
    recipe: ["spatula", "tear"],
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
    recipe: ["spatula", "gloves"],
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

export const STANDARD_COMPLETED_EQUIPMENT_IDS: readonly string[] = EQUIPMENT_DEFINITIONS.filter(
  (e) => e.kind === "completed",
).map((e) => e.id);

export const THIEFS_GLOVES_ELIGIBLE_IDS: readonly string[] =
  STANDARD_COMPLETED_EQUIPMENT_IDS.filter((id) => id !== "thiefs_gloves");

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
