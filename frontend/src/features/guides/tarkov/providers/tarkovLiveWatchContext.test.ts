// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import type { TarkovRaidLogImport } from "../api/guidesApi";
import { useTarkovLiveWatch, useTarkovLastLogPhase } from "../hooks/useTarkovLiveWatch";
import { useTarkovLogSyncDialog } from "../hooks/useTarkovLogSyncDialog";
import type { ReadableDir, ReadableEntry } from "../model/tarkovGameLogAccess";
import { TARKOV_SCREENSHOT_POLL_MS } from "../model/tarkovGameLogs";
import { TARKOV_LIVE_DIRS_EVENT } from "../model/tarkovLiveWatch";
import { claimTarkovProgressOwner } from "../model/tarkovProgressOwner";
import {
  loadQuestProfileId,
  loadTaskDoneIds,
  loadTaskFailedIds,
  loadTaskStartedIds,
  saveQuestProfileId,
  saveTaskDoneIds,
} from "../model/tarkovTaskTree";
import { TarkovLiveWatchProvider } from "./tarkovLiveWatchContext";

const edges = vi.hoisted(() => ({
  binding: vi.fn(),
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../model/tarkovGameLogAccess", async (actual) => ({
  ...(await actual<typeof import("../model/tarkovGameLogAccess")>()),
  loadTarkovDirectoryBinding: edges.binding,
}));
vi.mock("@/shared/api/http", () => ({
  client: { get: edges.get, post: edges.post, put: edges.put },
}));
vi.mock("antd", () => ({ message: { success: edges.success, error: edges.error } }));
vi.mock("../components/TarkovLogSyncReviewModal", () => ({ TarkovLogSyncReviewModal: () => null }));
vi.mock("../components/tarkovQuestResetConfirm", () => ({ confirmTarkovQuestReset: vi.fn() }));
vi.mock("../hooks/useTarkovTaskAccountSync", () => ({
  useTarkovTaskAccountSync: () => undefined,
  TASK_DONES_QUERY_KEY: "task-dones",
  adoptAccountTaskLedger: vi.fn(),
}));
vi.mock("@/features/auth/model/authStore", async () => {
  const { create } = await import("zustand");
  return { useAuthStore: create(() => ({ user: null })) };
});

const profile = "aa11bb22cc33dd44ee55ff66";
const folder = "log_2024.02.05_19-00-00_0.14.0.0.28375";
const newer = folder.replace("19-00", "21-00");
const range = { from: "2024-02-05", to: "2024-02-06", all: true };
const historyKey = ["guides-tarkov-raid-logs", "history"];
function historyFor(id: number | null | undefined) {
  return [{ raid_id: "HIST" + (id ?? "guest"), folder: "old" }];
}
function line(second: number, event: string) {
  const time = new Date(Date.UTC(2024, 1, 5, 19, 0, second)).toISOString().slice(11, 23);
  return "2024-02-05 " + time + " +08:00|0.14.0.0.28375|Info|application|" + event + "\n";
}
const header =
  line(0, "Session mode: regular") + line(1, "SelectProfile ProfileId:" + profile + " AccountId:1");
function raid(n: number, ended = true) {
  const id = "R" + String(n).padStart(5, "0");
  return (
    line(
      3 * n,
      "TRACE-NetworkGameCreate profileStatus: 'Profileid: " +
        profile +
        ", Status: Busy, RaidMode: Online, Location: Shoreline, GameMode: deathmatch, shortId: " +
        id +
        "'",
    ) +
    line(3 * n + 1, "GameStarted") +
    (ended ? finish(n) : "")
  );
}
function finish(n: number) {
  return line(3 * n + 2, "PrepareSelectedProfileLocally ProfileId:" + profile + " AccountId:1");
}
function gate() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function missing(): never {
  throw new DOMException("missing", "NotFoundError");
}
function directory(
  name: string,
  list: () => ReadableEntry[],
  child: (name: string) => ReadableDir = missing,
): ReadableDir {
  return {
    name,
    queryPermission: async () => permission,
    requestPermission: async () => permission,
    async *values() {
      if (permission !== "granted") throw new DOMException("revoked", "NotAllowedError");
      yield* list();
    },
    getDirectoryHandle: async (key) => child(key),
    getFileHandle: async () => missing(),
  };
}
function session(name: string, text: string) {
  const log = {
    text,
    reads: 0,
    stats: 0,
    lists: 0,
    removed: false,
    empty: false,
    beforeList: undefined as (() => void) | undefined,
    wait: undefined as ReturnType<typeof gate> | undefined,
  };
  const file = {
    kind: "file" as const,
    name: "application.log",
    async getFile() {
      log.stats++;
      const bytes = new TextEncoder().encode(log.text);
      const read = async (from = 0, to = bytes.length) => {
        log.reads++;
        await log.wait?.promise;
        return bytes.slice(from, to).buffer;
      };
      return {
        name: file.name,
        size: bytes.length,
        lastModified: bytes.length,
        arrayBuffer: () => read(),
        slice: (from: number, to?: number) => ({ arrayBuffer: () => read(from, to) }),
      } as File;
    },
  };
  const dir = directory(name, () => {
    log.lists++;
    log.beforeList?.();
    if (log.removed) missing();
    return log.empty ? [] : [file];
  });
  return { dir, log };
}

