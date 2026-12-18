import { describe, expect, it } from "vitest";
import {
  ALL_TRAIT_IDS,
  CLASS_TRAIT_IDS,
  HIGH_TRAIT_IDS,
  MAIN_FACTION_IDS,
  TRAIT_DEFINITIONS,
} from "@/features/autochess/data/traits";
import {
  STANDARD_UNIT_DEFINITIONS,
  UNIT_DEFINITIONS,
  getUnitDef,
} from "@/features/autochess/data/units";
import {
  computeFreeMarketTeamEffects,
  createInitialFreeMarketState,
} from "@/features/autochess/data/freeMarket";
import {
  AGENT_SUPPORT_INTERVAL_DEFAULT_TICKS,
  AGENT_SUPPORT_INTERVAL_FAST_TICKS,
  GONGAN_PRISON_TICK,
  MAX_TICKS,
  TPS,
  UESUGI_TIER6_RATIO,
  compareUnitPriority,
  computeBoardTraitCounts,
  createCombatSimulation,
  simulateBattleToEnd,
} from "@/features/autochess/engine/combat";
import type { BaseUnitStats, BoardUnitInstance } from "@/features/autochess/engine/types";

function makeCustomStats(overrides: Partial<BaseUnitStats> = {}): BaseUnitStats {
  return {
    maxHp: 1000,
    ad: 50,
    ap: 30,
    attackSpeed: 0.8,
    critChance: 0,
    critDamage: 2.0,
    armor: 20,
    mr: 20,
    armorPenFlat: 0,
    armorPenPct: 0,
    magicPenFlat: 0,
    magicPenPct: 0,
    tenacity: 0,
    healShieldPower: 0,
    lifesteal: 0,
    omnivamp: 0,
    range: 2.0,
    moveSpeed: 2.0,
    maxMana: 100,
    startMana: 0,
    manaPerAttack: 10,
    manaOnHit: 0,
    ...overrides,
  };
}

describe("autochess V1 roster & trait invariants", () => {
  it("defines 20 traits (8 core factions + 8 classes + 4 high) and 60 standard units (12/14/14/12/8)", () => {
    expect(TRAIT_DEFINITIONS.length).toBe(20);
    expect(ALL_TRAIT_IDS.length).toBe(20);
    expect(MAIN_FACTION_IDS.length).toBe(8);
    expect(CLASS_TRAIT_IDS.length).toBe(8);
    expect(HIGH_TRAIT_IDS.length).toBe(4);

    expect(STANDARD_UNIT_DEFINITIONS.length).toBe(60);
    expect(UNIT_DEFINITIONS.length).toBe(62); // +2 Agent shop-unlocked special units

    const costCounts = new Map<number, number>();
    for (const u of STANDARD_UNIT_DEFINITIONS) {
      costCounts.set(u.cost, (costCounts.get(u.cost) ?? 0) + 1);
    }
    expect(costCounts.get(1)).toBe(12);
    expect(costCounts.get(2)).toBe(14);
    expect(costCounts.get(3)).toBe(14);
    expect(costCounts.get(4)).toBe(12);
    expect(costCounts.get(5)).toBe(8);
  });

  it("ensures every core faction spans costs 1..5, Mihoyo has exactly 7 units with lower base stats, and friends are 3..5 cost", () => {
    for (const fid of MAIN_FACTION_IDS) {
      const members = STANDARD_UNIT_DEFINITIONS.filter((u) => u.factions.includes(fid));
      if (fid === "mihoyo") {
        expect(members.length).toBe(7);
      } else {
        expect(members.length).toBeGreaterThanOrEqual(7);
        expect(members.length).toBeLessThanOrEqual(8);
      }
      const costs = new Set(members.map((u) => u.cost));
      expect(costs.has(1)).toBe(true);
      expect(costs.has(2)).toBe(true);
      expect(costs.has(3)).toBe(true);
      expect(costs.has(4)).toBe(true);
      expect(costs.has(5)).toBe(true);
    }

    // All 8 regular classes have 6 standard units; all 4 high traits have 4 standard units
    // (all 4..5 cost, except 3-cost 旅行者 under nightowl after the 方块人/旅行者 cost swap)
    for (const cid of CLASS_TRAIT_IDS) {
      const members = STANDARD_UNIT_DEFINITIONS.filter((u) => u.factions.includes(cid));
      expect(members.length).toBe(6);
    }
    for (const hid of HIGH_TRAIT_IDS) {
      const members = STANDARD_UNIT_DEFINITIONS.filter((u) => u.factions.includes(hid));
      expect(members.length).toBe(4);
      expect(
        members.every((u) => u.cost >= 4 || (hid === "nightowl" && u.id === "mihoyo_archon")),
      ).toBe(true);
    }
    expect(getUnitDef("fangkuairen")).toMatchObject({
      cost: 5,
      factions: ["mihoyo", "brawler"],
    });
    expect(getUnitDef("mihoyo_archon")).toMatchObject({
      cost: 3,
      factions: ["mihoyo", "nightowl"],
    });

    // Mihoyo includes 小浪, 凯宝, 方块人 and has lower base stats (~80-85%) than non-Mihoyo peers
    const mihoyoIds = new Set(
      STANDARD_UNIT_DEFINITIONS.filter((u) => u.factions.includes("mihoyo")).map((u) => u.id),
    );
    expect(mihoyoIds.has("xiaolang")).toBe(true);
    expect(mihoyoIds.has("kaibao")).toBe(true);
    expect(mihoyoIds.has("fangkuairen")).toBe(true);

    const avgStatScore = (list: typeof STANDARD_UNIT_DEFINITIONS) =>
      list.reduce((sum, u) => sum + u.stats.maxHp / 10 + u.stats.ad + u.stats.ap * 0.5, 0) /
      list.length;
    const mihoyo3c = STANDARD_UNIT_DEFINITIONS.filter(
      (u) => u.cost === 3 && u.factions.includes("mihoyo"),
    );
    const other3c = STANDARD_UNIT_DEFINITIONS.filter(
      (u) => u.cost === 3 && !u.factions.includes("mihoyo"),
    );
    expect(avgStatScore(mihoyo3c)).toBeLessThan(avgStatScore(other3c) * 0.92);

    // Every friend unit is 3..5 cost; at least 60% of 60 units have concise (<= 2 sentence) skills
    const friends = STANDARD_UNIT_DEFINITIONS.filter((u) => u.isFriendUnit);
    expect(friends.length).toBeGreaterThanOrEqual(21);
    expect(friends.every((u) => u.cost >= 3)).toBe(true);

    const conciseCount = STANDARD_UNIT_DEFINITIONS.filter(
      (u) => u.skill.summary.split("。").filter(Boolean).length <= 2,
    ).length;
    expect(conciseCount).toBeGreaterThanOrEqual(36);
  });
});

