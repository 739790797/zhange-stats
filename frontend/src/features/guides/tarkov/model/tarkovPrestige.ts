/** 塔科夫转生（Prestige）状态、任务过滤、前置闭环与三大缺口纯逻辑计算。 */

import type {
  TarkovPrestigeItemObjectiveOut,
  TarkovPrestigeTaskSpecOut,
  TarkovPrestigeTierOut,
} from "@/features/guides/tarkov/api/guidesApi";
import {
  getTarkovGameMode,
  type TarkovGameMode,
} from "@/features/guides/tarkov/model/tarkovGameMode";
import {
  aggregateHideoutUpgradeRanges,
  hideoutDefaultLevel,
  hideoutLevelSpec,
  hideoutUpgradeFleaCost,
  hideoutUpgradeMaterialItems,
  indexHideoutStations,
  TARKOV_STASH_FLOOR_STANDARD,
  type HideoutStationSpec,
  type HideoutUpgradeItemNeed,
  type HideoutUpgradeRange,
} from "@/features/guides/tarkov/model/tarkovHideoutProgress";
import {
  taskVisibleForFaction,
  type TarkovPmcFactionChoice,
} from "@/features/guides/tarkov/model/tarkovPmcFaction";
import { itemHrefFromTypes } from "@/features/guides/tarkov/model/tarkovItemTypes";
import { onTarkovProgressOwnerReset } from "@/features/guides/tarkov/model/tarkovProgressOwner";

export const TARKOV_PRESTIGE_LEVEL_STORAGE_KEY = "zhange.guides.tarkov.prestigeLevel.v1";
export const TARKOV_PRESTIGE_LEVEL_MIN = 0;
export const TARKOV_PRESTIGE_LEVEL_MAX = 6;
export const TARKOV_PRESTIGE_LEVELS = [0, 1, 2, 3, 4, 5, 6] as const;

const ALLOWED_ITEM_OBJECTIVE_TYPES = new Set(["giveItem", "findItem", "plantItem"]);

type PrestigeLevelMap = Partial<Record<TarkovGameMode, number>>;

let cachedRaw: string | null = null;
let cachedMap: PrestigeLevelMap = {};
const listeners = new Set<() => void>();

export function parseTarkovPrestigeLevel(raw: unknown): number {
  if (typeof raw === "boolean" || raw == null || raw === "") return TARKOV_PRESTIGE_LEVEL_MIN;
  const num = Number(raw);
  if (!Number.isFinite(num)) return TARKOV_PRESTIGE_LEVEL_MIN;
  const intVal = Math.trunc(num);
  return Math.min(Math.max(intVal, TARKOV_PRESTIGE_LEVEL_MIN), TARKOV_PRESTIGE_LEVEL_MAX);
}

export function tarkovPrestigeSourceLabel(source: string | null | undefined): string {
  const key = (source || "").trim().toLowerCase();
  if (key === "manual") return "手动设置";
  if (key === "peer_log") return "队友日志同步";
  return "默认（0 转）";
}

function parsePrestigeLevelMap(raw: string | null): PrestigeLevelMap {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const record = parsed as Record<string, unknown>;
    const out: PrestigeLevelMap = {};
    if (record.pvp !== undefined) out.pvp = parseTarkovPrestigeLevel(record.pvp);
    if (record.pve !== undefined) out.pve = parseTarkovPrestigeLevel(record.pve);
    return out;
  } catch {
    return {};
  }
}

function readPrestigeMap(): PrestigeLevelMap {
  if (typeof window === "undefined") return cachedMap;
  try {
    const raw = window.localStorage.getItem(TARKOV_PRESTIGE_LEVEL_STORAGE_KEY);
    if (raw === cachedRaw) return cachedMap;
    cachedRaw = raw;
    cachedMap = parsePrestigeLevelMap(raw);
    return cachedMap;
  } catch {
    return cachedMap;
  }
}

function emitPrestigeChange() {
  listeners.forEach((listener) => listener());
}

export function loadTarkovPrestigeLevel(mode: TarkovGameMode = getTarkovGameMode()): number {
  return readPrestigeMap()[mode] ?? TARKOV_PRESTIGE_LEVEL_MIN;
}

