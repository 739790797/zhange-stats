import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  TarkovMapViewer,
  type TarkovMapFocusRequest,
} from "@/features/guides/tarkov/components/TarkovMapViewer";
import {
  colorForUserId,
  type RaidPrepObjectiveDoneLike,
  type RaidPrepSkipMap,
  type TarkovRaidPrepOverlay,
} from "@/features/guides/tarkov/model/tarkovRaidPrep";
import {
  useTarkovLastLogMapId,
  useTarkovLastLogPhase,
  useTarkovScreenshotFix,
} from "@/features/guides/tarkov/hooks/useTarkovLiveWatch";
import { useRaidRoomLiveStore } from "@/features/guides/tarkov/providers/tarkovRaidRoomLiveStore";
import { samePlayerMarks } from "@/features/guides/tarkov/model/tarkovStableValues";
import { useStableValue } from "@/features/guides/tarkov/hooks/useStableValue";
import type { TarkovLockKeyMode } from "@/features/guides/tarkov/model/tarkovMapMarkers";
import {
  PLAYER_FIX_PULSE_MS,
  PULSE_DEMO_BOTS,
  PULSE_DEMO_SWITCH_USER_ID,
  buildPlayerFixPulseLines,
  pulseDemoBotMapId,
  collectPlayerFixMarks,
  detectPlayerFixPulseUpdaters,
  draftIsFresh,
  isPulseDemoSession,
  nextPulseDemoBotIndex,
  nextPulseDemoWaitMs,
  playerFixPulseLinesEqual,
  playerFixVisibleOnView,
  raidRoomMemberActivity,
  pulseDemoFixAt,
  replacePlayerFixPulseLines,
  retainPlayerFixPulseLines,
  shouldSuppressLocalPlayerFix,
  simplifyStroke,
  type RaidRoomKeyBringLike,
  type RaidRoomMarkLike,
  type RaidRoomPlayerFixPulseLine,
  type StrokePoint,
  type TarkovMapDrawMode,
  type TarkovMapPlayerMark,
} from "@/features/guides/tarkov/model/tarkovRaidRooms";
import type { RaidPrepMapParticipant } from "@/features/guides/tarkov/model/tarkovRaidPrep";
import type {
  TarkovMapBoss,
  TarkovMapBtrStop,
  TarkovMapExtract,
  TarkovMapHazard,
  TarkovMapLock,
  TarkovMapLootContainer,
  TarkovMapLootLoose,
  TarkovMapLootLooseCategory,
  TarkovMapPadlock,
  TarkovMapPlace,
  TarkovMapSpawn,
  TarkovMapStationaryWeapon,
  TarkovMapSwitch,
} from "@/features/guides/tarkov/api/guidesApi";
import { type ReactNode, type RefObject } from "react";
import {
  normalizeRaidPrepMapId,
  raidPrepMapsEquivalent,
} from "@/features/guides/tarkov/model/tarkovRaidPrep";

type MemberLike = {
  user_id: number;
  display_name: string;
};

const NO_MARKS = Object.freeze([]) as never[];
const NO_MEMBERS: readonly MemberLike[] = Object.freeze([]);

