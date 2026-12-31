import { describe, expect, it } from "vitest";
import { findInteractiveMap } from "./tarkovMapImages";
import { defaultExtractKindFlags } from "./tarkovMapExtracts";
import {
  buildLootLooseCategoryIndex,
  LOOT_LOOSE_MECHANICAL_KEYS_KIND,
  LOOT_LOOSE_SEASON_DOCS_KIND,
  lootLooseSeasonDocKind,
} from "./tarkovMapLootLoose";
import { defaultTarkovMapKindFlags } from "./tarkovMapMarkers";
import { defaultSpawnKindFlags } from "./tarkovMapSpawns";
import {
  applyCommonFilterPreset,
  DEFAULT_TARKOV_MAP_VIEWER_PREFS,
  mapFocusZoom,
  mapLootLayerTogglesVisible,
  overlayFlagsForMode,
  parseTarkovMapViewerPrefs,
  defaultShownFloorName,
  resetFilterLayersToDefault,
  resolveMapFloor,
  resolveMapStyle,
  withBossKind,
  withExtractKind,
  withHazardKind,
  withLootContainerKind,
  withLootLooseKind,
  withLootLooseKinds,
  withMapFloor,
  withSpawnKind,
} from "./tarkovMapViewerPrefs";

const emptyDefaults = {
  ...DEFAULT_TARKOV_MAP_VIEWER_PREFS,
  floorsByMap: {},
  extractKinds: defaultExtractKindFlags(true),
  spawnKinds: defaultSpawnKindFlags(true),
  hazardKinds: defaultTarkovMapKindFlags(),
  lootContainerKinds: defaultTarkovMapKindFlags(),
  lootLooseKinds: defaultTarkovMapKindFlags(),
};

describe("parseTarkovMapViewerPrefs", () => {
  it("returns defaults for empty and invalid payloads", () => {
    expect(parseTarkovMapViewerPrefs(null)).toEqual(emptyDefaults);
    expect(parseTarkovMapViewerPrefs("{")).toEqual(emptyDefaults);
    expect(parseTarkovMapViewerPrefs("[]")).toEqual(emptyDefaults);
  });

  it("keeps valid fields, empty ground floors, and drops junk", () => {
    expect(
      parseTarkovMapViewerPrefs(
        JSON.stringify({
          style: "tile",
          floorsByMap: { customs: "2nd Floor", factory: "", 1: true },
          extractKinds: {
            pmc: true,
            scav: false,
            shared: true,
            transit: false,
          },
          spawnKinds: { pmc: false, scav: true, boss: false },
          showLabels: false,
          showQuests: false,
          extra: 1,
        }),
      ),
    ).toEqual({
      style: "tile",
      filterPanelOpen: true,
      filterGroupsCollapsed: {},
      floorsByMap: { customs: "2nd Floor", factory: "" },
      extractKinds: {
        pmc: true,
        scav: false,
        shared: true,
        unknown: true,
        transit: false,
      },
      spawnKinds: { pmc: false, scav: true, sniper: true, boss: false },
      bossKinds: {},
      showLabels: false,
      showQuests: false,
      showLocks: true,
      showPadlocks: false,
      showHazards: true,
      showSwitches: true,
      showStationary: true,
      showBtrStops: true,
      showLootContainers: false,
      showLootLoose: false,
      hazardKinds: {},
      lootContainerKinds: {},
      lootLooseKinds: {},
      alwaysShowSnipers: true,
      alwaysShowExtracts: false,
      alwaysShowHazardBounds: false,
    });
  });

  it("defaults the filter panel open and keeps an explicit collapse", () => {
    expect(parseTarkovMapViewerPrefs(JSON.stringify({ style: "svg" })).filterPanelOpen).toBe(true);
    expect(
      parseTarkovMapViewerPrefs(JSON.stringify({ filterPanelOpen: false })).filterPanelOpen,
    ).toBe(false);
    expect(
      parseTarkovMapViewerPrefs(JSON.stringify({ style: "svg" })).filterGroupsCollapsed,
    ).toEqual({});
    expect(
      parseTarkovMapViewerPrefs(
        JSON.stringify({
          filterGroupsCollapsed: { lootable: true, nope: true },
        }),
      ).filterGroupsCollapsed,
    ).toEqual({ lootable: true });
  });

  it("defaults locks on and loot containers off when old storage omits them", () => {
    const parsed = parseTarkovMapViewerPrefs(
      JSON.stringify({
        style: "svg",
        showLabels: true,
        showQuests: true,
      }),
    );
    expect(parsed.showLocks).toBe(true);
    expect(parsed.showHazards).toBe(true);
    expect(parsed.showSwitches).toBe(true);
    expect(parsed.showStationary).toBe(true);
    expect(parsed.showBtrStops).toBe(true);
    expect(parsed.showLootContainers).toBe(false);
    expect(parsed.showLootLoose).toBe(false);
    expect(parsed.hazardKinds).toEqual({});
    expect(parsed.lootContainerKinds).toEqual({});
    expect(parsed.lootLooseKinds).toEqual({});
  });

  it("migrates legacy showExtracts boolean into extractKinds", () => {
    expect(
      parseTarkovMapViewerPrefs(
        JSON.stringify({
          style: "svg",
          showExtracts: false,
          showBosses: true,
          showLabels: true,
          showQuests: true,
        }),
      ).extractKinds,
    ).toEqual(defaultExtractKindFlags(false));
    expect(parseTarkovMapViewerPrefs(JSON.stringify({ showExtracts: true })).extractKinds).toEqual(
      defaultExtractKindFlags(true),
    );
  });

  it("migrates legacy showBosses into spawnKinds.boss", () => {
    expect(parseTarkovMapViewerPrefs(JSON.stringify({ showBosses: false })).spawnKinds).toEqual({
      pmc: true,
      scav: true,
      sniper: true,
      boss: false,
    });
    expect(parseTarkovMapViewerPrefs(JSON.stringify({ showBosses: true })).spawnKinds).toEqual(
      defaultSpawnKindFlags(true),
    );
  });

  it("drops prototype-polluting keys from floorsByMap", () => {
    const parsed = parseTarkovMapViewerPrefs(
      '{"floorsByMap":{"__proto__":"bad","constructor":"bad","prototype":"bad","customs":"2nd Floor"}}',
    );
    expect(parsed.floorsByMap).toEqual({ customs: "2nd Floor" });
    expect(Object.prototype.hasOwnProperty.call(parsed.floorsByMap, "__proto__")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsed.floorsByMap, "constructor")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsed.floorsByMap, "prototype")).toBe(false);
  });
});

