import { MAPS_HREF, traderDisplayName } from "@/features/guides/tarkov/model/tarkovHomeNav";
import { logMapHref } from "@/features/guides/tarkov/model/tarkovGameLogs";
import {
  parseTarkovPmcFaction,
  taskVisibleForFaction,
} from "@/features/guides/tarkov/model/tarkovPmcFaction";
import { taskVisibleForPrestige } from "@/features/guides/tarkov/model/tarkovPrestige";
import {
  orderObjectiveTypes,
  tarkovObjectiveTypeLabel,
} from "@/features/guides/tarkov/model/tarkovTaskObjective";
import {
  isRaidPrepAutoMapKind,
  mapSlugKeys,
  normalizeRaidPrepMapId,
  raidPrepMapOptions,
} from "@/features/guides/tarkov/model/tarkovMapSlugs";

import {
  isFiniteNumber,
  mapLayerFloorBands,
  overlayFloorForPoint,
  overlayFloorForSpan,
  overlayVisibleOnFloor,
  pointsHeightSpan,
  raidPrepPointKey,
  spansOverlap,
  uniqueRaidPrepPoints,
  validPoints,
  zoneAnchorPoint,
  zoneHeightSpan,
  type RaidPrepFloorAt,
  type RaidPrepFloorBand,
  type RaidPrepFloorBounds,
  type RaidPrepFloorExtent,
  type RaidPrepHeightSpan,
  type RaidPrepLocationRef as LocationRef,
  type RaidPrepPoint,
  type RaidPrepZoneLike as ZoneLike,
} from "./tarkovRaidPrepFloors";
import {
  collectRaidPrepFailChips,
  displayRaidPrepTaskName,
  isGarbledTarkovName,
  isTarkovHexId,
  tarkovFailConditionTypeLabel,
  tarkovReadableName,
} from "./tarkovRaidPrepText";
import {
  RAID_PREP_OBJ_DONE_STORAGE,
  RAID_PREP_STATE_OBJECTIVE_MAX,
  clipRaidPrepStateObjectiveDones,
  importGuestRaidPrepObjectiveDone,
  indexObjectiveDones,
  mergeGuestRaidPrepObjectiveDone,
  mergeRaidPrepSkipMaps,
  objectiveDoneKey,
  objectiveDonesToSkipMap,
  objectivePairsToSkipMap,
  parseRaidPrepObjectiveDone,
  parseRaidPrepObjectiveDoneStore,
  planRaidPrepObjectiveToggle,
  raidPrepObjectiveDoneLegacyScopes,
  raidPrepObjectiveDoneScope,
  raidPrepSkipMapForViewer,
  raidPrepSkipMapsEqual,
  readRaidPrepObjectiveDone,
  readRaidPrepObjectiveDoneWithLegacy,
  serializeRaidPrepObjectiveDone,
  skipMapToObjectiveDones,
  toggleRaidPrepObjectiveDone,
  userMarkedObjective,
  writeRaidPrepObjectiveDone,
  type RaidPrepCompletedUser,
  type RaidPrepObjectiveDoneLike,
  type RaidPrepSkipMap,
  type StoredObjectiveDone,
} from "./tarkovRaidPrepObjectiveDone";
import {
  RAID_PREP_SUMMARY_BRING_GROUP_LABEL,
  RAID_PREP_SUMMARY_BRING_TYPES,
  RAID_PREP_SUMMARY_SHOOT_TYPE,
  collectRaidPrepBringKit,
  expandRaidPrepSummaryItemLines,
  isRaidPrepSummaryBringType,
  isRaidPrepSummaryShootType,
  orderRaidPrepSummaryTypeColumns,
  raidPrepObjectiveCount,
  raidPrepSummaryColumnType,
  raidPrepSummaryHasBringTypes,
  raidPrepSummaryHasShootTypes,
  raidPrepTaskIdsForParticipant,
  type RaidPrepSummaryBringSlot,
  type RaidPrepSummaryItemGrid,
  type RaidPrepSummaryItemLine,
  type RaidPrepSummaryShootSlot,
} from "./tarkovRaidPrepSummaryTable";
import {
  RAID_PREP_LABEL_CLUSTER_GAP,
  RAID_PREP_LABEL_CLUSTER_PX,
  clusterRaidPrepOverlayLabels,
  hydrateRaidPrepCatalogRows,
  mergeRaidPrepGeometryItems,
  missingRaidPrepGeometryIds,
  raidPrepGeometryQueryKey,
  raidPrepVirtualWindow,
  type RaidPrepLabelClusterOpts,
  type RaidPrepOverlayLabel,
  type RaidPrepOverlayLabelItem,
  type RaidPrepVirtualWindow,
} from "./tarkovRaidPrepClustering";

export {
  mapLayerFloorBands,
  overlayFloorForPoint,
  overlayFloorForSpan,
  overlayVisibleOnFloor,
  pointsHeightSpan,
  spansOverlap,
  zoneHeightSpan,
  type RaidPrepFloorAt,
  type RaidPrepFloorBand,
  type RaidPrepFloorBounds,
  type RaidPrepFloorExtent,
  type RaidPrepHeightSpan,
  type RaidPrepPoint,
};
export {
  collectRaidPrepFailChips,
  displayRaidPrepTaskName,
  isGarbledTarkovName,
  isTarkovHexId,
  tarkovFailConditionTypeLabel,
  tarkovReadableName,
};
export {
  RAID_PREP_OBJ_DONE_STORAGE,
  RAID_PREP_STATE_OBJECTIVE_MAX,
  clipRaidPrepStateObjectiveDones,
  importGuestRaidPrepObjectiveDone,
  mergeGuestRaidPrepObjectiveDone,
  mergeRaidPrepSkipMaps,
  objectiveDonesToSkipMap,
  objectivePairsToSkipMap,
  parseRaidPrepObjectiveDone,
  parseRaidPrepObjectiveDoneStore,
  planRaidPrepObjectiveToggle,
  raidPrepObjectiveDoneLegacyScopes,
  raidPrepObjectiveDoneScope,
  raidPrepSkipMapForViewer,
  raidPrepSkipMapsEqual,
  readRaidPrepObjectiveDone,
  readRaidPrepObjectiveDoneWithLegacy,
  serializeRaidPrepObjectiveDone,
  skipMapToObjectiveDones,
  toggleRaidPrepObjectiveDone,
  userMarkedObjective,
  writeRaidPrepObjectiveDone,
  type RaidPrepCompletedUser,
  type RaidPrepObjectiveDoneLike,
  type RaidPrepSkipMap,
  type StoredObjectiveDone,
};
export {
  RAID_PREP_SUMMARY_BRING_GROUP_LABEL,
  RAID_PREP_SUMMARY_BRING_TYPES,
  RAID_PREP_SUMMARY_SHOOT_TYPE,
  collectRaidPrepBringKit,
  expandRaidPrepSummaryItemLines,
  isRaidPrepSummaryBringType,
  isRaidPrepSummaryShootType,
  orderRaidPrepSummaryTypeColumns,
  raidPrepObjectiveCount,
  raidPrepSummaryColumnType,
  raidPrepSummaryHasBringTypes,
  raidPrepSummaryHasShootTypes,
  raidPrepTaskIdsForParticipant,
  type RaidPrepSummaryBringSlot,
  type RaidPrepSummaryItemGrid,
  type RaidPrepSummaryItemLine,
  type RaidPrepSummaryShootSlot,
};
export {
  RAID_PREP_LABEL_CLUSTER_GAP,
  RAID_PREP_LABEL_CLUSTER_PX,
  clusterRaidPrepOverlayLabels,
  hydrateRaidPrepCatalogRows,
  mergeRaidPrepGeometryItems,
  missingRaidPrepGeometryIds,
  raidPrepGeometryQueryKey,
  raidPrepVirtualWindow,
  type RaidPrepLabelClusterOpts,
  type RaidPrepOverlayLabel,
  type RaidPrepOverlayLabelItem,
  type RaidPrepVirtualWindow,
};

/** 地图 slug 助手搬到轻模块 tarkovMapSlugs（外壳常驻）；这里保留再导出。 */
export {
  MAP_SLUG_EQUIV_GROUPS,
  RAID_PREP_AUTO_MAP_KINDS,
  isRaidPrepAutoMapKind,
  mapSlugKeys,
  normalizeRaidPrepMapId,
  raidPrepMapOptions,
  type RaidPrepMapOption,
} from "@/features/guides/tarkov/model/tarkovMapSlugs";

export const RAID_PREP_MAX_SELECTED = 40;

export const RAID_PREP_LIST_SCOPES = ["all", "picked", "active", "todo", "done"] as const;

export type RaidPrepListScope = (typeof RAID_PREP_LIST_SCOPES)[number];

export type RaidPrepTaskProgressStatus = "active" | "todo" | "done";

export const RAID_PREP_LIST_SCOPE_LABELS: Record<RaidPrepListScope, string> = {
  all: "全部",
  picked: "已选",
  active: "进行中",
  todo: "未完成",
  done: "已完成",
};

/** 进行中任务在地图侧栏再按是否属于当前图分段。 */
export const RAID_PREP_ACTIVE_MAP_GROUP_LABELS = {
  onMap: "本地图任务",
  offMap: "非本地图任务",
} as const;

/** 与个人中心任务管理下拉一致：未完成 / 进行中 / 已完成。 */
export const RAID_PREP_STATUS_SELECT_OPTIONS: readonly {
  value: RaidPrepTaskProgressStatus;
  label: string;
}[] = [
  { value: "todo", label: RAID_PREP_LIST_SCOPE_LABELS.todo },
  { value: "active", label: RAID_PREP_LIST_SCOPE_LABELS.active },
  { value: "done", label: RAID_PREP_LIST_SCOPE_LABELS.done },
];

/** 原文写明「任意」且候选不少于这么多种时，收成一条，文案用目标描述。 */
export const RAID_PREP_ANY_OF_MIN = 4;

export const RAID_PREP_TASK_COLORS = [
  "#e8c36a",
  "#6cb6ff",
  "#6fbf4a",
  "#e08a2c",
  "#d44a4a",
  "#c77dff",
  "#4ab8b8",
  "#f0a3c2",
] as const;

export type RaidPrepOverlayStep = {
  id: string;
  text: string;
  optional: boolean;
  active: boolean;
};

export type TarkovRaidPrepOverlay = {
  key: string;
  taskId: string;
  kind: "zone" | "spawn";
  color: string;
  title: string;
  subtitle: string;
  /** 当前图全部步骤；active 对应该处目标。 */
  steps: RaidPrepOverlayStep[];
  traderSlug: string;
  keyNames: string[];
  /** 同任务其它点要钥匙时，本点明确标「不需要钥匙」。 */
  showNoKey: boolean;
  /** 来自目标 optional；可选目标在地图上单独标出。 */
  optional: boolean;
  /** 该点对应的目标 id；当前用户勾完后从自己的地图上拿掉。 */
  objectiveId: string;
  /** 当前用户已勾完、仍因队友未完成而画出：地图上标「帮」。 */
  done?: boolean;
  /** 当前勾选的人里，还没做完该步骤的。 */
  neededBy?: RaidPrepMapParticipant[];
  outline: RaidPrepPoint[];
  points: RaidPrepPoint[];
  height: RaidPrepHeightSpan | null;
};

