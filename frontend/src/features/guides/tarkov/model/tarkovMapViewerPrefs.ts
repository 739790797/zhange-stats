import { parseFilterGroupsCollapsed, type TarkovMapFilterGroupId } from "./tarkovMapFilterGroups";
import {
  defaultExtractKindFlags,
  TARKOV_EXTRACT_KINDS,
  type TarkovExtractKind,
  type TarkovExtractKindFlags,
} from "./tarkovMapExtracts";
import {
  defaultTarkovMapKindFlags,
  parseKindFlags,
  type TarkovMapKindFlags,
} from "./tarkovMapMarkers";
import { withLootLooseKindFlags, type TarkovLootLooseCategoryIndex } from "./tarkovMapLootLoose";
import {
  defaultSpawnKindFlags,
  TARKOV_SPAWN_KINDS,
  type TarkovSpawnKind,
  type TarkovSpawnKindFlags,
} from "./tarkovMapSpawns";

export const TARKOV_MAP_VIEWER_STORAGE_KEY = "zhange.guides.tarkov.mapViewer.v1";
const STORAGE_KEY = TARKOV_MAP_VIEWER_STORAGE_KEY;

export type TarkovMapOverlayMode = "all" | "boss-spawns" | "locks";

/** 互动地图侧栏始终给出战利品父级开关；Boss/门锁 overlay 不提供。 */
export function mapLootLayerTogglesVisible(overlayMode: TarkovMapOverlayMode = "all"): boolean {
  return overlayMode === "all";
}

/** overlay 模式的固定开关要引用稳定，否则地图按开关重建图层的 effect 每次渲染都会跑。 */
const OVERLAY_EXTRACTS_OFF: TarkovExtractKindFlags = Object.freeze(defaultExtractKindFlags(false));
const OVERLAY_SPAWNS_BOSS_ONLY: TarkovSpawnKindFlags = Object.freeze({
  pmc: false,
  scav: false,
  sniper: false,
  boss: true,
});
const OVERLAY_SPAWNS_OFF: TarkovSpawnKindFlags = Object.freeze(defaultSpawnKindFlags(false));
const OVERLAY_EMPTY_KINDS: TarkovMapKindFlags = Object.freeze({});

export function overlayFlagsForMode(
  prefs: TarkovMapViewerPrefs,
  overlayMode: TarkovMapOverlayMode = "all",
): Pick<
  TarkovMapViewerPrefs,
  | "extractKinds"
  | "spawnKinds"
  | "bossKinds"
  | "showLabels"
  | "showQuests"
  | "showLocks"
  | "showPadlocks"
  | "showHazards"
  | "showSwitches"
  | "showStationary"
  | "showBtrStops"
  | "showLootContainers"
  | "showLootLoose"
  | "hazardKinds"
  | "lootContainerKinds"
  | "lootLooseKinds"
  | "alwaysShowSnipers"
  | "alwaysShowExtracts"
  | "alwaysShowHazardBounds"
