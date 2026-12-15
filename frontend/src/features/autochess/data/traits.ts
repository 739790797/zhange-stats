import type {
  ClassTraitId,
  HighTraitId,
  MainFactionId,
  RoleId,
  TraitCategory,
  TraitDefinition,
  TraitId,
  UnitCost,
} from "@/features/autochess/engine/types";

export const MAIN_FACTION_IDS: readonly MainFactionId[] = [
  "gongan",
  "uesugi",
  "agent",
  "rhodes",
  "wol",
  "tarkov",
  "free_market",
  "mihoyo",
] as const;

export const CLASS_TRAIT_IDS: readonly ClassTraitId[] = [
  "guardian",
  "brawler",
  "vanguard",
  "sniper",
  "gunner",
  "arcanist",
  "shadow",
  "medic",
] as const;

export const HIGH_TRAIT_IDS: readonly HighTraitId[] = [
  "chief",
  "nightowl",
  "gacha",
  "mecha",
] as const;

export const ALL_TRAIT_IDS: readonly TraitId[] = [
  ...MAIN_FACTION_IDS,
  ...CLASS_TRAIT_IDS,
  ...HIGH_TRAIT_IDS,
] as const;

/** Backwards-compatible alias listing all 20 traits. */
export const ALL_FACTION_IDS: readonly TraitId[] = ALL_TRAIT_IDS;

export const TRAIT_CATEGORY_LABELS: Readonly<Record<TraitCategory, string>> = {
  faction: "核心阵营",
  class: "常规职业",
  high: "高阶特殊",
};

