/** 塔科夫本机目录轮询：顶栏时钟、任务回填、截图定位。 */

import type { TarkovGameMode } from "@/features/guides/tarkov/model/tarkovGameMode";
import {
  latestLogActivityAt,
  raidLogEndedKey,
  toRaidLogImportRows,
  type TarkovLogParseResult,
  type TarkovRaidLogImportRow,
} from "@/features/guides/tarkov/model/tarkovGameLogs";
import {
  formatQuestSyncDeltaLine,
  mergeQuestProgressFromLogs,
  type QuestLogCatalog,
  type QuestLogSyncReview,
  type QuestProgressDelta,
} from "@/features/guides/tarkov/model/tarkovTaskLogSync";
import {
  notifyTarkovTaskProgress,
  sameIdLists,
  TARKOV_TASK_PROGRESS_EVENT,
  type TarkovTaskProgressDetail,
} from "@/features/guides/tarkov/model/tarkovTaskProgressEvents";
import { apiStatus } from "@/shared/api/apiError";
import { formatBeijing } from "@/shared/lib/time";

export {
  notifyTarkovTaskProgress,
  sameIdLists,
  TARKOV_TASK_PROGRESS_EVENT,
  type TarkovTaskProgressDetail,
};

export const TARKOV_LIVE_DIRS_EVENT = "zhange-tarkov-live-dirs";

export type LogPollCursor = {
  folder: string;
  fingerprint: string;
  recovery?: { folder: string; remaining: number };
  /** 仅保留当前和上一启动目录。计数涵盖在途和已确认的请求，失败只撤回本次占用。 */
  submissions?: Map<string, number>;
  previousSubmissions?: Map<string, number>;
};

export function formatPollClock(input: number | string | Date | null | undefined): string {
  if (input == null || input === "") return "—";
  return formatBeijing(input, "YYYY-MM-DD HH:mm:ss");
}

export function formatLiveWatchShotLine(at: number | string | Date | null | undefined): string {
  return `最近截图：${formatPollClock(at)}`;
}

export function formatLiveWatchLogLine(at: number | string | Date | null | undefined): string {
  return `最近日志：${formatPollClock(at)}`;
}

/** `next` 里多出来的 id，保序。 */
export function addedIdList(prev: readonly string[], next: readonly string[]): string[] {
  const have = new Set(prev);
  return next.filter((id) => Boolean(id) && !have.has(id));
}

/** 按回放顺序列出启动夹。补读时保留最新夹的事件，连续轮转只追刚结束的上一夹。 */
export function planLogSessionReads(
  newestFolder: string | null,
  newestFingerprint: string,
  prev: LogPollCursor | null,
): { skip: boolean; folders: string[] } {
  if (!newestFolder) return { skip: true, folders: [] };
  if (!prev) return { skip: false, folders: [newestFolder] };
  if (prev.folder !== newestFolder) {
    return { skip: false, folders: [prev.folder, newestFolder] };
  }
  if (prev.recovery?.remaining)
    return { skip: false, folders: [prev.recovery.folder, newestFolder] };
  if (prev.fingerprint === newestFingerprint) return { skip: true, folders: [] };
  return { skip: false, folders: [newestFolder] };
}

export type LiveQuestProgressPlan = {
  done: string[];
  started: string[];
  failed: string[];
  changed: boolean;
  eventCount: number;
  latestEventAt: string;
};

