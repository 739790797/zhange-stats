import { describe, expect, it } from "vitest";
import { TaskGraphWalkLimitError } from "./tarkovTaskLineLedger";
import { clearedDoneAfter, clearedMarksForReplay } from "./tarkovTaskTree";
import {
  accountHasQuestState,
  applyQuestLogState,
  buildQuestLogCatalog,
  buildQuestLogSyncReview,
  collectQuestEventsFromSessions,
  collectQuestReplayDrops,
  foldQuestEvents,
  foldSessionQuests,
  formatLastQuestSyncLine,
  formatQuestLogDropHint,
  formatQuestLogEventLine,
  formatQuestLogStatusChange,
  formatQuestSyncDeltaLine,
  formatSignedDelta,
  mergeQuestProgressFromFolded,
  questProgressDelta,
  clampQuestReplayFromAt,
  planClearedQuestReplay,
  planLatestProfileReplay,
  questProfileResetPlan,
  mergeQuestProgressFromLogs,
  questsMatchingReplay,
  replayQuestEvents,
  sessionModeMatchesGameMode,
} from "./tarkovTaskLogSync";
import type { TarkovLogIdentity, TarkovLogQuestEvent } from "./tarkovGameLogs";

function ev(kind: TarkovLogQuestEvent["kind"], taskId: string, at: string): TarkovLogQuestEvent {
  return { kind, taskId, at };
}

function ident(profileId: string, at: string, sessionMode = "regular"): TarkovLogIdentity {
  return { profileId, at, sessionMode, accountId: "1", version: "1.0.0" };
}

describe("questProfileResetPlan", () => {
  it("keeps the ledger when the stored profile is still current", () => {
    expect(
      questProfileResetPlan({
        gameMode: "pvp",
        storedProfileId: "aaa",
        identities: [ident("aaa", "2026-03-01 10:00:00")],
      }),
    ).toEqual({ profileId: "aaa", at: "2026-03-01 10:00:00", reset: false });
  });

  it("resets when prestige replaced the stored profile", () => {
    expect(
      questProfileResetPlan({
        gameMode: "pvp",
        storedProfileId: "old",
        identities: [
          ident("old", "2026-01-01 10:00:00"),
          ident("new", "2026-06-02 08:00:00"),
          ident("new", "2026-06-01 09:00:00"),
        ],
        replayProfileId: "new",
      }),
    ).toEqual({ profileId: "new", at: "2026-06-01 09:00:00", reset: true });
  });

  it("resets a first sync once logs show an earlier profile of this mode", () => {
    expect(
      questProfileResetPlan({
        gameMode: "pvp",
        identities: [ident("old", "2026-01-01 10:00:00"), ident("new", "2026-06-01 09:00:00")],
      })?.reset,
    ).toBe(true);
    expect(
      questProfileResetPlan({
        gameMode: "pvp",
        identities: [ident("only", "2026-06-01 09:00:00")],
      }),
    ).toMatchObject({ profileId: "only", reset: false });
  });

  it("does not reset when the replay profile is absent from these logs", () => {
    expect(
      questProfileResetPlan({
        gameMode: "pvp",
        storedProfileId: "old",
        identities: [ident("old", "2026-01-01 10:00:00")],
        replayProfileId: "missing",
      }),
    ).toBeNull();
  });

  it("does not treat another mode or an older replay as prestige", () => {
    expect(
      questProfileResetPlan({
        gameMode: "pvp",
        identities: [
          ident("pvp-a", "2026-06-01 09:00:00", "regular"),
          ident("pve-b", "2026-06-02 09:00:00", "pve"),
        ],
      }),
    ).toMatchObject({ profileId: "pvp-a", reset: false });
    expect(
      questProfileResetPlan({
        gameMode: "pvp",
        storedProfileId: "new",
        identities: [ident("old", "2026-01-01 10:00:00"), ident("new", "2026-06-01 09:00:00")],
        replayProfileId: "old",
      }),
    ).toMatchObject({ profileId: "old", reset: false });
  });
});

