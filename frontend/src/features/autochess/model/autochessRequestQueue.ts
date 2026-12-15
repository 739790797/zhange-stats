import { apiStatus } from "@/shared/api/apiError";

const MIN_RETRY_WAIT_MS = 1000;
const MAX_RETRY_WAIT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 4;

type HeadersLike = {
  get?: (name: string) => unknown;
  [key: string]: unknown;
};

function abortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === "string" && reason ? reason : "Aborted");
  err.name = "AbortError";
  return err;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if (typeof signal.throwIfAborted === "function") {
    signal.throwIfAborted();
  }
  throw abortError(signal);
}

function readHeader(headers: HeadersLike | undefined, name: string): string {
  if (!headers) return "";
  const direct =
    typeof headers.get === "function"
      ? headers.get(name)
      : (headers[name.toLowerCase()] ?? headers[name]);
  return direct == null ? "" : String(direct).trim();
}

/** 解析 429 响应头 `Retry-After`（秒数或 HTTP 日期）；缺少响应头时指数退避。 */
export function parseRetryAfterMs(error: unknown, attempt: number): number {
  const headers = (error as { response?: { headers?: HeadersLike } } | null)?.response?.headers;
  const raw = readHeader(headers, "retry-after");
  if (raw) {
    const parsedMs = /^\d+(\.\d+)?$/.test(raw)
      ? Math.ceil(Number(raw) * 1000)
      : Date.parse(raw) - Date.now();
    if (Number.isFinite(parsedMs)) {
      return Math.min(MAX_RETRY_WAIT_MS, Math.max(MIN_RETRY_WAIT_MS, parsedMs));
    }
  }
  return Math.min(15_000, 1500 * 2 ** attempt);
}

async function waitUntil(until: number, signal: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  while (until > Date.now()) {
    await new Promise<void>((resolve, reject) => {
      const ms = Math.min(until - Date.now(), 2_147_483_647);
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      function onAbort() {
        clearTimeout(timer);
        reject(abortError(signal));
      }
      signal.addEventListener("abort", onAbort, { once: true });
    });
    throwIfAborted(signal);
  }
}

async function waitPromiseOrAbort(promise: Promise<void>, signal: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    function onAbort() {
      if (settled) return;
      settled = true;
      reject(abortError(signal));
    }
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
    );
  });
  throwIfAborted(signal);
}

export interface AutochessRateQueueOptions {
  signal: AbortSignal;
  onWait?: (waitSec: number | null) => void;
}

/** 按调用顺序串行提交单类请求，仅对明确的 429 自动按 `Retry-After` 排队重试。 */
export function createAutochessRateQueue(maxRetries = DEFAULT_MAX_RETRIES) {
  let retryAt = 0;
  let tail: Promise<void> = Promise.resolve();

  return {
    enqueue<T>(
      fn: (signal: AbortSignal) => Promise<T>,
      { signal, onWait }: AutochessRateQueueOptions,
    ): Promise<T> {
      const prev = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });

      return (async () => {
        try {
          await waitPromiseOrAbort(prev, signal);
          for (let attempt = 0; ; attempt++) {
            throwIfAborted(signal);
            const now = Date.now();
            if (retryAt > now) {
              onWait?.(Math.max(1, Math.ceil((retryAt - now) / 1000)));
              await waitUntil(retryAt, signal);
              throwIfAborted(signal);
            }
            onWait?.(null);
            try {
              return await fn(signal);
            } catch (error) {
              throwIfAborted(signal);
              if (apiStatus(error) !== 429 || attempt >= maxRetries) {
                throw error;
              }
              const delayMs = parseRetryAfterMs(error, attempt);
              retryAt = Math.max(retryAt, Date.now() + delayMs);
            }
          }
        } finally {
          onWait?.(null);
          release();
        }
      })();
    },
    resetWindow() {
      retryAt = 0;
    },
  };
}

export interface AutochessSaveQueueHandlers {
  /** 在真正发包前读取并提交最新状态；无脏数据时返回 "skipped"。 */
  flushLatest: (signal: AbortSignal) => Promise<"saved" | "skipped">;
  onQueuedChange?: (queued: boolean) => void;
  onError?: (error: unknown) => void;
}

export interface AutochessSaveScheduleOptions {
  resetRetries?: boolean;
}

/**
 * 备战与过场存档队列：
 * - 连续编辑按去抖时间合并，仅同步最新的本地快照；
 * - 遇到 429 自动按 `Retry-After` 排队并在到期后直接重传最新快照；
 * - `pauseForCommit()` 可立即打断去抖或 429 等待（但等待已经在途的 HTTP），让开战/结算检查点优先提交。
 */
