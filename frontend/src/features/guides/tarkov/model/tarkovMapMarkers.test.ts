import { describe, expect, it } from "vitest";
import rawMaps from "@/features/guides/tarkov/data/tarkov-dev-maps.json";
import { findInteractiveMap } from "./tarkovMapImages";
import { mapLayerFloorBands } from "./tarkovRaidPrep";
import {
  allPresentKindsOn,
  hazardKindsPresent,
  isHazardKindOn,
  isLootContainerKindOn,
  lootContainerKindLabel,
  lootContainerKindsPresent,
  lootFilterParentOn,
  withArrivedLootKindsOn,
  tarkovBtrIconUrl,
  tarkovBtrStopLabel,
  tarkovContainerIconUrl,
  tarkovHazardIconUrl,
  tarkovHazardKindLabel,
  tarkovLockHref,
  tarkovLockIconUrl,
  tarkovLockKeyBadge,
  tarkovLockKeyStatusLines,
  tarkovLockLabel,
  tarkovLockThumbFallbackUrl,
  tarkovLockThumbUrl,
  tarkovLockTooltipHtml,
  tarkovLockTypeChipsHtml,
  tarkovLockTypeLine,
  tarkovStationaryLabel,
  tarkovMarkerHeightSpan,
  tarkovMarkerFloorDisplay,
  tarkovMarkerOnLayer,
  tarkovMarkerTargetFloor,
  tarkovMarkerVisibleOnFloor,
  mapLayerMarkerFloorBands,
  MARKER_ON_FLOOR_Z_BOOST,
  MARKER_OTHER_FLOOR_OPACITY,
  withKindsForPresent,
} from "./tarkovMapMarkers";

