import { describe, expect, it } from "vitest";
import {
  TaskGraphWalkLimitError,
  applyTaskLineLedger,
  collectDescendantIds,
  dropBlockedProgress,
  setTaskLineStatus,
  taskLineIndexFromTasks,
} from "./tarkovTaskLineLedger";

const line = taskLineIndexFromTasks([
  { id: "pre" },
  { id: "child", prereq_ids: ["pre"] },
  { id: "grand", prereq_ids: ["child"] },
  { id: "chem", mutex_ids: ["curio", "big"] },
  { id: "curio", mutex_ids: ["chem", "big"] },
  { id: "big", mutex_ids: ["chem", "curio"] },
  { id: "bat1" },
  { id: "price2", blocked_by: ["bat1"], prereq_ids: ["pre"] },
]);

describe("setTaskLineStatus", () => {
  it("completes a task and walks its prereqs", () => {
    expect(setTaskLineStatus([], ["child"], "grand", "done", [], line)).toEqual({
      done: ["grand", "child", "pre"],
      started: [],
      failed: [],
    });
  });

  it("starts a task after completing prereqs", () => {
    expect(setTaskLineStatus([], [], "child", "active", [], line)).toEqual({
      done: ["pre"],
      started: ["child"],
      failed: [],
    });
  });

  it("drops descendants from done/started when failing or clearing", () => {
    expect(
      setTaskLineStatus(["pre", "child", "grand"], ["side"], "child", "failed", [], line),
    ).toEqual({
      done: ["pre"],
      started: ["side"],
      failed: ["child"],
    });
    expect(
      setTaskLineStatus(["pre", "child", "grand"], ["child"], "pre", "todo", ["unrelated"], line),
    ).toEqual({
      done: [],
      started: [],
      failed: ["unrelated"],
    });
  });

  it("keeps only one mutex winner and drops blocked follow-ups", () => {
    expect(setTaskLineStatus(["chem", "curio", "big"], [], "chem", "done", [], line)).toEqual({
      done: ["chem"],
      started: [],
      failed: ["curio", "big"],
    });
    expect(setTaskLineStatus(["price2"], ["bat1"], "bat1", "done", [], line)).toEqual({
      done: ["bat1"],
      started: [],
      failed: [],
    });
  });
});

describe("dropBlockedProgress", () => {
  it("removes tasks whose blockers are done or started", () => {
    expect(dropBlockedProgress(["price2", "keep"], [], ["price2"], line.blockedById)).toEqual({
      done: ["price2", "keep"],
      started: [],
      failed: ["price2"],
    });
    expect(
      dropBlockedProgress(["bat1", "price2", "keep"], [], ["price2"], line.blockedById),
    ).toEqual({
      done: ["bat1", "keep"],
      started: [],
      failed: [],
    });
    expect(applyTaskLineLedger(["bat1", "price2"], ["price2"], ["price2"], line)).toEqual({
      done: ["bat1"],
      started: [],
      failed: [],
    });
  });

  it("rf061: does not fabricate completion for missing/disabled prereqs or wipe historical IDs", () => {
    const partial = taskLineIndexFromTasks([{ id: "b", prereq_ids: ["gone"] }]);
    expect(partial.missingPrereqById?.get("b")).toEqual(["gone"]);
    expect(setTaskLineStatus([], [], "b", "done", [], partial)).toEqual({
      done: ["b"],
      started: [],
      failed: [],
    });
    expect(setTaskLineStatus([], [], "b", "active", [], partial)).toEqual({
      done: [],
      started: ["b"],
      failed: [],
    });
    // Historical account progress referencing "gone" must not be silently deleted.
    expect(setTaskLineStatus(["gone"], [], "b", "done", [], partial)).toEqual({
      done: ["gone", "b"],
      started: [],
      failed: [],
    });
    // Unknown blocker must not drop progress for live tasks.
    const withMissingBlocker = taskLineIndexFromTasks([{ id: "live", blocked_by: ["gone"] }]);
    expect(applyTaskLineLedger(["gone", "live"], [], [], withMissingBlocker)).toEqual({
      done: ["gone", "live"],
      started: [],
      failed: [],
    });
  });

  it("rf064: walks deep chains, wide graphs, cycles, and shared prereqs without silent truncation", () => {
    // Deep chain of 80 nodes (well past former PREREQ_WALK_MAX=32)
    const chain = Array.from({ length: 80 }, (_, idx) => ({
      id: `n${idx}`,
      prereq_ids: idx > 0 ? [`n${idx - 1}`] : [],
    }));
    const chainIdx = taskLineIndexFromTasks(chain);
    const chainDone = setTaskLineStatus([], [], "n79", "done", [], chainIdx);
    expect(chainDone.done.length).toBe(80);
    expect(chainDone.done).toContain("n0");
    expect(chainDone.done).toContain("n79");

    // Wide graph of 400 descendants (well past former DESCENDANT_WALK_MAX=256)
    const wide = [
      { id: "root" },
      ...Array.from({ length: 400 }, (_, idx) => ({ id: `w${idx}`, prereq_ids: ["root"] })),
    ];
    const wideIdx = taskLineIndexFromTasks(wide);
    const descendants = collectDescendantIds("root", wideIdx.childrenById);
    expect(descendants.length).toBe(400);
    const wideCleared = setTaskLineStatus(
      ["root", ...descendants],
      [],
      "root",
      "todo",
      [],
      wideIdx,
    );
    expect(wideCleared.done).toEqual([]);

    // Cycle + shared diamond prereq
    const cyclic = taskLineIndexFromTasks([
      { id: "a", prereq_ids: ["c"] },
      { id: "b", prereq_ids: ["a"] },
      { id: "c", prereq_ids: ["b"] },
      { id: "d", prereq_ids: ["b", "c"] },
    ]);
    const cyclicDone = setTaskLineStatus([], [], "d", "done", [], cyclic);
    expect([...cyclicDone.done].sort()).toEqual(["a", "b", "c", "d"]);

    // Defensive safety limit fails loudly without partial mutation.
    expect(() =>
      setTaskLineStatus(["keep"], [], "n79", "done", [], chainIdx, { maxNodes: 10 }),
    ).toThrow(TaskGraphWalkLimitError);
  });
});
