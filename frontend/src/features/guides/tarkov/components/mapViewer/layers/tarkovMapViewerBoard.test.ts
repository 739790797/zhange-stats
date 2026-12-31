// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import L from "leaflet";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findInteractiveMap, floorLabel } from "@/features/guides/tarkov/model/tarkovMapImages";
import {
  DEFAULT_TARKOV_MAP_VIEWER_PREFS,
  overlayFlagsForMode,
} from "@/features/guides/tarkov/model/tarkovMapViewerPrefs";
import { RAID_ROOM_OTHER_FLOOR_OPACITY } from "@/features/guides/tarkov/model/tarkovRaidRooms";
import { TarkovRaidRoomLiveMap } from "../../TarkovRaidRoomLiveMap";
import { TarkovMapFilterPanel } from "../TarkovMapFilterPanel";
import type { MapRuntime } from "../runtime";
import { resolveEffectiveFloorForStyle, resolveTempStyleForFloor } from "./base";
import {
  addBoardMarks,
  clearLinePreview,
  createStrokeGestureController,
  lineAnchorCancelReason,
  parkLocalStroke,
  renderLinePreviewRubberBand,
  renderLinePreviewStart,
  renderLocalDraft,
  resolveLineAnchorClick,
} from "./board";
import { collectBossMarkers } from "./markers";

