// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import { TarkovGameModeProvider } from "../providers/tarkovGameModeProvider";
import { applyRuntimeMode, resetTarkovGameModeRuntime } from "../model/tarkovGameMode";
import { claimTarkovProgressOwner } from "../model/tarkovProgressOwner";
import {
  loadTaskDoneIds,
  saveTaskProgress,
  resetTabQuestEpochsForTests,
  TARKOV_TASK_DONES_STORAGE_KEY,
} from "../model/tarkovTaskTree";
import { TarkovTaskManagerPanel } from "./TarkovTaskManagerPanel";

const { get, post, confirm, error } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  confirm: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/shared/api/http", () => ({ client: { get, post } }));
vi.mock("antd", () => ({
  Modal: { confirm },
  message: { error, warning: error },
  Alert: () => null,
  Spin: () => null,
}));
vi.mock("./TarkovTaskFlowBoard", () => ({ TarkovTaskFlowBoard: () => null }));
vi.mock("./TarkovTraderThumb", () => ({ TarkovTraderThumb: () => null }));
vi.mock("./TarkovLogSyncRangeModal", () => ({ TarkovLogSyncRangeModal: () => null }));
vi.mock("../hooks/useTarkovLogSyncDialog", () => ({ useTarkovLogSyncDialog: () => ({}) }));
vi.mock("../hooks/useTarkovPmcFaction", () => ({
  useTarkovPmcFaction: () => ({ faction: "bear" }),
}));

const key = ["guides-tarkov-task-dones", "pvp"];
function ledger(epoch: number, revision: string, task_ids: string[] = ["first"]) {
  return {
    task_ids,
    started_ids: [],
    failed_ids: [],
    objective_dones: [],
    cleared: [],
    reset_epoch: epoch,
    ledger_revision: revision,
  };
}
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let client: QueryClient;
function login(id: number | null) {
  const prev = useAuthStore.getState().user?.id ?? null;
  claimTarkovProgressOwner(localStorage, id, prev);
  useAuthStore.setState({
    user:
      id == null ? null : ({ id } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>),
  });
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  localStorage.clear();
  resetTarkovGameModeRuntime();
  applyRuntimeMode("pvp");
  host = document.createElement("div");
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  client.setQueryData(["guides-tarkov-task-list", "pvp"], { items: [], traders: [] });
  get.mockResolvedValue({ data: ledger(1, "seen") });
  post.mockResolvedValue({ data: ledger(2, "empty", []) });
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  login(null);
  localStorage.clear();
  resetTabQuestEpochsForTests();
  resetTarkovGameModeRuntime();
  vi.unstubAllGlobals();
});
async function open(id: number | null = 1) {
  login(id);
  saveTaskProgress("pvp", ["first"], [], true, false, [], []);
  if (id != null) client.setQueryData(key, ledger(0, "old-cache"));
  await act(async () =>
    root.render(
      h(
        QueryClientProvider,
        { client },
        h(MemoryRouter, null, h(TarkovGameModeProvider, null, h(TarkovTaskManagerPanel))),
      ),
    ),
  );
  await act(async () =>
    Array.from(host.querySelectorAll("button"))
      .find((b) => b.textContent === "清空进度")!
      .click(),
  );
}
function ok(index = 0): () => Promise<void> {
  return confirm.mock.calls[index]![0].onOk;
}
const stored = () => localStorage.getItem(TARKOV_TASK_DONES_STORAGE_KEY);

it.each([1, 2])("旧确认冲突后只刷新预览，重新确认才清空第 %i 代", async (epoch) => {
  const seen = ledger(1, "seen");
  get
    .mockResolvedValueOnce({ data: seen })
    .mockResolvedValue({ data: ledger(epoch, "new", ["first", "second"]) });
  post
    .mockRejectedValueOnce({ response: { status: 409 } })
    .mockResolvedValue({ data: ledger(epoch + 1, "empty", []) });
  await open();
  const before = stored();
  seen.ledger_revision = "mutated";
  seen.reset_epoch = 99;
  const submit = ok();
  await act(async () => {
    await submit();
    await submit();
  });
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(
    "/guides/tarkov/task-dones/clear",
    {},
    expect.objectContaining({
      params: { game_mode: "pvp", expect_epoch: 1, expect_revision: "seen" },
    }),
  );
  expect(stored()).toBe(before);
  expect(confirm.mock.calls[1]![0].content).toContain("已完成 2");
  await act(async () => {
    await ok(1)();
  });
  expect(post).toHaveBeenLastCalledWith(
    expect.any(String),
    {},
    expect.objectContaining({
      params: { game_mode: "pvp", expect_epoch: epoch, expect_revision: "new" },
    }),
  );
  expect(loadTaskDoneIds("pvp")).toEqual([]);
  expect(client.getQueryData(key)).toMatchObject({
    reset_epoch: epoch + 1,
    ledger_revision: "empty",
  });
});

