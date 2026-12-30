import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANY_TASK_MAP,
  applyTaskDoneToggle,
  setTaskStatus,
  collectClosedTaskIds,
  collectTaskMapChips,
  describeTaskMap,
  groupTasksByTrader,
  loadTaskCursorAt,
  loadTaskDoneIds,
  loadTaskFailedIds,
  loadTaskObjectivePairs,
  loadTaskStartedIds,
  loadTaskSyncAt,
  importGuestTaskProgress,
  mergeGuestTaskProgress,
  parseTaskDonesState,
  parseTaskDonesStateRaw,
  planAccountTaskHydrate,
  keepCatalogTaskProgress,
  mergeObjectivesForTask,
  isWritableTaskStatus,
  isDerivedTaskStatus,
  resolveAccountTaskProgress,
  resolveTaskMapId,
  resolveTaskStatus,
  saveTaskDoneIds,
  saveTaskProgress,
  saveTaskSyncMark,
  setTaskObjective,
  ledgerIdsToClear,
  loadTaskClearedDone,
  loadQuestProfileId,
  loadQuestProfileResetPending,
  loadQuestProgressFloor,
  loadQuestSyncFromLatest,
  loadQuestClearedAt,
  loadLocalQuestBoundary,
  loadQuestServerEpoch,
  loadTabQuestEpoch,
  followStoredQuestEpoch,
  resetTabQuestEpochsForTests,
  saveQuestProgressFloor,
  saveQuestServerEpoch,
  questLedgerIsStale,
  adoptQuestBoundary,
  adoptServerTaskLedger,
  applyQuestReplayReset,
  clearTaskProgressForResync,
  clearedMarksForReplay,
  overlayTaskProgressCache,
  resetTaskProgressForProfile,
  summarizeTaskProgress,
  taskHitsMap,
  taskIsAvailable,
  unresolvedPrereqIds,
  taskLoyaltyLevel,
  taskMatchesQuery,
  taskPlayerLevelLabel,
} from "./tarkovTaskTree";
import type { TaskListItem } from "./tarkovTaskTree";
import { mutexIndexFromTasks } from "./tarkovTaskMutex";
import { claimTarkovProgressOwner } from "./tarkovProgressOwner";

function task(id: string, name: string, extra: Partial<TaskListItem> = {}): TaskListItem {
  return { id, name, trader_slug: "prapor", ...extra };
}

