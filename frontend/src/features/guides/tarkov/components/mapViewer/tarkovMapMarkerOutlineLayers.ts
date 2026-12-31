/** Leaflet 轮廓层：支持悬停展示、点击锁定/取消（toggleForceOutline）与危险区常显模式。 */

import L from "leaflet";
import { pos } from "./tarkovMapCrs";
import {
  MARKER_OUTLINE_HIDDEN,
  markerOutlineShown,
  usableOutlinePoints,
  type TarkovMapOutlinePoint,
} from "@/features/guides/tarkov/model/tarkovMapMarkerOutlines";

export function addMarkerOutline(
  group: L.LayerGroup,
  outline: TarkovMapOutlinePoint[] | null | undefined,
  color?: string,
  shownByDefault = false,
): L.Polygon | null {
  const pts = usableOutlinePoints(outline);
  if (!pts.length) return null;
  const stroke = color || MARKER_OUTLINE_HIDDEN.color;
  const style = shownByDefault
    ? markerOutlineShown(stroke)
    : { ...MARKER_OUTLINE_HIDDEN, color: stroke, fillColor: stroke };
  const polygon = L.polygon(
    pts.map((point) => pos({ x: point.x, z: point.z })),
    style,
  );
  polygon.addTo(group);
  return polygon;
}

/**
 * 对齐 tarkov.dev mouseHoverOutline + toggleForceOutline：
 * - 悬停显示轮廓，移出时若未点击锁定则隐藏；
 * - 点击切换轮廓锁定状态（可传入多个同集群轮廓同步锁定）。
 */
export function bindMarkerOutlineHover(
  marker: L.Marker,
  polygon: L.Polygon | null,
  color?: string,
  forcedPolygons?: Set<L.Polygon>,
) {
  if (!polygon) return;
  const stroke = color || MARKER_OUTLINE_HIDDEN.color;
  const shown = markerOutlineShown(stroke);
  const hidden = { ...MARKER_OUTLINE_HIDDEN, color: stroke, fillColor: stroke };
  marker.on("mouseover", () => polygon.setStyle(shown));
  marker.on("mouseout", () => {
    if (forcedPolygons?.has(polygon)) return;
    polygon.setStyle(hidden);
  });
}

export function toggleForcedPolygons(
  polygons: ReadonlyArray<{ polygon: L.Polygon; color: string }>,
  forcedPolygons: Set<L.Polygon>,
) {
  if (!polygons.length) return;
  const anyForced = polygons.some((item) => forcedPolygons.has(item.polygon));
  for (const { polygon, color } of polygons) {
    if (anyForced) {
      forcedPolygons.delete(polygon);
      polygon.setStyle({ ...MARKER_OUTLINE_HIDDEN, color, fillColor: color });
    } else {
      forcedPolygons.add(polygon);
      polygon.setStyle(markerOutlineShown(color));
    }
  }
}

export function setMarkerOutlineVisible(polygon: L.Polygon | undefined, on: boolean) {
  if (!polygon) return;
  const color = String(polygon.options.color || "#f4e6b3");
  polygon.setStyle(
    on ? markerOutlineShown(color) : { ...MARKER_OUTLINE_HIDDEN, color, fillColor: color },
  );
}
