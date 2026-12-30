import { toFiniteNumber } from "@/features/guides/tarkov/model/tarkovNumbers";

export type RaidPrepPoint = {
  x: number;
  z: number;
  y?: number;
};

export type RaidPrepHeightSpan = {
  min: number;
  max: number;
};

export type RaidPrepFloorAt = {
  x: number;
  z: number;
};

export type RaidPrepFloorBounds = {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
};

export type RaidPrepFloorExtent = {
  min: number;
  max: number;
  bounds?: RaidPrepFloorBounds[];
};

export type RaidPrepFloorBand = {
  name: string;
  min: number;
  max: number;
  extents?: RaidPrepFloorExtent[];
};

export type RaidPrepLocationRef = {
  map_slug?: string | null;
  map_id?: string | null;
  map_name?: string | null;
};

export type RaidPrepZoneLike = RaidPrepLocationRef & {
  id?: string | null;
  name?: string | null;
  x?: number | null;
  y?: number | null;
  z?: number | null;
  top?: number | null;
  bottom?: number | null;
  outline?: Array<{ x?: number | null; y?: number | null; z?: number | null }> | null;
};

export function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function validPoints(
  rows: Array<{ x?: number | null; y?: number | null; z?: number | null }> | null | undefined,
): RaidPrepPoint[] {
  const out: RaidPrepPoint[] = [];
  for (const row of rows || []) {
    if (!isFiniteNumber(row.x) || !isFiniteNumber(row.z)) continue;
    const point: RaidPrepPoint = { x: row.x, z: row.z };
    if (isFiniteNumber(row.y)) point.y = row.y;
    out.push(point);
  }
  return out;
}

export function spansOverlap(a: RaidPrepHeightSpan, b: RaidPrepHeightSpan): boolean {
  return a.min <= b.max && b.min <= a.max;
}

export function zoneHeightSpan(zone: RaidPrepZoneLike): RaidPrepHeightSpan | null {
  if (isFiniteNumber(zone.top) && isFiniteNumber(zone.bottom)) {
    return {
      min: Math.min(zone.top, zone.bottom),
      max: Math.max(zone.top, zone.bottom),
    };
  }
  if (isFiniteNumber(zone.y)) return { min: zone.y, max: zone.y };
  return null;
}

export function pointsHeightSpan(points: RaidPrepPoint[]): RaidPrepHeightSpan | null {
  const ys = points
    .map((point) => point.y)
    .filter((value): value is number => isFiniteNumber(value));
  if (!ys.length) return null;
  return { min: Math.min(...ys), max: Math.max(...ys) };
}

function parseFloorExtentHeight(
  height: number[] | null | undefined,
): { min: number; max: number } | null {
  if (!height || height.length < 2) return null;
  if (!Number.isFinite(height[0]) || !Number.isFinite(height[1])) return null;
  return {
    min: Math.min(height[0]!, height[1]!),
    max: Math.max(height[0]!, height[1]!),
  };
}

function parseFloorExtentBounds(raw: unknown): RaidPrepFloorBounds[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined;
  const out: RaidPrepFloorBounds[] = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const a = item[0];
    const b = item[1];
    if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) {
      continue;
    }
    const x1 = toFiniteNumber(a[0]);
    const z1 = toFiniteNumber(a[1]);
    const x2 = toFiniteNumber(b[0]);
    const z2 = toFiniteNumber(b[1]);
    if (x1 == null || z1 == null || x2 == null || z2 == null) {
      continue;
    }
    out.push({
      minX: Math.min(x1, x2),
      maxX: Math.max(x1, x2),
      minZ: Math.min(z1, z2),
      maxZ: Math.max(z1, z2),
    });
  }
  return out.length ? out : undefined;
}

function bandExtents(band: RaidPrepFloorBand): RaidPrepFloorExtent[] {
  if (band.extents?.length) return band.extents;
  return [{ min: band.min, max: band.max }];
}

function pointInFloorBounds(at: RaidPrepFloorAt, bounds: RaidPrepFloorBounds): boolean {
  return at.x >= bounds.minX && at.x <= bounds.maxX && at.z >= bounds.minZ && at.z <= bounds.maxZ;
}

