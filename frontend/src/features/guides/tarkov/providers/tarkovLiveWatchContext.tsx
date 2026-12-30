import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { message } from "antd";
import {
  fetchTarkovTaskDonesFor,
  fetchTarkovTasks,
  importTarkovRaidLogs,
  recordTarkovTaskProfile,
  releaseTarkovTaskReset,
  reportTarkovPeerPrestiges,
  resetTarkovTaskProgress,
  updateTarkovProfile,
  writeTaskProgressLedger,
  type TarkovProfile,
  type TarkovTaskDones,
  type TarkovTaskListItem,
} from "@/features/guides/tarkov/api/guidesApi";
import { apiError } from "@/shared/api/apiError";
import {
  getTarkovProgressSession,
  subscribeTarkovProgressSession,
  type TarkovProgressSession,
} from "../model/tarkovProgressOwner";
import { useAuthStore } from "@/features/auth/model/authStore";
import {
  createTarkovLogReadCache,
  displayPathForResolved,
  isFileSystemAccessSupported,
  isPickerAbort,
  loadTarkovDirectoryBinding,
  peekSessionFingerprint,
  pickLogsDirectory,
  pickScreenshotsDirectory,
  pollLatestScreenshot,
  queryLogsDirPermission,
  queryScreenshotsDirPermission,
  removeScreenshotFiles,
  readLogsIndex,
  readPreviousLogSession,
  readSessionApplicationLogs,
  readSessionLogs,
  readStattedSessionLogs,
  requestLogsDirPermission,
  requestScreenshotsDirPermission,
  resolveScreenshotsDirDetailed,
  retainTarkovLogFolders,
  saveTarkovDirectoryBinding,
  screenshotsDirCanWrite,
  statSessionLogs,
  withTarkovDirectoryTimeout,
  type ReadableDir,
  type TarkovDirectoryKind,
} from "@/features/guides/tarkov/model/tarkovGameLogAccess";
import {
  TARKOV_SCREENSHOT_POLL_MS,
  TARKOV_SCREENSHOT_PRUNE_EVENT,
  collectPeerPrestigeObservationsByMode,
  isNewerScreenshot,
  latestLogMapId,
  latestScreenshotName,
  loadScreenshotPrunePref,
  logPhaseFromParsed,
  parseTarkovLogBundle,
  raidLogEndedKey,
  screenshotNamesToPrune,
  takeSessionStubs,
  toRaidLogImportRows,
  identitiesFromParsed,
  sessionStubInBeijing,
  type TarkovLogBundleMemo,
  type TarkovLogIdentity,
  type TarkovLogPhasePayload,
  type TarkovLogQuestDrop,
  type TarkovLogQuestEvent,
  type TarkovRaidLogImportRow,
  type TarkovScreenshotStamp,
} from "@/features/guides/tarkov/model/tarkovGameLogs";
import {
  defaultLogSyncRange,
  filterSessionStubsByRange,
  yieldLogSyncQueue,
  type TarkovLogSyncOpts,
} from "@/features/guides/tarkov/model/tarkovLogSyncRange";
import {
  breakpointMatchesGameMode,
  latestIdentityForMode,
  sessionStubMatchesBreakpoint,
} from "@/features/guides/tarkov/model/tarkovLogBreakpoints";
import {
  launchOverlapsArchive,
  previewRaidsFromParsed,
} from "@/features/guides/tarkov/model/tarkovLogSyncCalendar";
import {
  loadOfflineMapId,
  resolveOfflineLogMapId,
  TARKOV_OFFLINE_MAP_EVENT,
} from "@/features/guides/tarkov/model/tarkovOfflineMap";
import {
  RAID_LOG_RETRY_MAX_ATTEMPTS,
  TARKOV_LIVE_DIRS_EVENT,
  addedIdList,
  formatLiveLogBackfillHint,
  formatRaidLogPruneHint,
  formatRaidLogUploadHint,
  logStampFromParsed,
  nextLiveQuestProgress,
  nextRaidLogRetryDelayMs,
  notifyTarkovTaskProgress,
  planLogSessionReads,
  planRaidLogImportRows,
  createRaidLogUploader,
  type LiveLogSyncResult,
  type RaidLogUploadResult,
  type RaidLogWindow,
  sameIdLists,
  type LogPollCursor,
} from "@/features/guides/tarkov/model/tarkovLiveWatch";
import {
  TarkovLiveFixContext,
  TarkovLiveLogMapContext,
  TarkovLiveLogPhaseContext,
  TarkovLiveShotMetaContext,
  TarkovLiveWatchContext,
  TarkovLogSyncContext,
  type LiveWatchPerm,
  type TarkovLiveShotMeta,
  type TarkovLogSyncValue,
  type TarkovLiveWatchValue,
  type TarkovScreenshotFix,
} from "@/features/guides/tarkov/providers/tarkovLiveWatchContexts";
import { parseTarkovScreenshotName } from "@/features/guides/tarkov/model/tarkovScreenshotPos";
import { keepLogPhase } from "@/features/guides/tarkov/model/tarkovStableValues";
import {
  compareBeijingClock,
  formatBeijing,
  laterBeijingClock,
  nowBeijingStamp,
} from "@/shared/lib/time";
import { type TarkovGameMode } from "@/features/guides/tarkov/model/tarkovGameMode";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import {
  adoptQuestBoundary,
  adoptServerTaskLedger,
  clearQuestProgressFloor,
  applyQuestReplayReset,
  loadTabQuestEpoch,
  questLedgerIsStale,
  saveQuestServerEpoch,
  loadLocalQuestBoundary,
  loadTaskDoneIds,
  loadTaskFailedIds,
  loadTaskObjectivePairs,
  loadTaskStartedIds,
  clearedDoneAfter,
  clearedMarksForReplay,
  loadQuestClearedAt,
  loadTaskClearedDone,
  loadQuestProfileId,
  loadQuestProfileResetPending,
  loadQuestProgressFloor,
  loadQuestServerEpoch,
  loadQuestSyncFromLatest,
  saveQuestProfileId,
  questLedgerEpochNow,
  clearQuestProfileResetPending,
  saveTaskProgress,
  saveTaskSyncMark,
  taskProgressQueryData,
  overlayTaskProgressCache,
  unionTaskProgress,
  ledgerIdsToClear,
} from "@/features/guides/tarkov/model/tarkovTaskTree";
import {
  buildQuestLogCatalog,
  buildQuestLogSyncReview,
  emptyQuestLogCatalog,
  collectQuestReplayDrops,
  foldSessionQuests,
  formatQuestLogDropHint,
  mergeQuestProgressFromFolded,
  questProgressDelta,
  questsMatchingReplay,
  type FoldedQuestEntry,
  type QuestLogCatalog,
  type QuestLogSyncReview,
  type QuestReplayFilter,
} from "@/features/guides/tarkov/model/tarkovTaskLogSync";
import {
  clearedMapFromServer,
  combineQuestBoundary,
  planQuestReplay,
  questBoundaryFromServer,
  type QuestBoundary,
  type QuestResetReason,
} from "@/features/guides/tarkov/model/tarkovQuestBoundary";
import {
  TASK_DONES_QUERY_KEY,
  adoptAccountTaskLedger,
  useTarkovTaskAccountSync,
} from "@/features/guides/tarkov/hooks/useTarkovTaskAccountSync";
import { dropBlockedProgress } from "@/features/guides/tarkov/model/tarkovTaskLineLedger";
import { applyMutexLedger } from "@/features/guides/tarkov/model/tarkovTaskMutex";
import { TarkovLogSyncReviewModal } from "@/features/guides/tarkov/components/TarkovLogSyncReviewModal";

function sessionHasProfile(
  identities: readonly TarkovLogIdentity[],
  profileId: string,
  gameMode: TarkovGameMode,
): boolean {
  const wanted = profileId.trim();
  if (!wanted) return false;
  return identities.some((row) => {
    if ((row.profileId || "").trim() !== wanted) return false;
    return breakpointMatchesGameMode(row, gameMode);
  });
}

/** 实时轮询里完整同步失败后的重试间隔。 */
const FULL_SYNC_RETRY_MS = 60_000;
/** 定期用有界首尾探针复核日志文件未被同名覆盖（相同大小与修改时间）。 */
const LOG_REVALIDATE_MS = 30_000;

function isPermissionDeniedError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("name" in error)) return false;
  const name = String((error as { name?: unknown }).name || "");
  return name === "NotAllowedError" || name === "SecurityError";
}

const NONE_RAID_UPLOAD: RaidLogUploadResult = {
  status: "none",
  confirmedCount: 0,
  failedCount: 0,
  totalCount: 0,
  retryable: false,
};

type PendingRaidRetry = {
  ownerId: number;
  generation: number;
  dirHandle: ReadableDir;
  mode: TarkovGameMode;
  folder: string;
  fingerprint: string;
  rows: TarkovRaidLogImportRow[];
  attempts: number;
  retryAt: number;
};

type FullSyncRetryEntry = {
  ownerId: number | null;
  generation: number;
  retryAt: number;
};

// 同一个 QueryClient 下，即使切换页面、换目录或重新登录，也共享该账号的时间窗口。
const raidQuotas = new WeakMap<QueryClient, Map<number, RaidLogWindow>>();

