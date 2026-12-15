import { DeterministicRng, mixSeed } from "@/features/autochess/engine/rng";
import type { ActMapState, MapNode, MapNodeKind } from "@/features/autochess/engine/types";

export const ACT_MAP_MAX_DEPTH = 10;

export function isCombatMapNode(kind: MapNodeKind): boolean {
  return (
    kind === "battle_warmup" || kind === "battle_pvp" || kind === "battle_elite" || kind === "boss"
  );
}

export function isPvpMapNode(kind: MapNodeKind): boolean {
  return kind === "battle_pvp";
}

export function isShortcutEdge(fromNode: MapNode, toNode: MapNode): boolean {
  return toNode.kind === "boss" && fromNode.depth < ACT_MAP_MAX_DEPTH - 1;
}

export function getMapNodeById(map: ActMapState, nodeId: string): MapNode | undefined {
  return map.nodes.find((n) => n.id === nodeId);
}

export function getCurrentMapNode(map: ActMapState): MapNode | undefined {
  return getMapNodeById(map, map.currentNodeId);
}

export function getMapNodeLabel(kind: MapNodeKind, act = 1): string {
  switch (kind) {
    case "battle_warmup":
      return "热身侦察战";
    case "battle_pvp":
      return act >= 4 ? "无尽镜像对战" : "群友镜像对战";
    case "battle_elite":
      return act >= 4 ? "无尽精英强敌" : "精英试炼战";
    case "shop":
      return "神秘商店";
    case "campfire":
      return "营火休整";
    case "boss":
      if (act === 1) return "Act 1 Boss · 群聊管理员";
      if (act === 2) return "Act 2 Boss · 深夜肝帝王";
      if (act === 3) return "Act 3 终极 Boss · 终极鸽王";
      return `Act ${act} 无尽 Boss`;
  }
}

export function getSelectableNextNodeIds(map: ActMapState): {
  selectableIds: string[];
  pursuerIntercept: boolean;
} {
  const current = getCurrentMapNode(map);
  if (!current || current.nextIds.length === 0) {
    return { selectableIds: [], pursuerIntercept: false };
  }
  const byId = new Map(map.nodes.map((n) => [n.id, n]));
  const safeForward = current.nextIds.filter((id) => {
    const target = byId.get(id);
    return target && target.depth > map.pursuerDepth;
  });
  if (safeForward.length > 0) {
    return { selectableIds: safeForward, pursuerIntercept: false };
  }
  // Anti-softlock fallback: if pursuer line engulfed every normal forward node, open nearest forward path toward Boss.
  const orderedForward = [...current.nextIds]
    .map((id) => byId.get(id))
    .filter((n): n is MapNode => Boolean(n))
    .sort((a, b) => b.depth - a.depth || a.lane - b.lane);
  return {
    selectableIds: orderedForward.slice(0, 1).map((n) => n.id),
    pursuerIntercept: orderedForward.length > 0,
  };
}

/**
 * Advances pursuer pressure slowly after warmup steps (depth 1..2):
 * keeps >= 2 depths safety buffer on normal steps, nudges +1 closer (clamped <= enteredDepth) on defeat/heavy stall.
 */
export function computeNextPursuerDepth(params: {
  prevPursuerDepth: number;
  enteredDepth: number;
  maxDepth?: number;
}): number {
  const maxDepth = params.maxDepth ?? ACT_MAP_MAX_DEPTH;
  if (params.enteredDepth <= 2) {
    return params.prevPursuerDepth;
  }
  const slowTarget = Math.min(maxDepth - 2, Math.max(0, params.enteredDepth - 2));
  return Math.max(params.prevPursuerDepth, slowTarget);
}

export function nudgePursuerOnDefeat(map: ActMapState): ActMapState {
  const current = getCurrentMapNode(map);
  if (!current || current.depth <= 1 || current.depth >= map.maxDepth) {
    return map;
  }
  const nextPursuer = Math.min(current.depth, Math.max(map.pursuerDepth, current.depth - 1));
  if (nextPursuer <= map.pursuerDepth) return map;
  return {
    ...map,
    pursuerDepth: nextPursuer,
    pursuerIntercept: nextPursuer >= current.depth,
  };
}

function makeNodeId(act: number, depth: number, lane: number): string {
  return `a${act}_d${depth}_l${lane}`;
}

