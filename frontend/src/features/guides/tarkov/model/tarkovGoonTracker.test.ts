import { describe, expect, it } from "vitest";
import {
  GOON_ACTIVE_TTL_SEC,
  GOON_FUTURE_SKEW_SEC,
  activeGoonMapSlug,
  evaluateGoonFreshness,
  formatGoonElapsed,
  goonSightingHint,
  isGoonMapSlug,
  sameGoonMap,
} from "./tarkovGoonTracker";

describe("tarkovGoonTracker", () => {
  it("exposes shared TTL and future skew thresholds", () => {
    expect(GOON_ACTIVE_TTL_SEC).toBe(3 * 3600);
    expect(GOON_FUTURE_SKEW_SEC).toBe(5 * 60);
  });

  it("only treats the four rotation maps as goon maps", () => {
    expect(isGoonMapSlug("customs")).toBe(true);
    expect(isGoonMapSlug("factory")).toBe(false);
    expect(sameGoonMap("customs", "customs")).toBe(true);
    expect(sameGoonMap("woods", "customs")).toBe(false);
  });

  it("formats elapsed time boundaries including future skew", () => {
    const now = Date.parse("2026-09-01T08:00:00Z");
    const at = (offsetSec: number) => new Date(now - offsetSec * 1000).toISOString();

    expect(formatGoonElapsed(at(44), now)).toBe("刚刚");
    expect(formatGoonElapsed(at(45), now)).toBe("刚刚");
    expect(formatGoonElapsed(at(59), now)).toBe("刚刚");
    expect(formatGoonElapsed(at(60), now)).toBe("1分钟前");
    expect(formatGoonElapsed(at(-300), now)).toBe("刚刚");
    expect(formatGoonElapsed(at(-301), now)).toBe("上报时间异常");
    expect(formatGoonElapsed(at(-3600), now)).toBe("上报时间异常");
    expect(
      formatGoonElapsed("2026-09-01T07:48:00+08:00", Date.parse("2026-09-01T08:00:00+08:00")),
    ).toBe("12分钟前");
    expect(formatGoonElapsed(at(3 * 3600), now)).toBe("3小时前");
    expect(formatGoonElapsed(at(2 * 86400), now)).toBe("2天前");
  });

  it("evaluates active, stale, and future-skewed freshness boundaries", () => {
    const now = Date.parse("2026-09-01T08:00:00Z");
    const at = (offsetSec: number) => new Date(now - offsetSec * 1000).toISOString();

    expect(
      evaluateGoonFreshness({ map_slug: "woods", seen_at: at(GOON_ACTIVE_TTL_SEC - 1) }, now),
    ).toBe("active");
    expect(
      evaluateGoonFreshness({ map_slug: "woods", seen_at: at(GOON_ACTIVE_TTL_SEC) }, now),
    ).toBe("active");
    expect(
      evaluateGoonFreshness({ map_slug: "woods", seen_at: at(GOON_ACTIVE_TTL_SEC + 1) }, now),
    ).toBe("stale");
    expect(evaluateGoonFreshness({ map_slug: "woods", seen_at: at(-300) }, now)).toBe("active");
    expect(evaluateGoonFreshness({ map_slug: "woods", seen_at: at(-301) }, now)).toBe(
      "future_skew",
    );
    expect(evaluateGoonFreshness({ map_slug: "woods", seen_at: at(-3600) }, now)).toBe(
      "future_skew",
    );
    expect(evaluateGoonFreshness({ map_slug: "woods", seen_at: at(60), stale: true }, now)).toBe(
      "stale",
    );
    expect(
      evaluateGoonFreshness({ map_slug: "woods", seen_at: at(60), future_skew: true }, now),
    ).toBe("future_skew");

    expect(activeGoonMapSlug({ map_slug: "woods", seen_at: at(60) }, now)).toBe("woods");
    expect(
      activeGoonMapSlug({ map_slug: "woods", seen_at: at(GOON_ACTIVE_TTL_SEC + 1) }, now),
    ).toBe("");
    expect(activeGoonMapSlug({ map_slug: "woods", seen_at: at(-301) }, now)).toBe("");
  });

  it("builds active, stale, and future-skewed sighting hints", () => {
    const now = Date.parse("2026-09-01T08:00:00Z");
    const at = (offsetSec: number) => new Date(now - offsetSec * 1000).toISOString();
    expect(goonSightingHint(at(12 * 60), now)).toBe("三狗出没（12分钟前上报）");
    expect(goonSightingHint(at(10), now)).toBe("三狗出没（刚刚上报）");
    expect(goonSightingHint(at(GOON_ACTIVE_TTL_SEC + 1), now)).toBe(
      "三狗历史（3小时前上报，已过期）",
    );
    expect(goonSightingHint(at(-301), now)).toBe("三狗历史（上报时间异常）");
    expect(goonSightingHint(at(60), now, { futureSkew: true })).toBe("三狗历史（上报时间异常）");
  });
});
