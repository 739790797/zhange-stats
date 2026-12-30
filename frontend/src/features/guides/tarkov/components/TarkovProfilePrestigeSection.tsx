import { Alert, Spin, message } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Link } from "react-router-dom";
import { isCancelledError, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addTarkovKeyOwn,
  fetchTarkovCollectionLayout,
  fetchTarkovHideout,
  fetchTarkovHideoutLevels,
  fetchTarkovKeyOwns,
  fetchTarkovTaskDonesFor,
  fetchTarkovTasks,
  removeTarkovKeyOwn,
  writeTaskProgressLedger,
  type TarkovPrestigeCatalog,
  type TarkovPrestigeTaskSpecOut,
  type TarkovPrestigeTierOut,
} from "@/features/guides/tarkov/api/guidesApi";
import { TarkovTraderThumb } from "@/features/guides/tarkov/components/TarkovTraderThumb";
import { useAuthStore } from "@/features/auth/model/authStore";
import { adoptAccountTaskLedger } from "@/features/guides/tarkov/hooks/useTarkovTaskAccountSync";
import {
  collectedIdsFromLayout,
  collectionLayoutQueryKey,
  loadCollectionLayout,
} from "@/features/guides/tarkov/model/tarkovCollection";
import type { TarkovGameMode } from "@/features/guides/tarkov/model/tarkovGameMode";
import {
  filledHideoutLevels,
  hideoutLevelsFromRows,
  type HideoutStationSpec,
} from "@/features/guides/tarkov/model/tarkovHideoutProgress";
import {
  tarkovHideoutHref,
  tarkovMeHref,
  tarkovTaskHref,
  traderDisplayName,
} from "@/features/guides/tarkov/model/tarkovHomeNav";
import { formatMoney } from "@/features/guides/tarkov/model/tarkovItemFormat";
import { itemHrefFromTypes } from "@/features/guides/tarkov/model/tarkovItemTypes";
import {
  enqueueTarkovKeyOwnOp,
  fetchTarkovKeyOwnsVersioned,
  getTarkovKeyOwnProjected,
  loadOwnedIds,
  reconcileTarkovKeyOwnsFromQuery,
  saveOwnedIds,
  subscribeTarkovKeyOwnState,
  tarkovKeyOwnsQueryKey,
  toggleOwnedId,
} from "@/features/guides/tarkov/model/tarkovKeyPacks";
import {
  TARKOV_TASK_PROGRESS_EVENT,
  notifyTarkovTaskProgress,
  type TarkovTaskProgressDetail,
} from "@/features/guides/tarkov/model/tarkovLiveWatch";
import type { TarkovPmcFactionChoice } from "@/features/guides/tarkov/model/tarkovPmcFaction";
import {
  aggregatePrestigeKeys,
  aggregatePrestigeTaskItems,
  buildPrestigeTaskClosure,
  classifyPrestigeRewards,
  defaultTargetPrestigeLevel,
  expandPrestigeHideoutNeeds,
  formatCompactMoney,
  formatTransferRatePct,
  summarizePrestigeConditions,
  type PrestigeRewardChip,
} from "@/features/guides/tarkov/model/tarkovPrestige";
import { tarkovStashFloor } from "@/features/guides/tarkov/model/tarkovProfile";
import type { TarkovProgressSession } from "@/features/guides/tarkov/model/tarkovProgressOwner";
import { progressQueryFn } from "@/features/guides/tarkov/model/tarkovProgressQuery";
import {
  TASK_STATUS_KINDS,
  TASK_STATUS_LABELS,
  cleanTaskProgress,
  collectClosedTaskIds,
  isDerivedTaskStatus,
  isWritableTaskStatus,
  loadTaskDoneIds,
  loadTaskFailedIds,
  loadTaskObjectivePairs,
  loadTaskStartedIds,
  overlayTaskProgressCache,
  resolveAccountTaskProgress,
  resolveTaskStatus,
  saveTaskProgress,
  setTaskStatus,
  taskProgressQueryData,
  type TaskStatusKind,
} from "@/features/guides/tarkov/model/tarkovTaskTree";
import { apiError } from "@/shared/api/apiError";
import styles from "./TarkovProfilePanel.module.css";

type PrepTabId = "tasks" | "items" | "keys" | "hideout";

const TASK_STATUS_OPTIONS = TASK_STATUS_KINDS.map((value) => ({
  value,
  label: TASK_STATUS_LABELS[value],
}));

const CHOICE_PREVIEW_LIMIT = 5;

function requestStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  return (error as { response?: { status?: number } }).response?.status;
}

function rewardMark(kind: PrestigeRewardChip["kind"]): string {
  switch (kind) {
    case "skill":
      return "★";
    case "standing":
      return "◆";
    case "dogtag":
      return "牌";
    case "hideout":
      return "地";
    case "achievement":
      return "勋";
    case "appearance":
      return "装";
    default:
      return "";
  }
}

function TransferMiniGrid({ width, height }: { width: number; height: number }) {
  const cols = Math.max(0, Math.min(Math.trunc(width), 12));
  const rows = Math.max(0, Math.min(Math.trunc(height), 10));
  if (cols <= 0 || rows <= 0) return null;
  const cellPx = rows <= 4 ? 5 : 4;
  return (
    <div
      className={styles.miniGrid}
      aria-hidden="true"
      style={{
        gridTemplateColumns: `repeat(${cols}, ${cellPx}px)`,
        gridTemplateRows: `repeat(${rows}, ${cellPx}px)`,
      }}
    >
      {Array.from({ length: cols * rows }, (_, idx) => (
        <span key={idx} className={styles.miniCell} />
      ))}
    </div>
  );
}

export type TarkovProfilePrestigeSectionProps = {
  gameMode: TarkovGameMode;
  catalog: TarkovPrestigeCatalog | undefined;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  playerLevel: number;
  edition: string;
  faction: TarkovPmcFactionChoice;
  currentPrestige: number;
  loggedIn: boolean;
  userId: number | undefined;
  session: TarkovProgressSession;
  selectedTierLevel: number | null;
  onSelectTierLevel: (level: number) => void;
  heroRef: RefObject<HTMLElement>;
};

