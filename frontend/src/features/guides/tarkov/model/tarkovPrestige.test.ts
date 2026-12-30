import { describe, expect, it } from "vitest";
import type {
  TarkovPrestigeTaskSpecOut,
  TarkovPrestigeTierOut,
} from "@/features/guides/tarkov/api/guidesApi";
import type { HideoutStationSpec } from "./tarkovHideoutProgress";
import {
  aggregatePrestigeKeys,
  aggregatePrestigeTaskItems,
  buildPrestigeTaskClosure,
  classifyPrestigeRewards,
  defaultTargetPrestigeLevel,
  expandPrestigeHideoutNeeds,
  filterTasksByPrestige,
  formatCompactMoney,
  formatTransferRatePct,
  summarizePrestigeConditions,
  tarkovSkillDisplayName,
  taskVisibleForPrestige,
} from "./tarkovPrestige";

describe("taskVisibleForPrestige & filterTasksByPrestige", () => {
  it("keeps normal tasks always visible and shows only next prestige cycle by default", () => {
    const normal = { id: "n1", prestige_cycle: 0 };
    const nb1 = { id: "nb1", prestige_cycle: 1 };
    const nb2 = { id: "nb2", prestige_cycle: 2 };
    const nb3 = {
      id: "nb3",
      prestige_cycle: 0,
      required_prestige: { prestige_level: 2 },
    };

    expect(taskVisibleForPrestige(normal, 0)).toBe(true);
    expect(taskVisibleForPrestige(nb1, 0)).toBe(true);
    expect(taskVisibleForPrestige(nb2, 0)).toBe(false);
    expect(taskVisibleForPrestige(nb3, 2)).toBe(true);
    expect(taskVisibleForPrestige(nb1, 6)).toBe(false);
    expect(taskVisibleForPrestige(nb2, 0, true)).toBe(true);

    const rows = [normal, nb1, nb2, nb3];
    expect(filterTasksByPrestige(rows, 1).map((r) => r.id)).toEqual(["n1", "nb2"]);
    expect(filterTasksByPrestige(rows, 1, false, new Set(["nb1"])).map((r) => r.id)).toEqual([
      "n1",
      "nb1",
      "nb2",
    ]);
    expect(defaultTargetPrestigeLevel(2)).toBe(3);
    expect(defaultTargetPrestigeLevel(6)).toBe(6);
  });
});

