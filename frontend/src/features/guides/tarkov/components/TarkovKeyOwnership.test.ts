// @vitest-environment jsdom
import { act, createElement as h, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import {
  getTarkovProgressSession,
  claimTarkovProgressOwner,
  TARKOV_PROGRESS_OWNER_KEY,
  TARKOV_PROGRESS_SESSION_KEY,
} from "../model/tarkovProgressOwner";
import {
  toggleRaidPrepKeyOwn,
  tarkovKeyOwnsQueryKey,
  loadOwnedIds,
  saveOwnedIds,
  TARKOV_KEY_PACKS_STORAGE_KEY,
  TARKOV_KEY_OWNS_QUERY_KEY,
} from "../model/tarkovKeyPacks";
import { TarkovGameModeContext } from "../providers/tarkovGameModeContext";
import { progressQueryFn } from "../model/tarkovProgressQuery";
import { TarkovCollectionPanel } from "./TarkovCollectionPanel";
import {
  collectionLayoutQueryKey,
  collectionOwnsQueryKey,
  saveCollectionLayout,
  loadCollectionLayout,
} from "../model/tarkovCollection";
import { TarkovKeyPacksPanel } from "./TarkovKeyPacksPanel";

const api = vi.hoisted(() => ({
  fetchTarkovCollection: vi.fn(),
  fetchTarkovCollectionLayout: vi.fn(),
  saveTarkovCollectionLayout: vi.fn(),
  addTarkovKeyOwn: vi.fn(),
  fetchTarkovKeyOwns: vi.fn(),
  mergeTarkovKeyOwns: vi.fn(),
  fetchTarkovKeyPacks: vi.fn(),
  removeTarkovKeyOwn: vi.fn(),
}));
const modal = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock("../api/guidesApi", () => api);
vi.mock("./TarkovGuideItemCell", () => ({ TarkovGuideItemCell: () => null }));
vi.mock("antd", () => ({
  message: { error: vi.fn() },
  Modal: modal,
  Alert: ({ message, action }: { message: string; action: ReactNode }) =>
    h("div", null, message, action),
  Button: ({ onClick, children }: { onClick: () => void; children: ReactNode }) =>
    h("button", { onClick }, children),
  Spin: () => null,
  Tooltip: () => null,
  Table: ({
    columns,
    dataSource,
  }: {
    columns: { render: (v: unknown, row: unknown) => ReactNode }[];
    dataSource: unknown[];
  }) => columns[0]!.render(null, dataSource[0]),
}));

const A = 11,
  B = 22;
const room = ["guides-tarkov-raid-room", "room-1"];
function pending() {
  let resolve!: (row: { item_ids: string[] }) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<{ item_ids: string[] }>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
}
let client: QueryClient;
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
function switchTo(id: number | null) {
  const prev = useAuthStore.getState().user?.id ?? null;
  useAuthStore.setState({
    user:
      id === null
        ? null
        : ({ id } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>),
  });
  claimTarkovProgressOwner(localStorage, id, prev);
  client.clear();
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  host = document.createElement("div");
  root = createRoot(host);
  switchTo(A);
  client.setQueryData(["guides-tarkov-key-packs", "pvp"], { maps: [], unbound: [{ id: "a" }] });
  api.fetchTarkovKeyOwns.mockResolvedValue({ item_ids: [] });
  modal.confirm.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});
async function start(migrate = false) {
  const response = pending();
  if (migrate) localStorage.setItem(TARKOV_KEY_PACKS_STORAGE_KEY, JSON.stringify(["a"]));
  const send = migrate ? api.mergeTarkovKeyOwns : api.addTarkovKeyOwn;
  send.mockReturnValueOnce(response.promise);
  await act(async () => {
    root.render(h(QueryClientProvider, { client }, h(MemoryRouter, null, h(TarkovKeyPacksPanel))));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  if (!migrate)
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="标记我有 a"]')!.click(),
    );
  expect(send.mock.calls[0]?.[0]).toEqual(migrate ? ["a"] : "a");
  return response;
}
function changeAfterUnmount(id: number | null, back = false) {
  act(() => root.render(null));
  switchTo(id);
  if (back) switchTo(A);
  const current = back ? A : id;
  saveOwnedIds(["new"], current !== null);
  if (current !== null)
    client.setQueryData([...TARKOV_KEY_OWNS_QUERY_KEY, current], { item_ids: ["new"] });
  client.setQueryData(room, { id: 1 });
  return current;
}
function checkNewOwner(current: number | null) {
  expect(localStorage.getItem(TARKOV_PROGRESS_OWNER_KEY)).toBe(
    current === null ? "guest" : "user:" + current,
  );
  expect({
    local: loadOwnedIds(),
    queries: client.getQueriesData({ queryKey: TARKOV_KEY_OWNS_QUERY_KEY }),
    room: client.getQueryState(room)?.isInvalidated,
  }).toEqual({
    local: ["new"],
    queries:
      current === null ? [] : [[[...TARKOV_KEY_OWNS_QUERY_KEY, current], { item_ids: ["new"] }]],
    room: false,
  });
}
it.each([
  [B, false],
  [null, false],
  [B, true],
] as const)("清理与取消订阅后旧成功不能写入 %s，切回 %s", async (id, back) => {
  const response = await start();
  const current = changeAfterUnmount(id, back);
  await act(async () => response.resolve({ item_ids: ["a"] }));
  checkNewOwner(current);
});
it("旧失败不重新读取新账号或回滚", async () => {
  const response = await start();
  changeAfterUnmount(B);
  await act(async () => response.reject(new Error("save")));
  checkNewOwner(B);
  expect(api.fetchTarkovKeyOwns).toHaveBeenCalledTimes(1);
});
it.each([true, false])(
  "两次切号通知未到时，钥匙回拉成功为 %s，查询缓存不被改写",
  async (success) => {
    const response = await start();
    const read = pending();
    api.fetchTarkovKeyOwns.mockReturnValueOnce(read.promise);
    await act(async () => response.reject(new Error("save")));
    expect(api.fetchTarkovKeyOwns).toHaveBeenCalledTimes(2);
    localStorage.setItem(TARKOV_PROGRESS_SESSION_KEY, "user:11/new-login");
    saveOwnedIds(["fresh"], true);
    const key = tarkovKeyOwnsQueryKey(A);
    client.setQueryData(key, { item_ids: ["fresh"] });
    const before = client.getQueryState(key);
    await act(async () => {
      if (success) read.resolve({ item_ids: ["old"] });
      else read.reject(new Error("old read"));
      await vi.waitFor(() => expect(client.isMutating()).toBe(0), { timeout: 1500, interval: 10 });
    });
    expect(client.getQueryState(key)).toMatchObject({
      fetchStatus: "idle",
      status: "success",
      data: { item_ids: ["fresh"] },
      dataUpdateCount: before?.dataUpdateCount,
      errorUpdateCount: before?.errorUpdateCount,
    });
    expect(loadOwnedIds()).toEqual(["fresh"]);
  },
);