> {
  if (overlayMode === "boss-spawns") {
    return {
      extractKinds: OVERLAY_EXTRACTS_OFF,
      spawnKinds: OVERLAY_SPAWNS_BOSS_ONLY,
      bossKinds: OVERLAY_EMPTY_KINDS,
      showLabels: false,
      showQuests: false,
      showLocks: false,
      showPadlocks: false,
      showHazards: false,
      showSwitches: false,
      showStationary: false,
      showBtrStops: false,
      showLootContainers: false,
      showLootLoose: false,
      hazardKinds: prefs.hazardKinds,
      lootContainerKinds: prefs.lootContainerKinds,
      lootLooseKinds: prefs.lootLooseKinds,
      alwaysShowSnipers: prefs.alwaysShowSnipers,
      alwaysShowExtracts: prefs.alwaysShowExtracts,
      alwaysShowHazardBounds: prefs.alwaysShowHazardBounds,
    };
  }
  if (overlayMode === "locks") {
    return {
      extractKinds: OVERLAY_EXTRACTS_OFF,
      spawnKinds: OVERLAY_SPAWNS_OFF,
      bossKinds: prefs.bossKinds,
      showLabels: true,
      showQuests: false,
      showLocks: true,
      showPadlocks: false,
      showHazards: false,
      showSwitches: false,
      showStationary: false,
      showBtrStops: false,
      showLootContainers: false,
      showLootLoose: false,
      hazardKinds: prefs.hazardKinds,
      lootContainerKinds: prefs.lootContainerKinds,
      lootLooseKinds: prefs.lootLooseKinds,
      alwaysShowSnipers: prefs.alwaysShowSnipers,
      alwaysShowExtracts: prefs.alwaysShowExtracts,
      alwaysShowHazardBounds: prefs.alwaysShowHazardBounds,
    };
  }
  return {
    extractKinds: prefs.extractKinds,
    spawnKinds: prefs.spawnKinds,
    bossKinds: prefs.bossKinds,
    showLabels: prefs.showLabels,
    showQuests: prefs.showQuests,
    showLocks: prefs.showLocks,
    showPadlocks: prefs.showPadlocks,
    showHazards: prefs.showHazards,
    showSwitches: prefs.showSwitches,
    showStationary: prefs.showStationary,
    showBtrStops: prefs.showBtrStops,
    showLootContainers: prefs.showLootContainers,
    showLootLoose: prefs.showLootLoose,
    hazardKinds: prefs.hazardKinds,
    lootContainerKinds: prefs.lootContainerKinds,
    lootLooseKinds: prefs.lootLooseKinds,
    alwaysShowSnipers: prefs.alwaysShowSnipers,
    alwaysShowExtracts: prefs.alwaysShowExtracts,
    alwaysShowHazardBounds: prefs.alwaysShowHazardBounds,
  };
}

/** 钥匙详情要看得见那一扇门，比任务点再近两级。 */
export function mapFocusZoom(
  overlayMode: TarkovMapOverlayMode,
  minZoom: number,
  maxZoom: number,
  currentZoom: number,
): number {
  const bump = overlayMode === "locks" ? 3 : 1;
  const target = Math.min(maxZoom, minZoom + bump);
  return Math.max(currentZoom, target);
}

export type TarkovMapViewerStyle = "svg" | "tile";

export type TarkovMapViewerPrefs = {
  style: TarkovMapViewerStyle;
  /** 左上角图层筛选面板是否展开。 */
  filterPanelOpen: boolean;
  /** 有子项的大类是否收起；缺省展开。 */
  filterGroupsCollapsed: Partial<Record<TarkovMapFilterGroupId, boolean>>;
  floorsByMap: Record<string, string>;
  /** 按阵营分类的撤离点显隐；对齐 tarkov.dev Extracts 子图层。 */
  extractKinds: TarkovExtractKindFlags;
  /** 出生点：PMC / Scav / 狙击 Scav / Boss；对齐 tarkov.dev Spawns。 */
  spawnKinds: TarkovSpawnKindFlags;
  /** 按 Boss id 细分显隐；未记录默认开启（true）。 */
  bossKinds: TarkovMapKindFlags;
  showLabels: boolean;
  showQuests: boolean;
  showLocks: boolean;
  showPadlocks: boolean;
  showHazards: boolean;
  showSwitches: boolean;
  showStationary: boolean;
  showBtrStops: boolean;
  showLootContainers: boolean;
  showLootLoose: boolean;
  hazardKinds: TarkovMapKindFlags;
  lootContainerKinds: TarkovMapKindFlags;
  lootLooseKinds: TarkovMapKindFlags;
  /** 对齐 tarkov.dev 地图偏好设置：狙击 Scav 不受楼层淡化影响（默认开）。 */
  alwaysShowSnipers: boolean;
  /** 对齐 tarkov.dev 地图偏好设置：撤离点不受楼层淡化影响（默认关）。 */
  alwaysShowExtracts: boolean;
  /** 对齐 tarkov.dev 地图偏好设置：始终显示危险区范围轮廓（默认关）。 */
  alwaysShowHazardBounds: boolean;
};

