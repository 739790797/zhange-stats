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
import { computeTeamPowerRating, createNewRun } from "../engine/runManager";
import type { RunState } from "../engine/types";
import {
  battleInput,
  lockFromResponse,
  offlineLock,
  clearRunBackup,
  nextRevision,
  readBackupRecord,
  resumeRun,
  type SaveProgress,
  saveBody,
  teamSnapshot,
  writeBackup,
} from "../model/runSnapshot";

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
  const [saveAttempt, retrySave] = useState(0);
  const [finishAttempt, retryFinish] = useState(0);
  const request = useRef<AbortController | null>(null);
  const saveQueue = useRef(Promise.resolve());
  const saveTimer = useRef<number>();
  const starting = useRef(false);
  const progress = useRef<SaveProgress>({ base: null, dirty: false });
  const latest = useRef<RunState | null>(null);
  const confirmed = useRef<RunState | null>(null);
  const conflicted = useRef(false);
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
      const { signal } = (request.current = new AbortController());
      window.clearTimeout(saveTimer.current);
      progress.current = { base: null, dirty: false };
      confirmed.current = null;
      latest.current = null;
      conflicted.current = false;
      starting.current = false;
      setMatching(false);
      setFinishing(false);
      setSettlementConflict("");
      setSaveError("");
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
        const created = await startAutochessRun(
          { initial_state: { ...localRun }, abandon_previous: fresh, resume_if_active: !fresh },
          signal,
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
    void openRun(false);
    return () => {
      request.current?.abort();
      window.clearTimeout(saveTimer.current);
    };
  }, [openRun]);

  // The dependencies deliberately omit board, traits and shop. Only the entry rating is used.
  const number = run?.round,
    runId = run?.runId,
    power = run?.entryPower;
  const needsLock = run?.phase === "prep" && !run.roundLock;
  useEffect(() => {
    const signal = request.current?.signal;
    if (!signal || !needsLock || !number || power === undefined) return;
    let cancelled = false;
    setLockError("");
    if (!runId) {
      update((prev) => (prev ? { ...prev, roundLock: offlineLock(prev) } : prev));
      return;
    }
    matchAutochessOpponent(
      { action: "lock", run_id: runId, round_num: number, power_rating: power },
      signal,
    )
      .then((res) => {
        if (cancelled || !live(signal)) return;
        const lock = lockFromResponse(res);
        update((prev) =>
          prev?.round === number && prev.runId === runId ? { ...prev, roundLock: lock } : prev,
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
    };
  }, [needsLock, runId, number, power, lockAttempt, live]);

  // A lost PUT response does not tell us whether the server committed it. Only adopt
  // our own in-flight revision, never the revision of a competing tab.
  const reconcileSave = useCallback(async (id: string, signal: AbortSignal) => {
    const sync = progress.current;
    if (!sync.pending) return;
    const { run: active } = await fetchActiveAutochessRun(signal);
    if (active?.run_id === id && active.revision === sync.pending) sync.base = sync.pending;
    sync.pending = undefined;
  }, []);

  // Flush the local journal before paint. Only network writes are debounced.
  useLayoutEffect(() => {
    const signal = request.current?.signal;
    if (!run || !signal || !live(signal) || initializing || conflicted.current) return;
    latest.current = run;
    if (run.phase === "game_over" && serverScore !== null) {
      clearRunBackup(owner, run.runId);
      return;
    }
    const sync = progress.current;
    sync.dirty = run !== confirmed.current;
    const backedUp = writeBackup(owner, run, sync);
    const id = run.runId;
    if (!id || !sync.dirty || run.phase === "battle" || run.phase === "game_over") return;
    const save = () => {
      saveQueue.current = saveQueue.current
        .then(async () => {
          if (!live(signal) || conflicted.current || latest.current !== run) return;
          await reconcileSave(id, signal);
          if (!live(signal) || latest.current !== run) return;
          const revision = nextRevision();
          sync.pending = revision;
          writeBackup(owner, run, sync);
          await saveAutochessRunState(id, saveBody(run, sync.base, revision), signal);
          if (!live(signal)) return;
          sync.base = revision;
          sync.pending = undefined;
          setSaveError("");
          if (latest.current === run) {
            sync.dirty = false;
            const saved = run.pendingResults.length ? { ...run, pendingResults: [] } : run;
            confirmed.current = saved;
            if (saved !== run) update((prev) => (prev === run ? saved : prev));
            writeBackup(owner, saved, sync);
          } else if (latest.current) {
            // A newer local edit made while this request was in flight is still dirty.
            writeBackup(owner, latest.current, sync);
          }
        })
        .catch((err) => {
          if (!live(signal)) return;
          const status = apiStatus(err);
          if (status === 404 || status === 409) {
            conflicted.current = true;
            setLoadError(apiError(err, "对局已变化，请重新加载"));
          } else {
            setSaveError(apiError(err, "存档同步失败"));
            message.warning(
              backedUp
                ? "存档未同步，已在本机保留，请重试同步。"
                : "未能备份或同步存档，请勿刷新，重试同步。",
            );
          }
        });
    };
    saveTimer.current = window.setTimeout(
      save,
      !backedUp || run.pendingResults.length || run.phase !== "prep" ? 0 : 600,
    );
    return () => window.clearTimeout(saveTimer.current);
  }, [run, serverScore, initializing, owner, live, reconcileSave, message, saveAttempt]);

  const startBattle = async () => {
    const signal = request.current?.signal;
    if (
      !signal ||
      !live(signal) ||
      !run?.roundLock ||
      run.phase !== "prep" ||
      starting.current ||
      !run.board.length
    )
      return;
    window.clearTimeout(saveTimer.current);
    starting.current = true;
    setMatching(true);
    const battle: RunState = { ...run, phase: "battle" };
    try {
      if (run.runId) {
        await saveQueue.current;
        if (!live(signal) || conflicted.current) return;
        await reconcileSave(run.runId, signal);
        if (!live(signal)) return;
        const revision = nextRevision();
        const team = teamSnapshot(run);
        const res = await matchAutochessOpponent(
          {
            action: "start",
            run_id: run.runId,
            round_num: run.round,
            power_rating: computeTeamPowerRating(run.board, team.items, team.combat_context),
            ...team,
            battle_save: saveBody(battle, progress.current.base, revision),
          },
          signal,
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
        battle.pendingResults = [];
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
          roundReached: run.round,
          hpRemaining: run.hp,
        }).total,
      );
      return;
    }
    setFinishing(true);
    void (async () => {
      try {
        await saveQueue.current;
        if (cancelled || !live(signal) || conflicted.current) return;
        await reconcileSave(id, signal);
        if (cancelled || !live(signal)) return;
        const team = teamSnapshot(run);
        const res = await finishAutochessRun(
          id,
          {
            expected_revision: progress.current.base,
            round_reached: run.round,
            hp_remaining: run.hp,
            cleared: run.cleared,
            is_endless: run.isEndless,
            final_board: team.board,
            final_items: team.items,
            final_context:
              run.hp === 0 || !run.isEndless
                ? (run.lastCombatContext ?? team.combat_context)
                : team.combat_context,
            round_results: run.pendingResults,
          },
          signal,
        );
        if (cancelled || !live(signal)) return;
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
    lockError,
    retryOpponent: () => retryLock((n) => n + 1),
    startBattle,
    activeBattle,
    finishing,
    serverScore,
    saveError,
    retrySave: () => retrySave((n) => n + 1),
    settlementConflict,
    discardSettlement: () => {
      if (!settlementConflict || !run?.runId || finishing) return;
      clearRunBackup(owner, run.runId);
      void openRun(false, true);
    },
    retrySettlement: () => retryFinish((n) => n + 1),
  };
}
