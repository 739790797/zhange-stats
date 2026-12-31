import { apiError } from "@/shared/api/apiError";
import { useAuthStore } from "@/features/auth/model/authStore";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { FullscreenExitOutlined, FullscreenOutlined } from "@ant-design/icons";
import { Spin } from "antd";
import {
  exitMapFullscreen,
  mapFullscreenEnabled,
  mapFullscreenTarget,
  mapWrapInFullscreen,
  requestMapFullscreen,
} from "@/features/guides/tarkov/model/tarkovMapFullscreen";
import { TarkovMapFullscreenRootContext } from "@/features/guides/tarkov/components/mapViewer/tarkovMapFullscreenContext";
import { useNavigate } from "react-router-dom";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  fetchTarkovMapLoot,
  type TarkovMapBoss,
  type TarkovMapBtrStop,
  type TarkovMapExtract,
  type TarkovMapHazard,
  type TarkovMapLock,
  type TarkovMapLootContainer,
  type TarkovMapLootLoose,
  type TarkovMapLootLooseCategory,
  type TarkovMapSpawn,
  type TarkovMapStationaryWeapon,
  type TarkovMapSwitch,
} from "@/features/guides/tarkov/api/guidesApi";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import { TarkovMapCanvasMarkerLayer } from "@/features/guides/tarkov/components/mapViewer/tarkovMapCanvasMarkerLayer";
import { isCanvasMarkerEvent } from "@/features/guides/tarkov/model/tarkovMapCanvasMarkers";
import {
  getBounds,
  getCRS,
  getScaledBounds,
  pos,
  positionIsInBounds,
} from "@/features/guides/tarkov/components/mapViewer/tarkovMapCrs";
import { tarkovBossHref } from "@/features/guides/tarkov/model/tarkovHomeNav";
import {
  isPlaceEditTool,
  placeVisibleOnFloor,
  resolveMapPlaceLabels,
  type TarkovMapPlaceEdit,
  type TarkovMapPlaceLike,
} from "@/features/guides/tarkov/model/tarkovMapPlaceLabels";
import {
  collectRaidPrepQuestFilterPeopleOrSelf,
  colorForUserId,
  defaultQuestPersonOffKeys,
  filterRaidPrepOverlaysForSelection,
  mapLayerFloorBands,
  overlayFloorForPoint,
  overlayFloorForSpan,
  raidPrepParticipants,
  raidPrepPersonKey,
  raidPrepQuestPointMenuActions,
  type RaidPrepMapParticipant,
  type RaidPrepObjectiveDoneLike,
  type RaidPrepSkipMap,
  type RaidPrepPoint,
  type TarkovRaidPrepOverlay,
} from "@/features/guides/tarkov/model/tarkovRaidPrep";
import { itemHrefFromTypesOrHandbook } from "@/features/guides/tarkov/model/tarkovItemTypes";
import { attachFallbackImgErrors } from "@/features/guides/tarkov/model/tarkovMapImgFallback";
import { setMarkerOutlineVisible } from "@/features/guides/tarkov/components/mapViewer/tarkovMapMarkerOutlineLayers";
import {
  collectPlayerFixMarks,
  playerFixCameraTarget,
  playerFixFollowSig,
  playerFixMarkerCaption,
  playerFixPulseOpacity,
  type RaidRoomPlayerFixPulseLine,
  type TarkovMapPlayerMark,
  isMapDrawTool,
  isTypingTarget,
  shouldRightButtonPanMap,
  MARK_TEXT_MAX,
  mergeBoardMarks,
  normalizeMarkLabel,
  simplifyStroke,
  strokeContentFingerprint,
  strokeFingerprint,
  type RaidRoomDraftStroke,
  type RaidRoomKeyBringLike,
  type RaidRoomMarkLike,
  type StrokePoint,
  type TarkovMapDrawMode,
} from "@/features/guides/tarkov/model/tarkovRaidRooms";
import {
  MAP_OFF_LEVEL_OPACITY,
  mapBaseOffLevel,
} from "@/features/guides/tarkov/model/tarkovMapFloors";
import {
  baseFloorLabel,
  findInteractiveMap,
  findRasterMap,
  type TarkovDevMapLayer,
} from "@/features/guides/tarkov/model/tarkovMapImages";
import {
  cancelAccountMapFilters,
  getAccountMapFilterSyncState,
  pullAccountMapFilters,
  retryAccountMapFilters,
  scheduleAccountMapFilters,
  subscribeAccountMapFilterSync,
  type TarkovMapFilterSyncState,
} from "@/features/guides/tarkov/model/tarkovMapFilterAccount";
import { onTarkovProgressOwnerReset } from "@/features/guides/tarkov/model/tarkovProgressOwner";
import {
  defaultShownFloorName,
  loadTarkovMapViewerPrefs,
  mapFocusZoom,
  overlayFlagsForMode,
  resolveMapFloor,
  resolveMapStyle,
  saveTarkovMapViewerPrefs,
  withBossKind,
  withExtractKind,
  withLootContainerKind,
  withLootLooseKind,
  withMapFloor,
  type TarkovMapOverlayMode,
  type TarkovMapViewerPrefs,
} from "@/features/guides/tarkov/model/tarkovMapViewerPrefs";
import {
  anyPresentExtractKindOn,
  extractKindsPresent,
  tarkovExtractKind,
} from "@/features/guides/tarkov/model/tarkovMapExtracts";
import {
  isHazardKindOn,
  isLootContainerKindOn,
  lootContainerKindsPresent,
  tarkovLockHref,
  tarkovMarkerTargetFloor,
  mapLayerMarkerFloorBands,
  type TarkovLockKeyMode,
} from "@/features/guides/tarkov/model/tarkovMapMarkers";
import {
  buildLootLooseCategoryIndex,
  lootLooseKindsPresent,
  lootLooseRowVisible,
} from "@/features/guides/tarkov/model/tarkovMapLootLoose";
import { useTarkovScreenshotPosition } from "@/features/guides/tarkov/hooks/useTarkovScreenshotPosition";
import styles from "./TarkovMapViewer.module.css";
import { TarkovMapFilterPanel } from "./mapViewer/TarkovMapFilterPanel";
import { TarkovMapQuickTools } from "./mapViewer/TarkovMapQuickTools";
import {
  collectSearchHighlightCanvasIds,
  type TarkovMapQuickHit,
} from "@/features/guides/tarkov/model/tarkovMapQuickSearch";
import { type MapRuntime, BOARD_PANE, PLAYER_PULSE_PANE, SVG_BASE_PANE } from "./mapViewer/runtime";
import {
  applyBasemapZoomCap,
  attachInteractiveSvg,
  attachInteractiveTiles,
  attachPanPerfGuards,
  attachZoomControl,
  floorLayerSupportsStyle,
  resolveEffectiveFloorForStyle,
  resolveTempStyleForFloor,
  setSvgBakedTextHidden,
  setSvgFloor,
} from "./mapViewer/layers/base";
import {
  addBoardMarks,
  clearLinePreview,
  clearLocalDraft,
  createStrokeGestureController,
  lineAnchorCancelReason,
  parkLocalStroke,
  renderLinePreviewRubberBand,
  renderLinePreviewStart,
  renderLocalDraft,
  resolveLineAnchorClick,
  strokeToMark,
  type LineStartAnchor,
} from "./mapViewer/layers/board";
import {
  addBtrMarkers,
  addExtractMarkers,
  addHazardOutlines,
  addLockOutlines,
  addSwitchOutlines,
  collectBossMarkers,
  collectHazardMarkers,
  collectLockMarkers,
  collectLootContainerMarkers,
  collectLootLooseMarkers,
  collectPadlockMarkers,
  collectPlayerSpawnMarkers,
  collectStationaryMarkers,
  collectSwitchMarkers,
  type TarkovMapPadlockLike,
} from "./mapViewer/layers/markers";
import { addLabelMarkers, addPlaceBoxes } from "./mapViewer/layers/places";
import {
  syncPlayerFixMarkers,
  syncPlayerFixPulseLines,
  syncRemoteDrafts,
} from "./mapViewer/layers/players";
import {
  type QuestClickHandler,
  addQuestLabels,
  isLeafletViewReady,
  addQuestOverlays,
  applyQuestLabelHighlight,
  bindQuestActionPopup,
  leafletLayerMap,
  overlayBubbleHtml,
} from "./mapViewer/layers/quests";

export type TarkovMapFocusRequest = RaidPrepPoint & { seq: number; floor?: string };

type Props = {
  slug: string;
  parentSlug?: string;
  extracts?: TarkovMapExtract[];
  bosses?: TarkovMapBoss[];
  spawns?: TarkovMapSpawn[];
  locks?: TarkovMapLock[];
  padlocks?: TarkovMapPadlockLike[];
  hazards?: TarkovMapHazard[];
  switches?: TarkovMapSwitch[];
  stationaryWeapons?: TarkovMapStationaryWeapon[];
  btrStops?: TarkovMapBtrStop[];
  lootContainers?: TarkovMapLootContainer[];
  lootLoose?: TarkovMapLootLoose[];
  lootLooseCategories?: TarkovMapLootLooseCategory[];
  questOverlays?: TarkovRaidPrepOverlay[];
  fill?: boolean;
  /** 左下角放大缩小。联机地图关掉，滚轮仍可缩放。 */
  zoomControl?: boolean;
  className?: string;
  boardMarks?: RaidRoomMarkLike[];
  remoteDrafts?: RaidRoomDraftStroke[];
  remotePlayerFixes?: TarkovMapPlayerMark[];
  playerFixPulseLines?: RaidRoomPlayerFixPulseLine[];
  suppressLocalFix?: boolean;
  drawColor?: string;
  authorUserId?: number;
  authorDisplayName?: string;
  drawMode?: TarkovMapDrawMode;
  onStroke?: (stroke: { floor: string; points: StrokePoint[] }) => void;
  onPin?: (mark: { floor: string; x: number; z: number }) => void;
  onLine?: (mark: { floor: string; x: number; z: number; x2: number; z2: number }) => void;
  onText?: (mark: { floor: string; x: number; z: number; label: string }) => void;
  onTextMove?: (mark: { id: number; x: number; z: number }) => void;
  onPinMove?: (mark: { id: number; x: number; z: number }) => void;
  onMarkEdit?: (mark: {
    id: number;
    kind: "text" | "pin";
    x: number;
    z: number;
    label: string;
  }) => void;
  /** 文字/钉点标记谁能拖和编辑；不给 = 都能。 */
  canDragTextMark?: (mark: { id: number; author_user_id: number }) => boolean;
  onDraftStroke?: (draft: { floor: string; points: StrokePoint[] } | null) => void;
  onEraseMark?: (markId: number) => void;
  onFloorChange?: (floor: string) => void;
  /** 点击任务点位或名称：打开该任务攻略 */
  onQuestLabelClick?: (taskId: string) => void;
  /** 点击步骤点菜单「已完成该步骤」 */
  onQuestCompleteObjective?: (taskId: string, objectiveId: string) => void;
  /** 任务 id → 参与者，供地图悬浮窗展示 */
  questParticipantsByTask?: ReadonlyMap<string, readonly RaidPrepMapParticipant[]>;
  /** 全员步骤完成；与筛选表勾中的人一起决定还显示哪些点 */
  questObjectiveDones?: readonly RaidPrepObjectiveDoneLike[] | null;
  /** 无人树时回退：当前用户已勾掉的步骤 */
  questSkippedByTask?: RaidPrepSkipMap;
  /** 侧栏任务人：self=默认只勾自己；all=全开（测试房要看到「帮」点） */
  questPeopleStartOn?: "self" | "all";
  highlightTaskId?: string;
  highlightObjectiveId?: string;
  /** 从任务详情带上下文跳入时，临时确保任务图层可见而不覆盖用户偏好。 */
  ensureQuestsVisible?: boolean;
  overlayMode?: TarkovMapOverlayMode;
  layerChrome?: "full" | "floors";
  /** 外部请求将地图平移到指定游戏坐标（seq 递增可重复定位同一点） */
  focusRequest?: TarkovMapFocusRequest | null;
  topRight?: ReactNode;
  /** 叠在地图左上角、图层面板下方（房间成员名单等）。 */
  topLeft?: ReactNode;
  /** 叠在地图上的工具条（涂鸦等）；挂在全屏根节点里，全屏时仍可见。 */
  toolbar?: ReactNode;
  /** 收起时隐藏左上角房间卡和图层。 */
  showSidebars?: boolean;
  /** 工具条里已有全屏按钮时，不再画右下角那颗。 */
  hideCornerFullscreen?: boolean;
  /** 库里的自定义地名；有则替换 tarkov.dev / 手写表 */
  places?: TarkovMapPlaceLike[];
  placeEdit?: TarkovMapPlaceEdit;
  lockKeyMode?: TarkovLockKeyMode;
  lockKeyOwns?: readonly RaidRoomKeyBringLike[] | null;
  lockKeyBrings?: readonly RaidRoomKeyBringLike[] | null;
};

const DRAFT_THROTTLE_MS = 48;
const QUEST_LABEL_ZOOM_MS = 80;
/** 列表 props 的缺省值要引用稳定：写成 `= []` 每次渲染都是新数组，依赖它的图层 effect 会每次重建。 */
const EMPTY_LIST = Object.freeze([]) as never[];

type MapTextDraft = {
  gen: number;
  floor: string;
  x: number;
  z: number;
  left: number;
  top: number;
  editMarkId?: number;
  editKind?: "text" | "pin";
  initialValue?: string;
};