export function persistTarkovPrestigeLevel(mode: TarkovGameMode, level: number): void {
  const nextVal = parseTarkovPrestigeLevel(level);
  const current = readPrestigeMap();
  if (current[mode] === nextVal) return;
  const next: PrestigeLevelMap = { ...current, [mode]: nextVal };
  cachedMap = next;
  cachedRaw = JSON.stringify(next);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(TARKOV_PRESTIGE_LEVEL_STORAGE_KEY, cachedRaw);
    } catch {
      /* ignore quota / private mode */
    }
  }
  emitPrestigeChange();
}

export function subscribeTarkovPrestigeLevel(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 单测或账号切换重置进程内转生等级缓存。 */
export function resetTarkovPrestigeRuntime(): void {
  cachedRaw = null;
  cachedMap = {};
  emitPrestigeChange();
}

onTarkovProgressOwnerReset(resetTarkovPrestigeRuntime);

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event: StorageEvent) => {
    if (event.key !== null && event.key !== TARKOV_PRESTIGE_LEVEL_STORAGE_KEY) return;
    cachedRaw = null;
    readPrestigeMap();
    emitPrestigeChange();
  });
}

export function defaultTargetPrestigeLevel(
  currentPrestige: number,
  tiers: readonly Pick<TarkovPrestigeTierOut, "prestige_level">[] = [],
): number {
  const cur = parseTarkovPrestigeLevel(currentPrestige);
  const want = cur < TARKOV_PRESTIGE_LEVEL_MAX ? cur + 1 : TARKOV_PRESTIGE_LEVEL_MAX;
  if (!tiers.length) return want;
  if (tiers.some((t) => t.prestige_level === want)) return want;
  return tiers[tiers.length - 1]?.prestige_level ?? want;
}

export type TaskPrestigeFields = {
  id?: string | null;
  prestige_cycle?: number | null;
  required_prestige?: { prestige_level?: number | null } | null;
};

/** 推断任务的转生周期：普通任务为 0；带 required_prestige 时至少为 level + 1。 */
export function resolveTaskPrestigeCycle(task: TaskPrestigeFields): number {
  const explicitCycle = Number(task.prestige_cycle ?? 0);
  if (Number.isFinite(explicitCycle) && explicitCycle > 0) {
    return Math.trunc(explicitCycle);
  }
  const reqLevel = task.required_prestige?.prestige_level;
  if (reqLevel != null && Number.isFinite(Number(reqLevel))) {
    return Math.max(0, Math.trunc(Number(reqLevel))) + 1;
  }
  return 0;
}

/**
 * 按玩家当前转生次数过滤任务：
 * - 普通任务恒显；
 * - 带转生周期任务：默认只显示当前正在冲的转次（currentPrestige + 1；满转 6 转默认隐藏）；
 * - showAll=true 或 keepIds 命中时恒显。
 */
export function taskVisibleForPrestige(
  task: TaskPrestigeFields,
  currentPrestige: number,
  showAll = false,
): boolean {
  if (showAll) return true;
  const cycle = resolveTaskPrestigeCycle(task);
  if (cycle <= 0) return true;
  const cur = parseTarkovPrestigeLevel(currentPrestige);
  if (cur >= TARKOV_PRESTIGE_LEVEL_MAX) return false;
  return cycle === cur + 1;
}

export function filterTasksByPrestige<T extends TaskPrestigeFields>(
  rows: readonly T[],
  currentPrestige: number,
  showAll = false,
  keepIds?: ReadonlySet<string>,
): T[] {
  if (showAll) return [...rows];
  return rows.filter((row) => {
    const id = String(row.id || "").trim();
    if (id && keepIds?.has(id)) return true;
    return taskVisibleForPrestige(row, currentPrestige, false);
  });
}

export type PrestigeClosureTask = TarkovPrestigeTaskSpecOut & {
  isRoot: boolean;
};