describe("tarkov map marker helpers", () => {
  it("defaults hazards on and loot containers off", () => {
    expect(isHazardKindOn({}, "minefield")).toBe(true);
    expect(isLootContainerKindOn({}, "jacket")).toBe(false);
    expect(allPresentKindsOn({}, ["minefield", "sniper"], true)).toBe(true);
    expect(allPresentKindsOn({}, ["jacket"], false)).toBe(false);
    expect(withKindsForPresent({}, ["jacket", "safe"], true)).toEqual({
      jacket: true,
      safe: true,
    });
  });

  it("keeps loot parents checkable before kinds arrive", () => {
    expect(lootFilterParentOn(false, [], {})).toBe(false);
    expect(lootFilterParentOn(true, [], {})).toBe(true);
    expect(lootFilterParentOn(true, ["jacket"], {})).toBe(false);
    expect(lootFilterParentOn(true, ["jacket"], { jacket: true })).toBe(true);
    expect(withArrivedLootKindsOn({}, ["jacket", "safe"], false)).toEqual({});
    expect(withArrivedLootKindsOn({}, ["jacket", "safe"], true)).toEqual({
      jacket: true,
      safe: true,
    });
    expect(withArrivedLootKindsOn({ jacket: false }, ["jacket", "safe"], true)).toEqual({
      jacket: false,
      safe: true,
    });
    const kept = { jacket: true };
    expect(withArrivedLootKindsOn(kept, ["jacket"], true)).toBe(kept);
  });

  it("lists hazard and container kinds with known order", () => {
    expect(
      hazardKindsPresent([
        { hazard_type: "sniper" },
        { hazard_type: "mortar" },
        { hazard_type: "minefield" },
        { hazard_type: "sniper" },
      ]),
    ).toEqual(["minefield", "sniper", "mortar"]);
    expect(
      lootContainerKindsPresent([
        { normalized_name: "jacket", name: "夹克" },
        { normalized_name: "safe", name: "保险箱" },
        { normalized_name: "jacket" },
      ]),
    ).toEqual(["jacket", "safe"]);
    expect(lootContainerKindLabel("jacket", [{ normalized_name: "jacket", name: "夹克" }])).toBe(
      "夹克",
    );
    expect(
      lootContainerKindsPresent([
        { normalized_name: "578f87a3245977356274f2cb", name: "578f87a3245977356274f2cb" },
        { normalized_name: "jacket", name: "夹克" },
      ]),
    ).toEqual(["jacket", "other"]);
    expect(
      lootContainerKindLabel("other", [
        { normalized_name: "578f87a3245977356274f2cb", name: "578f87a3245977356274f2cb" },
      ]),
    ).toBe("其他容器");
  });

  it("uses tarkov.dev icon files and key encyclopedia href", () => {
    expect(tarkovLockIconUrl()).toBe("/tarkov/map-icons/lock.png");
    expect(tarkovHazardIconUrl("mortar")).toBe("/tarkov/map-icons/hazard_mortar.png");
    expect(tarkovHazardIconUrl("minefield")).toBe("/tarkov/map-icons/hazard.png");
    expect(tarkovBtrIconUrl()).toBe("/tarkov/map-icons/btr_stop.png");
    expect(tarkovContainerIconUrl("jacket")).toBe("/tarkov/map-icons/container_jacket.png");
    expect(tarkovContainerIconUrl("medbag")).toBe("/tarkov/map-icons/container_medbag-smu06.png");
    expect(tarkovContainerIconUrl("medical-supply-crate")).toBe(
      "/tarkov/map-icons/container_crate.png",
    );
    expect(
      lootContainerKindLabel("shturmans-stash", [
        { normalized_name: "shturmans-stash", name: "Shturman's Stash" },
      ]),
    ).toBe("施图尔曼的藏匿处");
    expect(lootContainerKindLabel("pmc-body", [])).toBe("PMC 尸体");
    expect(lootContainerKindLabel("medbag", [])).toBe("医疗包");
    expect(tarkovHazardKindLabel("hazard")).toBe("危险区");
    expect(tarkovContainerIconUrl("unknown-box")).toBe("/tarkov/map-icons/container_crate.png");
    expect(tarkovLockHref("dorm-114")).toBe("/guides/tarkov/items/keys/dorm-114");
    expect(tarkovLockLabel({ key_name: "宿舍 114" })).toBe("宿舍 114");
    expect(tarkovLockLabel({ key_name: "5448ba0b4bdc2d02308b456c Name" })).toBe("门锁");
    expect(
      tarkovLockThumbUrl({
        key_id: "5448ba0b4bdc2d02308b456c",
        key_icon: "",
      }),
    ).toBe("https://assets.tarkov.dev/5448ba0b4bdc2d02308b456c-base-image.webp");
    expect(
      tarkovLockThumbFallbackUrl({
        key_id: "5448ba0b4bdc2d02308b456c",
        key_icon: "",
      }),
    ).toBe("https://assets.tarkov.dev/5448ba0b4bdc2d02308b456c-icon.webp");
    expect(tarkovStationaryLabel({ name: "AGS 30x29毫米自动榴弹发射器" })).toBe(
      "AGS 30x29毫米自动榴弹发射器",
    );
    expect(tarkovStationaryLabel({ name: "5d52cc5ba4b9367408500062" })).toBe("固定武器");
    expect(
      tarkovBtrStopLabel({
        name: "Trading/Dialog/PlayerTaxi/TarkovStreets/p3/Name",
      }),
    ).toBe("BTR");
    expect(tarkovBtrStopLabel({ name: "市中心" })).toBe("市中心");
    expect(tarkovHazardKindLabel("minefield")).toBe("雷区");
    expect(tarkovHazardKindLabel("custom", "自定义")).toBe("自定义");
  });

  it("keeps markers without height on every floor", () => {
    const bands = [
      { name: "", min: -2, max: 4 },
      { name: "2nd", min: 10, max: 16 },
    ];
    expect(tarkovMarkerHeightSpan({ x: 1, z: 2 })).toBeNull();
    expect(tarkovMarkerHeightSpan({ x: 1, y: null, z: 2, top: 14, bottom: 12 })).toEqual({
      min: 12,
      max: 14,
    });
    expect(tarkovMarkerHeightSpan({ x: 1, y: Number.NaN, z: 2, top: 14, bottom: 12 })).toEqual({
      min: 12,
      max: 14,
    });
    expect(tarkovMarkerHeightSpan({ x: 1, y: 0, z: 2, top: 14, bottom: 12 })).toEqual({
      min: 12,
      max: 14,
    });
    expect(tarkovMarkerHeightSpan({ x: 1, y: -3.5, z: 2 })).toEqual({
      min: -3.5,
      max: -3.5,
    });
    expect(tarkovMarkerVisibleOnFloor({ x: 1, z: 2 }, "", bands)).toBe(true);
    expect(tarkovMarkerVisibleOnFloor({ x: 1, z: 2 }, "2nd", bands)).toBe(true);
    expect(tarkovMarkerVisibleOnFloor({ x: 1, z: 2, top: 14, bottom: 12 }, "", bands)).toBe(false);
    expect(tarkovMarkerVisibleOnFloor({ x: 1, z: 2, top: 14, bottom: 12 }, "2nd", bands)).toBe(
      true,
    );
    expect(tarkovMarkerTargetFloor({ x: 1, z: 2, top: 14, bottom: 12 }, bands)).toBe("2nd");
    expect(tarkovMarkerTargetFloor({ x: 1, z: 2, y: 0 }, bands)).toBe("");
  });

  it("fades markers that are not on the selected height", () => {
    const bands = [
      { name: "", min: -2, max: 4 },
      { name: "2nd", min: 10, max: 16 },
    ];
    const upstairs = { x: 1, z: 2, top: 14, bottom: 12 };
    const ground = { x: 1, z: 2, y: 0 };
    const unknown = { x: 1, z: 2 };
    expect(tarkovMarkerFloorDisplay(unknown, "2nd", bands)).toEqual({
      onFloor: true,
      opacity: 1,
      zBoost: MARKER_ON_FLOOR_Z_BOOST,
    });
    expect(tarkovMarkerFloorDisplay(upstairs, "2nd", bands)).toEqual({
      onFloor: true,
      opacity: 1,
      zBoost: MARKER_ON_FLOOR_Z_BOOST,
    });
    expect(tarkovMarkerFloorDisplay(upstairs, "", bands)).toEqual({
      onFloor: false,
      opacity: MARKER_OTHER_FLOOR_OPACITY,
      zBoost: 0,
    });
    expect(tarkovMarkerFloorDisplay(ground, "2nd", bands)).toEqual({
      onFloor: false,
      opacity: MARKER_OTHER_FLOOR_OPACITY,
      zBoost: 0,
    });
    expect(tarkovMarkerFloorDisplay(ground, "2nd", bands, { alwaysVisible: true })).toEqual({
      onFloor: false,
      opacity: 1,
      zBoost: MARKER_ON_FLOOR_Z_BOOST,
    });
    expect(MARKER_OTHER_FLOOR_OPACITY).toBe(0.2);
  });

  it("uses x/z so customs dorm locks sit on 2nd, not the whole map", () => {
    const bands = mapLayerFloorBands(findInteractiveMap("customs"));
    const dorm = { x: 200, z: 160, y: 4 };
    const yard = { x: 400, z: 0, y: 4 };
    expect(tarkovMarkerVisibleOnFloor(dorm, "2nd Floor", bands)).toBe(true);
    expect(tarkovMarkerVisibleOnFloor(dorm, "", bands)).toBe(false);
    expect(tarkovMarkerVisibleOnFloor(yard, "2nd Floor", bands)).toBe(false);
    expect(tarkovMarkerVisibleOnFloor(yard, "", bands)).toBe(true);
  });

  it("keeps shoreline resort basement off the outdoor ground layer", () => {
    const bands = mapLayerFloorBands(findInteractiveMap("shoreline"));
    const westWing = { x: -180, z: -80, y: -6 };
    const road = { x: -355, z: 188, y: -6 };
    expect(tarkovMarkerVisibleOnFloor(westWing, "Underground", bands)).toBe(true);
    expect(tarkovMarkerVisibleOnFloor(westWing, "", bands)).toBe(false);
    expect(tarkovMarkerVisibleOnFloor(road, "Underground", bands)).toBe(false);
    expect(tarkovMarkerVisibleOnFloor(road, "", bands)).toBe(true);
  });

  it("uses top/bottom span like tarkov.dev so multi-floor extracts and hazards appear on overlapped levels", () => {
    const bands = [
      { name: "", min: -6, max: 10 },
      { name: "2nd Floor", min: 10, max: 15 },
    ];
    const tallSpan = { x: 1, z: 2, y: 3, top: 14, bottom: -1 };
    expect(tarkovMarkerHeightSpan(tallSpan)).toEqual({ min: -1, max: 14 });
    expect(tarkovMarkerOnLayer(tallSpan, bands[0]!)).toBe("partial");
    expect(tarkovMarkerOnLayer(tallSpan, bands[1]!)).toBe("partial");
    expect(tarkovMarkerVisibleOnFloor(tallSpan, "", bands)).toBe(true);
    expect(tarkovMarkerVisibleOnFloor(tallSpan, "2nd Floor", bands)).toBe(true);
  });

  it("keeps official upstream floor bands for all maps including streets", () => {
    const slugs = rawMaps
      .filter((group) => group.maps.some((layer) => layer.projection === "interactive"))
      .map((group) => group.normalizedName);
    for (const slug of slugs) {
      const layer = findInteractiveMap(slug);
      expect(layer).toBeTruthy();
      const official = mapLayerFloorBands(layer);
      const marker = mapLayerMarkerFloorBands(layer!);
      expect(marker).toEqual(official);
    }
    const streets = findInteractiveMap("streets-of-tarkov");
    expect(streets).toBeTruthy();
    const streetsBands = mapLayerMarkerFloorBands(streets!);
    const accountant2fPoint = { x: -175, z: 230, y: 7 };
    expect(tarkovMarkerVisibleOnFloor(accountant2fPoint, "2nd Floor", streetsBands)).toBe(true);
    expect(tarkovMarkerVisibleOnFloor(accountant2fPoint, "", streetsBands)).toBe(false);
    const streetPoint = { x: 9, z: 104, y: 1.2 };
    expect(tarkovMarkerFloorDisplay(streetPoint, "", streetsBands)).toEqual({
      onFloor: true,
      opacity: 1,
      zBoost: MARKER_ON_FLOOR_Z_BOOST,
    });
  });
});