export function nextLiveQuestProgress(
  doneIds: readonly string[],
  startedIds: readonly string[],
  sessions: Array<{ parsed: TarkovLogParseResult }>,
  gameMode: TarkovGameMode,
  catalog?: QuestLogCatalog | ReadonlySet<string>,
  failedIds: readonly string[] = [],
  clearedDone?: ReadonlyMap<string, string>,
  replay?: { profileId?: string; fromAt?: string },
): LiveQuestProgressPlan {
  const merged = mergeQuestProgressFromLogs(
    doneIds,
    startedIds,
    sessions,
    { gameMode, profileId: replay?.profileId, fromAt: replay?.fromAt },
    catalog,
    failedIds,
    clearedDone,
  );
  return {
    done: merged.done,
    started: merged.started,
    failed: merged.failed,
    changed:
      !sameIdLists(doneIds, merged.done) ||
      !sameIdLists(startedIds, merged.started) ||
      !sameIdLists(failedIds, merged.failed),
    eventCount: merged.eventCount,
    latestEventAt: merged.latestEventAt,
  };
}

export function logStampFromParsed(
  parsed: TarkovLogParseResult | null | undefined,
  fileTimes: readonly number[],
): number | string | null {
  const at = latestLogActivityAt(parsed);
  if (at) return at;
  if (!fileTimes.length) return null;
  return Math.max(...fileTimes);
}

// 与服务端 normalize_raid 的身份比较一致。先去重再切批，避免后批覆盖首条。
function uniqueRaidRows(rows: TarkovRaidLogImportRow[]) {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const id = row.raid_id.trim();
    const upper = id.toUpperCase();
    const mapId = row.map_id.trim();
    const lowerMap = mapId.toLowerCase();
    if (!id && !row.started_at.trim() && !row.ended_at.trim() && !(row.aborted && mapId))
      return false;
    const key = raidLogEndedKey({
      ...row,
      raid_id: Array.from(upper).length <= 64 ? upper : id,
      map_id: Array.from(lowerMap).length <= 64 ? lowerMap : mapId,
    });
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const IMPORT_LIMIT = 500;
const IMPORT_WINDOW_MS = 600_000;
const IMPORT_REQUESTS = 30;

export type RaidLogWindow = { sent: number[]; retryAt: number };

export const RAID_LOG_RETRY_BASE_MS = 10_000;
export const RAID_LOG_RETRY_MAX_MS = 300_000;
export const RAID_LOG_RETRY_MAX_ATTEMPTS = 5;

export function nextRaidLogRetryDelayMs(attempt: number, retryAfterMs?: number): number {
  const exp = Math.min(
    RAID_LOG_RETRY_MAX_MS,
    RAID_LOG_RETRY_BASE_MS * Math.pow(2, Math.max(0, attempt - 1)),
  );
  if (retryAfterMs != null && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.min(RAID_LOG_RETRY_MAX_MS, Math.max(exp, retryAfterMs));
  }
  return exp;
}

export type RaidLogUploadStatus =
  | "none"
  | "ok"
  | "partial"
  | "failed"
  | "cancelled"
  | "pending"
  | "rate_limited";

export type RaidLogUploadResult = {
  status: RaidLogUploadStatus;
  confirmedCount: number;
  failedCount: number;
  totalCount: number;
  retryable: boolean;
  prunedCount?: number;
  retainedCount?: number;
  retentionLimit?: number;
  error?: unknown;
};

export function formatRaidLogPruneHint(upload: RaidLogUploadResult): string {
  if (!upload.prunedCount || upload.prunedCount <= 0) return "";
  const limit = upload.retentionLimit ?? 2000;
  const retained =
    upload.retainedCount !== undefined ? `，当前保留最近 ${upload.retainedCount} 局` : "";
  return `云端战局记录上限 ${limit} 局，已清理最旧 ${upload.prunedCount} 局${retained}`;
}

export function formatRaidLogUploadHint(upload: RaidLogUploadResult): string {
  const { status, confirmedCount, failedCount, totalCount } = upload;
  const pruneHint = formatRaidLogPruneHint(upload);
  const withPrune = (base: string) => (pruneHint ? `${base}；${pruneHint}` : base);
  if (status === "partial") {
    return withPrune(
      `战局摘要部分上传成功（已确认 ${confirmedCount}/${totalCount}，失败 ${failedCount} 条，可重试）`,
    );
  }
  if (status === "rate_limited") {
    return withPrune(
      `战局摘要上传触发限流（已确认 ${confirmedCount}/${totalCount}，剩余 ${failedCount} 条未确认，稍后可重试）`,
    );
  }
  if (status === "cancelled") {
    return withPrune(
      `战局摘要上传已取消（已确认 ${confirmedCount}/${totalCount}，剩余 ${failedCount} 条未确认，可重试）`,
    );
  }
  if (status === "pending") {
    return `战局摘要仍在上传中（待确认 ${totalCount} 条）`;
  }
  if (status === "failed") {
    return withPrune(
      `战局摘要上传失败（已确认 ${confirmedCount}/${totalCount}，未确认 ${failedCount} 条，可重试）`,
    );
  }
  return pruneHint;
}

function retryDelay(error: unknown) {
  const headers = (error as { response?: { headers?: Record<string, string> } })?.response?.headers;
  const raw = String(headers?.["retry-after"] ?? headers?.["Retry-After"] ?? "").trim();
  const delay = /^\d+$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - Date.now();
  return Number.isFinite(delay) ? Math.max(1000, delay) : IMPORT_WINDOW_MS;
}

async function reserveRaidRequest(quota: RaidLogWindow, signal: AbortSignal) {
  while (!signal.aborted) {
    const now = Date.now();
    quota.sent = quota.sent.filter((at) => at > now - IMPORT_WINDOW_MS);
    const next = quota.sent.length >= IMPORT_REQUESTS ? quota.sent[0] + IMPORT_WINDOW_MS : 0;
    const delay = Math.max(next, quota.retryAt) - now;
    if (delay <= 0) {
      quota.sent.push(now);
      return;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(finish, Math.min(delay, 2_147_483_647));
      function finish() {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      }
      signal.addEventListener("abort", finish, { once: true });
    });
  }
}

