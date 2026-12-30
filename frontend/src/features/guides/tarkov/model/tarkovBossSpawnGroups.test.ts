import { describe, expect, it } from "vitest";
import {
  escortChipLabel,
  escortQtyLabel,
  formatEscortComposition,
  groupBossSpawnWaves,
  isSameMobCountVariants,
  locationChipLabel,
  spawnGroupComboNumbers,
  spawnGroupFromApi,
} from "./tarkovBossSpawnGroups";

const pipe = {
  slug: "big-pipe",
  name: "Big Pipe",
  count: 1,
  chance: 1,
};

const bird = {
  slug: "birdeye",
  name: "Birdeye",
  count: 1,
  chance: 1,
};

describe("groupBossSpawnWaves", () => {
  it("merges maps that share the same escort recipe", () => {
    const groups = groupBossSpawnWaves({
      maps: [
        { slug: "customs", name: "海关", spawn_chance: "20%" },
        { slug: "woods", name: "森林", spawn_chance: "20%" },
        { slug: "lighthouse", name: "灯塔", spawn_chance: "20%" },
        { slug: "shoreline", name: "海岸线", spawn_chance: "20%" },
        { slug: "icebreaker", name: "破冰船", spawn_chance: "100%" },
      ],
      spawn_locations: [
        { map: "海关", map_slug: "customs", name: "Dorms", chance: 0.2 },
        { map: "森林", map_slug: "woods", name: "Sawmill", chance: 0.2 },
        { map: "破冰船", map_slug: "icebreaker", name: "Deck", chance: 1 },
      ],
      escorts: [
        { ...pipe, map: "海关", map_slug: "customs" },
        { ...bird, map: "海关", map_slug: "customs" },
        { ...pipe, map: "森林", map_slug: "woods" },
        { ...bird, map: "森林", map_slug: "woods" },
        { ...pipe, map: "灯塔", map_slug: "lighthouse" },
        { ...bird, map: "灯塔", map_slug: "lighthouse" },
        { ...pipe, map: "海岸线", map_slug: "shoreline" },
        { ...bird, map: "海岸线", map_slug: "shoreline" },
        {
          slug: "rogue",
          name: "游荡者",
          count: 2,
          chance: 1,
          map: "破冰船",
          map_slug: "icebreaker",
        },
      ],
    });
    expect(groups).toHaveLength(2);
    expect(groups[0].maps.map((row) => row.slug)).toEqual([
      "customs",
      "woods",
      "lighthouse",
      "shoreline",
    ]);
    expect(groups[0].sharedSpawnChance).toBe("20%");
    expect(groups[0].escorts.map((row) => row.slug)).toEqual(["big-pipe", "birdeye"]);
    expect(groups[0].locations.map((row) => row.name)).toEqual(["Dorms", "Sawmill"]);
    expect(groups[0].showLocationChance).toBe(false);
    expect(groups[1].maps.map((row) => row.slug)).toEqual(["icebreaker"]);
    expect(groups[1].sharedSpawnChance).toBe("100%");
    expect(groups[1].escorts).toEqual([
      {
        slug: "rogue",
        name: "游荡者",
        count: 2,
        countKnown: true,
        countStatus: "known",
        countValue: 2,
        chance: 1,
        chanceKnown: true,
        chanceStatus: "known",
        chanceValue: 1,
      },
    ]);
  });

  it("keeps maps on one row when combo matches but spawn chance differs", () => {
    const groups = groupBossSpawnWaves({
      maps: [
        { slug: "interchange", name: "立交桥", spawn_chance: "45%" },
        { slug: "terminal", name: "码头", spawn_chance: "20%" },
      ],
      spawn_locations: [
        { map: "立交桥", map_slug: "interchange", name: "Mall", chance: 0.45 },
        { map: "码头", map_slug: "terminal", name: "Pier", chance: 0.2 },
      ],
      escorts: [],
    });
    expect(groups).toHaveLength(1);
    expect(groups[0].sharedSpawnChance).toBeNull();
    expect(groups[0].maps.map((row) => row.spawnChance)).toEqual(["45%", "20%"]);
    expect(groups[0].escorts).toEqual([]);
    expect(groups[0].showLocationChance).toBe(true);
  });

  it("keeps amount rolls of the same combo on one group", () => {
    const groups = groupBossSpawnWaves({
      maps: [{ slug: "woods", name: "森林", spawn_chance: "30%" }],
      escorts: [
        {
          slug: "follower-kojaniy",
          name: "Shturman guard",
          count: 2,
          chance: 0.5,
          map: "森林",
          map_slug: "woods",
        },
        {
          slug: "follower-kojaniy",
          name: "Shturman guard",
          count: 3,
          chance: 0.5,
          map: "森林",
          map_slug: "woods",
        },
      ],
    });
    expect(groups).toHaveLength(1);
    expect(groups[0].escorts.map((row) => row.count)).toEqual([2, 3]);
    expect(escortChipLabel(groups[0].escorts[0])).toBe("Shturman guard ×2（50%）");
    expect(escortChipLabel(groups[0].escorts[1])).toBe("Shturman guard ×3（50%）");
    expect(escortQtyLabel(groups[0].escorts[0])).toBe("×2（50%）");
    expect(escortQtyLabel(groups[0].escorts[1])).toBe("×3（50%）");
  });

  it("prefixes location names that collide across maps", () => {
    const group = groupBossSpawnWaves({
      maps: [
        { slug: "customs", name: "海关", spawn_chance: "20%" },
        { slug: "woods", name: "森林", spawn_chance: "20%" },
      ],
      spawn_locations: [
        { map: "海关", map_slug: "customs", name: "Sawmill", chance: 0.2 },
        { map: "森林", map_slug: "woods", name: "Sawmill", chance: 0.2 },
      ],
    })[0];
    expect(locationChipLabel(group.locations[0], group)).toBe("海关 Sawmill");
    expect(locationChipLabel(group.locations[1], group)).toBe("森林 Sawmill");
  });

  it("maps API spawn groups including land label", () => {
    const group = spawnGroupFromApi({
      maps: [{ slug: "lighthouse", name: "灯塔", spawn_chance: "30%" }],
      shared_spawn_chance: "30%",
      land_label: "开局",
      locations: [{ map: "灯塔", map_slug: "lighthouse", name: "Zone_Chalet", chance: 0.5 }],
      escorts: [{ slug: "big-pipe", name: "Big Pipe", count: 1, chance: 1 }],
      show_location_chance: false,
    });
    expect(group.landLabel).toBe("开局");
    expect(group.sharedSpawnChance).toBe("30%");
    expect(group.escorts[0].name).toBe("Big Pipe");
    expect(group.locations[0].positions).toEqual([]);
  });

  it("keeps spawn coordinates from the API", () => {
    const group = spawnGroupFromApi({
      maps: [{ slug: "customs", name: "海关", spawn_chance: "20%" }],
      locations: [
        {
          map: "海关",
          map_slug: "customs",
          name: "Dorms",
          chance: 1,
          positions: [{ x: 10, y: 2, z: 30 }],
        },
      ],
    });
    expect(group.locations[0].positions).toEqual([{ x: 10, y: 2, z: 30 }]);
  });
});