type PossibleLocationLike = LocationRef & {
  positions?: Array<{ x?: number | null; z?: number | null }> | null;
};

export type RaidPrepNamedRef = {
  id?: string | null;
  slug?: string | null;
  name?: string | null;
  icon_link?: string | null;
  types?: string[] | null;
  trader_id?: string | null;
  trader_slug?: string | null;
  trader_name?: string | null;
};

export type RaidPrepObjectiveLike = {
  id?: string | null;
  type?: string | null;
  description?: string | null;
  optional?: boolean | null;
  count?: number | null;
  found_in_raid?: boolean | null;
  maps?: RaidPrepNamedRef[] | null;
  items?: RaidPrepNamedRef[] | null;
  required_keys?: RaidPrepNamedRef[][] | null;
  zones?: ZoneLike[] | null;
  possible_locations?: PossibleLocationLike[] | null;
};

export type RaidPrepFailConditionLike = {
  id?: string | null;
  type?: string | null;
  description?: string | null;
  status?: string[] | null;
  tasks?: RaidPrepNamedRef[] | null;
  exit_status?: string[] | null;
  trader?: RaidPrepNamedRef | null;
  maps?: RaidPrepNamedRef[] | null;
  target_names?: string[] | null;
  time_from_hour?: number | null;
  time_until_hour?: number | null;
  use_any?: RaidPrepNamedRef[] | null;
  items?: RaidPrepNamedRef[] | null;
  zones?: Array<{ name?: string | null }> | null;
};

export type RaidPrepFailChipTask = {
  id: string;
  name: string;
  traderSlug: string;
  traderName: string;
};

export type RaidPrepFailChip = {
  type: string;
  text: string;
  tasks?: RaidPrepFailChipTask[];
};

export type RaidPrepTaskLike = {
  id: string;
  name?: string | null;
  normalized_name?: string | null;
  trader_slug?: string | null;
  trader_name?: string | null;
  objectives?: RaidPrepObjectiveLike[] | null;
  needed_keys?: Array<{
    map?: { slug?: string | null } | null;
    keys?: RaidPrepNamedRef[] | null;
  }> | null;
  fail_conditions?: RaidPrepFailConditionLike[] | null;
};

export type RaidPrepNeededItem = {
  id: string;
  name: string;
  icon_link: string;
  types: string[];
  count: number;
  found_in_raid: boolean;
  optional: boolean;
  kind: "key" | "item";
  role: string;
  /** 上游 objective.type，用于按类型分列。 */
  objectiveType: string;
  /** 原文「任意某一类」的候选。有值时本条是汇总，name 用目标描述。 */
  anyOf?: RaidPrepNeededItem[];
};

export type RaidPrepHintItem = {
  id: string;
  name: string;
  icon_link: string;
  count: number;
};

export type RaidPrepNamedMap = {
  slug: string;
  label: string;
};

export type RaidPrepObjectiveHint = {
  id: string;
  text: string;
  optional: boolean;
  keyNames: string[];
  /** 目标 items：原文旁挂图+名称，不改步骤文案。 */
  items?: RaidPrepHintItem[];
  objectiveType?: string;
  /** 同一条目标上、当前分组地图以外的合法地点（OR）。 */
  altMaps?: RaidPrepNamedMap[];
  /** dump 顺序的全部地点，组标题用。 */
  maps?: RaidPrepNamedMap[];
};

/** 跨地图任务：当前图以外的目标，按地图分组提示。 */
export type RaidPrepOtherMapLine = {
  id: string;
  text: string;
};

export type RaidPrepOtherMapGroup = {
  mapSlug: string;
  mapLabel: string;
  lines: RaidPrepOtherMapLine[];
};

/** 全部步骤按 dump 顺序排；本图可勾选，其它图同样可勾选但置灰。 */
export type RaidPrepSequenceGroup = {
  mapSlug: string;
  mapLabel: string;
  onThisMap: boolean;
  objectives: RaidPrepObjectiveHint[];
  /** 组内步骤共用的备选图；不一致则为空，改看每条 altMaps。 */
  altMaps: RaidPrepNamedMap[];
};

export type RaidPrepTaskSummary = {
  taskId: string;
  taskName: string;
  traderSlug: string;
  traderName: string;
  /** 按 objective.type 分组的物品（仅带 items 的目标）。 */
  itemsByType: Record<string, RaidPrepNeededItem[]>;
  keys: RaidPrepNeededItem[];
  /** 当前地图未勾掉的击杀目标（总结表单独一列）。 */
  shootSlots: RaidPrepSummaryShootSlot[];
  /** 当前地图适用的全部目标类型（含无物品的 mark / visit 等）。 */
  types: string[];
  /** 当前地图适用的目标文案（任务详情「目标」描述）。 */
  objectiveLines: string[];
  /** 当前地图全部目标（含已勾掉），供勾选进度。 */
  objectives: RaidPrepObjectiveHint[];
  /** 全部步骤按 dump 顺序，含其它图。 */
  sequenceGroups: RaidPrepSequenceGroup[];
  /** 本图任务本身有钥匙（与个人/房间勾选无关）。 */
  hasMapKeys: boolean;
  /** 当前用户已勾完本图必做步骤。 */
  mapComplete: boolean;
  /** 其他地图的步骤（账号进度账跨图勾选，这里展示删除线）。 */
  otherMapGroups: RaidPrepOtherMapGroup[];
  /** 失败条件芯片（任务级，不按图裁剪）。 */
  failChips: RaidPrepFailChip[];
};

const EMPTY_SKIP: ReadonlySet<string> = new Set();

/** 地图悬浮窗 / 标签用的参与者，去空白与重复（有 userId 时按人去重）。 */
export type RaidPrepMapParticipant = {
  name: string;
  userId?: number;
};

export function raidPrepPersonKey(person: { name: string; userId?: number }): string {
  return person.userId != null ? `id:${person.userId}` : `name:${person.name}`;
}