it("本机归属仍是上一账号时，钥匙面板不展示其离线勾选", async () => {
  saveOwnedIds(["a"], true);
  localStorage.setItem(TARKOV_PROGRESS_OWNER_KEY, "user:22");
  localStorage.setItem(TARKOV_PROGRESS_SESSION_KEY, "user:22/other");
  await act(async () => {
    root.render(h(QueryClientProvider, { client }, h(MemoryRouter, null, h(TarkovKeyPacksPanel))));
  });
  expect(host.querySelector('[aria-label="取消我有 a"]')).toBeNull();
  expect(host.querySelector('[aria-label="标记我有 a"]')).not.toBeNull();
  expect(loadOwnedIds()).toEqual(["a"]);
});
it.each([true, false])("回拉开始后换号，回拉成功为 %s", async (success) => {
  const response = await start();
  const read = pending();
  api.fetchTarkovKeyOwns.mockReturnValueOnce(read.promise);
  await act(async () => response.reject(new Error("save")));
  expect(api.fetchTarkovKeyOwns).toHaveBeenCalledTimes(2);
  changeAfterUnmount(B);
  await act(async () =>
    success ? read.resolve({ item_ids: ["a"] }) : read.reject(new Error("read")),
  );
  checkNewOwner(B);
});
it("旧版数组迁移在换号后完成", async () => {
  const response = await start(true);
  changeAfterUnmount(B);
  await act(async () => response.resolve({ item_ids: ["a"] }));
  checkNewOwner(B);
});
it("同一登录离开面板后仍接收确认，只失效房间", async () => {
  const response = await start();
  act(() => root.render(null));
  client.setQueryData(room, { id: 1 });
  const prep = ["guides-tarkov-raid-prep", "pve"];
  client.setQueryData(prep, {});
  await act(async () => response.resolve({ item_ids: ["a", "unknown"] }));
  expect(loadOwnedIds()).toEqual(["a", "unknown"]);
  expect(client.getQueriesData({ queryKey: TARKOV_KEY_OWNS_QUERY_KEY })).toEqual([
    [tarkovKeyOwnsQueryKey(A), { item_ids: ["a", "unknown"] }],
  ]);
  expect(client.getQueryState(room)?.isInvalidated).toBe(true);
  expect(client.getQueryState(prep)?.isInvalidated).toBe(false);
});
it.each([true, false])("当前登录失败后采用回拉，回拉成功为 %s", async (success) => {
  api.fetchTarkovKeyOwns.mockResolvedValueOnce({ item_ids: ["old"] });
  const response = await start();
  if (success) api.fetchTarkovKeyOwns.mockResolvedValueOnce({ item_ids: ["remote"] });
  else api.fetchTarkovKeyOwns.mockRejectedValueOnce(new Error("read"));
  await act(async () => response.reject(new Error("save")));
  const ids = success ? ["remote"] : ["old"];
  expect(loadOwnedIds()).toEqual(ids);
  expect(client.getQueryData(tarkovKeyOwnsQueryKey(A))).toEqual({ item_ids: ids });
});
it.each([true, false])("准备页乐观写后换号，旧请求成功为 %s", async (success) => {
  const response = pending();
  const action = toggleRaidPrepKeyOwn(
    client,
    getTarkovProgressSession(),
    ["before"],
    "a",
    () => response.promise,
  );
  expect(loadOwnedIds()).toEqual(["before", "a"]);
  expect(client.getQueryData(tarkovKeyOwnsQueryKey(A))).toEqual({ item_ids: ["before", "a"] });
  changeAfterUnmount(B);
  if (success) response.resolve({ item_ids: ["a"] });
  else response.reject(new Error("save"));
  await action;
  checkNewOwner(B);
});
it("准备页同一登录保存失败回滚原集合", async () => {
  const action = toggleRaidPrepKeyOwn(client, getTarkovProgressSession(), ["a"], "a", async () => {
    throw new Error("save");
  });
  await expect(action).rejects.toThrow("save");
  expect(loadOwnedIds()).toEqual(["a"]);
  expect(client.getQueryData(tarkovKeyOwnsQueryKey(A))).toEqual({ item_ids: ["a"] });
});
it("旧 GET 最后才返回，不取消同键的新登录请求", async () => {
  const old = pending();
  const fresh = pending();
  const queryKey = tarkovKeyOwnsQueryKey(A);
  const read = (request: ReturnType<typeof pending>) =>
    client.fetchQuery({
      queryKey,
      queryFn: progressQueryFn(getTarkovProgressSession(), () => request.promise),
    });
  const previous = read(old).catch(() => null);
  switchTo(B);
  switchTo(A);
  const current = read(fresh);
  old.resolve({ item_ids: ["old"] });
  await previous;
  expect(client.getQueryState(queryKey)?.fetchStatus).toBe("fetching");
  fresh.resolve({ item_ids: ["fresh"] });
  await current;
  expect(client.getQueryData(queryKey)).toEqual({ item_ids: ["fresh"] });
});