export type TarkovRaidRoomLiveMapProps = {
  publicId: string;
  mapId: string;
  parentSlug?: string;
  extracts?: TarkovMapExtract[];
  bosses?: TarkovMapBoss[];
  spawns?: TarkovMapSpawn[];
  locks?: TarkovMapLock[];
  padlocks?: TarkovMapPadlock[];
  hazards?: TarkovMapHazard[];
  switches?: TarkovMapSwitch[];
  stationaryWeapons?: TarkovMapStationaryWeapon[];
  btrStops?: TarkovMapBtrStop[];
  lootContainers?: TarkovMapLootContainer[];
  lootLoose?: TarkovMapLootLoose[];
  lootLooseCategories?: TarkovMapLootLooseCategory[];
  places?: TarkovMapPlace[];
  onFloorChange?: (floor: string) => void;
  questOverlays: TarkovRaidPrepOverlay[];
  questObjectiveDones?: readonly RaidPrepObjectiveDoneLike[] | null;
  questSkippedByTask?: RaidPrepSkipMap;
  focusRequest: TarkovMapFocusRequest | null;
  highlightTaskId: string;
  boardMarks?: RaidRoomMarkLike[];
  suppressLocalFix: boolean;
  authorUserId: number;
  authorDisplayName?: string;
  drawColor?: string;
  drawMode?: TarkovMapDrawMode;
  canEdit?: boolean;
  members?: readonly MemberLike[];
  wsRef?: RefObject<WebSocket | null>;
  wsGen?: number;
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
  canDragTextMark?: (mark: { id: number; author_user_id: number }) => boolean;
  onEraseMark?: (markId: number) => void;
  onQuestLabelClick: (taskId: string) => void;
  onQuestCompleteObjective?: (taskId: string, objectiveId: string) => void;
  questParticipantsByTask: ReadonlyMap<string, readonly RaidPrepMapParticipant[]>;
  topRight?: ReactNode;
  topLeft?: ReactNode;
  toolbar?: ReactNode;
  showSidebars?: boolean;
  memberPhases?: ReadonlyMap<number, { kind?: string | null; online?: boolean }>;
  /** 测试房：假人丙换图的拍数，0 起每拍一张图。 */
  pulseDemoHop?: number;
  lockKeyMode?: TarkovLockKeyMode;
  lockKeyOwns?: readonly RaidRoomKeyBringLike[] | null;
  lockKeyBrings?: readonly RaidRoomKeyBringLike[] | null;
  questPeopleStartOn?: "self" | "all";
};

function RaidRoomFixRelay({
  canEdit,
  mapId,
  wsRef,
  wsGen,
}: {
  canEdit: boolean;
  mapId: string;
  wsRef: RefObject<WebSocket | null>;
  wsGen: number;
}) {
  const fix = useTarkovScreenshotFix();
  const lastLogMapId = useTarkovLastLogMapId();
  const lastLogPhase = useTarkovLastLogPhase();
  const lastSentRef = useRef("");

  useEffect(() => {
    lastSentRef.current = "";
  }, [wsGen]);

  useEffect(() => {
    const ws = wsRef.current;
    if (!canEdit || !fix || !ws || ws.readyState !== WebSocket.OPEN) return;
    if (raidRoomMemberActivity({ online: true, kind: lastLogPhase?.kind }) !== "in_raid") {
      return;
    }
    const logMap = normalizeRaidPrepMapId(lastLogPhase?.mapId || lastLogMapId || "");
    if (!logMap) return;
    if (
      shouldSuppressLocalPlayerFix({
        viewMapId: mapId,
        logMapId: logMap,
        phaseKind: lastLogPhase?.kind,
      })
    ) {
      return;
    }
    const sig = `${fix.fileName}:${fix.lastModified}:${logMap}:${wsGen}`;
    if (lastSentRef.current === sig) return;
    lastSentRef.current = sig;
    ws.send(
      JSON.stringify({
        event: "player_fix",
        x: fix.x,
        y: fix.y,
        z: fix.z,
        yaw: fix.yaw,
        map_id: logMap,
      }),
    );
  }, [canEdit, fix, lastLogMapId, lastLogPhase, mapId, wsGen, wsRef]);

  return null;
}

