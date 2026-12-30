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
import { saveTaskProgressView } from "../model/tarkovTaskForest";
import {
  loadTaskDoneIds,
  loadTaskObjectivePairs,
  loadTaskStartedIds,
  saveQuestServerEpoch,
  saveTaskDoneIds,
  saveTaskObjectivePairs,
  resetTabQuestEpochsForTests,
} from "../model/tarkovTaskTree";
import { adoptAccountTaskLedger } from "../hooks/useTarkovTaskAccountSync";
import { useTarkovRaidTaskActions } from "../hooks/useTarkovRaidTaskActions";
import { writeTaskProgressLedger, fetchTarkovTaskDonesFor } from "../api/guidesApi";
import { TarkovTaskManagerPanel } from "./TarkovTaskManagerPanel";

const { get, put, remove, report } = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  remove: vi.fn(),
  report: vi.fn(),
}));
vi.mock("@/shared/api/http", () => ({ client: { get, put, delete: remove } }));
vi.mock("antd", () => ({
  Modal: { confirm: vi.fn() },
  message: { error: report, warning: vi.fn() },
  Alert: () => null,
  Spin: () => null,
}));
type Change = (id: string, status: "done" | "active") => void;
type ToggleObj = (taskId: string, objectiveId: string) => void;
let change: Change;
let toggleObj: ToggleObj;
vi.mock("./TarkovTaskFlowBoard", () => ({
  TarkovTaskFlowBoard: ({ onSetStatus }: { onSetStatus: Change }) => {
    change = onSetStatus;
    return null;
  },
}));
vi.mock("./TarkovTraderThumb", () => ({ TarkovTraderThumb: () => null }));
vi.mock("./TarkovLogSyncRangeModal", () => ({
  TarkovLogSyncRangeModal: () => null,
}));
vi.mock("../hooks/useTarkovLogSyncDialog", () => ({
  useTarkovLogSyncDialog: () => ({}),
}));
vi.mock("../hooks/useTarkovPmcFaction", () => ({
  useTarkovPmcFaction: () => ({ faction: "bear" }),
}));
function Raid() {
  const actions = useTarkovRaidTaskActions({
    enabled: true,
    gameMode: "pvp",
    mapId: "woods",
    catalog: [],
    doneSet: new Set(loadTaskDoneIds("pvp")),
    startedSet: new Set(loadTaskStartedIds("pvp")),
    objDone: new Map(),
    objDoneView: new Map(),
    replaceObjDone: vi.fn(),
    toggleObjDoneLocal: vi.fn(),
    overlayTasks: [],
    ensureGeometry: async () => undefined,
  });
  change = actions.changeTaskStatus;
  toggleObj = actions.toggleObjDone;
  return null;
}