describe("task progress", () => {
  const items = [task("p1", "惩罚者 - 1"), task("p2", "惩罚者 - 2"), task("side", "支线")];

  it("summarizes incomplete / active / completed", () => {
    expect(summarizeTaskProgress(items, new Set(["p1"]), new Set(["p2"]))).toEqual({
      total: 3,
      incomplete: 1,
      active: 1,
      completed: 1,
      failed: 0,
      unreachable: 0,
    });
  });

  it("matches hyphenated English slugs", () => {
    const row = task("nb5", "新起点", { normalized_name: "new-beginning-5" });
    expect(taskMatchesQuery(row, "New Beginning")).toBe(true);
    expect(taskMatchesQuery(row, "New be")).toBe(true);
    expect(taskMatchesQuery(row, "新起点")).toBe(true);
    expect(taskMatchesQuery(row, "wet job")).toBe(false);
  });

  it("toggles a single task", () => {
    expect(applyTaskDoneToggle([], "p2", true)).toEqual(["p2"]);
    expect(applyTaskDoneToggle(["p1", "p2"], "p1", false)).toEqual(["p2"]);
  });

  it("resolves done over started", () => {
    expect(resolveTaskStatus("p1", new Set(["p1"]), new Set(["p1"]))).toBe("done");
    expect(resolveTaskStatus("p1", new Set(), new Set(["p1"]))).toBe("active");
    expect(resolveTaskStatus("p1", new Set(), new Set())).toBe("todo");
  });

  it("derives failed and unreachable from line index", () => {
    const mutex = { mutex_ids: ["choose"], blocked_by: [] };
    const fork = { mutex_ids: ["choose"], blocked_by: ["bat1"] };
    expect(resolveTaskStatus("price1", new Set(["price1"]), new Set(), mutex)).toBe("done");
    expect(resolveTaskStatus("price1", new Set(["choose"]), new Set(), mutex)).toBe("failed");
    expect(resolveTaskStatus("price2", new Set(["bat1"]), new Set(), fork)).toBe("unreachable");
    expect(resolveTaskStatus("price2", new Set(), new Set(["bat1"]), fork)).toBe("unreachable");
    expect(resolveTaskStatus("choose", new Set(), new Set(["choose"]), mutex)).toBe("active");
    expect(isWritableTaskStatus("failed")).toBe(true);
    expect(isWritableTaskStatus("unreachable")).toBe(false);
    expect(isWritableTaskStatus("todo")).toBe(true);
    expect(isDerivedTaskStatus("price1", new Set(["choose"]), new Set(), mutex)).toBe(true);
    expect(isDerivedTaskStatus("price1", new Set(), new Set(), mutex, new Set(["price1"]))).toBe(
      false,
    );
    expect(isDerivedTaskStatus("price2", new Set(["bat1"]), new Set(), fork)).toBe(true);
  });

  it("counts failed and unreachable outside incomplete", () => {
    const rows = [
      task("price1", "独立的代价", { mutex_ids: ["choose"], blocked_by: ["bat2"] }),
      task("price2", "独立的代价", { mutex_ids: ["choose"], blocked_by: ["bat1"] }),
      task("side", "支线"),
    ];
    expect(summarizeTaskProgress(rows, new Set(["choose", "bat1"]), new Set())).toEqual({
      total: 3,
      incomplete: 1,
      active: 0,
      completed: 0,
      failed: 2,
      unreachable: 0,
    });
    expect(summarizeTaskProgress(rows, new Set(["bat1"]), new Set())).toEqual({
      total: 3,
      incomplete: 2,
      active: 0,
      completed: 0,
      failed: 0,
      unreachable: 1,
    });
  });

  it("counts a child as unreachable when its prereq failed", () => {
    const rows = [task("pre", "前置"), task("child", "后续", { prereq_ids: ["pre"] })];
    expect(summarizeTaskProgress(rows, new Set(), new Set(), new Set(["pre"]))).toEqual({
      total: 2,
      incomplete: 0,
      active: 0,
      completed: 0,
      failed: 1,
      unreachable: 1,
    });
  });

  it("unlocks fail-prereq tasks and treats fail-or-complete as availability only", () => {
    const failUnlock = task("next", "失败解锁", { fail_prereq_ids: ["pre"] });
    const flex = task("flex", "完成或失败", { fail_or_complete_ids: ["pre"] });
    const pre = task("pre", "前置");
    expect(taskIsAvailable(failUnlock, new Set(), new Set(), new Set(["pre"]))).toBe(true);
    expect(taskIsAvailable(failUnlock, new Set(["pre"]), new Set(), new Set())).toBe(false);
    expect(resolveTaskStatus("next", new Set(["pre"]), new Set(), failUnlock, new Set())).toBe(
      "unreachable",
    );
    expect(taskIsAvailable(flex, new Set(["pre"]), new Set(), new Set())).toBe(true);
    expect(taskIsAvailable(flex, new Set(), new Set(), new Set(["pre"]))).toBe(true);
    expect(taskIsAvailable(flex, new Set(), new Set(), new Set())).toBe(false);
    expect(
      summarizeTaskProgress([pre, failUnlock], new Set(), new Set(), new Set(["pre"])),
    ).toEqual({
      total: 2,
      incomplete: 1,
      active: 0,
      completed: 0,
      failed: 1,
      unreachable: 0,
    });
    expect(
      summarizeTaskProgress([pre, failUnlock], new Set(["pre"]), new Set(), new Set()),
    ).toMatchObject({
      completed: 1,
      unreachable: 1,
    });
  });

  it("hides ids missing from the live catalog", () => {
    expect(
      keepCatalogTaskProgress(["keep", "gone"], ["live", "gone-start"], ["keep", "live"]),
    ).toEqual({ done: ["keep"], started: ["live"], failed: [] });
    expect(keepCatalogTaskProgress(["gone"], ["gone-start"], null)).toEqual({
      done: ["gone"],
      started: ["gone-start"],
      failed: [],
    });
  });

  it("sets a specific status", () => {
    expect(setTaskStatus([], [], "p1", "active")).toEqual({
      done: [],
      started: ["p1"],
      failed: [],
    });
    expect(setTaskStatus([], ["p1"], "p1", "done")).toEqual({
      done: ["p1"],
      started: [],
      failed: [],
    });
    expect(setTaskStatus(["p1"], [], "p1", "todo")).toEqual({
      done: [],
      started: [],
      failed: [],
    });
    expect(setTaskStatus(["p1"], ["p2"], "p2", "done")).toEqual({
      done: ["p1", "p2"],
      started: [],
      failed: [],
    });
    expect(setTaskStatus([], ["p1"], "p1", "todo", ["dead"])).toEqual({
      done: [],
      started: [],
      failed: ["dead"],
    });
    expect(setTaskStatus(["p1"], [], "p1", "failed")).toEqual({
      done: [],
      started: [],
      failed: ["p1"],
    });
    expect(
      setTaskStatus(["chem", "curio", "big"], [], "chem", "done", [], ["curio", "big"]),
    ).toEqual({
      done: ["chem"],
      started: [],
      failed: ["curio", "big"],
    });
    expect(
      setTaskStatus([], ["child"], "grand", "done", [], undefined, [
        { id: "pre" },
        { id: "child", prereq_ids: ["pre"] },
        { id: "grand", prereq_ids: ["child"] },
      ]),
    ).toEqual({
      done: ["grand", "child", "pre"],
      started: [],
      failed: [],
    });
  });

  it("lists ledger ids that merge PUT cannot drop", () => {
    expect(
      ledgerIdsToClear(
        { done: ["keep", "drop"], started: ["live"], failed: ["dead"] },
        { done: ["keep"], started: ["drop"], failed: [] },
      ),
    ).toEqual(["drop", "live", "dead"]);
    expect(
      ledgerIdsToClear(
        { done: ["a"], started: [], failed: [] },
        { done: ["a", "b"], started: [], failed: [] },
      ),
    ).toEqual([]);
  });

  it("treats an explicit failed set as failed before mutex", () => {
    expect(resolveTaskStatus("chem", new Set(), new Set(), undefined, new Set(["chem"]))).toBe(
      "failed",
    );
    expect(
      resolveTaskStatus("chem", new Set(["chem"]), new Set(), undefined, new Set(["chem"])),
    ).toBe("done");
  });
});

