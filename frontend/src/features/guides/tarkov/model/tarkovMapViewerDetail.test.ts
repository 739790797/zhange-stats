import { describe, expect, it } from "vitest";
import type { TarkovMapDetail, TarkovTaskDetail } from "@/features/guides/tarkov/api/guidesApi";
import type { RaidPrepFloorBand } from "@/features/guides/tarkov/model/tarkovRaidPrep";
import {
  parseTarkovMapTaskContext,
  resolveTarkovMapTaskContext,
  tarkovMapHrefWithTask,
  tarkovMapViewerLayerProps,
} from "./tarkovMapViewerDetail";

describe("tarkovMapViewerLayerProps", () => {
  it("returns empty layers when detail is missing", () => {
    expect(tarkovMapViewerLayerProps()).toEqual({
      parentSlug: undefined,
      extracts: undefined,
      bosses: undefined,
      spawns: undefined,
      locks: undefined,
      hazards: undefined,
      switches: undefined,
      stationaryWeapons: undefined,
      btrStops: undefined,
      lootContainers: undefined,
      lootLoose: undefined,
      places: undefined,
    });
  });

  it("maps parent slug and marker arrays", () => {
    const detail = {
      parent_slug: "customs",
      extracts: [{ name: "ZB-1011" }],
      places: [{ id: 1, name: "dorms" }],
    } as TarkovMapDetail;
    expect(tarkovMapViewerLayerProps(detail)).toMatchObject({
      parentSlug: "customs",
      extracts: detail.extracts,
      places: detail.places,
    });
  });
});

describe("tarkovMapHrefWithTask", () => {
  it("returns plain map href when context is absent or empty", () => {
    expect(tarkovMapHrefWithTask("customs")).toBe("/guides/tarkov/maps/customs");
    expect(tarkovMapHrefWithTask("customs", null)).toBe("/guides/tarkov/maps/customs");
    expect(tarkovMapHrefWithTask("customs", { taskId: "   " })).toBe("/guides/tarkov/maps/customs");
  });

  it("attaches task and objective query parameters and ignores orphan objectiveId", () => {
    expect(tarkovMapHrefWithTask("customs", { taskId: "t-1" })).toBe(
      "/guides/tarkov/maps/customs?task=t-1",
    );
    expect(tarkovMapHrefWithTask("customs", { taskId: " t-1 ", objectiveId: " obj-2 " })).toBe(
      "/guides/tarkov/maps/customs?task=t-1&obj=obj-2",
    );
    expect(tarkovMapHrefWithTask("customs", { objectiveId: "obj-2" })).toBe(
      "/guides/tarkov/maps/customs",
    );
  });

  it("preserves maintain flag and leaves hub-only map links untouched", () => {
    expect(
      tarkovMapHrefWithTask("customs", { taskId: "t-1", objectiveId: "o-1" }, { maintain: "info" }),
    ).toBe("/guides/tarkov/maps/customs?maintain=info&task=t-1&obj=o-1");
    expect(tarkovMapHrefWithTask("openworld", { taskId: "t-1", objectiveId: "o-1" })).toBe(
      "/guides/tarkov/maps",
    );
    expect(tarkovMapHrefWithTask("transits", { taskId: "t-1" })).toBe("/guides/tarkov/maps");
  });
});

describe("parseTarkovMapTaskContext", () => {
  it("returns null for empty, normal, or objective-only queries", () => {
    expect(parseTarkovMapTaskContext(null)).toBeNull();
    expect(parseTarkovMapTaskContext("")).toBeNull();
    expect(parseTarkovMapTaskContext("?maintain=info")).toBeNull();
    expect(parseTarkovMapTaskContext("?obj=obj-1")).toBeNull();
    expect(parseTarkovMapTaskContext(new URLSearchParams("task=  "))).toBeNull();
  });

  it("parses task and optional objective from string or URLSearchParams", () => {
    expect(parseTarkovMapTaskContext("?task=t-1")).toEqual({ taskId: "t-1" });
    expect(parseTarkovMapTaskContext("task=t-1&obj=o-2")).toEqual({
      taskId: "t-1",
      objectiveId: "o-2",
    });
    expect(parseTarkovMapTaskContext(new URLSearchParams({ task: " t-9 ", obj: " o-3 " }))).toEqual(
      { taskId: "t-9", objectiveId: "o-3" },
    );
  });
});

