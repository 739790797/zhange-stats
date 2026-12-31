/** 战术板图层：涂鸦笔迹、图钉、文字与橡皮擦。 */

import { escapeHtml } from "@/shared/lib/escapeHtml";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { pos } from "@/features/guides/tarkov/components/mapViewer/tarkovMapCrs";
import { colorForUserId } from "@/features/guides/tarkov/model/tarkovRaidPrep";
import {
  RAID_ROOM_OTHER_FLOOR_OPACITY,
  markAuthorTooltipHtml,
  markMatchesFloor,
  markStrokePoints,
  normalizeMarkLabel,
  strokeFingerprint,
  strokeGeometryFingerprint,
  type RaidRoomMarkLike,
  type StrokePoint,
} from "@/features/guides/tarkov/model/tarkovRaidRooms";
import styles from "../../TarkovMapViewer.module.css";
import { type MapRuntime, BOARD_PANE } from "../runtime";

const SAFE_HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function markColorOf(mark: Pick<RaidRoomMarkLike, "author_user_id" | "color">): string {
  const custom = (mark.color || "").trim();
  if (SAFE_HEX_COLOR_RE.test(custom)) return custom;
  return colorForUserId(mark.author_user_id);
}

export function strokePathOptions(
  color: string,
  current: boolean,
  interactive: boolean,
): L.PolylineOptions {
  const opacity = current ? 1 : RAID_ROOM_OTHER_FLOOR_OPACITY;
  return {
    color,
    weight: interactive ? 10 : current ? 4 : 2.5,
    opacity,
    lineCap: "round",
    lineJoin: "round",
    smoothFactor: 0.75,
    interactive,
    bubblingMouseEvents: false,
    pane: BOARD_PANE,
  };
}

export function strokeLatLngs(points: StrokePoint[]): L.LatLngExpression[] {
  if (!points.length) return [];
  if (points.length === 1) {
    const point = points[0];
    return [pos(point), pos({ x: point.x + 0.45, z: point.z })];
  }
  return points.map((point) => pos(point));
}

export function addStrokeLayer(
  group: L.LayerGroup,
  points: StrokePoint[],
  color: string,
  current: boolean,
  interactive: boolean,
  tooltipHtml?: string,
): L.Layer | null {
  if (!points.length) return null;
  const layer = L.polyline(strokeLatLngs(points), strokePathOptions(color, current, interactive));
  if (tooltipHtml) layer.bindTooltip(tooltipHtml, { direction: "top" });
  layer.addTo(group);
  return layer;
}

export function clearLocalDraft(runtime: MapRuntime) {
  const line = runtime.localStroke;
  runtime.localStroke = undefined;
  if (!line) return;
  runtime.live.removeLayer(line);
  line.remove();
}

export function clearLinePreview(runtime: MapRuntime) {
  const dot = runtime.linePreviewStart;
  runtime.linePreviewStart = undefined;
  if (dot) {
    runtime.live.removeLayer(dot);
    dot.remove();
  }
  const dash = runtime.linePreviewDash;
  runtime.linePreviewDash = undefined;
  if (dash) {
    runtime.live.removeLayer(dash);
    dash.remove();
  }
}

export function renderLinePreviewStart(runtime: MapRuntime, start: StrokePoint, color: string) {
  clearLinePreview(runtime);
  const safe = SAFE_HEX_COLOR_RE.test(color) ? color : "#c8932a";
  runtime.linePreviewStart = L.circleMarker(pos(start), {
    radius: 6,
    color: "#ffffff",
    weight: 2,
    fillColor: safe,
    fillOpacity: 1,
    opacity: 1,
    interactive: false,
    pane: BOARD_PANE,
    className: "tarkov-line-preview-start",
  }).addTo(runtime.live);
}