it.each(["退出", "切号", "重新登录", "切模式", "访客登录"])("%s 后旧确认失效", async (change) => {
  await open(change === "访客登录" ? null : 1);
  const submit = ok();
  await act(async () => {
    // 预置新账号的正常首读，避免把登录时的异步合并当成旧确认的副作用。
    if (change === "访客登录") client.setQueryData(key, ledger(2, "other", ["next"]));
    if (change === "切模式") applyRuntimeMode("pve");
    else if (change === "重新登录") {
      login(null);
      login(1);
    } else login(change === "退出" ? null : 2);
  });
  saveTaskProgress("pvp", ["next"], [], true, false, [], []);
  const before = stored();
  await act(async () => {
    await submit();
  });
  expect(post).not.toHaveBeenCalled();
  expect(stored()).toBe(before);
});
it("同一账号退出再登录，即使本机账字节一致也不能沿用旧确认", async () => {
  await open();
  const before = stored()!;
  await act(async () => {
    login(null);
    login(1);
  });
  localStorage.setItem(TARKOV_TASK_DONES_STORAGE_KEY, before);
  await act(async () => {
    await ok()();
  });
  expect(post).not.toHaveBeenCalled();
  expect(stored()).toBe(before);
});
it("409 后刷新回包晚于切号，不展示旧账号预览或回写缓存", async () => {
  await open();
  post.mockRejectedValueOnce({ response: { status: 409 } });
  let resolve!: (result: unknown) => void;
  get.mockReturnValueOnce(
    new Promise((r) => {
      resolve = r;
    }),
  );
  const action = ok()();
  await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2), { timeout: 1000 });
  await act(async () => {
    login(2);
    client.setQueryData(key, ledger(5, "other", ["other"]));
  });
  const before = stored();
  await act(async () => {
    resolve({ data: ledger(2, "previous") });
    await action;
  });
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(stored()).toBe(before);
  expect(client.getQueryData(key)).toMatchObject({ ledger_revision: "other" });
});
it("打开确认后本机出现新草稿，旧确认不能清空", async () => {
  await open();
  saveTaskProgress("pvp", ["draft"], [], true, false, [], []);
  await act(async () => {
    await ok()();
  });
  expect(post).not.toHaveBeenCalled();
  expect(loadTaskDoneIds("pvp")).toEqual(["draft"]);
});
it.each(["切号", "同账号新草稿"])("清空成功回包晚于%s，保留新缓存和草稿", async (change) => {
  await open();
  let resolve!: (result: unknown) => void;
  post.mockReturnValueOnce(
    new Promise((r) => {
      resolve = r;
    }),
  );
  const action = ok()();
  await act(async () => {
    if (change === "切号") login(2);
    client.setQueryData(key, ledger(5, "other", ["other"]));
  });
  saveTaskProgress("pvp", ["draft"], [], true, false, [], []);
  const before = stored();
  await act(async () => {
    resolve({ data: ledger(2, "empty", []) });
    await action;
  });
  expect(stored()).toBe(before);
  expect(client.getQueryData(key)).toMatchObject({ ledger_revision: "other" });
});
it("旧服务缺少版本时不允许清空", async () => {
  get.mockResolvedValue({ data: ledger(1, "") });
  await open();
  expect(confirm).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalled();
  expect(loadTaskDoneIds("pvp")).toEqual(["first"]);
});
it("访客仅清本机，重复确认不删除后续记录", async () => {
  await open(null);
  const submit = ok();
  await act(async () => {
    await submit();
  });
  expect(loadTaskDoneIds("pvp")).toEqual([]);
  saveTaskProgress("pvp", ["next"], [], true, false, [], []);
  await act(async () => {
    await submit();
  });
  expect(loadTaskDoneIds("pvp")).toEqual(["next"]);
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});
