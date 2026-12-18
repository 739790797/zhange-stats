import { getEquipmentDef } from "@/features/autochess/data/equipment";
import { MAIN_FACTION_IDS } from "@/features/autochess/data/traits";
import { DeterministicRng } from "@/features/autochess/engine/rng";
import type {
  BattleResult,
  ItemRarity,
  MainFactionId,
  MapNodeKind,
  RogueItemDefinition,
  ShopNodeOffer,
  TraitId,
} from "@/features/autochess/engine/types";

export const RARITY_META: Readonly<Record<ItemRarity, { label: string; color: string }>> = {
  common: { label: "普通", color: "#94a3b8" },
  rare: { label: "稀有", color: "#38bdf8" },
  epic: { label: "史诗", color: "#c084fc" },
  legendary: { label: "传说", color: "#f59e0b" },
};

export const ROGUE_ITEM_DEFINITIONS: readonly RogueItemDefinition[] = [
  // ========== 普通（Common）==========
  {
    id: "pigeon_fund",
    name: "战鸽理财基金",
    rarity: "common",
    trigger: "passive",
    unique: false,
    cost: 4,
    description: "利息上限 +2（常规 +5 → +7，可叠加）",
    runEffect: { interestCapDelta: 2 },
  },
  {
    id: "late_night_ramen",
    name: "深夜拉面馆",
    rarity: "common",
    trigger: "passive",
    unique: false,
    cost: 4,
    description: "全体友军 +120 最大生命值（可叠加）",
    teamStats: { maxHp: 120 },
  },
  {
    id: "voice_channel_hype",
    name: "耳机",
    rarity: "common",
    trigger: "passive",
    unique: false,
    cost: 4,
    description: "全体友军 +10% 攻击速度（可叠加）",
    teamStats: { attackSpeedPct: 0.1 },
  },
  {
    id: "keyboard_warrior_aura",
    name: "键盘",
    rarity: "common",
    trigger: "passive",
    unique: false,
    cost: 4,
    description: "全体友军 +10% 攻击力（可叠加）",
    teamStats: { adPct: 0.1 },
  },
  {
    id: "red_envelope",
    name: "红包",
    rarity: "common",
    trigger: "passive",
    unique: false,
    cost: 4,
    description: "战斗获胜时额外 +2 金币（计入基础胜场金币，可叠加）",
    runEffect: { winBonusGold: 2 },
  },
  {
    id: "shield_brooch",
    name: "护盾胸针",
    rarity: "common",
    trigger: "passive",
    unique: false,
    cost: 4,
    description: "开战时全体友军获得 20% 最大生命值的护盾值（持续 8 秒，可叠加）",
    combatEffect: { kind: "start_shield", shieldPctMaxHp: 0.2, durationSec: 8 },
  },
  {
    id: "focus_lens",
    name: "聚能透镜",
    rarity: "common",
    trigger: "passive",
    unique: false,
    cost: 4,
    description: "全体友军 +5% 暴击率（可叠加）",
    teamStats: { critChance: 0.05 },
  },
  {
    id: "first_aid_spray",
    name: "急救喷雾",
    rarity: "common",
    trigger: "passive",
    unique: false,
    cost: 4,
    description: "全体友军 +10% 治疗与护盾强度（可叠加）",
    teamStats: { healShieldPower: 0.1 },
  },
  {
    id: "emergency_medkit",
    name: "能量饮料",
    rarity: "common",
    trigger: "consumable",
    unique: false,
    cost: 4,
    description: "【主动使用】恢复玩家 15 点生命值",
    consumableEffect: { kind: "heal_player", amount: 15 },
  },
  {
    id: "quick_cash_bag",
    name: "备用金",
    rarity: "common",
    trigger: "consumable",
    unique: true,
    cost: 4,
    description:
      "【主动使用】拆开获得 5 金币（持有期间每经过 1 个战斗或非战斗回合，拆开可获得的金币数 +1）",
    consumableEffect: { kind: "grant_gold", amount: 5, perTurnBonus: 1 },
  },
  {
    id: "boot_camp_manual",
    name: "速成上分手册",
    rarity: "common",
    trigger: "consumable",
    unique: false,
    cost: 4,
    description: "【主动使用】获得 8 点经验值",
    consumableEffect: { kind: "grant_xp", amount: 8 },
  },

  // ========== 稀有（Rare）==========
  {
    id: "rookie_training_camp",
    name: "萌新特训营",
    rarity: "rare",
    trigger: "passive",
    unique: false,
    cost: 6,
    description: "场上费用低于 3 费的友军棋子 +200 最大生命值（可叠加）",
    combatEffect: { kind: "rookie_camp", maxCostExclusive: 3, maxHpBonus: 200 },
  },
  {
    id: "steel_nerve_shield",
    name: "大心脏护符",
    rarity: "rare",
    trigger: "passive",
    unique: true,
    cost: 6,
    description:
      "玩家最大生命值上限 +20 并立刻恢复 20 点生命值；战斗失败导致游戏结束时，恢复 50% 玩家最大生命值并碎裂（每局仅触发一次）",
    runEffect: { maxHpDelta: 20, healHp: 20, lethalRevivePct: 0.5 },
  },
  {
    id: "coupon_vip",
    name: "小卖部熟客卡",
    rarity: "rare",
    trigger: "passive",
    unique: false,
    cost: 5,
    description: "每回合获得 1 次免费刷新商店机会（可叠加）",
    runEffect: { freeRefreshPerRound: 1 },
  },
  {
    id: "xp_scroll",
    name: "通宵冲分卷轴",
    rarity: "rare",
    trigger: "passive",
    unique: true,
    cost: 5,
    description: "每次在商店购买经验值时额外 +1 经验值",
    runEffect: { xpBuyBonus: 1 },
  },
  {
    id: "crowbar",
    name: "撬棍",
    rarity: "rare",
    trigger: "passive",
    unique: false,
    cost: 5,
    description: "全体友军对当前生命值高于 75% 的敌人 +20% 造成伤害（可叠加）",
    combatEffect: { kind: "high_hp_dmg_amp", thresholdPct: 0.75, dmgAmp: 0.2 },
  },
  {
    id: "will_o_wisp",
    name: "鬼火",
    rarity: "rare",
    trigger: "passive",
    unique: false,
    cost: 5,
    description:
      "敌方棋子阵亡时，对其周围 1.5 格内敌人造成该阵亡棋子 12% 最大生命值的魔法伤害（可叠加）",
    combatEffect: { kind: "will_o_wisp", radius: 1.5, pctMaxHp: 0.12 },
  },
  {
    id: "piggy_bank",
    name: "小猪存钱罐",
    rarity: "rare",
    trigger: "passive",
    unique: true,
    cost: 6,
    description: "每持有 10 金币，全体友军 +2% 造成伤害（最多计 100 金币，即 +20%）",
    combatEffect: { kind: "piggy_bank", dmgPer10Gold: 0.02, maxDmgPct: 0.2 },
  },
  {
    id: "supply_crate",
    name: "随机散件空投",
    rarity: "rare",
    trigger: "instant",
    unique: false,
    cost: 5,
    description: "获取即刻发放 4 件随机基础散件装备",
    runEffect: { grantRandomComponent: 4 },
  },
  {
    id: "overclock_espresso",
    name: "超频冰美式",
    rarity: "rare",
    trigger: "consumable",
    unique: false,
    cost: 5,
    description: "【主动使用】仅下一场战斗全体友军 +25% 攻击速度、+20% 造成伤害（可叠加使用）",
    consumableEffect: {
      kind: "next_battle_buff",
      stats: { attackSpeedPct: 0.25, damageDealtPct: 0.2 },
    },
  },

  // ========== 史诗（Epic）==========
  {
    id: "crit_dice",
    name: "暴击骰子",
    rarity: "epic",
    trigger: "consumable",
    unique: false,
    cost: 8,
    description:
      "【主动使用】指定一名友方棋子（含备战席），本局永久 +20% 暴击率、+50% 暴击伤害（合星与合并时继承）",
    consumableEffect: {
      kind: "apply_unit_buff",
      buffs: { critChance: 0.2, critDamage: 0.5 },
      allowBench: true,
    },
  },
  {
    id: "armor_shred_directive",
    name: "穿针引线",
    rarity: "epic",
    trigger: "consumable",
    unique: false,
    cost: 8,
    description:
      "【主动使用】指定一名友方棋子（含备战席），本局永久 +20% 护甲穿透、+20% 法术穿透（合星与合并时继承）",
    consumableEffect: {
      kind: "apply_unit_buff",
      buffs: { armorPenPct: 0.2, magicPenPct: 0.2 },
      allowBench: true,
    },
  },
  {
    id: "iron_discipline",
    name: "铁血防线",
    rarity: "epic",
    trigger: "consumable",
    unique: false,
    cost: 8,
    description:
      "【主动使用】绑定一名友方棋子（含备战席，本局永久并随合星/合并继承）；每次开战使当时周围 8 格内友军（含自身）+20 护甲与魔法抗性",
    consumableEffect: {
      kind: "apply_unit_buff",
      buffs: { ironDiscipline: 1 },
      allowBench: true,
    },
  },
  {
    id: "glass_cannon",
    name: "玻璃大炮",
    rarity: "epic",
    trigger: "consumable",
    unique: true,
    cost: 6,
    description:
      "【主动使用】指定一名友方棋子（含备战席），本局永久 +50% 攻击力与 +50% 法术强度，同时 -50% 最大生命值（合星与合并时继承）",
    consumableEffect: {
      kind: "apply_unit_buff",
      buffs: { adPct: 0.5, apPct: 0.5, maxHpPct: -0.5 },
      allowBench: true,
    },
  },
  {
    id: "forge_voucher",
    name: "铁匠铺兑换券",
    rarity: "epic",
    trigger: "consumable",
    unique: false,
    cost: 7,
    description: "【主动使用】从全部 36 件常规合成大件中自选 1 件放入装备背包",
    consumableEffect: { kind: "open_forge" },
  },
  {
    id: "recruit_order_free_market",
    name: "保险",
    rarity: "epic",
    trigger: "passive",
    unique: true,
    cost: 7,
    description: "战斗失败时，免除一次自由市场指数下跌并在结算后碎裂（每局仅触发一次）",
    runEffect: { preventFreeMarketDropOnce: true },
  },

  // ========== 传说（Legendary）==========
  {
    id: "extra_seat_pass",
    name: "开黑加座通行证",
    rarity: "legendary",
    trigger: "passive",
    unique: true,
    cost: 12,
    description: "永久 +1 上场人口上限，全体友军 +8% 造成伤害",
    runEffect: { populationCapDelta: 1 },
    teamStats: { damageDealtPct: 0.08 },
  },
  {
    id: "golden_pigeon_statue",
    name: "黄金雕像",
    rarity: "legendary",
    trigger: "passive",
    unique: true,
    cost: 12,
    description: "每回合额外 +3 金币、利息上限 +3",
    runEffect: { roundBonusGold: 3, interestCapDelta: 3 },
  },
  {
    id: "recruit_order_mihoyo",
    name: "限定角色邀请函",
    rarity: "legendary",
    trigger: "passive",
    unique: true,
    cost: 11,
    description: "场上的所有【米卫兵】棋子视为额外 +1 命座（上限 +6 命）",
    runEffect: { mihoyoVirtualConstellation: 1 },
  },
  {
    id: "black_card",
    name: "黑卡",
    rarity: "legendary",
    trigger: "passive",
    unique: true,
    cost: 11,
    description: "刷新棋子商店或装备商店费用永久减 1 金币（最低 1 金币）",
    runEffect: { shopRefreshDiscount: 1 },
  },
  {
    id: "promotion_letter",
    name: "高级调度函",
    rarity: "legendary",
    trigger: "consumable",
    unique: true,
    cost: 12,
    description:
      "【主动使用】指定一名非召唤友方棋子（含备战席），在备战席生成 1 名该棋子的 1★ 复制体（不占用卡池数量）",
    consumableEffect: { kind: "duplicate_unit" },
  },

  // ========== 8 大核心主阵营「羁绊之魂」常驻遗物（首领战利品，全部独特） ==========
  {
    id: "soul_gongan",
    name: "公安编制之魂",
    rarity: "epic",
    trigger: "passive",
    unique: true,
    cost: 9,
    grantsTraitPoint: "gongan",
    description: "【羁绊之魂】我方【公安兄弟】羁绊计数永久 +1（不占装备槽）",
    teamStats: { armor: 10 },
  },
  {
    id: "soul_uesugi",
    name: "上杉血脉之魂",
    rarity: "epic",
    trigger: "passive",
    unique: true,
    cost: 9,
    grantsTraitPoint: "uesugi",
    description: "【羁绊之魂】我方【上杉家族】羁绊计数永久 +1（不占装备槽）",
    teamStats: { ad: 10 },
  },
  {
    id: "soul_agent",
    name: "国土战略局认证",
    rarity: "epic",
    trigger: "passive",
    unique: true,
    cost: 9,
    grantsTraitPoint: "agent",
    description: "【羁绊之魂】我方【特工】羁绊计数永久 +1（不占装备槽，可触发特工商店）",
    teamStats: { attackSpeedPct: 0.08 },
  },
  {
    id: "soul_rhodes",
    name: "罗德岛精英印记",
    rarity: "epic",
    trigger: "passive",
    unique: true,
    cost: 9,
    grantsTraitPoint: "rhodes",
    description: "【羁绊之魂】我方【罗德岛】羁绊计数永久 +1（不占装备槽）",
    teamStats: { ap: 12 },
  },
  {
    id: "soul_wol",
    name: "水晶传承之魂",
    rarity: "epic",
    trigger: "passive",
    unique: true,
    cost: 9,
    grantsTraitPoint: "wol",
    description: "【羁绊之魂】我方【光之战士】羁绊计数永久 +1（不占装备槽）",
    teamStats: { ap: 10, mr: 10 },
  },
  {
    id: "soul_tarkov",
    name: "塔科夫跑刀证",
    rarity: "epic",
    trigger: "passive",
    unique: true,
    cost: 9,
    grantsTraitPoint: "tarkov",
    description: "【羁绊之魂】我方【塔科夫】羁绊计数永久 +1（不占装备槽）",
    teamStats: { maxHp: 100 },
  },
  {
    id: "soul_free_market",
    name: "无形之手之魂",
    rarity: "epic",
    trigger: "passive",
    unique: true,
    cost: 9,
    grantsTraitPoint: "free_market",
    description: "【羁绊之魂】我方【自由市场】羁绊计数永久 +1（不占装备槽，可激活自由市场交易所）",
    teamStats: { attackSpeedPct: 0.08, armor: 8 },
  },
  {
    id: "soul_mihoyo",
    name: "648 大保底凭证",
    rarity: "legendary",
    trigger: "passive",
    unique: true,
    cost: 11,
    grantsTraitPoint: "mihoyo",
    description: "【羁绊之魂】我方【米卫兵】羁绊计数永久 +1（解锁 8 米卫兵必出货关键道具）",
    teamStats: { ad: 16 },
  },

  // Legendary emblem crates (首领战利品，全部独特)
  {
    id: "gongan_secret_warrant",
    name: "公安特批编制",
    rarity: "legendary",
    trigger: "instant",
    unique: true,
    cost: 11,
    description: "立刻获得 1 件【公安兄弟警徽】与 4 金币",
    runEffect: { grantEquipmentId: "gongan_emblem", goldGrant: 4 },
  },
  {
    id: "mihoyo_emblem_pack",
    name: "首充双倍大礼包",
    rarity: "legendary",
    trigger: "instant",
    unique: true,
    cost: 11,
    description: "立刻获得 1 件【原石纠缠之缘】（米卫兵转职）与 4 金币",
    runEffect: { grantEquipmentId: "mihoyo_emblem", goldGrant: 4 },
  },
  {
    id: "free_market_ipo_crate",
    name: "IPO 敲钟礼盒",
    rarity: "legendary",
    trigger: "instant",
    unique: true,
    cost: 11,
    description: "立刻获得 1 件【华尔街席位证】（自由市场转职）与 4 金币",
    runEffect: { grantEquipmentId: "free_market_emblem", goldGrant: 4 },
  },
] as const;