/** 只在当前登录和目录的内存中记录分批进度。重新扫描时，内容变化的摘要仍需提交。 */
export function createRaidLogUploader() {
  const abort = new AbortController();
  let retry: { confirmed: Set<string>; remaining: Set<string> } | undefined;
  const pending = new Set<string>();
  const signature = (row: TarkovRaidLogImportRow) => JSON.stringify(row);
  const needsRetry = (rows: TarkovRaidLogImportRow[]) =>
    Boolean(retry && rows.some((row) => retry?.remaining.has(raidLogEndedKey(row))));
  async function upload(
    rows: TarkovRaidLogImportRow[],
    options: {
      quota: RaidLogWindow;
      current: () => boolean;
      signal?: AbortSignal;
      send: (batch: TarkovRaidLogImportRow[]) => Promise<unknown>;
      acknowledge: (batch: TarkovRaidLogImportRow[]) => void;
    },
  ): Promise<RaidLogUploadResult> {
    const { quota, current, signal, send, acknowledge } = options;
    const isCancelled = () => abort.signal.aborted || Boolean(signal?.aborted);
    const active = () => !isCancelled() && current();
    const resume = needsRetry(rows) ? retry : undefined;
    const confirmed = new Set<string>();
    let inFlightCount = 0;
    const todo = rows.filter((row) => {
      const key = signature(row);
      if (resume?.confirmed.has(key)) {
        confirmed.add(key);
        return false;
      }
      if (pending.has(key)) {
        inFlightCount += 1;
        return false;
      }
      return true;
    });
    const totalCount = rows.length;
    if (!todo.length) {
      if (inFlightCount > 0) {
        return {
          status: "pending",
          confirmedCount: confirmed.size,
          failedCount: 0,
          totalCount,
          retryable: false,
        };
      }
      return {
        status: totalCount > 0 ? "ok" : "none",
        confirmedCount: confirmed.size,
        failedCount: 0,
        totalCount,
        retryable: false,
      };
    }
    let confirmedNow = confirmed.size;
    let prunedCount = 0;
    let retainedCount: number | undefined;
    let retentionLimit: number | undefined;
    const retentionFields = () => ({
      ...(prunedCount > 0 ? { prunedCount } : {}),
      ...(retainedCount !== undefined ? { retainedCount } : {}),
      ...(retentionLimit !== undefined ? { retentionLimit } : {}),
    });
    const combinedAbort = new AbortController();
    const relayAbort = () => combinedAbort.abort();
    if (isCancelled()) {
      return {
        status: "cancelled",
        confirmedCount: confirmedNow,
        failedCount: Math.max(0, totalCount - confirmedNow - inFlightCount),
        totalCount,
        retryable: true,
      };
    }
    abort.signal.addEventListener("abort", relayAbort, { once: true });
    signal?.addEventListener("abort", relayAbort, { once: true });
    // 单次请求保持已有的轮询语义。多批上传期间，后续轮询不重复排入同一条。
    const split = todo.length > IMPORT_LIMIT || Boolean(resume);
    if (split) for (const row of todo) pending.add(signature(row));
    try {
      for (let offset = 0; offset < todo.length; offset += IMPORT_LIMIT) {
        const batch = todo.slice(offset, offset + IMPORT_LIMIT);
        for (let attempt = 0; ; attempt++) {
          if (!active()) {
            if (split) {
              retry = {
                confirmed,
                remaining: new Set(todo.slice(offset).map(raidLogEndedKey)),
              };
            }
            return {
              status: "cancelled",
              confirmedCount: confirmedNow,
              failedCount: Math.max(0, todo.length - offset),
              totalCount,
              retryable: true,
              ...retentionFields(),
            };
          }
          await reserveRaidRequest(quota, combinedAbort.signal);
          if (!active()) {
            if (split) {
              retry = {
                confirmed,
                remaining: new Set(todo.slice(offset).map(raidLogEndedKey)),
              };
            }
            return {
              status: "cancelled",
              confirmedCount: confirmedNow,
              failedCount: Math.max(0, todo.length - offset),
              totalCount,
              retryable: true,
              ...retentionFields(),
            };
          }
          try {
            const res = await send(batch);
            if (res && typeof res === "object") {
              const payload = res as {
                pruned?: unknown;
                retained?: unknown;
                retention_limit?: unknown;
              };
              if (
                typeof payload.pruned === "number" &&
                Number.isFinite(payload.pruned) &&
                payload.pruned > 0
              ) {
                prunedCount += Math.trunc(payload.pruned);
              }
              if (
                typeof payload.retained === "number" &&
                Number.isFinite(payload.retained) &&
                payload.retained >= 0
              ) {
                retainedCount = Math.trunc(payload.retained);
              }
              if (
                typeof payload.retention_limit === "number" &&
                Number.isFinite(payload.retention_limit) &&
                payload.retention_limit > 0
              ) {
                retentionLimit = Math.trunc(payload.retention_limit);
              }
            }
            break;
          } catch (error) {
            if (!active()) {
              return {
                status: "cancelled",
                confirmedCount: confirmedNow,
                failedCount: Math.max(0, todo.length - offset),
                totalCount,
                retryable: true,
                ...retentionFields(),
                error,
              };
            }
            const rateLimited = apiStatus(error) === 429;
            if (rateLimited) {
              quota.retryAt = Math.max(quota.retryAt, Date.now() + retryDelay(error));
              if (!attempt) continue;
            }
            // 最多保留最近一次分批失败的进度。响应丢失的批次由原 upsert 幂等重放。
            if (split) {
              retry = {
                confirmed,
                remaining: new Set(todo.slice(offset).map(raidLogEndedKey)),
              };
            }
            return {
              status: rateLimited ? "rate_limited" : confirmedNow > 0 ? "partial" : "failed",
              confirmedCount: confirmedNow,
              failedCount: Math.max(0, todo.length - offset),
              totalCount,
              retryable: true,
              ...retentionFields(),
              error,
            };
          }
        }
        if (!active()) {
          return {
            status: "cancelled",
            confirmedCount: confirmedNow,
            failedCount: Math.max(0, todo.length - offset),
            totalCount,
            retryable: true,
            ...retentionFields(),
          };
        }
        if (split) for (const row of batch) confirmed.add(signature(row));
        confirmedNow += batch.length;
        acknowledge(batch);
      }
      if (retry === resume) retry = undefined;
      return {
        status: "ok",
        confirmedCount: confirmedNow,
        failedCount: 0,
        totalCount,
        retryable: false,
        ...retentionFields(),
      };
    } finally {
      abort.signal.removeEventListener("abort", relayAbort);
      signal?.removeEventListener("abort", relayAbort);
      if (split) for (const row of todo) pending.delete(signature(row));
    }
  }
  return { upload, needsRetry, cancel: () => abort.abort() };
}