function extentMatchesFloor(
  extent: RaidPrepFloorExtent,
  span: RaidPrepHeightSpan,
  at?: RaidPrepFloorAt | null,
): boolean {
  if (!spansOverlap(span, { min: extent.min, max: extent.max })) return false;
  if (!extent.bounds?.length) return true;
  if (!at || !isFiniteNumber(at.x) || !isFiniteNumber(at.z)) return false;
  return extent.bounds.some((box) => pointInFloorBounds(at, box));
}

function bandMatchesFloor(
  band: RaidPrepFloorBand,
  span: RaidPrepHeightSpan,
  at?: RaidPrepFloorAt | null,
): boolean {
  return bandExtents(band).some((extent) => extentMatchesFloor(extent, span, at));
}

function extentBoundsOk(extent: RaidPrepFloorExtent, at?: RaidPrepFloorAt | null): boolean {
  if (!extent.bounds?.length) return true;
  if (!at || !isFiniteNumber(at.x) || !isFiniteNumber(at.z)) return false;
  return extent.bounds.some((box) => pointInFloorBounds(at, box));
}

function spanOverlapLen(a: RaidPrepHeightSpan, b: RaidPrepHeightSpan): number {
  return Math.max(0, Math.min(a.max, b.max) - Math.max(a.min, b.min));
}

function extentContainsSpan(extent: RaidPrepFloorExtent, span: RaidPrepHeightSpan): boolean {
  return extent.min <= span.min && span.max <= extent.max;
}

/** 整段高度都落在该层内（触发盒探出一层不算）。 */
function bandContainsSpan(
  band: RaidPrepFloorBand,
  span: RaidPrepHeightSpan,
  at?: RaidPrepFloorAt | null,
): boolean {
  return bandExtents(band).some(
    (extent) => extentContainsSpan(extent, span) && extentBoundsOk(extent, at),
  );
}

/** 破冰者医务室：heightRange 就是默认层，不能再当「楼上」把地面图标全淡掉。 */
function namedBandDuplicatesGround(band: RaidPrepFloorBand, ground: RaidPrepFloorBand): boolean {
  if (!band.name) return false;
  const extents = bandExtents(band);
  if (!extents.length) return false;
  if (extents.some((extent) => (extent.bounds?.length ?? 0) > 0)) return false;
  return extents.every((extent) => extent.min === ground.min && extent.max === ground.max);
}

function bandOverlapLen(
  band: RaidPrepFloorBand,
  span: RaidPrepHeightSpan,
  at?: RaidPrepFloorAt | null,
): number | null {
  let best = 0;
  let hit = false;
  for (const extent of bandExtents(band)) {
    if (!extentBoundsOk(extent, at)) continue;
    if (!spansOverlap(span, { min: extent.min, max: extent.max })) continue;
    hit = true;
    best = Math.max(best, spanOverlapLen(span, extent));
  }
  return hit ? best : null;
}

function bandNearestDist(
  band: RaidPrepFloorBand,
  mid: number,
  at?: RaidPrepFloorAt | null,
): number | null {
  let best = Number.POSITIVE_INFINITY;
  let hit = false;
  for (const extent of bandExtents(band)) {
    if (extent.bounds?.length) {
      if (!at || !isFiniteNumber(at.x) || !isFiniteNumber(at.z)) continue;
      if (!extent.bounds.some((box) => pointInFloorBounds(at, box))) continue;
    }
    const clamped = Math.min(extent.max, Math.max(extent.min, mid));
    const dist = Math.abs(mid - clamped);
    if (dist < best) best = dist;
    hit = true;
  }
  return hit ? best : null;
}

export type OverlayFloorMatchKind = "exact" | "nearest" | "unknown";

export type OverlayFloorDecisionReason =
  | "no-bands"
  | "missing-height"
  | "contained-named"
  | "overlap"
  | "gap-nearest"
  | "out-of-range-nearest"
  | "no-candidate";

export type OverlayFloorDecision = {
  floor: string;
  match: OverlayFloorMatchKind;
  reason: OverlayFloorDecisionReason;
  distance?: number;
};