export function renderLinePreviewRubberBand(
  runtime: MapRuntime,
  start: StrokePoint,
  end: StrokePoint,
  color: string,
) {
  const safe = SAFE_HEX_COLOR_RE.test(color) ? color : "#c8932a";
  const latlngs: L.LatLngExpression[] = [pos(start), pos(end)];
  if (runtime.linePreviewDash) {
    runtime.linePreviewDash.setLatLngs(latlngs);
    runtime.linePreviewDash.setStyle({ color: safe });
    return;
  }
  runtime.linePreviewDash = L.polyline(latlngs, {
    color: safe,
    weight: 3,
    opacity: 0.9,
    dashArray: "6 6",
    lineCap: "round",
    interactive: false,
    pane: BOARD_PANE,
    className: "tarkov-line-preview-dash",
  }).addTo(runtime.live);
}

export function renderLocalDraft(runtime: MapRuntime, points: StrokePoint[], color: string) {
  if (!points.length) {
    clearLocalDraft(runtime);
    return;
  }
  const latlngs = strokeLatLngs(points);
  if (runtime.localStroke) {
    runtime.localStroke.setLatLngs(latlngs);
    runtime.localStroke.setStyle(strokePathOptions(color, true, false));
    return;
  }
  runtime.localStroke = L.polyline(latlngs, strokePathOptions(color, true, false)).addTo(
    runtime.live,
  );
}

export function strokeToMark(
  stroke: { floor: string; points: StrokePoint[] },
  authorUserId: number,
  color?: string,
): RaidRoomMarkLike {
  const first = stroke.points[0];
  const last = stroke.points[stroke.points.length - 1] || first;
  return {
    id: -Date.now(),
    kind: "stroke",
    floor: stroke.floor,
    x: first.x,
    z: first.z,
    x2: last.x,
    z2: last.z,
    points: stroke.points.map((point) => [point.x, point.z]),
    author_user_id: authorUserId,
    ...(color ? { color } : {}),
  };
}

export function parkLocalStroke(
  runtime: MapRuntime,
  points: StrokePoint[],
  color: string,
  floor: string,
) {
  const key = strokeGeometryFingerprint(strokeToMark({ floor, points }, 0, color));
  const previous = runtime.strokeLayers.get(key);
  const line = runtime.localStroke;
  runtime.localStroke = undefined;
  if (previous && previous !== line) {
    runtime.board.removeLayer(previous);
    runtime.mine.removeLayer(previous);
  }
  runtime.mineKeys.add(key);
  if (line) {
    line.setLatLngs(strokeLatLngs(points));
    line.setStyle(strokePathOptions(color, true, false));
    runtime.live.removeLayer(line);
    if (!runtime.mine.hasLayer(line)) runtime.mine.addLayer(line);
    runtime.strokeLayers.set(key, line);
    return;
  }
  const painted = addStrokeLayer(runtime.mine, points, color, true, false);
  if (painted) runtime.strokeLayers.set(key, painted);
}

export type StrokeGestureHandlers = {
  down: (pointerId: number, point: StrokePoint, floor: string) => boolean;
  move: (pointerId: number, point: StrokePoint) => StrokePoint[] | null;
  up: (pointerId: number) => { floor: string; points: StrokePoint[] } | null;
  cancel: (pointerId?: number) => boolean;
  blur: () => boolean;
  isActive: () => boolean;
  activePointerId: () => number | null;
};

