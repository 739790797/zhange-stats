import { Alert, Input, Modal, Spin, message } from "antd";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addTarkovKeyOwn,
  addTarkovRaidRoomMark,
  bringTarkovRaidRoomKey,
  claimTarkovRaidRoomTask,
  claimTarkovRaidRoomTasks,
  clearTarkovRaidRoomMarks,
  fetchTarkovMapDetail,
  fetchTarkovMaps,
  fetchTarkovRaidPrep,
  fetchTarkovRaidPrepState,
  fetchTarkovRaidRoom,
  putTarkovRaidPrepState,
  fetchTarkovTaskDonesFor,
  joinTarkovRaidRoom,
  leaveTarkovRaidRoom,
  markTarkovRaidRoomObjectivesDone,
  unmarkTarkovRaidRoomObjectiveDone,
  putTarkovRaidRoomTaskProgress,
  removeTarkovRaidRoomMark,
  moveTarkovRaidRoomMark,
  removeTarkovRaidRoomMember,
  resetTarkovRaidRoom,
  setTarkovRaidRoomMap,
  transferTarkovRaidRoomHost,
  removeTarkovKeyOwn,
  unbringTarkovRaidRoomKey,
  unclaimTarkovRaidRoomTask,
  undoTarkovRaidRoomMark,
  type TarkovRaidRoomDetail,
} from "@/features/guides/tarkov/api/guidesApi";
import { apiError } from "@/shared/api/apiError";
import { progressQueryFn } from "../model/tarkovProgressQuery";
import {
  getTarkovGameMode,
  parseTarkovGameMode,
} from "@/features/guides/tarkov/model/tarkovGameMode";
import {
  useTarkovGameMode,
  useTarkovGameModeControls,
} from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import { useTarkovPmcFaction } from "@/features/guides/tarkov/hooks/useTarkovPmcFaction";
import { useTarkovPrestigeLevel } from "@/features/guides/tarkov/hooks/useTarkovPrestigeLevel";
import { resolveTaskPrestigeCycle } from "@/features/guides/tarkov/model/tarkovPrestige";
import { mergeRaidPrepGuideTasks } from "@/features/guides/tarkov/model/eftarkovGuide";
import {
  TARKOV_HOME_PATH,
  TARKOV_RAID_PREP_PATH,
} from "@/features/guides/tarkov/model/tarkovHomeNav";
import {
  RAID_PREP_MAX_SELECTED,
  clipRaidPrepStateObjectiveDones,
  buildRaidPrepOverlays,
  colorForTaskIndex,
  colorForUserId,
  filterRaidPrepRows,
  groupRaidPrepRowsByProgress,
  hydrateRaidPrepCatalogRows,
  planRaidPrepTaskProgressSync,
  raidPrepOnMapTaskIds,
  objectiveDonesToSkipMap,
  objectivePairsToSkipMap,
  isRaidPrepAutoMapKind,
  normalizeRaidPrepMapId,
  raidPrepMapOptions,
  raidPrepMapsEquivalent,
  raidPrepSkippedIds,
  raidPrepSkipMapsEqual,
  type RaidPrepSkipMap,
  roomObjectiveMarksForCompletedTasks,
  raidPrepObjectiveDoneLegacyScopes,
  raidPrepObjectiveDoneScope,
  readRaidPrepObjectiveDoneWithLegacy,
  raidPrepSkipMapForViewer,
  skipMapToObjectiveDones,
  pinSelectedRaidPrepRows,
  selectedTasksFromCatalog,
  settleRaidPrepSelection,
} from "@/features/guides/tarkov/model/tarkovRaidPrep";
import { useRaidPrepObjectiveDone } from "@/features/guides/tarkov/hooks/useRaidPrepObjectiveDone";
import {
  TARKOV_TASK_PROGRESS_EVENT,
  type TarkovTaskProgressDetail,
} from "@/features/guides/tarkov/model/tarkovLiveWatch";
import { TarkovLogSyncRangeModal } from "@/features/guides/tarkov/components/TarkovLogSyncRangeModal";
import { useTarkovLogSyncDialog } from "@/features/guides/tarkov/hooks/useTarkovLogSyncDialog";
import {
  useTarkovLastLogMapId,
  useTarkovLastLogPhase,
} from "@/features/guides/tarkov/hooks/useTarkovLiveWatch";
import { useRaidPrepGeometry } from "@/features/guides/tarkov/hooks/useRaidPrepGeometry";
import { useRaidRoomSession } from "@/features/guides/tarkov/hooks/useRaidRoomSession";
import { getTarkovProgressSession } from "../model/tarkovProgressOwner";
import {
  enqueueTarkovKeyOwnOp,
  getTarkovKeyOwnProjected,
} from "@/features/guides/tarkov/model/tarkovKeyPacks";
import {
  loadTaskDoneIds,
  loadTaskStartedIds,
  resolveAccountTaskProgress,
} from "@/features/guides/tarkov/model/tarkovTaskTree";
import {
  mergeObjectivePairs,
  mergeSkipMapsIfChanged,
  sameRaidPrepStateBody,
  type RaidPrepStateBody,
} from "@/features/guides/tarkov/model/tarkovObjectivePairs";
import {
  RAID_PREP_DRAFT_MAX_RETRIES,
  RAID_PREP_DRAFT_RETRY_DELAYS_MS,
  beginRaidPrepWrite,
  clearRaidPrepDraft,
  clearRaidPrepDraftIfMatches,
  describeRaidPrepNormalizationDiff,
  enqueueRaidPrepWrite,
  raidPrepPersistScopeKey,
  raidPrepStateBodyFromResponse,
  readRaidPrepDraft,
  sameCanonicalRaidPrepStateBody,
  serializeRaidPrepStateBody,
  writeRaidPrepDraft,
  type RaidPrepStatePayload,
} from "@/features/guides/tarkov/model/tarkovRaidPrepPersist";
import { useTarkovRaidTaskActions } from "@/features/guides/tarkov/hooks/useTarkovRaidTaskActions";
import { useStableValue } from "@/features/guides/tarkov/hooks/useStableValue";
import {
  sameMemberPhases,
  sameRaidRoomPhaseList as sameRaidRoomPhaseListOf,
  sameRaidRoomPhases,
} from "@/features/guides/tarkov/model/tarkovStableValues";
import {
  applyRoomSnapshot,
  mergeLocalPresenceClient,
  groupClaimsByTask,
  raidRoomTasksCountingTowardMapCap,
  claimTaskIdsForUser,
  overlayRaidRoomLocalPhase,
  raidRoomPickDockMapId,
  raidRoomViewerMapSlug,
  readRaidRoomViewMap,
  writeRaidRoomViewMap,
  patchRaidRoomKeyOwns,
  userBroughtKey,
  isTypingTarget,
  mergeBoardMarks,
  normalizeMarkLabel,
  shouldSuppressLocalPlayerFix,
  strokeContentFingerprint,
  type RaidRoomLogPhase,
  type RaidRoomMarkLike,
  type StrokePoint,
  type TarkovMapDrawMode,
} from "@/features/guides/tarkov/model/tarkovRaidRooms";
import { useDocumentHidden, visibleRefetchInterval } from "@/shared/hooks/visibleRefetchInterval";
import {
  TarkovRaidPrepFilters,
  TarkovShotDirButton,
} from "@/features/guides/tarkov/components/TarkovRaidPrepFilters";
import { TarkovRaidPrepTaskGroups } from "@/features/guides/tarkov/components/TarkovRaidPrepTaskGroups";
import { TarkovRaidPrepSummary } from "@/features/guides/tarkov/components/TarkovRaidPrepSummary";
import { TarkovRaidPrepGuideOverview } from "@/features/guides/tarkov/components/TarkovRaidPrepGuideOverview";
import { TarkovRaidPrepTaskCard } from "@/features/guides/tarkov/components/TarkovRaidPrepTaskCard";
import { TarkovRaidRoomOverlapBoard } from "@/features/guides/tarkov/components/TarkovRaidRoomOverlapBoard";
import { TarkovRaidRoomChannelRoster } from "@/features/guides/tarkov/components/TarkovRaidRoomChannelRoster";
import { TarkovRaidSessionMap } from "@/features/guides/tarkov/components/TarkovRaidSessionMap";
import { TarkovMapDrawToolbar } from "@/features/guides/tarkov/components/TarkovMapDrawToolbar";
import { TarkovRaidWorkspace } from "@/features/guides/tarkov/components/TarkovRaidWorkspace";
import { useTarkovGoonTracker } from "@/features/guides/tarkov/hooks/useTarkovGoonTracker";
import { type GoonStatusLike } from "@/features/guides/tarkov/model/tarkovGoonTracker";
import { TarkovGoonSightingHint } from "@/features/guides/tarkov/components/TarkovGoonTrackerBanner";
import { TarkovLoginPrompt } from "@/features/guides/tarkov/components/TarkovLoginPrompt";
import { useAuthStore } from "@/features/auth/model/authStore";
import catalogCss from "./TarkovItemCatalogPanel.module.css";
import styles from "./TarkovRaidPrepPanel.module.css";

export function TarkovRaidRoomPanel({ publicId }: { publicId: string }) {
  return <RoomPanelSession key={publicId} publicId={publicId} />;
}

