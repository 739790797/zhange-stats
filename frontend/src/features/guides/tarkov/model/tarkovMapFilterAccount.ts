import { useAuthStore } from "@/features/auth/model/authStore";
import { apiError } from "@/shared/api/apiError";
import {
  fetchTarkovMapFilters,
  saveTarkovMapFilters,
} from "@/features/guides/tarkov/api/guidesApi";
import {
  hasStoredTarkovMapViewerPrefs,
  loadTarkovMapViewerPrefs,
  parseTarkovMapViewerPrefs,
  type TarkovMapViewerPrefs,
} from "@/features/guides/tarkov/model/tarkovMapViewerPrefs";
import {
  getTarkovProgressSession,
  onTarkovProgressOwnerReset,
  type TarkovProgressSession,
} from "@/features/guides/tarkov/model/tarkovProgressOwner";

export type TarkovMapFilterSyncPhase = "idle" | "pending" | "saving" | "saved" | "error";

export type TarkovMapFilterSyncState = {
  phase: TarkovMapFilterSyncPhase;
  error: string | null;
  updatedAt: string | null;
  lastConfirmedPrefs: TarkovMapViewerPrefs | null;
};

type SyncContext = {
  userId: number;
  session: TarkovProgressSession;
  epoch: number;
};

const PUSH_DEBOUNCE_MS = 400;
const SAVED_CLEAR_MS = 2000;

let epoch = 0;
let writeSeq = 0;
let activeUserId: number | null = null;
let pushTimer = 0;
let savedClearTimer = 0;
let pending: TarkovMapViewerPrefs | null = null;
let inFlight: Promise<void> | null = null;
let failedPrefs: TarkovMapViewerPrefs | null = null;
let dirty = false;
let syncState: TarkovMapFilterSyncState = {
  phase: "idle",
  error: null,
  updatedAt: null,
  lastConfirmedPrefs: null,
};
const listeners = new Set<() => void>();

function clonePrefs(prefs: TarkovMapViewerPrefs): TarkovMapViewerPrefs {
  return parseTarkovMapViewerPrefs(JSON.stringify(prefs));
}

function emitSyncState(next: TarkovMapFilterSyncState) {
  syncState = next;
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      /* 单个监听器异常不影响其它订阅 */
    }
  });
}

function clearPushTimer() {
  if (pushTimer) {
    window.clearTimeout(pushTimer);
    pushTimer = 0;
  }
}

function clearSavedTimer() {
  if (savedClearTimer) {
    window.clearTimeout(savedClearTimer);
    savedClearTimer = 0;
  }
}

function scheduleSavedClear(targetEpoch: number) {
  clearSavedTimer();
  savedClearTimer = window.setTimeout(() => {
    savedClearTimer = 0;
    if (epoch !== targetEpoch || syncState.phase !== "saved") return;
    emitSyncState({ ...syncState, phase: "idle", error: null });
  }, SAVED_CLEAR_MS);
}

function captureContext(): SyncContext | null {
  const userId = useAuthStore.getState().user?.id ?? null;
  if (userId === null) return null;
  const session = getTarkovProgressSession();
  if (!session.isCurrent()) return null;
  return { userId, session, epoch };
}

function isContextCurrent(ctx: SyncContext): boolean {
  const currentUserId = useAuthStore.getState().user?.id ?? null;
  return currentUserId === ctx.userId && ctx.session.isCurrent() && ctx.epoch === epoch;
}

function ensureAccountEpoch(userId: number): SyncContext | null {
  if (activeUserId !== null && activeUserId !== userId) {
    cancelAccountMapFilters();
  }
  const ctx = captureContext();
  if (!ctx || ctx.userId !== userId) return null;
  activeUserId = userId;
  return ctx;
}

function hasUnsyncedDraft(): boolean {
  return Boolean(pending || inFlight || failedPrefs || dirty);
}

export function getAccountMapFilterSyncState(): TarkovMapFilterSyncState {
  return syncState;
}