describe("groupTasksByTrader", () => {
  it("keeps completed tasks in the group", () => {
    const items = [task("p1", "惩罚者 - 1"), task("p2", "惩罚者 - 2"), task("solo", "单独")];
    const groups = groupTasksByTrader(items, [{ slug: "prapor", name: "Prapor" }], ["solo"]);
    expect(groups[0]?.items.map((row) => row.id)).toEqual(["p1", "p2", "solo"]);
    expect(groups[0]?.done).toBe(1);
    expect(groups[0]?.total).toBe(3);
  });

  it("filters by name", () => {
    const items = [task("p1", "惩罚者 - 1"), task("side", "支线")];
    const groups = groupTasksByTrader(items, [{ slug: "prapor", name: "Prapor" }], [], {
      q: "支线",
    });
    expect(groups[0]?.items.map((row) => row.id)).toEqual(["side"]);
  });

  it("filters by map aliases", () => {
    const items = [
      task("c1", "海关", { map_slug: "bigmap", map_name: "Customs" }),
      task("w1", "森林", { map_slug: "woods", map_name: "森林" }),
      task("any", "任意", { map_slug: "", map_name: "" }),
    ];
    const groups = groupTasksByTrader(items, [{ slug: "prapor", name: "Prapor" }], [], {
      map: "customs",
    });
    expect(groups[0]?.items.map((row) => row.id)).toEqual(["c1"]);
  });
});

describe("task map chips", () => {
  it("canonicalizes slugs and names", () => {
    expect(resolveTaskMapId({ map_slug: "bigmap" })).toBe("customs");
    expect(resolveTaskMapId({ map_name: "海关" })).toBe("customs");
    expect(resolveTaskMapId({})).toBe("");
    expect(taskHitsMap({ map_slug: "the-lab" }, "lab")).toBe(true);
    expect(taskHitsMap({ map_name: "森林" }, "woods")).toBe(true);
    expect(taskHitsMap({}, ANY_TASK_MAP)).toBe(true);
    expect(taskHitsMap({ map_slug: "woods" }, ANY_TASK_MAP)).toBe(false);
  });

  it("lists maps present on the board", () => {
    const chips = collectTaskMapChips([
      task("c1", "海关", { map_slug: "customs" }),
      task("c2", "海关二", { map_slug: "bigmap" }),
      task("w1", "森林", { map_slug: "woods" }),
      task("any", "任意"),
    ]);
    expect(chips.map((row) => ({ id: row.id, count: row.count }))).toEqual([
      { id: "customs", count: 2 },
      { id: "woods", count: 1 },
      { id: ANY_TASK_MAP, count: 1 },
    ]);
    expect(chips[0]?.icon).toBeTruthy();
    expect(describeTaskMap({ map_slug: "bigmap" })).toMatchObject({
      id: "customs",
      label: "海关",
    });
    expect(describeTaskMap({})).toBeNull();
  });
});

