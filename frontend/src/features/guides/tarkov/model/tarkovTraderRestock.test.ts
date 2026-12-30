import { describe, expect, it } from "vitest";
import {
  REGULAR_TRADER_SLUGS,
  buildRestockDisplayRows,
  findDueRestockReminders,
  formatRestockCountdown,
  parseReminderStore,
  restockCycleKey,
} from "./tarkovTraderRestock";

describe("formatRestockCountdown", () => {
  const now = Date.parse("2026-12-30T10:00:00Z");

  it("formats <24h as HH:MM:SS, >=24h as DD:HH:MM:SS, zero as 即将补货, invalid as —", () => {
    expect(formatRestockCountdown("2026-12-30T10:05:03Z", now).text).toBe("00:05:03");
    expect(formatRestockCountdown("2026-12-30T11:24:10Z", now).text).toBe("01:24:10");
    expect(formatRestockCountdown("2026-12-31T12:05:09Z", now).text).toBe("01:02:05:09");
    expect(formatRestockCountdown("2026-12-30T10:00:00Z", now)).toEqual({
      text: "即将补货",
      remainingMs: 0,
      expired: true,
    });
    expect(formatRestockCountdown("", now)).toEqual({
      text: "—",
      remainingMs: null,
      expired: false,
    });
  });
});

describe("buildRestockDisplayRows", () => {
  const now = Date.parse("2026-12-30T10:00:00Z");

  it("filters to 11 regular traders, sorts ascending by remaining time, and normalizes progress", () => {
    const rows = buildRestockDisplayRows(
      [
        { slug: "taran", english: "Taran", reset_time: "2026-12-30T10:01:00Z" },
        { slug: "prapor", reset_time: "2026-12-30T11:00:00Z" },
        { slug: "therapist", reset_time: "2026-12-30T10:30:00Z" },
        { slug: "fence", reset_time: "2026-12-30T09:59:50Z" },
      ],
      now,
      "restock",
    );
    expect(rows).toHaveLength(REGULAR_TRADER_SLUGS.length);
    expect(rows.some((r) => r.slug === "taran")).toBe(false);
    expect(rows.slice(0, 3).map((r) => r.slug)).toEqual(["fence", "therapist", "prapor"]);
    expect(rows[0]!.progressRatio).toBe(0);
    expect(rows[1]!.progressRatio).toBeCloseTo(0.5, 5);
    expect(rows[2]!.progressRatio).toBe(1);
    expect(rows[rows.length - 1]!.countdownText).toBe("—");
  });

  it("respects default trader order", () => {
    const rows = buildRestockDisplayRows([], now, "default");
    expect(rows.map((r) => r.slug)).toEqual([...REGULAR_TRADER_SLUGS]);
  });
});

describe("reminder storage & dedupe", () => {
  it("keeps pvp and pve isolated and clamps lead minutes", () => {
    const store = parseReminderStore(
      JSON.stringify({
        pvp: { prapor: { leadMinutes: 120, updatedAt: 1 }, invalid: { leadMinutes: 5 } },
        pve: { therapist: { leadMinutes: -2, updatedAt: 2 } },
      }),
    );
    expect(store.pvp.prapor?.leadMinutes).toBe(60);
    expect(store.pvp.invalid).toBeUndefined();
    expect(store.pve.therapist?.leadMinutes).toBe(0);
    expect(store.pve.prapor).toBeUndefined();
  });

  it("fires once per restock cycle and ignores stale expired cycles", () => {
    const now = Date.parse("2026-12-30T10:00:00Z");
    const items = [
      { slug: "prapor", reset_time: "2026-12-30T10:02:00Z" },
      { slug: "therapist", reset_time: "2026-12-30T09:50:00Z" },
      { slug: "skier", reset_time: "2026-12-30T10:30:00Z" },
    ];
    const reminders = {
      prapor: { leadMinutes: 3, updatedAt: 1 },
      therapist: { leadMinutes: 3, updatedAt: 1 },
      skier: { leadMinutes: 3, updatedAt: 1 },
    };
    const fired = new Set<string>();
    const due = findDueRestockReminders("pvp", items, reminders, fired, now);
    expect(due.map((d) => d.slug)).toEqual(["prapor"]);

    fired.add(restockCycleKey("pvp", "prapor", "2026-12-30T10:02:00Z"));
    expect(findDueRestockReminders("pvp", items, reminders, fired, now)).toHaveLength(0);

    // Next restock cycle fires again
    const nextCycle = [{ slug: "prapor", reset_time: "2026-12-30T13:02:00Z" }];
    expect(
      findDueRestockReminders(
        "pvp",
        nextCycle,
        reminders,
        fired,
        Date.parse("2026-12-30T13:00:00Z"),
      ),
    ).toHaveLength(1);
  });
});