export function raidPrepParticipants(
  people: readonly { name?: string | null; userId?: number | null }[] | null | undefined,
): RaidPrepMapParticipant[] {
  const seen = new Set<string>();
  const out: RaidPrepMapParticipant[] = [];
  for (const person of people || []) {
    const name = (person.name || "").trim();
    if (!name) continue;
    const userId =
      typeof person.userId === "number" && Number.isFinite(person.userId)
        ? person.userId
        : undefined;
    const row = userId != null ? { name, userId } : { name };
    const key = raidPrepPersonKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

/** 任务点位筛选：按勾选并集收集房间内的人，顺序与首次出现一致。 */
export function collectRaidPrepQuestFilterPeople(
  byTask:
    | ReadonlyMap<string, readonly { name?: string | null; userId?: number | null }[]>
    | null
    | undefined,
): RaidPrepMapParticipant[] {
  if (!byTask) return [];
  const flat: { name?: string | null; userId?: number | null }[] = [];
  for (const people of byTask.values()) {
    for (const person of people) flat.push(person);
  }
  return raidPrepParticipants(flat);
}

/** 侧栏任务树：有参与者用参与者；否则挂当前用户自己的名字（单人也走多人样式）。 */
export function collectRaidPrepQuestFilterPeopleOrSelf(
  byTask:
    | ReadonlyMap<string, readonly { name?: string | null; userId?: number | null }[]>
    | null
    | undefined,
  self?: { name?: string | null; userId?: number | null },
): RaidPrepMapParticipant[] {
  const people = collectRaidPrepQuestFilterPeople(byTask);
  if (people.length) return people;
  const name = (self?.name || "").trim() || "我";
  const userId =
    typeof self?.userId === "number" && Number.isFinite(self.userId) && self.userId > 0
      ? self.userId
      : undefined;
  return raidPrepParticipants([{ name, userId }]);
}

/** 父级「任务」：全开则全关并记下所有人；未全开则全开。 */
export function nextQuestPeopleParentSelection(
  personKeys: readonly string[],
  parentOn: boolean,
): { showQuests: boolean; offKeys: string[] } {
  if (parentOn) {
    return { showQuests: false, offKeys: [...personKeys] };
  }
  return { showQuests: true, offKeys: [] };
}

/**
 * 点一个人。父级关着时只开这个人（避免 off 集合还是空的、勾一下变成反选）。
 * 已开则按当前 off 切换。
 */
export function nextQuestPersonSelection(
  personKeys: readonly string[],
  offKeys: ReadonlySet<string>,
  showQuests: boolean,
  toggledKey: string,
): { showQuests: true; offKeys: string[] } {
  if (!showQuests) {
    return {
      showQuests: true,
      offKeys: personKeys.filter((key) => key && key !== toggledKey),
    };
  }
  const next = new Set(offKeys);
  if (next.has(toggledKey)) next.delete(toggledKey);
  else next.add(toggledKey);
  return { showQuests: true, offKeys: [...next] };
}

/** 默认只勾自己；人不够或找不到自己时不改。 */
export function defaultQuestPersonOffKeys(
  people: readonly RaidPrepMapParticipant[],
  selfUserId: number | null | undefined,
): string[] | null {
  if (people.length < 2) return null;
  if (selfUserId == null || !Number.isFinite(selfUserId) || selfUserId <= 0) {
    return null;
  }
  const self = people.find((person) => person.userId === selfUserId);
  if (!self) return null;
  const selfKey = raidPrepPersonKey(self);
  return people.map((person) => raidPrepPersonKey(person)).filter((key) => key !== selfKey);
}

/** `selectedKeys` 为 null 表示不过滤；空集合表示全关。无参与者的点位在有人选中时仍显示。 */
export function raidPrepQuestOverlayVisible(
  people: readonly RaidPrepMapParticipant[],
  selectedKeys: ReadonlySet<string> | null,
): boolean {
  if (selectedKeys == null) return true;
  if (!selectedKeys.size) return false;
  if (!people.length) return true;
  return people.some((person) => selectedKeys.has(raidPrepPersonKey(person)));
}

const CACHED_MAP_OPTIONS = raidPrepMapOptions();
const MAP_OPTION_BY_ID = new Map(CACHED_MAP_OPTIONS.map((item) => [item.id, item] as const));
const MAP_OPTION_ORDER = new Map(
  CACHED_MAP_OPTIONS.map((item, index) => [item.id, index] as const),
);

export function locationHitsMap(loc: LocationRef, mapSlug: string | Set<string>): boolean {
  const keys = mapSlug instanceof Set ? mapSlug : mapSlugKeys(mapSlug);
  const slug = (loc.map_slug || "").trim().toLowerCase();
  if (slug && keys.has(slug)) return true;
  const name = (loc.map_name || "").trim().toLowerCase();
  if (!name) return false;
  if (keys.has(name.replace(/[\s_]+/g, "-"))) return true;
  for (const option of CACHED_MAP_OPTIONS) {
    if (!keys.has(option.id)) continue;
    if (option.label.toLowerCase() === name) return true;
    if (option.english.toLowerCase() === name) return true;
  }
  return false;
}

export function colorForTaskId(id: string): string {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const index = Math.abs(hash) % RAID_PREP_TASK_COLORS.length;
  return RAID_PREP_TASK_COLORS[index];
}

export function colorForTaskIndex(index: number): string {
  const n = RAID_PREP_TASK_COLORS.length;
  const i = Number.isFinite(index) ? Math.abs(Math.trunc(index)) : 0;
  return RAID_PREP_TASK_COLORS[i % n];
}

export function colorForUserId(userId: number): string {
  return colorForTaskId(`user:${userId}`);
}

/** 与后端 filter_task_rows 对齐；前端单次拉全量后本地筛。 */
export function filterRaidPrepRows<
  T extends {
    id?: string | null;
    name?: string | null;
    normalized_name?: string | null;
    trader_id?: string | null;
    trader_slug?: string | null;
    trader_name?: string | null;
    map_name?: string | null;
    faction_name?: string | null;
    prestige_cycle?: number | null;
    required_prestige?: { prestige_level?: number | null } | null;
  },
>(
  rows: T[],
  opts: {
    trader?: string;
    q?: string;
    faction?: string;
    excludeIds?: readonly string[];
    prestigeLevel?: number;
    showAllPrestige?: boolean;
    keepIds?: ReadonlySet<string>;
  } = {},
): T[] {
  const traderKey = (opts.trader || "").trim().toLowerCase();
  const needle = (opts.q || "").trim().toLowerCase();
  const faction = parseTarkovPmcFaction(opts.faction);
  const exclude = new Set((opts.excludeIds || []).map((id) => (id || "").trim()).filter(Boolean));
  const checkPrestige = opts.prestigeLevel != null && !opts.showAllPrestige;
  return rows.filter((row) => {
    const rowId = String(row.id || "").trim();
    if (exclude.size && exclude.has(rowId)) {
      return false;
    }
    if (!taskVisibleForFaction(row.faction_name, faction)) {
      return false;
    }
    if (checkPrestige && !(rowId && opts.keepIds?.has(rowId))) {
      if (!taskVisibleForPrestige(row, opts.prestigeLevel ?? 0, false)) {
        return false;
      }
    }
    if (traderKey) {
      const slug = String(row.trader_slug || "").toLowerCase();
      const tid = String(row.trader_id || "").toLowerCase();
      const tname = String(row.trader_name || "").toLowerCase();
      if (traderKey !== slug && traderKey !== tid && !tname.includes(traderKey)) {
        return false;
      }
    }
    if (needle) {
      const blob = [row.name, row.normalized_name, row.id, row.trader_name, row.map_name]
        .map((v) => String(v || "").toLowerCase())
        .join(" ");
      if (!blob.includes(needle)) return false;
    }
    return true;
  });
}

export function raidPrepMapsEquivalent(a: string, b: string): boolean {
  const left = normalizeRaidPrepMapId(a) || (a || "").trim();
  const right = normalizeRaidPrepMapId(b) || (b || "").trim();
  if (!left || !right) return false;
  const keys = mapSlugKeys(left);
  for (const key of mapSlugKeys(right)) {
    if (keys.has(key)) return true;
  }
  return false;
}

/**
 * 日志要切到哪张图；空字符串表示不切。
 * 载入 / 匹配 / 开战相位：当前图不同就切。
 * 未选图时：可用上一场日志图垫上（单人 / 房主空房）。
 * 房间里房主自己的日志也走这条；多人同一 shortId 另走共识。
 */
export function raidPrepAutoSwitchMapId(opts: {
  currentMapId: string;
  logMapId: string;
  phaseKind?: string | null;
  fillEmpty?: boolean;
}): string {
  const next = normalizeRaidPrepMapId(opts.logMapId);
  if (!next) return "";
  const current = normalizeRaidPrepMapId(opts.currentMapId);
  if (current && raidPrepMapsEquivalent(next, current)) return "";
  if (isRaidPrepAutoMapKind(opts.phaseKind)) return next;
  if (opts.fillEmpty && !current) return next;
  return "";
}

/** 图鉴地图页按日志跳转；已在等价图或目录未就绪则空。 */
export function tarkovMapPageFollowHref(opts: {
  currentSlug: string;
  logMapId: string;
  phaseKind?: string | null;
}): string {
  const next = raidPrepAutoSwitchMapId({
    currentMapId: opts.currentSlug,
    logMapId: opts.logMapId,
    phaseKind: opts.phaseKind,
    fillEmpty: false,
  });
  if (!next) return "";
  const href = logMapHref(next);
  if (!href || href === MAPS_HREF) return "";
  if (href === logMapHref(opts.currentSlug)) return "";
  return href;
}

export function parseCsvParam(raw: string | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of (raw || "").split(",")) {
    const item = part.trim();
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

export function serializeSelectedIds(ids: string[]): string {
  return parseCsvParam(ids.join(",")).slice(0, RAID_PREP_MAX_SELECTED).join(",");
}

function trimIdList(ids: readonly string[] | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids || []) {
    const key = (id || "").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/** 个人中心「进行中」里、本图目录也有的任务（目录顺序；已完成的排除）。 */
export function raidPrepIdsFromTaskProgress(
  catalogIds: readonly string[],
  startedIds: readonly string[],
  doneIds: readonly string[] = [],
): string[] {
  const started = new Set(trimIdList(startedIds));
  const done = new Set(trimIdList(doneIds));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of catalogIds) {
    const key = (id || "").trim();
    if (!key || seen.has(key) || !started.has(key) || done.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

export function describeRaidPrepTaskProgressSync(input: {
  startedCount: number;
  matchedCount: number;
  addedCount: number;
  capped?: boolean;
}): string {
  const { startedCount, matchedCount, addedCount, capped } = input;
  if (addedCount > 0) {
    const base = `已勾选 ${addedCount} 个进行中任务`;
    return capped ? `${base}（已达 ${RAID_PREP_MAX_SELECTED} 个上限）` : base;
  }
  if (capped) return `无法继续勾选（已达 ${RAID_PREP_MAX_SELECTED} 个上限）`;
  if (matchedCount > 0) return "进行中的本图任务已全部勾选";
  if (startedCount <= 0) return "个人中心没有进行中的任务";
  return "没有进行中且属于本图的任务";
}

export type RaidPrepTaskProgressSyncPlan = {
  matchedIds: string[];
  addedIds: string[];
  nextIds: string[];
  hint: string;
};

/** 把进行中的本图任务并进已选；房间可传入 occupiedIds 按全房独立任务数封顶。 */
export function planRaidPrepTaskProgressSync(opts: {
  catalogIds: readonly string[];
  selectedIds: readonly string[];
  startedIds: readonly string[];
  doneIds?: readonly string[];
  max?: number;
  occupiedIds?: readonly string[];
}): RaidPrepTaskProgressSyncPlan {
  const max = opts.max ?? RAID_PREP_MAX_SELECTED;
  const matchedIds = raidPrepIdsFromTaskProgress(opts.catalogIds, opts.startedIds, opts.doneIds);
  const selected = trimIdList(opts.selectedIds);
  const occupied = new Set(trimIdList(opts.occupiedIds ?? selected));
  let unique = occupied.size;
  const nextIds = [...selected];
  const seen = new Set(selected);
  const addedIds: string[] = [];
  let capped = false;
  for (const id of matchedIds) {
    if (seen.has(id)) continue;
    const isNewUnique = !occupied.has(id);
    if (isNewUnique && unique >= max) {
      capped = true;
      continue;
    }
    seen.add(id);
    nextIds.push(id);
    addedIds.push(id);
    if (isNewUnique) {
      unique += 1;
      occupied.add(id);
    }
  }
  return {
    matchedIds,
    addedIds,
    nextIds,
    hint: describeRaidPrepTaskProgressSync({
      startedCount: trimIdList(opts.startedIds).length,
      matchedCount: matchedIds.length,
      addedCount: addedIds.length,
      capped,
    }),
  };
}

const EMPTY_ID_SET: ReadonlySet<string> = new Set();

/** Set 原样返回，数组才建集合：逐行判状态时不再每行复制一次。 */
function asIdSet(
  ids: ReadonlySet<string> | readonly string[] | null | undefined,
): ReadonlySet<string> {
  if (!ids) return EMPTY_ID_SET;
  // readonly 数组不会被 instanceof 收窄掉，false 分支照旧当数组处理。
  if (ids instanceof Set) return ids as ReadonlySet<string>;
  return new Set(trimIdList(ids as readonly string[]));
}

/** 个人中心任务进度：已完成 > 进行中 > 未完成。 */
export function raidPrepTaskProgressStatus(
  taskId: string,
  doneIds?: ReadonlySet<string> | readonly string[] | null,
  startedIds?: ReadonlySet<string> | readonly string[] | null,
): RaidPrepTaskProgressStatus {
  const id = String(taskId || "").trim();
  if (id && asIdSet(doneIds).has(id)) return "done";
  if (id && asIdSet(startedIds).has(id)) return "active";
  return "todo";
}

export const RAID_PREP_PROGRESS_STATUSES: readonly RaidPrepTaskProgressStatus[] = [
  "active",
  "todo",
  "done",
];

/** 按进行中 → 未完成 → 已完成分段；组内可再置顶已选。 */
export function groupRaidPrepRowsByProgress<T extends { id: string }>(
  rows: readonly T[],
  doneIds?: ReadonlySet<string> | readonly string[] | null,
  startedIds?: ReadonlySet<string> | readonly string[] | null,
): Record<RaidPrepTaskProgressStatus, T[]> {
  const groups: Record<RaidPrepTaskProgressStatus, T[]> = {
    active: [],
    todo: [],
    done: [],
  };
  for (const row of rows) {
    groups[raidPrepTaskProgressStatus(row.id, doneIds, startedIds)].push(row);
  }
  return groups;
}

/** 进行中列表：当前图任务与其他图 / 无地图任务分开。缺省当成本图。 */
export function splitRaidPrepRowsByCurrentMap<T extends { on_this_map?: boolean }>(
  rows: readonly T[],
): { onMap: T[]; offMap: T[] } {
  const onMap: T[] = [];
  const offMap: T[] = [];
  for (const row of rows) {
    if (row.on_this_map === false) offMap.push(row);
    else onMap.push(row);
  }
  return { onMap, offMap };
}

/** 房间自动勾选只用本图任务。缺省 on_this_map 当成本图，与侧栏分段一致。 */
export function raidPrepOnMapTaskIds(
  rows: readonly { id: string; on_this_map?: boolean }[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of splitRaidPrepRowsByCurrentMap(rows).onMap) {
    const id = (row.id || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function mergeRaidPrepNeededItems(
  items: readonly RaidPrepNeededItem[],
): RaidPrepNeededItem[] {
  const merged = new Map<string, RaidPrepNeededItem>();
  const leftover: RaidPrepNeededItem[] = [];
  for (const item of items) {
    if (item.anyOf?.length) {
      leftover.push(item);
      continue;
    }
    const key = [
      item.kind,
      item.id,
      item.objectiveType,
      item.found_in_raid ? "fir" : "stash",
      item.optional ? "opt" : "req",
    ].join("|");
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, { ...item });
      continue;
    }
    prev.count = raidPrepObjectiveCount(prev) + raidPrepObjectiveCount(item);
  }
  return [...merged.values(), ...leftover];
}

export function raidPrepKeyIsMissing(
  ownNames: readonly string[] | null | undefined,
  bringNames: readonly string[] | null | undefined,
): boolean {
  return !(ownNames || []).length && !(bringNames || []).length;
}

export const RAID_PREP_UNAVAILABLE_KEY_HINT =
  "所需钥匙还没人点「我有」，仅作提醒。语音里说有也行，地图上仍会标出。";

function raidPrepKeyItemAvailable(
  item: RaidPrepNeededItem,
  availableIds: ReadonlySet<string>,
): boolean {
  if (item.anyOf?.length) {
    return item.anyOf.some((opt) => raidPrepKeyItemAvailable(opt, availableIds));
  }
  return availableIds.has(item.id);
}

/** 有必带钥匙，且每把都没人拥有。可选钥匙不挡。 */
export function raidPrepTaskKeysUnavailable(
  keys: readonly RaidPrepNeededItem[] | null | undefined,
  availableIds: ReadonlySet<string>,
): boolean {
  const required = (keys || []).filter((item) => item.kind === "key" && !item.optional);
  if (!required.length) return false;
  return required.every((item) => !raidPrepKeyItemAvailable(item, availableIds));
}

export function formatRaidPrepOverlayKeyLabel(
  keyNames: readonly string[] | null | undefined,
  showNoKey = false,
): string {
  if (showNoKey) return "不需要钥匙";
  const names = (keyNames || []).map((name) => name.trim()).filter(Boolean);
  if (!names.length) return "";
  if (names.length <= 2) return names.join("、");
  return `${names.slice(0, 2).join("、")}…`;
}

export function settleRaidPrepSelection(opts: {
  selectedIds: readonly string[];
  completedIds: readonly string[];
  aborted?: boolean;
}): { nextIds: string[]; removedIds: string[] } {
  const selected = trimIdList(opts.selectedIds);
  if (opts.aborted) return { nextIds: selected, removedIds: [] };
  const done = new Set(trimIdList(opts.completedIds));
  if (!done.size) return { nextIds: selected, removedIds: [] };
  const removedIds = selected.filter((id) => done.has(id));
  return {
    nextIds: selected.filter((id) => !done.has(id)),
    removedIds,
  };
}

/** 按勾选顺序从整图目录取出已选任务。 */
export function selectedTasksFromCatalog<T extends { id: string }>(
  catalog: readonly T[],
  selectedIds: readonly string[],
): T[] {
  const byId = new Map(catalog.map((row) => [row.id, row]));
  const out: T[] = [];
  for (const id of selectedIds) {
    const row = byId.get(id);
    if (row) out.push(row);
  }
  return out;
}

/** 勾选任务置顶，组内保持原列表相对顺序。 */
export function pinSelectedRaidPrepRows<T extends { id: string }>(
  rows: readonly T[],
  selectedIds: ReadonlySet<string>,
): T[] {
  if (!selectedIds.size) return [...rows];
  const picked: T[] = [];
  const rest: T[] = [];
  for (const row of rows) {
    if (selectedIds.has(row.id)) picked.push(row);
    else rest.push(row);
  }
  return picked.length ? [...picked, ...rest] : [...rows];
}

/** 只读该目标 required_keys，不回退任务级 needed_keys，避免把别的点的钥匙挂过来。 */
export function objectiveKeyNames(obj: RaidPrepObjectiveLike): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const group of obj.required_keys || []) {
    for (const key of group || []) {
      const name = tarkovReadableName(key.name, key.id);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

/** 目标气泡：需要宿舍 114 钥匙 / 需要 TerraGroup 会议室钥匙。 */
export function formatRaidPrepKeyNeedLine(keyNames: string[] | null | undefined): string {
  const names = (keyNames || [])
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => (name.includes("钥匙") ? name : `${name}钥匙`));
  if (!names.length) return "";
  return `需要${names.join("、")}`;
}

const RAID_PREP_HINT_ITEM_TYPES = new Set([
  "giveItem",
  "giveQuestItem",
  "findItem",
  "findQuestItem",
]);

/** 原文没点名具体物，多候选才逐件挂出。 */
const RAID_PREP_GENERIC_HINT_DESC = /^(上交(物品|信息|任务物)?|找到(物品)?)$/;

/** 步骤原文旁挂的物品；只上交/找到。藏匿原文已写物，不挂。 */
export function objectiveHintItems(obj: RaidPrepObjectiveLike): RaidPrepHintItem[] {
  const type = (obj.type || "").trim();
  if (!RAID_PREP_HINT_ITEM_TYPES.has(type)) return [];
  const refs = obj.items || [];
  if (!refs.length) return [];
  if (isRaidPrepAnyOfCategoryObjective(obj, refs.length)) return [];
  const desc = tarkovReadableName(obj.description, obj.id);
  if (refs.length >= RAID_PREP_ANY_OF_MIN && !RAID_PREP_GENERIC_HINT_DESC.test(desc)) {
    return [];
  }
  const qty = objectiveItemCount(obj, refs.length);
  const out: RaidPrepHintItem[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const id = (ref.id || "").trim();
    const name = tarkovReadableName(ref.name, id);
    if (!name) continue;
    const key = id || name;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: key,
      name,
      icon_link: (ref.icon_link || "").trim(),
      count: qty,
    });
  }
  return out;
}

/** 无地图限制的目标（如上交）算本局需要；标了别的图则排除。 */
export function objectiveAppliesToMap(obj: RaidPrepObjectiveLike, mapSlug: string): boolean {
  const keys = mapSlugKeys(mapSlug);
  const maps = obj.maps || [];
  const zones = obj.zones || [];
  const locs = obj.possible_locations || [];
  const hasLocation =
    maps.some((map) => (map.slug || "").trim()) || zones.length > 0 || locs.length > 0;
  if (!hasLocation) return true;
  if (maps.some((map) => keys.has((map.slug || "").trim().toLowerCase()))) {
    return true;
  }
  if (zones.some((zone) => locationHitsMap(zone, keys))) return true;
  if (locs.some((loc) => locationHitsMap(loc, keys))) return true;
  return false;
}

export function raidPrepObjectiveKey(obj: RaidPrepObjectiveLike, index: number): string {
  const id = (obj.id || "").trim();
  return id || `i:${index}`;
}

export function raidPrepSkippedIds(
  skippedByTask: RaidPrepSkipMap | undefined,
  taskId: string,
): ReadonlySet<string> {
  return skippedByTask?.get(taskId) || EMPTY_SKIP;
}

/** 个人进度已完成时，当前用户视角把步骤视为全勾，不写共享勾选。 */
export function raidPrepObjectiveCheckedForViewer(
  objectiveId: string,
  skipped?: ReadonlySet<string> | null,
  taskDone?: boolean,
): boolean {
  if (taskDone) return true;
  const id = String(objectiveId || "").trim();
  return Boolean(id && skipped?.has(id));
}

export function raidPrepRequiredObjectiveIds(task: RaidPrepTaskLike, mapSlug: string): string[] {
  const required: string[] = [];
  const optional: string[] = [];
  for (const { obj, index } of mapObjectives(task, mapSlug)) {
    const id = raidPrepObjectiveKey(obj, index);
    if (obj.optional) optional.push(id);
    else required.push(id);
  }
  return required.length ? required : optional;
}

/** 本图必做步骤（无必做则看可选）是否都已勾完。无本图目标不算完成。 */
export function raidPrepMapObjectivesComplete(
  task: RaidPrepTaskLike,
  mapSlug: string,
  skipped?: ReadonlySet<string> | null,
): boolean {
  const needed = raidPrepRequiredObjectiveIds(task, mapSlug);
  if (!needed.length) return false;
  const have = skipped || EMPTY_SKIP;
  return needed.every((id) => have.has(id));
}

type RaidPrepMapRefLite = { slug: string; name: string };

function objectiveMapRefs(obj: RaidPrepObjectiveLike): RaidPrepMapRefLite[] {
  const out: RaidPrepMapRefLite[] = [];
  const seen = new Set<string>();
  const add = (slug: string, name: string) => {
    const s = (slug || "").trim();
    const n = (name || "").trim();
    const key = (s || n).toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ slug: s, name: n });
  };
  for (const map of obj.maps || []) {
    add(map.slug || "", map.name || "");
  }
  for (const zone of obj.zones || []) {
    add(zone.map_slug || "", zone.map_name || "");
  }
  for (const loc of obj.possible_locations || []) {
    add(loc.map_slug || "", loc.map_name || "");
  }
  return out;
}

function raidPrepMapRefLabel(ref: RaidPrepMapRefLite): string {
  const readable = tarkovReadableName(ref.name, ref.slug);
  if (readable) return readable;
  const canon = ref.slug ? normalizeRaidPrepMapId(ref.slug) : "";
  if (canon) {
    const opt = MAP_OPTION_BY_ID.get(canon);
    if (opt) return opt.label;
  }
  return (ref.name || ref.slug).trim();
}

function raidPrepOtherMapGroupKey(slug: string, label: string): string {
  return (normalizeRaidPrepMapId(slug) || slug || label).trim().toLowerCase();
}

/** 当前图以外的目标，按地图分组；本图目标若还标了别的图，只出地图名。 */
export function collectRaidPrepOtherMapGroups(
  task: RaidPrepTaskLike,
  mapSlug: string,
): RaidPrepOtherMapGroup[] {
  const currentKeys = mapSlugKeys(mapSlug);
  if (!currentKeys.size) return [];
  const byKey = new Map<string, RaidPrepOtherMapGroup>();
  const seenLineIds = new Map<string, Set<string>>();
  const seenLineTexts = new Map<string, Set<string>>();
  const ensure = (
    slug: string,
    label: string,
  ): { key: string; group: RaidPrepOtherMapGroup } | null => {
    const text = (label || "").trim();
    if (!text) return null;
    const key = raidPrepOtherMapGroupKey(slug, text);
    if (!key) return null;
    if (slug) {
      const canonKeys = mapSlugKeys(slug);
      for (const item of currentKeys) {
        if (canonKeys.has(item)) return null;
      }
    }
    let group = byKey.get(key);
    if (!group) {
      group = { mapSlug: slug, mapLabel: text, lines: [] };
      byKey.set(key, group);
      seenLineIds.set(key, new Set());
      seenLineTexts.set(key, new Set());
    }
    return { key, group };
  };

  (task.objectives || []).forEach((obj, index) => {
    const refs = objectiveMapRefs(obj);
    if (objectiveAppliesToMap(obj, mapSlug)) {
      for (const ref of refs) {
        if (!ref.slug || currentKeys.has(ref.slug.toLowerCase())) continue;
        const refKeys = mapSlugKeys(ref.slug);
        let hitsCurrent = false;
        for (const k of refKeys) {
          if (currentKeys.has(k)) {
            hitsCurrent = true;
            break;
          }
        }
        if (hitsCurrent) continue;
        ensure(ref.slug, raidPrepMapRefLabel(ref));
      }
      return;
    }
    const other = refs.filter((ref) => {
      if (!ref.slug) return true;
      const keys = mapSlugKeys(ref.slug);
      for (const item of currentKeys) {
        if (keys.has(item)) return false;
      }
      return true;
    });
    const primary = other[0] || refs[0];
    const label = primary ? raidPrepMapRefLabel(primary) : "其他地图";
    const slug = primary?.slug || "";
    const ensured = ensure(slug, label || "其他地图");
    const text = raidPrepObjectiveStepText(obj);
    const id = raidPrepObjectiveKey(obj, index);
    if (ensured && text) {
      const ids = seenLineIds.get(ensured.key)!;
      const texts = seenLineTexts.get(ensured.key)!;
      if (!ids.has(id) && !texts.has(text)) {
        ids.add(id);
        texts.add(text);
        ensured.group.lines.push({ id, text });
      }
    }
  });

  return [...byKey.values()].sort((a, b) => {
    const ia = MAP_OPTION_ORDER.get(normalizeRaidPrepMapId(a.mapSlug) || a.mapSlug) ?? 999;
    const ib = MAP_OPTION_ORDER.get(normalizeRaidPrepMapId(b.mapSlug) || b.mapSlug) ?? 999;
    if (ia !== ib) return ia - ib;
    return a.mapLabel.localeCompare(b.mapLabel, "zh");
  });
}

function otherMapGroupHasSteps(row: RaidPrepOtherMapGroup): boolean {
  return (row.lines || []).some((line) => Boolean((line.id || line.text || "").trim()));
}

/** 空名单 = 本图步骤也可在那些图做；有步骤 = 那些图还有别的目标。 */
export function splitRaidPrepOtherMapGroups(
  groups: readonly RaidPrepOtherMapGroup[] | null | undefined,
): {
  allowed: RaidPrepOtherMapGroup[];
  required: RaidPrepOtherMapGroup[];
} {
  const allowed: RaidPrepOtherMapGroup[] = [];
  const required: RaidPrepOtherMapGroup[] = [];
  for (const row of groups || []) {
    if (otherMapGroupHasSteps(row)) required.push(row);
    else allowed.push(row);
  }
  return { allowed, required };
}

function altMapsKey(maps: readonly RaidPrepNamedMap[] | null | undefined): string {
  return (maps || []).map((row) => `${row.slug}:${row.label}`).join("|");
}

function sharedSequenceAltMaps(objectives: readonly RaidPrepObjectiveHint[]): RaidPrepNamedMap[] {
  if (!objectives.length) return [];
  const first = objectives[0]?.altMaps || [];
  if (!first.length) return [];
  const key = altMapsKey(first);
  if (objectives.some((row) => altMapsKey(row.altMaps) !== key)) return [];
  return first;
}

/** 组内步骤备选图不一致时，逐步提示；组级已并进地图名。 */
export function formatRaidPrepAltMapsLead(
  maps: readonly RaidPrepNamedMap[] | null | undefined,
  scope: "group" | "step" = "group",
): string {
  const labels = (maps || []).map((row) => row.label.trim()).filter(Boolean);
  if (!labels.length) return "";
  const where = `也可在${labels.join("、")}完成`;
  return scope === "step" ? `此步骤${where}` : where;
}

/** 组标题：共用备选图时按 dump 顺序写成「海关/灯塔」。 */
export function formatRaidPrepSequenceMapTitle(group: {
  mapLabel?: string | null;
  altMaps?: readonly RaidPrepNamedMap[] | null;
  objectives?: readonly Pick<RaidPrepObjectiveHint, "maps">[] | null;
}): string {
  if ((group.altMaps || []).length) {
    const dump = (group.objectives?.[0]?.maps || []).map((row) => row.label.trim()).filter(Boolean);
    if (dump.length >= 2) return dump.join("/");
  }
  const head = (group.mapLabel || "").trim();
  const alts = (group.altMaps || []).map((row) => row.label.trim()).filter(Boolean);
  if (!head) return alts.join("/");
  if (!alts.length) return head;
  return [head, ...alts].join("/");
}

function collectObjectiveNamedMaps(obj: RaidPrepObjectiveLike): RaidPrepNamedMap[] {
  const out: RaidPrepNamedMap[] = [];
  const seen = new Set<string>();
  for (const ref of objectiveMapRefs(obj)) {
    const slug = (ref.slug || "").trim();
    const label = raidPrepMapRefLabel(ref);
    const key = raidPrepOtherMapGroupKey(slug, label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ slug, label });
  }
  return out;
}

function collectObjectiveAltMaps(
  obj: RaidPrepObjectiveLike,
  primarySlug: string,
): RaidPrepNamedMap[] {
  const primaryKeys = mapSlugKeys(primarySlug);
  const out: RaidPrepNamedMap[] = [];
  const seen = new Set<string>();
  for (const ref of objectiveMapRefs(obj)) {
    const slug = (ref.slug || "").trim();
    if (!slug) continue;
    const keys = mapSlugKeys(slug);
    if ([...keys].some((item) => primaryKeys.has(item))) continue;
    const label = raidPrepMapRefLabel(ref);
    const key = raidPrepOtherMapGroupKey(slug, label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ slug, label });
  }
  return out;
}

/** 当前地图上该任务的全部目标（含可选），整任务完成时用来回填个人勾选。 */
export function raidPrepMapObjectiveIds(task: RaidPrepTaskLike, mapSlug: string): string[] {
  return mapObjectives(task, mapSlug).map(({ obj, index }) => raidPrepObjectiveKey(obj, index));
}

/** 任务全部小步骤（含其他图），整任务完成时写入账号进度账。 */
export function raidPrepAllObjectiveIds(task: RaidPrepTaskLike): string[] {
  return (task.objectives || []).map((obj, index) => raidPrepObjectiveKey(obj, index));
}

/**
 * 房间钥匙列 skip：某步骤仅当所有带 userId 的参与人都勾完才可隐藏。
 * 没有参与人 / 对不上 userId 时回退 fallback（个人 skip）。
 */
export function collectRaidPrepPartyKeySkipMap(
  tasks: readonly RaidPrepTaskLike[],
  mapSlug: string,
  participantsByTask?: ReadonlyMap<string, readonly { userId?: number | null }[]>,
  objectiveDones?: readonly RaidPrepObjectiveDoneLike[] | null,
  fallback?: RaidPrepSkipMap,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const doneIndex = indexObjectiveDones(objectiveDones);
  for (const task of tasks) {
    const people = (participantsByTask?.get(task.id) || [])
      .map((person) => person.userId)
      .filter((id): id is number => id != null && Number.isFinite(id) && id > 0);
    if (!people.length) {
      const fb = fallback?.get(task.id);
      if (fb?.size) out.set(task.id, new Set(fb));
      continue;
    }
    const taskId = String(task.id || "").trim();
    const skip = new Set<string>();
    for (const { obj, index } of mapObjectives(task, mapSlug)) {
      const objId = raidPrepObjectiveKey(obj, index);
      const trimmedObj = String(objId || "").trim();
      if (
        taskId &&
        trimmedObj &&
        people.every((userId) => doneIndex.has(objectiveDoneKey(userId, taskId, trimmedObj)))
      ) {
        skip.add(objId);
      }
    }
    if (skip.size) out.set(task.id, skip);
  }
  return out;
}

/** 日志整任务完成后，还没被当前用户标过的本图目标。 */
export function roomObjectiveMarksForCompletedTasks(
  completedIds: readonly string[],
  tasks: readonly RaidPrepTaskLike[],
  mapSlug: string,
  dones: readonly RaidPrepObjectiveDoneLike[] | null | undefined,
  userId: number | null | undefined,
): Array<{ taskId: string; objectiveId: string }> {
  const out: Array<{ taskId: string; objectiveId: string }> = [];
  const slug = (mapSlug || "").trim();
  if (!slug || !completedIds.length) return out;
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const doneIndex = userId != null ? indexObjectiveDones(dones) : null;
  for (const taskId of completedIds) {
    const task = byId.get(taskId);
    if (!task) continue;
    const tid = String(taskId || "").trim();
    for (const objectiveId of raidPrepMapObjectiveIds(task, slug)) {
      const oid = String(objectiveId || "").trim();
      if (
        doneIndex &&
        userId != null &&
        tid &&
        oid &&
        doneIndex.has(objectiveDoneKey(userId, tid, oid))
      ) {
        continue;
      }
      out.push({ taskId, objectiveId });
    }
  }
  return out;
}

export function collectRaidPrepCompletedUsers(
  tasks: readonly RaidPrepTaskLike[],
  mapSlug: string,
  dones: readonly RaidPrepObjectiveDoneLike[] | null | undefined,
): Map<string, RaidPrepCompletedUser[]> {
  const byUserTask = new Map<string, Set<string>>();
  const nameByUser = new Map<number, string>();
  const orderByTask = new Map<string, Set<number>>();
  for (const row of dones || []) {
    const taskId = String(row.task_id || "").trim();
    const objId = String(row.objective_id || "").trim();
    if (!taskId || !objId) continue;
    const key = `${row.user_id}\t${taskId}`;
    let bucket = byUserTask.get(key);
    if (!bucket) {
      bucket = new Set();
      byUserTask.set(key, bucket);
    }
    bucket.add(objId);
    if (!nameByUser.has(row.user_id)) {
      nameByUser.set(row.user_id, (row.display_name || "").trim() || `用户${row.user_id}`);
    }
    let order = orderByTask.get(taskId);
    if (!order) {
      order = new Set();
      orderByTask.set(taskId, order);
    }
    order.add(row.user_id);
  }

  const out = new Map<string, RaidPrepCompletedUser[]>();
  for (const task of tasks) {
    const needed = raidPrepRequiredObjectiveIds(task, mapSlug);
    if (!needed.length) continue;
    const people: RaidPrepCompletedUser[] = [];
    for (const userId of orderByTask.get(task.id) || []) {
      const have = byUserTask.get(`${userId}\t${task.id}`);
      if (!have) continue;
      if (needed.every((id) => have.has(id))) {
        people.push({
          userId,
          name: nameByUser.get(userId) || `用户${userId}`,
        });
      }
    }
    if (people.length) out.set(task.id, people);
  }
  return out;
}

function namedRefItem(
  ref: RaidPrepNamedRef,
  extras: Omit<RaidPrepNeededItem, "id" | "name" | "icon_link" | "types">,
): RaidPrepNeededItem | null {
  const id = (ref.id || "").trim();
  if (!id) return null;
  const name = tarkovReadableName(ref.name, id) || id;
  return {
    id,
    name,
    icon_link: (ref.icon_link || "").trim(),
    types: (ref.types || []).filter(Boolean).map(String),
    ...extras,
  };
}

function mergeNeededItem(
  index: Map<string, RaidPrepNeededItem>,
  out: RaidPrepNeededItem[],
  item: RaidPrepNeededItem,
) {
  const key = [
    item.kind,
    item.id,
    item.role,
    item.found_in_raid ? "1" : "0",
    item.optional ? "1" : "0",
  ].join("|");
  const existing = index.get(key);
  if (existing) {
    if (item.kind !== "key") existing.count += item.count;
    return;
  }
  index.set(key, item);
  out.push(item);
}

function objectiveItemCount(obj: RaidPrepObjectiveLike, itemCount: number): number {
  const count = obj.count;
  if (itemCount === 1 && typeof count === "number" && count > 0) return count;
  return 1;
}

/** 目标原文写明「任意」某一类，且候选够多：收成一条展示。 */
export function isRaidPrepAnyOfCategoryObjective(
  obj: RaidPrepObjectiveLike,
  itemCount: number,
): boolean {
  if (itemCount < RAID_PREP_ANY_OF_MIN) return false;
  return (obj.description || "").includes("任意");
}

function objectiveHasRequiredKeys(obj: RaidPrepObjectiveLike): boolean {
  return (obj.required_keys || []).some((group) =>
    (group || []).some((key) =>
      Boolean((key.id || "").trim() || tarkovReadableName(key.name, key.id)),
    ),
  );
}

function mergeObjectiveRequiredKeys(
  obj: RaidPrepObjectiveLike,
  index: Map<string, RaidPrepNeededItem>,
  out: RaidPrepNeededItem[],
) {
  for (const group of obj.required_keys || []) {
    for (const key of group || []) {
      const item = namedRefItem(key, {
        count: 1,
        found_in_raid: false,
        optional: Boolean(obj.optional),
        kind: "key",
        role: "钥匙",
        objectiveType: "key",
      });
      if (item) mergeNeededItem(index, out, item);
    }
  }
}

function collectNeededKeysForMap(task: RaidPrepTaskLike, mapSlug: string): RaidPrepNeededItem[] {
  const out: RaidPrepNeededItem[] = [];
  const index = new Map<string, RaidPrepNeededItem>();
  const mapKeys = mapSlugKeys(mapSlug);
  for (const row of task.needed_keys || []) {
    const slug = (row.map?.slug || "").trim().toLowerCase();
    if (slug && !mapKeys.has(slug)) continue;
    for (const key of row.keys || []) {
      const item = namedRefItem(key, {
        count: 1,
        found_in_raid: false,
        optional: false,
        kind: "key",
        role: "钥匙",
        objectiveType: "key",
      });
      if (item) mergeNeededItem(index, out, item);
    }
  }
  return out;
}

function mapObjectives(
  task: RaidPrepTaskLike,
  mapSlug: string,
): Array<{ obj: RaidPrepObjectiveLike; index: number }> {
  const out: Array<{ obj: RaidPrepObjectiveLike; index: number }> = [];
  (task.objectives || []).forEach((obj, index) => {
    if (!objectiveAppliesToMap(obj, mapSlug)) return;
    out.push({ obj, index });
  });
  return out;
}

/** 当前地图任务详情钥匙：有分目标钥匙时只算未勾掉的点；否则回退 needed_keys。 */
export function collectRaidPrepTaskKeys(
  task: RaidPrepTaskLike,
  mapSlug: string,
  skipped?: ReadonlySet<string>,
): RaidPrepNeededItem[] {
  const done = skipped || EMPTY_SKIP;
  const applicable = mapObjectives(task, mapSlug);
  const remaining = applicable.filter(
    ({ obj, index }) => !done.has(raidPrepObjectiveKey(obj, index)),
  );
  if (done.size && applicable.length && remaining.length === 0) return [];

  const fromRemaining: RaidPrepNeededItem[] = [];
  const remainingIndex = new Map<string, RaidPrepNeededItem>();
  for (const { obj } of remaining) {
    mergeObjectiveRequiredKeys(obj, remainingIndex, fromRemaining);
  }
  const mapHasObjKeys = applicable.some(({ obj }) => objectiveHasRequiredKeys(obj));
  if (mapHasObjKeys) {
    if (fromRemaining.length) return fromRemaining;
    const skippedObjs = applicable.filter(({ obj, index }) =>
      done.has(raidPrepObjectiveKey(obj, index)),
    );
    if (skippedObjs.some(({ obj }) => objectiveHasRequiredKeys(obj))) {
      const skipNames = new Set(skippedObjs.flatMap(({ obj }) => objectiveKeyNames(obj)));
      return collectNeededKeysForMap(task, mapSlug).filter((item) => !skipNames.has(item.name));
    }
    return collectNeededKeysForMap(task, mapSlug);
  }
  return collectNeededKeysForMap(task, mapSlug);
}

function collectObjectiveNeededItems(
  obj: RaidPrepObjectiveLike,
  objIndex: number,
): RaidPrepNeededItem[] {
  const refs = obj.items || [];
  if (!refs.length) return [];
  const objectiveType = (obj.type || "").trim();
  const role = tarkovObjectiveTypeLabel(objectiveType) || "物品";
  const extras = {
    found_in_raid: Boolean(obj.found_in_raid),
    optional: Boolean(obj.optional),
    kind: "item" as const,
    role,
    objectiveType,
  };
  const members: RaidPrepNeededItem[] = [];
  for (const ref of refs) {
    const item = namedRefItem(ref, { count: 1, ...extras });
    if (item) members.push(item);
  }
  if (!members.length) return [];
  if (isRaidPrepAnyOfCategoryObjective(obj, members.length)) {
    const lead = members[0]!;
    const qty = typeof obj.count === "number" && obj.count > 0 ? obj.count : 1;
    return [
      {
        ...lead,
        id: `any:${raidPrepObjectiveKey(obj, objIndex)}`,
        name: (obj.description || "").trim() || "物品",
        count: qty,
        anyOf: members,
      },
    ];
  }
  const count = objectiveItemCount(obj, members.length);
  return members.map((item) => ({ ...item, count }));
}

/** 勾选任务在当前地图上要上交 / 要捡的物品（不含钥匙）。 */
export function collectRaidPrepTaskItems(
  task: RaidPrepTaskLike,
  mapSlug: string,
  skipped?: ReadonlySet<string>,
): RaidPrepNeededItem[] {
  const out: RaidPrepNeededItem[] = [];
  const index = new Map<string, RaidPrepNeededItem>();
  const done = skipped || EMPTY_SKIP;

  (task.objectives || []).forEach((obj, objIndex) => {
    if (!objectiveAppliesToMap(obj, mapSlug)) return;
    if (done.has(raidPrepObjectiveKey(obj, objIndex))) return;
    for (const item of collectObjectiveNeededItems(obj, objIndex)) {
      mergeNeededItem(index, out, item);
    }
  });
  return out;
}

function shootObjectiveText(obj: RaidPrepObjectiveLike): string {
  const description = tarkovReadableName(obj.description, obj.id);
  const typeLabel = tarkovObjectiveTypeLabel(obj.type || "") || "击杀";
  const text = description || typeLabel;
  return obj.optional ? `${text}（可选）` : text;
}

/** 地图/总结步骤原文：有描述就不用 type 标签。击杀类带上要求数量。 */
export function raidPrepObjectiveStepText(obj: RaidPrepObjectiveLike): string {
  const description = tarkovReadableName(obj.description, obj.id);
  const typeLabel = tarkovObjectiveTypeLabel(obj.type || "");
  const text = description || typeLabel;
  if (!text) return "";
  const count = isRaidPrepSummaryShootType(obj.type || "") ? raidPrepObjectiveCount(obj) : 0;
  const withCount = count > 1 ? `${text} ×${count}` : text;
  return obj.optional ? `${withCount}（可选）` : withCount;
}

/** 当前地图未勾掉的击杀目标：总结表一列一条描述。 */
export function collectRaidPrepTaskShootSlots(
  task: RaidPrepTaskLike,
  mapSlug: string,
  skipped?: ReadonlySet<string>,
): RaidPrepSummaryShootSlot[] {
  const out: RaidPrepSummaryShootSlot[] = [];
  const done = skipped || EMPTY_SKIP;
  (task.objectives || []).forEach((obj, index) => {
    if (!objectiveAppliesToMap(obj, mapSlug)) return;
    if (done.has(raidPrepObjectiveKey(obj, index))) return;
    if (!isRaidPrepSummaryShootType(obj.type || "")) return;
    out.push({
      id: raidPrepObjectiveKey(obj, index),
      text: shootObjectiveText(obj),
      optional: Boolean(obj.optional),
      count: raidPrepObjectiveCount(obj),
      items: collectObjectiveNeededItems(obj, index).map((item) =>
        item.anyOf ? item : { ...item, count: 1 },
      ),
    });
  });
  return out;
}

/** 按准备总结列分组：找到、上交、藏匿各自合成一列。 */
export function groupRaidPrepItemsByType(
  items: RaidPrepNeededItem[],
): Record<string, RaidPrepNeededItem[]> {
  const out: Record<string, RaidPrepNeededItem[]> = {};
  for (const item of items) {
    const key = raidPrepSummaryColumnType(item.objectiveType);
    const bucket = out[key];
    if (bucket) bucket.push(item);
    else out[key] = [item];
  }
  return out;
}

/** 勾选任务里带了物品的目标类型；进局携带列排在找到/上交前面。 */
export function collectRaidPrepSummaryTypeColumns(rows: readonly RaidPrepTaskSummary[]): string[] {
  const types: string[] = [];
  for (const row of rows) types.push(...Object.keys(row.itemsByType || {}));
  return orderRaidPrepSummaryTypeColumns(types);
}

export function collectRaidPrepTaskTypes(
  task: RaidPrepTaskLike,
  mapSlug: string,
  skipped?: ReadonlySet<string>,
): string[] {
  const types: string[] = [];
  const done = skipped || EMPTY_SKIP;
  (task.objectives || []).forEach((obj, index) => {
    if (!objectiveAppliesToMap(obj, mapSlug)) return;
    if (done.has(raidPrepObjectiveKey(obj, index))) return;
    const type = (obj.type || "").trim();
    if (type) types.push(type);
  });
  return orderObjectiveTypes(types);
}

function raidPrepObjectiveHintCore(
  obj: RaidPrepObjectiveLike,
  index: number,
): Pick<
  RaidPrepObjectiveHint,
  "id" | "text" | "optional" | "keyNames" | "items" | "objectiveType"
> {
  return {
    id: raidPrepObjectiveKey(obj, index),
    text: raidPrepObjectiveStepText(obj),
    optional: Boolean(obj.optional),
    keyNames: objectiveKeyNames(obj),
    items: objectiveHintItems(obj),
    objectiveType: (obj.type || "").trim(),
  };
}

/** 准备总结任务名悬停：当前图适用的目标（含已勾掉，才能取消）。 */
export function collectRaidPrepTaskObjectives(
  task: RaidPrepTaskLike,
  mapSlug: string,
): RaidPrepObjectiveHint[] {
  const out: RaidPrepObjectiveHint[] = [];
  (task.objectives || []).forEach((obj, index) => {
    if (!objectiveAppliesToMap(obj, mapSlug)) return;
    const core = raidPrepObjectiveHintCore(obj, index);
    if (!core.text) return;
    out.push(core);
  });
  return out;
}

function raidPrepMapOptionLabel(mapSlug: string): string {
  const canon = normalizeRaidPrepMapId(mapSlug) || (mapSlug || "").trim();
  if (!canon) return "";
  const opt = MAP_OPTION_BY_ID.get(canon);
  return (opt?.label || canon).trim();
}

function isRaidPrepExtractHint(hint: Pick<RaidPrepObjectiveHint, "objectiveType">): boolean {
  return (hint.objectiveType || "").trim() === "extract";
}

/** 同图组内：找物/藏匿等在前，撤离/转移在后（dump 常把转移写在获取前面）。 */
function insertSequenceHint(group: RaidPrepSequenceGroup, hint: RaidPrepObjectiveHint) {
  if (isRaidPrepExtractHint(hint)) {
    group.objectives.push(hint);
    return;
  }
  const extractAt = group.objectives.findIndex(isRaidPrepExtractHint);
  if (extractAt >= 0) {
    group.objectives.splice(extractAt, 0, hint);
    return;
  }
  group.objectives.push(hint);
}

/** 全部目标按 dump 顺序分组；不把本图步骤提前。 */
export function collectRaidPrepSequenceGroups(
  task: RaidPrepTaskLike,
  mapSlug: string,
): RaidPrepSequenceGroup[] {
  const currentKeys = mapSlugKeys(mapSlug);
  const hereLabel = raidPrepMapOptionLabel(mapSlug) || "当前地图";
  const groups: RaidPrepSequenceGroup[] = [];
  const push = (slug: string, label: string, onThisMap: boolean, hint: RaidPrepObjectiveHint) => {
    const text = (label || "").trim();
    if (!text) return;
    const last = groups[groups.length - 1];
    const key = raidPrepOtherMapGroupKey(slug, text);
    const lastKey = last ? raidPrepOtherMapGroupKey(last.mapSlug, last.mapLabel) : "";
    if (last && lastKey === key && last.onThisMap === onThisMap) {
      insertSequenceHint(last, hint);
      return;
    }
    groups.push({
      mapSlug: slug,
      mapLabel: text,
      onThisMap,
      objectives: [hint],
      altMaps: hint.altMaps || [],
    });
  };

  (task.objectives || []).forEach((obj, index) => {
    const core = raidPrepObjectiveHintCore(obj, index);
    if (!core.text) return;
    if (objectiveAppliesToMap(obj, mapSlug)) {
      const hint: RaidPrepObjectiveHint = {
        ...core,
        altMaps: collectObjectiveAltMaps(obj, mapSlug),
        maps: collectObjectiveNamedMaps(obj),
      };
      push(mapSlug, hereLabel, true, hint);
      return;
    }
    const refs = objectiveMapRefs(obj);
    const other = refs.filter((ref) => {
      if (!ref.slug) return true;
      const keys = mapSlugKeys(ref.slug);
      for (const item of currentKeys) {
        if (keys.has(item)) return false;
      }
      return true;
    });
    const primary = other[0] || refs[0];
    if (!primary) return;
    const groupSlug = primary.slug;
    const hint: RaidPrepObjectiveHint = {
      ...core,
      altMaps: collectObjectiveAltMaps(obj, groupSlug),
      maps: collectObjectiveNamedMaps(obj),
    };
    push(groupSlug, raidPrepMapRefLabel(primary) || "其他地图", false, hint);
  });
  for (const group of groups) {
    group.altMaps = sharedSequenceAltMaps(group.objectives);
  }
  return groups;
}

/** 右侧任务列表气泡：贴在侧栏左缘外侧，整块夹在视口内。 */
export function placeRaidPrepListHint(opts: {
  viewW: number;
  viewH: number;
  boxW: number;
  boxH: number;
  /** 侧栏左缘；气泡右缘落在这左侧 */
  edgeRight: number;
  triggerTop: number;
  pad?: number;
  gap?: number;
}): { left: number; top: number; maxWidth: number; maxHeight: number } {
  const pad = opts.pad ?? 8;
  const gap = opts.gap ?? 8;
  const viewW = Math.max(opts.viewW, pad * 2);
  const viewH = Math.max(opts.viewH, pad * 2);
  const leftRoom = opts.edgeRight - gap - pad;
  const maxWidth = Math.max(
    160,
    Math.min(viewW - pad * 2, leftRoom >= 160 ? leftRoom : viewW - pad * 2),
  );
  const maxHeight = Math.max(80, viewH - pad * 2);
  const bw = Math.min(Math.max(opts.boxW, 1), maxWidth);
  const bh = Math.min(Math.max(opts.boxH, 1), maxHeight);
  const left = Math.min(Math.max(opts.edgeRight - gap - bw, pad), viewW - pad - bw);
  const top = Math.min(Math.max(opts.triggerTop, pad), viewH - pad - bh);
  return { left, top, maxWidth, maxHeight };
}

/** 准备总结任务名悬停：当前图适用的目标描述（无描述则用类型名）。 */
export function collectRaidPrepTaskObjectiveLines(
  task: RaidPrepTaskLike,
  mapSlug: string,
): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const obj of collectRaidPrepTaskObjectives(task, mapSlug)) {
    if (seen.has(obj.text)) continue;
    seen.add(obj.text);
    lines.push(obj.text);
  }
  return lines;
}

