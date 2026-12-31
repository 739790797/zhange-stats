import {
  deriveInteractiveMapThumb,
  findInteractiveMap,
} from "@/features/guides/tarkov/model/tarkovMapImages";

const SLUG_ALIASES: Record<string, string> = {
  lab: "the-lab",
  streets: "streets-of-tarkov",
  labyrinth: "the-labyrinth",
  "factory-night": "night-factory",
};

const VARIANT_PARENT: Record<string, string> = {
  "night-factory": "factory",
  "the-lab-dark": "the-lab",
  "ground-zero-21": "ground-zero",
  "ground-zero-tutorial": "ground-zero",
};

/** 上游尚无 SVG 或瓦片底图的新地图 / 占位节点，显式返回空避免拼接 404 缩略图。 */
const NO_THUMB_SLUGS = new Set(["end-of-the-line", "openworld", "transits"]);

const STALE_TARKOV_DEV_THUMB =
  /(?:^https?:\/\/)?(?:www\.)?tarkov\.dev\/maps\/[^/?#]+_thumb\.jpg(?:\?.*)?$/i;

function canonicalMapSlug(slug: string): string {
  const raw = (slug || "").trim().toLowerCase();
  const key = SLUG_ALIASES[raw] || raw;
  return VARIANT_PARENT[key] || key;
}

/** tarkov.dev SPA 会把 /maps/*_thumb.jpg 回成 HTML，不能当缩略图。 */
export function isStaleTarkovDevMapThumb(url: string | null | undefined): boolean {
  return STALE_TARKOV_DEV_THUMB.test((url || "").trim());
}

/**
 * 地图缩略图单一事实源：直接从 `tarkov-dev-maps.json` 派生（svgPath 优先，无 SVG 时用主瓦片 0/0/0）。
 * 缺失底图配置的新地图或占位节点返回空串，由调用方回退到内置地图矢量图标。
 */
export function tarkovMapThumbUrl(slug: string, apiThumb?: string | null): string {
  const api = (apiThumb || "").trim();
  if (api && !isStaleTarkovDevMapThumb(api)) return api;
  const raw = (slug || "").trim().toLowerCase();
  const normalized = SLUG_ALIASES[raw] || raw;
  const parent = canonicalMapSlug(normalized);
  if (!parent || NO_THUMB_SLUGS.has(normalized) || NO_THUMB_SLUGS.has(parent)) return "";
  const interactive = findInteractiveMap(normalized, parent);
  return deriveInteractiveMapThumb(interactive);
}
