import { describe, expect, it } from "vitest";
import { getUnitDef } from "../data/units";
import { getSignatureWeaponForUnit } from "../data/equipment";
import { createCombatSimulation, simulateBattleToEnd } from "./combat";
import { createNewRun, equipItemToUnit, normalizeRunState } from "./runManager";
import type { BoardUnitInstance } from "./types";

function piece(uid: string, unitId: string, col: number, row: number): BoardUnitInstance {
  return { uid, unitId, col, row, star: 1, equipmentIds: [] };
}
const hero = piece("hero", "fangkuairen", 4, 3);
function dummy(uid: string, col: number, row: number): BoardUnitInstance {
  return {
    ...piece(uid, "dummy", col, row),
    customStats: {
      ...getUnitDef("fangkuairen")!.stats,
      maxHp: 5000,
      armor: 0,
      startMana: 0,
      moveSpeed: 0,
      range: 0,
      ad: 0,
    },
  };
}

describe("方块人 · 折影突袭", () => {
  it("keeps old saves, the signature binding and the two brawlers while switching to assassin", () => {
    const saved = { ...createNewRun(77), version: 3 };
    saved.board = [
      { ...hero, constellation: 2, equipmentIds: ["sig_fangkuairen+3"] },
      piece("peer", "kaibao", 4, 1),
    ];
    saved.equipmentBag = ["sig_fangkuairen"];
    const restored = normalizeRunState(JSON.parse(JSON.stringify(saved)));
    expect(equipItemToUnit(restored, 0, "peer").error).toContain("方块人");
    const merged = equipItemToUnit(restored, 0, "hero").state;
    expect(merged.board[0].equipmentIds).toEqual(["sig_fangkuairen+4"]);
    expect(getSignatureWeaponForUnit("fangkuairen")).toMatchObject({
      name: "专武·夜隙",
      cost: 9,
      stats: { ad: 55, attackSpeedPct: 0.25, critChance: 0.25, critDamage: 0.4 },
      effect: { kind: "bonus_true_hit", damage: 30 },
    });
    expect(getSignatureWeaponForUnit("mihoyo_archon")).toMatchObject({
      name: "专武·版本答案大剑",
      cost: 7,
      stats: { ad: 38, armor: 25, critDamage: 0.35 },
      effect: { kind: "heal_on_attack", flatHeal: 32 },
    });
    expect(getUnitDef("mihoyo_archon")).toMatchObject({
      cost: 3,
      factions: ["mihoyo", "nightowl"],
      skill: { kind: "shadow_strike", name: "无想版本一刀", ratio: 2.45 },
      stats: {
        maxHp: 820,
        ad: 68,
        ap: 36,
        attackSpeed: 0.8,
        critChance: 0.15,
        armor: 39,
        mr: 35,
        range: 1.4,
        moveSpeed: 2.55,
        startMana: 55,
      },
    });
    const snap = createCombatSimulation({
      allyBoard: merged.board,
      enemyBoard: [dummy("tank", 5, 3)],
      seed: 1,
    }).getRenderSnapshot();
    expect(snap.allyTraitCounts).toMatchObject({ mihoyo: 2, brawler: 2, shadow: 0 });
    expect(snap.units.find((u) => u.uid === "ally:hero")).toMatchObject({
      role: "assassin",
      cost: 5,
      moveSpeed: 2.75,
      skill: { kind: "blink_strike", name: "折影突袭" },
      constellation: 2,
    });
  });

  it("does not gain mana when hit and casts on the tick after two normal attacks", () => {
    const foe = dummy("foe", 5, 3);
    foe.customStats = { ...foe.customStats!, range: 10, ad: 5 };
    const sim = createCombatSimulation({ allyBoard: [hero], enemyBoard: [foe], seed: 12 });
    const u = sim.getRenderSnapshot().units.find((x) => x.unitId === hero.unitId)!;
    expect(u).toMatchObject({ mana: 80, maxMana: 100, manaOnHit: 0 });
    sim.step();
    expect(u.hp).toBeLessThan(u.maxHp);
    expect(u.mana).toBe(80);
    for (let i = 0; i < 120 && u.basicAttackCount < 2; i++) sim.step();
    expect(u).toMatchObject({ mana: 100, basicAttackCount: 2 });
    expect(u.lastCastTick).toBeLessThan(0);
    sim.step();
    expect(u.lastCastTick).toBe(u.lastAttackTick + 1);
    expect(u.mana).toBe(0);
    expect(u.attackModeTimer).toBe(0);
  });

  it.each(["ally", "enemy"] as const)(
    "selects the nearest rear target again on cast and blinks behind it on the %s side",
    (side) => {
      const foes = [dummy("near", 5, 3), dummy("farRow", 2, 1), dummy("rear", 2, 3)];
      const input = {
        seed: 83,
        allyBoard: side === "ally" ? [hero] : foes,
        enemyBoard: side === "enemy" ? [hero] : foes,
      };
      const sim = createCombatSimulation(input);
      const find = (uid: string) =>
        sim.getRenderSnapshot().units.find((u) => u.sourceBoardUid === uid)!;
      const caster = find("hero"),
        rear = find("rear");
      // After the normal 3-second backline preference ends, a nearby frontliner is in range.
      caster.mana = 0;
      for (let t = 0; t < 65; t++) sim.step();
      caster.x = side === "ally" ? 6.5 : 5.5;
      caster.y = 2.5;
      caster.mana = 100;
      caster.targetUid = find("near").uid;
      const frontHp = find("near").hp;
      sim.step();
      expect(caster.x).toBeCloseTo(rear.x - rear.facing);
      expect(caster.y).toBeCloseTo(rear.y);
      expect(caster.facing).toBe(Math.sign(rear.x - caster.x));
      expect(caster.targetUid).toBe(rear.uid);
      expect(rear.hp).toBeLessThan(rear.maxHp);
      expect(find("near").hp).toBe(frontHp);
      expect(find("farRow").hp).toBe(find("farRow").maxHp);
      expect(sim.getRenderSnapshot().floatingTexts.some((t) => t.text.startsWith("折影突袭"))).toBe(
        true,
      );
      sim.step();
      expect(caster.targetUid).toBe(rear.uid);
    },
  );

  it("skips banished units, breaks equal distances by initial row and uses a free flank at the edge", () => {
    const sim = createCombatSimulation({
      allyBoard: [hero],
      enemyBoard: [dummy("top", 1, 2), dummy("bottom", 1, 4), dummy("hidden", 1, 3)],
      seed: 1,
      allyExtraBuffs: [{ startMana: 20 }],
    });
    const { units } = sim.getRenderSnapshot();
    const caster = units.find((u) => u.side === "ally")!;
    caster.moveSpeed = 0;
    units.find((u) => u.sourceBoardUid === "hidden")!.banishTimer = 2;
    sim.step();
    expect(caster).toMatchObject({ targetUid: "enemy:top", x: 11.5, y: 0.5 });
    expect(sim.getRenderSnapshot().vfxEvents.some((e) => e.vfxId === "vfx_shadow_strike")).toBe(
      true,
    );
  });

  it("uses a diagonal landing when the exact rear point is occupied", () => {
    const sim = createCombatSimulation({
      allyBoard: [hero],
      enemyBoard: [dummy("victim", 3, 3), dummy("block", 4, 2)],
      seed: 3,
      allyExtraBuffs: [{ startMana: 20 }],
    });
    const { units } = sim.getRenderSnapshot();
    const blocker = units.find((u) => u.uid === "enemy:block")!;
    blocker.x = 10.5;
    blocker.y = 2.5;
    sim.step();
    expect(units.find((u) => u.uid === "ally:hero")).toMatchObject({ x: 10.25, y: 1.75, mana: 0 });
  });

  it("saves a full bar without duplicate 孝 or cast effects when rooted or all landing points are blocked", () => {
    const sim = createCombatSimulation({
      allyBoard: [
        hero,
        piece("carry", "kaibao", 1, 1),
        piece("ranger", "xiaolang", 1, 4),
        piece("guard", "mihoyo_geo_guard", 2, 5),
      ],
      allyMihoyoVersionAnswerUid: "carry",
      enemyBoard: [dummy("rear", 1, 1), dummy("guard2", 2, 2)],
      seed: 7,
    });
    const { units } = sim.getRenderSnapshot();
    const caster = units.find((u) => u.uid === "ally:hero")!,
      carry = units.find((u) => u.uid === "ally:carry")!;
    caster.mana = 100;
    // A unit that started closer to the front has moved onto the rear unit's only free flank.
    units.find((u) => u.uid === "enemy:guard2")!.x = 11.5;
    sim.step(); // The rear corner's only in-bounds flank is occupied.
    expect(caster.mana).toBe(100);
    expect(caster.lastCastTick).toBeLessThan(0);
    expect(carry.mihoyoXiaoStacks).toBe(0);
    units.find((u) => u.uid === "enemy:guard2")!.y = 3.5;
    caster.rootTimer = 0.09;
    sim.step();
    expect(caster.mana).toBe(100);
    expect(carry.mihoyoXiaoStacks).toBe(0);
    sim.step();
    expect(caster.mana).toBe(0);
    expect(carry.mihoyoXiaoStacks).toBe(1);
    expect(caster.lastCastTick).toBe(3);
  });

  it("leaves other assassins in place and does not grant the blink on a normal shadow strike", () => {
    const sim = createCombatSimulation({
      allyBoard: [piece("rogue", "xiangshao", 4, 3)],
      enemyBoard: [dummy("victim", 2, 3)],
      allyExtraBuffs: [{ startMana: 100 }],
      seed: 5,
    });
    sim.step();
    const { units, floatingTexts } = sim.getRenderSnapshot();
    const rogue = units.find((u) => u.uid === "ally:rogue")!;
    expect(rogue.x).toBeLessThan(4);
    expect(rogue.lastCastTick).toBe(1);
    expect(floatingTexts.some((t) => t.text.startsWith("瞬杀"))).toBe(true);
  });

  it("applies 325% AD to just one target with 25 extra crit points, armor and shields", () => {
    const target = dummy("rear", 3, 3);
    target.customStats = { ...target.customStats!, armor: 100 };
    const input = {
      allyBoard: [hero],
      enemyBoard: [target, dummy("nearby", 3, 4)],
      allyExtraBuffs: [{ startMana: 20, critChance: 0.43 }],
      seed: 8,
    };
    const sim = createCombatSimulation(input);
    const { units } = sim.getRenderSnapshot();
    const rear = units.find((u) => u.uid === "enemy:rear")!;
    rear.shield = 50;
    rear.shieldTimer = 5;
    sim.step();
    expect(rear.shield).toBe(0);
    expect(rear.maxHp - rear.hp).toBeCloseTo((107 * 3.25 * 2) / 2 - 50);
    expect(units.find((u) => u.uid === "enemy:nearby")!.damageTaken).toBe(0);
    expect(units.find((u) => u.uid === "ally:hero")!.critChance).toBeCloseTo(0.75);
    expect(simulateBattleToEnd(input)).toEqual(simulateBattleToEnd(input));
  });
});