/** 从目标档位所有 taskStatus 门控任务出发沿 prereq_ids 递归展开前置闭环，过滤对立阵营并拓扑排序。 */
export function buildPrestigeTaskClosure(
  tier: TarkovPrestigeTierOut | undefined,
  taskSpecs: Record<string, TarkovPrestigeTaskSpecOut> | undefined,
  faction: TarkovPmcFactionChoice = "",
): PrestigeClosureTask[] {
  if (!tier || !taskSpecs) return [];
  const rootIds = new Set<string>();
  for (const cond of tier.conditions || []) {
    if (cond.type !== "taskStatus") continue;
    const tid = (cond.task?.id || "").trim();
    if (tid && taskSpecs[tid]) rootIds.add(tid);
  }
  if (!rootIds.size) return [];

  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: PrestigeClosureTask[] = [];

  const visit = (tid: string) => {
    if (visited.has(tid) || visiting.has(tid)) return;
    const spec = taskSpecs[tid];
    if (!spec) return;
    if (!taskVisibleForFaction(spec.faction_name, faction)) return;
    visiting.add(tid);
    for (const prereq of spec.prereq_ids || []) {
      if (prereq && taskSpecs[prereq]) visit(prereq);
    }
    visiting.delete(tid);
    visited.add(tid);
    ordered.push({ ...spec, isRoot: rootIds.has(tid) });
  };

  for (const tid of [...rootIds].sort()) {
    visit(tid);
  }
  return ordered;
}

export type PrestigeKeyNeed = {
  id: string;
  name: string;
  short_name: string;
  icon_link: string;
  types: string[];
  owned: boolean;
  maps: Array<{ id: string; slug: string; name: string }>;
  tasks: Array<{ id: string; name: string }>;
};

export function aggregatePrestigeKeys(
  closureTasks: readonly PrestigeClosureTask[],
  opts: {
    includeDone: boolean;
    doneSet: ReadonlySet<string>;
    ownedKeyIds: ReadonlySet<string>;
  },
): PrestigeKeyNeed[] {
  const byId = new Map<string, PrestigeKeyNeed>();
  for (const task of closureTasks) {
    if (!opts.includeDone && opts.doneSet.has(task.id)) continue;
    for (const nk of task.needed_keys || []) {
      const mapRef = nk.map;
      const mapId = (mapRef?.id || mapRef?.slug || "").trim();
      for (const keyRef of nk.keys || []) {
        const keyId = (keyRef.id || "").trim();
        if (!keyId) continue;
        let entry = byId.get(keyId);
        if (!entry) {
          entry = {
            id: keyId,
            name: keyRef.name || keyRef.slug || keyId,
            short_name: keyRef.slug || "",
            icon_link: keyRef.icon_link || "",
            types: [...(keyRef.types || [])],
            owned: opts.ownedKeyIds.has(keyId),
            maps: [],
            tasks: [],
          };
          byId.set(keyId, entry);
        }
        if (mapId && !entry.maps.some((m) => (m.id || m.slug) === mapId)) {
          entry.maps.push({
            id: mapRef?.id || "",
            slug: mapRef?.slug || "",
            name: mapRef?.name || mapRef?.slug || mapId,
          });
        }
        if (!entry.tasks.some((t) => t.id === task.id)) {
          entry.tasks.push({ id: task.id, name: task.name || task.id });
        }
      }
    }
  }
  return [...byId.values()].sort((a, b) => {
    if (a.owned !== b.owned) return Number(a.owned) - Number(b.owned);
    return a.name.localeCompare(b.name, "zh-CN");
  });
}

export type PrestigeTaskItemRef = {
  id: string;
  name: string;
  short_name: string;
  icon_link: string;
  types: string[];
};

export type PrestigeTaskItemSingle = {
  kind: "single";
  key: string;
  item: PrestigeTaskItemRef;
  found_in_raid: boolean;
  count: number;
  deducted: boolean;
  tasks: Array<{ id: string; name: string; count: number }>;
};

export type PrestigeTaskItemChoice = {
  kind: "choice";
  key: string;
  description: string;
  found_in_raid: boolean;
  count: number;
  items: PrestigeTaskItemRef[];
  tasks: Array<{ id: string; name: string; count: number }>;
};

export type PrestigeTaskItemSummary = {
  singles: PrestigeTaskItemSingle[];
  choices: PrestigeTaskItemChoice[];
  deductedCount: number;
};

