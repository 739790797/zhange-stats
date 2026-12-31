import L from "leaflet";
import type { TarkovDevMapLayer } from "@/features/guides/tarkov/model/tarkovMapImages";

export function pos(position: { x: number; z: number }): L.LatLngExpression {
  return [position.z, position.x];
}

/**
 * 对齐 tarkov.dev 的 positionIsInBounds(position)：
 * 校验坐标落在当前互动底图的 bounds 矩形内，用于剔除上游越界脏点（extracts / transits 除外）。
 */
export function positionIsInBounds(
  position: { x?: number | null; z?: number | null } | null | undefined,
  bounds?: number[][] | null,
): boolean {
  if (!position || typeof position.x !== "number" || typeof position.z !== "number") {
    return false;
  }
  if (!Number.isFinite(position.x) || !Number.isFinite(position.z)) return false;
  if (!bounds || bounds.length < 2) return true;
  const a = bounds[0];
  const b = bounds[1];
  if (!a || !b || a.length < 2 || b.length < 2) return true;
  const minX = Math.min(a[0], b[0]);
  const maxX = Math.max(a[0], b[0]);
  const minZ = Math.min(a[1], b[1]);
  const maxZ = Math.max(a[1], b[1]);
  return position.x >= minX && position.x <= maxX && position.z >= minZ && position.z <= maxZ;
}

export function getBounds(bounds?: number[][]): L.LatLngBounds | undefined {
  if (!bounds || bounds.length < 2) return undefined;
  const a = bounds[0];
  const b = bounds[1];
  if (!a || !b || a.length < 2 || b.length < 2) return undefined;
  return L.latLngBounds([a[1], a[0]], [b[1], b[0]]);
}

export function getScaledBounds(
  bounds: number[][],
  scaleFactor: number,
): L.LatLngBounds | undefined {
  const box = getBounds(bounds);
  if (!box) return undefined;
  const center = box.getCenter();
  const sw = box.getSouthWest();
  const ne = box.getNorthEast();
  const latSpan = (ne.lat - sw.lat) * scaleFactor;
  const lngSpan = (ne.lng - sw.lng) * scaleFactor;
  return L.latLngBounds(
    [center.lat - latSpan / 2, center.lng - lngSpan / 2],
    [center.lat + latSpan / 2, center.lng + lngSpan / 2],
  );
}

function applyRotation(latLng: L.LatLng, rotation: number): L.LatLng {
  if (!rotation) return latLng;
  const normalized = ((rotation % 360) + 360) % 360;
  const { lng: x, lat: y } = latLng;
  // 常见 90°/180°/270° 用精确算术，避免 sin(π)=1.22e-16 导致边界像素落到 -1e-15 触发越界瓦片请求。
  if (normalized === 0) return latLng;
  if (normalized === 90) return L.latLng(x, -y);
  if (normalized === 180) return L.latLng(-y, -x);
  if (normalized === 270) return L.latLng(-x, y);
  const angle = (normalized * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return L.latLng(x * sin + y * cos, x * cos - y * sin);
}

const TILE_BOUND_EPS = 1e-6;

/** 标准 XYZ 瓦片金字塔合法范围：z >= 0 且 x, y ∈ [0, 2^z - 1]。 */
export function isValidTilePyramidCoord(coords: { x: number; y: number; z: number }): boolean {
  const { x, y, z } = coords;
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return false;
  if (z < 0) return false;
  const limit = 2 ** z;
  return x >= 0 && y >= 0 && x < limit && y < limit;
}

/**
 * 判定瓦片坐标既在金字塔 [0, 2^z - 1] 范围内，又与底图 bounds 的投影像素框有正面积交集。
 * 使用微像素容差避免刚好贴边（如 px=0 或 px=1024）的浮点抖动触发 404/ERR_BLOCKED_BY_ORB 瓦片请求。
 */
export function isTileWithinPixelBounds(
  coords: { x: number; y: number; z: number },
  crs: L.CRS,
  tileSize: number,
  bounds?: L.LatLngBounds,
): boolean {
  if (!isValidTilePyramidCoord(coords)) return false;
  if (!bounds) return true;
  if (!Number.isFinite(tileSize) || tileSize <= 0) return false;
  const corners = [
    bounds.getNorthWest(),
    bounds.getNorthEast(),
    bounds.getSouthWest(),
    bounds.getSouthEast(),
  ].map((latLng) => crs.latLngToPoint(latLng, coords.z));
  let minPxX = Infinity;
  let maxPxX = -Infinity;
  let minPxY = Infinity;
  let maxPxY = -Infinity;
  for (const pt of corners) {
    if (pt.x < minPxX) minPxX = pt.x;
    if (pt.x > maxPxX) maxPxX = pt.x;
    if (pt.y < minPxY) minPxY = pt.y;
    if (pt.y > maxPxY) maxPxY = pt.y;
  }
  const tileMinX = coords.x * tileSize;
  const tileMaxX = (coords.x + 1) * tileSize;
  const tileMinY = coords.y * tileSize;
  const tileMaxY = (coords.y + 1) * tileSize;
  return (
    tileMaxX > minPxX + TILE_BOUND_EPS &&
    tileMinX < maxPxX - TILE_BOUND_EPS &&
    tileMaxY > minPxY + TILE_BOUND_EPS &&
    tileMinY < maxPxY - TILE_BOUND_EPS
  );
}

export function getCRS(mapData: TarkovDevMapLayer): L.CRS {
  let scaleX = 1;
  let scaleY = -1;
  let marginX = 0;
  let marginY = 0;
  const transform = mapData.transform;
  if (transform && transform.length >= 4) {
    scaleX = transform[0];
    scaleY = transform[2] * -1;
    marginX = transform[1];
    marginY = transform[3];
  }
  const rotation = mapData.coordinateRotation || 0;
  return L.extend({}, L.CRS.Simple, {
    transformation: new L.Transformation(scaleX, marginX, scaleY, marginY),
    projection: L.extend({}, L.Projection.LonLat, {
      project: (latLng: L.LatLng) => L.Projection.LonLat.project(applyRotation(latLng, rotation)),
      unproject: (point: L.Point) =>
        applyRotation(L.Projection.LonLat.unproject(point), rotation * -1),
    }),
  });
}
