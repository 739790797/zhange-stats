// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import { claimTarkovProgressOwner } from "../model/tarkovProgressOwner";
import { TarkovGameModeProvider } from "../providers/tarkovGameModeProvider";
import {
  getTarkovGameMode,
  persistTarkovGameMode,
  TARKOV_GAME_MODE_STORAGE_KEY,
} from "../model/tarkovGameMode";
import {
  raidPrepObjectiveDoneScope,
  readRaidPrepObjectiveDoneWithLegacy,
} from "../model/tarkovRaidPrep";
import type { TarkovRaidRoomDetail } from "../api/guidesApi";
import { RAID_ROOM_WS_PING_MS, writeRaidRoomViewMap } from "../model/tarkovRaidRooms";
import { useRaidRoomLiveStore } from "../providers/tarkovRaidRoomLiveStore";
import { TarkovRaidRoomPanel } from "./TarkovRaidRoomPanel";
import type { TarkovRaidSessionMap } from "./TarkovRaidSessionMap";
import type { TarkovRaidWorkspace } from "./TarkovRaidWorkspace";

const http = vi.hoisted(() => ({
  prep: vi.fn(),
  state: vi.fn(),
  save: vi.fn(),
  task: vi.fn(),
  read: vi.fn(),
  mark: vi.fn(),
  progress: vi.fn(),
  join: vi.fn(),
}));
vi.mock("../api/guidesApi", async (actual) => ({
  ...(await actual<typeof import("../api/guidesApi")>()),
  fetchTarkovRaidRoom: http.read,
  joinTarkovRaidRoom: http.join,
  putTarkovRaidRoomTaskProgress: http.progress,
  addTarkovRaidRoomMark: http.mark,
  fetchTarkovRaidPrep: http.prep,
  putTarkovRaidPrepState: http.save,
  addTarkovTaskObjectiveDone: http.task,
  removeTarkovTaskObjectiveDone: http.task,
  markTarkovRaidRoomObjectivesDone: () => new Promise(() => {}),
  unmarkTarkovRaidRoomObjectiveDone: () => new Promise(() => {}),
  fetchTarkovTaskDonesFor: async () => ({}),
  fetchTarkovRaidPrepState: http.state,
  fetchTarkovMapDetail: () => new Promise(() => {}),
  fetchTarkovTaskDones: async () => ({}),
}));
vi.mock("./TarkovRaidWorkspace", () => ({
  TarkovRaidWorkspace: ({ belowBar, map }: ComponentProps<typeof TarkovRaidWorkspace>) =>
    createElement("main", null, belowBar, map),
}));
vi.mock("./TarkovRaidSessionMap", () => ({
  TarkovRaidSessionMap: ({
    publicId,
    members,
    boardMarks,
    wsGen,
    onPin,
    questSkippedByTask,
    onQuestCompleteObjective,
    topLeft,
  }: ComponentProps<typeof TarkovRaidSessionMap>) =>
    createElement(
      "section",
      null,
      topLeft,
      createElement(
        "button",
        {
          id: "step",
          "aria-pressed": !!questSkippedByTask?.get("one")?.has("step"),
          onClick: () => onQuestCompleteObjective?.("one", "step"),
        },
        "step",
      ),
      createElement(
        "output",
        { "data-testid": "board" },
        JSON.stringify({
          publicId,
          generation: wsGen,
          members: (members ?? []).map((row) => [
            row.user_id,
            "online" in row && row.online,
            "clients" in row ? (row.clients ?? []) : [],
          ]),
          marks: (boardMarks ?? []).map((row) => row.id),
        }),
      ),
      createElement(
        "button",
        { onClick: () => onPin?.({ floor: "ground", x: 1, z: 2 }) },
        "synthetic pin",
      ),
    ),
}));
vi.mock("./TarkovRaidRoomChannelRoster", () => ({
  TarkovRaidRoomChannelRoster: ({
    title,
    actions,
  }: {
    title: string;
    actions: import("react").ReactNode;
  }) => createElement("div", null, createElement("h1", null, title), actions),
}));
vi.mock("./TarkovLogSyncRangeModal", () => ({ TarkovLogSyncRangeModal: () => null }));
vi.mock("antd", () => ({
  Alert: ({ message, description }: { message: string; description?: import("react").ReactNode }) =>
    createElement("div", null, message, description),
  Input: {},
  Modal: () => null,
  Spin: () => null,
  message: {},
}));