function dedupeTaskItemObjectives(
  objectives: readonly TarkovPrestigeItemObjectiveOut[],
): TarkovPrestigeItemObjectiveOut[] {
  // 同一任务内常见 findItem + giveItem 重复描述同一物品与数量，优先保留 giveItem 避免翻倍计件
  const valid = objectives.filter(
    (obj) => ALLOWED_ITEM_OBJECTIVE_TYPES.has(obj.type) && (obj.items?.length ?? 0) > 0,
  );
  const sigKey = (obj: TarkovPrestigeItemObjectiveOut) => {
    const ids = (obj.items || [])
      .map((i) => (i.id || "").trim())
      .filter(Boolean)
      .sort()
      .join(",");
    return `${ids}|${Math.max(1, Math.trunc(Number(obj.count || 1)))}|${obj.found_in_raid ? 1 : 0}`;
  };
  const giveSigs = new Set(valid.filter((obj) => obj.type === "giveItem").map(sigKey));
  return valid.filter((obj) => {
    if (obj.type === "findItem" && giveSigs.has(sigKey(obj))) return false;
    return true;
  });
}

function toItemRef(raw: {
  id?: string;
  name?: string;
  short_name?: string;
  icon_link?: string;
  types?: string[];
}): PrestigeTaskItemRef {
  const id = (raw.id || "").trim();
  return {
    id,
    name: raw.name || raw.short_name || id,
    short_name: raw.short_name || "",
    icon_link: raw.icon_link || "",
    types: [...(raw.types || [])],
  };
}

export function aggregatePrestigeTaskItems(
  closureTasks: readonly PrestigeClosureTask[],
  opts: {
    includeDone: boolean;
    doneSet: ReadonlySet<string>;
    collectionOwnedIds: ReadonlySet<string>;
  },
): PrestigeTaskItemSummary {
  const singlesMap = new Map<string, PrestigeTaskItemSingle>();
  const choicesMap = new Map<string, PrestigeTaskItemChoice>();
  let deductedCount = 0;

  for (const task of closureTasks) {
    if (!opts.includeDone && opts.doneSet.has(task.id)) continue;
    const isCollector = (task.normalized_name || "").trim().toLowerCase() === "collector";
    const objs = dedupeTaskItemObjectives(task.item_objectives || []);
    for (const obj of objs) {
      const items = (obj.items || []).filter((i) => (i.id || "").trim());
      if (!items.length) continue;
      const fir = Boolean(obj.found_in_raid);
      const count = Math.max(1, Math.trunc(Number(obj.count || 1)));

      if (items.length > 1) {
        const sortedIds = items
          .map((i) => i.id.trim())
          .sort()
          .join(",");
        const choiceKey = `choice:${sortedIds}:${fir ? "fir" : "any"}`;
        let entry = choicesMap.get(choiceKey);
        if (!entry) {
          entry = {
            kind: "choice",
            key: choiceKey,
            description: obj.description || "",
            found_in_raid: fir,
            count: 0,
            items: items.map(toItemRef),
            tasks: [],
          };
          choicesMap.set(choiceKey, entry);
        } else if (!entry.description && obj.description) {
          entry.description = obj.description;
        }
        entry.count += count;
        const tRef = entry.tasks.find((t) => t.id === task.id);
        if (tRef) tRef.count += count;
        else entry.tasks.push({ id: task.id, name: task.name || task.id, count });
        continue;
      }

      const singleItem = toItemRef(items[0]!);
      if (isCollector && !opts.includeDone && opts.collectionOwnedIds.has(singleItem.id)) {
        deductedCount += count;
        continue;
      }
      const key = `${singleItem.id}:${fir ? "fir" : "any"}`;
      let entry = singlesMap.get(key);
      if (!entry) {
        entry = {
          kind: "single",
          key,
          item: singleItem,
          found_in_raid: fir,
          count: 0,
          deducted: isCollector && opts.collectionOwnedIds.has(singleItem.id),
          tasks: [],
        };
        singlesMap.set(key, entry);
      }
      entry.count += count;
      const tRef = entry.tasks.find((t) => t.id === task.id);
      if (tRef) tRef.count += count;
      else entry.tasks.push({ id: task.id, name: task.name || task.id, count });
    }
  }

  const singles = [...singlesMap.values()].sort((a, b) => {
    if (a.found_in_raid !== b.found_in_raid) {
      return Number(b.found_in_raid) - Number(a.found_in_raid);
    }
    return a.item.name.localeCompare(b.item.name, "zh-CN");
  });
  const choices = [...choicesMap.values()].sort((a, b) => {
    if (a.found_in_raid !== b.found_in_raid) {
      return Number(b.found_in_raid) - Number(a.found_in_raid);
    }
    return (a.description || a.key).localeCompare(b.description || b.key, "zh-CN");
  });
  return { singles, choices, deductedCount };
}