/** UserMatchOver 后本机把战局摘要推到账号；有新的 ended_at 才导入。 */
export function planRaidLogImportRows(
  prevEndedKeys: ReadonlySet<string>,
  rows: TarkovRaidLogImportRow[],
  opts?: { force?: boolean; baselineEstablished?: boolean },
): { nextKeys: Set<string>; rows: TarkovRaidLogImportRow[] } {
  rows = uniqueRaidRows(rows);
  const ended = rows.filter((row) => Boolean(row.ended_at));
  const nextKeys = new Set(ended.map((row) => raidLogEndedKey(row)));
  if (opts?.force) return { nextKeys, rows };
  const hasBaseline = opts?.baselineEstablished ?? prevEndedKeys.size > 0;
  const hasFresh = hasBaseline && ended.some((row) => !prevEndedKeys.has(raidLogEndedKey(row)));
  return { nextKeys, rows: hasFresh ? rows : [] };
}

export function planRaidLogImport(
  prevEndedKeys: ReadonlySet<string>,
  sessions: Array<{ folder: string; parsed: TarkovLogParseResult }>,
  opts?: { force?: boolean; baselineEstablished?: boolean },
): { nextKeys: Set<string>; rows: TarkovRaidLogImportRow[] } {
  return planRaidLogImportRows(prevEndedKeys, toRaidLogImportRows(sessions), opts);
}