let permission: PermissionState;
let binding: ReadableDir | null;
let client: QueryClient;
let root: ReturnType<typeof createRoot> | undefined;
let live: ReturnType<typeof useTarkovLiveWatch>;
let phase: ReturnType<typeof useTarkovLastLogPhase>;
let dialog: ReturnType<typeof useTarkovLogSyncDialog>;
let legacyResponse: boolean;
let uploads: {
  sentAt: number;
  owner: number | undefined;
  rows: TarkovRaidLogImport[];
  ack: ReturnType<typeof gate>;
}[];
function Probe() {
  live = useTarkovLiveWatch();
  phase = useTarkovLastLogPhase();
  dialog = useTarkovLogSyncDialog();
  return null;
}
function account(id: number | null) {
  const previous = useAuthStore.getState().user?.id ?? null;
  useAuthStore.setState({
    user:
      id === null
        ? null
        : ({ id } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>),
  });
  claimTarkovProgressOwner(localStorage, id, previous);
  client.clear();
  client.setQueryData(historyKey, historyFor(id));
  saveQuestProfileId("pvp", profile);
  saveTaskDoneIds("pvp", ["legacy-quest"]);
}
async function advance(ms = TARKOV_SCREENSHOT_POLL_MS) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function mount(text = header + raid(1), bound = true) {
  const first = session(folder, text);
  const dirs = new Map([[folder, first.dir]]);
  const logs = directory(
    "Logs",
    () => Array.from(dirs.keys(), (name) => ({ kind: "directory", name })),
    (name) => dirs.get(name) ?? missing(),
  );
  binding = bound ? logs : null;
  root = createRoot(document.createElement("div"));
  await act(async () =>
    root?.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(TarkovLiveWatchProvider, null, createElement(Probe)),
      ),
    ),
  );
  await advance(1);
  return { log: first.log, dirs, logs };
}
async function bind(dir: ReadableDir) {
  binding = dir;
  await act(async () => {
    window.dispatchEvent(new CustomEvent(TARKOV_LIVE_DIRS_EVENT, { detail: "logs" }));
  });
}
function expectHistory(invalidated: boolean) {
  expect(client.getQueryData(historyKey)).toEqual(historyFor(useAuthStore.getState().user?.id));
  expect(client.getQueryState(historyKey)?.isInvalidated).toBe(invalidated);
  expect(loadTaskDoneIds("pvp")).toEqual(["legacy-quest"]);
}
async function unmount() {
  await act(async () => root?.unmount());
  root = undefined;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2024-02-05T14:00:00Z"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("showDirectoryPicker", vi.fn(missing));
  permission = "granted";
  uploads = [];
  legacyResponse = false;
  client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  account(11);
  edges.binding.mockImplementation(async (kind) =>
    kind === "logs" ? { handle: binding, path: binding?.name } : { handle: null, path: "" },
  );
  edges.get.mockImplementation(async (url) => {
    if (url === "/guides/tarkov/tasks") return { data: { items: [] } };
    if (url === "/guides/tarkov/task-dones")
      return { data: { task_ids: ["legacy-quest"], reset_epoch: 0, reset_profile_id: profile } };
    throw new Error(url);
  });
  edges.post.mockImplementation(async (url, { raids }) => {
    if (url !== "/guides/tarkov/raid-logs") throw new Error(url);
    const ack = gate();
    uploads.push({ sentAt: Date.now(), owner: useAuthStore.getState().user?.id, rows: raids, ack });
    await ack.promise;
    if (legacyResponse) return { data: { inserted: 0, updated: 0, total: 0, skipped: 0 } };
    return {
      data: { inserted: raids.length, updated: 0, total: raids.length, skipped: 0, unchanged: 0 },
    };
  });
});
afterEach(async () => {
  try {
    await unmount();
    for (const { ack } of uploads) ack.resolve();
    await advance(5);
    client.clear();
    expect(vi.getTimerCount()).toBe(0);
    expect(edges.post).toHaveBeenCalledTimes(uploads.length);
  } finally {
    binding = null;
    useAuthStore.setState({ user: null });
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
    vi.resetAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

function ids(index: number) {
  return uploads[index].rows.map((row) => row.raid_id).sort();
}
async function confirmRange() {
  await act(async () => dialog.confirm(range));
  await advance(10);
}

describe("TarkovLiveWatchProvider with in-memory game logs", () => {
  it("binds through the panel event, pauses while hidden, and confirms fresh summaries only after HTTP success", async () => {
    const { log, logs } = await mount(undefined, false);
    expect(live).toMatchObject({ visible: false, hasStoredLogs: false, logPerm: "none" });
    await bind(logs);
    expect(live).toMatchObject({
      visible: true,
      hasStoredLogs: true,
      logPerm: "granted",
      logLabel: "Logs",
      lastLogMapId: "shoreline",
    });
    expect(phase).toMatchObject({ kind: "raid_exited", raidId: "R00001" });
    expect(log.reads).toBe(1);
    expect(uploads).toHaveLength(0);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    log.text += raid(2);
    await advance(4000);
    expect(log.stats).toBe(1);
    hidden.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(log.reads).toBe(3);
    expect(ids(0)).toEqual(["R00001", "R00002"]);
    expect(edges.post).toHaveBeenCalledWith(
      "/guides/tarkov/raid-logs",
      { raids: uploads[0].rows },
      { timeout: 60000 },
    );
    for (const row of uploads[0].rows) {
      expect(row).toEqual({
        folder,
        raid_id: expect.any(String),
        location: "Shoreline",
        map_id: "shoreline",
        map_label: "海岸线",
        raid_mode: "online",
        session_mode: "regular",
        started_at: expect.stringContaining("2024-02-05"),
        ended_at: expect.stringContaining("2024-02-05"),
        reconnected: false,
        aborted: false,
      });
    }
    expectHistory(false);
    uploads[0].ack.resolve();
    await advance(1);
    expectHistory(true);
    log.text += line(10, "heartbeat");
    await advance();
    expect(log.reads).toBe(5);
    expect(uploads).toHaveLength(1);
  });

  it("rotates through the previous folder and publishes the newest phase", async () => {
    const { log, dirs } = await mount();
    const next = session(newer, header + raid(3));
    log.text += raid(2);
    dirs.set(newer, next.dir);
    await advance();
    expect([log.reads, next.log.reads]).toEqual([3, 1]);
    expect(phase?.raidId).toBe("R00003");
    expect(ids(0)).toEqual(["R00001", "R00002", "R00003"]);
    expect(uploads[0].rows.find((row) => row.raid_id === "R00003")?.folder).toBe(newer);
    uploads[0].ack.resolve();
    await advance();
    expectHistory(true);
  });

  it("RELIABILITY-181: advances twice after deletion without rebinding or confirming twice", async () => {
    const { log, dirs } = await mount();
    const next = session(newer, header + raid(2));
    dirs.set(newer, next.dir);
    dirs.delete(folder);
    log.removed = true;
    await advance();
    expect(next.log.reads).toBe(1);
    expect(phase?.raidId).toBe("R00002");
    expect(ids(0)).toEqual(["R00002"]);
    uploads[0].ack.resolve();
    await advance(1);
    next.log.text += raid(3);
    await advance();
    expect([next.log.stats, next.log.reads]).toEqual([2, 3]);
    expect(phase?.raidId).toBe("R00003");
    expect(uploads).toHaveLength(2);
    expect(ids(1)).toEqual(["R00003"]);
    uploads[1].ack.resolve();
    await advance();
    expect(uploads).toHaveLength(2);
    expectHistory(true);
  });

  it("does not submit the in-flight summary twice during a retry with new activity", async () => {
    const { log, dirs } = await mount();
    log.beforeList = () => {
      throw new DOMException("busy", "NotReadableError");
    };
    const next = session(newer, header + raid(2));
    dirs.set(newer, next.dir);
    await advance();
    next.log.text += raid(3);
    await advance();
    expect(uploads.map((_, index) => ids(index))).toEqual([["R00002"], ["R00003"]]);
    uploads[1].ack.resolve();
    uploads[0].ack.resolve();
    await advance(4000);
    expect(uploads).toHaveLength(2);
    expectHistory(true);
  });

  it.each(["missing", "busy"])("补读结束后仍等同一份战局的确认，旧目录 %s", async (kind) => {
    const { log, dirs } = await mount();
    if (kind === "missing") dirs.delete(folder);
    else
      log.beforeList = () => {
        throw new DOMException("busy", "NotReadableError");
      };
    const next = session(newer, header + raid(2));
    dirs.set(newer, next.dir);
    await advance();
    for (let i = 0; i < 5; i++) {
      next.log.text += line(10 + i, "heartbeat");
      await advance();
    }
    expect(uploads.map((_, i) => ids(i))).toEqual([["R00002"]]);
    expectHistory(false);
    uploads[0].ack.resolve();
    await advance(1);
    expectHistory(true);
    next.log.text += line(16, "heartbeat");
    await advance();
    expect(uploads).toHaveLength(1);
  });

  it("ignores an overdue previous snapshot after a successful retry", async () => {
    const { log, dirs } = await mount();
    const delayed = gate();
    log.wait = delayed;
    log.text += raid(2);
    dirs.set(newer, session(newer, header + raid(3)).dir);
    await advance(7100);
    expect(phase?.raidId).toBe("R00003");
    expect(ids(0)).toEqual(["R00003"]);
    uploads[0].ack.resolve();
    log.wait = undefined;
    await advance();
    expect(ids(1)).toContain("R00002");
    uploads[1].ack.resolve();
    delayed.resolve();
    await advance(4000);
    expect(phase?.raidId).toBe("R00003");
    expect(uploads).toHaveLength(2);
  });

  it("uploads the first ended raid after observing an ongoing launch (RF-121)", async () => {
    const { dirs } = await mount(header + raid(1, false));
    dirs.delete(folder);
    const next = session(newer, header + raid(2));
    dirs.set(newer, next.dir);
    await advance();
    expect(ids(0)).toEqual(["R00002"]);
    uploads[0].ack.resolve();
    await advance(1);
    next.log.text += raid(3);
    await advance();
    expect(ids(1)).toEqual(["R00003"]);
  });

  it("releases a failed rotation request for the next fingerprint change", async () => {
    const { dirs } = await mount();
    dirs.delete(folder);
    const next = session(newer, header + raid(2));
    dirs.set(newer, next.dir);
    await advance();
    uploads[0].ack.reject(new Error("offline"));
    await advance();
    expect(uploads).toHaveLength(1);
    next.log.text += line(10, "heartbeat");
    await advance();
    expect(uploads[1].rows).toEqual(uploads[0].rows);
  });

  it("补读结束后才收到失败，重试也只保留一次在途提交", async () => {
    const { dirs } = await mount();
    dirs.delete(folder);
    const next = session(newer, header + raid(2));
    dirs.set(newer, next.dir);
    await advance();
    next.log.text += line(10, "heartbeat");
    await advance();
    uploads[0].ack.reject(new Error("offline"));
    await advance(1);
    for (let at = 11; at <= 14; at++) {
      next.log.text += line(at, "heartbeat");
      await advance();
    }
    expect(uploads.map((_, index) => ids(index))).toEqual([["R00002"], ["R00002"]]);
    expectHistory(false);
    uploads[1].ack.resolve();
    await advance(1);
    expectHistory(true);
  });

  it("recovers a late exit after two transient failures, replaying the newer quest last", async () => {
    const task = "5ac346a886f7744e1b083d67";
    const quest = (at: number, type: number) =>
      line(at, "Got notification | ChatMessageReceived") +
      JSON.stringify({ message: { type, templateId: task + " description" } }) +
      "\n";
    const { log, dirs } = await mount(header + raid(1) + raid(2, false));
    log.text += finish(2) + quest(9, 10);
    log.beforeList = () => {
      throw new DOMException("busy", "NotReadableError");
    };
    const next = session(newer, header + raid(4) + quest(15, 11));
    dirs.set(newer, next.dir);
    await advance();
    expect(ids(0)).toEqual(["R00004"]);
    uploads[0].ack.resolve();
    await advance(1);
    next.log.text += raid(6, false);
    await advance();
    expect(phase?.raidId).toBe("R00006");
    expect(log.lists).toBe(3);
    expect(uploads).toHaveLength(1);
    log.beforeList = undefined;
    await advance();
    expect(log.reads).toBe(2);
    expect(ids(1)).toContain("R00002");
    expect(uploads[1].rows.every((row) => row.folder === folder)).toBe(true);
    expect(phase?.raidId).toBe("R00006");
    expect(loadTaskFailedIds("pvp")).toContain(task);
    expect(loadTaskStartedIds("pvp")).not.toContain(task);
    uploads[1].ack.resolve();
    await advance(4000);
    expect(uploads).toHaveLength(2);
  });

  it("bounds retries even when an old directory stays listed but unreadable", async () => {
    const { log, dirs } = await mount();
    log.beforeList = () => {
      throw new DOMException("busy", "NotReadableError");
    };
    const next = session(newer, header + raid(2));
    dirs.set(newer, next.dir);
    await advance(12000);
    expect(log.lists).toBe(4);
    expect(next.log.reads).toBe(1);
    expect(uploads).toHaveLength(1);
    expect(ids(0)).toEqual(["R00002"]);
  });

  it("keeps the last phase and baseline until the empty new folder gets a file", async () => {
    const { log, dirs } = await mount();
    log.removed = true;
    const next = session(newer, header + raid(2));
    next.log.empty = true;
    dirs.set(newer, next.dir);
    await advance(4000);
    expect(phase?.raidId).toBe("R00001");
    expect(log.lists).toBe(2);
    next.log.empty = false;
    await advance();
    expect(phase?.raidId).toBe("R00002");
    expect(ids(0)).toEqual(["R00002"]);
  });

  it.each(["confirmed", "pending", "failed"])(
    "连续轮转时上一目录两次不可读，恢复时仅补交未成功的摘要（%s）",
    async (state) => {
      const { log, dirs } = await mount();
      const busy = () => {
        throw new DOMException("busy", "NotReadableError");
      };
      log.beforeList = busy;
      const second = session(newer, header + raid(2));
      dirs.set(newer, second.dir);
      await advance();
      expect(ids(0)).toEqual(["R00002"]);
      if (state === "confirmed") uploads[0].ack.resolve();
      await advance(1);
      second.log.text += raid(3);
      second.log.beforeList = busy;
      const third = session(newer.replace("21-00", "22-00"), header + raid(4));
      dirs.set(third.dir.name, third.dir);
      await advance();
      expect(ids(1)).toEqual(["R00004"]);
      uploads[1].ack.resolve();
      await advance();
      expect(uploads).toHaveLength(2);
      if (state === "failed") uploads[0].ack.reject(new Error("offline"));
      await advance(1);
      second.log.beforeList = undefined;
      await advance();
      expect(ids(2)).toEqual(state === "failed" ? ["R00002", "R00003"] : ["R00003"]);
      expect(phase?.raidId).toBe("R00004");
      uploads[2].ack.resolve();
      if (state === "pending") uploads[0].ack.resolve();
      await advance(4000);
      expect(uploads).toHaveLength(3);
    },
  );

  it("旧目录恢复补读时，普通轮询已经确认的战局不再发送", async () => {
    const { log, dirs } = await mount();
    log.text += raid(2);
    await advance();
    expect(ids(0)).toEqual(["R00001", "R00002"]);
    uploads[0].ack.resolve();
    await advance(1);
    log.text += raid(3);
    log.beforeList = () => {
      throw new DOMException("busy", "NotReadableError");
    };
    dirs.set(newer, session(newer, header + raid(4)).dir);
    await advance();
    expect(ids(1)).toEqual(["R00004"]);
    uploads[1].ack.resolve();
    await advance();
    log.beforeList = undefined;
    await advance();
    expect(ids(2)).toEqual(["R00003"]);
    expect(phase?.raidId).toBe("R00004");
  });

  it("supersedes a failed retry on the next rotation and reads the immediate predecessor's exit", async () => {
    const { log, dirs } = await mount();
    log.beforeList = () => {
      throw new DOMException("busy", "NotReadableError");
    };
    const next = session(newer, header + raid(2) + raid(3, false));
    dirs.set(newer, next.dir);
    await advance();
    uploads[0].ack.resolve();
    await advance(1);
    next.log.text += finish(3);
    const third = session(newer.replace("21-00", "22-00"), header + raid(4));
    dirs.set(third.dir.name, third.dir);
    await advance();
    expect(log.lists).toBe(2);
    expect(ids(1)).toEqual(["R00003", "R00004"]);
    expect(phase?.raidId).toBe("R00004");
  });

  it("rediscovers Logs after it moves under build without reading the vanished folder", async () => {
    const { logs, dirs } = await mount(undefined, false);
    const next = session(newer, header + raid(3));
    const moved = directory(
      "Logs",
      () => [{ kind: "directory", name: newer }],
      (name) => (name === newer ? next.dir : missing()),
    );
    const build = directory(
      "build",
      () => [{ kind: "directory", name: "Logs" }],
      () => moved,
    );
    const game = directory(
      "Game",
      () => [{ kind: "directory", name: dirs.size ? "Logs" : "build" }],
      () => (dirs.size ? logs : build),
    );
    await bind(game);
    expect(phase?.raidId).toBe("R00001");
    dirs.clear();
    await advance();
    expect(phase?.raidId).toBe("R00003");
    expect(ids(0)).toEqual(["R00003"]);
  });

  it("stops a rotation if access is revoked during the previous folder read", async () => {
    const { log, dirs } = await mount();
    log.beforeList = () => {
      permission = "denied";
      throw new DOMException("revoked", "NotAllowedError");
    };
    dirs.set(newer, session(newer, header + raid(2)).dir);
    await advance(4000);
    expect(live.logPerm).toBe("prompt");
    expect(phase?.raidId).toBe("R00001");
    expect(uploads).toHaveLength(0);
  });

  it("discards an unfinished rotation on unmount", async () => {
    const { log, dirs } = await mount();
    log.wait = gate();
    log.text += raid(2);
    dirs.set(newer, session(newer, header + raid(3)).dir);
    await advance();
    expect(log.reads).toBe(2);
    await unmount();
    log.wait.resolve();
    await advance(6000);
    expect(uploads).toHaveLength(0);
    expectHistory(false);
  });

  it("RF-113: downgrades granted immediately on polling revocation, then resumes after a grant", async () => {
    const { log } = await mount();
    log.text += raid(2);
    permission = "denied";
    await advance();
    expect(live.logPerm).toBe("prompt");
    await act(async () => dialog.openDialog());
    expect(live.logPerm).toBe("prompt");
    expect(dialog.open).toBe(false);
    expect(edges.error).toHaveBeenCalledWith(expect.stringContaining("没有批准"));
    await advance();
    expect(log.reads).toBe(1);
    permission = "granted";
    await act(async () => dialog.openDialog());
    expect(live.logPerm).toBe("granted");
    expect(dialog.open).toBe(true);
    expect(dialog.sessions[0].folder).toBe(folder);
    expect(phase?.raidId).toBe("R00002");
    expect(log.reads).toBe(3);
  });

  it("RF-121: uploads an ongoing first raid when it finishes", async () => {
    const { log } = await mount(header + raid(1, false));
    expect(phase?.kind).not.toBe("raid_exited");
    log.text += finish(1);
    await advance();
    expect(phase?.kind).toBe("raid_exited");
    expect(ids(0)).toEqual(["R00001"]);
    expectHistory(false);
    uploads[0].ack.resolve();
    await advance(1);
    expectHistory(true);
  });

  it("RF-122/123: manual backfill awaits cloud confirmation, reports failure without false success, and retries recover", async () => {
    const { log } = await mount();
    log.text += raid(2);
    await advance();
    expect(ids(0)).toEqual(["R00001", "R00002"]);
    uploads[0].ack.reject(new Error("offline"));
    // Before backoff window expires, no automatic retry spam.
    await advance(6000);
    expect([log.stats, log.reads, uploads.length]).toEqual([5, 3, 1]);
    expectHistory(false);
    await act(async () => dialog.openDialog());
    expect(dialog.open).toBe(true);
    await confirmRange();
    // RF-122: still awaiting cloud raid-log confirmation — busy remains true and no success toast yet.
    expect(dialog).toMatchObject({ open: false, busy: true });
    expect(edges.success).not.toHaveBeenCalled();
    expect(uploads[1].rows).toEqual(uploads[0].rows);
    uploads[1].ack.reject(new Error("offline"));
    await advance(1);
    expect(dialog).toMatchObject({ open: false, busy: false, scan: null });
    expect(edges.success).not.toHaveBeenCalled();
    expect(edges.error).toHaveBeenCalledTimes(1);
    expectHistory(false);
    await confirmRange();
    expect(uploads[2].rows).toEqual(uploads[0].rows);
    expect(dialog.busy).toBe(true);
    uploads[2].ack.resolve();
    await advance(1);
    expect(dialog.busy).toBe(false);
    expect(edges.success).toHaveBeenCalledTimes(1);
    expectHistory(true);
    log.text += line(10, "heartbeat");
    await advance();
    expect(uploads).toHaveLength(3);
  });

  it("retries unconfirmed rows when a fingerprint changes and handles two acknowledgments out of order", async () => {
    const { log } = await mount();
    log.text += raid(2);
    await advance();
    uploads[0].ack.reject(new Error("offline"));
    log.text += line(9, "heartbeat");
    await advance();
    expect(uploads[1].rows).toEqual(uploads[0].rows);
    log.text += raid(4);
    await advance();
    expect(ids(2)).toEqual(["R00001", "R00002", "R00004"]);
    expectHistory(false);
    uploads[2].ack.resolve();
    await advance(1);
    expectHistory(true);
    client.setQueryData(historyKey, historyFor(11));
    uploads[1].ack.resolve();
    await advance(1);
    expectHistory(true);
    log.text += line(20, "heartbeat");
    await advance();
    expect(uploads).toHaveLength(3);
  });

  const raids = (count: number, first = 1) =>
    Array.from({ length: count }, (_, i) => raid(first + i)).join("");
  it.each([0, 1, 499, 500, 501, 1001])("按顺序确认 %i 条历史摘要，兼容旧响应", async (count) => {
    await mount(header + raids(count));
    expect(uploads).toHaveLength(0);
    legacyResponse = true;
    await confirmRange();
    for (let i = 0; i < Math.ceil(count / 500); i++) {
      expect(uploads).toHaveLength(i + 1);
      expect(uploads[i].rows).toHaveLength(Math.min(500, count - i * 500));
      expectHistory(false);
      uploads[i].ack.resolve();
      await advance(1);
      expectHistory(true);
      client.setQueryData(historyKey, historyFor(11));
    }
    expect(uploads).toHaveLength(Math.ceil(count / 500));
    expect(uploads.flatMap((u) => u.rows.map((r) => r.raid_id))).toEqual(
      Array.from({ length: count }, (_, i) => "R" + String(count - i).padStart(5, "0")),
    );
  });

  it.each(["manual", "live"])("%s 第二批响应丢失，重试不再发送已确认的第一批", async (kind) => {
    const { log } = await mount(header + raids(1000));
    log.text += raid(1001);
    if (kind === "manual") await confirmRange();
    else await advance();
    expect(uploads[0].rows).toHaveLength(500);
    uploads[0].ack.resolve();
    await advance(1);
    expectHistory(true);
    client.setQueryData(historyKey, historyFor(11));
    uploads[1].ack.reject(new Error("response lost"));
    await advance(1);
    expectHistory(false);
    expect(uploads).toHaveLength(2);
    if (kind === "manual") await confirmRange();
    else {
      log.text += line(3010, "heartbeat");
      await advance();
    }
    expect(uploads[2].rows).toEqual(uploads[1].rows);
    uploads[2].ack.resolve();
    await advance(1);
    expect(ids(3)).toEqual(["R00001"]);
    uploads[3].ack.resolve();
    await advance(1);
    expectHistory(true);
    expect(uploads).toHaveLength(4);
  });

  it("轮询和手动回填共用账号 600 秒 30 次额度，期满继续提交", async () => {
    const { log } = await mount();
    log.text += raid(2);
    await advance();
    const start = uploads[0].sentAt;
    uploads[0].ack.resolve();
    await advance(1);
    for (let i = 1; i <= 29; i++) {
      await confirmRange();
      uploads[i].ack.resolve();
      await advance(1);
    }
    await confirmRange();
    await advance(start + 600000 - Date.now() - 1);
    expect(uploads).toHaveLength(30);
    await advance(1);
    expect(uploads[30].rows).toEqual(uploads[29].rows);
  });

  it("连续限流只自动重试一次，换号可独立使用额度", async () => {
    await mount();
    await confirmRange();
    const limited = () =>
      Object.assign(new Error("429"), {
        response: { status: 429, headers: { "Retry-After": "20" } },
      });
    uploads[0].ack.reject(limited());
    await advance(20000);
    uploads[1].ack.reject(limited());
    await advance(20001);
    expect(uploads).toHaveLength(2);
    await confirmRange();
    uploads[2].ack.reject(limited());
    await advance(1);
    await act(async () => account(22));
    await confirmRange();
    expect(uploads[3].owner).toBe(22);
    await advance(21000);
    expect(uploads).toHaveLength(4);
    expectHistory(false);
  });

  it("多批在途时再次同步不重复提交，全部确认后保留主动回填能力", async () => {
    await mount(header + raids(501));
    await confirmRange();
    uploads[0].ack.resolve();
    await advance(1);
    await confirmRange();
    expect(uploads).toHaveLength(2);
    uploads[1].ack.resolve();
    await advance(1);
    await confirmRange();
    expect(uploads[2].rows).toEqual(uploads[0].rows);
  });

  it("遵守 Retry-After，再次提交被限流的尾批", async () => {
    await mount(header + raids(501));
    await confirmRange();
    uploads[0].ack.resolve();
    await advance(1);
    uploads[1].ack.reject(
      Object.assign(new Error("429"), {
        response: { status: 429, headers: { "retry-after": "3" } },
      }),
    );
    await advance(2999);
    expect(uploads).toHaveLength(2);
    await advance(1);
    expect(uploads[2].rows).toEqual(uploads[1].rows);
    uploads[2].ack.resolve();
    await advance(1);
    expectHistory(true);
  });

  it.each(["switch", "relogin", "unmount", "directory"])(
    "历史上传途中 %s，不续传也不让迟到响应修改当前缓存",
    async (kind) => {
      await mount(header + raids(501));
      await confirmRange();
      expect(uploads[0].owner).toBe(11);
      if (kind === "unmount") await unmount();
      else if (kind === "directory") await bind(directory("Logs", () => []));
      else
        await act(async () => {
          account(22);
          if (kind === "relogin") account(11);
        });
      uploads[0].ack.resolve();
      await advance(1);
      expect(uploads).toHaveLength(1);
      expectHistory(false);
    },
  );

  it("换号后旧战局回包不影响新账号，仍可同步新数据", async () => {
    const { log } = await mount();
    log.text += raid(2);
    await advance();
    expect(uploads[0].owner).toBe(11);
    await act(async () => account(null));
    log.text += raid(3);
    await advance();
    expect(uploads).toHaveLength(1);
    await act(async () => account(22));
    expectHistory(false);
    uploads[0].ack.resolve();
    await advance(1);
    expectHistory(false);
    await confirmRange();
    expect(uploads[1].owner).toBe(22);
    expect(ids(1)).toEqual(["R00001", "R00002", "R00003"]);
  });

  it("卸载后旧战局回包不触发刷新或读取", async () => {
    const { log } = await mount();
    log.text += raid(2);
    await advance();
    expect(ids(0)).toEqual(["R00001", "R00002"]);
    await unmount();
    expectHistory(false);
    uploads[0].ack.resolve();
    await advance(4000);
    expectHistory(false);
    expect(log.stats).toBe(2);
    expect(uploads).toHaveLength(1);
  });

  it("drops an in-flight read on unmount and releases directory and visibility listeners", async () => {
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    const addWindow = vi.spyOn(window, "addEventListener");
    const removeWindow = vi.spyOn(window, "removeEventListener");
    const { log, logs } = await mount();
    const pending = gate();
    log.wait = pending;
    log.text += raid(2);
    await advance();
    expect(log.reads).toBe(2);
    await unmount();
    pending.resolve();
    await bind(logs);
    document.dispatchEvent(new Event("visibilitychange"));
    await advance(6000);
    expect(log.stats).toBe(2);
    expect(uploads).toHaveLength(0);
    expect(edges.binding).toHaveBeenCalledTimes(2);
    expectHistory(false);
    const visibility = add.mock.calls.filter(([type]) => type === "visibilitychange");
    expect(visibility.length).toBeGreaterThan(0);
    for (const [type, listener] of visibility) expect(remove).toHaveBeenCalledWith(type, listener);
    const dirs = addWindow.mock.calls.filter(([type]) => type.startsWith("zhange-tarkov-"));
    expect(dirs.map(([type]) => type)).toContain(TARKOV_LIVE_DIRS_EVENT);
    for (const [type, listener] of dirs) expect(removeWindow).toHaveBeenCalledWith(type, listener);
  });

  it("RF-059 · profile 写入携带 expect_epoch，失败不静默标完成并在刷新 epoch 后重试", async () => {
    let serverEpoch = 2;
    let serverProfile = "old-profile-id-00000000";
    edges.get.mockImplementation(async (url) => {
      if (url === "/guides/tarkov/tasks") return { data: { items: [] } };
      if (url === "/guides/tarkov/task-dones") {
        return {
          data: {
            task_ids: ["legacy-quest"],
            reset_epoch: serverEpoch,
            reset_profile_id: serverProfile,
            ledger_revision: "rev-" + serverEpoch,
          },
        };
      }
      throw new Error(url);
    });
    let taskProfileAttempt = 0;
    edges.put.mockImplementation(async (url, body) => {
      if (url === "/guides/tarkov/profile") return { data: { account_id: body.account_id } };
      if (url === "/guides/tarkov/task-dones/profile") {
        taskProfileAttempt += 1;
        if (taskProfileAttempt === 1) {
          throw { response: { status: 409, data: { detail: "epoch mismatch" } } };
        }
        serverProfile = body.profile_id;
        return {
          data: {
            task_ids: ["legacy-quest"],
            reset_epoch: serverEpoch,
            reset_profile_id: serverProfile,
            ledger_revision: "rev-" + serverEpoch,
          },
        };
      }
      throw new Error(url);
    });
    await mount();
    saveQuestProfileId("pvp", "old-profile-id-00000000");
    await confirmRange();
    expect(edges.put).toHaveBeenCalledWith(
      "/guides/tarkov/task-dones/profile",
      { profile_id: profile, expect_epoch: 2 },
      { timeout: 30_000, params: { game_mode: "pvp" } },
    );
    // 失败后不得把新 profile 静默记为已完成，也不得自动重置任务进度
    expect(loadQuestProfileId("pvp")).toBe("old-profile-id-00000000");
    expect(loadTaskDoneIds("pvp")).toEqual(["legacy-quest"]);

    serverEpoch = 3;
    await advance(60_000 + TARKOV_SCREENSHOT_POLL_MS);
    const taskPuts = edges.put.mock.calls.filter(([u]) => u !== "/guides/tarkov/profile");
    expect(taskPuts).toHaveLength(2);
    expect(taskPuts[1]).toEqual([
      "/guides/tarkov/task-dones/profile",
      { profile_id: profile, expect_epoch: 3 },
      { timeout: 30_000, params: { game_mode: "pvp" } },
    ]);
    expect(loadQuestProfileId("pvp")).toBe(profile);
    expect(loadTaskDoneIds("pvp")).toEqual(["legacy-quest"]);
  });

  it("RF-059 · profile 写入途中换号时忽略迟到响应", async () => {
    edges.get.mockImplementation(async (url) => {
      if (url === "/guides/tarkov/tasks") return { data: { items: [] } };
      if (url === "/guides/tarkov/task-dones") {
        return {
          data: {
            task_ids: ["legacy-quest"],
            reset_epoch: 1,
            reset_profile_id: "old-profile-id-00000000",
            ledger_revision: "rev-1",
          },
        };
      }
      throw new Error(url);
    });
    const pending = gate();
    edges.put.mockImplementation(async (url, body) => {
      if (url === "/guides/tarkov/profile") return { data: { account_id: body.account_id } };
      await pending.promise;
      return {
        data: {
          task_ids: ["legacy-quest"],
          reset_epoch: 1,
          reset_profile_id: profile,
          ledger_revision: "rev-2",
        },
      };
    });
    await mount();
    saveQuestProfileId("pvp", "old-profile-id-00000000");
    await act(async () => {
      void dialog.confirm(range);
    });
    await advance(10);
    expect(edges.put.mock.calls.filter(([u]) => u !== "/guides/tarkov/profile")).toHaveLength(1);
    await act(async () => {
      account(22);
      saveQuestProfileId("pvp", "acct-22-profile");
    });
    pending.resolve();
    await advance(5);
    expect(loadQuestProfileId("pvp")).toBe("acct-22-profile");
  });

  it("RF-113: downgrades logPerm immediately on NotAllowedError/SecurityError during polling without waiting for dialog", async () => {
    const { log } = await mount();
    log.text += raid(2);
    permission = "denied";
    await advance();
    expect(live.logPerm).toBe("prompt");
    // Recovery via dialog resume restores polling.
    permission = "granted";
    await act(async () => dialog.openDialog());
    expect(live.logPerm).toBe("granted");
    expect(phase?.raidId).toBe("R00002");
  });

  it("RF-113: ignores stale-handle NotAllowedError after rebinding to a new logs directory", async () => {
    const { log } = await mount();
    const staleGate = gate();
    log.wait = staleGate;
    log.text += raid(2);
    // Start a tick on the old handle (it will pause inside log.wait).
    await advance();
    expect(log.reads).toBe(2);
    const freshSession = session(newer, header + raid(9));
    const freshLogs = directory(
      "Logs2",
      () => [{ kind: "directory", name: newer }],
      (name) => (name === newer ? freshSession.dir : missing()),
    );
    await bind(freshLogs);
    await advance(1);
    expect(live.logPerm).toBe("granted");
    // Late rejection from the old handle must NOT downgrade the newly bound handle.
    await act(async () => {
      staleGate.reject(new DOMException("old revoked", "NotAllowedError"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(live.logPerm).toBe("granted");
  });

  it("RF-121: uploads the first UserMatchOver after observing an active raid start", async () => {
    const { log } = await mount(header + raid(1, false));
    expect(phase?.kind).toBe("raid_started");
    log.text += finish(1);
    await advance();
    expect(phase?.kind).toBe("raid_exited");
    expect(uploads).toHaveLength(1);
    expect(ids(0)).toEqual(["R00001"]);
    uploads[0].ack.resolve();
    await advance(1);
    expectHistory(true);
  });

  it("RF-121: uploads the first completed raid when starting from a header-only log", async () => {
    const { log } = await mount(header);
    expect(uploads).toHaveLength(0);
    log.text += raid(1);
    await advance();
    expect(uploads).toHaveLength(1);
    expect(ids(0)).toEqual(["R00001"]);
    uploads[0].ack.resolve();
    await advance(1);
    expectHistory(true);
  });

  it("RF-122: manual backfill awaits cloud confirmation and reports failure while preserving tasks", async () => {
    const taskId = "5ac346a886f7744e1b083d67";
    const questLine =
      line(15, "Got notification | ChatMessageReceived") +
      JSON.stringify({ message: { type: 12, templateId: taskId + " description" } }) +
      "\n";
    edges.put.mockImplementation(async () => ({
      data: {
        task_ids: ["legacy-quest", taskId],
        started_ids: [],
        failed_ids: [],
        objective_dones: [],
        reset_epoch: 0,
        reset_profile_id: profile,
      },
    }));
    await mount(header + raid(1) + questLine);
    await confirmRange();
    // Still awaiting cloud raid-log upload confirmation — must NOT report success prematurely.
    expect(dialog.busy).toBe(true);
    expect(edges.success).not.toHaveBeenCalled();
    expect(edges.error).not.toHaveBeenCalled();
    uploads[0].ack.reject(new Error("offline"));
    await advance(1);
    expect(dialog.busy).toBe(false);
    expect(edges.success).not.toHaveBeenCalled();
    expect(edges.error).toHaveBeenCalledWith(expect.stringContaining("上传失败"));
    // Task progress committed before raid-log upload failure MUST be preserved.
    expect(loadTaskDoneIds("pvp")).toContain(taskId);
    expect(client.getQueryState(historyKey)?.isInvalidated).toBe(false);
  });

  it("RF-122: manual backfill reports partial success when batch 2 fails and retry only sends batch 2", async () => {
    await mount(header + raids(501));
    await confirmRange();
    expect(dialog.busy).toBe(true);
    uploads[0].ack.resolve();
    await advance(1);
    expect(dialog.busy).toBe(true);
    expect(edges.success).not.toHaveBeenCalled();
    uploads[1].ack.reject(new Error("batch2 timeout"));
    await advance(1);
    expect(dialog.busy).toBe(false);
    expect(edges.success).not.toHaveBeenCalled();
    expect(edges.error).toHaveBeenCalledWith(expect.stringContaining("500/501"));
    // Retry only sends the remaining 1 raid and reports success once confirmed.
    await confirmRange();
    expect(uploads[2].rows).toEqual(uploads[1].rows);
    uploads[2].ack.resolve();
    await advance(1);
    expect(dialog.busy).toBe(false);
    expect(edges.success).toHaveBeenCalledTimes(1);
  });

  it("RF-123: retries static-file live upload failure with bounded backoff and cancels on account switch", async () => {
    const { log } = await mount();
    log.text += raid(2);
    await advance();
    expect(ids(0)).toEqual(["R00001", "R00002"]);
    uploads[0].ack.reject(new Error("offline"));
    // Before 10s backoff, no retry fires.
    await advance(6000);
    expect(uploads).toHaveLength(1);
    // At 10s backoff, retries WITHOUT any log append!
    await advance(7000);
    expect(uploads).toHaveLength(2);
    expect(uploads[1].rows).toEqual(uploads[0].rows);
    uploads[1].ack.reject(new Error("offline"));
    // Account switch clears pending retry — no cross-account replay.
    await act(async () => account(22));
    await advance(60_000);
    expect(uploads).toHaveLength(2);
  });

  it("RF-123: retries static-file full sync after loadQuestBoundary fails", async () => {
    let failBoundary = true;
    edges.get.mockImplementation(async (url) => {
      if (url === "/guides/tarkov/tasks") return { data: { items: [] } };
      if (url === "/guides/tarkov/task-dones") {
        if (failBoundary) throw new Error("network down");
        return {
          data: {
            task_ids: ["legacy-quest"],
            reset_epoch: 0,
            reset_profile_id: "old-profile-id-00000000",
          },
        };
      }
      throw new Error(url);
    });
    saveQuestProfileId("pvp", "old-profile-id-00000000");
    await mount();
    expect(edges.get.mock.calls.filter(([u]) => u === "/guides/tarkov/task-dones")).toHaveLength(1);
    failBoundary = false;
    await advance(60_000 + TARKOV_SCREENSHOT_POLL_MS);
    expect(
      edges.get.mock.calls.filter(([u]) => u === "/guides/tarkov/task-dones").length,
    ).toBeGreaterThanOrEqual(2);
    expect(edges.put.mock.calls.filter(([u]) => u !== "/guides/tarkov/profile")).toHaveLength(1);
  });

  it("RF-138: aborts in-flight syncLogs and ignores late reset response after unmount", async () => {
    const resetGate = gate();
    const resetTaskPost = vi.fn(async () => {
      await resetGate.promise;
      return {
        data: {
          task_ids: ["stale-reset-task"],
          started_ids: [],
          failed_ids: [],
          objective_dones: [],
          reset_epoch: 2,
          reset_profile_id: profile,
        },
      };
    });
    const prevPost = edges.post.getMockImplementation();
    edges.post.mockImplementation(async (url, body) => {
      if (url === "/guides/tarkov/task-dones/reset") return resetTaskPost();
      return prevPost!(url, body);
    });
    await mount();
    let syncPromise!: Promise<{ ok: boolean; hint: string }>;
    await act(async () => {
      syncPromise = live.syncLogs({
        ...range,
        restart: true,
        breakpoint: {
          version: "0.14.0.0.28375",
          profileId: profile,
          sessionMode: "regular",
          at: "2024-02-05 19:00:01",
        },
      });
    });
    await advance(20);
    expect(resetTaskPost).toHaveBeenCalledTimes(1);
    // Unmount while awaiting resetTarkovTaskProgress — late response must be discarded.
    await unmount();
    resetGate.resolve();
    const result = await syncPromise;
    expect(result.ok).toBe(false);
    expect(loadTaskDoneIds("pvp")).toEqual(["legacy-quest"]);
    expect(uploads).toHaveLength(0);
    // afterEach asserts edges.post count equals raid-log uploads.length; this test also posted task-dones/reset.
    edges.post.mockClear();
  });

  it("RF-138: suppresses stale dialog toasts after panel unmount", async () => {
    const taskId = "5ac346a886f7744e1b083d67";
    const questLine =
      line(5, "Got notification | ChatMessageReceived") +
      JSON.stringify({ message: { type: 11, templateId: taskId + " description" } }) +
      "\n";
    edges.put.mockImplementation(async () => ({
      data: {
        task_ids: ["legacy-quest", taskId],
        started_ids: [],
        failed_ids: [],
        objective_dones: [],
        reset_epoch: 0,
        reset_profile_id: profile,
      },
    }));
    await mount(header + raid(1) + questLine);
    await confirmRange();
    await unmount();
    uploads[0].ack.resolve();
    await advance(5);
    expect(edges.success).not.toHaveBeenCalled();
    expect(edges.error).not.toHaveBeenCalled();
  });

  it("RF-138: ignores late writeTaskProgressLedger response after account switch", async () => {
    const taskId = "5ac346a886f7744e1b083d67";
    const questLine =
      line(15, "Got notification | ChatMessageReceived") +
      JSON.stringify({ message: { type: 12, templateId: taskId + " description" } }) +
      "\n";
    client.setQueryData(["guides-tarkov-task-dones", "pvp"], {
      task_ids: ["legacy-quest"],
      reset_epoch: 0,
      reset_profile_id: profile,
      ledger_revision: "rev-0",
    });
    const ledgerGate = gate();
    edges.put.mockImplementation(async (url, body) => {
      if (url === "/guides/tarkov/profile") return { data: { account_id: body.account_id } };
      await ledgerGate.promise;
      return {
        data: {
          task_ids: ["acct11-old-done", taskId],
          started_ids: [],
          failed_ids: [],
          objective_dones: [],
          reset_epoch: 0,
          reset_profile_id: profile,
          ledger_revision: "rev-1",
        },
      };
    });
    await mount(header + raid(1) + questLine);
    await advance(10);
    expect(edges.put.mock.calls.filter(([u]) => u !== "/guides/tarkov/profile")).toHaveLength(1);
    await act(async () => {
      account(22);
      saveTaskDoneIds("pvp", ["acct22-only"]);
    });
    ledgerGate.resolve();
    await advance(10);
    expect(loadTaskDoneIds("pvp")).toEqual(["acct22-only"]);
  });

  it("RF-045: surfaces pruning/retention explanation on manual sync when pruned > 0", async () => {
    edges.post.mockImplementation(async (url, { raids }) => {
      if (url !== "/guides/tarkov/raid-logs") throw new Error(url);
      const ack = gate();
      uploads.push({
        sentAt: Date.now(),
        owner: useAuthStore.getState().user?.id,
        rows: raids,
        ack,
      });
      await ack.promise;
      return {
        data: {
          inserted: raids.length,
          updated: 0,
          total: raids.length,
          skipped: 0,
          unchanged: 0,
          pruned: 4,
          retained: 2000,
          retention_limit: 2000,
        },
      };
    });
    await mount();
    let syncPromise!: Promise<{ ok: boolean; hint: string; raidUpload?: { prunedCount?: number } }>;
    await act(async () => {
      syncPromise = live.syncLogs(range);
    });
    await advance(10);
    expect(uploads).toHaveLength(1);
    uploads[0].ack.resolve();
    await advance(1);
    const result = await syncPromise;
    expect(result.ok).toBe(true);
    expect(result.raidUpload?.prunedCount).toBe(4);
    expect(result.hint).toContain("已清理最旧 4 局");
    expect(result.hint).toContain("2000");
  });

  it("auto-binds own account_id and reports deduped peer prestige observations", async () => {
    const obsCalls: Array<{ url: string; body: unknown; config: unknown }> = [];
    edges.post.mockImplementation(async (url, body, config) => {
      if (url === "/guides/tarkov/prestige/observations") {
        obsCalls.push({ url, body, config });
        return { data: { received: 1, matched: 1, updated: 1, skipped: 0, ignored: 0 } };
      }
      if (url === "/guides/tarkov/raid-logs") {
        return { data: { inserted: 0, updated: 0, total: 0, skipped: 0, unchanged: 0 } };
      }
      throw new Error(url);
    });
    edges.put.mockImplementation(async (url, body) => {
      if (url === "/guides/tarkov/profile") {
        return { data: { account_id: body.account_id, prestige_level: 0 } };
      }
      return { data: { task_ids: [], reset_epoch: 0, reset_profile_id: profile } };
    });
    const peerLine = line(
      8,
      'Got notification | GroupMatchRaidReady {"members":[{"aid":"1","Info":{"PrestigeLevel":0}},{"aid":"20002","Info":{"PrestigeLevel":3}}]}',
    );
    await mount(header + peerLine);
    await advance(10);
    expect(edges.put).toHaveBeenCalledWith(
      "/guides/tarkov/profile",
      { account_id: "1" },
      { params: { game_mode: "pvp" }, timeout: 30_000 },
    );
    expect(obsCalls).toHaveLength(1);
    expect(obsCalls[0]).toEqual({
      url: "/guides/tarkov/prestige/observations",
      body: {
        observations: [{ aid: "20002", prestige_level: 3, observed_at: "2024-02-05 19:00:08.000" }],
      },
      config: { params: { game_mode: "pvp" }, timeout: 30_000 },
    });
    // afterEach checks edges.post count equals raid-log uploads.length
    edges.post.mockClear();
  });
});