export function TarkovMapViewer({
  slug,
  parentSlug,
  extracts = EMPTY_LIST,
  bosses = EMPTY_LIST,
  spawns = EMPTY_LIST,
  locks = EMPTY_LIST,
  padlocks = EMPTY_LIST,
  hazards = EMPTY_LIST,
  switches = EMPTY_LIST,
  stationaryWeapons = EMPTY_LIST,
  btrStops = EMPTY_LIST,
  lootContainers: lootContainersProp = EMPTY_LIST,
  lootLoose: lootLooseProp = EMPTY_LIST,
  lootLooseCategories: lootLooseCategoriesProp = EMPTY_LIST,
  questOverlays = EMPTY_LIST,
  fill = false,
  zoomControl = true,
  className = "",
  boardMarks = EMPTY_LIST,
  remoteDrafts = EMPTY_LIST,
  remotePlayerFixes = EMPTY_LIST,
  playerFixPulseLines = EMPTY_LIST,
  suppressLocalFix = false,
  drawColor = "#c8932a",
  authorUserId = 0,
  authorDisplayName = "",
  drawMode = "pan",
  onStroke,
  onPin,
  onLine,
  onText,
  onTextMove,
  onPinMove,
  onMarkEdit,
  canDragTextMark,
  onDraftStroke,
  onEraseMark,
  onFloorChange,
  onQuestLabelClick,
  onQuestCompleteObjective,
  questParticipantsByTask,
  questObjectiveDones,
  questSkippedByTask,
  questPeopleStartOn = "self",
  highlightTaskId = "",
  highlightObjectiveId = "",
  ensureQuestsVisible = false,
  overlayMode = "all",
  layerChrome = "full",
  focusRequest,
  topRight,
  topLeft,
  toolbar,
  showSidebars = true,
  hideCornerFullscreen = false,
  places = EMPTY_LIST,
  placeEdit,
  lockKeyMode = "neutral",
  lockKeyOwns,
  lockKeyBrings,
}: Props) {
  const interactive = useMemo(() => findInteractiveMap(slug, parentSlug), [slug, parentSlug]);
  const placeLabels = useMemo(
    () => (interactive ? resolveMapPlaceLabels(interactive, places) : []),
    [interactive, places],
  );
  const raster = useMemo(() => findRasterMap(slug, parentSlug), [slug, parentSlug]);
  const mapDivRef = useRef<HTMLDivElement>(null);
  const runtimeRef = useRef<MapRuntime | null>(null);
  const drawModeRef = useRef(drawMode);
  const onStrokeRef = useRef(onStroke);
  const onPinRef = useRef(onPin);
  const onLineRef = useRef(onLine);
  const onTextRef = useRef(onText);
  const onTextMoveRef = useRef(onTextMove);
  const onPinMoveRef = useRef(onPinMove);
  const onMarkEditRef = useRef(onMarkEdit);
  const canDragTextMarkRef = useRef(canDragTextMark);
  const textDragGuardRef = useRef(false);
  const textDraftBlurGuardRef = useRef(false);
  const textDraftBlurTimerRef = useRef<number | null>(null);
  const textDraftPointerDownRef = useRef(false);
  const topLeftRef = useRef<HTMLDivElement | null>(null);
  const lineStartRef = useRef<LineStartAnchor | null>(null);
  const cancelStrokeRef = useRef<() => void>(() => {});
  const autoLocateFloorRef = useRef<(targetFloor: string) => void>(() => {});
  const [lineNotice, setLineNotice] = useState("");
  const lineNoticeTimerRef = useRef<number | null>(null);
  const [tempStyleOverride, setTempStyleOverride] = useState<{
    mapKey: string;
    floor: string;
    style: "svg" | "tile";
  } | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);
  const textDraftRef = useRef<MapTextDraft | null>(null);
  const textDraftGen = useRef(0);
  const commitTextDraftRef = useRef<() => void>(() => {});
  const [textDraft, setTextDraft] = useState<MapTextDraft | null>(null);
  const onDraftStrokeRef = useRef(onDraftStroke);
  const onEraseMarkRef = useRef(onEraseMark);
  const onQuestLabelClickRef = useRef(onQuestLabelClick);
  const onQuestCompleteObjectiveRef = useRef(onQuestCompleteObjective);
  const questSkippedByTaskRef = useRef(questSkippedByTask);
  const placeEditRef = useRef(placeEdit);
  const drawColorRef = useRef(drawColor);
  const authorUserIdRef = useRef(authorUserId);
  const overlaySigRef = useRef("");
  const questLabelSigRef = useRef("");
  const hideBakedTextRef = useRef(false);
  const floorBandsRef = useRef<ReturnType<typeof mapLayerFloorBands>>([]);
  const interactiveKeyRef = useRef("");
  const updatePrefsRef = useRef<
    (
      patch: Partial<TarkovMapViewerPrefs> | ((prev: TarkovMapViewerPrefs) => TarkovMapViewerPrefs),
    ) => void
  >(() => {});
  const [questPersonOff, setQuestPersonOff] = useState<Set<string>>(() => new Set());
  const questPersonSeededRef = useRef(false);
  const commitStrokeRef = useRef<(stroke: { floor: string; points: StrokePoint[] }) => void>(
    () => {},
  );
  const drawingRef = useRef(false);
  const spaceHeldRef = useRef(false);
  const rightPanHeldRef = useRef(false);
  const floorRef = useRef("");
  const styleRef = useRef("");
  const wrapElRef = useRef<HTMLDivElement | null>(null);
  const [overlayRoot, setOverlayRoot] = useState<HTMLElement | null>(null);
  const [mapFullscreen, setMapFullscreen] = useState(false);
  const toggleMapFullscreen = useCallback(() => {
    const wrap = wrapElRef.current;
    if (!wrap) return;
    if (mapWrapInFullscreen(wrap)) void exitMapFullscreen();
    else void requestMapFullscreen(mapFullscreenTarget(wrap));
  }, []);
  const setWrapEl = useCallback((el: HTMLDivElement | null) => {
    wrapElRef.current = el;
    setOverlayRoot(el);
  }, []);
  const shotWatch = useTarkovScreenshotPosition();
  const playerFixSigRef = useRef("");
  const shotResumeOnceRef = useRef(false);
  const [prefs, setPrefs] = useState(loadTarkovMapViewerPrefs);
  const accountFilterEdited = useRef(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(0);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [rightPanHeld, setRightPanHeld] = useState(false);
  const [internalFocus, setInternalFocus] = useState<TarkovMapFocusRequest | null>(null);
  const [quickSearchQuery, setQuickSearchQuery] = useState("");
  const [debouncedQuickSearch, setDebouncedQuickSearch] = useState("");
  const coordsElRef = useRef<HTMLDivElement | null>(null);
  const pendingOpenCanvasIdRef = useRef<string | null>(null);
  const pendingOpenExtractIdRef = useRef<string | null>(null);
  const pendingOpenTimerRef = useRef<number | null>(null);
  const clearPendingOpenTimer = useCallback(() => {
    if (pendingOpenTimerRef.current !== null) {
      window.clearTimeout(pendingOpenTimerRef.current);
      pendingOpenTimerRef.current = null;
    }
  }, []);
  const schedulePendingOpen = useCallback(
    (fn: () => void, delayMs: number) => {
      clearPendingOpenTimer();
      pendingOpenTimerRef.current = window.setTimeout(() => {
        pendingOpenTimerRef.current = null;
        fn();
      }, delayMs);
    },
    [clearPendingOpenTimer],
  );
  useEffect(() => () => clearPendingOpenTimer(), [clearPendingOpenTimer]);
  useEffect(() => {
    if (!quickSearchQuery.trim()) {
      setDebouncedQuickSearch("");
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuickSearch(quickSearchQuery);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [quickSearchQuery]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isTypingTarget(event.target)) return;
      if (pendingOpenCanvasIdRef.current || pendingOpenExtractIdRef.current) {
        pendingOpenCanvasIdRef.current = null;
        pendingOpenExtractIdRef.current = null;
        clearPendingOpenTimer();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [clearPendingOpenTimer]);
  const [optimisticMarks, setOptimisticMarks] = useState<RaidRoomMarkLike[]>([]);
  const prevVisibleKeysRef = useRef<Set<string>>(new Set());
  const prevBoardCountRef = useRef(0);
  const canSvg = Boolean(interactive?.svgPath);
  const canTile = Boolean(interactive?.tilePath);
  const floors = useMemo(
    () => interactive?.layers?.filter((layer) => layer.svgLayer || layer.tilePath) ?? [],
    [interactive],
  );
  const floorNames = useMemo(() => floors.map((layer) => layer.name), [floors]);
  const preferredStyle = resolveMapStyle(prefs.style, canSvg, canTile);
  const rawFloor = resolveMapFloor(
    prefs.floorsByMap[interactive?.key || ""],
    floorNames,
    defaultShownFloorName(interactive?.layers),
  );
  const activeTempStyle =
    tempStyleOverride &&
    tempStyleOverride.mapKey === (interactive?.key || "") &&
    tempStyleOverride.floor === rawFloor
      ? resolveTempStyleForFloor(preferredStyle, rawFloor, floors, canSvg, canTile)
      : null;
  const style = activeTempStyle ?? preferredStyle;
  styleRef.current = style;
  const floor = resolveEffectiveFloorForStyle(rawFloor, style, floors, canSvg, canTile);
  const showLineNotice = useCallback((text: string) => {
    setLineNotice(text);
    if (lineNoticeTimerRef.current !== null) {
      window.clearTimeout(lineNoticeTimerRef.current);
    }
    lineNoticeTimerRef.current = window.setTimeout(() => {
      lineNoticeTimerRef.current = null;
      setLineNotice("");
    }, 2600);
  }, []);
  useEffect(
    () => () => {
      if (lineNoticeTimerRef.current !== null) {
        window.clearTimeout(lineNoticeTimerRef.current);
        lineNoticeTimerRef.current = null;
      }
    },
    [],
  );
  const autoLocateFloor = useCallback(
    (nextFloor: string) => {
      const mapKey = interactive?.key || "";
      if (!mapKey) return;
      const neededStyle = resolveTempStyleForFloor(
        preferredStyle,
        nextFloor,
        floors,
        canSvg,
        canTile,
      );
      if (neededStyle) {
        setTempStyleOverride({ mapKey, floor: nextFloor, style: neededStyle });
      } else {
        setTempStyleOverride(null);
      }
      if (nextFloor !== rawFloor || nextFloor !== floorRef.current) {
        updatePrefsRef.current((prev) => withMapFloor(prev, mapKey, nextFloor));
      }
    },
    [canSvg, canTile, floors, interactive?.key, preferredStyle, rawFloor],
  );
  autoLocateFloorRef.current = autoLocateFloor;
  const handleManualStyleSelect = useCallback((nextStyle: "svg" | "tile") => {
    setTempStyleOverride(null);
    updatePrefsRef.current({ style: nextStyle });
  }, []);
  const handleManualFloorSelect = useCallback(
    (nextFloor: string) => {
      setTempStyleOverride(null);
      updatePrefsRef.current((prev) => withMapFloor(prev, interactive?.key || "", nextFloor));
    },
    [interactive?.key],
  );
  const handleManualFloorSelectRef = useRef(handleManualFloorSelect);
  handleManualFloorSelectRef.current = handleManualFloorSelect;
  const supportedFloors = useMemo(
    () => [
      "",
      ...floors
        .filter((item) => floorLayerSupportsStyle(item, style, canSvg, canTile))
        .map((item) => item.name),
    ],
    [floors, style, canSvg, canTile],
  );
  const supportedFloorsRef = useRef(supportedFloors);
  supportedFloorsRef.current = supportedFloors;
  const floorBands = useMemo(() => mapLayerFloorBands(interactive), [interactive]);
  const markerFloorBands = useMemo(
    () => (interactive ? mapLayerMarkerFloorBands(interactive) : []),
    [interactive],
  );
  const visiblePlaces = useMemo(
    () => placeLabels.filter((row) => placeVisibleOnFloor(row, floor, floorBands)),
    [placeLabels, floor, floorBands],
  );
  const questPeople = useMemo(
    () =>
      collectRaidPrepQuestFilterPeopleOrSelf(questParticipantsByTask, {
        name: authorDisplayName,
        userId: authorUserId,
      }),
    [questParticipantsByTask, authorDisplayName, authorUserId],
  );
  useEffect(() => {
    if (questPersonSeededRef.current) return;
    if (questPeopleStartOn === "all") {
      questPersonSeededRef.current = true;
      return;
    }
    const off = defaultQuestPersonOffKeys(questPeople, authorUserId);
    if (off == null) return;
    questPersonSeededRef.current = true;
    setQuestPersonOff(new Set(off));
  }, [questPeople, authorUserId, questPeopleStartOn]);
  const questTree = questOverlays.length > 0;
  const selectedQuestKeys = useMemo(() => {
    if (!questTree) return null;
    return new Set(
      questPeople
        .map((person) => raidPrepPersonKey(person))
        .filter((key) => !questPersonOff.has(key)),
    );
  }, [questTree, questPeople, questPersonOff]);
  const displayedQuestOverlays = useMemo(
    () =>
      filterRaidPrepOverlaysForSelection(questOverlays, {
        selectedKeys: selectedQuestKeys,
        participantsByTask: questParticipantsByTask,
        objectiveDones: questObjectiveDones,
        skippedByTask: questSkippedByTask,
        selfUserId: authorUserId,
      }),
    [
      questOverlays,
      questParticipantsByTask,
      questObjectiveDones,
      questSkippedByTask,
      selectedQuestKeys,
      authorUserId,
    ],
  );
  const mapBounds = interactive?.bounds;
  const clippedQuestOverlays = useMemo(() => {
    if (!mapBounds) return displayedQuestOverlays;
    const out: TarkovRaidPrepOverlay[] = [];
    for (const row of displayedQuestOverlays) {
      const pts = row.points.filter((pt) => positionIsInBounds(pt, mapBounds));
      const keepOutline =
        row.outline.length >= 3 && row.outline.some((pt) => positionIsInBounds(pt, mapBounds));
      if (!pts.length && !keepOutline) continue;
      if (pts.length === row.points.length && (keepOutline || row.outline.length < 3)) {
        out.push(row);
      } else {
        out.push({
          ...row,
          points: pts,
          outline: keepOutline ? row.outline : [],
        });
      }
    }
    return out;
  }, [displayedQuestOverlays, mapBounds]);
  const displayedParticipantsByTask = useMemo(() => {
    if (!questParticipantsByTask || !selectedQuestKeys) {
      return questParticipantsByTask;
    }
    const next = new Map<string, RaidPrepMapParticipant[]>();
    for (const [taskId, people] of questParticipantsByTask) {
      next.set(
        taskId,
        raidPrepParticipants(people).filter((person) =>
          selectedQuestKeys.has(raidPrepPersonKey(person)),
        ),
      );
    }
    return next;
  }, [questParticipantsByTask, selectedQuestKeys]);
  const overlaySig = useMemo(
    () =>
      clippedQuestOverlays
        .map((row) => {
          const people = row.neededBy
            ? raidPrepParticipants(row.neededBy)
            : raidPrepParticipants(displayedParticipantsByTask?.get(row.taskId));
          const sig = people.map((person) => `${person.userId ?? ""}:${person.name}`).join(",");
          return `${row.key}:${sig}:${row.done ? "1" : "0"}`;
        })
        .join("\0") + `\0${floor}\0${onQuestCompleteObjective ? "complete" : ""}`,
    [clippedQuestOverlays, displayedParticipantsByTask, floor, onQuestCompleteObjective],
  );
  const highlightTaskIdRef = useRef(highlightTaskId);
  highlightTaskIdRef.current = highlightTaskId;
  const overlay = overlayFlagsForMode(prefs, overlayMode);
  const {
    extractKinds,
    spawnKinds,
    bossKinds,
    showLabels,
    showQuests,
    showLocks,
    showPadlocks,
    showHazards,
    showSwitches,
    showStationary,
    showBtrStops,
    showLootContainers,
    showLootLoose,
    hazardKinds,
    lootContainerKinds,
    lootLooseKinds,
    alwaysShowSnipers,
    alwaysShowExtracts,
    alwaysShowHazardBounds,
  } = overlay;
  const alwaysShowHazardBoundsRef = useRef(alwaysShowHazardBounds);
  alwaysShowHazardBoundsRef.current = alwaysShowHazardBounds;
  const gameMode = useTarkovGameMode();
  // 进入地图后在后台静默加载散落物与容器索引，使左侧分组展开即见子分类可单勾且搜索立即可用（不自动开启图层）
  const lootQuery = useQuery({
    queryKey: ["guides-tarkov-map", gameMode, slug, "loot"],
    queryFn: () =>
      fetchTarkovMapLoot(slug, {
        lootLoose: true,
        lootContainers: true,
      }),
    enabled: Boolean(slug) && overlayMode === "all" && ready > 0,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const lootContainers = lootQuery.data?.loot_containers ?? lootContainersProp;
  const lootLoose = lootQuery.data?.loot_loose ?? lootLooseProp;
  const lootLooseCategories = lootQuery.data?.loot_loose_categories ?? lootLooseCategoriesProp;
  const looseCategoryIndex = useMemo(
    () => buildLootLooseCategoryIndex(lootLooseCategories),
    [lootLooseCategories],
  );
  // 对齐 tarkov.dev positionIsInBounds：裁剪所有非撤离点/转图/BTR 的越界脏点
  const clippedSpawns = useMemo(
    () => (mapBounds ? spawns.filter((row) => positionIsInBounds(row, mapBounds)) : spawns),
    [spawns, mapBounds],
  );
  const clippedBosses = useMemo(() => {
    if (!mapBounds) return bosses;
    return bosses.map((boss) => ({
      ...boss,
      locations: (boss.locations || []).map((loc) => ({
        ...loc,
        positions: (loc.positions || []).filter((pt) => positionIsInBounds(pt, mapBounds)),
      })),
    }));
  }, [bosses, mapBounds]);
  const clippedLocks = useMemo(
    () => (mapBounds ? locks.filter((row) => positionIsInBounds(row, mapBounds)) : locks),
    [locks, mapBounds],
  );
  const clippedPadlocks = useMemo(
    () => (mapBounds ? padlocks.filter((row) => positionIsInBounds(row, mapBounds)) : padlocks),
    [padlocks, mapBounds],
  );
  const clippedHazards = useMemo(
    () => (mapBounds ? hazards.filter((row) => positionIsInBounds(row, mapBounds)) : hazards),
    [hazards, mapBounds],
  );
  const clippedSwitches = useMemo(
    () => (mapBounds ? switches.filter((row) => positionIsInBounds(row, mapBounds)) : switches),
    [switches, mapBounds],
  );
  const clippedStationaryWeapons = useMemo(
    () =>
      mapBounds
        ? stationaryWeapons.filter((row) => positionIsInBounds(row, mapBounds))
        : stationaryWeapons,
    [stationaryWeapons, mapBounds],
  );
  const clippedLootContainers = useMemo(
    () =>
      mapBounds
        ? lootContainers.filter((row) => positionIsInBounds(row, mapBounds))
        : lootContainers,
    [lootContainers, mapBounds],
  );
  const clippedLootLoose = useMemo(
    () => (mapBounds ? lootLoose.filter((row) => positionIsInBounds(row, mapBounds)) : lootLoose),
    [lootLoose, mapBounds],
  );
  const looseKindOptions = useMemo(
    () => lootLooseKindsPresent(clippedLootLoose, looseCategoryIndex),
    [clippedLootLoose, looseCategoryIndex],
  );
  const looseKindOptionsRef = useRef<string[]>([]);
  looseKindOptionsRef.current = looseKindOptions;
  const lootContainerKindOptions = useMemo(
    () => lootContainerKindsPresent(clippedLootContainers),
    [clippedLootContainers],
  );
  const lootContainerKindOptionsRef = useRef<string[]>([]);
  lootContainerKindOptionsRef.current = lootContainerKindOptions;
  const looseCategoryIndexRef = useRef(looseCategoryIndex);
  looseCategoryIndexRef.current = looseCategoryIndex;
  const searchHighlightIds = useMemo(
    () =>
      debouncedQuickSearch.trim()
        ? collectSearchHighlightCanvasIds(debouncedQuickSearch, {
            locks: clippedLocks,
            bosses: clippedBosses,
            switches: clippedSwitches,
            lootContainers: clippedLootContainers,
            lootLoose: clippedLootLoose,
            mapKey: interactive?.normalizedName || interactive?.key,
          })
        : null,
    [
      debouncedQuickSearch,
      clippedLocks,
      clippedBosses,
      clippedSwitches,
      clippedLootContainers,
      clippedLootLoose,
      interactive?.normalizedName,
      interactive?.key,
    ],
  );
  const navigate = useNavigate();
  const onLockClickRef = useRef<(keyId: string) => void>(() => {});
  onLockClickRef.current = (keyId) => {
    if (isMapDrawTool(drawModeRef.current)) return;
    if (overlayMode === "locks") return;
    navigate(tarkovLockHref(keyId));
  };
  const onBossLinkClickRef = useRef<(bossSlug: string) => void>(() => {});
  onBossLinkClickRef.current = (bossSlug) => {
    if (isMapDrawTool(drawModeRef.current)) return;
    navigate(tarkovBossHref(bossSlug));
  };
  const onLooseClickRef = useRef<(itemId: string, types: string[], handbookIds: string[]) => void>(
    () => {},
  );
  onLooseClickRef.current = (itemId, types, handbookIds) => {
    if (isMapDrawTool(drawModeRef.current)) return;
    navigate(itemHrefFromTypesOrHandbook(itemId, types, handbookIds));
  };
  const onPoiClickRef = useRef<(kind: "switch" | "extract", id: string) => void>(() => {});
  onPoiClickRef.current = (kind, id) => {
    if (isMapDrawTool(drawModeRef.current)) return;
    runtimeRef.current?.map?.closePopup();
    if (kind === "switch") {
      const idx = clippedSwitches.findIndex((sw) => sw.id === id);
      const sw = idx >= 0 ? clippedSwitches[idx] : undefined;
      if (!sw || sw.x == null || sw.z == null) return;
      if (!prefsRef.current.showSwitches) updatePrefsRef.current({ showSwitches: true });
      const targetFloor = tarkovMarkerTargetFloor(sw, markerFloorBands);
      if (interactiveKeyRef.current && targetFloor !== floorRef.current) {
        autoLocateFloorRef.current(targetFloor);
      }
      const markerId = `switch:${sw.id || idx}`;
      pendingOpenExtractIdRef.current = null;
      pendingOpenCanvasIdRef.current = markerId;
      setInternalFocus((prev) => ({
        x: sw.x!,
        ...(sw.y != null ? { y: sw.y } : {}),
        z: sw.z!,
        floor: targetFloor,
        seq: (prev?.seq ?? 0) + 1,
      }));
      schedulePendingOpen(() => {
        if (pendingOpenCanvasIdRef.current !== markerId) return;
        if (runtimeRef.current?.iconCanvas?.openMarkerById(markerId)) {
          pendingOpenCanvasIdRef.current = null;
        }
      }, 380);
      return;
    }
    const ext = extracts.find((row) => row.id === id);
    if (!ext || ext.x == null || ext.z == null) return;
    const extKind = tarkovExtractKind(ext.faction);
    if (!prefsRef.current.extractKinds[extKind]) {
      updatePrefsRef.current((prev) => withExtractKind(prev, extKind, true));
    }
    const targetFloor = tarkovMarkerTargetFloor(ext, markerFloorBands);
    if (interactiveKeyRef.current && targetFloor !== floorRef.current) {
      autoLocateFloorRef.current(targetFloor);
    }
    pendingOpenCanvasIdRef.current = null;
    pendingOpenExtractIdRef.current = id;
    setInternalFocus((prev) => ({
      x: ext.x!,
      ...(ext.y != null ? { y: ext.y } : {}),
      z: ext.z!,
      floor: targetFloor,
      seq: (prev?.seq ?? 0) + 1,
    }));
    schedulePendingOpen(() => {
      if (pendingOpenExtractIdRef.current !== id) return;
      const m = runtimeRef.current?.extractMarkerById.get(id);
      if (m) {
        m.openPopup();
        pendingOpenExtractIdRef.current = null;
      }
    }, 380);
  };
  const extractKindOptions = useMemo(() => extractKindsPresent(extracts), [extracts]);
  const hasQuestFilters = questOverlays.length > 0;
  drawModeRef.current = drawMode;
  onStrokeRef.current = onStroke;
  onPinRef.current = onPin;
  onLineRef.current = onLine;
  onTextRef.current = onText;
  onTextMoveRef.current = onTextMove;
  onPinMoveRef.current = onPinMove;
  onMarkEditRef.current = onMarkEdit;
  canDragTextMarkRef.current = canDragTextMark;
  onDraftStrokeRef.current = onDraftStroke;
  const openMarkEditDraft = useCallback((mark: RaidRoomMarkLike) => {
    const map = runtimeRef.current?.map;
    if (!map || (mark.kind !== "text" && mark.kind !== "pin")) return;
    const point = map.latLngToContainerPoint(pos({ x: mark.x, z: mark.z }));
    const gen = textDraftGen.current + 1;
    textDraftGen.current = gen;
    const next: MapTextDraft = {
      gen,
      floor: mark.floor || "",
      x: mark.x,
      z: mark.z,
      left: point.x,
      top: point.y,
      editMarkId: mark.id,
      editKind: mark.kind === "pin" ? "pin" : "text",
      initialValue: mark.label || "",
    };
    textDraftRef.current = next;
    setTextDraft(next);
  }, []);
  const scheduleClearTextDraftBlurGuard = useCallback(() => {
    if (textDraftBlurTimerRef.current !== null) {
      window.clearTimeout(textDraftBlurTimerRef.current);
    }
    textDraftBlurTimerRef.current = window.setTimeout(() => {
      textDraftBlurTimerRef.current = null;
      textDraftBlurGuardRef.current = false;
    }, 0);
  }, []);
  const armTextDraftBlurGuard = useCallback(() => {
    textDraftBlurGuardRef.current = true;
    if (!textDraftPointerDownRef.current) {
      scheduleClearTextDraftBlurGuard();
    }
  }, [scheduleClearTextDraftBlurGuard]);
  useEffect(
    () => () => {
      if (textDraftBlurTimerRef.current !== null) {
        window.clearTimeout(textDraftBlurTimerRef.current);
        textDraftBlurTimerRef.current = null;
      }
    },
    [],
  );
  const commitTextDraft = () => {
    const draft = textDraftRef.current;
    if (!draft) return;
    const label = normalizeMarkLabel(textInputRef.current?.value || "");
    textDraftGen.current += 1;
    textDraftRef.current = null;
    setTextDraft(null);
    armTextDraftBlurGuard();
    if (draft.editMarkId != null) {
      const kind = draft.editKind ?? "text";
      if (kind === "text" && !label) return;
      onMarkEditRef.current?.({
        id: draft.editMarkId,
        kind,
        x: draft.x,
        z: draft.z,
        label,
      });
      return;
    }
    if (!label) return;
    onTextRef.current?.({ floor: draft.floor, x: draft.x, z: draft.z, label });
  };
  commitTextDraftRef.current = commitTextDraft;
  const cancelTextDraft = () => {
    if (!textDraftRef.current) return;
    textDraftGen.current += 1;
    textDraftRef.current = null;
    setTextDraft(null);
    armTextDraftBlurGuard();
  };
  onEraseMarkRef.current = onEraseMark;
  onQuestLabelClickRef.current = onQuestLabelClick;
  onQuestCompleteObjectiveRef.current = onQuestCompleteObjective;
  questSkippedByTaskRef.current = questSkippedByTask;
  placeEditRef.current = placeEdit;
  const placeEditActive = Boolean(placeEdit);
  const placeEditMode = placeEdit?.mode;
  const placeEditSelectedId = placeEdit?.selectedId;
  drawColorRef.current = drawColor;
  authorUserIdRef.current = authorUserId;
  floorRef.current = floor;
  floorBandsRef.current = floorBands;
  interactiveKeyRef.current = interactive?.key || "";
  commitStrokeRef.current = (stroke) => {
    setOptimisticMarks((current) => [
      ...current,
      strokeToMark(stroke, authorUserIdRef.current, drawColorRef.current),
    ]);
    onStrokeRef.current?.(stroke);
  };
  const visibleMarks = useMemo(
    () => mergeBoardMarks(boardMarks, optimisticMarks),
    [boardMarks, optimisticMarks],
  );

  const userId = useAuthStore((s) => s.user?.id ?? null);
  const loggedIn = userId !== null;
  const loggedInRef = useRef(loggedIn);
  loggedInRef.current = loggedIn;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const prevUserIdRef = useRef<number | null>(userId);
  const [filterSync, setFilterSync] = useState<TarkovMapFilterSyncState>(
    getAccountMapFilterSyncState,
  );
  useEffect(
    () => subscribeAccountMapFilterSync(() => setFilterSync(getAccountMapFilterSyncState())),
    [],
  );

  const updatePrefs = useCallback(
    (
      patch: Partial<TarkovMapViewerPrefs> | ((prev: TarkovMapViewerPrefs) => TarkovMapViewerPrefs),
    ) => {
      const prev = prefsRef.current;
      const next = typeof patch === "function" ? patch(prev) : { ...prev, ...patch };
      prefsRef.current = next;
      accountFilterEdited.current = true;
      setPrefs(next);
      saveTarkovMapViewerPrefs(next);
      if (loggedInRef.current) scheduleAccountMapFilters(next);
    },
    [],
  );
  updatePrefsRef.current = updatePrefs;
  useEffect(
    () =>
      onTarkovProgressOwnerReset(() => {
        accountFilterEdited.current = false;
        const fresh = loadTarkovMapViewerPrefs();
        prefsRef.current = fresh;
        setPrefs(fresh);
      }),
    [],
  );
  useEffect(() => {
    const userChanged = prevUserIdRef.current !== userId;
    prevUserIdRef.current = userId;
    if (userChanged) {
      cancelAccountMapFilters();
      accountFilterEdited.current = false;
      const fresh = loadTarkovMapViewerPrefs();
      prefsRef.current = fresh;
      setPrefs(fresh);
    }
    if (userId === null) return;
    let stop = false;
    void pullAccountMapFilters(() => accountFilterEdited.current).then((remote) => {
      if (
        stop ||
        !remote ||
        accountFilterEdited.current ||
        useAuthStore.getState().user?.id !== userId
      ) {
        return;
      }
      prefsRef.current = remote;
      setPrefs(remote);
      saveTarkovMapViewerPrefs(remote);
    });
    return () => {
      stop = true;
    };
  }, [userId]);

  useEffect(() => {
    if (!ensureQuestsVisible || overlayMode !== "all" || !highlightTaskId) return;
    if (prefsRef.current.showQuests) return;
    const next = { ...prefsRef.current, showQuests: true };
    prefsRef.current = next;
    setPrefs(next);
  }, [ensureQuestsVisible, overlayMode, highlightTaskId, highlightObjectiveId]);

  useEffect(() => {
    onFloorChange?.(floor);
  }, [floor, onFloorChange]);

  useEffect(() => {
    const el = mapDivRef.current;
    if (!el) return;
    let cancelled = false;
    const svgAbort = new AbortController();
    let detachDraw = () => {};
    const detachImgFallback = attachFallbackImgErrors(el);
    const runtime: MapRuntime = {
      map: null as unknown as L.Map,
      floorTiles: new Map(),
      extracts: L.layerGroup(),
      extractMarkerById: new Map(),
      extractOutlines: L.layerGroup(),
      forcedExtractOutlines: new Set(),
      outlines: L.layerGroup(),
      outlineById: new Map(),
      forcedOutlineIds: new Set(),
      hoveredOutlineId: null,
      btrStops: L.layerGroup(),
      labels: L.layerGroup(),
      placeBoxes: L.layerGroup(),
      quests: L.layerGroup(),
      questLabels: L.layerGroup(),
      board: L.layerGroup(),
      live: L.layerGroup(),
      mine: L.layerGroup(),
      remote: L.layerGroup(),
      player: L.layerGroup(),
      pulse: L.layerGroup(),
      mineKeys: new Set(),
      strokeLayers: new Map(),
      draftLayers: new Map(),
      playerLayers: new Map(),
      playerIconHtml: new Map(),
      pulseLayers: new Map(),
    };
    runtimeRef.current = runtime;

    const setupInteractive = async (layer: TarkovDevMapLayer) => {
      const bounds = getBounds(layer.bounds);
      if (!bounds) throw new Error("地图缺少 bounds");
      const maxZoom = Math.max(7, layer.maxZoom ?? 5);
      const map = L.map(el, {
        crs: getCRS(layer),
        zoomSnap: 0.1,
        attributionControl: false,
        zoomControl: false,
        minZoom: layer.minZoom ?? 1,
        maxZoom,
      });
      runtime.map = map;
      runtime.tileMaxZoom = maxZoom;
      if (zoomControl) attachZoomControl(map);
      const scaled = getScaledBounds(layer.bounds || [], 1.5);
      if (scaled) map.setMaxBounds(scaled);
      map.createPane(BOARD_PANE);
      const boardPane = map.getPane(BOARD_PANE);
      if (boardPane) {
        boardPane.style.zIndex = "650";
        boardPane.style.pointerEvents = "none";
        runtime.boardPane = boardPane;
      }
      map.createPane(PLAYER_PULSE_PANE);
      const pulsePane = map.getPane(PLAYER_PULSE_PANE);
      if (pulsePane) {
        pulsePane.style.zIndex = "580";
        pulsePane.style.pointerEvents = "none";
      }
      map.createPane(SVG_BASE_PANE);
      const svgPane = map.getPane(SVG_BASE_PANE);
      if (svgPane) {
        svgPane.style.zIndex = "250";
        svgPane.style.pointerEvents = "none";
      }
      const gesture = createStrokeGestureController(0.7);
      let strokeFloor = "";
      let lastDraftAt = 0;

      const colorOf = () => drawColorRef.current || "#c8932a";
      const restoreMapDrag = () => {
        const lockDrag =
          (isMapDrawTool(drawModeRef.current) || isPlaceEditTool(placeEditRef.current?.mode)) &&
          !spaceHeldRef.current;
        if (lockDrag) map.dragging.disable();
        else map.dragging.enable();
      };
      const releaseCapture = (pointerId: number | null) => {
        if (pointerId === null) return;
        try {
          map.getContainer().releasePointerCapture(pointerId);
        } catch {
          /* ignore */
        }
      };
      const emitDraft = (pts: StrokePoint[], floorAtStroke: string, force = false) => {
        const now = Date.now();
        if (!force && now - lastDraftAt < DRAFT_THROTTLE_MS) return;
        lastDraftAt = now;
        const compact = pts.length ? simplifyStroke(pts) : [];
        onDraftStrokeRef.current?.(
          compact.length ? { floor: floorAtStroke, points: compact } : null,
        );
      };
      const cancelStroke = (pointerId?: number) => {
        const activeId = gesture.activePointerId();
        const cancelledStroke = gesture.cancel(pointerId);
        if (!cancelledStroke) {
          if (pointerId === undefined && runtime.localStroke) {
            clearLocalDraft(runtime);
          }
          return;
        }
        const floorAtStroke = strokeFloor;
        strokeFloor = "";
        drawingRef.current = false;
        releaseCapture(activeId);
        restoreMapDrag();
        clearLocalDraft(runtime);
        emitDraft([], floorAtStroke, true);
      };
      cancelStrokeRef.current = () => cancelStroke();
      const onPointerDown = (event: PointerEvent) => {
        if (event.pointerType === "mouse" && event.button !== 0) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest(".leaflet-control")) return;
        if (drawModeRef.current !== "pen") return;
        if (spaceHeldRef.current || rightPanHeldRef.current) return;
        const prevActiveId = gesture.activePointerId();
        const latlng = map.mouseEventToLatLng(event as unknown as MouseEvent);
        const startFloor = floorRef.current;
        const started = gesture.down(event.pointerId, { x: latlng.lng, z: latlng.lat }, startFloor);
        if (!started) {
          const prevFloor = strokeFloor;
          strokeFloor = "";
          drawingRef.current = false;
          releaseCapture(prevActiveId);
          restoreMapDrag();
          clearLocalDraft(runtime);
          emitDraft([], prevFloor || startFloor, true);
          return;
        }
        clearLocalDraft(runtime);
        strokeFloor = startFloor;
        drawingRef.current = true;
        map.dragging.disable();
        try {
          map.getContainer().setPointerCapture(event.pointerId);
        } catch {
          /* 部分浏览器对已捕获指针会抛错 */
        }
        const initialPoints = [{ x: latlng.lng, z: latlng.lat }];
        renderLocalDraft(runtime, initialPoints, colorOf());
        emitDraft(initialPoints, startFloor, true);
        event.preventDefault();
        event.stopPropagation();
      };
      const onPointerMove = (event: PointerEvent) => {
        if (!drawingRef.current) return;
        const latlng = map.mouseEventToLatLng(event as unknown as MouseEvent);
        const pts = gesture.move(event.pointerId, { x: latlng.lng, z: latlng.lat });
        if (!pts) return;
        const nextPts = pts.length >= 2000 ? simplifyStroke(pts) : pts;
        if (nextPts !== pts) {
          pts.splice(0, pts.length, ...nextPts);
        }
        renderLocalDraft(runtime, pts, colorOf());
        emitDraft(pts, strokeFloor);
        event.preventDefault();
      };
      const onPointerUp = (event: PointerEvent) => {
        const result = gesture.up(event.pointerId);
        if (!result) return;
        strokeFloor = "";
        drawingRef.current = false;
        releaseCapture(event.pointerId);
        restoreMapDrag();
        const simplified = simplifyStroke(result.points);
        emitDraft([], result.floor, true);
        if (!simplified.length) {
          clearLocalDraft(runtime);
          return;
        }
        parkLocalStroke(runtime, simplified, colorOf(), result.floor);
        commitStrokeRef.current({ floor: result.floor, points: simplified });
      };
      const onPointerCancel = (event: PointerEvent) => {
        cancelStroke(event.pointerId);
      };
      const onDrawBlur = () => {
        const activeId = gesture.activePointerId();
        const cancelledStroke = gesture.blur();
        if (!cancelledStroke) {
          if (runtime.localStroke) clearLocalDraft(runtime);
          return;
        }
        const floorAtStroke = strokeFloor;
        strokeFloor = "";
        drawingRef.current = false;
        releaseCapture(activeId);
        restoreMapDrag();
        clearLocalDraft(runtime);
        emitDraft([], floorAtStroke, true);
      };
      const container = map.getContainer();
      container.addEventListener("pointerdown", onPointerDown, true);
      container.addEventListener("pointermove", onPointerMove, true);
      window.addEventListener("pointerup", onPointerUp, true);
      window.addEventListener("pointercancel", onPointerCancel, true);
      window.addEventListener("lostpointercapture", onPointerCancel, true);
      window.addEventListener("blur", onDrawBlur);
      detachDraw = () => {
        cancelStrokeRef.current = () => {};
        onDrawBlur();
        container.removeEventListener("pointerdown", onPointerDown, true);
        container.removeEventListener("pointermove", onPointerMove, true);
        window.removeEventListener("pointerup", onPointerUp, true);
        window.removeEventListener("pointercancel", onPointerCancel, true);
        window.removeEventListener("lostpointercapture", onPointerCancel, true);
        window.removeEventListener("blur", onDrawBlur);
      };

      const preferSvg = styleRef.current === "svg";
      if (preferSvg) {
        try {
          await attachInteractiveSvg(runtime, layer, bounds, svgAbort.signal);
        } catch {
          /* 抽象图失败时仍可用瓦片 */
        }
        if (cancelled) return;
        if (!runtime.svgOverlay) attachInteractiveTiles(runtime, layer, bounds, maxZoom);
      } else {
        attachInteractiveTiles(runtime, layer, bounds, maxZoom);
        if (!runtime.tileLayer) {
          try {
            await attachInteractiveSvg(runtime, layer, bounds, svgAbort.signal);
          } catch {
            /* 瓦片失败时再试 SVG */
          }
          if (cancelled) return;
        }
      }
      if (!runtime.tileLayer && !runtime.svgOverlay) {
        throw new Error("没有可用底图");
      }
      if (cancelled) {
        detachDraw();
        return;
      }
      const shouldOutlineStayVisible = (current: MapRuntime, outlineId: string) =>
        current.forcedOutlineIds.has(outlineId) ||
        (alwaysShowHazardBoundsRef.current && outlineId.startsWith("hazard:"));
      runtime.iconCanvas = new TarkovMapCanvasMarkerLayer({
        tooltipClassName: styles.spawnTooltip,
        onLootItemClick: (itemId, types, handbookIds) => {
          onLooseClickRef.current(itemId, [...types], [...handbookIds]);
        },
        onPoiClick: (kind, id) => {
          onPoiClickRef.current(kind, id);
        },
        onBossLinkClick: (bossSlug) => {
          onBossLinkClickRef.current(bossSlug);
        },
        onLockLinkClick: (keyId) => {
          onLockClickRef.current(keyId);
        },
        onOffFloorClick: (marker) => {
          if (marker.targetFloor !== undefined) {
            autoLocateFloorRef.current(marker.targetFloor);
          }
        },
        onToggleOutline: (markerId) => {
          const current = runtimeRef.current;
          if (!current) return;
          const poly = current.outlineById.get(markerId);
          if (!poly) return;
          if (current.forcedOutlineIds.has(markerId)) {
            current.forcedOutlineIds.delete(markerId);
          } else {
            current.forcedOutlineIds.add(markerId);
          }
          setMarkerOutlineVisible(
            poly,
            current.hoveredOutlineId === markerId || shouldOutlineStayVisible(current, markerId),
          );
        },
        onHoverId: (id) => {
          const current = runtimeRef.current;
          if (!current) return;
          const prevId = current.hoveredOutlineId;
          if (prevId) {
            setMarkerOutlineVisible(
              current.outlineById.get(prevId),
              shouldOutlineStayVisible(current, prevId),
            );
          }
          const next = id && current.outlineById.has(id) ? id : null;
          current.hoveredOutlineId = next;
          if (next) {
            setMarkerOutlineVisible(current.outlineById.get(next), true);
          }
        },
      });
      runtime.iconCanvas.addTo(map);
      runtime.extractOutlines.addTo(map);
      runtime.outlines.addTo(map);
      runtime.extracts.addTo(map);
      runtime.btrStops.addTo(map);
      runtime.labels.addTo(map);
      runtime.placeBoxes.addTo(map);
      runtime.quests.addTo(map);
      runtime.questLabels.addTo(map);
      runtime.board.addTo(map);
      runtime.mine.addTo(map);
      runtime.live.addTo(map);
      runtime.remote.addTo(map);
      runtime.player.addTo(map);
      runtime.pulse.addTo(map);
      runtime.fitBox = bounds;
      map.fitBounds(bounds, { animate: false });
      const detachPanPerf = attachPanPerfGuards(map, wrapElRef.current || el.parentElement || el);
      const prevDetachDraw = detachDraw;
      detachDraw = () => {
        detachPanPerf();
        prevDetachDraw();
      };
    };

    const setupRaster = async (url: string) => {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("平面图加载失败"));
        image.src = url;
      });
      if (cancelled) return;
      const map = L.map(el, {
        crs: L.CRS.Simple,
        attributionControl: false,
        zoomControl: false,
        minZoom: -2,
        maxZoom: 3,
      });
      runtime.map = map;
      if (zoomControl) attachZoomControl(map);
      const bounds = L.latLngBounds([0, 0], [img.height, img.width]);
      L.imageOverlay(url, bounds).addTo(map);
      runtime.fitBox = bounds;
      map.fitBounds(bounds, { animate: false });
    };

    setLoading(true);
    setError("");
    const boot = interactive
      ? setupInteractive(interactive)
      : raster
        ? setupRaster(raster.url)
        : Promise.reject(new Error("没有可用底图"));
    boot
      .then(() => {
        if (cancelled) return;
        setLoading(false);
        setReady((value) => value + 1);
      })
      .catch((exc: unknown) => {
        if (cancelled) return;
        setLoading(false);
        setError(apiError(exc, "地图加载失败"));
      });

    return () => {
      cancelled = true;
      svgAbort.abort();
      detachDraw();
      detachImgFallback();
      clearLocalDraft(runtime);
      clearLinePreview(runtime);
      runtime.live.clearLayers();
      runtime.svgRoot?.replaceChildren();
      runtime.svgRoot = undefined;
      runtimeRef.current = null;
      runtime.map?.remove();
    };
  }, [interactive, raster, zoomControl]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    const map = runtime?.map;
    if (!ready || !runtime || !map || !interactive) return undefined;
    const bounds = getBounds(interactive.bounds);
    if (!bounds) return undefined;
    const maxZoom = Math.max(7, interactive.maxZoom ?? 5);
    let cancelled = false;
    const svgAbort = new AbortController();
    const apply = async () => {
      const floorLayer = floors.find((item) => item.name === floor);
      const keepBaseOpaque = floorLayer?.show === true;
      if (style === "svg") {
        if (!runtime.svgOverlay && interactive.svgPath) {
          try {
            await attachInteractiveSvg(runtime, interactive, bounds, svgAbort.signal);
          } catch {
            /* 切到抽象图失败则继续用瓦片 */
          }
          if (cancelled) return;
          setSvgBakedTextHidden(runtime.svgRoot, hideBakedTextRef.current);
        }
        if (runtime.svgOverlay) {
          applyBasemapZoomCap(
            map,
            runtime.svgOverlay.getBounds(),
            runtime.tileMaxZoom ?? maxZoom,
            true,
          );
          runtime.svgOverlay.addTo(map);
          runtime.tileLayer?.remove();
          for (const tile of runtime.floorTiles.values()) tile.remove();
          setSvgFloor(
            runtime.svgRoot,
            interactive.svgLayer || "",
            floorLayer?.svgLayer || "",
            keepBaseOpaque,
          );
          return;
        }
      }
      if (!runtime.tileLayer && interactive.tilePath) {
        attachInteractiveTiles(runtime, interactive, bounds, maxZoom);
      }
      applyBasemapZoomCap(map, bounds, runtime.tileMaxZoom ?? maxZoom, false);
      runtime.svgOverlay?.remove();
      runtime.tileLayer?.addTo(map);
      runtime.tileLayer?.setOpacity(
        mapBaseOffLevel(runtime.floorTiles.has(floor) ? floor : "", keepBaseOpaque)
          ? MAP_OFF_LEVEL_OPACITY
          : 1,
      );
      for (const [name, tile] of runtime.floorTiles) {
        if (name === floor) tile.addTo(map);
        else tile.remove();
      }
    };
    void apply();
    return () => {
      cancelled = true;
      svgAbort.abort();
    };
  }, [style, floor, interactive, floors, ready]);

  const handleQuestClick = useCallback<QuestClickHandler>((target) => {
    if (isMapDrawTool(drawModeRef.current)) return false;
    const nextFloor = overlayFloorForSpan(target.row.height, floorBandsRef.current, target.row.at);
    if (nextFloor !== floorRef.current) {
      autoLocateFloorRef.current(nextFloor);
      return true;
    }
    const taskId = (target.row.taskId || "").trim();
    if (!taskId) return false;
    const objectiveId = (target.row.objectiveId || "").trim();
    const alreadyDone = Boolean(
      objectiveId && questSkippedByTaskRef.current?.get(taskId)?.has(objectiveId),
    );
    const actions = raidPrepQuestPointMenuActions({
      canOpenGuide: Boolean(onQuestLabelClickRef.current),
      canComplete: Boolean(onQuestCompleteObjectiveRef.current),
      objectiveId: target.row.objectiveId,
      alreadyDone,
    });
    if (!actions.length) return false;
    if (actions.length === 1 && actions[0] === "guide") {
      onQuestLabelClickRef.current?.(taskId);
      return true;
    }
    const map = leafletLayerMap(target.layer);
    if (!map) return false;
    target.layer.closeTooltip();
    bindQuestActionPopup(
      map,
      target.latlng,
      overlayBubbleHtml(target.row, { actions }),
      (action) => {
        if (action === "guide") onQuestLabelClickRef.current?.(taskId);
        if ((action === "complete" || action === "uncomplete") && objectiveId) {
          onQuestCompleteObjectiveRef.current?.(taskId, objectiveId);
        }
      },
    );
    return true;
  }, []);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!ready || !runtime?.map || !interactive) return;
    runtime.extractOutlines.clearLayers();
    if (anyPresentExtractKindOn(extractKinds, extractKindOptions)) {
      addExtractMarkers(
        runtime.extracts,
        extracts,
        extractKinds,
        floor,
        markerFloorBands,
        runtime.extractOutlines,
        {
          alwaysShowExtracts,
          forcedOutlines: runtime.forcedExtractOutlines,
          extractMarkerById: runtime.extractMarkerById,
          onPoiClick: (kind, id) => onPoiClickRef.current(kind, id),
          onOffFloorClick: (targetFloor) => autoLocateFloorRef.current(targetFloor),
        },
      );
      if (pendingOpenExtractIdRef.current) {
        const pendingId = pendingOpenExtractIdRef.current;
        const m = runtime.extractMarkerById.get(pendingId);
        if (m) {
          pendingOpenExtractIdRef.current = null;
          clearPendingOpenTimer();
          window.requestAnimationFrame(() => m.openPopup());
        }
      }
    } else {
      runtime.extracts.clearLayers();
      runtime.extractMarkerById.clear();
      runtime.forcedExtractOutlines.clear();
    }
  }, [
    extracts,
    extractKinds,
    extractKindOptions,
    floor,
    markerFloorBands,
    alwaysShowExtracts,
    interactive,
    ready,
    clearPendingOpenTimer,
  ]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!ready || !runtime?.map || !interactive) return;
    runtime.outlines.clearLayers();
    runtime.outlineById.clear();
    runtime.hoveredOutlineId = null;
    if (showHazards) {
      addHazardOutlines(
        runtime.outlines,
        runtime.outlineById,
        clippedHazards,
        (kind) => isHazardKindOn(hazardKinds, kind),
        {
          alwaysShowHazardBounds,
          forcedIds: runtime.forcedOutlineIds,
        },
      );
    }
    if (showSwitches) {
      addSwitchOutlines(runtime.outlines, runtime.outlineById, clippedSwitches);
    }
    if (showLocks) {
      addLockOutlines(runtime.outlines, runtime.outlineById, clippedLocks);
    }
  }, [
    clippedHazards,
    hazardKinds,
    showHazards,
    alwaysShowHazardBounds,
    clippedSwitches,
    showSwitches,
    clippedLocks,
    showLocks,
    interactive,
    ready,
  ]);

  const spawnCanvasMarkers = useMemo(
    () =>
      spawnKinds.pmc || spawnKinds.scav || spawnKinds.sniper
        ? collectPlayerSpawnMarkers(clippedSpawns, spawnKinds, floor, markerFloorBands, {
            alwaysShowSnipers,
          })
        : EMPTY_LIST,
    [clippedSpawns, spawnKinds, floor, markerFloorBands, alwaysShowSnipers],
  );
  const bossCanvasMarkers = useMemo(
    () =>
      spawnKinds.boss && interactive
        ? collectBossMarkers(
            clippedBosses,
            floor,
            markerFloorBands,
            interactive.normalizedName || interactive.key,
            bossKinds,
            {
              showAiPmcDefaultOn: overlayMode === "boss-spawns",
            },
          )
        : EMPTY_LIST,
    [clippedBosses, spawnKinds.boss, bossKinds, floor, markerFloorBands, interactive, overlayMode],
  );
  const lockCanvasMarkers = useMemo(
    () =>
      showLocks
        ? collectLockMarkers(
            clippedLocks,
            floor,
            markerFloorBands,
            (keyId) => onLockClickRef.current(keyId),
            {
              mode: lockKeyMode,
              viewerId: authorUserId || null,
              owns: lockKeyOwns,
              brings: lockKeyBrings,
            },
            overlayMode === "locks",
          )
        : EMPTY_LIST,
    [
      clippedLocks,
      showLocks,
      floor,
      markerFloorBands,
      lockKeyMode,
      authorUserId,
      lockKeyOwns,
      lockKeyBrings,
      overlayMode,
    ],
  );
  const hazardCanvasMarkers = useMemo(
    () =>
      showHazards
        ? collectHazardMarkers(
            clippedHazards,
            (kind) => isHazardKindOn(hazardKinds, kind),
            floor,
            markerFloorBands,
          )
        : EMPTY_LIST,
    [clippedHazards, hazardKinds, showHazards, floor, markerFloorBands],
  );
  const switchCanvasMarkers = useMemo(
    () =>
      showSwitches
        ? collectSwitchMarkers(clippedSwitches, floor, markerFloorBands, {
            extracts,
          })
        : EMPTY_LIST,
    [clippedSwitches, extracts, showSwitches, floor, markerFloorBands],
  );
  const stationaryCanvasMarkers = useMemo(
    () =>
      showStationary
        ? collectStationaryMarkers(clippedStationaryWeapons, floor, markerFloorBands)
        : EMPTY_LIST,
    [clippedStationaryWeapons, showStationary, floor, markerFloorBands],
  );
  const lootContainerCanvasMarkers = useMemo(
    () =>
      showLootContainers
        ? collectLootContainerMarkers(
            clippedLootContainers,
            (kind) => isLootContainerKindOn(lootContainerKinds, kind),
            floor,
            markerFloorBands,
          )
        : EMPTY_LIST,
    [clippedLootContainers, lootContainerKinds, showLootContainers, floor, markerFloorBands],
  );
  const lootLooseCanvasMarkers = useMemo(
    () =>
      showLootLoose
        ? collectLootLooseMarkers(
            clippedLootLoose,
            floor,
            markerFloorBands,
            (row) => lootLooseRowVisible(row, lootLooseKinds, looseCategoryIndex),
            (itemId, types, handbookIds) => onLooseClickRef.current(itemId, types, handbookIds),
            {
              categoryIndex: looseCategoryIndex,
              activeFlags: lootLooseKinds,
            },
          )
        : EMPTY_LIST,
    [clippedLootLoose, lootLooseKinds, looseCategoryIndex, showLootLoose, floor, markerFloorBands],
  );

  const padlockCanvasMarkers = useMemo(
    () =>
      showPadlocks ? collectPadlockMarkers(clippedPadlocks, floor, markerFloorBands) : EMPTY_LIST,
    [clippedPadlocks, showPadlocks, floor, markerFloorBands],
  );
  const allCanvasMarkers = useMemo(
    () => [
      ...spawnCanvasMarkers,
      ...bossCanvasMarkers,
      ...lockCanvasMarkers,
      ...padlockCanvasMarkers,
      ...hazardCanvasMarkers,
      ...switchCanvasMarkers,
      ...stationaryCanvasMarkers,
      ...lootContainerCanvasMarkers,
      ...lootLooseCanvasMarkers,
    ],
    [
      spawnCanvasMarkers,
      bossCanvasMarkers,
      lockCanvasMarkers,
      padlockCanvasMarkers,
      hazardCanvasMarkers,
      switchCanvasMarkers,
      stationaryCanvasMarkers,
      lootContainerCanvasMarkers,
      lootLooseCanvasMarkers,
    ],
  );
  const visibleHighlightCount = useMemo(() => {
    if (!searchHighlightIds?.size) return 0;
    let count = 0;
    for (const marker of allCanvasMarkers) {
      if (searchHighlightIds.has(marker.id)) count += 1;
    }
    return count;
  }, [allCanvasMarkers, searchHighlightIds]);
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!ready || !runtime?.map || !interactive) return;
    runtime.iconCanvas?.setMarkers(allCanvasMarkers);
    if (pendingOpenCanvasIdRef.current) {
      const targetId = pendingOpenCanvasIdRef.current;
      if (runtime.iconCanvas?.openMarkerById(targetId)) {
        pendingOpenCanvasIdRef.current = null;
        clearPendingOpenTimer();
      }
    }
  }, [allCanvasMarkers, interactive, ready, clearPendingOpenTimer]);
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!ready || !runtime?.iconCanvas) return;
    runtime.iconCanvas.setHighlightIds(searchHighlightIds);
  }, [searchHighlightIds, ready]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!ready || !runtime?.map || !interactive) return;
    if (showBtrStops) {
      addBtrMarkers(runtime.btrStops, btrStops, floor, markerFloorBands, {
        onOffFloorClick: (targetFloor) => autoLocateFloorRef.current(targetFloor),
      });
    } else runtime.btrStops.clearLayers();
  }, [btrStops, showBtrStops, floor, markerFloorBands, interactive, ready]);

  const showPlaceLayer = showLabels || placeEditActive;
  const hideBakedText = showPlaceLayer && visiblePlaces.length > 0;
  hideBakedTextRef.current = hideBakedText;
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!ready || !runtime?.map || !interactive) return;
    if (showPlaceLayer) {
      const edit = {
        mode: placeEditMode ?? "off",
        selectedId: placeEditSelectedId,
        onSelect: (id: number) => placeEditRef.current?.onSelect?.(id),
        onMove: (id: number, at: { x: number; z: number }) =>
          placeEditRef.current?.onMove?.(id, at),
        onPoint: (pt: { x: number; z: number; floor: string }) =>
          placeEditRef.current?.onPoint?.(pt),
        onBox: (box: { x: number; z: number; x2: number; z2: number; floor: string }) =>
          placeEditRef.current?.onBox?.(box),
      } satisfies TarkovMapPlaceEdit;
      addLabelMarkers(runtime.labels, visiblePlaces, placeEditActive ? edit : undefined);
      addPlaceBoxes(runtime.placeBoxes, visiblePlaces, placeEditActive ? edit : undefined);
    } else {
      runtime.labels.clearLayers();
      runtime.placeBoxes.clearLayers();
    }
    setSvgBakedTextHidden(runtime.svgRoot, hideBakedText);
  }, [
    showPlaceLayer,
    hideBakedText,
    visiblePlaces,
    placeEditActive,
    placeEditMode,
    placeEditSelectedId,
    interactive,
    ready,
  ]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!ready || !runtime?.map) return;
    if (!showQuests) {
      overlaySigRef.current = "";
      runtime.quests.clearLayers();
      return;
    }
    if (overlaySigRef.current === overlaySig) return;
    overlaySigRef.current = overlaySig;
    addQuestOverlays(
      runtime.quests,
      clippedQuestOverlays,
      displayedParticipantsByTask,
      handleQuestClick,
      floor,
      floorBands,
      Boolean(onQuestCompleteObjective),
    );
  }, [
    overlaySig,
    clippedQuestOverlays,
    displayedParticipantsByTask,
    floor,
    floorBands,
    showQuests,
    ready,
    handleQuestClick,
    onQuestCompleteObjective,
  ]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    const map = runtime?.map;
    if (!ready || !runtime || !map) return undefined;
    if (!showQuests) {
      runtime.questLabels.clearLayers();
      questLabelSigRef.current = "";
      return undefined;
    }
    /* 标签按屏幕投影聚类：只有叠加内容或缩放级别变了才重建，否则每次 WS 推送都全量拆建。 */
    const drawLabels = (): boolean => {
      /* 投影不可用时不画，也不记签名，等 fitBounds 之后再补一次。 */
      if (!isLeafletViewReady(map)) return false;
      addQuestLabels(
        runtime.questLabels,
        clippedQuestOverlays,
        map,
        handleQuestClick,
        displayedParticipantsByTask,
        floor,
        floorBands,
        Boolean(onQuestCompleteObjective),
      );
      applyQuestLabelHighlight(map.getContainer(), highlightTaskIdRef.current);
      return true;
    };
    const labelSig = () => `${overlaySig}\0${map.getZoom().toFixed(3)}`;
    if (questLabelSigRef.current !== labelSig()) {
      if (drawLabels()) questLabelSigRef.current = labelSig();
    }
    let zoomTimer = 0;
    const refreshQuestLabels = () => {
      window.clearTimeout(zoomTimer);
      zoomTimer = window.setTimeout(() => {
        if (questLabelSigRef.current === labelSig()) return;
        if (drawLabels()) questLabelSigRef.current = labelSig();
      }, QUEST_LABEL_ZOOM_MS);
    };
    map.on("zoomend", refreshQuestLabels);
    return () => {
      window.clearTimeout(zoomTimer);
      map.off("zoomend", refreshQuestLabels);
    };
  }, [
    overlaySig,
    clippedQuestOverlays,
    displayedParticipantsByTask,
    floor,
    floorBands,
    showQuests,
    ready,
    handleQuestClick,
    onQuestCompleteObjective,
  ]);

  useEffect(() => {
    const map = runtimeRef.current?.map;
    if (!ready || !map) return;
    applyQuestLabelHighlight(map.getContainer(), highlightTaskId);
  }, [highlightTaskId, ready]);

  const hasMarkEdit = Boolean(onMarkEdit);
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!ready || !runtime) return;
    addBoardMarks(
      runtime,
      visibleMarks,
      floor,
      drawMode === "erase",
      drawMode === "text",
      (markId) => onEraseMarkRef.current?.(markId),
      (mark) => onTextMoveRef.current?.(mark),
      textDragGuardRef,
      (mark) => canDragTextMarkRef.current?.(mark) ?? true,
      {
        dragPin: drawMode === "pin",
        onPinMove: (mark) => onPinMoveRef.current?.(mark),
        onMarkEdit: hasMarkEdit ? openMarkEditDraft : undefined,
      },
    );
    // canDragTextMark 变了（换房主）要重建可拖性：放进依赖
  }, [visibleMarks, floor, drawMode, ready, canDragTextMark, hasMarkEdit, openMarkEditDraft]);

  useEffect(() => {
    setOptimisticMarks([]);
    setQuickSearchQuery("");
    setDebouncedQuickSearch("");
    setInternalFocus(null);
    setTempStyleOverride(null);
    pendingOpenCanvasIdRef.current = null;
    pendingOpenExtractIdRef.current = null;
    clearPendingOpenTimer();
    prevVisibleKeysRef.current = new Set();
    prevBoardCountRef.current = 0;
  }, [slug, clearPendingOpenTimer]);

  // 对齐 tarkov.dev：Ctrl + 滚轮快速切换楼层，并在右下角实时显示鼠标所在游戏坐标 x / z
  useEffect(() => {
    const map = runtimeRef.current?.map;
    if (!ready || !map || !interactive) return undefined;
    const container = map.getContainer();
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      const list = supportedFloorsRef.current;
      if (list.length <= 1) return;
      event.preventDefault();
      event.stopPropagation();
      const curIdx = Math.max(0, list.indexOf(floorRef.current));
      const step = event.deltaY < 0 ? 1 : -1;
      const nextIdx = (curIdx + step + list.length) % list.length;
      handleManualFloorSelectRef.current(list[nextIdx] ?? "");
    };
    const onMouseMove = (event: L.LeafletMouseEvent) => {
      const node = coordsElRef.current;
      if (!node) return;
      node.textContent = `x: ${event.latlng.lng.toFixed(2)}  z: ${event.latlng.lat.toFixed(2)}`;
      node.dataset.visible = "1";
    };
    const onMouseOut = () => {
      const node = coordsElRef.current;
      if (node) node.dataset.visible = "0";
    };
    container.addEventListener("wheel", onWheel, { capture: true, passive: false });
    map.on("mousemove", onMouseMove);
    map.on("mouseout", onMouseOut);
    return () => {
      container.removeEventListener("wheel", onWheel, { capture: true });
      map.off("mousemove", onMouseMove);
      map.off("mouseout", onMouseOut);
    };
  }, [ready, interactive]);

  useEffect(() => {
    const count = boardMarks.length;
    if (prevBoardCountRef.current > 0 && count === 0) {
      setOptimisticMarks([]);
      prevBoardCountRef.current = 0;
      return;
    }
    prevBoardCountRef.current = count;
    if (!count) return;
    const keys = new Set(boardMarks.map((mark) => strokeContentFingerprint(mark)));
    setOptimisticMarks((current) => {
      const next = current.filter((row) => !keys.has(strokeContentFingerprint(row)));
      return next.length === current.length ? current : next;
    });
  }, [boardMarks]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    const next = new Set(visibleMarks.map((mark) => strokeFingerprint(mark)));
    const prev = prevVisibleKeysRef.current;
    if (runtime) {
      for (const key of prev) {
        if (next.has(key) || !runtime.mineKeys.has(key)) continue;
        const layer = runtime.strokeLayers.get(key);
        if (layer) {
          runtime.mine.removeLayer(layer);
          runtime.board.removeLayer(layer);
        }
        runtime.strokeLayers.delete(key);
        runtime.mineKeys.delete(key);
      }
    }
    prevVisibleKeysRef.current = next;
  }, [visibleMarks, ready]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime?.map || !interactive) return;
    syncRemoteDrafts(runtime, remoteDrafts, floor);
  }, [remoteDrafts, floor, interactive, ready]);

  useEffect(() => {
    if (!ready) return undefined;
    const wrap = wrapElRef.current;
    if (!wrap) return undefined;
    let timer = 0;
    let lastH = 0;
    const refresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const runtime = runtimeRef.current;
        const map = runtime?.map;
        if (!map) return;
        const width = wrap.clientWidth;
        const height = wrap.clientHeight;
        if (width < 2 || height < 2) return;
        const grewFromTiny = lastH < 48 && height >= 48;
        lastH = height;
        map.invalidateSize({ animate: false });
        if (grewFromTiny && runtime.fitBox) {
          map.fitBounds(runtime.fitBox, { animate: false });
        }
      }, 80);
    };
    refresh();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(refresh);
    ro?.observe(wrap);
    window.addEventListener("resize", refresh);
    const onFullscreen = () => {
      setMapFullscreen(mapWrapInFullscreen(wrap));
      refresh();
    };
    document.addEventListener("fullscreenchange", onFullscreen);
    document.addEventListener("webkitfullscreenchange", onFullscreen);
    return () => {
      window.clearTimeout(timer);
      ro?.disconnect();
      window.removeEventListener("resize", refresh);
      document.removeEventListener("fullscreenchange", onFullscreen);
      document.removeEventListener("webkitfullscreenchange", onFullscreen);
    };
  }, [ready, fill]);

  const visibleBossIdsRef = useRef<string[]>([]);
  visibleBossIdsRef.current = clippedBosses
    .filter((boss) =>
      (boss.locations || []).some((loc) =>
        (loc.positions || []).some((pt) => pt.x != null && pt.z != null),
      ),
    )
    .map((boss) => (boss.id || "").trim())
    .filter(Boolean);

  const handleLocateQuickHit = useCallback(
    (hit: TarkovMapQuickHit) => {
      if (hit.kind === "place") {
        if (!prefsRef.current.showLabels) updatePrefsRef.current({ showLabels: true });
      } else if (hit.kind === "extract" && hit.extractKind) {
        if (!prefsRef.current.extractKinds[hit.extractKind]) {
          updatePrefsRef.current((prev) => withExtractKind(prev, hit.extractKind!, true));
        }
      } else if (hit.kind === "lock") {
        if (!prefsRef.current.showLocks) updatePrefsRef.current({ showLocks: true });
      } else if (hit.kind === "boss" && hit.bossId) {
        updatePrefsRef.current((prev) =>
          withBossKind(prev, hit.bossId!, true, visibleBossIdsRef.current),
        );
      } else if (hit.kind === "switch") {
        if (!prefsRef.current.showSwitches) updatePrefsRef.current({ showSwitches: true });
      } else if (hit.kind === "btr") {
        if (!prefsRef.current.showBtrStops) updatePrefsRef.current({ showBtrStops: true });
      } else if (hit.kind === "lootLoose" && hit.looseKind) {
        updatePrefsRef.current((prev) =>
          withLootLooseKind(prev, hit.looseKind!, true, {
            presentKinds: looseKindOptionsRef.current,
            categoryIndex: looseCategoryIndexRef.current,
          }),
        );
      } else if (hit.kind === "container" && hit.containerKind) {
        updatePrefsRef.current((prev) =>
          withLootContainerKind(
            prev,
            hit.containerKind!,
            true,
            lootContainerKindOptionsRef.current,
          ),
        );
      } else if (hit.kind === "quest") {
        if (!prefsRef.current.showQuests) updatePrefsRef.current({ showQuests: true });
      }
      if (
        hit.floorName !== undefined &&
        interactiveKeyRef.current &&
        hit.floorName !== floorRef.current
      ) {
        autoLocateFloorRef.current(hit.floorName);
      }
      if (hit.canvasMarkerId) {
        const targetId = hit.canvasMarkerId;
        pendingOpenExtractIdRef.current = null;
        pendingOpenCanvasIdRef.current = targetId;
        schedulePendingOpen(() => {
          if (pendingOpenCanvasIdRef.current !== targetId) return;
          if (runtimeRef.current?.iconCanvas?.openMarkerById(targetId)) {
            pendingOpenCanvasIdRef.current = null;
          }
        }, 420);
      } else if (hit.extractId) {
        const extractId = hit.extractId;
        pendingOpenCanvasIdRef.current = null;
        pendingOpenExtractIdRef.current = extractId;
        schedulePendingOpen(() => {
          if (pendingOpenExtractIdRef.current !== extractId) return;
          const marker = runtimeRef.current?.extractMarkerById.get(extractId);
          if (marker) {
            marker.openPopup();
            pendingOpenExtractIdRef.current = null;
          }
        }, 420);
      } else {
        pendingOpenCanvasIdRef.current = null;
        pendingOpenExtractIdRef.current = null;
        clearPendingOpenTimer();
      }
      setInternalFocus((prev) => ({
        x: hit.x,
        ...(hit.y !== undefined ? { y: hit.y } : {}),
        z: hit.z,
        ...(hit.floorName !== undefined ? { floor: hit.floorName } : {}),
        seq: (prev?.seq ?? 0) + 1,
      }));
    },
    [clearPendingOpenTimer, schedulePendingOpen],
  );

  const focusTarget = useMemo(
    () => (focusRequest ? { kind: "ext" as const, req: focusRequest } : null),
    [focusRequest],
  );
  const runFocusFly = useCallback(
    (req: TarkovMapFocusRequest) => {
      const map = runtimeRef.current?.map;
      if (!map) return () => {};
      if (interactive?.key) {
        if (req.floor !== undefined) {
          if (req.floor !== floorRef.current) autoLocateFloorRef.current(req.floor);
        } else if (req.y !== undefined) {
          const nextFloor = overlayFloorForPoint(req.y, markerFloorBands, req);
          if (nextFloor !== floorRef.current) autoLocateFloorRef.current(nextFloor);
        }
      }
      const latLng = L.latLng(pos(req));
      const raf = window.requestAnimationFrame(() => {
        const current = runtimeRef.current?.map;
        if (!current) return;
        current.invalidateSize({ animate: false });
        const zoom = mapFocusZoom(
          overlayMode,
          current.getMinZoom(),
          current.getMaxZoom(),
          current.getZoom(),
        );
        current.flyTo(latLng, zoom, { animate: true, duration: 0.35 });
      });
      return () => window.cancelAnimationFrame(raf);
    },
    [interactive?.key, markerFloorBands, overlayMode],
  );

  useEffect(() => {
    if (!ready || !focusTarget) return undefined;
    return runFocusFly(focusTarget.req);
  }, [focusTarget, ready, runFocusFly]);

  useEffect(() => {
    if (!ready || !internalFocus) return undefined;
    return runFocusFly(internalFocus);
  }, [internalFocus, ready, runFocusFly]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    const map = runtime?.map;
    const fix = suppressLocalFix ? null : shotWatch.fix;
    if (!ready || !runtime || !map) return;
    const local = fix
      ? {
          key: `self:${fix.fileName}`,
          userId: authorUserId,
          name: playerFixMarkerCaption(authorDisplayName),
          color: authorUserId ? colorForUserId(authorUserId) : "#c8932a",
          x: fix.x,
          y: fix.y,
          z: fix.z,
          yaw: fix.yaw,
          self: true as const,
        }
      : null;
    const marks = collectPlayerFixMarks(remotePlayerFixes, local);
    if (!marks.length) {
      runtime.player.clearLayers();
      runtime.playerLayers.clear();
      runtime.playerIconHtml.clear();
      playerFixSigRef.current = "";
      return;
    }
    syncPlayerFixMarkers(
      runtime,
      marks,
      interactive?.coordinateRotation || 0,
      floor,
      markerFloorBands,
    );
    const follow = playerFixCameraTarget(marks, authorUserId);
    if (!follow) return;
    const sig = playerFixFollowSig(follow);
    if (playerFixSigRef.current === sig) return;
    const hadFix = Boolean(playerFixSigRef.current);
    playerFixSigRef.current = sig;
    const nextFloor = overlayFloorForPoint(follow.y, markerFloorBands, follow);
    if (interactive?.key && nextFloor !== floorRef.current) {
      autoLocateFloorRef.current(nextFloor);
    }
    const latLng = L.latLng(pos({ x: follow.x, z: follow.z }));
    if (hadFix) {
      map.panTo(latLng, { animate: true, duration: 0.2 });
      return;
    }
    const zoom = Math.max(map.getZoom(), map.getMinZoom() + 1);
    map.flyTo(latLng, zoom, { animate: true, duration: 0.35 });
  }, [
    shotWatch.fix,
    remotePlayerFixes,
    suppressLocalFix,
    authorUserId,
    authorDisplayName,
    ready,
    floor,
    markerFloorBands,
    interactive?.coordinateRotation,
    interactive?.key,
    interactive?.normalizedName,
    slug,
    parentSlug,
  ]);

  const pulseLinesRef = useRef(playerFixPulseLines);
  pulseLinesRef.current = playerFixPulseLines;
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!ready || !runtime?.pulse) return undefined;
    let raf = 0;
    const tick = () => {
      const now = Date.now();
      const lines = pulseLinesRef.current;
      syncPlayerFixPulseLines(runtime, lines, now, markerFloorBands);
      if (lines.some((line) => playerFixPulseOpacity(line.bornAt, now) > 0)) {
        raf = window.requestAnimationFrame(tick);
      }
    };
    tick();
    return () => window.cancelAnimationFrame(raf);
  }, [markerFloorBands, playerFixPulseLines, ready]);

  useEffect(() => {
    const map = runtimeRef.current?.map;
    const pane = runtimeRef.current?.boardPane;
    const drawToolActive = isMapDrawTool(drawMode) || isPlaceEditTool(placeEdit?.mode);
    if (!drawToolActive && spaceHeldRef.current) {
      spaceHeldRef.current = false;
      setSpaceHeld(false);
    }
    if (!map) return;
    if (drawToolActive) {
      map.doubleClickZoom.disable();
      map.boxZoom.disable();
      if (spaceHeld) map.dragging.enable();
      else map.dragging.disable();
    } else {
      map.dragging.enable();
      map.doubleClickZoom.enable();
      map.boxZoom.enable();
    }
    if (pane) pane.style.pointerEvents = drawMode === "erase" ? "auto" : "none";
    runtimeRef.current?.iconCanvas?.setInteractive(!drawToolActive);
  }, [drawMode, placeEdit?.mode, spaceHeld, ready]);

  const interactiveKey = interactive?.key || "";
  useEffect(() => {
    if (drawMode !== "pen") cancelStrokeRef.current();
  }, [drawMode]);

  useEffect(() => {
    const reason = lineAnchorCancelReason(lineStartRef.current, interactiveKey, floor);
    if (!reason) return;
    lineStartRef.current = null;
    if (runtimeRef.current) clearLinePreview(runtimeRef.current);
    showLineNotice(
      reason === "map" ? "已切换地图，已取消当前直线起点" : "已切换楼层，已取消当前直线起点",
    );
  }, [interactiveKey, floor, showLineNotice]);

  useEffect(() => {
    if (drawMode !== "line") {
      lineStartRef.current = null;
      if (runtimeRef.current) clearLinePreview(runtimeRef.current);
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isTypingTarget(event.target)) return;
      if (!lineStartRef.current) return;
      event.preventDefault();
      lineStartRef.current = null;
      if (runtimeRef.current) clearLinePreview(runtimeRef.current);
      showLineNotice("已取消当前直线起点");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawMode, showLineNotice]);

  useEffect(() => {
    if (drawMode !== "line") {
      lineStartRef.current = null;
      if (runtimeRef.current) clearLinePreview(runtimeRef.current);
    }
    const map = runtimeRef.current?.map;
    if (!ready || !map) return undefined;
    const onClick = (event: L.LeafletMouseEvent) => {
      if (isCanvasMarkerEvent(event.originalEvent)) return;
      if (textDragGuardRef.current || textDraftBlurGuardRef.current) return;
      if (isTypingTarget(event.originalEvent?.target ?? null)) return;
      const clickTarget = event.originalEvent?.target;
      if (clickTarget instanceof Element && clickTarget.closest(`.${styles.boardTextIcon}`)) {
        return;
      }
      const mode = drawModeRef.current;
      if (mode !== "pin" && mode !== "line" && mode !== "text") return;
      if (spaceHeldRef.current || rightPanHeldRef.current) return;
      const currentFloor = floorRef.current;
      const x = event.latlng.lng;
      const z = event.latlng.lat;
      if (mode === "text") {
        commitTextDraftRef.current();
        const point = map.latLngToContainerPoint(event.latlng);
        const gen = textDraftGen.current + 1;
        textDraftGen.current = gen;
        const next = { gen, floor: currentFloor, x, z, left: point.x, top: point.y };
        textDraftRef.current = next;
        setTextDraft(next);
        return;
      }
      if (mode === "pin") {
        onPinRef.current?.({ floor: currentFloor, x, z });
        return;
      }
      const outcome = resolveLineAnchorClick(lineStartRef.current, {
        mapKey: interactiveKeyRef.current,
        floor: currentFloor,
        x,
        z,
      });
      lineStartRef.current = outcome.next;
      if (outcome.action === "start") {
        if (runtimeRef.current) {
          renderLinePreviewStart(runtimeRef.current, outcome.next, drawColorRef.current);
        }
        return;
      }
      if (runtimeRef.current) clearLinePreview(runtimeRef.current);
      if (outcome.action === "cancelled") {
        showLineNotice(
          outcome.reason === "map"
            ? "已切换地图，已取消当前直线起点"
            : "已切换楼层，已取消当前直线起点",
        );
        return;
      }
      if (outcome.action === "commit") {
        onLineRef.current?.(outcome.mark);
      }
    };
    const onMouseMove = (event: L.LeafletMouseEvent) => {
      if (drawModeRef.current !== "line" || !lineStartRef.current) return;
      if (spaceHeldRef.current || rightPanHeldRef.current) return;
      const rt = runtimeRef.current;
      if (!rt) return;
      renderLinePreviewRubberBand(
        rt,
        lineStartRef.current,
        { x: event.latlng.lng, z: event.latlng.lat },
        drawColorRef.current,
      );
    };
    map.on("click", onClick);
    if (drawMode === "line") map.on("mousemove", onMouseMove);
    return () => {
      map.off("click", onClick);
      if (drawMode === "line") map.off("mousemove", onMouseMove);
    };
  }, [drawMode, ready, showLineNotice]);

  useEffect(() => {
    textDraftGen.current += 1;
    textDraftRef.current = null;
    setTextDraft(null);
  }, [drawMode]);

  useEffect(() => {
    const map = runtimeRef.current?.map;
    if (!ready || !map) return undefined;
    const container = map.getContainer();
    const onDown = () => {
      if (!textDraftRef.current) return;
      textDraftPointerDownRef.current = true;
      textDraftBlurGuardRef.current = true;
    };
    const onRelease = () => {
      if (!textDraftPointerDownRef.current) return;
      textDraftPointerDownRef.current = false;
      scheduleClearTextDraftBlurGuard();
    };
    container.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onRelease, true);
    window.addEventListener("pointercancel", onRelease, true);
    window.addEventListener("blur", onRelease);
    return () => {
      textDraftPointerDownRef.current = false;
      container.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onRelease, true);
      window.removeEventListener("pointercancel", onRelease, true);
      window.removeEventListener("blur", onRelease);
    };
  }, [ready, scheduleClearTextDraftBlurGuard]);

  const textAnchor = textDraft ? `${textDraft.gen}:${textDraft.x}:${textDraft.z}` : "";
  useEffect(() => {
    const map = runtimeRef.current?.map;
    if (!ready || !map || !textAnchor) return undefined;
    const sync = () => {
      const current = textDraftRef.current;
      if (!current) return;
      const point = map.latLngToContainerPoint(pos({ x: current.x, z: current.z }));
      setTextDraft((prev) => {
        if (!prev || prev.gen !== current.gen) return prev;
        if (Math.abs(prev.left - point.x) < 0.5 && Math.abs(prev.top - point.y) < 0.5) {
          return prev;
        }
        const next = { ...prev, left: point.x, top: point.y };
        textDraftRef.current = next;
        return next;
      });
    };
    map.on("move", sync);
    map.on("zoom", sync);
    return () => {
      map.off("move", sync);
      map.off("zoom", sync);
    };
  }, [ready, textAnchor]);

  useEffect(() => {
    const map = runtimeRef.current?.map;
    if (!ready || !map) return undefined;
    const onClick = (event: L.LeafletMouseEvent) => {
      if (isCanvasMarkerEvent(event.originalEvent)) return;
      const edit = placeEditRef.current;
      if (edit?.mode !== "point") return;
      if (spaceHeldRef.current || rightPanHeldRef.current) return;
      edit.onPoint?.({
        floor: floorRef.current,
        x: event.latlng.lng,
        z: event.latlng.lat,
      });
    };
    map.on("click", onClick);
    return () => {
      map.off("click", onClick);
    };
  }, [placeEdit?.mode, ready]);

  useEffect(() => {
    const map = runtimeRef.current?.map;
    if (!ready || !map) return undefined;
    let start: { x: number; z: number } | null = null;
    let activePointerId: number | null = null;
    let draft: L.Rectangle | null = null;
    const clearDraft = () => {
      const pointerId = activePointerId;
      activePointerId = null;
      if (pointerId !== null) {
        try {
          map.getContainer().releasePointerCapture(pointerId);
        } catch {
          /* ignore */
        }
      }
      draft?.remove();
      draft = null;
      if (start) {
        start = null;
        const lockDrag =
          (isMapDrawTool(drawModeRef.current) || isPlaceEditTool(placeEditRef.current?.mode)) &&
          !spaceHeldRef.current;
        if (lockDrag) map.dragging.disable();
        else map.dragging.enable();
      }
    };
    const onDown = (event: PointerEvent) => {
      if (placeEditRef.current?.mode !== "box") return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (spaceHeldRef.current || rightPanHeldRef.current) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(".leaflet-control")) return;
      const latlng = map.mouseEventToLatLng(event as unknown as MouseEvent);
      activePointerId = event.pointerId;
      start = { x: latlng.lng, z: latlng.lat };
      map.dragging.disable();
      try {
        map.getContainer().setPointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
      event.preventDefault();
      event.stopPropagation();
    };
    const onMove = (event: PointerEvent) => {
      if (!start || activePointerId !== event.pointerId || placeEditRef.current?.mode !== "box") {
        return;
      }
      const latlng = map.mouseEventToLatLng(event as unknown as MouseEvent);
      const bounds = L.latLngBounds(pos(start), pos({ x: latlng.lng, z: latlng.lat }));
      if (!draft) {
        draft = L.rectangle(bounds, {
          color: "#c8932a",
          weight: 1,
          fillColor: "#c8932a",
          fillOpacity: 0.12,
          interactive: false,
        }).addTo(map);
      } else {
        draft.setBounds(bounds);
      }
    };
    const onUp = (event: PointerEvent) => {
      if (!start || activePointerId !== event.pointerId || placeEditRef.current?.mode !== "box") {
        return;
      }
      const latlng = map.mouseEventToLatLng(event as unknown as MouseEvent);
      const box = {
        x: start.x,
        z: start.z,
        x2: latlng.lng,
        z2: latlng.lat,
        floor: floorRef.current,
      };
      clearDraft();
      if (Math.abs(box.x2 - box.x) < 0.5 || Math.abs(box.z2 - box.z) < 0.5) {
        return;
      }
      placeEditRef.current?.onBox?.(box);
    };
    const onCancel = (event: PointerEvent) => {
      if (activePointerId !== null && event.pointerId !== activePointerId) return;
      clearDraft();
    };
    const container = map.getContainer();
    container.addEventListener("pointerdown", onDown, true);
    container.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    window.addEventListener("lostpointercapture", onCancel, true);
    window.addEventListener("blur", clearDraft);
    return () => {
      clearDraft();
      container.removeEventListener("pointerdown", onDown, true);
      container.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("lostpointercapture", onCancel, true);
      window.removeEventListener("blur", clearDraft);
    };
  }, [placeEdit?.mode, ready]);

  useEffect(() => {
    const clearSpace = () => {
      if (!spaceHeldRef.current) return;
      spaceHeldRef.current = false;
      setSpaceHeld(false);
    };
    const onDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat) return;
      if (!(isMapDrawTool(drawModeRef.current) || isPlaceEditTool(placeEditRef.current?.mode))) {
        return;
      }
      if (isTypingTarget(event.target)) return;
      if (
        event.target instanceof Element &&
        Boolean(
          event.target.closest(
            "button, a, summary, [role='button'], [role='tab'], [role='menuitem']",
          ),
        )
      ) {
        return;
      }
      event.preventDefault();
      spaceHeldRef.current = true;
      setSpaceHeld(true);
    };
    const onUp = (event: KeyboardEvent) => {
      if (event.code !== "Space") return;
      clearSpace();
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", clearSpace);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", clearSpace);
    };
  }, []);

  useEffect(() => {
    const map = runtimeRef.current?.map;
    if (!ready || !map) return undefined;
    const container = map.getContainer();
    let last: { x: number; y: number } | null = null;
    let activePointerId: number | null = null;
    const allowsRightPan = () =>
      shouldRightButtonPanMap(drawModeRef.current) || isPlaceEditTool(placeEditRef.current?.mode);
    const endPan = () => {
      const pointerId = activePointerId;
      activePointerId = null;
      if (pointerId !== null) {
        try {
          container.releasePointerCapture(pointerId);
        } catch {
          /* ignore */
        }
      }
      last = null;
      if (!rightPanHeldRef.current) return;
      rightPanHeldRef.current = false;
      setRightPanHeld(false);
    };
    const onDown = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || event.button !== 2) return;
      if (!allowsRightPan()) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(".leaflet-control")) return;
      event.preventDefault();
      event.stopPropagation();
      if (activePointerId !== null && activePointerId !== event.pointerId) {
        try {
          container.releasePointerCapture(activePointerId);
        } catch {
          /* ignore */
        }
      }
      activePointerId = event.pointerId;
      rightPanHeldRef.current = true;
      setRightPanHeld(true);
      last = { x: event.clientX, y: event.clientY };
      try {
        container.setPointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
    };
    const onMove = (event: PointerEvent) => {
      if (!rightPanHeldRef.current || !last) return;
      if (activePointerId !== null && event.pointerId !== activePointerId) return;
      if ((event.buttons & 2) === 0) {
        endPan();
        return;
      }
      const dx = event.clientX - last.x;
      const dy = event.clientY - last.y;
      last = { x: event.clientX, y: event.clientY };
      map.panBy([-dx, -dy], { animate: false });
      event.preventDefault();
    };
    const onEndPointer = (event: PointerEvent) => {
      if (!rightPanHeldRef.current) return;
      if (activePointerId === null || event.pointerId !== activePointerId) return;
      if (event.type === "pointerup" && event.pointerType === "mouse" && event.button !== 2) {
        return;
      }
      endPan();
    };
    const onContextMenu = (event: Event) => {
      if (!allowsRightPan() && !rightPanHeldRef.current) return;
      event.preventDefault();
    };
    container.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onEndPointer, true);
    window.addEventListener("pointercancel", onEndPointer, true);
    window.addEventListener("lostpointercapture", onEndPointer, true);
    window.addEventListener("blur", endPan);
    container.addEventListener("contextmenu", onContextMenu, true);
    return () => {
      endPan();
      container.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onEndPointer, true);
      window.removeEventListener("pointercancel", onEndPointer, true);
      window.removeEventListener("lostpointercapture", onEndPointer, true);
      window.removeEventListener("blur", endPan);
      container.removeEventListener("contextmenu", onContextMenu, true);
    };
  }, [ready]);

  const hasTopLeftStack = Boolean(canSvg || canTile || floors.length || interactive || topLeft);
  useLayoutEffect(() => {
    const el = topLeftRef.current;
    if (!el) return;
    if (showSidebars) {
      el.removeAttribute("inert");
      (el as HTMLElement & { inert?: boolean }).inert = false;
      return;
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && el.contains(active)) {
      active.blur();
    }
    el.setAttribute("inert", "");
    (el as HTMLElement & { inert?: boolean }).inert = true;
  }, [showSidebars, hasTopLeftStack]);

  const fullscreenCtxValue = useMemo(
    () => ({ root: overlayRoot, fullscreen: mapFullscreen, toggle: toggleMapFullscreen }),
    [overlayRoot, mapFullscreen, toggleMapFullscreen],
  );

  if (!interactive && !raster) {
    return <div className={styles.status}>这张图还没有可嵌入的底图。</div>;
  }

  return (
    <TarkovMapFullscreenRootContext.Provider value={fullscreenCtxValue}>
      <div
        ref={setWrapEl}
        data-highlight-task={highlightTaskId || undefined}
        data-highlight-objective={highlightObjectiveId || undefined}
        className={`${styles.wrap} ${fill ? styles.wrapFill : ""} ${isMapDrawTool(drawMode) ? styles.wrapDraw : ""} ${drawMode === "text" ? styles.wrapText : ""} ${drawMode === "erase" ? styles.wrapErase : ""} ${isPlaceEditTool(placeEdit?.mode) ? styles.wrapPlaceEdit : ""} ${placeEdit?.mode === "select" ? styles.wrapPlaceSelect : ""} ${spaceHeld || rightPanHeld ? styles.wrapSpace : ""} ${mapFullscreen ? styles.wrapFullscreen : ""} ${showSidebars ? "" : styles.wrapSidebarsClosed} ${className}`.trim()}
        onPointerDown={() => {
          if (shotResumeOnceRef.current) return;
          if (shotWatch.perm !== "prompt" || !shotWatch.hasStored) return;
          shotResumeOnceRef.current = true;
          void shotWatch.enable();
        }}
      >
        <div className={styles.map} ref={mapDivRef} />
        {topRight || (interactive && layerChrome !== "floors" && overlayMode === "all") ? (
          <div className={styles.topRight}>
            {topRight}
            {interactive && layerChrome !== "floors" && overlayMode === "all" ? (
              <TarkovMapQuickTools
                places={placeLabels}
                extracts={extracts}
                bosses={clippedBosses}
                locks={clippedLocks}
                switches={clippedSwitches}
                btrStops={btrStops}
                lootContainers={clippedLootContainers}
                lootLoose={clippedLootLoose}
                lootLooseCategoryIndex={looseCategoryIndex}
                questOverlays={clippedQuestOverlays}
                lootFetching={lootQuery.isFetching}
                floorBands={markerFloorBands}
                baseFloorName={baseFloorLabel(interactive)}
                mapKey={interactive.normalizedName || interactive.key}
                searchQuery={quickSearchQuery}
                debouncedSearchQuery={debouncedQuickSearch}
                onSearchQueryChange={setQuickSearchQuery}
                highlightCount={visibleHighlightCount}
                alwaysShowSnipers={alwaysShowSnipers}
                alwaysShowExtracts={alwaysShowExtracts}
                alwaysShowHazardBounds={alwaysShowHazardBounds}
                onDisplaySettingChange={(patch) => updatePrefs(patch)}
                onLocateHit={handleLocateQuickHit}
              />
            ) : null}
          </div>
        ) : null}
        {toolbar ? <div className={styles.toolbar}>{toolbar}</div> : null}
        {lineNotice ? (
          <div className={styles.note} role="status" aria-live="polite">
            {lineNotice}
          </div>
        ) : null}
        {textDraft ? (
          <form
            className={styles.textDraft}
            style={{ left: textDraft.left, top: textDraft.top }}
            onSubmit={(event) => {
              event.preventDefault();
              commitTextDraft();
            }}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <input
              ref={textInputRef}
              key={textDraft.gen}
              className={styles.textDraftInput}
              defaultValue={textDraft.initialValue ?? ""}
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- 输入框就是用户刚在地图上点出来的文字位置
              autoFocus
              maxLength={MARK_TEXT_MAX}
              placeholder={textDraft.editKind === "pin" ? "钉点备注（留空清除）" : "输入文字"}
              aria-label={textDraft.editKind === "pin" ? "钉点备注" : "地图文字"}
              autoComplete="off"
              enterKeyHint="done"
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                cancelTextDraft();
              }}
              onBlur={() => {
                if (textDraftRef.current?.gen !== textDraft.gen) return;
                commitTextDraft();
              }}
            />
          </form>
        ) : null}
        {loading ? (
          <div className={`${styles.status} ${styles.overlay}`}>
            <Spin />
          </div>
        ) : null}
        {error ? <div className={`${styles.status} ${styles.overlay}`}>{error}</div> : null}
        {hasTopLeftStack ? (
          <div
            ref={topLeftRef}
            className={styles.topLeftStack}
            aria-hidden={!showSidebars}
            data-inert={!showSidebars ? "true" : undefined}
          >
            {topLeft ? <div className={styles.topLeftExtra}>{topLeft}</div> : null}
            {canSvg || canTile || floors.length || interactive ? (
              <TarkovMapFilterPanel
                interactive={interactive}
                canSvg={canSvg}
                canTile={canTile}
                floors={floors}
                style={style}
                floor={floor}
                overlayMode={overlayMode}
                layerChrome={layerChrome}
                prefs={prefs}
                overlay={overlay}
                updatePrefs={updatePrefs}
                onStyleSelect={handleManualStyleSelect}
                onFloorSelect={handleManualFloorSelect}
                extractKindOptions={extractKindOptions}
                bosses={clippedBosses}
                spawns={clippedSpawns}
                locks={clippedLocks}
                padlocksCount={clippedPadlocks.length}
                hazards={clippedHazards}
                switches={clippedSwitches}
                stationaryWeapons={clippedStationaryWeapons}
                btrStops={btrStops}
                placeLabelsCount={placeLabels.length}
                lootContainers={clippedLootContainers}
                lootLoose={clippedLootLoose}
                lootLooseCategories={lootLooseCategories}
                lootFetching={lootQuery.isFetching}
                lootIsError={lootQuery.isError}
                lootError={lootQuery.error}
                onLootRetry={() => void lootQuery.refetch()}
                hasQuestFilters={hasQuestFilters}
                questTree={questTree}
                questPeople={questPeople}
                questPersonOff={questPersonOff}
                onQuestPersonOffChange={setQuestPersonOff}
              />
            ) : null}
            {loggedIn && filterSync.phase !== "idle" ? (
              <div
                className={`${styles.topLeftExtra} ${styles.filterSyncBar} ${filterSync.phase === "error" ? styles.filterSyncBarError : ""}`}
                data-sync-phase={filterSync.phase}
                role={filterSync.phase === "error" ? "alert" : "status"}
                aria-live="polite"
              >
                <span title={filterSync.error ?? undefined}>
                  {filterSync.phase === "pending"
                    ? "筛选待保存"
                    : filterSync.phase === "saving"
                      ? "筛选保存中…"
                      : filterSync.phase === "saved"
                        ? "筛选已保存"
                        : filterSync.error || "筛选保存失败"}
                </span>
                {filterSync.phase === "error" ? (
                  <button
                    type="button"
                    className={styles.filterSyncRetry}
                    onClick={() => void retryAccountMapFilters()}
                  >
                    重试
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {interactive || (mapFullscreenEnabled() && !hideCornerFullscreen) ? (
          <div className={styles.meta}>
            {interactive ? (
              <div
                ref={coordsElRef}
                className={styles.coordsBadge}
                data-visible="0"
                aria-hidden="true"
              />
            ) : null}
            {mapFullscreenEnabled() && !hideCornerFullscreen ? (
              <button
                type="button"
                className={styles.fullScreen}
                aria-pressed={mapFullscreen}
                aria-label={mapFullscreen ? "退出全屏" : "全屏"}
                title={mapFullscreen ? "退出全屏" : "全屏"}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  toggleMapFullscreen();
                }}
              >
                {mapFullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
              </button>
            ) : null}
          </div>
        ) : null}
        {!interactive && raster ? (
          <div className={styles.note}>平面图，坐标标记仅互动图层可用。</div>
        ) : null}
      </div>
    </TarkovMapFullscreenRootContext.Provider>
  );
}
