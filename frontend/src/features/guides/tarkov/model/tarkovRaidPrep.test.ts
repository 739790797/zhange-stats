import { describe, expect, it } from "vitest";
import { findInteractiveMap } from "@/features/guides/tarkov/model/tarkovMapImages";
import {
  hydrateRaidPrepCatalogRows,
  mergeRaidPrepGeometryItems,
  missingRaidPrepGeometryIds,
  raidPrepVirtualWindow,
  colorForTaskIndex,
  filterRaidPrepRows,
  mapLayerFloorBands,
  mapSlugKeys,
  locationHitsMap,
  normalizeRaidPrepMapId,
  raidPrepAutoSwitchMapId,
  raidPrepMapsEquivalent,
  tarkovMapPageFollowHref,
  overlayFloorForSpan,
  overlayFloorForPoint,
  overlayVisibleOnFloor,
  parseCsvParam,
  planRaidPrepTaskProgressSync,
  raidPrepIdsFromTaskProgress,
  describeRaidPrepTaskProgressSync,
  raidPrepTaskProgressStatus,
  raidPrepObjectiveCheckedForViewer,
  groupRaidPrepRowsByProgress,
  splitRaidPrepRowsByCurrentMap,
  raidPrepOnMapTaskIds,
  mergeRaidPrepNeededItems,
  raidPrepKeyIsMissing,
  raidPrepTaskKeysUnavailable,
  RAID_PREP_UNAVAILABLE_KEY_HINT,
  settleRaidPrepSelection,
  formatRaidPrepOverlayKeyLabel,
  pinSelectedRaidPrepRows,
  raidPrepMapOptions,
  collectRaidPrepQuestFilterPeople,
  collectRaidPrepQuestFilterPeopleOrSelf,
  defaultQuestPersonOffKeys,
  nextQuestPeopleParentSelection,
  nextQuestPersonSelection,
  raidPrepParticipants,
  raidPrepPersonKey,
  raidPrepQuestOverlayVisible,
  resolveRaidPrepLocatePoints,
  resolveRaidPrepLocateTargets,
  selectedTasksFromCatalog,
  serializeSelectedIds,
  type RaidPrepNeededItem,
  type RaidPrepTaskLike,
  RAID_PREP_MAX_SELECTED,
  RAID_PREP_QUEST_HELP_COLOR,
  RAID_PREP_TASK_COLORS,
  raidPrepQuestPaintColor,
  buildRaidPrepOverlays,
} from "./tarkovRaidPrep";

