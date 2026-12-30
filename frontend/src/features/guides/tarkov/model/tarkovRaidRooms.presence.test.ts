import { describe, expect, it } from "vitest";
import { filterRaidPrepOverlaysForSelection } from "./tarkovRaidPrep";
import {
  applyRoomWsEvent,
  playerFixVisibleOnView,
  parseStrokePoints,
  type RaidRoomSnapshotLike,
  buildSoloRaidRoomDetail,
  soloRaidActor,
  SOLO_RAID_ROOM_PUBLIC_ID,
  dropPlayerFixesNotIn,
  raidRoomPickDockMapId,
  groupRaidRoomMapPresence,
  parsePlayerFixEvent,
  parsePlayerFixEvents,
  playerFixCameraTarget,
  playerFixFollowSig,
  playerFixMatchesRoomMap,
  shouldSuppressLocalPlayerFix,
  playerFixMarkerCaption,
  collectPlayerFixMarks,
  pruneStalePlayerFixes,
  upsertPlayerFix,
  colorForUserId,
  PULSE_DEMO_BOTS,
  PULSE_DEMO_MAP_ID,
  PULSE_DEMO_SELF_ID,
  PULSE_DEMO_TICK_MAX_MS,
  PULSE_DEMO_TICK_MIN_MS,
  isPulseDemoSession,
  nextPulseDemoBotIndex,
  nextPulseDemoWaitMs,
  pulseDemoBotMapId,
  pulseDemoChannel,
  pulseDemoFixAt,
  pulseDemoHopMapId,
  pulseDemoMembers,
  pulseDemoQuestPreview,
  PLAYER_FIX_PULSE_MS,
  buildPlayerFixPulseLines,
  detectPlayerFixPulseUpdaters,
  playerFixPulseCrossFloor,
  playerFixPulseLinesEqual,
  playerFixPulseOpacity,
  replacePlayerFixPulseLines,
  retainPlayerFixPulseLines,
} from "./tarkovRaidRooms";