export type PrestigeHideoutStep = {
  stationId: string;
  stationName: string;
  stationSlug: string;
  currentLevel: number;
  targetLevel: number;
  fromLevel: number;
  isDirect: boolean;
};

export type PrestigeHideoutNeedsSummary = {
  steps: PrestigeHideoutStep[];
  materials: HideoutUpgradeItemNeed[];
  fleaTotal: number | null;
};

/**
 * 递归展开转生所需藏身处设施及其全部前置设施等级目标，
 * 复用 aggregateHideoutUpgradeRanges / hideoutUpgradeMaterialItems / hideoutUpgradeFleaCost 算缺口材料与跳蚤估价。
 */
export function expandPrestigeHideoutNeeds(
  tier: TarkovPrestigeTierOut | undefined,
  stations: readonly HideoutStationSpec[] | undefined,
  currentLevels: Record<string, number>,
  stashFloor = TARKOV_STASH_FLOOR_STANDARD,
  opts: { includeDone?: boolean } = {},
): PrestigeHideoutNeedsSummary {
  if (!tier || !stations?.length) {
    return { steps: [], materials: [], fleaTotal: null };
  }
  const byId = indexHideoutStations(stations as HideoutStationSpec[]);
  const directIds = new Set<string>();
  const targetById = new Map<string, number>();

  for (const cond of tier.conditions || []) {
    if (cond.type !== "hideoutStation") continue;
    const sid = (cond.station?.id || "").trim();
    const target = Math.trunc(Number(cond.station_level ?? cond.count ?? 0));
    if (!sid || !byId.has(sid) || target <= 0) continue;
    directIds.add(sid);
    targetById.set(sid, Math.max(targetById.get(sid) ?? 0, target));
  }
  if (!targetById.size) {
    return { steps: [], materials: [], fleaTotal: null };
  }

  // 不动点递归展开所有前置设施要求
  let changed = true;
  while (changed) {
    changed = false;
    for (const [sid, targetLvl] of [...targetById.entries()]) {
      const station = byId.get(sid);
      if (!station) continue;
      const startLvl = opts.includeDone
        ? hideoutDefaultLevel(station, stashFloor)
        : (currentLevels[sid] ?? hideoutDefaultLevel(station, stashFloor));
      for (let lvl = startLvl + 1; lvl <= targetLvl; lvl += 1) {
        const spec = hideoutLevelSpec(station, lvl);
        for (const req of spec?.station_requirements || []) {
          const reqId = (req.station_id || "").trim();
          const reqLvl = Math.trunc(Number(req.level || 0));
          if (!reqId || !byId.has(reqId) || reqLvl <= 0) continue;
          const prev = targetById.get(reqId) ?? 0;
          if (reqLvl > prev) {
            targetById.set(reqId, reqLvl);
            changed = true;
          }
        }
      }
    }
  }

  const steps: PrestigeHideoutStep[] = [];
  const ranges: HideoutUpgradeRange[] = [];
  for (const [sid, targetLevel] of targetById.entries()) {
    const station = byId.get(sid);
    if (!station) continue;
    const defaultLevel = hideoutDefaultLevel(station, stashFloor);
    const currentLevel = currentLevels[sid] ?? defaultLevel;
    const fromLevel = opts.includeDone ? defaultLevel : currentLevel;
    if (!opts.includeDone && currentLevel >= targetLevel) continue;
    steps.push({
      stationId: sid,
      stationName: station.name || station.slug || sid,
      stationSlug: station.slug || sid,
      currentLevel,
      targetLevel,
      fromLevel,
      isDirect: directIds.has(sid),
    });
    if (fromLevel < targetLevel) {
      ranges.push({ stationId: sid, from: fromLevel, to: targetLevel });
    }
  }
  steps.sort((a, b) => {
    if (a.isDirect !== b.isDirect) return Number(b.isDirect) - Number(a.isDirect);
    return a.stationName.localeCompare(b.stationName, "zh-CN");
  });

  const rawMaterials = aggregateHideoutUpgradeRanges(stations as HideoutStationSpec[], ranges);
  const materials = hideoutUpgradeMaterialItems(rawMaterials);
  const fleaTotal = hideoutUpgradeFleaCost(materials);
  return { steps, materials, fleaTotal };
}

