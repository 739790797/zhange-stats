import { describe, expect, it } from "vitest";
import { UNIT_DEFINITIONS, STANDARD_UNIT_DEFINITIONS } from "@/features/autochess/data/units";
import { createCombatSimulation } from "@/features/autochess/engine/combat";
import { evaluateTeamCombatPower } from "@/features/autochess/engine/powerRating";
import {
  DEFAULT_FALLBACK_SKILL,
  MECHA_TURRET_SKILL,
  buildSkillTextParts,
  formatExpandedSkillSummary,
  resolveSkillSpecForStar,
} from "@/features/autochess/engine/skillScaling";
import type { BaseUnitStats, BoardUnitInstance, UnitStar } from "@/features/autochess/engine/types";

function fixedStats(partial: Partial<BaseUnitStats> = {}): BaseUnitStats {
  return {
    maxHp: 2000,
    ad: 100,
    ap: 100,
    attackSpeed: 1.0,
    critChance: 0,
    critDamage: 2.0,
    armor: 0,
    mr: 0,
    armorPenFlat: 0,
    armorPenPct: 0,
    magicPenFlat: 0,
    magicPenPct: 0,
    tenacity: 0,
    healShieldPower: 0,
    lifesteal: 0,
    omnivamp: 0,
    range: 4.5,
    moveSpeed: 0,
    maxMana: 100,
    startMana: 100,
    manaPerAttack: 10,
    manaOnHit: 0,
    ...partial,
  };
}