describe("prestige closure & aggregations", () => {
  const tier: TarkovPrestigeTierOut = {
    id: "p5",
    prestige_level: 5,
    name: "Prestige 5",
    icon_link: "",
    image_link: "",
    conditions: [
      {
        id: "c1",
        type: "taskStatus",
        description: "",
        optional: false,
        skill_name: "",
        task: {
          id: "collector",
          name: "收藏家",
          slug: "collector",
          trader_id: "t2",
          trader_name: "Fence",
          trader_slug: "fence",
        },
      },
      {
        id: "c2",
        type: "hideoutStation",
        description: "",
        optional: false,
        skill_name: "",
        station: { id: "intel", name: "情报中心", slug: "intel", icon_link: "" },
        station_level: 2,
      },
    ],
  };

  const specs: Record<string, TarkovPrestigeTaskSpecOut> = {
    base_usec: {
      id: "base_usec",
      name: "USEC 前置",
      normalized_name: "base-usec",
      trader_id: "t1",
      trader_slug: "prapor",
      trader_name: "Prapor",
      faction_name: "USEC",
      min_player_level: 1,
      line_hint: "",
      prestige_cycle: 0,
      prereq_ids: [],
      item_objectives: [
        {
          id: "o1",
          type: "findItem",
          description: "找到螺丝",
          count: 2,
          found_in_raid: true,
          items: [{ id: "screw", name: "螺丝", slug: "screw", icon_link: "", types: [] }],
        },
        {
          id: "o2",
          type: "giveItem",
          description: "上交螺丝",
          count: 2,
          found_in_raid: true,
          items: [{ id: "screw", name: "螺丝", slug: "screw", icon_link: "", types: [] }],
        },
        {
          id: "o3",
          type: "giveItem",
          description: "任意玩偶",
          count: 1,
          found_in_raid: true,
          items: [
            { id: "doll_a", name: "玩偶A", slug: "doll-a", icon_link: "", types: [] },
            { id: "doll_b", name: "玩偶B", slug: "doll-b", icon_link: "", types: [] },
          ],
        },
        {
          id: "o4",
          type: "sellItem",
          description: "出售杂物",
          count: 10,
          found_in_raid: false,
          items: [{ id: "junk", name: "杂物", slug: "junk", icon_link: "", types: [] }],
        },
      ],
      needed_keys: [
        {
          map: { id: "m1", slug: "customs", name: "海关", icon_link: "", types: [] },
          keys: [{ id: "key1", name: "宿舍钥匙", slug: "key1", icon_link: "", types: [] }],
        },
      ],
    },
    base_bear: {
      id: "base_bear",
      name: "BEAR 前置",
      normalized_name: "base-bear",
      trader_id: "t1",
      trader_slug: "prapor",
      trader_name: "Prapor",
      faction_name: "BEAR",
      min_player_level: 1,
      line_hint: "",
      prestige_cycle: 0,
      prereq_ids: [],
    },
    collector: {
      id: "collector",
      name: "收藏家",
      normalized_name: "collector",
      trader_id: "t2",
      trader_slug: "fence",
      trader_name: "Fence",
      faction_name: "Any",
      min_player_level: 48,
      line_hint: "",
      prestige_cycle: 0,
      prereq_ids: ["base_usec", "base_bear"],
      item_objectives: [
        {
          id: "co1",
          type: "giveItem",
          description: "上交主播物品1",
          count: 1,
          found_in_raid: true,
          items: [{ id: "streamer_1", name: "主播物品1", slug: "s1", icon_link: "", types: [] }],
        },
        {
          id: "co2",
          type: "giveItem",
          description: "上交主播物品2",
          count: 1,
          found_in_raid: true,
          items: [{ id: "streamer_2", name: "主播物品2", slug: "s2", icon_link: "", types: [] }],
        },
      ],
    },
  };

  it("filters opposite faction, dedupes findItem+giveItem, preserves OR groups, deducts Collector 3x4, and aggregates keys", () => {
    const closure = buildPrestigeTaskClosure(tier, specs, "usec");
    expect(closure.map((t) => t.id)).toEqual(["base_usec", "collector"]);
    expect(closure[1]?.isRoot).toBe(true);

    const items = aggregatePrestigeTaskItems(closure, {
      includeDone: false,
      doneSet: new Set(),
      collectionOwnedIds: new Set(["streamer_1"]),
    });
    expect(items.deductedCount).toBe(1);
    expect(items.singles.map((s) => `${s.item.id}:${s.count}`)).toEqual([
      "screw:2",
      "streamer_2:1",
    ]);
    expect(items.choices).toHaveLength(1);
    expect(items.choices[0]?.items.map((i) => i.id)).toEqual(["doll_a", "doll_b"]);

    const keys = aggregatePrestigeKeys(closure, {
      includeDone: false,
      doneSet: new Set(),
      ownedKeyIds: new Set(),
    });
    expect(keys).toHaveLength(1);
    expect(keys[0]?.id).toBe("key1");
    expect(keys[0]?.owned).toBe(false);
  });

  it("recursively expands hideout prerequisites and computes gap materials and flea cost", () => {
    const stations: HideoutStationSpec[] = [
      {
        id: "intel",
        slug: "intel",
        name: "情报中心",
        levels: [
          {
            level: 1,
            station_requirements: [{ station_id: "gen", level: 1 }],
            item_requirements: [{ id: "folder", name: "情报", count: 1, flea_price: 200_000 }],
          },
          {
            level: 2,
            station_requirements: [{ station_id: "gen", level: 2 }],
            item_requirements: [{ id: "folder", name: "情报", count: 2, flea_price: 200_000 }],
          },
        ],
      },
      {
        id: "gen",
        slug: "generator",
        name: "发电机",
        levels: [
          {
            level: 1,
            item_requirements: [{ id: "spark", name: "火花塞", count: 1, flea_price: 10_000 }],
          },
          {
            level: 2,
            item_requirements: [{ id: "wire", name: "电线", count: 5, flea_price: 10_000 }],
          },
        ],
      },
    ];
    const result = expandPrestigeHideoutNeeds(tier, stations, { intel: 1, gen: 1 }, 1, {
      includeDone: false,
    });
    expect(result.steps.map((s) => `${s.stationId}:${s.fromLevel}->${s.targetLevel}`)).toEqual([
      "intel:1->2",
      "gen:1->2",
    ]);
    expect(result.fleaTotal).toBe(450_000);
  });
});

