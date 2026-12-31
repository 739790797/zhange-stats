/** Leaflet 图层：把密集图标画进一张跟 pane 走的 Canvas。 */

import L from "leaflet";
import { pos } from "./tarkovMapCrs";
import {
  buildCanvasIconGrid,
  canvasContainedIconRect,
  canvasIconScreenRect,
  canvasIconViewSize,
  canvasMarkerDrawOpacity,
  ICON_CANVAS_PADDING,
  ICON_CANVAS_PANE,
  ICON_CANVAS_Z_INDEX,
  layerPointToCanvasPoint,
  markCanvasMarkerEvent,
  queryCanvasIconGrid,
  rectsOverlap,
  sortCanvasMarkersByZ,
  uniqueCanvasIconUrls,
  type CanvasIconSpatialGrid,
  type TarkovCanvasIconHit,
  type TarkovCanvasMarker,
} from "@/features/guides/tarkov/model/tarkovMapCanvasMarkers";
import {
  estimatedCanvasTooltipHeight,
  lootDetailCardOverflowFlip,
  pickTooltipVerticalSide,
  siblingMapTooltips,
  spawnTooltipSideAfterLayout,
  CANVAS_TOOLTIP_HIDE_MS,
  TARKOV_MAP_TIP_SPAWN,
  tooltipSideFromClassName,
  type TarkovMapTooltipSide,
} from "@/features/guides/tarkov/model/tarkovMapTooltip";
import {
  LOOT_LOOSE_PAGE_SIZE,
  lootItemFromChip,
  TARKOV_LOOT_MORE_ATTR,
} from "@/features/guides/tarkov/model/tarkovMapLootLoose";
import { isTypingTarget } from "@/features/guides/tarkov/model/tarkovRaidRooms";

const ICON_CACHE = new Map<string, HTMLImageElement>();
const ICON_FAILED = new Set<string>();
const ICON_LOADING = new Map<string, Promise<HTMLImageElement | null>>();

const BADGE_FILL: Record<string, string> = {
  own: "#2ea44f",
  missing: "#d64545",
  teammate: "#4a8fd4",
};

function drawMarkerBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  badge: string,
) {
  const r = 5;
  const cx = x + w - 4;
  const cy = y + h - 4;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = BADGE_FILL[badge] || BADGE_FILL.missing;
  ctx.fill();
  ctx.strokeStyle = "rgba(0,0,0,0.5)";
  ctx.lineWidth = 0.8;
  ctx.stroke();
  ctx.strokeStyle = "#fff";
  ctx.fillStyle = "#fff";
  ctx.lineWidth = 1.35;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (badge === "own") {
    ctx.beginPath();
    ctx.moveTo(cx - 2.4, cy);
    ctx.lineTo(cx - 0.5, cy + 2.1);
    ctx.lineTo(cx + 2.6, cy - 2.2);
    ctx.stroke();
  } else if (badge === "missing") {
    ctx.beginPath();
    ctx.moveTo(cx - 2.2, cy - 2.2);
    ctx.lineTo(cx + 2.2, cy + 2.2);
    ctx.moveTo(cx + 2.2, cy - 2.2);
    ctx.lineTo(cx - 2.2, cy + 2.2);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(cx, cy - 1.7, 1.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx - 2.5, cy + 3.6);
    ctx.quadraticCurveTo(cx - 2.5, cy + 0.6, cx, cy + 0.6);
    ctx.quadraticCurveTo(cx + 2.5, cy + 0.6, cx + 2.5, cy + 3.6);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

export type TarkovCanvasLayerOptions = L.LayerOptions & {
  tooltipClassName?: string;
  onHoverId?: (id: string | null) => void;
  onLootItemClick?: (
    itemId: string,
    types: readonly string[],
    handbookIds: readonly string[],
  ) => void;
  onPoiClick?: (kind: "switch" | "extract", id: string) => void;
  onBossLinkClick?: (bossSlug: string) => void;
  onLockLinkClick?: (keyId: string) => void;
  onOffFloorClick?: (marker: TarkovCanvasMarker) => void;
  onToggleOutline?: (markerId: string) => void;
};

function loadCanvasIcon(url: string): Promise<HTMLImageElement | null> {
  const cached = ICON_CACHE.get(url);
  if (cached) return Promise.resolve(cached);
  if (ICON_FAILED.has(url)) return Promise.resolve(null);
  const pending = ICON_LOADING.get(url);
  if (pending) return pending;
  const task = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.onload = () => {
      ICON_CACHE.set(url, img);
      ICON_LOADING.delete(url);
      resolve(img);
    };
    img.onerror = () => {
      ICON_FAILED.add(url);
      ICON_LOADING.delete(url);
      resolve(null);
    };
    img.src = url;
  });
  ICON_LOADING.set(url, task);
  return task;
}