export const ROGUE_ITEM_MAP: Readonly<Record<string, RogueItemDefinition>> = Object.fromEntries(
  ROGUE_ITEM_DEFINITIONS.map((i) => [i.id, i]),
);

export function getRogueItemDef(id: string): RogueItemDefinition | undefined {
  return ROGUE_ITEM_MAP[id];
}

export function getMilestoneRarityPool(round: number): {
  label: string;
  allowed: readonly ItemRarity[];
} {
  if (round >= 20) return { label: "史诗 / 传说", allowed: ["epic", "legendary"] };
  if (round >= 15) return { label: "稀有 / 史诗 / 传说", allowed: ["rare", "epic", "legendary"] };
  return { label: "普通 / 稀有 / 史诗", allowed: ["common", "rare", "epic"] };
}

/**
 * Strictly the 11 trait-granting relics (8 faction souls + 3 emblem crates) reserved for Boss victories.
 * Non-boss items (including unique and stackable pool items) appear in regular rewards and Shop Node.
 */
export const BOSS_ONLY_TRAIT_ITEM_IDS: ReadonlySet<string> = new Set([
  "soul_gongan",
  "soul_uesugi",
  "soul_agent",
  "soul_rhodes",
  "soul_wol",
  "soul_tarkov",
  "soul_free_market",
  "soul_mihoyo",
  "gongan_secret_warrant",
  "mihoyo_emblem_pack",
  "free_market_ipo_crate",
]);

