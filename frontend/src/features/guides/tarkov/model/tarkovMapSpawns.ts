/** 对齐 tarkov.dev 地图出生点：PMC / Scav / 狙击 Scav / Boss 图层与 interactive/spawn_*.png。 */

import { normalizeBossKind } from "./tarkovBossKinds";
import type { TarkovMapKindFlags } from "./tarkovMapMarkers";

export const TARKOV_SPAWN_KINDS = ["pmc", "scav", "sniper", "boss"] as const;

export type TarkovSpawnKind = (typeof TARKOV_SPAWN_KINDS)[number];

export type TarkovSpawnKindFlags = Record<TarkovSpawnKind, boolean>;

/** 图层筛选文案，对齐 tarkov.dev zh Spawns 子项。 */
export const TARKOV_SPAWN_KIND_LABELS: Record<TarkovSpawnKind, string> = {
  pmc: "PMC",
  scav: "Scav",
  sniper: "狙击 Scav",
  boss: "Boss",
};

/** 对齐 tarkov.dev map-images.mjs：无头像精英阵营的专属图标映射。 */
const ELITE_BOSS_ICON_BY_KEY: Record<string, string> = {
  sectantpriest: "/tarkov/map-icons/spawn_cultist-priest.png",
  "cultist-priest": "/tarkov/map-icons/spawn_cultist-priest.png",
  exusec: "/tarkov/map-icons/spawn_rogue.png",
  exusecfree: "/tarkov/map-icons/spawn_rogue.png",
  "ex-usec-free": "/tarkov/map-icons/spawn_rogue.png",
  rogue: "/tarkov/map-icons/spawn_rogue.png",
  blackdivision: "/tarkov/map-icons/spawn_black-div.png",
  "black-division": "/tarkov/map-icons/spawn_black-div.png",
  "black-div": "/tarkov/map-icons/spawn_black-div.png",
  bossbullyblackdiv: "/tarkov/map-icons/spawn_black-div.png",
  followerbullyblackdiv: "/tarkov/map-icons/spawn_black-div.png",
  pmcbotblackdiv: "/tarkov/map-icons/spawn_black-div.png",
  pmcbotblackdivseason: "/tarkov/map-icons/spawn_black-div.png",
  vsrf: "/tarkov/map-icons/spawn_af.png",
  vsrfsniper: "/tarkov/map-icons/spawn_af.png",
  sentry: "/tarkov/map-icons/spawn_af.png",
  af: "/tarkov/map-icons/spawn_af.png",
  "vs-rf": "/tarkov/map-icons/spawn_af.png",
  "vs-rf-sniper": "/tarkov/map-icons/spawn_af.png",
  arenafighter: "/tarkov/map-icons/spawn_bloodhound.png",
  arenafighterevent: "/tarkov/map-icons/spawn_bloodhound.png",
  bloodhound: "/tarkov/map-icons/spawn_bloodhound.png",
};

/** 各 Boss / 精英 / 阵营在地图头像圆环与筛选栏缩略图上的高区分度配色。 */
const BOSS_ACCENT_BY_KEY: Record<string, string> = {
  bossbully: "#c084fc", // Reshala 浅紫
  reshala: "#c084fc",
  bossknight: "#4ade80", // Knight / Goons 亮绿
  knight: "#4ade80",
  sectantpriest: "#e879f9", // 邪教徒祭司 洋红
  "cultist-priest": "#e879f9",
  bosstagilla: "#f87171", // Tagilla 绯红
  tagilla: "#f87171",
  bosstagillaagro: "#ef4444", // 塔吉拉之影 炽红
  "shadow-of-tagilla": "#ef4444",
  bosskilla: "#facc15", // Killa 亮黄
  killa: "#facc15",
  bosskojaniy: "#38bdf8", // Shturman 天蓝
  shturman: "#38bdf8",
  bosssanitar: "#2dd4bf", // Sanitar 青绿
  sanitar: "#2dd4bf",
  bossgluhar: "#fb923c", // Glukhar 橙色
  glukhar: "#fb923c",
  bossboar: "#f59e0b", // Kaban 琥珀
  kaban: "#f59e0b",
  bosskolontay: "#818cf8", // Kollontay 靛蓝
  kollontay: "#818cf8",
  bosszryachiy: "#a78bfa", // Zryachiy 紫罗兰
  zryachiy: "#a78bfa",
  bosspartisan: "#a3e635", // Partisan 草绿
  partisan: "#a3e635",
  pmcbot: "#f43f5e", // 掠夺者 玫红
  raider: "#f43f5e",
  exusec: "#fb7185", // 游荡者 珊瑚红
  exusecfree: "#fb7185",
  rogue: "#fb7185",
  pmcbear: "#60a5fa", // PvE BEAR 亮蓝
  pmcusec: "#34d399", // PvE USEC 翠绿
  blackdivision: "#f472b6", // 黑色军团 亮粉
  "black-division": "#f472b6",
  "black-div": "#f472b6",
  bossbullyblackdiv: "#fb7185", // 黑色军团首领 玫粉
  pmcbotblackdiv: "#a855f7", // 黑色军团精英 亮紫
  bosswedge: "#fbbf24", // 楔子 金黄
  "the-wedge": "#fbbf24",
  bosswedgelab: "#eab308", // 实验室楔子 柠黄
  "the-wedge-labs": "#eab308",
  bosspovadyr: "#22d3ee", // 向导 电青
  povodyr: "#22d3ee",
  followerpovadyr: "#06b6d4", // 向导随从 冰青
  "povodyr-follower": "#06b6d4",
  vsrf: "#94a3b8", // 俄军 钢蓝灰
  "vs-rf": "#94a3b8",
  vsrfsniper: "#cbd5e1", // 俄军狙击 银白
  "vs-rf-sniper": "#cbd5e1",
  sentry: "#e2e8f0", // 哨兵 亮银
  gifter: "#dc2626", // 圣诞老人 圣诞红
  "santa-claus": "#dc2626",
};