describe("planClearedQuestReplay", () => {
  it("keeps a same-profile clear from replaying quests before the clear", () => {
    expect(
      planClearedQuestReplay({
        gameMode: "pvp",
        storedProfileId: "aaa",
        clearedAt: "2026-10-09 09:00:00",
        identities: [ident("aaa", "2026-01-01 10:00:00"), ident("aaa", "2026-10-08 10:00:00")],
      }),
    ).toEqual({
      profileId: "aaa",
      fromAt: "2026-10-09 09:00:00",
      freshProfile: false,
    });
  });

  it("replays a new profile from its first appearance even if the clear is later", () => {
    expect(
      planClearedQuestReplay({
        gameMode: "pvp",
        storedProfileId: "old",
        clearedAt: "2026-10-09 09:00:00",
        identities: [
          ident("old", "2026-01-01 10:00:00"),
          ident("new", "2026-10-08 08:00:00"),
          ident("new", "2026-10-01 09:00:00"),
        ],
      }),
    ).toEqual({
      profileId: "new",
      fromAt: "2026-10-01 09:00:00",
      freshProfile: true,
    });
    expect(clampQuestReplayFromAt("2026-10-01 09:00:00", "2026-10-01 09:00:00")).toBe(
      "2026-10-01 09:00:00",
    );
  });

  it("drops completions from before the clear when the profile id did not change", () => {
    const plan = planClearedQuestReplay({
      gameMode: "pvp",
      storedProfileId: "aaa",
      clearedAt: "2026-10-09 09:00:00",
      identities: [ident("aaa", "2026-01-01 10:00:00"), ident("aaa", "2026-10-09 12:00:00")],
    });
    const events = questsMatchingReplay(
      {
        sessionMode: "regular",
        quests: [
          {
            kind: "completed",
            taskId: "old-task",
            at: "2026-06-01 10:00:00",
            sessionMode: "regular",
            profileId: "aaa",
          },
          {
            kind: "started",
            taskId: "new-task",
            at: "2026-10-09 12:30:00",
            sessionMode: "regular",
            profileId: "aaa",
          },
        ],
      },
      {
        gameMode: "pvp",
        profileId: plan?.profileId,
        fromAt: plan?.fromAt,
      },
    );
    expect(events.map((row) => row.taskId)).toEqual(["new-task"]);
    expect(applyQuestLogState([], [], foldQuestEvents(new Map(), events))).toEqual({
      done: [],
      started: ["new-task"],
      failed: [],
    });
  });
});

describe("planLatestProfileReplay", () => {
  it("uses the only profile when the player has not prestiged", () => {
    expect(
      planLatestProfileReplay(
        [ident("only", "2026-03-01 10:00:00"), ident("only", "2026-04-01 10:00:00")],
        "pvp",
      ),
    ).toEqual({ profileId: "only", at: "2026-03-01 10:00:00" });
  });

  it("uses the newest profile and ignores an older breakpoint", () => {
    expect(
      planLatestProfileReplay(
        [
          ident("old", "2026-01-01 10:00:00"),
          ident("new", "2026-06-02 08:00:00"),
          ident("new", "2026-06-01 09:00:00"),
          ident("pve", "2026-07-01 09:00:00", "pve"),
        ],
        "pvp",
      ),
    ).toEqual({ profileId: "new", at: "2026-06-01 09:00:00" });
  });
});

describe("applyQuestLogState prestige clear", () => {
  it("drops wiped tasks and keeps a start that happens after the new profile", () => {
    const cleared = new Map([
      ["old-done", "2026-06-01 09:00:00"],
      ["old-start", "2026-06-01 09:00:00"],
      ["old-fail", "2026-06-01 09:00:00"],
    ]);
    expect(
      applyQuestLogState(
        ["old-done"],
        ["old-start"],
        new Map([
          [
            "old-start",
            {
              kind: "started",
              at: "2026-06-02 10:00:00",
              everCompleted: false,
            },
          ],
        ]),
        undefined,
        [],
        cleared,
      ),
    ).toEqual({
      done: [],
      started: ["old-start"],
      failed: [],
    });
    expect(
      applyQuestLogState(["old-done"], ["old-start"], new Map(), undefined, ["old-fail"], cleared),
    ).toEqual({ done: [], started: [], failed: [] });
  });
});