/** Hard per-run ownership caps: every item marked `unique: true` can be acquired at most once per run. */
export const UNIQUE_RELIC_CAPS: Readonly<Record<string, number>> = Object.fromEntries(
  ROGUE_ITEM_DEFINITIONS.filter((item) => item.unique).map((item) => [item.id, 1]),
);

/** Shop Node uses Scheme A: 4 Common / 3 Rare / 2 Epic / 1 Legendary across 10 tiles. */
export const SHOP_NODE_RARITY_QUOTA: readonly { rarity: ItemRarity; count: number }[] = [
  { rarity: "common", count: 4 },
  { rarity: "rare", count: 3 },
  { rarity: "epic", count: 2 },
  { rarity: "legendary", count: 1 },
] as const;

export function isBossOnlyTraitItem(itemId: string): boolean {
  return BOSS_ONLY_TRAIT_ITEM_IDS.has(itemId);
}

export function isRogueItemUnique(itemOrId: string | RogueItemDefinition): boolean {
  const def = typeof itemOrId === "string" ? ROGUE_ITEM_MAP[itemOrId] : itemOrId;
  return Boolean(def?.unique);
}

export function countOwnedItemCopies(ownedItemIds: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const id of ownedItemIds) {
    counts[id] = (counts[id] ?? 0) + 1;
  }
  return counts;
}

