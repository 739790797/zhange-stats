import { describe, expect, it } from "vitest";
import { buildLootLooseCategoryIndex, LOOT_LOOSE_MECHANICAL_KEYS_KIND } from "./tarkovMapLootLoose";
import {
  collectSearchHighlightCanvasIds,
  parseQuickSearchTerms,
  searchMapMarkers,
} from "./tarkovMapQuickSearch";
import {
  mapLogLocationToMapId,
  mapLogSceneToMapId,
  logMapLabel,
  logMapHref,
} from "./tarkovGameLogs";
import { mapSlugKeys } from "./tarkovMapSlugs";

describe("tarkov map quick search", () => {
  it("finds places, extracts, locks, bosses, switches, and BTR stops with coordinates", () => {
    const hits = searchMapMarkers("宿舍", {
      places: [
        {
          id: 1,
          kind: "point",
          text: "三层宿舍楼",
          position: [180, 120],
          x: 180,
          z: 120,
          floor: "2nd Floor",
        },
      ],
      locks: [
        {
          id: "l1",
          key_id: "k1",
          key_name: "宿舍314神秘钥匙",
          key_short_name: "314",
          x: 181,
          y: 6,
          z: 122,
          lock_type: "door",
          needs_power: false,
          key_icon: "",
          outline: [],
        },
      ],
      extracts: [
        {
          id: "e1",
          name: "宿舍 V-Ex",
          faction: "共享",
          x: 200,
          y: 0,
          z: 140,
          outline: [],
          switches: [],
          target_map_id: "",
          target_map_slug: "",
          target_map_name: "",
          conditions: "",
        },
      ],
    });
    expect(hits.map((h) => h.kind)).toEqual(["extract", "lock", "place"]);
    expect(hits[0]?.extractKind).toBe("shared");
    expect(hits[2]?.floorName).toBe("2nd Floor");
  });

  it("matches boss by Chinese label or English slug and returns bossId", () => {
    const hits = searchMapMarkers("reshala", {
      bosses: [
        {
          id: "bossBully",
          slug: "reshala",
          name: "Reshala",
          kind: "boss",
          portrait_link: "",
          spawn_chance: 60,
          spawn_chance_label: "60%",
          locations: [{ name: "Dormitory", chance: 0.4, positions: [{ x: 10, y: 2, z: 20 }] }],
          switches: [],
          spawn_triggers: [],
        },
      ],
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      kind: "boss",
      bossId: "bossBully",
      x: 10,
      y: 2,
      z: 20,
    });
  });

  it("maps new maps the-lab-dark and end-of-the-line in game logs and slug groups", () => {
    expect(mapLogLocationToMapId("laboratory_dark")).toBe("the-lab-dark");
    expect(mapLogSceneToMapId("maps/End_of_line.bundle")).toBe("end-of-the-line");
    expect(logMapLabel("the-lab-dark")).toBe("暗室");
    expect(logMapLabel("end-of-the-line")).toBe("末路");
    expect(logMapHref("the-lab-dark")).toBe("/guides/tarkov/maps/the-lab-dark");
    expect(logMapHref("end-of-the-line")).toBe("/guides/tarkov/maps/end-of-the-line");
    expect(mapSlugKeys("laboratory-dark").has("the-lab-dark")).toBe(true);
    expect(mapSlugKeys("eol").has("end-of-the-line")).toBe(true);
  });

  it("supports comma-separated multi-search across loose loot items, containers, and tasks", () => {
    expect(parseQuickSearchTerms("财务文件, LEDX，保险箱")).toEqual(["财务文件", "ledx", "保险箱"]);
    const input = {
      lootLoose: [
        {
          id: "loose-1",
          x: 90,
          y: 2,
          z: -60,
          items: [
            {
              id: "6a31807f17005505b70d5827",
              name: "财务文件（第 1 赛季）",
              short_name: "财务文件",
              icon_link: "",
              types: [],
              handbook_ids: ["6a35427afc3f27b15905a876"],
              count: 1,
            },
          ],
        },
        {
          id: "loose-2",
          x: 10,
          y: 0,
          z: 20,
          items: [
            {
              id: "5c0530ee86f774697952d952",
              name: "LEDX 皮肤透照仪",
              short_name: "LEDX",
              icon_link: "",
              types: [],
              handbook_ids: ["5b47574386f77428ca22b2f3"],
              count: 1,
            },
          ],
        },
      ],
      lootContainers: [
        {
          id: "box-1",
          container_id: "c1",
          name: "保险箱",
          normalized_name: "safe",
          x: 50,
          y: 4,
          z: -10,
        },
      ],
      questOverlays: [
        {
          key: "q-1",
          taskId: "t-golden-swag",
          kind: "zone" as const,
          color: "#e8c36a",
          title: "黄金宝藏",
          subtitle: "在三层宿舍放置打火机",
          steps: [],
          traderSlug: "skier",
          keyNames: [],
          showNoKey: false,
          optional: false,
          objectiveId: "o1",
          outline: [],
          points: [{ x: 180, y: 6, z: 120 }],
          height: { min: 5, max: 7 },
        },
      ],
    };

    const hits = searchMapMarkers("财务文件, LEDX，保险箱, 黄金宝藏", input);
    expect(hits.map((h) => h.kind).sort()).toEqual([
      "container",
      "lootLoose",
      "lootLoose",
      "quest",
    ]);
    const docHit = hits.find((h) => h.label.includes("财务文件"));
    expect(docHit?.looseKind).toBe("doc:6a31807f17005505b70d5827");
    expect(docHit?.subtitle).toContain("赛季文件");
    expect(docHit?.subtitle).toContain("单件刷点");
    expect(docHit?.canvasMarkerId).toBe("loose:loose-1");
    const boxHit = hits.find((h) => h.kind === "container");
    expect(boxHit?.containerKind).toBe("safe");
    const questHit = hits.find((h) => h.kind === "quest");
    expect(questHit?.taskId).toBe("t-golden-swag");

    const canvasIds = collectSearchHighlightCanvasIds("财务文件, 保险箱", input);
    expect(canvasIds).toEqual(new Set(["loose:loose-1", "loot:box-1"]));
  });

  it("returns specific doc:<id> looseKind for mixed season-doc spawns and merges 3rd-level map keys", () => {
    const MAP_KEY_CUSTOMS = "6ae9afa6101e42b73806ad5b";
    const categoryIndex = buildLootLooseCategoryIndex([
      { id: MAP_KEY_CUSTOMS, name: "海关", parent_id: LOOT_LOOSE_MECHANICAL_KEYS_KIND },
      {
        id: LOOT_LOOSE_MECHANICAL_KEYS_KIND,
        name: "机械钥匙",
        parent_id: "5b47574386f77428ca22b342",
      },
    ]);

    const hits = searchMapMarkers("财务文件, 314", {
      lootLooseCategoryIndex: categoryIndex,
      lootLoose: [
        {
          id: "loose-mixed-docs",
          x: 40,
          y: 1,
          z: -20,
          items: [
            {
              id: "6a31807f17005505b70d5827",
              name: "财务文件（第 1 赛季）",
              short_name: "财务 S1",
              icon_link: "",
              types: [],
              handbook_ids: ["6a35427afc3f27b15905a876"],
              count: 1,
            },
            {
              id: "6a3181f178450ec91c0ea1aa",
              name: "项目文件（第 1 赛季）",
              short_name: "项目 S1",
              icon_link: "",
              types: [],
              handbook_ids: ["6a35427afc3f27b15905a876"],
              count: 1,
            },
            {
              id: "poster-1",
              name: "海报",
              short_name: "海报",
              icon_link: "",
              types: [],
              handbook_ids: ["5b47574386f77428ca22b2f4"],
              count: 1,
            },
          ],
        },
        {
          id: "loose-key",
          x: 60,
          y: 1,
          z: -10,
          items: [
            {
              id: "key-314",
              name: "宿舍314神秘钥匙",
              short_name: "314",
              icon_link: "",
              types: ["keys"],
              handbook_ids: [MAP_KEY_CUSTOMS],
              count: 1,
            },
          ],
        },
      ],
    });

    const docHit = hits.find((h) => h.id.startsWith("loose:loose-mixed-docs:"));
    expect(docHit).toMatchObject({
      kind: "lootLoose",
      label: "财务文件（第 1 赛季）",
      looseKind: "doc:6a31807f17005505b70d5827",
    });
    expect(docHit?.subtitle).toContain("赛季文件");
    expect(docHit?.subtitle).toContain("混刷 3 件");

    const keyHit = hits.find((h) => h.id.startsWith("loose:loose-key:"));
    expect(keyHit).toMatchObject({
      kind: "lootLoose",
      looseKind: LOOT_LOOSE_MECHANICAL_KEYS_KIND,
    });
    expect(keyHit?.subtitle).toContain("机械钥匙");
  });

  it("distinguishes ground floor ('') from unspecified floor (undefined), resolves place/marker top-bottom, and supports custom baseFloorName", () => {
    const floorBands = [
      { name: "", min: -5, max: 3 },
      { name: "2nd Floor", min: 3, max: 10 },
    ];
    const hits = searchMapMarkers("商店, 医务, 门锁, 开关", {
      floorBands,
      baseFloorName: "医务室 (0)",
      places: [
        {
          id: 1,
          kind: "point",
          text: "二楼商店",
          position: [10, 20],
          x: 10,
          z: 20,
          top: 8,
          bottom: 4,
        },
        {
          id: 2,
          kind: "point",
          text: "一楼商店",
          position: [12, 22],
          x: 12,
          z: 22,
          top: 2,
          bottom: 0,
        },
        {
          id: 3,
          kind: "point",
          text: "通用商店地标",
          position: [14, 24],
          x: 14,
          z: 24,
        },
      ],
      locks: [
        {
          id: "l-ground",
          key_id: "k1",
          key_name: "底层门锁",
          key_short_name: "底层",
          x: 30,
          z: 40,
          top: 1.5,
          bottom: 0,
          lock_type: "door",
          needs_power: false,
          key_icon: "",
          outline: [],
        },
      ],
      switches: [
        {
          id: "sw-2f",
          name: "二楼电源开关",
          switch_type: "switch",
          activated_by: "",
          activated_by_id: "",
          activates: [],
          x: 50,
          z: 60,
          top: 6,
          bottom: 4,
          outline: [],
        },
      ],
    });

    const shop2f = hits.find((h) => h.label === "二楼商店");
    expect(shop2f?.floorName).toBe("2nd Floor");
    expect(shop2f?.subtitle).toBe("2 层");

    const shopGround = hits.find((h) => h.label === "一楼商店");
    expect(shopGround?.floorName).toBe("");
    expect(shopGround?.subtitle).toBe("医务室 (0)");

    const shopAny = hits.find((h) => h.label === "通用商店地标");
    expect(shopAny?.floorName).toBeUndefined();
    expect(shopAny?.subtitle).toBe("地标");

    const lockGround = hits.find((h) => h.kind === "lock");
    expect(lockGround?.floorName).toBe("");
    expect(lockGround?.subtitle).toContain("医务室 (0)");

    const sw2f = hits.find((h) => h.kind === "switch");
    expect(sw2f?.floorName).toBe("2nd Floor");
    expect(sw2f?.subtitle).toBe("2 层");

    // 无楼层地图时 floorName 应为 undefined，不误判为地面层
    const singleFloorHits = searchMapMarkers("底层门锁", {
      locks: [
        {
          id: "l-single",
          key_id: "k1",
          key_name: "底层门锁",
          key_short_name: "底层",
          x: 30,
          y: 0,
          z: 40,
          lock_type: "door",
          needs_power: false,
          key_icon: "",
          outline: [],
        },
      ],
    });
    expect(singleFloorHits[0]?.floorName).toBeUndefined();
  });

  it("does not match BTR stops on single letters like 'r', 'b', or 't', while matching 'bt'/'btr'", () => {
    const btrStops = [{ id: "btr-1", name: "旧锯木厂", x: 100, y: 1, z: -50 }];
    expect(searchMapMarkers("r", { btrStops })).toEqual([]);
    expect(searchMapMarkers("b", { btrStops })).toEqual([]);
    expect(searchMapMarkers("t", { btrStops })).toEqual([]);
    expect(searchMapMarkers("bt", { btrStops })).toHaveLength(1);
    expect(searchMapMarkers("btr", { btrStops })).toHaveLength(1);
    expect(searchMapMarkers("锯木厂", { btrStops })).toHaveLength(1);
  });
});