const BOSS_FALLBACK_PALETTE = [
  "#c084fc",
  "#4ade80",
  "#e879f9",
  "#38bdf8",
  "#fb923c",
  "#facc15",
  "#2dd4bf",
  "#f87171",
  "#818cf8",
  "#a3e635",
  "#f472b6",
  "#22d3ee",
] as const;

/** 为每个 Boss 分配稳定且高区分度的圆环描边色；地图点位与筛选栏头像共用。 */
export function tarkovBossAccentColor(boss: { id?: string | null; slug?: string | null }): string {
  const idKey = (boss.id || "").trim().toLowerCase();
  if (idKey && BOSS_ACCENT_BY_KEY[idKey]) return BOSS_ACCENT_BY_KEY[idKey];
  const slugKey = (boss.slug || "").trim().toLowerCase();
  if (slugKey && BOSS_ACCENT_BY_KEY[slugKey]) return BOSS_ACCENT_BY_KEY[slugKey];
  const seed = idKey || slugKey;
  if (!seed) return BOSS_FALLBACK_PALETTE[0];
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return BOSS_FALLBACK_PALETTE[(hash >>> 0) % BOSS_FALLBACK_PALETTE.length];
}

export function defaultSpawnKindFlags(on = true): TarkovSpawnKindFlags {
  return { pmc: on, scav: on, sniper: on, boss: on };
}

export function tarkovSpawnIconUrl(kind: TarkovSpawnKind): string {
  if (kind === "sniper") return "/tarkov/map-icons/spawn_sniper_scav.png";
  return `/tarkov/map-icons/spawn_${kind}.png`;
}

/** PMC 三角锚在底边，其余居中；对齐 tarkov.dev map/index.jsx。 */
export function tarkovSpawnIconAnchor(kind: TarkovSpawnKind): [number, number] {
  return kind === "pmc" ? [12, 24] : [12, 12];
}

/** 具名 BOSS 标比普通骷髅略大，给下沿的 BOSS 字或头像圆环留出可读尺寸。 */
export const TARKOV_NAMED_BOSS_ICON_SIZE: [number, number] = [32, 32];
export const TARKOV_NAMED_BOSS_ICON_ANCHOR: [number, number] = [16, 16];
export const TARKOV_ELITE_BOSS_AVATAR_SIZE: [number, number] = [26, 26];
export const TARKOV_ELITE_BOSS_AVATAR_ANCHOR: [number, number] = [13, 13];

const GENERIC_BOSS_ICON_SIZE: [number, number] = [24, 24];

export type TarkovBossMarkerIcon = {
  iconUrl: string;
  iconSize: [number, number];
  iconAnchor: [number, number];
};

/** 过滤缺失或上游占位头像（unknown-npc-portrait），以便直接展示专属阵营图标。 */
export function usableBossPortraitUrl(url: string | null | undefined): string {
  const text = (url || "").trim();
  if (!text || /unknown-npc-portrait/i.test(text)) return "";
  return text;
}