class RoomSocket {
  static OPEN = 1;
  readyState = 0;
  sent: { event: string; map_id?: string }[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  constructor(readonly url: string) {
    sockets.push(this);
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  open() {
    this.readyState = RoomSocket.OPEN;
    this.onopen?.();
  }
  close(code = 1000) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  frame(payload: object) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

function gate<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

const alpha = "synth-a";
const beta = "synth-b";
const mark = (id: number) => ({
  id,
  kind: "pin",
  label: "",
  map_slug: "customs",
  floor: "ground",
  x: 1,
  z: 2,
  author_user_id: 2,
  author_display_name: "Guest",
});
function room(
  publicId: string,
  seq: number,
  markIds: number[] = [],
  title = String(seq),
): TarkovRaidRoomDetail {
  return {
    public_id: publicId,
    seq,
    title,
    can_edit: true,
    game_mode: "pvp",
    listed: true,
    has_password: false,
    host_display_name: "Host",
    host_user_id: 1,
    is_member: true,
    is_host: true,
    map_slug: "customs",
    max_members: 8,
    member_count: 2,
    members: [1, 2].map((user_id) => ({
      user_id,
      display_name: user_id === 1 ? "Host" : "Guest",
      in_room: true,
      is_host: user_id === 1,
      online: false,
    })),
    marks: markIds.map(mark),
  };
}

let sockets: RoomSocket[];
let clients: { unmount(): void }[];
function panel() {
  const query = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Infinity, retry: false },
      mutations: { gcTime: Infinity },
    },
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  let mounted = true;
  const result = {
    query,
    render(publicId: string) {
      writeRaidRoomViewMap(publicId, "customs");
      act(() =>
        root.render(
          createElement(
            MemoryRouter,
            null,
            createElement(
              QueryClientProvider,
              { client: query },
              createElement(
                TarkovGameModeProvider,
                null,
                createElement(TarkovRaidRoomPanel, { publicId }),
              ),
            ),
          ),
        ),
      );
    },
    board() {
      return JSON.parse(host.querySelector('[data-testid="board"]')?.textContent || "null");
    },
    title() {
      return host.querySelector("h1")?.textContent;
    },
    text() {
      return host.textContent;
    },
    join() {
      const button = [...host.querySelectorAll("button")].find(
        (row) => row.textContent === "加入房间",
      );
      expect(button).toBeDefined();
      act(() => button!.click());
    },
    checked() {
      return host.querySelector("#step")?.getAttribute("aria-pressed");
    },
    toggle() {
      act(() => host.querySelector<HTMLButtonElement>("#step")!.click());
    },
    pin() {
      act(() =>
        [...host.querySelectorAll("button")]
          .find((row) => row.textContent === "synthetic pin")
          ?.click(),
      );
    },
    unmount() {
      if (!mounted) return;
      mounted = false;
      act(() => root.unmount());
      query.clear();
    },
  };
  clients.push(result);
  return result;
}

const roomKey = (id: string) => ["guides-tarkov-raid-room", id];
async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
}
async function start(publicId = alpha) {
  const initial = gate<TarkovRaidRoomDetail>();
  http.read.mockReturnValueOnce(initial.promise);
  const client = panel();
  client.render(publicId);
  expect(http.read).toHaveBeenLastCalledWith(publicId);
  expect(sockets).toHaveLength(0);
  initial.resolve(room(publicId, 8));
  await flush();
  expect(sockets).toHaveLength(1);
  const socket = sockets[0]!;
  act(() => socket.open());
  expect(socket.sent).toEqual([{ event: "auth", client: "web" }]);
  return { client, socket };
}

function snapshot(socket: RoomSocket, detail: TarkovRaidRoomDetail, outer?: number) {
  act(() =>
    socket.frame({
      event: "snapshot",
      seq: outer,
      snapshot: detail,
      online_user_ids: [1, 2],
      online_clients: [
        { user_id: 1, clients: ["web"] },
        { user_id: 2, clients: ["web", "desktop"] },
      ],
    }),
  );
}
function draft(socket: RoomSocket) {
  act(() =>
    socket.frame({
      event: "draw_draft",
      user_id: 2,
      floor: "ground",
      map_id: "customs",
      points: [
        [1, 2],
        [3, 4],
      ],
    }),
  );
}
function expectDrafts(ids: number[]) {
  expect(useRaidRoomLiveStore.getState().drafts.map(({ userId }) => userId)).toEqual(ids);
}