function makeRuntime(): MapRuntime {
  return {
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
}

vi.mock("../../TarkovMapViewer", () => ({
  TarkovMapViewer: () => null,
}));

vi.mock("@/features/guides/tarkov/hooks/useTarkovLiveWatch", () => ({
  useTarkovLastLogMapId: () => "streets",
  useTarkovLastLogPhase: () => ({ kind: "raid_started", mapId: "streets" }),
  useTarkovScreenshotFix: () => ({
    x: 12.5,
    y: 1.5,
    z: 34.5,
    yaw: 90,
    fileName: "2026-12-30[10-00]_private.png",
    lastModified: 1700000000000,
  }),
}));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("RF-072 floor radio buttons constrained by current basemap style", () => {
  function renderPanel(mapSlug: string, style: "svg" | "tile", floor: string) {
    const interactive = findInteractiveMap(mapSlug)!;
    const floors = interactive.layers?.filter((l) => l.svgLayer || l.tilePath) ?? [];
    const prefs = { ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, style, filterPanelOpen: true };
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => {
      root.render(
        createElement(TarkovMapFilterPanel, {
          interactive,
          canSvg: Boolean(interactive.svgPath),
          canTile: Boolean(interactive.tilePath),
          floors,
          style,
          floor,
          overlayMode: "all",
          layerChrome: "full",
          prefs,
          overlay: overlayFlagsForMode(prefs, "all"),
          updatePrefs: vi.fn(),
          extractKindOptions: [],
          bosses: [],
          spawns: [],
          locks: [],
          hazards: [],
          switches: [],
          stationaryWeapons: [],
          btrStops: [],
          placeLabelsCount: 0,
          lootContainers: [],
          lootLoose: [],
          lootFetching: false,
          lootIsError: false,
          lootError: null,
          onLootRetry: vi.fn(),
          hasQuestFilters: false,
          questTree: false,
          questPeople: [],
          questPersonOff: new Set<string>(),
          onQuestPersonOffChange: vi.fn(),
        }),
      );
    });
    const getFloorInput = (labelText: string) => {
      const labels = [...host.querySelectorAll("label")];
      const match = labels.find((el) => el.textContent?.includes(labelText));
      return match?.querySelector("input[type='radio']") as HTMLInputElement | null;
    };
    const cleanup = () => act(() => root.unmount());
    return { host, getFloorInput, cleanup };
  }

  it("disables customs 4th Floor in svg mode (tile-only layer) and enables it in tile mode", () => {
    const svgView = renderPanel("customs", "svg", "");
    const fourthSvg = svgView.getFloorInput(floorLabel("4th Floor"));
    expect(fourthSvg).not.toBeNull();
    expect(fourthSvg?.disabled).toBe(true);
    svgView.cleanup();

    const tileView = renderPanel("customs", "tile", "");
    const fourthTile = tileView.getFloorInput(floorLabel("4th Floor"));
    expect(fourthTile).not.toBeNull();
    expect(fourthTile?.disabled).toBe(false);
    tileView.cleanup();
  });

  it("disables interchange 2nd/3rd Floor in tile mode (svg-only layers)", () => {
    const tileView = renderPanel("interchange", "tile", "");
    expect(tileView.getFloorInput(floorLabel("2nd Floor"))?.disabled).toBe(true);
    expect(tileView.getFloorInput(floorLabel("3rd Floor"))?.disabled).toBe(true);
    tileView.cleanup();
  });

  it("disables reserve 2nd-5th in svg mode while keeping Bunkers enabled", () => {
    const svgView = renderPanel("reserve", "svg", "");
    expect(svgView.getFloorInput(floorLabel("2nd Floor"))?.disabled).toBe(true);
    expect(svgView.getFloorInput(floorLabel("5th Floor"))?.disabled).toBe(true);
    expect(svgView.getFloorInput(floorLabel("Bunkers"))?.disabled).toBe(false);
    svgView.cleanup();
  });

  it("disables shoreline floors in tile mode (svg-only layers)", () => {
    const tileView = renderPanel("shoreline", "tile", "");
    expect(tileView.getFloorInput(floorLabel("2nd Floor"))?.disabled).toBe(true);
    expect(tileView.getFloorInput(floorLabel("3rd Floor"))?.disabled).toBe(true);
    expect(tileView.getFloorInput(floorLabel("Underground"))?.disabled).toBe(true);
    tileView.cleanup();
  });

  it("shows localized layerLabel ('医务室 (0)') as base floor for icebreaker", () => {
    const view = renderPanel("icebreaker", "tile", "");
    const baseRadio = view.getFloorInput("医务室 (0)");
    expect(baseRadio).not.toBeNull();
    expect(baseRadio?.checked).toBe(true);
    view.cleanup();
  });

  it("handles single-style maps and temporary style override without mutating prefs", () => {
    const customs = findInteractiveMap("customs")!;
    const customsFloors = customs.layers?.filter((l) => l.svgLayer || l.tilePath) ?? [];
    expect(resolveEffectiveFloorForStyle("4th Floor", "svg", customsFloors, true, true)).toBe("");
    expect(resolveTempStyleForFloor("svg", "4th Floor", customsFloors, true, true)).toBe("tile");
    expect(resolveTempStyleForFloor("tile", "4th Floor", customsFloors, true, true)).toBeNull();

    const streets = findInteractiveMap("streets-of-tarkov")!;
    const streetsFloors = streets.layers?.filter((l) => l.svgLayer || l.tilePath) ?? [];
    expect(Boolean(streets.svgPath)).toBe(true);
    expect(Boolean(streets.tilePath)).toBe(false);
    expect(resolveEffectiveFloorForStyle("2nd Floor", "svg", streetsFloors, true, false)).toBe(
      "2nd Floor",
    );
    expect(resolveTempStyleForFloor("svg", "2nd Floor", streetsFloors, true, false)).toBeNull();

    const lab = findInteractiveMap("the-lab")!;
    const labFloors = lab.layers?.filter((l) => l.svgLayer || l.tilePath) ?? [];
    expect(Boolean(lab.svgPath)).toBe(false);
    expect(Boolean(lab.tilePath)).toBe(true);
    expect(resolveEffectiveFloorForStyle("Second Level", "tile", labFloors, false, true)).toBe(
      "Second Level",
    );
    expect(resolveTempStyleForFloor("tile", "Second Level", labFloors, false, true)).toBeNull();
  });
});

