import { describe, expect, it } from "vitest";
import { tarkovRaidRoomHref } from "./tarkovHomeNav";
import {
  applyRoomSnapshot,
  raidRoomPickDockMapId,
  applyRoomWsEvent,
  keepRaidRoomPresence,
  raidRoomLiveSig,
  claimTaskIdsForUser,
  formatKeyBringHint,
  formatKeyChipHint,
  formatKeyOwnHint,
  formatKeyOwnToggleLabel,
  keyOwnsForUser,
  patchRaidRoomKeyOwns,
  userOwnsKey,
  groupClaimsByTask,
  raidRoomTasksCountingTowardMapCap,
  groupKeyBringsByItem,
  markMatchesFloor,
  markStrokePoints,
  isMapDrawTool,
  markAuthorTooltipHtml,
  normalizeMarkLabel,
  shouldRightButtonPanMap,
  mergeBoardMarks,
  parseRaidRoomPublicId,
  parseRaidRoomLogPhases,
  overlayRaidRoomLocalPhase,
  raidRoomLiveStatus,
  formatRaidRoomLiveStatus,
  formatRaidRoomMemberActivity,
  raidRoomMemberActivity,
  playerFixVisibleOnView,
  formatRaidRoomMemberChipLine,
  formatRaidRoomOnlineLabel,
  mergeLocalPresenceClient,
  raidRoomMemberRegionLabel,
  isNewerRoomSnapshot,
  raidRoomSlotPublicId,
  parseStrokePoints,
  raidRoomReturnHref,
  raidRoomIsFull,
  defaultRaidRoomTitle,
  raidRoomJoinNeedsPassword,
  RAID_ROOM_WS_PING_MS,
  raidRoomLogPhaseSig,
  raidRoomWsCloseReason,
  raidRoomWsRetryDelayMs,
  simplifyStroke,
  strokeContentFingerprint,
  strokeFingerprint,
  userBroughtKey,
  withRaidRoomViewerFlags,
  type RaidRoomSnapshotLike,
} from "./tarkovRaidRooms";