const ROUBLE_ITEM_ID = "5449016a4bdc2d6f028b456f";

const SKILL_DISPLAY_NAMES: Record<string, string> = {
  strength: "力量",
  endurance: "耐力",
  charisma: "魅力",
  vitality: "活力",
  health: "健康",
  metabolism: "代谢",
  attention: "注意力",
  perception: "感知",
  intellect: "智力",
  memory: "记忆",
  "stress resistance": "抗压",
  immunity: "免疫",
  search: "搜索",
  crafting: "制作",
  "hideout management": "藏身处管理",
};

export function tarkovSkillDisplayName(raw: string | null | undefined): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  return SKILL_DISPLAY_NAMES[trimmed.toLowerCase()] ?? trimmed;
}

const COMPACT_CURRENCY_SYMBOLS: Record<string, string> = {
  RUB: "₽",
  "₽": "₽",
  USD: "$",
  $: "$",
  EUR: "€",
  "€": "€",
};

function trimCompactDigits(val: number, maxDecimals: number): string {
  return val
    .toFixed(maxDecimals)
    .replace(/\.0+$/, "")
    .replace(/(\.\d*?)0+$/, "$1");
}

export function formatCompactMoney(value: number | null | undefined, currency = "RUB"): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  const code = (currency || "RUB").trim().toUpperCase();
  const symbol = COMPACT_CURRENCY_SYMBOLS[code];
  let body: string;
  if (abs >= 1_000_000) {
    body = `${trimCompactDigits(abs / 1_000_000, abs >= 10_000_000 ? 1 : 2)}M`;
  } else if (abs >= 10_000) {
    body = `${trimCompactDigits(abs / 1_000, abs >= 100_000 ? 0 : 1)}K`;
  } else {
    body = Math.round(abs).toLocaleString("en-US");
  }
  if (symbol) return `${sign}${symbol}${body}`;
  return `${sign}${body} ${code}`;
}

export function formatTransferRatePct(rate: number | null | undefined): string {
  const num = Number(rate ?? 0);
  if (!Number.isFinite(num) || num <= 0) return "0%";
  const pct = num <= 1 ? num * 100 : num;
  return `${Math.round(pct * 10) / 10}%`;
}

export type PrestigeRewardChipKind =
  | "skill"
  | "standing"
  | "item"
  | "dogtag"
  | "hideout"
  | "appearance"
  | "achievement"
  | "secondary";

export type PrestigeRewardChip = {
  key: string;
  kind: PrestigeRewardChipKind;
  label: string;
  rawLabel?: string;
  icon?: string;
  href?: string;
  customizationType?: string;
};

export type ClassifiedPrestigeRewards = {
  primary: PrestigeRewardChip[];
  secondary: PrestigeRewardChip[];
  stubCount: number;
  secondaryToggleLabel: string;
};

const SECONDARY_CUSTOMIZATION_TYPES = new Set([
  "gestures",
  "mannequinpose",
  "environmentui",
  "voice",
]);

const HIDEOUT_CUSTOMIZATION_TYPES = new Set(["地板", "墙", "天花板", "靶场标记"]);
const POSE_GESTURE_TYPES = new Set(["gestures", "mannequinpose"]);
const PRIMARY_REWARD_LIMIT = 7;

function isStubReward(name: string, customizationType: string): boolean {
  if (customizationType.toLowerCase() === "stub") return true;
  if (/stubcaption/i.test(name)) return true;
  if (/^ui\/quest\/reward\/stub/i.test(name)) return true;
  return false;
}

