// @vitest-environment jsdom
import { act, createElement as h, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useNavigate, useSearchParams } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { message } from "antd";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import { claimTarkovProgressOwner } from "../model/tarkovProgressOwner";
import {
  applyRuntimeMode,
  TARKOV_GAME_MODE_STORAGE_KEY,
  type TarkovGameMode,
} from "../model/tarkovGameMode";
import { TarkovGameModeProvider } from "../providers/tarkovGameModeProvider";
import { useTarkovGameModeControls } from "../providers/tarkovGameModeContext";
import { TarkovRaidPrepPanel } from "./TarkovRaidPrepPanel";
import {
  beginRaidPrepWrite,
  clearRaidPrepDraftIfMatches,
  describeRaidPrepNormalizationDiff,
  enqueueRaidPrepWrite,
  raidPrepPersistScopeKey,
  readRaidPrepDraft,
  serializeRaidPrepStateBody,
  waitForRaidPrepWrites,
  writeRaidPrepDraft,
} from "../model/tarkovRaidPrepPersist";

const { get, put, phase } = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  phase: { mapId: "" },
}));
vi.mock("@/shared/api/http", () => ({ client: { get, put, delete: async () => ({ data: {} }) } }));
vi.mock("antd", () => ({
  message: { info: vi.fn(), warning: vi.fn(), error: vi.fn() },
  Spin: () => null,
  Alert: () => null,
  Modal: ({
    open,
    onOk,
    onCancel,
    okButtonProps,
  }: {
    open: boolean;
    onOk: () => void;
    onCancel: () => void;
    okButtonProps?: { disabled?: boolean };
  }) =>
    open
      ? h(
          "div",
          null,
          h("button", { id: "share-ok", onClick: onOk, disabled: okButtonProps?.disabled }),
          h("button", { id: "share-cancel", onClick: onCancel }),
        )
      : null,
}));
vi.mock("../hooks/useTarkovLiveWatch", () => ({
  useTarkovLogSync: () => ({}),
  useTarkovLastLogMapId: () => "",
  useTarkovLastLogPhase: () =>
    phase.mapId ? { ...phase, kind: "raid_started", raidId: "one" } : null,
}));
vi.mock("./TarkovRaidWorkspace", () => ({
  TarkovRaidWorkspace: ({ dock, children }: { dock: ReactNode; children: ReactNode }) =>
    h("div", null, dock, children),
}));
vi.mock("./TarkovRaidPrepFilters", () => ({
  TarkovShotDirButton: () => null,
  TarkovRaidPrepFilters: () => null,
}));
vi.mock("./TarkovRaidPrepEntryModal", () => ({
  TarkovRaidPrepEntryModal: ({ onSoloMap }: { onSoloMap: (map: string) => void }) =>
    ["customs", "woods"].map((map) =>
      h("button", { key: map, id: map, onClick: () => onSoloMap(map) }, map),
    ),
}));
vi.mock("./TarkovRaidPrepTaskCard", () => ({
  TarkovRaidPrepTaskCard: ({
    row,
    onToggle,
    onToggleObjective,
  }: {
    row: { id: string };
    onToggle: (id: string) => void;
    onToggleObjective: (t: string, o: string) => void;
  }) =>
    h(
      "div",
      null,
      h("button", { id: row.id, onClick: () => onToggle(row.id) }, row.id),
      h(
        "button",
        { id: row.id + "-step", onClick: () => onToggleObjective(row.id, "obj") },
        "步骤",
      ),
    ),
}));
vi.mock("./TarkovLogSyncRangeModal", () => ({ TarkovLogSyncRangeModal: () => null }));
vi.mock("./TarkovRaidSessionMap", () => ({ TarkovRaidSessionMap: () => null }));
vi.mock("./TarkovRaidPrepSummary", () => ({ TarkovRaidPrepSummary: () => null }));
vi.mock("./TarkovRaidPrepGuideOverview", () => ({ TarkovRaidPrepGuideOverview: () => null }));
vi.mock("./TarkovGoonTrackerBanner", () => ({ TarkovGoonSightingHint: () => null }));
vi.mock("./TarkovRaidMemberStrip", () => ({ TarkovRaidMemberStrip: () => null }));