describe("sessionModeMatchesGameMode", () => {
  it("maps regular / pvp / pve and drops blank or unknown modes", () => {
    expect(sessionModeMatchesGameMode("regular", "pvp")).toBe(true);
    expect(sessionModeMatchesGameMode("pvp", "pvp")).toBe(true);
    expect(sessionModeMatchesGameMode("pve", "pve")).toBe(true);
    expect(sessionModeMatchesGameMode("pve", "pvp")).toBe(false);
    expect(sessionModeMatchesGameMode("regular", "pve")).toBe(false);
    expect(sessionModeMatchesGameMode("", "pve")).toBe(false);
    expect(sessionModeMatchesGameMode(undefined, "pvp")).toBe(false);
    expect(sessionModeMatchesGameMode("unknown", "pvp")).toBe(false);
    expect(sessionModeMatchesGameMode("seasonal", "pvp")).toBe(false);
    expect(sessionModeMatchesGameMode("szn", "pvp")).toBe(false);
    expect(sessionModeMatchesGameMode("pvpseason", "pve")).toBe(false);
  });
});

describe("replayQuestEvents", () => {
  it("lets the latest event win", () => {
    const state = replayQuestEvents([
      ev("started", "t1", "2026-01-01 10:00:00"),
      ev("completed", "t1", "2026-01-01 12:00:00"),
      ev("started", "t2", "2026-01-01 11:00:00"),
      ev("failed", "t2", "2026-01-01 13:00:00"),
    ]);
    expect(state.get("t1")?.kind).toBe("completed");
    expect(state.get("t1")?.everCompleted).toBe(true);
    expect(state.get("t2")?.kind).toBe("failed");
    expect(state.get("t2")?.everCompleted).toBe(false);
  });
});

describe("accountHasQuestState", () => {
  it("treats done as covering start/fail, and only done as covering complete", () => {
    const done = new Set(["done"]);
    const started = new Set(["active"]);
    expect(accountHasQuestState(done, started, "done", "completed")).toBe(true);
    expect(accountHasQuestState(done, started, "done", "started")).toBe(true);
    expect(accountHasQuestState(done, started, "active", "started")).toBe(true);
    expect(accountHasQuestState(done, started, "active", "failed")).toBe(false);
    expect(accountHasQuestState(done, started, "active", "failed", new Set(["active"]))).toBe(true);
    expect(accountHasQuestState(done, started, "active", "completed")).toBe(false);
    expect(accountHasQuestState(done, started, "new", "started")).toBe(false);
    expect(accountHasQuestState(done, started, "new", "completed")).toBe(false);
  });
});