export function buildRaidPrepSummary(
  tasks: RaidPrepTaskLike[],
  mapSlug: string,
  skippedByTask?: RaidPrepSkipMap,
  keySkippedByTask?: RaidPrepSkipMap,
): RaidPrepTaskSummary[] {
  return tasks.map((task) => {
    const skipped = raidPrepSkippedIds(skippedByTask, task.id);
    const keySkipped = keySkippedByTask ? raidPrepSkippedIds(keySkippedByTask, task.id) : skipped;
    const items = mergeRaidPrepNeededItems(collectRaidPrepTaskItems(task, mapSlug, skipped));
    const keys = mergeRaidPrepNeededItems(collectRaidPrepTaskKeys(task, mapSlug, keySkipped));
    const objectives = collectRaidPrepTaskObjectives(task, mapSlug);
    return {
      taskId: task.id,
      taskName: displayRaidPrepTaskName(task),
      traderSlug: (task.trader_slug || "").trim(),
      traderName: traderDisplayName(
        (task.trader_slug || "").trim(),
        (task.trader_name || "").trim(),
      ),
      itemsByType: groupRaidPrepItemsByType(items),
      keys,
      hasMapKeys:
        keys.length > 0 ||
        (keySkipped.size > 0 && collectRaidPrepTaskKeys(task, mapSlug).length > 0),
      shootSlots: collectRaidPrepTaskShootSlots(task, mapSlug, skipped),
      types: collectRaidPrepTaskTypes(task, mapSlug, skipped),
      objectiveLines: collectRaidPrepTaskObjectiveLines(task, mapSlug),
      objectives,
      sequenceGroups: collectRaidPrepSequenceGroups(task, mapSlug),
      mapComplete: raidPrepMapObjectivesComplete(task, mapSlug, skipped),
      otherMapGroups: collectRaidPrepOtherMapGroups(task, mapSlug),
      failChips: collectRaidPrepFailChips(task.fail_conditions),
    };
  });
}

