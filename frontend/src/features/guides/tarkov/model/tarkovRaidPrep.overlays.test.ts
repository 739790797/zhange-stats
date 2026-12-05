import { describe, expect, it } from "vitest";
import {
  buildRaidPrepOverlays,
  filterRaidPrepOverlaysForViewer,
  filterRaidPrepOverlaysForSelection,
  raidPrepObjectiveStepText,
  clusterRaidPrepOverlayLabels,
  colorForTaskIndex,
  collectRaidPrepTaskKeys,
  placeRaidPrepListHint,
  collectRaidPrepTaskObjectives,
  formatRaidPrepKeyNeedLine,
  resolveRaidPrepLocatePoints,
  raidPrepTaskCanLocate,
  type RaidPrepTaskLike,
  type TarkovRaidPrepOverlay,
} from "./tarkovRaidPrep";

describe("buildRaidPrepOverlays", () => {
  const task: RaidPrepTaskLike = {
    id: "t1",
    name: "Debut",
    trader_slug: "prapor",
    needed_keys: [
      {
        map: { slug: "customs" },
        keys: [{ name: "Dorm 114" }],
      },
    ],
    objectives: [
      {
        id: "o-visit",
        type: "visit",
        description: "go to dorms",
        zone_names: ["Dorms"],
        zones: [
          {
            id: "z1",
            map_slug: "customs",
            x: 1,
            z: 2,
            outline: [
              { x: 0, z: 0 },
              { x: 4, z: 0 },
              { x: 4, z: 4 },
            ],
          },
          {
            id: "z-other",
            map_slug: "streets",
            x: 9,
            z: 9,
          },
        ],
      },
      {
        id: "o-find",
        type: "findQuestItem",
        description: "hdd",
        possible_locations: [
          {
            map_slug: "customs",
            positions: [{ x: 10, z: 20 }],
          },
        ],
      },
    ],
  };

  it("keeps only the selected map markers", () => {
    const overlays = buildRaidPrepOverlays([task], "customs");
    expect(overlays).toHaveLength(2);
    expect(overlays[0]).toMatchObject({
      kind: "zone",
      title: "Debut（第1处）",
      traderSlug: "prapor",
      keyNames: [],
      showNoKey: false,
      optional: false,
      outline: [
        { x: 0, z: 0 },
        { x: 4, z: 0 },
        { x: 4, z: 4 },
      ],
      points: [{ x: 1, z: 2 }],
    });
    expect(overlays[1]).toMatchObject({
      kind: "spawn",
      title: "Debut（第2处）",
      keyNames: [],
      showNoKey: false,
      optional: false,
      points: [{ x: 10, z: 20 }],
    });
    expect(overlays[0].color).toBe(colorForTaskIndex(0));
  });

  it("does not hang task-level keys on a point whose objective has none", () => {
    const mixed: RaidPrepTaskLike = {
      id: "t-mix",
      name: "逃跑",
      needed_keys: [
        {
          map: { slug: "customs" },
          keys: [{ name: "Dorm 114" }],
        },
      ],
      objectives: [
        {
          id: "o-open",
          type: "visit",
          description: "open 114",
          required_keys: [[{ name: "Dorm 114" }]],
          zones: [{ id: "z-114", map_slug: "customs", x: 1, z: 1 }],
        },
        {
          id: "o-visit",
          type: "visit",
          description: "reach the yard",
          zones: [{ id: "z-yard", map_slug: "customs", x: 40, z: 40 }],
        },
      ],
    };
    const overlays = buildRaidPrepOverlays([mixed], "customs");
    expect(overlays.map((row) => row.title)).toEqual(["逃跑（第1处）", "逃跑（第2处）"]);
    expect(overlays[0]).toMatchObject({
      keyNames: ["Dorm 114"],
      showNoKey: false,
    });
    expect(overlays[1]).toMatchObject({
      keyNames: [],
      showNoKey: true,
    });
  });

  it("formats a needed-key line without doubling 钥匙", () => {
    expect(formatRaidPrepKeyNeedLine(["Dorm 114"])).toBe("需要Dorm 114钥匙");
    expect(formatRaidPrepKeyNeedLine(["TerraGroup 会议室钥匙"])).toBe("需要TerraGroup 会议室钥匙");
    expect(formatRaidPrepKeyNeedLine(["宿舍114", "RB-OB钥匙"])).toBe("需要宿舍114钥匙、RB-OB钥匙");
    expect(formatRaidPrepKeyNeedLine([])).toBe("");
  });

  it("keeps original handover text and attaches item refs", () => {
    const chem: RaidPrepTaskLike = {
      id: "chemical-part-1",
      objectives: [
        {
          id: "give-info",
          type: "giveQuestItem",
          description: "上交信息",
          items: [
            {
              id: "folder",
              name: "0013号保险文件夹",
              icon_link: "https://assets.tarkov.dev/folder-icon.webp",
            },
          ],
        },
        {
          id: "give-key",
          type: "giveItem",
          description: "上交物品",
          items: [{ id: "k220", name: "宿舍220房间钥匙" }],
        },
        {
          id: "named",
          type: "giveItem",
          description: "上交在战局中找到的警棍",
          items: [{ id: "baton", name: "警棍" }],
        },
      ],
    };
    const rows = collectRaidPrepTaskObjectives(chem, "customs");
    expect(rows.map((row) => row.text)).toEqual(["上交信息", "上交物品", "上交在战局中找到的警棍"]);
    expect(rows.map((row) => row.items)).toEqual([
      [
        {
          id: "folder",
          name: "0013号保险文件夹",
          icon_link: "https://assets.tarkov.dev/folder-icon.webp",
          count: 1,
        },
      ],
      [
        {
          id: "k220",
          name: "宿舍220房间钥匙",
          icon_link: "",
          count: 1,
        },
      ],
      [{ id: "baton", name: "警棍", icon_link: "", count: 1 }],
    ]);
  });

  it("still attaches the item under a named handover", () => {
    const chem3: RaidPrepTaskLike = {
      id: "chemical-part-3",
      objectives: [
        {
          id: "give",
          type: "giveItem",
          description: "上交装有化学品的注射器",
          items: [{ id: "syringe", name: "化学品注射器" }],
        },
      ],
    };
    const row = collectRaidPrepTaskObjectives(chem3, "factory")[0];
    expect(row?.text).toBe("上交装有化学品的注射器");
    expect(row?.items).toEqual([{ id: "syringe", name: "化学品注射器", icon_link: "", count: 1 }]);
  });

  it("does not hang chips on plant steps", () => {
    const meme: RaidPrepTaskLike = {
      id: "is-this-a-reference",
      objectives: [
        {
          id: "cam",
          type: "plantItem",
          description: "在塔科夫街区被铁丝网缠绕的尸体处安装WI-FI摄像头",
          items: [{ id: "wifi", name: "WIFI摄像头" }],
        },
      ],
    };
    const row = collectRaidPrepTaskObjectives(meme, "streets")[0];
    expect(row?.text).toBe("在塔科夫街区被铁丝网缠绕的尸体处安装WI-FI摄像头");
    expect(row?.items).toEqual([]);
  });

  it("does not expand any-of category handovers into item chips", () => {
    const rows = collectRaidPrepTaskObjectives(
      {
        id: "debut",
        objectives: [
          {
            id: "meds",
            type: "giveItem",
            description: "上交任意在战局中找到的医疗物品",
            items: [
              { id: "a", name: "绷带" },
              { id: "b", name: "夹板" },
              { id: "c", name: "止痛药" },
              { id: "d", name: "AI-2" },
            ],
          },
        ],
      },
      "customs",
    );
    expect(rows[0]?.text).toBe("上交任意在战局中找到的医疗物品");
    expect(rows[0]?.items).toEqual([]);
  });

  it("still expands generic 上交物品 when the candidates are a short OR list", () => {
    const rows = collectRaidPrepTaskObjectives(
      {
        id: "first-in-first-out",
        objectives: [
          {
            id: "kits",
            type: "giveItem",
            description: "上交物品",
            items: [
              { id: "a", name: "车载急救包" },
              { id: "b", name: "AI-2急救组合" },
              { id: "c", name: "Salewa急救包" },
              { id: "d", name: "IFAK单兵急救包" },
            ],
          },
        ],
      },
      "customs",
    );
    expect(rows[0]?.items?.map((item) => item.name)).toEqual([
      "车载急救包",
      "AI-2急救组合",
      "Salewa急救包",
      "IFAK单兵急救包",
    ]);
  });

  it("does not hang chips on gunsmith, sell-any, marker, plant, or named long lists", () => {
    const rows = collectRaidPrepTaskObjectives(
      {
        id: "mixed",
        objectives: [
          {
            id: "gun",
            type: "buildWeapon",
            description: "按照要求改装M4A1",
            items: [{ id: "m4", name: "柯尔特 M4A1 5.56x45 卡宾枪" }],
          },
          {
            id: "sell",
            type: "sellItem",
            description: "卖任何物品给Prapor",
            items: [
              { id: "a", name: "螺栓" },
              { id: "b", name: "螺母" },
              { id: "c", name: "垫圈" },
              { id: "d", name: "钉子" },
            ],
          },
          {
            id: "mark",
            type: "mark",
            description: "使用MS2000指示器标记钓鱼桌",
            items: [{ id: "ms", name: "MS2000指示器" }],
          },
          {
            id: "plant",
            type: "plantQuestItem",
            description: "将该装置藏匿在森林的指定位置",
            items: [{ id: "kosa", name: "KOSA 无人机电子干扰设备" }],
          },
          {
            id: "drinks",
            type: "giveItem",
            description: "上交战局中找到的物品：饮料",
            items: [
              { id: "a", name: "苹果汁" },
              { id: "b", name: "西柚汁" },
              { id: "c", name: "Vita果汁" },
              { id: "d", name: "纯净水" },
            ],
          },
        ],
      },
      "customs",
    );
    expect(rows.map((row) => [row.text, row.items])).toEqual([
      ["按照要求改装M4A1", []],
      ["卖任何物品给Prapor", []],
      ["使用MS2000指示器标记钓鱼桌", []],
      ["将该装置藏匿在森林的指定位置", []],
      ["上交战局中找到的物品：饮料", []],
    ]);
  });

  it("uses the objective description without a type prefix", () => {
    expect(
      raidPrepObjectiveStepText({
        type: "mark",
        description: "在海岸线找到第二处交易现场，并使用MS2000指示器标记",
      }),
    ).toBe("在海岸线找到第二处交易现场，并使用MS2000指示器标记");
    expect(raidPrepObjectiveStepText({ type: "mark" })).toBe("标记");
    expect(
      raidPrepObjectiveStepText({
        type: "visit",
        description: "探路",
        optional: true,
      }),
    ).toBe("探路（可选）");
    expect(
      raidPrepObjectiveStepText({
        type: "shoot",
        description: "在塔科夫街区使用 12 号霰弹枪爆头击杀任意敌对目标",
        count: 15,
      }),
    ).toBe("在塔科夫街区使用 12 号霰弹枪爆头击杀任意敌对目标 ×15");
    expect(
      raidPrepObjectiveStepText({
        type: "shoot",
        description: "找到并消灭Kollontay",
        count: 1,
      }),
    ).toBe("找到并消灭Kollontay");
    expect(
      raidPrepObjectiveStepText({
        type: "shoot",
        description: "击杀 Scav",
        count: 10,
        optional: true,
      }),
    ).toBe("击杀 Scav ×10（可选）");
  });

  it("places a task-list hint left of the sidebar and keeps it in the viewport", () => {
    const box = placeRaidPrepListHint({
      viewW: 1200,
      viewH: 800,
      boxW: 320,
      boxH: 180,
      edgeRight: 900,
      triggerTop: 120,
    });
    expect(box.left + 320).toBeLessThanOrEqual(900 - 8);
    expect(box.left).toBeGreaterThanOrEqual(8);
    expect(box.top).toBeGreaterThanOrEqual(8);
    expect(box.top + 180).toBeLessThanOrEqual(800 - 8);
    expect(box.maxWidth).toBeLessThanOrEqual(1200 - 16);
    expect(box.maxHeight).toBeLessThanOrEqual(800 - 16);
  });

  it("shifts a tall task-list hint up so it does not leave the viewport", () => {
    const box = placeRaidPrepListHint({
      viewW: 800,
      viewH: 600,
      boxW: 240,
      boxH: 420,
      edgeRight: 620,
      triggerTop: 480,
    });
    expect(box.top).toBeGreaterThanOrEqual(8);
    expect(box.top + 420).toBeLessThanOrEqual(600 - 8);
    expect(box.left + 240).toBeLessThanOrEqual(620 - 8);
  });

  it("clamps a huge task-list hint so it never creates overflow", () => {
    const box = placeRaidPrepListHint({
      viewW: 400,
      viewH: 300,
      boxW: 900,
      boxH: 800,
      edgeRight: 80,
      triggerTop: 20,
    });
    expect(box.left).toBeGreaterThanOrEqual(8);
    expect(box.top).toBeGreaterThanOrEqual(8);
    expect(box.left + box.maxWidth).toBeLessThanOrEqual(400);
    expect(box.top + box.maxHeight).toBeLessThanOrEqual(300);
  });

  it("highlights the hovered location among all map steps", () => {
    const task: RaidPrepTaskLike = {
      id: "anesthesia",
      name: "麻醉",
      objectives: [
        {
          id: "o-1",
          type: "mark",
          description: "在海岸线找到第一处交易现场，并使用MS2000指示器标记",
          zones: [{ id: "z1", map_slug: "shoreline", x: 1, z: 1 }],
        },
        {
          id: "o-2",
          type: "mark",
          description: "在海岸线找到第二处交易现场，并使用MS2000指示器标记",
          zones: [{ id: "z2", map_slug: "shoreline", x: 80, z: 90 }],
        },
      ],
    };
    const overlays = buildRaidPrepOverlays([task], "shoreline");
    expect(overlays.map((row) => row.subtitle)).toEqual([
      "在海岸线找到第一处交易现场，并使用MS2000指示器标记",
      "在海岸线找到第二处交易现场，并使用MS2000指示器标记",
    ]);
    expect(overlays[1]!.steps.filter((step) => step.active).map((step) => step.text)).toEqual([
      "在海岸线找到第二处交易现场，并使用MS2000指示器标记",
    ]);
  });

  it("leaves a single-point task unnumbered", () => {
    const overlays = buildRaidPrepOverlays(
      [
        {
          id: "t-one",
          name: "Debut",
          objectives: [
            {
              id: "o-visit",
              type: "visit",
              zones: [{ id: "z1", map_slug: "customs", x: 1, z: 2 }],
            },
          ],
        },
      ],
      "customs",
    );
    expect(overlays).toHaveLength(1);
    expect(overlays[0].title).toBe("Debut");
  });

  it("does not glue a point index onto a name that already ends with -2", () => {
    const overlays = buildRaidPrepOverlays(
      [
        {
          id: "wet-2",
          name: "湿活-2",
          objectives: [
            {
              id: "o-visit",
              type: "visit",
              zones: [
                { id: "z1", map_slug: "customs", x: 1, z: 1 },
                { id: "z2", map_slug: "customs", x: 2, z: 2 },
                { id: "z3", map_slug: "customs", x: 3, z: 3 },
                { id: "z4", map_slug: "customs", x: 4, z: 4 },
              ],
            },
          ],
        },
      ],
      "customs",
    );
    expect(overlays.map((row) => row.title)).toEqual([
      "湿活-2（第1处）",
      "湿活-2（第2处）",
      "湿活-2（第3处）",
      "湿活-2（第4处）",
    ]);
  });

  it("drops duplicate copies of the same zone so steps are not repeated", () => {
    const truck1 = {
      id: "place_n1",
      map_slug: "shoreline",
      x: -234.49,
      z: -164.42,
    };
    const truck2 = {
      id: "place_n2",
      map_slug: "shoreline",
      x: -596.26,
      z: 475.53,
    };
    const task: RaidPrepTaskLike = {
      id: "humanitarian-supplies",
      name: "人道主义援助",
      objectives: [
        {
          id: "o-mark-1",
          type: "mark",
          description: "使用MS2000指示器标记第一辆UN卡车",
          zones: [truck1, truck1],
        },
        {
          id: "o-visit-1",
          type: "visit",
          description: "在海岸线找到第一辆装有UN失货货物的卡车",
          optional: true,
          zones: [truck1, truck1],
        },
        {
          id: "o-mark-2",
          type: "mark",
          description: "使用MS2000指示器标记第二辆UN卡车",
          zones: [truck2, truck2],
        },
        {
          id: "o-visit-2",
          type: "visit",
          description: "在海岸线找到第二辆装有UN失货货物的卡车",
          optional: true,
          zones: [truck2, truck2],
        },
      ],
    };
    const overlays = buildRaidPrepOverlays([task], "shoreline");
    expect(overlays).toHaveLength(4);
    expect(overlays.map((row) => [row.title, row.optional, row.subtitle])).toEqual([
      ["人道主义援助（第1处）", false, "使用MS2000指示器标记第一辆UN卡车"],
      ["人道主义援助（第2处）", true, "在海岸线找到第一辆装有UN失货货物的卡车（可选）"],
      ["人道主义援助（第3处）", false, "使用MS2000指示器标记第二辆UN卡车"],
      ["人道主义援助（第4处）", true, "在海岸线找到第二辆装有UN失货货物的卡车（可选）"],
    ]);
    expect(overlays[2]!.steps.map((step) => [step.active, step.text])).toEqual([
      [false, "使用MS2000指示器标记第一辆UN卡车"],
      [false, "在海岸线找到第一辆装有UN失货货物的卡车（可选）"],
      [true, "使用MS2000指示器标记第二辆UN卡车"],
      [false, "在海岸线找到第二辆装有UN失货货物的卡车（可选）"],
    ]);
    const labels = clusterRaidPrepOverlayLabels(overlays);
    const atFirst = labels.find((row) => Math.round(row.x) === -234);
    expect(atFirst?.items.map((item) => item.subtitle)).toEqual([
      expect.stringContaining("第一辆UN卡车"),
      expect.stringContaining("第一辆装有UN"),
    ]);
    expect(resolveRaidPrepLocatePoints(task, "shoreline")).toEqual([
      { x: -234.49, z: -164.42 },
      { x: -596.26, z: 475.53 },
    ]);
  });

  it("marks optional objectives and prefers their required_keys", () => {
    const optionalTask: RaidPrepTaskLike = {
      id: "t-opt",
      name: "Shortage",
      trader_slug: "therapist",
      needed_keys: [
        {
          map: { slug: "customs" },
          keys: [{ name: "Task-level key" }],
        },
      ],
      objectives: [
        {
          id: "o-opt",
          type: "visit",
          description: "find ambulance",
          optional: true,
          required_keys: [[{ name: "Dorm 114" }]],
          zones: [
            {
              id: "z-amb",
              map_slug: "customs",
              x: 5,
              z: 5,
            },
          ],
        },
      ],
    };
    const overlays = buildRaidPrepOverlays([optionalTask], "customs");
    expect(overlays).toHaveLength(1);
    expect(overlays[0]).toMatchObject({
      optional: true,
      keyNames: ["Dorm 114"],
      subtitle: expect.stringContaining("find ambulance"),
    });
  });

  it("hides skipped objectives on the viewer's map and drops them from remaining keys", () => {
    const mixed: RaidPrepTaskLike = {
      id: "t-storage",
      name: "备储专家",
      needed_keys: [
        {
          map: { slug: "customs" },
          keys: [{ id: "rb-ob", name: "RB-OB钥匙" }],
        },
      ],
      objectives: [
        {
          id: "o-key",
          type: "visit",
          description: "检查兵营东楼黑",
          required_keys: [[{ id: "rb-ob", name: "RB-OB钥匙" }]],
          zones: [{ id: "z-east", map_slug: "customs", x: 1, z: 1 }],
        },
        {
          id: "o-free",
          type: "visit",
          description: "检查兵营南楼白",
          zones: [{ id: "z-south", map_slug: "customs", x: 40, z: 40 }],
        },
      ],
    };
    const overlays = buildRaidPrepOverlays([mixed], "customs");
    expect(overlays).toHaveLength(2);
    expect(overlays.map((row) => row.subtitle)).toEqual(["检查兵营东楼黑", "检查兵营南楼白"]);
    expect(overlays.map((row) => row.objectiveId)).toEqual(["o-key", "o-free"]);
    expect(
      filterRaidPrepOverlaysForViewer(overlays, new Map([["t-storage", new Set(["o-key"])]])).map(
        (row) => row.subtitle,
      ),
    ).toEqual(["检查兵营南楼白"]);
    expect(
      filterRaidPrepOverlaysForViewer(overlays, new Map([["t-storage", new Set(["o-free"])]])).map(
        (row) => row.subtitle,
      ),
    ).toEqual(["检查兵营东楼黑"]);
    expect(filterRaidPrepOverlaysForViewer(overlays, new Map())).toHaveLength(2);
    expect(collectRaidPrepTaskKeys(mixed, "customs", new Set(["o-key"]))).toEqual([]);
    expect(
      collectRaidPrepTaskKeys(mixed, "customs", new Set(["o-free"])).map((item) => item.name),
    ).toEqual(["RB-OB钥匙"]);
    expect(resolveRaidPrepLocatePoints(mixed, "customs", new Set(["o-key"]))).toEqual([
      { x: 40, z: 40 },
    ]);
    expect(raidPrepTaskCanLocate(mixed, "customs")).toBe(true);
    expect(raidPrepTaskCanLocate(mixed, "customs", new Set(["o-key"]))).toBe(true);
    expect(raidPrepTaskCanLocate(mixed, "customs", new Set(["o-key", "o-free"]))).toBe(false);
    expect(raidPrepTaskCanLocate(mixed, "customs", undefined, { taskDone: true })).toBe(false);
    expect(raidPrepTaskCanLocate(mixed, "woods")).toBe(false);
  });

  it("keeps locate before geometry hydrates, hides after this-map steps are done", () => {
    const stub: RaidPrepTaskLike = {
      id: "t-stub",
      name: "Stub",
      objectives: [
        {
          id: "o1",
          type: "visit",
          description: "去检查",
          maps: [{ slug: "customs", name: "海关" }],
        },
      ],
    };
    expect(
      raidPrepTaskCanLocate(stub, "customs", undefined, {
        hasMapMarkers: true,
      }),
    ).toBe(true);
    expect(
      raidPrepTaskCanLocate(stub, "customs", new Set(["o1"]), {
        hasMapMarkers: true,
      }),
    ).toBe(false);
    expect(
      raidPrepTaskCanLocate(stub, "customs", undefined, {
        hasMapMarkers: false,
      }),
    ).toBe(false);
  });
});