export const DEFAULT_TARKOV_MAP_VIEWER_PREFS: TarkovMapViewerPrefs = {
  style: "svg",
  filterPanelOpen: true,
  filterGroupsCollapsed: {},
  floorsByMap: {},
  extractKinds: defaultExtractKindFlags(true),
  spawnKinds: defaultSpawnKindFlags(true),
  bossKinds: defaultTarkovMapKindFlags(),
  showLabels: true,
  showQuests: true,
  showLocks: true,
  showPadlocks: false,
  showHazards: true,
  showSwitches: true,
  showStationary: true,
  showBtrStops: true,
  showLootContainers: false,
  showLootLoose: false,
  hazardKinds: defaultTarkovMapKindFlags(),
  lootContainerKinds: defaultTarkovMapKindFlags(),
  lootLooseKinds: defaultTarkovMapKindFlags(),
  alwaysShowSnipers: true,
  alwaysShowExtracts: false,
  alwaysShowHazardBounds: false,
};

function asStyle(value: unknown): TarkovMapViewerStyle | null {
  return value === "svg" || value === "tile" ? value : null;
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function parseFloorsByMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (
      !key ||
      key === "__proto__" ||
      key === "constructor" ||
      key === "prototype" ||
      typeof value !== "string"
    ) {
      continue;
    }
    out[key] = value;
  }
  return out;
}

function parseExtractKinds(raw: unknown, legacyShowExtracts: unknown): TarkovExtractKindFlags {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const row = raw as Record<string, unknown>;
    const out = defaultExtractKindFlags(true);
    for (const kind of TARKOV_EXTRACT_KINDS) {
      out[kind] = asBool(row[kind], out[kind]);
    }
    return out;
  }
  /* 旧版 showExtracts:boolean → 四类同开同关 */
  return defaultExtractKindFlags(asBool(legacyShowExtracts, true));
}

function parseSpawnKinds(raw: unknown, legacyShowBosses: unknown): TarkovSpawnKindFlags {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const row = raw as Record<string, unknown>;
    const out = defaultSpawnKindFlags(true);
    for (const kind of TARKOV_SPAWN_KINDS) {
      out[kind] = asBool(row[kind], out[kind]);
    }
    return out;
  }
  /* 旧版 showBosses:boolean → 只迁 Boss，PMC/Scav 默认开 */
  const out = defaultSpawnKindFlags(true);
  out.boss = asBool(legacyShowBosses, true);
  return out;
}

function emptyPrefs(): TarkovMapViewerPrefs {
  return {
    ...DEFAULT_TARKOV_MAP_VIEWER_PREFS,
    filterGroupsCollapsed: {},
    floorsByMap: {},
    extractKinds: defaultExtractKindFlags(true),
    spawnKinds: defaultSpawnKindFlags(true),
    bossKinds: defaultTarkovMapKindFlags(),
    hazardKinds: defaultTarkovMapKindFlags(),
    lootContainerKinds: defaultTarkovMapKindFlags(),
    lootLooseKinds: defaultTarkovMapKindFlags(),
  };
}

