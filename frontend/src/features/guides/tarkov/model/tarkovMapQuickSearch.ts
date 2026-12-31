/** 地图站内标点搜索：对齐 tarkov.dev MapSearch，支持逗号多关键词检索散落物、容器、任务、钥匙、地名、撤离点、Boss、开关与 BTR。 */

import type {
  TarkovMapBoss,
  TarkovMapBtrStop,
  TarkovMapExtract,
  TarkovMapLock,
  TarkovMapLootContainer,
  TarkovMapLootLoose,
  TarkovMapSwitch,
} from "@/features/guides/tarkov/api/guidesApi";
import { floorLabel } from "./tarkovMapImages";
import { tarkovBossMapLabel, tarkovMapLabel } from "./tarkovMapLabelsZh";
import {
  lootContainerKindKey,
  tarkovBtrStopLabel,
  tarkovLockLabel,
  tarkovMarkerTargetFloor,
} from "./tarkovMapMarkers";
import {
  isLootLooseSeasonDocKind,
  LOOT_LOOSE_SEASON_DOCS_KIND,
  lootLooseKindFromItem,
  lootLooseKindLabel,
  type TarkovLootLooseCategoryIndex,
} from "./tarkovMapLootLoose";
import { tarkovExtractKind, type TarkovExtractKind } from "./tarkovMapExtracts";
import type { ResolvedMapPlace } from "./tarkovMapPlaceLabels";
import {
  overlayFloorForPoint,
  overlayFloorForSpan,
  type RaidPrepFloorBand,
  type TarkovRaidPrepOverlay,
} from "./tarkovRaidPrep";

export type TarkovMapQuickHitKind =
  | "place"
  | "extract"
  | "boss"
  | "lock"
  | "switch"
  | "btr"
  | "lootLoose"
  | "container"
  | "quest";

export const TARKOV_MAP_QUICK_HIT_LABELS: Record<TarkovMapQuickHitKind, string> = {
  place: "地名",
  extract: "撤离",
  boss: "Boss",
  lock: "钥匙",
  switch: "开关",
  btr: "BTR",
  lootLoose: "散落物",
  container: "容器",
  quest: "任务",
};

export type TarkovMapQuickHit = {
  id: string;
  kind: TarkovMapQuickHitKind;
  label: string;
  subtitle: string;
  x: number;
  y?: number;
  z: number;
  floorName?: string;
  bossId?: string;
  extractKind?: TarkovExtractKind;
  extractId?: string;
  looseKind?: string;
  containerKind?: string;
  taskId?: string;
  canvasMarkerId?: string;
};

export type SearchMapMarkersInput = {
  places?: readonly ResolvedMapPlace[];
  extracts?: readonly TarkovMapExtract[];
  bosses?: readonly TarkovMapBoss[];
  locks?: readonly TarkovMapLock[];
  switches?: readonly TarkovMapSwitch[];
  btrStops?: readonly TarkovMapBtrStop[];
  lootContainers?: readonly TarkovMapLootContainer[];
  lootLoose?: readonly TarkovMapLootLoose[];
  lootLooseCategoryIndex?: TarkovLootLooseCategoryIndex | null;
  questOverlays?: readonly TarkovRaidPrepOverlay[];
  floorBands?: readonly RaidPrepFloorBand[];
  baseFloorName?: string;
  mapKey?: string;
};

