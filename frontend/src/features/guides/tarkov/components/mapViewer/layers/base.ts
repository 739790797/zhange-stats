/** 底图：SVG / 瓦片挂载、楼层 class 切换、平移缩放护栏与缩放控件。 */

import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { fetchTarkovMapSvg } from "@/features/guides/tarkov/api/guidesApi";
import {
  getBounds,
  isTileWithinPixelBounds,
  isValidTilePyramidCoord,
} from "@/features/guides/tarkov/components/mapViewer/tarkovMapCrs";
import {
  mapBaseOffLevel,
  svgFloorGroupClasses,
} from "@/features/guides/tarkov/model/tarkovMapFloors";
import {
  svgFallbackUrl,
  type TarkovDevFloorLayer,
  type TarkovDevMapLayer,
} from "@/features/guides/tarkov/model/tarkovMapImages";
import { sanitizeTarkovMapSvg } from "@/features/guides/tarkov/model/tarkovMapSvg";
import {
  svgBasemapZoomLimit,
  svgOverlayScale,
} from "@/features/guides/tarkov/model/tarkovMapSvgOverlay";
import styles from "../../TarkovMapViewer.module.css";
import { type MapRuntime, SVG_BASE_PANE } from "../runtime";

export function floorLayerSupportsStyle(
  layer: Pick<TarkovDevFloorLayer, "svgLayer" | "tilePath">,
  style: "svg" | "tile",
  canSvg = true,
  canTile = true,
): boolean {
  if (style === "svg") return canSvg && Boolean(layer.svgLayer);
  return canTile && Boolean(layer.tilePath);
}

export function floorLayerUnavailableReason(
  layer: Pick<TarkovDevFloorLayer, "svgLayer" | "tilePath">,
  style: "svg" | "tile",
  canSvg = true,
  canTile = true,
): string {
  if (floorLayerSupportsStyle(layer, style, canSvg, canTile)) return "";
  if (style === "svg") {
    return floorLayerSupportsStyle(layer, "tile", canSvg, canTile)
      ? "当前抽象图无该楼层，可切回卫星图"
      : "当前底图无该楼层资源";
  }
  return floorLayerSupportsStyle(layer, "svg", canSvg, canTile)
    ? "当前卫星图无该楼层，可切回抽象图"
    : "当前底图无该楼层资源";
}

/** 自动定位目标楼层时，若当前样式缺该层而另一样式有，仅返回临时样式，不写回长期偏好。 */
export function resolveTempStyleForFloor(
  preferredStyle: "svg" | "tile",
  floorName: string,
  floors: readonly TarkovDevFloorLayer[],
  canSvg: boolean,
  canTile: boolean,
): "svg" | "tile" | null {
  if (!floorName) return null;
  const target = floors.find((item) => item.name === floorName);
  if (!target) return null;
  if (floorLayerSupportsStyle(target, preferredStyle, canSvg, canTile)) return null;
  const alternate = preferredStyle === "svg" ? "tile" : "svg";
  return floorLayerSupportsStyle(target, alternate, canSvg, canTile) ? alternate : null;
}

export function resolveEffectiveFloorForStyle(
  floorName: string,
  style: "svg" | "tile",
  floors: readonly TarkovDevFloorLayer[],
  canSvg: boolean,
  canTile: boolean,
): string {
  if (!floorName) return "";
  const target = floors.find((item) => item.name === floorName);
  if (!target) return "";
  return floorLayerSupportsStyle(target, style, canSvg, canTile) ? floorName : "";
}

export function setSvgFloor(
  root: SVGSVGElement | undefined,
  baseId: string,
  floorId: string,
  keepBaseOpaque = false,
) {
  const inner = root?.children[0];
  if (!root || !inner) return;
  root.classList.toggle("off-level", mapBaseOffLevel(floorId, keepBaseOpaque));
  for (const child of Array.from(inner.children)) {
    if (child.nodeName.toLowerCase() !== "g") continue;
    const group = child as SVGGElement;
    if (!group.id) continue;
    const flags = svgFloorGroupClasses(
      { id: group.id, keepWithGroup: group.dataset.keepWithGroup },
      baseId,
      floorId,
    );
    group.classList.toggle("base-layer", flags["base-layer"]);
    group.classList.toggle("overlay-layer", flags["overlay-layer"]);
    group.classList.toggle("hidden-layer", flags["hidden-layer"]);
  }
}

type TileLayerWithInternals = L.TileLayer & {
  _map?: L.Map;
  _isValidTile: (coords: L.Coords) => boolean;
};

/**
 * 受控瓦片层：L.CRS.Simple 的 infinite=true 不会检查 _globalTileRange，
 * 直接覆盖 _isValidTile 拦截负索引与 >= 2^z 越界瓦片，消除上游 404/ERR_BLOCKED_BY_ORB 噪音。
 */