describe("applyQuestLogState", () => {
  it("merges log state onto existing progress and drops unknown ids", () => {
    const merged = applyQuestLogState(
      ["old"],
      ["t2"],
      new Map([
        ["t1", "completed"],
        ["t2", "started"],
        ["ghost", "completed"],
      ]),
      new Set(["old", "t1", "t2"]),
    );
    expect(merged.done.sort()).toEqual(["old", "t1"]);
    expect(merged.started).toEqual(["t2"]);
    expect(merged.failed).toEqual([]);
  });

  it("keeps hex quest ids even when the catalog is stale", () => {
    const merged = applyQuestLogState(
      ["5AC346A886F7744E1B083D67"],
      [],
      new Map([
        ["5ac346a886f7744e1b083d67", "started"],
        ["625d6ffaf7308432be1d44c5", "completed"],
      ]),
      new Set(["5ac346a886f7744e1b083d67"]),
    );
    expect(merged.done.sort()).toEqual(["5ac346a886f7744e1b083d67", "625d6ffaf7308432be1d44c5"]);
    expect(merged.started).toEqual([]);
  });

  it("records a failed attempt as failed unless the task is restartable", () => {
    const merged = applyQuestLogState(
      [],
      ["t2"],
      new Map([
        ["t1", "failed"],
        ["t2", "failed"],
      ]),
    );
    expect(merged.done).toEqual([]);
    expect(merged.started).toEqual([]);
    expect(merged.failed.sort()).toEqual(["t1", "t2"]);
  });

  it("keeps a restartable failure as in-progress", () => {
    const catalog = buildQuestLogCatalog([
      { id: "t1", restartable: true },
      { id: "t2", restartable: true },
    ]);
    const merged = applyQuestLogState(
      [],
      ["t2"],
      new Map([
        ["t1", "failed"],
        ["t2", "failed"],
      ]),
      catalog,
    );
    expect(merged.done).toEqual([]);
    expect(merged.failed).toEqual([]);
    expect(merged.started.sort()).toEqual(["t1", "t2"]);
  });

  it("fills missing historical tasks without un-completing the account", () => {
    const merged = applyQuestLogState(
      ["done"],
      ["active"],
      new Map([
        ["done", "started"],
        ["active", "failed"],
        ["old-complete", "completed"],
        ["old-start", "started"],
      ]),
    );
    expect(merged.done.sort()).toEqual(["done", "old-complete"]);
    expect(merged.started.sort()).toEqual(["old-start"]);
    expect(merged.failed).toEqual(["active"]);
  });

  it("sticks a later start/fail after a completed log and fails mutex neighbors", () => {
    const catalog = buildQuestLogCatalog([
      { id: "chem", mutex_ids: ["curio", "big"], prereq_ids: ["pre"] },
      { id: "curio", mutex_ids: ["chem", "big"] },
      { id: "big", mutex_ids: ["chem", "curio"] },
      { id: "pre" },
    ]);
    const folded = foldQuestEvents(new Map(), [
      ev("completed", "chem", "2026-01-01 10:00:00"),
      ev("started", "chem", "2026-01-01 12:00:00"),
      ev("failed", "chem", "2026-01-01 13:00:00"),
    ]);
    expect(folded.get("chem")?.kind).toBe("failed");
    expect(folded.get("chem")?.everCompleted).toBe(true);
    const merged = applyQuestLogState([], [], folded, catalog);
    expect(merged.done.sort()).toEqual(["chem", "pre"]);
    expect(merged.failed.sort()).toEqual(["big", "curio"]);
    expect(merged.started).toEqual([]);
  });

  it("does not keep the chemical-4 trio completed together", () => {
    const catalog = buildQuestLogCatalog([
      { id: "chem", mutex_ids: ["curio", "big"] },
      { id: "curio", mutex_ids: ["chem", "big"] },
      { id: "big", mutex_ids: ["chem", "curio"] },
    ]);
    const folded = foldQuestEvents(new Map(), [
      ev("completed", "chem", "2026-01-01 10:00:00"),
      ev("completed", "curio", "2026-01-01 11:00:00"),
      ev("completed", "big", "2026-01-01 12:00:00"),
    ]);
    const merged = applyQuestLogState([], [], folded, catalog);
    expect(merged.done).toEqual(["big"]);
    expect(merged.failed.sort()).toEqual(["chem", "curio"]);
    expect(merged.started).toEqual([]);
  });

  it("does not re-complete a task the user unmarked unless logs are newer", () => {
    const folded = foldQuestEvents(new Map(), [ev("completed", "t1", "2026-01-01 10:00:00")]);
    const cleared = new Map([["t1", "2026-01-01 12:00:00"]]);
    expect(applyQuestLogState(["t1"], [], folded, undefined, [], cleared)).toEqual({
      done: [],
      started: [],
      failed: [],
    });
    expect(
      applyQuestLogState([], [], folded, undefined, [], new Map([["t1", "2026-01-01 09:00:00"]]))
        .done,
    ).toEqual(["t1"]);
  });

  it("does not glue a later start after the user unmarked complete", () => {
    const folded = foldQuestEvents(new Map(), [
      ev("completed", "t1", "2026-01-01 10:00:00"),
      ev("started", "t1", "2026-01-01 13:00:00"),
    ]);
    expect(folded.get("t1")?.kind).toBe("started");
    expect(folded.get("t1")?.everCompleted).toBe(true);
    expect(folded.get("t1")?.completedAt).toBe("2026-01-01 10:00:00");
    expect(
      applyQuestLogState([], [], folded, undefined, [], new Map([["t1", "2026-01-01 12:00:00"]])),
    ).toEqual({
      done: [],
      started: ["t1"],
      failed: [],
    });
  });

  it("drops blocked follow-ups once their blocker is done or started", () => {
    const catalog = buildQuestLogCatalog([{ id: "bat1" }, { id: "price2", blocked_by: ["bat1"] }]);
    const folded = foldQuestEvents(new Map(), [
      ev("completed", "price2", "2026-01-01 10:00:00"),
      ev("completed", "bat1", "2026-01-01 11:00:00"),
    ]);
    expect(applyQuestLogState([], [], folded, catalog)).toEqual({
      done: ["bat1"],
      started: [],
      failed: [],
    });
  });
});