export function createAutochessSaveQueue(
  handlers: AutochessSaveQueueHandlers,
  maxRetries = DEFAULT_MAX_RETRIES,
) {
  let retryAt = 0;
  let retryAttempt = 0;
  let desiredAt = 0;
  let dirtyRequested = false;
  let paused = false;
  let queued = false;
  let currentSignal: AbortSignal | null = null;
  let waitController: AbortController | null = null;
  let activeFlush: Promise<void> | null = null;
  let workerPromise: Promise<void> | null = null;

  const setQueued = (next: boolean) => {
    if (queued === next) return;
    queued = next;
    handlers.onQueuedChange?.(next);
  };

  const startWorker = (signal: AbortSignal) => {
    if (workerPromise || paused || signal.aborted) return;
    let finished = false;
    let worker: Promise<void> | null = null;
    worker = (async () => {
      try {
        while (!signal.aborted && currentSignal === signal && dirtyRequested && !paused) {
          const now = Date.now();
          const targetAt = Math.max(desiredAt, retryAt);
          if (targetAt > now) {
            setQueued(retryAt > desiredAt && retryAt > now);
            const wc = new AbortController();
            waitController = wc;
            const forwardAbort = () => wc.abort();
            signal.addEventListener("abort", forwardAbort, { once: true });
            try {
              await waitUntil(targetAt, wc.signal);
            } catch {
              // Session aborted, re-scheduled with a newer timestamp, or paused for urgent commit
            } finally {
              signal.removeEventListener("abort", forwardAbort);
              if (waitController === wc) waitController = null;
            }
            continue;
          }

          setQueued(false);
          if (signal.aborted || currentSignal !== signal || paused) break;
          dirtyRequested = false;

          let rateLimitedError: unknown = null;
          let fatalError: unknown = null;
          const attempt = (async () => {
            try {
              await handlers.flushLatest(signal);
            } catch (error) {
              if (signal.aborted) return;
              if (apiStatus(error) === 429) {
                rateLimitedError = error;
              } else {
                fatalError = error;
              }
            }
          })();
          activeFlush = attempt;
          await attempt;
          if (activeFlush === attempt) activeFlush = null;

          if (signal.aborted || currentSignal !== signal) break;

          if (rateLimitedError) {
            if (retryAttempt < maxRetries) {
              const delayMs = parseRetryAfterMs(rateLimitedError, retryAttempt);
              retryAttempt += 1;
              retryAt = Math.max(retryAt, Date.now() + delayMs);
              dirtyRequested = true;
              setQueued(!paused);
              continue;
            }
            retryAttempt = 0;
            setQueued(false);
            handlers.onError?.(rateLimitedError);
            break;
          }

          if (fatalError) {
            retryAttempt = 0;
            setQueued(false);
            handlers.onError?.(fatalError);
            break;
          }

          retryAttempt = 0;
          setQueued(false);
        }
      } finally {
        finished = true;
        setQueued(false);
        if (worker !== null && workerPromise === worker) workerPromise = null;
      }
    })();
    if (!finished) {
      workerPromise = worker;
    }
  };

  return {
    schedule(delayMs: number, signal: AbortSignal, options?: AutochessSaveScheduleOptions) {
      if (signal.aborted) return;
      currentSignal = signal;
      if (options?.resetRetries) {
        retryAttempt = 0;
      }
      dirtyRequested = true;
      desiredAt = Date.now() + Math.max(0, delayMs);
      waitController?.abort();
      startWorker(signal);
    },

    cancelPending() {
      dirtyRequested = false;
      setQueued(false);
      waitController?.abort();
    },

    async pauseForCommit(): Promise<void> {
      paused = true;
      setQueued(false);
      waitController?.abort();
      if (activeFlush) {
        await activeFlush;
      }
      if (workerPromise) {
        await workerPromise;
      }
    },

    markCommitted() {
      dirtyRequested = false;
      retryAttempt = 0;
      setQueued(false);
    },

    resumeAfterCommit(rescheduleDelayMs: number | null, signal?: AbortSignal) {
      paused = false;
      if (rescheduleDelayMs !== null && signal && !signal.aborted) {
        this.schedule(rescheduleDelayMs, signal);
      } else if (dirtyRequested && currentSignal && !currentSignal.aborted) {
        startWorker(currentSignal);
      }
    },

    resetSession() {
      paused = false;
      dirtyRequested = false;
      retryAttempt = 0;
      currentSignal = null;
      setQueued(false);
      waitController?.abort();
    },
  };
}
