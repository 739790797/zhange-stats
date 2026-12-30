import { describe, expect, it } from "vitest";
import {
  addedIdList,
  createRaidLogUploader,
  formatLiveLogBackfillHint,
  formatLogSyncActionLabel,
  formatLiveWatchLogLine,
  formatLiveWatchShotLine,
  formatPollClock,
  formatRaidLogPruneHint,
  formatRaidLogUploadHint,
  logStampFromParsed,
  nextLiveQuestProgress,
  planLogSessionReads,
  planRaidLogImport,
  planRaidLogImportRows,
  sameIdLists,
} from "./tarkovLiveWatch";

describe("formatPollClock", () => {
  it("prints Beijing YYYY-MM-DD HH:mm:ss or a dash", () => {
    expect(formatPollClock("2026-08-30 20:11:02.100")).toBe("2026-08-30 20:11:02");
    expect(formatPollClock(null)).toBe("—");
    expect(formatPollClock("")).toBe("—");
    expect(formatLiveWatchShotLine("2026-08-30 21:04:33")).toBe("最近截图：2026-08-30 21:04:33");
    expect(formatLiveWatchLogLine(null)).toBe("最近日志：—");
  });
});

describe("formatLogSyncActionLabel", () => {
  it("matches the personal-center sync-log button", () => {
    expect(formatLogSyncActionLabel(false)).toBe("同步日志");
    expect(formatLogSyncActionLabel(true)).toBe("正在同步日志…");
    expect(formatLogSyncActionLabel(true, { done: 2, total: 9 })).toBe("正在读取 2 / 9");
    expect(formatLogSyncActionLabel(false, null, true)).toBe("正在查看目录…");
  });
});

describe("formatLiveLogBackfillHint", () => {
  it("explains empty folders and counts sessions", () => {
    expect(
      formatLiveLogBackfillHint(0, "backfill", {
        done: 0,
        started: 0,
        failed: 0,
        unfinished: 0,
      }),
    ).toBe("这个目录里没有启动记录。");
    expect(
      formatLiveLogBackfillHint(3, "backfill", {
        done: 2,
        started: 1,
        failed: 0,
        unfinished: -3,
      }),
    ).toBe("已从日志回填 已完成 +2，进行中 +1，失败 0，未完成 -3（3 次启动）");
    expect(
      formatLiveLogBackfillHint(
        2,
        "backfill",
        { done: 0, started: 0, failed: 0, unfinished: 0 },
        { questEvents: 0 },
      ),
    ).toBe(
      "已从日志回填 已完成 0，进行中 0，失败 0，未完成 0（2 次启动）。通知日志里没有解析到任务事件，请确认选的是游戏 Logs 目录（含 notifications.log）",
    );
    expect(
      formatLiveLogBackfillHint(
        2,
        "backfill",
        { done: 0, started: 0, failed: 0, unfinished: 0 },
        { questEvents: 0, parsedQuests: 12 },
      ),
    ).toBe(
      "已从日志回填 已完成 0，进行中 0，失败 0，未完成 0（2 次启动）。这些启动里的任务都早于回放下限，没有写回",
    );
  });
});

describe("sameIdLists", () => {
  it("ignores order", () => {
    expect(sameIdLists(["b", "a"], ["a", "b"])).toBe(true);
    expect(sameIdLists(["a"], ["a", "b"])).toBe(false);
    expect(sameIdLists([], [])).toBe(true);
  });
});

describe("planLogSessionReads", () => {
  it("watches only the newest launch, plus the previous folder once when it changes", () => {
    expect(planLogSessionReads(null, "", null)).toEqual({
      skip: true,
      folders: [],
    });
    expect(planLogSessionReads("a", "f1", null)).toEqual({
      skip: false,
      folders: ["a"],
    });
    expect(planLogSessionReads("a", "f1", { folder: "a", fingerprint: "f1" })).toEqual({
      skip: true,
      folders: [],
    });
    expect(planLogSessionReads("a", "f2", { folder: "a", fingerprint: "f1" })).toEqual({
      skip: false,
      folders: ["a"],
    });
    expect(planLogSessionReads("b", "f2", { folder: "a", fingerprint: "f1" })).toEqual({
      skip: false,
      folders: ["a", "b"],
    });
  });
});

