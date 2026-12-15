import { describe, expect, it } from "vitest";
import { EQUIPMENT_MAP } from "@/features/autochess/data/equipment";
import {
  buildPveOpponentForNode,
  buildPveOpponentForRound,
} from "@/features/autochess/data/pveWaves";
import {
  ACT_MAP_MAX_DEPTH,
  computeNextPursuerDepth,
  generateActMap,
  getMapNodeById,
  getSelectableNextNodeIds,
  isCombatMapNode,
  isShortcutEdge,
  nudgePursuerOnDefeat,
} from "@/features/autochess/engine/mapGenerator";

describe("autochess mapGenerator", () => {
  it("generates connected 10-step branching DAGs with 2-3 elites and valid shop/campfire/combat pacing across 500 seeds x 4 acts", () => {
    const eliteCountsObserved = new Set<number>();
    for (let act = 1; act <= 4; act += 1) {
      for (let seed = 1; seed <= 500; seed += 1) {
        const map = generateActMap(seed, act);
        const byId = new Map(map.nodes.map((n) => [n.id, n]));
        const start = map.nodes.find((n) => n.depth === 1);
        const boss = map.nodes.find((n) => n.kind === "boss");
        const eliteCount = map.nodes.filter((n) => n.kind === "battle_elite").length;
        eliteCountsObserved.add(eliteCount);

        expect(eliteCount).toBeGreaterThanOrEqual(2);
        expect(eliteCount).toBeLessThanOrEqual(3);
        expect(start).toBeDefined();
        expect(boss).toBeDefined();
        expect(boss?.depth).toBe(ACT_MAP_MAX_DEPTH);
        expect(start?.kind).toBe(act === 1 ? "battle_warmup" : "battle_pvp");
        expect(map.currentNodeId).toBe(start?.id);
        expect(map.pursuerDepth).toBe(0);

        // Full reachability from start to every node
        const reachable = new Set<string>([start!.id]);
        const queue = [start!];
        while (queue.length > 0) {
          const cur = queue.shift()!;
          for (const nextId of cur.nextIds) {
            expect(byId.has(nextId)).toBe(true);
            if (!reachable.has(nextId)) {
              reachable.add(nextId);
              queue.push(byId.get(nextId)!);
            }
          }
        }
        expect(reachable.size).toBe(map.nodes.length);

        // Zero consecutive shop->shop or campfire->campfire edges
        for (const node of map.nodes) {
          for (const nextId of node.nextIds) {
            const nxt = byId.get(nextId)!;
            if (node.kind === "shop" && nxt.kind === "shop") {
              throw new Error(
                `Consecutive shops at seed=${seed} act=${act}: ${node.id}->${nxt.id}`,
              );
            }
            if (node.kind === "campfire" && nxt.kind === "campfire") {
              throw new Error(
                `Consecutive campfires at seed=${seed} act=${act}: ${node.id}->${nxt.id}`,
              );
            }
          }
        }

        // Boss shortcut edges exist from depth 7/8 directly to depth 10 Boss
        const shortcuts = map.nodes.filter((n) => {
          const next = n.nextIds.map((id) => byId.get(id)!);
          return next.some((target) => isShortcutEdge(n, target));
        });
        expect(shortcuts.length).toBeGreaterThanOrEqual(1);
        expect(shortcuts.every((s) => s.depth >= 7 && s.depth <= 9)).toBe(true);

        // Full non-shortcut depth-by-depth paths satisfy 1..2 shops, 0..2 campfires, 7..9 combats
        let pathCount = 0;
        let minShops = Infinity;
        let maxShops = 0;
        let minCamps = Infinity;
        let maxCamps = 0;
        let minCombats = Infinity;
        let maxCombats = 0;
        const dfs = (nodeId: string, shops: number, camps: number, combats: number) => {
          const node = byId.get(nodeId)!;
          const ns = shops + (node.kind === "shop" ? 1 : 0);
          const nc = camps + (node.kind === "campfire" ? 1 : 0);
          const nb = combats + (isCombatMapNode(node.kind) ? 1 : 0);
          if (node.depth === ACT_MAP_MAX_DEPTH) {
            pathCount += 1;
            minShops = Math.min(minShops, ns);
            maxShops = Math.max(maxShops, ns);
            minCamps = Math.min(minCamps, nc);
            maxCamps = Math.max(maxCamps, nc);
            minCombats = Math.min(minCombats, nb);
            maxCombats = Math.max(maxCombats, nb);
            return;
          }
          for (const nextId of node.nextIds) {
            const next = byId.get(nextId)!;
            if (next.depth === node.depth + 1) {
              dfs(nextId, ns, nc, nb);
            }
          }
        };
        dfs(start!.id, 0, 0, 0);
        expect(pathCount).toBeGreaterThan(0);
        expect(minShops).toBeGreaterThanOrEqual(1);
        expect(maxShops).toBeLessThanOrEqual(2);
        expect(minCamps).toBeGreaterThanOrEqual(0);
        expect(maxCamps).toBeLessThanOrEqual(2);
        expect(minCombats).toBeGreaterThanOrEqual(7);
        expect(maxCombats).toBeLessThanOrEqual(9);
      }
    }
    expect(eliteCountsObserved.has(2)).toBe(true);
    expect(eliteCountsObserved.has(3)).toBe(true);
  });

  it("builds valid PVE opponents with registered equipment IDs across Acts 1-4 elites, bosses, and fallbacks", () => {
    const waves = [
      buildPveOpponentForRound(1, 101),
      buildPveOpponentForRound(10, 102),
      buildPveOpponentForRound(15, 103),
      buildPveOpponentForRound(20, 104),
      buildPveOpponentForRound(25, 105),
      buildPveOpponentForNode({
        act: 1,
        stepInMap: 1,
        totalSteps: 1,
        battlesFought: 1,
        nodeKind: "battle_warmup",
        seed: 1,
      }),
      buildPveOpponentForNode({
        act: 1,
        stepInMap: 5,
        totalSteps: 5,
        battlesFought: 4,
        nodeKind: "battle_elite",
        seed: 2,
      }),
      buildPveOpponentForNode({
        act: 2,
        stepInMap: 5,
        totalSteps: 15,
        battlesFought: 12,
        nodeKind: "battle_elite",
        seed: 3,
      }),
      buildPveOpponentForNode({
        act: 3,
        stepInMap: 5,
        totalSteps: 25,
        battlesFought: 20,
        nodeKind: "battle_elite",
        seed: 4,
      }),
      buildPveOpponentForNode({
        act: 4,
        stepInMap: 5,
        totalSteps: 35,
        battlesFought: 29,
        nodeKind: "battle_elite",
        seed: 5,
      }),
      buildPveOpponentForNode({
        act: 1,
        stepInMap: 10,
        totalSteps: 10,
        battlesFought: 8,
        nodeKind: "boss",
        seed: 6,
      }),
      buildPveOpponentForNode({
        act: 2,
        stepInMap: 10,
        totalSteps: 20,
        battlesFought: 16,
        nodeKind: "boss",
        seed: 7,
      }),
      buildPveOpponentForNode({
        act: 3,
        stepInMap: 10,
        totalSteps: 30,
        battlesFought: 25,
        nodeKind: "boss",
        seed: 8,
      }),
      buildPveOpponentForNode({
        act: 4,
        stepInMap: 10,
        totalSteps: 40,
        battlesFought: 33,
        nodeKind: "boss",
        seed: 9,
      }),
      buildPveOpponentForNode({
        act: 2,
        stepInMap: 4,
        totalSteps: 14,
        battlesFought: 11,
        nodeKind: "battle_pvp",
        seed: 10,
      }),
    ];
    for (const wave of waves) {
      expect(wave.board.length).toBeGreaterThanOrEqual(2);
      expect(wave.powerRating).toBeGreaterThan(0);
      for (const unit of wave.board) {
        for (const eqId of unit.equipmentIds) {
          expect(EQUIPMENT_MAP[eqId]).toBeDefined();
        }
      }
    }
  });

  it("enforces slow pursuer pressure warmup, defeat nudges clamped <= currentDepth, and anti-softlock intercept fallback", () => {
    expect(computeNextPursuerDepth({ prevPursuerDepth: 0, enteredDepth: 1 })).toBe(0);
    expect(computeNextPursuerDepth({ prevPursuerDepth: 0, enteredDepth: 2 })).toBe(0);
    expect(computeNextPursuerDepth({ prevPursuerDepth: 0, enteredDepth: 3 })).toBe(1);
    expect(computeNextPursuerDepth({ prevPursuerDepth: 1, enteredDepth: 5 })).toBe(3);

    const map = generateActMap(42, 1);
    const d5Node = map.nodes.find((n) => n.depth === 5)!;
    const atD5 = {
      ...map,
      currentNodeId: d5Node.id,
      pursuerDepth: 2,
    };

    const normalSelectable = getSelectableNextNodeIds(atD5);
    expect(normalSelectable.pursuerIntercept).toBe(false);
    expect(normalSelectable.selectableIds.length).toBeGreaterThan(0);

    const nudged = nudgePursuerOnDefeat(atD5);
    expect(nudged.pursuerDepth).toBe(4);
    expect(nudged.pursuerDepth).toBeLessThanOrEqual(d5Node.depth);

    // Even if pursuer engulfs all forward targets (pursuerDepth >= next node depth), never softlock!
    const engulfed = {
      ...atD5,
      pursuerDepth: 8,
    };
    const fallback = getSelectableNextNodeIds(engulfed);
    expect(fallback.pursuerIntercept).toBe(true);
    expect(fallback.selectableIds.length).toBe(1);
    expect(getMapNodeById(engulfed, fallback.selectableIds[0])?.depth).toBeGreaterThan(5);
  });
});
