import type {
  TarkovDevLabel,
  TarkovDevMapLayer,
} from "@/features/guides/tarkov/model/tarkovMapImages";
import { tarkovMapLabel } from "@/features/guides/tarkov/model/tarkovMapLabelsZh";
import {
  overlayVisibleOnFloor,
  type RaidPrepFloorBand,
} from "@/features/guides/tarkov/model/tarkovRaidPrep";

export type TarkovMapPlaceKind = "point" | "box";

export type TarkovMapPlaceLike = {
  id?: number;
  kind?: string | null;
  name?: string | null;
  x: number;
  z: number;
  x2?: number | null;
  z2?: number | null;
  label_x?: number | null;
  label_z?: number | null;
  size?: number | null;
  floor?: string | null;
  top?: number | null;
  bottom?: number | null;
};

export type ResolvedMapPlace = TarkovDevLabel & {
  id?: number;
  kind: TarkovMapPlaceKind;
  x?: number;
  z?: number;
  x2?: number;
  z2?: number;
  label_x?: number;
  label_z?: number;
  floor?: string;
};

export type TarkovMapPlaceImportItem = {
  kind: TarkovMapPlaceKind;
  name: string;
  x: number;
  z: number;
  x2?: number;
  z2?: number;
  size?: number;
  floor: string;
  top?: number;
  bottom?: number;
};

export type TarkovMapPlaceEditMode = "off" | "point" | "box" | "select";

export type TarkovMapPlaceEdit = {
  mode: TarkovMapPlaceEditMode;
  selectedId?: number | null;
  onPoint?: (pt: { x: number; z: number; floor: string }) => void;
  onBox?: (box: { x: number; z: number; x2: number; z2: number; floor: string }) => void;
  onSelect?: (id: number) => void;
  onMove?: (id: number, at: { x: number; z: number }) => void;
};

/**
 * 显式产品约定（非上游数据静默覆写）：
 * 地图地名叠加层仅展示本站数据库 `tarkov_map_places` 中由管理员维护或显式触发种子导入的地名；
 * 库为空时不自动回退本手写表或上游 labels（SVG 底图原有烘焙文字在无库地名时保持可见）。
 * `CUSTOM_MAP_PLACE_LABELS` 仅作为一次性种子导入与测试快照保留。
 */
const CUSTOM_MAP_PLACE_LABELS: Record<string, TarkovDevLabel[]> = {
  shoreline: [
    { text: "疗养院", position: [-258.2, -71.2], size: 100 },
    { text: "行政楼", position: [-252, -146] },
    { text: "西楼", position: [-171, -83] },
    { text: "东楼", position: [-329, -83] },
    { text: "停车场", position: [-85, -32] },
    { text: "假别墅", position: [162, 86] },
    { text: "真别墅", position: [96, 108] },
    { text: "蓝铁皮", position: [52, 134] },
    { text: "红白电塔", position: [-708.9, 93.91] },
    { text: "雷达站", position: [-496, 257] },
    { text: "变电站", position: [-215.8, 178.4] },
    { text: "加油站", position: [-189.3, 420] },
    { text: "沼泽", position: [326, -118.5] },
    { text: "村落", position: [418.4, 118] },
    { text: "小屋", position: [288, 144] },
    { text: "坦克桥", position: [-355, 188] },
    { text: "码头", position: [-338.6, 525] },
    { text: "灯塔", position: [216, 424] },
    { text: "公交站", position: [-96, -6] },
    { text: "地堡", position: [-153, -290] },
    { text: "吊车", position: [-625, 484] },
    { text: "农场", position: [-622, -202] },
  ],
};

function mapPlaceKey(layer: Pick<TarkovDevMapLayer, "key" | "normalizedName">): string {
  return (layer.normalizedName || layer.key || "").trim().toLowerCase();
}

export function hasCustomMapPlaceLabels(
  _mapKey: string,
  dbPlaces?: readonly unknown[] | null,
): boolean {
  return Boolean(dbPlaces && dbPlaces.length > 0);
}

export function placeBoxCenter(x: number, z: number, x2: number, z2: number): [number, number] {
  return [(x + x2) / 2, (z + z2) / 2];
}