describe("RF-075 active pointer stroke gesture controller", () => {
  it("commits once only for active pointerup and never commits on cancel/blur/multi-touch/mismatch", () => {
    const gesture = createStrokeGestureController(0.7);

    // Normal single-pointer stroke commits once
    expect(gesture.down(1, { x: 0, z: 0 }, "2nd Floor")).toBe(true);
    expect(gesture.move(1, { x: 2, z: 0 })).toHaveLength(2);
    expect(gesture.move(99, { x: 9, z: 9 })).toBeNull();
    expect(gesture.up(99)).toBeNull();
    const committed = gesture.up(1);
    expect(committed).toEqual({
      floor: "2nd Floor",
      points: [
        { x: 0, z: 0 },
        { x: 2, z: 0 },
      ],
    });
    expect(gesture.up(1)).toBeNull();

    // pointercancel / lostpointercapture -> zero commit, idempotent cleanup
    expect(gesture.down(2, { x: 1, z: 1 }, "")).toBe(true);
    expect(gesture.cancel(99)).toBe(false);
    expect(gesture.isActive()).toBe(true);
    expect(gesture.cancel(2)).toBe(true);
    expect(gesture.cancel(2)).toBe(false);
    expect(gesture.up(2)).toBeNull();

    // Second pointer down cancels active stroke
    expect(gesture.down(3, { x: 1, z: 1 }, "")).toBe(true);
    expect(gesture.down(4, { x: 5, z: 5 }, "")).toBe(false);
    expect(gesture.isActive()).toBe(false);
    expect(gesture.up(3)).toBeNull();
    expect(gesture.up(4)).toBeNull();

    // Blur cancels active stroke
    expect(gesture.down(5, { x: 1, z: 1 }, "")).toBe(true);
    expect(gesture.blur()).toBe(true);
    expect(gesture.blur()).toBe(false);
    expect(gesture.up(5)).toBeNull();
  });
});

describe("RF-077 line start anchor bound to (mapKey, floor)", () => {
  it("cancels on floor or map change and commits consecutive lines on same (map, floor)", () => {
    const start = resolveLineAnchorClick(null, {
      mapKey: "customs",
      floor: "2nd Floor",
      x: 1,
      z: 2,
    });
    expect(start).toEqual({
      action: "start",
      next: { mapKey: "customs", floor: "2nd Floor", x: 1, z: 2 },
      reason: null,
    });

    // Floor change detected eagerly
    expect(lineAnchorCancelReason(start.next, "customs", "")).toBe("floor");
    expect(lineAnchorCancelReason(start.next, "shoreline", "2nd Floor")).toBe("map");
    expect(lineAnchorCancelReason(start.next, "customs", "2nd Floor")).toBeNull();

    // Defensive click check prevents cross-floor / cross-map commit
    expect(
      resolveLineAnchorClick(start.next, { mapKey: "customs", floor: "", x: 9, z: 9 }),
    ).toEqual({ action: "cancelled", next: null, reason: "floor" });
    expect(
      resolveLineAnchorClick(start.next, { mapKey: "shoreline", floor: "2nd Floor", x: 9, z: 9 }),
    ).toEqual({ action: "cancelled", next: null, reason: "map" });

    // Valid second click on same (map, floor) commits using start floor
    const done = resolveLineAnchorClick(start.next, {
      mapKey: "customs",
      floor: "2nd Floor",
      x: 5,
      z: 6,
    });
    expect(done).toEqual({
      action: "commit",
      next: null,
      mark: { floor: "2nd Floor", x: 1, z: 2, x2: 5, z2: 6 },
      reason: null,
    });

    // Consecutive line starts cleanly
    const second = resolveLineAnchorClick(done.next, {
      mapKey: "customs",
      floor: "",
      x: 10,
      z: 10,
    });
    expect(second.action).toBe("start");
  });
});

describe("RF-076 local draft removal clears runtime.live LayerGroup", () => {
  it("removes draft polyline from runtime.live across 50 draw+cancel cycles", () => {
    const runtime = makeRuntime();
    for (let i = 0; i < 50; i += 1) {
      renderLocalDraft(
        runtime,
        [
          { x: i, z: 0 },
          { x: i + 10, z: 5 },
        ],
        "#e8c36a",
      );
      expect(runtime.live.getLayers()).toHaveLength(1);
      renderLocalDraft(runtime, [], "#e8c36a");
      expect(runtime.live.getLayers()).toHaveLength(0);
      expect(runtime.localStroke).toBeUndefined();
    }
  });

  it("does not remove a stroke already handed over to runtime.mine", () => {
    const runtime = makeRuntime();
    const pts = [
      { x: 1, z: 1 },
      { x: 5, z: 5 },
    ];
    renderLocalDraft(runtime, pts, "#e8c36a");
    parkLocalStroke(runtime, pts, "#e8c36a", "2nd Floor");
    expect(runtime.live.getLayers()).toHaveLength(0);
    expect(runtime.mine.getLayers()).toHaveLength(1);

    renderLocalDraft(runtime, [], "#e8c36a");
    expect(runtime.mine.getLayers()).toHaveLength(1);
  });
});

