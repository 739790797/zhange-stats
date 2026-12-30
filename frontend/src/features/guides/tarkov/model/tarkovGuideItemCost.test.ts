import { describe, expect, it } from "vitest";
import { guideItemFleaCost, guideItemReqCount } from "./tarkovGuideItemCost";

describe("guideItemReqCount", () => {
  it("preserves explicit 0 and fractional counts while defaulting absent/invalid to 1", () => {
    expect(guideItemReqCount(0)).toBe(0);
    expect(guideItemReqCount("0")).toBe(0);
    expect(guideItemReqCount(0.5)).toBe(0.5);
    expect(guideItemReqCount(1.5)).toBe(1.5);
    expect(guideItemReqCount(undefined)).toBe(1);
    expect(guideItemReqCount(null)).toBe(1);
    expect(guideItemReqCount("")).toBe(1);
    expect(guideItemReqCount(false)).toBe(1);
    expect(guideItemReqCount(-1)).toBe(1);
    expect(guideItemReqCount(Number.NaN)).toBe(1);
  });
});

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

  it("treats count 0 as 0 cost and computes fractional counts exactly", () => {
    expect(
      guideItemFleaCost([
        { id: "zero", flea_price: 10000, count: 0 },
        { id: "zero_noprice", flea_price: null, count: 0 },
        { id: "half", flea_price: 1000, count: 0.5 },
        { id: "onehalf", flea_price: 2000, count: 1.5 },
      ]),
    ).toBe(3500);
  });

  it("returns null if any positive-count item lacks a positive finite flea price", () => {
    expect(
      guideItemFleaCost([
        { id: "a", flea_price: 10000 },
        { id: "b", flea_price: null },
      ]),
    ).toBeNull();
    expect(guideItemFleaCost([{ id: "a", flea_price: 0 }])).toBeNull();
    expect(guideItemFleaCost([{ id: "a", flea_price: Number.NaN }])).toBeNull();
  });

  it("skips non-consumed tool items when computing craft flea cost", () => {
    expect(
      guideItemFleaCost([
        { id: "wrench", flea_price: 99999, count: 1, tool: true },
        { id: "wire", flea_price: 10000, count: 2 },
      ]),
    ).toBe(20000);
    expect(guideItemFleaCost([{ id: "wrench", flea_price: null, count: 1, tool: true }])).toBe(0);
  });
});
