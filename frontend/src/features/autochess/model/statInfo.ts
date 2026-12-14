import type { BaseUnitStats, StatModifier } from "../engine/types";

export type StatId = keyof BaseUnitStats | keyof StatModifier | "shield";
// Raw ratios (including penalties) become percentages only at the presentation boundary.
const health = "#70e1b4",
  magic = "#c19aff",
  power = "#ff9573",
  defense = "#96caff",
  energy = "#56d9f4",
  gold = "#ffc65c";
export const statInfo = {
  maxHp: ["生命", health, "最大生命值"],
  maxHpPct: ["生命", health, "最大生命值加成"],
  shield: ["护盾", defense, "优先抵消伤害"],
  ad: ["攻击力", power, "普通攻击及物理技能的基础强度"],
  adPct: ["攻击力", power, "攻击力加成"],
  ap: ["法强", magic, "法术技能的基础强度"],
  apPct: ["法强", magic, "法术强度加成"],
  attackSpeed: ["攻速", gold, "每秒攻击次数"],
  attackSpeedPct: ["攻速", gold, "攻击速度加成"],
  critChance: ["暴击", gold, "触发暴击的概率"],
  critDamage: ["暴伤", power, "暴击时的伤害倍率"],
  armor: ["护甲", defense, "抵御物理伤害"],
  armorPct: ["护甲", defense, "护甲加成"],
  mr: ["魔抗", magic, "抵御魔法伤害"],
  mrPct: ["魔抗", magic, "魔抗加成"],
  armorPenFlat: ["固穿", power, "固定物理穿透"],
  armorPenPct: ["物穿", power, "百分比物理穿透"],
  magicPenFlat: ["固法穿", magic, "固定法术穿透"],
  magicPenPct: ["法穿", magic, "百分比法术穿透"],
  tenacity: ["韧性", defense, "缩短受到的控制时间"],
  healShieldPower: ["治盾强度", health, "提高治疗与护盾效果"],
  range: ["射程", gold, "攻击距离（格）"],
  moveSpeed: ["移速", energy, "每秒移动格数"],
  moveSpeedPct: ["移速", energy, "移动速度加成"],
  startMana: ["初始法力", energy, "战斗开始时的法力"],
  maxMana: ["最大法力", energy, "施放主动技能所需法力"],
  manaPerAttack: ["攻击回蓝", energy, "普攻获得的法力"],
  manaOnHit: ["受击回蓝", energy, "受到攻击时获得的法力"],
  damageDealtPct: ["造成伤害", power, "造成伤害的增减比例"],
  damageTakenPct: ["受到伤害", defense, "负数表示减伤，正数表示易伤"],
} as const satisfies Record<StatId, readonly [string, string, string]>;

export function statValue(id: StatId, value: number, signed = false) {
  const ratio =
    id.endsWith("Pct") || ["critChance", "critDamage", "healShieldPower", "tenacity"].includes(id);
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