interface PathSummary {
  minShops: number;
  maxShops: number;
  minCamps: number;
  maxCamps: number;
  minNonCombats: number;
  maxNonCombats: number;
  eliteCount: number;
  hasConsecutiveSpecial: boolean;
}

function evaluateDagInvariants(nodes: MapNode[]): PathSummary {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const start = nodes.find((n) => n.depth === 1);
  const boss = nodes.find((n) => n.kind === "boss");
  const eliteCount = nodes.filter((n) => n.kind === "battle_elite").length;
  if (!start || !boss) {
    return {
      minShops: 0,
      maxShops: 0,
      minCamps: 0,
      maxCamps: 0,
      minNonCombats: 0,
      maxNonCombats: 0,
      eliteCount,
      hasConsecutiveSpecial: true,
    };
  }

  let minShops = Number.POSITIVE_INFINITY;
  let maxShops = 0;
  let minCamps = Number.POSITIVE_INFINITY;
  let maxCamps = 0;
  let minNonCombats = Number.POSITIVE_INFINITY;
  let maxNonCombats = 0;
  let hasConsecutiveSpecial = false;

  for (const node of nodes) {
    for (const nextId of node.nextIds) {
      const next = byId.get(nextId);
      if (!next) continue;
      if (
        (node.kind === "shop" && next.kind === "shop") ||
        (node.kind === "campfire" && next.kind === "campfire")
      ) {
        hasConsecutiveSpecial = true;
      }
    }
  }

  // Trace full normal depth-by-depth paths (excluding early shortcuts so standard 10-step routes obey shop/combat pacing).
  const dfs = (node: MapNode, shops: number, camps: number): void => {
    const nextShops = shops + (node.kind === "shop" ? 1 : 0);
    const nextCamps = camps + (node.kind === "campfire" ? 1 : 0);
    if (node.depth === ACT_MAP_MAX_DEPTH) {
      const nonCombats = nextShops + nextCamps;
      minShops = Math.min(minShops, nextShops);
      maxShops = Math.max(maxShops, nextShops);
      minCamps = Math.min(minCamps, nextCamps);
      maxCamps = Math.max(maxCamps, nextCamps);
      minNonCombats = Math.min(minNonCombats, nonCombats);
      maxNonCombats = Math.max(maxNonCombats, nonCombats);
      return;
    }
    const stepForward = node.nextIds
      .map((id) => byId.get(id))
      .filter((n): n is MapNode => Boolean(n))
      .filter((n) => n.depth === node.depth + 1);
    for (const child of stepForward) {
      dfs(child, nextShops, nextCamps);
    }
  };
  dfs(start, 0, 0);

  return {
    minShops: Number.isFinite(minShops) ? minShops : 0,
    maxShops,
    minCamps: Number.isFinite(minCamps) ? minCamps : 0,
    maxCamps,
    minNonCombats: Number.isFinite(minNonCombats) ? minNonCombats : 0,
    maxNonCombats,
    eliteCount,
    hasConsecutiveSpecial,
  };
}

/**
 * Generates a deterministic 10-step branching Act DAG (Act 1..3 main, Act 4+ endless).
 * Typical paths deliver 8~9 combats, 1~2 shops, 0~2 campfires, Boss shortcuts from Depth 7/8 -> Depth 10,
 * zero consecutive shops/campfires, and zero isolated/unreachable nodes.
 */