function isLeafletViewReady(map: L.Map): boolean {
  return Boolean((map as unknown as { _loaded?: boolean })._loaded);
}

function eventFromDomTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      ".leaflet-marker-pane, .leaflet-control, .leaflet-popup-pane, .leaflet-tooltip-pane",
    ),
  );
}

function applyCanvasTooltipSide(tooltip: L.Tooltip, side: TarkovMapTooltipSide, pad: number) {
  tooltip.options.direction = side;
  tooltip.options.offset = L.point(0, side === "top" ? -Math.abs(pad) : Math.abs(pad));
}

export class TarkovMapCanvasMarkerLayer extends L.Layer {
  declare options: TarkovCanvasLayerOptions;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private hoverCanvas: HTMLCanvasElement | null = null;
  private hoverCtx: CanvasRenderingContext2D | null = null;
  private markers: TarkovCanvasMarker[] = [];
  private highlightIds: ReadonlySet<string> | null = null;
  private hits: TarkovCanvasIconHit[] = [];
  private hitById = new Map<string, TarkovCanvasIconHit>();
  private hitGrid: CanvasIconSpatialGrid<TarkovCanvasIconHit> = {
    cellSize: 48,
    cells: new Map(),
  };
  private origin = { x: 0, y: 0 };
  private viewRect = { left: 0, top: 0, right: 0, bottom: 0 };
  private tooltip: L.Tooltip | null = null;
  private hoverId: string | null = null;
  private hoverHit: TarkovCanvasIconHit | null = null;
  private pinnedHitId: string | null = null;
  private activeLootLimit = LOOT_LOOSE_PAGE_SIZE;
  private hoverPad = 12;
  private hideTimer = 0;
  private hoveredLootChip: HTMLElement | null = null;
  private interactive = true;
  private panning = false;
  private redrawTimer = 0;
  private moveRafId = 0;
  private pendingMoveEvent: MouseEvent | null = null;

  constructor(options?: TarkovCanvasLayerOptions) {
    super();
    L.Util.setOptions(this, {
      pane: ICON_CANVAS_PANE,
      tooltipClassName: "",
      ...options,
    });
  }

  beforeAdd(map: L.Map): this {
    if (!map.getPane(ICON_CANVAS_PANE)) {
      const pane = map.createPane(ICON_CANVAS_PANE);
      pane.style.zIndex = ICON_CANVAS_Z_INDEX;
      pane.style.pointerEvents = "none";
    }
    return this;
  }

  onAdd(map: L.Map): this {
    const pane = this.getPane(ICON_CANVAS_PANE);
    if (!pane) return this;
    const canvas = L.DomUtil.create("canvas", "tarkov-icon-canvas", pane) as HTMLCanvasElement;
    canvas.style.position = "absolute";
    canvas.style.pointerEvents = "none";
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    const hoverCanvas = L.DomUtil.create(
      "canvas",
      "tarkov-icon-hover-canvas",
      pane,
    ) as HTMLCanvasElement;
    hoverCanvas.style.position = "absolute";
    hoverCanvas.style.pointerEvents = "none";
    this.hoverCanvas = hoverCanvas;
    this.hoverCtx = hoverCanvas.getContext("2d");
    const extra = (this.options.tooltipClassName || "").trim();
    this.tooltip = L.tooltip({
      direction: "top",
      opacity: 0.96,
      interactive: true,
      className: extra ? `${extra} ${TARKOV_MAP_TIP_SPAWN}` : TARKOV_MAP_TIP_SPAWN,
      offset: [0, -12],
    });
    this.resetView();
    map.getContainer().addEventListener("mousemove", this.onDomMove);
    map.getContainer().addEventListener("mouseleave", this.onDomLeave);
    map.getContainer().addEventListener("click", this.onDomClick, true);
    window.addEventListener("keydown", this.onKeyDown);
    return this;
  }