/** 准备总结表：参与人数多的排前面；同人数按任务名。 */
export function sortRaidPrepSummaryByParticipants<T extends { taskId: string; taskName?: string }>(
  rows: readonly T[],
  participantsByTask?: ReadonlyMap<string, readonly unknown[]>,
): T[] {
  return [...rows].sort((a, b) => {
    const na = participantsByTask?.get(a.taskId)?.length ?? 0;
    const nb = participantsByTask?.get(b.taskId)?.length ?? 0;
    if (nb !== na) return nb - na;
    const nameA = (a.taskName || a.taskId).trim() || a.taskId;
    const nameB = (b.taskName || b.taskId).trim() || b.taskId;
    return nameA.localeCompare(nameB, "zh");
  });
}

/** 同一任务多个地图点：用「第N处」编号，避免「湿活-2」+「1」读成「湿活-21」。 */
export function formatRaidPrepOverlayPointTitle(
  taskName: string,
  index: number,
  total: number,
): string {
  const name = (taskName || "").trim();
  if (!name) return "";
  if (total <= 1) return name;
  return `${name}（第${index + 1}处）`;
}

export const RAID_PREP_QUEST_POINT_ACTIONS = ["guide", "complete", "uncomplete"] as const;

export type RaidPrepQuestPointAction = (typeof RAID_PREP_QUEST_POINT_ACTIONS)[number];

