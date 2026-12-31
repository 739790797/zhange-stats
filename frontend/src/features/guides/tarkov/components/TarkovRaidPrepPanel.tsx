import { Alert, Modal, Spin, message } from "antd";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addTarkovKeyOwn,
  fetchTarkovKeyOwns,
  fetchTarkovMapDetail,
  fetchTarkovMaps,
  fetchTarkovRaidLogs,
  fetchTarkovRaidPrep,
  fetchTarkovRaidPrepState,
  fetchTarkovTaskDonesFor,
  putTarkovRaidPrepState,
  removeTarkovKeyOwn,
} from "@/features/guides/tarkov/api/guidesApi";
import { apiError } from "@/shared/api/apiError";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import { useTarkovPmcFaction } from "@/features/guides/tarkov/hooks/useTarkovPmcFaction";
import { useTarkovPrestigeLevel } from "@/features/guides/tarkov/hooks/useTarkovPrestigeLevel";
import { resolveTaskPrestigeCycle } from "@/features/guides/tarkov/model/tarkovPrestige";
import { mergeRaidPrepGuideTasks } from "@/features/guides/tarkov/model/eftarkovGuide";
import { TARKOV_HOME_PATH } from "@/features/guides/tarkov/model/tarkovHomeNav";
import {
  RAID_PREP_MAX_SELECTED,
  clipRaidPrepStateObjectiveDones,
  buildRaidPrepOverlays,
  colorForTaskIndex,
  filterRaidPrepRows,
  groupRaidPrepRowsByProgress,
  hydrateRaidPrepCatalogRows,
  normalizeRaidPrepMapId,
  raidPrepAutoSwitchMapId,
  objectiveDonesToSkipMap,
  objectivePairsToSkipMap,
  parseCsvParam,
  pinSelectedRaidPrepRows,
  planRaidPrepTaskProgressSync,
  raidPrepMapOptions,
  raidPrepObjectiveDoneScope,
  raidPrepObjectiveDoneLegacyScopes,
  raidPrepSkipMapForViewer,
  raidPrepSkipMapsEqual,
  readRaidPrepObjectiveDoneWithLegacy,
  raidPrepSkippedIds,
  selectedTasksFromCatalog,
  serializeSelectedIds,
  settleRaidPrepSelection,
  skipMapToObjectiveDones,
  type RaidPrepSkipMap,
} from "@/features/guides/tarkov/model/tarkovRaidPrep";
import { useRaidPrepObjectiveDone } from "@/features/guides/tarkov/hooks/useRaidPrepObjectiveDone";
import { getTarkovProgressSession } from "../model/tarkovProgressOwner";
import { getTarkovGameMode, type TarkovGameMode } from "../model/tarkovGameMode";
import { progressQueryFn } from "../model/tarkovProgressQuery";
import {
  fetchTarkovKeyOwnsVersioned,
  reconcileTarkovKeyOwnsFromQuery,
  toggleRaidPrepKeyOwn,
  tarkovKeyOwnsQueryKey,
} from "@/features/guides/tarkov/model/tarkovKeyPacks";
import {
  mergeObjectivePairs,
  mergeSkipMapsIfChanged,
  sameRaidPrepStateBody,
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
import {
  buildSoloRaidRoomDetail,
  formatRaidRoomLiveStatus,
  isTypingTarget,
  keyOwnsForUser,
  normalizeMarkLabel,
  overlayRaidRoomLocalPhase,
  raidRoomLiveStatus,
  shouldSuppressLocalPlayerFix,
  SOLO_RAID_ROOM_PUBLIC_ID,
  type RaidRoomMarkLike,
  type StrokePoint,
  type TarkovMapDrawMode,
} from "@/features/guides/tarkov/model/tarkovRaidRooms";
import {
  TARKOV_TASK_PROGRESS_EVENT,
  type TarkovTaskProgressDetail,
} from "@/features/guides/tarkov/model/tarkovLiveWatch";
import { TarkovLogSyncRangeModal } from "@/features/guides/tarkov/components/TarkovLogSyncRangeModal";
import { useTarkovLogSyncDialog } from "@/features/guides/tarkov/hooks/useTarkovLogSyncDialog";
import { logMapLabel } from "@/features/guides/tarkov/model/tarkovGameLogs";
import {
  useTarkovLastLogMapId,
  useTarkovLastLogPhase,
} from "@/features/guides/tarkov/hooks/useTarkovLiveWatch";
import { useRaidPrepGeometry } from "@/features/guides/tarkov/hooks/useRaidPrepGeometry";
import {
  loadTaskStartedIds,
  resolveAccountTaskProgress,
} from "@/features/guides/tarkov/model/tarkovTaskTree";
import {
  TarkovRaidPrepFilters,
  TarkovShotDirButton,
} from "@/features/guides/tarkov/components/TarkovRaidPrepFilters";
import { TarkovRaidPrepTaskGroups } from "@/features/guides/tarkov/components/TarkovRaidPrepTaskGroups";
import { TarkovRaidPrepEntryModal } from "@/features/guides/tarkov/components/TarkovRaidPrepEntryModal";
import { TarkovRaidPrepSummary } from "@/features/guides/tarkov/components/TarkovRaidPrepSummary";
import { TarkovRaidPrepGuideOverview } from "@/features/guides/tarkov/components/TarkovRaidPrepGuideOverview";
import { TarkovGoonSightingHint } from "@/features/guides/tarkov/components/TarkovGoonTrackerBanner";
import { TarkovRaidPrepTaskCard } from "@/features/guides/tarkov/components/TarkovRaidPrepTaskCard";
import { TarkovRaidMemberStrip } from "@/features/guides/tarkov/components/TarkovRaidMemberStrip";
import { TarkovRaidSessionMap } from "@/features/guides/tarkov/components/TarkovRaidSessionMap";
import { TarkovMapDrawToolbar } from "@/features/guides/tarkov/components/TarkovMapDrawToolbar";
import { TarkovRaidWorkspace } from "@/features/guides/tarkov/components/TarkovRaidWorkspace";
import { useAuthStore } from "@/features/auth/model/authStore";
import styles from "./TarkovRaidPrepPanel.module.css";

type PrepEdit = "immediate" | "debounced" | { sharedIds: string[] };
type SharedTasks = { mode: TarkovGameMode; ids: string[] };

const SOLO_BOARD_STORAGE_PREFIX = "zhange.tarkov.soloBoard.v1.";
const SOLO_BOARD_DEFAULT_COLOR = "#c8932a";

function readSoloBoardMarks(mapId: string): RaidRoomMarkLike[] {
  if (!mapId || typeof sessionStorage === "undefined") return [];
  try {
    const raw = sessionStorage.getItem(`${SOLO_BOARD_STORAGE_PREFIX}${mapId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RaidRoomMarkLike =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof item.id === "number" &&
        typeof item.kind === "string" &&
        typeof item.x === "number" &&
        typeof item.z === "number",
    );
  } catch {
    return [];
  }
}

function writeSoloBoardMarks(mapId: string, marks: RaidRoomMarkLike[]) {
  if (!mapId || typeof sessionStorage === "undefined") return;
  try {
    if (!marks.length) {
      sessionStorage.removeItem(`${SOLO_BOARD_STORAGE_PREFIX}${mapId}`);
      return;
    }
    sessionStorage.setItem(
      `${SOLO_BOARD_STORAGE_PREFIX}${mapId}`,
      JSON.stringify(marks.slice(-120)),
    );
  } catch {
    /* 隐私模式或配额满时忽略 */
  }
}

function tagSelection(params: URLSearchParams, mode: TarkovGameMode) {
  if (params.get("sel")) params.set("selMode", mode);
  else params.delete("selMode");
}

export function TarkovRaidPrepPanel() {
  const gameMode = useTarkovGameMode();
  const userId = useAuthStore((s) => s.user?.id);
  const [params] = useSearchParams();
  const location = useLocation();
  const mapId = normalizeRaidPrepMapId(params.get("map") || "");
  // 同一条日志在手动换图后不能再次触发。其余草稿、步骤覆盖和保存代次随编辑器重建。
  const autoMapSigRef = useRef("");
  const scope = raidPrepObjectiveDoneScope(mapId, gameMode, userId);
  // 本站历史条目按原归属恢复。直接打开的链接只有明确来自另一模式才需要确认。
  // 先替换上一模式的选择再挂载，避免缓存命中时旧 sel 抢先参与恢复。
  const previousScope: string | undefined = location.state?.raidPrepScope;
  // 访客没有云端档案。把另一模式的选择放在同一条历史记录里，清空后也以空选择为准。
  const guestDraft: { scope: string; selected: string } | undefined =
    userId == null ? location.state?.raidPrepGuestDraft : undefined;
  if (
    previousScope !== scope &&
    (params.has("sel") || guestDraft?.scope === scope || location.state?.raidPrepShare)
  ) {
    const next = new URLSearchParams(params);
    const previousSelection = params.get("sel");
    const raidPrepGuestDraft =
      userId == null && previousScope?.startsWith("user:guest:") && previousSelection
        ? { scope: previousScope, selected: previousSelection }
        : undefined;
    const source = params.get("selMode");
    const ids = parseCsvParam(previousSelection);
    const raidPrepShare: SharedTasks | undefined =
      !previousScope && (source === "pve" || source === "pvp") && source !== gameMode && ids.length
        ? { mode: source, ids }
        : undefined;
    if (previousScope || raidPrepShare) next.delete("sel");
    if (guestDraft?.scope === scope) next.set("sel", guestDraft.selected);
    tagSelection(next, gameMode);
    return (
      <Navigate
        replace
        to={{ search: next.toString(), hash: location.hash }}
        state={{ ...location.state, raidPrepScope: scope, raidPrepGuestDraft, raidPrepShare }}
      />
    );
  }
  return <RaidPrepEditor key={scope} scope={scope} mapId={mapId} autoMapSigRef={autoMapSigRef} />;
}

function RaidPrepEditor({
  scope,
  mapId,
  autoMapSigRef,
}: {
  scope: string;
  mapId: string;
  autoMapSigRef: MutableRefObject<string>;
}) {
  const gameMode = useTarkovGameMode();
  const { faction } = useTarkovPmcFaction();
  const { prestigeLevel } = useTarkovPrestigeLevel();
  const [showAllPrestige, setShowAllPrestige] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [session] = useState(getTarkovProgressSession);
  const me = useAuthStore((s) => s.user);
  const [searchParams, setSearchParams] = useSearchParams();
  const { state } = useLocation();
  const share: SharedTasks | undefined = state?.raidPrepShare;
  const replaceParams = useCallback(
    (params: URLSearchParams, resolveShare = false) => {
      tagSelection(params, gameMode);
      setSearchParams(params, {
        replace: true,
        state: { ...state, raidPrepScope: scope, raidPrepShare: resolveShare ? undefined : share },
      });
    },
    [gameMode, scope, setSearchParams, share, state],
  );
  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;
  const q = (searchParams.get("q") || "").trim();
  // 依赖原始串：每次渲染都新建数组会让下面 700ms 落盘定时器整轮重启（游戏写日志时 2~3s 一次 PUT）。
  const selParam = searchParams.get("sel");
  const selected = useMemo(() => parseCsvParam(selParam), [selParam]);
  const [keyword, setKeyword] = useState(q);
  const [changeMapOpen, setChangeMapOpen] = useState(false);
  const [sidebarsOpen, setSidebarsOpen] = useState(true);
  const [boardTool, setBoardTool] = useState<TarkovMapDrawMode>("pan");
  const [brushColor, setBrushColor] = useState("");
  const [localMarks, setLocalMarks] = useState<RaidRoomMarkLike[]>(() => readSoloBoardMarks(mapId));
  const localMarkIdRef = useRef(localMarks.reduce((max, row) => (row.id > max ? row.id : max), 0));
  useEffect(() => {
    writeSoloBoardMarks(mapId, localMarks);
  }, [localMarks, mapId]);
  const nextSoloMarkId = useCallback(() => {
    localMarkIdRef.current += 1;
    return localMarkIdRef.current;
  }, []);
  const soloDrawColor = brushColor || SOLO_BOARD_DEFAULT_COLOR;
  const onSoloStroke = useCallback(
    (stroke: { floor: string; points: StrokePoint[] }) => {
      if (!stroke.points.length) return;
      const first = stroke.points[0];
      const last = stroke.points[stroke.points.length - 1];
      setLocalMarks((current) => [
        ...current,
        {
          id: nextSoloMarkId(),
          kind: "stroke",
          map_slug: mapId,
          floor: stroke.floor,
          x: first.x,
          z: first.z,
          x2: last.x,
          z2: last.z,
          points: stroke.points.map((pt) => [pt.x, pt.z]),
          author_user_id: me?.id || 0,
          author_display_name: "本地标点",
          color: soloDrawColor,
        },
      ]);
    },
    [mapId, me?.id, nextSoloMarkId, soloDrawColor],
  );
  const onSoloPin = useCallback(
    (mark: { floor: string; x: number; z: number }) => {
      setLocalMarks((current) => [
        ...current,
        {
          id: nextSoloMarkId(),
          kind: "pin",
          map_slug: mapId,
          floor: mark.floor,
          x: mark.x,
          z: mark.z,
          author_user_id: me?.id || 0,
          author_display_name: "本地标点",
          color: soloDrawColor,
        },
      ]);
    },
    [mapId, me?.id, nextSoloMarkId, soloDrawColor],
  );
  const onSoloLine = useCallback(
    (mark: { floor: string; x: number; z: number; x2: number; z2: number }) => {
      setLocalMarks((current) => [
        ...current,
        {
          id: nextSoloMarkId(),
          kind: "line",
          map_slug: mapId,
          floor: mark.floor,
          x: mark.x,
          z: mark.z,
          x2: mark.x2,
          z2: mark.z2,
          author_user_id: me?.id || 0,
          author_display_name: "本地标点",
          color: soloDrawColor,
        },
      ]);
    },
    [mapId, me?.id, nextSoloMarkId, soloDrawColor],
  );
  const onSoloText = useCallback(
    (mark: { floor: string; x: number; z: number; label: string }) => {
      const label = normalizeMarkLabel(mark.label);
      if (!label) return;
      setLocalMarks((current) => [
        ...current,
        {
          id: nextSoloMarkId(),
          kind: "text",
          map_slug: mapId,
          floor: mark.floor,
          x: mark.x,
          z: mark.z,
          label,
          author_user_id: me?.id || 0,
          author_display_name: "本地标点",
          color: soloDrawColor,
        },
      ]);
    },
    [mapId, me?.id, nextSoloMarkId, soloDrawColor],
  );
  const onSoloMarkMove = useCallback((mark: { id: number; x: number; z: number }) => {
    setLocalMarks((current) =>
      current.map((row) => (row.id === mark.id ? { ...row, x: mark.x, z: mark.z } : row)),
    );
  }, []);
  const onSoloMarkEdit = useCallback(
    (mark: { id: number; kind: "text" | "pin"; x: number; z: number; label: string }) => {
      const label = normalizeMarkLabel(mark.label);
      if (mark.kind === "text" && !label) return;
      setLocalMarks((current) =>
        current.map((row) => (row.id === mark.id ? { ...row, x: mark.x, z: mark.z, label } : row)),
      );
    },
    [],
  );
  const onSoloErase = useCallback((markId: number) => {
    setLocalMarks((current) => current.filter((row) => row.id !== markId));
  }, []);
  const onSoloUndo = useCallback(() => {
    setLocalMarks((current) => (current.length ? current.slice(0, -1) : current));
  }, []);
  const onSoloClear = useCallback(() => {
    Modal.confirm({
      title: "清空这张图上的全部临时标注？",
      okText: "清空",
      cancelText: "取消",
      okButtonProps: { danger: true },
      onOk: () => setLocalMarks([]),
    });
  }, []);
  const objDoneScope = scope;
  const objDoneLegacy = useMemo(() => raidPrepObjectiveDoneLegacyScopes(mapId), [mapId]);
  const [objDone, toggleObjDoneLocal, replaceObjDone] = useRaidPrepObjectiveDone(
    objDoneScope,
    objDoneLegacy,
  );
  const [keyBringIds, setKeyBringIds] = useState<string[]>([]);
  const lastLogMapId = useTarkovLastLogMapId();
  const lastLogPhase = useTarkovLastLogPhase();
  const logSync = useTarkovLogSyncDialog();
  const [progressTick, setProgressTick] = useState(0);
  const [edit, setEdit] = useState<PrepEdit | null>(null);
  const saveGeneration = useRef(0);
  const mountedRef = useRef(true);
  const lastSavedRef = useRef<{ key: string; serialized: string } | null>(null);
  const draftRestoredRef = useRef("");
  const retryTimerRef = useRef<number | null>(null);
  const retryCountRef = useRef(0);
  const errorNotifiedRef = useRef(false);
  const unmountDraftRef = useRef<{
    userId: number;
    gameMode: TarkovGameMode;
    mapId: string;
    session: typeof session;
    body: RaidPrepStatePayload;
  } | null>(null);
  useLayoutEffect(
    () => () => {
      saveGeneration.current++;
    },
    [],
  );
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
  const ownsQuery = useQuery({
    queryKey: tarkovKeyOwnsQueryKey(session.userId),
    queryFn: progressQueryFn(session, fetchTarkovKeyOwnsVersioned(session, fetchTarkovKeyOwns)),
    staleTime: 60_000,
    enabled: Boolean(me) && session.userId === me?.id,
  });
  useEffect(() => {
    if (!me || session.userId !== me.id || !session.isCurrent()) return;
    if (!ownsQuery.isSuccess || !ownsQuery.data) return;
    reconcileTarkovKeyOwnsFromQuery(session, ownsQuery.data);
  }, [me, ownsQuery.data, ownsQuery.dataUpdatedAt, ownsQuery.isSuccess, session]);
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
    enabled: Boolean(mapId && me && session.userId === me.id),
    staleTime: 30_000,
  });
  const logsQuery = useQuery({
    queryKey: ["guides-tarkov-raid-logs", mapId],
    queryFn: () => fetchTarkovRaidLogs({ mapId, limit: 8 }),
    enabled: Boolean(mapId && me),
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
  const myName = (me?.display_name || me?.username || "").trim() || (me ? `用户${me.id}` : "");
  const keyOwns = useMemo(
    () => keyOwnsForUser(ownsQuery.data?.item_ids, me ? { userId: me.id, name: myName } : null),
    [ownsQuery.data?.item_ids, me, myName],
  );
  const qRef = useRef(q);

  useEffect(() => {
    setKeyword(q);
    qRef.current = q;
  }, [q]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      const next = keyword.trim();
      if (qRef.current === next) return;
      qRef.current = next;
      const params = new URLSearchParams(searchParamsRef.current);
      if (next) params.set("q", next);
      else params.delete("q");
      replaceParams(params);
    }, 300);
    return () => window.clearTimeout(handle);
  }, [keyword, replaceParams]);

  useEffect(() => {
    if (!searchParams.get("types")) return;
    const next = new URLSearchParams(searchParams);
    next.delete("types");
    replaceParams(next);
  }, [searchParams, replaceParams]);

  const patchParams = useCallback(
    (mutate: (params: URLSearchParams) => void) => {
      const next = new URLSearchParams(searchParamsRef.current);
      mutate(next);
      replaceParams(next);
    },
    [replaceParams],
  );

  const setMap = useCallback(
    (id: string) => {
      patchParams((params) => {
        if (id) params.set("map", id);
        else params.delete("map");
        params.delete("sel");
        params.delete("q");
        params.delete("trader");
      });
      setKeyword("");
    },
    [patchParams],
  );

  const autoMapId = raidPrepAutoSwitchMapId({
    currentMapId: mapId,
    logMapId: lastLogPhase?.mapId || lastLogMapId,
    phaseKind: lastLogPhase?.kind,
    fillEmpty: false,
  });
  useEffect(() => {
    if (!autoMapId) return;
    const sig = `${autoMapId}:${lastLogPhase?.raidId || ""}:${lastLogPhase?.kind || "idle"}`;
    if (autoMapSigRef.current === sig) return;
    autoMapSigRef.current = sig;
    setMap(autoMapId);
    message.info(`已按游戏日志切换到${logMapLabel(autoMapId)}`);
  }, [autoMapId, lastLogPhase?.kind, lastLogPhase?.raidId, setMap, autoMapSigRef]);

  /** 目录不含区轮廓；筛选在前端。 */
  const prepQuery = useQuery({
    queryKey: ["guides-tarkov-raid-prep", gameMode, mapId],
    queryFn: () => fetchTarkovRaidPrep({ map: mapId, gameMode }),
    enabled: Boolean(mapId),
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const mapQuery = useQuery({
    queryKey: ["guides-tarkov-map", gameMode, mapId],
    queryFn: () => fetchTarkovMapDetail(mapId),
    enabled: Boolean(mapId),
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const mapsQuery = useQuery({
    queryKey: ["guides-tarkov-maps", gameMode],
    queryFn: fetchTarkovMaps,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const mapOptions = useMemo(
    () => raidPrepMapOptions(mapsQuery.data?.items),
    [mapsQuery.data?.items],
  );

  const geometry = useRaidPrepGeometry(mapId, selected);

  const catalog = useMemo(() => prepQuery.data?.items ?? [], [prepQuery.data]);
  const catalogRich = useMemo(
    () => hydrateRaidPrepCatalogRows(catalog, geometry.byId),
    [catalog, geometry.byId],
  );
  const overlayTasks = geometry.items;
  // 缓存命中可直接恢复，过期缓存正在重读及读取失败都不能充当保存基线。
  const snapshot = stateQuery.data;
  const readable =
    prepQuery.isSuccess &&
    (!me ||
      (stateQuery.isSuccess &&
        stateQuery.fetchStatus === "idle" &&
        snapshot?.map === mapId &&
        snapshot.game_mode === gameMode));
  const [restored, setRestored] = useState<typeof snapshot>();
  const markEdited = useCallback(
    (kind: PrepEdit) => {
      if (!me || !readable || !snapshot || restored !== snapshot || !session.isCurrent()) return;
      saveGeneration.current++;
      setEdit(kind);
    },
    [me, readable, restored, session, snapshot],
  );
  const onUserObjectiveToggle = useCallback(() => markEdited("immediate"), [markEdited]);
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
    enabled: true,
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
  const shareOpen = Boolean(share);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTypingTarget(event.target)) return;
      if (event.key === "Escape") {
        setBoardTool("pan");
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        const modalOpen =
          changeMapOpen ||
          guideOpen ||
          logSync.open ||
          shareOpen ||
          Boolean(document.querySelector(".ant-modal-wrap:not([style*='display: none'])"));
        if (modalOpen || localMarks.length === 0) return;
        event.preventDefault();
        onSoloUndo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [changeMapOpen, guideOpen, localMarks.length, logSync.open, onSoloUndo, shareOpen]);
  useEffect(() => {
    if (!prepQuery.isSuccess || !catalog.length) return;
    const valid = new Set(catalog.map((row) => row.id));
    const next = selected.filter((id) => valid.has(id));
    if (next.join(",") === selected.join(",")) return;
    patchParams((params) => {
      const serialized = serializeSelectedIds(next);
      if (serialized) params.set("sel", serialized);
      else params.delete("sel");
    });
  }, [patchParams, prepQuery.isSuccess, catalog, selected]);

  const applySelected = useCallback(
    (next: string[]) => {
      const serialized = serializeSelectedIds(next);
      patchParams((params) => {
        if (serialized) params.set("sel", serialized);
        else params.delete("sel");
      });
    },
    [patchParams],
  );

  const hydratedKeyRef = useRef("");
  useEffect(() => {
    if (!mapId || !readable || !session.isCurrent()) {
      hydratedKeyRef.current = "";
      setRestored(undefined);
      setEdit(null);
      return;
    }
    const key = [stateQuery.dataUpdatedAt, taskDonesQuery.dataUpdatedAt].join(":");
    if (hydratedKeyRef.current === key && restored === snapshot) return;
    hydratedKeyRef.current = key;
    const recovering = !restored || restored !== snapshot;
    const urlSel = parseCsvParam(searchParamsRef.current.get("sel"));
    const fromState = recovering ? (snapshot?.selected ?? []) : [];
    let next = urlSel.length ? urlSel : fromState;
    const plan = planRaidPrepTaskProgressSync({
      catalogIds: catalog.map((row) => row.id),
      selectedIds: next,
      startedIds: loadTaskStartedIds(gameMode),
      doneIds: doneTaskIds,
    });
    next = settleRaidPrepSelection({
      selectedIds: plan.nextIds,
      completedIds: doneTaskIds,
    }).nextIds;
    if (next.join(",") !== selected.join(",")) applySelected(next);
    if (recovering && snapshot) {
      const persistKey = me ? raidPrepPersistScopeKey(me.id, gameMode, mapId) : "";
      lastSavedRef.current = persistKey
        ? { key: persistKey, serialized: serializeRaidPrepStateBody(snapshot) }
        : null;
      if (me && draftRestoredRef.current !== persistKey) {
        draftRestoredRef.current = persistKey;
        const draft = readRaidPrepDraft(me.id, gameMode, mapId);
        if (draft) {
          if (sameCanonicalRaidPrepStateBody(draft.body, snapshot)) {
            clearRaidPrepDraft(me.id, gameMode, mapId);
          } else {
            if (draft.body.selected.join(",") !== selected.join(",")) {
              applySelected(draft.body.selected);
            }
            setKeyBringIds(draft.body.key_brings);
            replaceObjDone(
              objectiveDonesToSkipMap(
                draft.body.objective_dones.map((row) => ({
                  task_id: row.task_id,
                  objective_id: row.objective_id,
                  user_id: me.id,
                })),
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
            setRestored(snapshot);
            setEdit("debounced");
            return;
          }
        }
      }
      setKeyBringIds(snapshot.key_brings ?? []);
      setEdit(null);
      setRestored(snapshot);
    }
    const fromServer =
      me && snapshot
        ? objectiveDonesToSkipMap(
            (snapshot.objective_dones || []).map((row) => ({
              task_id: row.task_id,
              objective_id: row.objective_id,
              user_id: me.id,
            })),
            me.id,
          )
        : undefined;
    const stored = readRaidPrepObjectiveDoneWithLegacy(objDoneScope, objDoneLegacy);
    const merged = mergeSkipMapsIfChanged(stored, fromServer);
    const sealed = adoptObjectiveSkip(stored, merged);
    if (sealed) replaceObjDone(sealed);
  }, [
    applySelected,
    catalog,
    doneTaskIds,
    gameMode,
    mapId,
    me,
    adoptObjectiveSkip,
    objDoneLegacy,
    objDoneScope,
    readable,
    replaceObjDone,
    restored,
    selected,
    session,
    snapshot,
    stateQuery.dataUpdatedAt,
    taskDonesQuery.dataUpdatedAt,
  ]);

  useEffect(() => {
    if (!edit || !me || !readable || !snapshot || restored !== snapshot) return;
    const userId = me.id;
    const baseline = {
      selected: snapshot.selected ?? [],
      objective_dones: snapshot.objective_dones ?? [],
      key_brings: snapshot.key_brings ?? [],
    };
    // 仅套用任务选择。档案里的旧步骤可能已不在当前目录，不能按目录裁剪或混入本机覆盖。
    const catalogIds = catalog.map((row) => row.id);
    const catalogSet = new Set(catalogIds);
    const archivedServerDones = (snapshot.objective_dones ?? []).filter(
      (row) => row.task_id && !catalogSet.has(row.task_id),
    );
    const body =
      typeof edit === "object"
        ? { ...baseline, selected: edit.sharedIds }
        : {
            selected,
            objective_dones: clipRaidPrepStateObjectiveDones([
              ...skipMapToObjectiveDones(objDone, {
                userId,
                name: myName,
              }).map((row) => ({
                task_id: row.task_id,
                objective_id: row.objective_id,
              })),
              ...archivedServerDones,
            ]),
            key_brings: keyBringIds,
          };
    const generation = saveGeneration.current;
    const scopeKey = raidPrepPersistScopeKey(userId, gameMode, mapId);
    const canStillTouchSession = () =>
      session.userId === userId && session.isCurrent() && getTarkovGameMode() === gameMode;
    const current = () => {
      const state = queryClient.getQueryState(stateKey);
      return (
        mountedRef.current &&
        generation === saveGeneration.current &&
        canStillTouchSession() &&
        state?.status === "success" &&
        state.fetchStatus === "idle" &&
        state.data === snapshot
      );
    };
    const clearRetry = () => {
      if (retryTimerRef.current != null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
    const runPut = (payload: RaidPrepStatePayload, isRetry: boolean): Promise<void> => {
      if (!canStillTouchSession()) return Promise.resolve();
      const writeToken = beginRaidPrepWrite(scopeKey);
      // 已离开时让下次打开重读，旧应答不能更新新编辑器或新登录的缓存。
      void queryClient.invalidateQueries({ queryKey: stateKey, exact: true, refetchType: "none" });
      return putTarkovRaidPrepState(mapId, payload, gameMode)
        .then((saved) => {
          if (saved.map !== mapId || saved.game_mode !== gameMode) return;
          const normalized = raidPrepStateBodyFromResponse(saved);
          if (canStillTouchSession()) {
            clearRaidPrepDraftIfMatches(userId, gameMode, mapId, payload, normalized);
          }
          if (writeToken.isLatest() && current()) {
            lastSavedRef.current = {
              key: scopeKey,
              serialized: serializeRaidPrepStateBody(normalized),
            };
            retryCountRef.current = 0;
            errorNotifiedRef.current = false;
            clearRetry();
            const diffMsg = describeRaidPrepNormalizationDiff(payload, normalized);
            if (diffMsg) message.warning(diffMsg);
            queryClient.setQueryData(stateKey, saved);
          }
        })
        .catch((exc) => {
          if (!canStillTouchSession()) return;
          if (!writeToken.isLatest()) return;
          writeRaidPrepDraft(userId, gameMode, mapId, payload);
          if (!errorNotifiedRef.current || !isRetry) {
            errorNotifiedRef.current = true;
            message.error(apiError(exc, "保存个人准备失败"));
          }
          if (mountedRef.current && retryCountRef.current < RAID_PREP_DRAFT_MAX_RETRIES) {
            const delay = RAID_PREP_DRAFT_RETRY_DELAYS_MS[retryCountRef.current] ?? 3000;
            retryCountRef.current += 1;
            clearRetry();
            retryTimerRef.current = window.setTimeout(() => {
              retryTimerRef.current = null;
              if (!canStillTouchSession() || !mountedRef.current || !writeToken.isLatest()) return;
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
        });
    };
    const save = () => {
      if (!current()) return;
      unmountDraftRef.current = null;
      clearRetry();
      retryCountRef.current = 0;
      setEdit(null);
      const lastSavedMatches =
        lastSavedRef.current?.key === scopeKey &&
        lastSavedRef.current.serialized === serializeRaidPrepStateBody(body);
      // 前一次 PUT 尚未确认时，撤销编辑即使等于原始基线也要发出。
      if (
        !queryClient.getQueryState(stateKey)?.isInvalidated &&
        (lastSavedMatches || sameRaidPrepStateBody(baseline, body))
      ) {
        return;
      }
      void runPut(body, false);
    };
    if (edit !== "debounced") {
      unmountDraftRef.current = null;
      save();
      return;
    }
    unmountDraftRef.current = { userId, gameMode, mapId, session, body };
    const handle = window.setTimeout(save, 700);
    return () => window.clearTimeout(handle);
  }, [
    catalog,
    edit,
    gameMode,
    keyBringIds,
    mapId,
    me,
    myName,
    objDone,
    queryClient,
    readable,
    restored,
    selected,
    session,
    snapshot,
    stateKey,
  ]);

  useEffect(() => {
    const onProgress = (event: Event) => {
      const detail = (event as CustomEvent<TarkovTaskProgressDetail>).detail;
      if (!detail || detail.mode !== gameMode) return;
      const plan = planRaidPrepTaskProgressSync({
        catalogIds: catalog.map((row) => row.id),
        selectedIds: selected,
        startedIds: detail.started,
        doneIds: detail.done,
      });
      const settled = settleRaidPrepSelection({
        selectedIds: plan.nextIds,
        completedIds: detail.completedIds?.length ? detail.completedIds : detail.done,
      });
      if (settled.nextIds.join(",") !== selected.join(",")) {
        applySelected(settled.nextIds);
      }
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
      setProgressTick((n) => n + 1);
    };
    window.addEventListener(TARKOV_TASK_PROGRESS_EVENT, onProgress);
    return () => window.removeEventListener(TARKOV_TASK_PROGRESS_EVENT, onProgress);
  }, [
    adoptObjectiveSkip,
    applySelected,
    catalog,
    gameMode,
    objDoneLegacy,
    objDoneScope,
    replaceObjDone,
    selected,
  ]);

  useEffect(() => {
    const latest = logsQuery.data?.items?.[0];
    if (!latest || latest.aborted || !latest.ended_at) return;
    const settled = settleRaidPrepSelection({
      selectedIds: selected,
      completedIds: doneTaskIds,
      aborted: latest.aborted,
    });
    if (settled.removedIds.length) applySelected(settled.nextIds);
  }, [applySelected, doneTaskIds, logsQuery.data, selected]);

  const selectedIdSet = useMemo(() => new Set(selected), [selected]);
  const hasPrestigeTasks = useMemo(
    () => catalogRich.some((row) => resolveTaskPrestigeCycle(row) > 0),
    [catalogRich],
  );
  const rows = useMemo(
    () =>
      filterRaidPrepRows(catalogRich, {
        q,
        faction,
        prestigeLevel,
        showAllPrestige,
        keepIds: selectedIdSet,
      }),
    [catalogRich, faction, prestigeLevel, q, selectedIdSet, showAllPrestige],
  );

  const selectedTasks = useMemo(
    () =>
      filterRaidPrepRows(selectedTasksFromCatalog(catalogRich, selected), {
        faction,
      }),
    [catalogRich, faction, selected],
  );
  const guideTasks = useMemo(
    () => mergeRaidPrepGuideTasks(selectedTasks, catalogRich, guideTaskId),
    [catalogRich, guideTaskId, selectedTasks],
  );
  const objectiveDones = useMemo(
    () =>
      me
        ? skipMapToObjectiveDones(objDoneView, {
            userId: me.id,
            name: myName,
          })
        : undefined,
    [me, myName, objDoneView],
  );
  const statusGroups = useMemo(() => {
    const grouped = groupRaidPrepRowsByProgress(rows, doneTaskSet, startedTaskSet);
    return {
      active: pinSelectedRaidPrepRows(grouped.active, selectedIdSet),
      todo: pinSelectedRaidPrepRows(grouped.todo, selectedIdSet),
      done: pinSelectedRaidPrepRows(grouped.done, selectedIdSet),
    };
  }, [doneTaskSet, rows, selectedIdSet, startedTaskSet]);
  const participantsByTask = useMemo(() => {
    const name = (me?.display_name || me?.username || "").trim() || "?";
    const map = new Map<string, Array<{ name: string; userId?: number }>>();
    for (const task of selectedTasks) {
      map.set(task.id, [{ name, userId: me?.id }]);
    }
    return map;
  }, [selectedTasks, me?.id, me?.display_name, me?.username]);
  const keyBrings = useMemo(
    () =>
      me
        ? keyBringIds.map((itemId) => ({
            item_id: itemId,
            user_id: me.id,
            display_name: myName,
          }))
        : [],
    [keyBringIds, me, myName],
  );
  const soloRoom = useMemo(
    () =>
      buildSoloRaidRoomDetail({
        gameMode,
        mapSlug: mapId,
        user: me ? { id: me.id, displayName: myName } : null,
        selectedIds: selected,
        keyBringIds,
        keyOwnIds: ownsQuery.data?.item_ids,
        objectiveDones: objectiveDones?.map((row) => ({
          task_id: row.task_id,
          objective_id: row.objective_id,
        })),
      }),
    [gameMode, keyBringIds, mapId, me, myName, objectiveDones, ownsQuery.data?.item_ids, selected],
  );
  const displayLogPhases = useMemo(
    () => overlayRaidRoomLocalPhase([], me?.id, lastLogPhase),
    [lastLogPhase, me?.id],
  );
  const phaseByUser = useMemo(() => {
    const map = new Map<number, (typeof displayLogPhases)[number]>();
    for (const row of displayLogPhases) map.set(row.userId, row);
    return map;
  }, [displayLogPhases]);
  const roomLiveStatus =
    lastLogPhase?.kind === "raid_started"
      ? "in_raid"
      : raidRoomLiveStatus(me?.id ? [me.id] : [], displayLogPhases);
  const overlays = useMemo(() => buildRaidPrepOverlays(overlayTasks, mapId), [overlayTasks, mapId]);
  const hideLocalFix = shouldSuppressLocalPlayerFix({
    viewMapId: mapId,
    logMapId: lastLogPhase?.mapId || lastLogMapId,
    phaseKind: lastLogPhase?.kind,
  });
  const toggleKeyBring = (itemId: string) => {
    markEdited("debounced");
    setKeyBringIds((current) =>
      current.includes(itemId) ? current.filter((id) => id !== itemId) : [...current, itemId],
    );
  };
  const toggleKeyOwn = useCallback(
    async (itemId: string) => {
      if (!me || session.userId !== me.id || !session.isCurrent()) return;
      const current = ownsQuery.data?.item_ids || [];
      try {
        await toggleRaidPrepKeyOwn(queryClient, session, current, itemId, (have) =>
          have ? removeTarkovKeyOwn(itemId) : addTarkovKeyOwn(itemId),
        );
      } catch (exc) {
        if (!session.isCurrent()) return;
        message.error(apiError(exc, "更新钥匙拥有失败"));
      }
    },
    [me, ownsQuery.data?.item_ids, queryClient, session],
  );
  const colorByTask = useMemo(() => {
    const map = new Map<string, string>();
    selected.forEach((id, index) => {
      map.set(id, colorForTaskIndex(index));
    });
    return map;
  }, [selected]);
  const mapLabel =
    mapQuery.data?.name || mapOptions.find((item) => item.id === mapId)?.label || mapId;

  const toggleSelected = useCallback(
    (id: string) => {
      patchParams((params) => {
        const current = parseCsvParam(params.get("sel"));
        if (!current.includes(id) && doneTaskSet.has(id)) {
          return;
        }
        const next = current.includes(id)
          ? current.filter((item) => item !== id)
          : [...current, id].slice(0, RAID_PREP_MAX_SELECTED);
        if (next.join(",") === current.join(",")) return;
        markEdited("debounced");
        const serialized = serializeSelectedIds(next);
        if (serialized) params.set("sel", serialized);
        else params.delete("sel");
      });
    },
    [doneTaskSet, markEdited, patchParams],
  );

  useEffect(() => {
    if (!mapId) navigate(TARKOV_HOME_PATH, { replace: true });
  }, [mapId, navigate]);

  if (!mapId) return null;

  const shareReady =
    readable &&
    (!me ||
      (restored === snapshot && taskDonesQuery.isSuccess && taskDonesQuery.fetchStatus === "idle"));
  const available =
    share && shareReady
      ? filterRaidPrepRows(selectedTasksFromCatalog(catalog, share.ids), {
          faction,
          excludeIds: doneTaskIds,
        }).slice(0, RAID_PREP_MAX_SELECTED)
      : [];
  const resolveShare = (accept: boolean) => {
    if (!session.isCurrent() || getTarkovGameMode() !== gameMode) return;
    const params = new URLSearchParams(searchParams);
    if (accept) {
      if (!available.length) return;
      const sharedIds = available.map((task) => task.id);
      params.set("sel", serializeSelectedIds(sharedIds));
      markEdited({ sharedIds });
    }
    replaceParams(params, true);
  };

  return (
    <TarkovRaidWorkspace
      sidebarsOpen={sidebarsOpen}
      alerts={
        prepQuery.isError ? (
          <Alert
            type="error"
            showIcon
            message="任务点位加载失败"
            description={apiError(prepQuery.error, "任务点位加载失败")}
          />
        ) : null
      }
      title={soloRoom.title}
      meta={
        <>
          {mapLabel}
          {mapId ? <TarkovGoonSightingHint mapId={mapId} variant="inline" /> : null}
          {" · "}
          {soloRoom.member_count}/{soloRoom.max_members}
          {" · "}
          <span
            className={styles.roomLive}
            data-in-raid={roomLiveStatus === "in_raid" ? "true" : "false"}
          >
            {formatRaidRoomLiveStatus(roomLiveStatus)}
          </span>
        </>
      }
      members={<TarkovRaidMemberStrip members={soloRoom.occupants} phaseByUser={phaseByUser} />}
      topActions={
        <>
          <button type="button" className={styles.dockChip} onClick={() => setChangeMapOpen(true)}>
            更换地图
          </button>
        </>
      }
      goonMapId={mapId}
      map={
        <TarkovRaidSessionMap
          publicId={SOLO_RAID_ROOM_PUBLIC_ID}
          mapId={mapId}
          detail={mapQuery.data}
          loading={mapQuery.isLoading}
          error={mapQuery.isError ? mapQuery.error : undefined}
          questOverlays={overlays}
          questObjectiveDones={objectiveDones}
          questSkippedByTask={objDoneView}
          focusRequest={focusRequest}
          highlightTaskId={highlightTaskId}
          boardMarks={localMarks}
          suppressLocalFix={hideLocalFix}
          authorUserId={me?.id || 0}
          authorDisplayName={myName}
          drawColor={soloDrawColor}
          drawMode={boardTool}
          showSidebars={sidebarsOpen}
          members={soloRoom.occupants}
          onStroke={onSoloStroke}
          onPin={onSoloPin}
          onLine={onSoloLine}
          onText={onSoloText}
          onTextMove={onSoloMarkMove}
          onPinMove={onSoloMarkMove}
          onMarkEdit={onSoloMarkEdit}
          onEraseMark={onSoloErase}
          onQuestLabelClick={onQuestLabelClick}
          onQuestCompleteObjective={toggleObjDone}
          questParticipantsByTask={participantsByTask}
          lockKeyMode="solo"
          lockKeyOwns={keyOwns}
          lockKeyBrings={keyBrings}
          toolbar={
            <TarkovMapDrawToolbar
              tool={boardTool}
              onToolChange={setBoardTool}
              brushColor={brushColor}
              defaultColor={SOLO_BOARD_DEFAULT_COLOR}
              onBrushColorChange={setBrushColor}
              colorHint="选择临时画板颜色（仅保存在当前浏览器标签页）"
              onUndo={onSoloUndo}
              canUndo={localMarks.length > 0}
              canClear={localMarks.length > 0}
              onClear={onSoloClear}
              clearTitle="清空本地临时标注"
              sidebarsOpen={sidebarsOpen}
              onToggleSidebars={() => setSidebarsOpen((open) => !open)}
              ariaLabel="本地临时标注"
            />
          }
        />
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
                  title={`当前 ${prestigeLevel} 转，默认隐藏其他转生周期任务（已选任务保留）`}
                  onClick={() => setShowAllPrestige((v) => !v)}
                >
                  {showAllPrestige ? "仅看当前转生任务" : `显示全部转生任务（${prestigeLevel}转）`}
                </button>
              ) : null
            }
            leading={
              <div className={styles.dockLeadActions}>
                <TarkovShotDirButton />
                <TarkovRaidPrepSummary
                  variant="dock"
                  tasks={selectedTasks}
                  mapId={mapId}
                  participantsByTask={participantsByTask}
                  keyOwns={keyOwns}
                  keyBrings={keyBrings}
                  canToggleKeyBring={Boolean(me)}
                  onToggleKeyBring={me ? toggleKeyBring : undefined}
                  canToggleKeyOwn={Boolean(me)}
                  onToggleKeyOwn={me ? toggleKeyOwn : undefined}
                  skippedByTask={objDoneView}
                  doneTaskIds={doneTaskIds}
                  objectiveDones={objectiveDones}
                  currentUserId={me?.id}
                  currentUser={
                    me
                      ? {
                          userId: me.id,
                          name: myName,
                        }
                      : null
                  }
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
                  open={guideOpen}
                  onOpenChange={setGuideOpen}
                  tasks={guideTasks}
                  mapId={mapId}
                  activeId={guideTaskId}
                  onActiveIdChange={setGuideTaskId}
                  participantsByTask={participantsByTask}
                  skippedByTask={objDoneView}
                  doneTaskIds={doneTaskIds}
                  onToggleObjective={toggleObjDone}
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
                    mapSlug={mapId}
                    compact
                    checked={selectedIdSet.has(row.id)}
                    highlighted={selectedIdSet.has(row.id)}
                    status={taskStatusOf(row.id)}
                    done={taskStatusOf(row.id) === "done"}
                    active={highlightTaskId === row.id}
                    color={
                      selectedIdSet.has(row.id)
                        ? colorByTask.get(row.id) || colorForTaskIndex(0)
                        : undefined
                    }
                    skipped={raidPrepSkippedIds(objDoneView, row.id)}
                    onToggleObjective={toggleObjDone}
                    onToggle={toggleSelected}
                    onNeedDetail={geometry.ensure}
                    onLocate={locateTask}
                    onTitle={openGuide}
                    onSetStatus={(id, status) => {
                      if (taskStatusOf(id) !== status) markEdited("debounced");
                      changeTaskStatus(id, status);
                    }}
                  />
                )}
              />
            )}
          </div>
        </>
      }
    >
      {share && (
        <Modal
          open
          title={`是否套用来自 ${share.mode.toUpperCase()} 的分享任务？`}
          okText="套用分享任务"
          cancelText="保留当前选择"
          okButtonProps={{ disabled: !available.length }}
          onCancel={() => resolveShare(false)}
          onOk={() => resolveShare(true)}
        >
          {!shareReady ? (
            prepQuery.isError || stateQuery.isError || taskDonesQuery.isError ? (
              "读取当前任务或存档失败，暂时无法套用。"
            ) : (
              "正在读取当前任务和存档…"
            )
          ) : available.length ? (
            <>
              <p>
                {mapLabel} · {gameMode.toUpperCase()} 的当前选择将替换为以下 {available.length}{" "}
                个任务。
                {me ? "确认后将保存到当前模式，钥匙和任务步骤保持不变。" : "仅在本页生效。"}
              </p>
              <ul>
                {available.map((task) => (
                  <li key={task.id}>{task.name || task.id}</li>
                ))}
              </ul>
            </>
          ) : (
            "分享中没有适用于当前模式的未完成任务。"
          )}
        </Modal>
      )}
      <TarkovRaidPrepEntryModal
        open={changeMapOpen}
        step="solo"
        currentMapId={mapId}
        onClose={() => setChangeMapOpen(false)}
        onSoloMap={setMap}
      />
      <TarkovLogSyncRangeModal
        open={logSync.open}
        sessions={logSync.sessions}
        onCancel={logSync.closeDialog}
        onConfirm={logSync.confirm}
      />
    </TarkovRaidWorkspace>
  );
}
