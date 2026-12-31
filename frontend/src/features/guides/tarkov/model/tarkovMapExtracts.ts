/** 对齐 tarkov.dev 地图撤离点：阵营盾牌图标 + 标签色。
 * GraphQL MapExtract 只有 faction，没有独立 icon 字段；图标与
 * https://tarkov.dev/maps/interactive/extract_{pmc|scav|shared|transit}.png 同源。
 * 撤离点不按楼层隐藏，只靠透明度标高度（与其它标点同一套 `tarkovMarkerFloorDisplay`）。
 */

import type { RaidPrepFloorBand } from "./tarkovRaidPrep";
import {
  MARKER_ON_FLOOR_Z_BOOST,
  MARKER_OTHER_FLOOR_OPACITY,
  tarkovMarkerFloorDisplay,
  type TarkovMapMarkerPoint,
  type TarkovMarkerFloorDisplay,
} from "./tarkovMapMarkers";

export const TARKOV_EXTRACT_KINDS = ["pmc", "scav", "shared", "unknown", "transit"] as const;

export type TarkovExtractKind = (typeof TARKOV_EXTRACT_KINDS)[number];

export type TarkovExtractStyle = {
  kind: TarkovExtractKind;
  color: string;
  iconUrl: string;
  zIndex: number;
};

/** tarkov.dev map/index.jsx colorMap / extract-name 色；unknown 表示上游未标注阵营（如夜间工厂变体）。 */
export const TARKOV_EXTRACT_COLORS: Record<TarkovExtractKind, string> = {
  pmc: "#00e599",
  scav: "#ff7800",
  shared: "#00e4e5",
  unknown: "#b8bec8",
  transit: "#e53500",
};

/** 图层筛选文案，对齐 tarkov.dev zh Extracts 子项；上游未标注阵营独立分组，不误归为「共享」。 */
export const TARKOV_EXTRACT_KIND_LABELS: Record<TarkovExtractKind, string> = {
  pmc: "PMC",
  scav: "Scav",
  shared: "共享",
  unknown: "未标注阵营",
  transit: "转移点",
};

export type TarkovExtractKindFlags = Record<TarkovExtractKind, boolean>;

export function defaultExtractKindFlags(on = true): TarkovExtractKindFlags {
  return {
    pmc: on,
    scav: on,
    shared: on,
    unknown: on,
    transit: on,
  };
}

export function isExtractKindVisible(
  flags: TarkovExtractKindFlags,
  faction?: string | null,
): boolean {
  return Boolean(flags[tarkovExtractKind(faction)]);
}

export function extractKindsPresent(
  extracts: ReadonlyArray<{ faction?: string | null }>,
): TarkovExtractKind[] {
  const seen = new Set<TarkovExtractKind>();
  for (const row of extracts) {
    seen.add(tarkovExtractKind(row.faction));
  }
  return TARKOV_EXTRACT_KINDS.filter((kind) => seen.has(kind));
}

export function allPresentExtractKindsOn(
  flags: TarkovExtractKindFlags,
  present: readonly TarkovExtractKind[],
): boolean {
  return present.length > 0 && present.every((kind) => flags[kind]);
}

export function anyPresentExtractKindOn(
  flags: TarkovExtractKindFlags,
  present: readonly TarkovExtractKind[],
): boolean {
  return present.some((kind) => flags[kind]);
}

export function withExtractKindsForPresent(
  flags: TarkovExtractKindFlags,
  present: readonly TarkovExtractKind[],
  on: boolean,
): TarkovExtractKindFlags {
  if (!present.length) return flags;
  const next = { ...flags };
  for (const kind of present) next[kind] = on;
  return next;
}

const Z_INDEX: Record<TarkovExtractKind, number> = {
  pmc: 150,
  shared: 125,
  unknown: 110,
  scav: 100,
  transit: 150,
};

const KIND_BY_FACTION: Record<string, TarkovExtractKind> = {
  pmc: "pmc",
  scav: "scav",
  shared: "shared",
  all: "shared",
  any: "shared",
  通用: "shared",
  共享: "shared",
  transit: "transit",
  转图: "transit",
  转移: "transit",
  转移点: "transit",
};

export function tarkovExtractIconUrl(kind: TarkovExtractKind): string {
  // 未标注阵营复用中性盾牌图标，避免请求不存在的 extract_unknown.png，颜色与文案仍明确区分。
  const iconKey = kind === "unknown" ? "shared" : kind;
  return `/tarkov/map-icons/extract_${iconKey}.png`;
}

export function tarkovExtractKind(faction?: string | null): TarkovExtractKind {
  const raw = (faction || "").trim();
  if (!raw || raw === "—" || raw === "-") return "unknown";
  return KIND_BY_FACTION[raw.toLowerCase()] || KIND_BY_FACTION[raw] || "unknown";
}

/** 撤离点悬浮标题与弹窗里的阵营文案：上游未标注阵营时显式说明，不伪装成「共享」。 */
export function tarkovExtractFactionCaption(faction?: string | null): string {
  const raw = (faction || "").trim();
  if (!raw || raw === "—" || raw === "-") return "未标注阵营（上游未提供）";
  return raw;
}

export function tarkovExtractStyle(faction?: string | null): TarkovExtractStyle {
  const kind = tarkovExtractKind(faction);
  return {
    kind,
    color: TARKOV_EXTRACT_COLORS[kind],
    iconUrl: tarkovExtractIconUrl(kind),
    zIndex: Z_INDEX[kind],
  };
}

/** 非当前楼层仍画出，略淡以便和当前层区分。 */
export const EXTRACT_OTHER_FLOOR_OPACITY = MARKER_OTHER_FLOOR_OPACITY;

/** 当前层叠在淡化点之上，避免点名被挡住。 */
export const EXTRACT_ON_FLOOR_Z_BOOST = MARKER_ON_FLOOR_Z_BOOST;

export type TarkovExtractFloorDisplay = TarkovMarkerFloorDisplay;

/** 无高度或落在当前层（或开启“始终显示撤离点”）：不透明；其它层：降透明度与 z-index。 */
export function tarkovExtractFloorDisplay(
  row: TarkovMapMarkerPoint,
  floor: string,
  bands: readonly RaidPrepFloorBand[],
  opts?: { alwaysVisible?: boolean },
): TarkovExtractFloorDisplay {
  return tarkovMarkerFloorDisplay(row, floor, bands, opts);
}