/** 文字落点：框可用独立标注坐标，否则框中心 / 点坐标。 */
export function placeLabelPosition(row: TarkovMapPlaceLike): [number, number] {
  if (row.label_x != null && row.label_z != null) {
    return [row.label_x, row.label_z];
  }
  if (row.kind === "box" && row.x2 != null && row.z2 != null) {
    return placeBoxCenter(row.x, row.z, row.x2, row.z2);
  }
  return [row.x, row.z];
}

/** 拖文字：点改 x/z；框只改标注坐标，框本身不动。 */
export function placeLabelMovePatch(
  row: TarkovMapPlaceLike,
  at: { x: number; z: number },
): { x: number; z: number } | { label_x: number; label_z: number } {
  if (row.kind === "box") {
    return { label_x: at.x, label_z: at.z };
  }
  return { x: at.x, z: at.z };
}

function isFiniteCoord(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function placeHeightSpan(
  row: Pick<ResolvedMapPlace, "top" | "bottom">,
): { min: number; max: number } | null {
  const top = row.top;
  const bottom = row.bottom;
  if (!isFiniteCoord(top) && !isFiniteCoord(bottom)) return null;
  const lo = isFiniteCoord(bottom) ? bottom : top!;
  const hi = isFiniteCoord(top) ? top : bottom!;
  return { min: Math.min(lo, hi), max: Math.max(lo, hi) };
}

function placeFloorAt(
  row: Pick<ResolvedMapPlace, "x" | "z" | "position">,
): { x: number; z: number } | undefined {
  const x = isFiniteCoord(row.x) ? row.x : row.position?.[0];
  const z = isFiniteCoord(row.z) ? row.z : row.position?.[1];
  if (!isFiniteCoord(x) || !isFiniteCoord(z)) return undefined;
  return { x, z };
}

/**
 * 管理员写了楼层名则精确匹配；否则用上游 top/bottom 走楼层带（立交桥商场各层店名）。
 * 无高度、无楼层名的点各层都显示。
 */
export function placeVisibleOnFloor(
  row: Pick<ResolvedMapPlace, "floor" | "top" | "bottom" | "x" | "z" | "position">,
  selected: string,
  bands: readonly RaidPrepFloorBand[] = [],
): boolean {
  const named = (row.floor || "").trim();
  if (named) return named === selected;
  const span = placeHeightSpan(row);
  if (!span) return true;
  // tarkov.dev：bottom < 该层 height[1]。闭区间会让立交桥 2/3 层交界（34）的店名叠两层。
  const query = span.max > span.min ? { min: span.min + 1e-6, max: span.max } : span;
  return overlayVisibleOnFloor(query, selected, bands, placeFloorAt(row));
}

export function isPlaceEditTool(mode: TarkovMapPlaceEditMode | undefined): boolean {
  return mode === "point" || mode === "box";
}

/** 去掉空行和行首尾空白，保留换行。 */
export function placeNameLines(text: string): string[] {
  return (text || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function normalizePlaceName(text: string): string {
  return placeNameLines(text).join("\n");
}

function placeLabelGlyphWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 255 ? 1 : 0.62;
  }
  return width;
}

/** 图上地名统一字号（px），不再跟上游 / 库里的 size 走。 */
export const PLACE_LABEL_FONT_PX = 13;

/** Leaflet DivIcon 尺寸：按最长行和行数估算，锚点取中心。 */
export function placeLabelIconSize(
  text: string,
  fontPx: number = PLACE_LABEL_FONT_PX,
): { w: number; h: number } {
  const lines = placeNameLines(text);
  const size = Math.max(1, fontPx);
  const lineH = Math.round(size * 1.2);
  const glyphs = Math.max(1, ...lines.map(placeLabelGlyphWidth));
  return {
    w: Math.max(48, Math.ceil(glyphs * size + 16)),
    h: Math.max(lineH, lines.length * lineH + 4),
  };
}

function asKind(raw: string | null | undefined): TarkovMapPlaceKind {
  return raw === "box" ? "box" : "point";
}

function placeHeightFields(
  row: Pick<TarkovMapPlaceLike, "top" | "bottom">,
): Pick<ResolvedMapPlace, "top" | "bottom"> {
  const out: Pick<ResolvedMapPlace, "top" | "bottom"> = {};
  if (isFiniteCoord(row.top)) out.top = row.top;
  if (isFiniteCoord(row.bottom)) out.bottom = row.bottom;
  return out;
}

function fromDbPlace(row: TarkovMapPlaceLike): ResolvedMapPlace | null {
  const name = normalizePlaceName(row.name || "");
  if (!name) return null;
  const kind = asKind(row.kind);
  const size = row.size ?? 80;
  const floor = row.floor || "";
  const height = placeHeightFields(row);
  if (kind === "box" && row.x2 != null && row.z2 != null) {
    const position = placeLabelPosition(row);
    return {
      id: row.id,
      kind,
      text: name,
      position,
      size,
      floor,
      x: row.x,
      z: row.z,
      x2: row.x2,
      z2: row.z2,
      label_x: row.label_x ?? undefined,
      label_z: row.label_z ?? undefined,
      ...height,
    };
  }
  return {
    id: row.id,
    kind: "point",
    text: name,
    position: [row.x, row.z],
    size,
    floor,
    x: row.x,
    z: row.z,
    ...height,
  };
}

function fromLabel(label: TarkovDevLabel, id?: number): ResolvedMapPlace | null {
  if (!label.position || label.position.length < 2) return null;
  const text = (label.text || "").trim();
  if (!text) return null;
  return {
    ...label,
    id,
    kind: "point",
    text,
    position: [label.position[0], label.position[1]],
  };
}

/** 历史快照：手写表或上游译名。只给种子脚本 / 测试，不进展示。 */
export function snapshotUpstreamPlaces(
  layer: Pick<TarkovDevMapLayer, "key" | "normalizedName" | "labels">,
): ResolvedMapPlace[] {
  const key = mapPlaceKey(layer);
  const custom = CUSTOM_MAP_PLACE_LABELS[key];
  const out: ResolvedMapPlace[] = [];
  if (custom) {
    for (const label of custom) {
      const place = fromLabel(label);
      if (place) out.push(place);
    }
    return out;
  }
  for (const label of layer.labels || []) {
    if (!label.position || label.position.length < 2) continue;
    const place = fromLabel({
      ...label,
      text: tarkovMapLabel(label.text, key),
    });
    if (place) out.push(place);
  }
  return out;
}

/** 最终画在地图上的地名：只读库，空库不画。 */
export function resolveMapPlaceLabels(
  _layer: Pick<TarkovDevMapLayer, "key" | "normalizedName" | "labels">,
  dbPlaces?: readonly TarkovMapPlaceLike[] | null,
): ResolvedMapPlace[] {
  if (!dbPlaces || dbPlaces.length === 0) return [];
  const out: ResolvedMapPlace[] = [];
  for (const row of dbPlaces) {
    const place = fromDbPlace(row);
    if (place) out.push(place);
  }
  return out;
}

/** 把快照层写成入库条目（种子 / 测试）。 */
export function fallbackPlacesForImport(
  layer: Pick<TarkovDevMapLayer, "key" | "normalizedName" | "labels">,
): TarkovMapPlaceImportItem[] {
  return snapshotUpstreamPlaces(layer).map((row) => {
    const item: TarkovMapPlaceImportItem = {
      kind: row.kind,
      name: row.text,
      x: row.x ?? row.position[0],
      z: row.z ?? row.position[1],
      size: row.size,
      floor: row.floor ?? "",
    };
    if (row.kind === "box" && row.x2 != null && row.z2 != null) {
      item.x2 = row.x2;
      item.z2 = row.z2;
    }
    if (isFiniteCoord(row.top)) item.top = row.top;
    if (isFiniteCoord(row.bottom)) item.bottom = row.bottom;
    return item;
  });
}

export function translatePlaceByCenter(
  row: TarkovMapPlaceLike,
  center: { x: number; z: number },
): { x: number; z: number; x2?: number; z2?: number } {
  if (row.kind === "box" && row.x2 != null && row.z2 != null) {
    const [cx, cz] = placeBoxCenter(row.x, row.z, row.x2, row.z2);
    const dx = center.x - cx;
    const dz = center.z - cz;
    return {
      x: row.x + dx,
      z: row.z + dz,
      x2: row.x2 + dx,
      z2: row.z2 + dz,
    };
  }
  return { x: center.x, z: center.z };
}