describe("prestige hero view-model helpers", () => {
  it("formats compact money, transfer rates, and skill labels", () => {
    expect(formatCompactMoney(1_420_000)).toBe("₽1.42M");
    expect(formatCompactMoney(1_500_000)).toBe("₽1.5M");
    expect(formatCompactMoney(25_000, "USD")).toBe("$25K");
    expect(formatCompactMoney(520_000, "EUR")).toBe("€520K");
    expect(formatCompactMoney(9_500)).toBe("₽9,500");
    expect(formatCompactMoney(null)).toBe("—");
    expect(formatTransferRatePct(0.05)).toBe("5%");
    expect(formatTransferRatePct(0.1)).toBe("10%");
    expect(formatTransferRatePct(0)).toBe("0%");
    expect(tarkovSkillDisplayName("Strength")).toBe("力量");
    expect(tarkovSkillDisplayName("Endurance")).toBe("耐力");
    expect(tarkovSkillDisplayName("Charisma")).toBe("魅力");
    expect(tarkovSkillDisplayName("CustomSkill")).toBe("CustomSkill");
  });

  it("filters stub captions, collapses gestures/poses, and caps primary rewards at 7", () => {
    const tier: TarkovPrestigeTierOut = {
      id: "p1",
      prestige_level: 1,
      name: "Prestige 1",
      icon_link: "",
      image_link: "",
      rewards: {
        skill_level_reward: [{ name: "Charisma", level: 1 }],
        items: [
          {
            id: "i1",
            name: "臂带（转生等级1）",
            slug: "armband-1",
            icon_link: "",
            types: ["wearable"],
            count: 1,
          },
          {
            id: "i2",
            name: "What You Seek 海报",
            slug: "poster-1",
            icon_link: "",
            types: ["poster"],
            count: 2,
          },
        ],
        customization: [
          {
            id: "c1",
            slug: "dogtag-1",
            name: "转生 1 级狗牌",
            customization_type: "DogTags",
            image_link: "",
          },
          {
            id: "c2",
            slug: "floor-luxury",
            name: "奢华地砖",
            customization_type: "地板",
            image_link: "",
          },
          {
            id: "c3",
            slug: "rock",
            name: "RockGesture",
            customization_type: "Gestures",
            image_link: "",
          },
          {
            id: "c4",
            slug: "paper",
            name: "PaperGesture",
            customization_type: "Gestures",
            image_link: "",
          },
          {
            id: "c5",
            slug: "pose-flex",
            name: "Hideout/Mannequin/Pose/muscles_flex",
            customization_type: "MannequinPose",
            image_link: "",
          },
          {
            id: "c6",
            slug: "stub",
            name: "UI/Quest/Reward/StubCaption",
            customization_type: "Stub",
            image_link: "",
          },
        ],
      },
    };

    const classified = classifyPrestigeRewards(tier);
    expect(classified.stubCount).toBe(1);
    expect(classified.primary.map((c) => c.label)).toEqual([
      "魅力 +1",
      "臂带（转生等级1）",
      "What You Seek 海报 ×2",
      "转生 1 级狗牌",
      "奢华地砖",
    ]);
    expect(classified.secondary.map((c) => c.label)).toEqual([
      "RockGesture",
      "PaperGesture",
      "假人姿势：muscles_flex",
    ]);
    expect(classified.secondaryToggleLabel).toBe("+3 项姿势/动作");

    const overflowTier: TarkovPrestigeTierOut = {
      id: "overflow",
      prestige_level: 6,
      name: "Prestige 6",
      icon_link: "",
      image_link: "",
      rewards: {
        items: Array.from({ length: 9 }, (_, i) => ({
          id: `item-${i}`,
          name: `物品${i}`,
          slug: `item-${i}`,
          icon_link: "",
          types: [],
          count: 1,
        })),
      },
    };
    const overflowed = classifyPrestigeRewards(overflowTier);
    expect(overflowed.primary).toHaveLength(7);
    expect(overflowed.secondary).toHaveLength(2);
    expect(overflowed.secondaryToggleLabel).toBe("+2 项更多奖励");
  });

  it("summarizes conditions accurately for PvP P1, PvP P2 skills, and minimal PvE P1", () => {
    const pvpP1: TarkovPrestigeTierOut = {
      id: "pvp-1",
      prestige_level: 1,
      name: "Prestige 1",
      icon_link: "",
      image_link: "",
      conditions: [
        {
          id: "lv",
          type: "playerLevel",
          description: "",
          optional: false,
          skill_name: "",
          player_level: 25,
          count: 25,
        },
        {
          id: "tk",
          type: "taskStatus",
          description: "",
          optional: false,
          skill_name: "",
          task: {
            id: "nb1",
            name: "新起点",
            slug: "new-beginning",
            trader_id: "r",
            trader_name: "Ragman",
            trader_slug: "ragman",
          },
        },
        {
          id: "h1",
          type: "hideoutStation",
          description: "",
          optional: false,
          skill_name: "",
          station: { id: "intel", name: "情报中心", slug: "intel", icon_link: "" },
          station_level: 1,
        },
        {
          id: "h2",
          type: "hideoutStation",
          description: "",
          optional: false,
          skill_name: "",
          station: { id: "rest", name: "休息区", slug: "rest", icon_link: "" },
          station_level: 2,
        },
        {
          id: "h3",
          type: "hideoutStation",
          description: "",
          optional: false,
          skill_name: "",
          station: { id: "nutri", name: "营养部", slug: "nutri", icon_link: "" },
          station_level: 2,
        },
        {
          id: "cash",
          type: "haveItem",
          description: "",
          optional: false,
          skill_name: "",
          count: 10_000_000,
          found_in_raid: false,
          items: [
            {
              id: "5449016a4bdc2d6f028b456f",
              name: "卢布",
              slug: "roubles",
              icon_link: "",
              types: [],
            },
          ],
        },
      ],
    };

    const s1 = summarizePrestigeConditions(pvpP1, {
      playerLevel: 28,
      hideoutLevels: { intel: 1, rest: 0, nutri: 0 },
      doneSet: new Set(),
      taskSpecs: {
        nb1: {
          id: "nb1",
          name: "新起点",
          normalized_name: "new-beginning",
          trader_id: "r",
          trader_slug: "ragman",
          trader_name: "Ragman",
          faction_name: "Any",
          min_player_level: 25,
          line_hint: "",
          prestige_cycle: 1,
          prereq_ids: [],
        },
      },
    });
    expect(s1.metCount).toBe(2);
    expect(s1.totalCount).toBe(6);
    expect(s1.percent).toBe(33);
    expect(s1.tasks[0]?.minPlayerLevel).toBe(25);
    expect(s1.haveItems[0]?.isRouble).toBe(true);

    const pveP1: TarkovPrestigeTierOut = {
      id: "pve-1",
      prestige_level: 1,
      name: "声望 1",
      icon_link: "",
      image_link: "",
      conditions: [
        {
          id: "lv",
          type: "playerLevel",
          description: "",
          optional: false,
          skill_name: "",
          player_level: 15,
          count: 15,
        },
        {
          id: "cash",
          type: "haveItem",
          description: "",
          optional: false,
          skill_name: "",
          count: 5_000_000,
          found_in_raid: false,
          items: [
            {
              id: "5449016a4bdc2d6f028b456f",
              name: "卢布",
              slug: "roubles",
              icon_link: "",
              types: [],
            },
          ],
        },
      ],
    };
    const sPve = summarizePrestigeConditions(pveP1, {
      playerLevel: 10,
      hideoutLevels: {},
      doneSet: new Set(),
    });
    expect(sPve.tasks).toHaveLength(0);
    expect(sPve.hideoutStations).toHaveLength(0);
    expect(sPve.skills).toHaveLength(0);
    expect(sPve.totalCount).toBe(2);
    expect(sPve.metCount).toBe(0);

    const pvpP2Skills: TarkovPrestigeTierOut = {
      id: "pvp-2",
      prestige_level: 2,
      name: "Prestige 2",
      icon_link: "",
      image_link: "",
      conditions: [
        {
          id: "sk1",
          type: "skill",
          description: "",
          optional: false,
          skill_name: "Strength",
          skill_level: 10,
        },
        {
          id: "sk2",
          type: "skill",
          description: "",
          optional: false,
          skill_name: "Endurance",
          skill_level: 10,
        },
      ],
    };
    const s2 = summarizePrestigeConditions(pvpP2Skills, {
      playerLevel: 30,
      hideoutLevels: {},
      doneSet: new Set(),
    });
    expect(s2.skills.map((k) => `${k.displayName} Lv.${k.need}`)).toEqual([
      "力量 Lv.10",
      "耐力 Lv.10",
    ]);
  });
});
