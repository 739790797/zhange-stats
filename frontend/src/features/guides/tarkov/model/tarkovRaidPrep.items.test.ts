import { describe, expect, it } from "vitest";
import {
  buildRaidPrepOverlays,
  buildRaidPrepSummary,
  collectRaidPrepTaskItems,
  collectRaidPrepTaskKeys,
  collectRaidPrepBringKit,
  collectRaidPrepSummaryTypeColumns,
  raidPrepTaskIdsForParticipant,
  collectRaidPrepTaskShootSlots,
  raidPrepObjectiveCount,
  expandRaidPrepSummaryItemLines,
  raidPrepSummaryHasBringTypes,
  raidPrepSummaryHasShootTypes,
  collectRaidPrepTaskObjectiveLines,
  collectRaidPrepTaskObjectives,
  parseRaidPrepObjectiveDone,
  mergeGuestRaidPrepObjectiveDone,
  mergeRaidPrepSkipMaps,
  parseRaidPrepObjectiveDoneStore,
  raidPrepObjectiveDoneScope,
  raidPrepObjectiveDoneLegacyScopes,
  raidPrepSkipMapsEqual,
  raidPrepSkipMapForViewer,
  planRaidPrepObjectiveToggle,
  serializeRaidPrepObjectiveDone,
  toggleRaidPrepObjectiveDone,
  isGarbledTarkovName,
  isTarkovHexId,
  objectiveAppliesToMap,
  sortRaidPrepSummaryByParticipants,
  displayRaidPrepTaskName,
  collectRaidPrepCompletedUsers,
  collectRaidPrepPartyKeySkipMap,
  collectRaidPrepOtherMapGroups,
  collectRaidPrepSequenceGroups,
  collectRaidPrepFailChips,
  formatRaidPrepAltMapsLead,
  formatRaidPrepSequenceMapTitle,
  splitRaidPrepOtherMapGroups,
  tarkovFailConditionTypeLabel,
  raidPrepMapObjectivesComplete,
  formatRaidPrepOverlayPointTitle,
  raidPrepQuestPointMenuActions,
  objectiveDonesToSkipMap,
  raidPrepMapObjectiveIds,
  raidPrepAllObjectiveIds,
  roomObjectiveMarksForCompletedTasks,
  skipMapToObjectiveDones,
  clipRaidPrepStateObjectiveDones,
  RAID_PREP_STATE_OBJECTIVE_MAX,
  tarkovReadableName,
  type RaidPrepTaskLike,
} from "./tarkovRaidPrep";

describe("readable item names", () => {
  it("hides hex ids that leaked through as names", () => {
    expect(isTarkovHexId("5a9f913a86f77472bf74a592")).toBe(true);
    expect(tarkovReadableName("5a9f913a86f77472bf74a592")).toBe("");
    expect(tarkovReadableName("5a9f913a86f77472bf74a592", "5a9f913a86f77472bf74a592")).toBe("");
    expect(tarkovReadableName("宿舍 114 钥匙", "5a9f913a86f77472bf74a592")).toBe("宿舍 114 钥匙");
    expect(isGarbledTarkovName("????")).toBe(true);
    expect(isGarbledTarkovName("？？？？")).toBe(true);
    expect(tarkovReadableName("????", "abc")).toBe("");
    expect(tarkovReadableName("5780cfa52459777dfb276eb1 Name", "5780cfa52459777dfb276eb1")).toBe(
      "",
    );
    expect(tarkovReadableName("首秀", "abc")).toBe("首秀");
    expect(
      displayRaidPrepTaskName({
        id: "t1",
        name: "????",
        normalized_name: "debut",
      }),
    ).toBe("debut");
    expect(
      displayRaidPrepTaskName({
        id: "nb5",
        name: "New Beginning",
        line_hint: "五转",
      }),
    ).toBe("New Beginning（五转）");
  });

  it("numbers overlay points without gluing onto a trailing -2", () => {
    expect(formatRaidPrepOverlayPointTitle("湿活-2", 0, 1)).toBe("湿活-2");
    expect(formatRaidPrepOverlayPointTitle("湿活-2", 0, 4)).toBe("湿活-2（第1处）");
    expect(formatRaidPrepOverlayPointTitle("湿活-2", 3, 4)).toBe("湿活-2（第4处）");
  });

  it("opens a step menu only when the point can be completed", () => {
    expect(raidPrepQuestPointMenuActions({ canOpenGuide: true, canComplete: false })).toEqual([
      "guide",
    ]);
    expect(
      raidPrepQuestPointMenuActions({
        canOpenGuide: true,
        canComplete: true,
      }),
    ).toEqual(["guide"]);
    expect(
      raidPrepQuestPointMenuActions({
        canOpenGuide: true,
        canComplete: true,
        objectiveId: "obj-1",
      }),
    ).toEqual(["guide", "complete"]);
    expect(
      raidPrepQuestPointMenuActions({
        canOpenGuide: true,
        canComplete: true,
        objectiveId: "obj-1",
        alreadyDone: true,
      }),
    ).toEqual(["guide", "uncomplete"]);
  });
});