export function parseTarkovMapViewerPrefs(raw: string | null): TarkovMapViewerPrefs {
  if (!raw) return emptyPrefs();
  try {
    const parsed = JSON.parse(raw) as Partial<TarkovMapViewerPrefs> & {
      showExtracts?: unknown;
      showBosses?: unknown;
    };
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return emptyPrefs();
    }
    return {
      style: asStyle(parsed.style) ?? DEFAULT_TARKOV_MAP_VIEWER_PREFS.style,
      filterPanelOpen: asBool(
        parsed.filterPanelOpen,
        DEFAULT_TARKOV_MAP_VIEWER_PREFS.filterPanelOpen,
      ),
      filterGroupsCollapsed: parseFilterGroupsCollapsed(parsed.filterGroupsCollapsed),
      floorsByMap: parseFloorsByMap(parsed.floorsByMap),
      extractKinds: parseExtractKinds(parsed.extractKinds, parsed.showExtracts),
      spawnKinds: parseSpawnKinds(parsed.spawnKinds, parsed.showBosses),
      bossKinds: parseKindFlags(parsed.bossKinds),
      showLabels: asBool(parsed.showLabels, DEFAULT_TARKOV_MAP_VIEWER_PREFS.showLabels),
      showQuests: asBool(parsed.showQuests, DEFAULT_TARKOV_MAP_VIEWER_PREFS.showQuests),
      showLocks: asBool(parsed.showLocks, DEFAULT_TARKOV_MAP_VIEWER_PREFS.showLocks),
      showPadlocks: asBool(parsed.showPadlocks, DEFAULT_TARKOV_MAP_VIEWER_PREFS.showPadlocks),
      showHazards: asBool(parsed.showHazards, DEFAULT_TARKOV_MAP_VIEWER_PREFS.showHazards),
      showSwitches: asBool(parsed.showSwitches, DEFAULT_TARKOV_MAP_VIEWER_PREFS.showSwitches),
      showStationary: asBool(parsed.showStationary, DEFAULT_TARKOV_MAP_VIEWER_PREFS.showStationary),
      showBtrStops: asBool(parsed.showBtrStops, DEFAULT_TARKOV_MAP_VIEWER_PREFS.showBtrStops),
      showLootContainers: asBool(
        parsed.showLootContainers,
        DEFAULT_TARKOV_MAP_VIEWER_PREFS.showLootContainers,
      ),
      showLootLoose: asBool(parsed.showLootLoose, DEFAULT_TARKOV_MAP_VIEWER_PREFS.showLootLoose),
      hazardKinds: parseKindFlags(parsed.hazardKinds),
      lootContainerKinds: parseKindFlags(parsed.lootContainerKinds),
      lootLooseKinds: parseKindFlags(parsed.lootLooseKinds),
      alwaysShowSnipers: asBool(
        parsed.alwaysShowSnipers,
        DEFAULT_TARKOV_MAP_VIEWER_PREFS.alwaysShowSnipers,
      ),
      alwaysShowExtracts: asBool(
        parsed.alwaysShowExtracts,
        DEFAULT_TARKOV_MAP_VIEWER_PREFS.alwaysShowExtracts,
      ),
      alwaysShowHazardBounds: asBool(
        parsed.alwaysShowHazardBounds,
        DEFAULT_TARKOV_MAP_VIEWER_PREFS.alwaysShowHazardBounds,
      ),
    };
  } catch {
    return emptyPrefs();
  }
}

export function hasStoredTarkovMapViewerPrefs(): boolean {
  try {
    return Boolean(localStorage.getItem(STORAGE_KEY));
  } catch {
    return false;
  }
}

export function loadTarkovMapViewerPrefs(): TarkovMapViewerPrefs {
  try {
    return parseTarkovMapViewerPrefs(localStorage.getItem(STORAGE_KEY));
  } catch {
    return emptyPrefs();
  }
}

export function saveTarkovMapViewerPrefs(prefs: TarkovMapViewerPrefs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore quota / private mode */
  }
}

export function resolveMapStyle(
  saved: TarkovMapViewerStyle,
  canSvg: boolean,
  canTile: boolean,
): TarkovMapViewerStyle {
  if (saved === "svg" && canSvg) return "svg";
  if (saved === "tile" && canTile) return "tile";
  if (canSvg) return "svg";
  return "tile";
}

/** maps.json `show: true` 的默认高度层（立交桥 2 层、破冰者医务室）。 */
export function defaultShownFloorName(
  layers?: Array<{ name?: string; show?: boolean }> | null,
): string {
  const shown = (layers || []).find((layer) => layer.show && (layer.name || "").trim());
  return (shown?.name || "").trim();
}

