import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAutochessRateQueue,
  createAutochessSaveQueue,
  parseRetryAfterMs,
} from "./autochessRequestQueue";

const rateLimited = (retryAfter?: string) => ({
  response: {
    status: 429,
    headers: retryAfter ? { "retry-after": retryAfter } : undefined,
  },
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T08:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("parseRetryAfterMs", () => {
  it("parses numeric seconds, AxiosHeaders.get, HTTP dates, and falls back smoothly", () => {
    expect(parseRetryAfterMs(rateLimited("2"), 0)).toBe(2000);
    expect(parseRetryAfterMs(rateLimited("0"), 0)).toBe(1000);
    expect(parseRetryAfterMs(rateLimited("999"), 0)).toBe(60_000);
    expect(
      parseRetryAfterMs(
        {
          response: {
            status: 429,
            headers: { get: (name: string) => (name === "retry-after" ? "4" : null) },
          },
        },
        0,
      ),
    ).toBe(4000);
    expect(parseRetryAfterMs(rateLimited("Tue, 15 Dec 2026 08:00:05 GMT"), 0)).toBe(5000);
    expect(parseRetryAfterMs(rateLimited(), 0)).toBe(1500);
    expect(parseRetryAfterMs(rateLimited(), 2)).toBe(6000);
  });
});

describe("createAutochessRateQueue", () => {
  it("runs serialized requests without extra delay when within budget", async () => {
    const queue = createAutochessRateQueue();
    const signal = new AbortController().signal;
    const order: string[] = [];
    const onWait = vi.fn();

    const p1 = queue.enqueue(
      async () => {
        order.push("first");
        return 1;
      },
      { signal, onWait },
    );
    const p2 = queue.enqueue(
      async () => {
        order.push("second");
        return 2;
      },
      { signal, onWait },
    );

    expect(await Promise.all([p1, p2])).toEqual([1, 2]);
    expect(order).toEqual(["first", "second"]);
    expect(onWait.mock.calls.every(([sec]) => sec === null)).toBe(true);
  });

  it("queues and auto-retries on 429 honoring Retry-After across subsequent requests", async () => {
    const queue = createAutochessRateQueue();
    const signal = new AbortController().signal;
    const onWait = vi.fn();
    const calls = vi.fn().mockRejectedValueOnce(rateLimited("3")).mockResolvedValue("ok");

    const first = queue.enqueue((s) => calls("match-1", s), { signal, onWait });
    const second = queue.enqueue((s) => calls("match-2", s), { signal, onWait });

    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(onWait).toHaveBeenLastCalledWith(3);

    await vi.advanceTimersByTimeAsync(2999);
    expect(calls).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(await first).toBe("ok");
    expect(await second).toBe("ok");
    expect(calls).toHaveBeenCalledTimes(3);
    expect(onWait).toHaveBeenLastCalledWith(null);
  });

  it("rejects immediately on non-429 errors and cancels cleanly on AbortSignal", async () => {
    const queue = createAutochessRateQueue();
    const conflict = { response: { status: 409 } };
    await expect(
      queue.enqueue(
        async () => {
          throw conflict;
        },
        { signal: new AbortController().signal },
      ),
    ).rejects.toBe(conflict);

    const controller = new AbortController();
    const fn = vi.fn().mockRejectedValueOnce(rateLimited("10")).mockResolvedValue("done");
    const aborted = expect(queue.enqueue(fn, { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await aborted;
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("createAutochessSaveQueue", () => {
  it("coalesces rapid prep edits into one flush after debounce", async () => {
    const flushed: string[] = [];
    let latestState = "s0";
    const queue = createAutochessSaveQueue({
      flushLatest: async () => {
        flushed.push(latestState);
        return "saved";
      },
    });
    const signal = new AbortController().signal;

    latestState = "s1";
    queue.schedule(1200, signal);
    await vi.advanceTimersByTimeAsync(500);

    latestState = "s2";
    queue.schedule(1200, signal);
    await vi.advanceTimersByTimeAsync(500);

    latestState = "s3";
    queue.schedule(1200, signal);
    await vi.advanceTimersByTimeAsync(1199);
    expect(flushed).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(flushed).toEqual(["s3"]);
  });

  it("queues on 429, keeps coalescing edits during Retry-After, and retries only latest", async () => {
    let latestState = "s1";
    const attempts: string[] = [];
    const queuedStates: boolean[] = [];
    const onError = vi.fn();

    let shouldLimit = true;
    const queue = createAutochessSaveQueue({
      flushLatest: async () => {
        attempts.push(latestState);
        if (shouldLimit) {
          shouldLimit = false;
          throw rateLimited("2");
        }
        return "saved";
      },
      onQueuedChange: (q) => queuedStates.push(q),
      onError,
    });
    const signal = new AbortController().signal;

    queue.schedule(0, signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toEqual(["s1"]);
    expect(queuedStates[queuedStates.length - 1]).toBe(true);
    expect(onError).not.toHaveBeenCalled();

    // More edits occur during the 2s cooldown window
    latestState = "s2";
    queue.schedule(1200, signal);
    latestState = "s3";
    queue.schedule(1200, signal);

    await vi.advanceTimersByTimeAsync(1999);
    expect(attempts).toEqual(["s1"]);

    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toEqual(["s1", "s3"]);
    expect(queuedStates[queuedStates.length - 1]).toBe(false);
    expect(onError).not.toHaveBeenCalled();
  });

  it("lets startBattle interrupt queued 429 waits immediately via pauseForCommit", async () => {
    const attempts: string[] = [];
    const onError = vi.fn();
    const queue = createAutochessSaveQueue({
      flushLatest: async () => {
        attempts.push("put");
        throw rateLimited("5");
      },
      onError,
    });
    const signal = new AbortController().signal;

    queue.schedule(0, signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toEqual(["put"]);

    // Player clicks startBattle while save queue is waiting on 5s 429 cooldown
    await queue.pauseForCommit();
    queue.markCommitted();
    queue.resumeAfterCommit(null, signal);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(attempts).toEqual(["put"]);
    expect(onError).not.toHaveBeenCalled();
  });

  it("reports non-429 errors or exhausted retries immediately without hanging", async () => {
    const onError = vi.fn();
    let calls = 0;
    let mode: "limit" | "conflict" | "ok" = "limit";
    const queue = createAutochessSaveQueue(
      {
        flushLatest: async () => {
          calls += 1;
          if (mode === "limit") throw rateLimited("1");
          if (mode === "conflict") throw { response: { status: 409 } };
          return "saved";
        },
        onError,
      },
      2,
    );
    const signal = new AbortController().signal;

    queue.schedule(0, signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(2);
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(3);
    expect(onError).toHaveBeenCalledTimes(1);

    // Manual retry with resetRetries tries immediately again
    mode = "ok";
    queue.schedule(0, signal, { resetRetries: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(4);
    expect(onError).toHaveBeenCalledTimes(1);

    // Non-429 (e.g. 409 conflict) surfaces immediately without retries
    mode = "conflict";
    queue.schedule(0, signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(5);
    expect(onError).toHaveBeenCalledTimes(2);
  });
});