beforeEach(() => {
  localStorage.clear();
  claimTarkovProgressOwner(localStorage, 1);
  persistTarkovGameMode("pvp");
  http.prep.mockReset().mockResolvedValue({ items: [{ id: "one" }] });
  http.state.mockReset().mockImplementation(() => new Promise(() => {}));
  http.save.mockReset().mockImplementation(async (map, body, mode = getTarkovGameMode()) => ({
    ...body,
    map,
    game_mode: mode,
  }));
  http.task.mockReset().mockImplementation(() => new Promise(() => {}));
  sockets = [];
  clients = [];
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("WebSocket", RoomSocket);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  http.read.mockReset();
  http.join.mockReset();
  http.mark.mockReset();
  http.progress.mockReset().mockImplementation(() => new Promise(() => {}));
  useAuthStore.setState({
    user: {
      id: 1,
      username: "host",
      display_name: "Host",
      email: "host@example.test",
      email_verified: true,
      role: "member",
      is_admin: false,
      avatar_url: "",
      created_at: "2026-01-01T00:00:00Z",
    },
  });
});
afterEach(() => {
  for (const client of clients) client.unmount();
  useRaidRoomLiveStore.getState().bind("");
  useAuthStore.setState({ user: null });
  localStorage.clear();
  persistTarkovGameMode("pvp");
  writeRaidRoomViewMap(alpha, "");
  writeRaidRoomViewMap(beta, "");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("raid room Panel and Session", () => {
  it.each(["previous", undefined, "current"])(
    "从 %s 服务的预览主动加入，成功后能建立连接，旧预览不覆盖新首帧",
    async (generation) => {
      const preview = {
        ...room(alpha, 0),
        service_generation: generation,
        is_member: false,
        is_host: false,
        host_user_id: 2,
        members: [],
      };
      http.read.mockResolvedValueOnce(preview);
      const client = panel();
      client.render(alpha);
      await flush();
      expect(sockets).toHaveLength(0);
      expect(client.text()).toContain("加入房间");
      http.join.mockResolvedValueOnce({ ...room(alpha, 1), service_generation: "current" });
      client.join();
      await flush();
      expect(sockets).toHaveLength(1);
      const socket = sockets[0]!;
      act(() => {
        socket.open();
        socket.frame({ event: "service_generation", service_generation: "current" });
      });
      snapshot(socket, room(alpha, 11, [11]));
      client.query.setQueryData(roomKey(alpha), { ...preview, title: "late" });
      await flush();
      expect(client.text()).not.toContain("加入房间");
      expect(client.board()).toMatchObject({ generation: 1, marks: [11] });
      expect(socket.readyState).toBe(RoomSocket.OPEN);
    },
  );

  it.each(["wrong-room", "missing-seat"])(
    "跨代加入回包不能为错误房间或缺少本人座位的响应建立连接（%s）",
    async (reason) => {
      http.read.mockResolvedValueOnce({
        ...room(alpha, 0),
        service_generation: "old",
        members: [],
        is_member: false,
      });
      const client = panel();
      client.render(alpha);
      await flush();
      const next = room(reason === "wrong-room" ? beta : alpha, 1);
      http.join.mockResolvedValueOnce({
        ...next,
        service_generation: "new",
        members: reason === "missing-seat" ? [] : next.members,
      });
      client.join();
      await flush();
      expect(client.text()).toContain("加入房间");
      expect(sockets).toHaveLength(0);
    },
  );

  it("加入请求迟到时，不能替换已连接的新服务快照", async () => {
    const preview = { ...room(alpha, 0), service_generation: "old", members: [], is_member: false };
    http.read.mockResolvedValueOnce(preview);
    const client = panel();
    client.render(alpha);
    await flush();
    const pending = gate<TarkovRaidRoomDetail>();
    http.join.mockReturnValueOnce(pending.promise);
    client.join();
    await flush();
    client.query.setQueryData(roomKey(alpha), { ...room(alpha, 1), service_generation: "old" });
    await flush();
    const socket = sockets[0]!;
    act(() => {
      socket.open();
      socket.frame({ event: "service_generation", service_generation: "current" });
    });
    snapshot(socket, room(alpha, 11, [11]));
    pending.resolve({ ...room(alpha, 55, [55]), service_generation: "old" });
    await flush();
    expect(client.board()).toMatchObject({ generation: 1, marks: [11] });
    expect(sockets).toHaveLength(1);
  });

  it("observes pre-snapshot updates and gives the outer sequence precedence", async () => {
    const { client, socket } = await start();
    draft(socket);
    expectDrafts([2]);
    act(() => socket.frame({ event: "mark_add", seq: 9, mark: mark(9) }));
    expect(client.board()).toMatchObject({ publicId: alpha, generation: 0, marks: [9] });
    expectDrafts([]);
    snapshot(socket, room(alpha, 8, [11], "outer 11"), 11);
    act(() => socket.frame({ event: "mark_add", seq: 10, mark: mark(10) }));
    expect(client.title()).toBe("outer 11");
    expect(client.board()).toEqual({
      publicId: alpha,
      generation: 1,
      members: [
        [1, true, ["web"]],
        [2, true, ["web", "desktop"]],
      ],
      marks: [11],
    });
    expectDrafts([]);
    expect(socket.sent.slice(1)).toEqual([
      { event: "ping" },
      { event: "view_map", map_id: "customs" },
    ]);
    await flush(RAID_ROOM_WS_PING_MS);
    expect(socket.sent.filter((row) => row.event === "ping")).toHaveLength(2);
    expect(sockets).toHaveLength(1);
  });

  it.each(["WS first", "HTTP first"])(
    "converges on WS 11 when a query returns HTTP 10 (%s)",
    async (order) => {
      const { client, socket } = await start();
      const pending = gate<TarkovRaidRoomDetail>();
      http.read.mockReturnValueOnce(pending.promise);
      void client.query.refetchQueries({ queryKey: roomKey(alpha) });
      expect(http.read).toHaveBeenCalledTimes(2);
      if (order === "WS first") snapshot(socket, room(alpha, 11, [11]));
      pending.resolve(room(alpha, 10, [10]));
      await flush();
      if (order === "HTTP first") {
        expect(client.title()).toBe("10");
        expect(client.board().marks).toEqual([10]);
        snapshot(socket, room(alpha, 11, [11]));
      }
      expect(client.title()).toBe("11");
      expect(client.board()).toEqual({
        publicId: alpha,
        generation: 1,
        members: [
          [1, true, ["web"]],
          [2, true, ["web", "desktop"]],
        ],
        marks: [11],
      });
      expect(sockets).toHaveLength(1);
    },
  );

  it.each(["WS first", "HTTP first", "progress", "missing", "zero", "equal", "other room"])(
    "orders delayed HTTP writes and keeps viewer and presence (%s)",
    async (order) => {
      const pending = gate<TarkovRaidRoomDetail>();
      if (order === "progress") http.progress.mockReturnValueOnce(pending.promise);
      const { client, socket } = await start();
      if (order === "progress") {
        expect(http.progress).toHaveBeenCalledTimes(1);
      } else {
        http.mark.mockReturnValueOnce(pending.promise);
        client.pin();
        expect(http.mark).toHaveBeenCalledWith(alpha, { kind: "pin", floor: "ground", x: 1, z: 2 });
      }
      const latest = { ...room(alpha, 11, [11]), host_user_id: 2 };
      if (order !== "HTTP first") snapshot(socket, latest);
      const response = room(
        order === "other room" ? beta : alpha,
        order === "other room" ? 20 : order === "zero" ? 0 : order === "equal" ? 11 : 10,
        [10],
        "HTTP",
      );
      if (order === "missing") Reflect.deleteProperty(response, "seq");
      pending.resolve(response);
      await flush();
      if (order === "HTTP first") {
        expect(client.title()).toBe("HTTP");
        expect(client.text()).toContain("房间管理");
        snapshot(socket, latest);
      }
      const equal = order === "equal";
      expect(client.title()).toBe(equal ? "HTTP" : "11");
      expect(client.text()?.includes("房间管理")).toBe(equal);
      act(() => socket.frame({ event: "mark_add", seq: 10, mark: mark(9) }));
      expect(client.board()).toMatchObject({
        marks: equal ? [10] : [11],
        members: [
          [1, true, ["web"]],
          [2, true, ["web", "desktop"]],
        ],
      });
    },
  );

  it("keeps the same generation watermark on reconnect and ignores retired sockets", async () => {
    const { client, socket } = await start();
    snapshot(socket, room(alpha, 11, [11]));
    http.read.mockResolvedValueOnce(room(alpha, 10, [10]));
    act(() => socket.close(1006));
    expect(http.read).toHaveBeenCalledTimes(2);
    await flush(998);
    expect(sockets).toHaveLength(1);
    await flush();
    expect(sockets).toHaveLength(2);
    const replacement = sockets[1]!;
    act(() => replacement.open());
    snapshot(replacement, room(alpha, 1, [1]));
    expect(client.board()).toMatchObject({ publicId: alpha, generation: 2, marks: [11] });
    expect(client.title()).toBe("11");
    draft(socket);
    expectDrafts([]);
    act(() => socket.frame({ event: "mark_add", seq: 12, mark: mark(12) }));
    expect(client.board().marks).toEqual([11]);
    expectDrafts([]);
    const sent = replacement.sent.length;
    client.unmount();
    await flush(2 * RAID_ROOM_WS_PING_MS);
    expect(replacement.sent).toHaveLength(sent);
    expect(sockets.map((row) => row.readyState)).toEqual([3, 3]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([4401, 4403, 4404, 4429, 1009])(
    "surfaces terminal close %s and leaves no retry",
    async (code) => {
      const { client, socket } = await start();
      snapshot(socket, room(alpha, 11, [11]));
      http.read.mockResolvedValueOnce(room(alpha, 11, [11]));
      act(() => socket.close(code));
      await flush(1000);
      expect(sockets).toHaveLength(1);
      expect(client.text()).toContain("同步已停止");
      expect(client.board()).toMatchObject({ publicId: alpha, marks: [11] });
      expect(http.read).toHaveBeenCalledTimes(code === 4401 || code === 4429 ? 1 : 2);
      client.unmount();
      await flush(2 * RAID_ROOM_WS_PING_MS);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([0, 1])(
    "accepts the new service first frame at %i and ignores prior HTTP",
    async (seq) => {
      const { client, socket } = await start();
      expect(socket.url).toContain("with_generation=1");
      act(() => socket.frame({ event: "service_generation", service_generation: "old" }));
      snapshot(socket, room(alpha, 11, [11]));
      const pending = gate<TarkovRaidRoomDetail>();
      http.mark.mockReturnValueOnce(pending.promise);
      client.pin();
      http.read.mockResolvedValueOnce({ ...room(alpha, 12, [12]), service_generation: "old" });
      act(() => socket.close(1006));
      await flush(1000);
      const replacement = sockets[1]!;
      act(() => {
        replacement.open();
        replacement.frame({ event: "service_generation", service_generation: "new" });
      });
      snapshot(replacement, { ...room(alpha, seq, [1]), host_user_id: 2 }, 0);
      pending.resolve({ ...room(alpha, 55, [55]), service_generation: "old" });
      await flush();
      expect(client.title()).toBe(String(seq));
      expect(client.text()).not.toContain("房间管理");
      expect(client.board()).toMatchObject({
        marks: [1],
        members: [
          [1, true, ["web"]],
          [2, true, ["web", "desktop"]],
        ],
      });
      act(() => replacement.frame({ event: "mark_add", seq: 2, mark: mark(2) }));
      expect(client.board().marks).toEqual([1, 2]);
    },
  );

  it("clears live drafts on room switch and rejects prior room callbacks", async () => {
    const { client, socket } = await start();
    snapshot(socket, room(alpha, 11, [11]));
    draft(socket);
    expectDrafts([2]);
    const pending = gate<TarkovRaidRoomDetail>();
    http.mark.mockReturnValueOnce(pending.promise);
    client.pin();
    http.read.mockResolvedValueOnce(room(beta, 1, [1]));
    client.render(beta);
    await flush();
    expect(sockets.map((row) => row.readyState)).toEqual([3, 0]);
    expect(useRaidRoomLiveStore.getState().roomId).toBe(beta);
    expectDrafts([]);
    const next = sockets[1]!;
    expect(next.url).toContain(beta);
    act(() => next.open());
    snapshot(next, room(beta, 2, [2]));
    expect(client.board()).toMatchObject({ publicId: beta, generation: 1, marks: [2] });
    snapshot(socket, room(alpha, 13, [13]));
    pending.resolve(room(alpha, 14, [14]));
    await flush();
    expect(useRaidRoomLiveStore.getState().roomId).toBe(beta);
    expect(client.title()).toBe("2");
    expect(client.board()).toMatchObject({ publicId: beta, generation: 1, marks: [2] });
  });

  it("keeps the remaining tab live when one of two connections exits", async () => {
    const { client: first, socket: firstSocket } = await start();
    http.read.mockResolvedValueOnce(room(alpha, 8));
    const second = panel();
    second.render(alpha);
    await flush();
    const secondSocket = sockets[1]!;
    act(() => secondSocket.open());
    for (const socket of [firstSocket, secondSocket]) snapshot(socket, room(alpha, 11, [11]));
    expect(second.board()).toEqual(first.board());
    expect(sockets.filter((socket) => socket.readyState === RoomSocket.OPEN)).toHaveLength(2);
    first.unmount();
    act(() =>
      secondSocket.frame({
        event: "presence",
        seq: 12,
        online_user_ids: [1],
        online_clients: [{ user_id: 1, clients: ["web"] }],
      }),
    );
    expect(second.board()).toEqual({
      publicId: alpha,
      generation: 1,
      members: [
        [1, true, ["web"]],
        [2, false, []],
      ],
      marks: [11],
    });
    const firstSent = firstSocket.sent.length;
    const secondSent = secondSocket.sent.length;
    await flush(RAID_ROOM_WS_PING_MS);
    expect(firstSocket.sent).toHaveLength(firstSent);
    expect(secondSocket.sent).toHaveLength(secondSent + 1);
    expect(sockets.map((socket) => socket.readyState)).toEqual([3, 1]);
    second.unmount();
    await flush(RAID_ROOM_WS_PING_MS);
    expect(sockets.map((socket) => socket.readyState)).toEqual([3, 3]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

const step = { task_id: "one", objective_id: "step" };
const prep = (game_mode: string, checked = false) => ({
  map: "customs",
  game_mode,
  selected: ["one"],
  objective_dones: checked ? [step] : [],
  key_brings: ["key"],
});
function markedRoom(seq: number, game_mode: string) {
  return {
    ...room(alpha, seq),
    game_mode,
    objective_dones: [{ ...step, user_id: 1, display_name: "Host" }],
  };
}
function storedStep(mode: string) {
  return !!readRaidPrepObjectiveDoneWithLegacy(raidPrepObjectiveDoneScope("customs", mode, 1))
    .get("one")
    ?.has("step");
}
describe("房间步骤与个人备战的模式隔离", () => {
  it("跨标签切换由成员房间自动对齐，绝不把房间步骤和进度写入另一模式", async () => {
    http.state.mockImplementation(async (_map, mode = getTarkovGameMode()) => prep(mode));
    const { socket } = await start();
    snapshot(socket, markedRoom(10, "pvp"));
    await flush(705);
    localStorage.setItem(TARKOV_GAME_MODE_STORAGE_KEY, "pve");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: TARKOV_GAME_MODE_STORAGE_KEY }));
    });
    await flush(705);
    expect(getTarkovGameMode()).toBe("pvp");
    expect(storedStep("pve")).toBe(false);
    expect(http.progress).toHaveBeenCalledTimes(1);
    expect(http.save.mock.calls.map((call) => call[2])).toEqual(["pvp"]);
    expect(sockets).toHaveLength(1);
  });
  it("同图同负载仍分别保存，回到已保存的模式不重复写", async () => {
    http.state.mockImplementation(async (_map, mode = getTarkovGameMode()) => prep(mode));
    const { socket } = await start();
    snapshot(socket, markedRoom(10, "pvp"));
    await flush(705);
    for (const [i, mode] of ["pve", "pvp", "pve", "pvp"].entries()) {
      snapshot(socket, markedRoom(11 + i, mode));
      await flush();
      await flush(705);
      expect(getTarkovGameMode()).toBe(mode);
    }
    expect(http.save).toHaveBeenCalledTimes(2);
    expect(http.save.mock.calls).toEqual(
      ["pvp", "pve"].map((mode) => [
        "customs",
        { selected: ["one"], objective_dones: [step], key_brings: ["key"] },
        mode,
      ]),
    );
    expect(sockets).toHaveLength(1);
  });
  it("手动取消一个步骤后，另一个模式仍能恢复该步骤，旧请求不能覆盖新账", async () => {
    const pending = gate<object>();
    http.task.mockReturnValueOnce(pending.promise);
    http.state.mockImplementation(async (_map, mode = getTarkovGameMode()) => prep(mode, true));
    const { client, socket } = await start();
    await flush();
    expect(client.checked()).toBe("true");
    client.toggle();
    expect(client.checked()).toBe("false");
    snapshot(socket, { ...room(alpha, 11), game_mode: "pve" });
    await flush();
    await flush();
    expect(client.checked()).toBe("true");
    pending.resolve({ objective_dones: [step] });
    await flush(705);
    expect(client.query.getQueryData(["guides-tarkov-task-dones", "pvp"])).toMatchObject({
      objective_dones: [],
    });
    expect(http.save.mock.calls).toEqual([
      ["customs", { selected: ["one"], objective_dones: [], key_brings: ["key"] }, "pvp"],
    ]);
  });
  it.each([{ map: "woods" }, { game_mode: "pve" }])(
    "忽略归属错误的个人档案 %o",
    async (mismatch) => {
      http.state.mockResolvedValue({ ...prep("pvp", true), ...mismatch });
      const { client } = await start();
      await flush(705);
      expect(client.checked()).toBe("false");
      client.toggle();
      await flush(705);
      expect(http.save).not.toHaveBeenCalled();
    },
  );
  it("模式切换淘汰旧定时写，重新登录后也不写", async () => {
    http.state.mockImplementation(async (_map, mode = getTarkovGameMode()) => prep(mode));
    const { socket } = await start();
    snapshot(socket, markedRoom(10, "pvp"));
    await flush(500);
    snapshot(socket, markedRoom(11, "pve"));
    await flush(300);
    claimTarkovProgressOwner(localStorage, 2, 1);
    claimTarkovProgressOwner(localStorage, 1, 2);
    await flush(705);
    expect(http.save).not.toHaveBeenCalled();
  });
});

it("同一模式的慢请求不重复发送，撤销仍立即保存，旧确认不能覆盖本次结果", async () => {
  http.state.mockResolvedValue(prep("pvp"));
  const pending = gate<object>();
  http.save.mockReturnValueOnce(pending.promise);
  const { client } = await start();
  await flush();
  client.toggle();
  await flush(705);
  expect(http.save).toHaveBeenCalledTimes(1);
  client.toggle();
  expect(http.save).toHaveBeenCalledTimes(2);
  await flush();
  pending.resolve(prep("pvp", true));
  await flush(705);
  expect(client.checked()).toBe("false");
  expect(
    client.query.getQueryData(["guides-tarkov-raid-prep-state", "pvp", "customs"]),
  ).toMatchObject({ objective_dones: [] });
  expect(http.save.mock.calls.map((call) => call[1].objective_dones)).toEqual([[step], []]);
});
it("切模式后迟到的个人保存确认不进入旧模式缓存，当前模式独立保留钥匙和选择", async () => {
  http.state.mockImplementation(async (_map, mode = getTarkovGameMode()) =>
    mode === "pvp" ? prep(mode) : { ...prep(mode), selected: [], key_brings: ["pve-key"] },
  );
  const pending = gate<object>();
  http.save.mockReturnValueOnce(pending.promise);
  const { client, socket } = await start();
  await flush();
  client.toggle();
  snapshot(socket, { ...room(alpha, 11), game_mode: "pve" });
  await flush();
  await flush();
  expect(client.checked()).toBe("false");
  client.toggle();
  await flush();
  pending.resolve(prep("pvp", true));
  await flush(705);
  expect(
    client.query.getQueryData(["guides-tarkov-raid-prep-state", "pvp", "customs"]),
  ).toMatchObject({ objective_dones: [] });
  expect(
    client.query.getQueryData(["guides-tarkov-raid-prep-state", "pve", "customs"]),
  ).toMatchObject({ objective_dones: [step], key_brings: ["pve-key"], selected: [] });
  expect(http.save.mock.calls.map((call) => call[2])).toEqual(["pvp", "pve"]);
});

it("房间地图版本变化时只重新请求已认领任务的点位", async () => {
  http.read.mockResolvedValueOnce({ ...room(alpha, 1), claims: [{ task_id: "one", user_id: 1 }] });
  const client = panel();
  client.render(alpha);
  await flush(5);
  await flush(5);
  http.prep.mockClear();
  await act(async () => {
    client.query.setQueryData(["guides-tarkov-map", "pvp", "customs"], { synced_at: "new" });
  });
  await flush(5);
  expect(http.prep).toHaveBeenCalledWith({
    map: "customs",
    gameMode: "pvp",
    geometry: true,
    ids: ["one"],
  });
});

describe("Wave 3 Worker 2 (RF-108, RF-109, RF-112)", () => {
  it("RF-108: accepts new server_epoch first frame with lower seq and rejects stale epoch incremental", async () => {
    const { client, socket } = await start();
    act(() =>
      socket.frame({
        event: "snapshot",
        seq: 0,
        server_epoch: "epoch-1",
        is_handshake: true,
        snapshot: room(alpha, 11, [11], "old"),
        online_user_ids: [1, 2],
      }),
    );
    expect(client.title()).toBe("old");
    http.read.mockResolvedValueOnce({
      ...room(alpha, 11, [11], "old"),
      server_epoch: "epoch-1",
    });
    act(() => socket.close(1006));
    await flush(1000);
    const replacement = sockets[1]!;
    act(() => replacement.open());
    act(() =>
      replacement.frame({
        event: "snapshot",
        seq: 0,
        server_epoch: "epoch-2",
        is_handshake: true,
        snapshot: room(alpha, 1, [1], "new"),
        online_user_ids: [1, 2],
      }),
    );
    expect(client.title()).toBe("new");
    expect(client.board().marks).toEqual([1]);
    // 旧代次增量必须被拒绝
    act(() =>
      replacement.frame({
        event: "mark_add",
        server_epoch: "epoch-1",
        seq: 99,
        mark: mark(99),
      }),
    );
    expect(client.board().marks).toEqual([1]);
    // 同新代次更高 seq 正常接纳
    act(() =>
      replacement.frame({
        event: "mark_add",
        server_epoch: "epoch-2",
        seq: 2,
        mark: mark(2),
      }),
    );
    expect(client.board().marks).toEqual([1, 2]);
  });

  it("RF-109: does not re-initialize connection on business snapshot broadcast", async () => {
    const { client, socket } = await start();
    act(() =>
      socket.frame({
        event: "snapshot",
        seq: 0,
        is_handshake: true,
        snapshot: room(alpha, 11, [11], "init"),
        online_user_ids: [1, 2],
        log_phases: [{ user_id: 2, kind: "raid_started", map_id: "customs" }],
      }),
    );
    expect(client.board().generation).toBe(1);
    const sentAfterInit = socket.sent.length;
    expect(socket.sent.filter((row) => row.event === "ping")).toHaveLength(1);
    expect(socket.sent.filter((row) => row.event === "view_map")).toHaveLength(1);

    // 业务 snapshot 广播（非握手，缺 log_phases/player_fixes）
    act(() =>
      socket.frame({
        event: "snapshot",
        seq: 12,
        is_handshake: false,
        snapshot: room(alpha, 12, [12], "biz"),
        online_user_ids: [1, 2],
      }),
    );
    expect(client.title()).toBe("biz");
    expect(client.board().generation).toBe(1);
    expect(socket.sent).toHaveLength(sentAfterInit);
  });

  it("RF-112: clears stale remote drafts on same-room reconnect, presence drop, member_leave, TTL, and unmount", async () => {
    const { client, socket } = await start();
    snapshot(socket, room(alpha, 11, [11]));
    draft(socket);
    act(() =>
      socket.frame({
        event: "draw_draft",
        user_id: 3,
        floor: "ground",
        map_id: "woods",
        points: [
          [1, 2],
          [3, 4],
        ],
      }),
    );
    expectDrafts([2, 3]);

    // 跨地图清板只清对应地图
    act(() => socket.frame({ event: "board_clear", seq: 12, map_slug: "customs", marks: [] }));
    expectDrafts([3]);

    // 离线 presence 移除对应草图
    draft(socket);
    expectDrafts([3, 2]);
    act(() => socket.frame({ event: "presence", seq: 13, online_user_ids: [1, 3] }));
    expectDrafts([3]);

    // member_leave 移除离座成员草图
    act(() => socket.frame({ event: "member_leave", seq: 14, user_id: 3 }));
    expectDrafts([]);

    // 同房重连首帧清理残留草图
    draft(socket);
    expectDrafts([2]);
    http.read.mockResolvedValueOnce(room(alpha, 11, [11]));
    act(() => socket.close(1006));
    await flush(1000);
    const replacement = sockets[1]!;
    act(() => replacement.open());
    snapshot(replacement, room(alpha, 15, [15]));
    expectDrafts([]);

    // 短有效期到期自动清理
    draft(replacement);
    expectDrafts([2]);
    await flush(15_000);
    expectDrafts([]);

    // 卸载清理草图且无悬空定时器
    draft(replacement);
    expectDrafts([2]);
    client.unmount();
    expectDrafts([]);
    await flush(2 * RAID_ROOM_WS_PING_MS);
    expect(vi.getTimerCount()).toBe(0);
  });
});