describe("addedIdList", () => {
  it("keeps next-only ids in original order", () => {
    expect(addedIdList(["a", "b"], ["b", "c", "a", "d"])).toEqual(["c", "d"]);
    expect(addedIdList(["a"], ["a"])).toEqual([]);
    expect(addedIdList([], ["x", ""])).toEqual(["x"]);
  });
});

describe("nextLiveQuestProgress", () => {
  it("marks unchanged when the replay matches current lists", () => {
    expect(
      nextLiveQuestProgress(
        ["done"],
        ["active"],
        [
          {
            parsed: {
              events: [],
              raids: [],
              sessionMode: "regular",
              quests: [
                {
                  kind: "completed",
                  taskId: "done",
                  at: "2026-01-01 10:00:00",
                },
                {
                  kind: "started",
                  taskId: "active",
                  at: "2026-01-01 11:00:00",
                },
              ],
            },
          },
        ],
        "pvp",
      ),
    ).toEqual({
      done: ["done"],
      started: ["active"],
      failed: [],
      changed: false,
      eventCount: 2,
      latestEventAt: "2026-01-01 11:00:00",
    });
  });

  it("returns the merged lists when a new quest event appears", () => {
    expect(
      nextLiveQuestProgress(
        [],
        [],
        [
          {
            parsed: {
              events: [],
              raids: [],
              sessionMode: "pve",
              quests: [
                {
                  kind: "started",
                  taskId: "q1",
                  at: "2026-01-01 10:00:00",
                },
              ],
            },
          },
        ],
        "pve",
      ),
    ).toEqual({
      done: [],
      started: ["q1"],
      failed: [],
      changed: true,
      eventCount: 1,
      latestEventAt: "2026-01-01 10:00:00",
    });
  });

  it("applies historical log tasks even when their clock is old", () => {
    expect(
      nextLiveQuestProgress(
        ["keep"],
        [],
        [
          {
            parsed: {
              events: [],
              raids: [],
              sessionMode: "pve",
              quests: [
                {
                  kind: "started",
                  taskId: "keep",
                  at: "2026-01-01 10:00:00",
                },
                {
                  kind: "completed",
                  taskId: "missed",
                  at: "2026-01-01 09:00:00",
                },
              ],
            },
          },
        ],
        "pve",
      ),
    ).toMatchObject({
      done: ["keep", "missed"],
      started: [],
      changed: true,
      eventCount: 2,
    });
  });

  it("does not bounce a user-unmarked task back to done from old log events", () => {
    expect(
      nextLiveQuestProgress(
        [],
        [],
        [
          {
            parsed: {
              events: [],
              raids: [],
              sessionMode: "pve",
              quests: [
                {
                  kind: "completed",
                  taskId: "t1",
                  at: "2026-01-01 10:00:00",
                },
              ],
            },
          },
        ],
        "pve",
        undefined,
        [],
        new Map([["t1", "2026-01-01 12:00:00"]]),
      ),
    ).toMatchObject({
      done: [],
      started: [],
      changed: false,
    });
  });

  it("does not un-complete an account task from an older start event", () => {
    expect(
      nextLiveQuestProgress(
        ["keep"],
        [],
        [
          {
            parsed: {
              events: [],
              raids: [],
              sessionMode: "pve",
              quests: [
                {
                  kind: "started",
                  taskId: "keep",
                  at: "2026-01-01 10:00:00",
                },
              ],
            },
          },
        ],
        "pve",
      ),
    ).toMatchObject({
      done: ["keep"],
      started: [],
      changed: false,
    });
  });

  it("updates only the logged raid task and leaves the rest of the ledger", () => {
    expect(
      nextLiveQuestProgress(
        ["old-done"],
        ["old-start"],
        [
          {
            parsed: {
              events: [],
              raids: [],
              sessionMode: "regular",
              quests: [
                {
                  kind: "completed",
                  taskId: "raid-only",
                  at: "2026-09-01 16:00:00",
                },
              ],
            },
          },
        ],
        "pvp",
      ),
    ).toMatchObject({
      done: ["old-done", "raid-only"],
      started: ["old-start"],
      changed: true,
      eventCount: 1,
    });
  });

  it("filters live replay to the current profile", () => {
    expect(
      nextLiveQuestProgress(
        [],
        [],
        [
          {
            parsed: {
              events: [],
              raids: [],
              sessionMode: "regular",
              quests: [
                {
                  kind: "completed",
                  taskId: "mine",
                  at: "2026-09-01 16:00:00",
                  sessionMode: "regular",
                  profileId: "aaa",
                },
                {
                  kind: "completed",
                  taskId: "other",
                  at: "2026-09-01 16:01:00",
                  sessionMode: "regular",
                  profileId: "bbb",
                },
              ],
            },
          },
        ],
        "pvp",
        undefined,
        [],
        undefined,
        { profileId: "aaa" },
      ),
    ).toMatchObject({
      done: ["mine"],
      changed: true,
      eventCount: 1,
    });
  });
});