describe("raid prep needed items", () => {
  const task: RaidPrepTaskLike = {
    id: "t1",
    name: "Debut",
    trader_slug: "prapor",
    trader_name: "Prapor（俄商）",
    needed_keys: [
      {
        map: { slug: "customs" },
        keys: [{ id: "k114", name: "Dorm 114", icon_link: "k.png", types: ["keys"] }],
      },
      {
        map: { slug: "streets" },
        keys: [{ id: "k-other", name: "LexOs" }],
      },
    ],
    objectives: [
      {
        type: "giveItem",
        count: 7,
        items: [{ id: "gold", name: "金项链", icon_link: "g.png" }],
      },
      {
        type: "findQuestItem",
        maps: [{ slug: "customs" }],
        items: [{ id: "hdd", name: "硬盘" }],
      },
      {
        type: "plantItem",
        maps: [{ slug: "woods" }],
        items: [{ id: "ms2000", name: "MS2000" }],
      },
      {
        type: "giveItem",
        count: 2,
        found_in_raid: true,
        items: [{ id: "gold", name: "金项链" }],
      },
    ],
  };

  it("keeps current-map keys and unmapped handover items", () => {
    const items = collectRaidPrepTaskItems(task, "customs");
    const keys = collectRaidPrepTaskKeys(task, "customs");
    expect(keys.map((item) => item.name)).toEqual(["Dorm 114"]);
    expect(keys[0]?.count).toBe(1);
    expect(items.map((item) => `${item.role}:${item.name}×${item.count}`)).toEqual([
      "上交:金项链×7",
      "找到:硬盘×1",
      "上交:金项链×2",
    ]);
    expect(items[2].found_in_raid).toBe(true);
    expect(items.some((item) => item.id === "ms2000")).toBe(false);
    expect(keys.some((item) => item.id === "k-other")).toBe(false);
  });

  it("keeps a single key when several objectives share the same lock", () => {
    const guitar: RaidPrepTaskLike = {
      id: "t-guitar",
      name: "高保真",
      objectives: [
        {
          id: "o-spot",
          type: "visit",
          description: "找到音乐人集会点",
          required_keys: [[{ id: "prim", name: "Primorsky 46-48号天桥钥匙" }]],
          zones: [{ map_slug: "streets", x: 1, z: 1 }],
        },
        {
          id: "o-pick",
          type: "findQuestItem",
          description: "找到吉他拨片",
          required_keys: [[{ id: "prim", name: "Primorsky 46-48号天桥钥匙" }]],
          maps: [{ slug: "streets" }],
        },
      ],
    };
    const keys = collectRaidPrepTaskKeys(guitar, "streets");
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({
      id: "prim",
      count: 1,
    });
  });

  it("collapses any-of category hand-ins using the objective description", () => {
    const meds: RaidPrepTaskLike = {
      id: "t-meds",
      name: "Veterinary",
      objectives: [
        {
          id: "o-med",
          type: "giveItem",
          description: "上交任意在战局中找到的医疗物品",
          count: 5,
          found_in_raid: true,
          items: [
            { id: "m1", name: "AI-2" },
            { id: "m2", name: "IFAK" },
            { id: "m3", name: "Salewa" },
            { id: "m4", name: "Grizzly" },
          ],
        },
      ],
    };
    const items = collectRaidPrepTaskItems(meds, "customs");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      name: "上交任意在战局中找到的医疗物品",
      count: 5,
      found_in_raid: true,
    });
    expect(items[0].anyOf?.map((item) => item.name)).toEqual(["AI-2", "IFAK", "Salewa", "Grizzly"]);
  });

  it("does not collapse long item lists unless the description says 任意", () => {
    const tags: RaidPrepTaskLike = {
      id: "t-tags",
      name: "Punisher",
      objectives: [
        {
          id: "o-tags",
          type: "giveItem",
          description: "上交战局中找到物品：BEAR 或 USEC 狗牌",
          count: 10,
          items: [
            { id: "t1", name: "BEAR dogtag" },
            { id: "t2", name: "USEC dogtag" },
            { id: "t3", name: "BEAR dogtag 2" },
            { id: "t4", name: "USEC dogtag 2" },
          ],
        },
        {
          id: "o-sell",
          type: "sellItem",
          description: "卖任何物品给Ragman",
          count: 50,
          items: [
            { id: "a", name: "A" },
            { id: "b", name: "B" },
            { id: "c", name: "C" },
            { id: "d", name: "D" },
          ],
        },
      ],
    };
    const items = collectRaidPrepTaskItems(tags, "customs");
    expect(items.map((item) => item.name)).toEqual([
      "BEAR dogtag",
      "USEC dogtag",
      "BEAR dogtag 2",
      "USEC dogtag 2",
      "A",
      "B",
      "C",
      "D",
    ]);
    expect(items.every((item) => !item.anyOf)).toBe(true);
  });

  it("treats objectives without a map as this raid", () => {
    expect(objectiveAppliesToMap({ type: "giveItem" }, "customs")).toBe(true);
    expect(objectiveAppliesToMap({ type: "plantItem", maps: [{ slug: "woods" }] }, "customs")).toBe(
      false,
    );
    expect(
      objectiveAppliesToMap({ type: "plantItem", maps: [{ slug: "customs" }] }, "customs"),
    ).toBe(true);
    expect(
      objectiveAppliesToMap({ type: "plantItem", maps: [{ slug: "bigmap" }] }, "customs"),
    ).toBe(true);
  });

  it("lists selected tasks with items grouped by objective type", () => {
    const rows = buildRaidPrepSummary([task], "customs");
    expect(rows).toHaveLength(1);
    expect(rows[0].taskName).toBe("Debut");
    expect(rows[0].itemsByType.findItem?.map((item) => item.name)).toEqual(["硬盘"]);
    expect(rows[0].itemsByType.giveItem?.map((item) => `${item.name}×${item.count}`)).toEqual([
      "金项链×7",
      "金项链×2",
    ]);
    expect(rows[0].keys.map((item) => item.name)).toEqual(["Dorm 114"]);
    expect(rows[0].types).toEqual(["findItem", "giveItem"]);
    expect(rows[0].objectiveLines).toEqual(["上交", "找到"]);
    expect(collectRaidPrepSummaryTypeColumns(rows)).toEqual(["findItem", "giveItem"]);
  });

  it("merges item and quest-item types into one summary column", () => {
    const rows = buildRaidPrepSummary(
      [
        {
          id: "t-merge",
          name: "Merge",
          objectives: [
            {
              type: "findItem",
              items: [{ id: "bolts", name: "螺栓" }],
            },
            {
              type: "findQuestItem",
              items: [{ id: "hdd", name: "硬盘" }],
            },
            {
              type: "giveQuestItem",
              items: [{ id: "note", name: "纸条" }],
            },
            {
              type: "plantItem",
              items: [{ id: "ms2000", name: "MS2000" }],
            },
            {
              type: "plantQuestItem",
              items: [{ id: "blood", name: "血样" }],
            },
          ],
        },
      ],
      "customs",
    );
    expect(collectRaidPrepSummaryTypeColumns(rows)).toEqual(["plantItem", "findItem", "giveItem"]);
    expect(rows[0].itemsByType.findItem?.map((item) => item.name)).toEqual(["螺栓", "硬盘"]);
    expect(rows[0].itemsByType.giveItem?.map((item) => item.name)).toEqual(["纸条"]);
    expect(rows[0].itemsByType.plantItem?.map((item) => item.name)).toEqual(["MS2000", "血样"]);
  });

  it("only opens summary columns for types that carry items", () => {
    const rows = buildRaidPrepSummary(
      [
        {
          id: "t-mix",
          name: "Mix",
          objectives: [
            { type: "shoot", description: "杀十人" },
            {
              type: "giveItem",
              items: [{ id: "gold", name: "金项链" }],
            },
            { type: "visit", maps: [{ slug: "customs" }] },
          ],
        },
      ],
      "customs",
    );
    expect(rows[0].types).toEqual(["shoot", "giveItem", "visit"]);
    expect(collectRaidPrepSummaryTypeColumns(rows)).toEqual(["giveItem"]);
    expect(raidPrepSummaryHasShootTypes(rows)).toBe(true);
    expect(rows[0].shootSlots.map((slot) => slot.text)).toEqual(["杀十人"]);
  });

  it("puts kill descriptions in a dedicated summary column", () => {
    const rows = buildRaidPrepSummary(
      [
        {
          id: "t-shoot",
          name: "Shoot",
          objectives: [
            {
              type: "shoot",
              description: "在海关使用 HS2000 击杀 4 名 PMC",
              items: [{ id: "hs2000", name: "HS2000" }],
              count: 4,
            },
            {
              type: "shoot",
              description: "找到并消灭Kollontay",
            },
            {
              type: "giveItem",
              items: [{ id: "gold", name: "金项链" }],
            },
            {
              type: "shoot",
              maps: [{ slug: "woods" }],
              description: "别的图不要出现",
            },
          ],
        },
      ],
      "customs",
    );
    expect(collectRaidPrepSummaryTypeColumns(rows)).toEqual(["giveItem"]);
    expect(raidPrepSummaryHasShootTypes(rows)).toBe(true);
    expect(rows[0].shootSlots.map((slot) => slot.text)).toEqual([
      "在海关使用 HS2000 击杀 4 名 PMC",
      "找到并消灭Kollontay",
    ]);
    expect(rows[0].shootSlots[0]?.items.map((item) => item.name)).toEqual(["HS2000"]);
    expect(rows[0].shootSlots[0]?.items[0]?.count).toBe(1);
    expect(rows[0].shootSlots.map((slot) => slot.count)).toEqual([4, 1]);
    const grid = expandRaidPrepSummaryItemLines(rows[0]!, ["giveItem"], false, true);
    expect(grid.lines).toHaveLength(2);
    expect(grid.lines.map((line) => line.shoot?.text)).toEqual([
      "在海关使用 HS2000 击杀 4 名 PMC",
      "找到并消灭Kollontay",
    ]);
    expect(grid.lines.map((line) => line.rest.giveItem?.name)).toEqual(["金项链", undefined]);
  });

  it("omits skipped kill objectives from the summary shoot column", () => {
    const slots = collectRaidPrepTaskShootSlots(
      {
        id: "t-skip-shoot",
        objectives: [
          { id: "o-scav", type: "shoot", description: "击杀 10 名 Scav" },
          { id: "o-pmc", type: "shoot", description: "击杀 5 名 PMC" },
        ],
      },
      "customs",
      new Set(["o-scav"]),
    );
    expect(slots.map((slot) => slot.text)).toEqual(["击杀 5 名 PMC"]);
  });

  it("keeps kill count on the shoot slot, not on the weapon chip", () => {
    expect(raidPrepObjectiveCount({ count: 15 })).toBe(15);
    expect(raidPrepObjectiveCount({ count: 0 })).toBe(1);
    expect(raidPrepObjectiveCount({})).toBe(1);
    const slots = collectRaidPrepTaskShootSlots(
      {
        id: "t-count",
        objectives: [
          {
            type: "shoot",
            description: "击杀 Scav",
            count: 12,
            items: [{ id: "m4", name: "M4A1" }],
          },
        ],
      },
      "customs",
    );
    expect(slots[0]?.count).toBe(12);
    expect(slots[0]?.items[0]?.count).toBe(1);
  });

  it("puts plant, mark, and use columns with keys, ahead of find/give", () => {
    const rows = buildRaidPrepSummary(
      [
        {
          id: "t-bring",
          name: "Bring",
          objectives: [
            {
              type: "findItem",
              items: [{ id: "bolts", name: "螺栓" }],
            },
            {
              type: "mark",
              items: [{ id: "ms2000", name: "MS2000" }],
            },
            {
              type: "plantItem",
              items: [{ id: "wifi", name: "WIFI 摄像头" }],
            },
            {
              type: "useItem",
              items: [{ id: "flare", name: "信号弹" }],
            },
            {
              type: "giveItem",
              items: [{ id: "gold", name: "金项链" }],
            },
          ],
        },
      ],
      "customs",
    );
    expect(collectRaidPrepSummaryTypeColumns(rows)).toEqual([
      "plantItem",
      "mark",
      "useItem",
      "findItem",
      "giveItem",
    ]);
    expect(raidPrepSummaryHasBringTypes(rows)).toBe(true);
    const kit = collectRaidPrepBringKit(rows);
    expect(kit.map((item) => item.name)).toEqual(["WIFI 摄像头", "MS2000", "信号弹"]);
  });

  it("merges the current user's plant/mark/use kit across tasks", () => {
    const rows = buildRaidPrepSummary(
      [
        {
          id: "t-a",
          name: "A",
          objectives: [
            { type: "plantItem", items: [{ id: "cam", name: "摄像头" }] },
            { type: "mark", items: [{ id: "ms", name: "MS2000" }] },
          ],
        },
        {
          id: "t-b",
          name: "B",
          objectives: [
            { type: "useItem", items: [{ id: "cam", name: "摄像头" }] },
            { type: "findItem", items: [{ id: "bolt", name: "螺栓" }] },
          ],
        },
      ],
      "customs",
    );
    const byTask = new Map([
      ["t-a", [{ name: "甲", userId: 1 }]],
      [
        "t-b",
        [
          { name: "乙", userId: 2 },
          { name: "甲", userId: 1 },
        ],
      ],
    ]);
    expect(raidPrepTaskIdsForParticipant(byTask, 1)).toEqual(new Set(["t-a", "t-b"]));
    expect(raidPrepTaskIdsForParticipant(byTask, 2)).toEqual(new Set(["t-b"]));
    expect(raidPrepTaskIdsForParticipant(byTask, 0)).toBeNull();
    expect(raidPrepTaskIdsForParticipant(byTask, 9)).toEqual(new Set());
    expect(collectRaidPrepBringKit(rows, new Set())).toEqual([]);
    const mine = collectRaidPrepBringKit(rows, new Set(["t-a", "t-b"]));
    expect(mine.map((item) => `${item.name}×${item.count}`)).toEqual(["摄像头×2", "MS2000×1"]);
    expect(collectRaidPrepBringKit(rows, new Set(["t-b"])).map((item) => item.name)).toEqual([
      "摄像头",
    ]);
  });

  it("treats a mark-only task as having the merged bring column", () => {
    const rows = buildRaidPrepSummary(
      [
        {
          id: "t-mark",
          name: "Mark",
          objectives: [{ type: "mark" }],
        },
      ],
      "customs",
    );
    expect(collectRaidPrepSummaryTypeColumns(rows)).toEqual([]);
    expect(raidPrepSummaryHasBringTypes(rows, [])).toBe(true);
  });

  it("expands a summary task to one item per line", () => {
    const rows = buildRaidPrepSummary(
      [
        {
          id: "t-lines",
          name: "Lines",
          needed_keys: [
            {
              map: { slug: "customs" },
              keys: [
                { id: "k1", name: "宿舍 114" },
                { id: "k2", name: "宿舍 105" },
              ],
            },
          ],
          objectives: [
            {
              type: "plantItem",
              items: [
                { id: "wifi", name: "WIFI 摄像头" },
                { id: "blood", name: "血样" },
              ],
            },
            {
              type: "findItem",
              items: [{ id: "bolts", name: "螺栓" }],
            },
          ],
        },
      ],
      "customs",
    );
    const grid = expandRaidPrepSummaryItemLines(rows[0]!, ["findItem"], true);
    expect(grid.lines).toHaveLength(2);
    expect(grid.spanKey).toBe(false);
    expect(grid.spanBring).toBe(false);
    expect(grid.spanRest.findItem).toBe(true);
    expect(grid.lines.map((line) => line.key?.name)).toEqual(["宿舍 114", "宿舍 105"]);
    expect(grid.lines.map((line) => line.bring?.item?.name)).toEqual(["WIFI 摄像头", "血样"]);
    expect(grid.lines.map((line) => line.rest.findItem?.name)).toEqual(["螺栓", undefined]);
  });

  it("uses objective descriptions for the summary hover", () => {
    const lines = collectRaidPrepTaskObjectiveLines(
      {
        id: "kollontay",
        name: "人之路·庇护者",
        objectives: [
          { type: "shoot", description: "找到并消灭Kollontay" },
          {
            type: "giveQuestItem",
            description: "上交在战局中找到的Kollontay的警棍",
          },
          {
            type: "plantItem",
            maps: [{ slug: "woods" }],
            description: "别的图不要出现",
          },
          { type: "visit", description: "可选探路", optional: true },
        ],
      },
      "streets",
    );
    expect(lines).toEqual([
      "找到并消灭Kollontay",
      "上交在战局中找到的Kollontay的警棍",
      "可选探路（可选）",
    ]);
  });

  it("lists every map objective with per-point keys for checkboxes", () => {
    const objectives = collectRaidPrepTaskObjectives(
      {
        id: "t-storage",
        objectives: [
          {
            id: "o-key",
            type: "visit",
            description: "检查兵营东楼黑",
            required_keys: [[{ name: "RB-OB钥匙" }]],
          },
          {
            id: "o-free",
            type: "visit",
            description: "检查兵营南楼白",
          },
        ],
      },
      "customs",
    );
    expect(objectives).toEqual([
      {
        id: "o-key",
        text: "检查兵营东楼黑",
        optional: false,
        keyNames: ["RB-OB钥匙"],
        items: [],
        objectiveType: "visit",
      },
      {
        id: "o-free",
        text: "检查兵营南楼白",
        optional: false,
        keyNames: [],
        items: [],
        objectiveType: "visit",
      },
    ]);
  });

  it("omits skipped handover items from the summary", () => {
    const rows = buildRaidPrepSummary([task], "customs", new Map([["t1", new Set(["i:0"])]]));
    expect(rows[0].itemsByType.giveItem?.map((item) => item.name)).toEqual(["金项链"]);
    expect(rows[0].itemsByType.giveItem?.[0]?.count).toBe(2);
    expect(rows[0].keys.map((item) => item.name)).toEqual(["Dorm 114"]);
    expect(rows[0].hasMapKeys).toBe(true);
  });

  it("keeps party keys when the viewer finished but a teammate has not", () => {
    const wealth: RaidPrepTaskLike = {
      id: "wealth",
      name: "财不外露",
      objectives: [
        { id: "o-find", type: "visit", description: "找到不动产管理处" },
        {
          id: "o-key",
          type: "visit",
          description: "进入办公室",
          required_keys: [[{ id: "re-office", name: "不动产管理处办公室钥匙" }]],
        },
        { id: "o-upload", type: "visit", description: "上传找到的信息" },
      ],
    };
    const viewerSkip = new Map([["wealth", new Set(["o-find", "o-key", "o-upload"])]]);
    const people = new Map([
      [
        "wealth",
        [
          { userId: 1, name: "我" },
          { userId: 2, name: "队友" },
        ],
      ],
    ]);
    const keySkipped = collectRaidPrepPartyKeySkipMap(
      [wealth],
      "streets",
      people,
      [
        { task_id: "wealth", objective_id: "o-find", user_id: 1 },
        { task_id: "wealth", objective_id: "o-key", user_id: 1 },
        { task_id: "wealth", objective_id: "o-upload", user_id: 1 },
      ],
      viewerSkip,
    );
    expect(keySkipped.get("wealth")?.size ?? 0).toBe(0);
    const rows = buildRaidPrepSummary([wealth], "streets", viewerSkip, keySkipped);
    expect(rows[0].keys.map((item) => item.name)).toEqual(["不动产管理处办公室钥匙"]);
    expect(rows[0].hasMapKeys).toBe(true);
  });

  it("hides party keys only after every participant finished the key step", () => {
    const wealth: RaidPrepTaskLike = {
      id: "wealth",
      name: "财不外露",
      objectives: [
        {
          id: "o-key",
          type: "visit",
          description: "进入办公室",
          required_keys: [[{ id: "re-office", name: "不动产管理处办公室钥匙" }]],
        },
        { id: "o-upload", type: "visit", description: "上传找到的信息" },
      ],
    };
    const people = new Map([["wealth", [{ userId: 1 }, { userId: 2 }]]]);
    const keySkipped = collectRaidPrepPartyKeySkipMap([wealth], "streets", people, [
      { task_id: "wealth", objective_id: "o-key", user_id: 1 },
      { task_id: "wealth", objective_id: "o-upload", user_id: 1 },
      { task_id: "wealth", objective_id: "o-key", user_id: 2 },
      { task_id: "wealth", objective_id: "o-upload", user_id: 2 },
    ]);
    expect([...keySkipped.get("wealth")!].sort()).toEqual(["o-key", "o-upload"]);
    const rows = buildRaidPrepSummary(
      [wealth],
      "streets",
      new Map([["wealth", new Set(["o-key", "o-upload"])]]),
      keySkipped,
    );
    expect(rows[0].keys).toEqual([]);
    expect(rows[0].hasMapKeys).toBe(true);
  });

  it("drops a key after every participant finished that key step", () => {
    const wealth: RaidPrepTaskLike = {
      id: "wealth",
      name: "财不外露",
      objectives: [
        {
          id: "o-key",
          type: "visit",
          description: "进入办公室",
          required_keys: [[{ id: "re-office", name: "不动产管理处办公室钥匙" }]],
        },
        { id: "o-upload", type: "visit", description: "上传找到的信息" },
      ],
    };
    const keySkipped = collectRaidPrepPartyKeySkipMap(
      [wealth],
      "streets",
      new Map([["wealth", [{ userId: 1 }, { userId: 2 }]]]),
      [
        { task_id: "wealth", objective_id: "o-key", user_id: 1 },
        { task_id: "wealth", objective_id: "o-key", user_id: 2 },
      ],
    );
    expect([...keySkipped.get("wealth")!]).toEqual(["o-key"]);
    const rows = buildRaidPrepSummary([wealth], "streets", undefined, keySkipped);
    expect(rows[0].keys).toEqual([]);
    expect(rows[0].hasMapKeys).toBe(true);
  });

  it("falls back to viewer skip when a task has no participants", () => {
    const wealth: RaidPrepTaskLike = {
      id: "wealth",
      name: "财不外露",
      objectives: [
        {
          id: "o-key",
          type: "visit",
          description: "进入办公室",
          required_keys: [[{ id: "re-office", name: "不动产管理处办公室钥匙" }]],
        },
      ],
    };
    const viewerSkip = new Map([["wealth", new Set(["o-key"])]]);
    const keySkipped = collectRaidPrepPartyKeySkipMap(
      [wealth],
      "streets",
      undefined,
      [],
      viewerSkip,
    );
    expect([...keySkipped.get("wealth")!]).toEqual(["o-key"]);
    const rows = buildRaidPrepSummary([wealth], "streets", viewerSkip, keySkipped);
    expect(rows[0].keys).toEqual([]);
    expect(rows[0].hasMapKeys).toBe(true);
  });

  it("marks hasMapKeys false when the task has no keys on this map", () => {
    const rows = buildRaidPrepSummary(
      [
        {
          id: "visit-only",
          name: "探路",
          objectives: [{ id: "o1", type: "visit", description: "去看看" }],
        },
      ],
      "customs",
    );
    expect(rows[0].keys).toEqual([]);
    expect(rows[0].hasMapKeys).toBe(false);
  });

  it("lists users who finished every required map objective", () => {
    const tasks: RaidPrepTaskLike[] = [
      {
        id: "wet-2",
        name: "湿活-2",
        objectives: [
          { id: "o-1", type: "visit", description: "点1" },
          { id: "o-2", type: "visit", description: "点2" },
          { id: "o-opt", type: "visit", description: "可选", optional: true },
        ],
      },
    ];
    const dones = [
      { task_id: "wet-2", objective_id: "o-1", user_id: 1, display_name: "甲" },
      { task_id: "wet-2", objective_id: "o-2", user_id: 1, display_name: "甲" },
      { task_id: "wet-2", objective_id: "o-1", user_id: 2, display_name: "乙" },
    ];
    const completed = collectRaidPrepCompletedUsers(tasks, "customs", dones);
    expect(completed.get("wet-2")?.map((row) => row.name)).toEqual(["甲"]);
    const mine = objectiveDonesToSkipMap(dones, 2);
    expect([...mine.get("wet-2")!]).toEqual(["o-1"]);
    const wet: RaidPrepTaskLike = {
      ...tasks[0]!,
      objectives: [
        {
          id: "o-1",
          type: "visit",
          description: "在海岸线找到渔民的住所",
          zones: [{ id: "z1", map_slug: "shoreline", x: 1, z: 1 }],
        },
        {
          id: "o-2",
          type: "visit",
          description: "使用MS2000指示器标记钓鱼点",
          zones: [{ id: "z2", map_slug: "shoreline", x: 80, z: 90 }],
        },
      ],
    };
    expect(buildRaidPrepOverlays([wet], "shoreline").map((row) => row.subtitle)).toEqual([
      "在海岸线找到渔民的住所",
      "使用MS2000指示器标记钓鱼点",
    ]);
    expect(raidPrepMapObjectiveIds(tasks[0]!, "customs")).toEqual(["o-1", "o-2", "o-opt"]);
    expect(raidPrepAllObjectiveIds(tasks[0]!)).toEqual(["o-1", "o-2", "o-opt"]);
    expect(
      roomObjectiveMarksForCompletedTasks(["wet-2", "other"], tasks, "customs", dones, 2),
    ).toEqual([
      { taskId: "wet-2", objectiveId: "o-2" },
      { taskId: "wet-2", objectiveId: "o-opt" },
    ]);
    expect(skipMapToObjectiveDones(mine, { userId: 2, name: "乙" })).toEqual([
      {
        task_id: "wet-2",
        objective_id: "o-1",
        user_id: 2,
        display_name: "乙",
      },
    ]);
  });

  it("clips raid-prep state objective dones to catalog and cap", () => {
    const rows = [
      { task_id: "t1", objective_id: "o1" },
      { task_id: "t1", objective_id: "o1" },
      { task_id: "", objective_id: "o2" },
      { task_id: "other", objective_id: "ox" },
      { task_id: "t2", objective_id: "o2" },
    ];
    expect(clipRaidPrepStateObjectiveDones(rows, ["t1", "t2"])).toEqual([
      { task_id: "t1", objective_id: "o1" },
      { task_id: "t2", objective_id: "o2" },
    ]);
    const many = Array.from({ length: RAID_PREP_STATE_OBJECTIVE_MAX + 20 }, (_, i) => ({
      task_id: "t1",
      objective_id: `o${i}`,
    }));
    expect(clipRaidPrepStateObjectiveDones(many, ["t1"])).toHaveLength(
      RAID_PREP_STATE_OBJECTIVE_MAX,
    );
  });

  it("round-trips personal objective-done maps", () => {
    const skipped = toggleRaidPrepObjectiveDone(new Map(), "t1", "o-key");
    expect([...skipped.get("t1")!]).toEqual(["o-key"]);
    const cleared = toggleRaidPrepObjectiveDone(skipped, "t1", "o-key");
    expect(cleared.size).toBe(0);
    expect(
      serializeRaidPrepObjectiveDone(parseRaidPrepObjectiveDone({ t1: ["o-key", ""], t2: [] })),
    ).toEqual({ t1: ["o-key"] });
    expect(raidPrepObjectiveDoneScope("streets", "pve", 7)).toBe("user:7:pve:streets");
    expect(raidPrepObjectiveDoneLegacyScopes("streets", "ab12")).toEqual([
      "solo:streets",
      "room:ab12",
    ]);
    const merged = mergeRaidPrepSkipMaps(
      new Map([["t1", new Set(["a"])]]),
      new Map([
        ["t1", new Set(["b"])],
        ["t2", new Set(["c"])],
      ]),
    );
    expect([...merged.get("t1")!].sort()).toEqual(["a", "b"]);
    expect([...merged.get("t2")!]).toEqual(["c"]);
    expect(raidPrepSkipMapsEqual(merged, mergeRaidPrepSkipMaps(merged))).toBe(true);
    expect(
      [
        ...(raidPrepSkipMapForViewer(new Map([["meme", new Set(["s1"])]]), [
          { task_id: "meme", objective_id: "c1" },
        ]).get("meme") || []),
      ].sort(),
    ).toEqual(["c1", "s1"]);
    expect(planRaidPrepObjectiveToggle({ localHas: false, viewHas: true })).toEqual({
      nextChecked: false,
      toggleLocal: false,
      reopenTask: false,
    });
    expect(planRaidPrepObjectiveToggle({ localHas: true, viewHas: true })).toEqual({
      nextChecked: false,
      toggleLocal: true,
      reopenTask: false,
    });
    expect(planRaidPrepObjectiveToggle({ localHas: false, viewHas: false })).toEqual({
      nextChecked: true,
      toggleLocal: true,
      reopenTask: false,
    });
    expect(
      planRaidPrepObjectiveToggle({
        localHas: false,
        viewHas: false,
        taskDone: true,
      }),
    ).toEqual({ nextChecked: false, toggleLocal: false, reopenTask: true });
  });

  it("moves guest objective marks under the signing-in account", () => {
    const merged = mergeGuestRaidPrepObjectiveDone(
      { "user:7:pvp:customs": { t1: ["a"] } },
      parseRaidPrepObjectiveDoneStore(
        JSON.stringify({
          "user:guest:pvp:customs": { t1: ["b"], t2: [] },
          "solo:woods": { t3: ["c"] },
          "user:9:pvp:customs": { t4: ["d"] },
        }),
      ),
      7,
    );
    expect(Object.keys(merged).sort()).toEqual(["solo:woods", "user:7:pvp:customs"]);
    expect([...(merged["user:7:pvp:customs"]?.t1 || [])].sort()).toEqual(["a", "b"]);
    expect(merged["user:7:pvp:customs"]?.t2).toBeUndefined();
    expect(merged["solo:woods"]).toEqual({ t3: ["c"] });
    expect(parseRaidPrepObjectiveDoneStore("not json")).toEqual({});
  });

  it("sorts summary rows by participant count descending", () => {
    const rows = [
      { taskId: "a", taskName: "Alpha" },
      { taskId: "b", taskName: "Bravo" },
      { taskId: "c", taskName: "Charlie" },
    ];
    const people = new Map<string, string[]>([
      ["a", ["u1"]],
      ["b", ["u1", "u2", "u3"]],
      ["c", ["u1", "u2"]],
    ]);
    expect(sortRaidPrepSummaryByParticipants(rows, people).map((row) => row.taskId)).toEqual([
      "b",
      "c",
      "a",
    ]);
  });
});

