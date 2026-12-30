// @vitest-environment jsdom
import { act, createElement, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import { TarkovGameModeProvider } from "../providers/tarkovGameModeProvider";
import { useTarkovGameModeControls } from "../providers/tarkovGameModeContext";
import {
  resetTarkovGameModeRuntime,
  TARKOV_GAME_MODE_STORAGE_KEY,
  type TarkovGameMode,
} from "../model/tarkovGameMode";
import {
  claimTarkovProgressOwner,
  TARKOV_GUEST_PROGRESS_KEY,
  TARKOV_PROGRESS_OWNER_KEY,
  TARKOV_PROGRESS_SESSION_KEY,
} from "../model/tarkovProgressOwner";
import { TARKOV_PMC_FACTION_STORAGE_KEY } from "../model/tarkovPmcFaction";
import { RAID_PREP_OBJ_DONE_STORAGE } from "../model/tarkovRaidPrepObjectiveDone";
import { TARKOV_COLLECTION_LAYOUT_STORAGE_KEY } from "../model/tarkovCollection";
import {
  loadOwnedIds,
  tarkovKeyOwnsQueryKey,
  TARKOV_KEY_PACKS_STORAGE_KEY,
} from "../model/tarkovKeyPacks";
import {
  cancelAccountMapFilters,
  pullAccountMapFilters,
  scheduleAccountMapFilters,
} from "../model/tarkovMapFilterAccount";
import { DEFAULT_TARKOV_MAP_VIEWER_PREFS } from "../model/tarkovMapViewerPrefs";
import * as ledger from "../model/tarkovTaskTree";
import {
  TARKOV_TASK_PROGRESS_EVENT,
  type TarkovTaskProgressDetail,
} from "../model/tarkovTaskProgressEvents";
import { TASK_DONES_QUERY_KEY, useTarkovTaskAccountSync } from "./useTarkovTaskAccountSync";
import { useTarkovGuestProgressImport } from "./useTarkovGuestProgressImport";

const api = vi.hoisted(() => ({
  fetchTarkovTaskDonesFor: vi.fn(),
  writeTaskProgressLedger: vi.fn(),
  mergeTarkovKeyOwns: vi.fn(),
  fetchTarkovMapFilters: vi.fn(),
  saveTarkovMapFilters: vi.fn(),
  fetchTarkovCollectionLayout: vi.fn(),
  saveTarkovCollectionLayout: vi.fn(),
}));
vi.mock("../api/guidesApi", () => api);
const dialog = vi.hoisted(() => ({
  confirm:
    vi.fn<
      (options: { onOk: () => Promise<void>; onCancel: () => void }) => { destroy: () => void }
    >(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("antd", () => ({ Modal: { confirm: dialog.confirm }, message: dialog }));
vi.mock("@/features/auth/model/authStore", async () => {
  const { create } = await import("zustand");
  return { useAuthStore: create(() => ({ user: null })) };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}
function tasks(task_ids: string[], reset_epoch = 0) {
  return { task_ids, started_ids: [], failed_ids: [], objective_dones: [], reset_epoch };
}
type Row = ReturnType<typeof tasks>;
const taskKey = ledger.TARKOV_TASK_DONES_STORAGE_KEY;
const A = 11;
const B = 22;
const identity = () => useAuthStore.getState().user?.id ?? null;

// 只通过面板收到的进度事件更新可见值，和 Query / 本机账分别核对。
function VisibleTasks({ mode }: { mode: TarkovGameMode }) {
  const [done, setDone] = useState(() => ledger.loadTaskDoneIds(mode));
  useEffect(() => {
    function update(event: Event) {
      const detail = (event as CustomEvent<TarkovTaskProgressDetail>).detail;
      if (detail.mode === mode) setDone(detail.done);
    }
    window.addEventListener(TARKOV_TASK_PROGRESS_EVENT, update);
    return () => window.removeEventListener(TARKOV_TASK_PROGRESS_EVENT, update);
  }, [mode]);
  return createElement("output", null, [identity() ?? "guest", mode, ...done].join("/"));
}
function Sync() {
  useTarkovTaskAccountSync();
  const { mode, setMode } = useTarkovGameModeControls();
  return createElement(
    "button",
    { onClick: () => setMode(mode === "pvp" ? "pve" : "pvp") },
    createElement(VisibleTasks, { key: mode, mode }),
  );
}
function Shell() {
  const id = useAuthStore((state) => state.user?.id ?? null);
  const [generation, setGeneration] = useState(0);
  useTarkovGuestProgressImport(id, () => setGeneration((n) => n + 1));
  // 与 TarkovGuideShell 的 LiveWatchProvider 保持相同的重挂边界。
  return createElement(Sync, { key: String(id) + ":" + generation });
}

let client: QueryClient;
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;
let requests: string[];
let reads: ReturnType<typeof deferred<Row>>[];
let writes: ReturnType<typeof deferred<Row>>[];
function changeUser(id: number | null) {
  const previous = identity();
  useAuthStore.setState({
    user:
      id === null
        ? null
        : ({ id } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>),
  });
  // main.tsx 的身份切换顺序，独立客户端不启用 sessionStorage 持久化。
  claimTarkovProgressOwner(localStorage, id, previous);
  client.clear();
}
async function mount(id: number | null) {
  if (identity() !== id) changeUser(id);
  else claimTarkovProgressOwner(localStorage, id);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(TarkovGameModeProvider, null, createElement(Shell)),
      ),
    ),
  );
}
function unmount() {
  act(() => root?.unmount());
  root = undefined;
}
function cached(mode: TarkovGameMode) {
  return client.getQueryData<Row>([TASK_DONES_QUERY_KEY, mode]);
}
function checkView(id: number | null, mode: TarkovGameMode, ...done: string[]) {
  expect(host.textContent).toBe([id ?? "guest", mode, ...done].join("/"));
  expect(localStorage.getItem(TARKOV_PROGRESS_OWNER_KEY)).toBe(id ? "user:" + id : "guest");
  expect(ledger.loadTaskDoneIds(mode)).toEqual(done);
}
function reply(request: ReturnType<typeof deferred<Row>>, done: string[], epoch = 0) {
  return act(async () => request.resolve(tasks(done, epoch)));
}
function switchMode() {
  return act(async () => host.querySelector("button")!.click());
}

async function guestPrompt(extra: Record<string, string> = {}) {
  localStorage.setItem(
    TARKOV_GUEST_PROGRESS_KEY,
    JSON.stringify({
      [taskKey]: JSON.stringify({ v: 1, pvp: ["guest"], pve: ["guest-reset"] }),
      [TARKOV_KEY_PACKS_STORAGE_KEY]: JSON.stringify(["key"]),
      ...extra,
    }),
  );
  await mount(A);
  await reply(reads[0], []);
  await vi.dynamicImportSettled();
  expect(dialog.confirm).toHaveBeenCalledTimes(1);
  return dialog.confirm.mock.calls[0][0];
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date("2026-01-02T00:00:00Z"));
  host = document.createElement("div");
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  requests = [];
  reads = [];
  writes = [];
  dialog.confirm.mockReturnValue({ destroy: vi.fn() });
  api.fetchTarkovTaskDonesFor.mockImplementation((mode: TarkovGameMode) => {
    requests.push([identity(), mode, "GET"].join("/"));
    const read = deferred<Row>();
    reads.push(read);
    return read.promise;
  });
  api.writeTaskProgressLedger.mockImplementation(({ done }, _prev, { gameMode }) => {
    requests.push([identity(), gameMode, "write", ...done].join("/"));
    const write = deferred<Row>();
    writes.push(write);
    return write.promise;
  });
});
afterEach(() => {
  unmount();
  cancelAccountMapFilters();
  client.clear();
  useAuthStore.setState({ user: null });
  ledger.clearTabQuestEpochs();
  resetTarkovGameModeRuntime();
  localStorage.clear(); // 此文件独立 jsdom 的合成数据
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("账号与模式异步恢复", () => {
  it("旧版无归属账登录后保留未知任务，正式服上传期间切到 PvE 再返回", async () => {
    localStorage.setItem(taskKey, JSON.stringify({ v: 1, pvp: ["legacy"], pve: ["before-reset"] }));
    await mount(A);
    checkView(A, "pvp", "legacy");
    await reply(reads[0], []);
    expect(cached("pvp")?.task_ids).toEqual(["legacy"]);
    expect(writes).toHaveLength(1);
    await switchMode();
    checkView(A, "pve", "before-reset");
    await reply(reads[1], ["after-reset"], 3);
    checkView(A, "pve", "after-reset");
    await reply(writes[0], ["legacy"]);
    checkView(A, "pve", "after-reset");
    expect(cached("pve")).toMatchObject({ task_ids: ["after-reset"], reset_epoch: 3 });
    expect(ledger.loadQuestServerEpoch("pve")).toBe(3);
    await switchMode();
    checkView(A, "pvp", "legacy");
    expect(cached("pvp")?.task_ids).toEqual(["legacy"]);
    expect(requests).toEqual(["11/pvp/GET", "11/pvp/write/legacy", "11/pve/GET"]);
  });

  it.each([false, true])("B 先返回，A 的晚到读取不能覆盖 B（中途退出 %s）", async (logout) => {
    await mount(A);
    if (logout) {
      await act(async () => changeUser(null));
      checkView(null, "pvp");
      expect(cached("pvp")).toBeUndefined();
    }
    await act(async () => changeUser(B));
    await reply(reads[1], ["b"], 2);
    checkView(B, "pvp", "b");
    await reply(reads[0], ["a"], 4);
    checkView(B, "pvp", "b");
    expect(cached("pvp")).toMatchObject({ task_ids: ["b"], reset_epoch: 2 });
    expect(ledger.loadQuestServerEpoch("pvp")).toBe(2);
    expect(requests).toEqual(["11/pvp/GET", "22/pvp/GET"]);
  });

  it("A 上传晚于 B 登录对账，界面、缓存和本机账都保留 B 的任务", async () => {
    localStorage.setItem(taskKey, JSON.stringify({ v: 1, pvp: ["a"] }));
    await mount(A);
    await reply(reads[0], []);
    checkView(A, "pvp", "a");
    expect(writes).toHaveLength(1);
    await act(async () => changeUser(B));
    await reply(reads[1], ["b"]);
    checkView(B, "pvp", "b");
    expect(cached("pvp")?.task_ids).toEqual(["b"]);
    await reply(writes[0], ["a"]);
    checkView(B, "pvp", "b");
    expect(cached("pvp")?.task_ids).toEqual(["b"]);
    expect(requests).toEqual(["11/pvp/GET", "11/pvp/write/a", "22/pvp/GET"]);
  });

  it.each(["换号", "退出", "同账号重新登录", "跨标签换代"])(
    "访客导入后任务上传迟到，%s不接纳旧回包",
    async (action) => {
      const prompt = await guestPrompt();
      api.fetchTarkovTaskDonesFor.mockResolvedValue(tasks([]));
      api.mergeTarkovKeyOwns.mockResolvedValue({ item_ids: ["key"] });
      await act(async () => prompt.onOk());
      expect(writes).toHaveLength(1);
      if (action === "跨标签换代") {
        localStorage.setItem(TARKOV_PROGRESS_SESSION_KEY, "user:11/later");
        localStorage.setItem(taskKey, JSON.stringify({ v: 1, pvp: ["later"] }));
      } else {
        await act(async () => changeUser(null));
        if (action !== "退出") {
          api.fetchTarkovTaskDonesFor.mockResolvedValue(tasks(["later"]));
          await act(async () => changeUser(action === "换号" ? B : A));
        }
      }
      const previous = cached("pvp");
      await reply(writes[0], ["guest", "extra"]);
      expect(ledger.loadTaskDoneIds("pvp")).toEqual(action === "退出" ? [] : ["later"]);
      expect(cached("pvp")).toBe(previous);
      expect(writes).toHaveLength(1);
    },
  );

  it("卸载后响应只进入原 Query，旧记录不变", async () => {
    const old = JSON.stringify({ v: 1, pvp: ["unknown"] });
    localStorage.setItem(taskKey, old);
    await mount(A);
    checkView(A, "pvp", "unknown");
    unmount();
    await reply(reads[0], ["late"], 7);
    expect(host.textContent).toBe("");
    expect(localStorage.getItem(taskKey)).toBe(old);
    expect(cached("pvp")?.task_ids).toEqual(["late"]);
    expect(requests).toEqual(["11/pvp/GET"]);
  });

  it("多标签旧事件到达时按当前存储读取模式和重置边界", async () => {
    await mount(A);
    await reply(reads[0], ["first"]);
    function late(key: string, newValue: string) {
      window.dispatchEvent(
        new StorageEvent("storage", { key, newValue, storageArea: localStorage }),
      );
    }
    localStorage.setItem(TARKOV_GAME_MODE_STORAGE_KEY, "pve");
    await act(async () => late(TARKOV_GAME_MODE_STORAGE_KEY, "pvp"));
    await reply(reads[1], ["old"], 1);
    checkView(A, "pve", "old");
    const old = localStorage.getItem(taskKey)!;
    localStorage.setItem(
      taskKey,
      JSON.stringify({ ...JSON.parse(old), pve: ["new"], questServerEpoch: { pvp: 0, pve: 2 } }),
    );
    await act(async () => late(taskKey, old));
    checkView(A, "pve", "new");
    expect(ledger.loadTabQuestEpoch("pve")).toBe(2);
    // 现状观察：storage 事件更新本页进度，Query 仍是上次 GET 的快照。
    expect(cached("pve")).toMatchObject({ task_ids: ["old"], reset_epoch: 1 });
    expect(ledger.loadTaskDoneIds("pvp")).toEqual(["first"]);
    expect(requests).toEqual(["11/pvp/GET", "11/pve/GET"]);
  });

  it("切号取消待发筛选，记录已发读取在 B 登录后返回的结果", async () => {
    const map = deferred<{ saved: boolean; prefs: typeof DEFAULT_TARKOV_MAP_VIEWER_PREFS }>();
    api.fetchTarkovMapFilters.mockReturnValue(map.promise);
    api.saveTarkovMapFilters.mockResolvedValue({});
    await mount(A);
    const pending = pullAccountMapFilters(() => false);
    scheduleAccountMapFilters(DEFAULT_TARKOV_MAP_VIEWER_PREFS);
    await act(async () => changeUser(B));
    await reply(reads[1], ["b"]);
    await reply(reads[0], ["a"]);
    await vi.advanceTimersByTimeAsync(401);
    map.resolve({ saved: true, prefs: { ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showLabels: false } });
    // RF-137 修复后：切号后 A 的迟到筛选读取应被丢弃并返回 null，不能泄露给 B。
    expect(await pending).toBeNull();
    expect(api.fetchTarkovMapFilters).toHaveBeenCalledTimes(1);
    expect(api.saveTarkovMapFilters).not.toHaveBeenCalled();
    checkView(B, "pvp", "b");
    expect(cached("pvp")?.task_ids).toEqual(["b"]);
    expect(requests).toEqual(["11/pvp/GET", "22/pvp/GET"]);
  });

  it("访客导入在钥匙合并期间换号，保留暂存且不把后续进度写入 B", async () => {
    localStorage.setItem(taskKey, JSON.stringify({ v: 1, pvp: ["guest-task"] }));
    localStorage.setItem(TARKOV_KEY_PACKS_STORAGE_KEY, JSON.stringify(["key"]));
    await mount(null);
    await act(async () => changeUser(A));
    await reply(reads[0], []);
    await vi.dynamicImportSettled();
    const stash = localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY);
    expect(stash).toBeTruthy();
    const merge = deferred<{ item_ids: string[] }>();
    api.mergeTarkovKeyOwns.mockReturnValueOnce(merge.promise);
    const result = dialog.confirm.mock.calls[0][0].onOk();
    await vi.dynamicImportSettled();
    await reply(reads[1], []);
    await reply(reads[2], []);
    expect(api.mergeTarkovKeyOwns.mock.calls[0][0]).toEqual(["key"]);
    await act(async () => changeUser(B));
    await reply(reads[3], ["b"]);
    await act(async () => {
      merge.resolve({ item_ids: ["key"] });
      await result;
    });
    expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBe(stash);
    expect(loadOwnedIds()).toEqual([]);
    expect(client.getQueryData(tarkovKeyOwnsQueryKey(A))).toBeUndefined();
    expect(client.getQueryData(tarkovKeyOwnsQueryKey(B))).toBeUndefined();
    checkView(B, "pvp", "b");
  });

  it.each(["导入", "不导入"])("已替换的暂存不受原对话框的%s操作影响", async (choice) => {
    const prompt = await guestPrompt();
    const newer = JSON.stringify({ [taskKey]: JSON.stringify(["new"]) });
    localStorage.setItem(TARKOV_GUEST_PROGRESS_KEY, newer);
    if (choice === "导入") {
      api.fetchTarkovTaskDonesFor.mockResolvedValue(tasks([]));
      api.mergeTarkovKeyOwns.mockResolvedValue({ item_ids: ["key"] });
      await act(async () => prompt.onOk());
    } else prompt.onCancel();
    expect(api.fetchTarkovTaskDonesFor).toHaveBeenCalledTimes(1);
    expect(api.mergeTarkovKeyOwns).not.toHaveBeenCalled();
    expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBe(newer);
    checkView(A, "pvp");
  });

  it("明确拒绝只丢弃当时的暂存，不请求边界或合并钥匙", async () => {
    const prompt = await guestPrompt();
    prompt.onCancel();
    expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBeNull();
    expect(requests).toEqual(["11/pvp/GET"]);
    expect(api.mergeTarkovKeyOwns).not.toHaveBeenCalled();
    checkView(A, "pvp");
  });

  it.each(["卸载", "换号", "退出再登录"])(
    "加载导入模块时%s，旧确认不得发起请求",
    async (change) => {
      const prompt = await guestPrompt();
      const stash = localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY);
      const result = prompt.onOk();
      if (change === "卸载") unmount();
      else
        act(() => {
          changeUser(change === "换号" ? B : null);
          if (change !== "换号") changeUser(A);
        });
      await vi.dynamicImportSettled();
      expect(requests).toEqual(change === "换号" ? ["11/pvp/GET", "22/pvp/GET"] : ["11/pvp/GET"]);
      await result;
      expect(api.mergeTarkovKeyOwns).not.toHaveBeenCalled();
      expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBe(stash);
      expect(dialog.success).not.toHaveBeenCalled();
    },
  );

  it.each(["退出", "换号", "同账号新代次", "新暂存"])(
    "两个模式的边界返回之间发生%s，停止后续操作",
    async (change) => {
      const prompt = await guestPrompt();
      api.mergeTarkovKeyOwns.mockResolvedValue({ item_ids: ["key"] });
      const result = prompt.onOk();
      await vi.dynamicImportSettled();
      await reply(reads[2], [], 4);
      if (change === "同账号新代次")
        localStorage.setItem(TARKOV_PROGRESS_SESSION_KEY, "user:11/next");
      else if (change === "新暂存")
        localStorage.setItem(TARKOV_GUEST_PROGRESS_KEY, JSON.stringify({ [taskKey]: '["next"]' }));
      else await act(async () => changeUser(change === "退出" ? null : B));
      const stash = localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY);
      await act(async () => {
        reads[1].resolve(tasks([]));
        await result;
      });
      expect(api.mergeTarkovKeyOwns).not.toHaveBeenCalled();
      expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBe(stash);
      expect(ledger.loadTaskDoneIds("pvp")).toEqual([]);
      expect(dialog.success).not.toHaveBeenCalled();
    },
  );

  it.each(["边界", "钥匙"])("%s读取或提交失败时未确认的步骤仍可恢复", async (stage) => {
    const prompt = await guestPrompt();
    const stash = localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY);
    if (stage === "边界") api.fetchTarkovTaskDonesFor.mockRejectedValueOnce(new Error("offline"));
    api.fetchTarkovTaskDonesFor.mockResolvedValue(tasks([]));
    api.mergeTarkovKeyOwns.mockRejectedValue(new Error("offline"));
    await act(async () => prompt.onOk());
    expect(api.mergeTarkovKeyOwns).toHaveBeenCalledTimes(stage === "钥匙" ? 1 : 0);
    expect(dialog.error).toHaveBeenCalledOnce();
    expect(dialog.success).not.toHaveBeenCalled();
    expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBe(stash);
    checkView(A, "pvp");
  });

  it("钥匙回包之前另一标签替换暂存，旧结果不更新本机或 Query", async () => {
    const prompt = await guestPrompt();
    const merge = deferred<{ item_ids: string[] }>();
    api.fetchTarkovTaskDonesFor.mockResolvedValue(tasks([]));
    api.mergeTarkovKeyOwns.mockReturnValue(merge.promise);
    const result = prompt.onOk();
    await vi.dynamicImportSettled();
    expect(api.mergeTarkovKeyOwns).toHaveBeenCalledOnce();
    const next = JSON.stringify({ [taskKey]: '["next"]' });
    localStorage.setItem(TARKOV_GUEST_PROGRESS_KEY, next);
    await act(async () => {
      merge.resolve({ item_ids: ["key"] });
      await result;
    });
    expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBe(next);
    expect(loadOwnedIds()).toEqual([]);
    expect(client.getQueryData(tarkovKeyOwnsQueryKey(A))).toBeUndefined();
    expect(dialog.success).not.toHaveBeenCalled();
    checkView(A, "pvp");
  });

  it("确认钥匙后切号，旧导入不再写任务、步骤、阵营或布局", async () => {
    const prompt = await guestPrompt({
      [RAID_PREP_OBJ_DONE_STORAGE]: JSON.stringify({ "user:guest:pvp:woods": { task: ["obj"] } }),
      [TARKOV_PMC_FACTION_STORAGE_KEY]: JSON.stringify({ pvp: "bear" }),
      [TARKOV_COLLECTION_LAYOUT_STORAGE_KEY]: JSON.stringify({
        v: 2,
        pvp: { v: 2, placements: [{ itemId: "item", col: 0, row: 0 }] },
      }),
    });
    const stash = localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY);
    api.fetchTarkovTaskDonesFor.mockResolvedValue(tasks([]));
    api.mergeTarkovKeyOwns.mockResolvedValue({ item_ids: ["key"] });
    const stop = client.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.query.queryKey[0] === tarkovKeyOwnsQueryKey(A)[0]) {
        stop();
        changeUser(B);
      }
    });
    await act(async () => prompt.onOk());
    checkView(B, "pvp");
    expect(requests).toEqual(["11/pvp/GET"]);
    expect(api.writeTaskProgressLedger).not.toHaveBeenCalled();
    expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBe(stash);
    for (const key of [
      RAID_PREP_OBJ_DONE_STORAGE,
      TARKOV_PMC_FACTION_STORAGE_KEY,
      TARKOV_COLLECTION_LAYOUT_STORAGE_KEY,
    ]) {
      expect(localStorage.getItem(key)).toBeNull();
    }
    expect(dialog.success).not.toHaveBeenCalled();
  });

  it("钥匙响应仅确认部分时，保留缺项，重复点击只提交一次", async () => {
    const prompt = await guestPrompt({ [TARKOV_KEY_PACKS_STORAGE_KEY]: '["key","unknown"]' });
    api.fetchTarkovTaskDonesFor.mockResolvedValue(tasks([], 1));
    api.mergeTarkovKeyOwns.mockResolvedValue({ item_ids: ["key", "earlier"] });
    await act(async () => {
      await Promise.all([prompt.onOk(), prompt.onOk()]);
    });
    expect(api.mergeTarkovKeyOwns).toHaveBeenCalledTimes(1);
    expect(loadOwnedIds()).toEqual(["key", "earlier"]);
    expect(JSON.parse(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)!)).toEqual({
      [TARKOV_KEY_PACKS_STORAGE_KEY]: '["unknown"]',
    });
    expect(dialog.error).toHaveBeenCalledOnce();
    expect(dialog.success).not.toHaveBeenCalled();
  });

  it("跨标签等待期间另一个导入已完成，取得锁后不再发请求", async () => {
    const prompt = await guestPrompt();
    const release = deferred<boolean>();
    const request = vi.fn(async (_name: string, run: () => Promise<unknown>) => {
      await release.promise;
      return run();
    });
    vi.stubGlobal("navigator", { locks: { request } });
    const result = prompt.onOk();
    expect(request).toHaveBeenCalledOnce();
    localStorage.removeItem(TARKOV_GUEST_PROGRESS_KEY);
    release.resolve(true);
    await result;
    expect(requests).toEqual(["11/pvp/GET"]);
    expect(api.mergeTarkovKeyOwns).not.toHaveBeenCalled();
    expect(dialog.success).not.toHaveBeenCalled();
    checkView(A, "pvp");
  });

  it("合并期间另一页重置 PvE，保留新边界并只导入正式模式任务", async () => {
    const prompt = await guestPrompt();
    const merge = deferred<{ item_ids: string[] }>();
    api.fetchTarkovTaskDonesFor.mockResolvedValue(tasks([]));
    api.mergeTarkovKeyOwns.mockReturnValue(merge.promise);
    const result = prompt.onOk();
    await vi.dynamicImportSettled();
    expect(api.mergeTarkovKeyOwns).toHaveBeenCalledOnce();
    localStorage.setItem(
      taskKey,
      JSON.stringify({ v: 1, pve: ["after-reset"], questServerEpoch: { pve: 4 } }),
    );
    await act(async () => {
      merge.resolve({ item_ids: ["key"] });
      await result;
    });
    checkView(A, "pvp", "guest");
    expect(ledger.loadTaskDoneIds("pve")).toEqual(["after-reset"]);
    expect(ledger.loadQuestServerEpoch("pve")).toBe(4);
    expect(dialog.success).toHaveBeenCalledWith(expect.stringContaining("PvE"), 6);
    expect(requests).toEqual(["11/pvp/GET", "11/pvp/write/guest"]);
  });

  it("步骤落到当前账号，阵营和旧版布局保留已有模式并补缺", async () => {
    const layout = (itemId: string) => ({ v: 2, placements: [{ itemId, col: 0, row: 0 }] });
    const prompt = await guestPrompt({
      [RAID_PREP_OBJ_DONE_STORAGE]: JSON.stringify({ "user:guest:pvp:woods": { task: ["obj"] } }),
      [TARKOV_PMC_FACTION_STORAGE_KEY]: JSON.stringify({ pvp: "bear", pve: "usec" }),
      [TARKOV_COLLECTION_LAYOUT_STORAGE_KEY]: JSON.stringify({
        v: 2,
        pvp: layout("guest-pvp"),
        pve: layout("guest-pve"),
      }),
    });
    localStorage.setItem(TARKOV_PMC_FACTION_STORAGE_KEY, JSON.stringify({ pvp: "usec" }));
    localStorage.setItem(
      TARKOV_COLLECTION_LAYOUT_STORAGE_KEY,
      JSON.stringify({ v: 2, pve: layout("existing") }),
    );
    api.fetchTarkovTaskDonesFor.mockResolvedValue(tasks([]));
    api.mergeTarkovKeyOwns.mockResolvedValue({ item_ids: ["key"] });
    api.fetchTarkovCollectionLayout.mockResolvedValue({
      saved: false,
      revision: 0,
      placements: [],
    });
    api.saveTarkovCollectionLayout.mockImplementation(async (body: { placements: unknown[] }) => ({
      saved: true,
      revision: 1,
      placements: body.placements,
    }));
    await act(async () => prompt.onOk());
    expect(JSON.parse(localStorage.getItem(RAID_PREP_OBJ_DONE_STORAGE)!)).toEqual({
      "user:11:pvp:woods": { task: ["obj"] },
    });
    expect(JSON.parse(localStorage.getItem(TARKOV_PMC_FACTION_STORAGE_KEY)!)).toEqual({
      pvp: "usec",
      pve: "usec",
    });
    expect(JSON.parse(localStorage.getItem(TARKOV_COLLECTION_LAYOUT_STORAGE_KEY)!)).toEqual({
      v: 2,
      pvp: layout("guest-pvp"),
      pve: layout("existing"),
    });
    expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBeNull();
    expect(dialog.success).toHaveBeenCalledOnce();
  });

  it("阵营落盘失败后立即退出，重登可恢复未交给同步流程的任务", async () => {
    const prompt = await guestPrompt({ [TARKOV_PMC_FACTION_STORAGE_KEY]: '{"pvp":"bear"}' });
    api.fetchTarkovTaskDonesFor.mockResolvedValue(tasks([]));
    api.mergeTarkovKeyOwns.mockResolvedValue({ item_ids: ["key"] });
    const write = Storage.prototype.setItem;
    const quota = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (key === TARKOV_PMC_FACTION_STORAGE_KEY)
        throw new DOMException("quota", "QuotaExceededError");
      write.call(this, key, value);
    });
    await act(async () => prompt.onOk());
    quota.mockRestore();
    expect(dialog.error).toHaveBeenCalledOnce();
    expect(writes).toHaveLength(0);
    await act(async () => changeUser(null));
    const remaining = JSON.parse(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)!);
    expect(JSON.parse(remaining[taskKey]).pvp).toEqual(["guest"]);
    expect(remaining[TARKOV_KEY_PACKS_STORAGE_KEY]).toBeUndefined();
    await act(async () => changeUser(A));
    await vi.dynamicImportSettled();
    await act(async () => dialog.confirm.mock.calls[1][0].onOk());
    expect(writes).toHaveLength(1);
    await reply(writes[0], ["guest"]);
    checkView(A, "pvp", "guest");
    expect(api.mergeTarkovKeyOwns).toHaveBeenCalledOnce();
    expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBeNull();
  });

  it("访客钥匙提交后任务导入中断，重挂重试保留重置边界", async () => {
    const guest = JSON.stringify({ v: 1, pvp: ["guest-task"], pve: ["guest-reset"] });
    const keys = JSON.stringify({ v: 1, owned: ["key"] });
    localStorage.setItem(taskKey, guest);
    localStorage.setItem(TARKOV_KEY_PACKS_STORAGE_KEY, keys);
    await mount(null);
    checkView(null, "pvp", "guest-task");
    expect(requests).toEqual([]);
    await act(async () => changeUser(A));
    await reply(reads[0], []);
    await vi.dynamicImportSettled();
    const stash = localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)!;
    expect(JSON.parse(stash)).toMatchObject({
      [taskKey]: guest,
      [TARKOV_KEY_PACKS_STORAGE_KEY]: keys,
    });
    api.mergeTarkovKeyOwns.mockImplementation(async (ids: string[]) => {
      requests.push([identity(), "keys", ...ids].join("/"));
      return { item_ids: ids };
    });
    const write = Storage.prototype.setItem;
    const quota = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (key === taskKey) throw new DOMException("quota", "QuotaExceededError");
      write.call(this, key, value);
    });
    async function confirm(attempt: number) {
      expect(dialog.confirm).toHaveBeenCalledTimes(attempt + 1);
      const start = reads.length;
      const result = dialog.confirm.mock.calls[attempt][0].onOk();
      await vi.dynamicImportSettled();
      expect(reads).toHaveLength(start + 2);
      await reply(reads[start + 1], [], 3);
      expect(api.mergeTarkovKeyOwns).toHaveBeenCalledTimes(attempt);
      await act(async () => {
        reads[start].resolve(tasks([]));
        await result;
      });
    }
    await confirm(0);
    quota.mockRestore();
    expect(dialog.error).toHaveBeenCalledTimes(1);
    expect(dialog.success).not.toHaveBeenCalled();
    expect(client.getQueryData(tarkovKeyOwnsQueryKey(A))).toEqual({ item_ids: ["key"] });
    expect(JSON.parse(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)!)).toEqual({
      [taskKey]: guest,
    });
    checkView(A, "pvp");
    unmount();
    await mount(A);
    await vi.dynamicImportSettled();
    await confirm(1);
    await reply(writes[0], ["guest-task"]);
    checkView(A, "pvp", "guest-task");
    expect(cached("pvp")?.task_ids).toEqual(["guest-task"]);
    expect(ledger.loadTaskDoneIds("pve")).toEqual([]);
    expect(loadOwnedIds()).toEqual(["key"]);
    expect(dialog.success).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBeNull();
    // 已确认的钥匙不再合并。
    expect(requests).toEqual([
      "11/pvp/GET",
      "11/pvp/GET",
      "11/pve/GET",
      "11/keys/key",
      "11/pvp/GET",
      "11/pve/GET",
      "11/pvp/write/guest-task",
    ]);
  });
});