export const TRAIT_DEFINITIONS: readonly TraitDefinition[] = [
  // ========== 8 大核心主阵营 ==========
  {
    id: "gongan",
    name: "公安兄弟",
    category: "faction",
    color: "#38bdf8",
    description:
      "开战第 10 秒将敌方关键目标关进监狱（放逐：不可选中、不受伤、无法行动与回蓝、不受韧性影响；敌方仅剩囚犯时提前释放）。",
    tiers: [
      { count: 3, summary: "开战 10 秒后，关押造成伤害最高的敌方单位 4 秒" },
      { count: 5, summary: "关押持续时间提升至 6 秒" },
      { count: 7, summary: "同时关押造成伤害最高与承受伤害最高的 2 名敌人（重名顺延），持续 6 秒" },
    ],
  },
  {
    id: "uesugi",
    name: "上杉家族",
    category: "faction",
    color: "#f43f5e",
    description:
      "家族棋子阵亡时，距离最近的存活家族成员继承其当前攻击力、法术强度、护甲与魔法抗性（含滚雪球属性，不含最大生命值）。",
    tiers: [
      { count: 2, summary: "继承阵亡族人当前 30% 的攻击力、法术强度与护甲、魔法抗性" },
      { count: 4, summary: "继承比例升至 60%，且继承者立刻恢复 25% 最大生命值" },
      {
        count: 6,
        summary:
          "继承比例升至 85%，并接收阵亡者全部装备特效与次级属性（可突破 3 件上限，不重复叠加已继承的核心属性）",
      },
    ],
  },
  {
    id: "agent",
    name: "特工",
    category: "faction",
    color: "#f97316",
    description:
      "激活特工羁绊时，战斗中周期获得地图外战略支援，且商店解锁专属特工装备与隐藏特工棋子。",
    tiers: [
      {
        count: 2,
        summary:
          "脉冲扫描：每 10 秒标记敌方当前生命值最高目标，特工优先攻击标记目标且对其造成伤害 +20%",
      },
      {
        count: 4,
        summary: "镇爆泡沫：每 10 秒向敌方当前生命值最高目标喷射泡沫，禁锢 3 秒（受韧性影响）",
      },
      {
        count: 6,
        summary: "治疗蜂窝：每 10 秒为所有存活特工回复 10% 最大生命值",
      },
      {
        count: 8,
        summary: "全套战略支援触发间隔缩短至 5 秒",
      },
    ],
  },
  {
    id: "rhodes",
    name: "罗德岛",
    category: "faction",
    color: "#06b6d4",
    description: "为全体友军提供法力值循环与法术强度成长，高频施法可积蓄并引爆无来源源石爆发。",
    tiers: [
      { count: 2, summary: "全体友军 +15 初始法力值" },
      {
        count: 4,
        summary:
          "全体友军 +10% 攻击速度；友军施法后，为除自身外法力值最低的 1 名友军恢复 10 点法力值",
      },
      {
        count: 6,
        summary: "全体友军 +20% 法术强度；友军施法后自身 +6% 法术强度（最多叠加 5 层）",
      },
      {
        count: 8,
        summary:
          "全队每累计施放 5 次技能触发源石爆发，对全体敌人造成 125% 法术强度的魔法伤害（无伤害来源）",
      },
      {
        count: 10,
        summary: "全体友军 +30% 造成伤害，且源石爆发触发时额外恢复所有友军 15 点法力值",
      },
    ],
  },
  {
    id: "wol",
    name: "光之战士",
    category: "faction",
    color: "#eab308",
    description:
      "场上有光之战士时出现独立极限技槽（初始 20，每秒 +2，光战施法 +8）；满 100 自动释放全屏极限技（每场最多 1 次）。",
    tiers: [
      { count: 1, summary: "极限技 I：对所有敌人造成光之战士法术强度总和 150% 的魔法伤害" },
      {
        count: 4,
        summary: "极限技 II：造成伤害升至 200%，并为全体友军提供 20% 最大生命值的护盾值",
      },
      {
        count: 8,
        summary: "极限技 III：造成伤害升至 300%，并为全体友军提供 30% 最大生命值的护盾值",
      },
    ],
  },
  {
    id: "tarkov",
    name: "塔科夫",
    category: "faction",
    color: "#84cc16",
    description:
      "全副武装的搜刮战术：开战获得防弹插板护盾值，击杀敌人概率掉落战利品箱并在战后折算金币与散件装备。",
    tiers: [
      { count: 2, summary: "塔科夫开战获得 15% 最大生命值的护盾值；击杀敌人 35% 概率掉落战利品箱" },
      { count: 4, summary: "开战护盾值升至 28%，+15% 护甲穿透；战利品箱掉率 60%" },
      {
        count: 6,
        summary:
          "开战护盾值 40%、掉率 80%；每人每场首次致命伤触发【保险撤离】并回复 35% 最大生命值",
      },
      {
        count: 8,
        summary: "开战护盾值 55%、+25% 造成伤害、100% 掉箱，且战后保底额外获得 1 件散件装备",
      },
    ],
  },
  {
    id: "free_market",
    name: "自由市场",
    category: "faction",
    color: "#10b981",
    description:
      "商店解锁 6 支属性股票（最大生命值 / 护甲与魔法抗性 / 攻击力 / 法术强度 / 攻击速度 / 护甲穿透与法术穿透），持仓进入独立账户并按当前市值给全体友军提供属性加成（做空则承担属性下降）。胜负结算伤害驱动涨跌，羁绊失活时停盘冻结（仅可平仓卖出）。",
    tiers: [
      {
        count: 2,
        summary:
          "解锁股票交易：购买 6 支属性股票进入独立持仓账户，随股价为全体友军提供对应属性加成",
      },
      {
        count: 4,
        summary:
          "解锁 2 倍 / 3 倍杠杆交易：同步放大全队属性与金钱盈亏，净值跌破 10% 保证金触发强制平仓",
      },
      {
        count: 6,
        summary:
          "解锁做空交易（可叠加杠杆）：借股卖出，股价下跌获利、上涨亏损；持空单期间全体友军承担对应属性下降",
      },
    ],
  },
  {
    id: "mihoyo",
    name: "米卫兵",
    category: "faction",
    color: "#ec4899",
    description:
      "物理核心与命座专武体系（固定 7 棋子，8 羁绊需转职/羁绊之魂）。激活后商店解锁角色命座池与专武卡池（含保底），棋子与专武均可拖拽合并升至 +6 命。",
    tiers: [
      {
        count: 2,
        summary:
          "米卫兵绷住：米卫兵 +10% 护甲与魔法抗性，并用不可言说的手段提前洞悉下场敌人阵容与站位",
      },
      {
        count: 4,
        summary:
          "米卫兵急了：米卫兵 +10% 攻击力，选定 1 名【版本答案】额外 +20% 攻击力；其他米卫兵施法为其叠 1 层【孝】（每层 +4% 攻击力，上限 20 层）",
      },
      {
        count: 6,
        summary:
          "米卫兵爆典：【版本答案】普攻升级为强化普攻，对目标周围 1 格内敌人造成 50% 溅射伤害",
      },
      {
        count: 8,
        summary: "米卫兵乐了：商店角色命座池与专武卡池抽卡 100% 必定出货",
      },
    ],
  },

  // ========== 8 大常规职业（中羁绊） ==========
  {
    id: "guardian",
    name: "铁卫",
    category: "class",
    color: "#60a5fa",
    description: "重装前排防线，为铁卫棋子提供高额护甲、魔法抗性与最大生命值加成。",
    tiers: [
      { count: 2, summary: "铁卫 +20 护甲与魔法抗性、+12% 最大生命值" },
      { count: 4, summary: "铁卫 +45 护甲与魔法抗性、+24% 最大生命值" },
      { count: 6, summary: "铁卫 +80 护甲与魔法抗性、+38% 最大生命值" },
    ],
  },
  {
    id: "brawler",
    name: "狂战",
    category: "class",
    color: "#fb923c",
    description: "近身血战职业，提升攻击力并使普攻物理伤害附带生命偷取。",
    tiers: [
      { count: 2, summary: "狂战 +12% 攻击力，普攻附带 10% 生命偷取" },
      { count: 4, summary: "狂战 +25% 攻击力，普攻附带 18% 生命偷取" },
      { count: 6, summary: "狂战 +42% 攻击力，普攻附带 28% 生命偷取" },
    ],
  },
  {
    id: "vanguard",
    name: "强袭",
    category: "class",
    color: "#f59e0b",
    description: "高速突击先锋，开战获得额外初始法力值、移动速度与造成伤害加成。",
    tiers: [
      { count: 2, summary: "强袭 +15% 移动速度、+12% 造成伤害、+15 初始法力值" },
      { count: 4, summary: "强袭 +28% 移动速度、+24% 造成伤害、+30 初始法力值" },
      { count: 6, summary: "强袭 +45% 移动速度、+40% 造成伤害、+45 初始法力值" },
    ],
  },
  {
    id: "sniper",
    name: "狙击",
    category: "class",
    color: "#fde047",
    description: "超远攻击范围精确射手，距离目标越远造成的伤害越高。",
    tiers: [
      { count: 2, summary: "狙击 +0.6 攻击范围，每相距 1 格 +5% 造成伤害" },
      { count: 4, summary: "狙击 +1.2 攻击范围，每相距 1 格 +9% 造成伤害" },
      { count: 6, summary: "狙击 +2.0 攻击范围，每相距 1 格 +14% 造成伤害" },
    ],
  },
  {
    id: "gunner",
    name: "神射",
    category: "class",
    color: "#fbbf24",
    description: "高频火力压制，大幅提升攻击速度并每 4 次普攻追加一次额外连射。",
    tiers: [
      { count: 2, summary: "神射 +15% 攻击速度，每第 4 次普攻追加 60% 攻击力的物理伤害弹幕" },
      { count: 4, summary: "神射 +30% 攻击速度，每第 4 次普攻追加 90% 攻击力的物理伤害弹幕" },
      { count: 6, summary: "神射 +55% 攻击速度，每第 4 次普攻追加 130% 攻击力的物理伤害弹幕" },
    ],
  },
  {
    id: "arcanist",
    name: "秘术",
    category: "class",
    color: "#a855f7",
    description: "奥术施法专家，提升法术强度与法术穿透。",
    tiers: [
      { count: 2, summary: "秘术 +20% 法术强度、+15% 法术穿透" },
      { count: 4, summary: "秘术 +45% 法术强度、+28% 法术穿透" },
      { count: 6, summary: "秘术 +80% 法术强度、+45% 法术穿透" },
    ],
  },
  {
    id: "shadow",
    name: "影刃",
    category: "class",
    color: "#e11d48",
    description: "潜行后排刺杀，巨幅提高暴击率与暴击伤害。",
    tiers: [
      { count: 2, summary: "影刃 +15% 暴击率、+25% 暴击伤害" },
      { count: 4, summary: "影刃 +30% 暴击率、+55% 暴击伤害" },
      { count: 6, summary: "影刃 +50% 暴击率、+95% 暴击伤害" },
    ],
  },
  {
    id: "medic",
    name: "支援",
    category: "class",
    color: "#2dd4bf",
    description: "团队续航保障，提升治疗与护盾强度并每 4 秒为生命值最低的友军回复生命值。",
    tiers: [
      {
        count: 2,
        summary: "支援 +20% 治疗与护盾强度；每 4 秒为生命值最低的友军回复 8% 最大生命值",
      },
      {
        count: 4,
        summary: "支援 +45% 治疗与护盾强度；每 4 秒为生命值最低的友军回复 14% 最大生命值",
      },
      {
        count: 6,
        summary: "支援 +80% 治疗与护盾强度；每 4 秒为生命值最低的友军回复 22% 最大生命值",
      },
    ],
  },

  // ========== 4 大高阶/特殊职业（小羁绊，4～5 费为主，通宵战神含 3 费旅行者特例） ==========
  {
    id: "chief",
    name: "群主威压",
    category: "high",
    color: "#facc15",
    description: "来自群管理层的绝对气场：削弱敌方全员造成伤害并提升我方全员韧性。",
    tiers: [
      { count: 1, summary: "敌方全体造成伤害 -10%，我方全体韧性 +15%" },
      { count: 2, summary: "敌方全体造成伤害 -18%，我方全体韧性 +30%" },
      { count: 3, summary: "敌方全体造成伤害 -28%，我方全体韧性 +45%" },
    ],
  },
  {
    id: "nightowl",
    name: "通宵战神",
    category: "high",
    color: "#818cf8",
    description: "越夜越精神：战斗每经过 4 秒叠层提升造成伤害与攻击速度（狂暴阶段增幅翻倍）。",
    tiers: [
      { count: 1, summary: "通宵战神每 4 秒 +6% 造成伤害与攻击速度（最多 10 层）" },
      { count: 2, summary: "通宵战神每 4 秒 +12% 造成伤害与攻击速度（最多 10 层）" },
      { count: 3, summary: "通宵战神每 4 秒 +20% 造成伤害与攻击速度（最多 10 层）" },
    ],
  },
  {
    id: "gacha",
    name: "欧皇赌狗",
    category: "high",
    color: "#f472b6",
    description: "幸运拉满：战后触发免费刷新/金币彩蛋，战斗中普攻暴击与技能有概率打出 1.5 倍大奖。",
    tiers: [
      { count: 1, summary: "战后 50% 获 1 次免费刷新；欧皇棋子 25% 概率触发 1.5 倍大奖伤害" },
      { count: 2, summary: "战后必得 1 次免费刷新与 2 金币；50% 概率触发 1.5 倍大奖伤害" },
      { count: 3, summary: "战后必得 2 次免费刷新与 4 金币（30% 掉散件）；85% 概率 1.5 倍大奖" },
    ],
  },
  {
    id: "mecha",
    name: "机械飞升",
    category: "high",
    color: "#22d3ee",
    description: "强化机械义体并开战召唤一台自主作战的【机甲炮台】投入前线协同射击。",
    tiers: [
      {
        count: 1,
        summary: "机械棋子 +20 护甲与魔法抗性、+15% 攻击速度，开战召唤【机甲炮台 Mk.I】",
      },
      {
        count: 2,
        summary: "机械棋子 +40 护甲与魔法抗性、+30% 攻击速度，开战召唤强化【机甲炮台 Mk.II】",
      },
      {
        count: 3,
        summary: "机械棋子 +70 护甲与魔法抗性、+50% 攻击速度，开战召唤终极【机甲炮台 Mk.III】",
      },
    ],
  },
] as const;