function normText(raw: string | null | undefined): string {
  return (raw || "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** 拆解逗号分隔的多关键词（兼容英文 `,` 与中文 `，`）。 */
export function parseQuickSearchTerms(rawQuery: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of rawQuery.split(/[,，]/)) {
    const term = normText(part);
    if (!term || seen.has(term)) continue;
    seen.add(term);
    out.push(term);
  }
  return out;
}

function matchScoreForTerm(haystack: string, needle: string): number {
  if (!haystack || !needle) return 0;
  if (haystack === needle) return 100;
  if (haystack.startsWith(needle)) return 80;
  if (haystack.includes(needle)) return 60;
  return 0;
}

function matchScoreAny(haystack: string, terms: readonly string[]): number {
  let best = 0;
  for (const term of terms) {
    const score = matchScoreForTerm(haystack, term);
    if (score > best) best = score;
  }
  return best;
}

function resolveFloorName(
  explicitFloor: string | null | undefined,
  point: { x: number; y?: number | null; z: number; top?: number | null; bottom?: number | null },
  bands: readonly RaidPrepFloorBand[],
): string | undefined {
  const explicit = (explicitFloor || "").trim();
  if (explicit) return explicit;
  if (!bands.length) return undefined;
  if (
    (typeof point.top === "number" && Number.isFinite(point.top)) ||
    (typeof point.bottom === "number" && Number.isFinite(point.bottom))
  ) {
    return tarkovMarkerTargetFloor(point, bands);
  }
  if (typeof point.y === "number" && Number.isFinite(point.y)) {
    return overlayFloorForPoint(point.y, bands, point);
  }
  return undefined;
}

function floorDisplay(floorName: string | undefined, baseFloorName: string): string {
  if (floorName === undefined) return "";
  return floorName ? floorLabel(floorName) : baseFloorName;
}

export function searchMapMarkers(
  rawQuery: string,
  input: SearchMapMarkersInput,
  limit = 24,
): TarkovMapQuickHit[] {
  const terms = parseQuickSearchTerms(rawQuery);
  if (!terms.length) return [];
  const bands = input.floorBands ?? [];
  const baseFloorName = (input.baseFloorName || "").trim() || "地面";
  const btrTerms = terms.filter((t) => t.length >= 2);
  const btrFallbackBase = btrTerms.length ? matchScoreAny("btr", btrTerms) : 0;
  const btrFallbackScore = btrFallbackBase > 0 ? btrFallbackBase - 10 : 0;
  const candidates: Array<{ score: number; hit: TarkovMapQuickHit }> = [];
  const seen = new Set<string>();

  const pushHit = (score: number, hit: TarkovMapQuickHit) => {
    if (score <= 0) return;
    const dedupe = `${hit.kind}:${hit.label}:${Math.round(hit.x)}:${Math.round(hit.z)}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    candidates.push({ score, hit });
  };

  for (const place of input.places ?? []) {
    const label = (place.text || "").replace(/\s*\n+\s*/g, " ").trim();
    const px = place.position?.[0] ?? place.x;
    const pz = place.position?.[1] ?? place.z;
    if (!label || px == null || pz == null) continue;
    const score = matchScoreAny(normText(label), terms);
    if (!score) continue;
    const floorName = resolveFloorName(
      place.floor,
      { x: px, z: pz, top: place.top, bottom: place.bottom },
      bands,
    );
    const fl = floorDisplay(floorName, baseFloorName);
    pushHit(score + 10, {
      id: `place:${place.id ?? label}:${px}:${pz}`,
      kind: "place",
      label,
      subtitle: fl || "地标",
      x: px,
      z: pz,
      floorName,
    });
  }

  for (const ext of input.extracts ?? []) {
    if (ext.x == null || ext.z == null) continue;
    const label = (ext.name || "").trim();
    if (!label) continue;
    const target = (ext.target_map_name || "").trim();
    const faction = (ext.faction || "").trim();
    const score = Math.max(
      matchScoreAny(normText(label), terms),
      matchScoreAny(normText(target), terms) - 5,
    );
    if (score <= 0) continue;
    const floorName = resolveFloorName(
      "",
      { x: ext.x, y: ext.y, z: ext.z, top: ext.top, bottom: ext.bottom },
      bands,
    );
    const fl = floorDisplay(floorName, baseFloorName);
    pushHit(score + 8, {
      id: `ext:${ext.id || label}:${ext.x}:${ext.z}`,
      kind: "extract",
      label,
      subtitle: [faction, fl].filter(Boolean).join(" · "),
      x: ext.x,
      y: ext.y ?? undefined,
      z: ext.z,
      floorName,
      extractKind: tarkovExtractKind(ext.faction),
      ...(ext.id ? { extractId: ext.id } : {}),
    });
  }

  for (const row of input.questOverlays ?? []) {
    const label = (row.title || "").trim();
    if (!label) continue;
    const subtitleRaw = (row.subtitle || "").trim();
    const score = Math.max(
      matchScoreAny(normText(label), terms),
      matchScoreAny(normText(subtitleRaw), terms) - 10,
    );
    if (score <= 0) continue;
    const anchor = row.points[0] || row.outline[0];
    if (!anchor) continue;
    const floorName = !bands.length
      ? undefined
      : row.height
        ? overlayFloorForSpan(row.height, bands, anchor)
        : typeof anchor.y === "number" && Number.isFinite(anchor.y)
          ? overlayFloorForPoint(anchor.y, bands, anchor)
          : undefined;
    const fl = floorDisplay(floorName, baseFloorName);
    pushHit(score + 7, {
      id: `quest:${row.key}:${anchor.x}:${anchor.z}`,
      kind: "quest",
      label,
      subtitle: [subtitleRaw, fl].filter(Boolean).join(" · "),
      x: anchor.x,
      y: anchor.y,
      z: anchor.z,
      floorName,
      taskId: row.taskId,
    });
  }

  (input.locks ?? []).forEach((lock, index) => {
    if (lock.x == null || lock.z == null) return;
    const label = tarkovLockLabel(lock);
    const shortName = (lock.key_short_name || "").trim();
    const score = Math.max(
      matchScoreAny(normText(label), terms),
      matchScoreAny(normText(shortName), terms),
    );
    if (score <= 0) return;
    const floorName = resolveFloorName(
      "",
      { x: lock.x, y: lock.y, z: lock.z, top: lock.top, bottom: lock.bottom },
      bands,
    );
    const fl = floorDisplay(floorName, baseFloorName);
    pushHit(score + 6, {
      id: `lock:${lock.id || index}:${lock.x}:${lock.z}`,
      kind: "lock",
      label,
      subtitle: [shortName && shortName !== label ? shortName : "", fl].filter(Boolean).join(" · "),
      x: lock.x,
      y: lock.y ?? undefined,
      z: lock.z,
      floorName,
      canvasMarkerId: `lock:${lock.id || index}`,
    });
  });

  (input.bosses ?? []).forEach((boss, bossIndex) => {
    const label = tarkovBossMapLabel(boss.name);
    const bossScore = Math.max(
      matchScoreAny(normText(label), terms),
      matchScoreAny(normText(boss.name), terms),
      matchScoreAny(normText(boss.slug), terms),
    );
    (boss.locations ?? []).forEach((loc, locIndex) => {
      const firstPtIndex = (loc.positions ?? []).findIndex((pt) => pt.x != null && pt.z != null);
      if (firstPtIndex < 0) return;
      const firstPt = loc.positions![firstPtIndex]!;
      if (firstPt.x == null || firstPt.z == null) return;
      const locLabel = loc.name ? tarkovMapLabel(loc.name, input.mapKey) : "";
      const locScore = matchScoreAny(normText(locLabel), terms) - 5;
      const score = Math.max(bossScore, locScore);
      if (score <= 0) return;
      const chance =
        (boss.spawn_chance_label || "").trim() ||
        (boss.spawn_chance > 0 ? `${boss.spawn_chance}%` : "");
      const floorName = resolveFloorName("", { x: firstPt.x, y: firstPt.y, z: firstPt.z }, bands);
      const bossId = (boss.id || "").trim();
      pushHit(score + 4, {
        id: `boss:${bossId || bossIndex}:${loc.name}:${firstPt.x}:${firstPt.z}`,
        kind: "boss",
        label,
        subtitle: [locLabel && locLabel !== label ? locLabel : "", chance]
          .filter(Boolean)
          .join(" · "),
        x: firstPt.x,
        y: firstPt.y ?? undefined,
        z: firstPt.z,
        floorName,
        bossId: bossId || undefined,
        canvasMarkerId: `boss:${bossId || bossIndex}:${locIndex}:${firstPtIndex}`,
      });
    });
  });

  (input.switches ?? []).forEach((sw, index) => {
    if (sw.x == null || sw.z == null) return;
    const label = (sw.name || "").trim();
    if (!label) return;
    const score = matchScoreAny(normText(label), terms);
    if (score <= 0) return;
    const floorName = resolveFloorName(
      "",
      { x: sw.x, y: sw.y, z: sw.z, top: sw.top, bottom: sw.bottom },
      bands,
    );
    const fl = floorDisplay(floorName, baseFloorName);
    pushHit(score + 2, {
      id: `sw:${sw.id || index}:${sw.x}:${sw.z}`,
      kind: "switch",
      label,
      subtitle: fl || "开关",
      x: sw.x,
      y: sw.y ?? undefined,
      z: sw.z,
      floorName,
      canvasMarkerId: `switch:${sw.id || index}`,
    });
  });

  for (const stop of input.btrStops ?? []) {
    if (stop.x == null || stop.z == null) continue;
    const label = tarkovBtrStopLabel(stop);
    const score = Math.max(matchScoreAny(normText(label), terms), btrFallbackScore);
    if (score <= 0) continue;
    const floorName = resolveFloorName("", { x: stop.x, y: stop.y, z: stop.z }, bands);
    pushHit(score + 2, {
      id: `btr:${stop.id || label}:${stop.x}:${stop.z}`,
      kind: "btr",
      label,
      subtitle: "BTR 停车点",
      x: stop.x,
      y: stop.y ?? undefined,
      z: stop.z,
      floorName,
    });
  }

  // 散落物具体物品名搜索（如「财务文件」「LEDX」「显卡」）
  const looseCategoryIndex = input.lootLooseCategoryIndex ?? null;
  (input.lootLoose ?? []).forEach((row, index) => {
    if (row.x == null || row.z == null) return;
    let bestItemScore = 0;
    let bestItemName = "";
    let bestLooseKind = "";
    for (const item of row.items ?? []) {
      const name = (item.name || "").trim();
      const shortName = (item.short_name || "").trim();
      const itemScore = Math.max(
        matchScoreAny(normText(name), terms),
        matchScoreAny(normText(shortName), terms),
      );
      if (itemScore > bestItemScore) {
        bestItemScore = itemScore;
        bestItemName = name || shortName;
        bestLooseKind = lootLooseKindFromItem(item, looseCategoryIndex);
      }
    }
    if (bestItemScore <= 0 || !bestItemName) return;
    const floorName = resolveFloorName(
      "",
      { x: row.x, y: row.y, z: row.z, top: row.top, bottom: row.bottom },
      bands,
    );
    const fl = floorDisplay(floorName, baseFloorName);
    const catLabel = bestLooseKind
      ? lootLooseKindLabel(
          isLootLooseSeasonDocKind(bestLooseKind) ? LOOT_LOOSE_SEASON_DOCS_KIND : bestLooseKind,
          looseCategoryIndex,
        )
      : "";
    const poolCount = (row.items ?? []).length;
    const poolTag = poolCount > 1 ? `混刷 ${poolCount} 件` : "单件刷点";
    pushHit(bestItemScore + 3, {
      id: `loose:${row.id || index}:${row.x}:${row.z}`,
      kind: "lootLoose",
      label: bestItemName,
      subtitle: [catLabel, poolTag, fl].filter(Boolean).join(" · "),
      x: row.x,
      y: row.y ?? undefined,
      z: row.z,
      floorName,
      looseKind: bestLooseKind || undefined,
      canvasMarkerId: `loose:${row.id || index}`,
    });
  });

  // 容器名称搜索（如「保险箱」「夹克」「旅行袋」）
  (input.lootContainers ?? []).forEach((box, index) => {
    if (box.x == null || box.z == null) return;
    const label = (box.name || "").trim();
    const normName = (box.normalized_name || "").trim();
    if (!label && !normName) return;
    const score = Math.max(
      matchScoreAny(normText(label), terms),
      matchScoreAny(normText(normName), terms) - 5,
    );
    if (score <= 0) return;
    const floorName = resolveFloorName(
      "",
      { x: box.x, y: box.y, z: box.z, top: box.top, bottom: box.bottom },
      bands,
    );
    const fl = floorDisplay(floorName, baseFloorName);
    pushHit(score + 1, {
      id: `loot:${box.id || index}:${box.x}:${box.z}`,
      kind: "container",
      label: label || normName,
      subtitle: fl || "容器",
      x: box.x,
      y: box.y ?? undefined,
      z: box.z,
      floorName,
      containerKind: lootContainerKindKey(box),
      canvasMarkerId: `loot:${box.id || index}`,
    });
  });

  candidates.sort((a, b) => b.score - a.score || a.hit.label.localeCompare(b.hit.label, "zh-CN"));
  return candidates.slice(0, limit).map((item) => item.hit);
}

/** 返回命中逗号多关键词搜索的全部画布标点 ID，用于地图画布同步高亮（对齐 tarkov.dev MapSearch）。 */
export function collectSearchHighlightCanvasIds(
  rawQuery: string,
  input: SearchMapMarkersInput,
): Set<string> {
  const terms = parseQuickSearchTerms(rawQuery);
  const out = new Set<string>();
  if (!terms.length) return out;

  (input.locks ?? []).forEach((lock, index) => {
    if (lock.x == null || lock.z == null) return;
    const label = tarkovLockLabel(lock);
    const shortName = (lock.key_short_name || "").trim();
    if (
      matchScoreAny(normText(label), terms) > 0 ||
      matchScoreAny(normText(shortName), terms) > 0
    ) {
      out.add(`lock:${lock.id || index}`);
    }
  });

  (input.bosses ?? []).forEach((boss, bossIndex) => {
    const label = tarkovBossMapLabel(boss.name);
    const bossMatch =
      matchScoreAny(normText(label), terms) > 0 ||
      matchScoreAny(normText(boss.name), terms) > 0 ||
      matchScoreAny(normText(boss.slug), terms) > 0;
    const bossId = (boss.id || "").trim();
    (boss.locations ?? []).forEach((loc, locIndex) => {
      const locLabel = loc.name ? tarkovMapLabel(loc.name, input.mapKey) : "";
      const locMatch = bossMatch || matchScoreAny(normText(locLabel), terms) > 0;
      if (!locMatch) return;
      (loc.positions ?? []).forEach((pt, pointIndex) => {
        if (pt.x == null || pt.z == null) return;
        out.add(`boss:${bossId || bossIndex}:${locIndex}:${pointIndex}`);
      });
    });
  });

  (input.switches ?? []).forEach((sw, index) => {
    if (sw.x == null || sw.z == null) return;
    if (matchScoreAny(normText(sw.name), terms) > 0) {
      out.add(`switch:${sw.id || index}`);
    }
  });

  (input.lootContainers ?? []).forEach((box, index) => {
    if (box.x == null || box.z == null) return;
    if (
      matchScoreAny(normText(box.name), terms) > 0 ||
      matchScoreAny(normText(box.normalized_name), terms) > 0
    ) {
      out.add(`loot:${box.id || index}`);
    }
  });

  (input.lootLoose ?? []).forEach((row, index) => {
    if (row.x == null || row.z == null) return;
    for (const item of row.items ?? []) {
      if (
        matchScoreAny(normText(item.name), terms) > 0 ||
        matchScoreAny(normText(item.short_name), terms) > 0
      ) {
        out.add(`loose:${row.id || index}`);
        break;
      }
    }
  });

  return out;
}