describe("raid room player fixes and pulse", () => {
  it("parses and prunes shared screenshot positions", () => {
    const parsed = parsePlayerFixEvent(
      {
        user_id: 12,
        x: 175.3,
        y: 1.37,
        z: 150.68,
        yaw: -12.4,
        map_id: "streets-of-tarkov",
        file_name: "shot.png",
      },
      1000,
    );
    expect(parsed).toMatchObject({
      userId: 12,
      x: 175.3,
      y: 1.37,
      z: 150.68,
      yaw: -12.4,
      mapId: "streets-of-tarkov",
      fileName: "shot.png",
      at: 1000,
    });
    expect(parsePlayerFixEvent({ user_id: 1, x: 1, y: 2 })).toBeNull();
    expect(
      parsePlayerFixEvent(
        {
          user_id: 12,
          x: 1,
          y: 2,
          z: 3,
          at: 555,
        },
        1000,
      )?.at,
    ).toBe(555);
    expect(
      parsePlayerFixEvents([
        {
          user_id: 12,
          x: 1,
          y: 2,
          z: 3,
          map_id: "customs",
          at: 900,
        },
        { user_id: 3, x: 4, y: 5 },
        { nope: true },
      ]).map((row) => row.userId),
    ).toEqual([12]);
    expect(parsePlayerFixEvents({ user_id: 12, x: 1, y: 2, z: 3 })).toEqual([]);
    expect(playerFixMatchesRoomMap("", "customs")).toBe(false);
    expect(playerFixMatchesRoomMap("streets-of-tarkov", "streets")).toBe(true);
    expect(playerFixMatchesRoomMap("woods", "customs")).toBe(false);
    expect(playerFixMatchesRoomMap("customs", "")).toBe(false);
    expect(
      shouldSuppressLocalPlayerFix({
        viewMapId: "customs",
        logMapId: "woods",
        phaseKind: "raid_exited",
      }),
    ).toBe(false);
    expect(
      shouldSuppressLocalPlayerFix({
        viewMapId: "customs",
        logMapId: "woods",
        phaseKind: "raid_started",
      }),
    ).toBe(true);
    expect(
      shouldSuppressLocalPlayerFix({
        viewMapId: "customs",
        logMapId: "woods",
        phaseKind: "map_loading",
      }),
    ).toBe(true);
    expect(
      shouldSuppressLocalPlayerFix({
        viewMapId: "customs",
        logMapId: "bigmap",
        phaseKind: "raid_started",
      }),
    ).toBe(false);
    expect(
      shouldSuppressLocalPlayerFix({
        viewMapId: "customs",
        logMapId: "woods",
      }),
    ).toBe(false);
    expect(playerFixMarkerCaption("  BaiYi  ")).toBe("BaiYi");
    expect(playerFixMarkerCaption("")).toBe("");
    const local: Parameters<typeof collectPlayerFixMarks>[1] = {
      key: "self",
      userId: 12,
      name: "BaiYi",
      color: "#c8932a",
      x: 1,
      y: 0,
      z: 2,
      yaw: 0,
    };
    const remoteSelf = {
      ...local,
      key: "u:12",
      name: "BaiYi",
    };
    const teammate = {
      ...local,
      key: "u:3",
      userId: 3,
      name: "甲",
    };
    const collected = collectPlayerFixMarks([remoteSelf, teammate], local);
    expect(collected.map((row) => row.key)).toEqual(["u:3", "self"]);
    expect(collected.find((row) => row.self)?.name).toBe("BaiYi");
    expect(collected.find((row) => row.userId === 3)?.name).toBe("甲");
    expect(collectPlayerFixMarks([teammate], null).map((row) => row.key)).toEqual(["u:3"]);
    expect(
      collectPlayerFixMarks([{ ...remoteSelf, self: true }], null).map((row) => row.key),
    ).toEqual(["u:12"]);
    expect(
      playerFixCameraTarget(
        collectPlayerFixMarks([{ ...remoteSelf, self: true }, teammate], null),
        12,
      )?.key,
    ).toBe("u:12");
    expect(
      playerFixCameraTarget(collectPlayerFixMarks([remoteSelf, teammate], local), 12)?.key,
    ).toBe("self");
    expect(playerFixCameraTarget([teammate], 12)).toBeNull();
    expect(playerFixFollowSig(local)).toBe("self:1:0:2");
    expect(playerFixFollowSig(null)).toBe("");
    const first = parsed!;
    const second = { ...first, userId: 12, x: 10, at: 2000 };
    const other = { ...first, userId: 3, at: 2000 };
    const merged = upsertPlayerFix([first, other], second);
    expect(merged.find((row) => row.userId === 12)?.x).toBe(10);
    expect(merged.map((row) => row.userId).sort((a, b) => a - b)).toEqual([3, 12]);
    expect(dropPlayerFixesNotIn([first, other], new Set([12])).map((row) => row.userId)).toEqual([
      12,
    ]);
    expect(pruneStalePlayerFixes([first], 1000 + 8 * 60_000 + 1)).toEqual([]);
    expect(pruneStalePlayerFixes([first], 1000 + 60_000)).toEqual([first]);
  });

  it("builds a find-teammate pulse only from the viewer to the updater", () => {
    const marks = [
      { userId: 1, x: 0, y: 0, z: 0, key: "self", floor: "ground" },
      { userId: 2, x: 10, y: 0, z: 0, key: "u:2", floor: "ground" },
      { userId: 3, x: 0, y: 8, z: 10, key: "u:3", floor: "second" },
    ];
    expect(
      buildPlayerFixPulseLines({
        marks,
        updaterId: 2,
        viewerId: 1,
        now: 1000,
        seatedCount: 1,
      }),
    ).toEqual([]);
    expect(
      buildPlayerFixPulseLines({
        marks: [marks[1]!],
        updaterId: 2,
        viewerId: 1,
        now: 1000,
        seatedCount: 3,
      }),
    ).toEqual([]);
    expect(
      buildPlayerFixPulseLines({
        marks,
        updaterId: 2,
        viewerId: 2,
        now: 1000,
        seatedCount: 3,
      }),
    ).toEqual([]);
    const lines = buildPlayerFixPulseLines({
      marks,
      updaterId: 2,
      viewerId: 1,
      now: 1000,
      seatedCount: 3,
    });
    expect(lines.map((row) => `${row.fromUserId}->${row.toUserId}`)).toEqual(["1->2"]);
    expect(lines[0]?.color).toBe(colorForUserId(2));
    expect(lines[0]?.crossFloor).toBe(false);
    expect(
      buildPlayerFixPulseLines({
        marks,
        updaterId: 3,
        viewerId: 1,
        now: 1000,
        seatedCount: 3,
      })[0]?.crossFloor,
    ).toBe(true);
    expect(playerFixPulseCrossFloor("", "second")).toBe(false);
    expect(playerFixPulseCrossFloor("ground", "second")).toBe(true);
    expect(playerFixPulseOpacity(1000, 1000)).toBe(1);
    expect(playerFixPulseOpacity(1000, 1000 + PLAYER_FIX_PULSE_MS / 2)).toBe(0.5);
    expect(playerFixPulseOpacity(1000, 1000 + PLAYER_FIX_PULSE_MS)).toBe(0);
    const replaced = replacePlayerFixPulseLines(
      lines,
      buildPlayerFixPulseLines({
        marks: [
          { userId: 1, x: 1, y: 0, z: 1, key: "self" },
          { userId: 2, x: 20, y: 0, z: 20, key: "u:2:next" },
        ],
        updaterId: 2,
        viewerId: 1,
        now: 2000,
        seatedCount: 3,
      }),
      2,
    );
    expect(replaced).toHaveLength(1);
    expect(replaced[0]).toMatchObject({
      fromUserId: 1,
      toUserId: 2,
      x2: 20,
      z2: 20,
      bornAt: 2000,
    });
    const otherPulse = buildPlayerFixPulseLines({
      marks,
      updaterId: 3,
      viewerId: 1,
      now: 1500,
      seatedCount: 3,
    });
    const both = replacePlayerFixPulseLines(lines, otherPulse, 3);
    expect(both.map((row) => `${row.fromUserId}->${row.toUserId}`).sort()).toEqual([
      "1->2",
      "1->3",
    ]);
    expect(retainPlayerFixPulseLines(lines, { now: 1000, seatedCount: 1 })).toEqual([]);
    expect(
      retainPlayerFixPulseLines(lines, {
        now: 1000 + PLAYER_FIX_PULSE_MS,
        seatedCount: 3,
      }),
    ).toEqual([]);
    expect(
      retainPlayerFixPulseLines(lines, {
        now: 1000,
        seatedCount: 3,
        seatedUserIds: new Set([1, 2]),
      }).map((row) => row.fromUserId),
    ).toEqual([1]);
    expect(
      retainPlayerFixPulseLines(lines, {
        now: 1000,
        seatedCount: 3,
        locatedUserIds: new Set([2, 3]),
      }),
    ).toEqual([]);
    const hydrated = detectPlayerFixPulseUpdaters(null, marks);
    expect(hydrated.updaterIds).toEqual([]);
    expect(
      detectPlayerFixPulseUpdaters(hydrated.next, [
        marks[0]!,
        { ...marks[1]!, key: "u:2:shot2", x: 11 },
        marks[2]!,
      ]).updaterIds,
    ).toEqual([2]);
    expect(detectPlayerFixPulseUpdaters(hydrated.next, marks).updaterIds).toEqual([]);
    expect(playerFixPulseLinesEqual(lines, lines)).toBe(true);
    expect(playerFixPulseLinesEqual(lines, replaced)).toBe(false);
  });

  it("walks pulse-demo bots around customs waypoints", () => {
    expect(isPulseDemoSession("pulse-demo")).toBe(true);
    expect(isPulseDemoSession("solo")).toBe(false);
    const first = pulseDemoFixAt({
      userId: PULSE_DEMO_BOTS[0].userId,
      step: 0,
      now: 10,
    });
    const next = pulseDemoFixAt({
      userId: PULSE_DEMO_BOTS[0].userId,
      step: 1,
      now: 20,
    });
    expect(first).toMatchObject({
      userId: 900001,
      mapId: PULSE_DEMO_MAP_ID,
      at: 10,
    });
    expect(next?.x).not.toBe(first?.x);
    expect(pulseDemoFixAt({ userId: 900003, step: 0, now: 1 })?.mapId).toBe("woods");
    expect(pulseDemoBotMapId(900004)).toBe("customs");
    expect(pulseDemoHopMapId(0)).toBe("woods");
    expect(pulseDemoHopMapId(1)).toBe("customs");
    expect(pulseDemoHopMapId(2)).toBe("woods");
    expect(pulseDemoBotMapId(900003, 1)).toBe("customs");
    const channel = pulseDemoChannel({ user_id: 12, display_name: "我" });
    expect(channel.viewMaps.find((row) => row.user_id === 900003)?.map_slug).toBe("woods");
    expect(
      pulseDemoChannel({ user_id: 12, display_name: "我" }, 1).viewMaps.find(
        (row) => row.user_id === 900003,
      )?.map_slug,
    ).toBe("customs");
    expect(channel.phases.get(900004)?.kind).toBe("raid_exited");
    expect(
      playerFixVisibleOnView({
        fixMapId: "woods",
        viewMapId: "customs",
        phaseKind: channel.phases.get(900003)?.kind,
        online: true,
      }),
    ).toBe(false);
    expect(
      playerFixVisibleOnView({
        fixMapId: "customs",
        viewMapId: "customs",
        phaseKind: channel.phases.get(900001)?.kind,
        online: true,
      }),
    ).toBe(true);
    expect(
      playerFixVisibleOnView({
        fixMapId: "customs",
        viewMapId: "customs",
        phaseKind: channel.phases.get(900004)?.kind,
        online: true,
      }),
    ).toBe(false);
    expect(pulseDemoFixAt({ userId: 7, step: 0 })).toBeNull();
    expect(pulseDemoMembers(null).map((row) => row.user_id)).toEqual([
      900001, 900002, 900003, 900004,
    ]);
    expect(pulseDemoMembers({ user_id: 12, display_name: "我" }).map((row) => row.user_id)).toEqual(
      [12, 900001, 900002, 900003, 900004],
    );
    expect(PULSE_DEMO_BOTS).toHaveLength(4);
    expect(nextPulseDemoWaitMs(0)).toBe(PULSE_DEMO_TICK_MIN_MS);
    expect(nextPulseDemoWaitMs(1)).toBe(PULSE_DEMO_TICK_MAX_MS);
    expect(nextPulseDemoBotIndex(1, 4, 0)).not.toBe(1);
    expect(nextPulseDemoBotIndex(1, 4, 0.99)).not.toBe(1);
  });

  it("previews own quest colors and help-gray steps on the pulse-demo map", () => {
    const sample = pulseDemoQuestPreview({ userId: 12, name: "我" });
    const shown = filterRaidPrepOverlaysForSelection(sample.overlays, {
      selectedKeys: new Set(["id:12", "id:900001"]),
      participantsByTask: sample.participantsByTask,
      objectiveDones: sample.objectiveDones,
      skippedByTask: sample.skippedByTask,
      selfUserId: 12,
    });
    expect(
      shown
        .filter((row) => row.done)
        .map((row) => row.title)
        .sort(),
    ).toEqual(["加热管道", "山边围墙缺口", "下水道枪修孔"].sort());
    expect(
      shown
        .filter((row) => !row.done)
        .map((row) => row.title)
        .sort(),
    ).toEqual(["准备专家", "湿活", "检查站哨塔"].sort());
  });

  it("uses a stable fallback self id when the viewer is not logged in", () => {
    const sample = pulseDemoQuestPreview();
    expect(sample.objectiveDones.every((row) => row.user_id === PULSE_DEMO_SELF_ID)).toBe(true);
    expect(sample.skippedByTask.size).toBeGreaterThan(0);
  });

  it("picks the dock map: goons first, then overlap order", () => {
    expect(
      raidRoomPickDockMapId({
        goonMapSlug: "woods",
        overlapSlugs: ["customs", "factory"],
        mapOptionIds: ["factory", "customs", "woods"],
      }),
    ).toBe("woods");
    expect(
      raidRoomPickDockMapId({
        overlapSlugs: ["customs", "factory"],
        mapOptionIds: ["factory", "customs", "woods"],
      }),
    ).toBe("customs");
  });
});