export function TarkovProfilePrestigeSection(props: TarkovProfilePrestigeSectionProps) {
  if (props.isLoading) {
    return (
      <section className={styles.panelCard} ref={props.heroRef} id="tarkov-prestige-hero">
        <div className={styles.status}>
          <Spin />
          <div className={styles.statusText}>加载转生配置…</div>
        </div>
      </section>
    );
  }

  if (props.isError) {
    return (
      <section className={styles.panelCard} ref={props.heroRef} id="tarkov-prestige-hero">
        <Alert
          type="error"
          showIcon
          message="转生配置加载失败"
          description={apiError(props.error, "无法获取上游声望数据")}
        />
      </section>
    );
  }

  const tiers = props.catalog?.tiers ?? [];
  if (!tiers.length) return null;

  return (
    <PrestigeWorkspace
      gameMode={props.gameMode}
      tiers={tiers}
      taskSpecs={props.catalog?.task_specs ?? {}}
      playerLevel={props.playerLevel}
      edition={props.edition}
      faction={props.faction}
      currentPrestige={props.currentPrestige}
      loggedIn={props.loggedIn}
      userId={props.userId}
      session={props.session}
      selectedTierLevel={props.selectedTierLevel}
      onSelectTierLevel={props.onSelectTierLevel}
      heroRef={props.heroRef}
    />
  );
}

