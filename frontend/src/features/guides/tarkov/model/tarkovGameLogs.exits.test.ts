import { describe, expect, it } from "vitest";
import {
  historyRaidsFromSessions,
  logPhaseFromParsed,
  parseTarkovLogBundle,
  parseTarkovLogText,
  toRaidLogImportRows,
  type TarkovLogBundleMemo,
} from "./tarkovGameLogs";

const clock = (second: number) => `2026-01-01 12:00:${String(second).padStart(2, "0")}.000`;
const line = (second: number, text: string) => `${clock(second)}|x|Info|application|${text}`;
const match = (second: number, id = "ABC123", location = "Woods") =>
  line(
    second,
    `TRACE-NetworkGameCreate profileStatus: RaidMode: Online, Location: ${location}, shortId: ${id}`,
  );
const start = (second: number) => line(second, "GameStarted");
const stop = (second: number) => line(second, "EFT.NetworkGame`1:GameStopping()");
const notify = (second: number, shortId = "ABC123", location = "Woods") =>
  [line(second, "Got notification | UserMatchOver"), JSON.stringify({ shortId, location })].join(
    "\n",
  );
const prepare = line(3, "PrepareSelectedProfileLocally ProfileId:abc AccountId:1");
const app = { name: "application.log", text: [match(1), start(2)].join("\n") };
const expected = {
  raid_id: "ABC123",
  started_at: clock(2),
  ended_at: clock(3),
  raid_mode: "online",
  map_id: "woods",
  reconnected: false,
};