export const RAID_PREP_QUEST_POINT_ACTION_LABELS: Record<RaidPrepQuestPointAction, string> = {
  guide: "查看攻略",
  complete: "已完成该步骤",
  uncomplete: "取消完成该步骤",
};

export const RAID_PREP_QUEST_POINT_MENU_HINT = "点击后可查看攻略，或标记 / 取消完成";

/** 自己已勾完、地图上只因为队友没勾才留下。 */
export const RAID_PREP_QUEST_HELP_LABEL = "帮";

export const RAID_PREP_QUEST_HELP_HINT = "你已完成，地图上留给还没勾的队友";

/** 「帮」步骤统一色：和自己还要做的任务色分开。 */
export const RAID_PREP_QUEST_HELP_COLOR = "#8a8878";

export function raidPrepQuestPaintColor(color: string, help?: boolean): string {
  return help ? RAID_PREP_QUEST_HELP_COLOR : color;
}

/** 地图步骤点点击菜单：有可勾步骤时出菜单，只有攻略则直接打开。 */
export function raidPrepQuestPointMenuActions(opts: {
  canOpenGuide?: boolean;
  canComplete?: boolean;
  objectiveId?: string;
  alreadyDone?: boolean;
}): RaidPrepQuestPointAction[] {
  const out: RaidPrepQuestPointAction[] = [];
  if (opts.canOpenGuide) out.push("guide");
  if (opts.canComplete && String(opts.objectiveId || "").trim()) {
    out.push(opts.alreadyDone ? "uncomplete" : "complete");
  }
  return out;
}