export function TarkovLiveWatchProvider({ children }: { children: ReactNode }) {
  useTarkovTaskAccountSync();
  const supported = isFileSystemAccessSupported();
  const gameMode = useTarkovGameMode();
  const queryClient = useQueryClient();
  // 惰性读取一次；后续由清理设置的事件刷新。
  const [initialPrunePref] = useState(loadScreenshotPrunePref);
  const shotPrunePrefRef = useRef(initialPrunePref);
  const shotPromptBusy = useRef(false);
  const logRef = useRef<ReadableDir | null>(null);
  const logCursorRef = useRef<LogPollCursor | null>(null);
  const lastParsedRef = useRef<Array<{ parsed: ReturnType<typeof parseTarkovLogBundle> }>>([]);
  const endedRaidKeysRef = useRef<Set<string>>(new Set());
  const raidBaselineEstablishedRef = useRef(false);
  const raidUploader = useRef<ReturnType<typeof createRaidLogUploader> | null>(null);
  const mountedRef = useRef(true);
  const dirVersionRef = useRef(0);
  const syncRunIdRef = useRef(0);
  const syncAbortRef = useRef<AbortController | null>(null);
  const selfLogsBindDepthRef = useRef(0);
  const pendingRaidRetryRef = useRef<PendingRaidRetry | null>(null);
  const fullSyncRetryAtRef = useRef<Map<string, FullSyncRetryEntry>>(new Map());
  const pendingProfileRef = useRef<
    Map<
      TarkovGameMode,
      { profileId: string; ownerId: number | null; generation: number; retryAt: number }
    >
  >(new Map());
  const boundAccountIdRef = useRef<Map<TarkovGameMode, string>>(new Map());
  const boundAccountRetryAtRef = useRef<Map<TarkovGameMode, number>>(new Map());
  const sentPeerPrestigeSigRef = useRef<Map<string, string>>(new Map());
  const resetUploads = useCallback(() => {
    syncAbortRef.current?.abort();
    dirVersionRef.current += 1;
    raidUploader.current?.cancel();
    raidUploader.current = createRaidLogUploader();
    logCursorRef.current = null;
    endedRaidKeysRef.current = new Set();
    raidBaselineEstablishedRef.current = false;
    pendingProfileRef.current.clear();
    fullSyncRetryAtRef.current.clear();
    pendingRaidRetryRef.current = null;
    boundAccountIdRef.current.clear();
    boundAccountRetryAtRef.current.clear();
    sentPeerPrestigeSigRef.current.clear();
  }, []);
  useLayoutEffect(() => {
    mountedRef.current = true;
    resetUploads();
    const stop = subscribeTarkovProgressSession(resetUploads);
    return () => {
      mountedRef.current = false;
      stop();
      syncAbortRef.current?.abort();
      syncAbortRef.current = null;
      raidUploader.current?.cancel();
    };
  }, [resetUploads]);

  const submitRaids = useCallback(
    async (
      rows: TarkovRaidLogImportRow[],
      session: TarkovProgressSession,
      live?: { folder: string; submissions: Map<string, number> },
      signal?: AbortSignal,
      meta?: {
        source: "live" | "manual";
        dirHandle: ReadableDir;
        mode: TarkovGameMode;
        fingerprint: string;
      },
    ): Promise<RaidLogUploadResult> => {
      const owner = session.userId;
      const current = () =>
        mountedRef.current && session.isCurrent() && useAuthStore.getState().user?.id === owner;
      if (owner == null || !current()) return NONE_RAID_UPLOAD;
      const quotas = raidQuotas.get(queryClient) ?? new Map<number, RaidLogWindow>();
      raidQuotas.set(queryClient, quotas);
      const quota = quotas.get(owner) ?? { sent: [], retryAt: 0 };
      quotas.set(owner, quota);
      // 目录可能在 HTTP 返回前轮转。保留原 Map，只撤销这次未确认的占用。
      const pending = new Set<string>();
      if (live)
        for (const row of rows) {
          if (row.folder !== live.folder || !row.ended_at) continue;
          const key = raidLogEndedKey(row);
          pending.add(key);
          live.submissions.set(key, (live.submissions.get(key) ?? 0) + 1);
        }
      try {
        const result =
          (await raidUploader.current?.upload(rows, {
            quota,
            current,
            signal,
            send: importTarkovRaidLogs,
            acknowledge(batch) {
              for (const row of batch) {
                if (!row.ended_at) continue;
                const key = raidLogEndedKey(row);
                pending.delete(key);
                endedRaidKeysRef.current.add(key);
              }
              void queryClient.invalidateQueries({ queryKey: ["guides-tarkov-raid-logs"] });
            },
          })) ?? NONE_RAID_UPLOAD;
        const stillValid =
          current() &&
          (!meta || (logRef.current === meta.dirHandle && gameModeRef.current === meta.mode));
        if (stillValid && result.status === "ok") {
          const prev = pendingRaidRetryRef.current;
          if (
            prev &&
            prev.ownerId === owner &&
            prev.generation === session.generation &&
            (!meta || (prev.dirHandle === meta.dirHandle && prev.mode === meta.mode))
          ) {
            pendingRaidRetryRef.current = null;
          }
          if (meta?.source === "live" && (result.prunedCount ?? 0) > 0) {
            const pruneHint = formatRaidLogPruneHint(result);
            if (pruneHint && typeof message.info === "function") {
              message.info(pruneHint);
            }
          }
        } else if (
          stillValid &&
          meta?.source === "live" &&
          (result.status === "failed" ||
            result.status === "partial" ||
            result.status === "rate_limited")
        ) {
          const folder = live?.folder || rows[0]?.folder || "";
          const prev = pendingRaidRetryRef.current;
          const sameSnapshot =
            prev &&
            prev.ownerId === owner &&
            prev.generation === session.generation &&
            prev.dirHandle === meta.dirHandle &&
            prev.mode === meta.mode &&
            prev.folder === folder &&
            prev.fingerprint === meta.fingerprint;
          const attempts = sameSnapshot ? prev.attempts + 1 : 1;
          if (attempts <= RAID_LOG_RETRY_MAX_ATTEMPTS) {
            const delay =
              result.status === "rate_limited"
                ? Math.max(quota.retryAt - Date.now(), 60_000)
                : nextRaidLogRetryDelayMs(attempts);
            pendingRaidRetryRef.current = {
              ownerId: owner,
              generation: session.generation,
              dirHandle: meta.dirHandle,
              mode: meta.mode,
              folder,
              fingerprint: meta.fingerprint,
              rows,
              attempts,
              retryAt: Date.now() + Math.max(1000, delay),
            };
          } else if (sameSnapshot) {
            pendingRaidRetryRef.current = null;
          }
        }
        return result;
      } finally {
        if (live)
          for (const key of pending) {
            const count = live.submissions.get(key) ?? 0;
            if (count > 1) live.submissions.set(key, count - 1);
            else live.submissions.delete(key);
          }
      }
    },
    [queryClient],
  );
  const logTickBusyRef = useRef(false);
  /** 实时轮询触发的完整同步失败后，到这个时刻（ms）之前不再自动重试；按 模式|ProfileId 记。 */
  const syncLogsRef = useRef<(opts?: TarkovLogSyncOpts) => Promise<LiveLogSyncResult>>(
    async () => ({ ok: false, hint: "" }),
  );
  const gameModeRef = useRef(gameMode);
  const loggedIn = Boolean(useAuthStore((s) => s.user));
  const loggedInRef = useRef(loggedIn);
  loggedInRef.current = loggedIn;
  const catalogRef = useRef<QuestLogCatalog>(emptyQuestLogCatalog());
  const catalogItemsRef = useRef<TarkovTaskListItem[]>([]);
  gameModeRef.current = gameMode;

  const [{ handle: shotHandle, perm: shotPerm }, setShotAccess] = useState<{
    handle: ReadableDir | null;
    perm: LiveWatchPerm;
  }>({ handle: null, perm: supported ? "unknown" : "none" });
  const [logPerm, setLogPerm] = useState<LiveWatchPerm>(supported ? "unknown" : "none");
  const [shotLabel, setShotLabel] = useState("");
  const [logLabel, setLogLabel] = useState("");
  const [lastShotAt, setLastShotAt] = useState<number | string | null>(null);
  const [lastLogAt, setLastLogAt] = useState<number | string | null>(null);
  const [lastShotName, setLastShotName] = useState("");
  const [lastLogMapId, setLastLogMapId] = useState("");
  const [lastLogPhase, setLastLogPhase] = useState<TarkovLogPhasePayload | null>(null);
  const [offlineMapId, setOfflineMapId] = useState(loadOfflineMapId);
  const offlineMapIdRef = useRef(offlineMapId);
  offlineMapIdRef.current = offlineMapId;
  const [fix, setFix] = useState<TarkovScreenshotFix | null>(null);
  const [shotBusy, setShotBusy] = useState(false);
  const [logSyncBusy, setLogSyncBusy] = useState(false);
  const [logSyncScan, setLogSyncScan] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [logSyncReview, setLogSyncReview] = useState<QuestLogSyncReview | null>(null);

  const catalogQuery = useQuery({
    queryKey: ["guides-tarkov-task-list", gameMode],
    queryFn: ({ signal }) => fetchTarkovTasks({ layout: "all", signal }),
    staleTime: 5 * 60_000,
    enabled: supported && logPerm === "granted",
    retry: 1,
  });
  const catalogModeRef = useRef(gameMode);
  const catalogItems = catalogQuery.data?.items;
  const queryCatalog = useMemo(
    () => (catalogItems ? buildQuestLogCatalog(catalogItems) : null),
    [catalogItems],
  );
  if (catalogModeRef.current !== gameMode) {
    // 切换 PVP/PVE 时立刻清掉旧模式目录，避免把上一模式的任务表误当当前模式。
    catalogModeRef.current = gameMode;
    catalogRef.current = emptyQuestLogCatalog();
    catalogItemsRef.current = [];
  }
  if (queryCatalog && catalogItems) {
    catalogRef.current = queryCatalog;
    catalogItemsRef.current = catalogItems;
  }

  const loadQuestBase = useCallback(() => {
    const mode = gameModeRef.current;
    const prevDone = loadTaskDoneIds(mode);
    const prevStarted = loadTaskStartedIds(mode);
    const prevFailed = loadTaskFailedIds(mode);
    if (loadQuestProfileResetPending(mode)) {
      return { done: prevDone, started: prevStarted, failed: prevFailed };
    }
    const cached = queryClient.getQueryData<TarkovTaskDones>([TASK_DONES_QUERY_KEY, mode]);
    // 缓存里的账号进度若来自另一个边界版本（别处清空 / 重置过），并进来就是把旧任务带回来。
    // 各面板手写回缓存时只放四个进度字段、不带 reset_epoch：那是本机刚写的，可以并。
    const cachedEpoch = cached?.reset_epoch;
    const localEpoch = loadQuestServerEpoch(mode);
    if (!cached || (typeof cachedEpoch === "number" && localEpoch !== cachedEpoch)) {
      return { done: prevDone, started: prevStarted, failed: prevFailed };
    }
    return unionTaskProgress(
      { done: prevDone, started: prevStarted, failed: prevFailed },
      {
        done: cached.task_ids,
        started: cached.started_ids,
        failed: cached.failed_ids,
      },
    );
  }, [queryClient]);

  /**
   * 当前模式的回放边界：登录时直接回源取账号（各面板改写过的缓存不带边界字段，不能信），访客取本机。
   * 登录却拿不到账号边界时返回 null：宁可不同步，也不能拿本机猜的边界去整表替换账号。
   */
  const loadQuestBoundary = useCallback(
    async (mode: TarkovGameMode): Promise<QuestBoundary | null> => {
      const local = loadLocalQuestBoundary(mode);
      if (!loggedInRef.current) return combineQuestBoundary(null, local);
      const session = getTarkovProgressSession();
      const ownerId = session.userId;
      let data: TarkovTaskDones;
      try {
        data = await fetchTarkovTaskDonesFor(mode);
      } catch {
        return null;
      }
      if (
        !mountedRef.current ||
        !session.isCurrent() ||
        (ownerId !== null && useAuthStore.getState().user?.id !== ownerId)
      ) {
        return null;
      }
      const server = questBoundaryFromServer(data);
      // 别处清空 / 重置过：先换成账号那份，再在它上面回放
      if (
        questLedgerIsStale(loadQuestServerEpoch(mode), server.epoch) ||
        questLedgerIsStale(loadTabQuestEpoch(mode), server.epoch)
      ) {
        adoptAccountTaskLedger(mode, data);
      } else {
        adoptQuestBoundary(mode, server);
        saveQuestServerEpoch(mode, server.epoch);
      }
      queryClient.setQueryData([TASK_DONES_QUERY_KEY, mode], data);
      return combineQuestBoundary(server, local);
    },
    [queryClient],
  );

  /**
   * 回放结果整表替换本模式进度，并把下限写进账号（只增不减）。
   * 账号回 409：别处已经清空 / 重置过，本机这份结果作废，交给账号同步重拉。
   */
  const commitQuestReset = useCallback(
    async (
      mode: TarkovGameMode,
      input: {
        profileId: string;
        fromAt: string;
        reason: QuestResetReason;
        epoch: number;
        done: string[];
        started: string[];
        failed: string[];
        base: { done: string[]; started: string[]; failed: string[] };
        isCurrent?: () => boolean;
      },
    ): Promise<{ ok: true } | { ok: false; hint: string }> => {
      const syncedAt = nowBeijingStamp();
      let objectives: Array<{ task_id: string; objective_id: string }> = [];
      if (loggedInRef.current) {
        let data: TarkovTaskDones;
        try {
          data = await resetTarkovTaskProgress(
            {
              reset_at: input.fromAt,
              profile_id: input.profileId,
              reason: input.reason,
              // 用这次同步开头从账号读到的 epoch：中途别处又清空了就会 409
              expect_epoch: input.epoch,
              task_ids: input.done,
              started_ids: input.started,
              failed_ids: input.failed,
              objective_dones: [],
            },
            mode,
          );
        } catch (error) {
          return {
            ok: false,
            hint: apiError(error, "写入账号失败，任务进度没有改动。请稍后再同步。"),
          };
        }
        if (input.isCurrent && !input.isCurrent()) {
          return { ok: false, hint: "" };
        }
        adoptServerTaskLedger(mode, {
          done: data.task_ids || [],
          started: data.started_ids || [],
          failed: data.failed_ids || [],
          objectives: data.objective_dones || [],
          cleared: clearedMapFromServer(data.cleared),
          boundary: questBoundaryFromServer(data),
        });
        objectives = data.objective_dones || [];
        queryClient.setQueryData([TASK_DONES_QUERY_KEY, mode], data);
      } else {
        if (input.isCurrent && !input.isCurrent()) {
          return { ok: false, hint: "" };
        }
        applyQuestReplayReset(mode, input);
      }
      saveTaskSyncMark(mode, syncedAt);
      const done = loadTaskDoneIds(mode);
      notifyTarkovTaskProgress({
        mode,
        done,
        started: loadTaskStartedIds(mode),
        failed: loadTaskFailedIds(mode),
        objectives,
        syncedAt,
        changed: true,
        completedIds: addedIdList(input.base.done, done),
        source: "log",
      });
      return { ok: true };
    },
    [queryClient],
  );

  const persistProfileId = useCallback(
    async (
      mode: TarkovGameMode,
      profileId: string,
      expectEpoch: number,
      session: TarkovProgressSession,
    ): Promise<{ ok: boolean; current: boolean; hint: string }> => {
      const ownerId = session.userId;
      const current = () =>
        ownerId != null &&
        session.isCurrent() &&
        useAuthStore.getState().user?.id === ownerId &&
        gameModeRef.current === mode;
      if (!current()) return { ok: false, current: false, hint: "" };
      try {
        const data = await recordTarkovTaskProfile(profileId, mode, expectEpoch);
        if (!current()) return { ok: false, current: false, hint: "" };
        const serverEpoch = Number(data?.reset_epoch);
        if (Number.isSafeInteger(serverEpoch) && serverEpoch !== expectEpoch) {
          pendingProfileRef.current.set(mode, {
            profileId,
            ownerId,
            generation: session.generation,
            retryAt: Date.now() + FULL_SYNC_RETRY_MS,
          });
          return {
            ok: false,
            current: true,
            hint: "任务边界已变化，角色信息未写入，将在稍后重试。",
          };
        }
        saveQuestProfileId(mode, profileId);
        pendingProfileRef.current.delete(mode);
        queryClient.setQueryData([TASK_DONES_QUERY_KEY, mode], (prev) =>
          prev && typeof prev === "object"
            ? {
                ...(prev as Record<string, unknown>),
                reset_profile_id: data.reset_profile_id,
                reset_epoch: data.reset_epoch,
                ...(data.ledger_revision ? { ledger_revision: data.ledger_revision } : {}),
              }
            : data,
        );
        return { ok: true, current: true, hint: "" };
      } catch (error) {
        if (!current()) return { ok: false, current: false, hint: "" };
        pendingProfileRef.current.set(mode, {
          profileId,
          ownerId,
          generation: session.generation,
          retryAt: Date.now() + FULL_SYNC_RETRY_MS,
        });
        return {
          ok: false,
          current: true,
          hint: apiError(error, "保存角色信息失败，将在稍后重试。"),
        };
      }
    },
    [queryClient],
  );

  const commitQuestProgress = useCallback(
    (
      base: { done: string[]; started: string[]; failed: string[] },
      next: {
        done: string[];
        started: string[];
        failed: string[];
        changed: boolean;
      },
      opts?: { put?: boolean; replace?: boolean; force?: boolean },
    ) => {
      const mode = gameModeRef.current;
      const epoch = questLedgerEpochNow();
      const session = getTarkovProgressSession();
      const ownerId = useAuthStore.getState().user?.id ?? null;
      const syncedAt = nowBeijingStamp();
      const write = next.changed || Boolean(opts?.force);
      saveTaskSyncMark(mode, syncedAt);
      if (next.changed || opts?.replace) {
        saveTaskProgress(
          mode,
          next.done,
          next.started,
          false,
          false,
          opts?.replace ? [] : undefined,
          next.failed,
        );
      }
      notifyTarkovTaskProgress({
        mode,
        done: write ? next.done : base.done,
        started: write ? next.started : base.started,
        failed: write ? next.failed : base.failed,
        objectives: opts?.replace ? [] : loadTaskObjectivePairs(mode),
        syncedAt,
        changed: write,
        completedIds: write ? addedIdList(base.done, next.done) : [],
        source: "log",
      });
      if (!write) return;
      const progressPatch = taskProgressQueryData(
        next.done,
        next.started,
        loadTaskObjectivePairs(mode),
        next.failed,
      );
      queryClient.setQueryData([TASK_DONES_QUERY_KEY, mode], (prev) =>
        prev && typeof prev === "object" ? overlayTaskProgressCache(prev, progressPatch) : prev,
      );
      if (opts?.put === false || !loggedInRef.current) return;
      const recoverLedger = (m: TarkovGameMode, fresh: TarkovTaskDones) => {
        if (
          mountedRef.current &&
          session.isCurrent() &&
          (ownerId === null || useAuthStore.getState().user?.id === ownerId)
        ) {
          adoptAccountTaskLedger(m, fresh);
        }
      };
      void writeTaskProgressLedger(
        {
          done: next.done,
          started: next.started,
          failed: next.failed,
          ...(opts?.replace
            ? { objectives: [] as Array<{ task_id: string; objective_id: string }> }
            : {}),
        },
        base,
        { replace: Boolean(opts?.replace), gameMode: mode, queryClient, onRecovery: recoverLedger },
      )
        .then((data) => {
          if (
            !mountedRef.current ||
            questLedgerEpochNow() !== epoch ||
            !session.isCurrent() ||
            (ownerId !== null && useAuthStore.getState().user?.id !== ownerId) ||
            gameModeRef.current !== mode
          ) {
            return;
          }
          if (opts?.replace) clearQuestProfileResetPending(mode);
          const objectives = data.objective_dones || loadTaskObjectivePairs(mode);
          const catalog = catalogRef.current;
          let cleaned = applyMutexLedger(next.done, next.started, next.failed, catalog.mutexById);
          if (catalog.blockedById.size) {
            cleaned = dropBlockedProgress(
              cleaned.done,
              cleaned.started,
              cleaned.failed,
              catalog.blockedById,
            );
          }
          const extras = ledgerIdsToClear(
            {
              done: data.task_ids,
              started: data.started_ids,
              failed: data.failed_ids,
            },
            cleaned,
          );
          saveTaskProgress(
            mode,
            cleaned.done,
            cleaned.started,
            true,
            true,
            objectives,
            cleaned.failed,
          );
          queryClient.setQueryData([TASK_DONES_QUERY_KEY, mode], (prev) =>
            overlayTaskProgressCache(
              prev,
              taskProgressQueryData(cleaned.done, cleaned.started, objectives, cleaned.failed),
              data,
            ),
          );
          notifyTarkovTaskProgress({
            mode,
            done: cleaned.done,
            started: cleaned.started,
            failed: cleaned.failed,
            objectives,
            syncedAt,
            changed: true,
            completedIds: addedIdList(base.done, cleaned.done),
            source: "log",
          });
          if (!extras.length) return;
          return writeTaskProgressLedger(
            {
              done: cleaned.done,
              started: cleaned.started,
              failed: cleaned.failed,
            },
            {
              done: data.task_ids,
              started: data.started_ids,
              failed: data.failed_ids,
            },
            { gameMode: mode, queryClient, onRecovery: recoverLedger },
          );
        })
        .catch(() => {
          /* 未登录或网络失败时本机进度仍已写上 */
        });
    },
    [queryClient],
  );

  const syncPrestigeSignals = useCallback(
    async (
      sessions: Array<{ parsed: ReturnType<typeof parseTarkovLogBundle> }>,
      session: TarkovProgressSession,
    ) => {
      if (!loggedInRef.current || !mountedRef.current || !session.isCurrent()) return;
      const allIdentities = sessions.flatMap((row) => identitiesFromParsed(row.parsed));
      const selfAccountIds: Partial<Record<"pvp" | "pve", string>> = {};
      for (const mode of ["pvp", "pve"] as const) {
        const accountId = (latestIdentityForMode(allIdentities, mode)?.accountId || "").trim();
        if (!accountId || !/^\d{1,32}$/.test(accountId)) continue;
        selfAccountIds[mode] = accountId;
        const cached = queryClient.getQueryData<TarkovProfile>(["guides-tarkov-profile", mode]);
        if (cached?.account_id === accountId) {
          boundAccountIdRef.current.set(mode, accountId);
          boundAccountRetryAtRef.current.delete(mode);
          continue;
        }
        if (boundAccountIdRef.current.get(mode) === accountId) continue;
        const retryAt = boundAccountRetryAtRef.current.get(mode) ?? 0;
        if (Date.now() < retryAt) continue;
        boundAccountIdRef.current.set(mode, accountId);
        try {
          const updated = await updateTarkovProfile({ account_id: accountId }, mode);
          if (!mountedRef.current || !session.isCurrent()) return;
          boundAccountRetryAtRef.current.delete(mode);
          queryClient.setQueryData(["guides-tarkov-profile", mode], updated);
        } catch {
          if (!mountedRef.current || !session.isCurrent()) return;
          boundAccountIdRef.current.delete(mode);
          boundAccountRetryAtRef.current.set(mode, Date.now() + FULL_SYNC_RETRY_MS);
        }
      }

      if (!mountedRef.current || !session.isCurrent()) return;
      const grouped = collectPeerPrestigeObservationsByMode(sessions, selfAccountIds);
      for (const mode of ["pvp", "pve"] as const) {
        const pending = grouped[mode].filter((row) => {
          const key = `${mode}:${row.aid}`;
          const sig = `${row.prestige_level}|${row.observed_at}`;
          return sentPeerPrestigeSigRef.current.get(key) !== sig;
        });
        for (let i = 0; i < pending.length; i += 100) {
          if (!mountedRef.current || !session.isCurrent()) return;
          const batch = pending.slice(i, i + 100);
          try {
            await reportTarkovPeerPrestiges(batch, mode);
            if (!mountedRef.current || !session.isCurrent()) return;
            for (const row of batch) {
              sentPeerPrestigeSigRef.current.set(
                `${mode}:${row.aid}`,
                `${row.prestige_level}|${row.observed_at}`,
              );
            }
          } catch {
            /* 静默失败：不干扰主日志同步，下次扫描会重试 */
          }
        }
      }
    },
    [queryClient],
  );

  const applySessions = useCallback(
    (sessions: Array<{ parsed: ReturnType<typeof parseTarkovLogBundle> }>) => {
      const mode = gameModeRef.current;
      if (loadQuestSyncFromLatest(mode)) return;
      lastParsedRef.current = sessions;
      const profileId = latestIdentityForMode(
        sessions.flatMap((row) => identitiesFromParsed(row.parsed)),
        mode,
      )?.profileId;
      const base = loadQuestBase();
      const next = nextLiveQuestProgress(
        base.done,
        base.started,
        sessions,
        mode,
        catalogRef.current,
        base.failed,
        loadTaskClearedDone(mode),
        { profileId, fromAt: loadQuestProgressFloor(mode) },
      );
      commitQuestProgress(base, next);
      void syncPrestigeSignals(sessions, getTarkovProgressSession());
    },
    [commitQuestProgress, loadQuestBase, syncPrestigeSignals],
  );

  const applyParsedMap = useCallback((parsed: ReturnType<typeof parseTarkovLogBundle> | null) => {
    const phase = parsed ? logPhaseFromParsed(parsed) : null;
    // 每次日志 tick 都会重解析出新对象；内容没变就留旧引用，免得相位 context 全树重绘
    setLastLogPhase((prev) => keepLogPhase(prev, phase));
    const logMap = latestLogMapId(parsed);
    setLastLogMapId(
      resolveOfflineLogMapId({
        logMapId: logMap,
        offlineMapId: offlineMapIdRef.current,
        raidMode: phase?.raidMode,
        phaseKind: phase?.kind,
      }) || logMap,
    );
  }, []);

  useEffect(() => {
    if (!supported) return;
    const revision = { logs: 0, screenshots: 0 };
    let cancelled = false;
    const hydrate = async (kind: TarkovDirectoryKind) => {
      const turn = ++revision[kind];
      const isCurrent = () => !cancelled && turn === revision[kind];
      let handle: ReadableDir | null = null;
      let label = "";
      let perm: LiveWatchPerm = "none";
      try {
        const stored = await loadTarkovDirectoryBinding(kind);
        handle = stored.handle;
        label = stored.path || handle?.name || "";
        if (handle) {
          const query =
            kind === "screenshots" ? queryScreenshotsDirPermission : queryLogsDirPermission;
          perm = (await query(handle)) === "granted" ? "granted" : "prompt";
        }
      } catch {
        if (handle) perm = "prompt";
      }
      if (!isCurrent()) return;
      if (kind === "screenshots") {
        setShotAccess({ handle, perm });
        setShotLabel(label);
      } else {
        logRef.current = handle;
        resetUploads();
        setLogPerm(perm);
        setLogLabel(label);
        if (!handle) setLastLogPhase(null);
      }
    };
    void hydrate("screenshots");
    void hydrate("logs");
    const onDirs = (event: Event) => {
      const kind = (event as CustomEvent<TarkovDirectoryKind>).detail;
      if (kind === "logs" && selfLogsBindDepthRef.current > 0) return;
      if (kind === "screenshots" || kind === "logs") void hydrate(kind);
    };
    const onPrune = () => {
      shotPrunePrefRef.current = loadScreenshotPrunePref();
    };
    const onOfflineMap = () => setOfflineMapId(loadOfflineMapId());
    window.addEventListener(TARKOV_LIVE_DIRS_EVENT, onDirs);
    window.addEventListener(TARKOV_SCREENSHOT_PRUNE_EVENT, onPrune);
    window.addEventListener(TARKOV_OFFLINE_MAP_EVENT, onOfflineMap);
    return () => {
      cancelled = true;
      window.removeEventListener(TARKOV_LIVE_DIRS_EVENT, onDirs);
      window.removeEventListener(TARKOV_SCREENSHOT_PRUNE_EVENT, onPrune);
      window.removeEventListener(TARKOV_OFFLINE_MAP_EVENT, onOfflineMap);
    };
  }, [supported, resetUploads]);

  useEffect(() => {
    if (logSyncBusy) return;
    if (!lastParsedRef.current.length) return;
    applySessions(lastParsedRef.current);
  }, [applySessions, gameMode, logSyncBusy]);

  useEffect(() => {
    const newest = lastParsedRef.current[lastParsedRef.current.length - 1]?.parsed;
    if (!newest) return;
    applyParsedMap(newest);
  }, [applyParsedMap, offlineMapId]);

  useEffect(() => {
    if (!shotHandle || shotPerm !== "granted") return;
    let dir: ReadableDir | null = null;
    let seen = new Set<string>();
    let stamp: TarkovScreenshotStamp | null = null;
    let busy = false;
    let pruning = false;
    let canWrite = false;
    let cancelled = false;
    void screenshotsDirCanWrite(shotHandle).then((granted) => {
      if (!cancelled) canWrite = granted;
    });
    const tick = async () => {
      if (cancelled || document.hidden || busy) return;
      busy = true;
      try {
        const result = await withTarkovDirectoryTimeout(() =>
          pollLatestScreenshot(shotHandle, seen, dir),
        );
        if (cancelled) return;
        dir = result.dir;
        seen = result.seen;
        const { latest, names } = result;
        if (latest && isNewerScreenshot(stamp, latest)) {
          stamp = latest;
          setLastShotName(latest.name);
          setLastShotAt(latest.lastModified);
          const parsed = parseTarkovScreenshotName(latest.name);
          if (parsed)
            setFix({ ...parsed, fileName: latest.name, lastModified: latest.lastModified });
        }
        const pref = shotPrunePrefRef.current;
        if (pref.enabled && canWrite && !pruning) {
          const keepLatest = stamp?.name || latestScreenshotName(names);
          const pending = screenshotNamesToPrune(names, keepLatest, pref.keepMax);
          if (pending.length) {
            pruning = true;
            void removeScreenshotFiles(
              result.dir,
              pending,
              () => !cancelled && shotPrunePrefRef.current.enabled && canWrite,
            ).finally(() => {
              pruning = false;
            });
          }
        }
      } catch (error) {
        // 重新解析可能已搬动的子目录，为下一次读取保留已发布的定位。
        dir = null;
        if (!cancelled && isPermissionDeniedError(error)) {
          canWrite = false;
          setShotAccess((current) =>
            current.handle === shotHandle ? { handle: shotHandle, perm: "prompt" } : current,
          );
        }
      } finally {
        busy = false;
      }
    };
    const onVisible = () => void tick();
    void tick();
    const timer = window.setInterval(onVisible, TARKOV_SCREENSHOT_POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [shotHandle, shotPerm]);

  useEffect(() => {
    setFix(null);
    setLastShotAt(null);
    setLastShotName("");
  }, [shotHandle]);

  useEffect(() => {
    if (!supported || logPerm !== "granted") return;
    logCursorRef.current = null;
    let cancelled = false;
    let readCache = createTarkovLogReadCache();
    let lastRevalidateAt = Date.now();
    const parseMemo: TarkovLogBundleMemo = new WeakMap();
    const tick = async () => {
      if (cancelled || document.hidden || logTickBusyRef.current) return;
      const handle = logRef.current;
      if (!handle) return;
      const session = getTarkovProgressSession();
      const isCurrent = () => !cancelled && logRef.current === handle && session.isCurrent();
      logTickBusyRef.current = true;
      try {
        const { sessions } = await withTarkovDirectoryTimeout(() =>
          readLogsIndex(handle, readCache),
        );
        if (!isCurrent()) return;
        const newest = sessions[0] || null;
        if (!newest) return;
        const newestStat = await withTarkovDirectoryTimeout(() =>
          statSessionLogs(handle, newest.folder, readCache),
        );
        if (!isCurrent()) return;
        const { fingerprint } = newestStat;
        const cursor = logCursorRef.current;
        const mode = gameModeRef.current;
        const now = Date.now();
        const pendingProfile = pendingProfileRef.current.get(mode);
        const pendingProfileDue =
          Boolean(loggedInRef.current) &&
          Boolean(pendingProfile) &&
          pendingProfile!.ownerId === session.userId &&
          pendingProfile!.generation === session.generation &&
          now >= pendingProfile!.retryAt;
        const pendingRaid = pendingRaidRetryRef.current;
        const pendingRaidDue =
          Boolean(loggedInRef.current) &&
          Boolean(pendingRaid) &&
          pendingRaid!.ownerId === session.userId &&
          pendingRaid!.generation === session.generation &&
          pendingRaid!.dirHandle === handle &&
          pendingRaid!.mode === mode &&
          now >= pendingRaid!.retryAt;
        const fullSyncRetryDue = Array.from(fullSyncRetryAtRef.current.entries()).some(
          ([key, entry]) =>
            key.startsWith(`${mode}|`) &&
            entry.ownerId === session.userId &&
            entry.generation === session.generation &&
            now >= entry.retryAt,
        );
        const revalidate = now - lastRevalidateAt >= LOG_REVALIDATE_MS;
        const plan = planLogSessionReads(newest.folder, fingerprint, cursor);
        if (
          plan.skip &&
          !pendingProfileDue &&
          !pendingRaidDue &&
          !fullSyncRetryDue &&
          !revalidate
        ) {
          return;
        }
        if (plan.skip && pendingRaidDue && !pendingProfileDue && !fullSyncRetryDue && !revalidate) {
          const retry = pendingRaid!;
          const submissions =
            cursor?.folder === retry.folder
              ? (cursor.submissions ?? new Map<string, number>())
              : new Map<string, number>();
          pendingRaidRetryRef.current = null;
          void submitRaids(retry.rows, session, { folder: retry.folder, submissions }, undefined, {
            source: "live",
            dirHandle: handle,
            mode,
            fingerprint: retry.fingerprint,
          });
          return;
        }
        const latest = await withTarkovDirectoryTimeout(() =>
          readStattedSessionLogs(
            newestStat,
            readCache,
            revalidate ? { revalidate: true } : undefined,
          ),
        );
        if (revalidate) lastRevalidateAt = Date.now();
        if (!isCurrent()) return;
        const previous = plan.folders.find((folder) => folder !== newest.folder);
        const retryOnly = cursor?.folder === newest.folder && cursor.fingerprint === fingerprint;
        const rotated = cursor && cursor.folder !== newest.folder;
        const submissions = (!rotated && cursor?.submissions) || new Map<string, number>();
        const previousSubmissions = rotated
          ? (cursor.submissions ?? new Map<string, number>())
          : cursor?.previousSubmissions;
        const nextCursor: LogPollCursor = {
          folder: newest.folder,
          fingerprint,
          submissions,
          previousSubmissions,
        };
        const prior =
          previous && sessions.some((session) => session.folder === previous)
            ? await readPreviousLogSession(handle, previous, readCache, isCurrent)
            : "missing";
        if (!isCurrent()) return;
        if (previous && typeof prior === "string") {
          if (prior === "denied") {
            const permission = await queryLogsDirPermission(handle).catch(() => "prompt");
            if (!isCurrent()) return;
            if (permission !== "granted") {
              setLogPerm("prompt");
              return;
            }
          }
          // 只给暂时不可读的上一夹两次重试，已消失的目录不再补读。
          const recovery = cursor?.folder === newest.folder ? cursor.recovery : undefined;
          nextCursor.recovery = {
            folder: previous,
            remaining: prior === "unavailable" ? (recovery ? recovery.remaining - 1 : 2) : 0,
          };
        }
        logCursorRef.current = nextCursor;
        retainTarkovLogFolders(readCache, [newest.folder]);
        if (retryOnly && !pendingProfileDue && !fullSyncRetryDue && typeof prior === "string") {
          return;
        }
        const reads = typeof prior === "string" ? [latest] : [prior, latest];
        const parsedSessions = reads
          .filter((read) => read.files.length)
          .map((read) => ({
            read,
            parsed: parseTarkovLogBundle(read.files, parseMemo),
          }));
        if (!parsedSessions.length) return;
        const newestRead = parsedSessions[parsedSessions.length - 1];
        if (newestRead) {
          const stamp = logStampFromParsed(
            newestRead.parsed,
            newestRead.read.files.map((file) => file.lastModified),
          );
          if (stamp != null) setLastLogAt(stamp);
          applyParsedMap(newestRead.parsed);
        }
        const sessionRows = parsedSessions.map((row) => ({
          folder: row.read.folder,
          parsed: row.parsed,
        }));
        // 清空还没被玩家选的启动定下来。轮询不写任务，避免把点击时刻当成回放下限。
        if (loadQuestSyncFromLatest(mode)) return;
        const polledProfile = (
          latestIdentityForMode(
            sessionRows.flatMap((row) => identitiesFromParsed(row.parsed, row.folder)),
            mode,
          )?.profileId || ""
        ).trim();
        const knownProfile = loadQuestProfileId(mode);
        const pendingRetry =
          Boolean(loggedInRef.current) &&
          Boolean(pendingProfile) &&
          pendingProfile!.ownerId === session.userId &&
          pendingProfile!.generation === session.generation &&
          pendingProfile!.profileId === polledProfile;
        // 日志里换了角色 / 头一次见到角色 / 上次 profile 写入失败待重试：交给完整同步，用最新 epoch 重试。
        const needsFullSync =
          Boolean(polledProfile) && (polledProfile !== knownProfile || pendingRetry);
        if (needsFullSync) {
          const key = `${mode}|${polledProfile}`;
          const retryAt = Math.max(
            fullSyncRetryAtRef.current.get(key)?.retryAt || 0,
            pendingRetry ? pendingProfile!.retryAt : 0,
          );
          if (Date.now() < retryAt) return;
          const result = await syncLogsRef.current({
            ...defaultLogSyncRange(),
            duringTick: true,
            quiet: true,
          });
          if (!isCurrent()) return;
          if (result.ok) fullSyncRetryAtRef.current.delete(key);
          else
            fullSyncRetryAtRef.current.set(key, {
              ownerId: session.userId,
              generation: session.generation,
              retryAt: Date.now() + FULL_SYNC_RETRY_MS,
            });
          return;
        }
        if (retryOnly && typeof prior === "string") return;
        applySessions(sessionRows);
        // 静止的新目录只参与任务回放，不能因为补读成功再次提交同一批战局。
        const importSessions = retryOnly
          ? sessionRows.filter((row) => row.folder === previous)
          : sessionRows;
        // 首次轮转前保留原来的整批提交规则。轮转后补读可能跨多个心跳，
        // 按目录查原提交记录，避免新战局带上已确认或在途的旧摘要。
        const rows = toRaidLogImportRows(importSessions).filter((row) => {
          if (!previousSubmissions) return true;
          const sent = row.folder === newest.folder ? submissions : previousSubmissions;
          return !sent.has(raidLogEndedKey(row));
        });
        // 失败的尾批可能全在首次扫描基线里，不能只靠「新增结束键」决定是否补交。
        const importPlan = planRaidLogImportRows(endedRaidKeysRef.current, rows, {
          force: raidUploader.current?.needsRetry(rows),
          baselineEstablished: raidBaselineEstablishedRef.current,
        });
        if (importPlan.rows.length) {
          raidBaselineEstablishedRef.current = true;
          pendingRaidRetryRef.current = null;
          void submitRaids(
            importPlan.rows,
            session,
            { folder: newest.folder, submissions },
            undefined,
            {
              source: "live",
              dirHandle: handle,
              mode,
              fingerprint,
            },
          );
        } else if (!previousSubmissions) {
          endedRaidKeysRef.current = importPlan.nextKeys;
          raidBaselineEstablishedRef.current = true;
        } else if (!raidBaselineEstablishedRef.current) {
          // 首次建立基线后再看到的新结束战局才会触发上传；补读失败或只读到空夹不能清掉已有基线。
          endedRaidKeysRef.current = importPlan.nextKeys;
          raidBaselineEstablishedRef.current = true;
        }
      } catch (error) {
        // 保留上一次任务进度；明确撤权立刻切换状态，暂时 I/O 错误只重置读缓存以便恢复。
        readCache = createTarkovLogReadCache();
        if (isCurrent() && isPermissionDeniedError(error)) {
          setLogPerm("prompt");
        }
      } finally {
        logTickBusyRef.current = false;
      }
    };
    const onVisible = () => {
      if (!document.hidden) void tick();
    };
    void tick();
    const timer = window.setInterval(() => void tick(), TARKOV_SCREENSHOT_POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [applyParsedMap, applySessions, logPerm, submitRaids, supported]);

  const resumeShots = useCallback(async (handle: ReadableDir) => {
    if (shotPromptBusy.current) return;
    shotPromptBusy.current = true;
    setShotBusy(true);
    try {
      const mode = shotPrunePrefRef.current.enabled ? "readwrite" : "read";
      const permission = await requestScreenshotsDirPermission(handle, mode).catch(() => "prompt");
      const perm = permission === "granted" ? "granted" : "prompt";
      setShotAccess((current) => (current.handle === handle ? { handle, perm } : current));
    } finally {
      shotPromptBusy.current = false;
      setShotBusy(false);
    }
  }, []);

  const resume = useCallback(async () => {
    // 两个原生请求都从这次点击发起，避免前一个弹窗耗尽后一个所需的用户激活。
    const operations: Promise<void>[] = [];
    if (shotHandle && shotPerm === "prompt") operations.push(resumeShots(shotHandle));
    const logs = logRef.current;
    if (logs && logPerm === "prompt") {
      operations.push(
        requestLogsDirPermission(logs).then(
          (next) => {
            if (logRef.current === logs) setLogPerm(next === "granted" ? "granted" : "prompt");
          },
          () => {
            if (logRef.current === logs) setLogPerm("prompt");
          },
        ),
      );
    }
    await Promise.all(operations);
  }, [logPerm, resumeShots, shotHandle, shotPerm]);

  const enableShots = useCallback(async () => {
    if (!supported || shotPromptBusy.current) return;
    if (shotHandle && shotPerm === "prompt") {
      await resumeShots(shotHandle);
      return;
    }
    shotPromptBusy.current = true;
    setShotBusy(true);
    try {
      const mode = shotPrunePrefRef.current.enabled ? "readwrite" : "read";
      const picked = await pickScreenshotsDirectory(shotHandle, mode);
      if ((await requestScreenshotsDirPermission(picked, mode)) !== "granted") {
        message.error("浏览器没有批准读取截图目录。");
        return;
      }
      const path = await withTarkovDirectoryTimeout(async () =>
        displayPathForResolved(picked, await resolveScreenshotsDirDetailed(picked)),
      );
      await saveTarkovDirectoryBinding("screenshots", picked, path);
    } catch (error) {
      if (!isPickerAbort(error)) {
        message.error(error instanceof Error ? error.message : "无法读取截图目录，请重新选择。");
      }
    } finally {
      shotPromptBusy.current = false;
      setShotBusy(false);
    }
  }, [resumeShots, shotHandle, shotPerm, supported]);

  const ensureLogsHandle = useCallback(async (): Promise<
    { ok: true; handle: NonNullable<typeof logRef.current> } | { ok: false; hint: string }
  > => {
    if (!supported) {
      return {
        ok: false,
        hint: "当前浏览器不支持读取本机日志目录，请用 Chrome 或 Edge。",
      };
    }
    let handle = logRef.current;
    if (handle) {
      const next = await requestLogsDirPermission(handle);
      if (next !== "granted") {
        setLogPerm("prompt");
        return { ok: false, hint: "浏览器没有批准读取日志目录。" };
      }
      setLogPerm("granted");
      return { ok: true, handle };
    }
    const picked = await pickLogsDirectory(null);
    const next = await requestLogsDirPermission(picked);
    if (next !== "granted") {
      setLogPerm("prompt");
      return { ok: false, hint: "浏览器没有批准读取日志目录。" };
    }
    selfLogsBindDepthRef.current += 1;
    try {
      await saveTarkovDirectoryBinding("logs", picked, picked.name);
    } finally {
      selfLogsBindDepthRef.current -= 1;
    }
    dirVersionRef.current += 1;
    logRef.current = picked;
    setLogLabel(picked.name);
    setLogPerm("granted");
    return { ok: true, handle: picked };
  }, [supported]);

  const previewLogSessions = useCallback(async (): Promise<{
    ok: boolean;
    hint: string;
    sessions: Awaited<ReturnType<typeof readLogsIndex>>["sessions"];
  }> => {
    try {
      const ready = await ensureLogsHandle();
      if (!ready.ok) return { ok: false, hint: ready.hint, sessions: [] };
      // 一次列目录共用一份读盘缓存：每个启动文件夹不再重新解析日志根（助手模式下每次都过文件桥）
      const historyCache = createTarkovLogReadCache();
      const { sessions } = await readLogsIndex(ready.handle, historyCache);
      const withIdentities = [];
      let scanned = 0;
      for (const stub of sessions) {
        const read = await readSessionApplicationLogs(ready.handle, stub.folder, historyCache);
        const parsed = parseTarkovLogBundle(read.files);
        const identities = identitiesFromParsed(parsed, stub.folder);
        withIdentities.push({
          ...sessionStubInBeijing(stub, parsed),
          identities,
          raids: previewRaidsFromParsed(parsed, identities),
        });
        scanned += 1;
        if (scanned % 8 === 0) await yieldLogSyncQueue();
      }
      return { ok: true, hint: "", sessions: withIdentities };
    } catch (error) {
      if (isPickerAbort(error)) return { ok: false, hint: "", sessions: [] };
      const text = error instanceof Error && error.message ? error.message : "无法列出启动记录";
      return { ok: false, hint: text, sessions: [] };
    }
  }, [ensureLogsHandle]);

  const readQuestFloor = useCallback(async (): Promise<string> => {
    const boundary = await loadQuestBoundary(gameModeRef.current);
    return boundary?.resetAt || "";
  }, [loadQuestBoundary]);

  const resolveRaidEndedAt = useCallback(
    async (folder: string, raid: { raidId?: string; startedAt?: string }): Promise<string> => {
      const ready = await ensureLogsHandle();
      if (!ready.ok) return "";
      try {
        const read = await readSessionLogs(ready.handle, folder);
        const parsed = parseTarkovLogBundle(read.files);
        const wantId = (raid.raidId || "").trim();
        const wantStart = (raid.startedAt || "").trim();
        const hit = (parsed.raids || []).find((row) => {
          if (wantId && row.raidId === wantId) return true;
          return Boolean(wantStart) && (row.startedAt || "") === wantStart;
        });
        return (hit?.endedAt || "").trim();
      } catch {
        return "";
      }
    },
    [ensureLogsHandle],
  );

  const releaseQuestFloor = useCallback(async () => {
    const mode = gameModeRef.current;
    if (!loggedInRef.current) {
      clearQuestProgressFloor(mode);
      return;
    }
    const session = getTarkovProgressSession();
    const ownerId = session.userId;
    const data = await releaseTarkovTaskReset(mode);
    if (
      !mountedRef.current ||
      !session.isCurrent() ||
      (ownerId !== null && useAuthStore.getState().user?.id !== ownerId)
    ) {
      return;
    }
    adoptServerTaskLedger(mode, {
      done: data.task_ids || [],
      started: data.started_ids || [],
      failed: data.failed_ids || [],
      objectives: data.objective_dones || [],
      cleared: clearedMapFromServer(data.cleared),
      boundary: questBoundaryFromServer(data),
    });
    // 账号边界只把下限往后挪。取消成功后再清本机，失败时本机下限还在。
    clearQuestProgressFloor(mode);
    queryClient.setQueryData([TASK_DONES_QUERY_KEY, mode], data);
  }, [queryClient]);

  const cancelLogSync = useCallback(() => {
    syncAbortRef.current?.abort();
  }, []);

  const syncLogs = useCallback(
    async (opts?: TarkovLogSyncOpts): Promise<LiveLogSyncResult> => {
      if (logTickBusyRef.current && !opts?.duringTick) {
        return { ok: false, hint: "正在读取日志，请稍后再试。" };
      }
      const session = getTarkovProgressSession();
      const ownerId = session.userId;
      const syncMode = gameModeRef.current;
      const syncEpoch = questLedgerEpochNow();
      const syncRunId = ++syncRunIdRef.current;
      let syncHandle: ReadableDir | null = null;
      let syncDirVersion = dirVersionRef.current;
      let ownsTickLock = false;
      const abort = new AbortController();
      const relayExternalAbort = () => abort.abort();
      if (opts?.signal) {
        if (opts.signal.aborted) abort.abort();
        else opts.signal.addEventListener("abort", relayExternalAbort, { once: true });
      }
      const isSyncActive = () =>
        mountedRef.current &&
        !abort.signal.aborted &&
        syncAbortRef.current === abort &&
        syncRunIdRef.current === syncRunId &&
        session.isCurrent() &&
        (ownerId === null || useAuthStore.getState().user?.id === ownerId) &&
        gameModeRef.current === syncMode &&
        dirVersionRef.current === syncDirVersion &&
        (!syncHandle || logRef.current === syncHandle);
      syncAbortRef.current = abort;
      setLogSyncBusy(true);
      if (!opts?.duringTick) {
        logTickBusyRef.current = true;
        ownsTickLock = true;
      }
      if (!opts?.quiet) setLogSyncReview(null);
      const emptyDelta = { done: 0, started: 0, failed: 0, unfinished: 0 };
      let taskCommitted = false;
      try {
        const ready = await ensureLogsHandle();
        if (!ready.ok) return { ok: false, hint: ready.hint };
        syncHandle = ready.handle;
        syncDirVersion = dirVersionRef.current;
        if (!isSyncActive()) {
          return { ok: false, hint: abort.signal.aborted ? "已取消同步。" : "" };
        }
        const handle = ready.handle;
        if (
          !catalogItemsRef.current.length ||
          (!catalogRef.current.knownIds?.size && !catalogRef.current.mutexById.size)
        ) {
          try {
            const data = await fetchTarkovTasks({ layout: "all", signal: abort.signal });
            if (!isSyncActive()) {
              return { ok: false, hint: abort.signal.aborted ? "已取消同步。" : "" };
            }
            catalogRef.current = buildQuestLogCatalog(data.items || []);
            if (data.items?.length) catalogItemsRef.current = data.items;
          } catch {
            /* 无图鉴时仍回放，失败一律记 failed */
          }
        }
        if (!isSyncActive()) {
          return { ok: false, hint: abort.signal.aborted ? "已取消同步。" : "" };
        }
        const mode = syncMode;
        // 边界以账号为准：重新登录或换浏览器仍读取同一份
        const boundary = await loadQuestBoundary(mode);
        if (!isSyncActive()) {
          return { ok: false, hint: abort.signal.aborted ? "已取消同步。" : "" };
        }
        if (!boundary) {
          return { ok: false, hint: "读不到账号上的任务进度，这次没有同步。请检查网络后再试。" };
        }
        const boundaryEpoch = boundary.epoch;
        const historyCache = createTarkovLogReadCache();
        const { sessions } = await readLogsIndex(handle, historyCache);
        if (!isSyncActive()) {
          return { ok: false, hint: abort.signal.aborted ? "已取消同步。" : "" };
        }
        // 身份与任务事件读全部启动记录。日期和断点只决定这次回放从哪次启动起算。
        const pickedRange = opts?.from && opts?.to ? opts : defaultLogSyncRange();
        const breakpoint = pickedRange.breakpoint;
        if (opts?.restart) {
          const restartAt = (breakpoint?.at || "").trim();
          if (!restartAt) {
            return { ok: false, hint: "请先在日历里选一局作为转生归档。" };
          }
          if (boundary.resetAt && compareBeijingClock(boundary.resetAt, restartAt) >= 0) {
            return {
              ok: false,
              hint: "这次启动不晚于已记下的进度起点，更早的任务不能再写回。",
            };
          }
        }
        const ranged = takeSessionStubs(sessions, 0);
        // 先读每次启动的身份，再整段读一遍任务事件：转生识别要看下限之前的完成
        const considered: Array<{
          stub: (typeof ranged)[number];
          identities: TarkovLogIdentity[];
        }> = [];
        for (const stub of ranged) {
          if (!isSyncActive()) break;
          const app = await readSessionApplicationLogs(handle, stub.folder, historyCache);
          if (!isSyncActive()) break;
          const appParsed = parseTarkovLogBundle(app.files);
          considered.push({
            // 文件夹名是游戏本机墙钟；读过日志就按它的偏移换成北京时间，再按所选日期筛
            stub: sessionStubInBeijing(stub, appParsed),
            identities: identitiesFromParsed(appParsed, stub.folder),
          });
          if (considered.length % 8 === 0) await yieldLogSyncQueue();
        }
        if (!isSyncActive()) {
          return { ok: false, hint: abort.signal.aborted ? "已取消同步。" : "" };
        }
        const pickedFolders = new Set(
          filterSessionStubsByRange(
            considered.map((row) => row.stub),
            pickedRange,
          ).map((stub) => stub.folder),
        );
        const seenIdentities = considered.flatMap((row) => row.identities);
        const latestSeen = (latestIdentityForMode(seenIdentities, mode)?.profileId || "").trim();
        const clearing = Boolean(boundary.pendingClearAt);
        if (!latestSeen) {
          return {
            ok: clearing ? false : true,
            hint: clearing
              ? "日志里还没有读到当前角色，任务进度保持清空。"
              : sessions.length
                ? "这些日志里还没有读到当前模式的 ProfileId。"
                : formatLiveLogBackfillHint(0, "backfill", emptyDelta),
          };
        }
        if (breakpoint?.profileId && breakpoint.profileId !== latestSeen) {
          return {
            ok: true,
            hint: "这份启动记录不是当前角色。任务进度仍按当前角色保留，请改选最新的那条启动记录。",
          };
        }
        const profileRows = considered
          .filter((row) => sessionHasProfile(row.identities, latestSeen, mode))
          .sort((a, b) =>
            (a.stub.startedAt || a.stub.folder).localeCompare(b.stub.startedAt || b.stub.folder),
          );
        const archiveFloor = laterBeijingClock(
          opts?.restart ? breakpoint?.at || "" : "",
          boundary.resetAt || "",
        );
        const targets = profileRows
          .filter((row, index) => {
            if (archiveFloor) {
              return launchOverlapsArchive(
                row.stub.startedAt || "",
                profileRows[index + 1]?.stub.startedAt || "",
                archiveFloor,
              );
            }
            return sessionStubMatchesBreakpoint(
              { ...row.stub, identities: row.identities },
              breakpoint,
            );
          })
          .map((row) => row.stub);

        const parsedTargets: Array<{
          folder: string;
          parsed: ReturnType<typeof parseTarkovLogBundle>;
          fileTimes: number[];
        }> = [];
        const newestFolder = sessions[0]?.folder || "";
        if (isSyncActive()) setLogSyncScan({ done: 0, total: targets.length });
        let processed = 0;
        for (const stub of targets) {
          if (!isSyncActive()) break;
          const read = await readSessionLogs(handle, stub.folder, { cache: historyCache });
          if (!isSyncActive()) break;
          const parsed = parseTarkovLogBundle(read.files);
          parsedTargets.push({
            folder: stub.folder,
            parsed,
            fileTimes: read.files.map((file) => file.lastModified),
          });
          processed += 1;
          if (isSyncActive()) setLogSyncScan({ done: processed, total: targets.length });
          await yieldLogSyncQueue();
        }
        if (!isSyncActive()) {
          return {
            ok: false,
            hint: abort.signal.aborted
              ? processed
                ? "已取消同步（未写入）。"
                : "已取消同步。"
              : "",
          };
        }
        if (questLedgerEpochNow() !== syncEpoch) {
          return { ok: false, hint: "任务进度已清空，这次同步没有写回。" };
        }
        let plan = planQuestReplay({
          gameMode: mode,
          identities: seenIdentities,
          boundary,
          restartAt: opts?.restart ? breakpoint?.at : "",
        });
        if (!plan) {
          return { ok: false, hint: "日志里还没有读到当前角色，任务进度保持清空。" };
        }
        // 旧路径里推断出来的重置会先问。玩家勾选的转生断点 confirm 为 false，不会进这里。
        // 轮询（没有 confirmReset）或玩家说不是，就当普通增量同步
        if (plan.reset && plan.confirm && plan.reason && plan.reason !== "clear") {
          const yes = opts?.confirmReset
            ? await opts.confirmReset({
                reason: plan.reason,
                at: plan.fromAt,
                taskCount: 0,
              })
            : false;
          if (!isSyncActive()) {
            return { ok: false, hint: abort.signal.aborted ? "已取消同步。" : "" };
          }
          if (questLedgerEpochNow() !== syncEpoch) {
            return { ok: false, hint: "任务进度已清空，这次同步没有写回。" };
          }
          if (!yes) {
            plan = {
              ...plan,
              fromAt: boundary.resetAt,
              reset: false,
              reason: null,
              confirm: false,
            };
          }
        }
        // 整表重置用全部日志；增量合并才按所选日期 / 断点收窄
        const fromAt = plan.reset
          ? plan.fromAt
          : laterBeijingClock(plan.fromAt, breakpoint?.at || "");
        const filter: QuestReplayFilter = { gameMode: mode, profileId: plan.profileId, fromAt };
        const replayRows = plan.reset
          ? parsedTargets
          : parsedTargets.filter((row) => pickedFolders.has(row.folder));
        if (!plan.reset && !replayRows.length) {
          return {
            ok: true,
            hint: breakpoint
              ? "这个范围内没有匹配该角色 / 版本的启动记录。"
              : "这个日期范围内没有启动记录。",
          };
        }

        let folded: Map<string, FoldedQuestEntry> = new Map();
        let questEvents = 0;
        let parsedQuests = 0;
        const raidRows: TarkovRaidLogImportRow[] = [];
        const reviewEvents: TarkovLogQuestEvent[] = [];
        const reviewDrops: TarkovLogQuestDrop[] = [];
        let newestParsed: ReturnType<typeof parseTarkovLogBundle> | null = null;
        let newestFileTimes: number[] = [];
        for (const row of replayRows) {
          const step = foldSessionQuests(folded, row.parsed, filter);
          folded = step.next;
          questEvents += step.eventCount;
          parsedQuests += row.parsed.quests?.length || 0;
          reviewEvents.push(...questsMatchingReplay(row.parsed, filter));
          reviewDrops.push(...collectQuestReplayDrops(row.parsed, filter));
          raidRows.push(...toRaidLogImportRows([{ folder: row.folder, parsed: row.parsed }]));
          if (row.folder === newestFolder) {
            newestParsed = row.parsed;
            newestFileTimes = row.fileTimes;
          }
        }
        // RF-123: 读取指纹先暂存，等到业务写（重置 / 角色 / 任务 / 手动战局上传）确认后再推进 logCursorRef。
        let pendingCursor: LogPollCursor | null = null;
        if (newestFolder) {
          const fingerprint = await peekSessionFingerprint(handle, newestFolder, historyCache);
          if (!isSyncActive()) {
            return { ok: false, hint: abort.signal.aborted ? "已取消同步。" : "" };
          }
          if (questLedgerEpochNow() !== syncEpoch) {
            return { ok: false, hint: "任务进度已清空，这次同步没有写回。" };
          }
          pendingCursor = { folder: newestFolder, fingerprint };
          if (newestParsed) {
            const stamp = logStampFromParsed(newestParsed, newestFileTimes);
            if (stamp != null) setLastLogAt(stamp);
            applyParsedMap(newestParsed);
            lastParsedRef.current = [{ parsed: newestParsed }];
          }
        }
        if (parsedTargets.length && isSyncActive()) {
          void syncPrestigeSignals(parsedTargets, session);
        }
        const prevDone = loadTaskDoneIds(mode);
        const prevStarted = loadTaskStartedIds(mode);
        const prevFailed = loadTaskFailedIds(mode);
        const base = plan.reset
          ? { done: [] as string[], started: [] as string[], failed: [] as string[] }
          : loadQuestBase();
        const cachedDones = queryClient.getQueryData<TarkovTaskDones>([TASK_DONES_QUERY_KEY, mode]);
        const serverCleared =
          loggedInRef.current && Array.isArray(cachedDones?.cleared)
            ? clearedMapFromServer(cachedDones.cleared)
            : null;
        const localCleared = loadTaskClearedDone(mode);
        const replayCleared = clearedMarksForReplay(
          plan.reset ? clearedDoneAfter(localCleared, fromAt) : localCleared,
          serverCleared == null
            ? null
            : plan.reset
              ? clearedDoneAfter(serverCleared, fromAt)
              : serverCleared,
          loadQuestClearedAt(mode),
        );
        const merged = mergeQuestProgressFromFolded(
          base.done,
          base.started,
          folded,
          questEvents,
          catalogRef.current,
          base.failed,
          // 账号上的逐条取消要认。缓存没带取消列表时改看本机，不用空列表代替。
          replayCleared,
        );
        let hint = "";
        if (plan.reset && plan.reason) {
          const committed = await commitQuestReset(mode, {
            profileId: plan.profileId,
            fromAt,
            reason: plan.reason,
            epoch: boundaryEpoch,
            done: merged.done,
            started: merged.started,
            failed: merged.failed,
            base: { done: prevDone, started: prevStarted, failed: prevFailed },
            isCurrent: () => isSyncActive() && questLedgerEpochNow() === syncEpoch,
          });
          if (!committed.ok) return { ok: false, hint: committed.hint };
          taskCommitted = true;
        } else {
          // 让账号记住当前角色：携带观察到的 epoch，失败时保留待重试状态并在后续同步按最新 epoch 重试。
          if (loggedInRef.current && boundary.profileId !== plan.profileId) {
            const savedProfile = await persistProfileId(
              mode,
              plan.profileId,
              boundaryEpoch,
              session,
            );
            if (!savedProfile.ok) {
              return { ok: false, hint: savedProfile.hint };
            }
          } else {
            saveQuestProfileId(mode, plan.profileId);
            pendingProfileRef.current.delete(mode);
          }
          if (!isSyncActive()) {
            return { ok: false, hint: abort.signal.aborted ? "已取消同步。" : "" };
          }
          if (questLedgerEpochNow() !== syncEpoch) {
            return { ok: false, hint: "任务进度已清空，这次同步没有写回。" };
          }
          commitQuestProgress(base, {
            done: merged.done,
            started: merged.started,
            failed: merged.failed,
            changed:
              !sameIdLists(base.done, merged.done) ||
              !sameIdLists(base.started, merged.started) ||
              !sameIdLists(base.failed, merged.failed),
          });
          taskCommitted = true;
        }
        const nextDone = loadTaskDoneIds(mode);
        const nextStarted = loadTaskStartedIds(mode);
        const nextFailed = loadTaskFailedIds(mode);
        hint = formatLiveLogBackfillHint(
          replayRows.length,
          "backfill",
          questProgressDelta(prevDone, prevStarted, nextDone, nextStarted, prevFailed, nextFailed),
          { questEvents, parsedQuests },
        );
        if (plan.reason === "prestige") {
          hint = `已从所选战局之后重新开始（${formatBeijing(plan.fromAt)}），更早的任务不再写回。${hint}`;
        } else if (plan.reason === "clear") {
          hint = `已按日志回填，没有把清空时刻当成新起点。${hint}`;
        }
        const rows = buildQuestLogSyncReview(reviewEvents, base, {
          catalog: catalogRef.current,
          items: catalogItemsRef.current,
          clearedDone: replayCleared,
        });
        const dropHint = formatQuestLogDropHint(reviewDrops);
        const review: QuestLogSyncReview | undefined =
          rows.length || dropHint ? { hint, rows, dropHint, drops: reviewDrops } : undefined;
        const importPlan = planRaidLogImportRows(endedRaidKeysRef.current, raidRows, {
          force: true,
        });
        let raidUpload: RaidLogUploadResult = NONE_RAID_UPLOAD;
        if (importPlan.rows.length) {
          raidBaselineEstablishedRef.current = true;
          if (isSyncActive()) {
            const meta = {
              source: opts?.duringTick ? ("live" as const) : ("manual" as const),
              dirHandle: handle,
              mode,
              fingerprint: pendingCursor?.fingerprint || "",
            };
            if (opts?.duringTick) {
              void submitRaids(importPlan.rows, session, undefined, undefined, meta);
            } else if (loggedInRef.current) {
              raidUpload = await submitRaids(
                importPlan.rows,
                session,
                undefined,
                abort.signal,
                meta,
              );
            }
          }
        } else if (isSyncActive()) {
          endedRaidKeysRef.current = importPlan.nextKeys;
          raidBaselineEstablishedRef.current = true;
        }
        const uploadConfirmed = raidUpload.status === "ok" || raidUpload.status === "none";
        if (pendingCursor && isSyncActive() && uploadConfirmed) {
          logCursorRef.current = pendingCursor;
        }
        if (!mountedRef.current || !session.isCurrent() || gameModeRef.current !== mode) {
          return { ok: false, hint: "", taskCommitted, raidUpload };
        }
        if (!uploadConfirmed) {
          const uploadHint = formatRaidLogUploadHint(raidUpload);
          const combinedHint = uploadHint ? `${hint}；${uploadHint}` : hint;
          const failureReview = review ? { ...review, hint: combinedHint } : undefined;
          if (failureReview && !opts?.quiet && mountedRef.current) setLogSyncReview(failureReview);
          return {
            ok: false,
            hint: combinedHint,
            review: failureReview,
            raidUpload,
            taskCommitted,
          };
        }
        const pruneHint = formatRaidLogPruneHint(raidUpload);
        const finalHint = pruneHint ? (hint ? `${hint}；${pruneHint}` : pruneHint) : hint;
        const finalReview = review && pruneHint ? { ...review, hint: finalHint } : review;
        if (finalReview && !opts?.quiet && isSyncActive()) setLogSyncReview(finalReview);
        return { ok: true, hint: finalHint, review: finalReview, raidUpload, taskCommitted };
      } catch (error) {
        if (isPickerAbort(error)) return { ok: false, hint: "", taskCommitted };
        const text = error instanceof Error && error.message ? error.message : "同步日志失败";
        return { ok: false, hint: text, taskCommitted };
      } finally {
        opts?.signal?.removeEventListener("abort", relayExternalAbort);
        if (syncAbortRef.current === abort) {
          syncAbortRef.current = null;
          if (mountedRef.current) {
            setLogSyncBusy(false);
            setLogSyncScan(null);
          }
        }
        if (ownsTickLock && syncRunIdRef.current === syncRunId) {
          logTickBusyRef.current = false;
        }
      }
    },
    [
      applyParsedMap,
      commitQuestProgress,
      commitQuestReset,
      ensureLogsHandle,
      loadQuestBase,
      loadQuestBoundary,
      persistProfileId,
      queryClient,
      submitRaids,
      syncPrestigeSignals,
    ],
  );
  syncLogsRef.current = syncLogs;

  const hasStoredShots = Boolean(shotHandle);
  const hasStoredLogs = Boolean(logRef.current) || Boolean(logLabel);
  const visible =
    supported &&
    (hasStoredShots || hasStoredLogs || shotPerm === "granted" || logPerm === "granted");

  const value = useMemo<TarkovLiveWatchValue>(
    () => ({
      supported,
      visible,
      shotPerm,
      logPerm,
      hasStoredShots,
      hasStoredLogs,
      shotLabel,
      logLabel,
      lastShotAt,
      lastLogAt,
      lastShotName,
      lastLogMapId,
      fix,
      shotBusy,
      logSyncBusy,
      logSyncScan,
      enableShots,
      resume,
      previewLogSessions,
      syncLogs,
      cancelLogSync,
      readQuestFloor,
      resolveRaidEndedAt,
      releaseQuestFloor,
    }),
    [
      cancelLogSync,
      enableShots,
      fix,
      hasStoredLogs,
      hasStoredShots,
      lastLogAt,
      lastShotAt,
      lastLogMapId,
      lastShotName,
      logLabel,
      logPerm,
      logSyncBusy,
      logSyncScan,
      previewLogSessions,
      readQuestFloor,
      releaseQuestFloor,
      resolveRaidEndedAt,
      resume,
      shotBusy,
      shotLabel,
      shotPerm,
      supported,
      syncLogs,
      visible,
    ],
  );

  const shotMeta = useMemo<TarkovLiveShotMeta>(
    () => ({
      supported,
      perm: shotPerm,
      hasStored: hasStoredShots,
      storedLabel: shotLabel,
      busy: shotBusy,
      enable: enableShots,
    }),
    [enableShots, hasStoredShots, shotBusy, shotLabel, shotPerm, supported],
  );

  const logSync = useMemo<TarkovLogSyncValue>(
    () => ({
      busy: logSyncBusy,
      scan: logSyncScan,
      previewLogSessions,
      syncLogs,
      cancelLogSync,
      readQuestFloor,
      resolveRaidEndedAt,
      releaseQuestFloor,
    }),
    [
      cancelLogSync,
      logSyncBusy,
      logSyncScan,
      previewLogSessions,
      readQuestFloor,
      releaseQuestFloor,
      resolveRaidEndedAt,
      syncLogs,
    ],
  );

  return (
    <TarkovLiveWatchContext.Provider value={value}>
      <TarkovLogSyncContext.Provider value={logSync}>
        <TarkovLiveShotMetaContext.Provider value={shotMeta}>
          <TarkovLiveLogMapContext.Provider value={lastLogMapId}>
            <TarkovLiveLogPhaseContext.Provider value={lastLogPhase}>
              <TarkovLiveFixContext.Provider value={fix}>
                {children}
                <TarkovLogSyncReviewModal
                  open={Boolean(logSyncReview)}
                  review={logSyncReview}
                  onClose={() => setLogSyncReview(null)}
                />
              </TarkovLiveFixContext.Provider>
            </TarkovLiveLogPhaseContext.Provider>
          </TarkovLiveLogMapContext.Provider>
        </TarkovLiveShotMetaContext.Provider>
      </TarkovLogSyncContext.Provider>
    </TarkovLiveWatchContext.Provider>
  );
}