/** 画笔活动指针状态机：仅活动指针的正常抬起可提交，cancel/失焦/多指/丢捕获一律零提交并幂等清理。 */
export function createStrokeGestureController(minDist = 0.7): StrokeGestureHandlers {
  const pointers = new Set<number>();
  let activeId: number | null = null;
  let activeFloor = "";
  let points: StrokePoint[] = [];

  const reset = () => {
    activeId = null;
    activeFloor = "";
    points = [];
  };

  return {
    down(pointerId, point, floor) {
      pointers.add(pointerId);
      if (pointers.size > 1) {
        if (activeId === null) return false;
        reset();
        return false;
      }
      if (activeId !== null) reset();
      activeId = pointerId;
      activeFloor = floor;
      points = [point];
      return true;
    },
    move(pointerId, point) {
      if (activeId !== pointerId) return null;
      const prev = points[points.length - 1];
      if (prev && Math.hypot(point.x - prev.x, point.z - prev.z) < minDist) return null;
      points.push(point);
      return points;
    },
    up(pointerId) {
      pointers.delete(pointerId);
      if (activeId !== pointerId) return null;
      const floor = activeFloor;
      const out = points;
      reset();
      return { floor, points: out };
    },
    cancel(pointerId) {
      if (pointerId !== undefined) pointers.delete(pointerId);
      if (pointerId !== undefined && activeId !== pointerId) return false;
      if (activeId === null) return false;
      reset();
      return true;
    },
    blur() {
      pointers.clear();
      if (activeId === null) return false;
      reset();
      return true;
    },
    isActive: () => activeId !== null,
    activePointerId: () => activeId,
  };
}

export type LineStartAnchor = {
  mapKey: string;
  floor: string;
  x: number;
  z: number;
};

export function lineAnchorCancelReason(
  anchor: LineStartAnchor | null,
  mapKey: string,
  floor: string,
): "map" | "floor" | null {
  if (!anchor) return null;
  if (anchor.mapKey !== mapKey) return "map";
  if (anchor.floor !== floor) return "floor";
  return null;
}

export function resolveLineAnchorClick(
  anchor: LineStartAnchor | null,
  click: LineStartAnchor,
):
  | { action: "start"; next: LineStartAnchor; reason: null }
  | {
      action: "commit";
      next: null;
      mark: { floor: string; x: number; z: number; x2: number; z2: number };
      reason: null;
    }
  | { action: "cancelled"; next: null; reason: "map" | "floor" } {
  if (!anchor) {
    return { action: "start", next: click, reason: null };
  }
  const reason = lineAnchorCancelReason(anchor, click.mapKey, click.floor);
  if (reason) {
    return { action: "cancelled", next: null, reason };
  }
  return {
    action: "commit",
    next: null,
    mark: {
      floor: anchor.floor,
      x: anchor.x,
      z: anchor.z,
      x2: click.x,
      z2: click.z,
    },
    reason: null,
  };
}

function boardTextSize(label: string): { w: number; h: number } {
  let width = 0;
  for (const ch of Array.from(label)) {
    const code = ch.codePointAt(0) || 0;
    width += code > 255 ? 14 : 8;
  }
  return { w: Math.max(24, width + 8), h: 20 };
}

function addTextLayer(
  group: L.LayerGroup,
  mark: RaidRoomMarkLike,
  current: boolean,
  interactive: boolean,
  draggable: boolean,
): L.Layer | null {
  const label = normalizeMarkLabel(mark.label || "");
  if (!label) return null;
  const color = markColorOf(mark);
  const safeColor = SAFE_HEX_COLOR_RE.test(color) ? color : "#e8c36a";
  const box = boardTextSize(label);
  const layer = L.marker(pos({ x: mark.x, z: mark.z }), {
    icon: L.divIcon({
      className: styles.boardTextIcon,
      html: `<span class="${styles.boardText}" style="color:${safeColor}">${escapeHtml(label)}</span>`,
      iconSize: [box.w, box.h],
      iconAnchor: [box.w / 2, box.h / 2],
    }),
    interactive,
    draggable,
    autoPan: false,
    keyboard: false,
    pane: BOARD_PANE,
    opacity: current ? 1 : RAID_ROOM_OTHER_FLOOR_OPACITY,
  });
  const tooltipHtml = markAuthorTooltipHtml(mark);
  if (tooltipHtml) layer.bindTooltip(tooltipHtml, { direction: "top" });
  layer.addTo(group);
  return layer;
}