it("没有浏览器存储时同号重登也淘汰旧操作", () => {
  claimTarkovProgressOwner(null, B, A);
  const session = getTarkovProgressSession();
  claimTarkovProgressOwner(null, null, B);
  claimTarkovProgressOwner(null, B, null);
  expect(session.isCurrent()).toBe(false);
  expect(getTarkovProgressSession().isCurrent()).toBe(true);
});
it("收集旧实例迁移完成不能重建布局", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  saveCollectionLayout("pvp", { v: 2, placements: [{ itemId: "a", col: 0, row: 0 }] });
  client.setQueryData(["guides-tarkov-collection", "pvp"], {
    items: [{ id: "a", name: "a", width: 1, height: 1 }],
  });
  api.fetchTarkovCollectionLayout.mockResolvedValue({ saved: false, revision: 0, placements: [] });
  let finish!: (value: unknown) => void;
  api.saveTarkovCollectionLayout.mockReturnValueOnce(
    new Promise((ok) => {
      finish = ok;
    }),
  );
  await act(async () => root.render(h(QueryClientProvider, { client }, h(TarkovCollectionPanel))));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(api.saveTarkovCollectionLayout.mock.calls[0]?.[0].placements[0].item_id).toBe("a");
  const previousKey = collectionLayoutQueryKey("pvp");
  changeAfterUnmount(B);
  await act(async () =>
    finish({ saved: true, revision: 1, placements: [{ item_id: "a", col: 0, row: 0 }] }),
  );
  expect(client.getQueryData(previousKey)).toBeUndefined();
  expect(client.getQueryData(collectionLayoutQueryKey("pvp"))).toBeUndefined();
  expect(loadCollectionLayout("pvp")).toBeNull();
});

const getLayout = api.fetchTarkovCollectionLayout,
  putLayout = api.saveTarkovCollectionLayout;
const remote = (...ids: string[]) => ({
  saved: true,
  revision: 6,
  placements: ids.map((item_id, col) => ({ item_id, col, row: 0, rotated: false })),
});
function sample() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  getLayout.mockResolvedValue(remote("a", "b"));
  putLayout.mockResolvedValue({ ...remote("a", "b", "c"), revision: 7 });
}
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
async function openBoard(mode: "pvp" | "pve" = "pvp") {
  client.setQueryData(["guides-tarkov-collection", mode], {
    items: ["a", "b", "c"].map((id) => ({ id, name: id, width: 1, height: 1 })),
  });
  await act(async () =>
    root.render(
      h(
        QueryClientProvider,
        { client },
        h(
          TarkovGameModeContext.Provider,
          { value: { mode, setMode: () => {} } },
          h(TarkovCollectionPanel),
        ),
      ),
    ),
  );
  await settle();
  await settle();
}
async function reloadBoard() {
  act(() => root.render(null));
  client.clear();
  await openBoard();
}
async function addC() {
  await act(async () => {
    host
      .querySelector('[aria-label="未收集道具"] [title="c"]')
      ?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, ctrlKey: true, button: 0 }));
  });
}
const board = () =>
  Array.from(host.querySelectorAll('[aria-label="收藏家格子"] [title]'), (el) =>
    el.getAttribute("title"),
  ).sort();