describe("escort combo labels", () => {
  it("treats one follower with several counts as variants", () => {
    expect(
      isSameMobCountVariants([
        { slug: "g", name: "保镖" },
        { slug: "g", name: "保镖" },
      ]),
    ).toBe(true);
    expect(isSameMobCountVariants([pipe, bird])).toBe(false);
    expect(formatEscortComposition([pipe, bird])).toBe("Big Pipe ×1、Birdeye ×1");
    expect(escortQtyLabel(pipe)).toBe("×1");
  });

  it("numbers spawn groups that share a map", () => {
    const ice = { slug: "icebreaker", name: "破冰船", spawnChance: "100%" };
    expect(spawnGroupComboNumbers([{ maps: [ice] }, { maps: [ice] }, { maps: [ice] }])).toEqual([
      1, 2, 3,
    ]);
    expect(
      spawnGroupComboNumbers([
        { maps: [{ slug: "customs", name: "海关", spawnChance: "20%" }] },
        { maps: [{ slug: "icebreaker", name: "破冰船", spawnChance: "100%" }] },
      ]),
    ).toEqual([null, null]);
  });
});

describe("RF-099 missing / invalid / explicit zero handling", () => {
  it("never turns missing or invalid escort count or chance into 0% or x0", () => {
    const group = spawnGroupFromApi({
      maps: [
        {
          slug: "customs",
          name: "海关",
          spawn_chance: "",
          spawn_chance_known: false,
          spawn_chance_status: "missing",
        },
      ],
      spawn_chance_known: false,
      spawn_chance_status: "missing",
      land_label: "时间未知",
      spawn_time: null,
      spawn_time_known: false,
      spawn_time_status: "missing",
      locations: [
        {
          map: "海关",
          map_slug: "customs",
          name: "MissingLoc",
          chance: 0,
          chance_known: false,
          chance_status: "missing",
          chance_value: null,
        },
        {
          map: "海关",
          map_slug: "customs",
          name: "InvalidLoc",
          chance: "bad",
          chance_known: false,
          chance_status: "invalid",
        },
        {
          map: "海关",
          map_slug: "customs",
          name: "ZeroLoc",
          chance: 0,
          chance_known: true,
          chance_status: "known",
          chance_value: 0,
        },
      ],
      escorts: [
        {
          slug: "g1",
          name: "G1",
          count: 0,
          count_known: false,
          count_status: "missing",
          chance: 0,
          chance_known: false,
          chance_status: "missing",
        },
        { slug: "g2", name: "G2", count: -1, chance: "bad" },
        {
          slug: "g3",
          name: "G3",
          count: 0,
          count_known: true,
          count_status: "known",
          count_value: 0,
          chance: 0,
          chance_known: true,
          chance_status: "known",
          chance_value: 0,
        },
      ],
    });
    expect(group.maps[0]?.spawnChanceKnown).toBe(false);
    expect(group.maps[0]?.spawnChanceStatus).toBe("missing");
    expect(group.showLocationChance).toBe(true);
    expect(group.locations[0]?.chanceKnown).toBe(false);
    expect(group.locations[0]?.chanceStatus).toBe("missing");
    expect(group.locations[1]?.chanceStatus).toBe("invalid");
    expect(group.locations[2]?.chanceKnown).toBe(true);
    expect(group.locations[2]?.chanceValue).toBe(0);
    expect(escortChipLabel(group.escorts[0]!)).toBe("G1 数量未知（概率未知）");
    expect(escortChipLabel(group.escorts[1]!)).toBe("G2 数量无效（概率无效）");
    expect(escortChipLabel(group.escorts[2]!)).toBe("G3 ×0（0%）");
  });

  it("preserves RF-101 parent wave metadata and escort amounts", () => {
    const group = spawnGroupFromApi({
      maps: [
        {
          slug: "reserve",
          name: "储备站",
          spawn_chance: "30%",
          spawn_chance_known: true,
          spawn_chance_status: "known",
        },
      ],
      land_label: "15分钟",
      spawn_time: 900,
      spawn_time_known: true,
      spawn_time_status: "known",
      is_escort_wave: true,
      parent_mob_id: "bossA",
      parent_slug: "boss-a",
      parent_name: "Boss A",
      parent_wave_key: "reserve:bossA:0",
      parent_spawn_chance: "30%",
      parent_spawn_chance_known: true,
      parent_spawn_chance_status: "known",
      escort_amounts: [
        {
          slug: "g",
          name: "G",
          count: 2,
          count_known: true,
          count_status: "known",
          count_value: 2,
          chance: 0.5,
          chance_known: true,
          chance_status: "known",
          chance_value: 0.5,
        },
      ],
    });
    expect(group.isEscortWave).toBe(true);
    expect(group.parentMobId).toBe("bossA");
    expect(group.parentSlug).toBe("boss-a");
    expect(group.parentName).toBe("Boss A");
    expect(group.parentSpawnChance).toBe("30%");
    expect(group.escortAmounts).toHaveLength(1);
    expect(escortQtyLabel(group.escortAmounts![0]!)).toBe("×2（50%）");
  });
});
