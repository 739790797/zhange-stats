import { apiError } from "@/shared/api/apiError";
import { useAuthStore } from "@/features/auth/model/authStore";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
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
} from "@/features/guides/tarkov/components/mapViewer/tarkovMapCrs";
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
import { itemHrefFromTypes } from "@/features/guides/tarkov/model/tarkovItemTypes";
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
  withMapFloor,
  type TarkovMapOverlayMode,
  type TarkovMapViewerPrefs,
} from "@/features/guides/tarkov/model/tarkovMapViewerPrefs";
import {
  anyPresentExtractKindOn,
  extractKindsPresent,
} from "@/features/guides/tarkov/model/tarkovMapExtracts";
import {
  isHazardKindOn,
  isLootContainerKindOn,
  tarkovLockHref,
  mapLayerMarkerFloorBands,
  type TarkovLockKeyMode,
} from "@/features/guides/tarkov/model/tarkovMapMarkers";
import { lootLooseRowVisible } from "@/features/guides/tarkov/model/tarkovMapLootLoose";
import { useTarkovScreenshotPosition } from "@/features/guides/tarkov/hooks/useTarkovScreenshotPosition";
import styles from "./TarkovMapViewer.module.css";
import { TarkovMapFilterPanel } from "./mapViewer/TarkovMapFilterPanel";
import { type MapRuntime, BOARD_PANE, PLAYER_PULSE_PANE, SVG_BASE_PANE } from "./mapViewer/runtime";
import {
  applyBasemapZoomCap,
  attachInteractiveSvg,
  attachInteractiveTiles,
  attachPanPerfGuards,
  attachZoomControl,
  resolveEffectiveFloorForStyle,
  resolveTempStyleForFloor,
  setSvgBakedTextHidden,
  setSvgFloor,
} from "./mapViewer/layers/base";
import {
  addBoardMarks,
  clearLocalDraft,
  createStrokeGestureController,
  lineAnchorCancelReason,
  parkLocalStroke,
  renderLocalDraft,
  resolveLineAnchorClick,
  strokeToMark,
  type LineStartAnchor,
} from "./mapViewer/layers/board";
import {
  addBtrMarkers,
  addExtractMarkers,
  addHazardOutlines,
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

export type TarkovMapFocusRequest = RaidPrepPoint & { seq: number };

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
  /** 文字标记谁能拖；不给 = 都能拖。 */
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
  const canDragTextMarkRef = useRef(canDragTextMark);
  const textDragGuardRef = useRef(false);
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
      displayedQuestOverlays
        .map((row) => {
          const people = row.neededBy
            ? raidPrepParticipants(row.neededBy)
            : raidPrepParticipants(displayedParticipantsByTask?.get(row.taskId));
          const sig = people.map((person) => `${person.userId ?? ""}:${person.name}`).join(",");
          return `${row.key}:${sig}:${row.done ? "1" : "0"}`;
        })
        .join("\0") + `\0${floor}\0${onQuestCompleteObjective ? "complete" : ""}`,
    [displayedQuestOverlays, displayedParticipantsByTask, floor, onQuestCompleteObjective],
  );
  const highlightTaskIdRef = useRef(highlightTaskId);
  highlightTaskIdRef.current = highlightTaskId;
  const overlay = overlayFlagsForMode(prefs, overlayMode);
  const {
    extractKinds,
    spawnKinds,
    showLabels,
    showQuests,
    showLocks,
    showHazards,
    showSwitches,
    showStationary,
    showBtrStops,
    showLootContainers,
    showLootLoose,
    hazardKinds,
    lootContainerKinds,
    lootLooseKinds,
  } = overlay;
  const gameMode = useTarkovGameMode();
  const lootQuery = useQuery({
    queryKey: ["guides-tarkov-map", gameMode, slug, "loot", showLootLoose, showLootContainers],
    queryFn: () =>
      fetchTarkovMapLoot(slug, {
        lootLoose: showLootLoose,
        lootContainers: showLootContainers,
      }),
    enabled:
      Boolean(slug) &&
      overlayMode !== "boss-spawns" &&
      overlayMode !== "locks" &&
      (showLootLoose || showLootContainers),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    retry: 1,
  });
  const lootContainers = lootQuery.data?.loot_containers ?? lootContainersProp;
  const lootLoose = lootQuery.data?.loot_loose ?? lootLooseProp;
  const navigate = useNavigate();
  const onLockClickRef = useRef<(keyId: string) => void>(() => {});
  onLockClickRef.current = (keyId) => {
    if (isMapDrawTool(drawModeRef.current)) return;
    if (overlayMode === "locks") return;
    navigate(tarkovLockHref(keyId));
  };
  const onLooseClickRef = useRef<(itemId: string, types: string[]) => void>(() => {});
  onLooseClickRef.current = (itemId, types) => {
    if (isMapDrawTool(drawModeRef.current)) return;
    navigate(itemHrefFromTypes(itemId, types));
  };
  const extractKindOptions = useMemo(() => extractKindsPresent(extracts), [extracts]);
  const hasQuestFilters = questOverlays.length > 0;
  drawModeRef.current = drawMode;
  onStrokeRef.current = onStroke;
  onPinRef.current = onPin;
  onLineRef.current = onLine;
  onTextRef.current = onText;
  onTextMoveRef.current = onTextMove;
  canDragTextMarkRef.current = canDragTextMark;
  onDraftStrokeRef.current = onDraftStroke;
  const commitTextDraft = () => {
    const draft = textDraftRef.current;
    if (!draft) return;
    const label = normalizeMarkLabel(textInputRef.current?.value || "");
    textDraftGen.current += 1;
    textDraftRef.current = null;
    setTextDraft(null);
    if (!label) return;
    onTextRef.current?.({ floor: draft.floor, x: draft.x, z: draft.z, label });
  };
  commitTextDraftRef.current = commitTextDraft;
  const cancelTextDraft = () => {
    if (!textDraftRef.current) return;
    textDraftGen.current += 1;
    textDraftRef.current = null;
    setTextDraft(null);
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
    setOptimisticMarks((current) => [...current, strokeToMark(stroke, authorUserIdRef.current)]);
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
      outlines: L.layerGroup(),
      outlineById: new Map(),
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
          !spaceHeldRef.current &&
          !rightPanHeldRef.current;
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
      runtime.iconCanvas = new TarkovMapCanvasMarkerLayer({
        tooltipClassName: styles.spawnTooltip,
        onLootItemClick: (itemId, types) => {
          onLooseClickRef.current(itemId, [...types]);
        },
        onHoverId: (id) => {
          const current = runtimeRef.current;
          if (!current) return;
          if (current.hoveredOutlineId) {
            setMarkerOutlineVisible(current.outlineById.get(current.hoveredOutlineId), false);
          }
          const next = id && current.outlineById.has(id) ? id : null;
          current.hoveredOutlineId = next;
          if (next) {
            setMarkerOutlineVisible(current.outlineById.get(next), true);
          }
        },
      });
      runtime.iconCanvas.addTo(map);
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
    runtime.outlines.clearLayers();
    runtime.outlineById.clear();
    runtime.hoveredOutlineId = null;
    if (anyPresentExtractKindOn(extractKinds, extractKindOptions)) {
      addExtractMarkers(
        runtime.extracts,
        extracts,
        extractKinds,
        floor,
        markerFloorBands,
        runtime.outlines,
      );
    } else runtime.extracts.clearLayers();
    if (showHazards) {
      addHazardOutlines(runtime.outlines, runtime.outlineById, hazards, (kind) =>
        isHazardKindOn(hazardKinds, kind),
      );
    }
  }, [
    extracts,
    extractKinds,
    extractKindOptions,
    hazards,
    hazardKinds,
    showHazards,
    floor,
    markerFloorBands,
    interactive,
    ready,
  ]);

  const spawnCanvasMarkers = useMemo(
    () =>
      spawnKinds.pmc || spawnKinds.scav || spawnKinds.sniper
        ? collectPlayerSpawnMarkers(spawns, spawnKinds, floor, markerFloorBands)
        : EMPTY_LIST,
    [spawns, spawnKinds, floor, markerFloorBands],
  );
  const bossCanvasMarkers = useMemo(
    () =>
      spawnKinds.boss && interactive
        ? collectBossMarkers(
            bosses,
            floor,
            markerFloorBands,
            interactive.normalizedName || interactive.key,
          )
        : EMPTY_LIST,
    [bosses, spawnKinds.boss, floor, markerFloorBands, interactive],
  );
  const lockCanvasMarkers = useMemo(
    () =>
      showLocks
        ? collectLockMarkers(
            locks,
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
      locks,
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
  const [showPadlocks, setShowPadlocks] = useState(false);
  const hazardCanvasMarkers = useMemo(
    () =>
      showHazards
        ? collectHazardMarkers(
            hazards,
            (kind) => isHazardKindOn(hazardKinds, kind),
            floor,
            markerFloorBands,
          )
        : EMPTY_LIST,
    [hazards, hazardKinds, showHazards, floor, markerFloorBands],
  );
  const switchCanvasMarkers = useMemo(
    () => (showSwitches ? collectSwitchMarkers(switches, floor, markerFloorBands) : EMPTY_LIST),
    [switches, showSwitches, floor, markerFloorBands],
  );
  const stationaryCanvasMarkers = useMemo(
    () =>
      showStationary
        ? collectStationaryMarkers(stationaryWeapons, floor, markerFloorBands)
        : EMPTY_LIST,
    [stationaryWeapons, showStationary, floor, markerFloorBands],
  );
  const lootContainerCanvasMarkers = useMemo(
    () =>
      showLootContainers
        ? collectLootContainerMarkers(
            lootContainers,
            (kind) => isLootContainerKindOn(lootContainerKinds, kind),
            floor,
            markerFloorBands,
          )
        : EMPTY_LIST,
    [lootContainers, lootContainerKinds, showLootContainers, floor, markerFloorBands],
  );
  const lootLooseCanvasMarkers = useMemo(
    () =>
      showLootLoose
        ? collectLootLooseMarkers(
            lootLoose,
            floor,
            markerFloorBands,
            (row) => lootLooseRowVisible(row, lootLooseKinds),
            (itemId, types) => onLooseClickRef.current(itemId, types),
          )
        : EMPTY_LIST,
    [lootLoose, lootLooseKinds, showLootLoose, floor, markerFloorBands],
  );

  const padlockCanvasMarkers = useMemo(
    () => (showPadlocks ? collectPadlockMarkers(padlocks, floor, markerFloorBands) : EMPTY_LIST),
    [padlocks, showPadlocks, floor, markerFloorBands],
  );
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!ready || !runtime?.map || !interactive) return;
    runtime.iconCanvas?.setMarkers([
      ...spawnCanvasMarkers,
      ...bossCanvasMarkers,
      ...lockCanvasMarkers,
      ...padlockCanvasMarkers,
      ...hazardCanvasMarkers,
      ...switchCanvasMarkers,
      ...stationaryCanvasMarkers,
      ...lootContainerCanvasMarkers,
      ...lootLooseCanvasMarkers,
    ]);
  }, [
    spawnCanvasMarkers,
    bossCanvasMarkers,
    lockCanvasMarkers,
    padlockCanvasMarkers,
    hazardCanvasMarkers,
    switchCanvasMarkers,
    stationaryCanvasMarkers,
    lootContainerCanvasMarkers,
    lootLooseCanvasMarkers,
    interactive,
    ready,
  ]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!ready || !runtime?.map || !interactive) return;
    if (showBtrStops) {
      addBtrMarkers(runtime.btrStops, btrStops, floor, markerFloorBands);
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
      displayedQuestOverlays,
      displayedParticipantsByTask,
      handleQuestClick,
      floor,
      floorBands,
      Boolean(onQuestCompleteObjective),
    );
  }, [
    overlaySig,
    displayedQuestOverlays,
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
        displayedQuestOverlays,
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
    displayedQuestOverlays,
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
    );
    // canDragTextMark 变了（换房主）要重建可拖性：放进依赖
  }, [visibleMarks, floor, drawMode, ready, canDragTextMark]);

  useEffect(() => {
    setOptimisticMarks([]);
    prevVisibleKeysRef.current = new Set();
    prevBoardCountRef.current = 0;
  }, [slug]);

  useEffect(() => {
    const count = boardMarks.length;
    if (prevBoardCountRef.current > 0 && count === 0) {
      setOptimisticMarks([]);
      prevBoardCountRef.current = 0;
      return;
    }
    prevBoardCountRef.current = count;
    if (!count) return;
    const keys = new Set(boardMarks.map((mark) => strokeFingerprint(mark)));
    setOptimisticMarks((current) => {
      const next = current.filter((row) => !keys.has(strokeFingerprint(row)));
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

  useEffect(() => {
    const map = runtimeRef.current?.map;
    if (!ready || !map || !focusRequest) return;
    const nextFloor = overlayFloorForPoint(focusRequest.y, floorBands, focusRequest);
    if (interactive?.key && nextFloor !== floorRef.current) {
      autoLocateFloorRef.current(nextFloor);
    }
    const latLng = L.latLng(pos(focusRequest));
    const fly = () => {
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
    };
    fly();
    const timer = window.setTimeout(fly, 180);
    return () => window.clearTimeout(timer);
  }, [focusRequest, ready, floorBands, interactive?.key, overlayMode, updatePrefs]);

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
    syncPlayerFixMarkers(runtime, marks, interactive?.coordinateRotation || 0, floor, floorBands);
    const follow = playerFixCameraTarget(marks, authorUserId);
    if (!follow) return;
    const sig = playerFixFollowSig(follow);
    if (playerFixSigRef.current === sig) return;
    const hadFix = Boolean(playerFixSigRef.current);
    playerFixSigRef.current = sig;
    const nextFloor = overlayFloorForPoint(follow.y, floorBands, follow);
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
    floorBands,
    interactive?.coordinateRotation,
    interactive?.key,
    interactive?.normalizedName,
    slug,
    parentSlug,
    updatePrefs,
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
      syncPlayerFixPulseLines(runtime, lines, now, floorBands);
      if (lines.some((line) => playerFixPulseOpacity(line.bornAt, now) > 0)) {
        raf = window.requestAnimationFrame(tick);
      }
    };
    tick();
    return () => window.cancelAnimationFrame(raf);
  }, [floorBands, playerFixPulseLines, ready]);

  useEffect(() => {
    const map = runtimeRef.current?.map;
    const pane = runtimeRef.current?.boardPane;
    if (!map) return;
    const drawing =
      (isMapDrawTool(drawMode) || isPlaceEditTool(placeEdit?.mode)) && !spaceHeld && !rightPanHeld;
    if (drawing) {
      map.dragging.disable();
      map.doubleClickZoom.disable();
      map.boxZoom.disable();
    } else {
      map.dragging.enable();
      map.doubleClickZoom.enable();
      map.boxZoom.enable();
    }
    if (pane) pane.style.pointerEvents = drawMode === "erase" ? "auto" : "none";
    runtimeRef.current?.iconCanvas?.setInteractive(!drawing);
  }, [drawMode, placeEdit?.mode, spaceHeld, rightPanHeld, ready]);

  const interactiveKey = interactive?.key || "";
  useEffect(() => {
    if (drawMode !== "pen") cancelStrokeRef.current();
  }, [drawMode]);

  useEffect(() => {
    const reason = lineAnchorCancelReason(lineStartRef.current, interactiveKey, floor);
    if (!reason) return;
    lineStartRef.current = null;
    showLineNotice(
      reason === "map" ? "已切换地图，已取消当前直线起点" : "已切换楼层，已取消当前直线起点",
    );
  }, [interactiveKey, floor, showLineNotice]);

  useEffect(() => {
    if (drawMode !== "line") {
      lineStartRef.current = null;
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !lineStartRef.current) return;
      event.preventDefault();
      lineStartRef.current = null;
      showLineNotice("已取消当前直线起点");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawMode, showLineNotice]);

  useEffect(() => {
    if (drawMode !== "line") lineStartRef.current = null;
    const map = runtimeRef.current?.map;
    if (!ready || !map) return undefined;
    const onClick = (event: L.LeafletMouseEvent) => {
      if (isCanvasMarkerEvent(event.originalEvent)) return;
      if (textDragGuardRef.current) return;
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
    map.on("click", onClick);
    return () => {
      map.off("click", onClick);
    };
  }, [drawMode, ready, showLineNotice]);

  useEffect(() => {
    if (drawMode === "text") return;
    textDraftGen.current += 1;
    textDraftRef.current = null;
    setTextDraft(null);
  }, [drawMode]);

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
          !spaceHeldRef.current &&
          !rightPanHeldRef.current;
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
      spaceHeldRef.current = false;
      setSpaceHeld(false);
    };
    const onDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat) return;
      if (isTypingTarget(event.target)) return;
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
    const allowsRightPan = () =>
      shouldRightButtonPanMap(drawModeRef.current) || isPlaceEditTool(placeEditRef.current?.mode);
    const endPan = () => {
      if (!rightPanHeldRef.current) return;
      rightPanHeldRef.current = false;
      setRightPanHeld(false);
      last = null;
    };
    const onDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 2) return;
      if (event.pointerType !== "mouse") return;
      if (!allowsRightPan()) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(".leaflet-control")) return;
      event.preventDefault();
      event.stopPropagation();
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
    const onUp = (event: PointerEvent) => {
      if (!rightPanHeldRef.current) return;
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
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    window.addEventListener("lostpointercapture", endPan, true);
    window.addEventListener("blur", endPan);
    container.addEventListener("contextmenu", onContextMenu, true);
    return () => {
      endPan();
      container.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      window.removeEventListener("lostpointercapture", endPan, true);
      window.removeEventListener("blur", endPan);
      container.removeEventListener("contextmenu", onContextMenu, true);
    };
  }, [ready]);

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
        {topRight ? <div className={styles.topRight}>{topRight}</div> : null}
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
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- 输入框就是用户刚在地图上点出来的文字位置
              autoFocus
              maxLength={MARK_TEXT_MAX}
              placeholder="输入文字"
              aria-label="地图文字"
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
        {canSvg || canTile || floors.length || interactive || topLeft ? (
          <div className={styles.topLeftStack}>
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
                bosses={bosses}
                spawns={spawns}
                locks={locks}
                padlocksCount={padlocks.length}
                showPadlocks={showPadlocks}
                onTogglePadlocks={() => setShowPadlocks((v) => !v)}
                hazards={hazards}
                switches={switches}
                stationaryWeapons={stationaryWeapons}
                btrStops={btrStops}
                placeLabelsCount={placeLabels.length}
                lootContainers={lootContainers}
                lootLoose={lootLoose}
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
                className={styles.topLeftExtra}
                data-sync-phase={filterSync.phase}
                role={filterSync.phase === "error" ? "alert" : "status"}
                aria-live="polite"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "4px 8px",
                  borderRadius: 4,
                  fontSize: 12,
                  lineHeight: 1.35,
                  color: filterSync.phase === "error" ? "#ffd2cc" : "#d8d5c2",
                  background:
                    filterSync.phase === "error"
                      ? "rgba(74, 24, 20, 0.9)"
                      : "rgba(24, 24, 20, 0.85)",
                  border:
                    filterSync.phase === "error"
                      ? "1px solid rgba(232, 106, 94, 0.65)"
                      : "1px solid rgba(90, 92, 74, 0.55)",
                }}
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
                    onClick={() => void retryAccountMapFilters()}
                    style={{
                      flex: "none",
                      border: "1px solid rgba(232, 106, 94, 0.75)",
                      background: "transparent",
                      color: "#ffe4e0",
                      borderRadius: 3,
                      padding: "1px 6px",
                      fontSize: 12,
                      cursor: "pointer",
                    }}
                  >
                    重试
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {mapFullscreenEnabled() && !hideCornerFullscreen ? (
          <div className={styles.meta}>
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
          </div>
        ) : null}
        {!interactive && raster ? (
          <div className={styles.note}>平面图，坐标标记仅互动图层可用。</div>
        ) : null}
      </div>
    </TarkovMapFullscreenRootContext.Provider>
  );
}