it("布局 GET 失败不能用 [c] 覆盖 [a,b]", async () => {
  sample();
  getLayout.mockRejectedValue(new Error("offline"));
  await openBoard();
  await settle();
  await addC();
  expect(putLayout.mock.calls.map(([body]) => body.placements)).toEqual([]);
  expect(host.textContent).toContain("重试");
});
it.each(["timeout", "429"])("布局 PUT %s 后重载恢复 [a,b,c]，不自动覆盖", async (reason) => {
  sample();
  putLayout.mockRejectedValue(
    Object.assign(new Error(reason), { response: { status: reason === "429" ? 429 : undefined } }),
  );
  await openBoard();
  await addC();
  expect(putLayout).toHaveBeenCalledTimes(1);
  await reloadBoard();
  expect(board()).toEqual(["a", "b", "c"]);
  expect(host.textContent).toContain("待同步");
  expect(putLayout).toHaveBeenCalledTimes(1);
});
function layoutResponse() {
  let resolve!: (data: ReturnType<typeof remote>) => void;
  const promise = new Promise<ReturnType<typeof remote>>((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}
function localIds(mode: "pvp" | "pve" = "pvp") {
  return loadCollectionLayout(mode)?.placements.map((row) => row.itemId);
}
async function retryLayout() {
  await act(async () => {
    host.querySelector<HTMLButtonElement>("button")!.click();
  });
  await settle();
  await settle();
}
it("布局正在保存时投影和确认缓存保留 [a,b]，收到确认才推进", async () => {
  sample();
  const response = layoutResponse();
  putLayout.mockReturnValueOnce(response.promise);
  await openBoard();
  await addC();
  expect(putLayout.mock.calls[0]?.[1]).toBe("pvp");
  expect(
    putLayout.mock.calls[0]?.[0].placements.map((p: { item_id: string }) => p.item_id),
  ).toEqual(["a", "b", "c"]);
  expect(host.textContent).toContain("正在保存");
  expect(localIds()).toEqual(["a", "b"]);
  expect(client.getQueryData(collectionLayoutQueryKey("pvp"))).toEqual(remote("a", "b"));
  expect(client.getQueryData(collectionOwnsQueryKey("pvp"))).toEqual({ item_ids: ["a", "b"] });
  await act(async () => response.resolve({ ...remote("a", "b", "c"), revision: 7 }));
  expect(localIds()).toEqual(["a", "b", "c"]);
  expect(client.getQueryData(collectionOwnsQueryKey("pvp"))).toEqual({ item_ids: ["a", "b", "c"] });
});
it("热目录冷布局期间不接收旧操作，切回时忽略旧 GET 和旧 PUT", async () => {
  sample();
  const saving = layoutResponse(),
    loading = layoutResponse();
  putLayout.mockReturnValueOnce(saving.promise);
  await openBoard();
  await addC();
  getLayout.mockReturnValueOnce(loading.promise);
  await openBoard("pve");
  await addC();
  expect(board()).toEqual([]);
  expect(putLayout).toHaveBeenCalledTimes(1);
  expect(getLayout.mock.calls[1]?.[0]).toBe("pve");
  await openBoard();
  await act(async () => {
    loading.resolve(remote("c"));
    saving.resolve({ ...remote("a", "b", "c"), revision: 7 });
  });
  await settle();
  expect(host.textContent).toContain("待同步");
  expect(localIds()).toEqual(["a", "b"]);
  expect(localIds("pve")).toBeUndefined();
  expect(client.getQueryData(collectionLayoutQueryKey("pvp"))).toEqual(remote("a", "b"));
});
it("失败刷新仍展示草稿，显式重试前发现云端清空则冲突", async () => {
  sample();
  putLayout.mockRejectedValueOnce(new Error("timeout"));
  await openBoard();
  await addC();
  getLayout.mockRejectedValueOnce(new Error("offline"));
  await reloadBoard();
  expect(host.textContent).toContain("待同步");
  expect(board()).toEqual(["a", "b", "c"]);
  getLayout.mockResolvedValueOnce(remote());
  await retryLayout();
  expect(host.textContent).toContain("冲突");
  expect(putLayout).toHaveBeenCalledTimes(1);
  await reloadBoard();
  expect(host.textContent).toContain("待同步");
  await retryLayout();
  expect(putLayout).toHaveBeenCalledTimes(2);
  expect(localIds()).toEqual(["a", "b", "c"]);
});
it("超时后 GET 确认同一布局无需重发，已空账不复活旧布局", async () => {
  sample();
  putLayout.mockRejectedValueOnce(new Error("timeout"));
  await openBoard();
  await addC();
  getLayout.mockResolvedValueOnce({ ...remote("a", "b", "c"), revision: 7 });
  await reloadBoard();
  expect(localIds()).toEqual(["a", "b", "c"]);
  getLayout.mockResolvedValueOnce(remote());
  await reloadBoard();
  expect(board()).toEqual([]);
  expect(localIds()).toEqual([]);
  expect(putLayout).toHaveBeenCalledTimes(1);
});
it("换号不显示他人草稿，同号重新登录只恢复自己的失败草稿", async () => {
  sample();
  putLayout.mockRejectedValueOnce(new Error("429"));
  await openBoard();
  await addC();
  act(() => root.render(null));
  switchTo(B);
  await openBoard();
  expect(board()).toEqual(["a", "b"]);
  expect(host.textContent).not.toContain("待同步");
  act(() => root.render(null));
  switchTo(A);
  await openBoard();
  expect(board()).toEqual(["a", "b", "c"]);
  expect(host.textContent).toContain("待同步");
  expect(putLayout).toHaveBeenCalledTimes(1);
});
it("访客本机编辑不写云端，已导入旧账仅在 saved=false 时按原模式迁移", async () => {
  sample();
  switchTo(null);
  await openBoard("pve");
  await addC();
  expect(localIds("pve")).toEqual(["c"]);
  expect(putLayout).not.toHaveBeenCalled();
  expect(getLayout).not.toHaveBeenCalled();
  const imported = loadCollectionLayout("pve")!;
  act(() => root.render(null));
  switchTo(A);
  saveCollectionLayout("pve", imported);
  getLayout.mockResolvedValueOnce({ saved: false, revision: 0, placements: [] });
  putLayout.mockResolvedValueOnce({ ...remote("c"), revision: 1 });
  await openBoard("pve");
  expect(putLayout.mock.calls[0]?.[1]).toBe("pve");
  expect(putLayout.mock.calls[0]?.[0].expected_revision).toBe(0);
  expect(putLayout.mock.calls[0]?.[0].placements).toEqual(remote("c").placements);
  expect(localIds("pve")).toEqual(["c"]);
  expect(localIds()).toBeUndefined();
});
it("首次保存前列出纯旧勾选，取消只保留本机草稿", async () => {
  sample();
  getLayout.mockResolvedValueOnce({
    saved: false,
    revision: 0,
    placements: [],
    legacy_item_ids: ["a", "b"],
  });
  await openBoard();
  await addC();
  expect(putLayout).not.toHaveBeenCalled();
  expect(modal.confirm).toHaveBeenCalledTimes(1);
  expect(modal.confirm.mock.calls[0]?.[0].title).toBe("首次保存将移除历史勾选");
  await act(async () => modal.confirm.mock.calls[0][0].onCancel());
  expect(putLayout).not.toHaveBeenCalled();
  expect(host.textContent).toContain("收集草稿待同步");
  expect(JSON.parse(localStorage.getItem(draftKey)!)).toMatchObject({
    base: { saved: false, revision: 0, legacyItemIds: ["a", "b"] },
    layout: { placements: [{ itemId: "c", col: 0, row: 0 }] },
  });
});
it("同意首次清理后只发送确认的历史勾选并等待回读", async () => {
  sample();
  getLayout.mockResolvedValueOnce({
    saved: false,
    revision: 0,
    placements: [],
    legacy_item_ids: ["a", "b"],
  });
  putLayout.mockResolvedValueOnce({
    saved: true,
    revision: 1,
    placements: [{ item_id: "c", col: 0, row: 0, rotated: false }],
  });
  await openBoard();
  await addC();
  const config = modal.confirm.mock.calls[0]?.[0];
  expect(config).toBeDefined();
  await act(async () => config.onOk?.());
  expect(putLayout).toHaveBeenCalledWith(
    {
      placements: [{ item_id: "c", col: 0, row: 0, rotated: false }],
      expected_revision: 0,
      confirmed_remove_item_ids: ["a", "b"],
    },
    "pvp",
    expect.any(AbortSignal),
  );
  expect(localIds()).toEqual(["c"]);
  expect(localStorage.getItem(draftKey)).toBeNull();
});
const legacy = (...ids: string[]) => ({
  saved: false,
  revision: 0,
  placements: [],
  legacy_item_ids: ids,
});
it("确认后网络失败再重试，旧的同意不能代替新确认", async () => {
  sample();
  getLayout.mockResolvedValue(legacy("a", "b"));
  putLayout.mockRejectedValueOnce(new Error("offline"));
  await openBoard();
  await addC();
  await act(async () => modal.confirm.mock.calls[0][0].onOk());
  expect(putLayout).toHaveBeenCalledTimes(1);
  await retryLayout();
  expect(modal.confirm).toHaveBeenCalledTimes(2);
  expect(putLayout).toHaveBeenCalledTimes(1);
});
it("旧端新增勾选导致 409，重读后只按新清单重新确认", async () => {
  sample();
  getLayout.mockResolvedValueOnce(legacy("a")).mockResolvedValue(legacy("a", "b", "c"));
  putLayout
    .mockRejectedValueOnce({ response: { status: 409 } })
    .mockResolvedValueOnce({ ...remote("c"), revision: 1 });
  await openBoard();
  await addC();
  const old = modal.confirm.mock.calls[0][0];
  await act(async () => old.onOk());
  expect(host.textContent).toContain("冲突");
  await retryLayout();
  expect(host.textContent).toContain("待同步");
  await retryLayout();
  expect(modal.confirm).toHaveBeenCalledTimes(2);
  await act(async () => old.onOk());
  expect(putLayout).toHaveBeenCalledTimes(1);
  await act(async () => modal.confirm.mock.calls[1][0].onOk());
  expect(putLayout.mock.calls[1][0].confirmed_remove_item_ids).toEqual(["a", "b"]);
  expect(localStorage.getItem(draftKey)).toBeNull();
  expect(localIds()).toEqual(["c"]);
});
it("取消后的迟到确认和切换模式后的弹窗均不能发出保存", async () => {
  sample();
  getLayout.mockResolvedValue(legacy("a"));
  await openBoard();
  await addC();
  const old = modal.confirm.mock.calls[0][0];
  await act(async () => old.onCancel());
  await act(async () => old.onOk());
  expect(putLayout).not.toHaveBeenCalled();
  await retryLayout();
  const next = modal.confirm.mock.calls[1][0];
  await openBoard("pve");
  await act(async () => next.onOk());
  expect(putLayout).not.toHaveBeenCalled();
  expect(localStorage.getItem(draftKey)).not.toBeNull();
});
it("确认期间另一页替换了草稿，不覆盖另一页的编辑", async () => {
  sample();
  getLayout.mockResolvedValue(legacy("a"));
  await openBoard();
  await addC();
  const replacement = JSON.parse(localStorage.getItem(draftKey)!);
  replacement.layout.placements[0].itemId = "b";
  localStorage.setItem(draftKey, JSON.stringify(replacement));
  await act(async () => modal.confirm.mock.calls[0][0].onOk());
  expect(putLayout).not.toHaveBeenCalled();
  expect(host.textContent).toContain("冲突");
  expect(JSON.parse(localStorage.getItem(draftKey)!)).toEqual(replacement);
});
it("未确认的布局和目录缺项都不能发整单", async () => {
  sample();
  getLayout.mockResolvedValueOnce({ placements: [] });
  await openBoard();
  await addC();
  expect(putLayout).not.toHaveBeenCalled();
  getLayout.mockResolvedValueOnce(remote("a", "legacy"));
  await reloadBoard();
  await addC();
  expect(host.textContent).toContain("冲突");
  expect(putLayout).not.toHaveBeenCalled();
});

it("旧布局首次迁移失败保留 v3 原件和待同步草稿，确认后再清理", async () => {
  sample();
  const key = "zhange.guides.tarkov.collectionLayout.v3";
  const original = JSON.stringify({
    v: 3,
    pvp: { v: 3, placements: [{ itemId: "a", col: 0, row: 0 }] },
  });
  localStorage.setItem(key, original);
  getLayout.mockResolvedValue({ saved: false, revision: 0, placements: [] });
  putLayout
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ...remote("a"), revision: 1 });
  await openBoard();
  expect(localStorage.getItem(key)).toBe(original);
  await reloadBoard();
  expect(host.textContent).toContain("待同步");
  expect(putLayout).toHaveBeenCalledTimes(1);
  await retryLayout();
  expect(localStorage.getItem(key)).toBeNull();
  expect(localIds()).toEqual(["a"]);
});
it("热缓存刷新失败或 PUT 返回不完整时，不能冒充已确认", async () => {
  sample();
  client.setQueryData(collectionLayoutQueryKey("pvp"), remote("a"));
  getLayout.mockRejectedValueOnce(new Error("offline"));
  await openBoard();
  await addC();
  expect(putLayout).not.toHaveBeenCalled();
  await retryLayout();
  putLayout.mockResolvedValueOnce({ ...remote("c"), revision: 7 });
  await addC();
  expect(host.textContent).toContain("冲突");
  expect(localIds()).toEqual(["a", "b"]);
  expect(client.getQueryData(collectionLayoutQueryKey("pvp"))).toEqual(remote("a", "b"));
});

