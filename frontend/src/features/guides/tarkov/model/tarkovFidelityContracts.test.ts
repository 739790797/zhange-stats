import { describe, expect, it } from "vitest";
import rawMaps from "@/features/guides/tarkov/data/tarkov-dev-maps.json";
import {
  buildHomeSearchIndex,
  buildTarkovMapCards,
  buildTarkovTraderCards,
  TARKOV_MAPS,
  TARKOV_TRADERS,
} from "./tarkovHomeNav";
import { formatPropertyList } from "./tarkovItemFormat";
import {
  baseFloorLabel,
  deriveInteractiveMapThumb,
  findInteractiveMap,
  floorLabel,
  type TarkovDevMapGroup,
} from "./tarkovMapImages";
import {
  extractKindsPresent,
  TARKOV_EXTRACT_KIND_LABELS,
  tarkovExtractFactionCaption,
  tarkovExtractKind,
} from "./tarkovMapExtracts";
import { raidPrepMapOptions } from "./tarkovMapSlugs";
import { tarkovMapThumbUrl } from "./tarkovMapThumbs";
import { collectRaidPrepFailChips } from "./tarkovRaidPrepText";

describe("tarkov upstream data fidelity contracts", () => {
  it("validates every interactive map in tarkov-dev-maps.json for bounds, transform, basemap, floor zh, and thumb sync", () => {
    const groups = rawMaps as TarkovDevMapGroup[];
    let interactiveCount = 0;

    for (const group of groups) {
      const slug = (group.normalizedName || "").trim();
      expect(slug).not.toBe("");
      const interactive = (group.maps || []).find((layer) => layer.projection === "interactive");
      if (!interactive) {
        expect(tarkovMapThumbUrl(slug)).toBe("");
        continue;
      }
      interactiveCount += 1;

      expect(interactive.bounds?.length, `${slug} bounds`).toBe(2);
      for (const corner of interactive.bounds || []) {
        expect(corner.length).toBeGreaterThanOrEqual(2);
        expect(Number.isFinite(corner[0])).toBe(true);
        expect(Number.isFinite(corner[1])).toBe(true);
      }
      expect(interactive.transform?.length, `${slug} transform`).toBe(4);
      for (const n of interactive.transform || []) {
        expect(Number.isFinite(n)).toBe(true);
      }

      const hasTile = Boolean((interactive.tilePath || "").trim());
      const hasSvg = Boolean((interactive.svgPath || "").trim());
      expect(hasTile || hasSvg, `${slug} must provide tilePath or svgPath`).toBe(true);
      if (hasTile) {
        expect(interactive.tilePath).toContain("{z}");
        expect(interactive.tilePath).toContain("{x}");
        expect(interactive.tilePath).toContain("{y}");
      }

      const baseLabel = (interactive.layerLabel || "").trim();
      if (baseLabel) {
        expect(
          floorLabel(baseLabel),
          `${slug} layerLabel ${baseLabel} must be translated`,
        ).not.toBe(baseLabel);
      }

      for (const floor of interactive.layers || []) {
        const name = (floor.name || "").trim();
        if (!name) continue;
        expect(floorLabel(name), `${slug} floor ${name} must be translated`).not.toBe(name);
      }

      const expectedThumb = deriveInteractiveMapThumb(interactive);
      expect(expectedThumb).not.toBe("");
      expect(tarkovMapThumbUrl(slug)).toBe(expectedThumb);
      for (const alt of interactive.altMaps || []) {
        expect(tarkovMapThumbUrl(alt)).toBe(expectedThumb);
      }
    }

    expect(interactiveCount).toBeGreaterThanOrEqual(13);
    expect(baseFloorLabel(findInteractiveMap("icebreaker"))).toBe("医务室 (0)");
    expect(baseFloorLabel(findInteractiveMap("customs"))).toBe("地面");
    expect(tarkovMapThumbUrl("end-of-the-line")).toBe("");
    expect(tarkovMapThumbUrl("unreleased-future-map")).toBe("");
  });

  it("keeps map and trader nav open so upstream additions are appended after curated order", () => {
    const curatedReadyIds = TARKOV_MAPS.filter((item) => !item.comingSoon).map((item) => item.id);
    const mergedMaps = buildTarkovMapCards([
      { slug: "customs", name: "海关", english: "Customs" },
      { slug: "end-of-the-line", name: "末路", english: "End of the Line" },
      { slug: "suburbs-dlc", name: "郊区", english: "Suburbs" },
    ]);
    const ids = mergedMaps.map((item) => item.id);
    expect(ids.slice(0, curatedReadyIds.length)).toEqual(curatedReadyIds);
    expect(ids).toContain("end-of-the-line");
    expect(ids).toContain("suburbs-dlc");
    // 新增可玩地图排在 comingSoon 占位项之前
    expect(ids.indexOf("suburbs-dlc")).toBeLessThan(ids.indexOf("openworld"));
    expect(mergedMaps.find((item) => item.id === "suburbs-dlc")).toMatchObject({
      label: "郊区",
      href: "/guides/tarkov/maps/suburbs-dlc",
      status: "ready",
    });

    const raidOptions = raidPrepMapOptions([
      { slug: "suburbs-dlc", name: "郊区", english: "Suburbs" },
    ]);
    expect(raidOptions.some((opt) => opt.id === "suburbs-dlc")).toBe(true);

    const curatedTraderIds = TARKOV_TRADERS.map((item) => item.id);
    const mergedTraders = buildTarkovTraderCards([
      { id: "54cb50c76803fa8b248b4571", slug: "prapor", english: "Prapor", name: "Prapor" },
      { id: "699999999999999999999999", slug: "driver-new", english: "New Trader", name: "新商人" },
    ]);
    expect(mergedTraders.map((item) => item.id).slice(0, curatedTraderIds.length)).toEqual(
      curatedTraderIds,
    );
    expect(mergedTraders[mergedTraders.length - 1]).toMatchObject({
      id: "driver-new",
      english: "New Trader",
      href: "/guides/tarkov/traders/driver-new",
      status: "ready",
    });

    const searchIndex = buildHomeSearchIndex({
      maps: [{ slug: "suburbs-dlc", name: "郊区", english: "Suburbs" }],
      traders: [{ slug: "driver-new", english: "New Trader", name: "新商人" }],
    });
    expect(searchIndex.some((hit) => hit.group === "地图" && hit.id === "suburbs-dlc")).toBe(true);
    expect(searchIndex.some((hit) => hit.group === "商人" && hit.id === "driver-new")).toBe(true);
  });

  it("exposes unknown scalar item properties and unknown task fail conditions losslessly", () => {
    const props = formatPropertyList({
      ergonomics: 12,
      upstreamExperimentalStat: 99,
      upstreamCustomLabel: "Thermal Shield",
    });
    expect(props.some((row) => row.key === "ergonomics")).toBe(true);
    expect(props.find((row) => row.key === "upstreamExperimentalStat")).toMatchObject({
      value: "99",
    });
    expect(props.find((row) => row.key === "upstreamCustomLabel")).toMatchObject({
      value: "Thermal Shield",
    });

    const failChips = collectRaidPrepFailChips([
      {
        id: "fc-new-1",
        type: "upstreamNovelFailType",
        description: "不得在夜间使用手电",
      },
    ]);
    expect(failChips).toHaveLength(1);
    expect(failChips[0]?.text).toContain("不得在夜间使用手电");
  });

  it("keeps variant unspecified extract factions distinct from shared extracts", () => {
    const nightFactoryExtracts = [{ faction: "—" }, { faction: "" }, { faction: "转图" }];
    expect(extractKindsPresent(nightFactoryExtracts)).toEqual(["unknown", "transit"]);
    expect(tarkovExtractKind("—")).toBe("unknown");
    expect(TARKOV_EXTRACT_KIND_LABELS.unknown).toBe("未标注阵营");
    expect(tarkovExtractFactionCaption("—")).toBe("未标注阵营（上游未提供）");
  });
});