describe("resolveMapStyle", () => {
  it("uses saved style when the current map supports it", () => {
    expect(resolveMapStyle("tile", true, true)).toBe("tile");
    expect(resolveMapStyle("svg", true, true)).toBe("svg");
  });

  it("falls back when the saved style is missing on this map", () => {
    expect(resolveMapStyle("tile", true, false)).toBe("svg");
    expect(resolveMapStyle("svg", false, true)).toBe("tile");
  });
});

describe("resolveMapFloor", () => {
  it("restores a known floor and treats missing or unknown as ground", () => {
    expect(resolveMapFloor(undefined, ["2nd Floor"])).toBe("");
    expect(resolveMapFloor("", ["2nd Floor"])).toBe("");
    expect(resolveMapFloor("2nd Floor", ["2nd Floor"])).toBe("2nd Floor");
    expect(resolveMapFloor("gone", ["2nd Floor"])).toBe("");
  });

  it("opens a map on the shown layer until the user picks ground", () => {
    expect(defaultShownFloorName([{ name: "2nd Floor", show: true }])).toBe("2nd Floor");
    expect(resolveMapFloor(undefined, ["2nd Floor"], "2nd Floor")).toBe("2nd Floor");
    expect(resolveMapFloor("", ["2nd Floor"], "2nd Floor")).toBe("");
    expect(defaultShownFloorName(findInteractiveMap("icebreaker")?.layers)).toBe("");
    expect(defaultShownFloorName(findInteractiveMap("interchange")?.layers)).toBe("");
    expect(defaultShownFloorName(findInteractiveMap("streets-of-tarkov")?.layers)).toBe("");
  });
});

describe("withMapFloor", () => {
  it("writes per-map floors without dropping other maps", () => {
    const prev = withMapFloor(emptyDefaults, "customs", "2nd Floor");
    expect(withMapFloor(prev, "factory", "")).toEqual({
      ...emptyDefaults,
      floorsByMap: { customs: "2nd Floor", factory: "" },
    });
    expect(withMapFloor(prev, "", "2nd Floor")).toEqual(prev);
  });
});

describe("withExtractKind", () => {
  it("toggles one extract kind without dropping others", () => {
    expect(withExtractKind(emptyDefaults, "scav", false).extractKinds).toEqual({
      pmc: true,
      scav: false,
      shared: true,
      unknown: true,
      transit: true,
    });
  });
});

describe("withSpawnKind", () => {
  it("toggles one spawn kind without dropping others", () => {
    expect(withSpawnKind(emptyDefaults, "boss", false).spawnKinds).toEqual({
      pmc: true,
      scav: true,
      sniper: true,
      boss: false,
    });
  });
});