function distinguishTaskOverlays(overlays: TarkovRaidPrepOverlay[]): TarkovRaidPrepOverlay[] {
  const groups = new Map<string, TarkovRaidPrepOverlay[]>();
  for (const row of overlays) {
    const list = groups.get(row.taskId);
    if (list) list.push(row);
    else groups.set(row.taskId, [row]);
  }
  for (const list of groups.values()) {
    const anyKey = list.some((row) => row.keyNames.length > 0);
    list.forEach((row, index) => {
      row.title = formatRaidPrepOverlayPointTitle(row.title, index, list.length);
      row.showNoKey = anyKey && row.keyNames.length === 0;
    });
  }
  return overlays;
}

function raidPrepSelfUserId(userId: number | null | undefined): number | undefined {
  if (userId == null || !Number.isFinite(userId) || userId <= 0) return undefined;
  return userId;
}

function raidPrepViewerSkippedObjective(
  skippedByTask: RaidPrepSkipMap | undefined,
  taskId: string,
  objectiveId: string,
): boolean {
  const id = String(objectiveId || "").trim();
  return Boolean(id && skippedByTask?.get(taskId)?.has(id));
}

type OverlaySelectionIndex = {
  doneIndex: ReadonlySet<string>;
  skippedByTask?: RaidPrepSkipMap;
  selfId?: number;
};

/** 勾选的人是否已做完该步骤：自己看 skip，别人看房间/准备里的 objective_dones。 */
function raidPrepSelectedPersonFinishedObjective(
  person: RaidPrepMapParticipant,
  taskId: string,
  objectiveId: string,
  index: OverlaySelectionIndex,
): boolean {
  const objId = String(objectiveId || "").trim();
  if (!objId) return false;
  if (person.userId != null) {
    const tid = String(taskId || "").trim();
    if (tid && index.doneIndex.has(objectiveDoneKey(person.userId, tid, objId))) {
      return true;
    }
    if (index.selfId != null && person.userId === index.selfId) {
      return raidPrepViewerSkippedObjective(index.skippedByTask, taskId, objId);
    }
    return false;
  }
  return raidPrepViewerSkippedObjective(index.skippedByTask, taskId, objId);
}

function raidPrepOverlayViewerFinished(
  row: Pick<TarkovRaidPrepOverlay, "taskId" | "objectiveId">,
  index: OverlaySelectionIndex,
): boolean {
  const objId = (row.objectiveId || "").trim();
  if (!objId) return false;
  if (raidPrepViewerSkippedObjective(index.skippedByTask, row.taskId, objId)) {
    return true;
  }
  if (index.selfId == null) return false;
  const tid = String(row.taskId || "").trim();
  return Boolean(tid && index.doneIndex.has(objectiveDoneKey(index.selfId, tid, objId)));
}