describe("logStampFromParsed", () => {
  it("prefers the newest event or quest clock, then file mtime", () => {
    expect(
      logStampFromParsed(
        {
          events: [{ kind: "raid_started", at: "2026-08-30 20:00:00.000" }],
          raids: [],
          quests: [{ kind: "started", taskId: "q", at: "2026-08-30 20:11:02.100" }],
        },
        [1],
      ),
    ).toBe("2026-08-30 20:11:02.100");
    expect(logStampFromParsed({ events: [], raids: [] }, [10, 30, 20])).toBe(30);
    expect(logStampFromParsed(null, [])).toBeNull();
  });
});

describe("planRaidLogImport", () => {
  const endedSession = {
    folder: "log_new",
    parsed: {
      events: [],
      raids: [
        {
          raidId: "PQXKR6",
          location: "Shoreline",
          mapId: "shoreline",
          mapLabel: "海岸线",
          raidMode: "online" as const,
          startedAt: "2023-12-29 19:03:40.000",
          endedAt: "2023-12-29 19:41:00.000",
        },
      ],
    },
  };

  it("records ended raids on first sight without uploading", () => {
    const first = planRaidLogImport(new Set(), [endedSession]);
    expect(first.rows).toEqual([]);
    expect(first.nextKeys.size).toBe(1);
    expect(planRaidLogImport(first.nextKeys, [endedSession]).rows).toEqual([]);
  });

  it("notices distinct completed raids even when the old joined key was identical", () => {
    const [base] = planRaidLogImport(new Set(), [endedSession], { force: true }).rows;
    const first = planRaidLogImportRows(new Set(), [{ ...base, folder: "a|B", raid_id: "C" }]);
    const next = { ...base, folder: "a", raid_id: "B|C" };
    expect(planRaidLogImportRows(first.nextKeys, [next]).rows).toEqual([next]);
    const missingId = { ...base, raid_id: "", aborted: false };
    const known = planRaidLogImportRows(new Set(), [missingId]);
    expect(
      planRaidLogImportRows(known.nextKeys, [{ ...missingId, aborted: true }]).rows,
    ).toHaveLength(1);
  });

  it("分批前按完整身份保留首条有效摘要，无编号按开局、地图和中断状态区分", () => {
    const [base] = planRaidLogImport(new Set(), [endedSession], { force: true }).rows;
    const bulk = Array.from({ length: 500 }, (_, i) => ({ ...base, raid_id: "R" + i }));
    const duplicate = { ...bulk[0], raid_id: " r0 ", ended_at: "later" };
    const fallback = { ...base, raid_id: "" };
    const different = { ...fallback, aborted: true };
    const other = { ...bulk[0], folder: "other" };
    const rows = [
      ...bulk,
      duplicate,
      other,
      fallback,
      different,
      { ...fallback, ended_at: "other" },
    ];
    expect(planRaidLogImportRows(new Set(), rows, { force: true }).rows).toEqual([
      ...bulk,
      other,
      fallback,
      different,
    ]);
    expect(planRaidLogImportRows(new Set(["previous"]), rows).rows).toEqual([
      ...bulk,
      other,
      fallback,
      different,
    ]);
  });

  it("uploads all ended raids when force-backfilling old logs", () => {
    const forced = planRaidLogImport(new Set(), [endedSession], { force: true });
    expect(forced.rows).toHaveLength(1);
    expect(forced.rows[0]?.raid_id).toBe("PQXKR6");
  });

  it("deduplicates no-ID rows differing only in map_id case or whitespace", () => {
    const [base] = planRaidLogImport(new Set(), [endedSession], { force: true }).rows;
    const first = { ...base, raid_id: "", map_id: "Woods", map_label: "首条" };
    const dup = { ...base, raid_id: "", map_id: " woods ", map_label: "重复" };
    const other = { ...base, raid_id: "", map_id: "customs", map_label: "海关" };
    expect(planRaidLogImportRows(new Set(), [first, dup, other], { force: true }).rows).toEqual([
      first,
      other,
    ]);
  });

  it("uploads when a new UserMatchOver appears", () => {
    const seen = planRaidLogImport(new Set(), [endedSession]).nextKeys;
    const second = planRaidLogImport(seen, [
      {
        folder: "log_new",
        parsed: {
          events: [],
          raids: [
            ...endedSession.parsed.raids,
            {
              raidId: "ZZZZZZ",
              location: "Woods",
              mapId: "woods",
              mapLabel: "森林",
              raidMode: "online" as const,
              startedAt: "2026-08-31 12:00:00.000",
              endedAt: "2026-08-31 12:40:00.000",
            },
          ],
        },
      },
    ]);
    expect(second.rows).toHaveLength(2);
    expect(second.rows.some((row) => row.raid_id === "ZZZZZZ")).toBe(true);
  });

  it("RF-121: uploads the first ended raid when baselineEstablished is true even with empty prevEndedKeys", () => {
    const firstWithBaseline = (
      planRaidLogImport as (
        prev: ReadonlySet<string>,
        sessions: Array<{ folder: string; parsed: typeof endedSession.parsed }>,
        opts?: { force?: boolean; baselineEstablished?: boolean },
      ) => ReturnType<typeof planRaidLogImport>
    )(new Set(), [endedSession], { baselineEstablished: true });
    expect(firstWithBaseline.rows).toHaveLength(1);
    expect(firstWithBaseline.rows[0]?.raid_id).toBe("PQXKR6");

    const initialHistory = (
      planRaidLogImport as (
        prev: ReadonlySet<string>,
        sessions: Array<{ folder: string; parsed: typeof endedSession.parsed }>,
        opts?: { force?: boolean; baselineEstablished?: boolean },
      ) => ReturnType<typeof planRaidLogImport>
    )(new Set(), [endedSession], { baselineEstablished: false });
    expect(initialHistory.rows).toEqual([]);
    expect(initialHistory.nextKeys.size).toBe(1);
  });
});