export type LiveLogSyncResult = {
  ok: boolean;
  hint: string;
  review?: QuestLogSyncReview;
  raidUpload?: RaidLogUploadResult;
  taskCommitted?: boolean;
};

export type LogSyncScan = { done: number; total: number };

/** 个人中心 / 准备页「同步日志」按钮文案。 */
export function formatLogSyncActionLabel(
  busy: boolean,
  scan?: LogSyncScan | null,
  listing?: boolean,
): string {
  if (listing && !busy) return "正在查看目录…";
  if (!busy) return "同步日志";
  if (scan && scan.total > 0) {
    return `正在读取 ${scan.done} / ${scan.total}`;
  }
  return "正在同步日志…";
}

/** 手动回填旧日志后的提示；没有启动记录时单独说明。 */
export function formatLiveLogBackfillHint(
  sessionCount: number,
  kind: "incremental" | "backfill",
  delta: QuestProgressDelta,
  extras?: { questEvents?: number; parsedQuests?: number },
): string {
  if (sessionCount <= 0) return "这个目录里没有启动记录。";
  let line = `${formatQuestSyncDeltaLine(kind, delta)}（${sessionCount} 次启动）`;
  if (
    extras?.questEvents === 0 &&
    delta.done === 0 &&
    delta.started === 0 &&
    (delta.failed ?? 0) === 0
  ) {
    line +=
      (extras.parsedQuests ?? 0) > 0
        ? "。这些启动里的任务都早于回放下限，没有写回"
        : "。通知日志里没有解析到任务事件，请确认选的是游戏 Logs 目录（含 notifications.log）";
  }
  return line;
}