describe("autochess star-scaled unit skills", () => {
  it("configures strictly increasing 1★/2★/3★ skill ratios and expanded templates across all 62 units", () => {
    expect(UNIT_DEFINITIONS).toHaveLength(62);
    expect(STANDARD_UNIT_DEFINITIONS).toHaveLength(60);

    for (const unit of UNIT_DEFINITIONS) {
      const sk = unit.skill;
      expect(sk.summaryTemplate, `${unit.id} missing summaryTemplate`).toBeTruthy();
      expect(sk.ratioByStar, `${unit.id} missing ratioByStar`).toHaveLength(3);
      const [r1, r2, r3] = sk.ratioByStar!;
      expect(r2, `${unit.id} 2★ ratio must exceed 1★`).toBeGreaterThan(r1);
      expect(r3, `${unit.id} 3★ ratio must exceed 2★`).toBeGreaterThan(r2);
      expect(sk.ratio).toBe(r1);
      expect(sk.summary).toBe(formatExpandedSkillSummary(sk));

      const parts = buildSkillTextParts(sk);
      expect(parts.some((p) => p.kind === "scaled" && p.values.length === 3)).toBe(true);
    }

    expect(DEFAULT_FALLBACK_SKILL.ratioByStar).toEqual([0.3, 0.38, 0.48]);
    expect(MECHA_TURRET_SKILL.ratioByStar).toEqual([1.85, 2.4, 3.1]);
  });

  it("scales offensive damage skills, heals, fortify shields, and attack_mode buffs by star in combat", () => {
    // 1. Offensive snipe_shot (bingbing: 235%/340%/505%) with fixed stats isolates skill ratio scaling
    const snipeDamages: number[] = [];
    for (const star of [1, 2, 3] as const) {
      const sim = createCombatSimulation({
        allyBoard: [
          {
            uid: "sniper",
            unitId: "bingbing",
            star,
            col: 1,
            row: 3,
            equipmentIds: [],
            customStats: fixedStats({ ad: 100, critChance: 0 }),
          },
        ],
        enemyBoard: [
          {
            uid: "dummy",
            unitId: "gongan_rookie",
            star: 1,
            col: 5,
            row: 3,
            equipmentIds: [],
            customStats: fixedStats({ maxHp: 5000, ad: 0, startMana: 0, armor: 0 }),
          },
        ],
        seed: 101,
      });
      sim.step(); // tick 1 casts immediately at startMana=100
      const dummy = sim.getRenderSnapshot().units.find((u) => u.uid === "enemy:dummy")!;
      snipeDamages.push(5000 - dummy.hp);
    }
    expect(snipeDamages).toEqual([235, 340, 505]);

    // 2. attack_mode (market_trader: +30%/45%/70% AD/AP for 5s) scales post-cast basic attack damage
    const traderPostCastHit: number[] = [];
    for (const star of [1, 2, 3] as const) {
      const sim = createCombatSimulation({
        allyBoard: [
          {
            uid: "trader",
            unitId: "market_trader",
            star,
            col: 5,
            row: 3,
            equipmentIds: [],
            customStats: fixedStats({ ad: 100, range: 4.5, startMana: 100, critChance: 0 }),
          },
        ],
        enemyBoard: [
          {
            uid: "dummy",
            unitId: "gongan_rookie",
            star: 1,
            col: 5,
            row: 3,
            equipmentIds: [],
            customStats: fixedStats({ maxHp: 5000, ad: 0, startMana: 0, armor: 0 }),
          },
        ],
        seed: 102,
      });
      sim.step(); // tick 1: casts attack_mode
      sim.step(); // tick 2: first basic attack under star-scaled attack_mode
      const dummy = sim.getRenderSnapshot().units.find((u) => u.uid === "enemy:dummy")!;
      traderPostCastHit.push(Math.round(5000 - dummy.hp));
    }
    expect(traderPostCastHit).toEqual([130, 145, 170]);

    // 3. fortify_shield (gongan_rookie: 24%/32%/44% shield) scales shield WITHOUT inflating +30% secondary buff
    const shieldResults: { shield: number; hitDmg: number }[] = [];
    for (const star of [1, 2, 3] as const) {
      const sim = createCombatSimulation({
        allyBoard: [
          {
            uid: "tank",
            unitId: "gongan_rookie",
            star,
            col: 5,
            row: 3,
            equipmentIds: [],
            customStats: fixedStats({ maxHp: 1000, ad: 100, range: 4.5, startMana: 100 }),
          },
        ],
        enemyBoard: [
          {
            uid: "dummy",
            unitId: "gongan_rookie",
            star: 1,
            col: 5,
            row: 3,
            equipmentIds: [],
            customStats: fixedStats({ maxHp: 5000, ad: 0, startMana: 0, armor: 0 }),
          },
        ],
        seed: 103,
      });
      sim.step(); // tick 1: casts fortify_shield
      const tankAfterCast = sim.getRenderSnapshot().units.find((u) => u.uid === "ally:tank")!;
      sim.step(); // tick 2: basic attack still gets +30% (130), not +44%
      const dummy = sim.getRenderSnapshot().units.find((u) => u.uid === "enemy:dummy")!;
      shieldResults.push({
        shield: Math.round(tankAfterCast.shield),
        hitDmg: Math.round(5000 - dummy.hp),
      });
    }
    expect(shieldResults).toEqual([
      { shield: 240, hitDmg: 130 },
      { shield: 320, hitDmg: 130 },
      { shield: 440, hitDmg: 130 },
    ]);

    // 4. ally_heal (rhodes_medic_intern: 260%/350%/480%) & team_barrier (juzhang: 260%/350%/480%)
    const healAmounts: number[] = [];
    const barrierAmounts: number[] = [];
    for (const star of [1, 2, 3] as const) {
      const healSim = createCombatSimulation({
        allyBoard: [
          {
            uid: "medic",
            unitId: "rhodes_medic_intern",
            star,
            col: 1,
            row: 3,
            equipmentIds: [],
            customStats: fixedStats({ ap: 100, startMana: 100 }),
          },
        ],
        enemyBoard: [
          {
            uid: "dummy",
            unitId: "gongan_rookie",
            star: 1,
            col: 5,
            row: 3,
            equipmentIds: [],
            customStats: fixedStats({ maxHp: 5000, ad: 0, startMana: 0 }),
          },
        ],
        seed: 105,
      });
      const medicPre = healSim.getRenderSnapshot().units.find((u) => u.uid === "ally:medic")!;
      medicPre.hp = 1000;
      healSim.step();
      const medicPost = healSim.getRenderSnapshot().units.find((u) => u.uid === "ally:medic")!;
      healAmounts.push(Math.round(medicPost.hp - 1000));

      const barrierSim = createCombatSimulation({
        allyBoard: [
          {
            uid: "chief",
            unitId: "juzhang",
            star,
            col: 1,
            row: 3,
            equipmentIds: [],
            customStats: fixedStats({ ap: 100, startMana: 100 }),
          },
        ],
        enemyBoard: [
          {
            uid: "dummy",
            unitId: "gongan_rookie",
            star: 1,
            col: 5,
            row: 3,
            equipmentIds: [],
            customStats: fixedStats({ maxHp: 5000, ad: 0, startMana: 0 }),
          },
        ],
        seed: 106,
      });
      barrierSim.step();
      const chiefPost = barrierSim.getRenderSnapshot().units.find((u) => u.uid === "ally:chief")!;
      barrierAmounts.push(Math.round(chiefPost.shield));
    }
    expect(healAmounts).toEqual([260, 350, 480]);
    expect(barrierAmounts).toEqual([260, 350, 480]);

    // 5. Mecha turret Mk.I/II/III uses star-scaled skill ratios (185%/240%/310%)
    const mecha2Board: BoardUnitInstance[] = [
      { uid: "m1", unitId: "luli", star: 1, col: 5, row: 3, equipmentIds: [] },
      { uid: "m2", unitId: "kk", star: 1, col: 1, row: 3, equipmentIds: [] },
    ];
    const simMecha2 = createCombatSimulation({
      allyBoard: mecha2Board,
      enemyBoard: [
        { uid: "e1", unitId: "gongan_rookie", star: 1, col: 5, row: 3, equipmentIds: [] },
      ],
      seed: 104,
    });
    const turret = simMecha2
      .getRenderSnapshot()
      .units.find((u) => u.side === "ally" && u.unitId === "mecha_turret");
    expect(turret?.star).toBe(2);
    expect(turret?.skill.ratio).toBe(2.4);
  });

  it("synchronizes star-scaled skill output in powerRating even with fixed base stats", () => {
    const evalWithFixedStats = (unitId: string, star: UnitStar) =>
      evaluateTeamCombatPower({
        board: [
          {
            uid: "u1",
            unitId,
            star,
            col: unitId === "gongan_rookie" || unitId === "market_trader" ? 5 : 1,
            row: 3,
            equipmentIds: [],
            customStats: fixedStats(),
          },
        ],
      }).total;

    for (const id of ["market_trader", "bingbing", "dasi", "gongan_rookie", "feigu", "juzhang"]) {
      const p1 = evalWithFixedStats(id, 1);
      const p2 = evalWithFixedStats(id, 2);
      const p3 = evalWithFixedStats(id, 3);
      expect(p2, `${id} powerRating 2★ > 1★`).toBeGreaterThan(p1);
      expect(p3, `${id} powerRating 3★ > 2★`).toBeGreaterThan(p2);
    }

    expect(resolveSkillSpecForStar(MECHA_TURRET_SKILL, 3).ratio).toBe(3.1);
  });
});