const key = ["guides-tarkov-task-dones", "pvp"];
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  applyRuntimeMode("pvp");
  useAuthStore.setState({
    user: { id: 7 } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
  });
  claimTarkovProgressOwner(localStorage, 7);
  saveQuestServerEpoch("pvp", 3);
  saveTaskProgressView("tree");
  root = createRoot(document.createElement("div"));
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  client.setQueryData(["guides-tarkov-task-list", "pvp"], {
    items: [{ id: "q", name: "q", trader_slug: "prapor" }],
    traders: [],
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  useAuthStore.setState({ user: null });
  localStorage.clear();
  resetTabQuestEpochsForTests();
  resetTarkovGameModeRuntime();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function render(page: string) {
  root.render(
    h(
      QueryClientProvider,
      { client },
      h(
        MemoryRouter,
        null,
        h(TarkovGameModeProvider, null, page === "任务管理" ? h(TarkovTaskManagerPanel) : h(Raid)),
      ),
    ),
  );
}

for (const page of ["任务管理", "战局操作"]) {
  it.each(["正序", "旧请求晚提交", "旧响应晚回调"])(
    "%s · " + page + " 最后一次修改应为进行中",
    async (order) => {
      let release!: () => void;
      const gate = new Promise<void>((ok) => {
        release = ok;
      });
      let status: "todo" | "done" | "active" = "todo";
      let rev = 0;
      const snapshot = () => ({
        task_ids: status === "done" ? ["q"] : [],
        started_ids: status === "active" ? ["q"] : [],
        failed_ids: [],
        objective_dones: [],
        reset_epoch: 3,
        ledger_revision: String(rev),
        cleared: [],
      });
      client.setQueryData(key, snapshot());
      get.mockImplementation(async () => ({ data: snapshot() }));
      remove.mockImplementation(async (path, { params }) => {
        expect(path).toBe("/guides/tarkov/task-dones/q");
        expect(params).toMatchObject({ game_mode: "pvp", expect_epoch: 3 });
        status = "todo";
        rev++;
        return { data: snapshot() };
      });
      put.mockImplementation(async (path, body, { params }) => {
        expect(path).toBe("/guides/tarkov/task-dones");
        expect(params.game_mode).toBe("pvp");
        expect(body.expect_epoch).toBe(3);
        const done = body.task_ids.includes("q");
        if (done && order === "旧请求晚提交") await gate;
        // 原子处理 remove_ids：先按 remove_ids 清除，再合并 task_ids/started_ids。
        const removes: string[] = Array.isArray(body.remove_ids) ? body.remove_ids : [];
        if (removes.includes("q") && !done) status = "todo";
        if (done) status = "done";
        else if (status !== "done" && body.started_ids?.includes("q")) status = "active";
        rev++;
        const data = snapshot();
        if (done && order === "旧响应晚回调") await gate;
        return { data };
      });
      await act(async () => render(page));
      await act(async () => change("q", "done"));
      expect(put).toHaveBeenCalledTimes(1);
      await act(async () => render(page));
      await act(async () => change("q", "active"));
      if (order !== "正序") expect(put).toHaveBeenCalledTimes(1);
      await act(async () => release());
      expect(remove).not.toHaveBeenCalled();
      expect(put.mock.calls.map(([, body]) => body.expect_revision)).toEqual(["0", "1"]);
      expect(put.mock.calls[1]?.[1].remove_ids).toEqual(["q"]);
      expect(report).not.toHaveBeenCalled();
      expect(client.getQueryData(key)).toMatchObject({ ledger_revision: "2" });
      const latest = { task_ids: [], started_ids: ["q"] };
      expect.soft(await fetchTarkovTaskDonesFor("pvp"), "GET").toMatchObject(latest);
      expect
        .soft(
          {
            task_ids: loadTaskDoneIds("pvp"),
            started_ids: loadTaskStartedIds("pvp"),
          },
          "本机",
        )
        .toEqual(latest);
      expect.soft(client.getQueryData(key), "Query").toMatchObject(latest);
    },
  );
  it.each(["冲突", "确认丢失", "回读失败"])(
    "%s · " + page + " 只接受经回读核实的版本",
    async (reason) => {
      const base = {
        task_ids: [],
        started_ids: [],
        failed_ids: [],
        objective_dones: [],
        reset_epoch: 3,
        cleared: [],
        ledger_revision: "before",
      };
      client.setQueryData(key, base);
      const actual = {
        ...base,
        ledger_revision: "after",
        task_ids: reason === "冲突" ? ["other"] : ["q"],
      };
      if (reason === "回读失败") get.mockRejectedValue(new Error("offline"));
      else get.mockResolvedValue({ data: actual });
      put.mockRejectedValue(
        reason === "冲突"
          ? { response: { status: 409, data: { detail: "任务进度已变化" } } }
          : new Error("lost"),
      );
      await act(async () => render(page));
      await act(async () => change("q", "done"));
      expect(get).toHaveBeenCalledTimes(1);
      expect(put).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledTimes(1);
      expect(loadTaskDoneIds("pvp")).toEqual(actual.task_ids);
      expect(client.getQueryData(key)).toMatchObject(
        reason === "回读失败" ? { task_ids: ["q"], ledger_revision: "before" } : actual,
      );
    },
  );
}

it.each(["重置", "重新登录", "切模式", "正常"])(
  "等待原子 PUT（含 remove_ids）时%s，不借用新身份、代次或模式",
  async (action) => {
    const base = {
      task_ids: ["q"],
      started_ids: [],
      failed_ids: [],
      objective_dones: [],
      cleared: [],
      reset_epoch: 3,
      ledger_revision: "a",
    };
    client.setQueryData(key, base);
    const afterPut = {
      ...base,
      task_ids: [],
      started_ids: ["q"],
      cleared: [{ task_id: "q", cleared_at: "2026-12-30 00:00:00" }],
      ledger_revision: "b",
    };
    let release!: () => void;
    put.mockReturnValue(
      new Promise<void>((ok) => {
        release = ok;
      }).then(() => ({ data: afterPut })),
    );
    const draft = { done: [] as string[], started: ["q"], failed: [] };
    const write = writeTaskProgressLedger(
      draft,
      { done: ["q"] },
      { gameMode: "pvp", queryClient: client },
    );
    draft.started.push("late");
    expect(remove).not.toHaveBeenCalled();
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0]?.[1]).toEqual({
      task_ids: [],
      started_ids: ["q"],
      failed_ids: [],
      replace: false,
      remove_ids: ["q"],
      expect_epoch: 3,
      expect_revision: "a",
    });
    expect(put.mock.calls[0]?.[2].params.game_mode).toBe("pvp");
    if (action === "重置") saveQuestServerEpoch("pvp", 4);
    if (action === "重新登录") {
      claimTarkovProgressOwner(localStorage, null, 7);
      claimTarkovProgressOwner(localStorage, 7, null);
      saveQuestServerEpoch("pvp", 3);
    }
    if (action === "切模式") applyRuntimeMode("pve");
    const cancelled = action === "重置" || action === "重新登录";
    if (cancelled)
      client.setQueryData(key, { ...base, ledger_revision: "fresh", task_ids: ["other"] });
    release();
    if (cancelled) {
      await expect(write).rejects.toMatchObject({ message: "CancelledError" });
      expect(client.getQueryData(key)).toMatchObject({
        ledger_revision: "fresh",
        task_ids: ["other"],
      });
    } else {
      await expect(write).resolves.toMatchObject({ ledger_revision: "b" });
      expect(client.getQueryData(["guides-tarkov-task-dones", "pve"])).toBeUndefined();
    }
  },
);