export const TRAIT_MAP: Readonly<Record<TraitId, TraitDefinition>> = Object.fromEntries(
  TRAIT_DEFINITIONS.map((t) => [t.id, t]),
) as Readonly<Record<TraitId, TraitDefinition>>;

export interface RoleVisualMeta {
  id: RoleId;
  label: string;
  shortLabel: string;
  shape: "shield" | "square" | "triangle" | "diamond" | "pentagon" | "circle";
  manaOnHit: boolean;
  color: string;
}

export const ROLE_META: Readonly<Record<RoleId, RoleVisualMeta>> = {
  tank: {
    id: "tank",
    label: "坦克",
    shortLabel: "坦",
    shape: "shield",
    manaOnHit: true,
    color: "#60a5fa",
  },
  warrior: {
    id: "warrior",
    label: "战士",
    shortLabel: "战",
    shape: "square",
    manaOnHit: true,
    color: "#f97316",
  },
  marksman: {
    id: "marksman",
    label: "射手",
    shortLabel: "射",
    shape: "triangle",
    manaOnHit: false,
    color: "#eab308",
  },
  mage: {
    id: "mage",
    label: "法师",
    shortLabel: "法",
    shape: "diamond",
    manaOnHit: false,
    color: "#a855f7",
  },
  assassin: {
    id: "assassin",
    label: "刺客",
    shortLabel: "刺",
    shape: "pentagon",
    manaOnHit: false,
    color: "#f43f5e",
  },
  support: {
    id: "support",
    label: "辅助",
    shortLabel: "辅",
    shape: "circle",
    manaOnHit: false,
    color: "#2dd4bf",
  },
};

export const COST_COLORS: Readonly<Record<UnitCost, string>> = {
  1: "#94a3b8",
  2: "#22c55e",
  3: "#3b82f6",
  4: "#a855f7",
  5: "#f59e0b",
};

export function getActiveTraitTier(trait: TraitId, count: number): number {
  const def = TRAIT_MAP[trait];
  if (!def) return 0;
  let best = 0;
  for (const tier of def.tiers) {
    if (count >= tier.count) best = tier.count;
  }
  return best;
}