const draftKey = "zhange.guides.tarkov.collectionDraft.v1." + A + ".pvp";
async function togglePlaced(id: string) {
  await act(async () => {
    host
      .querySelector('[aria-label="收藏家格子"] [title="' + id + '"]')!
      .dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, ctrlKey: true, button: 0 }));
  });
}

it("连续修改只发送一个在途布局和最后一个草稿，按确认版本递进", async () => {
  sample();
  const first = layoutResponse(),
    second = layoutResponse();
  putLayout.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await openBoard();
  await addC();
  await togglePlaced("c");
  await togglePlaced("b");
  expect(board()).toEqual(["a"]);
  expect(localIds()).toEqual(["a", "b"]);
  expect(putLayout.mock.calls.map(([data]) => data.expected_revision)).toEqual([6]);
  expect(JSON.parse(localStorage.getItem(draftKey)!).layout.placements).toHaveLength(1);
  const accepted = { ...remote("a", "b", "c"), revision: 7 };
  await act(async () => first.resolve(accepted));
  expect(board()).toEqual(["a"]);
  expect(putLayout.mock.calls[1]?.[0]).toEqual({
    placements: remote("a").placements,
    expected_revision: 7,
  });
  expect(client.getQueryData(collectionLayoutQueryKey("pvp"))).toEqual(accepted);
  expect(localIds()).toEqual(["a", "b", "c"]);
  expect(JSON.parse(localStorage.getItem(draftKey)!).base.revision).toBe(7);
  await act(async () => second.resolve({ ...remote("a"), revision: 8 }));
  expect(client.getQueryData(collectionOwnsQueryKey("pvp"))).toEqual({ item_ids: ["a"] });
  expect(localStorage.getItem(draftKey)).toBeNull();
  expect(localIds()).toEqual(["a"]);
});
it("409 后展示冲突，保留草稿，重读同样摆放但更高版本也不能覆盖", async () => {
  sample();
  putLayout.mockRejectedValueOnce({ response: { status: 409 } });
  await openBoard();
  await addC();
  expect(host.textContent).toContain("冲突");
  expect(board()).toEqual(["a", "b", "c"]);
  const draft = localStorage.getItem(draftKey)!;
  expect(JSON.parse(draft).base.revision).toBe(6);
  getLayout.mockResolvedValue({ ...remote("a", "b"), revision: 8 });
  await retryLayout();
  expect(host.textContent).toContain("冲突");
  expect(localStorage.getItem(draftKey)).toBe(draft);
  expect(putLayout).toHaveBeenCalledTimes(1);
});
it("无版本 GET 兼容展示，阻止旧端发起整份保存", async () => {
  sample();
  getLayout.mockResolvedValue({ ...remote("a", "b"), revision: undefined });
  await openBoard();
  expect(board()).toEqual(["a", "b"]);
  await addC();
  expect(putLayout).not.toHaveBeenCalled();
  expect(host.textContent).toContain("冲突");
});
it("无版本旧草稿可见但不自动套用重读后的版本", async () => {
  sample();
  putLayout.mockRejectedValueOnce(new Error("offline"));
  await openBoard();
  await addC();
  const legacy = JSON.parse(localStorage.getItem(draftKey)!);
  delete legacy.base.revision;
  localStorage.setItem(draftKey, JSON.stringify(legacy));
  await reloadBoard();
  expect(board()).toEqual(["a", "b", "c"]);
  expect(host.textContent).toContain("冲突");
  await retryLayout();
  expect(putLayout).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(draftKey)).toBe(JSON.stringify(legacy));
});
it.each([undefined, 6, 8])("PUT 回包版本 %s 未对应本次命令时保留草稿", async (revision) => {
  sample();
  putLayout.mockResolvedValueOnce({ ...remote("a", "b", "c"), revision });
  await openBoard();
  await addC();
  expect(host.textContent).toContain("冲突");
  expect(localIds()).toEqual(["a", "b"]);
  expect(localStorage.getItem(draftKey)).not.toBeNull();
});
it("其他标签页更换同内容草稿的基线后，旧确认不能清理新草稿", async () => {
  sample();
  const first = layoutResponse();
  putLayout.mockReturnValueOnce(first.promise);
  await openBoard();
  await addC();
  const newer = JSON.parse(localStorage.getItem(draftKey)!);
  newer.base.revision = 10;
  localStorage.setItem(draftKey, JSON.stringify(newer));
  await act(async () => first.resolve({ ...remote("a", "b", "c"), revision: 7 }));
  expect(localStorage.getItem(draftKey)).toBe(JSON.stringify(newer));
  expect(host.textContent).toContain("冲突");
});
it("换模式后不续写原页面排队的草稿", async () => {
  sample();
  const first = layoutResponse();
  putLayout.mockReturnValueOnce(first.promise);
  await openBoard();
  await addC();
  await togglePlaced("a");
  await openBoard("pve");
  await act(async () => first.resolve({ ...remote("a", "b", "c"), revision: 7 }));
  expect(putLayout).toHaveBeenCalledTimes(1);
  expect(board()).toEqual(["a", "b"]);
  expect(
    JSON.parse(localStorage.getItem(draftKey)!).layout.placements.map(
      (p: { itemId: string }) => p.itemId,
    ),
  ).toEqual(["b", "c"]);
});