describe("withBossKind", () => {
  it("enables only the requested boss when parent boss toggle was off, even with stale true entries", () => {
    const prev = {
      ...emptyDefaults,
      spawnKinds: { ...emptyDefaults.spawnKinds, boss: false },
      bossKinds: { bossKnight: true },
    };
    const next = withBossKind(prev, "bossBully", true, [
      "bossBully",
      "bossKnight",
      "sectantPriest",
    ]);
    expect(next.spawnKinds.boss).toBe(true);
    expect(next.bossKinds).toEqual({
      bossBully: true,
      bossKnight: false,
      sectantPriest: false,
    });
  });
});

describe("withHazardKind", () => {
  it("turns on a hazard kind and the parent, isolating other present kinds when parent was off", () => {
    const off = { ...emptyDefaults, showHazards: false };
    expect(withHazardKind(off, "minefield", true)).toEqual({
      ...off,
      showHazards: true,
      hazardKinds: { minefield: true },
    });
    expect(withHazardKind(off, "minefield", true, ["minefield", "sniper", "mortar"])).toEqual({
      ...off,
      showHazards: true,
      hazardKinds: { minefield: true, sniper: false, mortar: false },
    });
  });
});

describe("withLootContainerKind", () => {
  it("turns on one container kind and isolates stale true entries from other maps when parent was off", () => {
    expect(withLootContainerKind(emptyDefaults, "jacket", true)).toEqual({
      ...emptyDefaults,
      showLootContainers: true,
      lootContainerKinds: { jacket: true },
    });
    const withStale = {
      ...emptyDefaults,
      showLootContainers: false,
      lootContainerKinds: { safe: true },
    };
    expect(withLootContainerKind(withStale, "jacket", true, ["jacket", "safe", "drawer"])).toEqual({
      ...emptyDefaults,
      showLootContainers: true,
      lootContainerKinds: { jacket: true, safe: false, drawer: false },
    });
  });
});

describe("withLootLooseKind", () => {
  it("turns on one loose-loot handbook kind without enabling others, and supports batch toggle", () => {
    expect(withLootLooseKind(emptyDefaults, "5b47574386f77428ca22b2f1", true)).toEqual({
      ...emptyDefaults,
      showLootLoose: true,
      lootLooseKinds: { "5b47574386f77428ca22b2f1": true },
    });
    expect(withLootLooseKinds(emptyDefaults, ["k1", "k2"], true)).toEqual({
      ...emptyDefaults,
      showLootLoose: true,
      lootLooseKinds: { k1: true, k2: true },
    });
  });

  it("isolates a single season doc when enabling from off and migrates legacy season-doc/key flags", () => {
    const docA = lootLooseSeasonDocKind("6a31807f17005505b70d5827");
    const docB = lootLooseSeasonDocKind("6a3181f178450ec91c0ea1aa");
    const valuables = "5b47574386f77428ca22b2f1";
    const mapKeyCustoms = "6ae9afa6101e42b73806ad5b";
    const index = buildLootLooseCategoryIndex([
      { id: mapKeyCustoms, name: "海关", parent_id: LOOT_LOOSE_MECHANICAL_KEYS_KIND },
      {
        id: LOOT_LOOSE_MECHANICAL_KEYS_KIND,
        name: "机械钥匙",
        parent_id: "5b47574386f77428ca22b342",
      },
    ]);
    const present = [docA, docB, valuables, LOOT_LOOSE_MECHANICAL_KEYS_KIND];

    // 图层关闭时单勾 1 份赛季文件，不会把旧赛季文件总键或其它散落物一起打开，且不写冗余 false
    const fromOff = withLootLooseKind(
      {
        ...emptyDefaults,
        showLootLoose: false,
        lootLooseKinds: { [LOOT_LOOSE_SEASON_DOCS_KIND]: true, [valuables]: true },
      },
      docA,
      true,
      { presentKinds: present, categoryIndex: index },
    );
    expect(fromOff.showLootLoose).toBe(true);
    expect(fromOff.lootLooseKinds).toEqual({ [docA]: true });

    // 图层开启且存有旧赛季文件总键时，单取消 1 份文件保留其余赛季文件并清理旧键与冗余 false
    const migrated = withLootLooseKind(
      {
        ...emptyDefaults,
        showLootLoose: true,
        lootLooseKinds: { [LOOT_LOOSE_SEASON_DOCS_KIND]: true },
      },
      docB,
      false,
      { presentKinds: present, categoryIndex: index },
    );
    expect(migrated.lootLooseKinds).toEqual({ [docA]: true });

    // 操作机械钥匙时顺带清理旧版 3 级地图钥匙键与冗余 false
    const cleanedKey = withLootLooseKind(
      {
        ...emptyDefaults,
        showLootLoose: true,
        lootLooseKinds: { [mapKeyCustoms]: true },
      },
      LOOT_LOOSE_MECHANICAL_KEYS_KIND,
      false,
      { presentKinds: present, categoryIndex: index },
    );
    expect(cleanedKey.lootLooseKinds).toEqual({});
  });

  it("parses tarkov.dev display setting flags with expected defaults", () => {
    expect(
      parseTarkovMapViewerPrefs(
        JSON.stringify({
          alwaysShowSnipers: false,
          alwaysShowExtracts: true,
          alwaysShowHazardBounds: true,
        }),
      ),
    ).toMatchObject({
      alwaysShowSnipers: false,
      alwaysShowExtracts: true,
      alwaysShowHazardBounds: true,
    });
  });
});