class BoundedTarkovTileLayer extends L.TileLayer {
  _isValidTile(coords: L.Coords): boolean {
    if (!isValidTilePyramidCoord(coords)) return false;
    const map = (this as unknown as TileLayerWithInternals)._map;
    const crs = map?.options.crs;
    const rawBounds = this.options.bounds;
    const bounds =
      rawBounds instanceof L.LatLngBounds
        ? rawBounds
        : rawBounds
          ? L.latLngBounds(rawBounds)
          : undefined;
    if (crs) {
      const tileSize = this.getTileSize().x;
      if (!isTileWithinPixelBounds(coords, crs, tileSize, bounds)) return false;
    }
    return (L.TileLayer.prototype as unknown as TileLayerWithInternals)._isValidTile.call(
      this,
      coords,
    );
  }
}

export function createBoundedTileLayer(
  urlTemplate: string,
  options?: L.TileLayerOptions,
): L.TileLayer {
  return new BoundedTarkovTileLayer(urlTemplate, {
    noWrap: true,
    ...options,
  });
}

export function attachInteractiveTiles(
  runtime: MapRuntime,
  layer: TarkovDevMapLayer,
  bounds: L.LatLngBounds,
  maxZoom: number,
) {
  const tileSize = layer.tileSize || 256;
  if (!runtime.tileLayer && layer.tilePath) {
    runtime.tileLayer = createBoundedTileLayer(layer.tilePath, {
      tileSize,
      bounds,
      maxZoom,
      maxNativeZoom: layer.maxZoom ?? 5,
    });
  }
  for (const floorLayer of layer.layers || []) {
    if (!floorLayer.tilePath || runtime.floorTiles.has(floorLayer.name)) continue;
    runtime.floorTiles.set(
      floorLayer.name,
      createBoundedTileLayer(floorLayer.tilePath, {
        tileSize,
        bounds,
        maxZoom,
        maxNativeZoom: layer.maxZoom ?? 5,
      }),
    );
  }
}

const SVG_CAP_ATTR = "data-svg-cap";

type CappedSvgOverlay = L.SVGOverlay & {
  _map?: L.Map;
  _reset: (this: CappedSvgOverlay) => void;
  _animateZoom: (this: CappedSvgOverlay, event: L.ZoomAnimEvent) => void;
};

type ZoomBoundsMap = L.Map & {
  _latLngBoundsToNewLayerBounds: (
    bounds: L.LatLngBounds,
    zoom: number,
    center: L.LatLng,
  ) => L.Bounds;
};

/** 抽象图挂上之后把最大缩放收到安全范围内；切回瓦片时还原。 */
export function applyBasemapZoomCap(
  map: L.Map,
  bounds: L.LatLngBounds,
  tileMaxZoom: number,
  svg: boolean,
) {
  const minZoom = map.getMinZoom();
  let limit = tileMaxZoom;
  if (svg) {
    const nw = map.project(bounds.getNorthWest(), 0);
    const se = map.project(bounds.getSouthEast(), 0);
    limit = svgBasemapZoomLimit(Math.abs(se.x - nw.x), Math.abs(se.y - nw.y), tileMaxZoom, minZoom);
  }
  if (Math.abs(map.getMaxZoom() - limit) > 1e-6) map.setMaxZoom(limit);
  if (map.getZoom() > limit + 1e-6) map.setZoom(limit, { animate: false });
}

function capSvgOverlayElement(overlay: CappedSvgOverlay) {
  const map = overlay._map;
  const el = overlay.getElement();
  if (!map || !el) return;
  const box = overlay.getBounds();
  const px = L.bounds(
    map.latLngToLayerPoint(box.getNorthWest()),
    map.latLngToLayerPoint(box.getSouthEast()),
  );
  const size = px.getSize();
  const min = px.min;
  if (!min) return;
  const factor = svgOverlayScale(size.x, size.y);
  el.style.transformOrigin = "0 0";
  if (factor <= 1) {
    el.removeAttribute(SVG_CAP_ATTR);
    return;
  }
  el.setAttribute(SVG_CAP_ATTR, String(factor));
  el.style.width = `${size.x / factor}px`;
  el.style.height = `${size.y / factor}px`;
  el.style.transform = `translate3d(${min.x}px,${min.y}px,0) scale(${factor})`;
}

/** Leaflet 会把 SVG 元素设成整张图的像素尺寸；超过上限就缩小再 scale，避免铺出几十万像素的层。 */
function installSvgOverlayCap(overlay: L.SVGOverlay) {
  const layer = overlay as CappedSvgOverlay;
  const originalReset = layer._reset;
  layer._reset = function cappedReset() {
    originalReset.call(this);
    capSvgOverlayElement(this);
  };
  const originalAnim = layer._animateZoom;
  layer._animateZoom = function cappedAnim(event) {
    originalAnim.call(this, event);
    const el = this.getElement();
    const factor = Number(el?.getAttribute(SVG_CAP_ATTR) || "1");
    const map = this._map as ZoomBoundsMap | undefined;
    if (!el || !map || !(factor > 1)) return;
    const zoomScale = map.getZoomScale(event.zoom);
    const offset = map._latLngBoundsToNewLayerBounds(
      this.getBounds(),
      event.zoom,
      event.center,
    ).min;
    if (!offset) return;
    el.style.transformOrigin = "0 0";
    el.style.transform = `translate3d(${offset.x}px,${offset.y}px,0) scale(${zoomScale * factor})`;
  };
}