it("重读比草稿基线更旧的相同布局，不能当作本次落账", async () => {
  sample();
  putLayout.mockRejectedValueOnce(new Error("timeout"));
  await openBoard();
  await addC();
  const draft = localStorage.getItem(draftKey);
  getLayout.mockResolvedValueOnce({ ...remote("a", "b", "c"), revision: 5 });
  await reloadBoard();
  expect(host.textContent).toContain("冲突");
  expect(localStorage.getItem(draftKey)).toBe(draft);
  expect(localIds()).toEqual(["a", "b"]);
});
it("后一次写入失败，重挂后只按最近确认版本重试最新草稿", async () => {
  sample();
  const first = layoutResponse();
  putLayout.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error("offline"));
  await openBoard();
  await addC();
  await togglePlaced("c");
  const accepted = { ...remote("a", "b", "c"), revision: 7 };
  await act(async () => first.resolve(accepted));
  expect(host.textContent).toContain("待同步");
  expect(JSON.parse(localStorage.getItem(draftKey)!).base.revision).toBe(7);
  expect(localIds()).toEqual(["a", "b", "c"]);
  getLayout.mockResolvedValue(accepted);
  putLayout.mockResolvedValueOnce({ ...remote("a", "b"), revision: 8 });
  await reloadBoard();
  expect(board()).toEqual(["a", "b"]);
  expect(putLayout).toHaveBeenCalledTimes(2);
  await retryLayout();
  expect(putLayout.mock.calls.map(([data]) => data.expected_revision)).toEqual([6, 7, 7]);
  expect(localIds()).toEqual(["a", "b"]);
  expect(localStorage.getItem(draftKey)).toBeNull();
});

