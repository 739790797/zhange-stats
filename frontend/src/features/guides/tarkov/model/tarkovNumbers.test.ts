import { describe, expect, it } from "vitest";
import { toFiniteNumber, toNonNegativeInt } from "./tarkovNumbers";

describe("tarkovNumbers", () => {
  it("parses finite numbers and numeric strings without coercing null/empty/bool to 0", () => {
    expect(toFiniteNumber(0)).toBe(0);
    expect(toFiniteNumber(-12.5)).toBe(-12.5);
    expect(toFiniteNumber(" 42.25 ")).toBe(42.25);
    expect(toFiniteNumber("0")).toBe(0);

    expect(toFiniteNumber(null)).toBeNull();
    expect(toFiniteNumber(undefined)).toBeNull();
    expect(toFiniteNumber("")).toBeNull();
    expect(toFiniteNumber("   ")).toBeNull();
    expect(toFiniteNumber(false)).toBeNull();
    expect(toFiniteNumber(true)).toBeNull();
    expect(toFiniteNumber(Number.NaN)).toBeNull();
    expect(toFiniteNumber(Number.POSITIVE_INFINITY)).toBeNull();
    expect(toFiniteNumber({})).toBeNull();
    expect(toFiniteNumber([])).toBeNull();
  });

  it("truncates non-negative ints and rejects negatives/empties", () => {
    expect(toNonNegativeInt(0)).toBe(0);
    expect(toNonNegativeInt("3.9")).toBe(3);
    expect(toNonNegativeInt(-1)).toBeNull();
    expect(toNonNegativeInt(null)).toBeNull();
    expect(toNonNegativeInt("")).toBeNull();
  });
});
