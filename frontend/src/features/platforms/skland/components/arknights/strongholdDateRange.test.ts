import { describe, expect, it } from "vitest";
import type { StrongholdVersion } from "@/features/platforms/skland/api/strongholdApi";
import { dateRangeVersionLabel, dateShortcuts, versionDateShortcuts } from "./strongholdDateRange";

const version = (key: string, starts_at?: string, ends_at?: string): StrongholdVersion => ({
  key,
  label: "规程",
  starts_at,
  ends_at,
  resource_revision: { day: "2026-11-30", observed: true },
});

describe("Stronghold date shortcuts", () => {
  it("builds calendar shortcuts through today, starting the week on Monday", () => {
    expect(dateShortcuts("2026-12-01")).toEqual([
      ["今日", { start: "2026-12-01", end: "2026-12-01" }],
      ["本周", { start: "2026-11-30", end: "2026-12-01" }],
      ["本月", { start: "2026-12-01", end: "2026-12-01" }],
      ["本年", { start: "2026-01-01", end: "2026-12-01" }],
    ]);
    expect(Object.fromEntries(dateShortcuts("2026-12-06"))["本周"].start).toBe("2026-11-30");
  });

  it("uses native opening and closing times rather than resource capture dates", () => {
    const shortcuts = versionDateShortcuts(
      [
        version("oldest", "2026-09-01T16:00:00+08:00"),
        version("current", "2026-11-08T08:00:00Z", "2099-09-09T03:59:59+08:00"),
        version("unknown"),
        version("closed", "2026-09-30T16:00:00Z", "2026-11-08T16:00:00+08:00"),
        version("future", "2026-12-02T16:00:00+08:00"),
      ],
      "2026-12-01",
    );
    expect(shortcuts).toEqual([
      { key: "current", start: "2026-11-08", end: "2026-12-01", label: "规程 2026-11-08 至今" },
      {
        key: "closed",
        start: "2026-10-01",
        end: "2026-11-08",
        label: "规程 2026-10-01 至 2026-11-08",
      },
      {
        key: "oldest",
        start: "2026-09-01",
        end: "2026-09-30",
        label: "规程 2026-09-01 至 2026-09-30",
      },
    ]);
    expect(dateRangeVersionLabel({ start: "2026-11-30", end: "2026-12-01" }, shortcuts)).toBe(
      "2026年11月8日",
    );
    expect(dateRangeVersionLabel({ start: "2026-11-08", end: "2026-11-08" }, shortcuts)).toBe(
      "2 个",
    );
  });

  it("shows both versions on a same-day cutover with the closed version's end date", () => {
    const shortcuts = versionDateShortcuts(
      [version("old", "2026-11-08", "2026-12-01T06:00:00+08:00"), version("current", "2026-12-01")],
      "2026-12-01",
    );
    expect(shortcuts.map(({ end, label }) => [end, label])).toEqual([
      ["2026-12-01", "规程 2026-12-01 至今"],
      ["2026-12-01", "规程 2026-11-08 至 2026-12-01"],
    ]);
  });
});