it("RF-139: 连续点击 K1 与 K2 串行写入，K1 失败仅回滚 K1 且保留 K2", async () => {
  const { message } = await import("antd");
  client.setQueryData(["guides-tarkov-key-packs", "pvp"], {
    maps: [],
    unbound: [{ id: "k1" }, { id: "k2" }],
  });
  // Render a table stub that renders every row.
  const k1Req = pending();
  const k2Req = pending();
  api.addTarkovKeyOwn.mockImplementation((id: string) =>
    id === "k1" ? k1Req.promise : k2Req.promise,
  );
  api.fetchTarkovKeyOwns.mockResolvedValueOnce({ item_ids: ["base"] });

  const sess = getTarkovProgressSession();
  const { enqueueTarkovKeyOwnOp } = await import("../model/tarkovKeyPacks");

  const p1 = enqueueTarkovKeyOwnOp(
    client,
    sess,
    ["base"],
    "k1",
    (have) => (have ? api.removeTarkovKeyOwn("k1") : api.addTarkovKeyOwn("k1")),
    {
      onError: () => {
        void message.error("k1 failed");
      },
    },
  );
  const p2 = enqueueTarkovKeyOwnOp(client, sess, ["base"], "k2", (have) =>
    have ? api.removeTarkovKeyOwn("k2") : api.addTarkovKeyOwn("k2"),
  );

  // Strict serialization: K2 does not fire until K1 settles.
  expect(api.addTarkovKeyOwn.mock.calls.map(([id]) => id)).toEqual(["k1"]);
  expect(loadOwnedIds()).toEqual(["base", "k1", "k2"]);

  k1Req.reject(new Error("boom"));
  await p1;
  expect(message.error).toHaveBeenCalledWith("k1 failed");
  // K1 reverted; K2 remains pending!
  expect(loadOwnedIds()).toEqual(["base", "k2"]);
  expect(api.addTarkovKeyOwn.mock.calls.map(([id]) => id)).toEqual(["k1", "k2"]);

  k2Req.resolve({ item_ids: ["base", "k2"] });
  await p2;
  expect(loadOwnedIds()).toEqual(["base", "k2"]);
  expect(client.getQueryData(tarkovKeyOwnsQueryKey(A))).toEqual({ item_ids: ["base", "k2"] });
});