function makeTaskFixture(): TarkovTaskDetail {
  return {
    id: "task-multi",
    name: "多目标测试任务",
    experience: 1000,
    faction_name: "Any",
    kappa_required: false,
    lightkeeper_required: false,
    line_hint: "",
    map_id: "customs",
    map_name: "海关",
    map_slug: "customs",
    min_player_level: 1,
    min_trader_level: 1,
    normalized_name: "multi-obj-task",
    prestige_cycle: 0,
    restartable: false,
    objectives: [
      {
        id: "obj-1",
        type: "visit",
        description: "前往宿舍一楼",
        optional: false,
        zones: [
          {
            id: "zone-1",
            map_slug: "customs",
            x: 10,
            y: 1,
            z: 20,
            outline: [
              { x: 9, y: 1, z: 19 },
              { x: 11, y: 1, z: 19 },
              { x: 11, y: 1, z: 21 },
            ],
          },
        ],
      },
      {
        id: "obj-2",
        type: "mark",
        description: "标记宿舍二楼",
        optional: true,
        zones: [
          {
            id: "zone-2",
            map_slug: "customs",
            x: 30,
            z: 40,
            top: 8,
            bottom: 4,
            outline: [
              { x: 29, z: 39 },
              { x: 31, z: 39 },
              { x: 31, z: 41 },
            ],
          },
        ],
      },
    ],
  } as TarkovTaskDetail;
}

const FLOOR_BANDS: RaidPrepFloorBand[] = [
  { name: "1st Floor", min: -2, max: 3.5 },
  { name: "2nd Floor", min: 3.5, max: 10 },
];

describe("resolveTarkovMapTaskContext", () => {
  it("returns safe empty result when task is missing", () => {
    expect(resolveTarkovMapTaskContext({ task: null, mapSlug: "customs" })).toEqual({
      overlays: [],
      allOverlays: [],
      objectives: [],
      selectedObjectiveId: "",
      matchedObjective: false,
      focusPoint: null,
      focusFloor: "",
      effectiveMapSlug: "customs",
      fallbackReason: "no_geometry",
    });
  });

  it("selects matching objective on multi-objective map and computes floor from height span", () => {
    const resolved = resolveTarkovMapTaskContext({
      task: makeTaskFixture(),
      mapSlug: "customs",
      objectiveId: "obj-2",
      floorBands: FLOOR_BANDS,
    });
    expect(resolved.matchedObjective).toBe(true);
    expect(resolved.selectedObjectiveId).toBe("obj-2");
    expect(resolved.fallbackReason).toBe("none");
    expect(resolved.allOverlays).toHaveLength(2);
    expect(resolved.overlays).toHaveLength(1);
    expect(resolved.overlays[0].objectiveId).toBe("obj-2");
    expect(resolved.objectives).toHaveLength(2);
    expect(resolved.focusPoint).toEqual({ x: 30, z: 40, y: 6 });
    expect(resolved.focusFloor).toBe("2nd Floor");
  });

  it("returns all task overlays when no objectiveId is requested", () => {
    const resolved = resolveTarkovMapTaskContext({
      task: makeTaskFixture(),
      mapSlug: "customs",
      floorBands: FLOOR_BANDS,
    });
    expect(resolved.matchedObjective).toBe(false);
    expect(resolved.selectedObjectiveId).toBe("");
    expect(resolved.fallbackReason).toBe("none");
    expect(resolved.overlays).toHaveLength(2);
    expect(resolved.focusFloor).toBe("1st Floor");
  });

  it("falls back gracefully to all overlays when requested objective is missing or removed", () => {
    const resolved = resolveTarkovMapTaskContext({
      task: makeTaskFixture(),
      mapSlug: "customs",
      objectiveId: "removed-obj",
      floorBands: FLOOR_BANDS,
    });
    expect(resolved.matchedObjective).toBe(false);
    expect(resolved.selectedObjectiveId).toBe("");
    expect(resolved.fallbackReason).toBe("missing_objective");
    expect(resolved.overlays).toHaveLength(2);
    expect(resolved.focusPoint).toEqual({ x: 10, y: 1, z: 20 });
  });

  it("falls back to parentSlug geometry for variant maps", () => {
    const task = {
      ...makeTaskFixture(),
      objectives: [
        {
          id: "factory-obj",
          type: "visit",
          description: "前往工厂办公区",
          zones: [{ id: "z-fac", map_slug: "factory", x: 5, y: 0, z: 6 }],
        },
      ],
    } as TarkovTaskDetail;
    const resolved = resolveTarkovMapTaskContext({
      task,
      mapSlug: "night-factory",
      parentSlug: "factory",
      objectiveId: "factory-obj",
    });
    expect(resolved.effectiveMapSlug).toBe("factory");
    expect(resolved.matchedObjective).toBe(true);
    expect(resolved.overlays).toHaveLength(1);
    expect(resolved.focusPoint).toEqual({ x: 5, y: 0, z: 6 });
  });

  it("reports no_geometry when task has no pins on current or parent map", () => {
    const resolved = resolveTarkovMapTaskContext({
      task: makeTaskFixture(),
      mapSlug: "woods",
      objectiveId: "obj-1",
    });
    expect(resolved.overlays).toEqual([]);
    expect(resolved.focusPoint).toBeNull();
    expect(resolved.fallbackReason).toBe("no_geometry");
  });
});