describe("RF-078 mineKeys strokes reconcile floor dimming, interactivity, and tooltip", () => {
  it("updates style and interactivity for own confirmed strokes", () => {
    const runtime = makeRuntime();
    const pts = [
      { x: 10, z: 10 },
      { x: 20, z: 20 },
    ];
    parkLocalStroke(runtime, pts, "#33aa55", "2nd Floor");
    const serverMark = {
      id: 42,
      kind: "stroke",
      floor: "2nd Floor",
      x: 10,
      z: 10,
      x2: 20,
      z2: 20,
      points: [
        [10, 10],
        [20, 20],
      ],
      author_user_id: 7,
      author_display_name: "Alice",
    };

    // Confirmed on a different floor: must dim to other-floor opacity
    addBoardMarks(runtime, [serverMark], "", false, false);
    const key = [...runtime.strokeLayers.keys()][0]!;
    const otherFloorLayer = runtime.strokeLayers.get(key) as L.Polyline;
    expect(otherFloorLayer.options.opacity).toBe(RAID_ROOM_OTHER_FLOOR_OPACITY);

    // Back on same floor with erase mode ON: must become interactive
    const onErase = vi.fn();
    addBoardMarks(runtime, [serverMark], "2nd Floor", true, false, onErase);
    const eraseLayer = runtime.strokeLayers.get(key) as L.Polyline;
    expect(eraseLayer.options.opacity).toBe(1);
    expect(eraseLayer.options.interactive).toBe(true);
    expect(eraseLayer.getTooltip()).toBeTruthy();

    // Unconfirmed negative ID stays non-interactive even when eraseMode is true
    const tempPts = [
      { x: 30, z: 30 },
      { x: 40, z: 40 },
    ];
    parkLocalStroke(runtime, tempPts, "#33aa55", "2nd Floor");
    parkLocalStroke(runtime, tempPts, "#33aa55", "2nd Floor");
    expect(runtime.mine.getLayers()).toHaveLength(2);
    addBoardMarks(
      runtime,
      [
        serverMark,
        {
          id: -5,
          kind: "stroke",
          floor: "2nd Floor",
          x: 30,
          z: 30,
          x2: 40,
          z2: 40,
          points: [
            [30, 30],
            [40, 40],
          ],
          author_user_id: 7,
        },
      ],
      "",
      true,
      false,
      onErase,
    );
    const tempKey = [...runtime.strokeLayers.keys()].find((k) => k !== key)!;
    const tempLayer = runtime.strokeLayers.get(tempKey) as L.Polyline;
    expect(tempLayer.options.opacity).toBe(RAID_ROOM_OTHER_FLOOR_OPACITY);
    expect(tempLayer.options.interactive).toBe(false);
  });
});

