import { BASE_CRIT_DAMAGE } from "@/features/autochess/engine/formulas";
import type {
  BaseUnitStats,
  BoardUnitInstance,
  MapNodeKind,
  OpponentSnapshotPayload,
  RoleId,
  UnitCost,
  UnitStar,
} from "@/features/autochess/engine/types";
import { getRoundNodeKind, getStageForRound } from "@/features/autochess/data/economy";
import { UNIT_DEFINITIONS } from "@/features/autochess/data/units";
import { computeTeamPowerRating } from "@/features/autochess/engine/powerRating";
import { DeterministicRng } from "@/features/autochess/engine/rng";

function mobStats(scale: number, role: RoleId, resistScale: number = scale): BaseUnitStats {
  const isFront = role === "tank" || role === "warrior";
  return {
    maxHp: Math.round((isFront ? 620 : 450) * scale),
    ad: Math.round((role === "marksman" || role === "assassin" ? 56 : 44) * scale),
    ap: Math.round((role === "mage" || role === "support" ? 55 : 28) * scale),
    attackSpeed: role === "marksman" ? 0.85 : role === "assassin" ? 0.9 : 0.72,
    critChance: role === "assassin" ? 0.2 : 0.12,
    critDamage: BASE_CRIT_DAMAGE,
    armor: Math.round((isFront ? 32 : 18) * (0.75 + resistScale * 0.25)),
    mr: Math.round((isFront ? 28 : 18) * (0.75 + resistScale * 0.25)),
    armorPenFlat: 0,
    armorPenPct: 0,
    magicPenFlat: 0,
    magicPenPct: 0,
    tenacity: 0,
    healShieldPower: 0,
    lifesteal: 0,
    omnivamp: 0,
    range: role === "marksman" || role === "mage" ? 4.0 : role === "support" ? 3.5 : 1.35,
    moveSpeed: role === "assassin" ? 2.4 : 1.85,
    maxMana: 100,
    startMana: 40,
    manaPerAttack: 10,
    manaOnHit: isFront ? 8 : 0,
  };
}

function resolvePveMobSpriteKey(uid: string, role: RoleId): string {
  if (uid === "r5_1" || uid.startsWith("elite_boss_")) return "pve_r5_boss";
  if (uid === "r10_boss") return "pve_r10_boss";
  if (uid === "r15_boss") return "pve_r15_boss";
  if (uid === "r20_boss") return "pve_r20_boss";
  if (uid.startsWith("eb_") && uid.endsWith("_1")) return "pve_endless_boss";
  return `pigeon_mob_${role}`;
}

function makeMob(
  uid: string,
  name: string,
  role: RoleId,
  cost: UnitCost,
  star: UnitStar,
  col: number,
  row: number,
  scale: number,
  equipmentIds: string[] = [],
  spriteKey?: string,
  resistScale: number = scale,
): BoardUnitInstance {
  return {
    uid,
    unitId: `pve_${uid}`,
    star,
    col,
    row,
    equipmentIds,
    spriteKey: spriteKey ?? resolvePveMobSpriteKey(uid, role),
    customName: name,
    customRole: role,
    customCost: cost,
    customStats: mobStats(scale, role, resistScale),
  };
}

export function getMilestoneBonusGold(round: number): number {
  if (round === 1) return 3;
  if (round === 5) return 8;
  if (round === 10) return 10;
  if (round === 15) return 12;
  if (round === 20) return 16;
  if (round > 20 && round % 5 === 0) return 14;
  return 0;
}

export function getNodeBonusGold(act: number, nodeKind: MapNodeKind): number {
  if (nodeKind === "battle_warmup") return 3;
  if (nodeKind === "battle_elite") {
    if (act <= 1) return 6;
    if (act === 2) return 8;
    if (act === 3) return 10;
    return 12;
  }
  if (nodeKind === "boss") {
    if (act <= 1) return 10;
    if (act === 2) return 12;
    if (act === 3) return 16;
    return 14;
  }
  return 0;
}