export function isItemUnderRunCap(
  itemId: string,
  ownedCounts: Readonly<Record<string, number>>,
): boolean {
  const cap = UNIQUE_RELIC_CAPS[itemId];
  if (cap === undefined) return true;
  return (ownedCounts[itemId] ?? 0) < cap;
}

export function getRogueItemAffinityFaction(item: RogueItemDefinition): MainFactionId | null {
  if (
    item.grantsTraitPoint &&
    (MAIN_FACTION_IDS as readonly string[]).includes(item.grantsTraitPoint)
  ) {
    return item.grantsTraitPoint as MainFactionId;
  }
  if (item.runEffect?.mihoyoVirtualConstellation) {
    return "mihoyo";
  }
  if (item.runEffect?.preventFreeMarketDropOnce) {
    return "free_market";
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

export function getRogueItemBoardAffinityMultiplier(
  item: RogueItemDefinition,
  boardTraitCounts: Partial<Readonly<Record<TraitId, number>>>,
  directBoost = 2.5,
): number {
  const affinityFaction = getRogueItemAffinityFaction(item);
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

export function getAvailableRogueItemPool(params: {
  includeBossOnly: boolean;
  ownedItemIds?: readonly string[];
  allowedRarities?: readonly ItemRarity[];
  ignoreNonPassCaps?: boolean;
}): RogueItemDefinition[] {
  const ownedCounts = countOwnedItemCopies(params.ownedItemIds ?? []);
  return ROGUE_ITEM_DEFINITIONS.filter((it) => {
    if (!params.includeBossOnly && BOSS_ONLY_TRAIT_ITEM_IDS.has(it.id)) return false;
    if (params.allowedRarities && !params.allowedRarities.includes(it.rarity)) return false;
    // Unique items never re-appear once acquired, even during fallback pool relaxation.
    if (it.unique && (ownedCounts[it.id] ?? 0) > 0) return false;
    if (isItemUnderRunCap(it.id, ownedCounts)) return true;
    return Boolean(params.ignoreNonPassCaps && !it.unique && it.id !== "extra_seat_pass");
  });
}

function weightedSampleDistinctItems(
  pool: readonly RogueItemDefinition[],
  count: number,
  getWeight: (item: RogueItemDefinition) => number,
  rng: DeterministicRng,
  prepickedIds?: ReadonlySet<string>,
): RogueItemDefinition[] {
  const remaining = pool.filter((it) => !prepickedIds?.has(it.id));
  const picked: RogueItemDefinition[] = [];
  while (picked.length < count && remaining.length > 0) {
    const weights = remaining.map((it) => Math.max(0, getWeight(it)));
    const total = weights.reduce((acc, w) => acc + w, 0);
    const idx = total > 0 ? rng.weightedIndex(weights) : rng.int(0, remaining.length - 1);
    picked.push(remaining[idx]);
    remaining.splice(idx, 1);
  }
  return picked;
}

export function rollPostBattleRogueItemOptions(params: {
  act: number;
  nodeKind: MapNodeKind;
  winner: BattleResult["winner"];
  ownedItemIds: readonly string[];
  boardTraitCounts: Partial<Readonly<Record<TraitId, number>>>;
  rng: DeterministicRng;
}): { rarityLabel: string; optionItemIds: string[] } {
  const { act, nodeKind, winner, ownedItemIds, boardTraitCounts, rng } = params;
  const isBossWin = nodeKind === "boss" && winner === "ally";
  const isWin = winner === "ally";

  if (isBossWin) {
    const bossEligible = getAvailableRogueItemPool({
      includeBossOnly: true,
      ownedItemIds,
      allowedRarities: ["epic", "legendary"],
    }).filter((it) => BOSS_ONLY_TRAIT_ITEM_IDS.has(it.id));

    const guaranteedBossItems = weightedSampleDistinctItems(
      bossEligible,
      2,
      (it) => getRogueItemBoardAffinityMultiplier(it, boardTraitCounts, 3.2),
      rng,
    );
    const chosenIds = new Set(guaranteedBossItems.map((it) => it.id));

    const remainderPool = getAvailableRogueItemPool({
      includeBossOnly: true,
      ownedItemIds,
      allowedRarities: ["rare", "epic", "legendary"],
    });
    const extraNeeded = Math.max(0, 3 - guaranteedBossItems.length);
    const rest = weightedSampleDistinctItems(
      remainderPool,
      extraNeeded,
      (it) => {
        const rarityW = it.rarity === "legendary" ? 45 : it.rarity === "epic" ? 45 : 10;
        const bossBoost = BOSS_ONLY_TRAIT_ITEM_IDS.has(it.id) ? 1.8 : 1;
        return rarityW * bossBoost * getRogueItemBoardAffinityMultiplier(it, boardTraitCounts, 2.8);
      },
      rng,
      chosenIds,
    );

    const combined = rng.shuffle([...guaranteedBossItems, ...rest]).slice(0, 3);
    return {
      rarityLabel: "首领战利品 · 含羁绊遗物",
      optionItemIds: combined.map((it) => it.id),
    };
  }

  let weightsByRarity: Record<ItemRarity, number>;
  let rarityLabel: string;

  if (isWin) {
    if (nodeKind === "battle_elite") {
      if (act <= 1) {
        weightsByRarity = { common: 18, rare: 50, epic: 28, legendary: 4 };
        rarityLabel = "精英胜方 · 稀有 / 史诗";
      } else if (act === 2) {
        weightsByRarity = { common: 8, rare: 40, epic: 42, legendary: 10 };
        rarityLabel = "精英胜方 · 高阶战利品";
      } else {
        weightsByRarity = { common: 4, rare: 28, epic: 46, legendary: 22 };
        rarityLabel = "高阶精英 · 史诗 / 传说";
      }
    } else if (act <= 1) {
      weightsByRarity = { common: 45, rare: 45, epic: 10, legendary: 0 };
      rarityLabel = "胜方奖励 · 普通 / 稀有";
    } else if (act === 2) {
      weightsByRarity = { common: 22, rare: 48, epic: 26, legendary: 4 };
      rarityLabel = "胜方奖励 · 稀有 / 史诗";
    } else {
      weightsByRarity = { common: 12, rare: 36, epic: 38, legendary: 14 };
      rarityLabel = "终章胜方 · 高阶三选一";
    }
  } else {
    if (act <= 1) {
      weightsByRarity = { common: 85, rare: 15, epic: 0, legendary: 0 };
      rarityLabel = "失利补给 · 基础常规道具";
    } else if (act === 2) {
      weightsByRarity = { common: 70, rare: 30, epic: 0, legendary: 0 };
      rarityLabel = "失利补给 · 普通 / 稀有";
    } else {
      weightsByRarity = { common: 58, rare: 38, epic: 4, legendary: 0 };
      rarityLabel = "失利补给 · 常规道具";
    }
  }

  const allowedRarities = (Object.keys(weightsByRarity) as ItemRarity[]).filter(
    (r) => weightsByRarity[r] > 0,
  );
  let pool = getAvailableRogueItemPool({
    includeBossOnly: false,
    ownedItemIds,
    allowedRarities,
  });
  if (pool.length < 3) {
    pool = getAvailableRogueItemPool({
      includeBossOnly: false,
      ownedItemIds,
      ignoreNonPassCaps: true,
    });
  }

  const picked = weightedSampleDistinctItems(
    pool,
    3,
    (it) =>
      Math.max(1, weightsByRarity[it.rarity]) *
      getRogueItemBoardAffinityMultiplier(it, boardTraitCounts, 2.2),
    rng,
  );

  return {
    rarityLabel,
    optionItemIds: picked.map((it) => it.id),
  };
}

/** Normal non-boss 3-choice pool used by Campfire Explore action. */
export function rollExploreRogueItemOptions(params: {
  act: number;
  ownedItemIds: readonly string[];
  boardTraitCounts: Partial<Readonly<Record<TraitId, number>>>;
  rng: DeterministicRng;
}): string[] {
  return rollPostBattleRogueItemOptions({
    act: params.act,
    nodeKind: "battle_pvp",
    winner: "ally",
    ownedItemIds: params.ownedItemIds,
    boardTraitCounts: params.boardTraitCounts,
    rng: params.rng,
  }).optionItemIds;
}

/** Generates the 10-slot in-board Shop Node offers strictly following Scheme A: 4 common / 3 rare / 2 epic / 1 legendary. */
export function rollShopNodeOffers(params: {
  ownedItemIds: readonly string[];
  boardTraitCounts: Partial<Readonly<Record<TraitId, number>>>;
  rng: DeterministicRng;
}): ShopNodeOffer[] {
  const { ownedItemIds, boardTraitCounts, rng } = params;
  const offers: ShopNodeOffer[] = [];
  const usedIds = new Set<string>();
  let slot = 0;

  for (const { rarity, count } of SHOP_NODE_RARITY_QUOTA) {
    let tierPool = getAvailableRogueItemPool({
      includeBossOnly: false,
      ownedItemIds,
      allowedRarities: [rarity],
    }).filter((it) => !usedIds.has(it.id));

    if (tierPool.length < count) {
      // If capped legendaries are all owned (e.g. extra_seat_pass owned already and needing >1), allow remaining unowned non-boss legendaries first
      const fallbackTier = getAvailableRogueItemPool({
        includeBossOnly: false,
        ownedItemIds,
        allowedRarities: [rarity],
        ignoreNonPassCaps: true,
      }).filter((it) => !usedIds.has(it.id));
      tierPool = fallbackTier.length > 0 ? fallbackTier : tierPool;
    }

    const picked = weightedSampleDistinctItems(
      tierPool,
      count,
      (it) => getRogueItemBoardAffinityMultiplier(it, boardTraitCounts, 2.2),
      rng,
      usedIds,
    );

    for (let i = 0; i < count; i += 1) {
      let item = picked[i];
      if (!item) {
        // Emergency fallback to another non-boss rarity if all items of this rarity were exhausted
        const backupPool = getAvailableRogueItemPool({
          includeBossOnly: false,
          ownedItemIds,
          ignoreNonPassCaps: true,
        }).filter((it) => !usedIds.has(it.id));
        item = backupPool[0];
      }
      if (item) {
        usedIds.add(item.id);
        offers.push({
          slot,
          itemId: item.id,
          cost: item.cost,
          rarity: item.rarity,
          purchased: false,
        });
      } else {
        offers.push({
          slot,
          itemId: null,
          cost: 0,
          rarity,
          purchased: true,
        });
      }
      slot += 1;
    }
  }

  return offers;
}