describe("RF-079 pin CircleMarker recomputes style and radius on floor change", () => {
  it("updates opacity, fillOpacity, and radius when switching floors and eraseMode", () => {
    const runtime = makeRuntime();
    const pin = {
      id: 99,
      kind: "pin",
      floor: "2nd Floor",
      x: 30,
      z: 40,
      author_user_id: 3,
      author_display_name: "Bob",
    };

    addBoardMarks(runtime, [pin], "2nd Floor", false, false);
    const key = [...runtime.strokeLayers.keys()][0]!;
    const layer = runtime.strokeLayers.get(key) as L.CircleMarker;
    expect(layer).toBeInstanceOf(L.CircleMarker);
    expect(layer.options.opacity).toBe(1);
    expect(layer.options.fillOpacity).toBe(1);
    expect(layer.getRadius()).toBe(7);

    // Switch to another floor: must reuse instance and dim/shrink
    addBoardMarks(runtime, [pin], "", false, false);
    expect(runtime.strokeLayers.get(key)).toBe(layer);
    expect(layer.options.opacity).toBe(RAID_ROOM_OTHER_FLOOR_OPACITY);
    expect(layer.options.fillOpacity).toBe(RAID_ROOM_OTHER_FLOOR_OPACITY);
    expect(layer.getRadius()).toBe(5);

    // Back to same floor: must restore
    addBoardMarks(runtime, [pin], "2nd Floor", false, false);
    expect(runtime.strokeLayers.get(key)).toBe(layer);
    expect(layer.options.opacity).toBe(1);
    expect(layer.options.fillOpacity).toBe(1);
    expect(layer.getRadius()).toBe(7);

    // Toggle erase mode: must grow to interactive radius
    addBoardMarks(runtime, [pin], "2nd Floor", true, false, vi.fn());
    const erasePin = runtime.strokeLayers.get(key) as L.CircleMarker;
    expect(erasePin.options.interactive).toBe(true);
    expect(erasePin.getRadius()).toBe(10);
  });

  it("keeps same-coord pins from multiple teammates distinct and renders line rubber-band preview", () => {
    const runtime = makeRuntime();
    addBoardMarks(
      runtime,
      [
        {
          id: 101,
          kind: "pin",
          floor: "",
          x: 50,
          z: 60,
          author_user_id: 1,
          author_display_name: "甲",
          label: "架枪点",
          color: "#ef4444",
        },
        {
          id: 102,
          kind: "pin",
          floor: "",
          x: 50,
          z: 60,
          author_user_id: 2,
          author_display_name: "乙",
        },
      ],
      "",
      false,
      false,
    );
    expect(runtime.strokeLayers.size).toBe(2);
    const layers = [...runtime.strokeLayers.values()] as L.CircleMarker[];
    expect(layers[0]?.options.fillColor).toBe("#ef4444");

    renderLinePreviewStart(runtime, { x: 1, z: 2 }, "#38bdf8");
    expect(runtime.linePreviewStart).toBeDefined();
    expect(runtime.live.getLayers()).toHaveLength(1);

    renderLinePreviewRubberBand(runtime, { x: 1, z: 2 }, { x: 10, z: 12 }, "#38bdf8");
    expect(runtime.linePreviewDash).toBeDefined();
    expect(runtime.live.getLayers()).toHaveLength(2);

    clearLinePreview(runtime);
    expect(runtime.linePreviewStart).toBeUndefined();
    expect(runtime.linePreviewDash).toBeUndefined();
    expect(runtime.live.getLayers()).toHaveLength(0);
  });

  it("aborts pin drag cleanly on window blur or layer removal without leaking listeners or sticking guard", () => {
    const makeMockMap = () => {
      const EventedMap = L.Evented.extend({});
      return new (EventedMap as unknown as { new (): L.Evented })() as unknown as L.Map;
    };

    const runAbortScenario = (abortWith: "blur" | "remove") => {
      const runtime = makeRuntime();
      const mockMap = makeMockMap();
      runtime.map = mockMap;
      const guard = { current: false };
      const onPinMove = vi.fn();
      const pin = {
        id: 201,
        kind: "pin",
        floor: "",
        x: 30,
        z: 40,
        author_user_id: 1,
      };
      addBoardMarks(runtime, [pin], "", false, false, undefined, undefined, guard, undefined, {
        dragPin: true,
        onPinMove,
      });
      const layer = [...runtime.strokeLayers.values()][0] as L.CircleMarker;
      const startLl = layer.getLatLng();

      layer.fire("mousedown", {
        originalEvent: new MouseEvent("mousedown", { button: 0 }),
        containerPoint: L.point(10, 10),
        latlng: startLl,
      });
      (mockMap as unknown as L.Evented).fire("mousemove", {
        containerPoint: L.point(25, 25),
        latlng: L.latLng(55, 65),
      });
      expect(guard.current).toBe(true);
      expect(layer.getLatLng().lat).toBe(55);

      if (abortWith === "blur") {
        window.dispatchEvent(new Event("blur"));
      } else {
        layer.fire("remove");
      }

      // 中断后立即释放 guard、不提交位置、恢复原位且解绑 mousemove
      expect(guard.current).toBe(false);
      expect(onPinMove).not.toHaveBeenCalled();
      expect(layer.getLatLng().lat).toBe(startLl.lat);
      expect(layer.getLatLng().lng).toBe(startLl.lng);

      (mockMap as unknown as L.Evented).fire("mousemove", {
        containerPoint: L.point(80, 80),
        latlng: L.latLng(99, 99),
      });
      expect(guard.current).toBe(false);
      expect(layer.getLatLng().lat).toBe(startLl.lat);

      window.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
      expect(onPinMove).not.toHaveBeenCalled();
    };

    runAbortScenario("blur");
    runAbortScenario("remove");

    // 正常拖拽后 mouseup 应提交并经 setTimeout(0) 释放 guard
    vi.useFakeTimers();
    try {
      const runtime = makeRuntime();
      const mockMap = makeMockMap();
      runtime.map = mockMap;
      const guard = { current: false };
      const onPinMove = vi.fn();
      addBoardMarks(
        runtime,
        [{ id: 202, kind: "pin", floor: "", x: 10, z: 20, author_user_id: 1 }],
        "",
        false,
        false,
        undefined,
        undefined,
        guard,
        undefined,
        { dragPin: true, onPinMove },
      );
      const layer = [...runtime.strokeLayers.values()][0] as L.CircleMarker;
      layer.fire("mousedown", {
        originalEvent: new MouseEvent("mousedown", { button: 0 }),
        containerPoint: L.point(0, 0),
        latlng: layer.getLatLng(),
      });
      (mockMap as unknown as L.Evented).fire("mousemove", {
        containerPoint: L.point(20, 20),
        latlng: L.latLng(77, 88),
      });
      expect(guard.current).toBe(true);
      window.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
      expect(onPinMove).toHaveBeenCalledWith({ id: 202, x: 88, z: 77 });
      expect(guard.current).toBe(true);
      vi.runAllTimers();
      expect(guard.current).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("RF-074 client RaidRoomFixRelay omits screenshot file_name", () => {
  it("sends numeric coordinates and map_id without file_name over WebSocket", () => {
    const send = vi.fn();
    const ws = { readyState: WebSocket.OPEN, send } as unknown as WebSocket;
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => {
      root.render(
        createElement(TarkovRaidRoomLiveMap, {
          publicId: "rf074room",
          mapId: "streets",
          questOverlays: [],
          focusRequest: null,
          highlightTaskId: "",
          suppressLocalFix: false,
          authorUserId: 1,
          canEdit: true,
          wsRef: { current: ws },
          wsGen: 1,
          onQuestLabelClick: vi.fn(),
          questParticipantsByTask: new Map(),
        }),
      );
    });
    expect(send).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(send.mock.calls[0]?.[0] ?? "{}"));
    expect(payload).toEqual({
      event: "player_fix",
      x: 12.5,
      y: 1.5,
      z: 34.5,
      yaw: 90,
      map_id: "streets",
    });
    expect("file_name" in payload).toBe(false);
    act(() => root.unmount());
  });
});

describe("collectBossMarkers", () => {
  it("deduplicates switch names and hides raw 40-hex hashes and autoId keys", () => {
    const markers = collectBossMarkers(
      [
        {
          id: "PmcBot",
          slug: "raider",
          name: "掠夺者",
          kind: "elite",
          spawn_chance: 50,
          locations: [{ name: "Bunker", chance: 1, positions: [{ x: 1, y: 0, z: 2 }] }],
          switches: [
            {
              id: "cbd8f56af5db8a61af31a025066c370773c732f7",
              name: "cbd8f56af5db8a61af31a025066c370773c732f7",
            },
            { id: "2c4a9ff1d031afefbd0965b189f58e3834cdb367", name: "D-2 Power Switch" },
            { id: "9cad024bc31223f02f7296c3cb1834c5f6fa2fe2", name: "D-2 Power Switch" },
          ],
          spawn_triggers: ["autoId_00000_D2_LEVER", "拉闸触发", "拉闸触发"],
        } as Parameters<typeof collectBossMarkers>[0][number],
      ],
      "all",
      { minY: -10, maxY: 10, bands: [] } as unknown as Parameters<typeof collectBossMarkers>[2],
    );
    expect(markers).toHaveLength(1);
    const tip = markers[0]?.tooltipHtml || "";
    expect(tip).toContain("触发开关：");
    expect(tip.match(/D-2 Power Switch/g)).toHaveLength(1);
    expect(tip).toContain('data-tarkov-poi-kind="switch"');
    expect(tip).toContain('data-tarkov-poi-id="2c4a9ff1d031afefbd0965b189f58e3834cdb367"');
    expect(tip).toContain('data-tarkov-boss-slug="raider"');
    expect(tip).not.toContain("cbd8f56af5db8a61af31a025066c370773c732f7");
    expect(tip).not.toContain("autoId_00000_D2_LEVER");
  });
});