describe("collectQuestEventsFromSessions", () => {
  it("keeps only the current game mode", () => {
    const events = collectQuestEventsFromSessions(
      [
        {
          parsed: {
            events: [],
            raids: [],
            sessionMode: "regular",
            quests: [ev("completed", "pvp-q", "2026-01-01 10:00:00")],
          },
        },
        {
          parsed: {
            events: [],
            raids: [],
            sessionMode: "pve",
            quests: [ev("completed", "pve-q", "2026-01-01 11:00:00")],
          },
        },
      ],
      "pvp",
    );
    expect(events.map((row) => row.taskId)).toEqual(["pvp-q"]);
  });

  it("splits a folder that switched Session mode mid-session", () => {
    const parsed = {
      events: [],
      raids: [],
      sessionMode: "Pve",
      quests: [
        {
          kind: "completed" as const,
          taskId: "pvp-q",
          at: "2026-01-01 10:00:00",
          sessionMode: "regular",
        },
        {
          kind: "started" as const,
          taskId: "pve-q",
          at: "2026-01-01 11:00:00",
          sessionMode: "Pve",
        },
      ],
    };
    expect(collectQuestEventsFromSessions([{ parsed }], "pvp").map((row) => row.taskId)).toEqual([
      "pvp-q",
    ]);
    expect(collectQuestEventsFromSessions([{ parsed }], "pve").map((row) => row.taskId)).toEqual([
      "pve-q",
    ]);
  });
});

describe("mergeQuestProgressFromLogs", () => {
  it("replays matching sessions onto current lists", () => {
    const merged = mergeQuestProgressFromLogs(
      [],
      [],
      [
        {
          parsed: {
            events: [],
            raids: [],
            sessionMode: "pve",
            quests: [
              ev("started", "a", "2026-01-01 10:00:00"),
              ev("completed", "b", "2026-01-01 11:00:00"),
            ],
          },
        },
      ],
      "pve",
    );
    expect(merged.done).toEqual(["b"]);
    expect(merged.started).toEqual(["a"]);
    expect(merged.failed).toEqual([]);
    expect(merged.eventCount).toBe(2);
    expect(merged.latestEventAt).toBe("2026-01-01 11:00:00");
  });

  it("applies historical log tasks the account is still missing", () => {
    const merged = mergeQuestProgressFromLogs(
      ["old"],
      [],
      [
        {
          parsed: {
            events: [],
            raids: [],
            sessionMode: "pve",
            quests: [
              ev("completed", "old", "2026-01-01 10:00:00"),
              ev("started", "old", "2026-01-01 12:00:00"),
              ev("completed", "missed", "2026-01-01 09:00:00"),
              ev("started", "fresh", "2026-01-01 12:00:01"),
            ],
          },
        },
      ],
      "pve",
    );
    expect(merged.done.sort()).toEqual(["missed", "old"]);
    expect(merged.started).toEqual(["fresh"]);
    expect(merged.failed).toEqual([]);
    expect(merged.eventCount).toBe(4);
  });
});

describe("foldQuestEvents", () => {
  it("keeps the later clock when sessions arrive out of order", () => {
    const first = foldQuestEvents(new Map(), [ev("completed", "t1", "2026-01-01 12:00:00")]);
    const second = foldQuestEvents(first, [
      ev("started", "t1", "2026-01-01 10:00:00"),
      ev("started", "t2", "2026-01-01 11:00:00"),
    ]);
    expect(second.get("t1")).toEqual({
      kind: "completed",
      at: "2026-01-01 12:00:00",
      everCompleted: true,
      completedAt: "2026-01-01 12:00:00",
    });
    expect(second.get("t2")?.kind).toBe("started");
  });
});