  onRemove(map: L.Map): this {
    window.clearTimeout(this.redrawTimer);
    this.cancelMoveRaf();
    this.cancelHide();
    map.getContainer().removeEventListener("mousemove", this.onDomMove);
    map.getContainer().removeEventListener("mouseleave", this.onDomLeave);
    map.getContainer().removeEventListener("click", this.onDomClick, true);
    window.removeEventListener("keydown", this.onKeyDown);
    this.clearHover();
    this.tooltip = null;
    this.canvas?.remove();
    this.canvas = null;
    this.ctx = null;
    this.hoverCanvas?.remove();
    this.hoverCanvas = null;
    this.hoverCtx = null;
    this.hits = [];
    this.hitById.clear();
    this.hitGrid.cells.clear();
    return this;
  }

  getEvents(): { [name: string]: (event: L.LeafletEvent) => void } {
    return {
      moveend: this.resetView,
      zoomend: this.resetView,
      resize: this.resetView,
      viewreset: this.resetView,
      dragstart: this.onDragStart,
      dragend: this.onDragEnd,
      tooltipopen: this.onMapTooltipOpen,
    };
  }

  setMarkers(markers: readonly TarkovCanvasMarker[]): this {
    this.markers = sortCanvasMarkersByZ(markers);
    void this.preloadIcons();
    this.resetView();
    if (this.pinnedHitId) {
      const updated = this.hitById.get(this.pinnedHitId);
      if (updated) {
        this.hoverHit = updated;
        this.setHover(updated);
      } else {
        this.clearHover();
      }
    }
    return this;
  }

  /** 按标点 ID 固定并弹出气泡（供开关/撤离点 POI 跳转或搜索定位后即时打开详情）。 */
  openMarkerById(id: string): boolean {
    const map = this._map;
    if (!map || !isLeafletViewReady(map)) return false;
    let hit = this.hitById.get(id) ?? null;
    if (!hit) {
      const marker = this.markers.find((row) => row.id === id);
      if (!marker) return false;
      const layerPt = map.latLngToLayerPoint(L.latLng(pos({ x: marker.x, z: marker.z })));
      const rect = canvasIconScreenRect(layerPt, marker.iconSize, marker.iconAnchor);
      hit = {
        id: marker.id,
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        zIndex: marker.zIndex ?? 0,
        marker,
      };
    }
    this.pinnedHitId = hit.id;
    this.cancelHide();
    this.setHover(hit);
    return true;
  }

  setInteractive(on: boolean): this {
    this.interactive = on;
    if (!on) this.clearHover();
    return this;
  }

  /** 独立更新搜索高亮标点集合并重绘 Canvas，避免重建整批标点与 tooltip HTML。 */
  setHighlightIds(ids: ReadonlySet<string> | null): this {
    const next = ids && ids.size > 0 ? ids : null;
    if (this.highlightIds === next) return this;
    if (this.highlightIds && next && this.highlightIds.size === next.size) {
      let same = true;
      for (const id of next) {
        if (!this.highlightIds.has(id)) {
          same = false;
          break;
        }
      }
      if (same) return this;
    }
    this.highlightIds = next;
    this.paint();
    return this;
  }

  private preloadIcons = async () => {
    const urls = uniqueCanvasIconUrls(this.markers);
    if (!urls.length) return;
    const pending = urls.filter((url) => !ICON_CACHE.has(url) && !ICON_FAILED.has(url));
    if (!pending.length) return;
    await Promise.all(pending.map((url) => loadCanvasIcon(url)));
    this.scheduleRedraw();
  };

  private scheduleRedraw = () => {
    window.clearTimeout(this.redrawTimer);
    this.redrawTimer = window.setTimeout(() => this.paint(), 0);
  };