function PrestigeWorkspace({
  gameMode,
  tiers,
  taskSpecs,
  playerLevel,
  edition,
  faction,
  currentPrestige,
  loggedIn,
  userId,
  session,
  selectedTierLevel,
  onSelectTierLevel,
  heroRef,
}: {
  gameMode: TarkovGameMode;
  tiers: TarkovPrestigeTierOut[];
  taskSpecs: Record<string, TarkovPrestigeTaskSpecOut>;
  playerLevel: number;
  edition: string;
  faction: TarkovPmcFactionChoice;
  currentPrestige: number;
  loggedIn: boolean;
  userId: number | undefined;
  session: TarkovProgressSession;
  selectedTierLevel: number | null;
  onSelectTierLevel: (level: number) => void;
  heroRef: RefObject<HTMLElement>;
}) {
  const queryClient = useQueryClient();
  const [prepTab, setPrepTab] = useState<PrepTabId>("tasks");
  const [includeDone, setIncludeDone] = useState(false);
  const [rewardsExpanded, setRewardsExpanded] = useState(false);
  const [expandedChoices, setExpandedChoices] = useState<Record<string, boolean>>({});
  const [failedHeroImg, setFailedHeroImg] = useState<string | null>(null);

  const [doneIds, setDoneIds] = useState<string[]>(() => loadTaskDoneIds(gameMode));
  const [startedIds, setStartedIds] = useState<string[]>(() => loadTaskStartedIds(gameMode));
  const [failedIds, setFailedIds] = useState<string[]>(() => loadTaskFailedIds(gameMode));
  const doneIdsRef = useRef(doneIds);
  const startedIdsRef = useRef(startedIds);
  const failedIdsRef = useRef(failedIds);
  doneIdsRef.current = doneIds;
  startedIdsRef.current = startedIds;
  failedIdsRef.current = failedIds;
  const hydratedModeRef = useRef("");
  const touchedRef = useRef(false);

  const [guestKeyOwns, setGuestKeyOwns] = useState<string[]>(() => loadOwnedIds());
  const [keyOwnTick, setKeyOwnTick] = useState(0);

  useEffect(() => {
    setDoneIds(loadTaskDoneIds(gameMode));
    setStartedIds(loadTaskStartedIds(gameMode));
    setFailedIds(loadTaskFailedIds(gameMode));
    setGuestKeyOwns(loadOwnedIds());
    hydratedModeRef.current = "";
    touchedRef.current = false;
  }, [gameMode]);

  useEffect(
    () => subscribeTarkovKeyOwnState(session, () => setKeyOwnTick((v) => v + 1)),
    [session],
  );

  const nextTargetLevel = defaultTargetPrestigeLevel(currentPrestige, tiers);
  const activeTierLevel = selectedTierLevel ?? nextTargetLevel;
  const activeTier = useMemo(
    () => tiers.find((t) => t.prestige_level === activeTierLevel) ?? tiers[0],
    [activeTierLevel, tiers],
  );

  useEffect(() => {
    setRewardsExpanded(false);
    setExpandedChoices({});
  }, [activeTier?.prestige_level, gameMode]);

  const taskCatalogQuery = useQuery({
    queryKey: ["guides-tarkov-task-list", gameMode],
    queryFn: ({ signal }) => fetchTarkovTasks({ layout: "all", signal }),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const donesQuery = useQuery({
    queryKey: ["guides-tarkov-task-dones", gameMode],
    queryFn: progressQueryFn(session, () => fetchTarkovTaskDonesFor(gameMode)),
    staleTime: 60_000,
    retry: 1,
    enabled: loggedIn && session.userId === userId,
  });
  const keyOwnsQuery = useQuery({
    queryKey: tarkovKeyOwnsQueryKey(session.userId),
    queryFn: progressQueryFn(session, fetchTarkovKeyOwnsVersioned(session, fetchTarkovKeyOwns)),
    staleTime: 60_000,
    enabled: loggedIn && session.userId === userId,
  });
  const collectionQuery = useQuery({
    queryKey: collectionLayoutQueryKey(gameMode, session),
    queryFn: progressQueryFn(session, () => fetchTarkovCollectionLayout(gameMode)),
    staleTime: 60_000,
    enabled: loggedIn && session.userId === userId,
  });
  const hideoutQuery = useQuery({
    queryKey: ["guides-tarkov-hideout", gameMode],
    queryFn: fetchTarkovHideout,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const hideoutLevelsQuery = useQuery({
    queryKey: ["guides-tarkov-hideout-levels", gameMode],
    queryFn: progressQueryFn(session, () => fetchTarkovHideoutLevels(gameMode)),
    staleTime: 60_000,
    enabled: loggedIn && session.userId === userId,
  });

  useEffect(() => {
    if (!loggedIn || session.userId !== userId || !session.isCurrent()) return;
    if (!keyOwnsQuery.isSuccess || !keyOwnsQuery.data) return;
    reconcileTarkovKeyOwnsFromQuery(session, keyOwnsQuery.data);
  }, [
    keyOwnsQuery.data,
    keyOwnsQuery.dataUpdatedAt,
    keyOwnsQuery.isSuccess,
    loggedIn,
    session,
    userId,
  ]);

  const applyProgressLocal = useCallback(
    (nextDone: string[], nextStarted: string[], nextFailed?: string[]) => {
      const cleaned = cleanTaskProgress(nextDone, nextStarted, nextFailed ?? failedIdsRef.current);
      doneIdsRef.current = cleaned.done;
      startedIdsRef.current = cleaned.started;
      failedIdsRef.current = cleaned.failed;
      setDoneIds(cleaned.done);
      setStartedIds(cleaned.started);
      setFailedIds(cleaned.failed);
      return cleaned;
    },
    [],
  );

  const applyProgress = useCallback(
    (
      nextDone: string[],
      nextStarted: string[],
      migrated = true,
      startedMigrated = false,
      objectives?: Array<{ task_id: string; objective_id: string }>,
      nextFailed?: string[],
    ) => {
      const cleaned = applyProgressLocal(nextDone, nextStarted, nextFailed);
      saveTaskProgress(
        gameMode,
        cleaned.done,
        cleaned.started,
        migrated,
        startedMigrated,
        objectives,
        cleaned.failed,
      );
      queryClient.setQueryData(["guides-tarkov-task-dones", gameMode], (prev) =>
        overlayTaskProgressCache(
          prev,
          taskProgressQueryData(
            cleaned.done,
            cleaned.started,
            objectives ?? loadTaskObjectivePairs(gameMode),
            cleaned.failed,
          ),
        ),
      );
    },
    [applyProgressLocal, gameMode, queryClient],
  );

  useEffect(() => {
    const onProgress = (event: Event) => {
      const detail = (event as CustomEvent<TarkovTaskProgressDetail>).detail;
      if (!detail || detail.mode !== gameMode || detail.changed === false) return;
      touchedRef.current = true;
      applyProgressLocal(detail.done, detail.started, detail.failed);
    };
    window.addEventListener(TARKOV_TASK_PROGRESS_EVENT, onProgress);
    return () => window.removeEventListener(TARKOV_TASK_PROGRESS_EVENT, onProgress);
  }, [applyProgressLocal, gameMode]);

  useEffect(() => {
    if (!loggedIn || session.userId !== userId || !session.isCurrent()) return;
    if (!donesQuery.isSuccess || donesQuery.data == null) return;
    if (hydratedModeRef.current === gameMode) return;
    hydratedModeRef.current = gameMode;
    if (touchedRef.current) return;
    const next = resolveAccountTaskProgress(donesQuery.data, gameMode);
    applyProgressLocal(next.done, next.started, next.failed);
  }, [
    applyProgressLocal,
    donesQuery.data,
    donesQuery.isSuccess,
    gameMode,
    loggedIn,
    session,
    userId,
  ]);

  const stashFloor = tarkovStashFloor(edition);
  const stations = useMemo(
    () => (hideoutQuery.data?.items ?? []) as HideoutStationSpec[],
    [hideoutQuery.data],
  );
  const hideoutLevels = useMemo(() => {
    const stored = hideoutLevelsFromRows(hideoutLevelsQuery.data?.levels);
    return filledHideoutLevels(stations, stored, stashFloor);
  }, [hideoutLevelsQuery.data, stashFloor, stations]);

  const doneSet = useMemo(() => new Set(doneIds), [doneIds]);
  const startedSet = useMemo(() => new Set(startedIds), [startedIds]);
  const failedSet = useMemo(() => new Set(failedIds), [failedIds]);
  const catalogItems = useMemo(() => taskCatalogQuery.data?.items ?? [], [taskCatalogQuery.data]);
  const catalogById = useMemo(
    () => new Map(catalogItems.map((row) => [row.id, row])),
    [catalogItems],
  );
  const closedSet = useMemo(
    () => collectClosedTaskIds(catalogItems, doneSet, startedSet, failedSet),
    [catalogItems, doneSet, failedSet, startedSet],
  );

  const ownedKeyIds = useMemo(() => {
    void keyOwnTick;
    if (loggedIn && session.userId === userId) {
      const projected = getTarkovKeyOwnProjected(session);
      if (projected) return new Set(projected);
      if (keyOwnsQuery.data?.item_ids) return new Set(keyOwnsQuery.data.item_ids);
    }
    return new Set(guestKeyOwns);
  }, [guestKeyOwns, keyOwnTick, keyOwnsQuery.data, loggedIn, session, userId]);

  const collectionOwnedIds = useMemo(() => {
    if (loggedIn && collectionQuery.data) {
      if (collectionQuery.data.saved === false && collectionQuery.data.legacy_item_ids?.length) {
        return new Set(collectionQuery.data.legacy_item_ids.filter(Boolean));
      }
      if (collectionQuery.data.placements) {
        return new Set(collectionQuery.data.placements.map((p) => p.item_id).filter(Boolean));
      }
    }
    const localLayout = loadCollectionLayout(gameMode);
    return new Set(localLayout ? collectedIdsFromLayout(localLayout) : []);
  }, [collectionQuery.data, gameMode, loggedIn]);

  const conditionSummary = useMemo(
    () =>
      summarizePrestigeConditions(activeTier, {
        playerLevel,
        hideoutLevels,
        doneSet,
        taskSpecs,
      }),
    [activeTier, doneSet, hideoutLevels, playerLevel, taskSpecs],
  );
  const rewards = useMemo(() => classifyPrestigeRewards(activeTier), [activeTier]);
  const closureTasks = useMemo(
    () => buildPrestigeTaskClosure(activeTier, taskSpecs, faction),
    [activeTier, faction, taskSpecs],
  );
  const visibleClosureTasks = useMemo(
    () => (includeDone ? closureTasks : closureTasks.filter((t) => !doneSet.has(t.id))),
    [closureTasks, doneSet, includeDone],
  );
  const keyNeeds = useMemo(
    () => aggregatePrestigeKeys(closureTasks, { includeDone, doneSet, ownedKeyIds }),
    [closureTasks, doneSet, includeDone, ownedKeyIds],
  );
  const itemSummary = useMemo(
    () =>
      aggregatePrestigeTaskItems(closureTasks, {
        includeDone,
        doneSet,
        collectionOwnedIds,
      }),
    [closureTasks, collectionOwnedIds, doneSet, includeDone],
  );
  const hideoutSummary = useMemo(
    () =>
      expandPrestigeHideoutNeeds(activeTier, stations, hideoutLevels, stashFloor, {
        includeDone,
      }),
    [activeTier, hideoutLevels, includeDone, stashFloor, stations],
  );

  const handleSetTaskStatus = (taskId: string, status: TaskStatusKind) => {
    if (!isWritableTaskStatus(status)) return;
    const prev = {
      done: doneIdsRef.current,
      started: startedIdsRef.current,
      failed: failedIdsRef.current,
    };
    const task = catalogById.get(taskId);
    const next = setTaskStatus(
      prev.done,
      prev.started,
      taskId,
      status,
      prev.failed,
      task?.mutex_ids,
      catalogItems,
    );
    touchedRef.current = true;
    applyProgress(next.done, next.started, true, false, undefined, next.failed);
    notifyTarkovTaskProgress({
      mode: gameMode,
      done: next.done,
      started: next.started,
      failed: next.failed,
      changed: true,
      source: "user",
    });
    if (!loggedIn || !session.isCurrent() || session.userId !== useAuthStore.getState().user?.id) {
      return;
    }
    void writeTaskProgressLedger({ ...next, objectives: loadTaskObjectivePairs(gameMode) }, prev, {
      gameMode,
      queryClient,
      onRecovery: adoptAccountTaskLedger,
    })
      .then((data) => {
        if (!session.isCurrent()) return;
        const confirmedDone = data.task_ids ?? next.done;
        const confirmedStarted = data.started_ids ?? next.started;
        const confirmedFailed = data.failed_ids ?? next.failed;
        const objectives = data.objective_dones ?? loadTaskObjectivePairs(gameMode);
        saveTaskProgress(
          gameMode,
          confirmedDone,
          confirmedStarted,
          true,
          true,
          objectives,
          confirmedFailed,
        );
      })
      .catch((error) => {
        if (!session.isCurrent() || isCancelledError(error) || requestStatus(error) === 401) return;
        message.error(apiError(error, "任务状态保存失败"));
      });
  };

  const handleToggleKeyOwn = (keyId: string) => {
    if (!loggedIn || session.userId !== userId) {
      const next = toggleOwnedId(guestKeyOwns, keyId);
      setGuestKeyOwns(next);
      saveOwnedIds(next);
      return;
    }
    const baseConfirmed = [...(keyOwnsQuery.data?.item_ids ?? [])];
    void enqueueTarkovKeyOwnOp(
      queryClient,
      session,
      baseConfirmed,
      keyId,
      (have) => (have ? removeTarkovKeyOwn(keyId) : addTarkovKeyOwn(keyId)),
      { rethrowOnError: true },
    ).catch((error) => {
      if (!session.isCurrent()) return;
      message.error(apiError(error, "钥匙状态更新失败"));
    });
  };

  if (!activeTier) return null;

  const ts = activeTier.transfer_settings;
  const heroImg = activeTier.image_link || activeTier.icon_link;
  const showHeroImg = Boolean(heroImg && failedHeroImg !== heroImg);
  const doneClosureCount = closureTasks.filter((t) => doneSet.has(t.id)).length;
  const missingKeyCount = keyNeeds.filter((k) => !k.owned).length;
  const missingStationCount = conditionSummary.hideoutStations.filter((s) => !s.met).length;

  const itemsBadge =
    itemSummary.singles.length === 0 && itemSummary.choices.length > 0
      ? `${itemSummary.choices.length} 组`
      : String(itemSummary.singles.length + itemSummary.choices.length);
  const keysBadge = String(includeDone ? keyNeeds.length : missingKeyCount);
  const hideoutBadge = hideoutSummary.steps.length
    ? `${hideoutSummary.steps.length} 设施${
        hideoutSummary.fleaTotal != null ? ` · ${formatCompactMoney(hideoutSummary.fleaTotal)}` : ""
      }`
    : "0";

  const tierStatusBadge =
    currentPrestige >= 6 && activeTier.prestige_level === 6
      ? { label: "已满转（6 转）", cls: styles.badgeMet }
      : currentPrestige < 6 && activeTier.prestige_level === nextTargetLevel
        ? { label: "当前下一转目标", cls: styles.badgeGold }
        : activeTier.prestige_level <= currentPrestige
          ? { label: "已达成该档位", cls: styles.badgeMet }
          : { label: `预览第 ${activeTier.prestige_level} 档`, cls: styles.badgeNeutral };

  const visibleRewards = rewardsExpanded
    ? [...rewards.primary, ...rewards.secondary]
    : rewards.primary;

  const showHideoutQuick = prepTab !== "hideout" && hideoutSummary.steps.length > 0;

  return (
    <>
      {/* ==================== 2. 转生目标总览卡 ==================== */}
      <section className={styles.heroCard} ref={heroRef} id="tarkov-prestige-hero">
        <div className={styles.heroHeader}>
          <div className={styles.heroIdentity}>
            <div className={styles.tierIconWrap}>
              {showHeroImg ? (
                <img
                  className={styles.tierIcon}
                  src={heroImg}
                  alt={activeTier.name || `声望 ${activeTier.prestige_level}`}
                  onError={() => setFailedHeroImg(heroImg)}
                />
              ) : (
                <span className={styles.tierFallback}>P{activeTier.prestige_level}</span>
              )}
            </div>
            <div className={styles.heroTitleCol}>
              <div className={styles.heroTitleRow}>
                <h2 className={styles.heroTitle}>
                  {activeTier.name || `声望 ${activeTier.prestige_level}`}
                </h2>
                <span className={`${styles.badge} ${tierStatusBadge.cls}`}>
                  {tierStatusBadge.label}
                </span>
              </div>
              <div className={styles.progressRow}>
                <div
                  className={styles.progressTrack}
                  role="progressbar"
                  aria-valuenow={conditionSummary.percent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="当前转生条件达标进度"
                >
                  <div
                    className={`${styles.progressFill}${
                      conditionSummary.percent >= 100 ? "" : ` ${styles.progressFillGold}`
                    }`}
                    style={{ width: `${conditionSummary.percent}%` }}
                  />
                </div>
                <span className={styles.progressText}>
                  已达标{" "}
                  <strong>
                    {conditionSummary.metCount} / {conditionSummary.totalCount}
                  </strong>{" "}
                  项（{conditionSummary.percent}%）· 数据源自 json.tarkov.dev
                </span>
              </div>
            </div>
          </div>

          <div className={styles.heroTierPicker}>
            <span className={styles.profileFieldLabel}>预览目标档位</span>
            <div className={styles.compactChipBar} role="tablist" aria-label="目标转生档位">
              {tiers.map((tier) => {
                const isSelected = activeTier.prestige_level === tier.prestige_level;
                const isNext = currentPrestige < 6 && tier.prestige_level === nextTargetLevel;
                return (
                  <button
                    key={tier.id || tier.prestige_level}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    className={`${styles.barChip} ${styles.tierTabBtn}${
                      isSelected ? ` ${styles.barChipOn}` : ""
                    }`}
                    onClick={() => onSelectTierLevel(tier.prestige_level)}
                  >
                    {tier.prestige_level}转
                    {isNext ? <span className={styles.nextDot} aria-hidden /> : null}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className={styles.heroGrid}>
          {/* 左栏：硬性条件检查表 */}
          <div className={styles.heroCol}>
            <div className={styles.subHead}>
              <h3 className={styles.subTitle}>硬性条件检查表（联动等级 / 任务 / 藏身处）</h3>
              <span className={styles.subMeta}>
                {gameMode.toUpperCase()} · 共 {conditionSummary.totalCount} 项
              </span>
            </div>

            {conditionSummary.totalCount > 0 ? (
              <ul className={styles.checkList}>
                {conditionSummary.playerLevels.map((item) => (
                  <li
                    key={item.key}
                    className={`${styles.checkRow} ${
                      item.met ? styles.checkRowMet : styles.checkRowUnmet
                    }`}
                  >
                    <div className={styles.checkBody}>
                      <span className={styles.checkLabel}>PMC 等级</span>
                      <span className={styles.checkValue}>
                        Lv.{item.have} / {item.need}
                      </span>
                      <span className={styles.checkDesc}>
                        {item.met
                          ? "已满足当前档位等级要求"
                          : `还差 ${Math.max(item.need - item.have, 0)} 级（联动干员档案）`}
                      </span>
                    </div>
                    <span
                      className={`${styles.badge} ${item.met ? styles.badgeMet : styles.badgeUnmet}`}
                    >
                      {item.met ? "✓ 已达标" : `差 ${Math.max(item.need - item.have, 0)} 级`}
                    </span>
                  </li>
                ))}

                {conditionSummary.tasks.map((item) => (
                  <li
                    key={item.key}
                    className={`${styles.checkRow} ${
                      item.met ? styles.checkRowMet : styles.checkRowUnmet
                    }`}
                  >
                    <div className={styles.checkBody}>
                      <span className={styles.checkLabel}>门控任务</span>
                      {item.taskId ? (
                        <Link className={styles.checkValueLink} to={tarkovTaskHref(item.taskId)}>
                          {item.name}
                        </Link>
                      ) : (
                        <span className={styles.checkValue}>{item.name}</span>
                      )}
                      <span className={styles.checkDesc}>
                        {[
                          item.traderSlug || item.traderName
                            ? traderDisplayName(item.traderSlug, item.traderName)
                            : "",
                          item.minPlayerLevel > 0 ? `Lv.${item.minPlayerLevel}` : "",
                          item.description || (item.met ? "已完成" : "需完成任务"),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </div>
                    <span
                      className={`${styles.badge} ${item.met ? styles.badgeMet : styles.badgeUnmet}`}
                    >
                      {item.met ? "✓ 已完成" : "未完成"}
                    </span>
                  </li>
                ))}

                {conditionSummary.hideoutStations.length > 0 ? (
                  <li
                    className={`${styles.checkRow} ${
                      missingStationCount === 0 ? styles.checkRowMet : styles.checkRowUnmet
                    }`}
                  >
                    <div className={styles.checkBody}>
                      <span className={styles.checkLabel}>藏身处设施</span>
                      <div className={styles.inlineChipGroup}>
                        {conditionSummary.hideoutStations.map((st) => (
                          <Link
                            key={st.key}
                            to={tarkovHideoutHref(st.slug)}
                            className={`${styles.stationTag} ${
                              st.met ? styles.stationTagMet : styles.stationTagUnmet
                            }`}
                          >
                            {st.name} Lv.{st.have}/{st.need}{" "}
                            {st.met ? "✓" : `差${Math.max(st.need - st.have, 0)}级`}
                          </Link>
                        ))}
                      </div>
                    </div>
                    <span
                      className={`${styles.badge} ${
                        missingStationCount === 0 ? styles.badgeMet : styles.badgeUnmet
                      }`}
                    >
                      {missingStationCount === 0 ? "✓ 全部达标" : `缺 ${missingStationCount} 处`}
                    </span>
                  </li>
                ) : null}

                {conditionSummary.skills.length > 0 ? (
                  <li className={`${styles.checkRow} ${styles.checkRowNeutral}`}>
                    <div className={styles.checkBody}>
                      <span className={styles.checkLabel}>技能要求</span>
                      <div className={styles.inlineChipGroup}>
                        {conditionSummary.skills.map((sk) => (
                          <span
                            key={sk.key}
                            className={styles.skillTag}
                            title={`${sk.rawName} Lv.${sk.need}`}
                          >
                            {sk.displayName} Lv.{sk.need}
                          </span>
                        ))}
                      </div>
                    </div>
                    <span className={`${styles.badge} ${styles.badgeNeutral}`}>需自查</span>
                  </li>
                ) : null}

                {conditionSummary.haveItems.map((item) => (
                  <li key={item.key} className={`${styles.checkRow} ${styles.checkRowNeutral}`}>
                    <div className={styles.checkBody}>
                      <span className={styles.checkLabel}>
                        {item.isRouble ? "现金门槛" : "持有物品"}
                      </span>
                      <span className={styles.checkValue}>
                        {item.isRouble
                          ? `持有 ${formatMoney(item.count)}`
                          : `持有 ${item.itemName} ×${item.count}`}
                      </span>
                      <span className={styles.checkDesc}>
                        {item.foundInRaid ? "需战局内发现（FIR）" : "仓库持有即可（不要求带勾）"}
                      </span>
                    </div>
                    <span className={`${styles.badge} ${styles.badgeNeutral}`}>需自查</span>
                  </li>
                ))}

                {conditionSummary.others.map((item) => (
                  <li key={item.key} className={`${styles.checkRow} ${styles.checkRowNeutral}`}>
                    <div className={styles.checkBody}>
                      <span className={styles.checkLabel}>其他条件</span>
                      <span className={styles.checkValue}>{item.title}</span>
                    </div>
                    <span className={`${styles.badge} ${styles.badgeNeutral}`}>
                      {item.optional ? "可选" : "需自查"}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.emptyText}>该档位在上游无额外硬性条件</p>
            )}
          </div>

          {/* 右栏：继承规则与核心奖励 */}
          <div className={styles.heroCol}>
            <div className={styles.subHead}>
              <h3 className={styles.subTitle}>继承规则</h3>
              {ts ? (
                <span className={styles.subMeta}>
                  允许 {ts.allowed_categories_count} 类 / {ts.allowed_items_count} 项
                </span>
              ) : null}
            </div>

            {ts ? (
              <div className={styles.kpiGrid}>
                <div className={styles.kpiBox}>
                  <span className={styles.kpiLabel}>物资转移格</span>
                  <div className={styles.kpiMain}>
                    <span className={styles.kpiValue}>
                      {ts.grid_width > 0 && ts.grid_height > 0
                        ? `${ts.grid_width} × ${ts.grid_height}`
                        : "无"}
                    </span>
                    <TransferMiniGrid width={ts.grid_width} height={ts.grid_height} />
                  </div>
                  <span className={styles.kpiSub}>
                    {ts.grid_width > 0 && ts.grid_height > 0
                      ? `共 ${ts.grid_width * ts.grid_height} 格`
                      : "不可转移"}
                  </span>
                </div>
                <div className={styles.kpiBox}>
                  <span className={styles.kpiLabel}>技能保留</span>
                  <div className={styles.kpiMain}>
                    <span className={styles.kpiValue}>
                      {formatTransferRatePct(ts.skills_transfer_rate)}
                    </span>
                  </div>
                  <span className={styles.kpiSub}>重开后留存</span>
                </div>
                <div className={styles.kpiBox}>
                  <span className={styles.kpiLabel}>武器精通</span>
                  <div className={styles.kpiMain}>
                    <span className={styles.kpiValue}>
                      {formatTransferRatePct(ts.mastering_transfer_rate)}
                    </span>
                  </div>
                  <span className={styles.kpiSub}>重开后留存</span>
                </div>
              </div>
            ) : null}

            <div className={styles.rewardSection}>
              <div className={styles.subHead}>
                <h3 className={styles.subTitle}>核心奖励</h3>
                {rewards.stubCount > 0 ? (
                  <span className={styles.subMeta}>已折叠占位项</span>
                ) : null}
              </div>

              {visibleRewards.length || rewards.secondary.length ? (
                <div className={styles.rewardList}>
                  {visibleRewards.map((chip) => {
                    const mark = rewardMark(chip.kind);
                    const inner = (
                      <>
                        {chip.icon ? (
                          <img className={styles.rewardChipIcon} src={chip.icon} alt="" />
                        ) : mark ? (
                          <span className={styles.rewardMark} aria-hidden>
                            {mark}
                          </span>
                        ) : null}
                        <span>{chip.label}</span>
                      </>
                    );
                    const chipClass = `${styles.rewardChip}${
                      chip.kind === "skill" ? ` ${styles.rewardChipSkill}` : ""
                    }`;
                    return chip.href ? (
                      <Link
                        key={chip.key}
                        className={chipClass}
                        to={chip.href}
                        title={chip.rawLabel || undefined}
                      >
                        {inner}
                      </Link>
                    ) : (
                      <span key={chip.key} className={chipClass} title={chip.rawLabel || undefined}>
                        {inner}
                      </span>
                    );
                  })}

                  {rewards.secondary.length > 0 ? (
                    <button
                      type="button"
                      className={styles.rewardToggleBtn}
                      onClick={() => setRewardsExpanded((prev) => !prev)}
                      aria-expanded={rewardsExpanded}
                    >
                      {rewardsExpanded ? "收起" : rewards.secondaryToggleLabel}
                    </button>
                  ) : null}
                </div>
              ) : (
                <p className={styles.emptyText}>上游未返回额外奖励条目</p>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 3. 下一转筹备缺口工作台 ==================== */}
      <section className={styles.workbenchCard} aria-label="下一转筹备缺口工作台">
        <div className={styles.workbenchBar}>
          <div className={styles.prepTabs} role="tablist" aria-label="下一转筹备缺口">
            <button
              type="button"
              role="tab"
              aria-selected={prepTab === "tasks"}
              className={`${styles.prepTab}${prepTab === "tasks" ? ` ${styles.prepTabOn}` : ""}`}
              onClick={() => setPrepTab("tasks")}
            >
              <span>所需任务</span>
              <span className={styles.prepCount}>{visibleClosureTasks.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={prepTab === "items"}
              className={`${styles.prepTab}${prepTab === "items" ? ` ${styles.prepTabOn}` : ""}`}
              onClick={() => setPrepTab("items")}
            >
              <span>任务物资</span>
              <span className={styles.prepCount}>{itemsBadge}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={prepTab === "keys"}
              className={`${styles.prepTab}${prepTab === "keys" ? ` ${styles.prepTabOn}` : ""}`}
              onClick={() => setPrepTab("keys")}
            >
              <span>所需钥匙</span>
              <span className={styles.prepCount}>{keysBadge}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={prepTab === "hideout"}
              className={`${styles.prepTab}${prepTab === "hideout" ? ` ${styles.prepTabOn}` : ""}`}
              onClick={() => setPrepTab("hideout")}
            >
              <span>藏身处缺口</span>
              <span className={styles.prepCount}>{hideoutBadge}</span>
            </button>
          </div>

          <div className={styles.compactChipBar} role="group" aria-label="汇总口径">
            <button
              type="button"
              className={`${styles.barChip}${!includeDone ? ` ${styles.barChipOn}` : ""}`}
              aria-pressed={!includeDone}
              onClick={() => setIncludeDone(false)}
            >
              仅看缺口
            </button>
            <button
              type="button"
              className={`${styles.barChip}${includeDone ? ` ${styles.barChipOn}` : ""}`}
              aria-pressed={includeDone}
              onClick={() => setIncludeDone(true)}
            >
              查看全部
            </button>
          </div>
        </div>

        <div
          className={`${styles.workbenchBody}${
            showHideoutQuick ? ` ${styles.workbenchBodySplit}` : ""
          }`}
        >
          <div className={styles.workbenchMain}>
            {prepTab === "tasks" ? (
              <>
                <div className={styles.subHead}>
                  <span className={styles.subMeta}>
                    前置闭环（已过滤对立阵营）· 已完成 {doneClosureCount} / {closureTasks.length} ·
                    当前显示 {visibleClosureTasks.length}
                  </span>
                  <Link className={styles.inlineActionLink} to={tarkovMeHref("tasks")}>
                    打开任务管理 →
                  </Link>
                </div>
                {visibleClosureTasks.length ? (
                  <div className={styles.taskList}>
                    {visibleClosureTasks.map((task) => {
                      const catalogRow = catalogById.get(task.id);
                      const status = resolveTaskStatus(
                        task.id,
                        doneSet,
                        startedSet,
                        catalogRow,
                        failedSet,
                        closedSet,
                      );
                      const derived = isDerivedTaskStatus(
                        task.id,
                        doneSet,
                        startedSet,
                        catalogRow,
                        failedSet,
                        closedSet,
                      );
                      return (
                        <div
                          key={task.id}
                          className={`${styles.taskRow}${
                            status === "done" ? ` ${styles.taskRowDone}` : ""
                          }`}
                        >
                          <div className={styles.taskInfo}>
                            {task.trader_slug ? (
                              <TarkovTraderThumb slug={task.trader_slug} size={28} />
                            ) : null}
                            <Link className={styles.taskLink} to={tarkovTaskHref(task.id)}>
                              {task.name || task.id}
                            </Link>
                            {task.isRoot ? (
                              <span className={`${styles.badge} ${styles.badgeGold}`}>
                                门控任务
                              </span>
                            ) : null}
                            <span className={styles.subMeta}>
                              {traderDisplayName(task.trader_slug, task.trader_name)}
                              {task.min_player_level > 0 ? ` · Lv.${task.min_player_level}` : ""}
                            </span>
                          </div>
                          <select
                            className={`${styles.statusSelect}${
                              status === "done"
                                ? ` ${styles.statusSelectDone}`
                                : status === "active"
                                  ? ` ${styles.statusSelectActive}`
                                  : status === "failed"
                                    ? ` ${styles.statusSelectFailed}`
                                    : ""
                            }`}
                            aria-label={`${task.name || task.id} 状态`}
                            value={status}
                            disabled={derived}
                            onChange={(event) =>
                              handleSetTaskStatus(task.id, event.target.value as TaskStatusKind)
                            }
                          >
                            {TASK_STATUS_OPTIONS.map((opt) => (
                              <option
                                key={opt.value}
                                value={opt.value}
                                disabled={!isWritableTaskStatus(opt.value) && opt.value !== status}
                              >
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className={styles.emptyText}>
                    {closureTasks.length
                      ? "所需任务已全部完成！可切到「查看全部」回顾。"
                      : "该档位在上游未绑定门控任务。"}
                  </p>
                )}
              </>
            ) : null}

            {prepTab === "items" ? (
              <>
                {itemSummary.choices.length ? (
                  <div className={styles.choiceList}>
                    {itemSummary.choices.map((group) => {
                      const isExpanded = Boolean(expandedChoices[group.key]);
                      const hiddenCount = Math.max(group.items.length - CHOICE_PREVIEW_LIMIT, 0);
                      const visibleOpts =
                        isExpanded || hiddenCount === 0
                          ? group.items
                          : group.items.slice(0, CHOICE_PREVIEW_LIMIT);
                      return (
                        <div key={group.key} className={styles.choiceCard}>
                          <div className={styles.choiceHeader}>
                            <div className={styles.itemText}>
                              <span className={styles.choiceTitle}>
                                {group.description || `任意选择 ${group.count} 件`}
                              </span>
                              <span className={styles.itemSub}>
                                来源任务：
                                {group.tasks.map((t) => `${t.name} ×${t.count}`).join("、")}·
                                已按任选组聚合
                              </span>
                            </div>
                            <div className={styles.choiceBadges}>
                              <span className={`${styles.badge} ${styles.badgeGold}`}>
                                任选 ×{group.count}
                              </span>
                              {group.found_in_raid ? (
                                <span className={`${styles.badge} ${styles.badgeMet}`}>
                                  需带勾 FIR
                                </span>
                              ) : (
                                <span className={`${styles.badge} ${styles.badgeNeutral}`}>
                                  不限带勾
                                </span>
                              )}
                            </div>
                          </div>
                          <div className={styles.choiceOptions}>
                            {visibleOpts.map((opt) => (
                              <Link
                                key={opt.id}
                                className={styles.choiceOpt}
                                to={itemHrefFromTypes(opt.id, opt.types)}
                              >
                                {opt.icon_link ? (
                                  <img
                                    className={styles.rewardChipIcon}
                                    src={opt.icon_link}
                                    alt=""
                                  />
                                ) : null}
                                <span>{opt.name}</span>
                              </Link>
                            ))}
                            {hiddenCount > 0 ? (
                              <button
                                type="button"
                                className={styles.rewardToggleBtn}
                                onClick={() =>
                                  setExpandedChoices((prev) => ({
                                    ...prev,
                                    [group.key]: !prev[group.key],
                                  }))
                                }
                              >
                                {isExpanded ? "收起" : `+${hiddenCount} 项可选`}
                              </button>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}

                {itemSummary.singles.length ? (
                  <div className={styles.itemGrid}>
                    {itemSummary.singles.map((row) => (
                      <div key={row.key} className={styles.itemCard}>
                        <div className={styles.itemMetaWrap}>
                          {row.item.icon_link ? (
                            <img className={styles.itemThumb} src={row.item.icon_link} alt="" />
                          ) : null}
                          <div className={styles.itemText}>
                            <Link
                              className={styles.itemLink}
                              to={itemHrefFromTypes(row.item.id, row.item.types)}
                            >
                              {row.item.name}
                            </Link>
                            <span className={styles.itemSub}>
                              {row.tasks.map((t) => `${t.name} ×${t.count}`).join("、")}
                            </span>
                          </div>
                        </div>
                        <div className={styles.itemCount}>
                          <span>×{row.count}</span>
                          {row.found_in_raid ? (
                            <span className={`${styles.badge} ${styles.badgeGold}`}>需带勾</span>
                          ) : (
                            <span className={`${styles.badge} ${styles.badgeNeutral}`}>不限</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : !itemSummary.choices.length ? (
                  <p className={styles.emptyText}>
                    当前范围内无需上交/寻找任务物资（已排除出售类目标）
                  </p>
                ) : null}

                <div className={styles.paneFooterNote}>
                  <span>
                    {itemSummary.deductedCount > 0
                      ? `已从 3×4 收集自动扣减「收藏家」主播物品 ${itemSummary.deductedCount} 件。`
                      : "提示：切换至 5转 / 6转 时，「收藏家」主播物品会自动扣减 3×4 收集已拥有项。"}
                  </span>
                  <Link className={styles.inlineActionLink} to={tarkovMeHref("collection")}>
                    前往 3×4 收集 →
                  </Link>
                </div>
              </>
            ) : null}

            {prepTab === "keys" ? (
              <>
                <div className={styles.subHead}>
                  <span className={styles.subMeta}>
                    共 {keyNeeds.length} 把 · 缺失 {missingKeyCount} 把（按地图/任务去重）
                  </span>
                  <Link className={styles.inlineActionLink} to={tarkovMeHref("keys")}>
                    打开钥匙管理 →
                  </Link>
                </div>
                {keyNeeds.length ? (
                  <div className={styles.keyGrid}>
                    {keyNeeds.map((keyRow) => (
                      <div key={keyRow.id} className={styles.keyCard}>
                        <div className={styles.itemMetaWrap}>
                          {keyRow.icon_link ? (
                            <img className={styles.itemThumb} src={keyRow.icon_link} alt="" />
                          ) : null}
                          <div className={styles.itemText}>
                            <Link
                              className={styles.itemLink}
                              to={itemHrefFromTypes(keyRow.id, keyRow.types)}
                            >
                              {keyRow.name}
                            </Link>
                            <span className={styles.itemSub}>
                              {keyRow.maps.map((m) => m.name).join(" / ") || "多图"} ·{" "}
                              {keyRow.tasks.map((t) => t.name).join("、")}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          className={`${styles.toggleBtn}${
                            keyRow.owned ? ` ${styles.toggleBtnOn}` : ""
                          }`}
                          onClick={() => handleToggleKeyOwn(keyRow.id)}
                        >
                          {keyRow.owned ? "已拥有" : "标记拥有"}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className={styles.emptyText}>当前范围内无需钥匙</p>
                )}
              </>
            ) : null}

            {prepTab === "hideout" ? (
              <>
                <div className={styles.subHead}>
                  <span className={styles.subMeta}>
                    待升 {hideoutSummary.steps.length} 处设施（含前置）
                    {hideoutSummary.fleaTotal != null
                      ? ` · 跳蚤估价 ≈ ${formatMoney(hideoutSummary.fleaTotal)}`
                      : ""}
                  </span>
                  <Link className={styles.inlineActionLink} to={tarkovMeHref("hideout")}>
                    打开藏身处规划 →
                  </Link>
                </div>

                {hideoutSummary.steps.length ? (
                  <div className={styles.hideoutSteps}>
                    {hideoutSummary.steps.map((step) => (
                      <Link
                        key={step.stationId}
                        className={styles.hideoutStep}
                        to={tarkovHideoutHref(step.stationSlug)}
                      >
                        <span>
                          {step.stationName} Lv.{step.fromLevel} → Lv.{step.targetLevel}
                        </span>
                        <span
                          className={`${styles.badge} ${
                            step.isDirect ? styles.badgeGold : styles.badgeNeutral
                          }`}
                        >
                          {step.isDirect ? "直需" : "前置"}
                        </span>
                      </Link>
                    ))}
                  </div>
                ) : null}

                {hideoutSummary.materials.length ? (
                  <div className={styles.itemGrid}>
                    {hideoutSummary.materials.map((mat) => (
                      <div
                        key={`${mat.id}:${mat.found_in_raid ? "fir" : "any"}`}
                        className={styles.itemCard}
                      >
                        <div className={styles.itemMetaWrap}>
                          {mat.icon_link ? (
                            <img className={styles.itemThumb} src={mat.icon_link} alt="" />
                          ) : null}
                          <div className={styles.itemText}>
                            <Link
                              className={styles.itemLink}
                              to={itemHrefFromTypes(mat.id, mat.types || [])}
                            >
                              {mat.name || mat.short_name || mat.id}
                            </Link>
                            <span className={styles.itemSub}>
                              {mat.stations.map((s) => `${s.name} Lv.${s.level}`).join("、")}
                            </span>
                          </div>
                        </div>
                        <div className={styles.itemCount}>
                          <span>×{mat.count}</span>
                          {mat.found_in_raid ? (
                            <span className={`${styles.badge} ${styles.badgeGold}`}>需带勾</span>
                          ) : (
                            <span className={`${styles.badge} ${styles.badgeNeutral}`}>
                              {mat.flea_price != null
                                ? formatMoney(mat.flea_price * mat.count)
                                : "可买"}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className={styles.emptyText}>当前范围内无需升级藏身处或已全部达标</p>
                )}
              </>
            ) : null}
          </div>

          {showHideoutQuick ? (
            <aside className={styles.hideoutQuickCard} aria-label="待升藏身处速览">
              <div className={styles.quickHead}>
                <span className={styles.quickTitle}>待升藏身处速览（含前置）</span>
                <button
                  type="button"
                  className={styles.quickJumpBtn}
                  onClick={() => setPrepTab("hideout")}
                >
                  点击切至完整材料表 →
                </button>
              </div>
              <ul className={styles.quickList}>
                {hideoutSummary.steps.map((step) => (
                  <li key={step.stationId} className={styles.quickItem}>
                    <span>
                      {step.stationName} Lv.{step.fromLevel} → Lv.{step.targetLevel}
                    </span>
                    <span
                      className={`${styles.badge} ${
                        step.isDirect ? styles.badgeGold : styles.badgeNeutral
                      }`}
                    >
                      {step.isDirect ? "直需" : "前置"}
                    </span>
                  </li>
                ))}
              </ul>
              {hideoutSummary.fleaTotal != null ? (
                <div className={styles.quickTotal}>
                  <span>预计跳蚤缺口合计</span>
                  <strong>≈ {formatMoney(hideoutSummary.fleaTotal)}</strong>
                </div>
              ) : null}
            </aside>
          ) : null}
        </div>
      </section>
    </>
  );
}