/** 当前用户已勾掉的步骤：自己的地图上不再展示。 */
export function filterRaidPrepOverlaysForViewer(
  overlays: readonly TarkovRaidPrepOverlay[],
  skippedByTask?: RaidPrepSkipMap,
): TarkovRaidPrepOverlay[] {
  return overlays.filter(
    (row) => !raidPrepViewerSkippedObjective(skippedByTask, row.taskId, row.objectiveId),
  );
}

/**
 * 勾上谁，就按谁还没做完来留点。
 * 本用户已完成的步骤默认隐藏；勾选查看其他用户时，仅当对方尚未完成才展示。
 * selectedKeys 为 null（无人树）时回退个人 skip。
 */
export function filterRaidPrepOverlaysForSelection(
  overlays: readonly TarkovRaidPrepOverlay[],
  opts: {
    selectedKeys?: ReadonlySet<string> | null;
    participantsByTask?: ReadonlyMap<
      string,
      readonly { name?: string | null; userId?: number | null }[]
    >;
    objectiveDones?: readonly RaidPrepObjectiveDoneLike[] | null;
    skippedByTask?: RaidPrepSkipMap;
    selfUserId?: number | null;
  },
): TarkovRaidPrepOverlay[] {
  const selectedKeys = opts.selectedKeys ?? null;
  if (selectedKeys == null) {
    return filterRaidPrepOverlaysForViewer(overlays, opts.skippedByTask);
  }
  if (!selectedKeys.size) return [];
  const index: OverlaySelectionIndex = {
    doneIndex: indexObjectiveDones(opts.objectiveDones),
    skippedByTask: opts.skippedByTask,
    selfId: raidPrepSelfUserId(opts.selfUserId),
  };
  const peopleCache = new Map<string, RaidPrepMapParticipant[]>();
  const getPeople = (taskId: string): RaidPrepMapParticipant[] => {
    let people = peopleCache.get(taskId);
    if (!people) {
      people = raidPrepParticipants(opts.participantsByTask?.get(taskId));
      peopleCache.set(taskId, people);
    }
    return people;
  };
  const out: TarkovRaidPrepOverlay[] = [];
  for (const row of overlays) {
    const people = getPeople(row.taskId);
    if (!raidPrepQuestOverlayVisible(people, selectedKeys)) continue;
    const objId = (row.objectiveId || "").trim();
    const selected: RaidPrepMapParticipant[] = [];
    for (const person of people) {
      if (selectedKeys.has(raidPrepPersonKey(person))) selected.push(person);
    }
    const neededBy = selected.filter(
      (person) =>
        !raidPrepSelectedPersonFinishedObjective(person, row.taskId, row.objectiveId, index),
    );
    if (objId) {
      if (!selected.length) {
        if (raidPrepViewerSkippedObjective(index.skippedByTask, row.taskId, objId)) continue;
      } else if (!neededBy.length) {
        continue;
      }
    }
    out.push({
      ...row,
      done: raidPrepOverlayViewerFinished(row, index),
      neededBy,
    });
  }
  return out;
}

function normZoneCoord(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return "none";
  const rounded = Math.round(value * 1000) / 1000;
  return (rounded === 0 ? 0 : rounded).toFixed(3);
}

function normZoneOutlineKey(
  outline: Array<{ x?: number | null; y?: number | null; z?: number | null }> | null | undefined,
): string {
  const valid = validPoints(outline);
  if (!valid.length) return "";
  let pts = valid.map((p) => `${normZoneCoord(p.x)},${normZoneCoord(p.y)},${normZoneCoord(p.z)}`);
  if (pts.length >= 3) {
    if (pts[0] === pts[pts.length - 1]) pts = pts.slice(0, -1);
    if (pts.length) {
      const n = pts.length;
      const seqs = [pts, [...pts].reverse()];
      let best = "";
      for (const seq of seqs) {
        for (let i = 0; i < n; i += 1) {
          const cand = [...seq.slice(i), ...seq.slice(0, i)].join(";");
          if (!best || cand < best) best = cand;
        }
      }
      return best;
    }
  }
  return pts.join(";");
}

function raidPrepOverlayZoneDedupeKey(
  zone: NonNullable<NonNullable<RaidPrepTaskLike["objectives"]>[number]["zones"]>[number],
  mapSlug: string,
): string {
  const mapKey = String(zone.map_id || zone.map_slug || mapSlug || "")
    .trim()
    .toLowerCase();
  const zoneId = String(zone.id || "").trim();
  const parts: string[] = [];
  if (isFiniteNumber(zone.x) && isFiniteNumber(zone.z)) {
    parts.push(`pt:${normZoneCoord(zone.x)},${normZoneCoord(zone.y)},${normZoneCoord(zone.z)}`);
  }
  const outlineKey = normZoneOutlineKey(zone.outline);
  if (outlineKey) parts.push(`ol:${outlineKey}`);
  if (!parts.length && !zoneId) return "";
  const height = `h:${normZoneCoord(zone.bottom)}..${normZoneCoord(zone.top)}`;
  return `m:${mapKey}|id:${zoneId}|${parts.join("|")}|${height}`;
}

/** 地图任务点：按本图几何生成；缺钥匙不藏点。个人勾选由 filterRaidPrepOverlaysForViewer 处理。 */
export function buildRaidPrepOverlays(
  tasks: RaidPrepTaskLike[],
  mapSlug: string,
): TarkovRaidPrepOverlay[] {
  const keys = mapSlugKeys(mapSlug);
  const overlays: TarkovRaidPrepOverlay[] = [];
  tasks.forEach((task, taskIndex) => {
    const color = colorForTaskIndex(taskIndex);
    const taskName = displayRaidPrepTaskName(task);
    const traderSlug = (task.trader_slug || "").trim();
    const taskSteps = collectRaidPrepTaskObjectives(task, mapSlug);
    (task.objectives || []).forEach((obj, objIndex) => {
      const objId = raidPrepObjectiveKey(obj, objIndex);
      const steps = taskSteps.map((step) => ({
        id: step.id,
        text: step.text,
        optional: step.optional,
        active: step.id === objId,
      }));
      const subtitle = steps.find((step) => step.active)?.text || raidPrepObjectiveStepText(obj);
      const optional = Boolean(obj.optional);
      const keyNames = objectiveKeyNames(obj);
      let zoneIdx = 0;
      const seenZones = new Set<string>();
      for (const zone of obj.zones || []) {
        if (!locationHitsMap(zone, keys)) continue;
        const dedupe = raidPrepOverlayZoneDedupeKey(zone, mapSlug);
        if (dedupe) {
          if (seenZones.has(dedupe)) continue;
          seenZones.add(dedupe);
        }
        const outline = validPoints(zone.outline);
        const center =
          isFiniteNumber(zone.x) && isFiniteNumber(zone.z)
            ? [
                {
                  x: zone.x,
                  z: zone.z,
                  ...(isFiniteNumber(zone.y) ? { y: zone.y } : {}),
                },
              ]
            : [];
        const polygon = outline.length >= 3 ? outline : [];
        const points = polygon.length ? center : [...center, ...outline];
        if (!polygon.length && !points.length) continue;
        overlays.push({
          key: `${task.id}:obj:${obj.id || objIndex}:zone:${zone.id || zoneIdx}`,
          taskId: task.id,
          kind: "zone",
          color,
          title: taskName,
          subtitle,
          steps,
          traderSlug,
          keyNames,
          showNoKey: false,
          optional,
          objectiveId: objId,
          outline: polygon,
          points,
          height: zoneHeightSpan(zone) || pointsHeightSpan(points),
        });
        zoneIdx += 1;
      }
      let locIdx = 0;
      for (const loc of obj.possible_locations || []) {
        if (!locationHitsMap(loc, keys)) continue;
        const positions = uniqueRaidPrepPoints(validPoints(loc.positions));
        if (!positions.length) continue;
        overlays.push({
          key: `${task.id}:obj:${obj.id || objIndex}:spawn:${locIdx}`,
          taskId: task.id,
          kind: "spawn",
          color,
          title: taskName,
          subtitle: subtitle || "可能刷新点",
          steps,
          traderSlug,
          keyNames,
          showNoKey: false,
          optional,
          objectiveId: objId,
          outline: [],
          points: positions,
          height: pointsHeightSpan(positions),
        });
        locIdx += 1;
      }
    });
  });
  return distinguishTaskOverlays(overlays);
}

export type RaidPrepLocateTarget = RaidPrepPoint & { objectiveId: string };

/** 任务在当前地图的定位点：非 optional 在前，可选在后。 */
export function resolveRaidPrepLocateTargets(
  task: RaidPrepTaskLike,
  mapSlug: string,
  skipped?: ReadonlySet<string>,
): RaidPrepLocateTarget[] {
  const keys = mapSlugKeys(mapSlug);
  const required: RaidPrepLocateTarget[] = [];
  const optional: RaidPrepLocateTarget[] = [];
  const seen = new Set<string>();
  const done = skipped || EMPTY_SKIP;
  const pushPoint = (bucket: RaidPrepLocateTarget[], point: RaidPrepPoint, objectiveId: string) => {
    const key = raidPrepPointKey(point);
    if (seen.has(key)) return;
    seen.add(key);
    bucket.push({ ...point, objectiveId });
  };
  (task.objectives || []).forEach((obj, index) => {
    const objectiveId = raidPrepObjectiveKey(obj, index);
    if (done.has(objectiveId)) return;
    const bucket = obj.optional ? optional : required;
    for (const zone of obj.zones || []) {
      if (!locationHitsMap(zone, keys)) continue;
      const point = zoneAnchorPoint(zone);
      if (point) pushPoint(bucket, point, objectiveId);
    }
    for (const loc of obj.possible_locations || []) {
      if (!locationHitsMap(loc, keys)) continue;
      for (const point of validPoints(loc.positions)) {
        pushPoint(bucket, point, objectiveId);
      }
    }
  });
  return [...required, ...optional];
}

export function resolveRaidPrepLocatePoints(
  task: RaidPrepTaskLike,
  mapSlug: string,
  skipped?: ReadonlySet<string>,
): RaidPrepPoint[] {
  return resolveRaidPrepLocateTargets(task, mapSlug, skipped).map(
    ({ objectiveId: _objectiveId, ...point }) => point,
  );
}

/**
 * 还有能画在地图上、且未勾完的点时才显示定位。
 * 几何还没灌进来时，目录标记有点且本图还有未勾步骤，先留着按钮。
 */
export function raidPrepTaskCanLocate(
  task: RaidPrepTaskLike,
  mapSlug: string,
  skipped?: ReadonlySet<string> | null,
  opts?: { taskDone?: boolean; hasMapMarkers?: boolean },
): boolean {
  if (opts?.taskDone) return false;
  const done = skipped || undefined;
  if (resolveRaidPrepLocateTargets(task, mapSlug, done).length) return true;
  if (resolveRaidPrepLocateTargets(task, mapSlug).length) return false;
  if (!opts?.hasMapMarkers) return false;
  const steps = collectRaidPrepTaskObjectives(task, mapSlug);
  if (!steps.length) return true;
  const have = skipped || EMPTY_SKIP;
  return steps.some((step) => !have.has(step.id));
}