describe("tarkov lock key badge", () => {
  const me = { item_id: "k1", user_id: 1, display_name: "甲" };
  const mate = { item_id: "k1", user_id: 2, display_name: "乙" };

  it("stays unset without a key or in encyclopedia mode", () => {
    expect(tarkovLockKeyBadge("", { mode: "solo", viewerId: 1 })).toBeUndefined();
    expect(tarkovLockKeyBadge("k1", { mode: "neutral", viewerId: 1, owns: [me] })).toBeUndefined();
    expect(tarkovLockKeyBadge("k1")).toBeUndefined();
  });

  it("marks solo own vs missing and ignores teammates", () => {
    expect(tarkovLockKeyBadge("k1", { mode: "solo", viewerId: 1, owns: [me] })).toBe("own");
    expect(tarkovLockKeyBadge("k1", { mode: "solo", viewerId: 1, brings: [me] })).toBe("own");
    expect(tarkovLockKeyBadge("k1", { mode: "solo", viewerId: 1, owns: [mate] })).toBe("missing");
    expect(tarkovLockKeyBadge("k1", { mode: "solo", viewerId: 1 })).toBe("missing");
  });

  it("prefers self in a party, then teammate own or bring", () => {
    expect(
      tarkovLockKeyBadge("k1", {
        mode: "party",
        viewerId: 1,
        owns: [me, mate],
        brings: [mate],
      }),
    ).toBe("own");
    expect(
      tarkovLockKeyBadge("k1", {
        mode: "party",
        viewerId: 1,
        owns: [mate],
      }),
    ).toBe("teammate");
    expect(
      tarkovLockKeyBadge("k1", {
        mode: "party",
        viewerId: 1,
        brings: [mate],
      }),
    ).toBe("teammate");
    expect(tarkovLockKeyBadge("k1", { mode: "party", viewerId: 1 })).toBe("missing");
  });
});

