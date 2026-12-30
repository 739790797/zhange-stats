import { describe, expect, it } from "vitest";
import {
  buildOnlineChartGeometry,
  computeNiceYAxisFromZero,
  formatPlayerCount,
  formatYAxisK,
} from "./tarkovOnlinePlayers";

describe("formatPlayerCount & formatYAxisK", () => {
  it("formats counts with commas and handles empty values", () => {
    expect(formatPlayerCount(34242)).toBe("34,242");
    expect(formatPlayerCount(0)).toBe("0");
    expect(formatPlayerCount(null)).toBe("—");
    expect(formatPlayerCount(undefined)).toBe("—");
  });

  it("formats Y-axis ticks using k notation", () => {
    expect(formatYAxisK(35000)).toBe("35k");
    expect(formatYAxisK(1500)).toBe("1.5k");
    expect(formatYAxisK(0)).toBe("0");
    expect(formatYAxisK(800)).toBe("800");
  });

  it("computes nice Y-axis starting at zero", () => {
    const empty = computeNiceYAxisFromZero(0);
    expect(empty.ticks[empty.ticks.length - 1]).toBe(0);
    expect(empty.yMax).toBe(40_000);

    const active = computeNiceYAxisFromZero(36220);
    expect(active.ticks[active.ticks.length - 1]).toBe(0);
    expect(active.yMax).toBeGreaterThanOrEqual(36220);
    expect(active.ticks.length).toBeGreaterThanOrEqual(4);
    expect(active.ticks.length).toBeLessThanOrEqual(5);
  });
});

describe("buildOnlineChartGeometry", () => {
  const todayStart = "2026-12-30T00:00:00+08:00";
  const todayEnd = "2026-12-31T00:00:00+08:00";

  it("keeps fixed 24h axis and Y min 0 even when empty", () => {
    const geom = buildOnlineChartGeometry([], 720, 228, {
      range: "today",
      windowStart: todayStart,
      windowEnd: todayEnd,
    });
    expect(geom.yMin).toBe(0);
    expect(geom.yTicks[geom.yTicks.length - 1]?.value).toBe(0);
    expect(geom.xTicks[0]?.label).toBe("00:00");
    expect(geom.xTicks[geom.xTicks.length - 1]?.label).toBe("24:00");
    expect(geom.segments).toHaveLength(0);
    expect(geom.isolatedPoints).toHaveLength(0);
  });

  it("splits discontinuous today samples into separate segments with gaps left blank", () => {
    const geom = buildOnlineChartGeometry(
      [
        { sampled_at: "2026-12-30T02:00:00+08:00", player_count: 20000 },
        { sampled_at: "2026-12-30T02:05:00+08:00", player_count: 21000 },
        // Gap > 20m
        { sampled_at: "2026-12-30T10:00:00+08:00", player_count: 35000 },
        // Gap > 20m
        { sampled_at: "2026-12-30T17:00:00+08:00", player_count: 36000 },
        { sampled_at: "2026-12-30T17:05:00+08:00", player_count: 36500 },
      ],
      720,
      228,
      {
        range: "today",
        windowStart: todayStart,
        windowEnd: todayEnd,
      },
    );
    expect(geom.yMin).toBe(0);
    expect(geom.segments).toHaveLength(2);
    expect(geom.isolatedPoints).toHaveLength(1);
    expect(geom.isolatedPoints[0]?.playerCount).toBe(35000);
    expect(geom.lastPoint?.playerCount).toBe(36500);
    // 17:05 should sit right of the plot midpoint (12:00)
    expect(geom.lastPoint!.x).toBeGreaterThan(geom.pad.left + geom.plotW * 0.65);
  });

  it("builds fixed Monday-Sunday axis with 6 daily dividers for week range", () => {
    const geom = buildOnlineChartGeometry(
      [
        { sampled_at: "2026-12-28T10:00:00+08:00", player_count: 22000 },
        { sampled_at: "2026-12-28T11:00:00+08:00", player_count: 24000 },
        // Gap > 2.5h
        { sampled_at: "2026-12-30T16:00:00+08:00", player_count: 36000 },
        { sampled_at: "2026-12-30T17:00:00+08:00", player_count: 35500 },
      ],
      720,
      228,
      {
        range: "week",
        windowStart: "2026-12-28T00:00:00+08:00",
        windowEnd: "2027-01-04T00:00:00+08:00",
      },
    );
    expect(geom.yMin).toBe(0);
    expect(geom.xTicks.map((t) => t.label)).toEqual([
      "周一",
      "周二",
      "周三",
      "周四",
      "周五",
      "周六",
      "周日",
    ]);
    expect(geom.dividers).toHaveLength(6);
    expect(geom.segments).toHaveLength(2);
    expect(geom.isolatedPoints).toHaveLength(0);
  });
});