const MAP_SVG_FETCH_TIMEOUT_MS = 15_000;
const MAP_SVG_MAX_CHARS = 12 * 1024 * 1024;
const ALLOWED_EXTERNAL_SVG_HOSTS = new Set(["assets.tarkov.dev"]);

function isAllowedExternalSvgUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && ALLOWED_EXTERNAL_SVG_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

export async function attachInteractiveSvg(
  runtime: MapRuntime,
  layer: TarkovDevMapLayer,
  bounds: L.LatLngBounds,
  signal?: AbortSignal,
) {
  if (runtime.svgOverlay || !layer.svgPath || signal?.aborted) return;
  const svg = await loadSvgElement(layer.svgPath, signal);
  if (signal?.aborted || runtime.svgOverlay) return;
  runtime.svgRoot = svg;
  setSvgFloor(svg, layer.svgLayer || "", "");
  const svgBounds = getBounds(layer.svgBounds) || bounds;
  runtime.svgOverlay = L.svgOverlay(svg, svgBounds, {
    pane: SVG_BASE_PANE,
    interactive: false,
  });
  installSvgOverlayCap(runtime.svgOverlay);
}

async function fetchExternalSvgText(url: string, signal?: AbortSignal): Promise<string | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), MAP_SVG_FETCH_TIMEOUT_MS);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener("abort", onParentAbort, { once: true });
  try {
    // 第三方 CDN 底图直连（不走站内 API client，不携带本站鉴权头）；失败后自动回退到站内 `/api/guides/tarkov/map-svg/` 代理。
    const res = await fetch(url, {
      signal: controller.signal,
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > MAP_SVG_MAX_CHARS) {
      throw new Error("SVG 地图体积超出上限");
    }
    return text;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener("abort", onParentAbort);
  }
}

async function loadSvgElement(svgPath: string, signal?: AbortSignal): Promise<SVGSVGElement> {
  const urls = [svgPath, svgFallbackUrl(svgPath)];
  let lastError: unknown;
  for (const url of urls) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      let text: string;
      if (url.startsWith("/api/guides/tarkov/map-svg/")) {
        const name = url.slice(url.lastIndexOf("/") + 1);
        text = await fetchTarkovMapSvg(decodeURIComponent(name), signal);
        if (text.length > MAP_SVG_MAX_CHARS) {
          throw new Error("SVG 地图体积超出上限");
        }
      } else {
        if (!isAllowedExternalSvgUrl(url)) continue;
        const fetched = await fetchExternalSvgText(url, signal);
        if (fetched == null) continue;
        text = fetched;
      }
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const holder = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      holder.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      holder.innerHTML = sanitizeTarkovMapSvg(text);
      const inner = holder.children[0];
      if (inner?.getAttribute("viewBox")) {
        holder.setAttribute("viewBox", inner.getAttribute("viewBox") || "");
      }
      return holder;
    } catch (exc) {
      if (signal?.aborted) throw exc;
      lastError = exc;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("无法加载 SVG 地图");
}

export function setSvgBakedTextHidden(root: SVGSVGElement | undefined, hidden: boolean) {
  if (!root) return;
  if (hidden) root.setAttribute("data-hide-baked-text", "1");
  else root.removeAttribute("data-hide-baked-text");
}

export function attachPanPerfGuards(map: L.Map, wrapEl: HTMLElement) {
  const closeMapTooltip = () => {
    /* 拖动中关掉气泡即可；Leaflet 在尚未 bind tooltip / 初次 fitBounds 时
       closeTooltip() 会读到 undefined.close，把整张底图初始化打崩。 */
    try {
      const tooltip = (map as unknown as { _tooltip?: { _close?: () => void } | null })._tooltip;
      if (tooltip && typeof tooltip._close === "function") {
        tooltip._close();
      }
    } catch {
      /* ignore */
    }
  };
  const setPanning = (on: boolean) => {
    wrapEl.classList.toggle(styles.isPanning, on);
    if (on) closeMapTooltip();
  };
  const setZooming = (on: boolean) => {
    wrapEl.classList.toggle(styles.isZooming, on);
    if (on) closeMapTooltip();
  };
  const onDragStart = () => setPanning(true);
  const onDragEnd = () => setPanning(false);
  const onZoomStart = () => {
    setPanning(true);
    setZooming(true);
  };
  const onZoomEnd = () => {
    setPanning(false);
    setZooming(false);
  };
  map.on("dragstart", onDragStart);
  map.on("zoomstart", onZoomStart);
  map.on("dragend", onDragEnd);
  map.on("zoomend", onZoomEnd);
  return () => {
    map.off("dragstart", onDragStart);
    map.off("zoomstart", onZoomStart);
    map.off("dragend", onDragEnd);
    map.off("zoomend", onZoomEnd);
    wrapEl.classList.remove(styles.isPanning);
    wrapEl.classList.remove(styles.isZooming);
  };
}

export function attachZoomControl(map: L.Map) {
  L.control
    .zoom({
      position: "bottomright",
      zoomInTitle: "放大",
      zoomOutTitle: "缩小",
    })
    .addTo(map);
}