function buildColdStartPvpFallback(
  roundKey: number,
  seed: number,
  labelOverride?: string,
): OpponentSnapshotPayload {
  const stage = getStageForRound(roundKey);
  const rng = new DeterministicRng(seed ^ (roundKey * 7919));
  const maxBoardSize = roundKey >= 26 ? 10 : roundKey >= 20 ? 9 : 8;
  const targetCount = Math.min(maxBoardSize, Math.max(2, Math.floor(2 + roundKey * 0.36)));
  const maxCost = roundKey <= 3 ? 2 : roundKey <= 7 ? 3 : roundKey <= 12 ? 4 : 5;
  const candidates = UNIT_DEFINITIONS.filter((u) => !u.shopRequiresTrait && u.cost <= maxCost);
  const fallbackFactions = [
    { id: "gongan", label: "公安流" },
    { id: "uesugi", label: "上杉流" },
    { id: "agent", label: "特工流" },
    { id: "rhodes", label: "罗德岛流" },
    { id: "wol", label: "光之战士流" },
    { id: "tarkov", label: "塔科夫流" },
    { id: "free_market", label: "自由市场流" },
    { id: "mihoyo", label: "米卫兵流" },
  ] as const;
  const chosenFaction = rng.pick(fallbackFactions);
  const sorted = [...candidates].sort((a, b) => {
    const fa = a.factions.includes(chosenFaction.id) ? 0 : 1;
    const fb = b.factions.includes(chosenFaction.id) ? 0 : 1;
    if (fa !== fb) return fa - fb;
    return b.cost - a.cost;
  });

  const usedCells = new Set<string>();
  const board: BoardUnitInstance[] = [];
  const frontSlots: readonly [number, number][] = [
    [5, 3],
    [5, 2],
    [5, 4],
    [5, 1],
    [5, 5],
    [4, 2],
    [4, 4],
  ];
  const midSlots: readonly [number, number][] = [
    [3, 3],
    [3, 2],
    [3, 4],
    [3, 1],
    [3, 5],
    [4, 3],
    [4, 2],
    [4, 4],
  ];
  const backSlots: readonly [number, number][] = [
    [1, 3],
    [1, 2],
    [1, 4],
    [2, 2],
    [2, 4],
    [1, 1],
    [1, 5],
  ];

  const star2Chance = roundKey < 4 ? 0.08 : roundKey < 9 ? 0.36 : roundKey < 16 ? 0.54 : 0.78;
  const star3Chance = roundKey >= 24 ? 0.28 : roundKey >= 17 ? 0.1 : 0;
  const completedIds = [
    "deathblade",
    "rabadons_cap",
    "warmogs_armor",
    "gargoyle_plate",
    "giant_slayer",
    "locket_plate",
  ];

  for (let i = 0; i < targetCount; i += 1) {
    const def = sorted[i % sorted.length];
    const isFront = def.role === "tank" || def.role === "warrior";
    const isMid = def.role === "assassin";
    const poolSlots = isFront ? frontSlots : isMid ? midSlots : backSlots;
    let col = isFront ? 5 : isMid ? 3 : 1;
    let row = (i % 5) + 1;
    for (const [sc, sr] of poolSlots) {
      if (!usedCells.has(`${sc}:${sr}`)) {
        col = sc;
        row = sr;
        break;
      }
    }
    usedCells.add(`${col}:${row}`);

    const roll = rng.next();
    const star: UnitStar = roll < star3Chance ? 3 : roll < star2Chance ? 2 : 1;
    const eqIds: string[] = [];
    const targetItems =
      roundKey >= 22 && i < 3
        ? 2
        : roundKey >= 14 && i < 2
          ? 2
          : roundKey >= 10 && i < 3
            ? 1
            : roundKey >= 5 && i < 2
              ? 1
              : roundKey >= 3 && i === 0
                ? 1
                : 0;
    for (let e = 0; e < targetItems; e += 1) {
      eqIds.push(rng.pick(completedIds));
    }

    board.push({
      uid: `fallback_${roundKey}_${i}`,
      unitId: def.id,
      star,
      col,
      row,
      equipmentIds: eqIds,
    });
  }

  return {
    source: "pve",
    opponentName:
      labelOverride ??
      (roundKey > 20
        ? `R${roundKey} 无尽镜像模板（阶段 ${stage}）`
        : `R${roundKey} 模拟群友（${chosenFaction.label}）`),
    roundNum: roundKey,
    powerRating: computeTeamPowerRating(board, []),
    board,
    itemIds: [],
  };
}

