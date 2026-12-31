/** 密集地图图标的投影 / 命中；Leaflet 图层在 tarkovMapCanvasMarkerLayer。 */

export const ICON_CANVAS_PANE = "iconCanvasPane";
export const ICON_CANVAS_PADDING = 0.45;
export const ICON_CANVAS_Z_INDEX = "580";
export const CANVAS_MARKER_EVENT = "_zhangeTarkovCanvasHit";
export const ICON_GRID_CELL_SIZE = 48;

export type TarkovCanvasMarkerBadge = "own" | "missing" | "teammate";

export type TarkovCanvasMarker = {
  id: string;
  x: number;
  z: number;
  iconUrl: string;
  fallbackIconUrl?: string;
  fallbackIconUrls?: readonly string[];
  iconFit?: "stretch" | "contain";
  iconOutline?: boolean;
  avatarRingColor?: string;
  iconSize: [number, number];
  iconAnchor: [number, number];
  tooltipHtml: string;
  renderTooltipHtml?: (limit: number) => string;
  tooltipTotalItems?: number;
  onClick?: () => void;
  zIndex?: number;
  opacity?: number;
  highlight?: boolean;
  badge?: TarkovCanvasMarkerBadge;
  /** 标点是否位于当前选中楼层（点击非当前楼层标点时可自动切层）。 */
  onFloor?: boolean;
  /** 点击非当前楼层标点时应切换到的目标楼层名（"" 表示地面）。 */
  targetFloor?: string;
};

/** 将任意宽高比图标按 contain 等比居中放进目标方框，避免 1×2 / 2×1 物品在画布上被拉扁。 */
export function canvasContainedIconRect(
  x: number,
  y: number,
  boxW: number,
  boxH: number,
  naturalW: number,
  naturalH: number,
): { x: number; y: number; width: number; height: number } {
  if (!Number.isFinite(naturalW) || !Number.isFinite(naturalH) || naturalW <= 0 || naturalH <= 0) {
    return { x, y, width: boxW, height: boxH };
  }
  const scale = Math.min(boxW / naturalW, boxH / naturalH);
  const width = naturalW * scale;
  const height = naturalH * scale;
  return {
    x: x + (boxW - width) / 2,
    y: y + (boxH - height) / 2,
    width,
    height,
  };
}

export function canvasMarkerDrawOpacity(opacity?: number): number {
  if (opacity == null || !Number.isFinite(opacity)) return 1;
  return Math.min(1, Math.max(0, opacity));
}

export type TarkovCanvasIconHit = {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  zIndex: number;
  marker: TarkovCanvasMarker;
};

export function canvasIconViewSize(
  mapSize: { x: number; y: number },
  padding: number,
): { width: number; height: number; padX: number; padY: number } {
  const padX = mapSize.x * padding;
  const padY = mapSize.y * padding;
  return {
    width: mapSize.x + padX * 2,
    height: mapSize.y + padY * 2,
    padX,
    padY,
  };
}

export function layerPointToCanvasPoint(
  layerPoint: { x: number; y: number },
  origin: { x: number; y: number },
): { x: number; y: number } {
  return {
    x: layerPoint.x - origin.x,
    y: layerPoint.y - origin.y,
  };
}

export function canvasIconScreenRect(
  layerPoint: { x: number; y: number },
  iconSize: readonly [number, number],
  iconAnchor: readonly [number, number],
): { left: number; top: number; right: number; bottom: number } {
  const left = layerPoint.x - iconAnchor[0];
  const top = layerPoint.y - iconAnchor[1];
  return {
    left,
    top,
    right: left + iconSize[0],
    bottom: top + iconSize[1],
  };
}

export function rectsOverlap(
  a: { left: number; top: number; right: number; bottom: number },
  b: { left: number; top: number; right: number; bottom: number },
): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function pointHitsCanvasIcon(
  point: { x: number; y: number },
  rect: { left: number; top: number; right: number; bottom: number },
): boolean {
  return (
    point.x >= rect.left && point.x < rect.right && point.y >= rect.top && point.y < rect.bottom
  );
}

export function hitTestCanvasIcons<T extends TarkovCanvasIconHit>(
  hits: readonly T[],
  point: { x: number; y: number },
): T | null {
  let best: T | null = null;
  for (const hit of hits) {
    if (!pointHitsCanvasIcon(point, hit)) continue;
    if (!best || hit.zIndex >= best.zIndex) best = hit;
  }
  return best;
}

export type CanvasIconSpatialGrid<T extends TarkovCanvasIconHit = TarkovCanvasIconHit> = {
  cellSize: number;
  cells: Map<string, T[]>;
};

function gridCellKey(cx: number, cy: number): string {
  return `${cx},${cy}`;
}

/** 屏幕坐标网格空间索引：把 mousemove 全量线性扫描降为 O(1) 单元格查询。 */
export function buildCanvasIconGrid<T extends TarkovCanvasIconHit>(
  hits: readonly T[],
  cellSize = ICON_GRID_CELL_SIZE,
): CanvasIconSpatialGrid<T> {
  const size = Math.max(8, cellSize);
  const cells = new Map<string, T[]>();
  for (const hit of hits) {
    const minX = Math.floor(hit.left / size);
    const maxX = Math.floor((hit.right - 0.0001) / size);
    const minY = Math.floor(hit.top / size);
    const maxY = Math.floor((hit.bottom - 0.0001) / size);
    for (let cx = minX; cx <= maxX; cx += 1) {
      for (let cy = minY; cy <= maxY; cy += 1) {
        const key = gridCellKey(cx, cy);
        const bucket = cells.get(key);
        if (bucket) bucket.push(hit);
        else cells.set(key, [hit]);
      }
    }
  }
  return { cellSize: size, cells };
}

export function queryCanvasIconGrid<T extends TarkovCanvasIconHit>(
  grid: CanvasIconSpatialGrid<T>,
  point: { x: number; y: number },
): T | null {
  const cx = Math.floor(point.x / grid.cellSize);
  const cy = Math.floor(point.y / grid.cellSize);
  const bucket = grid.cells.get(gridCellKey(cx, cy));
  if (!bucket || !bucket.length) return null;
  return hitTestCanvasIcons(bucket, point);
}

export function uniqueCanvasIconUrls(
  markers: ReadonlyArray<{
    iconUrl: string;
    fallbackIconUrl?: string;
    fallbackIconUrls?: readonly string[];
  }>,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of markers) {
    for (const raw of [row.iconUrl, row.fallbackIconUrl, ...(row.fallbackIconUrls || [])]) {
      const url = (raw || "").trim();
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push(url);
    }
  }
  return out;
}

export function sortCanvasMarkersByZ<T extends { zIndex?: number }>(markers: readonly T[]): T[] {
  return markers
    .map((row, index) => ({ row, index }))
    .sort((a, b) => (a.row.zIndex ?? 0) - (b.row.zIndex ?? 0) || a.index - b.index)
    .map((item) => item.row);
}

export function markCanvasMarkerEvent(event: Event): void {
  (event as unknown as Record<string, boolean>)[CANVAS_MARKER_EVENT] = true;
}

export function isCanvasMarkerEvent(event: Event | undefined | null): boolean {
  if (!event) return false;
  return Boolean((event as unknown as Record<string, boolean>)[CANVAS_MARKER_EVENT]);
}