describe("foldSessionQuests", () => {
  it("skips the other game mode and does not keep file text", () => {
    const skipped = foldSessionQuests(
      new Map(),
      {
        sessionMode: "pve",
        quests: [ev("completed", "pve-q", "2026-01-01 10:00:00")],
      },
      "pvp",
    );
    expect(skipped.eventCount).toBe(0);
    expect(skipped.next.size).toBe(0);

    const folded = foldSessionQuests(
      new Map(),
      {
        sessionMode: "regular",
        quests: [ev("completed", "pvp-q", "2026-01-01 10:00:00")],
      },
      "pvp",
    );
    expect(folded.eventCount).toBe(1);
    expect(folded.next.get("pvp-q")?.kind).toBe("completed");
  });

  it("keeps matching quests when the folder later switched mode", () => {
    const folded = foldSessionQuests(
      new Map(),
      {
        sessionMode: "Pve",
        quests: [
          {
            kind: "completed",
            taskId: "pvp-q",
            at: "2026-01-01 10:00:00",
            sessionMode: "regular",
          },
          {
            kind: "started",
            taskId: "pve-q",
            at: "2026-01-01 11:00:00",
            sessionMode: "Pve",
          },
        ],
      },
      "pvp",
    );
    expect(folded.eventCount).toBe(1);
    expect(folded.next.get("pvp-q")?.kind).toBe("completed");
    expect(folded.next.has("pve-q")).toBe(false);
  });

  it("does not fold seasonal quests into the PVP ledger", () => {
    const folded = foldSessionQuests(
      new Map(),
      {
        sessionMode: "seasonal",
        quests: [
          {
            kind: "completed",
            taskId: "szn-q",
            at: "2026-01-01 10:00:00",
            sessionMode: "SZN",
            profileId: "season-pmc",
          },
        ],
      },
      "pvp",
    );
    expect(folded.eventCount).toBe(0);
    expect(folded.next.size).toBe(0);
  });
});

describe("questsMatchingReplay", () => {
  it("keeps the current profile and reports drop reasons", () => {
    const parsed = {
      sessionMode: "",
      quests: [
        {
          kind: "completed" as const,
          taskId: "mine",
          at: "2026-01-01 12:00:00",
          sessionMode: "regular",
          profileId: "aaa",
        },
        {
          kind: "started" as const,
          taskId: "other",
          at: "2026-01-01 12:01:00",
          sessionMode: "regular",
          profileId: "bbb",
        },
        {
          kind: "started" as const,
          taskId: "szn",
          at: "2026-01-01 12:02:00",
          sessionMode: "seasonal",
          profileId: "aaa",
        },
        {
          kind: "started" as const,
          taskId: "blank",
          at: "2026-01-01 12:03:00",
          profileId: "aaa",
        },
      ],
      drops: [
        {
          at: "2026-01-01 11:00:00",
          reason: "json_bad" as const,
        },
        {
          at: "2026-01-01 12:04:00",
          reason: "json_bad" as const,
        },
      ],
    };
    const filter = {
      gameMode: "pvp" as const,
      profileId: "aaa",
      fromAt: "2026-01-01 12:00:00",
    };
    expect(questsMatchingReplay(parsed, filter).map((row) => row.taskId)).toEqual(["mine"]);
    const drops = collectQuestReplayDrops(parsed, filter);
    expect(drops.map((row) => row.reason).sort()).toEqual([
      "json_bad",
      "no_session_mode",
      "profile",
      "seasonal",
    ]);
    expect(formatQuestLogDropHint(drops)).toBe(
      "丢弃 4 条：JSON 坏块 1，其他角色 1，赛季 1，无 Session mode 1",
    );
  });
});

describe("mergeQuestProgressFromFolded", () => {
  it("applies the folded map the same way as replaying sessions", () => {
    const { next, eventCount } = foldSessionQuests(
      new Map(),
      {
        sessionMode: "pve",
        quests: [
          ev("started", "a", "2026-01-01 10:00:00"),
          ev("completed", "b", "2026-01-01 11:00:00"),
        ],
      },
      "pve",
    );
    const merged = mergeQuestProgressFromFolded([], [], next, eventCount);
    expect(merged.done).toEqual(["b"]);
    expect(merged.started).toEqual(["a"]);
    expect(merged.failed).toEqual([]);
    expect(merged.eventCount).toBe(2);
    expect(merged.latestEventAt).toBe("2026-01-01 11:00:00");
  });
});

describe("formatLastQuestSyncLine", () => {
  it("prints the last sync clock", () => {
    expect(formatLastQuestSyncLine(null)).toBe("上次同步时间：—");
    expect(formatLastQuestSyncLine("2026-08-31 00:40:05")).toBe(
      "上次同步时间：2026-08-31 00:40:05",
    );
  });
});