describe("mapLootLayerTogglesVisible", () => {
  it("shows loot parents only in the full overlay", () => {
    expect(mapLootLayerTogglesVisible("all")).toBe(true);
    expect(mapLootLayerTogglesVisible()).toBe(true);
    expect(mapLootLayerTogglesVisible("boss-spawns")).toBe(false);
    expect(mapLootLayerTogglesVisible("locks")).toBe(false);
  });
});

describe("overlayFlagsForMode", () => {
  it("keeps only boss markers in spawn overlay mode and ignores bossKinds disables", () => {
    const withDisabledBoss = {
      ...emptyDefaults,
      bossKinds: { bossBully: false },
      showPadlocks: true,
    };
    expect(overlayFlagsForMode(withDisabledBoss, "boss-spawns")).toEqual({
      extractKinds: defaultExtractKindFlags(false),
      spawnKinds: { pmc: false, scav: false, sniper: false, boss: true },
      bossKinds: {},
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
      hazardKinds: {},
      lootContainerKinds: {},
      lootLooseKinds: {},
      alwaysShowSnipers: true,
      alwaysShowExtracts: false,
      alwaysShowHazardBounds: false,
    });
  });

  it("keeps only lock markers in locks overlay mode", () => {
    expect(overlayFlagsForMode(emptyDefaults, "locks")).toEqual({
      extractKinds: defaultExtractKindFlags(false),
      spawnKinds: { pmc: false, scav: false, sniper: false, boss: false },
      bossKinds: {},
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
      hazardKinds: {},
      lootContainerKinds: {},
      lootLooseKinds: {},
      alwaysShowSnipers: true,
      alwaysShowExtracts: false,
      alwaysShowHazardBounds: false,
    });
  });

  it("returns the same fixed flag objects on every call", () => {
    for (const mode of ["boss-spawns", "locks"] as const) {
      const first = overlayFlagsForMode(emptyDefaults, mode);
      const again = overlayFlagsForMode({ ...emptyDefaults }, mode);
      expect(again.extractKinds).toBe(first.extractKinds);
      expect(again.spawnKinds).toBe(first.spawnKinds);
    }
  });
});

describe("mapFocusZoom", () => {
  it("zooms closer for a key lock overlay", () => {
    expect(mapFocusZoom("all", 2, 7, 2)).toBe(3);
    expect(mapFocusZoom("locks", 2, 7, 2)).toBe(5);
    expect(mapFocusZoom("locks", 2, 4, 2)).toBe(4);
    expect(mapFocusZoom("locks", 2, 7, 6)).toBe(6);
  });
});

describe("filter layer presets", () => {
  it("applies common preset and resets defaults while keeping style and floors", () => {
    const custom = {
      ...emptyDefaults,
      style: "tile" as const,
      floorsByMap: { customs: "2nd Floor" },
      showLootLoose: true,
      showPadlocks: true,
      bossKinds: { bossBully: false },
    };
    const common = applyCommonFilterPreset(custom);
    expect(common.style).toBe("tile");
    expect(common.floorsByMap).toEqual({ customs: "2nd Floor" });
    expect(common.spawnKinds).toEqual({ pmc: false, scav: false, sniper: false, boss: true });
    expect(common.showLocks).toBe(true);
    expect(common.showLootLoose).toBe(false);
    expect(common.showHazards).toBe(false);
    expect(common.bossKinds).toEqual({});

    const reset = resetFilterLayersToDefault(common);
    expect(reset.style).toBe("tile");
    expect(reset.floorsByMap).toEqual({ customs: "2nd Floor" });
    expect(reset.spawnKinds).toEqual(defaultSpawnKindFlags(true));
    expect(reset.showHazards).toBe(true);
    expect(reset.showPadlocks).toBe(false);
  });
});