describe("filterRaidPrepOverlaysForSelection", () => {
  const wealth: RaidPrepTaskLike = {
    id: "wealth",
    name: "财不外露",
    objectives: [
      {
        id: "o-key",
        type: "visit",
        description: "进入办公室",
        zones: [{ id: "z-office", map_slug: "streets", x: 1, z: 1 }],
      },
    ],
  };
  const people = new Map([
    [
      "wealth",
      [
        { name: "我", userId: 1 },
        { name: "队友", userId: 2 },
      ],
    ],
  ]);

  it("keeps a point when a selected teammate has not finished it", () => {
    const overlays = buildRaidPrepOverlays([wealth], "streets");
    const shown = filterRaidPrepOverlaysForSelection(overlays, {
      selectedKeys: new Set(["id:2"]),
      participantsByTask: people,
      selfUserId: 1,
      objectiveDones: [{ task_id: "wealth", objective_id: "o-key", user_id: 1 }],
      skippedByTask: new Map([["wealth", new Set(["o-key"])]]),
    });
    expect(shown.map((row) => row.objectiveId)).toEqual(["o-key"]);
    expect(shown.map((row) => Boolean(row.done))).toEqual([true]);
    expect(shown[0]?.neededBy).toEqual([{ name: "队友", userId: 2 }]);
  });

  it("hides a finished point from the viewer's own selection", () => {
    const overlays = buildRaidPrepOverlays([wealth], "streets");
    const shown = filterRaidPrepOverlaysForSelection(overlays, {
      selectedKeys: new Set(["id:1"]),
      participantsByTask: people,
      selfUserId: 1,
      skippedByTask: new Map([["wealth", new Set(["o-key"])]]),
    });
    expect(shown).toEqual([]);
  });

  it("hides a point after every selected person finished it", () => {
    const overlays = buildRaidPrepOverlays([wealth], "streets");
    const shown = filterRaidPrepOverlaysForSelection(overlays, {
      selectedKeys: new Set(["id:1", "id:2"]),
      participantsByTask: people,
      selfUserId: 1,
      objectiveDones: [
        { task_id: "wealth", objective_id: "o-key", user_id: 1 },
        { task_id: "wealth", objective_id: "o-key", user_id: 2 },
      ],
      skippedByTask: new Map([["wealth", new Set(["o-key"])]]),
    });
    expect(shown).toEqual([]);
  });

  it("keeps a point when viewing others who have not finished it", () => {
    const overlays = buildRaidPrepOverlays([wealth], "streets");
    const shown = filterRaidPrepOverlaysForSelection(overlays, {
      selectedKeys: new Set(["id:1", "id:2"]),
      participantsByTask: people,
      selfUserId: 1,
      skippedByTask: new Map([["wealth", new Set(["o-key"])]]),
    });
    expect(shown.map((row) => [row.objectiveId, Boolean(row.done)])).toEqual([["o-key", true]]);
    expect(shown[0]?.neededBy).toEqual([{ name: "队友", userId: 2 }]);
  });

  it("does not mark a point as help when the viewer still needs it", () => {
    const overlays = buildRaidPrepOverlays([wealth], "streets");
    const shown = filterRaidPrepOverlaysForSelection(overlays, {
      selectedKeys: new Set(["id:1", "id:2"]),
      participantsByTask: people,
      selfUserId: 1,
    });
    expect(shown.map((row) => [row.objectiveId, Boolean(row.done)])).toEqual([["o-key", false]]);
    expect(shown[0]?.neededBy?.map((person) => person.userId)).toEqual([1, 2]);
  });

  it("hides a teammate's finished point even if the viewer has not done it", () => {
    const overlays = buildRaidPrepOverlays([wealth], "streets");
    const shown = filterRaidPrepOverlaysForSelection(overlays, {
      selectedKeys: new Set(["id:2"]),
      participantsByTask: people,
      selfUserId: 1,
      objectiveDones: [{ task_id: "wealth", objective_id: "o-key", user_id: 2 }],
    });
    expect(shown).toEqual([]);
  });

  it("falls back to viewer skip when selectedKeys is null", () => {
    const overlays = buildRaidPrepOverlays([wealth], "streets");
    const hidden = filterRaidPrepOverlaysForSelection(overlays, {
      selectedKeys: null,
      skippedByTask: new Map([["wealth", new Set(["o-key"])]]),
    });
    expect(hidden).toEqual([]);
    const all = filterRaidPrepOverlaysForSelection(overlays, {
      selectedKeys: null,
    });
    expect(all).toHaveLength(overlays.length);
  });
});