describe("questProgressDelta", () => {
  it("reports signed bucket changes", () => {
    expect(questProgressDelta(["a"], ["b", "c"], ["a", "b"], ["c"])).toEqual({
      done: 1,
      started: -1,
      failed: 0,
      unfinished: 0,
    });
    expect(questProgressDelta([], [], ["a"], ["b", "c"])).toEqual({
      done: 1,
      started: 2,
      failed: 0,
      unfinished: -3,
    });
    expect(formatSignedDelta(3)).toBe("+3");
    expect(formatSignedDelta(-2)).toBe("-2");
    expect(formatSignedDelta(0)).toBe("0");
    expect(
      formatQuestSyncDeltaLine("incremental", {
        done: 2,
        started: -1,
        failed: 0,
        unfinished: -1,
      }),
    ).toBe("已增量同步 已完成 +2，进行中 -1，失败 0，未完成 -1");
    expect(
      formatQuestSyncDeltaLine("backfill", {
        done: 72,
        started: 14,
        failed: 0,
        unfinished: -86,
      }),
    ).toBe("已从日志回填 已完成 +72，进行中 +14，失败 0，未完成 -86");
  });
});

describe("buildQuestLogSyncReview", () => {
  it("keeps the timestamped log line and labels the status jump", () => {
    expect(formatQuestLogEventLine(ev("completed", "t1", "2026-01-01 10:00:00"))).toBe(
      "2026-01-01 10:00:00 ChatMessageReceived completed",
    );
    expect(formatQuestLogStatusChange("todo", "done")).toBe("未完成→已完成");
    const rows = buildQuestLogSyncReview(
      [
        {
          kind: "started",
          taskId: "t1",
          at: "2026-01-01 10:00:00",
          line: "2026-01-01 10:00:00.000|x|Info|Got notification | ChatMessageReceived",
        },
        {
          kind: "completed",
          taskId: "t1",
          at: "2026-01-01 11:00:00",
          line: "2026-01-01 11:00:00.000|x|Info|Got notification | ChatMessageReceived",
        },
      ],
      { done: [], started: [], failed: [] },
      { items: [{ id: "t1", name: "惩罚者 - 1" }] },
    );
    expect(
      rows.map((row) => ({
        line: row.line,
        taskName: row.taskName,
        change: row.change,
      })),
    ).toEqual([
      {
        line: "2026-01-01 10:00:00.000|x|Info|Got notification | ChatMessageReceived",
        taskName: "惩罚者 - 1",
        change: "未完成→进行中",
      },
      {
        line: "2026-01-01 11:00:00.000|x|Info|Got notification | ChatMessageReceived",
        taskName: "惩罚者 - 1",
        change: "进行中→已完成",
      },
    ]);
  });

  it("does not keep every row at 未完成 when a blanket clear stamped the ledger", () => {
    const stamp = "2026-10-14 12:00:00";
    const cleared = clearedMarksForReplay(
      new Map([
        ["t1", stamp],
        ["t2", stamp],
      ]),
      new Map(),
      "",
    );
    const rows = buildQuestLogSyncReview(
      [
        {
          kind: "started",
          taskId: "t1",
          at: "2026-09-09 00:10:00",
          line: "2026-09-09 00:10:00.000|x|Info|Got notification | ChatMessageReceived",
        },
        {
          kind: "completed",
          taskId: "t1",
          at: "2026-09-09 00:20:00",
          line: "2026-09-09 00:20:00.000|x|Info|Got notification | ChatMessageReceived",
        },
      ],
      { done: [], started: [], failed: [] },
      { items: [{ id: "t1", name: "惩罚者 - 1" }], clearedDone: cleared },
    );
    expect(rows.map((row) => row.change)).toEqual(["未完成→进行中", "进行中→已完成"]);
  });
});