describe("raid prep map keys", () => {
  it("treats streets aliases as the same map", () => {
    expect([...mapSlugKeys("streets")].sort()).toEqual(["streets", "streets-of-tarkov"].sort());
    expect(normalizeRaidPrepMapId("streets-of-tarkov")).toBe("streets");
    expect(normalizeRaidPrepMapId("lab")).toBe("lab");
    expect(normalizeRaidPrepMapId("the-lab")).toBe("lab");
    expect(normalizeRaidPrepMapId("factory-night")).toBe("night-factory");
    expect(normalizeRaidPrepMapId("bigmap")).toBe("customs");
    expect([...mapSlugKeys("customs")].sort()).toEqual(["bigmap", "customs"]);
    expect(normalizeRaidPrepMapId("nope")).toBe("");
  });

  it("auto-switches only on live raid phases or empty current map", () => {
    expect(raidPrepMapsEquivalent("streets-of-tarkov", "streets")).toBe(true);
    expect(raidPrepMapsEquivalent("factory", "night-factory")).toBe(false);
    expect(
      raidPrepAutoSwitchMapId({
        currentMapId: "woods",
        logMapId: "customs",
        phaseKind: "raid_started",
      }),
    ).toBe("customs");
    expect(
      raidPrepAutoSwitchMapId({
        currentMapId: "customs",
        logMapId: "bigmap",
        phaseKind: "raid_started",
      }),
    ).toBe("");
    expect(
      raidPrepAutoSwitchMapId({
        currentMapId: "woods",
        logMapId: "customs",
        phaseKind: "raid_exited",
        fillEmpty: true,
      }),
    ).toBe("");
    expect(
      raidPrepAutoSwitchMapId({
        currentMapId: "",
        logMapId: "night-factory",
        phaseKind: "raid_exited",
        fillEmpty: true,
      }),
    ).toBe("night-factory");
    expect(
      raidPrepAutoSwitchMapId({
        currentMapId: "",
        logMapId: "customs",
        phaseKind: "raid_exited",
        fillEmpty: false,
      }),
    ).toBe("");
    expect(
      raidPrepAutoSwitchMapId({
        currentMapId: "woods",
        logMapId: "customs",
        phaseKind: "map_loading",
      }),
    ).toBe("customs");
    expect(
      raidPrepAutoSwitchMapId({
        currentMapId: "woods",
        logMapId: "customs",
        phaseKind: "matching",
      }),
    ).toBe("customs");
    expect(
      tarkovMapPageFollowHref({
        currentSlug: "woods",
        logMapId: "customs",
        phaseKind: "map_loading",
      }),
    ).toBe("/guides/tarkov/maps/customs");
    expect(
      tarkovMapPageFollowHref({
        currentSlug: "customs",
        logMapId: "bigmap",
        phaseKind: "raid_started",
      }),
    ).toBe("");
    expect(
      tarkovMapPageFollowHref({
        currentSlug: "woods",
        logMapId: "customs",
        phaseKind: "raid_exited",
      }),
    ).toBe("");
  });

  it("inserts night factory after factory", () => {
    const ids = raidPrepMapOptions().map((item) => item.id);
    expect(ids).toContain("customs");
    expect(ids.indexOf("night-factory")).toBe(ids.indexOf("factory") + 1);
  });

  it("treats customs aliases and 海关 names as the same map", () => {
    expect(locationHitsMap({ map_slug: "bigmap" }, "customs")).toBe(true);
    expect(locationHitsMap({ map_name: "海关" }, "customs")).toBe(true);
    expect(locationHitsMap({ map_slug: "woods" }, "customs")).toBe(false);
  });
});

describe("raid prep participant line", () => {
  it("keeps userId for map chips and dedupes by person", () => {
    expect(
      raidPrepParticipants([
        { name: "Ra1nY", userId: 7 },
        { name: "Ra1nY", userId: 7 },
        { name: "乙", userId: 8 },
        { name: "" },
      ]),
    ).toEqual([
      { name: "Ra1nY", userId: 7 },
      { name: "乙", userId: 8 },
    ]);
  });

  it("filters quest overlays by selected people", () => {
    const byTask = new Map([
      [
        "t1",
        [
          { name: "甲", userId: 1 },
          { name: "乙", userId: 2 },
        ],
      ],
      ["t2", [{ name: "乙", userId: 2 }]],
    ]);
    const people = collectRaidPrepQuestFilterPeople(byTask);
    expect(people.map((row) => raidPrepPersonKey(row))).toEqual(["id:1", "id:2"]);
    const onlyJia = new Set(["id:1"]);
    expect(raidPrepQuestOverlayVisible(raidPrepParticipants(byTask.get("t1")), onlyJia)).toBe(true);
    expect(raidPrepQuestOverlayVisible(raidPrepParticipants(byTask.get("t2")), onlyJia)).toBe(
      false,
    );
    expect(raidPrepQuestOverlayVisible([], onlyJia)).toBe(true);
    expect(raidPrepQuestOverlayVisible(people, new Set())).toBe(false);
    expect(raidPrepQuestOverlayVisible(people, null)).toBe(true);
  });

  it("falls back to the current user for the solo quest filter tree", () => {
    const byTask = new Map([["t1", [{ name: "甲", userId: 1 }]]]);
    expect(
      collectRaidPrepQuestFilterPeopleOrSelf(byTask, {
        name: "乙",
        userId: 2,
      }),
    ).toEqual([{ name: "甲", userId: 1 }]);
    expect(
      collectRaidPrepQuestFilterPeopleOrSelf(undefined, {
        name: "乙",
        userId: 2,
      }),
    ).toEqual([{ name: "乙", userId: 2 }]);
    expect(collectRaidPrepQuestFilterPeopleOrSelf(new Map(), {})).toEqual([{ name: "我" }]);
  });

  it("selects only the clicked person after the parent was turned off", () => {
    const keys = ["id:1", "id:2", "id:3"];
    expect(nextQuestPeopleParentSelection(keys, true)).toEqual({
      showQuests: false,
      offKeys: keys,
    });
    expect(nextQuestPeopleParentSelection(keys, false)).toEqual({
      showQuests: true,
      offKeys: [],
    });
    expect(nextQuestPersonSelection(keys, new Set(), false, "id:2")).toEqual({
      showQuests: true,
      offKeys: ["id:1", "id:3"],
    });
    expect(nextQuestPersonSelection(keys, new Set(keys), true, "id:2")).toEqual({
      showQuests: true,
      offKeys: ["id:1", "id:3"],
    });
    expect(nextQuestPersonSelection(keys, new Set(["id:2"]), true, "id:2")).toEqual({
      showQuests: true,
      offKeys: [],
    });
  });

  it("defaults the quest filter to only the current user", () => {
    const people = [
      { name: "甲", userId: 1 },
      { name: "乙", userId: 2 },
      { name: "丙", userId: 3 },
    ];
    expect(defaultQuestPersonOffKeys(people, 2)).toEqual(["id:1", "id:3"]);
    expect(defaultQuestPersonOffKeys(people, 0)).toBeNull();
    expect(defaultQuestPersonOffKeys(people.slice(0, 1), 1)).toBeNull();
    expect(defaultQuestPersonOffKeys(people, 9)).toBeNull();
  });
});

