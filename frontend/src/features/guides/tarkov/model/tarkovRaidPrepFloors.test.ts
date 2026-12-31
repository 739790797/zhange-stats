import { describe, expect, it } from "vitest";
import { findInteractiveMap } from "@/features/guides/tarkov/model/tarkovMapImages";
import {
  mapLayerFloorBands,
  overlayFloorForPoint,
  overlayFloorForSpan,
  overlayVisibleOnFloor,
  resolveOverlayFloorForSpan,
} from "./tarkovRaidPrepFloors";

describe("RF-073 height gap floor selection vs visibility", () => {
  const groundAndSecond = mapLayerFloorBands({
    heightRange: [-6, 10],
    layers: [{ name: "2nd Floor", extents: [{ height: [12, 20] }] }],
  });

  it("keeps auto-selected floor visible for points inside a bracketed height gap", () => {
    const span = { min: 11.5, max: 11.5 };
    const decision = resolveOverlayFloorForSpan(span, groundAndSecond);
    expect(decision).toEqual({
      floor: "2nd Floor",
      match: "nearest",
      reason: "gap-nearest",
      distance: 0.5,
    });
    const picked = overlayFloorForSpan(span, groundAndSecond);
    expect(picked).toBe("2nd Floor");
    expect(overlayVisibleOnFloor(span, picked, groundAndSecond)).toBe(true);
    expect(overlayVisibleOnFloor(span, "", groundAndSecond)).toBe(false);
  });

  it("keeps auto-selected floor visible for 0.1m gaps and matches upstream icebreaker layers", () => {
    const gapped = mapLayerFloorBands({
      heightRange: [15.5, 18.9],
      layers: [
        { name: "Infirmary", extents: [{ height: [18.92, 19.56] }] },
        { name: "Helipad (1)", extents: [{ height: [19.57, 22.1] }] },
      ],
    });
    const nearHelipad = { min: 19.568, max: 19.568 };
    const picked = overlayFloorForPoint(19.568, gapped);
    expect(picked).toBe("Helipad (1)");
    expect(overlayVisibleOnFloor(nearHelipad, picked, gapped)).toBe(true);
    expect(overlayVisibleOnFloor(nearHelipad, "Infirmary", gapped)).toBe(false);

    const icebreaker = findInteractiveMap("icebreaker");
    const realBands = mapLayerFloorBands(icebreaker);
    expect(overlayFloorForPoint(21.5, realBands)).toBe("Helipad (1)");
    expect(overlayFloorForPoint(19.0, realBands)).toBe("");
  });

  it("preserves closed-interval boundaries as exact hits without leaking to neighbors", () => {
    const touching = mapLayerFloorBands({
      heightRange: [-6, 10],
      layers: [{ name: "2nd Floor", extents: [{ height: [10, 15] }] }],
    });
    expect(overlayVisibleOnFloor({ min: 10, max: 10 }, "", touching)).toBe(false);
    expect(overlayVisibleOnFloor({ min: 10, max: 10 }, "2nd Floor", touching)).toBe(true);
    expect(overlayFloorForPoint(10, touching)).toBe("2nd Floor");
  });

  it("preserves cross-floor zone overlap visibility", () => {
    const touching = mapLayerFloorBands({
      heightRange: [-6, 10],
      layers: [{ name: "2nd Floor", extents: [{ height: [10, 15] }] }],
    });
    const span = { min: 2, max: 11.5 };
    expect(overlayFloorForSpan(span, touching)).toBe("");
    expect(overlayVisibleOnFloor(span, "", touching)).toBe(true);
    expect(overlayVisibleOnFloor(span, "2nd Floor", touching)).toBe(true);
  });

  it("keeps missing height on ground only and out-of-bounds height hidden on bounded floor", () => {
    expect(overlayFloorForSpan(null, groundAndSecond)).toBe("");
    expect(overlayVisibleOnFloor(null, "", groundAndSecond)).toBe(true);
    expect(overlayVisibleOnFloor(null, "2nd Floor", groundAndSecond)).toBe(false);

    const bounded = mapLayerFloorBands({
      heightRange: [-1000, 2],
      layers: [
        {
          name: "2nd Floor",
          extents: [
            {
              height: [2.7, 6.5],
              bounds: [
                [
                  [10, 10],
                  [20, 20],
                ],
              ],
            },
            {
              height: [14, 15],
              bounds: [
                [
                  [400, -40],
                  [450, -90],
                ],
              ],
            },
          ],
        },
      ],
    });
    expect(
      overlayVisibleOnFloor({ min: 14.5, max: 14.5 }, "2nd Floor", bounded, { x: 15, z: 15 }),
    ).toBe(false);
    expect(overlayFloorForPoint(14.5, bounded, { x: 420, z: -60 })).toBe("2nd Floor");
    expect(
      overlayVisibleOnFloor({ min: 14.5, max: 14.5 }, "2nd Floor", bounded, { x: 420, z: -60 }),
    ).toBe(true);
    expect(resolveOverlayFloorForSpan(null, groundAndSecond)).toEqual({
      floor: "",
      match: "unknown",
      reason: "missing-height",
    });
    expect(
      resolveOverlayFloorForSpan({ min: 14.5, max: 14.5 }, bounded, { x: 15, z: 15 }),
    ).toMatchObject({
      match: "nearest",
      reason: "out-of-range-nearest",
    });
    expect(resolveOverlayFloorForSpan({ min: 14.5, max: 14.5 }, [], { x: 15, z: 15 })).toEqual({
      floor: "",
      match: "unknown",
      reason: "no-bands",
    });
  });
});