describe("tarkov lock tooltip html", () => {
  const classes = {
    tip: "lockTip",
    icon: "lockTipIcon",
    text: "lockTipText",
    status: "lockTipStatus",
    chips: "lockTipChips",
    chip: "lockTipChip",
    chipLabel: "lockTipChipLabel",
  };

  it("shows lock type as text above the key name", () => {
    const html = tarkovLockTooltipHtml(
      {
        key_id: "k1",
        key_name: "宿舍 114",
        key_icon: "https://assets.tarkov.dev/k1-icon.webp",
        lock_type: "door",
        needs_power: true,
      },
      classes,
    );
    expect(html.indexOf("锁的类型：门")).toBeGreaterThan(-1);
    expect(html.indexOf("锁的类型：门")).toBeLessThan(html.indexOf("宿舍 114"));
    expect(html).toContain("lockTipChip");
    expect(html).toContain("需供电");
    expect(html).toContain("https://assets.tarkov.dev/k1-base-image.webp");
    expect(html).toContain('data-fallback-src="https://assets.tarkov.dev/k1-icon.webp"');
    expect(html).toContain('data-tarkov-lock-key="k1"');
    expect(html).not.toContain("/tarkov/map-icons/lock.png");
    expect(html).not.toContain("拥有");
    expect(html).not.toContain("带了");
    expect(tarkovLockKeyStatusLines("k1")).toEqual([]);
  });

  it("omits type chips when the lock has no type", () => {
    expect(tarkovLockTypeLine("")).toBe("");
    expect(tarkovLockTypeLine("door")).toBe("锁的类型：门");
    expect(tarkovLockTypeChipsHtml({ key_id: "k1", key_name: "工厂钥匙" }, classes)).toBe("");
    expect(
      tarkovLockTypeChipsHtml({ key_id: "k1", lock_type: "trunk", needs_power: true }, classes),
    ).toContain("锁的类型：后备箱");
  });

  it("adds who owns and who brought for raid maps", () => {
    expect(
      tarkovLockKeyStatusLines("k1", {
        mode: "party",
        viewerId: 1,
        owns: [{ item_id: "k1", user_id: 1, display_name: "甲" }],
        brings: [{ item_id: "k1", user_id: 2, display_name: "乙" }],
      }),
    ).toEqual(["甲拥有这把钥匙。", "乙带了这把钥匙。"]);
    expect(tarkovLockKeyStatusLines("k1", { mode: "solo", viewerId: 1 })).toEqual([
      "没人拥有这把钥匙",
      "还没人声明带这把钥匙",
    ]);
    const html = tarkovLockTooltipHtml(
      { key_id: "k1", key_name: "工厂钥匙", lock_type: "door" },
      classes,
      { mode: "solo", viewerId: 1 },
    );
    expect(html).toContain("没人拥有这把钥匙");
    expect(html).toContain("还没人声明带这把钥匙");
    expect(html).not.toContain("没人拥有这把钥匙 还没人声明带这把钥匙");
    expect(html).toContain("lockTipStatus");
    expect(html).toContain("锁的类型：门");
  });

  it("escapes single quotes in lock tooltip html via shared escapeHtml", () => {
    const html = tarkovLockTooltipHtml(
      { key_id: "k1", key_name: "Boss's Room", lock_type: "door" },
      classes,
    );
    expect(html).toContain("Boss&#39;s Room");
  });
});