function boardLayerInteractive(layer: L.Layer): boolean {
  const options = (layer as { options?: { interactive?: boolean } }).options;
  return Boolean(options?.interactive);
}

function boardLayerDraggable(layer: L.Layer): boolean {
  const options = (layer as { options?: { draggable?: boolean } }).options;
  return Boolean(options?.draggable);
}

function bindTextInteractions(
  layer: L.Marker,
  mark: RaidRoomMarkLike,
  canDrag: boolean,
  onMove?: (mark: { id: number; x: number; z: number }) => void,
  onEdit?: (mark: RaidRoomMarkLike) => void,
  guard?: { current: boolean },
) {
  layer.off("click");
  layer.off("dblclick");
  layer.off("dragstart");
  layer.off("dragend");
  if (canDrag) {
    layer.on("click", (event: L.LeafletMouseEvent) => {
      L.DomEvent.stop(event);
    });
    layer.on("dragstart", () => {
      if (guard) guard.current = true;
    });
    layer.on("dragend", () => {
      const latlng = layer.getLatLng();
      onMove?.({ id: mark.id, x: latlng.lng, z: latlng.lat });
      window.setTimeout(() => {
        if (guard) guard.current = false;
      }, 0);
    });
  }
  if (onEdit) {
    layer.on("dblclick", (event: L.LeafletMouseEvent) => {
      L.DomEvent.stop(event);
      onEdit(mark);
    });
  }
}

export function pinPathOptions(
  color: string,
  current: boolean,
  interactive: boolean,
): L.CircleMarkerOptions {
  const opacity = current ? 1 : RAID_ROOM_OTHER_FLOOR_OPACITY;
  return {
    radius: interactive ? 10 : current ? 7 : 5,
    color: "#111",
    weight: 1,
    fillColor: color,
    fillOpacity: opacity,
    opacity,
    interactive,
    pane: BOARD_PANE,
  };
}

function addPinLayer(
  group: L.LayerGroup,
  mark: RaidRoomMarkLike,
  current: boolean,
  interactive: boolean,
): L.Layer {
  const layer = L.circleMarker(
    pos({ x: mark.x, z: mark.z }),
    pinPathOptions(markColorOf(mark), current, interactive),
  );
  const hasNote = Boolean(normalizeMarkLabel(mark.label || ""));
  const tooltipHtml = markAuthorTooltipHtml(mark);
  if (tooltipHtml) {
    layer.bindTooltip(tooltipHtml, {
      direction: "top",
      permanent: hasNote,
      offset: [0, -6],
    });
  }
  layer.addTo(group);
  return layer;
}

function bindPinDragAndEdit(
  layer: L.CircleMarker,
  map: L.Map | null | undefined,
  mark: RaidRoomMarkLike,
  allowDrag: boolean,
  onMove?: (mark: { id: number; x: number; z: number }) => void,
  onEdit?: (mark: RaidRoomMarkLike) => void,
  guard?: { current: boolean },
) {
  layer.off("click");
  layer.off("mousedown");
  layer.off("dblclick");
  if (allowDrag || onEdit) {
    layer.on("click", (event: L.LeafletMouseEvent) => {
      L.DomEvent.stop(event);
    });
  }
  if (onEdit) {
    layer.on("dblclick", (event: L.LeafletMouseEvent) => {
      L.DomEvent.stop(event);
      onEdit(mark);
    });
  }
  if (!allowDrag || !map || !onMove) return;
  layer.on("mousedown", (event: L.LeafletMouseEvent) => {
    if (event.originalEvent.button !== 0) return;
    L.DomEvent.stop(event);
    const startPt = event.containerPoint;
    const startLatLng = layer.getLatLng();
    let moved = false;
    let cleaned = false;
    const onMoveMouse = (ev: L.LeafletMouseEvent) => {
      if (cleaned) return;
      if (!moved && startPt.distanceTo(ev.containerPoint) < 4) return;
      moved = true;
      if (guard) guard.current = true;
      layer.setLatLng(ev.latlng);
    };
    const cleanup = (commit: boolean) => {
      if (cleaned) return;
      cleaned = true;
      map.off("mousemove", onMoveMouse);
      window.removeEventListener("mouseup", onUp, true);
      window.removeEventListener("blur", onAbort);
      layer.off("remove", onAbort);
      if (commit && moved) {
        const ll = layer.getLatLng();
        onMove({ id: mark.id, x: ll.lng, z: ll.lat });
        window.setTimeout(() => {
          if (guard) guard.current = false;
        }, 0);
        return;
      }
      if (moved) layer.setLatLng(startLatLng);
      if (guard) guard.current = false;
    };
    const onUp = () => cleanup(true);
    const onAbort = () => cleanup(false);
    map.on("mousemove", onMoveMouse);
    window.addEventListener("mouseup", onUp, true);
    window.addEventListener("blur", onAbort);
    layer.once("remove", onAbort);
  });
}

