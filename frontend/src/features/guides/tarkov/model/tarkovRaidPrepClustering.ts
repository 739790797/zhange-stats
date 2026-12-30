import type { TarkovRaidPrepOverlay } from "./tarkovRaidPrep";
import { centroidOf, type RaidPrepHeightSpan, type RaidPrepPoint } from "./tarkovRaidPrepFloors";
import { tarkovReadableName } from "./tarkovRaidPrepText";

export type RaidPrepOverlayLabelItem = {
  taskId: string;
  title: string;
  color: string;
  traderSlug: string;
  subtitle: string;
  keyNames: string[];
  showNoKey: boolean;
  count: number;
  optional: boolean;
  /** 当前用户已完成、标签上标「帮」。 */
  done?: boolean;
  height: RaidPrepHeightSpan | null;
};

/** 地图上一条任务名：可能叠了多个邻近任务。 */
export type RaidPrepOverlayLabel = {
  x: number;
  z: number;
  items: RaidPrepOverlayLabelItem[];
};

/** 同簇点位在此距离（游戏坐标，约等于米）内共用一条名称。 */
export const RAID_PREP_LABEL_CLUSTER_GAP = 36;

/** 地图标签按屏幕像素聚类：放大后贴着点，缩小时才合并。 */
export const RAID_PREP_LABEL_CLUSTER_PX = 48;

export type RaidPrepLabelClusterOpts = {
  gap: number;
  project?: (point: RaidPrepPoint) => RaidPrepPoint;
};

function overlayLabelSeeds(row: TarkovRaidPrepOverlay): RaidPrepPoint[] {
  if (row.outline.length >= 3) {
    return row.points.length ? [centroidOf(row.points)] : [centroidOf(row.outline)];
  }
  return row.points;
}

type OverlayLabelSeed = RaidPrepPoint & {
  taskId: string;
  title: string;
  color: string;
  traderSlug: string;
  subtitle: string;
  keyNames: string[];
  showNoKey: boolean;
  optional: boolean;
  done?: boolean;
  height: RaidPrepHeightSpan | null;
};

function collectOverlayLabelSeeds(overlays: TarkovRaidPrepOverlay[]): OverlayLabelSeed[] {
  const seeds: OverlayLabelSeed[] = [];
  for (const row of overlays) {
    const title = tarkovReadableName(row.title);
    if (!title) continue;
    for (const point of overlayLabelSeeds(row)) {
      seeds.push({
        x: point.x,
        z: point.z,
        taskId: row.taskId,
        title,
        color: row.color,
        traderSlug: (row.traderSlug || "").trim(),
        subtitle: row.subtitle || "",
        keyNames: row.keyNames || [],
        showNoKey: Boolean(row.showNoKey),
        optional: row.optional,
        done: Boolean(row.done),
        height: row.height,
      });
    }
  }
  return seeds;
}

