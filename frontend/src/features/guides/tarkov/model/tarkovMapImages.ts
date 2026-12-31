import rawMaps from "@/features/guides/tarkov/data/tarkov-dev-maps.json";

export type TarkovDevFloorLayer = {
  name: string;
  svgLayer?: string;
  tilePath?: string;
  show?: boolean;
  extents?: Array<{
    height: number[];
    bounds?: unknown[];
  }>;
};

export type TarkovDevLabel = {
  position: number[];
  text: string;
  rotation?: number;
  size?: number;
  top?: number;
  bottom?: number;
};

export type TarkovDevMapLayer = {
  key: string;
  projection: string;
  altMaps?: string[];
  tileSize?: number;
  minZoom?: number;
  maxZoom?: number;
  transform?: number[];
  coordinateRotation?: number;
  bounds?: number[][];
  svgBounds?: number[][];
  author?: string;
  authorLink?: string;
  svgPath?: string;
  svgLayer?: string;
  tilePath?: string;
  heightRange?: number[];
  layerLabel?: string;
  layers?: TarkovDevFloorLayer[];
  labels?: TarkovDevLabel[];
  normalizedName?: string;
};

export type TarkovDevMapGroup = {
  normalizedName: string;
  primaryPath?: string;
  maps: TarkovDevMapLayer[];
};

const MAP_GROUPS = rawMaps as TarkovDevMapGroup[];

const SLUG_ALIASES: Record<string, string> = {
  lab: "the-lab",
  "the-lab-dark": "the-lab",
  "laboratory-dark": "the-lab",
  "lab-dark": "the-lab",
  streets: "streets-of-tarkov",
  labyrinth: "the-labyrinth",
  "factory-night": "night-factory",
};

function resolveSlug(slug: string): string {
  const key = slug.trim().toLowerCase();
  return SLUG_ALIASES[key] || key;
}

const FLOOR_ZH: Record<string, string> = {
  "1st Floor": "1 层",
  "2nd Floor": "2 层",
  "3rd Floor": "3 层",
  "4th Floor": "4 层",
  "5th Floor": "5 层",
  Underground: "地下",
  "Second Level": "2 层",
  "Technical Level": "技术层",
  Technical: "技术层",
  Garage: "车库",
  Tunnels: "隧道",
  Bunkers: "地堡",
  Infirmary: "医务室",
  "Infirmary (0)": "医务室 (0)",
  Helipad: "停机坪",
  "Helipad (1)": "停机坪 (1)",
  "Gym/Canteen": "健身房 / 食堂",
  "Gym/Canteen (2)": "健身房 / 食堂 (2)",
  "Archives (3)": "档案室 (3)",
  "Conference Room (4)": "会议室 (4)",
  "Cabins (5)": "船舱 (5)",
  "Accommodation (lower)": "住宿（下层）",
  "Accommodation (mid)": "住宿（中层）",
  "Accommodation (upper)": "住宿（上层）",
  "Officers' Deck": "军官甲板",
  "Officers' Deck (6)": "军官甲板 (6)",
  "Stairs (blocked)": "楼梯（封死）",
  "Stairs (blocked) (7)": "楼梯（封死）(7)",
  Bridge: "舰桥",
  "Bridge (8)": "舰桥 (8)",
  "Bridge Roof": "舰桥顶",
  "Bridge Roof (9)": "舰桥顶 (9)",
  "Control Room": "控制室",
  "Engine Room": "轮机舱",
  "Engine Room (-3)": "轮机舱 (-3)",
  "Engine Room (upper)": "轮机舱（上层）",
  "Fuel Pumps (lower)": "燃油泵（下层）",
  "Fuel Pumps": "燃油泵",
  "Fuel Pumps (-2)": "燃油泵 (-2)",
  "Storage/Security": "仓储 / 安保",
  "Storage/Security (-1)": "仓储 / 安保 (-1)",
};

export function floorLabel(name: string): string {
  return FLOOR_ZH[name] || name;
}

export function baseFloorLabel(layer?: TarkovDevMapLayer | null): string {
  const raw = (layer?.layerLabel || "").trim();
  return raw ? floorLabel(raw) : "地面";
}

export function findMapGroup(slug: string): TarkovDevMapGroup | undefined {
  const key = slug.trim().toLowerCase();
  if (!key) return undefined;
  return MAP_GROUPS.find(
    (group) =>
      group.normalizedName === key ||
      group.maps.some((layer) => layer.key === key || layer.altMaps?.includes(key)),
  );
}

function withGroupName(layer: TarkovDevMapLayer, group: TarkovDevMapGroup): TarkovDevMapLayer {
  return { ...layer, normalizedName: group.normalizedName };
}

export function findInteractiveMap(
  slug: string,
  parentSlug?: string,
): TarkovDevMapLayer | undefined {
  const keys = [slug, parentSlug || "", resolveSlug(slug), resolveSlug(parentSlug || "")]
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) continue;
    seen.add(key);
    const group = findMapGroup(key);
    if (!group) continue;
    const exact = group.maps.find(
      (layer) =>
        layer.projection === "interactive" && (layer.key === key || layer.altMaps?.includes(key)),
    );
    if (exact) return withGroupName(exact, group);
    const any = group.maps.find((layer) => layer.projection === "interactive");
    if (any) return withGroupName(any, group);
  }
  return undefined;
}

export function findRasterMap(
  slug: string,
  parentSlug?: string,
): { key: string; url: string; projection: string } | undefined {
  const keys = [slug, parentSlug || "", resolveSlug(slug), resolveSlug(parentSlug || "")]
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  for (const key of keys) {
    const group = findMapGroup(key);
    if (!group) continue;
    const layer =
      group.maps.find((item) => item.projection === "2D") ||
      group.maps.find((item) => item.projection === "3D");
    if (!layer) continue;
    return {
      key: layer.key,
      url: `https://tarkov.dev/maps/${layer.key}.jpg`,
      projection: layer.projection,
    };
  }
  return undefined;
}

export function svgFallbackUrl(svgPath: string): string {
  const file = svgPath.split("/").pop() || "";
  if (!file) return svgPath;
  return `/api/guides/tarkov/map-svg/${file}`;
}

/** 从互动底图配置派生缩略图 URL：优先 svgPath，无 SVG 时取主 tilePath 的 0/0/0 瓦片。 */
export function deriveInteractiveMapThumb(
  layer: Pick<TarkovDevMapLayer, "svgPath" | "tilePath"> | undefined,
): string {
  if (!layer) return "";
  const svg = (layer.svgPath || "").trim();
  if (svg) return svg;
  const tile = (layer.tilePath || "").trim();
  if (!tile) return "";
  return tile.replace(/\{z\}/g, "0").replace(/\{x\}/g, "0").replace(/\{y\}/g, "0");
}