function isSecondaryCustomization(name: string, customizationType: string): boolean {
  if (SECONDARY_CUSTOMIZATION_TYPES.has(customizationType.toLowerCase())) return true;
  if (/^hideout\/mannequin\/pose\//i.test(name)) return true;
  return false;
}

function cleanPoseLabel(name: string): string {
  const match = name.match(/^hideout\/mannequin\/pose\/(.+)$/i);
  if (!match) return name;
  return `假人姿势：${match[1]}`;
}

export function classifyPrestigeRewards(
  tier: TarkovPrestigeTierOut | undefined,
): ClassifiedPrestigeRewards {
  const rewards = tier?.rewards;
  if (!rewards) {
    return { primary: [], secondary: [], stubCount: 0, secondaryToggleLabel: "" };
  }

  const primary: PrestigeRewardChip[] = [];
  const secondary: PrestigeRewardChip[] = [];
  let stubCount = 0;

  for (const row of rewards.skill_level_reward || []) {
    const name = (row.name || "").trim();
    if (!name) continue;
    primary.push({
      key: `sk-${name}`,
      kind: "skill",
      label: `${tarkovSkillDisplayName(name)} +${row.level ?? 0}`,
      rawLabel: `${name} +${row.level ?? 0}`,
    });
  }

  for (const row of rewards.trader_standing || []) {
    const name = row.name || row.slug || row.id || "商人";
    const val = Number(row.standing ?? 0);
    primary.push({
      key: `ts-${row.id || name}`,
      kind: "standing",
      label: `${name} 好感 ${val >= 0 ? "+" : ""}${val}`,
    });
  }

  for (const row of rewards.items || []) {
    if (!row?.id) continue;
    const count = Math.max(1, Math.trunc(Number(row.count ?? 1)));
    const base = row.name || row.slug || row.id;
    primary.push({
      key: `it-${row.id}`,
      kind: "item",
      label: count > 1 ? `${base} ×${count}` : base,
      icon: row.icon_link || undefined,
      href: itemHrefFromTypes(row.id, row.types || []),
    });
  }

  for (const row of rewards.customization || []) {
    const rawName = (row.name || row.id || "").trim();
    const custType = (row.customization_type || "").trim();
    if (!rawName && !custType) continue;
    if (isStubReward(rawName, custType)) {
      stubCount += 1;
      continue;
    }
    if (isSecondaryCustomization(rawName, custType)) {
      const cleaned = cleanPoseLabel(rawName);
      secondary.push({
        key: `cu-${row.id || rawName}`,
        kind: "secondary",
        label: cleaned,
        rawLabel: cleaned !== rawName ? rawName : undefined,
        icon: row.image_link || undefined,
        customizationType: custType,
      });
      continue;
    }
    const lowerType = custType.toLowerCase();
    const kind: PrestigeRewardChipKind =
      lowerType === "dogtags"
        ? "dogtag"
        : HIDEOUT_CUSTOMIZATION_TYPES.has(custType)
          ? "hideout"
          : "appearance";
    primary.push({
      key: `cu-${row.id || rawName}`,
      kind,
      label: rawName || custType,
      icon: row.image_link || undefined,
      customizationType: custType,
    });
  }

  for (const row of rewards.achievement || []) {
    const name = (row.name || row.id || "").trim();
    if (!name) continue;
    primary.push({
      key: `ac-${row.id || name}`,
      kind: "achievement",
      label: `成就：${name}`,
      icon: row.image_link || undefined,
    });
  }

  if (primary.length > PRIMARY_REWARD_LIMIT) {
    const overflow = primary.splice(PRIMARY_REWARD_LIMIT);
    secondary.unshift(...overflow);
  }

  let secondaryToggleLabel = "";
  if (secondary.length > 0) {
    const allPoseOrGesture = secondary.every((item) => {
      const t = (item.customizationType || "").toLowerCase();
      return POSE_GESTURE_TYPES.has(t);
    });
    secondaryToggleLabel = allPoseOrGesture
      ? `+${secondary.length} 项姿势/动作`
      : `+${secondary.length} 项更多奖励`;
  }

  return { primary, secondary, stubCount, secondaryToggleLabel };
}

export type PrestigeConditionPlayerLevelItem = {
  key: string;
  need: number;
  have: number;
  met: boolean;
};

export type PrestigeConditionTaskItem = {
  key: string;
  taskId: string;
  name: string;
  traderSlug: string;
  traderName: string;
  minPlayerLevel: number;
  met: boolean;
  description: string;
};

export type PrestigeConditionHideoutItem = {
  key: string;
  stationId: string;
  slug: string;
  name: string;
  have: number;
  need: number;
  met: boolean;
};

export type PrestigeConditionSkillItem = {
  key: string;
  rawName: string;
  displayName: string;
  need: number;
};

export type PrestigeConditionHaveItem = {
  key: string;
  isRouble: boolean;
  itemName: string;
  count: number;
  foundInRaid: boolean;
  description: string;
};

export type PrestigeConditionOtherItem = {
  key: string;
  title: string;
  optional: boolean;
};

export type PrestigeConditionsSummary = {
  playerLevels: PrestigeConditionPlayerLevelItem[];
  tasks: PrestigeConditionTaskItem[];
  hideoutStations: PrestigeConditionHideoutItem[];
  skills: PrestigeConditionSkillItem[];
  haveItems: PrestigeConditionHaveItem[];
  others: PrestigeConditionOtherItem[];
  totalCount: number;
  metCount: number;
  percent: number;
};

export function summarizePrestigeConditions(
  tier: TarkovPrestigeTierOut | undefined,
  ctx: {
    playerLevel: number;
    hideoutLevels: Record<string, number>;
    doneSet: ReadonlySet<string>;
    taskSpecs?: Record<string, TarkovPrestigeTaskSpecOut>;
  },
): PrestigeConditionsSummary {
  const playerLevels: PrestigeConditionPlayerLevelItem[] = [];
  const tasks: PrestigeConditionTaskItem[] = [];
  const hideoutStations: PrestigeConditionHideoutItem[] = [];
  const skills: PrestigeConditionSkillItem[] = [];
  const haveItems: PrestigeConditionHaveItem[] = [];
  const others: PrestigeConditionOtherItem[] = [];

  const conditions = tier?.conditions || [];
  conditions.forEach((cond, idx) => {
    const key = cond.id || `${cond.type}-${idx}`;
    if (cond.type === "playerLevel") {
      const need = Number(cond.player_level ?? cond.count ?? 0);
      const have = ctx.playerLevel;
      playerLevels.push({ key, need, have, met: have >= need });
      return;
    }
    if (cond.type === "taskStatus") {
      const taskId = (cond.task?.id || "").trim();
      const spec = taskId ? ctx.taskSpecs?.[taskId] : undefined;
      tasks.push({
        key,
        taskId,
        name: spec?.name || cond.task?.name || taskId || "门控任务",
        traderSlug: spec?.trader_slug || cond.task?.trader_slug || "",
        traderName: spec?.trader_name || cond.task?.trader_name || "",
        minPlayerLevel: Number(spec?.min_player_level ?? 0),
        met: Boolean(taskId && ctx.doneSet.has(taskId)),
        description: cond.description || "",
      });
      return;
    }
    if (cond.type === "hideoutStation") {
      const stationId = (cond.station?.id || "").trim();
      const need = Number(cond.station_level ?? cond.count ?? 0);
      const have = ctx.hideoutLevels[stationId] ?? 0;
      hideoutStations.push({
        key,
        stationId,
        slug: cond.station?.slug || stationId,
        name: cond.station?.name || cond.station?.slug || stationId || "藏身处设施",
        have,
        need,
        met: have >= need,
      });
      return;
    }
    if (cond.type === "skill") {
      const rawName = (cond.skill_name || "").trim() || "技能";
      const need = Number(cond.skill_level ?? cond.count ?? 0);
      skills.push({
        key,
        rawName,
        displayName: tarkovSkillDisplayName(rawName),
        need,
      });
      return;
    }
    if (cond.type === "haveItem") {
      const first = cond.items?.[0];
      const isRouble = first?.id === ROUBLE_ITEM_ID;
      haveItems.push({
        key,
        isRouble,
        itemName: first?.name || cond.description || "物品",
        count: Number(cond.count ?? 1),
        foundInRaid: Boolean(cond.found_in_raid),
        description: cond.description || "",
      });
      return;
    }
    others.push({
      key,
      title: cond.description || cond.type || "其他条件",
      optional: Boolean(cond.optional),
    });
  });

  const totalCount = conditions.length;
  const metCount =
    playerLevels.filter((item) => item.met).length +
    tasks.filter((item) => item.met).length +
    hideoutStations.filter((item) => item.met).length;
  const percent = totalCount > 0 ? Math.round((metCount / totalCount) * 100) : 0;

  return {
    playerLevels,
    tasks,
    hideoutStations,
    skills,
    haveItems,
    others,
    totalCount,
    metCount,
    percent,
  };
}