function clusterSeedRoots(
  seeds: OverlayLabelSeed[],
  gap: number,
  project: (point: RaidPrepPoint) => RaidPrepPoint,
): number[] {
  const parent = seeds.map((_, index) => index);
  const find = (index: number): number => {
    let cur = index;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]!]!;
      cur = parent[cur]!;
    }
    return cur;
  };
  const pts = seeds.map(project);
  const gap2 = gap * gap;
  const cell = Math.max(gap, 1);
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < pts.length; i += 1) {
    const point = pts[i]!;
    const key = `${Math.floor(point.x / cell)}:${Math.floor(point.z / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(i);
    else buckets.set(key, [i]);
  }
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i]!;
    const gx = Math.floor(a.x / cell);
    const gz = Math.floor(a.z / cell);
    for (let ox = -1; ox <= 1; ox += 1) {
      for (let oz = -1; oz <= 1; oz += 1) {
        const list = buckets.get(`${gx + ox}:${gz + oz}`);
        if (!list) continue;
        for (const j of list) {
          if (j <= i) continue;
          const b = pts[j]!;
          const dx = a.x - b.x;
          const dz = a.z - b.z;
          if (dx * dx + dz * dz > gap2) continue;
          const ra = find(i);
          const rb = find(j);
          if (ra !== rb) parent[rb] = ra;
        }
      }
    }
  }
  return seeds.map((_, index) => find(index));
}

function nearestSeed(
  group: OverlayLabelSeed[],
  project: (point: RaidPrepPoint) => RaidPrepPoint,
): OverlayLabelSeed {
  if (group.length === 1) return group[0]!;
  const pts = group.map(project);
  let cx = 0;
  let cz = 0;
  for (const point of pts) {
    cx += point.x;
    cz += point.z;
  }
  const n = pts.length;
  cx /= n;
  cz /= n;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < pts.length; i += 1) {
    const dx = pts[i]!.x - cx;
    const dz = pts[i]!.z - cz;
    const dist = dx * dx + dz * dz;
    if (dist < bestD) {
      bestD = dist;
      best = i;
    }
  }
  return group[best]!;
}

function resolveLabelClusterOpts(gapOrOpts?: number | RaidPrepLabelClusterOpts): {
  gap: number;
  project: (point: RaidPrepPoint) => RaidPrepPoint;
} {
  if (gapOrOpts == null || typeof gapOrOpts === "number") {
    return {
      gap: gapOrOpts ?? RAID_PREP_LABEL_CLUSTER_GAP,
      project: (point) => point,
    };
  }
  return {
    gap: gapOrOpts.gap,
    project: gapOrOpts.project ?? ((point) => point),
  };
}

/**
 * 勾选任务的地图名称：邻近同名点合并成一条，不同任务叠在同一簇则纵向并列。
 * `project` 把世界坐标投到聚类空间（屏幕像素），标签仍锚在真实点位上。
 */
export function clusterRaidPrepOverlayLabels(
  overlays: TarkovRaidPrepOverlay[],
  gapOrOpts: number | RaidPrepLabelClusterOpts = RAID_PREP_LABEL_CLUSTER_GAP,
): RaidPrepOverlayLabel[] {
  const { gap, project } = resolveLabelClusterOpts(gapOrOpts);
  const seeds = collectOverlayLabelSeeds(overlays);
  if (!seeds.length) return [];
  const roots = clusterSeedRoots(seeds, gap, project);
  const groups = new Map<number, OverlayLabelSeed[]>();
  for (let i = 0; i < seeds.length; i += 1) {
    const root = roots[i]!;
    const list = groups.get(root);
    if (list) list.push(seeds[i]!);
    else groups.set(root, [seeds[i]!]);
  }
  const labels: RaidPrepOverlayLabel[] = [];
  for (const group of groups.values()) {
    const anchor = nearestSeed(group, project);
    const byTask = new Map<string, RaidPrepOverlayLabelItem>();
    for (const seed of group) {
      const bucket = `${seed.taskId}\0${seed.optional ? "1" : "0"}\0${seed.title}`;
      const item = byTask.get(bucket);
      if (item) {
        item.count += 1;
        item.done = item.done && seed.done ? true : undefined;
        continue;
      }
      byTask.set(bucket, {
        taskId: seed.taskId,
        title: seed.title,
        color: seed.color,
        traderSlug: seed.traderSlug,
        subtitle: seed.subtitle,
        keyNames: seed.keyNames,
        showNoKey: seed.showNoKey,
        count: 1,
        optional: seed.optional,
        ...(seed.done ? { done: true } : {}),
        height: seed.height,
      });
    }
    const items = [...byTask.values()].sort((a, b) => b.count - a.count);
    labels.push({ x: anchor.x, z: anchor.z, items });
  }
  labels.sort((a, b) => a.z - b.z || a.x - b.x);
  return labels;
}

export type RaidPrepVirtualWindow = {
  start: number;
  end: number;
  padTop: number;
  padBottom: number;
};

/** 侧栏未选列表窗口：按估算行高切一段，overscan 避免白边。 */
export function raidPrepVirtualWindow(opts: {
  scrollTop: number;
  viewportHeight: number;
  count: number;
  rowHeight: number;
  overscan?: number;
}): RaidPrepVirtualWindow {
  const count = Math.max(0, Math.trunc(opts.count));
  const rowHeight = Math.max(1, opts.rowHeight);
  if (!count) return { start: 0, end: 0, padTop: 0, padBottom: 0 };
  const overscan = Math.max(0, Math.trunc(opts.overscan ?? 8));
  const scrollTop = Math.max(0, opts.scrollTop);
  const viewport = Math.max(0, opts.viewportHeight);
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const visible = Math.ceil(viewport / rowHeight) + overscan * 2;
  const end = Math.min(count, start + visible);
  return {
    start,
    end,
    padTop: start * rowHeight,
    padBottom: Math.max(0, (count - end) * rowHeight),
  };
}

export function missingRaidPrepGeometryIds(
  cached: Readonly<Record<string, { id?: string }>> | null | undefined,
  ids: readonly string[],
): string[] {
  const have = cached || {};
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const id = (raw || "").trim();
    if (!id || seen.has(id) || Object.prototype.hasOwnProperty.call(have, id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function mergeRaidPrepGeometryItems<T extends { id?: string }>(
  cached: Readonly<Record<string, T>> | null | undefined,
  items: readonly T[],
): Record<string, T> {
  const next: Record<string, T> = { ...(cached || {}) };
  for (const item of items) {
    const id = (item.id || "").trim();
    if (id) next[id] = item;
  }
  return next;
}

export function raidPrepGeometryQueryKey(
  gameMode: string,
  mapId: string,
  taskVersion: string | number,
  mapVersion: string | number,
) {
  return ["guides-tarkov-raid-prep-geometry", gameMode, mapId, taskVersion, mapVersion] as const;
}

export function hydrateRaidPrepCatalogRows<T extends { id?: string }>(
  catalog: readonly T[],
  byId: Readonly<Record<string, T>>,
): T[] {
  if (!catalog.length) return [];
  return catalog.map((row) => {
    const id = (row.id || "").trim();
    return (id && Object.prototype.hasOwnProperty.call(byId, id) ? byId[id] : undefined) || row;
  });
}
