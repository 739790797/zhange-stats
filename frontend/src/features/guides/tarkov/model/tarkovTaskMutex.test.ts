import { describe, expect, it } from "vitest";
import { applyMutexLedger, mutexIndexFromTasks } from "./tarkovTaskMutex";

const chem = mutexIndexFromTasks([
  { id: "chem", mutex_ids: ["curio", "big"] },
  { id: "curio", mutex_ids: ["chem", "big"] },
  { id: "big", mutex_ids: ["chem", "curio"] },
]);

describe("applyMutexLedger", () => {
  it("fails started mutex neighbors of a completed task", () => {
    expect(applyMutexLedger(["chem"], ["curio"], [], chem)).toEqual({
      done: ["chem"],
      started: [],
      failed: ["curio"],
    });
  });

  it("does not allow the chemical-4 trio to stay completed together", () => {
    const next = applyMutexLedger(["chem", "curio", "big"], [], [], chem);
    expect(next.done).toEqual(["big"]);
    expect(next.failed.sort()).toEqual(["chem", "curio"]);
  });

  it("prefers the later log completion in a mutex group", () => {
    const next = applyMutexLedger(["chem", "curio", "big"], [], [], chem, ["chem", "big"]);
    expect(next.done).toEqual(["big"]);
    expect(next.failed.sort()).toEqual(["chem", "curio"]);
  });

  it("rf066: resolves BTR non-clique strictly along direct edges across all permutations", () => {
    const btr = mutexIndexFromTasks([
      { id: "price1", mutex_ids: ["choose"] },
      { id: "price2", mutex_ids: ["choose"] },
      { id: "choose", mutex_ids: ["price1", "price2"] },
    ]);
    const perms = [
      ["price1", "choose", "price2"],
      ["price1", "price2", "choose"],
      ["choose", "price1", "price2"],
      ["choose", "price2", "price1"],
      ["price2", "price1", "choose"],
      ["price2", "choose", "price1"],
    ];
    for (const order of perms) {
      const p2Wins = applyMutexLedger(order, [], [], btr, ["price2"]);
      expect([...p2Wins.done].sort()).toEqual(["price1", "price2"]);
      expect(p2Wins.failed).toEqual(["choose"]);

      const p1Wins = applyMutexLedger(order, [], [], btr, ["price1"]);
      expect([...p1Wins.done].sort()).toEqual(["price1", "price2"]);
      expect(p1Wins.failed).toEqual(["choose"]);

      const chooseWins = applyMutexLedger(order, [], [], btr, ["choose"]);
      expect(chooseWins.done).toEqual(["choose"]);
      expect([...chooseWins.failed].sort()).toEqual(["price1", "price2"]);
    }
  });

  it("rf066: handles star, chain, triangle, and asymmetric mutex maps deterministically", () => {
    // Star: center — {l1, l2, l3} (one-sided input)
    const star = new Map<string, string[]>([["center", ["l1", "l2", "l3"]]]);
    const leafWins = applyMutexLedger(["l1", "center", "l2", "l3"], [], [], star, ["l2"]);
    expect([...leafWins.done].sort()).toEqual(["l1", "l2", "l3"]);
    expect(leafWins.failed).toEqual(["center"]);

    const centerWins = applyMutexLedger(["l1", "l2", "l3", "center"], [], [], star, ["center"]);
    expect(centerWins.done).toEqual(["center"]);
    expect([...centerWins.failed].sort()).toEqual(["l1", "l2", "l3"]);

    // Chain: a — b — c — d
    const chain = mutexIndexFromTasks([
      { id: "a", mutex_ids: ["b"] },
      { id: "b", mutex_ids: ["a", "c"] },
      { id: "c", mutex_ids: ["b", "d"] },
      { id: "d", mutex_ids: ["c"] },
    ]);
    for (const order of [
      ["a", "b", "c", "d"],
      ["d", "c", "b", "a"],
      ["b", "d", "a", "c"],
      ["c", "a", "d", "b"],
    ]) {
      const next = applyMutexLedger(order, [], [], chain, ["a", "d"]);
      expect([...next.done].sort()).toEqual(["a", "d"]);
      expect([...next.failed].sort()).toEqual(["b", "c"]);
    }
    const chainSingle = applyMutexLedger(["a", "b", "c", "d"], [], [], chain, ["a", "b", "d"]);
    expect([...chainSingle.done].sort()).toEqual(["b", "d"]);
    expect([...chainSingle.failed].sort()).toEqual(["a", "c"]);

    // Triangle: every permutation with prefer=["chem"] gives identical result.
    for (const order of [
      ["chem", "curio", "big"],
      ["curio", "big", "chem"],
      ["big", "chem", "curio"],
    ]) {
      const next = applyMutexLedger(order, [], [], chem, ["chem"]);
      expect(next.done).toEqual(["chem"]);
      expect([...next.failed].sort()).toEqual(["big", "curio"]);
    }
  });
});
