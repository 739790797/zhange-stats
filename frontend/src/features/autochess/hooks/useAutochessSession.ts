import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { App } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/features/auth/model/authStore";
import { apiError, apiStatus } from "@/shared/api/apiError";
import {
  fetchActiveAutochessRun,
  finishAutochessRun,
  matchAutochessOpponent,
  saveAutochessRunState,
  startAutochessRun,
} from "../api/autochessApi";
import { calculateScoreBreakdown } from "../data/economy";
import { createCombatSimulation } from "../engine/combat";
import { getCurrentMapNode, isCombatMapNode } from "../engine/mapGenerator";
import { computeTeamPowerRating, createNewRun, isPrepManagementPhase } from "../engine/runManager";
import type { RunState } from "../engine/types";
import { createAutochessRateQueue, createAutochessSaveQueue } from "../model/autochessRequestQueue";
import {
  battleInput,
  lockFromResponse,
  offlineLock,
  clearRunBackup,
  nextRevision,
  readBackupRecord,
  readCombatContext,
  resumeRun,
  type SaveProgress,
  saveBody,
  teamSnapshot,
  writeBackup,
} from "../model/runSnapshot";

const PREP_SAVE_DEBOUNCE_MS = 1200;
const PHASE_SAVE_SETTLE_MS = 300;