function bindEraseHandler(
  layer: L.Layer,
  markId: number,
  eraseMode: boolean,
  onErase?: (markId: number) => void,
) {
  layer.off("click");
  if (!eraseMode) return;
  layer.on("click", (event: L.LeafletMouseEvent) => {
    L.DomEvent.stop(event);
    onErase?.(markId);
  });
}

function syncTooltip(layer: L.Layer, tooltipHtml: string | undefined, permanent = false) {
  if (!tooltipHtml) return;
  if (typeof layer.getTooltip === "function" && layer.getTooltip()) {
    const existing = layer.getTooltip()!;
    if (Boolean(existing.options.permanent) !== permanent) {
      layer.unbindTooltip();
      layer.bindTooltip(tooltipHtml, { direction: "top", permanent, offset: [0, -6] });
    } else {
      existing.setContent(tooltipHtml);
    }
    return;
  }
  layer.bindTooltip(tooltipHtml, { direction: "top", permanent, offset: [0, -6] });
}

export function addBoardMarks(
  runtime: MapRuntime,
  marks: RaidRoomMarkLike[],
  currentFloor: string,
  eraseMode: boolean,
  dragText: boolean,
  onErase?: (markId: number) => void,
  onTextMove?: (mark: { id: number; x: number; z: number }) => void,
  textDragGuard?: { current: boolean },
  canDragText?: (mark: RaidRoomMarkLike) => boolean,
  opts?: {
    dragPin?: boolean;
    onPinMove?: (mark: { id: number; x: number; z: number }) => void;
    onMarkEdit?: (mark: RaidRoomMarkLike) => void;
  },
) {
  const group = runtime.board;
  // 先把 parkLocalStroke 暂存在 geometry key 下的笔迹认领到真实 mark key
  for (const mark of marks) {
    if (mark.kind !== "stroke") continue;
    const key = strokeFingerprint(mark);
    if (runtime.strokeLayers.has(key)) continue;
    const geoKey = strokeGeometryFingerprint(mark);
    if (geoKey !== key && runtime.mineKeys.has(geoKey)) {
      const parked = runtime.strokeLayers.get(geoKey);
      if (parked) {
        runtime.strokeLayers.delete(geoKey);
        runtime.mineKeys.delete(geoKey);
        runtime.strokeLayers.set(key, parked);
        runtime.mineKeys.add(key);
      }
    }
  }
  const keep = new Set(marks.map((mark) => strokeFingerprint(mark)));
  for (const key of [...runtime.mineKeys]) {
    keep.add(key);
  }
  for (const [key, layer] of [...runtime.strokeLayers.entries()]) {
    if (keep.has(key)) continue;
    group.removeLayer(layer);
    runtime.mine.removeLayer(layer);
    runtime.strokeLayers.delete(key);
    runtime.mineKeys.delete(key);
  }
  const dragPin = Boolean(opts?.dragPin);
  const onPinMove = opts?.onPinMove;
  const onMarkEdit = opts?.onMarkEdit;
  for (const mark of marks) {
    const key = strokeFingerprint(mark);
    const isMine = runtime.mineKeys.has(key);
    const targetGroup = isMine ? runtime.mine : group;
    const current = markMatchesFloor(mark, currentFloor);
    const color = markColorOf(mark);
    const tooltipHtml = markAuthorTooltipHtml(mark);
    const canModify = mark.id > 0 && (canDragText?.(mark) ?? true);
    // 只有作者或房主能拖/编辑（与后端 move_text_mark 同一判定）；别人连拖都拖不起来
    const wantDragText = dragText && mark.kind === "text" && canModify;
    const wantEditText = !eraseMode && mark.kind === "text" && canModify && Boolean(onMarkEdit);
    const wantDragPin = dragPin && mark.kind === "pin" && canModify;
    const wantEditPin = !eraseMode && mark.kind === "pin" && canModify && Boolean(onMarkEdit);
    const wantErase = eraseMode && mark.id > 0;
    const wantInteractive =
      wantErase || wantDragText || wantEditText || wantDragPin || (wantEditPin && dragPin);
    const pinHasNote = mark.kind === "pin" && Boolean(normalizeMarkLabel(mark.label || ""));
    let layer = runtime.strokeLayers.get(key);
    if (
      layer &&
      (boardLayerInteractive(layer) !== wantInteractive ||
        (mark.kind === "text" && boardLayerDraggable(layer) !== wantDragText))
    ) {
      group.removeLayer(layer);
      runtime.mine.removeLayer(layer);
      runtime.strokeLayers.delete(key);
      layer = undefined;
    }
    if (!layer) {
      if (mark.kind === "line" || mark.kind === "stroke") {
        const painted = addStrokeLayer(
          targetGroup,
          markStrokePoints(mark),
          color,
          current,
          wantErase,
          tooltipHtml,
        );
        if (!painted) continue;
        layer = painted;
      } else if (mark.kind === "text") {
        const painted = addTextLayer(targetGroup, mark, current, wantInteractive, wantDragText);
        if (!painted) continue;
        layer = painted;
      } else {
        layer = addPinLayer(targetGroup, mark, current, wantInteractive);
      }
      runtime.strokeLayers.set(key, layer);
    } else if (layer instanceof L.CircleMarker) {
      const optsStyle = pinPathOptions(color, current, wantInteractive);
      layer.setStyle(optsStyle);
      layer.setRadius(optsStyle.radius ?? 7);
      syncTooltip(layer, tooltipHtml, pinHasNote);
    } else if (layer instanceof L.Polyline) {
      layer.setStyle(strokePathOptions(color, current, wantErase));
      syncTooltip(layer, tooltipHtml);
    } else if (layer instanceof L.Marker) {
      layer.setOpacity(current ? 1 : RAID_ROOM_OTHER_FLOOR_OPACITY);
      syncTooltip(layer, tooltipHtml);
    }
    if (layer instanceof L.Marker && mark.kind === "text") {
      if (wantErase) {
        layer.off("dblclick");
        bindEraseHandler(layer, mark.id, true, onErase);
      } else {
        bindTextInteractions(
          layer,
          mark,
          wantDragText,
          onTextMove,
          wantEditText ? onMarkEdit : undefined,
          textDragGuard,
        );
      }
    } else if (layer instanceof L.CircleMarker && mark.kind === "pin") {
      if (wantErase) {
        layer.off("mousedown");
        layer.off("dblclick");
        bindEraseHandler(layer, mark.id, true, onErase);
      } else {
        layer.off("click");
        bindPinDragAndEdit(
          layer,
          runtime.map,
          mark,
          wantDragPin,
          onPinMove,
          wantEditPin && dragPin ? onMarkEdit : undefined,
          textDragGuard,
        );
      }
    } else {
      bindEraseHandler(layer, mark.id, wantErase, onErase);
    }
  }
}