describe("task dones storage", () => {
  const mem = new Map<string, string>();

  beforeEach(() => {
    mem.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => mem.get(key) ?? null,
      setItem: (key: string, value: string) => {
        mem.set(key, value);
      },
      removeItem: (key: string) => {
        mem.delete(key);
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps pvp and pve lists apart", () => {
    saveTaskDoneIds("pvp", ["a"]);
    saveTaskDoneIds("pve", ["b"]);
    expect(loadTaskDoneIds("pvp")).toEqual(["a"]);
    expect(loadTaskDoneIds("pve")).toEqual(["b"]);
    expect(parseTaskDonesState('["legacy"]', "pvp")).toEqual(["legacy"]);
    expect(parseTaskDonesState('["legacy"]', "pve")).toEqual([]);
    saveTaskProgress("pvp", ["a"], ["s"]);
    expect(loadTaskStartedIds("pvp")).toEqual(["s"]);
    expect(loadTaskStartedIds("pve")).toEqual([]);
    saveTaskSyncMark("pvp", "2026-08-31 00:40:00", "2026-08-30 20:11:02");
    expect(loadTaskSyncAt("pvp")).toBe("2026-08-31 00:40:00");
    expect(loadTaskCursorAt("pvp")).toBe("2026-08-30 20:11:02");
    expect(loadTaskSyncAt("pve")).toBe("");
    saveTaskSyncMark("pvp", "2026-08-31 00:41:00", "2026-08-30 19:00:00");
    expect(loadTaskCursorAt("pvp")).toBe("2026-08-30 20:11:02");
    saveTaskSyncMark("pvp", "2026-08-31 00:42:00");
    expect(loadTaskSyncAt("pvp")).toBe("2026-08-31 00:42:00");
    expect(loadTaskCursorAt("pvp")).toBe("2026-08-30 20:11:02");
    expect(loadTaskStartedIds("pvp")).toEqual(["s"]);
  });

  it("clears quest progress for a later sync from the latest profile", () => {
    saveTaskProgress(
      "pvp",
      ["old-done"],
      ["old-start"],
      false,
      false,
      [{ task_id: "old-done", objective_id: "step" }],
      ["old-fail"],
    );
    saveTaskProgress("pve", ["keep"], []);
    clearTaskProgressForResync("pvp");
    expect(loadTaskDoneIds("pvp")).toEqual([]);
    expect(loadTaskStartedIds("pvp")).toEqual([]);
    expect(loadTaskFailedIds("pvp")).toEqual([]);
    expect(loadTaskObjectivePairs("pvp")).toEqual([]);
    expect(loadTaskDoneIds("pve")).toEqual(["keep"]);
    expect(loadQuestSyncFromLatest("pvp")).toBe(true);
    expect(loadQuestSyncFromLatest("pve")).toBe(false);
    // 清空只记待同步的清空时刻；下限由随后的同步定（可能早于清空：识别出转生时）
    expect(loadQuestProgressFloor("pvp")).toBe("");
    expect(loadTaskClearedDone("pvp").size).toBe(0);
    expect(loadQuestClearedAt("pvp")).not.toBe("");
    expect(loadLocalQuestBoundary("pvp")).toMatchObject({
      resetAt: "",
      pendingClearAt: loadQuestClearedAt("pvp"),
    });
    expect(loadQuestProgressFloor("pve")).toBe("");
  });

  it("keeps account cancels that share a timestamp and drops leftover local wipe stamps", () => {
    const stamp = "2026-10-14 12:00:00";
    const local = new Map([
      ["a", stamp],
      ["b", stamp],
      ["manual", "2026-10-14 13:00:00"],
    ]);
    const againstAccount = clearedMarksForReplay(local, new Map(), "");
    expect(againstAccount.has("a")).toBe(false);
    expect(againstAccount.has("b")).toBe(false);
    expect(againstAccount.get("manual")).toBe("2026-10-14 13:00:00");
    const sameSecond = clearedMarksForReplay(
      new Map(),
      new Map([
        ["a", stamp],
        ["b", stamp],
      ]),
      "",
    );
    expect(sameSecond.get("a")).toBe(stamp);
    expect(sameSecond.get("b")).toBe(stamp);
    const noAccountList = clearedMarksForReplay(local, null, "");
    expect(noAccountList.get("a")).toBe(stamp);
    expect(noAccountList.get("b")).toBe(stamp);
    expect(noAccountList.get("manual")).toBe("2026-10-14 13:00:00");
  });

  it("keeps cleared marks when progress is written back onto the task cache", () => {
    const next = overlayTaskProgressCache(
      {
        task_ids: ["old"],
        started_ids: [],
        failed_ids: [],
        objective_dones: [],
        cleared: [{ task_id: "manual", cleared_at: "2026-10-14 13:00:00" }],
        reset_epoch: 2,
      },
      {
        task_ids: ["new"],
        started_ids: [],
        failed_ids: [],
        objective_dones: [],
      },
    );
    expect(next.task_ids).toEqual(["new"]);
    expect(next.cleared).toEqual([{ task_id: "manual", cleared_at: "2026-10-14 13:00:00" }]);
    expect(next.reset_epoch).toBe(2);
  });

  it("clears quest progress when the game profile changes", () => {
    saveTaskProgress(
      "pvp",
      ["old-done"],
      ["old-start"],
      false,
      false,
      [{ task_id: "old-done", objective_id: "step" }],
      ["old-fail"],
    );
    saveTaskProgress("pve", ["keep"], []);
    resetTaskProgressForProfile("pvp", "profile-b", "2026-06-01 09:00:00");
    expect(loadTaskDoneIds("pvp")).toEqual([]);
    expect(loadTaskStartedIds("pvp")).toEqual([]);
    expect(loadTaskFailedIds("pvp")).toEqual([]);
    expect(loadTaskObjectivePairs("pvp")).toEqual([]);
    expect(loadTaskDoneIds("pve")).toEqual(["keep"]);
    expect(loadQuestProfileId("pvp")).toBe("profile-b");
    expect(loadQuestProgressFloor("pvp")).toBe("2026-06-01 09:00:00");
    expect(loadQuestProfileResetPending("pvp")).toBe(true);
    expect(loadTaskClearedDone("pvp").get("old-done")).toBe("2026-06-01 09:00:00");
    expect(loadTaskClearedDone("pvp").get("old-start")).toBe("2026-06-01 09:00:00");
    expect(loadTaskClearedDone("pvp").get("old-fail")).toBe("2026-06-01 09:00:00");
    expect(
      planAccountTaskHydrate({
        serverDone: ["old-done"],
        serverStarted: ["old-start"],
        serverFailed: ["old-fail"],
        serverObjectives: [{ task_id: "old-done", objective_id: "step" }],
        localDone: [],
        localStarted: ["fresh"],
        localFailed: [],
        localObjectives: [],
        clearedDone: loadTaskClearedDone("pvp"),
      }),
    ).toMatchObject({
      done: [],
      started: ["fresh"],
      failed: [],
      objectives: [],
    });
    expect(
      planAccountTaskHydrate({
        serverDone: ["old-done"],
        serverStarted: ["old-start"],
        serverFailed: ["old-fail"],
        serverObjectives: [{ task_id: "old-done", objective_id: "step" }],
        localDone: [],
        localStarted: [],
        localFailed: [],
        localObjectives: [],
        authoritativeLocal: true,
      }),
    ).toMatchObject({
      done: [],
      started: [],
      failed: [],
      objectives: [],
      upload: true,
    });
  });

  it("stamps cleared done ids so hydrate and logs cannot bounce them back", () => {
    saveTaskProgress("pvp", ["keep", "drop"], []);
    saveTaskProgress("pvp", ["keep"], []);
    expect(loadTaskClearedDone("pvp").has("drop")).toBe(true);
    expect(loadTaskDoneIds("pvp")).toEqual(["keep"]);
    expect(
      planAccountTaskHydrate({
        serverDone: ["keep", "drop"],
        serverStarted: [],
        localDone: ["keep"],
        localStarted: [],
        clearedDone: loadTaskClearedDone("pvp"),
      }).done,
    ).toEqual(["keep"]);
    saveTaskProgress("pvp", ["keep", "drop"], []);
    expect(loadTaskClearedDone("pvp").has("drop")).toBe(false);
  });

  it("hydrates by union so a new PC cannot wipe the account", () => {
    saveTaskProgress("pvp", ["local-done"], ["local-start"]);
    expect(
      planAccountTaskHydrate({
        serverDone: [],
        serverStarted: [],
        localDone: ["local-done"],
        localStarted: ["local-start"],
      }),
    ).toEqual({
      done: ["local-done"],
      started: ["local-start"],
      failed: [],
      objectives: [],
      upload: true,
    });
    expect(
      planAccountTaskHydrate({
        serverDone: ["account-done", "shared"],
        serverStarted: ["account-start"],
        localDone: ["shared", "raid-done"],
        localStarted: ["raid-start"],
      }),
    ).toEqual({
      done: ["account-done", "shared", "raid-done"],
      started: ["account-start", "raid-start"],
      failed: [],
      objectives: [],
      upload: true,
    });
    expect(
      planAccountTaskHydrate({
        serverDone: ["account-done"],
        serverStarted: ["account-start"],
        localDone: [],
        localStarted: [],
      }),
    ).toEqual({
      done: ["account-done"],
      started: ["account-start"],
      failed: [],
      objectives: [],
      upload: false,
    });
    expect(
      planAccountTaskHydrate({
        serverDone: [],
        serverStarted: [],
        serverFailed: ["old-fail"],
        localFailed: ["log-fail"],
        localDone: [],
        localStarted: [],
      }),
    ).toEqual({
      done: [],
      started: [],
      failed: ["old-fail", "log-fail"],
      objectives: [],
      upload: true,
    });
    saveTaskProgress("pvp", [], []);
    expect(
      resolveAccountTaskProgress(
        { task_ids: ["remote"], started_ids: ["live"], failed_ids: ["dead"] },
        "pvp",
      ),
    ).toEqual({
      done: ["remote"],
      started: ["live"],
      failed: ["dead"],
      objectives: [],
    });
  });

  it("keeps only one completed task in a mutex group when hydrating", () => {
    const mutexById = mutexIndexFromTasks([
      { id: "chem", mutex_ids: ["curio", "big"] },
      { id: "curio", mutex_ids: ["chem", "big"] },
      { id: "big", mutex_ids: ["chem", "curio"] },
    ]);
    expect(
      planAccountTaskHydrate({
        serverDone: ["chem", "curio", "big"],
        serverStarted: [],
        localDone: [],
        localStarted: [],
        mutexById,
      }),
    ).toEqual({
      done: ["big"],
      started: [],
      failed: ["chem", "curio"],
      objectives: [],
      upload: true,
    });
  });

  it("unions objective pairs and keeps pvp/pve apart", () => {
    saveTaskProgress("pvp", ["t1"], [], false, false, [{ task_id: "t1", objective_id: "cam-a" }]);
    expect(
      planAccountTaskHydrate({
        serverDone: ["t1"],
        serverStarted: [],
        serverObjectives: [{ task_id: "t1", objective_id: "cam-b" }],
        localDone: ["t1"],
        localStarted: [],
        localObjectives: [{ task_id: "t1", objective_id: "cam-a" }],
      }),
    ).toEqual({
      done: ["t1"],
      started: [],
      failed: [],
      objectives: [
        { task_id: "t1", objective_id: "cam-b" },
        { task_id: "t1", objective_id: "cam-a" },
      ],
      upload: true,
    });
    expect(loadTaskObjectivePairs("pvp")).toEqual([{ task_id: "t1", objective_id: "cam-a" }]);
    expect(loadTaskObjectivePairs("pve")).toEqual([]);
    expect(
      setTaskObjective([{ task_id: "t1", objective_id: "cam-a" }], "t1", "cam-a", false),
    ).toEqual([]);
    expect(mergeObjectivesForTask([], "t1", ["a", "b", "a"])).toEqual([
      { task_id: "t1", objective_id: "a" },
      { task_id: "t1", objective_id: "b" },
    ]);
  });

  it("imports guest progress as a union and leaves reset marks behind", () => {
    saveTaskProgress("pvp", ["acct-done"], ["shared"], false, false, [
      { task_id: "shared", objective_id: "a" },
    ]);
    const guestRaw = JSON.stringify({
      v: 1,
      pvp: ["shared", "guest-done"],
      started: { pvp: ["guest-started"] },
      failed: { pve: ["guest-failed"] },
      objectives: { pvp: [{ task_id: "shared", objective_id: "b" }] },
      clearedDone: { pvp: { "acct-done": "2026-01-01 00:00:00" } },
      questProfileResetPending: { pvp: true },
    });
    const merged = mergeGuestTaskProgress(
      parseTaskDonesStateRaw(JSON.stringify({ v: 1, pvp: ["acct-done"] })),
      parseTaskDonesStateRaw(guestRaw),
    );
    expect(merged.pvp).toEqual(["acct-done", "shared", "guest-done"]);
    expect(merged.started?.pvp).toEqual(["guest-started"]);
    expect(merged.failed?.pve).toEqual(["guest-failed"]);
    expect(merged.questProfileResetPending?.pvp).toBe(false);
    expect(merged.clearedDone?.pvp).toEqual({});

    importGuestTaskProgress(guestRaw);
    expect(loadTaskDoneIds("pvp")).toEqual(["acct-done", "shared", "guest-done"]);
    expect(loadTaskStartedIds("pvp")).toEqual(["guest-started"]);
    expect(loadTaskFailedIds("pve")).toEqual(["guest-failed"]);
    expect(loadTaskObjectivePairs("pvp")).toEqual([
      { task_id: "shared", objective_id: "a" },
      { task_id: "shared", objective_id: "b" },
    ]);
    expect(loadQuestProfileResetPending("pvp")).toBe(false);
    expect(loadTaskClearedDone("pvp").has("acct-done")).toBe(false);
  });

  it("does not merge guest tasks into a mode the account has cleared or reset", () => {
    const guest = parseTaskDonesStateRaw(
      JSON.stringify({
        v: 1,
        pvp: ["pre-prestige"],
        pve: ["pve-guest"],
        objectives: { pvp: [{ task_id: "pre-prestige", objective_id: "a" }] },
      }),
    );
    const merged = mergeGuestTaskProgress(
      parseTaskDonesStateRaw(JSON.stringify({ v: 1, pvp: ["after"] })),
      guest,
      new Set(["pvp"]),
    );
    expect(merged.pvp).toEqual(["after"]);
    expect(merged.objectives?.pvp ?? []).toEqual([]);
    expect(merged.pve).toEqual(["pve-guest"]);
  });

  it("never moves the cached replay floor earlier", () => {
    saveQuestProgressFloor("pvp", "2026-10-13 15:00:00");
    saveQuestProgressFloor("pvp", "2026-06-01 10:00:00");
    expect(loadQuestProgressFloor("pvp")).toBe("2026-10-13 15:00:00");
    resetTaskProgressForProfile("pvp", "profile-b", "2026-06-01 09:00:00");
    expect(loadQuestProgressFloor("pvp")).toBe("2026-10-13 15:00:00");
    adoptQuestBoundary("pvp", {
      resetAt: "2026-01-01 00:00:00",
      pendingClearAt: "",
      profileId: "",
      epoch: 3,
    });
    expect(loadQuestProgressFloor("pvp")).toBe("2026-10-13 15:00:00");
    adoptQuestBoundary("pvp", {
      resetAt: "2026-10-14 08:00:00",
      pendingClearAt: "",
      profileId: "profile-c",
      epoch: 4,
    });
    expect(loadQuestProgressFloor("pvp")).toBe("2026-10-14 08:00:00");
    expect(loadQuestProfileId("pvp")).toBe("profile-c");
  });

  it("an account clear made elsewhere marks this browser's ledger stale", () => {
    // never synced with the account: only stale once the account has User boundary
    expect(questLedgerIsStale(undefined, 0)).toBe(false);
    expect(questLedgerIsStale(undefined, 1)).toBe(true);
    saveQuestServerEpoch("pvp", 2);
    expect(loadQuestServerEpoch("pvp")).toBe(2);
    expect(questLedgerIsStale(loadQuestServerEpoch("pvp"), 2)).toBe(false);
    expect(questLedgerIsStale(loadQuestServerEpoch("pvp"), 3)).toBe(true);
  });

  it("bulk writes carry this tab's epoch, not the one another tab left in localStorage", () => {
    resetTabQuestEpochsForTests();
    saveQuestServerEpoch("pvp", 1); // this tab hydrated at epoch 1
    expect(loadTabQuestEpoch("pvp")).toBe(1);
    // another tab clears: it writes epoch 2 straight into the shared ledger
    const raw = JSON.parse(mem.get("zhange.guides.tarkov.taskDones.v1") || "{}");
    raw.questServerEpoch = { pvp: 2 };
    mem.set("zhange.guides.tarkov.taskDones.v1", JSON.stringify(raw));
    expect(loadQuestServerEpoch("pvp")).toBe(2);
    // this tab still holds pre-clear progress in memory → must still send 1 (server answers 409)
    expect(loadTabQuestEpoch("pvp")).toBe(1);
    expect(questLedgerIsStale(loadTabQuestEpoch("pvp"), 2)).toBe(true);
    // the storage event lets the tab follow and reload from the shared ledger
    expect(followStoredQuestEpoch("pvp")).toBe(true);
    expect(loadTabQuestEpoch("pvp")).toBe(2);
    expect(followStoredQuestEpoch("pvp")).toBe(false);
  });

  it("a fresh tab has no epoch until it reads the account", () => {
    resetTabQuestEpochsForTests();
    expect(loadTabQuestEpoch("pve")).toBeUndefined();
  });

  it("adopting the account ledger replaces local progress instead of unioning it", () => {
    saveTaskProgress("pvp", ["pre-prestige-1", "pre-prestige-2"], ["pre-start"]);
    adoptServerTaskLedger("pvp", {
      done: ["after"],
      started: [],
      failed: [],
      objectives: [],
      cleared: new Map([["manual", "2026-10-14 09:00:00"]]),
      boundary: {
        resetAt: "2026-10-13 15:00:00",
        pendingClearAt: "",
        profileId: "aa11",
        epoch: 2,
      },
    });
    expect(loadTaskDoneIds("pvp")).toEqual(["after"]);
    expect(loadTaskStartedIds("pvp")).toEqual([]);
    expect(loadQuestServerEpoch("pvp")).toBe(2);
    expect(loadQuestProgressFloor("pvp")).toBe("2026-10-13 15:00:00");
    // local marks older than the account floor are covered by the floor and dropped
    expect(loadTaskClearedDone("pvp").has("pre-prestige-1")).toBe(false);
    expect(loadTaskClearedDone("pvp").get("manual")).toBe("2026-10-14 09:00:00");
    expect(loadQuestSyncFromLatest("pvp")).toBe(false);
  });

  it("an unresolved account clear keeps the next sync pinned to the latest profile", () => {
    adoptServerTaskLedger("pvp", {
      done: [],
      started: [],
      failed: [],
      objectives: [],
      cleared: new Map(),
      boundary: {
        resetAt: "",
        pendingClearAt: "2026-10-13 15:00:00",
        profileId: "",
        epoch: 1,
      },
    });
    expect(loadQuestSyncFromLatest("pvp")).toBe(true);
    expect(loadLocalQuestBoundary("pvp").pendingClearAt).toBe("2026-10-13 15:00:00");
  });

  it("guests apply User replay reset locally and clear the pending flag", () => {
    saveTaskProgress("pvp", ["old"], []);
    clearTaskProgressForResync("pvp");
    applyQuestReplayReset("pvp", {
      profileId: "aa11",
      fromAt: "2026-10-13 15:00:00",
      done: ["new"],
      started: [],
      failed: [],
    });
    expect(loadTaskDoneIds("pvp")).toEqual(["new"]);
    expect(loadQuestProgressFloor("pvp")).toBe("2026-10-13 15:00:00");
    expect(loadQuestSyncFromLatest("pvp")).toBe(false);
    expect(loadQuestClearedAt("pvp")).toBe("");
    expect(loadQuestProfileId("pvp")).toBe("aa11");
  });
});

describe("task level and loyalty marks", () => {
  it("hides a missing player level and clamps loyalty to 1–4", () => {
    expect(taskPlayerLevelLabel(undefined)).toBe("—");
    expect(taskPlayerLevelLabel(0)).toBe("—");
    expect(taskPlayerLevelLabel(15)).toBe("15");
    expect(taskLoyaltyLevel(undefined)).toBe(1);
    expect(taskLoyaltyLevel(0)).toBe(1);
    expect(taskLoyaltyLevel(2)).toBe(2);
    expect(taskLoyaltyLevel(3)).toBe(3);
    expect(taskLoyaltyLevel(4)).toBe(4);
    expect(taskLoyaltyLevel(9)).toBe(4);
  });

  it("marks upload=true when clearedDone filters out server started/failed tasks", () => {
    const plan = planAccountTaskHydrate({
      serverDone: [],
      serverStarted: ["task-a"],
      serverFailed: ["task-b"],
      localDone: [],
      localStarted: [],
      localFailed: [],
      clearedDone: new Map([
        ["task-a", "2026-10-13 15:00:00"],
        ["task-b", "2026-10-13 15:00:00"],
      ]),
    });
    expect(plan.started).toEqual([]);
    expect(plan.failed).toEqual([]);
    expect(plan.upload).toBe(true);

    // localStarted / localFailed 中已被 done 覆盖的条目被 cleanTaskProgress 过滤后与服务端一致，无需上传
    const noopPlan = planAccountTaskHydrate({
      serverDone: ["task-done"],
      serverStarted: ["task-keep"],
      serverFailed: [],
      localDone: [],
      localStarted: ["task-done"],
      localFailed: ["task-done"],
      clearedDone: new Map(),
    });
    expect(noopPlan.done).toEqual(["task-done"]);
    expect(noopPlan.started).toEqual(["task-keep"]);
    expect(noopPlan.failed).toEqual([]);
    expect(noopPlan.upload).toBe(false);

    // 清除后本地重新标记为 started/failed 应保留并触发 upload=true
    const reMarkedPlan = planAccountTaskHydrate({
      serverDone: [],
      serverStarted: [],
      serverFailed: [],
      localDone: [],
      localStarted: ["task-cleared-a"],
      localFailed: ["task-cleared-b"],
      clearedDone: new Map([
        ["task-cleared-a", "2026-10-13 15:00:00"],
        ["task-cleared-b", "2026-10-13 15:00:00"],
      ]),
    });
    expect(reMarkedPlan.started).toEqual(["task-cleared-a"]);
    expect(reMarkedPlan.failed).toEqual(["task-cleared-b"]);
    expect(reMarkedPlan.upload).toBe(true);

    // 服务端返回已完成任务且本地新完成服务端进行中/失败项时，应过滤并标记 upload=true
    const promotedPlan = planAccountTaskHydrate({
      serverDone: [],
      serverStarted: ["task-promoted", "task-live"],
      serverFailed: ["task-promoted-b"],
      localDone: ["task-promoted", "task-promoted-b"],
      localStarted: [],
      localFailed: [],
      clearedDone: new Map(),
    });
    expect(promotedPlan.done).toEqual(["task-promoted", "task-promoted-b"]);
    expect(promotedPlan.started).toEqual(["task-live"]);
    expect(promotedPlan.failed).toEqual([]);
    expect(promotedPlan.upload).toBe(true);
  });

  it("clears in-memory tabQuestEpochs when progress owner changes on logout or account switch", () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
      removeItem: (k: string) => {
        mem.delete(k);
      },
    };
    claimTarkovProgressOwner(storage, 1);
    saveQuestServerEpoch("pvp", 4);
    expect(loadTabQuestEpoch("pvp")).toBe(4);

    claimTarkovProgressOwner(storage, null, 1);
    expect(loadTabQuestEpoch("pvp")).toBeUndefined();
  });

  it("rf061: explains unresolved missing prereqs without unlocking them automatically", () => {
    const blocked = { id: "b", prereq_ids: ["a", "gone"] };
    expect(taskIsAvailable(blocked, new Set(["a"]), new Set(), new Set())).toBe(false);
    expect(unresolvedPrereqIds(blocked, new Set(["a", "b"]))).toEqual(["gone"]);
    expect(unresolvedPrereqIds(blocked, new Set(["a", "b", "gone"]))).toEqual([]);
  });

  it("rf063: computes closure on full graph before filtering by trader, search, or empty subset", () => {
    const full: TaskListItem[] = [
      task("p-fail", "Prapor Fail", { trader_slug: "prapor", trader_name: "Prapor" }),
      task("t-child", "Therapist Child", {
        trader_slug: "therapist",
        trader_name: "Therapist",
        prereq_ids: ["p-fail"],
      }),
      task("t-ok", "Therapist OK", {
        trader_slug: "therapist",
        trader_name: "Therapist",
      }),
      task("m-win", "Mutex Win", {
        trader_slug: "prapor",
        mutex_ids: ["m-lose"],
      }),
      task("m-lose", "Mutex Lose", {
        trader_slug: "therapist",
        mutex_ids: ["m-win"],
      }),
    ];
    const done = new Set(["m-win"]);
    const failed = new Set(["p-fail"]);
    const closed = collectClosedTaskIds(full, done, new Set(), failed);

    // Filtered therapist subset alone would miss cross-trader failed prereq & mutex.
    const therapistOnly = full.filter((row) => row.trader_slug === "therapist");
    expect(summarizeTaskProgress(therapistOnly, done, new Set(), failed, closed)).toEqual({
      total: 3,
      incomplete: 1,
      active: 0,
      completed: 0,
      failed: 1,
      unreachable: 1,
    });
    expect(summarizeTaskProgress([], done, new Set(), failed, closed)).toEqual({
      total: 0,
      incomplete: 0,
      active: 0,
      completed: 0,
      failed: 0,
      unreachable: 0,
    });

    const groups = groupTasksByTrader(
      full,
      [
        { slug: "prapor", name: "Prapor" },
        { slug: "therapist", name: "Therapist" },
      ],
      done,
      { q: "Therapist" },
      new Set(),
      failed,
      closed,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.traderSlug).toBe("therapist");
    expect(groups[0]?.total).toBe(3);
    expect(groups[0]?.items.map((r) => r.id)).toEqual(["t-child", "t-ok"]);
    expect(resolveTaskStatus("t-child", done, new Set(), therapistOnly[0], failed, closed)).toBe(
      "unreachable",
    );
  });

  it("rf064: collectClosedTaskIds propagates deep chains and terminates on cycles", () => {
    const deep = Array.from({ length: 100 }, (_, idx) =>
      task(`d${idx}`, `D${idx}`, { prereq_ids: idx > 0 ? [`d${idx - 1}`] : [] }),
    );
    const closed = collectClosedTaskIds(deep, new Set(), new Set(), new Set(["d0"]));
    expect(closed.size).toBe(100);
    expect(closed.has("d99")).toBe(true);

    const cyclic = [
      task("c1", "C1", { prereq_ids: ["c3"] }),
      task("c2", "C2", { prereq_ids: ["c1"] }),
      task("c3", "C3", { prereq_ids: ["c2"] }),
    ];
    const cycClosed = collectClosedTaskIds(cyclic, new Set(), new Set(), new Set(["c1"]));
    expect([...cycClosed].sort()).toEqual(["c1", "c2", "c3"]);
  });
});