describe("multi-map raid prep progress", () => {
  const meme: RaidPrepTaskLike = {
    id: "meme",
    name: "这是什么梗？",
    objectives: [
      {
        id: "s1",
        type: "mark",
        description: "在塔科夫街区被铁丝网缠绕的尸体处安装Wi-Fi摄像头",
        maps: [{ slug: "streets", name: "塔科夫街区" }],
      },
      {
        id: "s2",
        type: "mark",
        description: "在塔科夫街区的烧伤女孩病房处安装Wi-Fi摄像头",
        maps: [{ slug: "streets", name: "塔科夫街区" }],
      },
      {
        id: "c1",
        type: "mark",
        description: "在海关的旧加油站安装Wi-Fi摄像头",
        maps: [{ slug: "customs", name: "海关" }],
      },
      {
        id: "w1",
        type: "mark",
        description: "在森林的木屋处安装Wi-Fi摄像头",
        maps: [{ slug: "woods", name: "森林" }],
      },
    ],
  };

  it("only lists this-map steps for checkboxes", () => {
    expect(collectRaidPrepTaskObjectives(meme, "streets").map((row) => row.id)).toEqual([
      "s1",
      "s2",
    ]);
    expect(collectRaidPrepTaskObjectives(meme, "customs").map((row) => row.id)).toEqual(["c1"]);
  });

  it("treats this-map steps complete without requiring other maps", () => {
    expect(raidPrepMapObjectivesComplete(meme, "streets")).toBe(false);
    expect(raidPrepMapObjectivesComplete(meme, "streets", new Set(["s1"]))).toBe(false);
    expect(raidPrepMapObjectivesComplete(meme, "streets", new Set(["s1", "s2"]))).toBe(true);
    expect(raidPrepMapObjectivesComplete(meme, "customs", new Set(["s1", "s2"]))).toBe(false);
    expect(raidPrepMapObjectivesComplete(meme, "customs", new Set(["c1"]))).toBe(true);
    expect(raidPrepMapObjectivesComplete(meme, "streets", new Set())).toBe(false);
    expect(raidPrepMapObjectivesComplete({ id: "empty" }, "streets", new Set(["x"]))).toBe(false);
  });

  it("keeps dump objective order instead of putting this map first", () => {
    const seq = collectRaidPrepSequenceGroups(meme, "customs");
    expect(seq.map((row) => row.mapLabel)).toEqual(["塔科夫街区", "海关", "森林"]);
    expect(seq.map((row) => row.onThisMap)).toEqual([false, true, false]);
    expect(seq[1]?.objectives.map((row) => row.id)).toEqual(["c1"]);
    expect(seq[0]?.objectives.map((row) => row.id)).toEqual(["s1", "s2"]);
  });

  it("keeps dump order when this-map step is last", () => {
    const polikhim: RaidPrepTaskLike = {
      id: "p",
      objectives: [
        {
          id: "ex",
          type: "extract",
          description: "使用转移功能从海关转移到工厂",
          maps: [{ slug: "customs", name: "海关" }],
        },
        {
          id: "find",
          type: "findQuestItem",
          description: "在海关找到精密工具",
          maps: [{ slug: "customs", name: "海关" }],
        },
        {
          id: "plant",
          type: "plantQuestItem",
          description: "在工厂藏匿精密工具",
          maps: [
            { slug: "factory", name: "工厂" },
            { slug: "night-factory", name: "夜间工厂" },
          ],
        },
      ],
    };
    const seq = collectRaidPrepSequenceGroups(polikhim, "factory");
    expect(seq.map((row) => row.mapLabel)).toEqual(["海关", "工厂"]);
    expect(seq.map((row) => row.onThisMap)).toEqual([false, true]);
    expect(seq[0]?.objectives.map((row) => row.id)).toEqual(["find", "ex"]);
    expect(seq[1]?.objectives.map((row) => row.id)).toEqual(["plant"]);
    expect(
      collectRaidPrepSequenceGroups(polikhim, "customs")[0]?.objectives.map((row) => row.id),
    ).toEqual(["find", "ex"]);
    expect(seq[0]?.altMaps).toEqual([]);
    expect(seq[1]?.altMaps.map((row) => row.label)).toEqual(["夜间工厂"]);
    expect(formatRaidPrepSequenceMapTitle(seq[1]!)).toBe("工厂/夜间工厂");
    expect(formatRaidPrepSequenceMapTitle(seq[0]!)).toBe("海关");
    expect(formatRaidPrepAltMapsLead(seq[1]?.altMaps, "step")).toBe("此步骤也可在夜间工厂完成");
  });

  it("does not pull a later same-map handover in front of an extract", () => {
    const snatch: RaidPrepTaskLike = {
      id: "snatch",
      objectives: [
        {
          id: "ex",
          type: "extract",
          description: "撤离灯塔",
          maps: [{ slug: "lighthouse", name: "灯塔" }],
        },
        {
          id: "find",
          type: "findQuestItem",
          description: "在灯塔找到伪造的情报",
          maps: [{ slug: "lighthouse", name: "灯塔" }],
        },
        {
          id: "plant",
          type: "plantQuestItem",
          description: "在储备站调包",
          maps: [{ slug: "reserve", name: "储备站" }],
        },
        {
          id: "give",
          type: "giveQuestItem",
          description: "将原始情报带给Lightkeeper",
          maps: [{ slug: "lighthouse", name: "灯塔" }],
        },
      ],
    };
    const seq = collectRaidPrepSequenceGroups(snatch, "lighthouse");
    expect(seq.map((row) => row.objectives.map((item) => item.id))).toEqual([
      ["find", "ex"],
      ["plant"],
      ["give"],
    ]);
  });

  it("scopes factory/night alts to that map group, not the whole task", () => {
    const task: RaidPrepTaskLike = {
      id: "is-this-a-reference",
      name: "这是什么梗？",
      objectives: [
        {
          id: "s1",
          type: "mark",
          description: "在塔科夫街区安装摄像头",
          maps: [{ slug: "streets", name: "塔科夫街区" }],
        },
        {
          id: "c1",
          type: "mark",
          description: "在海关安装摄像头",
          maps: [{ slug: "customs", name: "海关" }],
        },
        {
          id: "f1",
          type: "mark",
          description: "在工厂办公室安装摄像头",
          maps: [
            { slug: "factory", name: "工厂" },
            { slug: "night-factory", name: "夜间工厂" },
          ],
        },
      ],
    };
    const onFactory = collectRaidPrepSequenceGroups(task, "factory");
    expect(onFactory.map((row) => formatRaidPrepSequenceMapTitle(row))).toEqual([
      "塔科夫街区",
      "海关",
      "工厂/夜间工厂",
    ]);
    expect(onFactory.map((row) => row.altMaps.map((item) => item.label))).toEqual([
      [],
      [],
      ["夜间工厂"],
    ]);
    const onNight = collectRaidPrepSequenceGroups(task, "night-factory");
    const nightLast = onNight[onNight.length - 1];
    expect(nightLast?.onThisMap).toBe(true);
    expect(nightLast?.mapLabel).toBe("夜间工厂");
    expect(nightLast?.altMaps.map((item) => item.label)).toEqual(["工厂"]);
    expect(formatRaidPrepSequenceMapTitle(nightLast!)).toBe("工厂/夜间工厂");
    expect(onNight[0]?.altMaps).toEqual([]);
  });

  it("falls back to per-step alts when a group does not share them", () => {
    const task: RaidPrepTaskLike = {
      id: "mixed-alts",
      objectives: [
        {
          id: "day",
          type: "visit",
          description: "只在白天工厂",
          maps: [{ slug: "factory", name: "工厂" }],
        },
        {
          id: "both",
          type: "visit",
          description: "日夜都能做",
          maps: [
            { slug: "factory", name: "工厂" },
            { slug: "night-factory", name: "夜间工厂" },
          ],
        },
      ],
    };
    const seq = collectRaidPrepSequenceGroups(task, "factory");
    expect(seq).toHaveLength(1);
    expect(seq[0]?.altMaps).toEqual([]);
    expect(seq[0]?.objectives.map((row) => row.altMaps?.map((item) => item.label) || [])).toEqual([
      [],
      ["夜间工厂"],
    ]);
  });

  it("joins shared OR maps in dump order for the group title", () => {
    const task: RaidPrepTaskLike = {
      id: "shooter",
      objectives: [
        {
          id: "c",
          type: "shoot",
          description: "在海关或灯塔使用栓动式步枪爆头击杀 PMC",
          maps: [
            { slug: "customs", name: "海关" },
            { slug: "lighthouse", name: "灯塔" },
          ],
        },
      ],
    };
    expect(formatRaidPrepSequenceMapTitle(collectRaidPrepSequenceGroups(task, "customs")[0]!)).toBe(
      "海关/灯塔",
    );
    expect(
      formatRaidPrepSequenceMapTitle(collectRaidPrepSequenceGroups(task, "lighthouse")[0]!),
    ).toBe("海关/灯塔");
  });

  it("groups remaining maps for the prep popup", () => {
    const groups = collectRaidPrepOtherMapGroups(meme, "streets");
    expect(splitRaidPrepOtherMapGroups(groups).allowed).toEqual([]);
    expect(groups.map((row) => row.mapLabel)).toEqual(["海关", "森林"]);
    expect(groups[0]?.lines).toEqual([{ id: "c1", text: "在海关的旧加油站安装Wi-Fi摄像头" }]);
    expect(groups[1]?.lines).toEqual([{ id: "w1", text: "在森林的木屋处安装Wi-Fi摄像头" }]);
    const summary = buildRaidPrepSummary(
      [meme],
      "streets",
      new Map([["meme", new Set(["s1", "s2"])]]),
    );
    expect(summary[0]?.mapComplete).toBe(true);
    expect(summary[0]?.otherMapGroups.map((row) => row.mapLabel)).toEqual(["海关", "森林"]);
  });

  it("treats extra maps on the same step as also-allowed", () => {
    const huntsman: RaidPrepTaskLike = {
      id: "h",
      name: "爱死者的使命",
      objectives: [
        {
          id: "o1",
          type: "shoot",
          description:
            "在灯塔、海关或储备站使用装有Valday PS-320 1/6x瞄准镜与消音器的AK-12击杀PMC行动员",
          count: 10,
          maps: [
            { slug: "lighthouse", name: "灯塔" },
            { slug: "customs", name: "海关" },
            { slug: "reserve", name: "储备站" },
          ],
        },
      ],
    };
    const groups = collectRaidPrepOtherMapGroups(huntsman, "customs");
    expect(groups.map((row) => row.mapLabel)).toEqual(["储备站", "灯塔"]);
    expect(groups.every((row) => row.lines.length === 0)).toBe(true);
    expect(splitRaidPrepOtherMapGroups(groups).required).toEqual([]);
  });
});