/** `undefined` = 这张图还没选过；空字符串 = 地面 */
export function resolveMapFloor(
  saved: string | undefined,
  floorNames: string[],
  fallback = "",
): string {
  if (saved === undefined) {
    return fallback && floorNames.includes(fallback) ? fallback : "";
  }
  if (!saved) return "";
  return floorNames.includes(saved) ? saved : "";
}

export function withMapFloor(
  prefs: TarkovMapViewerPrefs,
  mapKey: string,
  floor: string,
): TarkovMapViewerPrefs {
  if (!mapKey) return prefs;
  return {
    ...prefs,
    floorsByMap: { ...prefs.floorsByMap, [mapKey]: floor },
  };
}

export function withExtractKind(
  prefs: TarkovMapViewerPrefs,
  kind: TarkovExtractKind,
  on: boolean,
): TarkovMapViewerPrefs {
  return {
    ...prefs,
    extractKinds: { ...prefs.extractKinds, [kind]: on },
  };
}

export function withSpawnKind(
  prefs: TarkovMapViewerPrefs,
  kind: TarkovSpawnKind,
  on: boolean,
): TarkovMapViewerPrefs {
  return {
    ...prefs,
    spawnKinds: { ...prefs.spawnKinds, [kind]: on },
  };
}

/** 切换单个 Boss 的显隐；若当前 Boss 总开关为关，则仅开启被点击的这一个 Boss。 */
export function withBossKind(
  prefs: TarkovMapViewerPrefs,
  bossId: string,
  on: boolean,
  presentBossIds: readonly string[] = [],
): TarkovMapViewerPrefs {
  const id = (bossId || "").trim();
  if (!id) return prefs;
  const nextBossKinds: TarkovMapKindFlags = { ...prefs.bossKinds };
  if (on && !prefs.spawnKinds.boss) {
    for (const pid of presentBossIds) {
      if (pid && pid !== id) {
        nextBossKinds[pid] = false;
      }
    }
  }
  nextBossKinds[id] = on;
  const nextSpawnBoss = on ? true : prefs.spawnKinds.boss;
  return {
    ...prefs,
    spawnKinds:
      nextSpawnBoss === prefs.spawnKinds.boss
        ? prefs.spawnKinds
        : { ...prefs.spawnKinds, boss: nextSpawnBoss },
    bossKinds: nextBossKinds,
  };
}

export function withHazardKind(
  prefs: TarkovMapViewerPrefs,
  kind: string,
  on: boolean,
  presentKinds: readonly string[] = [],
): TarkovMapViewerPrefs {
  const key = (kind || "").trim();
  if (!key) return prefs;
  const nextKinds: TarkovMapKindFlags = { ...prefs.hazardKinds };
  if (on && !prefs.showHazards) {
    for (const pk of presentKinds) {
      if (pk && pk !== key) nextKinds[pk] = false;
    }
  }
  nextKinds[key] = on;
  return {
    ...prefs,
    showHazards: on ? true : prefs.showHazards,
    hazardKinds: nextKinds,
  };
}

export function withLootContainerKind(
  prefs: TarkovMapViewerPrefs,
  kind: string,
  on: boolean,
  presentKinds: readonly string[] = [],
): TarkovMapViewerPrefs {
  const key = (kind || "").trim();
  if (!key) return prefs;
  const nextKinds: TarkovMapKindFlags = { ...prefs.lootContainerKinds };
  if (on && !prefs.showLootContainers) {
    for (const pk of presentKinds) {
      if (pk && pk !== key) nextKinds[pk] = false;
    }
  }
  nextKinds[key] = on;
  return {
    ...prefs,
    showLootContainers: on ? true : prefs.showLootContainers,
    lootContainerKinds: nextKinds,
  };
}

export type TarkovLootLooseToggleOptions = {
  presentKinds?: readonly string[];
  categoryIndex?: TarkovLootLooseCategoryIndex | null;
};