function RoomPanelSession({ publicId }: { publicId: string }) {
  const selectedMode = useTarkovGameMode();
  const { setMode: setGameMode } = useTarkovGameModeControls();
  const { faction } = useTarkovPmcFaction();
  const { prestigeLevel } = useTarkovPrestigeLevel();
  const [showAllPrestige, setShowAllPrestige] = useState(false);
  const navigate = useNavigate();
  const token = Boolean(useAuthStore((s) => s.user));
  const queryClient = useQueryClient();
  const [session] = useState(getTarkovProgressSession);
  const me = useAuthStore((s) => s.user);
  const [room, setRoom] = useState<TarkovRaidRoomDetail | null>(null);
  const [keyword, setKeyword] = useState("");
  const [query, setQuery] = useState("");
  const [tool, setTool] = useState<TarkovMapDrawMode>("pan");
  const [brushColor, setBrushColor] = useState("");
  const tempMarkIdRef = useRef(-1);
  const localMarkColorsRef = useRef<Map<string, string>>(new Map());
  const [progressTick, setProgressTick] = useState(0);
  const meIdRef = useRef(me?.id);
  meIdRef.current = me?.id;
  const [pendingMarks, setPendingMarks] = useState<RaidRoomMarkLike[]>([]);
  const hidden = useDocumentHidden();
  const lastLogMapId = useTarkovLastLogMapId();
  const lastLogPhase = useTarkovLastLogPhase();
  const logSync = useTarkovLogSyncDialog();
  const autoClaimKeyRef = useRef("");
  const [error, setError] = useState("");
  const [sidebarsOpen, setSidebarsOpen] = useState(true);
  const [statsOpen, setStatsOpen] = useState(false);
  const [viewMapId, setViewMapId] = useState(() => readRaidRoomViewMap(publicId));
  const [pickingMap, setPickingMap] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [joinPassword, setJoinPassword] = useState("");
  // 已入座时以房间为准。跨标签切换到其它模式再自动对齐时，不加载另一份本机步骤。
  const roomMode = room?.is_member && room.game_mode ? parseTarkovGameMode(room.game_mode) : null;
  const gameMode = roomMode ?? selectedMode;
  const aligned = gameMode === selectedMode;
  const objDoneScope = raidPrepObjectiveDoneScope(viewMapId, gameMode, me?.id);
  const objDoneLegacy = useMemo(
    () => raidPrepObjectiveDoneLegacyScopes(viewMapId, publicId),
    [publicId, viewMapId],
  );
  const [objDone, toggleObjDoneLocal, replaceObjDone] = useRaidPrepObjectiveDone(
    objDoneScope,
    objDoneLegacy,
  );
  const objSeedKeyRef = useRef("");
  const onUserObjectiveToggleRef = useRef<
    (taskId: string, objectiveId: string, checked: boolean) => void
  >(() => {});
  /** 新请求发出后，不接纳旧确认，已排队的旧勾选也不再写回。 */
  const objectiveSaveGenRef = useRef(0);
  const mountedRef = useRef(true);
  const lastSavedRef = useRef<{ key: string; serialized: string } | null>(null);
  const draftRestoredRef = useRef("");
  const retryTimerRef = useRef<number | null>(null);
  const retryCountRef = useRef(0);
  const errorNotifiedRef = useRef(false);
  const unmountDraftRef = useRef<{
    userId: number;
    gameMode: string;
    mapId: string;
    session: typeof session;
    body: RaidPrepStatePayload;
  } | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (retryTimerRef.current != null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      const pending = unmountDraftRef.current;
      if (
        pending &&
        pending.session.userId === pending.userId &&
        pending.session.isCurrent() &&
        getTarkovGameMode() === pending.gameMode
      ) {
        writeRaidPrepDraft(pending.userId, pending.gameMode, pending.mapId, pending.body);
      }
    };
  }, []);
  const lastProgressKeyRef = useRef("");
  const autoMapSigRef = useRef("");
  const accountPhaseSigRef = useRef("");
  const accountPhaseReadyRef = useRef(false);
  const publishViewSigRef = useRef("");

  // 房间的 PVP/PVE 在建房时定死；进房后把顶栏切到房间模式，
  // 否则任务目录、进度重叠、房间码都会按另一个模式算。
  useEffect(() => {
    if (!aligned) setGameMode(gameMode);
  }, [aligned, gameMode, setGameMode]);

  const mapId = viewMapId;
  const canEdit = Boolean(room?.is_member && mapId && aligned);
  const scope = useMemo(
    () => ({
      key: objDoneScope,
      enabled: canEdit,
      active: false,
      userDirty: false,
      pending: null as RaidPrepStateBody | null,
    }),
    [objDoneScope, canEdit],
  );
  useLayoutEffect(() => {
    scope.active = scope.enabled && !!scope.key;
    return () => {
      scope.active = false;
    };
  }, [scope]);
  const current = useCallback(
    () =>
      scope.active &&
      session.userId === me?.id &&
      session.isCurrent() &&
      getTarkovGameMode() === gameMode,
    [scope, session, me?.id, gameMode],
  );
  const mapIdRef = useRef(mapId);
  mapIdRef.current = mapId;
  useEffect(() => {
    setViewMapId(readRaidRoomViewMap(publicId));
    setPendingMarks([]);
  }, [publicId]);
  const showOverlap = !mapId;
  const needDynamicMapList = showOverlap || statsOpen || !normalizeRaidPrepMapId(mapId);
  const mapsQuery = useQuery({
    queryKey: ["guides-tarkov-maps", gameMode],
    queryFn: fetchTarkovMaps,
    staleTime: 5 * 60_000,
    retry: 1,
    enabled: needDynamicMapList,
  });
  const mapOptions = useMemo(
    () => raidPrepMapOptions(mapsQuery.data?.items),
    [mapsQuery.data?.items],
  );
  const { status: goonStatus } = useTarkovGoonTracker();
  const overlapSlugs = useMemo(
    () => (room?.map_overlap || []).map((row) => row.map_slug).filter(Boolean),
    [room?.map_overlap],
  );
  const defaultDockMapId = useMemo(
    () =>
      raidRoomPickDockMapId({
        goonStatus: goonStatus as GoonStatusLike | undefined,
        overlapSlugs,
        mapOptionIds: mapOptions.map((item) => item.id),
        currentMapId: mapId,
      }),
    [goonStatus, mapId, mapOptions, overlapSlugs],
  );
  const dockMapId = showOverlap ? defaultDockMapId : mapId;
  const canClaimOnDock = Boolean(canEdit && mapId && dockMapId === mapId);
  const roomObjDonesRef = useRef(room?.objective_dones);
  roomObjDonesRef.current = room?.objective_dones;

  /* 只跟 token / 房间身份重连，快照更新不要拆掉 WS */
  // 会话要排在 roomQuery 前面：refetchInterval 读 wsLive，声明在下面就成 TDZ
  // （缓存热时首次渲染 roomQuery 会立刻算 refetchInterval）。
  const refetchRoomRef = useRef<() => void>(() => {});
  const isMember = Boolean(room?.is_member);
  const clearPendingMarks = useCallback(() => setPendingMarks([]), []);
  const { wsRef, wsGen, wsLive, wsStopReason, logPhases, logPhaseRoomRef, sendLogPhase } =
    useRaidRoomSession({
      publicId,
      token,
      isMember,
      meId: me?.id,
      mapIdRef,
      setRoom,
      refetch: () => void refetchRoomRef.current(),
      clearPendingMarks,
    });

  const roomQuery = useQuery({
    queryKey: ["guides-tarkov-raid-room", publicId],
    queryFn: () => fetchTarkovRaidRoom(publicId),
    retry: 1,
    refetchInterval: (query) =>
      query.state.data?.is_member && !wsLive ? visibleRefetchInterval(30_000, hidden) : false,
  });
  refetchRoomRef.current = roomQuery.refetch;

  useEffect(() => {
    if (roomQuery.data) {
      const next = roomQuery.data;
      setRoom((current) => applyRoomSnapshot(current, next, publicId, meIdRef.current));
    }
  }, [publicId, roomQuery.data]);

  useEffect(() => {
    accountPhaseSigRef.current = "";
    accountPhaseReadyRef.current = false;
  }, [publicId]);

  useEffect(() => {
    if (room?.is_member && lastLogPhase) sendLogPhase(lastLogPhase);
  }, [lastLogPhase, room?.is_member, sendLogPhase]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      setQuery(keyword.trim());
    }, 300);
    return () => window.clearTimeout(handle);
  }, [keyword]);

  const prepQuery = useQuery({
    queryKey: ["guides-tarkov-raid-prep", gameMode, dockMapId],
    queryFn: () => fetchTarkovRaidPrep({ map: dockMapId, gameMode }),
    enabled: Boolean(dockMapId),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const taskDonesQuery = useQuery({
    queryKey: ["guides-tarkov-task-dones", gameMode],
    queryFn: progressQueryFn(session, () => fetchTarkovTaskDonesFor(gameMode)),
    staleTime: 30_000,
    enabled: Boolean(me),
  });
  const stateKey = useMemo(
    () => ["guides-tarkov-raid-prep-state", gameMode, mapId] as const,
    [gameMode, mapId],
  );
  const stateQuery = useQuery({
    queryKey: stateKey,
    queryFn: (ctx) =>
      progressQueryFn(session, () => fetchTarkovRaidPrepState(mapId, gameMode, ctx.signal))(ctx),
    enabled: canEdit && !!me,
    staleTime: 30_000,
  });
  // 每次变化只解析一次账号进度账（内部要读 6 遍 localStorage）；下面都从这一份派生。
  const accountProgress = useMemo(() => {
    void progressTick;
    return resolveAccountTaskProgress(taskDonesQuery.data, gameMode);
  }, [gameMode, progressTick, taskDonesQuery.data]);
  const doneTaskIds = accountProgress.done;
  const startedTaskIds = accountProgress.started;
  const doneTaskSet = useMemo(() => new Set(doneTaskIds), [doneTaskIds]);
  const startedTaskSet = useMemo(() => new Set(startedTaskIds), [startedTaskIds]);
  const objDoneView = useMemo(
    () => raidPrepSkipMapForViewer(objDone, accountProgress.objectives),
    [accountProgress.objectives, objDone],
  );

  const mapQuery = useQuery({
    queryKey: ["guides-tarkov-map", gameMode, mapId],
    queryFn: () => fetchTarkovMapDetail(mapId),
    enabled: Boolean(mapId && aligned),
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const claimedKey = (room?.claims || [])
    .map((row) => row.task_id)
    .filter(Boolean)
    .sort()
    .join(",");
  const claimedIds = useMemo(() => claimedKey.split(",").filter(Boolean), [claimedKey]);
  const geometry = useRaidPrepGeometry(mapId, claimedIds);

  const applyRoom = useCallback(
    (next: TarkovRaidRoomDetail) => {
      setRoom((current) => applyRoomSnapshot(current, next, publicId, meIdRef.current));
      setError("");
    },
    [publicId],
  );

  const run = useCallback(
    async (action: () => Promise<TarkovRaidRoomDetail>) => {
      try {
        applyRoom(await action());
        return true;
      } catch (exc) {
        setError(apiError(exc, "操作失败"));
        return false;
      }
    },
    [applyRoom],
  );
  const runQuiet = useCallback(
    async (action: () => Promise<TarkovRaidRoomDetail>) => {
      try {
        applyRoom(await action());
        return true;
      } catch {
        return false;
      }
    },
    [applyRoom],
  );

  useEffect(() => {
    if (!token || !publicId || !room?.is_member || !aligned) return undefined;
    let cancelled = false;
    const push = () => {
      if (!session.isCurrent() || getTarkovGameMode() !== gameMode) return;
      const started = loadTaskStartedIds(gameMode);
      const done = loadTaskDoneIds(gameMode);
      const key = `${publicId}:${gameMode}:${started.join(",")}|${done.join(",")}`;
      if (key === lastProgressKeyRef.current) return;
      lastProgressKeyRef.current = key;
      void putTarkovRaidRoomTaskProgress(publicId, {
        started_ids: started,
        done_ids: done,
      })
        .then((next) => {
          if (!cancelled && session.isCurrent()) applyRoom(next);
        })
        .catch((exc) => {
          if (cancelled || !session.isCurrent()) return;
          lastProgressKeyRef.current = "";
          setError(apiError(exc, "同步进行中任务失败"));
        });
    };
    push();
    const onProgress = (event: Event) => {
      const detail = (event as CustomEvent<TarkovTaskProgressDetail>).detail;
      if (!detail || detail.mode !== gameMode) return;
      setProgressTick((n) => n + 1);
      push();
    };
    window.addEventListener(TARKOV_TASK_PROGRESS_EVENT, onProgress);
    return () => {
      cancelled = true;
      window.removeEventListener(TARKOV_TASK_PROGRESS_EVENT, onProgress);
    };
  }, [aligned, applyRoom, gameMode, publicId, room?.is_member, session, token]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTypingTarget(event.target)) return;
      if (event.key === "Escape") {
        setTool("pan");
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (canEdit) void run(() => undoTarkovRaidRoomMark(publicId));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canEdit, publicId, run]);

  const resetMut = useMutation({
    mutationFn: () => resetTarkovRaidRoom(publicId),
    onSuccess: () => navigate(TARKOV_HOME_PATH),
    onError: (exc) => setError(apiError(exc, "清空房间失败")),
  });
  const kickMut = useMutation({
    mutationFn: (userId: number) => removeTarkovRaidRoomMember(publicId, userId),
    onSuccess: (next) => applyRoom(next),
    onError: (exc) => setError(apiError(exc, "移除失败")),
  });
  const transferMut = useMutation({
    mutationFn: (userId: number) => transferTarkovRaidRoomHost(publicId, userId),
    onSuccess: (next) => {
      applyRoom(next);
      if (!next.is_host) setManageOpen(false);
    },
    onError: (exc) => setError(apiError(exc, "转让房主失败")),
  });
  const leaveMut = useMutation({
    mutationFn: () => leaveTarkovRaidRoom(publicId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["guides-tarkov-raid-rooms"] });
      navigate(TARKOV_RAID_PREP_PATH);
    },
    onError: (exc) => setError(apiError(exc, "离开失败")),
  });
  const joinMut = useMutation({
    onMutate: () => ({ userId: me?.id, generation: room?.service_generation }),
    mutationFn: () =>
      joinTarkovRaidRoom(publicId, {
        gameMode,
        password: joinPassword.trim() || undefined,
      }),
    onSuccess: (next, _variables, preview) => {
      if (!preview?.userId || meIdRef.current !== preview.userId || !session.isCurrent()) return;
      // 未入座时没有 WS 首帧。仅允许本次主动加入把原来的预览换成自己的成员快照。
      setRoom((current) => {
        if (!current || current.is_member || current.service_generation !== preview.generation)
          return current;
        const joined = applyRoomSnapshot(current, next, publicId, preview.userId, true);
        return joined?.is_member ? joined : current;
      });
      setJoinPassword("");
      setError("");
    },
    onError: (exc) => setError(apiError(exc, "加入失败")),
  });
  const claims = room?.claims;
  const myClaimIds = useMemo(() => claimTaskIdsForUser(claims, me?.id), [claims, me?.id]);
  const myClaims = useMemo(() => new Set(myClaimIds), [myClaimIds]);
  const groups = useMemo(() => groupClaimsByTask(claims), [claims]);
  const participantsByTask = useMemo(() => {
    const map = new Map<string, Array<{ name: string; userId: number }>>();
    for (const group of groups) {
      map.set(
        group.taskId,
        group.userIds.map((userId, index) => ({
          userId,
          name: group.names[index],
        })),
      );
    }
    return map;
  }, [groups]);
  const catalog = useMemo(() => prepQuery.data?.items ?? [], [prepQuery.data]);
  const onMapTaskIds = useMemo(
    () => (prepQuery.isSuccess ? raidPrepOnMapTaskIds(catalog) : null),
    [catalog, prepQuery.isSuccess],
  );
  const mapCapTaskIds = useMemo(
    () =>
      raidRoomTasksCountingTowardMapCap(
        groups.map((row) => row.taskId),
        onMapTaskIds,
      ),
    [groups, onMapTaskIds],
  );
  const catalogRich = useMemo(
    () => hydrateRaidPrepCatalogRows(catalog, geometry.byId),
    [catalog, geometry.byId],
  );
  const selectedTasks = useMemo(
    () =>
      filterRaidPrepRows(
        selectedTasksFromCatalog(
          catalogRich,
          groups.map((row) => row.taskId),
        ),
        { faction },
      ),
    [catalogRich, faction, groups],
  );
  const overlayTasks = geometry.items;
  const onUserObjectiveToggle = useCallback(
    (taskId: string, objectiveId: string, checked: boolean) => {
      onUserObjectiveToggleRef.current(taskId, objectiveId, checked);
    },
    [],
  );
  const {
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
  } = useTarkovRaidTaskActions({
    enabled: canEdit,
    gameMode,
    mapId,
    catalog: catalogRich,
    doneSet: doneTaskSet,
    startedSet: startedTaskSet,
    objDone,
    objDoneView,
    replaceObjDone,
    toggleObjDoneLocal,
    onUserObjectiveToggle,
    overlayTasks,
    ensureGeometry: geometry.ensure,
    locateResetKey: mapId,
  });
  const guideTasks = useMemo(
    () => mergeRaidPrepGuideTasks(selectedTasks, catalogRich, guideTaskId),
    [catalogRich, guideTaskId, selectedTasks],
  );
  const claimedTaskIdSet = useMemo(() => new Set(groups.map((row) => row.taskId)), [groups]);
  const hasPrestigeTasks = useMemo(
    () => catalogRich.some((row) => resolveTaskPrestigeCycle(row) > 0),
    [catalogRich],
  );
  const rows = useMemo(
    () =>
      filterRaidPrepRows(catalogRich, {
        q: query,
        faction,
        prestigeLevel,
        showAllPrestige,
        keepIds: claimedTaskIdSet,
      }),
    [catalogRich, claimedTaskIdSet, faction, prestigeLevel, query, showAllPrestige],
  );
  const statusGroups = useMemo(() => {
    const grouped = groupRaidPrepRowsByProgress(rows, doneTaskSet, startedTaskSet);
    return {
      active: pinSelectedRaidPrepRows(grouped.active, myClaims),
      todo: pinSelectedRaidPrepRows(grouped.todo, myClaims),
      done: pinSelectedRaidPrepRows(grouped.done, myClaims),
    };
  }, [doneTaskSet, myClaims, rows, startedTaskSet]);
  const overlayTasksRef = useRef(overlayTasks);
  overlayTasksRef.current = overlayTasks;
  const overlays = useMemo(() => buildRaidPrepOverlays(overlayTasks, mapId), [overlayTasks, mapId]);
  const markQueueRef = useRef(Promise.resolve());
  const flushCompletedTaskMarks = useCallback(
    (completedIds: readonly string[]) => {
      if (!completedIds.length) return;
      markQueueRef.current = markQueueRef.current
        .then(async () => {
          if (!current() || !mapIdRef.current) return;
          const pending = roomObjectiveMarksForCompletedTasks(
            completedIds,
            overlayTasksRef.current,
            mapIdRef.current,
            roomObjDonesRef.current,
            meIdRef.current,
          );
          if (!pending.length) return;
          const extra = new Map<string, Set<string>>();
          for (const row of pending) {
            const bucket = new Set(extra.get(row.taskId) || []);
            bucket.add(row.objectiveId);
            extra.set(row.taskId, bucket);
          }
          const stored = readRaidPrepObjectiveDoneWithLegacy(objDoneScope, objDoneLegacy);
          const merged = mergeSkipMapsIfChanged(stored, extra);
          const next = adoptObjectiveSkip(stored, merged);
          if (next) replaceObjDone(next);
          await run(() =>
            markTarkovRaidRoomObjectivesDone(
              publicId,
              pending.map((row) => ({
                task_id: row.taskId,
                objective_id: row.objectiveId,
              })),
            ),
          );
        })
        .catch(() => {
          /* 单次失败不堵后续日志回填 */
        });
    },
    [adoptObjectiveSkip, current, objDoneLegacy, objDoneScope, publicId, replaceObjDone, run],
  );

  useEffect(() => {
    const onProgress = (event: Event) => {
      const detail = (event as CustomEvent<TarkovTaskProgressDetail>).detail;
      if (!detail || detail.mode !== gameMode || !current()) return;
      setProgressTick((n) => n + 1);
      flushCompletedTaskMarks(detail.completedIds || []);
      const stored = readRaidPrepObjectiveDoneWithLegacy(objDoneScope, objDoneLegacy);
      let next: RaidPrepSkipMap | null;
      if (detail.source === "hydrate" && detail.objectives !== undefined) {
        const fromServer = objectivePairsToSkipMap([...detail.objectives]);
        const target = raidPrepSkipMapsEqual(stored, fromServer) ? null : fromServer;
        next = adoptObjectiveSkip(stored, target);
      } else {
        const merged = mergeObjectivePairs(stored, detail.objectives);
        next = adoptObjectiveSkip(stored, merged);
      }
      if (next) replaceObjDone(next);
      if (!canEdit) return;
      const settled = settleRaidPrepSelection({
        selectedIds: myClaimIds,
        completedIds: detail.completedIds?.length ? detail.completedIds : detail.done,
      });
      for (const id of settled.removedIds) {
        void runQuiet(() => unclaimTarkovRaidRoomTask(publicId, id));
      }
    };
    window.addEventListener(TARKOV_TASK_PROGRESS_EVENT, onProgress);
    return () => window.removeEventListener(TARKOV_TASK_PROGRESS_EVENT, onProgress);
  }, [
    canEdit,
    current,
    adoptObjectiveSkip,
    flushCompletedTaskMarks,
    gameMode,
    myClaimIds,
    objDoneLegacy,
    objDoneScope,
    publicId,
    replaceObjDone,
    runQuiet,
  ]);

  useEffect(() => {
    if (!canEdit || !mapId || !claimedKey) return;
    const localDone = new Set(loadTaskDoneIds(gameMode));
    flushCompletedTaskMarks(
      overlayTasksRef.current.map((task) => task.id).filter((id) => localDone.has(id)),
    );
  }, [canEdit, claimedKey, flushCompletedTaskMarks, gameMode, geometry.items, mapId]);
  const colorByTask = useMemo(() => {
    const map = new Map<string, string>();
    groups.forEach((group, index) => {
      map.set(group.taskId, colorForTaskIndex(index));
    });
    return map;
  }, [groups]);
  const currentMap = mapOptions.find((item) => item.id === mapId);
  const dockMapLabel = mapOptions.find((item) => item.id === dockMapId)?.label || dockMapId;
  const mapLabel = mapQuery.data?.name || currentMap?.label || mapId;
  const title = (room?.title || "").trim() || (room?.host_display_name || "").trim() || "房间";
  const members = useMemo(
    () =>
      room?.occupants?.length
        ? room.occupants
        : (room?.members || []).filter((row) => row.in_room !== false),
    [room?.occupants, room?.members],
  );
  const seatedActing = useMemo(() => {
    const fromMembers = (room?.members || []).filter((row) => row.in_room !== false);
    const rows = fromMembers.length ? fromMembers : members;
    return rows.map((row) => {
      if (row.user_id !== me?.id) return row;
      return {
        ...row,
        online: Boolean(row.online || wsLive),
        clients: mergeLocalPresenceClient(row.clients, wsLive, "web"),
      };
    });
  }, [members, me?.id, room?.members, wsLive]);
  const displayLogPhases = useStableValue(
    useMemo(
      () => overlayRaidRoomLocalPhase(logPhases, me?.id, lastLogPhase),
      [lastLogPhase, logPhases, me?.id],
    ),
    sameRaidRoomPhaseListOf,
  );
  const phaseByUser = useStableValue(
    useMemo(() => {
      const map = new Map<number, RaidRoomLogPhase>();
      for (const row of displayLogPhases) map.set(row.userId, row);
      return map;
    }, [displayLogPhases]),
    sameRaidRoomPhases,
  );
  const hideLocalFix = shouldSuppressLocalPlayerFix({
    viewMapId: mapId,
    logMapId: lastLogPhase?.mapId || lastLogMapId,
    phaseKind: lastLogPhase?.kind,
  });

  const askChangeMap = () => {
    setStatsOpen(true);
  };

  const pickOwnMap = useCallback(
    (nextMap: string) => {
      const slug =
        normalizeRaidPrepMapId(nextMap) ||
        mapOptions.find((item) => raidPrepMapsEquivalent(item.id, nextMap))?.id ||
        "";
      if (!slug || pickingMap) return;
      if (mapId && raidPrepMapsEquivalent(slug, mapId)) {
        setStatsOpen(false);
        return;
      }
      const previous = mapIdRef.current;
      setPickingMap(true);
      mapIdRef.current = slug;
      writeRaidRoomViewMap(publicId, slug);
      setViewMapId(slug);
      setPendingMarks([]);
      void run(() => setTarkovRaidRoomMap(publicId, slug))
        .then((ok) => {
          if (ok || mapIdRef.current !== slug) return;
          mapIdRef.current = previous;
          writeRaidRoomViewMap(publicId, previous);
          setViewMapId(previous);
        })
        .finally(() => {
          setPickingMap(false);
          setStatsOpen(false);
        });
    },
    [mapId, mapOptions, pickingMap, publicId, run],
  );

  const serverViewMap = raidRoomViewerMapSlug(room?.view_maps, me?.id);
  useEffect(() => {
    // 只在服务端查看图变化时跟上。本地刚选的图还没回到响应里，不能拿旧的服务端值盖掉。
    if (!room?.is_member) return;
    const current = mapIdRef.current;
    if (!serverViewMap) {
      if (!current) return;
      const sig = `publish:${publicId}:${current}`;
      if (publishViewSigRef.current === sig) return;
      publishViewSigRef.current = sig;
      void run(() => setTarkovRaidRoomMap(publicId, current));
      return;
    }
    if (current && raidPrepMapsEquivalent(serverViewMap, current)) return;
    const slug = normalizeRaidPrepMapId(serverViewMap) || serverViewMap;
    mapIdRef.current = slug;
    writeRaidRoomViewMap(publicId, slug);
    setViewMapId(slug);
  }, [publicId, room?.is_member, run, serverViewMap]);
  useEffect(() => {
    if (!room?.is_member || !me?.id || logPhaseRoomRef.current !== publicId) return;
    const mine = logPhases.find((row) => row.userId === me.id);
    if (!mine) return;
    const kind = (mine.kind || "").trim();
    const mapSlug = normalizeRaidPrepMapId(mine.mapId || "");
    const sig = `${publicId}:${kind}:${mapSlug}:${mine.raidId || ""}`;
    const changed = accountPhaseReadyRef.current && accountPhaseSigRef.current !== sig;
    const first = !accountPhaseReadyRef.current;
    accountPhaseSigRef.current = sig;
    accountPhaseReadyRef.current = true;
    const entered = kind === "match_found" || kind === "raid_starting" || kind === "raid_started";
    const leaving = kind === "raid_exited" || kind === "matching_aborted";
    if ((changed || first) && entered && mapSlug) {
      if (mapIdRef.current && raidPrepMapsEquivalent(mapSlug, mapIdRef.current)) return;
      writeRaidRoomViewMap(publicId, mapSlug);
      setViewMapId(mapSlug);
      return;
    }
    if (changed && leaving && mapIdRef.current) {
      writeRaidRoomViewMap(publicId, "");
      setViewMapId("");
    }
  }, [logPhases, logPhaseRoomRef, me?.id, publicId, room?.is_member]);

  useEffect(() => {
    autoMapSigRef.current = "";
    autoClaimKeyRef.current = "";
  }, [publicId]);
  useEffect(() => {
    if (!room?.is_member || !isRaidPrepAutoMapKind(lastLogPhase?.kind)) return;
    const next = normalizeRaidPrepMapId(lastLogPhase?.mapId || lastLogMapId || "");
    if (!next || pickingMap) return;
    // 先记下这一局：已经在这张图上时也算跟过，手动换图后不要被同一条日志拉回去。
    const sig = `${publicId}:${next}:${lastLogPhase?.kind || ""}:${lastLogPhase?.raidId || ""}`;
    if (autoMapSigRef.current === sig) return;
    autoMapSigRef.current = sig;
    if (mapIdRef.current && raidPrepMapsEquivalent(next, mapIdRef.current)) return;
    pickOwnMap(next);
  }, [
    lastLogMapId,
    lastLogPhase?.kind,
    lastLogPhase?.mapId,
    lastLogPhase?.raidId,
    pickOwnMap,
    pickingMap,
    publicId,
    room?.is_member,
  ]);

  const toggleClaim = useCallback(
    (taskId: string) => {
      if (!canClaimOnDock) return;
      if (myClaims.has(taskId)) {
        void run(() => unclaimTarkovRaidRoomTask(publicId, taskId));
        return;
      }
      if (doneTaskSet.has(taskId)) {
        return;
      }
      if (!mapCapTaskIds.includes(taskId) && mapCapTaskIds.length >= RAID_PREP_MAX_SELECTED) {
        setError(`最多勾选 ${RAID_PREP_MAX_SELECTED} 个任务`);
        return;
      }
      void run(() => claimTarkovRaidRoomTask(publicId, taskId));
    },
    [canClaimOnDock, doneTaskSet, mapCapTaskIds, myClaims, publicId, run],
  );

  useEffect(() => {
    if (!current() || !mapId || dockMapId !== mapId || !room?.is_member || !prepQuery.isSuccess)
      return;
    const key = `${publicId}:${mapId}:${gameMode}`;
    if (autoClaimKeyRef.current === key) return;
    // 进房（或换到这张图）只勾一次。之后取消勾选不再按进行中补回。
    autoClaimKeyRef.current = key;
    const plan = planRaidPrepTaskProgressSync({
      catalogIds: raidPrepOnMapTaskIds(catalog),
      selectedIds: myClaimIds,
      startedIds: loadTaskStartedIds(gameMode),
      doneIds: loadTaskDoneIds(gameMode),
      occupiedIds: mapCapTaskIds,
    });
    if (!plan.addedIds.length) return;
    void runQuiet(() => claimTarkovRaidRoomTasks(publicId, plan.addedIds));
  }, [
    current,
    catalog,
    dockMapId,
    gameMode,
    mapCapTaskIds,
    mapId,
    myClaimIds,
    prepQuery.isSuccess,
    publicId,
    room?.is_member,
    runQuiet,
  ]);

  const toggleKeyBring = useCallback(
    (itemId: string) => {
      if (!canEdit) return;
      if (userBroughtKey(room?.key_brings, itemId, me?.id)) {
        void run(() => unbringTarkovRaidRoomKey(publicId, itemId));
        return;
      }
      void run(() => bringTarkovRaidRoomKey(publicId, itemId));
    },
    [canEdit, me?.id, publicId, room?.key_brings, run],
  );
  const toggleKeyOwn = useCallback(
    async (itemId: string) => {
      if (!me || session.userId !== me.id || !session.isCurrent()) return;
      const baseConfirmed = (room?.key_owns ?? [])
        .filter((row) => row.user_id === me.id && row.item_id)
        .map((row) => String(row.item_id));
      const projectedBefore = getTarkovKeyOwnProjected(session, baseConfirmed);
      const have = projectedBefore.includes(itemId);
      const name = (me.display_name || me.username || "").trim() || `用户${me.id}`;
      const user = { userId: me.id, name };
      setRoom((current) =>
        current
          ? {
              ...current,
              key_owns: patchRaidRoomKeyOwns(current.key_owns, itemId, user, !have),
            }
          : current,
      );
      try {
        const projected = await enqueueTarkovKeyOwnOp(
          queryClient,
          session,
          baseConfirmed,
          itemId,
          (curHave) => (curHave ? removeTarkovKeyOwn(itemId) : addTarkovKeyOwn(itemId)),
          { rethrowOnError: true },
        );
        if (!session.isCurrent()) return;
        setRoom((current) =>
          current
            ? {
                ...current,
                key_owns: patchRaidRoomKeyOwns(
                  current.key_owns,
                  itemId,
                  user,
                  projected.includes(itemId),
                ),
              }
            : current,
        );
      } catch (exc) {
        if (!session.isCurrent()) return;
        const afterProjected = getTarkovKeyOwnProjected(session, baseConfirmed);
        setRoom((current) =>
          current
            ? {
                ...current,
                key_owns: patchRaidRoomKeyOwns(
                  current.key_owns,
                  itemId,
                  user,
                  afterProjected.includes(itemId),
                ),
              }
            : current,
        );
        setError(apiError(exc, "更新钥匙拥有失败"));
      }
    },
    [me, queryClient, room?.key_owns, session],
  );

  const myName = (me?.display_name || me?.username || "").trim() || (me ? `用户${me.id}` : "");
  // Query 中经确认的整行是此账号、模式、地图的保存基线。切换时不接受旧请求确认。
  const state =
    stateQuery.isSuccess &&
    stateQuery.fetchStatus === "idle" &&
    stateQuery.data.map === mapId &&
    stateQuery.data.game_mode === gameMode
      ? stateQuery.data
      : undefined;
  const saveObjectives = useCallback(
    (done: RaidPrepSkipMap, immediate: boolean) => {
      if (
        !state ||
        !me ||
        dockMapId !== mapId ||
        !prepQuery.isSuccess ||
        !current() ||
        queryClient.getQueryData(stateKey) !== state
      )
        return;
      const userId = me.id;
      const scopeKey = raidPrepPersistScopeKey(userId, gameMode, mapId);
      const catalogSet = new Set(catalog.map((row) => row.id));
      const archivedServerDones = (state.objective_dones ?? []).filter(
        (row) => row.task_id && !catalogSet.has(row.task_id),
      );
      const body: RaidPrepStatePayload = {
        selected: state.selected ?? [],
        objective_dones: clipRaidPrepStateObjectiveDones([
          ...skipMapToObjectiveDones(done, { userId, name: myName }).map((row) => ({
            task_id: row.task_id,
            objective_id: row.objective_id,
          })),
          ...archivedServerDones,
        ]),
        key_brings: state.key_brings ?? [],
      };
      // 首次恢复且无用户编辑时，不因目录中已下架的历史步骤而回写清空。
      if (!immediate && !scope.userDirty && !scope.pending) {
        const inCatalogServer = (state.objective_dones ?? []).filter((row) =>
          catalogSet.has(row.task_id),
        );
        if (
          sameRaidPrepStateBody(
            {
              selected: state.selected ?? [],
              objective_dones: inCatalogServer,
              key_brings: state.key_brings ?? [],
            },
            body,
          )
        ) {
          return;
        }
      }
      // 慢请求期间不重复发同一份，撤销到读取值时也必须覆盖先前发出的写入。
      const lastSavedMatches =
        !scope.pending &&
        lastSavedRef.current?.key === scopeKey &&
        lastSavedRef.current.serialized === serializeRaidPrepStateBody(body);
      const baseline = scope.pending ?? { ...body, objective_dones: state.objective_dones ?? [] };
      if (lastSavedMatches || sameRaidPrepStateBody(baseline, body)) return;
      unmountDraftRef.current = null;
      if (retryTimerRef.current != null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      retryCountRef.current = 0;
      scope.pending = body;
      const generation = ++objectiveSaveGenRef.current;
      const canStillTouchSession = () =>
        session.userId === userId && session.isCurrent() && getTarkovGameMode() === gameMode;
      const active = () =>
        mountedRef.current &&
        current() &&
        objectiveSaveGenRef.current === generation &&
        queryClient.getQueryData(stateKey) === state;
      const runPut = (payload: RaidPrepStatePayload, isRetry: boolean): Promise<void> => {
        if (!canStillTouchSession()) return Promise.resolve();
        const writeToken = beginRaidPrepWrite(scopeKey);
        void queryClient.invalidateQueries({
          queryKey: stateKey,
          exact: true,
          refetchType: "none",
        });
        return putTarkovRaidPrepState(mapId, payload, gameMode)
          .then((saved) => {
            if (saved.map !== mapId || saved.game_mode !== gameMode) return;
            const normalized = raidPrepStateBodyFromResponse(saved);
            if (canStillTouchSession()) {
              clearRaidPrepDraftIfMatches(userId, gameMode, mapId, payload, normalized);
            }
            if (writeToken.isLatest() && active()) {
              lastSavedRef.current = {
                key: scopeKey,
                serialized: serializeRaidPrepStateBody(normalized),
              };
              retryCountRef.current = 0;
              errorNotifiedRef.current = false;
              scope.userDirty = false;
              const diffMsg = describeRaidPrepNormalizationDiff(payload, normalized);
              if (diffMsg) message.warning(diffMsg);
              queryClient.setQueryData(stateKey, saved);
            }
          })
          .catch((error) => {
            if (!canStillTouchSession() || !writeToken.isLatest()) return;
            writeRaidPrepDraft(userId, gameMode, mapId, payload);
            if (!errorNotifiedRef.current || immediate || !isRetry) {
              errorNotifiedRef.current = true;
              message.error(apiError(error, "保存本图步骤状态失败"));
            }
            if (mountedRef.current && retryCountRef.current < RAID_PREP_DRAFT_MAX_RETRIES) {
              const delay = RAID_PREP_DRAFT_RETRY_DELAYS_MS[retryCountRef.current] ?? 3000;
              retryCountRef.current += 1;
              if (retryTimerRef.current != null) window.clearTimeout(retryTimerRef.current);
              retryTimerRef.current = window.setTimeout(() => {
                retryTimerRef.current = null;
                if (!canStillTouchSession() || !mountedRef.current || !writeToken.isLatest()) {
                  return;
                }
                void enqueueRaidPrepWrite(scopeKey, () => {
                  if (!canStillTouchSession() || !mountedRef.current || !writeToken.isLatest()) {
                    return Promise.resolve();
                  }
                  return runPut(payload, true);
                });
              }, delay);
            }
          })
          .finally(() => {
            writeToken.release();
            if (scope.pending === body) scope.pending = null;
          });
      };
      void runPut(body, false);
    },
    [
      catalog,
      current,
      dockMapId,
      gameMode,
      mapId,
      me,
      myName,
      prepQuery.isSuccess,
      queryClient,
      session,
      state,
      scope,
      stateKey,
    ],
  );
  onUserObjectiveToggleRef.current = (taskId, objectiveId, checked) => {
    if (!current()) return;
    scope.userDirty = true;
    if (me && state && prepQuery.isSuccess) {
      const stored = readRaidPrepObjectiveDoneWithLegacy(objDoneScope, objDoneLegacy);
      const fromServer = objectiveDonesToSkipMap(
        (state.objective_dones || []).map((row) => ({ ...row, user_id: me.id })),
        me.id,
      );
      const fromRoom = objectiveDonesToSkipMap(room?.objective_dones, me.id);
      const next =
        adoptObjectiveSkip(stored, mergeSkipMapsIfChanged(stored, fromServer, fromRoom)) ?? stored;
      if (next !== stored) replaceObjDone(next);
      saveObjectives(next, true);
    }
    const request = checked
      ? markTarkovRaidRoomObjectivesDone(publicId, [{ task_id: taskId, objective_id: objectiveId }])
      : unmarkTarkovRaidRoomObjectiveDone(publicId, taskId, objectiveId);
    void request
      .then((nextRoom) => {
        if (current()) applyRoom(nextRoom);
      })
      .catch((error) => {
        if (current()) message.error(apiError(error, "同步房间步骤状态失败"));
      });
  };
  const viewerObjectiveDones = useMemo(() => {
    const others = (room?.objective_dones || []).filter((row) => row.user_id !== me?.id);
    if (!me) return others;
    return [
      ...others,
      ...skipMapToObjectiveDones(objDoneView, {
        userId: me.id,
        name: myName,
      }),
    ];
  }, [me, myName, objDoneView, room?.objective_dones]);

  useEffect(() => {
    if (!current() || !me || !state) return;
    if (taskDonesQuery.isLoading && !taskDonesQuery.data) return;
    // 不把任务账缓存的更新时间算进钥匙：勾选/取消会改那份缓存，
    // 再并一次旧的本图存档就会把刚取消的步骤勾回去。
    const roomSig = (room?.objective_dones || [])
      .filter((row) => row.user_id === me.id)
      .map((row) => `${row.task_id}:${row.objective_id}`)
      .sort()
      .join(",");
    const key = `${publicId}:${gameMode}:${mapId}:${me.id}:${stateQuery.dataUpdatedAt}:${roomSig}`;
    if (objSeedKeyRef.current === key) return;
    objSeedKeyRef.current = key;
    const persistKey = raidPrepPersistScopeKey(me.id, gameMode, mapId);
    lastSavedRef.current = { key: persistKey, serialized: serializeRaidPrepStateBody(state) };
    if (draftRestoredRef.current !== persistKey) {
      draftRestoredRef.current = persistKey;
      const draft = readRaidPrepDraft(me.id, gameMode, mapId);
      if (draft) {
        if (sameCanonicalRaidPrepStateBody(draft.body, state)) {
          clearRaidPrepDraft(me.id, gameMode, mapId);
        } else {
          scope.userDirty = true;
          replaceObjDone(
            objectiveDonesToSkipMap(
              draft.body.objective_dones.map((row) => ({ ...row, user_id: me.id })),
              me.id,
            ),
          );
          unmountDraftRef.current = {
            userId: me.id,
            gameMode,
            mapId,
            session,
            body: draft.body,
          };
          return;
        }
      }
    }
    const stored = readRaidPrepObjectiveDoneWithLegacy(objDoneScope, objDoneLegacy);
    const fromRoom = objectiveDonesToSkipMap(room?.objective_dones, me.id);
    const fromServer = objectiveDonesToSkipMap(
      (state.objective_dones || []).map((row) => ({ ...row, user_id: me.id })),
      me.id,
    );
    const merged = mergeSkipMapsIfChanged(stored, fromRoom, fromServer);
    const next = adoptObjectiveSkip(stored, merged);
    if (next) replaceObjDone(next);
  }, [
    adoptObjectiveSkip,
    gameMode,
    mapId,
    me,
    objDoneLegacy,
    objDoneScope,
    publicId,
    replaceObjDone,
    room?.objective_dones,
    current,
    scope,
    session,
    state,
    stateQuery.dataUpdatedAt,
    taskDonesQuery.data,
    taskDonesQuery.isLoading,
  ]);

  useEffect(() => {
    if (
      !current() ||
      !state ||
      !me ||
      dockMapId !== mapId ||
      !prepQuery.isSuccess ||
      taskDonesQuery.isLoading
    )
      return;
    if (scope.userDirty) {
      unmountDraftRef.current = {
        userId: me.id,
        gameMode,
        mapId,
        session,
        body: {
          selected: state.selected ?? [],
          objective_dones: clipRaidPrepStateObjectiveDones(
            skipMapToObjectiveDones(objDone, { userId: me.id, name: myName }),
            catalog.map((row) => row.id),
          ),
          key_brings: state.key_brings ?? [],
        },
      };
    }
    const scheduledGen = objectiveSaveGenRef.current;
    const handle = window.setTimeout(() => {
      if (objectiveSaveGenRef.current !== scheduledGen) return;
      saveObjectives(objDone, false);
    }, 700);
    return () => window.clearTimeout(handle);
  }, [
    catalog,
    current,
    dockMapId,
    gameMode,
    mapId,
    me,
    myName,
    state,
    scope,
    session,
    prepQuery.isSuccess,
    taskDonesQuery.isLoading,
    objDone,
    saveObjectives,
  ]);

  const nextTempMarkId = useCallback(() => {
    tempMarkIdRef.current -= 1;
    return tempMarkIdRef.current;
  }, []);

  const recordLocalMarkColor = useCallback((mark: RaidRoomMarkLike, color: string) => {
    if (!color) return;
    localMarkColorsRef.current.set(strokeContentFingerprint(mark), color);
  }, []);

  const onStroke = useCallback(
    (stroke: { floor: string; points: StrokePoint[] }) => {
      if (!canEdit || !stroke.points.length) return;
      const first = stroke.points[0];
      const last = stroke.points[stroke.points.length - 1];
      const tempId = nextTempMarkId();
      const draft: RaidRoomMarkLike = {
        id: tempId,
        kind: "stroke",
        map_slug: mapId,
        floor: stroke.floor,
        x: first.x,
        z: first.z,
        x2: last.x,
        z2: last.z,
        points: stroke.points.map((point) => [point.x, point.z]),
        author_user_id: me?.id || 0,
        author_display_name: me?.display_name || "",
        ...(brushColor ? { color: brushColor } : {}),
      };
      recordLocalMarkColor(draft, brushColor);
      setPendingMarks((current) => [...current, draft]);
      void (async () => {
        const ok = await run(() =>
          addTarkovRaidRoomMark(publicId, {
            kind: "stroke",
            floor: stroke.floor,
            x: first.x,
            z: first.z,
            x2: last.x,
            z2: last.z,
            points: stroke.points.map((point) => [point.x, point.z]),
          }),
        );
        void ok;
        setPendingMarks((current) => current.filter((row) => row.id !== tempId));
      })();
    },
    [
      brushColor,
      canEdit,
      mapId,
      me?.display_name,
      me?.id,
      nextTempMarkId,
      publicId,
      recordLocalMarkColor,
      run,
    ],
  );

  const onPin = useCallback(
    (mark: { floor: string; x: number; z: number }) => {
      if (!canEdit) return;
      const tempId = nextTempMarkId();
      const draft: RaidRoomMarkLike = {
        id: tempId,
        kind: "pin",
        map_slug: mapId,
        floor: mark.floor,
        x: mark.x,
        z: mark.z,
        author_user_id: me?.id || 0,
        author_display_name: me?.display_name || "",
        ...(brushColor ? { color: brushColor } : {}),
      };
      recordLocalMarkColor(draft, brushColor);
      setPendingMarks((current) => [...current, draft]);
      void (async () => {
        await run(() =>
          addTarkovRaidRoomMark(publicId, {
            kind: "pin",
            floor: mark.floor,
            x: mark.x,
            z: mark.z,
          }),
        );
        setPendingMarks((current) => current.filter((row) => row.id !== tempId));
      })();
    },
    [
      brushColor,
      canEdit,
      mapId,
      me?.display_name,
      me?.id,
      nextTempMarkId,
      publicId,
      recordLocalMarkColor,
      run,
    ],
  );

  const onLine = useCallback(
    (mark: { floor: string; x: number; z: number; x2: number; z2: number }) => {
      if (!canEdit) return;
      const tempId = nextTempMarkId();
      const draft: RaidRoomMarkLike = {
        id: tempId,
        kind: "line",
        map_slug: mapId,
        floor: mark.floor,
        x: mark.x,
        z: mark.z,
        x2: mark.x2,
        z2: mark.z2,
        author_user_id: me?.id || 0,
        author_display_name: me?.display_name || "",
        ...(brushColor ? { color: brushColor } : {}),
      };
      recordLocalMarkColor(draft, brushColor);
      setPendingMarks((current) => [...current, draft]);
      void (async () => {
        await run(() =>
          addTarkovRaidRoomMark(publicId, {
            kind: "line",
            floor: mark.floor,
            x: mark.x,
            z: mark.z,
            x2: mark.x2,
            z2: mark.z2,
          }),
        );
        setPendingMarks((current) => current.filter((row) => row.id !== tempId));
      })();
    },
    [
      brushColor,
      canEdit,
      mapId,
      me?.display_name,
      me?.id,
      nextTempMarkId,
      publicId,
      recordLocalMarkColor,
      run,
    ],
  );

  const onText = useCallback(
    (mark: { floor: string; x: number; z: number; label: string }) => {
      if (!canEdit) return;
      const label = normalizeMarkLabel(mark.label);
      if (!label) return;
      const tempId = nextTempMarkId();
      const draft: RaidRoomMarkLike = {
        id: tempId,
        kind: "text",
        map_slug: mapId,
        floor: mark.floor,
        x: mark.x,
        z: mark.z,
        label,
        author_user_id: me?.id || 0,
        author_display_name: me?.display_name || "",
        ...(brushColor ? { color: brushColor } : {}),
      };
      recordLocalMarkColor(draft, brushColor);
      setPendingMarks((current) => [...current, draft]);
      void (async () => {
        await run(() =>
          addTarkovRaidRoomMark(publicId, {
            kind: "text",
            floor: mark.floor,
            x: mark.x,
            z: mark.z,
            label,
          }),
        );
        setPendingMarks((current) => current.filter((row) => row.id !== tempId));
      })();
    },
    [
      brushColor,
      canEdit,
      mapId,
      me?.display_name,
      me?.id,
      nextTempMarkId,
      publicId,
      recordLocalMarkColor,
      run,
    ],
  );

  const myId = me?.id;
  const isRoomHost = Boolean(room?.is_host);
  const canDragTextMark = useCallback(
    (mark: { author_user_id: number }) => isRoomHost || mark.author_user_id === myId,
    [isRoomHost, myId],
  );

  const moveEditableMark = useCallback(
    (mark: { id: number; x: number; z: number; label?: string }, allowedKind: "text" | "pin") => {
      if (!canEdit || mark.id <= 0) return;
      const prev = room?.marks?.find((row) => row.id === mark.id);
      if (!prev || prev.kind !== allowedKind) return;
      let normalizedLabel: string | undefined;
      if (mark.label !== undefined) {
        normalizedLabel = normalizeMarkLabel(mark.label);
        if (allowedKind === "text" && !normalizedLabel) return;
      }
      if (prev.author_user_id !== me?.id && !room?.is_host) {
        setRoom((current) => {
          if (!current?.marks) return current;
          return {
            ...current,
            marks: current.marks.map((row) =>
              row.id === mark.id ? { ...row, x: mark.x, z: mark.z } : row,
            ),
          };
        });
        window.setTimeout(() => {
          setRoom((current) => {
            if (!current?.marks) return current;
            return {
              ...current,
              marks: current.marks.map((row) =>
                row.id === mark.id ? { ...row, x: prev.x, z: prev.z } : row,
              ),
            };
          });
        }, 0);
        return;
      }
      const back = { x: prev.x, z: prev.z, label: prev.label };
      const nextLabel = normalizedLabel !== undefined ? normalizedLabel : prev.label;
      const prevFp = strokeContentFingerprint(prev);
      const nextMark: RaidRoomMarkLike = {
        ...prev,
        x: mark.x,
        z: mark.z,
        ...(normalizedLabel !== undefined ? { label: normalizedLabel } : {}),
      };
      const nextFp = strokeContentFingerprint(nextMark);
      const prevLocalColor = localMarkColorsRef.current.get(prevFp);
      const overwrittenNextColor =
        prevLocalColor && nextFp !== prevFp ? localMarkColorsRef.current.get(nextFp) : undefined;
      if (prevLocalColor && nextFp !== prevFp) {
        localMarkColorsRef.current.delete(prevFp);
        localMarkColorsRef.current.set(nextFp, prevLocalColor);
      }
      setRoom((current) => {
        if (!current?.marks) return current;
        return {
          ...current,
          marks: current.marks.map((row) =>
            row.id === mark.id
              ? {
                  ...row,
                  x: mark.x,
                  z: mark.z,
                  ...(normalizedLabel !== undefined ? { label: nextLabel } : {}),
                }
              : row,
          ),
        };
      });
      void (async () => {
        const ok = await run(() =>
          moveTarkovRaidRoomMark(publicId, mark.id, {
            x: mark.x,
            z: mark.z,
            ...(normalizedLabel !== undefined ? { label: normalizedLabel } : {}),
          }),
        );
        if (ok) return;
        if (prevLocalColor && nextFp !== prevFp) {
          if (overwrittenNextColor !== undefined) {
            localMarkColorsRef.current.set(nextFp, overwrittenNextColor);
          } else if (localMarkColorsRef.current.get(nextFp) === prevLocalColor) {
            localMarkColorsRef.current.delete(nextFp);
          }
          localMarkColorsRef.current.set(prevFp, prevLocalColor);
        }
        setRoom((current) => {
          if (!current?.marks) return current;
          return {
            ...current,
            marks: current.marks.map((row) =>
              row.id === mark.id ? { ...row, x: back.x, z: back.z, label: back.label } : row,
            ),
          };
        });
      })();
    },
    [canEdit, me?.id, publicId, room?.is_host, room?.marks, run],
  );

  const onTextMove = useCallback(
    (mark: { id: number; x: number; z: number }) => moveEditableMark(mark, "text"),
    [moveEditableMark],
  );

  const onPinMove = useCallback(
    (mark: { id: number; x: number; z: number }) => moveEditableMark(mark, "pin"),
    [moveEditableMark],
  );

  const onMarkEdit = useCallback(
    (mark: { id: number; kind: "text" | "pin"; x: number; z: number; label: string }) => {
      moveEditableMark({ id: mark.id, x: mark.x, z: mark.z, label: mark.label }, mark.kind);
    },
    [moveEditableMark],
  );

  const onEraseMark = useCallback(
    (markId: number) => {
      if (!canEdit || markId <= 0) return;
      void run(() => removeTarkovRaidRoomMark(publicId, markId));
    },
    [canEdit, publicId, run],
  );

  const boardMarks = useMemo(
    () =>
      mergeBoardMarks(room?.marks || [], pendingMarks)
        .filter((mark) => {
          const slug = (mark.map_slug || "").trim();
          if (!slug || !mapId) return !slug;
          return raidPrepMapsEquivalent(slug, mapId);
        })
        .map((mark) => {
          if (mark.color) return mark;
          const localColor = localMarkColorsRef.current.get(strokeContentFingerprint(mark));
          return localColor ? { ...mark, color: localColor } : mark;
        }),
    [mapId, pendingMarks, room?.marks],
  );
  const memberPhases = useStableValue(
    useMemo(() => {
      const map = new Map<number, { kind?: string | null; online?: boolean }>();
      for (const row of seatedActing) {
        map.set(row.user_id, {
          online: Boolean(row.online),
          kind: phaseByUser.get(row.user_id)?.kind,
        });
      }
      return map;
    }, [phaseByUser, seatedActing]),
    sameMemberPhases,
  );

  if (roomQuery.isLoading && !room) {
    return (
      <div className={catalogCss.status}>
        <Spin tip="加载房间…" />
      </div>
    );
  }
  if (roomQuery.isError && !room) {
    return (
      <Alert
        type="error"
        showIcon
        message="房间加载失败"
        description={apiError(roomQuery.error, "房间加载失败")}
      />
    );
  }
  if (!room) return null;

  const askLeaveRoom = () => {
    Modal.confirm({
      title: "离开房间？",
      content: room.is_host
        ? "你是当前房主，离开后房主会移交给其他成员；若房间无人则会自动清空。"
        : "离开后会移出你在房间的座位和任务勾选。",
      okText: "离开房间",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: () => leaveMut.mutateAsync(),
    });
  };
  const askClearBoard = () => {
    Modal.confirm({
      title: "清掉本图全部记号？",
      content: "会删除所有成员在这张地图上的画笔、钉点、直线和文字标记，无法撤销。",
      okText: "清板",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: async () => {
        const ok = await run(() => clearTarkovRaidRoomMarks(publicId));
        if (ok) {
          setPendingMarks([]);
          localMarkColorsRef.current.clear();
        }
      },
    });
  };

  const mapPickHint =
    "点一张图，只切换你自己看的地图。方块下面是正在这张图里的人，匹配中会另外标出。";
  const mapBoard = (
    <TarkovRaidRoomOverlapBoard
      members={seatedActing}
      phaseByUser={phaseByUser}
      mapOptions={mapOptions}
      picking={pickingMap}
      currentMapSlug={mapId || undefined}
      onPickMap={room.is_member ? pickOwnMap : undefined}
    />
  );

  return (
    <TarkovRaidWorkspace
      sidebarsOpen={sidebarsOpen}
      picking={showOverlap}
      showDock={room.is_member && !showOverlap}
      belowBar={
        <>
          {!room.is_member ? (
            <Alert
              type="info"
              showIcon
              message="你还不是房间成员"
              description={
                token ? (
                  <div className={styles.joinGate}>
                    {room.has_password ? (
                      <Input.Password
                        value={joinPassword}
                        onChange={(event) => setJoinPassword(event.target.value)}
                        placeholder="房间密码"
                        maxLength={32}
                        onPressEnter={() => {
                          if (!joinMut.isPending && joinPassword.trim()) joinMut.mutate();
                        }}
                      />
                    ) : null}
                    <button
                      type="button"
                      className={styles.dockChip}
                      disabled={
                        joinMut.isPending || (Boolean(room.has_password) && !joinPassword.trim())
                      }
                      onClick={() => joinMut.mutate()}
                    >
                      {joinMut.isPending ? "加入中…" : "加入房间"}
                    </button>
                  </div>
                ) : (
                  <TarkovLoginPrompt feature="加入房间后才能看棋盘、认领任务和标点" />
                )
              }
            />
          ) : null}
          {error ? <Alert type="error" showIcon message={error} /> : null}
          {room.is_member && wsStopReason ? (
            <Alert type="warning" showIcon message={wsStopReason} />
          ) : null}
        </>
      }
      goonMapId={mapId || undefined}
      map={
        showOverlap ? (
          room.is_member ? (
            <div className={styles.mapPickPane}>
              <div className={styles.joinGate}>
                {room.is_host ? (
                  <button
                    type="button"
                    className={styles.dockChip}
                    onClick={() => setManageOpen(true)}
                  >
                    房间管理
                  </button>
                ) : null}
                <button
                  type="button"
                  className={styles.dockChip}
                  disabled={leaveMut.isPending}
                  onClick={askLeaveRoom}
                >
                  {leaveMut.isPending ? "离开中…" : "离开房间"}
                </button>
              </div>
              <p className={styles.mapPickHint}>{mapPickHint}</p>
              {mapBoard}
            </div>
          ) : (
            <div className={catalogCss.status}>加入后可一起准备</div>
          )
        ) : (
          <TarkovRaidSessionMap
            publicId={publicId}
            mapId={mapId}
            detail={mapQuery.data}
            loading={mapQuery.isLoading}
            error={mapQuery.isError ? mapQuery.error : undefined}
            questOverlays={overlays}
            questObjectiveDones={viewerObjectiveDones}
            questSkippedByTask={objDoneView}
            focusRequest={focusRequest}
            highlightTaskId={highlightTaskId}
            boardMarks={boardMarks}
            suppressLocalFix={hideLocalFix}
            authorUserId={me?.id || 0}
            authorDisplayName={
              (me?.display_name || me?.username || "").trim() || (me ? `用户${me.id}` : "")
            }
            drawColor={brushColor || colorForUserId(me?.id || 0)}
            drawMode={canEdit ? tool : "pan"}
            canEdit={canEdit}
            showSidebars={sidebarsOpen}
            members={members}
            memberPhases={memberPhases}
            topLeft={
              <TarkovRaidRoomChannelRoster
                title={title}
                meta={
                  <>
                    {mapLabel || "未选地图"}
                    {mapId ? <TarkovGoonSightingHint mapId={mapId} variant="inline" /> : null}
                    {" · "}
                    {room.member_count}/{room.max_members}
                  </>
                }
                actions={
                  room.is_member ? (
                    <>
                      <button type="button" onClick={askChangeMap}>
                        更换地图
                      </button>
                      {room.is_host ? (
                        <button type="button" onClick={() => setManageOpen(true)}>
                          房间管理
                        </button>
                      ) : null}
                      <button type="button" disabled={leaveMut.isPending} onClick={askLeaveRoom}>
                        {leaveMut.isPending ? "离开中…" : "离开房间"}
                      </button>
                    </>
                  ) : null
                }
                members={seatedActing}
                viewMaps={
                  me?.id && mapId
                    ? [
                        ...(room.view_maps || []).filter((row) => row.user_id !== me.id),
                        { user_id: me.id, map_slug: mapId },
                      ]
                    : room.view_maps
                }
                phaseByUser={phaseByUser}
              />
            }
            wsRef={wsRef}
            wsGen={wsGen}
            onStroke={onStroke}
            onPin={onPin}
            onLine={onLine}
            onText={onText}
            onTextMove={onTextMove}
            onPinMove={onPinMove}
            onMarkEdit={onMarkEdit}
            canDragTextMark={canDragTextMark}
            onEraseMark={onEraseMark}
            onQuestLabelClick={onQuestLabelClick}
            onQuestCompleteObjective={canEdit ? toggleObjDone : undefined}
            questParticipantsByTask={participantsByTask}
            lockKeyOwns={room?.key_owns}
            lockKeyBrings={room?.key_brings}
            toolbar={
              canEdit ? (
                <TarkovMapDrawToolbar
                  tool={tool}
                  onToolChange={setTool}
                  brushColor={brushColor}
                  defaultColor={colorForUserId(me?.id || 0)}
                  onBrushColorChange={setBrushColor}
                  colorHint="切换本地画笔颜色（队友端按成员颜色区分）"
                  onUndo={() => void run(() => undoTarkovRaidRoomMark(publicId))}
                  canClear={Boolean(room.is_host)}
                  onClear={askClearBoard}
                  sidebarsOpen={sidebarsOpen}
                  onToggleSidebars={() => setSidebarsOpen((open) => !open)}
                />
              ) : null
            }
          />
        )
      }
      dock={
        <>
          <TarkovRaidPrepFilters
            keyword={keyword}
            onKeyword={setKeyword}
            trailing={
              hasPrestigeTasks ? (
                <button
                  type="button"
                  className={styles.changeMapBtn}
                  aria-pressed={showAllPrestige}
                  title={`当前 ${prestigeLevel} 转，默认隐藏其他转生周期任务（队员已认领任务保留）`}
                  onClick={() => setShowAllPrestige((v) => !v)}
                >
                  {showAllPrestige ? "仅看当前转生任务" : `显示全部转生任务（${prestigeLevel}转）`}
                </button>
              ) : null
            }
            leading={
              <div className={styles.dockLeadActions}>
                {showOverlap ? (
                  <p className={styles.dockHint}>
                    {dockMapLabel ? `预览${dockMapLabel}任务` : "点左侧地图预览任务"}
                    {canClaimOnDock ? "；可勾进本房" : "。选好地图后可勾进房间"}
                  </p>
                ) : null}
                <TarkovShotDirButton />
                <TarkovRaidPrepSummary
                  variant="dock"
                  tasks={selectedTasks}
                  mapId={mapId}
                  participantsByTask={participantsByTask}
                  keyBrings={room?.key_brings}
                  keyOwns={room?.key_owns}
                  currentUserId={me?.id}
                  canToggleKeyBring={canEdit}
                  onToggleKeyBring={toggleKeyBring}
                  canToggleKeyOwn={Boolean(me)}
                  onToggleKeyOwn={me ? toggleKeyOwn : undefined}
                  skippedByTask={objDoneView}
                  doneTaskIds={doneTaskIds}
                  objectiveDones={viewerObjectiveDones}
                  onToggleObjective={toggleObjDone}
                  onTitle={openGuide}
                />
                <button
                  type="button"
                  className={styles.changeMapBtn}
                  disabled={logSync.listing}
                  title={logSync.title}
                  onClick={() => void logSync.openDialog()}
                >
                  {logSync.label}
                </button>
                <TarkovRaidPrepGuideOverview
                  tasks={guideTasks}
                  mapId={mapId}
                  participantsByTask={participantsByTask}
                  skippedByTask={objDoneView}
                  doneTaskIds={doneTaskIds}
                  onToggleObjective={toggleObjDone}
                  open={guideOpen}
                  onOpenChange={setGuideOpen}
                  activeId={guideTaskId}
                  onActiveIdChange={setGuideTaskId}
                />
              </div>
            }
          />
          {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- 点列表空白处清高亮只是鼠标便捷操作，行内控件各自可键盘操作 */}
          <div className={styles.taskList} onClick={() => setHighlightTaskId("")}>
            {prepQuery.isLoading && !prepQuery.data && !rows.length ? (
              <div className={styles.empty}>
                <Spin />
              </div>
            ) : (
              <TarkovRaidPrepTaskGroups
                groups={statusGroups}
                empty={<div className={styles.empty}>当前搜索下无任务</div>}
                renderRow={(row) => (
                  <TarkovRaidPrepTaskCard
                    key={row.id}
                    row={row}
                    mapSlug={dockMapId}
                    compact
                    checked={myClaims.has(row.id)}
                    highlighted={myClaims.has(row.id)}
                    status={taskStatusOf(row.id)}
                    done={taskStatusOf(row.id) === "done"}
                    active={highlightTaskId === row.id}
                    color={
                      myClaims.has(row.id)
                        ? colorByTask.get(row.id) || colorForTaskIndex(0)
                        : undefined
                    }
                    disabled={!canEdit}
                    claimDisabled={!canClaimOnDock}
                    skipped={raidPrepSkippedIds(objDoneView, row.id)}
                    onToggleObjective={toggleObjDone}
                    onToggle={toggleClaim}
                    onNeedDetail={showOverlap ? undefined : geometry.ensure}
                    onLocate={showOverlap ? undefined : locateTask}
                    onTitle={openGuide}
                    onSetStatus={changeTaskStatus}
                  />
                )}
              />
            )}
          </div>
        </>
      }
    >
      <TarkovLogSyncRangeModal
        open={logSync.open}
        sessions={logSync.sessions}
        onCancel={logSync.closeDialog}
        onConfirm={logSync.confirm}
      />
      <Modal
        title="更换地图"
        open={statsOpen}
        onCancel={() => setStatsOpen(false)}
        footer={null}
        width={960}
        destroyOnClose
        classNames={{ body: styles.entryModalBody }}
      >
        <p className={styles.mapPickHint}>{mapPickHint}</p>
        {mapBoard}
      </Modal>
      <Modal
        title={
          <div className={styles.manageModalHead}>
            <span>房间管理</span>
            <button
              type="button"
              className={styles.manageModalClose}
              aria-label="关闭"
              onClick={() => setManageOpen(false)}
            >
              ×
            </button>
          </div>
        }
        open={manageOpen}
        onCancel={() => setManageOpen(false)}
        footer={null}
        width={460}
        destroyOnClose
        closable={false}
        classNames={{
          content: styles.manageModalContent,
          body: styles.manageModalBody,
        }}
        styles={{
          body: { paddingTop: 24 },
        }}
      >
        <section className={styles.manageSection}>
          <h2 className={styles.manageSectionTitle}>成员</h2>
          <div className={styles.manageList}>
            {members.map((row) => (
              <div key={row.user_id} className={styles.manageRow}>
                <span className={styles.manageName}>
                  <span
                    className={styles.memberDot}
                    style={{ background: colorForUserId(row.user_id) }}
                  />
                  <span className={styles.manageNameText}>{row.display_name}</span>
                  {row.is_host ? <span className={styles.manageHostTag}>房主</span> : null}
                </span>
                {!row.is_host ? (
                  <div className={styles.manageRowActions}>
                    <button
                      type="button"
                      className={styles.dockChip}
                      disabled={transferMut.isPending}
                      onClick={() => {
                        Modal.confirm({
                          title: `将房主转让给 ${row.display_name}？`,
                          content: "对方将成为房主，你可以继续留在房间。",
                          okText: "转让",
                          cancelText: "取消",
                          onOk: () => transferMut.mutateAsync(row.user_id),
                        });
                      }}
                    >
                      转让房主
                    </button>
                    <button
                      type="button"
                      className={styles.dockChip}
                      disabled={kickMut.isPending}
                      onClick={() => {
                        Modal.confirm({
                          title: `移除 ${row.display_name}？`,
                          content: "会请出房间，并去掉此人的任务勾选、钥匙声明和完成进度。",
                          okText: "移除",
                          okButtonProps: { danger: true },
                          cancelText: "取消",
                          onOk: () => kickMut.mutateAsync(row.user_id),
                        });
                      }}
                    >
                      移除
                    </button>
                  </div>
                ) : (
                  <span className={styles.manageHostMark}>自己</span>
                )}
              </div>
            ))}
          </div>
        </section>
        <div className={styles.manageFooter}>
          <button
            type="button"
            className={`${styles.dockChip} ${styles.manageDanger}`}
            disabled={resetMut.isPending}
            onClick={() => {
              Modal.confirm({
                title: "清空房间？",
                content: "会请出所有人，并清空地图、点位、任务勾选、钥匙声明、完成进度和密码。",
                okText: "清空房间",
                okButtonProps: { danger: true },
                cancelText: "取消",
                onOk: () => resetMut.mutateAsync(),
              });
            }}
          >
            清空房间
          </button>
        </div>
      </Modal>
    </TarkovRaidWorkspace>
  );
}
