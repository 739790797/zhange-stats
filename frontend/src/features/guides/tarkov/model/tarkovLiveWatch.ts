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

/** 轮询只盯最新启动夹；换新夹时再读刚结束的上一夹。历史回填走「同步日志」。 */
export function planLogSessionReads(
  newestFolder: string | null,
  newestFingerprint: string,
  prev: LogPollCursor | null,
): { skip: boolean; folders: string[] } {
  if (!newestFolder) return { skip: true, folders: [] };
  if (!prev) return { skip: false, folders: [newestFolder] };
  if (prev.folder === newestFolder && prev.fingerprint === newestFingerprint) {
    return { skip: true, folders: [] };
  }
  if (prev.folder !== newestFolder) {
    return { skip: false, folders: [prev.folder, newestFolder] };
  }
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

/** UserMatchOver 后本机把战局摘要推到账号；有新的 ended_at 才导入。 */
export function planRaidLogImportRows(
  prevEndedKeys: ReadonlySet<string>,
  rows: TarkovRaidLogImportRow[],
  opts?: { force?: boolean },
): { nextKeys: Set<string>; rows: TarkovRaidLogImportRow[] } {
  const ended = rows.filter((row) => Boolean(row.ended_at));
  const nextKeys = new Set(ended.map((row) => raidLogEndedKey(row)));
  if (opts?.force) return { nextKeys, rows };
  const hasFresh =
    prevEndedKeys.size > 0 && ended.some((row) => !prevEndedKeys.has(raidLogEndedKey(row)));
  return { nextKeys, rows: hasFresh ? rows : [] };
}

export function planRaidLogImport(
  prevEndedKeys: ReadonlySet<string>,
  sessions: Array<{ folder: string; parsed: TarkovLogParseResult }>,
  opts?: { force?: boolean },
): { nextKeys: Set<string>; rows: TarkovRaidLogImportRow[] } {
  return planRaidLogImportRows(prevEndedKeys, toRaidLogImportRows(sessions), opts);
}

export type LiveLogSyncResult = {
  ok: boolean;
  hint: string;
  review?: QuestLogSyncReview;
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