describe("autochess deterministic combat engine", () => {
  it("produces 100% identical battle results for the same seed and boards", () => {
    const allyBoard: BoardUnitInstance[] = [
      { uid: "a1", unitId: "dandan", star: 2, col: 5, row: 2, equipmentIds: ["warmogs_armor"] },
      { uid: "a2", unitId: "bingbing", star: 2, col: 1, row: 2, equipmentIds: ["deathblade"] },
      { uid: "a3", unitId: "kaibao", star: 1, col: 5, row: 4, equipmentIds: ["sig_kaibao+2"] },
    ];
    const enemyBoard: BoardUnitInstance[] = [
      { uid: "e1", unitId: "longge", star: 2, col: 5, row: 2, equipmentIds: ["bramble_vest"] },
      { uid: "e2", unitId: "xiaolang", star: 2, col: 1, row: 3, equipmentIds: ["rabadons_cap"] },
      { uid: "e3", unitId: "fangkuairen", star: 1, col: 5, row: 4, equipmentIds: [] },
    ];

    const r1 = simulateBattleToEnd({ allyBoard, enemyBoard, seed: 20261208 });
    const r2 = simulateBattleToEnd({ allyBoard, enemyBoard, seed: 20261208 });
    expect(r1).toEqual(r2);
  });

  it("orders trigger priority by column closest to enemy (Col 5 -> Col 1), then top row (Row 1 -> Row 5)", () => {
    const sim = createCombatSimulation({
      allyBoard: [
        { uid: "c1r1", unitId: "bingbing", star: 1, col: 1, row: 1, equipmentIds: [] },
        { uid: "c5r4", unitId: "dandan", star: 1, col: 5, row: 4, equipmentIds: [] },
        { uid: "c5r1", unitId: "kaibao", star: 1, col: 5, row: 1, equipmentIds: [] },
      ],
      enemyBoard: [{ uid: "e1", unitId: "fangkuairen", star: 1, col: 3, row: 3, equipmentIds: [] }],
      seed: 42,
    });
    const sorted = [...sim.getRenderSnapshot().units].sort(compareUnitPriority);
    expect(sorted.map((u) => u.uid)).toEqual(["ally:c5r1", "ally:c5r4", "enemy:e1", "ally:c1r1"]);
  });

  it("triggers 公安兄弟(3) 10s prison banish on top damage-dealt enemy and releases early when last survivor", () => {
    const allyBoard: BoardUnitInstance[] = [
      {
        uid: "g1",
        unitId: "gongan_rookie",
        star: 2,
        col: 5,
        row: 2,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 4000, ad: 25 }),
      },
      {
        uid: "g2",
        unitId: "bingbing",
        star: 2,
        col: 1,
        row: 2,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 4000, ad: 25, range: 5 }),
      },
      {
        uid: "g3",
        unitId: "dandan",
        star: 2,
        col: 5,
        row: 4,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 4000, ad: 25 }),
      },
    ];
    const enemyBoard: BoardUnitInstance[] = [
      {
        uid: "carry",
        unitId: "wulaoban",
        star: 1,
        col: 1,
        row: 2,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 3000, ad: 180, range: 5, tenacity: 0.9 }),
      },
      {
        uid: "meat",
        unitId: "longge",
        star: 1,
        col: 5,
        row: 2,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 3000, ad: 10 }),
      },
    ];

    const sim = createCombatSimulation({ allyBoard, enemyBoard, seed: 7 });
    for (let t = 0; t < GONGAN_PRISON_TICK; t += 1) {
      sim.step();
    }
    const snap = sim.getRenderSnapshot();
    const carry = snap.units.find((u) => u.uid === "enemy:carry")!;
    const meat = snap.units.find((u) => u.uid === "enemy:meat")!;
    // Banished for full 4s ignoring 90% tenacity
    expect(carry.banishTimer).toBeCloseTo(4, 3);
    expect(meat.banishTimer).toBe(0);

    // If the only non-banished enemy dies, carry must be released immediately on next tick
    meat.hp = 1;
    meat.alive = false;
    sim.step();
    expect(carry.banishTimer).toBe(0);
  });

  it("triggers 公安兄弟(7) dual prison picking 2nd-highest damage-taken if same unit leads both", () => {
    const gonganIds = [
      "gongan_rookie",
      "gongan_marksman",
      "dandan",
      "bingbing",
      "xiangshao",
      "dasi",
      "gongan_swat",
    ] as const;
    const allyBoard: BoardUnitInstance[] = gonganIds.map((id, idx) => ({
      uid: `g${idx + 1}`,
      unitId: id,
      star: 1,
      col: idx < 3 ? 5 : 1,
      row: (idx % 5) + 1,
      equipmentIds: [],
      customStats: makeCustomStats({ maxHp: 6000, ad: 20, range: idx < 3 ? 2 : 6 }),
    }));
    const enemyBoard: BoardUnitInstance[] = [
      {
        uid: "e_boss",
        unitId: "fangkuairen",
        star: 1,
        col: 5,
        row: 3,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 9000, ad: 120 }),
      },
      {
        uid: "e_mid",
        unitId: "runchang",
        star: 1,
        col: 4,
        row: 3,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 9000, ad: 10 }),
      },
      {
        uid: "e_back",
        unitId: "xiaolang",
        star: 1,
        col: 1,
        row: 1,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 9000, ad: 5, range: 6 }),
      },
    ];

    const sim = createCombatSimulation({ allyBoard, enemyBoard, seed: 19 });
    for (let t = 0; t < GONGAN_PRISON_TICK; t += 1) sim.step();

    const banished = sim
      .getRenderSnapshot()
      .units.filter((u) => u.side === "enemy" && u.banishTimer > 0);
    expect(banished.length).toBe(2);
    expect(banished.every((u) => Math.abs(u.banishTimer - 6) < 0.01)).toBe(true);
  });

  it("triggers 上杉家族(6) 85% inheritance without double-counting equipment AD/AP/armor/MR, heals 25% maxHp, and transfers non-core effects past 3-slot cap", () => {
    expect(UESUGI_TIER6_RATIO).toBe(0.85);
    const uesugiIds = [
      "uesugi_apprentice",
      "uesugi_ronin",
      "uesugi_onmyoji",
      "uesugi_blademaster",
      "longge",
      "baiyi",
    ] as const;
    const allyBoard: BoardUnitInstance[] = [
      {
        uid: "u0",
        unitId: uesugiIds[0],
        star: 1,
        col: 5,
        row: 3,
        equipmentIds: ["deathblade", "rabadons_cap"],
        customStats: makeCustomStats({ maxHp: 50, ad: 100, ap: 80, armor: 30, mr: 30 }),
      },
      {
        uid: "u1",
        unitId: uesugiIds[1],
        star: 1,
        col: 4,
        row: 3,
        equipmentIds: ["sword", "rod", "bow"],
        customStats: makeCustomStats({ maxHp: 2000, ad: 50, ap: 50, armor: 20, mr: 20 }),
      },
      ...uesugiIds.slice(2).map((id, idx) => ({
        uid: `u${idx + 2}`,
        unitId: id,
        star: 1 as const,
        col: 1,
        row: idx + 1,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 2000, ad: 40, ap: 40 }),
      })),
    ];

    const enemyBoard: BoardUnitInstance[] = [
      {
        uid: "killer",
        unitId: "dandan",
        star: 1,
        col: 5,
        row: 3,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 5000, ad: 400, attackSpeed: 2.0, range: 3 }),
      },
    ];

    const sim = createCombatSimulation({ allyBoard, enemyBoard, seed: 99 });
    const initUnits = sim.getRenderSnapshot().units;
    const deadBefore = initUnits.find((u) => u.uid === "ally:u0")!;
    const heirBefore = initUnits.find((u) => u.uid === "ally:u1")!;
    const deadAd = deadBefore.ad;
    const deadAp = deadBefore.ap;
    const deadArmor = deadBefore.armor;
    const deadMr = deadBefore.mr;
    const initialAd = heirBefore.ad;
    const initialAp = heirBefore.ap;
    const initialArmor = heirBefore.armor;
    const initialMr = heirBefore.mr;
    const initialDamageDealtPct = heirBefore.damageDealtPct;
    heirBefore.hp = 1000;

    for (let t = 0; t < 40; t += 1) {
      sim.step();
      const dead0 = sim.getRenderSnapshot().units.find((u) => u.uid === "ally:u0")!;
      if (!dead0.alive) break;
    }

    const heirAfter = sim.getRenderSnapshot().units.find((u) => u.uid === "ally:u1")!;
    expect(heirAfter.inheritedCount).toBe(1);
    expect(heirAfter.equipmentIds.length).toBe(5);
    // Exact 85% inheritance of dead's effective stats (which already include deathblade + rabadons_cap)
    // without adding equipment AD/AP/armor/MR a second time on transfer
    expect(heirAfter.ad).toBeCloseTo(initialAd + deadAd * UESUGI_TIER6_RATIO, 2);
    expect(heirAfter.ap).toBeCloseTo(initialAp + deadAp * UESUGI_TIER6_RATIO, 2);
    expect(heirAfter.armor).toBeCloseTo(initialArmor + deadArmor * UESUGI_TIER6_RATIO, 2);
    expect(heirAfter.mr).toBeCloseTo(initialMr + deadMr * UESUGI_TIER6_RATIO, 2);
    // Non-core equipment stats (deathblade +10% & rabadons_cap +15% damage dealt) still transfer onto heir
    expect(heirAfter.damageDealtPct).toBeCloseTo(initialDamageDealtPct + 0.25, 4);
    expect(heirAfter.hp).toBeGreaterThan(1300);
  });

  it("grants standard assassins 55 starting mana while keeping 方块人 at 80", () => {
    const standardAssassins = UNIT_DEFINITIONS.filter(
      (u) => u.role === "assassin" && u.id !== "fangkuairen",
    );
    expect(standardAssassins.length).toBeGreaterThanOrEqual(6);
    for (const u of standardAssassins) {
      expect(u.stats.startMana).toBe(55);
    }
    expect(getUnitDef("fangkuairen")?.stats.startMana).toBe(80);
  });

  it("enters frenzy at 60s and forces draw at 90s when neither side can kill the other", () => {
    const allyBoard: BoardUnitInstance[] = [
      {
        uid: "immortal_a",
        unitId: "dandan",
        star: 1,
        col: 5,
        row: 3,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 9_999_999, ad: 1, armor: 500, mr: 500 }),
      },
    ];
    const enemyBoard: BoardUnitInstance[] = [
      {
        uid: "immortal_e",
        unitId: "longge",
        star: 1,
        col: 5,
        row: 3,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 9_999_999, ad: 1, armor: 500, mr: 500 }),
      },
    ];

    const result = simulateBattleToEnd({ allyBoard, enemyBoard, seed: 1234 });
    expect(result.enteredFrenzy).toBe(true);
    expect(result.winner).toBe("draw");
    expect(result.durationTicks).toBe(MAX_TICKS);
  });

  it("counts multi-trait units, faction emblems, and passive Trait Soul relics accurately", () => {
    const counts = computeBoardTraitCounts(
      [
        { uid: "1", unitId: "baiyi", star: 1, col: 5, row: 1, equipmentIds: ["mihoyo_emblem"] }, // uesugi + shadow + nightowl + mihoyo(emblem)
        { uid: "2", unitId: "boom", star: 1, col: 1, row: 1, equipmentIds: [] }, // rhodes + gacha
        { uid: "3", unitId: "kaibao", star: 1, col: 1, row: 2, equipmentIds: [] }, // mihoyo + brawler + gacha
        { uid: "4", unitId: "fangkuairen", star: 1, col: 5, row: 2, equipmentIds: [] }, // mihoyo + brawler
      ],
      ["soul_mihoyo", "soul_rhodes"],
    );
    expect(counts.uesugi).toBe(1);
    expect(counts.shadow).toBe(1);
    expect(counts.nightowl).toBe(1);
    expect(counts.gacha).toBe(2); // boom + kaibao
    expect(counts.brawler).toBe(2); // kaibao + fangkuairen
    expect(counts.rhodes).toBe(2); // boom + soul_rhodes
    expect(counts.mihoyo).toBe(4); // kaibao + fangkuairen + baiyi(mihoyo_emblem) + soul_mihoyo
  });

  it("triggers 特工(2/4/6/8) Pulse Scan focus/+20% dmg, Riot Foam 3s root, Restorer Hive 10% heal, and 5s interval at 8", () => {
    const agentIds = [
      "agent_scout",
      "agent_informant",
      "agent_shielder",
      "agent_sharpshooter",
      "crime17",
      "hydra",
      "luli",
      "kk",
    ] as const;

    const allyBoard: BoardUnitInstance[] = agentIds.map((id, idx) => ({
      uid: `ag_${idx}`,
      unitId: id,
      star: 1,
      col: idx < 4 ? 5 : 1,
      row: (idx % 5) + 1,
      equipmentIds: [],
      customStats: makeCustomStats({
        maxHp: 3000,
        ad: 10,
        ap: 10,
        attackSpeed: 0.4,
        range: 10,
      }),
    }));

    const enemyBoard: BoardUnitInstance[] = [
      {
        uid: "low_hp_front",
        unitId: "dandan",
        star: 1,
        col: 5,
        row: 3,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 1500, ad: 5, range: 1.2, moveSpeed: 2.0 }),
      },
      {
        uid: "high_hp_back",
        unitId: "longge",
        star: 1,
        col: 1,
        row: 3,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 6000, ad: 5, range: 1.2, moveSpeed: 2.0 }),
      },
    ];

    const sim = createCombatSimulation({ allyBoard, enemyBoard, seed: 303 });
    const firstAgent = sim.getRenderSnapshot().units.find((u) => u.uid === "ally:ag_0")!;
    firstAgent.hp = 1500;

    for (let t = 0; t < AGENT_SUPPORT_INTERVAL_FAST_TICKS; t += 1) {
      sim.step();
    }

    const snap = sim.getRenderSnapshot();
    const highHpEnemy = snap.units.find((u) => u.uid === "enemy:high_hp_back")!;
    const lowHpEnemy = snap.units.find((u) => u.uid === "enemy:low_hp_front")!;
    expect(snap.allyGauge.agentIntervalSec).toBe(5);
    expect(highHpEnemy.pulseScannedBy).toBe("ally");
    expect(lowHpEnemy.pulseScannedBy).toBeNull();
    expect(highHpEnemy.rootTimer).toBeCloseTo(3, 2);
    expect(firstAgent.hp).toBeGreaterThanOrEqual(1780);
    expect(firstAgent.targetUid).toBe("enemy:high_hp_back");

    const sim2 = createCombatSimulation({
      allyBoard: allyBoard.slice(0, 2),
      enemyBoard,
      seed: 303,
    });
    for (let t = 0; t < AGENT_SUPPORT_INTERVAL_FAST_TICKS; t += 1) sim2.step();
    expect(sim2.getRenderSnapshot().allyGauge.agentMarkedUid).toBeNull();
    for (
      let t = AGENT_SUPPORT_INTERVAL_FAST_TICKS;
      t < AGENT_SUPPORT_INTERVAL_DEFAULT_TICKS;
      t += 1
    ) {
      sim2.step();
    }
    expect(sim2.getRenderSnapshot().allyGauge.agentMarkedUid).toBe("enemy:high_hp_back");
  });

  it("triggers 罗德岛(2/4/6/8/10) start mana, AS, lowest-mana battery, AP stacks, sourceless Originium Burst, and +15 team mana", () => {
    const rhodesIds = [
      "rhodes_ranger",
      "rhodes_medic_intern",
      "rhodes_caster",
      "feigu",
      "longge",
      "rhodes_sniper_officer",
      "mingtian",
      "boom",
    ] as const;

    const allyBoard: BoardUnitInstance[] = [
      ...rhodesIds.map((id, idx) => ({
        uid: `rh_${idx}`,
        unitId: id,
        star: 1 as const,
        col: idx < 5 ? 5 : 1,
        row: (idx % 5) + 1,
        equipmentIds: [],
        customStats: makeCustomStats({
          maxHp: 4000,
          ad: 10,
          ap: 100,
          attackSpeed: 1.0,
          startMana: idx < 5 ? 90 : 0, // +10 from Rhodes(2) => first 5 start at 100 and cast on tick 1
          maxMana: 100,
          range: 10,
        }),
      })),
      // Reach 10 Rhodes via 1 emblem + 1 passive soul relic
      {
        uid: "rh_8",
        unitId: "dandan",
        star: 1,
        col: 1,
        row: 4,
        equipmentIds: ["rhodes_emblem"],
        customStats: makeCustomStats({ maxHp: 4000, ad: 10, ap: 100, startMana: 0, range: 10 }),
      },
    ];

    const enemyBoard: BoardUnitInstance[] = [
      {
        uid: "dummy_e",
        unitId: "longge",
        star: 1,
        col: 5,
        row: 3,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 5000, ad: 1, mr: 0, range: 1 }),
      },
    ];

    const sim = createCombatSimulation({
      allyBoard,
      enemyBoard,
      allyItemIds: ["soul_rhodes"],
      seed: 404,
    });
    const beforeSnap = sim.getRenderSnapshot();
    const lowManaAlly = beforeSnap.units.find((u) => u.uid === "ally:rh_6")!;
    expect(beforeSnap.allyTraitCounts.rhodes).toBe(10);
    expect(lowManaAlly.mana).toBe(15);
    expect(lowManaAlly.bonusAttackSpeedPct).toBeCloseTo(0.1, 4);
    // Rhodes(6) +20% AP stacked with soul_rhodes +12% team AP => 134.4
    expect(lowManaAlly.ap).toBeCloseTo(100 * 1.12 * 1.2, 2);
    expect(lowManaAlly.damageDealtPct).toBeCloseTo(0.3, 4);

    sim.step();
    const afterSnap = sim.getRenderSnapshot();
    const enemy = afterSnap.units.find((u) => u.uid === "enemy:dummy_e")!;
    const caster0 = afterSnap.units.find((u) => u.uid === "ally:rh_0")!;
    const totalAllyUnitDealt = afterSnap.units
      .filter((u) => u.side === "ally")
      .reduce((sum, u) => sum + u.damageDealt, 0);

    expect(caster0.rhodesApStacks).toBe(1);
    expect(afterSnap.allyGauge.rhodesBurstCount).toBe(1);
    expect(enemy.damageTaken - totalAllyUnitDealt).toBeGreaterThan(170);
    expect(caster0.mana).toBeGreaterThanOrEqual(15);
  });

  it("charges 光之战士 Limit Break gauge (+2/s, +8/WoL cast), fires once at 100 with AoE magic damage and team shield", () => {
    const wolIds = ["wol_squire", "wol_blm_novice", "wol_paladin", "xiaoyuge"] as const; // 4 WoL => Limit Break II
    const allyBoard: BoardUnitInstance[] = [
      ...wolIds.map((id, idx) => ({
        uid: `w_${idx}`,
        unitId: id,
        star: 1 as const,
        col: 5,
        row: idx + 1,
        equipmentIds: [],
        customStats: makeCustomStats({
          maxHp: 2000,
          ad: 5,
          ap: 100,
          startMana: 90,
          maxMana: 100,
          manaPerAttack: 10,
          attackSpeed: 1.0,
          range: 10,
        }),
      })),
      {
        uid: "non_wol",
        unitId: "dandan",
        star: 1,
        col: 1,
        row: 3,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 1000, ad: 5, ap: 0, startMana: 0, range: 1 }),
      },
    ];

    const enemyBoard: BoardUnitInstance[] = [
      {
        uid: "target_1",
        unitId: "wulaoban",
        star: 1,
        col: 5,
        row: 2,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 5000, ad: 1, mr: 0, range: 1 }),
      },
      {
        uid: "target_2",
        unitId: "juzhang",
        star: 1,
        col: 1,
        row: 4,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 5000, ad: 1, mr: 0, range: 1 }),
      },
    ];

    const sim = createCombatSimulation({ allyBoard, enemyBoard, seed: 505 });
    expect(sim.getRenderSnapshot().allyGauge.wolActive).toBe(true);
    expect(sim.getRenderSnapshot().allyGauge.wolGauge).toBe(20);
    expect(sim.getRenderSnapshot().allyGauge.wolTier).toBe(4);

    let triggeredTick = -1;
    for (let t = 1; t <= 30 * TPS; t += 1) {
      sim.step();
      if (sim.getRenderSnapshot().allyGauge.wolUsed) {
        triggeredTick = t;
        break;
      }
    }
    expect(triggeredTick).toBeGreaterThan(0);

    const snap = sim.getRenderSnapshot();
    const nonWolAlly = snap.units.find((u) => u.uid === "ally:non_wol")!;
    const e1 = snap.units.find((u) => u.uid === "enemy:target_1")!;
    const e2 = snap.units.find((u) => u.uid === "enemy:target_2")!;

    expect(e1.damageTaken).toBeGreaterThanOrEqual(800);
    expect(e2.damageTaken).toBeGreaterThanOrEqual(800);
    // Team shield (20% of 1000 maxHp = 200, plus any guardian/medic healShieldPower bonus)
    expect(nonWolAlly.shield).toBeGreaterThanOrEqual(200);

    const highlightCount = snap.highlights.filter((h) => h.includes("极限技")).length;
    for (let t = 0; t < 5 * TPS; t += 1) sim.step();
    expect(sim.getRenderSnapshot().highlights.filter((h) => h.includes("极限技")).length).toBe(
      highlightCount,
    );
  });

  it("triggers 米卫兵(2/4/6) resist, 版本答案 +20% AD, 孝 stacks (+4%/cast), 50% splash attacks, and unit/signature constellations", () => {
    const mihoyoIds = [
      "mihoyo_traveler",
      "mihoyo_geo_guard",
      "mihoyo_quick_archer",
      "fangkuairen",
      "xiaolang",
      "kaibao",
    ] as const;

    const allyBoard: BoardUnitInstance[] = mihoyoIds.map((id, idx) => ({
      uid: `mh_${idx}`,
      unitId: id,
      star: 1,
      col: idx === 5 ? 4 : 1,
      row: (idx % 5) + 1,
      constellation: idx === 5 ? 5 : 0, // kaibao at +5 constellation
      equipmentIds: idx === 5 ? ["sig_kaibao+4"] : [],
      customStats: makeCustomStats({
        maxHp: 1000,
        ad: 100,
        ap: 50,
        armor: 40,
        mr: 40,
        attackSpeed: 1.0,
        startMana: idx < 3 ? 100 : 0, // 3 teammates cast on tick 1 -> 3 stacks of 孝!
        range: 10,
      }),
    }));

    // Two adjacent enemies within 1 cell so Mihoyo (6) splash hits the secondary target
    const enemyBoard: BoardUnitInstance[] = [
      {
        uid: "e_main",
        unitId: "dandan",
        star: 1,
        col: 5,
        row: 3,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 8000, ad: 1, armor: 0, mr: 0, range: 1 }),
      },
      {
        uid: "e_adj",
        unitId: "longge",
        star: 1,
        col: 5,
        row: 4,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 8000, ad: 1, armor: 0, mr: 0, range: 1 }),
      },
    ];

    const sim = createCombatSimulation({
      allyBoard,
      enemyBoard,
      allyMihoyoVersionAnswerUid: "mh_5",
      seed: 606,
    });
    const initSnap = sim.getRenderSnapshot();
    const answer = initSnap.units.find((u) => u.uid === "ally:mh_5")!;
    const peer = initSnap.units.find((u) => u.uid === "ally:mh_0")!;

    // Mihoyo(2): +10% armor/mr
    expect(peer.armor).toBeCloseTo(44, 1);
    expect(peer.mr).toBeCloseTo(44, 1);

    // Constellation +5 on unit (+10% HP, +60% AD, +30% AS, +50% tenacity) + sig_kaibao+4 (+10% HP, +60% AD, +30% AS) + Mihoyo(4) (+30% AD)
    expect(answer.isMihoyoVersionAnswer).toBe(true);
    expect(answer.name).toBe(`${getUnitDef("kaibao")!.name}+5`);
    expect(answer.tenacity).toBeGreaterThanOrEqual(0.5);
    expect(answer.ad).toBeGreaterThan(250);

    const adBaseWithAnswer = answer.ad;
    // Step 15 ticks so 3 teammates cast (stacking 孝) and answer performs basic attack with 50% splash
    for (let t = 0; t < 15; t += 1) sim.step();
    const afterSnap = sim.getRenderSnapshot();
    const answerAfter = afterSnap.units.find((u) => u.uid === "ally:mh_5")!;
    const adjEnemy = afterSnap.units.find((u) => u.uid === "enemy:e_adj")!;

    expect(answerAfter.mihoyoXiaoStacks).toBeGreaterThanOrEqual(3);
    expect(afterSnap.allyGauge.mihoyoXiaoStacks).toBeGreaterThanOrEqual(3);
    // Effective attack damage with 孝 stacks (+4%/stack) exceeds base answer.ad on 0-armor enemy
    expect(answerAfter.damageDealt).toBeGreaterThan(adBaseWithAnswer * 1.1);
    expect(adjEnemy.damageTaken).toBeGreaterThan(0);
    expect(afterSnap.allyGauge.mihoyoTier).toBe(6);
  });

  it("triggers 塔科夫(6) start shield, loot drops, and Insurance Extract fatal-damage save", () => {
    const tarkovIds = [
      "tarkov_hatchet",
      "tarkov_scav",
      "tarkov_pmc",
      "tarkov_medic",
      "tarkov_raider",
      "tarkov_reshala_guard",
    ] as const;

    const allyBoard: BoardUnitInstance[] = tarkovIds.map((id, idx) => ({
      uid: `tk_${idx}`,
      unitId: id,
      star: 1,
      col: idx === 0 ? 5 : 1,
      row: (idx % 5) + 1,
      equipmentIds: [],
      customStats: makeCustomStats({
        maxHp: idx === 0 ? 300 : 2500,
        ad: 120,
        range: 8,
        attackSpeed: 1.5,
      }),
    }));

    const enemyBoard: BoardUnitInstance[] = [
      {
        uid: "e_nuker",
        unitId: "dandan",
        star: 1,
        col: 5,
        row: 1,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 600, ad: 800, range: 6, attackSpeed: 1.0 }),
      },
    ];

    const sim = createCombatSimulation({ allyBoard, enemyBoard, seed: 707 });
    const front = sim.getRenderSnapshot().units.find((u) => u.uid === "ally:tk_0")!;
    // Tarkov(6) grants 24% start shield
    expect(front.shield).toBeGreaterThan(60);

    const res = sim.runToEnd();
    const frontEnd = sim.getRenderSnapshot().units.find((u) => u.uid === "ally:tk_0")!;
    expect(frontEnd.tarkovInsuranceUsed).toBe(true);
    expect(res.allyTarkovLoot ?? 0).toBeGreaterThanOrEqual(1);
  });

  it("applies 自由市场 team-wide long/short stock effects, respects <2 halt freeze, enemy mirror fallback, and 机械飞升(2) turret summon", () => {
    // 1. Long positions apply team-wide stats (including non-Free-Market allies) & Mecha(2) summons combat turret
    const market = createInitialFreeMarketState();
    market.positions.push(
      {
        uid: "stk_hp",
        stockId: "stock_hp",
        side: "long",
        leverage: 2,
        margin: 20,
        entryPrice: 10,
        shares: 4, // notional = 40g -> +480 maxHp
        openedRound: 1,
      },
      {
        uid: "stk_ad",
        stockId: "stock_ad",
        side: "long",
        leverage: 1,
        margin: 10,
        entryPrice: 10,
        shares: 1, // notional = 10g -> +12 AD
        openedRound: 1,
      },
    );
    const longEffects = computeFreeMarketTeamEffects(market, true);

    const allyBoard: BoardUnitInstance[] = [
      {
        uid: "fm1",
        unitId: "market_sniper",
        star: 1,
        col: 1,
        row: 1,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 1000, ad: 50, range: 4 }),
      },
      {
        uid: "fm2",
        unitId: "market_tycoon",
        star: 1,
        col: 1,
        row: 2,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 1000, ad: 50, range: 3 }),
      },
      {
        uid: "non_fm",
        unitId: "longge",
        star: 1,
        col: 5,
        row: 3,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 1000, ad: 50, range: 1 }),
      },
    ];
    const enemyBoard: BoardUnitInstance[] = [
      {
        uid: "e_fm1",
        unitId: "market_analyst",
        star: 1,
        col: 5,
        row: 1,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 1000, ad: 50, range: 2 }),
      },
      {
        uid: "e_fm2",
        unitId: "market_guard",
        star: 1,
        col: 5,
        row: 2,
        equipmentIds: [],
        customStats: makeCustomStats({ maxHp: 1000, ad: 50, range: 1 }),
      },
    ];

    const sim = createCombatSimulation({
      allyBoard,
      enemyBoard,
      allyFreeMarketMod: longEffects.modifier,
      allyFreeMarketBadges: longEffects.summaryBadges,
      seed: 808,
    });
    const snap = sim.getRenderSnapshot();
    // Mecha(2) (market_sniper + market_tycoon) summons an ally mechanical turret at battle start
    const turrets = snap.units.filter((u) => u.side === "ally" && u.isSummon);
    expect(turrets.length).toBe(1);
    expect(snap.allyGauge.freeMarketTier).toBe(2);
    expect(snap.allyGauge.freeMarketBadges.length).toBeGreaterThanOrEqual(2);

    // Non-Free-Market ally ALSO receives team-wide stock bonuses (+480 HP)
    const nonFmAlly = snap.units.find((u) => u.uid === "ally:non_fm")!;
    expect(nonFmAlly.maxHp).toBe(1480);

    // Enemy PVP mirror with Free Market(2) receives fallback balanced team bonus (> 1000 HP)
    const enemyMirrorUnit = snap.units.find((u) => u.uid === "enemy:e_fm1")!;
    expect(enemyMirrorUnit.maxHp).toBeGreaterThan(1000);

    // 2. When Free Market < 2 (halted), allyFreeMarketMod is ignored even if passed
    const haltedSim = createCombatSimulation({
      allyBoard: [allyBoard[2]], // only longge (0 Free Market)
      enemyBoard: [enemyBoard[0]],
      allyFreeMarketMod: longEffects.modifier,
      allyFreeMarketBadges: longEffects.summaryBadges,
      seed: 809,
    });
    const haltedSnap = haltedSim.getRenderSnapshot();
    expect(haltedSnap.allyGauge.freeMarketTier).toBe(0);
    expect(haltedSnap.units.find((u) => u.uid === "ally:non_fm")!.maxHp).toBe(1000);

    // 3. Leveraged shorting reduces team stats cleanly with safety floors & short pen reduces damage
    const shortMarket = createInitialFreeMarketState();
    shortMarket.positions.push(
      {
        uid: "short_hp",
        stockId: "stock_hp",
        side: "short",
        leverage: 3,
        margin: 50,
        entryPrice: 10,
        shares: 15, // notional = -150g -> clamped at -1200 HP, safety floor keeps >= 35% base HP
        openedRound: 1,
      },
      {
        uid: "short_pen",
        stockId: "stock_pen",
        side: "short",
        leverage: 3,
        margin: 30,
        entryPrice: 10,
        shares: 9, // notional = -90g -> damageDealtPct clamped to -35%
        openedRound: 1,
      },
    );
    const shortEffects = computeFreeMarketTeamEffects(shortMarket, true);
    expect(shortEffects.modifier.damageDealtPct).toBeCloseTo(-0.35, 5);

    const shortSim = createCombatSimulation({
      allyBoard: [allyBoard[0], allyBoard[1]],
      enemyBoard: [
        {
          uid: "dummy",
          unitId: "longge",
          star: 1,
          col: 5,
          row: 1,
          equipmentIds: [],
          customStats: makeCustomStats({ maxHp: 5000, ad: 1, armor: 0, mr: 0, range: 1 }),
        },
      ],
      allyFreeMarketMod: shortEffects.modifier,
      seed: 810,
    });
    const shortAlly = shortSim.getRenderSnapshot().units.find((u) => u.uid === "ally:fm1")!;
    // Base maxHp is 1000, -1200 clamped by safety floor 35% -> 350 HP (never <= 0)
    expect(shortAlly.maxHp).toBe(350);

    const normalSim = createCombatSimulation({
      allyBoard: [allyBoard[0], allyBoard[1]],
      enemyBoard: [
        {
          uid: "dummy",
          unitId: "longge",
          star: 1,
          col: 5,
          row: 1,
          equipmentIds: [],
          customStats: makeCustomStats({ maxHp: 5000, ad: 1, armor: 0, mr: 0, range: 1 }),
        },
      ],
      seed: 810,
    });
    for (let t = 0; t < TPS * 3; t += 1) {
      shortSim.step();
      normalSim.step();
    }
    const shortDummy = shortSim.getRenderSnapshot().units.find((u) => u.uid === "enemy:dummy")!;
    const normalDummy = normalSim.getRenderSnapshot().units.find((u) => u.uid === "enemy:dummy")!;
    // Net shorting penetration reduces damage dealt so enemy retains more HP
    expect(shortDummy.hp).toBeGreaterThan(normalDummy.hp);
  });

  it("emits deterministic vfxEvents, CRIT! text, deathTick, and spriteKey without altering RNG determinism", () => {
    const allyBoard: BoardUnitInstance[] = [
      {
        uid: "hero",
        unitId: "uesugi_blademaster",
        star: 2,
        col: 5,
        row: 3,
        equipmentIds: [],
        customStats: makeCustomStats({
          maxHp: 2200,
          ad: 240,
          critChance: 1.0,
          attackSpeed: 1.25,
          range: 1.5,
        }),
      },
      {
        uid: "mage",
        unitId: "rhodes_caster",
        star: 1,
        col: 2,
        row: 2,
        equipmentIds: [],
      },
    ];
    const enemyBoard: BoardUnitInstance[] = [
      {
        uid: "r5_1",
        unitId: "pve_r5_1",
        star: 1,
        col: 5,
        row: 3,
        equipmentIds: [],
        spriteKey: "pve_r5_boss",
        customName: "铁甲鸽队长",
        customRole: "tank",
        customCost: 3,
        customStats: makeCustomStats({
          maxHp: 380,
          ad: 35,
          armor: 10,
          mr: 10,
          range: 1.3,
        }),
      },
    ];

    const resA = simulateBattleToEnd({ allyBoard, enemyBoard, seed: 9091 });
    const resB = simulateBattleToEnd({ allyBoard, enemyBoard, seed: 9091 });
    expect(resA).toEqual(resB);
    expect(resA.winner).toBe("ally");

    const sim1 = createCombatSimulation({ allyBoard, enemyBoard, seed: 9091 });
    const sim2 = createCombatSimulation({ allyBoard, enemyBoard, seed: 9091 });

    const seenVfxIds = new Set<string>();
    let sawCritText = false;
    let sawBossDeathTick = false;
    let bossSpriteKey: string | undefined;

    for (let t = 0; t < TPS * 6; t += 1) {
      const alive1 = sim1.step();
      sim2.step();
      const snap1 = sim1.getRenderSnapshot();
      const snap2 = sim2.getRenderSnapshot();

      expect(snap1.vfxEvents).toEqual(snap2.vfxEvents);
      expect(snap1.floatingTexts).toEqual(snap2.floatingTexts);

      for (const evt of snap1.vfxEvents) {
        seenVfxIds.add(evt.vfxId);
      }
      if (snap1.floatingTexts.some((ft) => ft.text.startsWith("CRIT! "))) {
        sawCritText = true;
      }
      const boss = snap1.units.find((u) => u.uid === "enemy:r5_1");
      if (boss) {
        bossSpriteKey = boss.spriteKey;
        if (!boss.alive && boss.deathTick >= 0) {
          sawBossDeathTick = true;
        }
      }
      if (!alive1) break;
    }

    expect(bossSpriteKey).toBe("pve_r5_boss");
    expect(seenVfxIds.has("vfx_crit_burst")).toBe(true);
    expect(seenVfxIds.has("vfx_unit_death")).toBe(true);
    expect(sawCritText).toBe(true);
    expect(sawBossDeathTick).toBe(true);
  });

  it("distinguishes lifesteal (basic attacks only) from omnivamp (skills too) and excludes thorns", () => {
    const enemyAttacker = (overrides: Partial<BaseUnitStats> = {}): BoardUnitInstance[] => [
      {
        uid: "dummy",
        unitId: "gongan_rookie",
        star: 1,
        col: 5,
        row: 3,
        equipmentIds: [],
        customStats: makeCustomStats({
          maxHp: 6000,
          ad: 80,
          ap: 0,
          attackSpeed: 2.0,
          armor: 0,
          mr: 0,
          range: 4.5,
          maxMana: 9999,
          ...overrides,
        }),
      },
    ];

    const runCaster = (vamp: { lifesteal?: number; omnivamp?: number }) => {
      const sim = createCombatSimulation({
        allyBoard: [
          {
            uid: "caster",
            unitId: "rhodes_caster",
            star: 2,
            col: 5,
            row: 3,
            equipmentIds: [],
            customRole: "warrior",
            customStats: makeCustomStats({
              maxHp: 3000,
              ad: 1,
              ap: 500,
              attackSpeed: 0.5,
              armor: 0,
              mr: 0,
              range: 4.5,
              startMana: 20,
              maxMana: 100,
              manaPerAttack: 40,
              lifesteal: vamp.lifesteal ?? 0,
              omnivamp: vamp.omnivamp ?? 0,
            }),
          },
        ],
        enemyBoard: enemyAttacker({ ad: 160, attackSpeed: 2.5 }),
        seed: 7071,
      });
      for (let t = 0; t < TPS * 3; t += 1) {
        if (!sim.step()) break;
      }
      return sim.getRenderSnapshot().units.find((u) => u.uid === "ally:caster")!;
    };

    const casterNone = runCaster({});
    const casterLifesteal = runCaster({ lifesteal: 0.8 });
    const casterOmnivamp = runCaster({ omnivamp: 0.8 });

    // Confirm arcane_blast actually fired so skill-damage difference is measurable
    expect(casterNone.lastCastTick).toBeGreaterThanOrEqual(0);
    expect(casterNone.damageDealt).toBeGreaterThan(500);
    expect(casterNone.hp).toBeLessThan(casterNone.maxHp);

    // Lifesteal heals ONLY basic attacks (ad: 1 -> < 5 HP diff), NOT skill casts
    expect(casterLifesteal.hp - casterNone.hp).toBeLessThan(5);
    // Omnivamp heals substantially on the arcane_blast skill damage
    expect(casterOmnivamp.hp - casterLifesteal.hp).toBeGreaterThan(300);

    // Lifesteal DOES heal substantially when damage comes from basic attacks
    const runAutoBrawler = (lifesteal: number) => {
      const sim = createCombatSimulation({
        allyBoard: [
          {
            uid: "bruiser",
            unitId: "gongan_rookie",
            star: 1,
            col: 5,
            row: 3,
            equipmentIds: [],
            customStats: makeCustomStats({
              maxHp: 3000,
              ad: 200,
              attackSpeed: 0.9,
              armor: 0,
              mr: 0,
              range: 4.5,
              maxMana: 9999,
              lifesteal,
            }),
          },
        ],
        enemyBoard: enemyAttacker({ ad: 150, attackSpeed: 1.5 }),
        seed: 7072,
      });
      for (let t = 0; t < TPS * 3; t += 1) {
        if (!sim.step()) break;
      }
      return sim.getRenderSnapshot().units.find((u) => u.uid === "ally:bruiser")!;
    };
    const autoNone = runAutoBrawler(0);
    const autoVamp = runAutoBrawler(0.5);
    expect(autoVamp.hp - autoNone.hp).toBeGreaterThan(150);

    // Thorns reflected magic damage must NEVER heal the reflector via omnivamp
    const runThornsCheck = (omnivamp: number) => {
      const sim = createCombatSimulation({
        allyBoard: [
          {
            uid: "attacker",
            unitId: "gongan_rookie",
            star: 1,
            col: 5,
            row: 3,
            equipmentIds: [],
            customStats: makeCustomStats({
              maxHp: 3000,
              ad: 60,
              attackSpeed: 1.2,
              armor: 0,
              mr: 0,
              range: 5.0,
              maxMana: 9999,
            }),
          },
        ],
        enemyBoard: [
          {
            uid: "reflector",
            unitId: "uesugi_ronin",
            star: 1,
            col: 5,
            row: 3,
            equipmentIds: ["bramble_vest"],
            customStats: makeCustomStats({
              maxHp: 3000,
              ad: 1,
              attackSpeed: 0.5,
              armor: 0,
              mr: 0,
              range: 0.2,
              moveSpeed: 0,
              maxMana: 9999,
              omnivamp,
            }),
          },
        ],
        seed: 7073,
      });
      for (let t = 0; t < TPS * 4; t += 1) {
        if (!sim.step()) break;
      }
      const snap = sim.getRenderSnapshot();
      return {
        ally: snap.units.find((u) => u.uid === "ally:attacker")!,
        reflector: snap.units.find((u) => u.uid === "enemy:reflector")!,
      };
    };
    const thornsBase = runThornsCheck(0);
    const thornsHighVamp = runThornsCheck(0.9);
    expect(thornsBase.reflector.hp).toBeLessThan(thornsBase.reflector.maxHp);
    expect(thornsBase.ally.damageTaken).toBeGreaterThan(0);
    expect(thornsHighVamp.reflector.hp).toBe(thornsBase.reflector.hp);
  });

  it("activates Brawler (2) lifesteal cleanly via unified unit.lifesteal", () => {
    const sim = createCombatSimulation({
      allyBoard: [
        { uid: "b1", unitId: "uesugi_ronin", star: 1, col: 5, row: 2, equipmentIds: [] },
        { uid: "b2", unitId: "wol_paladin", star: 1, col: 5, row: 4, equipmentIds: [] },
      ],
      enemyBoard: [
        { uid: "e1", unitId: "gongan_rookie", star: 1, col: 5, row: 3, equipmentIds: [] },
      ],
      seed: 7074,
    });
    const b1 = sim.getRenderSnapshot().units.find((u) => u.uid === "ally:b1")!;
    const e1 = sim.getRenderSnapshot().units.find((u) => u.uid === "enemy:e1")!;
    expect(b1.lifesteal).toBeCloseTo(0.1, 4);
    expect(b1.omnivamp).toBe(0);
    expect(e1.lifesteal).toBe(0);
  });

  it("reworks shd_hunter into support healer that heals all living allies and grants equal barrier shield", () => {
    const def = getUnitDef("shd_hunter")!;
    expect(def.role).toBe("support");
    expect(def.factions).toEqual(["agent", "medic"]);
    expect(def.skill.kind).toBe("team_heal_barrier");

    const sim = createCombatSimulation({
      allyBoard: [
        {
          uid: "hunter",
          unitId: "shd_hunter",
          star: 1,
          col: 1,
          row: 3,
          equipmentIds: [],
          customStats: makeCustomStats({
            maxHp: 1200,
            ad: 40,
            ap: 200,
            attackSpeed: 1.0,
            healShieldPower: 0.5,
            startMana: 90,
            maxMana: 100,
            manaPerAttack: 10,
            range: 5.0,
          }),
        },
        {
          uid: "injured_front",
          unitId: "dandan",
          star: 1,
          col: 5,
          row: 3,
          equipmentIds: [],
          customStats: makeCustomStats({ maxHp: 2000, ad: 1, attackSpeed: 0.2, range: 1.2 }),
        },
      ],
      enemyBoard: [
        {
          uid: "target_dummy",
          unitId: "gongan_rookie",
          star: 1,
          col: 5,
          row: 3,
          equipmentIds: [],
          customStats: makeCustomStats({ maxHp: 5000, ad: 0, attackSpeed: 0.5, range: 1.0 }),
        },
      ],
      seed: 7075,
    });

    const beforeSnap = sim.getRenderSnapshot();
    const frontBefore = beforeSnap.units.find((u) => u.uid === "ally:injured_front")!;
    const hunterBefore = beforeSnap.units.find((u) => u.uid === "ally:hunter")!;
    frontBefore.hp = 1000;
    hunterBefore.hp = 800;

    // Step until after shd_hunter's first cast
    for (let t = 0; t < TPS * 2; t += 1) {
      sim.step();
      if (sim.getRenderSnapshot().units.find((u) => u.uid === "ally:hunter")!.lastCastTick >= 0) {
        break;
      }
    }

    const afterSnap = sim.getRenderSnapshot();
    const frontAfter = afterSnap.units.find((u) => u.uid === "ally:injured_front")!;
    const hunterAfter = afterSnap.units.find((u) => u.uid === "ally:hunter")!;
    expect(hunterAfter.lastCastTick).toBeGreaterThanOrEqual(0);
    // Expected heal & barrier = 1.45 * 200 * (1 + 0.5) = 435
    expect(frontAfter.hp).toBeCloseTo(1435, 1);
    expect(frontAfter.shield).toBeCloseTo(435, 1);
    expect(hunterAfter.hp).toBeCloseTo(1200, 1);
    expect(hunterAfter.shield).toBeCloseTo(435, 1);
  });

  it("applies v0.2 roguelike combat items, unit permanent buffs, Thief's Gloves, excess crit conversion, and Mihoyo virtual constellation", () => {
    // 1. shield_brooch, focus_lens, first_aid_spray, crowbar (>75% HP), piggy_bank (gold scaling capped at 100g),
    //    iron_discipline (3x3 aura + ironAuraCells), glass_cannon (-50% maxHp, +50% AD/AP), excess critChance -> critDamage
    const sim = createCombatSimulation({
      allyBoard: [
        {
          uid: "front",
          unitId: "dandan",
          star: 1,
          col: 5,
          row: 3,
          equipmentIds: [],
          buffs: { ironDiscipline: 1, adPct: 0.5, apPct: 0.5, maxHpPct: -0.5, critChance: 1.2 },
          customStats: makeCustomStats({
            maxHp: 1000,
            ad: 100,
            ap: 100,
            armor: 20,
            mr: 20,
            critChance: 0.1,
            critDamage: 2.0,
            range: 5.0,
          }),
        },
        {
          uid: "adj",
          unitId: "uesugi_apprentice",
          star: 1,
          col: 4,
          row: 2,
          equipmentIds: [],
          customStats: makeCustomStats({ maxHp: 1000, ad: 50, armor: 20, mr: 20, range: 5.0 }),
        },
        {
          uid: "far",
          unitId: "rhodes_ranger",
          star: 1,
          col: 1,
          row: 1,
          equipmentIds: [],
          customStats: makeCustomStats({ maxHp: 1000, ad: 50, armor: 20, mr: 20, range: 5.0 }),
        },
      ],
      enemyBoard: [
        {
          uid: "dummy",
          unitId: "dandan",
          star: 1,
          col: 5,
          row: 3,
          equipmentIds: ["thiefs_gloves"],
          customStats: makeCustomStats({ maxHp: 2000, ad: 10, armor: 0, mr: 0, range: 1.0 }),
        },
      ],
      allyItemIds: [
        "shield_brooch",
        "focus_lens",
        "first_aid_spray",
        "crowbar",
        "piggy_bank",
        "will_o_wisp",
      ],
      allyGold: 150, // piggy_bank caps at 100g = +20% damageDealtPct
      seed: 9101,
    });
    const snap = sim.getRenderSnapshot();
    const front = snap.units.find((u) => u.uid === "ally:front")!;
    const adj = snap.units.find((u) => u.uid === "ally:adj")!;
    const far = snap.units.find((u) => u.uid === "ally:far")!;
    const dummy = snap.units.find((u) => u.uid === "enemy:dummy")!;

    // glass_cannon (-50% maxHp, +50% AD/AP), focus_lens (+5% crit), first_aid_spray (+10% hsp -> shield 20% * 1.1)
    expect(front.maxHp).toBe(500);
    expect(front.ad).toBeCloseTo(150, 1);
    expect(front.ap).toBeCloseTo(150, 1);
    expect(front.shield).toBeCloseTo(500 * 0.2 * 1.1, 1);
    // excess crit: 0.10 + 1.20 + 0.05 = 1.35 -> 1.0 critChance & +0.35 critDamage (2.35)
    expect(front.critChance).toBeCloseTo(1.0, 4);
    expect(front.critDamage).toBeCloseTo(2.35, 4);
    expect(front.damageDealtPct).toBeCloseTo(0.2, 4);

    // iron_discipline 3x3 aura buffs front (5,3) and adj (4,2), but NOT far (1,1)
    expect(front.armor).toBeCloseTo(40, 1);
    expect(adj.armor).toBeCloseTo(40, 1);
    expect(far.armor).toBeCloseTo(20, 1);
    expect(snap.ironAuraCells).toContainEqual({ side: "ally", col: 4, row: 2 });
    expect(snap.ironAuraCells).not.toContainEqual({ side: "ally", col: 0, row: 0 });

    // Thief's Gloves generates 2 virtual completed items into effectiveEquipmentIds on enemy dummy, increasing stats above base
    expect(dummy.effectiveEquipmentIds.length).toBe(3);
    expect(dummy.effectiveEquipmentIds[0]).toBe("thiefs_gloves");
    expect(dummy.maxHp).toBeGreaterThan(2000);

    // 2. will_o_wisp deals 12% dead non-summon enemy maxHp magic splash within 1.5 cells (including final kill)
    const wispSim = createCombatSimulation({
      allyBoard: [
        {
          uid: "killer",
          unitId: "bingbing",
          star: 1,
          col: 5,
          row: 3,
          equipmentIds: [],
          customStats: makeCustomStats({ maxHp: 2000, ad: 500, armor: 0, mr: 0, range: 6.0 }),
        },
      ],
      enemyBoard: [
        {
          uid: "fragile",
          unitId: "gongan_rookie",
          star: 1,
          col: 5,
          row: 3,
          equipmentIds: [],
          customFactions: ["gongan"],
          customStats: makeCustomStats({ maxHp: 1000, ad: 1, armor: 0, mr: 0, range: 1.0 }),
        },
        {
          uid: "neighbor",
          unitId: "uesugi_apprentice",
          star: 1,
          col: 5,
          row: 4,
          equipmentIds: [],
          customFactions: ["uesugi"],
          customStats: makeCustomStats({ maxHp: 2000, ad: 1, armor: 0, mr: 0, range: 1.0 }),
        },
        {
          uid: "distant",
          unitId: "rhodes_ranger",
          star: 1,
          col: 1,
          row: 1,
          equipmentIds: [],
          customFactions: ["rhodes"],
          customStats: makeCustomStats({ maxHp: 2000, ad: 1, armor: 0, mr: 0, range: 1.0 }),
        },
      ],
      allyItemIds: ["will_o_wisp"],
      seed: 9102,
    });
    for (let t = 0; t < TPS * 3; t += 1) {
      wispSim.step();
      if (wispSim.getRenderSnapshot().units.find((u) => u.uid === "enemy:fragile")!.hp <= 0) break;
    }
    const afterKill = wispSim.getRenderSnapshot();
    const neighbor = afterKill.units.find((u) => u.uid === "enemy:neighbor")!;
    const distant = afterKill.units.find((u) => u.uid === "enemy:distant")!;
    // neighbor takes 12% of 1000 = 120 magic damage; distant (>1.5 cells) takes 0
    expect(neighbor.damageTaken).toBeGreaterThanOrEqual(120);
    expect(distant.damageTaken).toBe(0);

    // 3. recruit_order_mihoyo grants +1 virtual constellation capped at +6
    const invSim = createCombatSimulation({
      allyBoard: [
        { uid: "m", unitId: "kaibao", star: 1, col: 5, row: 3, constellation: 0, equipmentIds: [] },
      ],
      enemyBoard: [{ uid: "e", unitId: "dandan", star: 1, col: 5, row: 3, equipmentIds: [] }],
      allyItemIds: ["recruit_order_mihoyo"],
      seed: 9103,
    });
    const mUnit = invSim.getRenderSnapshot().units.find((u) => u.uid === "ally:m")!;
    expect(mUnit.name).toContain("+1");
    expect(mUnit.maxHp).toBeGreaterThan(getUnitDef("kaibao")!.stats.maxHp);
  });
});