describe("reset replay and manual unchecks", () => {
  it("still honours unchecks newer than the floor", () => {
    // 转生下限 10:00；11:00 完成 x，12:00 玩家手动取消；08:00 取消的 y 已被下限覆盖
    const { next, eventCount } = foldSessionQuests(
      new Map(),
      {
        sessionMode: "pve",
        quests: [
          ev("completed", "x", "2026-01-01 11:00:00"),
          ev("completed", "y", "2026-01-01 10:30:00"),
        ],
      },
      "pve",
    );
    const cleared = new Map([
      ["x", "2026-01-01 12:00:00"],
      ["y", "2026-01-01 08:00:00"],
    ]);
    const kept = clearedDoneAfter(cleared, "2026-01-01 10:00:00");
    expect([...kept.keys()]).toEqual(["x"]);
    const merged = mergeQuestProgressFromFolded([], [], next, eventCount, undefined, [], kept);
    expect(merged.done).toEqual(["y"]);
    // 不重置（下限为空）时全部照认
    expect(clearedDoneAfter(cleared, "").size).toBe(2);
  });

  it("normalizes clearedDone and logState quest ids consistently", () => {
    const folded = foldQuestEvents(new Map(), [ev("completed", "T1", "2026-01-01 10:00:00")]);
    const cleared = new Map([["  T1  ", "2026-01-01 12:00:00"]]);
    expect(applyQuestLogState(["t1"], [], folded, undefined, [], cleared)).toEqual({
      done: [],
      started: [],
      failed: [],
    });
  });

  it("rf064: backfills deep prerequisite chains and cycles without silent truncation", () => {
    const chain = Array.from({ length: 80 }, (_, idx) => ({
      id: `c${idx}`,
      prereq_ids: idx > 0 ? [`c${idx - 1}`] : [],
    }));
    const catalog = buildQuestLogCatalog(chain);
    const folded = foldQuestEvents(new Map(), [ev("completed", "c79", "2026-01-01 10:00:00")]);
    const applied = applyQuestLogState([], [], folded, catalog);
    expect(applied.done.length).toBe(80);
    expect(applied.done).toContain("c0");
    expect(applied.done).toContain("c79");

    // Cycle terminates cleanly and fills all reachable nodes
    const cyclic = buildQuestLogCatalog([
      { id: "x1", prereq_ids: ["x3"] },
      { id: "x2", prereq_ids: ["x1"] },
      { id: "x3", prereq_ids: ["x2"] },
    ]);
    const cycOut = applyQuestLogState(
      [],
      [],
      foldQuestEvents(new Map(), [ev("completed", "x1", "2026-01-01 10:00:00")]),
      cyclic,
    );
    expect([...cycOut.done].sort()).toEqual(["x1", "x2", "x3"]);

    // Defensive safety limit fails loudly instead of silently truncating
    expect(() =>
      applyQuestLogState([], [], folded, catalog, [], undefined, { maxNodes: 10 }),
    ).toThrow(TaskGraphWalkLimitError);
  });

  it("rf066: resolves BTR non-clique log replay identically regardless of insertion order", () => {
    const btr = buildQuestLogCatalog([
      { id: "price1", mutex_ids: ["choose"] },
      { id: "price2", mutex_ids: ["choose"] },
      { id: "choose", mutex_ids: ["price1", "price2"] },
    ]);
    const entries: Array<
      [string, { kind: "completed"; at: string; everCompleted: boolean; completedAt: string }]
    > = [
      [
        "price1",
        {
          kind: "completed",
          at: "2026-01-01 11:00:00",
          everCompleted: true,
          completedAt: "2026-01-01 11:00:00",
        },
      ],
      [
        "choose",
        {
          kind: "completed",
          at: "2026-01-01 10:00:00",
          everCompleted: true,
          completedAt: "2026-01-01 10:00:00",
        },
      ],
      [
        "price2",
        {
          kind: "completed",
          at: "2026-01-01 12:00:00",
          everCompleted: true,
          completedAt: "2026-01-01 12:00:00",
        },
      ],
    ];
    for (const perm of [
      [entries[0], entries[1], entries[2]],
      [entries[0], entries[2], entries[1]],
      [entries[1], entries[0], entries[2]],
      [entries[1], entries[2], entries[0]],
      [entries[2], entries[0], entries[1]],
      [entries[2], entries[1], entries[0]],
    ]) {
      const out = applyQuestLogState([], [], new Map(perm), btr);
      expect([...out.done].sort()).toEqual(["price1", "price2"]);
      expect(out.failed).toEqual(["choose"]);
    }
  });
});