describe("selected ids", () => {
  it("parses and caps selected task ids", () => {
    expect(parseCsvParam("a, b,,a")).toEqual(["a", "b"]);
    expect(serializeSelectedIds(["x", "x", "y"])).toBe("x,y");
  });

  it("pins checked tasks to the top without shuffling groups", () => {
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    expect(pinSelectedRaidPrepRows(rows, new Set()).map((row) => row.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(pinSelectedRaidPrepRows(rows, new Set(["c", "b"])).map((row) => row.id)).toEqual([
      "b",
      "c",
      "a",
      "d",
    ]);
    expect(pinSelectedRaidPrepRows(rows, new Set(["missing"])).map((row) => row.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  it("keeps selected tasks outside the current filter", () => {
    const picked = selectedTasksFromCatalog(
      [{ id: "a" }, { id: "b" }, { id: "c" }],
      ["c", "a", "missing"],
    );
    expect(picked.map((row) => row.id)).toEqual(["c", "a"]);
  });
});

describe("raidPrepVirtualWindow", () => {
  it("returns empty for zero rows", () => {
    expect(
      raidPrepVirtualWindow({
        scrollTop: 0,
        viewportHeight: 400,
        count: 0,
        rowHeight: 56,
      }),
    ).toEqual({ start: 0, end: 0, padTop: 0, padBottom: 0 });
  });

  it("windows a long list with overscan", () => {
    const win = raidPrepVirtualWindow({
      scrollTop: 560,
      viewportHeight: 280,
      count: 80,
      rowHeight: 56,
      overscan: 2,
    });
    expect(win.start).toBe(8);
    expect(win.end).toBe(17);
    expect(win.padTop).toBe(448);
    expect(win.padBottom).toBe((80 - 17) * 56);
  });
});

describe("raid prep geometry cache", () => {
  it("lists missing ids and merges fetched items", () => {
    const cached = { a: { id: "a", name: "A" } };
    expect(missingRaidPrepGeometryIds(cached, ["a", "b", "b", ""])).toEqual(["b"]);
    expect(mergeRaidPrepGeometryItems(cached, [{ id: "b", name: "B" }])).toEqual({
      a: { id: "a", name: "A" },
      b: { id: "b", name: "B" },
    });
    expect(
      hydrateRaidPrepCatalogRows(
        [
          { id: "a", name: "lean" },
          { id: "b", name: "lean-b" },
        ],
        { a: { id: "a", name: "rich" } },
      ),
    ).toEqual([
      { id: "a", name: "rich" },
      { id: "b", name: "lean-b" },
    ]);
  });
});

describe("filterRaidPrepRows", () => {
  it("filters by trader and query", () => {
    const rows = [
      {
        id: "a",
        name: "Alpha",
        trader_slug: "prapor",
        trader_name: "Prapor",
      },
      {
        id: "b",
        name: "Beta",
        trader_slug: "therapist",
        trader_name: "Therapist",
      },
    ];
    expect(filterRaidPrepRows(rows, { trader: "prapor" }).map((r) => r.id)).toEqual(["a"]);
    expect(filterRaidPrepRows(rows, { q: "beta" }).map((r) => r.id)).toEqual(["b"]);
  });

  it("hides the other PMC faction and keeps Any", () => {
    const rows = [
      { id: "a", name: "Shared", faction_name: "Any" },
      { id: "u", name: "Wet USEC", faction_name: "USEC" },
      { id: "b", name: "Wet BEAR", faction_name: "BEAR" },
    ];
    expect(filterRaidPrepRows(rows, { faction: "usec" }).map((r) => r.id)).toEqual(["a", "u"]);
    expect(filterRaidPrepRows(rows, { faction: "BEAR" }).map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("filters prestige-cycled tasks by current prestige unless showAllPrestige or keepIds", () => {
    const rows = [
      { id: "n", name: "Normal", prestige_cycle: 0 },
      { id: "p1", name: "NB1", prestige_cycle: 1 },
      { id: "p2", name: "NB2", prestige_cycle: 2 },
    ];
    expect(filterRaidPrepRows(rows, { prestigeLevel: 0 }).map((r) => r.id)).toEqual(["n", "p1"]);
    expect(
      filterRaidPrepRows(rows, { prestigeLevel: 0, keepIds: new Set(["p2"]) }).map((r) => r.id),
    ).toEqual(["n", "p1", "p2"]);
    expect(
      filterRaidPrepRows(rows, { prestigeLevel: 0, showAllPrestige: true }).map((r) => r.id),
    ).toEqual(["n", "p1", "p2"]);
    expect(filterRaidPrepRows(rows, { prestigeLevel: 6 }).map((r) => r.id)).toEqual(["n"]);
  });
});

describe("overlay floors", () => {
  it("shows ground-only overlays on the unnamed band", () => {
    const bands = mapLayerFloorBands({
      heightRange: [-6, 10],
      layers: [{ name: "2nd", extents: [{ height: [12, 20] }] }],
    });
    expect(overlayVisibleOnFloor(null, "", bands)).toBe(true);
    expect(overlayVisibleOnFloor({ min: 14, max: 16 }, "", bands)).toBe(false);
    expect(overlayVisibleOnFloor({ min: 14, max: 16 }, "2nd", bands)).toBe(true);
    expect(overlayFloorForSpan({ min: 14, max: 16 }, bands)).toBe("2nd");
    expect(overlayFloorForSpan(null, bands)).toBe("");
    expect(overlayFloorForPoint(15, bands)).toBe("2nd");
    expect(overlayFloorForPoint(0, bands)).toBe("");
  });

  it("keeps the default icebreaker deck visible on the unnamed band", () => {
    const bands = mapLayerFloorBands({
      heightRange: [18.92, 19.56],
      layers: [
        { name: "Infirmary", extents: [{ height: [18.92, 19.56] }] },
        { name: "Helipad", extents: [{ height: [19.57, 22.1] }] },
      ],
    });
    expect(overlayVisibleOnFloor({ min: 19.2, max: 19.2 }, "", bands)).toBe(true);
    expect(overlayVisibleOnFloor({ min: 20, max: 20 }, "", bands)).toBe(false);
    expect(overlayVisibleOnFloor({ min: 19.2, max: 19.2 }, "Infirmary", bands)).toBe(true);
  });

  it("does not treat shoreline outdoor lows as underground", () => {
    const bands = mapLayerFloorBands({
      heightRange: [-1000, -1],
      layers: [
        { name: "2nd Floor", extents: [{ height: [-1, 2] }] },
        { name: "3rd Floor", extents: [{ height: [2, 1000] }] },
        {
          name: "Underground",
          extents: [
            {
              height: [-1000, -5],
              bounds: [
                [[-137, -68], [-237, -104], "west wing"],
                [[-234, -134], [-268, -163], "admin"],
              ],
            },
          ],
        },
      ],
    });
    const road = { x: -355, z: 188 };
    const westWing = { x: -180, z: -80 };
    expect(overlayFloorForPoint(-6, bands, road)).toBe("");
    expect(overlayFloorForPoint(-6, bands)).toBe("");
    expect(overlayFloorForPoint(-6, bands, westWing)).toBe("Underground");
    expect(overlayVisibleOnFloor({ min: -6, max: -6 }, "", bands, road)).toBe(true);
    expect(overlayVisibleOnFloor({ min: -6, max: -6 }, "Underground", bands, road)).toBe(false);
    expect(overlayVisibleOnFloor({ min: -6, max: -6 }, "", bands, westWing)).toBe(false);
    expect(overlayVisibleOnFloor({ min: -6, max: -6 }, "Underground", bands, westWing)).toBe(true);
  });

  it("matches a later bounded extent, not only the first", () => {
    const bands = mapLayerFloorBands({
      heightRange: [-1000, 2],
      layers: [
        {
          name: "2nd Floor",
          extents: [
            {
              height: [2.7, 6.5],
              bounds: [[[10, 10], [20, 20], "dorms"]],
            },
            {
              height: [14, 15],
              bounds: [[[400, -40], [450, -90], "sniper"]],
            },
          ],
        },
      ],
    });
    expect(overlayFloorForPoint(14.5, bands, { x: 420, z: -60 })).toBe("2nd Floor");
    expect(overlayFloorForPoint(4, bands, { x: 420, z: -60 })).toBe("");
    expect(overlayFloorForPoint(4, bands, { x: 15, z: 15 })).toBe("2nd Floor");
    expect(
      overlayVisibleOnFloor({ min: 14.5, max: 14.5 }, "2nd Floor", bands, { x: 15, z: 15 }),
    ).toBe(false);
  });

  it("keeps shoreline maps.json outdoor points on ground", () => {
    const layer = findInteractiveMap("shoreline");
    const bands = mapLayerFloorBands(layer);
    const underground = bands.find((band) => band.name === "Underground");
    expect(underground?.extents?.some((extent) => extent.bounds?.length)).toBe(true);
    expect(overlayFloorForPoint(-6, bands, { x: -355, z: 188 })).toBe("");
    expect(overlayFloorForPoint(-6, bands, { x: -180, z: -80 })).toBe("Underground");
  });

  it("keeps a tall streets courtyard playground on ground", () => {
    const layer = findInteractiveMap("streets-of-tarkov");
    const bands = mapLayerFloorBands(layer);
    const playground = { min: 2.28, max: 11.58 };
    const at = { x: 215.64, z: 360.7 };
    expect(overlayFloorForSpan(playground, bands, at)).toBe("");
    expect(overlayFloorForPoint(8.23, bands, at)).toBe("");
    expect(overlayVisibleOnFloor(playground, "", bands, at)).toBe(true);
    expect(overlayVisibleOnFloor(playground, "2nd Floor", bands, at)).toBe(true);
  });

  it("does not promote a ground zone just because the trigger box clips 2nd", () => {
    const bands = mapLayerFloorBands({
      heightRange: [-6, 10],
      layers: [{ name: "2nd Floor", extents: [{ height: [10, 15] }] }],
    });
    const span = { min: 2, max: 11.5 };
    expect(overlayFloorForSpan(span, bands)).toBe("");
    expect(overlayVisibleOnFloor(span, "", bands)).toBe(true);
    expect(overlayVisibleOnFloor(span, "2nd Floor", bands)).toBe(true);
    expect(overlayFloorForSpan({ min: 11, max: 14 }, bands)).toBe("2nd Floor");
    expect(overlayVisibleOnFloor({ min: 11, max: 14 }, "", bands)).toBe(false);
  });
});

describe("colorForTaskIndex", () => {
  it("cycles the palette by selection order", () => {
    expect(colorForTaskIndex(0)).toBe(RAID_PREP_TASK_COLORS[0]);
    expect(colorForTaskIndex(RAID_PREP_TASK_COLORS.length)).toBe(RAID_PREP_TASK_COLORS[0]);
  });
});

describe("raidPrepQuestPaintColor", () => {
  it("uses the shared gray for help overlays", () => {
    expect(raidPrepQuestPaintColor("#e8c36a", true)).toBe(RAID_PREP_QUEST_HELP_COLOR);
    expect(raidPrepQuestPaintColor("#e8c36a", false)).toBe("#e8c36a");
  });
});

describe("resolveRaidPrepLocatePoints", () => {
  it("lists required points before optional ones", () => {
    const task: RaidPrepTaskLike = {
      id: "t-locate",
      objectives: [
        {
          id: "o-opt",
          optional: true,
          zones: [{ id: "z-opt", map_slug: "customs", x: 1, z: 1 }],
        },
        {
          id: "o-main",
          possible_locations: [{ map_slug: "customs", positions: [{ x: 9, z: 8 }] }],
        },
      ],
    };
    expect(resolveRaidPrepLocatePoints(task, "customs")).toEqual([
      { x: 9, z: 8 },
      { x: 1, z: 1 },
    ]);
    expect(resolveRaidPrepLocateTargets(task, "customs")).toEqual([
      { x: 9, z: 8, objectiveId: "o-main" },
      { x: 1, z: 1, objectiveId: "o-opt" },
    ]);
  });

  it("keeps zone height on locate points", () => {
    const task: RaidPrepTaskLike = {
      id: "t-floor",
      objectives: [
        {
          zones: [{ map_slug: "customs", x: 4, z: 5, top: 14, bottom: 16 }],
        },
      ],
    };
    expect(resolveRaidPrepLocatePoints(task, "customs")).toEqual([{ x: 4, z: 5, y: 15 }]);
  });

  it("does not cycle the same truck twice when zone copies repeat", () => {
    const task: RaidPrepTaskLike = {
      id: "t-truck",
      objectives: [
        {
          id: "o-mark",
          zones: [
            { id: "z1", map_slug: "customs", x: 3, z: 4 },
            { id: "z1", map_slug: "customs", x: 3, z: 4 },
          ],
        },
        {
          id: "o-visit",
          optional: true,
          zones: [{ id: "z1", map_slug: "customs", x: 3, z: 4 }],
        },
      ],
    };
    expect(resolveRaidPrepLocatePoints(task, "customs")).toEqual([{ x: 3, z: 4 }]);
  });
});

describe("raidPrepIdsFromTaskProgress", () => {
  it("keeps catalog order and drops done or unknown ids", () => {
    expect(
      raidPrepIdsFromTaskProgress(
        ["woods-a", "woods-b", "woods-c"],
        ["woods-c", "other", "woods-a", "woods-b"],
        ["woods-b"],
      ),
    ).toEqual(["woods-a", "woods-c"]);
  });

  it("ignores blanks and repeats", () => {
    expect(raidPrepIdsFromTaskProgress([" a ", "a", "b"], ["a", " a ", "", "b"], [" b "])).toEqual([
      "a",
    ]);
  });
});

describe("planRaidPrepTaskProgressSync", () => {
  it("merges in-progress map tasks onto the current selection", () => {
    const plan = planRaidPrepTaskProgressSync({
      catalogIds: ["a", "b", "c"],
      selectedIds: ["c"],
      startedIds: ["a", "x"],
      doneIds: ["b"],
    });
    expect(plan.matchedIds).toEqual(["a"]);
    expect(plan.addedIds).toEqual(["a"]);
    expect(plan.nextIds).toEqual(["c", "a"]);
    expect(plan.hint).toBe("已勾选 1 个进行中任务");
  });

  it("does not uncheck existing picks when nothing new matches", () => {
    const plan = planRaidPrepTaskProgressSync({
      catalogIds: ["a", "b"],
      selectedIds: ["a"],
      startedIds: ["a"],
    });
    expect(plan.addedIds).toEqual([]);
    expect(plan.nextIds).toEqual(["a"]);
    expect(plan.hint).toBe("进行中的本图任务已全部勾选");
  });

  it("caps new unique tasks against occupied room ids", () => {
    const occupied = Array.from({ length: RAID_PREP_MAX_SELECTED }, (_, i) => `r${i}`);
    const plan = planRaidPrepTaskProgressSync({
      catalogIds: ["new", occupied[0]!],
      selectedIds: [],
      startedIds: ["new", occupied[0]!],
      occupiedIds: occupied,
    });
    expect(plan.addedIds).toEqual([occupied[0]]);
    expect(plan.nextIds).toEqual([occupied[0]]);
    expect(plan.hint).toBe(`已勾选 1 个进行中任务（已达 ${RAID_PREP_MAX_SELECTED} 个上限）`);
  });

  it("explains an empty personal-center started list", () => {
    expect(
      describeRaidPrepTaskProgressSync({
        startedCount: 0,
        matchedCount: 0,
        addedCount: 0,
      }),
    ).toBe("个人中心没有进行中的任务");
    expect(
      describeRaidPrepTaskProgressSync({
        startedCount: 2,
        matchedCount: 0,
        addedCount: 0,
      }),
    ).toBe("没有进行中且属于本图的任务");
  });
});

describe("raid prep packing and settle", () => {
  it("reads task progress status and groups rows", () => {
    expect(raidPrepTaskProgressStatus("a", ["a"], ["a"])).toBe("done");
    expect(raidPrepTaskProgressStatus("b", ["a"], ["b"])).toBe("active");
    expect(raidPrepTaskProgressStatus("c", ["a"], ["b"])).toBe("todo");
    expect(raidPrepTaskProgressStatus("b", new Set(["a"]), new Set(["b"]))).toBe("active");
    expect(raidPrepObjectiveCheckedForViewer("s1", new Set(), true)).toBe(true);
    expect(raidPrepObjectiveCheckedForViewer("s1", new Set(["s1"]), false)).toBe(true);
    expect(raidPrepObjectiveCheckedForViewer("s1", new Set(), false)).toBe(false);
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(groupRaidPrepRowsByProgress(rows, ["a"], ["b"])).toEqual({
      active: [{ id: "b" }],
      todo: [{ id: "c" }],
      done: [{ id: "a" }],
    });
    // Set 原样收（逐行判状态不再每行复制一份集合）
    expect(groupRaidPrepRowsByProgress(rows, new Set(["a"]), new Set(["b"]))).toEqual({
      active: [{ id: "b" }],
      todo: [{ id: "c" }],
      done: [{ id: "a" }],
    });
  });

  it("keeps off-map tasks out of automatic room claims", () => {
    const rows = [
      { id: "on", on_this_map: true },
      { id: "off", on_this_map: false },
      { id: "also" },
      { id: " on ", on_this_map: true },
    ];
    expect(raidPrepOnMapTaskIds(rows)).toEqual(["on", "also"]);
    const plan = planRaidPrepTaskProgressSync({
      catalogIds: raidPrepOnMapTaskIds(rows),
      selectedIds: [],
      startedIds: ["on", "off", "also"],
    });
    expect(plan.addedIds).toEqual(["on", "also"]);
    expect(plan.matchedIds).not.toContain("off");
  });

  it("splits in-progress rows into current-map and other-map", () => {
    expect(
      splitRaidPrepRowsByCurrentMap([
        { id: "on", on_this_map: true },
        { id: "off", on_this_map: false },
        { id: "also-on" },
      ]),
    ).toEqual({
      onMap: [{ id: "on", on_this_map: true }, { id: "also-on" }],
      offMap: [{ id: "off", on_this_map: false }],
    });
    expect(splitRaidPrepRowsByCurrentMap([])).toEqual({ onMap: [], offMap: [] });
  });

  it("merges the same needed item across tasks", () => {
    const merged = mergeRaidPrepNeededItems([
      {
        id: "bolt",
        name: "螺栓",
        icon_link: "",
        types: [],
        count: 3,
        found_in_raid: false,
        optional: false,
        kind: "item",
        role: "find",
        objectiveType: "findItem",
      },
      {
        id: "bolt",
        name: "螺栓",
        icon_link: "",
        types: [],
        count: 2,
        found_in_raid: false,
        optional: false,
        kind: "item",
        role: "find",
        objectiveType: "findItem",
      },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.count).toBe(5);
  });

  it("treats a key as missing only when nobody owns or brings it", () => {
    expect(raidPrepKeyIsMissing(["甲"], [])).toBe(false);
    expect(raidPrepKeyIsMissing([], ["乙"])).toBe(false);
    expect(raidPrepKeyIsMissing([], [])).toBe(true);
  });

  it("blocks a task only when every required key is missing", () => {
    const key = (id: string, optional = false): RaidPrepNeededItem => ({
      id,
      name: id,
      icon_link: "",
      types: [],
      count: 1,
      found_in_raid: false,
      optional,
      kind: "key",
      role: "钥匙",
      objectiveType: "key",
    });
    expect(raidPrepTaskKeysUnavailable([], new Set())).toBe(false);
    expect(raidPrepTaskKeysUnavailable([key("k1", true)], new Set())).toBe(false);
    expect(raidPrepTaskKeysUnavailable([key("k1"), key("k2", true)], new Set())).toBe(true);
    expect(raidPrepTaskKeysUnavailable([key("k1"), key("k2")], new Set(["k2"]))).toBe(false);
    expect(raidPrepTaskKeysUnavailable([key("k1")], new Set(["k1"]))).toBe(false);
    expect(RAID_PREP_UNAVAILABLE_KEY_HINT).not.toMatch(/隐藏|做不了/);
    expect(
      raidPrepTaskKeysUnavailable([{ ...key("any"), anyOf: [key("a"), key("b")] }], new Set(["b"])),
    ).toBe(false);
  });

  it("drops completed tasks after a successful raid", () => {
    expect(
      settleRaidPrepSelection({
        selectedIds: ["a", "b", "c"],
        completedIds: ["b"],
      }),
    ).toEqual({ nextIds: ["a", "c"], removedIds: ["b"] });
    expect(
      settleRaidPrepSelection({
        selectedIds: ["a", "b"],
        completedIds: ["b"],
        aborted: true,
      }).nextIds,
    ).toEqual(["a", "b"]);
  });

  it("shows overlay key names on the map label", () => {
    expect(formatRaidPrepOverlayKeyLabel(["宿舍 114", "Dorm 105"])).toBe("宿舍 114、Dorm 105");
    expect(formatRaidPrepOverlayKeyLabel([], true)).toBe("不需要钥匙");
  });

  it("rf070: keeps distinct outlines, height bands, and y=0 vs null when building overlays", () => {
    const square = [
      { x: 0, y: 1, z: 0 },
      { x: 4, y: 1, z: 0 },
      { x: 4, y: 1, z: 4 },
      { x: 0, y: 1, z: 4 },
    ];
    const squareRotRev = [square[2]!, square[1]!, square[0]!, square[3]!];
    const diamond = [
      { x: 2, y: 1, z: -1 },
      { x: 5, y: 1, z: 2 },
      { x: 2, y: 1, z: 5 },
      { x: -1, y: 1, z: 2 },
    ];
    const task: RaidPrepTaskLike = {
      id: "t1",
      name: "Test",
      objectives: [
        {
          id: "o1",
          description: "Visit",
          zones: [
            { id: "z1", map_slug: "factory", outline: square, bottom: 0, top: 3 },
            { id: "z1", map_slug: "factory", outline: squareRotRev, bottom: 0, top: 3 },
            { id: "z2", map_slug: "factory", outline: diamond, bottom: 0, top: 3 },
            { id: "z3", map_slug: "factory", outline: square, bottom: 4, top: 7 },
            { id: "z4", map_slug: "factory", x: 10.1, y: 0, z: 20 },
            { id: "z5", map_slug: "factory", x: 10.2, y: 0, z: 20 },
            { id: "z6", map_slug: "factory", x: 10.1, y: null, z: 20 },
          ],
        },
      ],
    };
    const overlays = buildRaidPrepOverlays([task], "factory");
    expect(overlays).toHaveLength(6);
  });
});