export function withLootLooseKind(
  prefs: TarkovMapViewerPrefs,
  kind: string,
  on: boolean,
  opts?: TarkovLootLooseToggleOptions,
): TarkovMapViewerPrefs {
  const nextKinds = withLootLooseKindFlags(prefs.lootLooseKinds, [kind], on, {
    layerWasOn: prefs.showLootLoose,
    presentKinds: opts?.presentKinds,
    categoryIndex: opts?.categoryIndex,
  });
  return {
    ...prefs,
    showLootLoose: on ? true : prefs.showLootLoose,
    lootLooseKinds: nextKinds,
  };
}

/** 批量切换一组散落物子分类（如赛季文件分组全选/全取消）。 */
export function withLootLooseKinds(
  prefs: TarkovMapViewerPrefs,
  kinds: readonly string[],
  on: boolean,
  opts?: TarkovLootLooseToggleOptions,
): TarkovMapViewerPrefs {
  if (!kinds.length) return prefs;
  const nextKinds = withLootLooseKindFlags(prefs.lootLooseKinds, kinds, on, {
    layerWasOn: prefs.showLootLoose,
    presentKinds: opts?.presentKinds,
    categoryIndex: opts?.categoryIndex,
  });
  return {
    ...prefs,
    showLootLoose: on ? true : prefs.showLootLoose,
    lootLooseKinds: nextKinds,
  };
}

/** 恢复点位筛选默认值，保留当前底图样式、各图楼层选择与面板折叠态。 */
export function resetFilterLayersToDefault(prefs: TarkovMapViewerPrefs): TarkovMapViewerPrefs {
  return {
    ...prefs,
    extractKinds: defaultExtractKindFlags(true),
    spawnKinds: defaultSpawnKindFlags(true),
    bossKinds: defaultTarkovMapKindFlags(),
    showLabels: DEFAULT_TARKOV_MAP_VIEWER_PREFS.showLabels,
    showQuests: DEFAULT_TARKOV_MAP_VIEWER_PREFS.showQuests,
    showLocks: DEFAULT_TARKOV_MAP_VIEWER_PREFS.showLocks,
    showPadlocks: DEFAULT_TARKOV_MAP_VIEWER_PREFS.showPadlocks,
    showHazards: DEFAULT_TARKOV_MAP_VIEWER_PREFS.showHazards,
    showSwitches: DEFAULT_TARKOV_MAP_VIEWER_PREFS.showSwitches,
    showStationary: DEFAULT_TARKOV_MAP_VIEWER_PREFS.showStationary,
    showBtrStops: DEFAULT_TARKOV_MAP_VIEWER_PREFS.showBtrStops,
    showLootContainers: DEFAULT_TARKOV_MAP_VIEWER_PREFS.showLootContainers,
    showLootLoose: DEFAULT_TARKOV_MAP_VIEWER_PREFS.showLootLoose,
    hazardKinds: defaultTarkovMapKindFlags(),
    lootContainerKinds: defaultTarkovMapKindFlags(),
    lootLooseKinds: defaultTarkovMapKindFlags(),
  };
}

/** 仅看常用预设：保留地名/BTR、撤离点、Boss、钥匙门锁与任务，关闭高频干扰图层。 */
export function applyCommonFilterPreset(prefs: TarkovMapViewerPrefs): TarkovMapViewerPrefs {
  return {
    ...prefs,
    extractKinds: defaultExtractKindFlags(true),
    spawnKinds: {
      pmc: false,
      scav: false,
      sniper: false,
      boss: true,
    },
    bossKinds: defaultTarkovMapKindFlags(),
    showLabels: true,
    showBtrStops: true,
    showLocks: true,
    showPadlocks: false,
    showSwitches: false,
    showStationary: false,
    showHazards: false,
    showLootContainers: false,
    showLootLoose: false,
    showQuests: true,
  };
}
