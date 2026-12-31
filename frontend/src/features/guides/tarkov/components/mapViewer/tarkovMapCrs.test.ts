// @vitest-environment jsdom
import L from "leaflet";
import { describe, expect, it } from "vitest";
import rawMaps from "@/features/guides/tarkov/data/tarkov-dev-maps.json";
import {
  findInteractiveMap,
  type TarkovDevMapGroup,
} from "@/features/guides/tarkov/model/tarkovMapImages";
import { createBoundedTileLayer } from "./layers/base";
import {
  getBounds,
  getCRS,
  isTileWithinPixelBounds,
  isValidTilePyramidCoord,
  positionIsInBounds,
} from "./tarkovMapCrs";

type InternalTileLayer = L.TileLayer & {
  _map?: L.Map;
  _isValidTile: (coords: L.Coords) => boolean;
};

function coords(x: number, y: number, z: number): L.Coords {
  const pt = L.point(x, y) as L.Coords;
  pt.z = z;
  return pt;
}

describe("tarkovMapCrs tile bounds", () => {
  it("validates XYZ pyramid tile coordinate bounds strictly", () => {
    expect(isValidTilePyramidCoord({ x: 0, y: 0, z: 0 })).toBe(true);
    expect(isValidTilePyramidCoord({ x: 1, y: 0, z: 0 })).toBe(false);
    expect(isValidTilePyramidCoord({ x: -1, y: 0, z: 0 })).toBe(false);
    expect(isValidTilePyramidCoord({ x: 0, y: 0, z: -1 })).toBe(false);
    expect(isValidTilePyramidCoord({ x: 0, y: 3, z: 2 })).toBe(true);
    expect(isValidTilePyramidCoord({ x: 3, y: 3, z: 2 })).toBe(true);
    expect(isValidTilePyramidCoord({ x: -1, y: 3, z: 2 })).toBe(false);
    expect(isValidTilePyramidCoord({ x: 0, y: 4, z: 2 })).toBe(false);
    expect(isValidTilePyramidCoord({ x: 4, y: 3, z: 2 })).toBe(false);
    expect(isValidTilePyramidCoord({ x: 1.5, y: 0, z: 2 })).toBe(false);
  });

  it("blocks out-of-bounds tiles on icebreaker and terminal while keeping all valid tiles", () => {
    const icebreaker = findInteractiveMap("icebreaker")!;
    const iceCrs = getCRS(icebreaker);
    const iceBounds = getBounds(icebreaker.bounds)!;
    const iceTileSize = icebreaker.tileSize || 256;

    // 之前实测会触发 ERR_BLOCKED_BY_ORB 的越界瓦片必须全部拒绝
    expect(isTileWithinPixelBounds({ x: -1, y: 3, z: 2 }, iceCrs, iceTileSize, iceBounds)).toBe(
      false,
    );
    expect(isTileWithinPixelBounds({ x: 0, y: 4, z: 2 }, iceCrs, iceTileSize, iceBounds)).toBe(
      false,
    );
    // 破冰船细长船体在 z=2 仅占 x=0, y=0..3；x=1 超出 bounds 也应拒绝
    for (let y = 0; y <= 3; y += 1) {
      expect(isTileWithinPixelBounds({ x: 0, y, z: 2 }, iceCrs, iceTileSize, iceBounds)).toBe(true);
    }
    expect(isTileWithinPixelBounds({ x: 1, y: 0, z: 2 }, iceCrs, iceTileSize, iceBounds)).toBe(
      false,
    );

    const terminal = findInteractiveMap("terminal")!;
    const termCrs = getCRS(terminal);
    const termBounds = getBounds(terminal.bounds)!;
    const termTileSize = terminal.tileSize || 256;

    expect(isTileWithinPixelBounds({ x: -1, y: 3, z: 2 }, termCrs, termTileSize, termBounds)).toBe(
      false,
    );
    expect(isTileWithinPixelBounds({ x: 3, y: 4, z: 2 }, termCrs, termTileSize, termBounds)).toBe(
      false,
    );
    for (let x = 0; x <= 3; x += 1) {
      for (let y = 0; y <= 3; y += 1) {
        expect(isTileWithinPixelBounds({ x, y, z: 2 }, termCrs, termTileSize, termBounds)).toBe(
          true,
        );
      }
    }
  });

  it("never accepts negative or >= 2^z tiles on any interactive tiled map in tarkov-dev-maps.json", () => {
    const groups = rawMaps as TarkovDevMapGroup[];
    let checkedMaps = 0;

    for (const group of groups) {
      for (const layer of group.maps || []) {
        if (layer.projection !== "interactive" || !layer.tilePath) continue;
        checkedMaps += 1;
        const crs = getCRS(layer);
        const bounds = getBounds(layer.bounds);
        expect(bounds, `${group.normalizedName} bounds`).toBeDefined();
        const tileSize = layer.tileSize || 256;
        const tileLayer = createBoundedTileLayer(layer.tilePath, {
          tileSize,
          bounds,
          maxNativeZoom: layer.maxZoom ?? 5,
        }) as InternalTileLayer;
        tileLayer._map = {
          options: { crs },
          unproject: (point: L.PointExpression, zoom?: number) =>
            crs.pointToLatLng(L.point(point), zoom ?? 0),
          wrapLatLngBounds: (box: L.LatLngBounds) => box,
        } as unknown as L.Map;

        const minZ = layer.minZoom ?? 1;
        const maxZ = Math.min(layer.maxZoom ?? 5, 4);
        for (let z = minZ; z <= maxZ; z += 1) {
          const limit = 2 ** z;
          let validCount = 0;
          for (let x = -2; x <= limit + 1; x += 1) {
            for (let y = -2; y <= limit + 1; y += 1) {
              const accepted = tileLayer._isValidTile(coords(x, y, z));
              const inPyramid = x >= 0 && y >= 0 && x < limit && y < limit;
              if (!inPyramid) {
                expect(
                  accepted,
                  `${group.normalizedName} should reject OOB tile ${z}/${x}/${y}`,
                ).toBe(false);
              } else if (accepted) {
                validCount += 1;
              }
            }
          }
          expect(validCount, `${group.normalizedName} z=${z} valid tile count`).toBeGreaterThan(0);
        }
      }
    }

    expect(checkedMaps).toBeGreaterThanOrEqual(11);
  });

  it("clips out-of-bounds positions against interactive map bounds like tarkov.dev", () => {
    const factory = findInteractiveMap("factory")!;
    expect(positionIsInBounds({ x: 0, z: 0 }, factory.bounds)).toBe(true);
    expect(positionIsInBounds({ x: 9999, z: 9999 }, factory.bounds)).toBe(false);
    expect(positionIsInBounds({ x: null, z: 0 }, factory.bounds)).toBe(false);
    expect(positionIsInBounds({ x: Number.NaN, z: 0 }, factory.bounds)).toBe(false);
    // 缺 bounds 时放行有效坐标
    expect(positionIsInBounds({ x: 9999, z: 9999 }, undefined)).toBe(true);
    // bounds 两角顺序反转也能正确归一化
    expect(
      positionIsInBounds({ x: 10, z: -5 }, [
        [100, 50],
        [-20, -30],
      ]),
    ).toBe(true);
    expect(
      positionIsInBounds({ x: -21, z: -5 }, [
        [100, 50],
        [-20, -30],
      ]),
    ).toBe(false);
  });
});
