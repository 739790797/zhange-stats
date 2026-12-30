import { describe, expect, it } from "vitest";
import {
  clampPageNumber,
  readAllowedInt,
  readCatalogSort,
  readPositiveInt,
  readRigKindFilter,
  TARKOV_TRADER_SEARCH_MAX_LENGTH,
  validateTraderSearchQuery,
} from "./tarkovQueryState";

describe("tarkovQueryState", () => {
  it("reads page numbers and ignores junk", () => {
    expect(readPositiveInt("3", 1)).toBe(3);
    expect(readPositiveInt("0", 1)).toBe(1);
    expect(readPositiveInt("-2", 1)).toBe(1);
    expect(readPositiveInt("foo", 1)).toBe(1);
  });

  it("reads page size only when allowed", () => {
    expect(readAllowedInt("50", 20, [20, 50, 100])).toBe(50);
    expect(readAllowedInt("7", 20, [20, 50, 100])).toBe(20);
  });

  it("reads catalog sort only when key and dir are valid", () => {
    expect(readCatalogSort("weight", "desc", ["weight", "price"])).toEqual({
      key: "weight",
      order: "descend",
    });
    expect(readCatalogSort("weight", "ascend", ["weight"])).toEqual({
      key: "weight",
      order: "ascend",
    });
    expect(readCatalogSort("grid", "desc", ["weight"])).toBeNull();
    expect(readCatalogSort("weight", "sideways", ["weight"])).toBeNull();
  });

  it("reads rig kind filter from the URL", () => {
    expect(readRigKindFilter(null)).toBe("all");
    expect(readRigKindFilter("plain")).toBe("plain");
    expect(readRigKindFilter("armored")).toBe("armored");
    expect(readRigKindFilter("guns")).toBe("all");
  });

  it("clamps page numbers to [1, lastPage] including empty results (RF-150)", () => {
    expect(clampPageNumber(1, 0, 20)).toBe(1);
    expect(clampPageNumber(5, 0, 20)).toBe(1);
    expect(clampPageNumber(1, 45, 20)).toBe(1);
    expect(clampPageNumber(3, 45, 20)).toBe(3);
    expect(clampPageNumber(9, 45, 20)).toBe(3);
    expect(clampPageNumber(0, 45, 20)).toBe(1);
    expect(clampPageNumber(-3, 45, 20)).toBe(1);
    expect(clampPageNumber(2, 40, 20)).toBe(2);
    expect(clampPageNumber(3, 40, 20)).toBe(2);
    expect(clampPageNumber(3, 40, 0)).toBe(3);
  });

  it("validates trader search query length by Unicode code points without truncating (RF-156)", () => {
    expect(TARKOV_TRADER_SEARCH_MAX_LENGTH).toBe(80);
    expect(validateTraderSearchQuery("a".repeat(79))).toEqual({
      trimmed: "a".repeat(79),
      length: 79,
      tooLong: false,
    });
    expect(validateTraderSearchQuery(`  ${"a".repeat(80)}  `)).toEqual({
      trimmed: "a".repeat(80),
      length: 80,
      tooLong: false,
    });
    expect(validateTraderSearchQuery("a".repeat(81))).toEqual({
      trimmed: "a".repeat(81),
      length: 81,
      tooLong: true,
    });
    expect(validateTraderSearchQuery("弹".repeat(80)).tooLong).toBe(false);
    expect(validateTraderSearchQuery("弹".repeat(81))).toEqual({
      trimmed: "弹".repeat(81),
      length: 81,
      tooLong: true,
    });
    // 80 emoji (surrogate pairs) = 80 Unicode code points, matches Python len()
    expect(validateTraderSearchQuery("😀".repeat(80))).toEqual({
      trimmed: "😀".repeat(80),
      length: 80,
      tooLong: false,
    });
    expect(validateTraderSearchQuery("😀".repeat(81)).tooLong).toBe(true);
  });
});