describe("raid room map presence", () => {
  const mapIds = ["lighthouse", "customs", "factory", "night-factory"];

  it("seats online members by live phase and keeps catalog order", () => {
    const board = groupRaidRoomMapPresence({
      members: [
        { user_id: 1, display_name: "甲", online: true },
        { user_id: 2, display_name: "乙", online: true, is_host: true },
        { user_id: 3, display_name: "丙", online: true },
        { user_id: 4, display_name: "丁", online: true },
        { user_id: 5, display_name: "戊", online: true },
        { user_id: 6, display_name: "己", online: false },
        { user_id: 7, display_name: "庚", online: true },
        { user_id: 8, display_name: "辛", online: true },
        { user_id: 9, display_name: "壬", online: true },
        { user_id: 10, display_name: "癸", online: true },
      ],
      mapIds,
      phases: [
        { userId: 1, kind: "raid_started", mapId: "lighthouse" },
        { userId: 2, kind: "raid_starting", mapId: "lighthouse" },
        { userId: 3, kind: "matching", mapId: "lighthouse" },
        { userId: 4, kind: "raid_exited", mapId: "customs" },
        { userId: 5, kind: "map_loading", mapId: "" },
        { userId: 6, kind: "raid_started", mapId: "factory" },
        { userId: 7, kind: "raid_started", mapId: "" },
        { userId: 8, kind: "matching", mapId: "bigmap" },
        { userId: 9, kind: "matching_aborted", mapId: "woods" },
        { userId: 10, kind: "raid_started", mapId: "factory-night" },
      ],
    });
    expect(board.lobby.map((row) => row.user_id)).toEqual([4, 9]);
    expect(board.matching.map((row) => row.user_id)).toEqual([5]);
    expect(board.maps.map((row) => row.mapId)).toEqual(mapIds);
    expect(board.maps[0]?.people.map((row) => [row.user_id, row.seat])).toEqual([
      [1, "raid"],
      [2, "raid"],
      [3, "matching"],
    ]);
    expect(board.maps[1]?.people.map((row) => [row.user_id, row.seat])).toEqual([[8, "matching"]]);
    expect(board.maps[2]?.people).toEqual([]);
    expect(board.maps[3]?.people.map((row) => row.user_id)).toEqual([10]);
  });

  it("leaves online members without a phase off the board", () => {
    const board = groupRaidRoomMapPresence({
      members: [{ user_id: 1, display_name: "甲", online: true }],
      mapIds: ["customs"],
      phases: [],
    });
    expect(board.lobby).toEqual([]);
    expect(board.matching).toEqual([]);
    expect(board.maps[0]?.people).toEqual([]);
  });
});