function bandBoundsDistanceSummary(
  bands: readonly RaidPrepFloorBand[],
  span: RaidPrepHeightSpan,
  at?: RaidPrepFloorAt | null,
): {
  best: string;
  bestDist: number;
  hasBelow: boolean;
  hasAbove: boolean;
  hasCandidate: boolean;
} {
  const mid = (span.min + span.max) / 2;
  let best = "";
  let bestDist = Number.POSITIVE_INFINITY;
  let hasBelow = false;
  let hasAbove = false;
  let hasCandidate = false;
  for (const band of bands) {
    for (const extent of bandExtents(band)) {
      if (!extentBoundsOk(extent, at)) continue;
      hasCandidate = true;
      if (extent.max < span.min) hasBelow = true;
      if (extent.min > span.max) hasAbove = true;
      const clamped = Math.min(extent.max, Math.max(extent.min, mid));
      const dist = Math.abs(mid - clamped);
      if (dist < bestDist) {
        bestDist = dist;
        best = band.name;
      }
    }
  }
  return { best, bestDist, hasBelow, hasAbove, hasCandidate };
}

/** 共用判层结果：精确命中、高度间隙最近层、越界最近层或未知及依据。 */
export function resolveOverlayFloorForSpan(
  span: RaidPrepHeightSpan | null | undefined,
  bands: readonly RaidPrepFloorBand[],
  at?: RaidPrepFloorAt | null,
): OverlayFloorDecision {
  if (!bands.length) {
    return { floor: "", match: "unknown", reason: "no-bands" };
  }
  if (!span) {
    return { floor: "", match: "unknown", reason: "missing-height" };
  }
  const mid = (span.min + span.max) / 2;
  const containedNamed = bands.filter((band) => band.name && bandContainsSpan(band, span, at));
  const pool = containedNamed.length
    ? containedNamed
    : bands.filter((band) => bandOverlapLen(band, span, at) != null);
  if (pool.length) {
    let best = pool[0]!;
    let bestOverlap = bandOverlapLen(best, span, at) ?? 0;
    let bestDist = bandNearestDist(best, mid, at) ?? Number.POSITIVE_INFINITY;
    for (const band of pool.slice(1)) {
      const overlap = bandOverlapLen(band, span, at) ?? 0;
      const dist = bandNearestDist(band, mid, at) ?? Number.POSITIVE_INFINITY;
      if (overlap < bestOverlap) continue;
      if (overlap === bestOverlap && dist >= bestDist) continue;
      best = band;
      bestOverlap = overlap;
      bestDist = dist;
    }
    return {
      floor: best.name,
      match: "exact",
      reason: containedNamed.length ? "contained-named" : "overlap",
    };
  }
  const nearest = bandBoundsDistanceSummary(bands, span, at);
  if (!nearest.hasCandidate) {
    return { floor: "", match: "unknown", reason: "no-candidate" };
  }
  return {
    floor: nearest.best,
    match: "nearest",
    reason: nearest.hasBelow && nearest.hasAbove ? "gap-nearest" : "out-of-range-nearest",
    distance: nearest.bestDist,
  };
}

/** 无高度的点只在地面层；有高度则与楼层 extents 相交才显示。夹在层间高度间隙时与自动选层保持一致。 */
export function overlayVisibleOnFloor(
  span: RaidPrepHeightSpan | null | undefined,
  floorName: string,
  bands: readonly RaidPrepFloorBand[],
  at?: RaidPrepFloorAt | null,
): boolean {
  if (!bands.length) return true;
  if (!floorName) {
    if (!span) return true;
    const ground = bands.find((band) => !band.name);
    if (
      bands.some(
        (band) =>
          band.name &&
          !(ground && namedBandDuplicatesGround(band, ground)) &&
          bandContainsSpan(band, span, at),
      )
    ) {
      return false;
    }
    if (!ground) return true;
    if (bandMatchesFloor(ground, span, at)) return true;
    const decision = resolveOverlayFloorForSpan(span, bands, at);
    return decision.reason === "gap-nearest" && decision.floor === "";
  }
  if (!span) return false;
  const named = bands.find((band) => band.name === floorName);
  if (!named) return true;
  if (bandMatchesFloor(named, span, at)) return true;
  const decision = resolveOverlayFloorForSpan(span, bands, at);
  return decision.reason === "gap-nearest" && decision.floor === floorName;
}