it.each(["成功", "失败回读"])(
  "RF-058 · 战局操作重开已完成任务并取消小步骤使用单次原子 PUT（%s）",
  async (outcome) => {
    const base = {
      task_ids: ["q"],
      started_ids: [],
      failed_ids: [],
      objective_dones: [{ task_id: "q", objective_id: "o1" }],
      cleared: [],
      reset_epoch: 3,
      ledger_revision: "r1",
    };
    saveTaskDoneIds("pvp", ["q"]);
    saveTaskObjectivePairs("pvp", [{ task_id: "q", objective_id: "o1" }]);
    client.setQueryData(key, base);
    if (outcome === "成功") {
      const next = {
        ...base,
        task_ids: [],
        objective_dones: [],
        cleared: [{ task_id: "q", cleared_at: "2026-12-30 00:00:00" }],
        ledger_revision: "r2",
      };
      put.mockResolvedValueOnce({ data: next });
    } else {
      put.mockRejectedValueOnce({ response: { status: 409, data: { detail: "冲突" } } });
      get.mockResolvedValueOnce({ data: { ...base, ledger_revision: "r-server" } });
    }
    await act(async () => render("战局操作"));
    await act(async () => toggleObj("q", "o1"));
    expect(remove).not.toHaveBeenCalled();
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0]?.[0]).toBe("/guides/tarkov/task-dones");
    expect(put.mock.calls[0]?.[1]).toEqual({
      task_ids: [],
      replace: false,
      remove_ids: ["q"],
      remove_objectives: [{ task_id: "q", objective_id: "o1" }],
      expect_epoch: 3,
      expect_revision: "r1",
    });
    if (outcome === "成功") {
      expect(report).not.toHaveBeenCalled();
      expect(client.getQueryData(key)).toMatchObject({
        task_ids: [],
        objective_dones: [],
        ledger_revision: "r2",
      });
    } else {
      expect(get).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledTimes(1);
      expect(loadTaskDoneIds("pvp")).toEqual(["q"]);
      expect(loadTaskObjectivePairs("pvp")).toEqual([{ task_id: "q", objective_id: "o1" }]);
      expect(client.getQueryData(key)).toMatchObject({
        task_ids: ["q"],
        objective_dones: [{ task_id: "q", objective_id: "o1" }],
        ledger_revision: "r-server",
      });
    }
  },
);