describe("RF-122: createRaidLogUploader structured confirmation result", () => {
  const sampleRow = (n: number) => ({
    folder: "log_new",
    raid_id: "R" + String(n).padStart(5, "0"),
    location: "Shoreline",
    map_id: "shoreline",
    map_label: "海岸线",
    raid_mode: "online" as const,
    session_mode: "regular" as const,
    started_at: "2026-08-31 12:00:00.000",
    ended_at: "2026-08-31 12:40:00.000",
    reconnected: false,
    aborted: false,
  });

  it("returns ok, failed, partial, and none statuses with counts", async () => {
    const uploader = createRaidLogUploader();
    const quota = { sent: [], retryAt: 0 };
    const none = await uploader.upload([], {
      quota,
      current: () => true,
      send: async () => ({}),
      acknowledge: () => undefined,
    });
    expect(none).toMatchObject({
      status: "none",
      confirmedCount: 0,
      failedCount: 0,
      totalCount: 0,
      retryable: false,
    });

    const ok = await uploader.upload([sampleRow(1)], {
      quota,
      current: () => true,
      send: async () => ({}),
      acknowledge: () => undefined,
    });
    expect(ok).toMatchObject({
      status: "ok",
      confirmedCount: 1,
      failedCount: 0,
      totalCount: 1,
      retryable: false,
    });

    const failed = await uploader.upload([sampleRow(2)], {
      quota,
      current: () => true,
      send: async () => {
        throw new Error("offline");
      },
      acknowledge: () => undefined,
    });
    expect(failed).toMatchObject({
      status: "failed",
      confirmedCount: 0,
      failedCount: 1,
      totalCount: 1,
      retryable: true,
    });

    const bulk = Array.from({ length: 501 }, (_, i) => sampleRow(100 + i));
    let call = 0;
    const partial = await uploader.upload(bulk, {
      quota,
      current: () => true,
      send: async () => {
        call += 1;
        if (call === 2) throw new Error("batch2 lost");
        return {};
      },
      acknowledge: () => undefined,
    });
    expect(partial).toMatchObject({
      status: "partial",
      confirmedCount: 500,
      failedCount: 1,
      totalCount: 501,
      retryable: true,
    });
  });

  it("RF-045: aggregates pruned count across batches and formats retention hint when pruned > 0", async () => {
    const uploader = createRaidLogUploader();
    const quota = { sent: [], retryAt: 0 };
    const bulk = Array.from({ length: 501 }, (_, i) => sampleRow(300 + i));
    let call = 0;
    const result = await uploader.upload(bulk, {
      quota,
      current: () => true,
      send: async () => {
        call += 1;
        return call === 1
          ? {
              inserted: 500,
              updated: 0,
              total: 500,
              pruned: 2,
              retained: 2000,
              retention_limit: 2000,
            }
          : { inserted: 1, updated: 0, total: 1, pruned: 1, retained: 2000, retention_limit: 2000 };
      },
      acknowledge: () => undefined,
    });
    expect(result).toMatchObject({
      status: "ok",
      confirmedCount: 501,
      prunedCount: 3,
      retainedCount: 2000,
      retentionLimit: 2000,
    });
    expect(formatRaidLogPruneHint(result)).toContain("已清理最旧 3 局");
    expect(formatRaidLogUploadHint(result)).toContain("2000");
    expect(
      formatRaidLogPruneHint({
        status: "ok",
        confirmedCount: 1,
        failedCount: 0,
        totalCount: 1,
        retryable: false,
      }),
    ).toBe("");
  });
});

describe("RF-044: planRaidLogImportRows keeps weak-identity exits distinct", () => {
  it("preserves two weak-identity rows with different ended_at in the same folder", () => {
    const w1 = {
      folder: "log_weak",
      raid_id: "",
      location: "Woods",
      map_id: "woods",
      map_label: "森林",
      raid_mode: "online",
      session_mode: "regular",
      started_at: "",
      ended_at: "2026-08-30 10:10:00.000",
      reconnected: false,
      aborted: false,
    };
    const w2 = { ...w1, ended_at: "2026-08-30 10:20:00.000" };
    const planned = planRaidLogImportRows(new Set(), [w1, w2, { ...w1 }], { force: true });
    expect(planned.rows).toEqual([w1, w2]);
    expect(planned.nextKeys.size).toBe(2);
  });
});