  private resetView = () => {
    const map = this._map;
    const canvas = this.canvas;
    if (!map || !canvas || !isLeafletViewReady(map)) return;
    const size = map.getSize();
    const view = canvasIconViewSize(size, ICON_CANVAS_PADDING);
    const min = map.containerPointToLayerPoint(L.point(-view.padX, -view.padY)).round();
    this.origin = { x: min.x, y: min.y };
    this.viewRect = {
      left: min.x,
      top: min.y,
      right: min.x + view.width,
      bottom: min.y + view.height,
    };
    const cssW = Math.max(1, Math.round(view.width));
    const cssH = Math.max(1, Math.round(view.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const target of [
      { el: canvas, context: this.ctx },
      { el: this.hoverCanvas, context: this.hoverCtx },
    ]) {
      if (!target.el) continue;
      target.el.style.width = `${cssW}px`;
      target.el.style.height = `${cssH}px`;
      target.el.width = Math.max(1, Math.round(cssW * dpr));
      target.el.height = Math.max(1, Math.round(cssH * dpr));
      target.context?.setTransform(dpr, 0, 0, dpr, 0, 0);
      L.DomUtil.setPosition(target.el, min);
    }
    this.paint();
  };

  private paint = () => {
    const map = this._map;
    const ctx = this.ctx;
    const canvas = this.canvas;
    if (!map || !ctx || !canvas || !isLeafletViewReady(map)) return;
    const cssW = canvas.clientWidth || 1;
    const cssH = canvas.clientHeight || 1;
    ctx.clearRect(0, 0, cssW, cssH);
    this.hits = [];
    this.hitById.clear();
    const highlightedStatic: Array<{
      marker: TarkovCanvasMarker;
      rect: { left: number; top: number; right: number; bottom: number };
    }> = [];
    for (const marker of this.markers) {
      const layerPt = map.latLngToLayerPoint(L.latLng(pos({ x: marker.x, z: marker.z })));
      const rect = canvasIconScreenRect(layerPt, marker.iconSize, marker.iconAnchor);
      if (!rectsOverlap(rect, this.viewRect)) continue;
      const isHighlighted = Boolean(marker.highlight || this.highlightIds?.has(marker.id));
      const hit: TarkovCanvasIconHit = {
        id: marker.id,
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        zIndex: (marker.zIndex ?? 0) + (isHighlighted ? 120 : 0),
        marker,
      };
      this.hits.push(hit);
      this.hitById.set(marker.id, hit);
      if (isHighlighted) {
        highlightedStatic.push({ marker, rect });
        continue;
      }
      this.drawIcon(ctx, marker, rect);
    }
    for (const item of highlightedStatic) {
      this.drawIcon(ctx, item.marker, item.rect, true);
    }
    this.hitGrid = buildCanvasIconGrid(this.hits);
    this.paintHover();
  };

  private paintHover = () => {
    const hoverCtx = this.hoverCtx;
    const hoverCanvas = this.hoverCanvas;
    if (!hoverCtx || !hoverCanvas) return;
    const cssW = hoverCanvas.clientWidth || 1;
    const cssH = hoverCanvas.clientHeight || 1;
    hoverCtx.clearRect(0, 0, cssW, cssH);
    if (!this.hoverId) return;
    const active = this.hitById.get(this.hoverId) ?? this.hoverHit;
    if (!active) return;
    this.drawIcon(hoverCtx, active.marker, active, true);
  };

  private resolveFallbackIcon(marker: TarkovCanvasMarker): HTMLImageElement | undefined {
    const candidates = [marker.fallbackIconUrl, ...(marker.fallbackIconUrls || [])];
    for (const raw of candidates) {
      const url = (raw || "").trim();
      if (!url) continue;
      const hit = ICON_CACHE.get(url);
      if (hit && hit.naturalWidth > 0) return hit;
    }
    return undefined;
  }

  private drawIcon(
    ctx: CanvasRenderingContext2D,
    marker: TarkovCanvasMarker,
    rect: { left: number; top: number; right: number; bottom: number },
    highlight = false,
  ) {
    const primaryImg = ICON_CACHE.get(marker.iconUrl);
    const usingPrimary = Boolean(primaryImg && primaryImg.naturalWidth > 0);
    const fallbackImg = usingPrimary ? undefined : this.resolveFallbackIcon(marker);
    const at = layerPointToCanvasPoint({ x: rect.left, y: rect.top }, this.origin);
    const w = marker.iconSize[0];
    const h = marker.iconSize[1];
    const alpha = highlight ? 1 : canvasMarkerDrawOpacity(marker.opacity);
    ctx.save();
    if (alpha < 1) ctx.globalAlpha = alpha;
    if (marker.avatarRingColor && usingPrimary && primaryImg) {
      const cx = at.x + w / 2;
      const cy = at.y + h / 2;
      const radius = Math.max(6, Math.min(w, h) / 2 - 1.5);
      if (highlight) {
        ctx.beginPath();
        ctx.arc(cx, cy, radius + 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = "#e8c36a";
        ctx.lineWidth = 2.4;
        ctx.stroke();
      }
      ctx.save();
      ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
      ctx.shadowBlur = 4;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fillStyle = "#151714";
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(1, radius - 0.5), 0, Math.PI * 2);
      ctx.clip();
      const iw = primaryImg.naturalWidth || w;
      const ih = primaryImg.naturalHeight || h;
      const diameter = radius * 2;
      const scale = Math.max(diameter / iw, diameter / ih);
      const dw = iw * scale;
      const dh = ih * scale;
      const dx = cx - dw / 2;
      const dy = cy - dh * 0.46;
      ctx.drawImage(primaryImg, dx, dy, dw, dh);
      ctx.restore();

      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.strokeStyle = marker.avatarRingColor;
      ctx.lineWidth = highlight ? 2.6 : 2.1;
      ctx.stroke();
      if (marker.badge) drawMarkerBadge(ctx, at.x, at.y, w, h, marker.badge);
      ctx.restore();
      return;
    }
    const img = usingPrimary ? primaryImg : fallbackImg;
    if (highlight) {
      const cx = at.x + w / 2;
      const cy = at.y + h / 2;
      const r = Math.max(w, h) / 2 + 5;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = "#e8c36a";
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    if (img) {
      const box =
        usingPrimary && marker.iconFit === "contain"
          ? canvasContainedIconRect(at.x, at.y, w, h, img.naturalWidth, img.naturalHeight)
          : { x: at.x, y: at.y, width: w, height: h };
      if (usingPrimary && marker.iconOutline) {
        ctx.save();
        if (alpha >= 0.99) {
          ctx.shadowColor = "rgba(0, 0, 0, 0.78)";
          ctx.shadowBlur = 4;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = 1;
          ctx.drawImage(img, box.x, box.y, box.width, box.height);
        }
        ctx.shadowColor = "rgba(255, 255, 255, 0.92)";
        ctx.shadowBlur = 1.6;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
        ctx.drawImage(img, box.x, box.y, box.width, box.height);
        ctx.restore();
      } else {
        ctx.drawImage(img, box.x, box.y, box.width, box.height);
      }
    }
    if (marker.badge) drawMarkerBadge(ctx, at.x, at.y, w, h, marker.badge);
    ctx.restore();
  }

  private hitFromMouse(event: MouseEvent): TarkovCanvasIconHit | null {
    const map = this._map;
    if (!map || !isLeafletViewReady(map)) return null;
    return queryCanvasIconGrid(this.hitGrid, map.mouseEventToLayerPoint(event));
  }

  private cancelMoveRaf() {
    if (this.moveRafId) {
      window.cancelAnimationFrame(this.moveRafId);
      this.moveRafId = 0;
    }
    this.pendingMoveEvent = null;
  }

  private onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || isTypingTarget(event.target)) return;
    if (event.key === "Escape" && this.pinnedHitId) {
      this.clearHover();
    }
  };