/** 优先返回无头像精英阵营专属 PNG（对齐 tarkov.dev）；具名 BOSS 用带 BOSS 字样骷髅；其余用通用骷髅。 */
export function tarkovBossMarkerIcon(
  kind: string | null | undefined,
  boss?: { id?: string | null; slug?: string | null } | null,
): TarkovBossMarkerIcon {
  const idKey = (boss?.id || "").trim().toLowerCase();
  const slugKey = (boss?.slug || "").trim().toLowerCase();
  const eliteIcon =
    (idKey && ELITE_BOSS_ICON_BY_KEY[idKey]) || (slugKey && ELITE_BOSS_ICON_BY_KEY[slugKey]) || "";
  if (eliteIcon) {
    return {
      iconUrl: eliteIcon,
      iconSize: GENERIC_BOSS_ICON_SIZE,
      iconAnchor: tarkovSpawnIconAnchor("boss"),
    };
  }
  if (normalizeBossKind(kind) === "boss") {
    return {
      iconUrl: "/tarkov/map-icons/spawn_boss_named.png",
      iconSize: TARKOV_NAMED_BOSS_ICON_SIZE,
      iconAnchor: TARKOV_NAMED_BOSS_ICON_ANCHOR,
    };
  }
  return {
    iconUrl: tarkovSpawnIconUrl("boss"),
    iconSize: GENERIC_BOSS_ICON_SIZE,
    iconAnchor: tarkovSpawnIconAnchor("boss"),
  };
}

export type TarkovMapBossCoordLike = {
  id?: string | null;
  slug?: string | null;
  name?: string | null;
  kind?: string | null;
  locations?: ReadonlyArray<{
    positions?: ReadonlyArray<{ x?: number | null; z?: number | null }> | null;
  }> | null;
};

/** 判断 Boss 在当前地图是否有至少一个有效刷点坐标。 */
export function bossHasSpawnCoords(boss: TarkovMapBossCoordLike | null | undefined): boolean {
  if (!boss || !Array.isArray(boss.locations)) return false;
  return boss.locations.some((loc) =>
    (loc?.positions || []).some(
      (pt: { x?: number | null; z?: number | null } | null | undefined) =>
        pt != null &&
        typeof pt.x === "number" &&
        Number.isFinite(pt.x) &&
        typeof pt.z === "number" &&
        Number.isFinite(pt.z),
    ),
  );
}

/** 仅保留在当前地图拥有实际刷点坐标的 Boss（过滤 0 坐标的 Partisan / Santa Claus 等）。 */
export function bossesWithSpawnCoords<T extends TarkovMapBossCoordLike>(bosses: readonly T[]): T[] {
  return bosses.filter((boss) => bossHasSpawnCoords(boss));
}

const AI_PMC_MOB_IDS = new Set(["pmcbear", "pmcusec"]);

/** PvE 下 BSG 通过 Boss 波次生成的 AI PMC（BEAR / USEC），区别于玩家开局 PMC 出生点。 */
export function isAiPmcBossId(id: string | null | undefined): boolean {
  return AI_PMC_MOB_IDS.has((id || "").trim().toLowerCase());
}

/** 判定单个 Boss 开关状态：普通 Boss 默认开启；PvE AI PMC（pmcBEAR / pmcUSEC）默认关闭，允许手动勾选。 */
export function isBossKindOn(flags: TarkovMapKindFlags | undefined, bossId: string): boolean {
  const key = (bossId || "").trim();
  if (!key) return true;
  if (flags && Object.prototype.hasOwnProperty.call(flags, key)) {
    return flags[key] === true;
  }
  return !isAiPmcBossId(key);
}

export function allPresentBossesOn(
  flags: TarkovMapKindFlags | undefined,
  bossIds: readonly string[],
): boolean {
  const primary = bossIds.filter((id) => !isAiPmcBossId(id));
  const target = primary.length > 0 ? primary : bossIds;
  return target.length > 0 && target.every((id) => isBossKindOn(flags, id));
}

export function anyPresentBossOn(
  flags: TarkovMapKindFlags | undefined,
  bossIds: readonly string[],
): boolean {
  return bossIds.some((id) => isBossKindOn(flags, id));
}

export function bossFilterParentState(
  spawnBossOn: boolean,
  bossIds: readonly string[],
  bossFlags: TarkovMapKindFlags | undefined,
): { checked: boolean; indeterminate: boolean; anyOn: boolean } {
  if (!bossIds.length) {
    return { checked: spawnBossOn, indeterminate: false, anyOn: spawnBossOn };
  }
  if (!spawnBossOn) {
    return { checked: false, indeterminate: false, anyOn: false };
  }
  const allOn = allPresentBossesOn(bossFlags, bossIds);
  const anyOn = anyPresentBossOn(bossFlags, bossIds);
  return {
    checked: allOn,
    indeterminate: !allOn && anyOn,
    anyOn,
  };
}