/**
 * Generates PVE encounter waves & cold-start PVP fallbacks keyed by current Act, MapNodeKind, and combat ordinal (`battlesFought`).
 */
export function buildPveOpponentForNode(params: {
  act: number;
  stepInMap: number;
  totalSteps: number;
  battlesFought: number;
  nodeKind: MapNodeKind;
  seed: number;
}): OpponentSnapshotPayload {
  const { act, battlesFought, nodeKind, seed } = params;
  const roundNum = Math.max(1, battlesFought);

  if (nodeKind === "battle_warmup") {
    const wave = buildPveOpponentForRound(1, seed);
    return {
      ...wave,
      roundNum,
      opponentName: `Act ${act} 热身战 · 巡逻鸽队`,
    };
  }

  if (nodeKind === "battle_elite") {
    if (act <= 1) {
      const resist = 1.48;
      const board: BoardUnitInstance[] = [
        makeMob(
          "r5_1",
          "铁甲鸽队长",
          "tank",
          3,
          2,
          5,
          3,
          2.25,
          ["gargoyle_plate"],
          undefined,
          1.62,
        ),
        makeMob("r5_2", "精英步兵", "warrior", 2, 2, 5, 1, 1.88, ["sword"], undefined, resist),
        makeMob("r5_3", "精英步兵", "warrior", 2, 2, 5, 5, 1.88, ["belt"], undefined, resist),
        makeMob(
          "r5_4",
          "远程掷弹鸽",
          "marksman",
          3,
          2,
          1,
          2,
          2.0,
          ["giant_slayer"],
          undefined,
          1.42,
        ),
        makeMob("r5_5", "战地司铎", "support", 2, 1, 2, 4, 1.72, ["rod"], undefined, 1.38),
      ];
      return {
        source: "pve",
        opponentName: "Act 1 精英怪 · 鸽子督战队",
        roundNum,
        powerRating: computeTeamPowerRating(board, []),
        board,
        itemIds: [],
      };
    }
    if (act === 2) {
      const mult = 4.85;
      const resist = 2.35;
      const board: BoardUnitInstance[] = [
        makeMob(
          "elite_boss_2",
          "督战重盾队长",
          "tank",
          4,
          2,
          5,
          3,
          1.35 * mult,
          ["warmogs_armor", "bramble_vest"],
          undefined,
          resist,
        ),
        makeMob(
          "elite2_2",
          "精锐突击手",
          "warrior",
          3,
          2,
          5,
          1,
          1.08 * mult,
          ["steraks_gage"],
          undefined,
          resist,
        ),
        makeMob(
          "elite2_3",
          "精锐突击手",
          "warrior",
          3,
          2,
          5,
          5,
          1.08 * mult,
          ["sunfire_cape"],
          undefined,
          resist,
        ),
        makeMob(
          "elite2_4",
          "暗影切入鸽",
          "assassin",
          3,
          2,
          3,
          2,
          1.12 * mult,
          ["deathblade"],
          undefined,
          resist,
        ),
        makeMob(
          "elite2_5",
          "高爆轰炸鸽",
          "marksman",
          4,
          2,
          1,
          3,
          1.15 * mult,
          ["giant_slayer"],
          undefined,
          resist,
        ),
      ];
      return {
        source: "pve",
        opponentName: "Act 2 精英试炼 · 夜袭纠察队",
        roundNum,
        powerRating: computeTeamPowerRating(board, []),
        board,
        itemIds: [],
      };
    }
    const tierBoost = act === 3 ? 1 : 1.78 ** (act - 3);
    const mult = 10.6 * tierBoost;
    const resist = Math.min(5.0, 2.9 + (act - 3) * 0.45);
    const board: BoardUnitInstance[] = [
      makeMob(
        `elite_boss_${act}`,
        act >= 4 ? `无尽督战官 Lv.${act - 3}` : "终局铁卫队长",
        "tank",
        5,
        2,
        5,
        3,
        1.45 * mult,
        ["warmogs_armor", "gargoyle_plate"],
        undefined,
        resist,
      ),
      makeMob(
        `elite${act}_2`,
        "黑羽重装",
        "tank",
        4,
        2,
        5,
        1,
        1.15 * mult,
        ["sunfire_cape"],
        undefined,
        resist,
      ),
      makeMob(
        `elite${act}_3`,
        "黑羽重装",
        "warrior",
        4,
        2,
        5,
        5,
        1.15 * mult,
        ["bloodthirster"],
        undefined,
        resist,
      ),
      makeMob(
        `elite${act}_4`,
        "影袭猎手",
        "assassin",
        5,
        2,
        3,
        2,
        1.18 * mult,
        ["deathblade", "giant_slayer"],
        undefined,
        resist,
      ),
      makeMob(
        `elite${act}_5`,
        "禁卫炮手",
        "marksman",
        5,
        2,
        1,
        2,
        1.2 * mult,
        ["rapid_firecannon"],
        undefined,
        resist,
      ),
      makeMob(
        `elite${act}_6`,
        "秘术督导",
        "mage",
        4,
        2,
        1,
        4,
        1.18 * mult,
        ["rabadons_cap"],
        undefined,
        resist,
      ),
    ];
    return {
      source: "pve",
      opponentName: act >= 4 ? `Act ${act} 无尽精英 · 虚空巡察队` : "Act 3 精英试炼 · 黑羽禁卫军",
      roundNum,
      powerRating: computeTeamPowerRating(board, []),
      board,
      itemIds: [],
    };
  }

  if (nodeKind === "boss") {
    if (act <= 1) {
      const wave = buildPveOpponentForRound(10, seed);
      return {
        ...wave,
        roundNum,
        opponentName: "Act 1 Boss · 群聊管理员",
      };
    }
    if (act === 2) {
      const wave = buildPveOpponentForRound(15, seed);
      return {
        ...wave,
        roundNum,
        opponentName: "Act 2 Boss · 深夜肝帝王",
      };
    }
    if (act === 3) {
      const wave = buildPveOpponentForRound(20, seed);
      return {
        ...wave,
        roundNum,
        opponentName: "Act 3 终极 Boss · 终极鸽王",
      };
    }
    const endlessRoundEquiv = 20 + (act - 3) * 5;
    const wave = buildPveOpponentForRound(endlessRoundEquiv, seed);
    return {
      ...wave,
      roundNum,
      opponentName: `Act ${act} 无尽 Boss · 虚空鸽王`,
    };
  }

  const coldStartProgress = Math.max(2, roundNum);
  const actTag = act >= 4 ? `Act ${act} 无尽` : `Act ${act}`;
  return buildColdStartPvpFallback(coldStartProgress, seed, `${actTag} · 战${roundNum} 模拟群友`);
}

