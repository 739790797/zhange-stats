import { describe, expect, it } from "vitest";
import {
  allPresentSpawnKindsOn,
  anyPresentSpawnKindOn,
  bossesWithSpawnCoords,
  bossFilterDisplayName,
  bossFilterParentState,
  defaultSpawnKindFlags,
  isBossKindOn,
  spawnKindsPresent,
  tarkovBossAccentColor,
  tarkovBossMarkerIcon,
  tarkovSpawnIconAnchor,
  tarkovSpawnIconUrl,
  usableBossPortraitUrl,
  withBossParentKinds,
  withSpawnKindsForPresent,
} from "./tarkovMapSpawns";

describe("tarkov map spawn styles", () => {
  it("uses tarkov.dev spawn icon paths and pmc bottom anchor", () => {
    expect(tarkovSpawnIconUrl("boss")).toBe("/tarkov/map-icons/spawn_boss.png");
    expect(tarkovSpawnIconUrl("pmc")).toBe("/tarkov/map-icons/spawn_pmc.png");
    expect(tarkovSpawnIconUrl("sniper")).toBe("/tarkov/map-icons/spawn_sniper_scav.png");
    expect(tarkovSpawnIconAnchor("pmc")).toEqual([12, 24]);
    expect(tarkovSpawnIconAnchor("scav")).toEqual([12, 12]);
  });

  it("uses the BOSS badge only for units classified as boss", () => {
    expect(tarkovBossMarkerIcon("boss")).toEqual({
      iconUrl: "/tarkov/map-icons/spawn_boss_named.png",
      iconSize: [32, 32],
      iconAnchor: [16, 16],
    });
    expect(tarkovBossMarkerIcon("elite").iconUrl).toBe("/tarkov/map-icons/spawn_boss.png");
    expect(tarkovBossMarkerIcon("soldier")).toMatchObject({
      iconUrl: "/tarkov/map-icons/spawn_boss.png",
      iconSize: [24, 24],
      iconAnchor: [12, 12],
    });
    // 无头像精英阵营使用 tarkov.dev 专属 PNG 图标
    expect(tarkovBossMarkerIcon("elite", { id: "sectantPriest" }).iconUrl).toBe(
      "/tarkov/map-icons/spawn_cultist-priest.png",
    );
    expect(tarkovBossMarkerIcon("elite", { id: "ExUsec" }).iconUrl).toBe(
      "/tarkov/map-icons/spawn_rogue.png",
    );
    expect(tarkovBossMarkerIcon("elite", { slug: "black-div" }).iconUrl).toBe(
      "/tarkov/map-icons/spawn_black-div.png",
    );
    expect(tarkovBossMarkerIcon("soldier", { id: "vsRF" }).iconUrl).toBe(
      "/tarkov/map-icons/spawn_af.png",
    );
    expect(tarkovBossMarkerIcon("elite", { slug: "bloodhound" }).iconUrl).toBe(
      "/tarkov/map-icons/spawn_bloodhound.png",
    );
    expect(usableBossPortraitUrl("https://assets.tarkov.dev/unknown-npc-portrait.webp")).toBe("");
    expect(usableBossPortraitUrl("https://assets.tarkov.dev/reshala-portrait.webp")).toBe(
      "https://assets.tarkov.dev/reshala-portrait.webp",
    );
  });

  it("lists present spawn kinds from spawns + bosses", () => {
    expect(
      spawnKindsPresent({
        spawns: [{ kind: "pmc" }, { kind: "scav" }, { kind: "pmc" }],
        bosses: [{ id: "tagilla" }],
      }),
    ).toEqual(["pmc", "scav", "boss"]);
    expect(spawnKindsPresent({ spawns: [], bosses: [] })).toEqual([]);
    expect(spawnKindsPresent({ spawns: [{ kind: "pmc" }] })).toEqual(["pmc"]);
    expect(spawnKindsPresent({ spawns: [{ kind: "sniper" }] })).toEqual(["sniper"]);
  });

  it("toggles spawn kinds like tarkov.dev layer groups", () => {
    const present = spawnKindsPresent({
      spawns: [{ kind: "pmc" }, { kind: "scav" }],
      bosses: [1],
    });
    const flags = defaultSpawnKindFlags(true);
    expect(allPresentSpawnKindsOn(flags, present)).toBe(true);
    const offBoss = { ...flags, boss: false };
    expect(allPresentSpawnKindsOn(offBoss, present)).toBe(false);
    expect(anyPresentSpawnKindOn(offBoss, present)).toBe(true);
    expect(withSpawnKindsForPresent(flags, present, false)).toEqual({
      pmc: false,
      scav: false,
      sniper: true,
      boss: false,
    });
  });

  it("filters out 0-coord bosses, computes tri-state boss parent, and assigns deterministic ring colors", () => {
    const visible = bossesWithSpawnCoords([
      { id: "bossBully", locations: [{ positions: [{ x: 1, z: 2 }] }] },
      { id: "bossPartisan", locations: [] },
      { id: "gifter", locations: [{ positions: [] }] },
    ]);
    expect(visible.map((b) => b.id)).toEqual(["bossBully"]);
    expect(
      spawnKindsPresent({ spawns: [], bosses: [{ id: "bossPartisan", locations: [] }] }),
    ).toEqual([]);
    expect(isBossKindOn({}, "bossBully")).toBe(true);
    expect(isBossKindOn({ bossBully: false }, "bossBully")).toBe(false);
    // PvE AI PMC 默认关闭，允许显式开启
    expect(isBossKindOn({}, "pmcBEAR")).toBe(false);
    expect(isBossKindOn({}, "pmcUSEC")).toBe(false);
    expect(isBossKindOn({ pmcBEAR: true }, "pmcBEAR")).toBe(true);
    // PvE 混合常规 Boss + AI PMC 时，常规 Boss 全开即父级为选中，且开启父级不强开 AI PMC
    expect(bossFilterParentState(true, ["bossBully", "pmcBEAR", "pmcUSEC"], {})).toEqual({
      checked: true,
      indeterminate: false,
      anyOn: true,
    });
    expect(withBossParentKinds({}, ["bossBully", "pmcBEAR"], true)).toEqual({
      bossBully: true,
      pmcBEAR: false,
    });
    expect(withBossParentKinds({ pmcBEAR: true }, ["bossBully", "pmcBEAR"], false)).toEqual({
      bossBully: false,
      pmcBEAR: false,
    });
    expect(bossFilterParentState(true, ["a", "b"], {})).toEqual({
      checked: true,
      indeterminate: false,
      anyOn: true,
    });
    expect(bossFilterParentState(true, ["a", "b"], { a: false })).toEqual({
      checked: false,
      indeterminate: true,
      anyOn: true,
    });
    expect(bossFilterParentState(false, ["a", "b"], {})).toEqual({
      checked: false,
      indeterminate: false,
      anyOn: false,
    });
    expect(tarkovBossAccentColor({ id: "bossBully" })).toBe("#c084fc");
    expect(tarkovBossAccentColor({ id: "bossKnight" })).toBe("#4ade80");
    expect(tarkovBossAccentColor({ id: "unknownMob" })).toBe(
      tarkovBossAccentColor({ id: "unknownMob" }),
    );
    expect(
      bossFilterDisplayName({ id: "bossBullyBlackDiv", kind: "boss" }, "黑色军团", [
        { id: "bossBullyBlackDiv", label: "黑色军团", kind: "boss" },
        { id: "pmcBotBlackDiv", label: "黑色军团", kind: "elite" },
      ]),
    ).toBe("黑色军团（首领）");
    expect(
      bossFilterDisplayName({ id: "pmcBEAR", kind: "soldier" }, "BEAR", [
        { id: "pmcBEAR", label: "BEAR", kind: "soldier" },
        { id: "pmcUSEC", label: "USEC", kind: "soldier" },
      ]),
    ).toBe("BEAR（AI PMC）");
    expect(
      bossFilterDisplayName({ id: "pmcUSEC", kind: "soldier" }, "USEC", [
        { id: "pmcBEAR", label: "BEAR", kind: "soldier" },
        { id: "pmcUSEC", label: "USEC", kind: "soldier" },
      ]),
    ).toBe("USEC（AI PMC）");
    const sameKindDupes = [
      { id: "blackDivision", label: "黑色军团", kind: "elite" },
      { id: "pmcBotBlackDiv", label: "黑色军团", kind: "elite" },
    ];
    expect(
      bossFilterDisplayName({ id: "blackDivision", kind: "elite" }, "黑色军团", sameKindDupes),
    ).toBe("黑色军团（精英 #1）");
    expect(
      bossFilterDisplayName({ id: "pmcBotBlackDiv", kind: "elite" }, "黑色军团", sameKindDupes),
    ).toBe("黑色军团（精英 #2）");
  });
});