/** 切换 Boss 父级开关：关闭时隐藏全部（含 AI PMC）；开启时恢复常规 Boss（不自动铺开 PvE AI PMC）。 */
export function withBossParentKinds(
  flags: TarkovMapKindFlags | undefined,
  bossIds: readonly string[],
  on: boolean,
): TarkovMapKindFlags {
  if (!bossIds.length) return flags ? { ...flags } : {};
  const next: TarkovMapKindFlags = { ...(flags || {}) };
  const hasRegular = bossIds.some((id) => !isAiPmcBossId(id));
  for (const id of bossIds) {
    if (!on) {
      next[id] = false;
    } else if (hasRegular && isAiPmcBossId(id)) {
      if (!Object.prototype.hasOwnProperty.call(next, id)) {
        next[id] = false;
      }
    } else {
      next[id] = true;
    }
  }
  return next;
}

const BOSS_KIND_DISAMBIGUATE: Record<string, string> = {
  boss: "首领",
  elite: "精英",
  soldier: "小队",
};

/**
 * 地图 Boss 筛选栏展示名：
 * - PvE AI PMC（pmcBEAR / pmcUSEC）标明「AI PMC」，与玩家 PMC 出生点三角区分；
 * - 同图存在重名单位（如破冰船两支「黑色军团」）时先按 kind 消歧，若 kind 也相同则追加原始 id 顺序编号，绝不重名。
 */
export function bossFilterDisplayName(
  boss: { id?: string | null; kind?: string | null },
  baseLabel: string,
  allLabels: readonly { id: string; label: string; kind?: string | null }[],
): string {
  const selfId = (boss.id || "").trim();
  if (isAiPmcBossId(selfId) && !/ai\s*pmc/i.test(baseLabel)) {
    return `${baseLabel}（AI PMC）`;
  }
  const sameName = allLabels.filter((row) => row.label === baseLabel);
  if (sameName.length <= 1) return baseLabel;
  const selfKind = normalizeBossKind(boss.kind);
  const suffix = BOSS_KIND_DISAMBIGUATE[selfKind];
  const withKind = suffix ? `${baseLabel}（${suffix}）` : baseLabel;
  const sameKindPeers = sameName.filter((row) =>
    row.kind !== undefined ? normalizeBossKind(row.kind) === selfKind : false,
  );
  if (sameKindPeers.length <= 1) return withKind;
  const peerIndex = sameKindPeers.findIndex((row) => row.id === selfId);
  const num = peerIndex >= 0 ? peerIndex + 1 : 1;
  return suffix ? `${baseLabel}（${suffix} #${num}）` : `${baseLabel} #${num}`;
}

function bossRowCountsAsPresent(row: unknown): boolean {
  if (!row || typeof row !== "object") return true;
  const rec = row as TarkovMapBossCoordLike;
  if (!Array.isArray(rec.locations)) return true;
  return bossHasSpawnCoords(rec);
}

export function spawnKindsPresent(input: {
  spawns?: ReadonlyArray<{ kind?: string | null }>;
  bosses?: ReadonlyArray<unknown>;
}): TarkovSpawnKind[] {
  const seen = new Set<TarkovSpawnKind>();
  for (const row of input.spawns || []) {
    const kind = String(row.kind || "")
      .trim()
      .toLowerCase();
    if (kind === "pmc" || kind === "scav" || kind === "sniper") seen.add(kind);
  }
  if ((input.bosses || []).some((row) => bossRowCountsAsPresent(row))) {
    seen.add("boss");
  }
  return TARKOV_SPAWN_KINDS.filter((kind) => seen.has(kind));
}

export function allPresentSpawnKindsOn(
  flags: TarkovSpawnKindFlags,
  present: readonly TarkovSpawnKind[],
  bossState?: { checked: boolean; anyOn: boolean },
): boolean {
  return (
    present.length > 0 &&
    present.every((kind) => {
      if (kind === "boss" && bossState) return bossState.checked;
      return flags[kind];
    })
  );
}

export function anyPresentSpawnKindOn(
  flags: TarkovSpawnKindFlags,
  present: readonly TarkovSpawnKind[],
  bossState?: { checked: boolean; anyOn: boolean },
): boolean {
  return present.some((kind) => {
    if (kind === "boss" && bossState) return bossState.anyOn;
    return flags[kind];
  });
}

export function withSpawnKindsForPresent(
  flags: TarkovSpawnKindFlags,
  present: readonly TarkovSpawnKind[],
  on: boolean,
): TarkovSpawnKindFlags {
  if (!present.length) return flags;
  const next = { ...flags };
  for (const kind of present) next[kind] = on;
  return next;
}
