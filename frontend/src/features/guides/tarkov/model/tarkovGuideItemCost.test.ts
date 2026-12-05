import { describe, expect, it } from "vitest";
import { guideItemFleaCost } from "./tarkovGuideItemCost";

describe("guideItemFleaCost", () => {
  it("returns 0 for empty or undefined lists", () => {
    expect(guideItemFleaCost(undefined)).toBe(0);
    expect(guideItemFleaCost([])).toBe(0);
  });

  it("sums price * count with default count of 1", () => {
    expect(
      guideItemFleaCost([
        { id: "a", flea_price: 10000, count: 2 },
        { id: "b", flea_price: 5500 },
      ]),
    ).toBe(25500);
  });

  it("returns null if any item lacks a positive finite flea price", () => {
    expect(
      guideItemFleaCost([
        { id: "a", flea_price: 10000 },
        { id: "b", flea_price: null },
      ]),
    ).toBeNull();
    expect(guideItemFleaCost([{ id: "a", flea_price: 0 }])).toBeNull();
    expect(guideItemFleaCost([{ id: "a", flea_price: Number.NaN }])).toBeNull();
  });
});
