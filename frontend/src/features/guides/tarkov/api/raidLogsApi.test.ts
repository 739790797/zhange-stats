import { afterEach, describe, expect, it, vi } from "vitest";
import { client } from "@/shared/api/http";
import {
  fetchTarkovRaidLogs,
  importTarkovRaidLogs,
  joinTarkovRaidRoom,
  sanitizeTarkovRaidLogImportRow,
} from "./guidesApi";

describe("raid-logs API helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("trims and lowercases mapId and omits whitespace-only mapId", async () => {
    const get = vi.spyOn(client, "get").mockResolvedValue({ data: { items: [] } });
    await fetchTarkovRaidLogs({ mapId: "  Woods  ", limit: 8 });
    expect(get).toHaveBeenLastCalledWith("/guides/tarkov/raid-logs", {
      params: { map_id: "woods", limit: 8 },
      timeout: 30_000,
    });

    await fetchTarkovRaidLogs({ mapId: "   " });
    expect(get).toHaveBeenLastCalledWith("/guides/tarkov/raid-logs", {
      params: { limit: 30 },
      timeout: 30_000,
    });
  });

  it("omits replace by default and forwards replace: true only when requested", async () => {
    const post = vi.spyOn(client, "post").mockResolvedValue({
      data: { inserted: 0, updated: 0, unchanged: 0, skipped: 0, total: 0 },
    });
    const rows = [
      {
        folder: "log_a",
        raid_id: "PQXKR6",
        location: "",
        map_id: "",
        map_label: "",
        raid_mode: "",
        session_mode: "",
        started_at: "",
        ended_at: "",
        reconnected: false,
        aborted: false,
      },
    ];
    await importTarkovRaidLogs(rows);
    expect(post).toHaveBeenLastCalledWith(
      "/guides/tarkov/raid-logs",
      { raids: rows },
      { timeout: 60_000 },
    );

    await importTarkovRaidLogs(rows, { replace: true });
    expect(post).toHaveBeenLastCalledWith(
      "/guides/tarkov/raid-logs",
      { raids: rows, replace: true },
      { timeout: 60_000 },
    );
  });

  it("RF-046: sanitizes invalid outbound location and map_id per row without dropping valid siblings", async () => {
    const post = vi.spyOn(client, "post").mockResolvedValue({
      data: { inserted: 2, updated: 0, unchanged: 0, skipped: 0, total: 2 },
    });
    const badRow = {
      folder: "log_a",
      raid_id: "BAD1",
      location: "../etc/passwd",
      map_id: "m".repeat(65),
      map_label: "本地展示标签",
      raid_mode: "online",
      session_mode: "regular",
      started_at: "2026-08-30 10:00:00.000",
      ended_at: "",
      reconnected: false,
      aborted: false,
    };
    const commaRow = {
      ...badRow,
      raid_id: "COMMA1",
      location: "Woods, east",
      map_id: "woods",
    };
    const okRow = {
      ...badRow,
      raid_id: "OK1",
      location: "Shoreline",
      map_id: "shoreline",
      map_label: "海岸线",
    };
    const nonStringRow = {
      ...badRow,
      raid_id: "NONSTR",
      location: 123 as unknown as string,
      map_id: "森林",
    };
    expect(sanitizeTarkovRaidLogImportRow(badRow).diagnostics).toEqual([
      expect.objectContaining({ field: "location", reason: "path_like" }),
      expect.objectContaining({ field: "map_id", reason: "too_long" }),
    ]);

    await importTarkovRaidLogs([badRow, commaRow, nonStringRow, okRow]);
    expect(post).toHaveBeenLastCalledWith(
      "/guides/tarkov/raid-logs",
      {
        raids: [
          { ...badRow, location: "", map_id: "" },
          { ...commaRow, location: "", map_id: "woods" },
          { ...nonStringRow, location: "", map_id: "" },
          okRow,
        ],
      },
      { timeout: 60_000 },
    );
  });
});

describe("RF-134: joinTarkovRaidRoom omits deprecated game_mode", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not send game_mode in POST body even for legacy callers", async () => {
    const post = vi.spyOn(client, "post").mockResolvedValue({
      data: { public_id: "ab12cd34", game_mode: "pve" },
    });

    await joinTarkovRaidRoom("ab12cd34", { gameMode: "pvp" });
    expect(post).toHaveBeenLastCalledWith(
      "/guides/tarkov/raid-rooms/ab12cd34/join",
      {},
      { timeout: 30_000 },
    );

    await joinTarkovRaidRoom("ab12cd34", { gameMode: "pve", password: "secret" });
    expect(post).toHaveBeenLastCalledWith(
      "/guides/tarkov/raid-rooms/ab12cd34/join",
      { password: "secret" },
      { timeout: 30_000 },
    );

    await joinTarkovRaidRoom("ab12cd34");
    expect(post).toHaveBeenLastCalledWith(
      "/guides/tarkov/raid-rooms/ab12cd34/join",
      {},
      { timeout: 30_000 },
    );
  });
});