export function TarkovRaidRoomLiveMap({
  publicId,
  mapId,
  parentSlug,
  extracts,
  bosses,
  spawns,
  locks,
  padlocks,
  hazards,
  switches,
  stationaryWeapons,
  btrStops,
  lootContainers,
  lootLoose,
  lootLooseCategories,
  places,
  onFloorChange,
  questOverlays,
  questObjectiveDones,
  questSkippedByTask,
  focusRequest,
  highlightTaskId,
  boardMarks = NO_MARKS,
  suppressLocalFix,
  authorUserId,
  authorDisplayName = "",
  drawColor,
  drawMode = "pan",
  canEdit = false,
  members = NO_MEMBERS,
  wsRef,
  wsGen = 0,
  onStroke,
  onPin,
  onLine,
  onText,
  onTextMove,
  onPinMove,
  onMarkEdit,
  canDragTextMark,
  onEraseMark,
  onQuestLabelClick,
  onQuestCompleteObjective,
  questParticipantsByTask,
  topRight,
  topLeft,
  toolbar,
  showSidebars = true,
  memberPhases,
  pulseDemoHop = 0,
  lockKeyMode = "party",
  lockKeyOwns,
  lockKeyBrings,
  questPeopleStartOn = "self",
}: TarkovRaidRoomLiveMapProps) {
  const drafts = useRaidRoomLiveStore((state) => state.drafts);
  const fixes = useRaidRoomLiveStore((state) => state.fixes);
  const shotFix = useTarkovScreenshotFix();
  const lastLogMapId = useTarkovLastLogMapId();
  const lastLogPhase = useTarkovLastLogPhase();
  const [pulseLines, setPulseLines] = useState<RaidRoomPlayerFixPulseLine[]>([]);
  const pulseSeenRef = useRef<Map<number, string> | null>(null);
  const pulsePrimedRef = useRef(false);
  const pulseDemoHopRef = useRef(pulseDemoHop);
  pulseDemoHopRef.current = pulseDemoHop;

  useEffect(() => {
    useRaidRoomLiveStore.getState().bind(publicId);
  }, [publicId]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const store = useRaidRoomLiveStore.getState();
      store.pruneFixes();
      store.pruneDrafts();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!import.meta.env.DEV || !isPulseDemoSession(publicId)) {
      return undefined;
    }
    const store = useRaidRoomLiveStore.getState();
    store.bind(publicId);
    const moving = PULSE_DEMO_BOTS.filter((bot) => bot.kind === "raid_started");
    const steps = moving.map(() => 0);
    for (const bot of moving) {
      const fix = pulseDemoFixAt({
        userId: bot.userId,
        step: 0,
        mapId: pulseDemoBotMapId(bot.userId, pulseDemoHopRef.current),
      });
      if (fix) store.upsertFix(fix);
    }
    let lastIndex = -1;
    let timer = 0;
    const tick = () => {
      const index = nextPulseDemoBotIndex(lastIndex, moving.length);
      lastIndex = index;
      steps[index] = (steps[index] || 0) + 1;
      const bot = moving[index];
      if (bot) {
        const fix = pulseDemoFixAt({
          userId: bot.userId,
          step: steps[index]!,
          mapId: pulseDemoBotMapId(bot.userId, pulseDemoHopRef.current),
        });
        if (fix) store.upsertFix(fix);
      }
      timer = window.setTimeout(tick, nextPulseDemoWaitMs());
    };
    timer = window.setTimeout(tick, nextPulseDemoWaitMs());
    return () => window.clearTimeout(timer);
  }, [publicId]);

  useEffect(() => {
    if (!import.meta.env.DEV || !isPulseDemoSession(publicId)) return;
    const store = useRaidRoomLiveStore.getState();
    const mapId = pulseDemoBotMapId(PULSE_DEMO_SWITCH_USER_ID, pulseDemoHop);
    const current = store.fixes.find((row) => row.userId === PULSE_DEMO_SWITCH_USER_ID);
    if (current) {
      if (current.mapId === mapId) return;
      store.upsertFix({ ...current, mapId, at: Date.now() });
      return;
    }
    const fix = pulseDemoFixAt({
      userId: PULSE_DEMO_SWITCH_USER_ID,
      step: 0,
      mapId,
    });
    if (fix) store.upsertFix(fix);
  }, [publicId, pulseDemoHop]);

  const selfName = useMemo(() => {
    const fromProp = (authorDisplayName || "").trim();
    if (fromProp) return fromProp;
    const fromMembers = members.find((row) => row.user_id === authorUserId);
    return (fromMembers?.display_name || "").trim();
  }, [authorDisplayName, authorUserId, members]);
  // 每帧重建的数组会让 TarkovMapViewer 的玩家标记 effect（内含 setIcon）整轮重跑。
  const remotePlayerMarks = useStableValue(
    useMemo<TarkovMapPlayerMark[]>(() => {
      const names = new Map<number, string>();
      for (const row of members) {
        names.set(row.user_id, row.display_name);
      }
      return fixes
        .filter((row) => {
          const person = memberPhases?.get(row.userId);
          return playerFixVisibleOnView({
            fixMapId: row.mapId,
            viewMapId: mapId,
            phaseKind: person?.kind,
            online: person?.online,
          });
        })
        .map((row) => ({
          key: `u:${row.userId}:${row.at}`,
          userId: row.userId,
          name: (row.userId === authorUserId ? selfName : "") || names.get(row.userId) || "",
          color: colorForUserId(row.userId),
          x: row.x,
          y: row.y,
          z: row.z,
          yaw: row.yaw,
          self: row.userId === authorUserId,
        }));
    }, [authorUserId, fixes, mapId, memberPhases, members, selfName]),
    samePlayerMarks,
  );

  const hideLocalPulseFix =
    suppressLocalFix ||
    raidRoomMemberActivity({ online: true, kind: lastLogPhase?.kind }) !== "in_raid" ||
    shouldSuppressLocalPlayerFix({
      viewMapId: mapId,
      logMapId: lastLogPhase?.mapId || lastLogMapId,
      phaseKind: lastLogPhase?.kind,
    });
  const localPlayerMark = useMemo<TarkovMapPlayerMark | null>(() => {
    if (hideLocalPulseFix || !shotFix || !authorUserId) return null;
    return {
      key: `self:${shotFix.fileName}:${shotFix.lastModified}`,
      userId: authorUserId,
      name: selfName,
      color: colorForUserId(authorUserId),
      x: shotFix.x,
      y: shotFix.y,
      z: shotFix.z,
      yaw: shotFix.yaw,
      self: true,
    };
  }, [authorUserId, hideLocalPulseFix, selfName, shotFix]);
  const displayedPlayerMarks = useMemo(
    () => collectPlayerFixMarks(remotePlayerMarks, localPlayerMark),
    [localPlayerMark, remotePlayerMarks],
  );
  const seatedUserIds = useMemo(() => {
    const ids = new Set<number>();
    for (const row of members) {
      if (row.user_id > 0) ids.add(row.user_id);
    }
    return ids;
  }, [members]);
  const seatedKey = [...seatedUserIds].sort((a, b) => a - b).join(",");
  const displayedMarksRef = useRef(displayedPlayerMarks);
  displayedMarksRef.current = displayedPlayerMarks;
  const seatedIdsRef = useRef(seatedUserIds);
  seatedIdsRef.current = seatedUserIds;

  useEffect(() => {
    pulseSeenRef.current = null;
    pulsePrimedRef.current = false;
    setPulseLines([]);
  }, [publicId, mapId]);

  useEffect(() => {
    const now = Date.now();
    const seated = seatedIdsRef.current;
    const seatedCount = seated.size;
    const locatedUserIds = new Set(
      displayedPlayerMarks.map((row) => row.userId).filter((id) => id > 0),
    );
    if (!pulsePrimedRef.current || pulseSeenRef.current?.size === 0) {
      pulsePrimedRef.current = true;
      pulseSeenRef.current = detectPlayerFixPulseUpdaters(null, displayedPlayerMarks).next;
      setPulseLines((prev) => {
        const nextLines = retainPlayerFixPulseLines(prev, {
          now,
          seatedCount,
          seatedUserIds: seated,
          locatedUserIds,
        });
        return playerFixPulseLinesEqual(prev, nextLines) ? prev : nextLines;
      });
      return;
    }
    const { updaterIds, next } = detectPlayerFixPulseUpdaters(
      pulseSeenRef.current,
      displayedPlayerMarks,
    );
    pulseSeenRef.current = next;
    setPulseLines((prev) => {
      let lines = retainPlayerFixPulseLines(prev, {
        now,
        seatedCount,
        seatedUserIds: seated,
        locatedUserIds,
      });
      for (const updaterId of updaterIds) {
        lines = replacePlayerFixPulseLines(
          lines,
          buildPlayerFixPulseLines({
            marks: displayedPlayerMarks,
            updaterId,
            viewerId: authorUserId,
            now,
            seatedCount,
          }),
          updaterId,
        );
      }
      return playerFixPulseLinesEqual(prev, lines) ? prev : lines;
    });
  }, [authorUserId, displayedPlayerMarks, mapId, publicId, seatedKey]);

  useEffect(() => {
    if (!pulseLines.length) return undefined;
    const now = Date.now();
    const until = Math.max(
      0,
      Math.min(...pulseLines.map((line) => line.bornAt + PLAYER_FIX_PULSE_MS - now)),
    );
    const timer = window.setTimeout(() => {
      const seated = seatedIdsRef.current;
      setPulseLines((prev) => {
        const nextLines = retainPlayerFixPulseLines(prev, {
          now: Date.now(),
          seatedCount: seated.size,
          seatedUserIds: seated,
          locatedUserIds: new Set(
            displayedMarksRef.current.map((row) => row.userId).filter((id) => id > 0),
          ),
        });
        return playerFixPulseLinesEqual(prev, nextLines) ? prev : nextLines;
      });
    }, until + 16);
    return () => window.clearTimeout(timer);
  }, [pulseLines]);

  const viewDrafts = useMemo(
    () =>
      drafts.filter(
        (row) =>
          Boolean(row.mapId) &&
          (!mapId || raidPrepMapsEquivalent(row.mapId || "", mapId)) &&
          draftIsFresh(row.updatedAt),
      ),
    [drafts, mapId],
  );

  const onDraftStroke = useCallback(
    (draft: { floor: string; points: StrokePoint[] } | null) => {
      const ws = wsRef?.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const compact = draft?.points?.length ? simplifyStroke(draft.points) : [];
      ws.send(
        JSON.stringify({
          event: "draw_draft",
          floor: draft?.floor || "",
          points: compact.map((point) => [point.x, point.z]),
        }),
      );
    },
    [wsRef],
  );

  return (
    <>
      {canEdit && wsRef ? (
        <RaidRoomFixRelay canEdit={canEdit} mapId={mapId} wsRef={wsRef} wsGen={wsGen} />
      ) : null}
      <TarkovMapViewer
        key={mapId}
        slug={mapId}
        parentSlug={parentSlug}
        extracts={extracts}
        bosses={bosses}
        spawns={spawns}
        locks={locks}
        padlocks={padlocks}
        hazards={hazards}
        switches={switches}
        stationaryWeapons={stationaryWeapons}
        btrStops={btrStops}
        lootContainers={lootContainers}
        lootLoose={lootLoose}
        lootLooseCategories={lootLooseCategories}
        places={places}
        onFloorChange={onFloorChange}
        questOverlays={questOverlays}
        questObjectiveDones={questObjectiveDones}
        questSkippedByTask={questSkippedByTask}
        focusRequest={focusRequest}
        highlightTaskId={highlightTaskId}
        boardMarks={boardMarks}
        remoteDrafts={viewDrafts}
        topLeft={topLeft}
        remotePlayerFixes={remotePlayerMarks}
        playerFixPulseLines={pulseLines}
        suppressLocalFix={suppressLocalFix}
        drawColor={drawColor || colorForUserId(authorUserId)}
        authorUserId={authorUserId}
        authorDisplayName={selfName}
        drawMode={drawMode}
        onStroke={onStroke}
        onPin={onPin}
        onLine={onLine}
        onText={onText}
        onTextMove={onTextMove}
        onPinMove={onPinMove}
        onMarkEdit={onMarkEdit}
        canDragTextMark={canDragTextMark}
        onDraftStroke={onDraftStroke}
        onEraseMark={onEraseMark}
        fill
        zoomControl={false}
        onQuestLabelClick={onQuestLabelClick}
        onQuestCompleteObjective={onQuestCompleteObjective}
        questParticipantsByTask={questParticipantsByTask}
        questPeopleStartOn={questPeopleStartOn}
        topRight={topRight}
        toolbar={toolbar}
        showSidebars={showSidebars}
        hideCornerFullscreen={Boolean(toolbar)}
        lockKeyMode={lockKeyMode}
        lockKeyOwns={lockKeyOwns}
        lockKeyBrings={lockKeyBrings}
      />
    </>
  );
}