describe("raid exit signals", () => {
  it.each([
    ["output first", stop(3), notify(4)],
    ["notification first", notify(3), stop(4)],
    ["same clock", stop(3), notify(3)],
    ["repeated notification", notify(3), notify(4)],
    ["profile preparation", prepare, notify(4)],
    ["output only", stop(3), ""],
    ["notification only", notify(3), ""],
  ])("keeps a single complete raid at the first exit (%s)", (_, first, next) => {
    const parsed = parseTarkovLogText([app.text, first, next].join("\n"));
    const sessions = [{ folder: "log_a", parsed }];
    expect(toRaidLogImportRows(sessions)).toMatchObject([expected]);
    expect(historyRaidsFromSessions(sessions)).toHaveLength(1);
    expect(logPhaseFromParsed(parsed)).toMatchObject({
      kind: "raid_exited",
      at: clock(3),
      raidMode: "online",
    });
  });

  it("replays rotated shards in either file order without losing the initial exit", () => {
    const memo: TarkovLogBundleMemo = new WeakMap();
    const output = { name: "output.log", text: stop(3) };
    const notification = { name: "notifications.log", text: notify(4) };
    const parts = [notification, output, app];
    for (const input of [
      [app, output],
      parts,
      [...parts].reverse(),
      [...parts, { ...notification, name: "notifications_001.log" }],
    ]) {
      const parsed = parseTarkovLogBundle(input, memo);
      expect(parsed).toEqual(parseTarkovLogBundle(input));
      expect(toRaidLogImportRows([{ folder: "log_a", parsed }])).toMatchObject([expected]);
    }
  });

  it("fills missing location without changing the original start, mode or end", () => {
    const parsed = parseTarkovLogText(
      [match(1, "ABC123", ""), start(2), stop(3), notify(4)].join("\n"),
    );
    expect(toRaidLogImportRows([{ folder: "log_a", parsed }])).toMatchObject([
      { ...expected, location: "Woods", map_label: "森林" },
    ]);
  });

  it("keeps the first dated exit when the notification initially lacks a clock", () => {
    const parsed = parseTarkovLogText([notify(3).slice(clock(3).length), notify(4)].join("\n"));
    expect(parsed.raids).toMatchObject([{ raidId: "ABC123", endedAt: clock(4) }]);
  });

  it("attaches the first late exit to a displaced raid without closing the next one", () => {
    const lines = [app.text, match(4, "DEF456", "bigmap"), start(5), notify(6), notify(7)];
    const active = parseTarkovLogText(lines.join("\n"));
    expect(logPhaseFromParsed(active)).toMatchObject({ kind: "raid_started", raidId: "DEF456" });
    const parsed = parseTarkovLogText(
      [...lines, stop(8), notify(9, "DEF456", "bigmap")].join("\n"),
    );
    expect(toRaidLogImportRows([{ folder: "log_a", parsed }])).toMatchObject([
      { raid_id: "DEF456", started_at: clock(5), ended_at: clock(8), map_id: "customs" },
      { ...expected, ended_at: clock(6) },
    ]);
  });

  it("does not end a new raid when a late notification arrives after its reconnect", () => {
    const parsed = parseTarkovLogText(
      [app.text, stop(3), match(4, "DEF456"), start(5), match(6, "DEF456"), notify(7)].join("\n"),
    );
    expect(parsed.raids).toMatchObject([
      { raidId: "ABC123", startedAt: clock(2), endedAt: clock(3) },
      { raidId: "DEF456", startedAt: clock(5), reconnected: true },
    ]);
    expect(logPhaseFromParsed(parsed)).toMatchObject({ kind: "raid_started", raidId: "DEF456" });
  });

  it("does not consume a new map load while closing the previous raid", () => {
    const parsed = parseTarkovLogText(
      [
        app.text,
        stop(3),
        line(4, "scene preset path:maps/bigmap.bundle"),
        notify(5),
        start(6),
      ].join("\n"),
    );
    expect(parsed.raids).toMatchObject([
      { raidId: "ABC123", mapId: "woods", endedAt: clock(3) },
      { raidId: "", mapId: "customs", startedAt: clock(6) },
    ]);
  });

  it("keeps the current match phase and clock when an earlier raid exits again", () => {
    const parsed = parseTarkovLogText(
      [app.text, stop(3), match(4, "DEF456"), notify(5)].join("\n"),
    );
    expect(logPhaseFromParsed(parsed)).toMatchObject({
      kind: "match_found",
      at: clock(4),
      raidId: "DEF456",
    });
  });

  it("allows a new start without a match ID to receive its own exit on the new map", () => {
    const parsed = parseTarkovLogText(
      [
        app.text,
        stop(3),
        line(4, "scene preset path:maps/bigmap.bundle"),
        start(5),
        notify(6),
        notify(7, "ABC123", "bigmap"),
      ].join("\n"),
    );
    expect(parsed.raids).toMatchObject([
      { raidId: "ABC123", mapId: "woods", endedAt: clock(3) },
      { raidId: "ABC123", mapId: "customs", startedAt: clock(5), endedAt: clock(7) },
    ]);
  });

  it("retains the matched map when a repeated notice carries a conflicting location", () => {
    const parsed = parseTarkovLogText(
      [app.text, stop(3), notify(4, "ABC123", "bigmap")].join("\n"),
    );
    expect(toRaidLogImportRows([{ folder: "log_a", parsed }])).toMatchObject([expected]);
  });

  it("does not combine separate exits from a shared map alone", () => {
    const parsed = parseTarkovLogText([notify(3, ""), notify(4, "DEF456")].join("\n"));
    expect(parsed.raids).toMatchObject([
      { raidId: "", endedAt: clock(3), mapId: "woods" },
      { raidId: "DEF456", endedAt: clock(4), mapId: "woods" },
    ]);
  });

  it("preserves two distinct starts on the same map even when the short ID is reused", () => {
    const parsed = parseTarkovLogText(
      [app.text, stop(3), notify(4), match(5), start(6), notify(7), stop(8)].join("\n"),
    );
    expect(toRaidLogImportRows([{ folder: "log_a", parsed }])).toMatchObject([
      { ...expected, started_at: clock(6), ended_at: clock(7) },
      expected,
    ]);
  });

  it("keeps the reused ID active when the previous map reports a late exit", () => {
    const parsed = parseTarkovLogText(
      [app.text, stop(3), match(4, "ABC123", "bigmap"), start(5), notify(6)].join("\n"),
    );
    expect(logPhaseFromParsed(parsed)).toMatchObject({
      kind: "raid_started",
      mapId: "customs",
      at: clock(5),
    });
  });

  it("keeps conflicting identities separate instead of guessing from the exit time or map", () => {
    const parsed = parseTarkovLogText([app.text, stop(3), notify(4, "DEF456")].join("\n"));
    expect(parsed.raids).toMatchObject([
      { raidId: "ABC123", startedAt: clock(2), endedAt: clock(3) },
      { raidId: "DEF456", endedAt: clock(4) },
    ]);
  });

  it("RF-119: preserves first trusted startedAt across reconnects and conflicting map notices", () => {
    const parsed = parseTarkovLogText(
      [match(1, "ABC123", "Woods"), start(2), match(5, "ABC123", "bigmap"), start(6), stop(9)].join(
        "\n",
      ),
    );
    expect(parsed.raids).toMatchObject([
      {
        raidId: "ABC123",
        mapId: "woods",
        location: "Woods",
        startedAt: clock(2),
        endedAt: clock(9),
        reconnected: true,
      },
    ]);
  });

  it("RF-119: flushes an unclosed raid when map_loading switches to another map", () => {
    const parsed = parseTarkovLogText(
      [
        match(1, "ABC123", "Woods"),
        start(2),
        line(10, "scene preset path:maps/bigmap.bundle"),
        start(12),
        stop(20),
      ].join("\n"),
    );
    expect(parsed.raids).toHaveLength(2);
    expect(parsed.raids[0]).toMatchObject({
      raidId: "ABC123",
      mapId: "woods",
      location: "Woods",
      startedAt: clock(2),
    });
    expect(parsed.raids[0]?.endedAt).toBeUndefined();
    expect(parsed.raids[1]).toMatchObject({
      raidId: "",
      mapId: "customs",
      startedAt: clock(12),
      endedAt: clock(20),
    });
  });
});