describe("collectRaidPrepFailChips", () => {
  it("merges exclusive tasks and keeps other fail types", () => {
    expect(
      collectRaidPrepFailChips([
        {
          type: "taskStatus",
          tasks: [
            {
              id: "curio",
              name: "好奇心",
              trader_slug: "prapor",
              trader_name: "Prapor（俄商）",
            },
          ],
        },
        {
          type: "taskStatus",
          tasks: [
            {
              id: "big",
              name: "大客户",
              trader_slug: "skier",
              trader_name: "Skier（走私客）",
            },
          ],
        },
        {
          type: "extract",
          id: "f-die",
          description: "f-die",
          exit_status: ["Killed", "Left", "MissingInAction"],
        },
        {
          type: "useItem",
          description: "任务进行期间不得使用任何医疗用品",
        },
      ]),
    ).toEqual([
      {
        type: "taskStatus",
        text: "完成该任务会使好奇心、大客户失败",
        tasks: [
          {
            id: "curio",
            name: "好奇心",
            traderSlug: "prapor",
            traderName: "Prapor",
          },
          {
            id: "big",
            name: "大客户",
            traderSlug: "skier",
            traderName: "Skier",
          },
        ],
      },
      {
        type: "extract",
        text: "不得以阵亡、离开、失踪状态离开战局",
      },
      {
        type: "useItem",
        text: "任务进行期间不得使用任何医疗用品",
      },
    ]);
  });

  it("uses trader standing fallback when locale is missing", () => {
    expect(
      collectRaidPrepFailChips([
        {
          type: "traderStanding",
          trader: { id: "lk", name: "Lightkeeper（灯塔商人）" },
        },
      ]),
    ).toEqual([
      {
        type: "traderStanding",
        text: "Lightkeeper声望过低则失败",
      },
    ]);
  });

  it("prefers short extract text and produces visit / plantItem fail chips", () => {
    expect(
      collectRaidPrepFailChips([
        {
          type: "extract",
          description:
            "任务进行过程中不得死亡，或以其它状态离开战局（阵亡、擅离、失踪、匆匆逃离均会导致失败）",
          exit_status: ["Killed", "Left", "MissingInAction"],
        },
        {
          type: "shoot",
          description: "任务进行期间不得击杀海关的 Scav",
        },
        { type: "visit", description: "失败条件：在 5 场比赛中落败" },
        {
          type: "plantItem",
          description: "673f5069fd98c4d6d89e7a4c",
          items: [{ id: "i1", name: "MS2000 标记器" }],
          maps: [{ id: "m1", slug: "customs", name: "海关" }],
          zones: [{ name: "油罐车" }],
        },
      ]),
    ).toEqual([
      {
        type: "extract",
        text: "不得以阵亡、离开、失踪状态离开战局",
      },
      {
        type: "shoot",
        text: "任务进行期间不得击杀海关的 Scav",
      },
      {
        type: "plantItem",
        text: "在海关（油罐车）禁止埋设：MS2000 标记器",
      },
      {
        type: "visit",
        text: "失败条件：在 5 场比赛中落败",
      },
    ]);
  });

  it("handles visit / plantItem fallback text without raw hex IDs", () => {
    expect(
      collectRaidPrepFailChips([
        {
          type: "visit",
          id: "fc-v",
          description: "fc-v",
          maps: [{ id: "m1", slug: "customs", name: "海关" }],
          zones: [{ name: "宿舍楼" }, { name: "宿舍楼" }],
        },
        {
          type: "plantItem",
          id: "fc-p",
          description: "fc-p",
          maps: [{ id: "m1", slug: "woods", name: "森林" }],
        },
      ]),
    ).toEqual([
      { type: "plantItem", text: "在森林禁止埋设指定物品" },
      { type: "visit", text: "在海关禁止进入：宿舍楼" },
    ]);
  });

  it("labels fail chips as conflict / extract / ban / standing and keeps unknown upstream fail types", () => {
    expect(tarkovFailConditionTypeLabel("taskStatus")).toBe("任务冲突");
    expect(tarkovFailConditionTypeLabel("extract")).toBe("撤离失败");
    expect(tarkovFailConditionTypeLabel("useItem")).toBe("禁止使用");
    expect(tarkovFailConditionTypeLabel("plantItem")).toBe("禁止埋设");
    expect(tarkovFailConditionTypeLabel("visit")).toBe("禁止进入");
    expect(tarkovFailConditionTypeLabel("traderStanding")).toBe("商人声望");
    expect(tarkovFailConditionTypeLabel("shoot")).toBe("禁止击杀");
    expect(tarkovFailConditionTypeLabel("unknownType")).toBe("失败条件");
    expect(
      collectRaidPrepFailChips([
        {
          type: "futureUpstreamFailType",
          description: "不要在夜间携带指定装备",
        },
      ]),
    ).toEqual([{ type: "futureUpstreamFailType", text: "不要在夜间携带指定装备" }]);
  });

  it("rf065: keys taskStatus fail chips primarily by task_id across same-name tasks and locale switch", () => {
    const zh = collectRaidPrepFailChips([
      {
        type: "taskStatus",
        status: ["complete"],
        tasks: [{ id: "price1", name: "独立的代价", trader_slug: "btr-driver" }],
      },
      {
        type: "taskStatus",
        status: ["complete"],
        tasks: [{ id: "price2", name: "独立的代价", trader_slug: "btr-driver" }],
      },
      {
        type: "taskStatus",
        status: ["complete"],
        tasks: [{ id: "PRICE1", name: "重复同ID", trader_slug: "btr-driver" }],
      },
      {
        type: "taskStatus",
        status: ["complete"],
        tasks: [{ id: "", name: "Mystery Task" }],
      },
      {
        type: "taskStatus",
        status: ["complete"],
        tasks: [{ id: "", name: "  mystery   task  " }],
      },
      {
        type: "taskStatus",
        status: ["fail"],
        tasks: [{ id: "", name: "Mystery Task" }],
      },
    ]);
    const en = collectRaidPrepFailChips([
      {
        type: "taskStatus",
        status: ["complete"],
        tasks: [{ id: "price1", name: "The Price of Independence", trader_slug: "btr-driver" }],
      },
      {
        type: "taskStatus",
        status: ["complete"],
        tasks: [{ id: "price2", name: "The Price of Independence", trader_slug: "btr-driver" }],
      },
      {
        type: "taskStatus",
        status: ["complete"],
        tasks: [{ id: "PRICE1", name: "Duplicate Same ID", trader_slug: "btr-driver" }],
      },
      {
        type: "taskStatus",
        status: ["complete"],
        tasks: [{ id: "", name: "Mystery Task" }],
      },
      {
        type: "taskStatus",
        status: ["fail"],
        tasks: [{ id: "", name: "Mystery Task" }],
      },
    ]);
    expect(zh[0]?.tasks?.map((t) => t.id)).toEqual(["price1", "price2", "", ""]);
    expect(en[0]?.tasks?.map((t) => t.id)).toEqual(zh[0]?.tasks?.map((t) => t.id));
  });
});