/** Mounted with key=owner. Do not let a late save, lock or finish cross a user/run boundary. */
export function useAutochessSession(owner: number) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [run, update] = useState<RunState | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [canPractice, setCanPractice] = useState(false);
  const [matching, setMatching] = useState(false);
  const [lockError, setLockError] = useState("");
  const [lockAttempt, retryLock] = useState(0);
  const [finishing, setFinishing] = useState(false);
  const [serverScore, setServerScore] = useState<number | null>(null);
  const [settlementConflict, setSettlementConflict] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saveQueued, setSaveQueued] = useState(false);
  const [matchWaitSec, setMatchWaitSec] = useState<number | null>(null);
  const [saveAttempt, retrySave] = useState(0);
  const [finishAttempt, retryFinish] = useState(0);
  const request = useRef<AbortController | null>(null);
  const starting = useRef(false);
  const progress = useRef<SaveProgress>({ base: null, dirty: false });
  const latest = useRef<RunState | null>(null);
  const confirmed = useRef<RunState | null>(null);
  const conflicted = useRef(false);
  const backedUpRef = useRef(true);
  const manualSaveRetryRef = useRef(false);
  const startQueueRef = useRef<ReturnType<typeof createAutochessRateQueue> | null>(null);
  if (!startQueueRef.current) startQueueRef.current = createAutochessRateQueue();
  const matchQueueRef = useRef<ReturnType<typeof createAutochessRateQueue> | null>(null);
  if (!matchQueueRef.current) matchQueueRef.current = createAutochessRateQueue();
  const finishQueueRef = useRef<ReturnType<typeof createAutochessRateQueue> | null>(null);
  if (!finishQueueRef.current) finishQueueRef.current = createAutochessRateQueue();
  const saveHandlersRef = useRef<{
    flushLatest: (signal: AbortSignal) => Promise<"saved" | "skipped">;
    onQueuedChange: (queued: boolean) => void;
    onError: (error: unknown) => void;
  }>({
    flushLatest: async () => "skipped",
    onQueuedChange: () => {},
    onError: () => {},
  });
  const saveQueueRef = useRef<ReturnType<typeof createAutochessSaveQueue> | null>(null);
  if (!saveQueueRef.current) {
    saveQueueRef.current = createAutochessSaveQueue({
      flushLatest: (signal) => saveHandlersRef.current.flushLatest(signal),
      onQueuedChange: (queued) => saveHandlersRef.current.onQueuedChange(queued),
      onError: (err) => saveHandlersRef.current.onError(err),
    });
  }
  const live = useCallback(
    (signal: AbortSignal) => !signal.aborted && useAuthStore.getState().user?.id === owner,
    [owner],
  );

  const setRun = useCallback((value: RunState) => {
    if (!starting.current) update(value);
  }, []);

  const openRun = useCallback(
    async (fresh: boolean, serverOnly = false) => {
      request.current?.abort();
      saveQueueRef.current?.resetSession();
      const { signal } = (request.current = new AbortController());
      progress.current = { base: null, dirty: false };
      confirmed.current = null;
      latest.current = null;
      conflicted.current = false;
      starting.current = false;
      backedUpRef.current = true;
      manualSaveRetryRef.current = false;
      setMatching(false);
      setFinishing(false);
      setSettlementConflict("");
      setSaveError("");
      setSaveQueued(false);
      setMatchWaitSec(null);
      setInitializing(true);
      setLoadError("");
      setCanPractice(false);
      setServerScore(null);
      setLockError("");
      update(null);
      if (!fresh) {
        try {
          const { run: active } = await fetchActiveAutochessRun(signal);
          if (!live(signal)) return;
          const restored = resumeRun(
            active,
            serverOnly ? null : readBackupRecord(owner, active?.run_id),
          );
          if (restored) {
            progress.current = restored.progress ?? { base: null, dirty: false };
            if (!progress.current.dirty) confirmed.current = restored.run;
            update(restored.run);
            setInitializing(false);
            return;
          }
          if (active) {
            setLoadError("当前存档暂时无法读取，未覆盖原对局。");
            setInitializing(false);
            return;
          }
        } catch (err) {
          if (!live(signal)) return;
          const status = apiStatus(err);
          const local = !serverOnly && (!status || status >= 500) ? readBackupRecord(owner) : null;
          if (local) {
            progress.current = local.progress ?? { base: null, dirty: true };
            update(local.run);
          } else {
            setCanPractice(!status || status >= 500);
            setLoadError(apiError(err, "无法确认是否有未完成的对局，请重试。"));
          }
          setInitializing(false);
          return;
        }
      }
      const localRun = createNewRun(Math.floor(Math.random() * 2_000_000_000) + 1);
      try {
        const created = await startQueueRef.current!.enqueue(
          (s) =>
            startAutochessRun(
              { initial_state: { ...localRun }, abandon_previous: fresh, resume_if_active: !fresh },
              s,
            ),
          { signal },
        );
        if (live(signal)) {
          // Another tab can create a run between GET /active and POST /runs.
          const current = resumeRun(created, null);
          if (!current) {
            setLoadError("当前存档暂时无法读取，未覆盖原对局。");
            return;
          }
          progress.current.base = created.revision ?? null;
          confirmed.current = current.run;
          update(current.run);
        }
      } catch (err) {
        if (!live(signal)) return;
        const status = apiStatus(err);
        if (status && status < 500) setLoadError(apiError(err, "暂时无法开局"));
        else {
          message.warning(`无法同步开局存档（离线试玩）：${apiError(err, "开局失败")}`);
          update(localRun);
        }
      } finally {
        if (live(signal)) setInitializing(false);
      }
    },
    [live, message, owner],
  );

  useEffect(() => {
    const saveQueue = saveQueueRef.current;
    void openRun(false);
    return () => {
      request.current?.abort();
      saveQueue?.resetSession();
    };
  }, [openRun]);

  // The dependencies deliberately omit board, traits, shop and cloning churn of currentMap.
  const currentNode = run ? getCurrentMapNode(run.currentMap) : undefined;
  const currentNodeId = currentNode?.id;
  const nodeKind = currentNode?.kind;
  const battleNumber = run?.battlesFought ?? run?.round;
  const stepNumber = run?.totalSteps ?? run?.round;
  const act = run?.act;
  const stage = run?.stage;
  const stepInMap = run?.stepInMap;
  const currentMapRef = useRef(run?.currentMap);
  currentMapRef.current = run?.currentMap;
  const runId = run?.runId;
  const power = run?.entryPower;
  const isCombatNode = !nodeKind || isCombatMapNode(nodeKind);
  const needsLock = run?.phase === "prep" && !run.roundLock && isCombatNode;
  useEffect(() => {
    const signal = request.current?.signal;
    const mapSnapshot = currentMapRef.current;
    if (
      !signal ||
      !needsLock ||
      !battleNumber ||
      !stepNumber ||
      !currentNodeId ||
      !mapSnapshot ||
      power === undefined
    )
      return;
    let cancelled = false;
    const effectController = new AbortController();
    const forwardAbort = () => effectController.abort();
    signal.addEventListener("abort", forwardAbort, { once: true });
    setLockError("");
    if (!runId) {
      update((prev) => (prev ? { ...prev, roundLock: offlineLock(prev) } : prev));
      return () => {
        cancelled = true;
        signal.removeEventListener("abort", forwardAbort);
        effectController.abort();
      };
    }
    matchQueueRef
      .current!.enqueue(
        (s) =>
          matchAutochessOpponent(
            {
              action: "lock",
              run_id: runId,
              round_num: battleNumber,
              node_kind: nodeKind,
              pool_version: 2,
              power_rating: power,
            },
            s,
          ),
        {
          signal: effectController.signal,
          onWait: (waitSec) => {
            if (!cancelled && live(signal)) setMatchWaitSec(waitSec);
          },
        },
      )
      .then((res) => {
        if (cancelled || !live(signal)) return;
        const lock = lockFromResponse(res, {
          act: act ?? 1,
          stage: stage ?? act ?? 1,
          stepInMap: stepInMap ?? 1,
          totalSteps: stepNumber,
          battlesFought: battleNumber,
          currentMap: latest.current?.currentMap ?? mapSnapshot,
          round: stepNumber,
        });
        update((prev) =>
          prev &&
          (prev.battlesFought ?? prev.round) === battleNumber &&
          (prev.totalSteps ?? prev.round) === stepNumber &&
          prev.runId === runId
            ? { ...prev, roundLock: lock }
            : prev,
        );
      })
      .catch((err) => {
        if (cancelled || !live(signal)) return;
        if (apiStatus(err) === 409 || apiStatus(err) === 404) {
          conflicted.current = true;
          setLoadError(apiError(err, "对局已变化，请重新加载"));
        } else setLockError(apiError(err, "无法取得本轮对手"));
      });
    return () => {
      cancelled = true;
      signal.removeEventListener("abort", forwardAbort);
      effectController.abort();
    };
  }, [
    needsLock,
    runId,
    battleNumber,
    stepNumber,
    currentNodeId,
    nodeKind,
    act,
    stage,
    stepInMap,
    power,
    lockAttempt,
    live,
  ]);

  // A lost PUT response does not tell us whether the server committed it. Only adopt
  // our own in-flight revision, never the revision of a competing tab.
  const reconcileSave = useCallback(async (id: string, signal: AbortSignal) => {
    const sync = progress.current;
    if (!sync.pending) return;
    const { run: active } = await fetchActiveAutochessRun(signal);
    if (active?.run_id === id && active.revision === sync.pending) sync.base = sync.pending;
    sync.pending = undefined;
  }, []);

  saveHandlersRef.current = {
    flushLatest: async (signal: AbortSignal) => {
      const target = latest.current;
      const sync = progress.current;
      if (
        !target ||
        !target.runId ||
        !live(signal) ||
        conflicted.current ||
        target === confirmed.current ||
        target.phase === "battle" ||
        target.phase === "game_over"
      ) {
        return "skipped";
      }
      const id = target.runId;
      await reconcileSave(id, signal);
      if (!live(signal) || conflicted.current) return "skipped";
      const snapshot = latest.current;
      if (
        !snapshot ||
        snapshot.runId !== id ||
        snapshot === confirmed.current ||
        snapshot.phase === "battle" ||
        snapshot.phase === "game_over"
      ) {
        return "skipped";
      }
      const revision = nextRevision();
      sync.pending = revision;
      writeBackup(owner, snapshot, sync);
      await saveAutochessRunState(id, saveBody(snapshot, sync.base, revision), signal);
      if (!live(signal)) return "skipped";
      sync.base = revision;
      sync.pending = undefined;
      setSaveError("");
      if (latest.current === snapshot) {
        sync.dirty = false;
        const saved = snapshot.pendingResults.length
          ? { ...snapshot, pendingResults: [] }
          : snapshot;
        confirmed.current = saved;
        if (saved !== snapshot) update((prev) => (prev === snapshot ? saved : prev));
        writeBackup(owner, saved, sync);
      } else if (latest.current) {
        // A newer local edit made while this request was in flight is still dirty.
        writeBackup(owner, latest.current, sync);
      }
      return "saved";
    },
    onQueuedChange: (queued) => {
      setSaveQueued(queued);
      if (queued) setSaveError("");
    },
    onError: (err) => {
      const signal = request.current?.signal;
      if (!signal || !live(signal)) return;
      const status = apiStatus(err);
      if (status === 404 || status === 409) {
        conflicted.current = true;
        setLoadError(apiError(err, "对局已变化，请重新加载"));
      } else {
        setSaveError(apiError(err, "存档同步失败"));
        message.warning(
          backedUpRef.current
            ? "存档未同步，已在本机保留，请重试同步。"
            : "未能备份或同步存档，请勿刷新，重试同步。",
        );
      }
    },
  };

  // Flush the local journal before paint. Network writes coalesce & automatically queue on 429.
  useLayoutEffect(() => {
    const signal = request.current?.signal;
    if (!run || !signal || !live(signal) || initializing || conflicted.current) return;
    latest.current = run;
    if (run.phase === "game_over" && serverScore !== null) {
      saveQueueRef.current?.cancelPending();
      clearRunBackup(owner, run.runId);
      return;
    }
    const sync = progress.current;
    sync.dirty = run !== confirmed.current;
    const backedUp = writeBackup(owner, run, sync);
    backedUpRef.current = backedUp;
    const id = run.runId;
    if (!id || !sync.dirty || run.phase === "battle" || run.phase === "game_over") {
      if (!sync.dirty || run.phase === "battle" || run.phase === "game_over") {
        saveQueueRef.current?.cancelPending();
      }
      return;
    }
    const manualRetry = manualSaveRetryRef.current;
    manualSaveRetryRef.current = false;
    const delayMs =
      manualRetry || !backedUp
        ? 0
        : !isPrepManagementPhase(run.phase) || run.pendingResults.length > 0
          ? PHASE_SAVE_SETTLE_MS
          : PREP_SAVE_DEBOUNCE_MS;
    saveQueueRef.current?.schedule(delayMs, signal, { resetRetries: manualRetry });
  }, [run, serverScore, initializing, owner, live, saveAttempt]);

  const startBattle = async () => {
    const signal = request.current?.signal;
    const battleNode = run ? getCurrentMapNode(run.currentMap) : undefined;
    if (
      !signal ||
      !live(signal) ||
      !run?.roundLock ||
      run.phase !== "prep" ||
      (battleNode && !isCombatMapNode(battleNode.kind)) ||
      starting.current ||
      !run.board.length
    )
      return;
    starting.current = true;
    setMatching(true);
    const battle: RunState = { ...run, phase: "battle" };
    let battleCommitted = false;
    try {
      if (run.runId) {
        await saveQueueRef.current?.pauseForCommit();
        if (!live(signal) || conflicted.current) return;
        await reconcileSave(run.runId, signal);
        if (!live(signal)) return;
        const revision = nextRevision();
        const team = teamSnapshot(run);
        const res = await matchQueueRef.current!.enqueue(
          (s) =>
            matchAutochessOpponent(
              {
                action: "start",
                run_id: run.runId!,
                round_num: run.battlesFought ?? run.round,
                node_kind: battleNode?.kind,
                pool_version: 2,
                power_rating: computeTeamPowerRating(
                  run.board,
                  team.items,
                  readCombatContext(team.combat_context),
                ),
                ...team,
                battle_save: saveBody(battle, progress.current.base, revision),
              },
              s,
            ),
          {
            signal,
            onWait: (waitSec) => {
              if (live(signal)) setMatchWaitSec(waitSec);
            },
          },
        );
        if (!live(signal)) return;
        if (
          res.seed !== run.roundLock.seed ||
          (res.snapshot_id ?? null) !== (run.roundLock.opponent.snapshotId ?? null)
        ) {
          setLoadError("本局状态已变化，请重新加载固定对手。");
          return;
        }
        progress.current = { base: revision, dirty: false };
        confirmed.current = battle;
        setSaveError("");
        saveQueueRef.current?.markCommitted();
        battle.pendingResults = [];
        battleCommitted = true;
      } else {
        battleCommitted = true;
      }
      update(battle);
    } catch (err) {
      if (live(signal)) {
        // The server may have committed the start before a lost response. Reload that checkpoint instead of republishing a changed team.
        if (apiStatus(err) === 409 || apiStatus(err) === 404) {
          conflicted.current = true;
          setLoadError(apiError(err, "请重新加载对局"));
        } else message.warning(`未能确认开战，已保留阵容，请重试：${apiError(err, "网络异常")}`);
      }
    } finally {
      if (live(signal)) {
        starting.current = false;
        setMatching(false);
        setMatchWaitSec(null);
        if (run.runId) {
          saveQueueRef.current?.resumeAfterCommit(
            !battleCommitted && progress.current.dirty && !conflicted.current
              ? PHASE_SAVE_SETTLE_MS
              : null,
            signal,
          );
        }
      }
    }
  };

  const activeBattle = useMemo(() => {
    if (run?.phase !== "battle" || !run.roundLock) return null;
    const { opponent, seed } = run.roundLock;
    return { opponent, simulation: createCombatSimulation(battleInput(run, opponent, seed)) };
  }, [run]);

  useEffect(() => {
    const signal = request.current?.signal;
    if (!signal || run?.phase !== "game_over" || serverScore !== null || initializing) return;
    let cancelled = false;
    const id = run.runId;
    if (!id) {
      setServerScore(
        calculateScoreBreakdown({
          cleared: run.cleared,
          roundReached: Math.max(run.totalSteps ?? 0, run.round),
          hpRemaining: run.hp,
          act: run.act,
        }).total,
      );
      return;
    }
    setFinishing(true);
    const effectController = new AbortController();
    const forwardAbort = () => effectController.abort();
    signal.addEventListener("abort", forwardAbort, { once: true });
    void (async () => {
      try {
        await saveQueueRef.current?.pauseForCommit();
        if (cancelled || !live(signal) || conflicted.current) return;
        await reconcileSave(id, effectController.signal);
        if (cancelled || !live(signal)) return;
        const team = teamSnapshot(run);
        const res = await finishQueueRef.current!.enqueue(
          (s) =>
            finishAutochessRun(
              id,
              {
                expected_revision: progress.current.base,
                round_reached: Math.max(run.totalSteps ?? 0, run.round),
                hp_remaining: run.hp,
                cleared: run.cleared,
                is_endless: run.isEndless,
                act: run.act ?? run.stage ?? 1,
                final_board: team.board,
                final_items: team.items,
                final_context: {
                  ...(run.hp === 0 || !run.isEndless
                    ? (run.lastCombatContext ?? team.combat_context)
                    : team.combat_context),
                  gold: Math.max(
                    0,
                    Math.round(
                      (run.hp === 0 || !run.isEndless
                        ? (run.lastCombatContext?.gold ?? team.combat_context.gold)
                        : team.combat_context.gold) ?? 0,
                    ),
                  ),
                },
                round_results: run.pendingResults,
              },
              s,
            ),
          { signal: effectController.signal },
        );
        if (cancelled || !live(signal)) return;
        saveQueueRef.current?.markCommitted();
        setServerScore(res.score);
        clearRunBackup(owner, id);
        void queryClient.invalidateQueries({ queryKey: ["autochess", "leaderboard"] });
      } catch (err) {
        if (cancelled || !live(signal)) return;
        const status = apiStatus(err);
        if (status === 404 || status === 409) {
          setSettlementConflict(apiError(err, "该对局已失效或已在其他设备推进"));
        } else {
          message.error(`结算未提交，已保留本局：${apiError(err, "提交失败")}`);
        }
      } finally {
        if (!cancelled && live(signal)) setFinishing(false);
      }
    })();
    return () => {
      cancelled = true;
      signal.removeEventListener("abort", forwardAbort);
      effectController.abort();
    };
  }, [
    run,
    finishAttempt,
    serverScore,
    initializing,
    live,
    owner,
    message,
    queryClient,
    reconcileSave,
  ]);

  return {
    practice: canPractice
      ? () => {
          setLoadError("");
          setCanPractice(false);
          update(createNewRun(Math.floor(Math.random() * 2_000_000_000) + 1));
        }
      : null,
    run,
    setRun,
    initializing,
    loadError,
    reload: () => openRun(false, conflicted.current),
    startFresh: () => openRun(true),
    matching,
    matchWaitSec,
    lockError,
    retryOpponent: () => retryLock((n) => n + 1),
    startBattle,
    activeBattle,
    finishing,
    serverScore,
    saveError,
    saveQueued,
    retrySave: () => {
      manualSaveRetryRef.current = true;
      retrySave((n) => n + 1);
    },
    settlementConflict,
    discardSettlement: () => {
      if (!settlementConflict || !run?.runId || finishing) return;
      clearRunBackup(owner, run.runId);
      void openRun(false, true);
    },
    retrySettlement: () => retryFinish((n) => n + 1),
  };
}