it("跨端冲突后不自动重放排队意图", async () => {
  const base = {
    task_ids: [],
    started_ids: [],
    failed_ids: [],
    objective_dones: [],
    reset_epoch: 3,
    cleared: [],
    ledger_revision: "one",
  };
  client.setQueryData(key, base);
  const other = { ...base, task_ids: ["other"], ledger_revision: "two" };
  get.mockResolvedValue({ data: other });
  let release!: () => void;
  put.mockImplementation(() =>
    new Promise<void>((ok) => {
      release = ok;
    }).then(() => {
      throw { response: { status: 409 } };
    }),
  );
  await act(async () => render("任务管理"));
  await act(async () => change("q", "done"));
  await act(async () => change("q", "active"));
  await act(async () => release());
  expect(remove).not.toHaveBeenCalled();
  expect(put).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledTimes(1);
  expect(loadTaskStartedIds("pvp")).toEqual([]);
  expect(loadTaskDoneIds("pvp")).toEqual(["other"]);
  expect(client.getQueryData(key)).toMatchObject(other);
});

it.each(["新读取先返回", "新读取仍在途"])("冲突回读期间%s，保留新读取和本机进度", async (order) => {
  const base = {
    task_ids: [],
    started_ids: [],
    failed_ids: [],
    objective_dones: [],
    reset_epoch: 3,
    cleared: [],
    ledger_revision: "base",
  };
  const older = { ...base, task_ids: ["q"], ledger_revision: "old" };
  const newer = { ...base, started_ids: ["q"], ledger_revision: "new" };
  client.setQueryData(key, base);
  const conflict = { response: { status: 409 } };
  put.mockRejectedValueOnce(conflict);
  let releaseRecovery!: () => void;
  let releaseRead!: () => void;
  let started!: () => void;
  const recovering = new Promise<void>((resolve) => {
    started = resolve;
  });
  get
    .mockImplementationOnce(() => {
      started();
      return new Promise((resolve) => {
        releaseRecovery = () => resolve({ data: older });
      });
    })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseRead = () => resolve({ data: newer });
        }),
    )
    .mockResolvedValue({ data: newer });

  const onRecovery = vi.fn(adoptAccountTaskLedger);
  const write = writeTaskProgressLedger(
    { done: ["q"], started: [], failed: [] },
    {},
    { gameMode: "pvp", queryClient: client, onRecovery },
  );
  await recovering;
  const read = client
    .fetchQuery({
      queryKey: key,
      queryFn: () => fetchTarkovTaskDonesFor("pvp"),
      staleTime: 0,
    })
    .then((data) => adoptAccountTaskLedger("pvp", data));
  const readResult = expect(read).resolves.toBeUndefined();
  if (order === "新读取先返回") {
    releaseRead();
    await readResult;
  }
  releaseRecovery();
  await expect(write).rejects.toBe(conflict);
  if (order === "新读取仍在途") {
    releaseRead();
    await readResult;
  }
  expect.soft(onRecovery).not.toHaveBeenCalled();
  expect.soft(loadTaskDoneIds("pvp")).toEqual([]);
  expect.soft(loadTaskStartedIds("pvp")).toEqual(["q"]);
  expect.soft(client.getQueryData(key)).toMatchObject(newer);
  expect(put).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledTimes(2);
  expect(await fetchTarkovTaskDonesFor("pvp")).toMatchObject(newer);
});