it("RF-139: 同键连续勾选再取消，先到确认不会闪烁恢复勾选", async () => {
  const addReq = pending();
  const delReq = pending();
  api.addTarkovKeyOwn.mockReturnValueOnce(addReq.promise);
  api.removeTarkovKeyOwn.mockReturnValueOnce(delReq.promise);

  const sess = getTarkovProgressSession();
  const { enqueueTarkovKeyOwnOp } = await import("../model/tarkovKeyPacks");

  const p1 = enqueueTarkovKeyOwnOp(client, sess, [], "k1", (have) =>
    have ? api.removeTarkovKeyOwn("k1") : api.addTarkovKeyOwn("k1"),
  );
  const p2 = enqueueTarkovKeyOwnOp(client, sess, [], "k1", (have) =>
    have ? api.removeTarkovKeyOwn("k1") : api.addTarkovKeyOwn("k1"),
  );

  expect(loadOwnedIds()).toEqual([]);
  expect(api.addTarkovKeyOwn).toHaveBeenCalledTimes(1);
  expect(api.removeTarkovKeyOwn).toHaveBeenCalledTimes(0);

  // Even when add resolves with ["k1"], the queued remove keeps projected state unchecked.
  addReq.resolve({ item_ids: ["k1"] });
  await p1;
  expect(loadOwnedIds()).toEqual([]);
  expect(api.removeTarkovKeyOwn).toHaveBeenCalledTimes(1);

  delReq.resolve({ item_ids: [] });
  await p2;
  expect(loadOwnedIds()).toEqual([]);
  expect(client.getQueryData(tarkovKeyOwnsQueryKey(A))).toEqual({ item_ids: [] });
});

it("RF-139: 慢初始 GET 在写入确认后返回不会覆盖新写入", async () => {
  const initialGet = pending();
  api.fetchTarkovKeyOwns.mockReturnValueOnce(initialGet.promise);
  api.addTarkovKeyOwn.mockResolvedValueOnce({ item_ids: ["a"] });

  await act(async () => {
    root.render(h(QueryClientProvider, { client }, h(MemoryRouter, null, h(TarkovKeyPacksPanel))));
  });
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="标记我有 a"]')!.click(),
  );
  await settle();
  expect(loadOwnedIds()).toEqual(["a"]);
  expect(host.querySelector('[aria-label="取消我有 a"]')).not.toBeNull();

  // Slow initial GET arrives with stale empty list; must NOT clobber confirmed ["a"].
  await act(async () => initialGet.resolve({ item_ids: [] }));
  await settle();
  expect(loadOwnedIds()).toEqual(["a"]);
  expect(host.querySelector('[aria-label="取消我有 a"]')).not.toBeNull();
});

it("RF-139: 合并迁移失败提示用户且保留未迁移本机记录", async () => {
  const { message } = await import("antd");
  vi.mocked(message.error).mockClear();
  localStorage.setItem(TARKOV_KEY_PACKS_STORAGE_KEY, JSON.stringify(["a"]));
  api.mergeTarkovKeyOwns.mockRejectedValueOnce(new Error("merge-fail"));

  await act(async () => {
    root.render(h(QueryClientProvider, { client }, h(MemoryRouter, null, h(TarkovKeyPacksPanel))));
  });
  await settle();
  await settle();

  expect(api.mergeTarkovKeyOwns).toHaveBeenCalledWith(["a"]);
  expect(message.error).toHaveBeenCalled();
  // Local storage must NOT be marked migrated on failure.
  expect(JSON.parse(localStorage.getItem(TARKOV_KEY_PACKS_STORAGE_KEY)!)).toEqual(["a"]);
});

it("RF-139: 同账号后续 Query 刷新（异端更新）同步更新 ownedIds，不再被迁移 ref 永久拦截", async () => {
  api.fetchTarkovKeyOwns.mockResolvedValueOnce({ item_ids: [] });
  await act(async () => {
    root.render(h(QueryClientProvider, { client }, h(MemoryRouter, null, h(TarkovKeyPacksPanel))));
  });
  await settle();
  expect(host.querySelector('[aria-label="标记我有 a"]')).not.toBeNull();

  // Simulate cross-device refresh updating Query cache for the same account.
  await act(async () => {
    client.setQueryData(tarkovKeyOwnsQueryKey(A), { item_ids: ["a"] });
  });
  await settle();
  expect(host.querySelector('[aria-label="取消我有 a"]')).not.toBeNull();
  expect(loadOwnedIds()).toEqual(["a"]);
});

it("RF-139: 准备页并发切换 K1 与 K2，K1 失败仅回滚 K1 不覆盖 K2", async () => {
  const sess = getTarkovProgressSession();
  const k1Req = pending();
  const k2Req = pending();
  const p1 = toggleRaidPrepKeyOwn(client, sess, ["base"], "k1", () => k1Req.promise);
  const p2 = toggleRaidPrepKeyOwn(client, sess, ["base"], "k2", () => k2Req.promise);

  expect(loadOwnedIds()).toEqual(["base", "k1", "k2"]);
  k1Req.reject(new Error("k1-save-error"));
  await expect(p1).rejects.toThrow("k1-save-error");
  expect(loadOwnedIds()).toEqual(["base", "k2"]);

  k2Req.resolve({ item_ids: ["base", "k2"] });
  await p2;
  expect(loadOwnedIds()).toEqual(["base", "k2"]);
  expect(client.getQueryData(tarkovKeyOwnsQueryKey(A))).toEqual({ item_ids: ["base", "k2"] });
});