describe("clusterRaidPrepOverlayLabels", () => {
  const pink = "#f0a3c2";
  const blue = "#6cb6ff";

  function overlay(
    title: string,
    points: Array<{ x: number; z: number }>,
    extras: Partial<TarkovRaidPrepOverlay> = {},
  ): TarkovRaidPrepOverlay {
    const { height, ...rest } = extras;
    return {
      key: title,
      taskId: rest.taskId || rest.key || title,
      kind: "spawn",
      color: pink,
      title,
      subtitle: "",
      steps: [],
      traderSlug: "",
      keyNames: [],
      showNoKey: false,
      optional: false,
      objectiveId: "",
      outline: [],
      points,
      ...rest,
      height: height ?? null,
    };
  }

  it("merges nearby points of the same task into one label at the centroid", () => {
    const labels = clusterRaidPrepOverlayLabels(
      [
        overlay("半路杀人", [
          { x: 100, z: 200 },
          { x: 104, z: 201 },
          { x: 102, z: 197 },
          { x: 98, z: 199 },
        ]),
      ],
      36,
    );
    expect(labels).toHaveLength(1);
    expect(labels[0].items).toEqual([
      {
        taskId: "半路杀人",
        title: "半路杀人",
        color: pink,
        traderSlug: "",
        subtitle: "",
        keyNames: [],
        showNoKey: false,
        count: 4,
        optional: false,
        height: null,
      },
    ]);
    expect(labels[0].x).toBe(100);
    expect(labels[0].z).toBe(200);
  });

  it("keeps a help mark on clustered labels", () => {
    const labels = clusterRaidPrepOverlayLabels([
      overlay("湿活", [{ x: 1, z: 1 }], { done: true }),
    ]);
    expect(labels[0]?.items[0]?.done).toBe(true);
  });

  it("keeps far-apart locations of the same task as separate labels", () => {
    const labels = clusterRaidPrepOverlayLabels(
      [
        overlay("Debut", [
          { x: 0, z: 0 },
          { x: 200, z: 0 },
        ]),
      ],
      36,
    );
    expect(labels).toHaveLength(2);
    expect(labels.map((row) => row.x).sort((a, b) => a - b)).toEqual([0, 200]);
  });

  it("stacks different task names that sit on the same cluster", () => {
    const labels = clusterRaidPrepOverlayLabels(
      [
        overlay("半路杀人", [{ x: 10, z: 10 }], { taskId: "t-ambush" }),
        overlay(" Debut ", [{ x: 12, z: 11 }], {
          color: blue,
          key: "debut",
          taskId: "t-debut",
        }),
      ],
      36,
    );
    expect(labels).toHaveLength(1);
    expect(labels[0].items.map((item) => item.title)).toEqual(["半路杀人", "Debut"]);
    expect(labels[0].items[1].color).toBe(blue);
  });

  it("places a zone label on the zone center, not every outline vertex", () => {
    const labels = clusterRaidPrepOverlayLabels([
      {
        key: "zone",
        taskId: "t-debut",
        kind: "zone",
        color: blue,
        title: "Debut",
        subtitle: "",
        steps: [],
        traderSlug: "",
        keyNames: [],
        showNoKey: false,
        optional: false,
        objectiveId: "o-visit",
        outline: [
          { x: 0, z: 0 },
          { x: 40, z: 0 },
          { x: 40, z: 40 },
        ],
        points: [{ x: 12, z: 8 }],
        height: null,
      },
    ]);
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({ x: 12, z: 8 });
    expect(labels[0].items).toEqual([
      {
        taskId: "t-debut",
        title: "Debut",
        color: blue,
        traderSlug: "",
        subtitle: "",
        keyNames: [],
        showNoKey: false,
        count: 1,
        optional: false,
        height: null,
      },
    ]);
  });

  it("keeps optional labels separate from required ones of the same task", () => {
    const labels = clusterRaidPrepOverlayLabels([
      overlay("Shortage", [{ x: 1, z: 1 }], { taskId: "t-shortage" }),
      overlay("Shortage", [{ x: 2, z: 2 }], {
        key: "opt",
        taskId: "t-shortage",
        optional: true,
      }),
    ]);
    expect(labels).toHaveLength(1);
    expect(labels[0].items).toEqual([
      {
        taskId: "t-shortage",
        title: "Shortage",
        color: pink,
        traderSlug: "",
        subtitle: "",
        keyNames: [],
        showNoKey: false,
        count: 1,
        optional: false,
        height: null,
      },
      {
        taskId: "t-shortage",
        title: "Shortage",
        color: pink,
        traderSlug: "",
        subtitle: "",
        keyNames: [],
        showNoKey: false,
        count: 1,
        optional: true,
        height: null,
      },
    ]);
  });

  it("stacks numbered points of the same task instead of merging them", () => {
    const labels = clusterRaidPrepOverlayLabels(
      [
        overlay("逃跑（第1处）", [{ x: 10, z: 10 }], {
          taskId: "t-run",
          keyNames: ["Dorm 114"],
        }),
        overlay("逃跑（第2处）", [{ x: 12, z: 11 }], {
          taskId: "t-run",
          key: "run-2",
          showNoKey: true,
        }),
      ],
      36,
    );
    expect(labels).toHaveLength(1);
    expect(labels[0].items.map((item) => item.title)).toEqual(["逃跑（第1处）", "逃跑（第2处）"]);
    expect(labels[0].items[0]).toMatchObject({
      keyNames: ["Dorm 114"],
      showNoKey: false,
    });
    expect(labels[0].items[1]).toMatchObject({
      keyNames: [],
      showNoKey: true,
    });
  });

  it("keeps the trader slug on clustered labels", () => {
    const labels = clusterRaidPrepOverlayLabels([
      overlay("半路杀人", [{ x: 1, z: 1 }], {
        taskId: "t-ambush",
        traderSlug: "prapor",
      }),
      overlay("Debut", [{ x: 2, z: 2 }], {
        color: blue,
        key: "debut",
        taskId: "t-debut",
        traderSlug: "therapist",
      }),
    ]);
    expect(labels).toHaveLength(1);
    expect(labels[0].items.map((item) => item.traderSlug)).toEqual(["prapor", "therapist"]);
  });

  it("clusters in projected space so zoomed-out far points can still share a label", () => {
    const labels = clusterRaidPrepOverlayLabels(
      [
        overlay("Debut", [
          { x: 0, z: 0 },
          { x: 200, z: 0 },
        ]),
      ],
      {
        gap: 40,
        project: (point) => ({ x: point.x / 10, z: point.z / 10 }),
      },
    );
    expect(labels).toHaveLength(1);
    expect(labels[0].x).toBe(0);
    expect(labels[0].z).toBe(0);
  });

  it("keeps projected-far points as separate labels", () => {
    const labels = clusterRaidPrepOverlayLabels(
      [
        overlay("Debut", [
          { x: 0, z: 0 },
          { x: 20, z: 0 },
        ]),
      ],
      {
        gap: 40,
        project: (point) => ({ x: point.x * 10, z: point.z * 10 }),
      },
    );
    expect(labels).toHaveLength(2);
  });

  it("skips hex ids that leaked through as task titles", () => {
    expect(
      clusterRaidPrepOverlayLabels([overlay("5a9f913a86f77472bf74a592", [{ x: 1, z: 1 }])]),
    ).toEqual([]);
  });

  it("keeps many far-apart seeds as separate labels", () => {
    const overlays = Array.from({ length: 40 }, (_, index) =>
      overlay(`Task-${index}`, [{ x: index * 400, z: index * 400 }], {
        taskId: `t${index}`,
      }),
    );
    expect(clusterRaidPrepOverlayLabels(overlays, 36)).toHaveLength(40);
  });
});