  private onDragStart = () => {
    this.panning = true;
    this.cancelMoveRaf();
    this.clearHover();
  };

  private onDragEnd = () => {
    this.panning = false;
  };

  private isOverOwnTooltip(target: EventTarget | null): boolean {
    const el = this.tooltip?.getElement();
    return Boolean(el && target instanceof Node && el.contains(target));
  }

  private cancelHide() {
    if (!this.hideTimer) return;
    window.clearTimeout(this.hideTimer);
    this.hideTimer = 0;
  }

  private scheduleHide() {
    if (this.pinnedHitId) return;
    if (!this.hoverId && !this.tooltip?.isOpen()) return;
    this.cancelHide();
    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = 0;
      if (this.pinnedHitId) return;
      this.clearHover();
    }, CANVAS_TOOLTIP_HIDE_MS);
  }

  private onDomMove = (event: MouseEvent) => {
    if (!this.interactive || !this._map || this.panning) return;
    this.pendingMoveEvent = event;
    if (this.moveRafId) return;
    this.moveRafId = window.requestAnimationFrame(this.flushDomMove);
  };

  private flushDomMove = () => {
    this.moveRafId = 0;
    const event = this.pendingMoveEvent;
    this.pendingMoveEvent = null;
    if (!event || !this.interactive || !this._map || this.panning) return;
    if (this.pinnedHitId) {
      this.cancelHide();
      return;
    }
    if (this.isOverOwnTooltip(event.target)) {
      this.cancelHide();
      return;
    }
    if (eventFromDomTarget(event.target)) {
      this.cancelHide();
      this.clearHover();
      return;
    }
    const hit = this.hitFromMouse(event);
    if (hit) {
      this.cancelHide();
      this.setHover(hit);
      return;
    }
    this.scheduleHide();
  };

  private onDomLeave = () => {
    this.cancelMoveRaf();
    if (this.pinnedHitId) return;
    this.cancelHide();
    this.clearHover();
  };

  private handleLootMoreClick(event: MouseEvent): boolean {
    if (!(event.target instanceof Element)) return false;
    const btn = event.target.closest(`[${TARKOV_LOOT_MORE_ATTR}]`);
    if (!(btn instanceof HTMLElement)) return false;
    const mode = btn.getAttribute(TARKOV_LOOT_MORE_ATTR);
    const active = this.hoverHit;
    if (!active?.marker.renderTooltipHtml || !this.tooltip) return false;
    markCanvasMarkerEvent(event);
    event.preventDefault();
    event.stopPropagation();
    const total = active.marker.tooltipTotalItems ?? Infinity;
    this.activeLootLimit =
      mode === "all" ? total : Math.min(total, this.activeLootLimit + LOOT_LOOSE_PAGE_SIZE);
    this.pinnedHitId = active.id;
    this.cancelHide();
    this.tooltip.setContent(active.marker.renderTooltipHtml(this.activeLootLimit));
    this.tooltip.update();
    return true;
  }

  private onDomClick = (event: MouseEvent) => {
    if (!this.interactive || !this._map || this.panning) return;
    if (this.isOverOwnTooltip(event.target)) {
      if (this.handleLootMoreClick(event)) return;
      if (this.handleLootItemClick(event)) return;
      if (this.handlePoiLinkClick(event)) return;
      if (this.handleBossLinkClick(event)) return;
      if (this.handleLockLinkClick(event)) return;
      markCanvasMarkerEvent(event);
      event.stopPropagation();
      return;
    }
    if (eventFromDomTarget(event.target)) {
      if (this.pinnedHitId) this.clearHover();
      return;
    }
    const hit = this.hitFromMouse(event);
    if (!hit) {
      if (this.pinnedHitId) this.clearHover();
      return;
    }
    markCanvasMarkerEvent(event);
    event.preventDefault();
    event.stopPropagation();
    // 对齐 tarkov.dev activateMarkerLayer：点击非当前楼层标点时先自动切到该标点所在楼层
    if (hit.marker.onFloor === false && this.options.onOffFloorClick) {
      if (hit.id.startsWith("hazard:")) {
        this.options.onToggleOutline?.(hit.id);
      }
      this.pinnedHitId = hit.id;
      this.cancelHide();
      this.setHover(hit);
      this.options.onOffFloorClick(hit.marker);
      return;
    }
    if (hit.id.startsWith("hazard:")) {
      this.options.onToggleOutline?.(hit.id);
    }
    if (hit.marker.onClick) {
      this.clearHover();
      hit.marker.onClick();
      return;
    }
    // 无跳转动作的 Canvas 标点（Boss / 刷点 / 容器 / 开关 / 危险区 / 挂锁 / 多物品散落物）：
    // 点击弹出并固定 tooltip，再次点击或点空白关闭。
    if (this.pinnedHitId === hit.id && this.tooltip?.isOpen()) {
      this.clearHover();
      return;
    }
    this.pinnedHitId = hit.id;
    this.cancelHide();
    this.setHover(hit);
  };

  private handlePoiLinkClick(event: MouseEvent): boolean {
    if (!(event.target instanceof Element)) return false;
    const btn = event.target.closest("[data-tarkov-poi-id]");
    if (!(btn instanceof HTMLElement)) return false;
    const id = (btn.getAttribute("data-tarkov-poi-id") || "").trim();
    const kind = btn.getAttribute("data-tarkov-poi-kind");
    if (!id || (kind !== "switch" && kind !== "extract") || !this.options.onPoiClick) {
      return false;
    }
    markCanvasMarkerEvent(event);
    event.preventDefault();
    event.stopPropagation();
    this.clearHover();
    this.options.onPoiClick(kind, id);
    return true;
  }

  private handleBossLinkClick(event: MouseEvent): boolean {
    if (!(event.target instanceof Element)) return false;
    const link = event.target.closest("[data-tarkov-boss-slug]");
    if (!(link instanceof HTMLElement)) return false;
    const slug = (link.getAttribute("data-tarkov-boss-slug") || "").trim();
    if (!slug || !this.options.onBossLinkClick) return false;
    markCanvasMarkerEvent(event);
    event.preventDefault();
    event.stopPropagation();
    this.clearHover();
    this.options.onBossLinkClick(slug);
    return true;
  }

  private handleLockLinkClick(event: MouseEvent): boolean {
    if (!(event.target instanceof Element)) return false;
    const link = event.target.closest("[data-tarkov-lock-key]");
    if (!(link instanceof HTMLElement)) return false;
    const keyId = (link.getAttribute("data-tarkov-lock-key") || "").trim();
    if (!keyId || !this.options.onLockLinkClick) return false;
    markCanvasMarkerEvent(event);
    event.preventDefault();
    event.stopPropagation();
    this.clearHover();
    this.options.onLockLinkClick(keyId);
    return true;
  }

  private handleLootItemClick(event: MouseEvent): boolean {
    if (!(event.target instanceof Element)) return false;
    const chip = event.target.closest("[data-tarkov-loot-item]");
    if (!(chip instanceof HTMLElement)) return false;
    const item = lootItemFromChip(chip);
    if (!item || !this.options.onLootItemClick) return false;
    markCanvasMarkerEvent(event);
    event.preventDefault();
    event.stopPropagation();
    this.options.onLootItemClick(item.id, item.types, item.handbookIds);
    return true;
  }

  private onMapTooltipOpen = () => {
    if (!this.tooltip?.isOpen() || !this.hoverId) return;
    const hoverId = this.hoverId;
    const pad = this.hoverPad;
    window.requestAnimationFrame(() => this.avoidQuestOverlap(hoverId, pad));
  };

  private setHover(hit: TarkovCanvasIconHit | null) {
    const map = this._map;
    const nextId = hit?.id ?? null;
    const idChanged = nextId !== this.hoverId;
    if (idChanged) {
      this.hoverId = nextId;
      this.hoverHit = hit;
      this.activeLootLimit = LOOT_LOOSE_PAGE_SIZE;
      this.paintHover();
      this.options.onHoverId?.(nextId);
    } else if (hit) {
      this.hoverHit = hit;
    }
    if (!map) return;
    L.DomUtil[hit ? "addClass" : "removeClass"](map.getContainer(), "tarkov-canvas-hit");
    if (!hit || !this.tooltip) {
      this.hideTooltip();
      return;
    }
    const latlng = L.latLng(pos({ x: hit.marker.x, z: hit.marker.z }));
    const pad = Math.max(8, hit.marker.iconAnchor[1] || 12);
    this.hoverPad = pad;
    const html = hit.marker.renderTooltipHtml
      ? hit.marker.renderTooltipHtml(this.activeLootLimit)
      : hit.marker.tooltipHtml;
    if (idChanged || !this.tooltip.isOpen()) {
      const point = map.latLngToContainerPoint(latlng);
      const side = pickTooltipVerticalSide({
        pointY: point.y,
        mapHeight: map.getSize().y,
        tooltipHeight: estimatedCanvasTooltipHeight(html),
      });
      applyCanvasTooltipSide(this.tooltip, side, pad);
    }
    this.tooltip.setContent(html);
    this.tooltip.setLatLng(latlng);
    if (!this.tooltip.isOpen()) map.openTooltip(this.tooltip);
    else if (idChanged) this.tooltip.update();
    this.bindTooltipStay();
    if (idChanged) {
      const hoverId = hit.id;
      window.requestAnimationFrame(() => this.avoidQuestOverlap(hoverId, pad));
    }
  }

  private bindTooltipStay() {
    const el = this.tooltip?.getElement();
    if (!el || el.dataset.zhangeStay === "1") return;
    el.dataset.zhangeStay = "1";
    el.addEventListener("mouseenter", this.onTooltipEnter);
    el.addEventListener("mouseleave", this.onTooltipLeave);
    el.addEventListener("mouseover", this.onTooltipItemOver);
  }

  private onTooltipEnter = () => {
    this.cancelHide();
  };

  private onTooltipLeave = () => {
    this.hoveredLootChip = null;
    this.scheduleHide();
  };

  private onTooltipItemOver = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    const chip = event.target.closest("[data-tarkov-loot-chip]");
    if (!(chip instanceof HTMLElement) || this.hoveredLootChip === chip) return;
    this.hoveredLootChip = chip;
    // 可滚动长列表：更新底部预览栏，避免卡片被滚动容器裁切
    const preview = this.tooltip?.getElement()?.querySelector("[data-tarkov-loot-preview]");
    if (preview instanceof HTMLElement) {
      const label = chip.getAttribute("data-loot-label") || "";
      const meta = chip.getAttribute("data-loot-meta") || "";
      preview.textContent = meta ? `${label} · ${meta}` : label || "悬停或点击图标查看详情";
    }
    const card = chip.querySelector("[role='tooltip']");
    const wrap = this._map?.getContainer();
    if (!(card instanceof HTMLElement) || !wrap) return;
    const cardImg = card.querySelector("img[data-card-src]");
    if (cardImg instanceof HTMLImageElement && !cardImg.getAttribute("src")) {
      const src = cardImg.getAttribute("data-card-src");
      if (src) cardImg.src = src;
    }
    chip.removeAttribute("data-flip-x");
    chip.removeAttribute("data-flip-y");
    window.requestAnimationFrame(() => {
      if (this.hoveredLootChip !== chip || !chip.isConnected) return;
      const next = lootDetailCardOverflowFlip(
        card.getBoundingClientRect(),
        wrap.getBoundingClientRect(),
      );
      if (next.flipX) chip.setAttribute("data-flip-x", "1");
      if (next.flipY) chip.setAttribute("data-flip-y", "1");
    });
  };

  private avoidQuestOverlap(hoverId: string, pad: number) {
    const map = this._map;
    const tooltip = this.tooltip;
    if (!map || !tooltip || this.hoverId !== hoverId || !tooltip.isOpen()) {
      return;
    }
    const el = tooltip.getElement();
    const latlng = tooltip.getLatLng();
    if (!el || !latlng) return;
    const box = el.getBoundingClientRect();
    const point = map.latLngToContainerPoint(latlng);
    const next = spawnTooltipSideAfterLayout({
      current: tooltipSideFromClassName(el.className) || "top",
      self: {
        left: box.left,
        top: box.top,
        right: box.right,
        bottom: box.bottom,
      },
      others: siblingMapTooltips(map.getPane("tooltipPane"), el),
      pointY: point.y,
      mapHeight: map.getSize().y,
      tooltipHeight: el.offsetHeight || 56,
    });
    const current = tooltipSideFromClassName(el.className) || "top";
    if (next === current) return;
    applyCanvasTooltipSide(tooltip, next, pad);
    tooltip.update();
  }

  private clearHover() {
    const map = this._map;
    this.pinnedHitId = null;
    this.hoverHit = null;
    this.hoveredLootChip = null;
    if (this.hoverId) {
      this.hoverId = null;
      this.paintHover();
      this.options.onHoverId?.(null);
    }
    if (map) L.DomUtil.removeClass(map.getContainer(), "tarkov-canvas-hit");
    this.hideTooltip();
  }

  private hideTooltip() {
    this.cancelHide();
    const map = this._map;
    const tooltip = this.tooltip;
    if (!map || !tooltip || !tooltip.isOpen()) return;
    map.closeTooltip(tooltip);
  }
}