/** 点位应对齐的楼层名；空字符串是地面。 */
export function overlayFloorForSpan(
  span: RaidPrepHeightSpan | null | undefined,
  bands: readonly RaidPrepFloorBand[],
  at?: RaidPrepFloorAt | null,
): string {
  return resolveOverlayFloorForSpan(span, bands, at).floor;
}

export function overlayFloorForPoint(
  y: number | null | undefined,
  bands: readonly RaidPrepFloorBand[],
  at?: RaidPrepFloorAt | null,
): string {
  if (!isFiniteNumber(y)) return "";
  return overlayFloorForSpan({ min: y, max: y }, bands, at);
}

export function mapLayerFloorBands(
  layer:
    | {
        heightRange?: number[] | null;
        layers?: Array<{
          name?: string;
          extents?: Array<{
            height?: number[];
            bounds?: unknown;
          }> | null;
        }> | null;
      }
    | null
    | undefined,
): RaidPrepFloorBand[] {
  if (!layer) return [];
  const bands: RaidPrepFloorBand[] = [];
  const range = layer.heightRange;
  if (range && range.length >= 2 && Number.isFinite(range[0]) && Number.isFinite(range[1])) {
    const min = Math.min(range[0]!, range[1]!);
    const max = Math.max(range[0]!, range[1]!);
    bands.push({
      name: "",
      min,
      max,
      extents: [{ min, max }],
    });
  }
  for (const floor of layer.layers || []) {
    const name = (floor.name || "").trim();
    if (!name) continue;
    const extents: RaidPrepFloorExtent[] = [];
    for (const raw of floor.extents || []) {
      const height = parseFloorExtentHeight(raw.height);
      if (!height) continue;
      const bounds = parseFloorExtentBounds(raw.bounds);
      extents.push(bounds ? { ...height, bounds } : height);
    }
    if (!extents.length) continue;
    bands.push({
      name,
      min: Math.min(...extents.map((item) => item.min)),
      max: Math.max(...extents.map((item) => item.max)),
      extents,
    });
  }
  return bands;
}

/** 同一目标里上游常把同一触发区写两遍；按米级坐标去重。 */
export function raidPrepPointKey(point: RaidPrepPoint): string {
  const y = isFiniteNumber(point.y) ? `:${Math.round(point.y)}` : "";
  return `${Math.round(point.x)}:${Math.round(point.z)}${y}`;
}

export function uniqueRaidPrepPoints(points: RaidPrepPoint[]): RaidPrepPoint[] {
  const seen = new Set<string>();
  const out: RaidPrepPoint[] = [];
  for (const point of points) {
    const key = raidPrepPointKey(point);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(point);
  }
  return out;
}

export function zoneDedupeKey(zone: RaidPrepZoneLike): string | null {
  const point = zoneAnchorPoint(zone);
  if (point) return raidPrepPointKey(point);
  const id = String(zone.id || "").trim();
  return id ? `id:${id}` : null;
}

export function centroidOf(points: RaidPrepPoint[]): RaidPrepPoint {
  let x = 0;
  let z = 0;
  for (const point of points) {
    x += point.x;
    z += point.z;
  }
  const n = points.length || 1;
  return { x: x / n, z: z / n };
}

export function zoneAnchorPoint(zone: RaidPrepZoneLike): RaidPrepPoint | null {
  const outline = validPoints(zone.outline);
  const center = isFiniteNumber(zone.x) && isFiniteNumber(zone.z) ? { x: zone.x, z: zone.z } : null;
  const polygon = outline.length >= 3 ? outline : [];
  let point: RaidPrepPoint | null = null;
  if (polygon.length) {
    point = center ?? centroidOf(outline);
  } else if (center) {
    point = center;
  } else if (outline.length) {
    point = outline[0]!;
  }
  if (!point) return null;
  const span = zoneHeightSpan(zone);
  if (span) point = { ...point, y: (span.min + span.max) / 2 };
  return point;
}
