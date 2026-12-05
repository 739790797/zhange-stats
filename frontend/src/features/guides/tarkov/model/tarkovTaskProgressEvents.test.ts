// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  notifyTarkovTaskProgress,
  sameIdLists,
  TARKOV_TASK_PROGRESS_EVENT,
  type TarkovTaskProgressDetail,
} from "./tarkovTaskProgressEvents";

describe("tarkovTaskProgressEvents", () => {
  it("compares id lists order-independently", () => {
    expect(sameIdLists(["b", "a"], ["a", "b"])).toBe(true);
    expect(sameIdLists(["a"], ["a", "b"])).toBe(false);
    expect(sameIdLists(["a", "b"], ["a", "c"])).toBe(false);
  });

  it("dispatches custom progress event on window", () => {
    const received: TarkovTaskProgressDetail[] = [];
    const listener = vi.fn((event: Event) => {
      received.push((event as CustomEvent<TarkovTaskProgressDetail>).detail);
    });
    window.addEventListener(TARKOV_TASK_PROGRESS_EVENT, listener);
    try {
      const detail: TarkovTaskProgressDetail = {
        mode: "pvp",
        done: ["t1"],
        started: ["t2"],
        source: "user",
      };
      notifyTarkovTaskProgress(detail);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(received[0]).toEqual(detail);
    } finally {
      window.removeEventListener(TARKOV_TASK_PROGRESS_EVENT, listener);
    }
  });
});
