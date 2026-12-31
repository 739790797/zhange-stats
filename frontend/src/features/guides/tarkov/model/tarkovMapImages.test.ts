import { describe, expect, it } from "vitest";
import rawMaps from "@/features/guides/tarkov/data/tarkov-dev-maps.json";
import {
  findInteractiveMap,
  findRasterMap,
  floorLabel,
  svgFallbackUrl,
  type TarkovDevMapGroup,
} from "@/features/guides/tarkov/model/tarkovMapImages";

describe("tarkov map images", () => {
  it("resolves interactive customs with svg and tiles", () => {
    const layer = findInteractiveMap("customs");
    expect(layer?.key).toBe("customs");
    expect(layer?.svgPath).toContain("Customs.svg");
    expect(layer?.tilePath).toContain("customs_26-12-18");
    expect(layer?.bounds?.length).toBe(2);
    const icebreaker = findInteractiveMap("icebreaker");
    expect(icebreaker?.tilePath).toContain("maps.tarkov.dev/icebreaker/0_infirmary");
    expect(icebreaker?.bounds?.length).toBe(2);
    const terminal = findInteractiveMap("terminal");
    expect(terminal?.tilePath).toContain("maps.tarkov.dev/terminal/satellite");
  });

  it("uses factory interactive for night-factory alt map", () => {
    const layer = findInteractiveMap("night-factory", "factory");
    expect(layer?.key).toBe("factory");
    expect(layer?.svgPath).toContain("Factory.svg");
    expect(findInteractiveMap("factory-night")?.key).toBe("factory");
  });

  it("resolves lab alias via parent/group", () => {
    const layer = findInteractiveMap("lab");
    expect(layer?.tilePath).toContain("labs_v4");
  });

  it("falls back to 2d raster when asked", () => {
    const raster = findRasterMap("customs");
    expect(raster?.url).toBe("https://tarkov.dev/maps/customs-2d.jpg");
  });

  it("maps floor names and svg github fallback", () => {
    expect(floorLabel("1st Floor")).toBe("1 层");
    expect(floorLabel("2nd Floor")).toBe("2 层");
    expect(floorLabel("Technical")).toBe("技术层");
    expect(floorLabel("Infirmary")).toBe("医务室");
    expect(floorLabel("Officers' Deck")).toBe("军官甲板");
    expect(svgFallbackUrl("https://assets.tarkov.dev/maps/svg/Woods.svg")).toBe(
      "/api/guides/tarkov/map-svg/Woods.svg",
    );
  });

  it("translates every floor/layer name in maps.json", () => {
    const missing: string[] = [];
    for (const group of rawMaps as TarkovDevMapGroup[]) {
      for (const layer of group.maps || []) {
        for (const floor of layer.layers || []) {
          const name = String(floor.name || "").trim();
          if (name && floorLabel(name) === name) missing.push(name);
        }
      }
    }
    expect([...new Set(missing)]).toEqual([]);
  });
});