/**
 * Generates PVE milestone waves (R1/R5/R10/R15/R20/Endless Bosses)
 * and cold-start fallback opponents for PVP rounds when snapshot pool has no match.
 */
export function buildPveOpponentForRound(round: number, seed: number): OpponentSnapshotPayload {
  const kind = getRoundNodeKind(round);

  if (kind === "pve_warmup") {
    const board: BoardUnitInstance[] = [
      makeMob("r1_1", "鸽子巡逻兵", "warrior", 1, 1, 5, 2, 0.85),
      makeMob("r1_2", "鸽子巡逻兵", "warrior", 1, 1, 5, 4, 0.85),
    ];
    return {
      source: "pve",
      opponentName: "R1 热身小怪 · 巡逻鸽队",
      roundNum: round,
      powerRating: computeTeamPowerRating(board, []),
      board,
      itemIds: [],
    };
  }

  if (kind === "pve_elite") {
    const board: BoardUnitInstance[] = [
      makeMob("r5_1", "铁甲鸽队长", "tank", 3, 2, 5, 3, 2.15, ["gargoyle_plate"], undefined, 1.55),
      makeMob("r5_2", "精英步兵", "warrior", 2, 2, 5, 1, 1.8, ["sword"], undefined, 1.4),
      makeMob("r5_3", "精英步兵", "warrior", 2, 2, 5, 5, 1.8, ["belt"], undefined, 1.4),
      makeMob("r5_4", "远程掷弹鸽", "marksman", 3, 2, 1, 2, 1.9, ["giant_slayer"], undefined, 1.35),
      makeMob("r5_5", "战地司铎", "support", 2, 1, 2, 4, 1.65, ["rod"], undefined, 1.3),
    ];
    return {
      source: "pve",
      opponentName: "R5 精英怪 · 鸽子督战队",
      roundNum: round,
      powerRating: computeTeamPowerRating(board, []),
      board,
      itemIds: [],
    };
  }

  if (kind === "pve_mini_boss") {
    const board: BoardUnitInstance[] = [
      makeMob(
        "r10_boss",
        "群聊管理员",
        "tank",
        4,
        2,
        5,
        3,
        3.65,
        ["bramble_vest", "warmogs_armor"],
        undefined,
        1.72,
      ),
      makeMob("r10_2", "禁言先锋", "warrior", 3, 2, 5, 2, 2.75, ["steraks_gage"], undefined, 1.38),
      makeMob("r10_3", "禁言先锋", "warrior", 3, 2, 5, 4, 2.75, [], undefined, 1.38),
      makeMob("r10_4", "键盘狙击手", "marksman", 3, 2, 1, 2, 2.75, ["deathblade"], undefined, 1.3),
      makeMob("r10_5", "刷屏法师", "mage", 3, 2, 1, 4, 2.75, ["rabadons_cap"], undefined, 1.3),
    ];
    return {
      source: "pve",
      opponentName: "R10 小 Boss · 群聊管理员",
      roundNum: round,
      powerRating: computeTeamPowerRating(board, []),
      board,
      itemIds: [],
    };
  }

  if (kind === "pve_mid_boss") {
    const r15Mult = 4.65;
    const board: BoardUnitInstance[] = [
      makeMob(
        "r15_boss",
        "深夜肝帝王",
        "warrior",
        5,
        2,
        5,
        3,
        1.85 * r15Mult,
        ["bloodthirster", "titans_resolve"],
        undefined,
        2.15,
      ),
      makeMob(
        "r15_2",
        "熬夜重盾",
        "tank",
        4,
        2,
        5,
        1,
        1.32 * r15Mult,
        ["gargoyle_plate"],
        undefined,
        1.7,
      ),
      makeMob(
        "r15_3",
        "熬夜重盾",
        "tank",
        4,
        2,
        5,
        5,
        1.32 * r15Mult,
        ["sunfire_cape"],
        undefined,
        1.7,
      ),
      makeMob(
        "r15_4",
        "红温刺客",
        "assassin",
        4,
        2,
        3,
        2,
        1.32 * r15Mult,
        ["deathblade"],
        undefined,
        1.6,
      ),
      makeMob(
        "r15_5",
        "爆肝炮台",
        "marksman",
        4,
        2,
        1,
        3,
        1.35 * r15Mult,
        ["giant_slayer"],
        undefined,
        1.6,
      ),
      makeMob(
        "r15_6",
        "回血奶爸",
        "support",
        4,
        2,
        2,
        4,
        1.28 * r15Mult,
        ["locket_plate"],
        undefined,
        1.55,
      ),
    ];
    return {
      source: "pve",
      opponentName: "R15 中 Boss · 深夜肝帝王",
      roundNum: round,
      powerRating: computeTeamPowerRating(board, []),
      board,
      itemIds: [],
    };
  }

  if (kind === "pve_final_boss") {
    const r20Mult = 7.45;
    const board: BoardUnitInstance[] = [
      makeMob(
        "r20_boss",
        "终极鸽王·咕咕大帝",
        "tank",
        5,
        3,
        5,
        3,
        2.15 * r20Mult,
        ["warmogs_armor", "dragons_claw", "bramble_vest"],
        undefined,
        2.65,
      ),
      makeMob(
        "r20_2",
        "禁卫铁壁",
        "tank",
        4,
        2,
        5,
        1,
        1.62 * r20Mult,
        ["gargoyle_plate"],
        undefined,
        2.1,
      ),
      makeMob(
        "r20_3",
        "禁卫铁壁",
        "warrior",
        4,
        2,
        5,
        5,
        1.62 * r20Mult,
        ["steraks_gage"],
        undefined,
        2.1,
      ),
      makeMob(
        "r20_4",
        "幻影鸽刺",
        "assassin",
        5,
        2,
        3,
        2,
        1.65 * r20Mult,
        ["deathblade", "giant_slayer"],
        undefined,
        2.0,
      ),
      makeMob(
        "r20_5",
        "奥术鸽贤",
        "mage",
        5,
        2,
        1,
        2,
        1.65 * r20Mult,
        ["rabadons_cap", "ionic_spark"],
        undefined,
        2.0,
      ),
      makeMob(
        "r20_6",
        "天罚射手",
        "marksman",
        5,
        2,
        1,
        4,
        1.65 * r20Mult,
        ["rapid_firecannon"],
        undefined,
        2.0,
      ),
      makeMob(
        "r20_7",
        "圣盾执事",
        "support",
        4,
        2,
        2,
        3,
        1.52 * r20Mult,
        ["locket_plate"],
        undefined,
        1.9,
      ),
    ];
    return {
      source: "pve",
      opponentName: "R20 最终大 Boss · 终极鸽王",
      roundNum: round,
      powerRating: computeTeamPowerRating(board, []),
      board,
      itemIds: [],
    };
  }

  if (kind === "endless_boss") {
    const endlessTier = Math.max(1, Math.floor((round - 20) / 5));
    const growth = 1.68 ** endlessTier;
    const mult = 19.0 * growth;
    const resistBase = Math.min(5.5, 3.15 + endlessTier * 0.45);
    const board: BoardUnitInstance[] = [
      makeMob(
        `eb_${round}_1`,
        `无尽大魔王 Lv.${endlessTier}`,
        "warrior",
        5,
        3,
        5,
        3,
        mult,
        ["warmogs_armor", "bloodthirster", "titans_resolve"],
        undefined,
        resistBase,
      ),
      makeMob(
        `eb_${round}_2`,
        "虚空铁卫",
        "tank",
        5,
        2,
        5,
        1,
        mult * 0.8,
        ["gargoyle_plate", "bramble_vest"],
        undefined,
        resistBase * 0.85,
      ),
      makeMob(
        `eb_${round}_3`,
        "虚空铁卫",
        "tank",
        5,
        2,
        5,
        5,
        mult * 0.8,
        ["dragons_claw", "sunfire_cape"],
        undefined,
        resistBase * 0.85,
      ),
      makeMob(
        `eb_${round}_4`,
        "裂隙刺客",
        "assassin",
        5,
        2,
        3,
        2,
        mult * 0.8,
        ["deathblade", "giant_slayer"],
        undefined,
        resistBase * 0.85,
      ),
      makeMob(
        `eb_${round}_5`,
        "星界魔导",
        "mage",
        5,
        2,
        1,
        2,
        mult * 0.8,
        ["rabadons_cap", "morellonomicon"],
        undefined,
        resistBase * 0.85,
      ),
      makeMob(
        `eb_${round}_6`,
        "超新星射手",
        "marksman",
        5,
        2,
        1,
        4,
        mult * 0.8,
        ["rapid_firecannon", "runaans_bolt"],
        undefined,
        resistBase * 0.85,
      ),
      makeMob(
        `eb_${round}_7`,
        "时空牧师",
        "support",
        5,
        2,
        2,
        3,
        mult * 0.74,
        ["locket_plate", "spirit_visage"],
        undefined,
        resistBase * 0.8,
      ),
    ];
    return {
      source: "pve",
      opponentName: `R${round} 无尽 Boss · 虚空鸽王`,
      roundNum: round,
      powerRating: computeTeamPowerRating(board, []),
      board,
      itemIds: [],
    };
  }

  return buildColdStartPvpFallback(round, seed);
}