describe("solo as one-person room", () => {
  it("projects prep state into a listed=false 1-seat room", () => {
    expect(soloRaidActor(null)).toEqual({ userId: 0, name: "游客" });
    expect(soloRaidActor({ id: 7, displayName: "鸽" })).toEqual({
      userId: 7,
      name: "鸽",
    });
    const room = buildSoloRaidRoomDetail({
      gameMode: "pve",
      mapSlug: "customs",
      user: { id: 7, displayName: "鸽" },
      selectedIds: ["task-a"],
      keyBringIds: ["key-1"],
      keyOwnIds: ["key-2"],
      objectiveDones: [{ task_id: "task-a", objective_id: "obj-1" }],
    });
    expect(room.public_id).toBe(SOLO_RAID_ROOM_PUBLIC_ID);
    expect(room.listed).toBe(false);
    expect(room.member_count).toBe(1);
    expect(room.max_members).toBe(1);
    expect(room.is_member).toBe(true);
    expect(room.is_host).toBe(true);
    expect(room.can_edit).toBe(true);
    expect(room.claims).toEqual([{ task_id: "task-a", user_id: 7, display_name: "鸽" }]);
    expect(room.key_brings).toEqual([{ item_id: "key-1", user_id: 7, display_name: "鸽" }]);
    expect(room.key_owns).toEqual([{ item_id: "key-2", user_id: 7, display_name: "鸽" }]);
    expect(room.objective_dones).toEqual([
      {
        task_id: "task-a",
        objective_id: "obj-1",
        user_id: 7,
        display_name: "鸽",
      },
    ]);
    expect(room.marks).toEqual([]);
  });

  it("keeps guest seat editable without occupying a lobby slot", () => {
    const room = buildSoloRaidRoomDetail({
      gameMode: "pvp",
      mapSlug: "woods",
    });
    expect(room.host_user_id).toBeNull();
    expect(room.members[0]?.user_id).toBe(0);
    expect(room.occupants[0]?.display_name).toBe("游客");
    expect(room.public_id).toBe(SOLO_RAID_ROOM_PUBLIC_ID);
  });

  it("drops stale snapshot events by snapshot.seq and applies moved marks / updated members", () => {
    const current: RaidRoomSnapshotLike = {
      public_id: "1",
      seq: 5,
      map_slug: "customs",
      host_user_id: 1,
      host_display_name: "甲",
      member_count: 2,
      members: [
        { user_id: 1, display_name: "甲", online: true },
        { user_id: 2, display_name: "乙", online: true },
      ],
      marks: [{ id: 10, kind: "pin", x: 10, z: 20, label: "旧点", author_user_id: 1 }],
      task_progress: [{ user_id: 1, uploaded: false, started_count: 1 }],
    };
    const stale = applyRoomWsEvent(
      current,
      {
        event: "snapshot",
        snapshot: { ...current, seq: 3, map_slug: "woods" },
      },
      1,
    );
    expect(stale?.seq).toBe(5);
    expect(stale?.map_slug).toBe("customs");

    const updated = applyRoomWsEvent(
      current,
      {
        event: "snapshot",
        snapshot: {
          ...current,
          seq: 6,
          members: [
            { user_id: 1, display_name: "甲", online: true },
            { user_id: 3, display_name: "丙", online: true },
          ],
          marks: [{ id: 10, kind: "pin", x: 88, z: 99, label: "新点", author_user_id: 1 }],
          task_progress: [{ user_id: 1, uploaded: true, started_count: 4 }],
        },
        online_user_ids: [1, 3],
      },
      1,
    );
    expect(updated?.seq).toBe(6);
    expect(updated?.marks?.[0]?.x).toBe(88);
    expect(updated?.marks?.[0]?.label).toBe("新点");
    expect(updated?.members?.map((row) => row.user_id)).toEqual([1, 3]);
    expect(updated?.task_progress?.[0]?.started_count).toBe(4);

    // 同 seq 乱序/重复快照保留现态；更低 top-level seq 同样丢弃
    const olderEnvelope = applyRoomWsEvent(
      updated!,
      {
        event: "snapshot",
        seq: 4,
        snapshot: { ...updated!, seq: 4, map_slug: "reserve" },
      },
      1,
    );
    expect(olderEnvelope?.seq).toBe(6);
    expect(olderEnvelope?.map_slug).toBe("customs");
  });

  it("rejects null, empty-string, boolean and NaN entries in parseStrokePoints", () => {
    expect(parseStrokePoints([[null, null]])).toEqual([]);
    expect(
      parseStrokePoints([
        [null, 10],
        ["", 20],
        [false, true],
        [Number.NaN, 5],
        [Number.POSITIVE_INFINITY, 5],
        { x: null, z: 3 },
        [12, 34],
        { x: "56", z: 78 },
        [1, "bad"],
      ]),
    ).toEqual([
      { x: 12, z: 34 },
      { x: 56, z: 78 },
    ]);
    expect(parseStrokePoints("not-an-array")).toEqual([]);
  });

  it("RF-108: enforces (roomId, serverEpoch, seq) acceptance boundaries", () => {
    const base: RaidRoomSnapshotLike = {
      public_id: "room-a",
      server_epoch: "epoch-1",
      seq: 11,
      map_slug: "customs",
      host_user_id: 1,
      host_display_name: "甲",
      marks: [{ id: 1, kind: "pin", x: 1, z: 2, author_user_id: 1 }],
    };

    // 外层 0 且内层 3：同代旧号仍丢弃
    const olderInner = applyRoomWsEvent(
      base,
      {
        event: "snapshot",
        server_epoch: "epoch-1",
        seq: 0,
        snapshot: { ...base, seq: 3, map_slug: "woods" },
      },
      1,
    );
    expect(olderInner?.seq).toBe(11);
    expect(olderInner?.map_slug).toBe("customs");

    // 跨代但非首帧：丢弃
    const blockedCrossEpoch = applyRoomWsEvent(
      base,
      {
        event: "snapshot",
        server_epoch: "epoch-2",
        seq: 0,
        snapshot: { ...base, seq: 1, map_slug: "woods" },
      },
      1,
      false,
    );
    expect(blockedCrossEpoch?.server_epoch).toBe("epoch-1");
    expect(blockedCrossEpoch?.seq).toBe(11);

    // 跨代且首帧：允许低序号重置水位
    const acceptedCrossEpoch = applyRoomWsEvent(
      base,
      {
        event: "snapshot",
        server_epoch: "epoch-2",
        seq: 0,
        snapshot: { ...base, seq: 1, map_slug: "woods" },
      },
      1,
      true,
    );
    expect(acceptedCrossEpoch?.server_epoch).toBe("epoch-2");
    expect(acceptedCrossEpoch?.seq).toBe(1);
    expect(acceptedCrossEpoch?.map_slug).toBe("woods");

    // 不同房间即使首帧也不得接纳
    const wrongRoom = applyRoomWsEvent(
      base,
      {
        event: "snapshot",
        server_epoch: "epoch-2",
        seq: 5,
        snapshot: { ...base, public_id: "room-b", seq: 5 },
      },
      1,
      true,
    );
    expect(wrongRoom?.public_id).toBe("room-a");
  });
});