const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
function state(map: string, selected: string[] = ["one"]) {
  return {
    map,
    game_mode: "pvp",
    selected,
    objective_dones: [] as { task_id: string; objective_id: string }[],
    key_brings: [map + "-key"],
  };
}
let read: (map: string, mode: TarkovGameMode) => Promise<ReturnType<typeof state>>;
function deferred() {
  let resolve!: (data: ReturnType<typeof state>) => void;
  const promise = new Promise<ReturnType<typeof state>>((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}
function Location() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { setMode } = useTarkovGameModeControls();
  return h(
    "aside",
    null,
    h("output", null, params.toString()),
    h("button", { id: "pvp", onClick: () => setMode("pvp") }),
    h("button", { id: "pve", onClick: () => setMode("pve") }),
    h("button", { id: "open", onClick: () => navigate("?map=woods&sel=two") }),
    h("button", { id: "back", onClick: () => navigate(-1) }),
  );
}
const params = () => new URLSearchParams(host.querySelector("output")!.textContent ?? "");
const advance = async (ms = 5) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
async function mount(query = "?map=customs") {
  await act(async () =>
    root.render(
      h(
        QueryClientProvider,
        { client },
        h(
          MemoryRouter,
          { initialEntries: [query] },
          h(TarkovGameModeProvider, {
            children: [h(Location, { key: "location" }), h(TarkovRaidPrepPanel, { key: "panel" })],
          }),
        ),
      ),
    ),
  );
  await advance();
}
async function click(id: string) {
  await act(async () => host.querySelector<HTMLButtonElement>("#" + id)!.click());
  await advance();
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  localStorage.clear();
  useAuthStore.setState({
    user: { id: 7 } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
  });
  claimTarkovProgressOwner(localStorage, 7);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  phase.mapId = "";
  applyRuntimeMode("pvp");
  read = async (map) => state(map);
  let revision = 0;
  const ledger = () => ({
    reset_epoch: 0,
    ledger_revision: String(revision),
    task_ids: [],
    started_ids: [],
    failed_ids: [],
    objective_dones: [],
  });

  get.mockImplementation(
    async (url: string, config: { params?: { map: string; game_mode: TarkovGameMode } }) => {
      if (url.endsWith("/task-dones")) return { data: ledger() };
      if (url.endsWith("/raid-prep/state"))
        return { data: await read(config.params!.map, config.params!.game_mode) };
      if (url.endsWith("/raid-prep")) return { data: { items: [{ id: "one" }, { id: "two" }] } };
      return { data: { items: [], task_ids: [], started_ids: [], objective_dones: [] } };
    },
  );
  put.mockImplementation(async (url, body, { params: { map, game_mode } }) => {
    if (url.includes("/task-dones/")) {
      revision++;
      return { data: ledger() };
    }
    return { data: url.endsWith("/raid-prep/state") ? { ...state(map), game_mode, ...body } : {} };
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  useAuthStore.setState({ user: null });
  localStorage.clear();
  applyRuntimeMode("pvp");
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(["手动", "日志"])(
  "%s换图时取消 A 的编辑，B 等待超过 700ms 且恢复后未编辑均不写",
  async (source) => {
    const b = deferred();
    read = async (map) => (map === "woods" ? b.promise : state(map));
    await mount();
    expect(params().get("sel")).toBe("one");
    await click("two");
    if (source === "手动") await click("woods");
    else {
      phase.mapId = "woods";
      await mount();
    }
    await advance(701);
    expect(params().get("map")).toBe("woods");
    expect(put).not.toHaveBeenCalled();
    b.resolve(state("woods", ["two"]));
    await advance();
    expect(params().get("sel")).toBe("two");
    await advance(701);
    expect(put).not.toHaveBeenCalled();
    await click("one");
    await advance(701);
    expect(put).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledWith(
      "/guides/tarkov/raid-prep/state",
      { selected: ["two", "one"], objective_dones: [], key_brings: ["woods-key"] },
      expect.objectContaining({ params: { map: "woods", game_mode: "pvp" } }),
    );
  },
);
const planWrites = () => put.mock.calls.filter(([url]) => url.endsWith("/raid-prep/state"));
it("读取失败时步骤和选择均不得覆盖云端，重试成功后才允许新编辑", async () => {
  read = async () => {
    throw new Error("offline");
  };
  await mount();
  await click("one");
  await click("one-step");
  await advance(701);
  expect(planWrites()).toHaveLength(0);
  read = async (map) => state(map, []);
  await act(async () => {
    await client.refetchQueries({ queryKey: ["guides-tarkov-raid-prep-state"] });
  });
  await advance();
  await advance(701);
  expect(planWrites()).toHaveLength(0);
  await click("two");
  await advance(701);
  expect(planWrites()).toHaveLength(1);
});
it("缓存命中切回 A，迟到的 B 不能改变 A 的选择或钥匙", async () => {
  const b = deferred();
  read = vi.fn(async (map) => (map === "woods" ? b.promise : state(map)));
  await mount();
  await click("woods");
  await click("customs");
  b.resolve(state("woods", ["two"]));
  await advance(701);
  expect(read).toHaveBeenCalledTimes(2);
  expect(params().get("sel")).toBe("one");
  expect(put).not.toHaveBeenCalled();
  await click("two");
  await advance(701);
  expect(put.mock.calls[0]![1].key_brings).toEqual(["customs-key"]);
});
it("成功空档案允许首次编辑，分享链接本身不触发保存", async () => {
  read = async (map) => ({ ...state(map, []), key_brings: [] });
  await mount("?map=customs&sel=two");
  await advance(701);
  expect(put).not.toHaveBeenCalled();
  expect(params().get("sel")).toBe("two");
  await click("one");
  await advance(701);
  expect(put.mock.calls[0]![1].selected).toEqual(["two", "one"]);
});
it("登录代次失效时已安排的保存不得发出", async () => {
  await mount();
  await click("two");
  claimTarkovProgressOwner(localStorage, 8, 7);
  await advance(701);
  expect(put).not.toHaveBeenCalled();
});
it("访客可修改链接，不读取或保存个人计划", async () => {
  useAuthStore.setState({ user: null });
  claimTarkovProgressOwner(localStorage, null, 7);
  await mount("?map=customs&sel=two");
  await click("one");
  await advance(701);
  expect(params().get("sel")).toBe("two,one");
  expect(get.mock.calls.some(([url]) => url.endsWith("/raid-prep/state"))).toBe(false);
  expect(put).not.toHaveBeenCalled();
});

it("取消已提交的选择时不能被未确认的旧基线抑制，迟到应答不能覆盖新选择", async () => {
  const pending = deferred();
  await mount();
  put.mockImplementationOnce(async () => ({ data: await pending.promise }));
  await click("two");
  await advance(701);
  await click("two");
  await advance(701);
  expect(planWrites().map(([, body]) => body.selected)).toEqual([["one", "two"], ["one"]]);
  pending.resolve(state("customs", ["one", "two"]));
  await advance();
  await click("woods");
  await click("customs");
  expect(params().get("sel")).toBe("one");
});
it("步骤操作立即保存最新选择，取消旧的延迟写入", async () => {
  await mount();
  await click("two");
  await click("one-step");
  expect(planWrites().map(([, body]) => body)).toEqual([
    {
      selected: ["one", "two"],
      objective_dones: [{ task_id: "one", objective_id: "obj" }],
      key_brings: ["customs-key"],
    },
  ]);
  await advance(701);
  expect(planWrites()).toHaveLength(1);
});
it.each([{ map: "woods" }, { game_mode: "pve" }])(
  "拒绝不属于当前准备范围的回包 %j",
  async (fields) => {
    read = async (map) => ({ ...state(map), ...fields });
    await mount();
    await click("two");
    await advance(701);
    expect(params().get("sel")).toBe("two");
    expect(planWrites()).toHaveLength(0);
  },
);
it("上次进入时的读取即使在同图重开后才返回也不能恢复旧选择", async () => {
  const late = deferred();
  read = vi.fn(async (map) => state(map, ["two"])).mockImplementationOnce(() => late.promise);
  await mount();
  await click("woods");
  await click("customs");
  expect(params().get("sel")).toBe("two");
  late.resolve(state("customs"));
  await advance(701);
  expect(params().get("sel")).toBe("two");
  expect(planWrites()).toHaveLength(0);
});

function modeState(map: string, mode: TarkovGameMode) {
  return {
    ...state(map, [mode === "pvp" ? "one" : "two"]),
    game_mode: mode,
    key_brings: [mode + "-key"],
  };
}

async function switchTab(mode: TarkovGameMode) {
  localStorage.setItem(TARKOV_GAME_MODE_STORAGE_KEY, mode);
  await act(async () => {
    window.dispatchEvent(
      new StorageEvent("storage", { key: TARKOV_GAME_MODE_STORAGE_KEY, newValue: mode }),
    );
  });
  await advance();
}

it("顶栏和跨标签各往返一次，同图恢复各自选择、目标和钥匙", async () => {
  read = async (map, mode) => modeState(map, mode);
  await mount("?map=customs&trader=prapor");
  expect(params().get("sel")).toBe("one");
  await click("pve");
  expect(params().get("sel")).toBe("two");
  await advance(701);
  expect(planWrites()).toHaveLength(0);
  await click("one-step");
  await click("pvp");
  expect(params().get("sel")).toBe("one");
  await click("two");
  await advance(701);
  await switchTab("pve");
  expect(params().get("sel")).toBe("two");
  await switchTab("pvp");
  await advance(701);
  expect(params().get("sel")).toBe("one,two");
  expect(params().get("trader")).toBe("prapor");
  expect(planWrites().map(([, body, config]) => [config.params.game_mode, body])).toEqual([
    [
      "pve",
      {
        selected: ["two"],
        key_brings: ["pve-key"],
        objective_dones: [{ task_id: "one", objective_id: "obj" }],
      },
    ],
    ["pvp", { selected: ["one", "two"], key_brings: ["pvp-key"], objective_dones: [] }],
  ]);
});

it("切换时先隔离旧选择，读取受阻时取消旧编辑，不向空档案串写", async () => {
  const next = deferred();
  read = async (map, mode) => (mode === "pve" ? next.promise : state(map));
  await mount();
  await click("two");
  await switchTab("pve");
  await advance(701);
  expect(params().has("sel")).toBe(false);
  next.resolve({ ...state("customs", []), game_mode: "pve" });
  await advance(701);
  expect(params().has("sel")).toBe(false);
  expect(planWrites()).toHaveLength(0);
  await click("pvp");
  expect(params().get("sel")).toBe("one");
});

it("同模式后退保留分享选择，另一模式后退只读该模式存档", async () => {
  read = async (map, mode) => ({ ...state(map), game_mode: mode });
  await mount("?map=customs&sel=two&q=a");
  await click("open");
  await click("back");
  expect(params().get("sel")).toBe("two");
  await click("open");
  await click("pve");
  await click("back");
  expect(params().get("map")).toBe("customs");
  expect(params().get("q")).toBe("a");
  expect(params().get("sel")).toBe("one");
  await advance(701);
  expect(planWrites()).toHaveLength(0);
});

it("切模式后同一负载也需分别提交，前一次迟到应答不能覆盖另一模式", async () => {
  const late = deferred();
  read = async (map, mode) => ({ ...state(map), game_mode: mode });
  await mount();
  put.mockImplementationOnce(async () => ({ data: await late.promise }));
  await click("two");
  await advance(701);
  await click("pve");
  expect(params().get("sel")).toBe("one");
  await click("two");
  await advance(701);
  late.resolve(state("customs", []));
  await advance(701);
  expect(params().get("sel")).toBe("one,two");
  expect(planWrites().map(([, body, config]) => [config.params.game_mode, body.selected])).toEqual([
    ["pvp", ["one", "two"]],
    ["pve", ["one", "two"]],
  ]);
});

it("访客切换模式不会丢失唯一的本页选择草稿，清空后也不会复活", async () => {
  useAuthStore.setState({ user: null });
  claimTarkovProgressOwner(localStorage, null, 7);
  await mount("?map=customs&sel=two");
  await click("pve");
  expect(params().has("sel")).toBe(false);
  await click("pvp");
  expect(params().get("sel")).toBe("two");
  await click("two");
  await click("pve");
  await click("one");
  await click("pvp");
  expect(params().has("sel")).toBe(false);
  await switchTab("pve");
  expect(params().get("sel")).toBe("one");
  expect(planWrites()).toHaveLength(0);
});

it("分享地址标记当前选择的来源，清空时移除标记，换图后标记新选择", async () => {
  read = async (map, mode) => modeState(map, mode);
  await mount();
  expect(params().get("selMode")).toBe("pvp");
  await click("one");
  expect(params().has("selMode")).toBe(false);
  await click("pve");
  expect(params().get("selMode")).toBe("pve");
  expect(host.querySelector("#share-ok")).toBeNull();
  await click("one");
  expect(params().get("selMode")).toBe("pve");
  await click("woods");
  expect(params().get("selMode")).toBe("pve");
  expect(host.querySelector("#share-ok")).toBeNull();
});

it.each(["pvp", "unknown"])("同模式或无法识别来源 %s 时兼容原有预览", async (mode) => {
  await mount("?map=customs&sel=two&selMode=" + mode);
  await advance(701);
  expect(params().get("sel")).toBe("two");
  expect(host.querySelector("#share-ok")).toBeNull();
  expect(planWrites()).toHaveLength(0);
});

it("跨模式分享恢复前不使用外部选择，取消保留当前存档，后退不再询问", async () => {
  const delayed = deferred();
  read = async (map) => (map === "customs" ? delayed.promise : state(map));
  await mount("?map=customs&sel=two&selMode=pve&trader=prapor");
  await advance(701);
  expect(params().has("sel")).toBe(false);
  expect(planWrites()).toHaveLength(0);
  delayed.resolve(state("customs"));
  await advance();
  expect(params().get("sel")).toBe("one");
  expect(params().get("selMode")).toBe("pvp");
  await advance(701);
  expect(planWrites()).toHaveLength(0);
  await click("share-cancel");
  await click("open");
  await click("back");
  expect(params().get("sel")).toBe("one");
  expect(params().get("trader")).toBe("prapor");
  expect(host.querySelector("#share-ok")).toBeNull();
  await advance(701);
  expect(planWrites()).toHaveLength(0);
});

it("确认后只保存当前模式可用的分享任务和当前档案的钥匙与步骤", async () => {
  read = async (map, mode) => ({
    ...modeState(map, mode),
    objective_dones: [
      { task_id: "one", objective_id: "obj" },
      { task_id: "archive", objective_id: "old" },
    ],
  });
  await mount("?map=customs&sel=missing,two,two&selMode=pve");
  expect(params().get("sel")).toBe("one");
  await advance(701);
  expect(planWrites()).toHaveLength(0);
  await click("share-ok");
  expect(params().get("sel")).toBe("two");
  expect(params().get("selMode")).toBe("pvp");
  expect(host.querySelector("#share-ok")).toBeNull();
  await advance(701);
  expect(planWrites().map(([, body, cfg]) => [cfg.params, body])).toEqual([
    [
      { map: "customs", game_mode: "pvp" },
      {
        selected: ["two"],
        key_brings: ["pvp-key"],
        objective_dones: [
          { task_id: "one", objective_id: "obj" },
          { task_id: "archive", objective_id: "old" },
        ],
      },
    ],
  ]);
  await click("pve");
  await click("pvp");
  expect(host.querySelector("#share-ok")).toBeNull();
  expect(params().get("sel")).toBe("two");
});

it("跨模式分享没有可用任务时不可清空当前选择", async () => {
  await mount("?map=customs&sel=missing&selMode=pve");
  expect(host.querySelector<HTMLButtonElement>("#share-ok")?.disabled).toBe(true);
  await click("share-cancel");
  expect(params().get("sel")).toBe("one");
  await advance(701);
  expect(planWrites()).toHaveLength(0);
});

it("访客确认分享只更新本页选择，模式往返后保留", async () => {
  useAuthStore.setState({ user: null });
  claimTarkovProgressOwner(localStorage, null, 7);
  await mount("?map=customs&sel=two&selMode=pve");
  expect(params().has("sel")).toBe(false);
  await click("share-ok");
  expect(params().get("sel")).toBe("two");
  await click("pve");
  expect(params().has("sel")).toBe(false);
  await click("pvp");
  expect(params().get("sel")).toBe("two");
  expect(host.querySelector("#share-ok")).toBeNull();
  await advance(701);
  expect(get.mock.calls.some(([url]) => url.endsWith("/raid-prep/state"))).toBe(false);
  expect(planWrites()).toHaveLength(0);
});

it("跨标签切换中丢弃待确认分享，旧读取迟到也不会重新提示或保存", async () => {
  const late = deferred();
  read = vi
    .fn(async (map, mode) => ({ ...state(map), game_mode: mode }))
    .mockImplementationOnce(() => late.promise);
  await mount("?map=customs&sel=two&selMode=pve");
  await switchTab("pve");
  late.resolve(state("customs", ["two"]));
  await advance(701);
  expect(params().get("sel")).toBe("one");
  expect(params().get("selMode")).toBe("pve");
  expect(host.querySelector("#share-ok")).toBeNull();
  await switchTab("pvp");
  expect(params().get("sel")).toBe("one");
  expect(host.querySelector("#share-ok")).toBeNull();
  expect(planWrites()).toHaveLength(0);
});

it("原登录失效后确认不能修改当前选择或落盘", async () => {
  await mount("?map=customs&sel=two&selMode=pve");
  claimTarkovProgressOwner(localStorage, 8, 7);
  await click("share-ok");
  await advance(701);
  expect(params().get("sel")).toBe("one");
  expect(planWrites()).toHaveLength(0);
});

it("分享存档读取失败时仅允许取消，恢复后仍不套用", async () => {
  read = async () => {
    throw new Error("offline");
  };
  await mount("?map=customs&sel=two&selMode=pve");
  expect(host.querySelector<HTMLButtonElement>("#share-ok")?.disabled).toBe(true);
  await click("share-cancel");
  read = async (map) => state(map);
  await act(async () => {
    await client.refetchQueries({ queryKey: ["guides-tarkov-raid-prep-state"] });
  });
  await advance(701);
  expect(params().get("sel")).toBe("one");
  expect(host.querySelector("#share-ok")).toBeNull();
  expect(planWrites()).toHaveLength(0);
});

it("个人准备切换目录版本后只重新请求已选择任务的点位", async () => {
  await mount("?map=customs&sel=one");
  await advance();
  get.mockClear();
  await act(async () => {
    client.setQueryData(["guides-tarkov-raid-prep", "pvp", "customs"], {
      synced_at: "new",
      items: [{ id: "one" }, { id: "two" }],
    });
  });
  await advance();
  expect(get).toHaveBeenCalledWith(
    "/guides/tarkov/raid-prep",
    expect.objectContaining({
      params: { map: "customs", game_mode: "pvp", geometry: true, ids: "one" },
    }),
  );
});

it("RF-053: 服务端裁剪规范化返回后使用服务端基线并提示差异", async () => {
  await mount("?map=customs&sel=one");
  put.mockImplementationOnce(async (_url, body, { params: { map, game_mode } }) => ({
    data: {
      ...state(map),
      game_mode,
      // 模拟服务端裁剪/移除无效项：客户端提交 ["one", "two"]，服务端规范化返回 ["one"]
      selected: ["one"],
      objective_dones: body.objective_dones,
      key_brings: body.key_brings,
    },
  }));
  await click("two");
  await advance(701);
  // 缓存基线必须是规范化后的服务端响应（["one"]），而非提交前正文（["one", "two"]）
  expect(
    (
      client.getQueryData(["guides-tarkov-raid-prep-state", "pvp", "customs"]) as {
        selected: string[];
      }
    ).selected,
  ).toEqual(["one"]);
  expect(message.warning).toHaveBeenCalled();
});

it("RF-053: serializeRaidPrepStateBody 覆盖 39/40/41、199/200/201、79/80/81 与非法缺失项", () => {
  for (const n of [39, 40, 41]) {
    const sub = {
      selected: Array.from({ length: n }, (_, i) => `t${i}`),
      objective_dones: [],
      key_brings: [],
    };
    const clipped = { ...sub, selected: sub.selected.slice(0, 40) };
    expect(Boolean(describeRaidPrepNormalizationDiff(sub, clipped))).toBe(n > 40);
  }
  for (const n of [199, 200, 201]) {
    const sub = {
      selected: [],
      objective_dones: Array.from({ length: n }, (_, i) => ({
        task_id: `t${i}`,
        objective_id: `o${i}`,
      })),
      key_brings: [],
    };
    const clipped = { ...sub, objective_dones: sub.objective_dones.slice(0, 200) };
    expect(Boolean(describeRaidPrepNormalizationDiff(sub, clipped))).toBe(n > 200);
  }
  for (const n of [79, 80, 81]) {
    const sub = {
      selected: [],
      objective_dones: [],
      key_brings: Array.from({ length: n }, (_, i) => `k${i}`),
    };
    const clipped = { ...sub, key_brings: sub.key_brings.slice(0, 80) };
    expect(Boolean(describeRaidPrepNormalizationDiff(sub, clipped))).toBe(n > 80);
  }
  // 顺序差异与空白/非法项归一化
  expect(
    serializeRaidPrepStateBody({
      selected: [" b ", "a", "", "a"],
      objective_dones: [
        { task_id: "t2", objective_id: "o2" },
        { task_id: "", objective_id: "o1" },
        { task_id: "t1", objective_id: "o1" },
      ],
      key_brings: ["k2", " k1 "],
    }),
  ).toBe(
    serializeRaidPrepStateBody({
      selected: ["a", "b"],
      objective_dones: [
        { task_id: "t1", objective_id: "o1" },
        { task_id: "t2", objective_id: "o2" },
      ],
      key_brings: ["k1", "k2"],
    }),
  );
});

it("RF-054: 作用域写队列严格串行且迟到 writeToken 失效", async () => {
  const scopeKey = raidPrepPersistScopeKey(7, "pvp", "customs");
  const order: string[] = [];
  let releaseFirst!: () => void;
  const p1 = enqueueRaidPrepWrite(
    scopeKey,
    () =>
      new Promise<void>((resolve) => {
        order.push("start-1");
        releaseFirst = () => {
          order.push("end-1");
          resolve();
        };
      }),
  );
  const p2 = enqueueRaidPrepWrite(scopeKey, async () => {
    order.push("start-2");
    order.push("end-2");
  });
  await Promise.resolve();
  expect(order).toEqual(["start-1"]);
  releaseFirst();
  await Promise.all([p1, p2, waitForRaidPrepWrites(scopeKey)]);
  expect(order).toEqual(["start-1", "end-1", "start-2", "end-2"]);

  const t1 = beginRaidPrepWrite(scopeKey);
  const t2 = beginRaidPrepWrite(scopeKey);
  expect(t1.isLatest()).toBe(false);
  expect(t2.isLatest()).toBe(true);
  t1.release();
  t2.release();
});

it("RF-054: 首次恢复无编辑时不触发回写，且共享 QueryClient 在 30s 内直接复用最新已确认响应", async () => {
  read = async (map) => ({
    ...state(map, ["one", "two"]),
    objective_dones: [{ task_id: "archived-task", objective_id: "old" }],
    key_brings: ["k-solo"],
  });
  await mount("?map=customs");
  await advance(701);
  expect(planWrites()).toHaveLength(0);
  // 模拟单人面板写入新钥匙后，共享 QueryClient 立刻持有规范化整行
  await click("two");
  await advance(701);
  expect(planWrites()).toHaveLength(1);
  expect(client.getQueryData(["guides-tarkov-raid-prep-state", "pvp", "customs"])).toMatchObject({
    selected: ["one"],
    key_brings: ["k-solo"],
    objective_dones: [{ task_id: "archived-task", objective_id: "old" }],
  });
});

it("RF-055: clearRaidPrepDraftIfMatches 仅在草稿匹配已提交或服务端规范化结果时清除", () => {
  const bodyA = { selected: ["one", "two"], objective_dones: [], key_brings: ["k1"] };
  const bodyB = { selected: ["one"], objective_dones: [], key_brings: ["k1"] };
  writeRaidPrepDraft(7, "pvp", "customs", bodyA);
  // 不同账号 / 模式 / 地图隔离
  expect(readRaidPrepDraft(8, "pvp", "customs")).toBeNull();
  expect(readRaidPrepDraft(7, "pve", "customs")).toBeNull();
  expect(readRaidPrepDraft(7, "pvp", "woods")).toBeNull();
  // 不匹配时不清除
  expect(clearRaidPrepDraftIfMatches(7, "pvp", "customs", bodyB)).toBe(false);
  expect(readRaidPrepDraft(7, "pvp", "customs")).not.toBeNull();
  // 匹配时清除
  expect(clearRaidPrepDraftIfMatches(7, "pvp", "customs", bodyA)).toBe(true);
  expect(readRaidPrepDraft(7, "pvp", "customs")).toBeNull();
});

it("RF-055: 立即保存失败提示错误并写入隔离草稿，有限重试最多 2 次后停止", async () => {
  put.mockRejectedValue(new Error("network down"));
  await mount();
  await click("one-step");
  await advance();
  expect(message.error).toHaveBeenCalled();
  const draftKey = "zhange.guides.tarkov.raidPrepDraft.v1.7.pvp.customs";
  expect(localStorage.getItem(draftKey)).toBeTruthy();
  const callsAfterFail = planWrites().length;
  expect(callsAfterFail).toBe(1);
  // 推进足够久验证最多只自动重试 2 次（总计 3 次）
  await advance(15_000);
  expect(planWrites().length).toBeLessThanOrEqual(3);
  expect(planWrites().length).toBeGreaterThanOrEqual(2);
  expect(localStorage.getItem(draftKey)).toBeTruthy();
});

it("RF-055: 卸载时保存未提交的防抖草稿，重进同作用域可恢复并提交清除草稿", async () => {
  await mount();
  await click("two");
  // 未满 700ms 卸载
  await act(async () => root.unmount());
  const draftKey = "zhange.guides.tarkov.raidPrepDraft.v1.7.pvp.customs";
  expect(localStorage.getItem(draftKey)).toBeTruthy();
  expect(planWrites()).toHaveLength(0);
  // 重新挂载同账号、模式、地图，应恢复草稿并提交，成功后清除草稿
  root = createRoot(host);
  await mount();
  await advance(701);
  expect(planWrites()).toHaveLength(1);
  expect(planWrites()[0]![1].selected).toEqual(["one", "two"]);
  expect(localStorage.getItem(draftKey)).toBeNull();
});

it("RF-055: 切换账号后不得继续重试或冲刷旧账号草稿", async () => {
  put.mockRejectedValue(new Error("network down"));
  await mount();
  await click("one-step");
  await advance();
  expect(planWrites()).toHaveLength(1);
  // 切换账号
  await act(async () => {
    useAuthStore.setState({
      user: { id: 8 } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
    });
    claimTarkovProgressOwner(localStorage, 8, 7);
  });
  await advance(15_000);
  expect(planWrites()).toHaveLength(1);
  // 旧账号草稿仍在原键下，不能被新账号覆盖或删除
  expect(localStorage.getItem("zhange.guides.tarkov.raidPrepDraft.v1.7.pvp.customs")).toBeTruthy();
});

it("RF-055: 迟到确认不清除用户后续更新的草稿", async () => {
  const first = deferred();
  await mount();
  put.mockImplementationOnce(async () => ({ data: await first.promise }));
  await click("two");
  await advance(701);
  // 第一次 PUT 仍在飞时用户再次编辑，然后立即卸载保存新草稿
  await click("two");
  await act(async () => root.unmount());
  const draftKey = "zhange.guides.tarkov.raidPrepDraft.v1.7.pvp.customs";
  expect(localStorage.getItem(draftKey)).toBeTruthy();
  first.resolve(state("customs", ["one", "two"]));
  await advance();
  // 新草稿不得被旧应答清除
  expect(localStorage.getItem(draftKey)).toBeTruthy();
  root = createRoot(host);
});