export function subscribeAccountMapFilterSync(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 账号切换或登出时立即取消防抖中的筛选上传，并使在途读写失效，防止污染下一账号。 */
export function cancelAccountMapFilters() {
  epoch += 1;
  clearPushTimer();
  clearSavedTimer();
  pending = null;
  inFlight = null;
  failedPrefs = null;
  dirty = false;
  activeUserId = null;
  emitSyncState({
    phase: "idle",
    error: null,
    updatedAt: null,
    lastConfirmedPrefs: null,
  });
}

onTarkovProgressOwnerReset(cancelAccountMapFilters);

function runPut(ctx: SyncContext, body: TarkovMapViewerPrefs): Promise<void> {
  if (!isContextCurrent(ctx)) return Promise.resolve();
  clearSavedTimer();
  const seq = ++writeSeq;
  emitSyncState({ ...syncState, phase: "saving", error: null });

  const task = saveTarkovMapFilters(body)
    .then((row) => {
      if (!isContextCurrent(ctx) || seq !== writeSeq) return;
      const confirmed =
        row && row.prefs ? parseTarkovMapViewerPrefs(JSON.stringify(row.prefs)) : clonePrefs(body);
      const updatedAt = row?.updated_at ?? syncState.updatedAt;
      failedPrefs = null;
      inFlight = null;
      if (pending) {
        const next = pending;
        pending = null;
        emitSyncState({
          ...syncState,
          phase: "saving",
          error: null,
          updatedAt,
          lastConfirmedPrefs: confirmed,
        });
        void runPut(ctx, next);
        return;
      }
      dirty = false;
      emitSyncState({
        phase: "saved",
        error: null,
        updatedAt,
        lastConfirmedPrefs: confirmed,
      });
      scheduleSavedClear(ctx.epoch);
    })
    .catch((err) => {
      if (!isContextCurrent(ctx) || seq !== writeSeq) return;
      inFlight = null;
      if (pending) {
        const next = pending;
        pending = null;
        void runPut(ctx, next);
        return;
      }
      failedPrefs = clonePrefs(body);
      dirty = true;
      emitSyncState({
        ...syncState,
        phase: "error",
        error: apiError(err, "地图筛选保存失败"),
      });
    });

  inFlight = task;
  return task;
}

/** 立即冲刷待上传的筛选快照；若已有在途 PUT，则在完成后自动合并发送最新快照。 */
export function flushAccountMapFilters(): Promise<void> {
  clearPushTimer();
  const ctx = captureContext();
  if (!ctx) {
    cancelAccountMapFilters();
    return Promise.resolve();
  }
  if (activeUserId !== null && activeUserId !== ctx.userId) {
    cancelAccountMapFilters();
    return Promise.resolve();
  }
  activeUserId = ctx.userId;
  if (inFlight) return inFlight;
  const body = pending;
  pending = null;
  if (!body) return Promise.resolve();
  return runPut(ctx, body);
}

/** 重试失败或待保存的筛选快照。 */
export function retryAccountMapFilters(): Promise<void> {
  const ctx = captureContext();
  if (!ctx) {
    cancelAccountMapFilters();
    return Promise.resolve();
  }
  const target =
    pending ?? failedPrefs ?? (hasStoredTarkovMapViewerPrefs() ? loadTarkovMapViewerPrefs() : null);
  if (!target) return Promise.resolve();
  if (activeUserId !== null && activeUserId !== ctx.userId) {
    cancelAccountMapFilters();
  }
  const currentCtx = ensureAccountEpoch(ctx.userId);
  if (!currentCtx) return Promise.resolve();
  clearPushTimer();
  clearSavedTimer();
  pending = clonePrefs(target);
  failedPrefs = null;
  dirty = true;
  if (inFlight) {
    emitSyncState({ ...syncState, phase: "saving", error: null });
    return inFlight;
  }
  const body = pending;
  pending = null;
  return runPut(currentCtx, body);
}

/** 账号上已有记录就用账号的；还没有、本机有，就把本机这份走单在途队列上传。用户已改过或有未确认草稿则保护草稿。 */
export async function pullAccountMapFilters(
  edited: () => boolean,
): Promise<TarkovMapViewerPrefs | null> {
  const initialUserId = useAuthStore.getState().user?.id ?? null;
  if (initialUserId === null) return null;
  const ctx = ensureAccountEpoch(initialUserId);
  if (!ctx) return null;
  try {
    const row = await fetchTarkovMapFilters();
    if (!isContextCurrent(ctx) || edited() || hasUnsyncedDraft()) return null;
    if (row.saved && row.prefs) {
      const confirmed = parseTarkovMapViewerPrefs(JSON.stringify(row.prefs));
      emitSyncState({
        phase: "idle",
        error: null,
        updatedAt: row.updated_at ?? null,
        lastConfirmedPrefs: confirmed,
      });
      return confirmed;
    }
    if (
      !edited() &&
      !hasUnsyncedDraft() &&
      isContextCurrent(ctx) &&
      hasStoredTarkovMapViewerPrefs()
    ) {
      const local = clonePrefs(loadTarkovMapViewerPrefs());
      dirty = true;
      if (inFlight) {
        pending = local;
        await inFlight;
      } else {
        await runPut(ctx, local);
      }
    }
  } catch {
    /* 未登录或网络失败时继续用本机记录 */
  }
  return null;
}

export function scheduleAccountMapFilters(prefs: TarkovMapViewerPrefs) {
  const userId = useAuthStore.getState().user?.id ?? null;
  if (userId === null) return;
  const ctx = ensureAccountEpoch(userId);
  if (!ctx) return;
  clearSavedTimer();
  pending = clonePrefs(prefs);
  failedPrefs = null;
  dirty = true;
  if (!inFlight) {
    emitSyncState({ ...syncState, phase: "pending", error: null });
  }
  clearPushTimer();
  pushTimer = window.setTimeout(() => {
    pushTimer = 0;
    if (!isContextCurrent(ctx)) return;
    void flushAccountMapFilters();
  }, PUSH_DEBOUNCE_MS);
}