export function generateActMap(seed: number, act: number): ActMapState {
  const rng = new DeterministicRng(mixSeed(seed, "act_map", act));
  const nodes: MapNode[] = [];
  const depthNodes: Map<number, MapNode[]> = new Map();

  const lanePresets2or3: readonly (readonly number[])[] = [
    [0, 2],
    [0, 1, 2],
    [0, 1],
    [1, 2],
  ];

  for (let depth = 1; depth <= ACT_MAP_MAX_DEPTH; depth += 1) {
    let lanes: readonly number[];
    if (depth === 1 || depth === ACT_MAP_MAX_DEPTH) {
      lanes = [1];
    } else if (depth === 2 || depth === 9) {
      lanes = [0, 2];
    } else if (depth === 5 || depth === 7) {
      lanes = [0, 1, 2];
    } else {
      lanes = rng.pick(lanePresets2or3);
    }

    const row: MapNode[] = lanes.map((lane) => ({
      id: makeNodeId(act, depth, lane),
      act,
      depth,
      lane,
      kind:
        depth === ACT_MAP_MAX_DEPTH
          ? "boss"
          : depth === 1 && act === 1
            ? "battle_warmup"
            : "battle_pvp",
      nextIds: [],
    }));
    depthNodes.set(depth, row);
    nodes.push(...row);
  }

  // Wire Depth d -> Depth d+1 preserving FTL / Dream Quest clean connections without orphan nodes
  for (let depth = 1; depth < ACT_MAP_MAX_DEPTH; depth += 1) {
    const cur = depthNodes.get(depth)!;
    const nxt = depthNodes.get(depth + 1)!;
    const incomingCount = new Map<string, number>(nxt.map((n) => [n.id, 0]));

    for (const node of cur) {
      const sortedByDist = [...nxt].sort(
        (a, b) => Math.abs(a.lane - node.lane) - Math.abs(b.lane - node.lane) || a.lane - b.lane,
      );
      const primary = sortedByDist[0];
      node.nextIds.push(primary.id);
      incomingCount.set(primary.id, (incomingCount.get(primary.id) ?? 0) + 1);

      if (sortedByDist.length > 1) {
        const second = sortedByDist[1];
        const dist = Math.abs(second.lane - node.lane);
        if (dist <= 1 || rng.next() < 0.55) {
          node.nextIds.push(second.id);
          incomingCount.set(second.id, (incomingCount.get(second.id) ?? 0) + 1);
        }
      }
    }

    // Repair any unreachable node in Depth d+1
    for (const target of nxt) {
      if ((incomingCount.get(target.id) ?? 0) > 0) continue;
      const closestPrev = [...cur].sort(
        (a, b) =>
          Math.abs(a.lane - target.lane) - Math.abs(b.lane - target.lane) || a.lane - b.lane,
      )[0];
      if (!closestPrev.nextIds.includes(target.id)) {
        closestPrev.nextIds.push(target.id);
      }
    }

    for (const node of cur) {
      node.nextIds = [...new Set(node.nextIds)];
    }
  }

  // Assign non-combat & elite nodes cleanly across Depth 3..9
  const d4 = depthNodes.get(4)!;
  const d5 = depthNodes.get(5)!;
  const d6 = depthNodes.get(6)!;
  const d7 = depthNodes.get(7)!;
  const d8 = depthNodes.get(8)!;
  const d9 = depthNodes.get(9)!;

  // Deterministic shop & campfire & 2~3 elite distribution across lanes (1~2 shops, 0~2 campfires, 7~9 combats)
  const shopLayoutVariant = rng.int(0, 2);
  if (shopLayoutVariant === 0) {
    // Guaranteed universal mid-map shop layer at Depth 5 + optional second shop at Depth 7 top
    for (const n of d5) n.kind = "shop";
    if (rng.next() < 0.5) d7[0].kind = "shop";
    d4[d4.length - 1].kind = "battle_elite";
    d6[0].kind = "campfire";
    if (d6.length > 1) d6[d6.length - 1].kind = "battle_elite";
    d7[d7.length - 1].kind = "campfire";
    if (rng.next() < 0.6) d8[0].kind = "battle_elite";
    d9[rng.int(0, d9.length - 1)].kind = "campfire";
  } else if (shopLayoutVariant === 1) {
    // Split shops at Depth 4 & Depth 5/7 so left-most & right-most branches diverge on shop timing
    d4[0].kind = "shop";
    if (d4.length > 1) d4[1].kind = "battle_elite";
    for (const n of d5) {
      const hasShopParent = d4.some((p) => p.kind === "shop" && p.nextIds.includes(n.id));
      if (!hasShopParent && n.lane !== 0) {
        n.kind = "shop";
      }
    }
    if (!d5.some((n) => n.kind === "shop")) {
      d5[d5.length - 1].kind = "shop";
    }
    d6[0].kind = "campfire";
    if (d6.length > 1 && rng.next() < 0.6) d6[d6.length - 1].kind = "battle_elite";
    d7[1].kind = "shop";
    d7[d7.length - 1].kind = "campfire";
    d8[0].kind = "battle_elite";
    d9[0].kind = "campfire";
  } else {
    // Variant 2: earlier Depth 4 shop + optional late Depth 7 shop
    for (const n of d4) n.kind = "shop";
    d5[1].kind = "battle_elite";
    d6[0].kind = "campfire";
    if (d6.length > 1 && rng.next() < 0.6) d6[d6.length - 1].kind = "battle_elite";
    d7[1].kind = rng.next() < 0.65 ? "shop" : "battle_pvp";
    d8[d8.length - 1].kind = "battle_elite";
    d9[rng.int(0, d9.length - 1)].kind = "campfire";
  }

  // Repair pass guaranteeing zero consecutive shops/campfires, 2~3 elites, and strict path bounds
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false;
    for (const node of nodes) {
      for (const nextId of node.nextIds) {
        const next = byId.get(nextId);
        if (!next) continue;
        if (node.kind === "shop" && next.kind === "shop") {
          next.kind = "battle_pvp";
          changed = true;
        }
        if (node.kind === "campfire" && next.kind === "campfire") {
          next.kind = "battle_pvp";
          changed = true;
        }
      }
    }
    let summary = evaluateDagInvariants(nodes);
    if (summary.minShops === 0) {
      for (const n of d5) {
        n.kind = "shop";
      }
      for (const n of d4) {
        if (n.kind === "shop") n.kind = "battle_pvp";
      }
      for (const n of d6) {
        if (n.kind === "shop") n.kind = "battle_pvp";
      }
      changed = true;
      summary = evaluateDagInvariants(nodes);
    }
    if (summary.maxShops > 2 || summary.maxNonCombats > 3) {
      for (const n of d7) {
        if (n.kind === "shop") n.kind = "battle_pvp";
      }
      for (const n of d9) {
        if (n.kind === "campfire" && summary.maxCamps > 2) n.kind = "battle_pvp";
      }
      changed = true;
      summary = evaluateDagInvariants(nodes);
    }
    if (summary.eliteCount > 3) {
      const elites = nodes
        .filter((n) => n.kind === "battle_elite")
        .sort((a, b) => b.depth - a.depth || b.lane - a.lane);
      while (elites.length > 3) {
        const excess = elites.shift()!;
        excess.kind = "battle_pvp";
      }
      changed = true;
    } else if (summary.eliteCount < 2) {
      let currentElites = summary.eliteCount;
      for (const candidate of [...d4, ...d6, ...d8, ...d5, ...d7]) {
        if (currentElites >= 2) break;
        if (candidate.kind === "battle_pvp") {
          candidate.kind = "battle_elite";
          currentElites += 1;
        }
      }
      changed = true;
    }
    if (!changed) break;
  }

  // Final safety check on invariants (deterministic guaranteed clean fallback layout with 3 elites)
  const finalCheck = evaluateDagInvariants(nodes);
  if (
    finalCheck.hasConsecutiveSpecial ||
    finalCheck.minShops < 1 ||
    finalCheck.maxShops > 2 ||
    finalCheck.maxNonCombats > 3 ||
    finalCheck.eliteCount < 2 ||
    finalCheck.eliteCount > 3
  ) {
    for (const n of nodes) {
      if (n.depth > 1 && n.depth < ACT_MAP_MAX_DEPTH) n.kind = "battle_pvp";
    }
    d4[0].kind = "battle_elite";
    for (const n of d5) n.kind = "shop";
    d6[0].kind = "campfire";
    if (d6.length > 1) d6[d6.length - 1].kind = "battle_elite";
    d8[0].kind = "battle_elite";
    d9[d9.length - 1].kind = "campfire";
  }

  // Add 1~2 "直冲 BOSS 近路" edges from Depth 8 (and occasionally Depth 7) straight to Depth 10 Boss
  const boss = depthNodes.get(ACT_MAP_MAX_DEPTH)![0];
  const shortcutD8 = rng.pick(d8);
  if (!shortcutD8.nextIds.includes(boss.id)) {
    shortcutD8.nextIds.push(boss.id);
    shortcutD8.isShortcutToBoss = true;
  }
  if (rng.next() < 0.55 && d7.length > 0) {
    const shortcutD7 = d7[Math.floor(d7.length / 2)];
    if (!shortcutD7.nextIds.includes(boss.id)) {
      shortcutD7.nextIds.push(boss.id);
      shortcutD7.isShortcutToBoss = true;
    }
  }

  const startNode = depthNodes.get(1)![0];
  return {
    act,
    maxDepth: ACT_MAP_MAX_DEPTH,
    nodes,
    currentNodeId: startNode.id,
    visitedNodeIds: [startNode.id],
    pursuerDepth: 0,
    pursuerIntercept: false,
  };
}
