import { BASE_CRIT_DAMAGE } from "@/features/autochess/engine/formulas";
import type {
  BaseUnitStats,
  BoardUnitInstance,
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
    range: role === "marksman" || role === "mage" ? 4.0 : role === "support" ? 3.5 : 1.35,
    moveSpeed: role === "assassin" ? 2.4 : 1.85,
    maxMana: 100,
    startMana: 40,
    manaPerAttack: 10,
    manaOnHit: isFront ? 8 : 0,
  };
}

function resolvePveMobSpriteKey(uid: string, role: RoleId): string {
  if (uid === "r5_1") return "pve_r5_boss";
  if (uid === "r10_boss") return "pve_r10_boss";
  if (uid === "r15_boss") return "pve_r15_boss";
  if (uid === "r20_boss") return "pve_r20_boss";
  if (uid.startsWith("eb_") && uid.endsWith("_1")) return "pve_endless_boss";
  return `fallback_role_${role}`;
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

/**
 * Generates PVE milestone waves (R1/R5/R10/R15/R20/Endless Bosses)
 * and cold-start fallback opponents for PVP rounds when snapshot pool has no match.
 */
export function buildPveOpponentForRound(round: number, seed: number): OpponentSnapshotPayload {
  const kind = getRoundNodeKind(round);
  const stage = getStageForRound(round);

  if (kind === "pve_warmup") {
    const board: BoardUnitInstance[] = [
      makeMob("r1_1", "鸽子巡逻兵", "warrior", 1, 1, 5, 2, 0.72),
      makeMob("r1_2", "鸽子巡逻兵", "warrior", 1, 1, 5, 4, 0.72),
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
      makeMob("r5_1", "铁甲鸽队长", "tank", 3, 2, 5, 3, 1.05, ["vest"]),
      makeMob("r5_2", "精英步兵", "warrior", 2, 1, 5, 1, 0.98),
      makeMob("r5_3", "精英步兵", "warrior", 2, 1, 5, 5, 0.98),
      makeMob("r5_4", "远程掷弹鸽", "marksman", 2, 1, 2, 3, 1.0),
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
      makeMob("r10_boss", "群聊管理员", "tank", 4, 2, 5, 3, 1.55, [
        "bramble_vest",
        "warmogs_armor",
      ]),
      makeMob("r10_2", "禁言先锋", "warrior", 3, 2, 5, 2, 1.15),
      makeMob("r10_3", "禁言先锋", "warrior", 3, 2, 5, 4, 1.15),
      makeMob("r10_4", "键盘狙击手", "marksman", 3, 2, 1, 2, 1.15, ["sword"]),
      makeMob("r10_5", "刷屏法师", "mage", 3, 2, 1, 4, 1.15, ["rod"]),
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
    const r15Mult = 2.4;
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
        1.85,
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
        1.32,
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
        1.32,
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
        1.32,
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
        1.35,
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
        1.28,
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
    const r20Mult = 2.88;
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
        2.15,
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
        1.62,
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
        1.62,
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
        1.65,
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
        1.65,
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
        1.65,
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
        1.52,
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
    const growth = 1.65 ** endlessTier;
    const mult = 2.15 * 3.0 * growth;
    const resistBase = Math.min(4.8, 2.35 + endlessTier * 0.45);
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

  // Cold-start PVP fallback template using actual roster units so players experience real traits even solo
  const rng = new DeterministicRng(seed ^ (round * 7919));
  const targetCount = Math.min(8, Math.max(2, Math.floor(2 + round * 0.34)));
  const maxCost = round <= 3 ? 2 : round <= 7 ? 3 : round <= 12 ? 4 : 5;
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

  const star2Chance = round < 5 ? 0 : round < 10 ? 0.3 : round < 16 ? 0.58 : 0.72;
  const star3Chance = round >= 18 ? 0.08 : 0;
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
    if (round >= 6 && i === 0) {
      eqIds.push(rng.pick(completedIds));
    }
    if (round >= 15 && i === 0) {
      eqIds.push(rng.pick(completedIds));
    } else if (round >= 15 && i === 1) {
      eqIds.push(rng.pick(completedIds));
    }
    if (round >= 21 && i < 3) {
      eqIds.push(rng.pick(completedIds));
    }

    board.push({
      uid: `fallback_${round}_${i}`,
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
      round > 20
        ? `R${round} 无尽镜像模板（阶段 ${stage}）`
        : `R${round} 模拟群友（${chosenFaction.label}）`,
    roundNum: round,
    powerRating: computeTeamPowerRating(board, []),
    board,
    itemIds: [],
  };
}
