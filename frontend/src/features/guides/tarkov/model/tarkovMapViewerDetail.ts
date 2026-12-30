import type { TarkovMapDetail, TarkovTaskDetail } from "@/features/guides/tarkov/api/guidesApi";
import {
  MAPS_HREF,
  TARKOV_MAINTAIN_MODE,
  tarkovMapHref,
  type TarkovMaintainMode,
} from "@/features/guides/tarkov/model/tarkovHomeNav";
import {
  buildRaidPrepOverlays,
  overlayFloorForSpan,
  type RaidPrepFloorBand,
  type RaidPrepPoint,
  type TarkovRaidPrepOverlay,
} from "@/features/guides/tarkov/model/tarkovRaidPrep";

/** 把地图详情里的标点层展开成 MapViewer / LiveMap 的 props。 */
export function tarkovMapViewerLayerProps(detail?: TarkovMapDetail | null) {
  return {
    parentSlug: detail?.parent_slug || undefined,
    extracts: detail?.extracts,
    bosses: detail?.bosses,
    spawns: detail?.spawns,
    locks: detail?.locks,
    padlocks: (
      detail as
        | (TarkovMapDetail & {
            padlocks?: Array<{ id?: string; x: number; y?: number | null; z: number }>;
          })
        | null
        | undefined
    )?.padlocks,
    hazards: detail?.hazards,
    switches: detail?.switches,
    stationaryWeapons: detail?.stationary_weapons,
    btrStops: detail?.btr_stops,
    lootContainers: detail?.loot_containers,
    lootLoose: detail?.loot_loose,
    places: detail?.places,
  };
}

export type TarkovMapTaskContext = {
  taskId: string;
  objectiveId?: string;
};

export type TarkovMapTaskObjectiveOption = {
  id: string;
  label: string;
  optional: boolean;
  count: number;
};

export type TarkovMapTaskFocusResolution = {
  overlays: TarkovRaidPrepOverlay[];
  allOverlays: TarkovRaidPrepOverlay[];
  objectives: TarkovMapTaskObjectiveOption[];
  selectedObjectiveId: string;
  matchedObjective: boolean;
  focusPoint: RaidPrepPoint | null;
  focusFloor: string;
  effectiveMapSlug: string;
  fallbackReason: "none" | "missing_objective" | "no_geometry";
};

/** 解析地图页 URL 上的任务/目标上下文（`task` + 可选 `obj`）。 */
export function parseTarkovMapTaskContext(
  search: URLSearchParams | string | null | undefined,
): TarkovMapTaskContext | null {
  if (!search) return null;
  const params =
    typeof search === "string"
      ? new URLSearchParams(search.startsWith("?") ? search.slice(1) : search)
      : search;
  const taskId = (params.get("task") || "").trim();
  if (!taskId) return null;
  const objectiveId = (params.get("obj") || "").trim();
  return objectiveId ? { taskId, objectiveId } : { taskId };
}

/** 构造带任务/目标上下文（及可选维护模式）的地图详情链接。 */
export function tarkovMapHrefWithTask(
  mapId: string,
  context?: { taskId?: string | null; objectiveId?: string | null } | null,
  opts?: { maintain?: TarkovMaintainMode | "" },
): string {
  const base = tarkovMapHref(mapId);
  if (base === MAPS_HREF) return base;
  const params = new URLSearchParams();
  if (opts?.maintain) params.set("maintain", TARKOV_MAINTAIN_MODE);
  const taskId = (context?.taskId || "").trim();
  const objectiveId = (context?.objectiveId || "").trim();
  if (taskId) {
    params.set("task", taskId);
    if (objectiveId) params.set("obj", objectiveId);
  }
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

function focusPointFromOverlay(overlay: TarkovRaidPrepOverlay | undefined): RaidPrepPoint | null {
  if (!overlay) return null;
  const pt = overlay.points[0] || overlay.outline[0];
  if (!pt) return null;
  if (typeof pt.y === "number" && Number.isFinite(pt.y)) return pt;
  if (
    overlay.height &&
    Number.isFinite(overlay.height.min) &&
    Number.isFinite(overlay.height.max)
  ) {
    return { ...pt, y: (overlay.height.min + overlay.height.max) / 2 };
  }
  return pt;
}

function collectObjectiveOptions(
  overlays: readonly TarkovRaidPrepOverlay[],
): TarkovMapTaskObjectiveOption[] {
  const byId = new Map<string, TarkovMapTaskObjectiveOption>();
  for (const row of overlays) {
    const id = (row.objectiveId || "").trim();
    if (!id) continue;
    const existing = byId.get(id);
    if (existing) {
      existing.count += 1;
      continue;
    }
    byId.set(id, {
      id,
      label: row.subtitle || id,
      optional: Boolean(row.optional),
      count: 1,
    });
  }
  return [...byId.values()];
}

/** 复用任务几何生成逻辑，解析当前地图（含父地图回退）下的目标高亮、定位点与楼层。 */
export function resolveTarkovMapTaskContext(params: {
  task?: TarkovTaskDetail | null;
  mapSlug: string;
  parentSlug?: string | null;
  objectiveId?: string | null;
  floorBands?: readonly RaidPrepFloorBand[];
}): TarkovMapTaskFocusResolution {
  const { task, mapSlug, parentSlug, objectiveId, floorBands = [] } = params;
  const cleanMap = (mapSlug || "").trim();
  const cleanParent = (parentSlug || "").trim();
  if (!task) {
    return {
      overlays: [],
      allOverlays: [],
      objectives: [],
      selectedObjectiveId: "",
      matchedObjective: false,
      focusPoint: null,
      focusFloor: "",
      effectiveMapSlug: cleanMap,
      fallbackReason: "no_geometry",
    };
  }

  let effectiveMapSlug = cleanMap;
  let allOverlays = cleanMap ? buildRaidPrepOverlays([task], cleanMap) : [];
  if (!allOverlays.length && cleanParent && cleanParent !== cleanMap) {
    const parentOverlays = buildRaidPrepOverlays([task], cleanParent);
    if (parentOverlays.length) {
      allOverlays = parentOverlays;
      effectiveMapSlug = cleanParent;
    }
  }

  const objectives = collectObjectiveOptions(allOverlays);
  if (!allOverlays.length) {
    return {
      overlays: [],
      allOverlays: [],
      objectives: [],
      selectedObjectiveId: "",
      matchedObjective: false,
      focusPoint: null,
      focusFloor: "",
      effectiveMapSlug,
      fallbackReason: "no_geometry",
    };
  }

  const requestedObj = (objectiveId || "").trim();
  let matchedObjective = false;
  let selectedObjectiveId = "";
  let overlays = allOverlays;
  let fallbackReason: TarkovMapTaskFocusResolution["fallbackReason"] = "none";

  if (requestedObj) {
    const matched = allOverlays.filter((row) => row.objectiveId === requestedObj);
    if (matched.length) {
      matchedObjective = true;
      selectedObjectiveId = requestedObj;
      overlays = matched;
    } else {
      fallbackReason = "missing_objective";
    }
  }

  const primary = overlays[0];
  const focusPoint = focusPointFromOverlay(primary);
  const focusFloor =
    primary && floorBands.length
      ? overlayFloorForSpan(primary.height, [...floorBands], focusPoint ?? undefined)
      : "";

  return {
    overlays,
    allOverlays,
    objectives,
    selectedObjectiveId,
    matchedObjective,
    focusPoint,
    focusFloor,
    effectiveMapSlug,
    fallbackReason,
  };
}
