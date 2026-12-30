import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { message } from "antd";
import { apiError } from "@/shared/api/apiError";
import { adoptAccountTaskLedger } from "./useTarkovTaskAccountSync";
import { isCancelledError, useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/features/auth/model/authStore";
import type { TarkovRaidPrepTask } from "@/features/guides/tarkov/api/guidesApi";
import {
  addTarkovTaskObjectiveDone,
  removeTarkovTaskObjectiveDone,
  reopenTarkovTaskAndRemoveObjective,
  writeTaskProgressLedger,
} from "@/features/guides/tarkov/api/guidesApi";
import { getTarkovProgressSession } from "../model/tarkovProgressOwner";
import {
  getTarkovGameMode,
  type TarkovGameMode,
} from "@/features/guides/tarkov/model/tarkovGameMode";
import {
  commitTaskObjective,
  commitTaskStatus,
  loadTaskDoneIds,
  loadTaskFailedIds,
  loadTaskStartedIds,
  taskProgressQueryData,
  overlayTaskProgressCache,
} from "@/features/guides/tarkov/model/tarkovTaskTree";
import {
  adoptMergedObjectiveSkip,
  mergeObjectivePairs,
  objectivePinKey,
  type RaidPrepObjectivePair,
} from "@/features/guides/tarkov/model/tarkovObjectivePairs";
import {
  planRaidPrepObjectiveToggle,
  raidPrepAllObjectiveIds,
  raidPrepSkippedIds,
  raidPrepTaskProgressStatus,
  resolveRaidPrepLocateTargets,
  type RaidPrepPoint,
  type RaidPrepSkipMap,
  type RaidPrepTaskProgressStatus,
} from "@/features/guides/tarkov/model/tarkovRaidPrep";

export type RaidTaskFocusRequest = RaidPrepPoint & { seq: number };

type Opts = {
  /** 房间要「在座且在本图」才能改；单人准备恒真。 */
  enabled: boolean;
  gameMode: TarkovGameMode;
  mapId: string;
  /** 整图目录（已灌几何），整任务完成时用来回填小步骤。 */
  catalog: readonly TarkovRaidPrepTask[];
  doneSet: ReadonlySet<string>;
  startedSet: ReadonlySet<string>;
  /** 本机步骤勾选（含旧作用域）。 */
  objDone: RaidPrepSkipMap;
  /** 展示态：本机 ∪ 账号进度账。 */
  objDoneView: RaidPrepSkipMap;
  replaceObjDone: (next: RaidPrepSkipMap) => void;
  toggleObjDoneLocal: (taskId: string, objectiveId: string) => void;
  /** 本机和账号账都已按这一下改完，页面用来立刻落本图存档 / 房间记录。 */
  onUserObjectiveToggle?: (taskId: string, objectiveId: string, checked: boolean) => void;
  /** 本图 overlay 用的任务（定位点从它取，缺了再回源）。 */
  overlayTasks: readonly TarkovRaidPrepTask[];
  ensureGeometry: (taskId: string) => Promise<TarkovRaidPrepTask | undefined>;
  /** 换图时把定位序号清掉，下一次从头开始循环。 */
  locateResetKey?: string;
};

/**
 * 备战页与房间共用的任务操作：小步骤勾选、下拉状态、定位、打开攻略。
 *
 * 两个面板原先各拷一份，房间那份还少了账号对账与步骤回填 —— 这里以备战页的
 * 完整版为准，房间接上后行为与单人一致。
 */
export function useTarkovRaidTaskActions({
  enabled,
  gameMode,
  mapId,
  catalog,
  doneSet,
  startedSet,
  objDone,
  objDoneView,
  replaceObjDone,
  toggleObjDoneLocal,
  onUserObjectiveToggle,
  overlayTasks,
  ensureGeometry,
  locateResetKey = "",
}: Opts) {
  const queryClient = useQueryClient();
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideTaskId, setGuideTaskId] = useState("");
  const [highlightTaskId, setHighlightTaskId] = useState("");
  const [focusRequest, setFocusRequest] = useState<RaidTaskFocusRequest | null>(null);
  const locateIndexRef = useRef<Record<string, number>>({});
  const focusSeqRef = useRef(0);
  const objToggleSeqRef = useRef(0);
  // 房间切图、切模式不会重挂会话。手工覆盖分开保留，迟到的操作则随本次显示失效。
  const [session] = useState(getTarkovProgressSession);
  const pinsByScope = useRef(new Map<string, Map<string, boolean>>());
  const scope = useMemo(() => {
    const key = JSON.stringify([session.generation, gameMode, mapId]);
    const pins = pinsByScope.current.get(key) ?? new Map<string, boolean>();
    return { key, pins, active: false };
  }, [session, gameMode, mapId]);
  useLayoutEffect(() => {
    pinsByScope.current.set(scope.key, scope.pins);
    scope.active = true;
    return () => {
      scope.active = false;
    };
  }, [scope]);
  const isCurrent = useCallback(
    () =>
      scope.active &&
      session.isCurrent() &&
      session.userId === (useAuthStore.getState().user?.id ?? null) &&
      getTarkovGameMode() === gameMode,
    [gameMode, scope, session],
  );
  const adoptObjectiveSkip = useCallback(
    (current: RaidPrepSkipMap | null | undefined, merged: RaidPrepSkipMap | null | undefined) =>
      adoptMergedObjectiveSkip(current, merged, scope.pins),
    [scope],
  );
  const locateResetRef = useRef(locateResetKey);
  if (locateResetRef.current !== locateResetKey) {
    locateResetRef.current = locateResetKey;
    locateIndexRef.current = {};
  }

  const taskStatusOf = useCallback(
    (taskId: string) => raidPrepTaskProgressStatus(taskId, doneSet, startedSet),
    [doneSet, startedSet],
  );

  /** 结果落在本机勾选上：读 → 并 → 比 → 变才替换（7 处同一模式，收口到这里）。 */
  const applyObjectiveDones = useCallback(
    (pairs: readonly RaidPrepObjectivePair[] | null | undefined) => {
      const merged = mergeObjectivePairs(objDone, pairs);
      if (merged) replaceObjDone(merged);
    },
    [objDone, replaceObjDone],
  );

  const toggleObjDone = useCallback(
    (taskId: string, objectiveId: string) => {
      if (!enabled || !isCurrent()) return;
      const seq = ++objToggleSeqRef.current;
      const plan = planRaidPrepObjectiveToggle({
        localHas: raidPrepSkippedIds(objDone, taskId).has(objectiveId),
        viewHas: raidPrepSkippedIds(objDoneView, taskId).has(objectiveId),
        taskDone: doneSet.has(taskId),
      });
      const pin = objectivePinKey(taskId, objectiveId);
      if (pin) scope.pins.set(pin, plan.nextChecked);
      if (plan.toggleLocal) toggleObjDoneLocal(taskId, objectiveId);
      const pairs = commitTaskObjective(gameMode, taskId, objectiveId, plan.nextChecked);
      const progress = plan.reopenTask
        ? commitTaskStatus(gameMode, taskId, "active", undefined, undefined, catalog)
        : {
            done: loadTaskDoneIds(gameMode),
            started: loadTaskStartedIds(gameMode),
            failed: loadTaskFailedIds(gameMode),
            objectives: pairs,
          };
      queryClient.setQueryData(["guides-tarkov-task-dones", gameMode], (prev) =>
        overlayTaskProgressCache(
          prev,
          taskProgressQueryData(
            progress.done,
            progress.started,
            progress.objectives,
            progress.failed,
          ),
        ),
      );
      onUserObjectiveToggle?.(taskId, objectiveId, plan.nextChecked);
      const applyServer = (
        data: {
          task_ids?: string[];
          started_ids?: string[];
          failed_ids?: string[];
          objective_dones?: typeof pairs;
          cleared?: Array<{ task_id?: string | null; cleared_at?: string | null }> | null;
          reset_at?: string | null;
          pending_clear_at?: string | null;
          reset_profile_id?: string | null;
          reset_epoch?: number | null;
        } | null,
      ) => {
        if (!data || !isCurrent() || seq !== objToggleSeqRef.current) return;
        queryClient.setQueryData(["guides-tarkov-task-dones", gameMode], (prev) =>
          overlayTaskProgressCache(
            prev,
            taskProgressQueryData(
              data.task_ids || loadTaskDoneIds(gameMode),
              data.started_ids || loadTaskStartedIds(gameMode),
              data.objective_dones || pairs,
              data.failed_ids || loadTaskFailedIds(gameMode),
            ),
            data,
          ),
        );
      };
      if (!useAuthStore.getState().user) return;
      const writeScope = {
        gameMode,
        queryClient,
        onRecovery: (m: TarkovGameMode, fresh: Parameters<typeof adoptAccountTaskLedger>[1]) => {
          if (pin) scope.pins.delete(pin);
          adoptAccountTaskLedger(m, fresh);
        },
      };
      void (
        plan.nextChecked
          ? addTarkovTaskObjectiveDone(taskId, objectiveId, writeScope)
          : plan.reopenTask
            ? reopenTarkovTaskAndRemoveObjective(taskId, objectiveId, writeScope)
            : removeTarkovTaskObjectiveDone(taskId, objectiveId, writeScope)
      )
        .then(applyServer)
        .catch((error) => {
          if (isCurrent()) {
            if (pin && seq === objToggleSeqRef.current) scope.pins.delete(pin);
            if (!isCancelledError(error)) {
              message.error(apiError(error, "任务步骤未确认，请刷新核对后重试"));
            }
          }
        });
    },
    [
      catalog,
      doneSet,
      enabled,
      isCurrent,
      scope,
      gameMode,
      objDone,
      objDoneView,
      onUserObjectiveToggle,
      queryClient,
      toggleObjDoneLocal,
    ],
  );

  const changeTaskStatus = useCallback(
    (taskId: string, status: RaidPrepTaskProgressStatus) => {
      if (!enabled || !isCurrent()) return;
      if (raidPrepTaskProgressStatus(taskId, doneSet, startedSet) === status) {
        return;
      }
      const task = catalog.find((row) => row.id === taskId);
      const fillIds = status === "done" && task ? raidPrepAllObjectiveIds(task) : undefined;
      if (status === "done" && fillIds?.length) {
        for (const objectiveId of fillIds) {
          const pin = objectivePinKey(taskId, objectiveId);
          if (pin) scope.pins.delete(pin);
        }
      }
      const prev = {
        done: loadTaskDoneIds(gameMode),
        started: loadTaskStartedIds(gameMode),
        failed: loadTaskFailedIds(gameMode),
      };
      const next = commitTaskStatus(gameMode, taskId, status, fillIds, task?.mutex_ids, catalog);
      if (fillIds?.length) {
        applyObjectiveDones(
          next.objectives.map((row) => ({
            task_id: row.task_id,
            objective_id: row.objective_id,
          })),
        );
      }
      queryClient.setQueryData(["guides-tarkov-task-dones", gameMode], (prev) =>
        overlayTaskProgressCache(
          prev,
          taskProgressQueryData(next.done, next.started, next.objectives, next.failed),
        ),
      );
      if (!useAuthStore.getState().user) return;
      void writeTaskProgressLedger(
        {
          done: next.done,
          started: next.started,
          failed: next.failed,
          objectives: next.objectives,
        },
        prev,
        { gameMode, queryClient, onRecovery: adoptAccountTaskLedger },
      )
        .then((data) => {
          if (isCurrent()) applyObjectiveDones(data.objective_dones ?? next.objectives);
        })
        .catch((error) => {
          if (isCurrent() && !isCancelledError(error))
            message.error(apiError(error, "任务进度未确认，请刷新核对后重试"));
        });
    },
    [
      applyObjectiveDones,
      catalog,
      doneSet,
      enabled,
      gameMode,
      isCurrent,
      queryClient,
      scope,
      startedSet,
    ],
  );

  const locateTask = useCallback(
    async (row: TarkovRaidPrepTask) => {
      let points = resolveRaidPrepLocateTargets(
        overlayTasks.find((item) => item.id === row.id) || row,
        mapId,
        raidPrepSkippedIds(objDoneView, row.id),
      );
      if (!points.length && row.has_map_markers) {
        try {
          const rich = await ensureGeometry(row.id);
          points = rich
            ? resolveRaidPrepLocateTargets(rich, mapId, raidPrepSkippedIds(objDoneView, row.id))
            : [];
        } catch {
          return;
        }
      }
      if (!points.length) return;
      const index = locateIndexRef.current[row.id] || 0;
      const point = points[index % points.length]!;
      locateIndexRef.current[row.id] = index + 1;
      focusSeqRef.current += 1;
      setHighlightTaskId(row.id);
      setFocusRequest({ ...point, seq: focusSeqRef.current });
      window.setTimeout(() => {
        document
          .querySelector(`[data-raid-prep-task="${row.id}"]`)
          ?.scrollIntoView({ block: "nearest" });
      }, 0);
    },
    [ensureGeometry, mapId, objDoneView, overlayTasks],
  );

  const openGuide = useCallback((taskId: string) => {
    setGuideTaskId(taskId);
    setGuideOpen(true);
  }, []);

  const onQuestLabelClick = useCallback(
    (taskId: string) => {
      setHighlightTaskId(taskId);
      openGuide(taskId);
    },
    [openGuide],
  );

  return {
    taskStatusOf,
    toggleObjDone,
    adoptObjectiveSkip,
    changeTaskStatus,
    locateTask,
    guideOpen,
    setGuideOpen,
    guideTaskId,
    setGuideTaskId,
    openGuide,
    onQuestLabelClick,
    highlightTaskId,
    setHighlightTaskId,
    focusRequest,
  };
}