describe("raid room helpers", () => {
  it("builds room href and default title", () => {
    expect(tarkovRaidRoomHref("3")).toBe("/guides/tarkov/raid-prep/rooms/3");
    expect(parseRaidRoomPublicId("https://x/guides/tarkov/raid-prep/rooms/3")).toBe("3");
    expect(parseRaidRoomPublicId("1")).toBe("1");
    expect(parseRaidRoomPublicId("5")).toBe("5");
    expect(parseRaidRoomPublicId("6")).toBe("");
    expect(parseRaidRoomPublicId("1", "pve")).toBe("pve-1");
    expect(parseRaidRoomPublicId("pve-3")).toBe("pve-3");
    expect(parseRaidRoomPublicId("https://x/guides/tarkov/raid-prep/rooms/pve-2")).toBe("pve-2");
    expect(parseRaidRoomPublicId("https://x/guides/tarkov/raid-prep/rooms/3")).toBe("3");
    expect(parseRaidRoomPublicId("ab12cd34")).toBe("ab12cd34");
    expect(parseRaidRoomPublicId("https://x/guides/tarkov/raid-prep/rooms/ab12cd34")).toBe(
      "ab12cd34",
    );
    expect(parseRaidRoomPublicId("ABCDEF123456")).toBe("abcdef123456");
    expect(parseRaidRoomPublicId("nope")).toBe("");
    expect(parseRaidRoomPublicId("solo")).toBe("");
    expect(defaultRaidRoomTitle("甲")).toBe("甲的房间");
    expect(defaultRaidRoomTitle("")).toBe("房间的房间");
    expect(defaultRaidRoomTitle("一".repeat(40)).length).toBe(40);
    expect(
      raidRoomJoinNeedsPassword({
        response: { status: 403, data: { detail: "需要房间密码" } },
      }),
    ).toBe(true);
    expect(
      raidRoomJoinNeedsPassword({
        response: { status: 403, data: { detail: "房间密码错误" } },
      }),
    ).toBe(false);
    expect(
      raidRoomJoinNeedsPassword({
        response: { status: 404, data: { detail: "需要房间密码" } },
      }),
    ).toBe(false);
    expect(raidRoomSlotPublicId(3, "pve")).toBe("pve-3");
    expect(raidRoomSlotPublicId(3)).toBe("3");
    expect(raidRoomSlotPublicId(6)).toBe("");
    // 同一相位在同一条连接上只发一次；重连（wsGen 变）后必须再补推一遍。
    const phase = { kind: "raid_started", raidId: "ab12", at: "1000" };
    expect(raidRoomLogPhaseSig(phase, 1)).toBe(raidRoomLogPhaseSig(phase, 1));
    expect(raidRoomLogPhaseSig(phase, 1)).not.toBe(raidRoomLogPhaseSig(phase, 2));
    expect(raidRoomLogPhaseSig({ ...phase, at: "2000" }, 1)).not.toBe(
      raidRoomLogPhaseSig(phase, 1),
    );
    expect(isNewerRoomSnapshot({ seq: 5 }, { seq: 4 })).toBe(true);
    expect(isNewerRoomSnapshot({ seq: 4 }, { seq: 4 })).toBe(true);
    expect(isNewerRoomSnapshot({ seq: 3 }, { seq: 4 })).toBe(false);
    // 兼容未编号的新房和老服务端，但不能擦除已有的正序号。
    expect(isNewerRoomSnapshot({}, { seq: 4 })).toBe(false);
    expect(isNewerRoomSnapshot({ seq: 0 }, { seq: 4 })).toBe(false);
    expect(isNewerRoomSnapshot({}, { seq: 0 })).toBe(true);
    expect(isNewerRoomSnapshot({ seq: 0 }, null)).toBe(true);
    expect(isNewerRoomSnapshot({ seq: 4 }, {})).toBe(true);
    expect(isNewerRoomSnapshot({ seq: 1 }, null)).toBe(true);
    expect(raidRoomLiveStatus([1, 2], [])).toBe("preparing");
    expect(
      raidRoomLiveStatus(
        [1, 2],
        [{ userId: 2, kind: "raid_started", mapId: "", mapLabel: "", raidId: "", at: "" }],
      ),
    ).toBe("in_raid");
    expect(
      raidRoomLiveStatus(
        [1, 2],
        [{ userId: 2, kind: "raid_exited", mapId: "", mapLabel: "", raidId: "", at: "" }],
      ),
    ).toBe("preparing");
    expect(formatRaidRoomLiveStatus("in_raid")).toBe("已在战局中");
    expect(raidRoomMemberActivity({ online: false, kind: "raid_started" })).toBe("offline");
    expect(raidRoomMemberActivity({ online: true })).toBe("unknown");
    expect(raidRoomMemberActivity({ online: true, kind: "matching" })).toBe("matching");
    expect(raidRoomMemberActivity({ online: true, kind: "raid_started" })).toBe("in_raid");
    expect(raidRoomMemberActivity({ online: true, kind: "raid_exited" })).toBe("lobby");
    expect(formatRaidRoomMemberActivity("in_raid")).toBe("战局中");
    expect(formatRaidRoomMemberActivity("matching")).toBe("匹配中");
    expect(formatRaidRoomMemberActivity("lobby")).toBe("大厅中");
    expect(formatRaidRoomMemberActivity("unknown")).toBe("未知");
    expect(formatRaidRoomMemberActivity("offline")).toBe("离线");
    expect(
      playerFixVisibleOnView({
        fixMapId: "bigmap",
        viewMapId: "customs",
        phaseKind: "raid_started",
        online: true,
      }),
    ).toBe(true);
    expect(
      playerFixVisibleOnView({
        fixMapId: "woods",
        viewMapId: "customs",
        phaseKind: "raid_started",
        online: true,
      }),
    ).toBe(false);
    expect(
      playerFixVisibleOnView({
        fixMapId: "customs",
        viewMapId: "customs",
        phaseKind: "raid_exited",
        online: true,
      }),
    ).toBe(false);
    expect(
      playerFixVisibleOnView({
        fixMapId: "",
        viewMapId: "customs",
        phaseKind: "raid_started",
        online: true,
      }),
    ).toBe(false);
    expect(
      formatRaidRoomMemberChipLine({
        name: "BaiYi",
        isHost: true,
        online: true,
        kind: "raid_started",
        mapLabel: "塔科夫街区",
      }),
    ).toBe("⭐BaiYi 在线 塔科夫街区");
    expect(
      formatRaidRoomMemberChipLine({
        name: "BaiYi",
        isHost: true,
        online: true,
        kind: "raid_exited",
        mapLabel: "塔科夫街区",
      }),
    ).toBe("⭐BaiYi 在线 大厅");
    expect(raidRoomMemberRegionLabel({ kind: "matching_aborted" })).toBe("大厅");
    expect(raidRoomMemberRegionLabel({ kind: "match_found", mapId: "streets" })).toBe("塔科夫街区");
    expect(
      formatRaidRoomMemberChipLine({
        name: "Teammate",
        isHost: false,
        online: false,
      }),
    ).toBe("Teammate 离线");
    expect(formatRaidRoomOnlineLabel(true, ["web"])).toBe("在线·网页");
    expect(formatRaidRoomOnlineLabel(true, ["desktop"])).toBe("在线·桌面");
    expect(formatRaidRoomOnlineLabel(true, ["desktop", "web"])).toBe("在线·多端");
    expect(formatRaidRoomOnlineLabel(true, ["web", "web"])).toBe("在线·多端");
    expect(mergeLocalPresenceClient(["desktop"], true, "web")).toEqual(["desktop", "web"]);
    expect(mergeLocalPresenceClient(["web", "web"], true, "web")).toEqual(["web", "web"]);
    expect(mergeLocalPresenceClient(["nope"], false, "desktop")).toEqual([]);
    expect(mergeLocalPresenceClient(undefined, true, "desktop")).toEqual(["desktop"]);
    expect(
      formatRaidRoomMemberChipLine({
        name: "BaiYi",
        isHost: true,
        online: true,
        clients: ["web", "desktop"],
        kind: "raid_started",
        mapLabel: "塔科夫街区",
      }),
    ).toBe("⭐BaiYi 在线·多端 塔科夫街区");
    expect(
      parseRaidRoomLogPhases([
        { user_id: 3, kind: "raid_started", map_id: "customs", raid_id: "AB12" },
      ]),
    ).toEqual([
      {
        userId: 3,
        kind: "raid_started",
        mapId: "customs",
        mapLabel: "",
        raidId: "AB12",
        at: "",
      },
    ]);
    expect(
      overlayRaidRoomLocalPhase(
        [
          {
            userId: 1,
            kind: "raid_started",
            mapId: "customs",
            mapLabel: "海关",
            raidId: "AB12",
            at: "1",
          },
          {
            userId: 2,
            kind: "raid_started",
            mapId: "customs",
            mapLabel: "海关",
            raidId: "AB12",
            at: "1",
          },
        ],
        2,
        {
          kind: "raid_exited",
          mapId: "customs",
          mapLabel: "海关",
          raidId: "AB12",
          at: "2",
        },
      ).map((row) => ({ userId: row.userId, kind: row.kind })),
    ).toEqual([
      { userId: 1, kind: "raid_started" },
      { userId: 2, kind: "raid_exited" },
    ]);
    expect(
      overlayRaidRoomLocalPhase([], 0, {
        kind: "raid_exited",
        mapId: "",
        mapLabel: "",
        raidId: "",
        at: "",
      }),
    ).toEqual([]);
    expect(raidRoomWsRetryDelayMs(0, () => 0.5)).toBe(1000);
    expect(raidRoomWsRetryDelayMs(5, () => 0.5)).toBe(30_000);
    expect(RAID_ROOM_WS_PING_MS).toBe(25_000);
  });

  it("jitters ws backoff by ±25% around the capped base", () => {
    expect(raidRoomWsRetryDelayMs(0, () => 0)).toBe(750);
    expect(raidRoomWsRetryDelayMs(0, () => 1)).toBe(1250);
    expect(raidRoomWsRetryDelayMs(3, () => 0)).toBe(6000);
    expect(raidRoomWsRetryDelayMs(20, () => 0)).toBe(22_500);
    expect(raidRoomWsRetryDelayMs(20, () => 1)).toBe(37_500);
    expect(raidRoomWsRetryDelayMs(Number.NaN, () => 0.5)).toBe(1000);
    for (let i = 0; i < 50; i += 1) {
      const delay = raidRoomWsRetryDelayMs(2);
      expect(delay).toBeGreaterThanOrEqual(3000);
      expect(delay).toBeLessThanOrEqual(5000);
    }
  });

  it("stops ws retries only on terminal close codes", () => {
    expect(raidRoomWsCloseReason(4401)).toContain("登录");
    expect(raidRoomWsCloseReason(4403)).toContain("拒绝");
    expect(raidRoomWsCloseReason(4404)).toContain("解散");
    expect(raidRoomWsCloseReason(4429)).toContain("限流");
    expect(raidRoomWsCloseReason(1009)).toContain("大小");
    for (const code of [1000, 1001, 1006, 1011, 1012, 4000]) {
      expect(raidRoomWsCloseReason(code)).toBeNull();
    }
  });

  it("returns 回到房间 href only when seated elsewhere", () => {
    const items = [
      { public_id: "3", is_member: true },
      { public_id: "4", is_member: false },
    ];
    expect(raidRoomReturnHref(items, "/guides/tarkov")).toBe("/guides/tarkov/raid-prep/rooms/3");
    expect(raidRoomReturnHref(items, "/guides/tarkov/items/ammo")).toBe(
      "/guides/tarkov/raid-prep/rooms/3",
    );
    expect(raidRoomReturnHref(items, "/guides/tarkov/raid-prep/rooms/3")).toBe("");
    expect(raidRoomReturnHref(items, "/guides/tarkov/raid-prep/rooms/3/")).toBe("");
    expect(raidRoomReturnHref([{ public_id: "pve-2", is_member: true }], "/guides/tarkov")).toBe(
      "/guides/tarkov/raid-prep/rooms/pve-2",
    );
    expect(raidRoomReturnHref(items, "/guides/tarkov/raid-prep/rooms/pve-2")).toBe(
      "/guides/tarkov/raid-prep/rooms/3",
    );
    expect(raidRoomReturnHref([], "/guides/tarkov")).toBe("");
    expect(raidRoomReturnHref(null, "/guides/tarkov")).toBe("");
    expect(raidRoomReturnHref([{ public_id: "3", is_member: false }], "/guides/tarkov")).toBe("");
  });

  it("marks a lobby room full only when max_members is reached", () => {
    const items = [
      {
        public_id: "a",
        is_member: true,
        host_user_id: 1,
        member_count: 2,
        max_members: 8,
      },
      {
        public_id: "b",
        is_member: false,
        host_user_id: 2,
        member_count: 8,
        max_members: 8,
      },
      {
        public_id: "c",
        is_member: false,
        host_user_id: 3,
        member_count: 1,
        max_members: 8,
      },
    ];
    expect(raidRoomIsFull(items[1])).toBe(true);
    expect(raidRoomIsFull(items[2])).toBe(false);
    expect(raidRoomIsFull({ member_count: 0, max_members: 0 })).toBe(false);
  });

  it("counts only the current map toward the room task cap", () => {
    expect(
      raidRoomTasksCountingTowardMapCap(
        ["customs-1", "woods-1", "customs-1", ""],
        ["customs-1", "customs-2"],
      ),
    ).toEqual(["customs-1"]);
    expect(raidRoomTasksCountingTowardMapCap(["customs-1", "woods-1"], null)).toEqual([
      "customs-1",
      "woods-1",
    ]);
  });

  it("groups claims as a union with names", () => {
    const claims = [
      { task_id: "t1", user_id: 1, display_name: "甲" },
      { task_id: "t1", user_id: 2, display_name: "乙" },
      { task_id: "t2", user_id: 2, display_name: "乙" },
    ];
    const groups = groupClaimsByTask(claims);
    expect(groups).toEqual([
      { taskId: "t1", userIds: [1, 2], names: ["甲", "乙"] },
      { taskId: "t2", userIds: [2], names: ["乙"] },
    ]);
    expect(claimTaskIdsForUser(claims, 1)).toEqual(["t1"]);
    expect(claimTaskIdsForUser(claims, 2)).toEqual(["t1", "t2"]);
    expect(claimTaskIdsForUser(claims, 9)).toEqual([]);
    expect(claimTaskIdsForUser(claims, null)).toEqual([]);
  });

  it("groups key brings and formats who-brought hints", () => {
    const brings = [
      { item_id: "k1", user_id: 1, display_name: "甲" },
      { item_id: "k1", user_id: 2, display_name: "乙" },
      { item_id: "k2", user_id: 2, display_name: "乙" },
    ];
    expect(groupKeyBringsByItem(brings)).toEqual([
      { itemId: "k1", userIds: [1, 2], names: ["甲", "乙"] },
      { itemId: "k2", userIds: [2], names: ["乙"] },
    ]);
    expect(userBroughtKey(brings, "k1", 1)).toBe(true);
    expect(userBroughtKey(brings, "k2", 1)).toBe(false);
    expect(userBroughtKey(brings, "k1", null)).toBe(false);
    expect(formatKeyBringHint([])).toBe("点击声明我带了这把钥匙");
    expect(formatKeyBringHint([], { canToggle: false })).toBe("还没人声明带这把钥匙");
    expect(formatKeyBringHint(["甲"])).toBe("甲带了这把钥匙。");
    expect(formatKeyBringHint(["甲", "乙"])).toBe("甲、乙带了这把钥匙。");
    expect(formatKeyBringHint(["甲"], { canToggle: true })).toBe("甲带了这把钥匙。");
    expect(formatKeyOwnHint([])).toBe("");
    expect(formatKeyOwnHint(["甲"])).toBe("甲拥有这把钥匙。");
    expect(formatKeyOwnHint(["甲", "乙"])).toBe("甲、乙拥有这把钥匙。");
    expect(formatKeyChipHint(["甲", "乙"], ["丙"])).toBe("甲、乙拥有这把钥匙。\n丙带了这把钥匙。");
    expect(keyOwnsForUser(["k1"], { userId: 3, name: "丙" })).toEqual([
      { item_id: "k1", user_id: 3, display_name: "丙" },
    ]);
    expect(userOwnsKey(keyOwnsForUser(["k1"], { userId: 3, name: "丙" }), "k1", 3)).toBe(true);
    expect(userOwnsKey([], "k1", 3)).toBe(false);
    expect(formatKeyOwnToggleLabel(false)).toBe("我有");
    expect(formatKeyOwnToggleLabel(true)).toBe("取消");
    expect(patchRaidRoomKeyOwns([], "k1", { userId: 3, name: "丙" }, true)).toEqual([
      { item_id: "k1", user_id: 3, display_name: "丙" },
    ]);
    expect(
      patchRaidRoomKeyOwns(
        [{ item_id: "k1", user_id: 3, display_name: "丙" }],
        "k1",
        { userId: 3, name: "丙" },
        false,
      ),
    ).toEqual([]);
  });

  it.each([undefined, "one"])("orders HTTP and WS snapshots with generation %s", (generation) => {
    const base: RaidRoomSnapshotLike = {
      public_id: "alpha",
      service_generation: generation,
      map_slug: "customs",
      host_user_id: 1,
      host_display_name: "甲",
      members: [{ user_id: 1, display_name: "甲", online: false }],
      view_maps: [{ user_id: 1, map_slug: "customs" }],
    };
    const read = (next: RaidRoomSnapshotLike, current: RaidRoomSnapshotLike | null) =>
      applyRoomSnapshot(current, next, "alpha", 1);
    const old = { ...base, seq: 10, title: "HTTP" };
    const fresh = applyRoomWsEvent<RaidRoomSnapshotLike>(
      read(old, null),
      {
        event: "snapshot",
        seq: 0,
        snapshot: { ...base, seq: 11, title: "WS", host_user_id: 2 },
        online_user_ids: [1],
        online_clients: [{ user_id: 1, clients: ["web"] }],
      },
      1,
    );
    const expected = {
      seq: 11,
      title: "WS",
      is_host: false,
      is_member: true,
      can_edit: true,
      members: [{ user_id: 1, online: true, clients: ["web"] }],
    };
    expect(fresh).toMatchObject(expected);
    for (const next of [
      old,
      base,
      { ...old, seq: 0 },
      { ...old, seq: 55, service_generation: "other" },
      { ...old, seq: 55, public_id: "beta" },
    ]) {
      expect(read(next, fresh)).toBe(fresh);
    }
    expect(read({ ...old, seq: 11, view_maps: [] }, fresh)).toMatchObject({
      ...expected,
      title: "HTTP",
      is_host: true,
      can_edit: false,
    });
    const restarted = applyRoomWsEvent(
      fresh,
      {
        event: "snapshot",
        service_generation: "new",
        snapshot: { ...base, service_generation: "new", seq: 0 },
        online_user_ids: [],
      },
      1,
      true,
    );
    expect(restarted).toMatchObject({
      seq: 0,
      service_generation: "new",
      is_host: true,
      members: [{ online: false }],
    });
    expect(read(old, restarted)).toBe(restarted);
  });

  it("matches floors and applies snapshot / presence", () => {
    expect(markMatchesFloor({ floor: "" }, "")).toBe(true);
    expect(markMatchesFloor({ floor: "bunker" }, "")).toBe(false);
    const room: RaidRoomSnapshotLike = {
      public_id: "1",
      map_slug: "",
      view_maps: [{ user_id: 2, map_slug: "customs" }],
      host_user_id: 1,
      host_display_name: "甲",
      members: [
        { user_id: 1, display_name: "甲", online: false, clients: [] as string[] },
        { user_id: 2, display_name: "乙", online: false, clients: [] as string[] },
      ],
    };
    const next = applyRoomWsEvent(room, { event: "presence", online_user_ids: [2] }, 2);
    expect(next?.members?.map((row) => row.online)).toEqual([false, true]);
    const marked = applyRoomWsEvent(
      room,
      {
        event: "presence",
        online_user_ids: [2],
        online_clients: [{ user_id: 2, clients: ["web", "desktop"] }],
      },
      2,
    );
    expect(marked?.members?.find((row) => row.user_id === 2)?.clients).toEqual(["web", "desktop"]);
    expect(marked?.members?.find((row) => row.user_id === 1)?.online).toBe(false);
    expect(next?.is_member).toBe(true);
    expect(next?.is_host).toBe(false);
    expect(next?.can_edit).toBe(true);
    const snap = applyRoomWsEvent(
      room,
      {
        event: "snapshot",
        snapshot: { ...room, host_user_id: 2, map_slug: "", view_maps: [] },
      },
      2,
    );
    expect(snap?.is_host).toBe(true);
    expect(snap?.can_edit).toBe(false);
    expect(withRaidRoomViewerFlags(room, 9).is_member).toBe(false);
    expect(withRaidRoomViewerFlags(room, 1).is_host).toBe(true);
    const same = applyRoomWsEvent(
      { ...room, claims: [{ user_id: 1, task_id: "t1", display_name: "甲" }] },
      {
        event: "snapshot",
        snapshot: {
          ...room,
          claims: [{ user_id: 1, task_id: "t1", display_name: "甲" }],
        },
        online_user_ids: [1],
      },
      1,
    );
    expect(same?.members?.map((row) => row.online)).toEqual([true, false]);
    expect(raidRoomLiveSig(same)).toBe(
      raidRoomLiveSig({ ...room, claims: [{ user_id: 1, task_id: "t1", display_name: "甲" }] }),
    );
    const kept = keepRaidRoomPresence(
      {
        ...room,
        members: [
          { user_id: 1, display_name: "甲", online: false },
          { user_id: 2, display_name: "乙", online: false },
        ],
      },
      {
        ...room,
        members: [
          { user_id: 1, display_name: "甲", online: true },
          { user_id: 2, display_name: "乙", online: true },
        ],
      },
    );
    expect(kept.members?.map((row) => row.online)).toEqual([true, true]);
    expect(keepRaidRoomPresence(room, null).members?.map((row) => row.online)).toEqual([
      false,
      false,
    ]);
    const staleSnap = applyRoomWsEvent(
      {
        ...room,
        members: [
          { user_id: 1, display_name: "甲", online: true },
          { user_id: 2, display_name: "乙", online: true },
        ],
      },
      {
        event: "snapshot",
        snapshot: {
          ...room,
          claims: [{ user_id: 1, task_id: "t2", display_name: "甲" }],
        },
      },
      1,
    );
    expect(staleSnap?.members?.map((row) => row.online)).toEqual([true, true]);
  });

  it("applies mark / claim / board patches without a snapshot", () => {
    const room: RaidRoomSnapshotLike = {
      public_id: "1",
      map_slug: "customs",
      host_user_id: 1,
      host_display_name: "甲",
      members: [{ user_id: 1, display_name: "甲", online: true }],
      marks: [],
      claims: [],
    };
    const added = applyRoomWsEvent(
      room,
      {
        event: "mark_add",
        mark: { id: 9, kind: "pin", x: 1, z: 2, author_user_id: 1 },
      },
      1,
    );
    expect(added?.marks).toEqual([{ id: 9, kind: "pin", x: 1, z: 2, author_user_id: 1 }]);
    const moved = applyRoomWsEvent(
      added,
      {
        event: "mark_move",
        mark: { id: 9, kind: "text", x: 4, z: 5, label: "集合", author_user_id: 1 },
      },
      1,
    );
    expect(moved?.marks).toEqual([
      { id: 9, kind: "text", x: 4, z: 5, label: "集合", author_user_id: 1 },
    ]);
    const removed = applyRoomWsEvent(added, { event: "mark_remove", mark_id: 9 }, 1);
    expect(removed?.marks).toEqual([]);
    const claimed = applyRoomWsEvent(
      room,
      {
        event: "claim_add",
        claims: [{ task_id: "t1", user_id: 1, display_name: "甲" }],
      },
      1,
    );
    expect(claimed?.claims).toEqual([{ task_id: "t1", user_id: 1, display_name: "甲" }]);
    const cleared = applyRoomWsEvent(
      { ...room, marks: [{ id: 1, kind: "pin", x: 0, z: 0, author_user_id: 1 }] },
      { event: "board_clear" },
      1,
    );
    expect(cleared?.marks).toEqual([]);
    const progress = applyRoomWsEvent(
      room,
      {
        event: "task_progress",
        map_overlap: [
          { map_slug: "customs", with_tasks_count: 1, synced_count: 1, occupant_count: 1 },
        ],
        task_progress: [{ user_id: 1, uploaded: true, started_count: 2 }],
      },
      1,
    );
    expect(progress?.map_overlap?.[0]?.map_slug).toBe("customs");
    expect(progress?.task_progress?.[0]?.started_count).toBe(2);
    const owns = applyRoomWsEvent(
      room,
      {
        event: "key_own_change",
        key_owns: [{ user_id: 1, item_id: "key-1", display_name: "甲" }],
      },
      1,
    );
    expect(owns?.key_owns).toEqual([{ user_id: 1, item_id: "key-1", display_name: "甲" }]);
  });

  it("simplifies freehand strokes and reads mark points", () => {
    expect(parseStrokePoints([[1, 2], { x: 3, z: 4 }, ["bad"]])).toEqual([
      { x: 1, z: 2 },
      { x: 3, z: 4 },
    ]);
    const long = Array.from({ length: 40 }, (_, i) => ({ x: i * 0.2, z: 0 }));
    const simplified = simplifyStroke(long, 1.6, 160);
    expect(simplified[0]).toEqual({ x: 0, z: 0 });
    expect(simplified[simplified.length - 1]).toEqual({ x: 7.8, z: 0 });
    expect(simplified.length).toBeLessThan(long.length);
    const capped = simplifyStroke(
      Array.from({ length: 400 }, (_, i) => ({ x: i * 2, z: i })),
      1.6,
      20,
    );
    expect(capped).toHaveLength(20);
    expect(
      markStrokePoints({
        id: 1,
        kind: "stroke",
        x: 0,
        z: 0,
        points: [
          [0, 0],
          [5, 5],
        ],
        author_user_id: 1,
      }),
    ).toEqual([
      { x: 0, z: 0 },
      { x: 5, z: 5 },
    ]);
    expect(
      markStrokePoints({
        id: 2,
        kind: "line",
        x: 1,
        z: 2,
        x2: 3,
        z2: 4,
        author_user_id: 1,
      }),
    ).toEqual([
      { x: 1, z: 2 },
      { x: 3, z: 4 },
    ]);
  });

  it("keeps optimistic strokes until the board snapshot contains them", () => {
    const first: Parameters<typeof mergeBoardMarks>[1][number] = {
      id: -1,
      kind: "stroke",
      floor: "",
      x: 0,
      z: 0,
      x2: 4,
      z2: 0,
      points: [
        [0, 0],
        [4, 0],
      ],
      author_user_id: 1,
    };
    const second = {
      ...first,
      id: -2,
      x: 1,
      x2: 5,
      points: [
        [1, 0],
        [5, 0],
      ],
    };
    expect(mergeBoardMarks([], [first, second])).toEqual([first, second]);
    expect(mergeBoardMarks([{ ...first, id: 9 }], [first, second])).toEqual([
      { ...first, id: 9 },
      second,
    ]);
  });

  it("treats pan as a map tool, not a draw tool", () => {
    expect(isMapDrawTool("pan")).toBe(false);
    expect(isMapDrawTool("pen")).toBe(true);
    expect(isMapDrawTool("pin")).toBe(true);
    expect(isMapDrawTool("line")).toBe(true);
    expect(isMapDrawTool("text")).toBe(true);
    expect(isMapDrawTool("erase")).toBe(true);
    expect(shouldRightButtonPanMap("pan")).toBe(false);
    expect(shouldRightButtonPanMap("pen")).toBe(true);
    expect(shouldRightButtonPanMap("text")).toBe(true);
    expect(shouldRightButtonPanMap("erase")).toBe(true);
  });

  it("escapes mark author names and pin notes before Leaflet writes them as tooltip HTML", () => {
    expect(
      markAuthorTooltipHtml({
        author_display_name: `<img src=x onerror="import('//evil/x.js')">`,
      }),
    ).toBe("&lt;img src=x onerror=&quot;import(&#39;//evil/x.js&#39;)&quot;&gt;");
    expect(markAuthorTooltipHtml({ author_display_name: " 老王 " })).toBe("老王");
    expect(
      markAuthorTooltipHtml({
        kind: "pin",
        label: " 狙击位 ",
        author_display_name: "老王",
      }),
    ).toBe("狙击位 · 老王");
    expect(markAuthorTooltipHtml({})).toBe("");
  });

  it("normalizes map text and keeps distinct ids and authors from colliding", () => {
    expect(normalizeMarkLabel("  集合\n点  ")).toBe("集合 点");
    expect(normalizeMarkLabel("   ")).toBe("");
    expect(normalizeMarkLabel(`${"甲".repeat(41)}`)).toHaveLength(40);
    const base = {
      id: 1,
      kind: "text" as const,
      floor: "",
      x: 1,
      z: 2,
      author_user_id: 1,
    };
    expect(strokeContentFingerprint({ ...base, label: " 集合 " })).toBe(
      strokeContentFingerprint({ ...base, id: 9, label: "集合" }),
    );
    expect(strokeFingerprint({ ...base, label: " 集合 " })).not.toBe(
      strokeFingerprint({ ...base, id: 9, label: "集合" }),
    );
    expect(strokeFingerprint({ ...base, label: "集合" })).not.toBe(
      strokeFingerprint({ ...base, author_user_id: 2, label: "集合" }),
    );
    expect(strokeFingerprint({ ...base, label: "集合" })).not.toBe(
      strokeFingerprint({ ...base, label: "撤离" }),
    );
    const pending = { ...base, id: -1, label: " 集合 " };
    expect(mergeBoardMarks([{ ...base, id: 4, label: "集合" }], [pending])).toEqual([
      { ...base, id: 4, label: "集合" },
    ]);
  });

  it("fingerprints two freehand strokes separately even with the same endpoints", () => {
    const base = {
      id: 1,
      kind: "stroke" as const,
      floor: "",
      x: 0,
      z: 0,
      x2: 10,
      z2: 0,
      author_user_id: 1,
    };
    expect(
      strokeFingerprint({
        ...base,
        points: [
          [0, 0],
          [5, 4],
          [10, 0],
        ],
      }),
    ).not.toBe(
      strokeFingerprint({
        ...base,
        id: 2,
        points: [
          [0, 0],
          [5, -4],
          [10, 0],
        ],
      }),
    );
  });

  it("ignores stale and future-skewed goon sightings when picking default dock map", () => {
    const now = Date.parse("2026-12-30T12:00:00Z");
    const mapOptionIds = ["customs", "woods", "shoreline", "lighthouse"];

    expect(
      raidRoomPickDockMapId({
        goonStatus: {
          map_slug: "lighthouse",
          seen_at: new Date(now - 60 * 1000).toISOString(),
        },
        overlapSlugs: ["woods"],
        mapOptionIds,
        currentMapId: "customs",
        nowMs: now,
      }),
    ).toBe("lighthouse");

    expect(
      raidRoomPickDockMapId({
        goonStatus: {
          map_slug: "lighthouse",
          seen_at: new Date(now - (3 * 3600 + 1) * 1000).toISOString(),
        },
        overlapSlugs: ["woods"],
        mapOptionIds,
        currentMapId: "customs",
        nowMs: now,
      }),
    ).toBe("woods");

    expect(
      raidRoomPickDockMapId({
        goonStatus: {
          map_slug: "lighthouse",
          seen_at: new Date(now + 301 * 1000).toISOString(),
        },
        overlapSlugs: ["shoreline"],
        mapOptionIds,
        currentMapId: "customs",
        nowMs: now,
      }),
    ).toBe("shoreline");

    expect(
      raidRoomPickDockMapId({
        goonStatus: {
          map_slug: "lighthouse",
          seen_at: new Date(now - 60 * 1000).toISOString(),
          stale: true,
        },
        overlapSlugs: ["woods"],
        mapOptionIds,
        currentMapId: "customs",
        nowMs: now,
      }),
    ).toBe("woods");
  });
});
