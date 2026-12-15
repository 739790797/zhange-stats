import type { BaseUnitStats, StatModifier } from "../engine/types";

export type StatId = keyof BaseUnitStats | keyof StatModifier | "shield";
export type DamageKind = "physical" | "magic" | "true" | "heal" | "shield";

// LoL dark-theme semantic color palette (matching LoL tooltip stat & damage conventions)
// Raw ratios (including penalties) become percentages only at the presentation boundary.
const health = "#4ade80",
  magic = "#c084fc",
  power = "#fb923c",
  armorColor = "#f59e0b",
  defense = "#38bdf8",
  gold = "#facc15",
  tenacityColor = "#93c5fd",
  trueDamage = "#f1f5f9";

export const statInfo = {
  maxHp: ["最大生命值", health, "最大生命值"],
  maxHpPct: ["最大生命值", health, "最大生命值加成"],
  shield: ["护盾值", defense, "优先抵消伤害"],
  ad: ["攻击力", power, "普通攻击及物理技能的基础强度"],
  adPct: ["攻击力", power, "攻击力加成"],
  ap: ["法术强度", magic, "法术技能的基础强度"],
  apPct: ["法术强度", magic, "法术强度加成"],
  attackSpeed: ["攻击速度", gold, "每秒攻击次数"],
  attackSpeedPct: ["攻击速度", gold, "攻击速度加成"],
  critChance: ["暴击率", gold, "触发暴击的概率"],
  critDamage: ["暴击伤害", gold, "暴击时的伤害倍率"],
  armor: ["护甲", armorColor, "抵御物理伤害"],
  armorPct: ["护甲", armorColor, "护甲加成"],
  mr: ["魔法抗性", defense, "抵御魔法伤害"],
  mrPct: ["魔法抗性", defense, "魔法抗性加成"],
  armorPenFlat: ["固定护甲穿透", power, "固定物理穿透"],
  armorPenPct: ["护甲穿透", power, "百分比物理穿透"],
  magicPenFlat: ["固定法术穿透", magic, "固定法术穿透"],
  magicPenPct: ["法术穿透", magic, "百分比法术穿透"],
  tenacity: ["韧性", tenacityColor, "缩短受到的控制时间"],
  healShieldPower: ["治疗与护盾强度", health, "提高治疗与护盾效果"],
  lifesteal: ["生命偷取", health, "普通攻击造成的伤害按比例回复自身生命值"],
  omnivamp: ["全能吸血", magic, "普攻与技能造成的伤害按比例回复自身生命值"],
  range: ["攻击范围", gold, "可命中的最远目标距离（格）"],
  moveSpeed: ["移动速度", defense, "每秒移动格数"],
  moveSpeedPct: ["移动速度", defense, "移动速度加成"],
  startMana: ["初始法力值", defense, "战斗开始时的法力值"],
  maxMana: ["最大法力值", defense, "施放主动技能所需法力值"],
  manaPerAttack: ["攻击回蓝", defense, "普攻获得的法力值"],
  manaOnHit: ["受击回蓝", defense, "受到攻击时获得的法力值"],
  damageDealtPct: ["造成伤害", power, "造成伤害的增减比例"],
  damageTakenPct: ["受到伤害", defense, "负数表示减伤，正数表示易伤"],
} as const satisfies Record<StatId, readonly [string, string, string]>;

export const damageInfo = {
  physical: ["物理伤害", power],
  magic: ["魔法伤害", defense],
  true: ["真实伤害", trueDamage],
  heal: ["治疗", health],
  shield: ["护盾值", defense],
} as const satisfies Record<DamageKind, readonly [string, string]>;

export function statValue(id: StatId, value: number, signed = false) {
  const ratio =
    id.endsWith("Pct") ||
    ["critChance", "critDamage", "healShieldPower", "tenacity", "lifesteal", "omnivamp"].includes(
      id,
    );
  const number = Number((ratio ? value * 100 : value).toFixed(2));
  return `${signed && number > 0 ? "+" : ""}${number}${ratio ? "%" : id === "attackSpeed" ? "/s" : ""}`;
}
export type DisplayModifiers = Partial<Record<keyof StatModifier, number | null>>;
export function modifierEntries(stats: DisplayModifiers) {
  return (Object.keys(statInfo) as StatId[]).flatMap((id) => {
    const value = stats[id as keyof StatModifier];
    return value ? [{ id, text: `${statValue(id, value, true)} ${statInfo[id][0]}` }] : [];
  });
}
