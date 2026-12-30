// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import { TarkovGameModeProvider } from "../providers/tarkovGameModeProvider";
import { useTarkovGameModeControls } from "../providers/tarkovGameModeContext";
import { resetTarkovGameModeRuntime } from "../model/tarkovGameMode";
import {
  claimTarkovProgressOwner,
  TARKOV_PERSONAL_STORAGE_KEYS,
  TARKOV_PROGRESS_OWNER_KEY,
} from "../model/tarkovProgressOwner";
import { loadTarkovPmcFaction, TARKOV_PMC_FACTION_STORAGE_KEY } from "../model/tarkovPmcFaction";
import type { HideoutStationSpec } from "../model/tarkovHideoutProgress";
import { TarkovProfilePanel } from "./TarkovProfilePanel";
import { TarkovHideoutPanel } from "./TarkovHideoutPanel";

const { put, error } = vi.hoisted(() => ({ put: vi.fn(), error: vi.fn() }));
vi.mock("@/shared/api/http", () => ({ client: { put, get: vi.fn() } }));
vi.mock("antd", () => ({
  message: { error },
  InputNumber: () => null,
  Button: () => null,
  Spin: () => null,
  Alert: () => null,
  Table: () => null,
  Tooltip: ({ children }: { children?: unknown }) => children ?? null,
}));
vi.mock("@ant-design/icons", () => ({ CalculatorOutlined: () => null }));
vi.mock("./TarkovTraderThumb", () => ({ TarkovTraderThumb: () => null }));
vi.mock("./TarkovHideoutCalcModal", () => ({ TarkovHideoutCalcModal: () => null }));
vi.mock("./TarkovHideoutTree", () => ({
  TarkovHideoutTree: ({
    stations,
    onChangeLevel,
    pending,
  }: {
    stations: HideoutStationSpec[];
    onChangeLevel: (station: HideoutStationSpec, delta: 1) => void;
    pending: boolean;
  }) => h("button", { disabled: pending, onClick: () => onChangeLevel(stations[0]!, 1) }, "升一级"),
}));

const profile = "guides-tarkov-profile";
const levels = "guides-tarkov-hideout-levels";
const original = { pmc_faction: "bear", player_level: 7 };
const station = { id: "gen", slug: "generator", levels: [{ level: 1, station_requirements: [] }] };
const cases = [
  {
    kind: "profile",
    key: profile,
    label: "USEC",
    patch: { pmc_faction: "usec" },
    data: { ...original, pmc_faction: "usec" },
  },
  {
    kind: "hideout-levels",
    key: levels,
    label: "升一级",
    patch: { station_id: "gen", level: 1 },
    data: { levels: [{ station_id: "gen", level: 1 }] },
  },
];
function Switch() {
  const { mode, setMode } = useTarkovGameModeControls();
  return h("button", { onClick: () => setMode(mode === "pvp" ? "pve" : "pvp") }, mode);
}
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
let otherTab: typeof import("../model/tarkovProgressOwner");
beforeAll(async () => {
  // 两页共用存储，但各自保留独立的进度会话和登录代次。
  vi.resetModules();
  otherTab = await import("../model/tarkovProgressOwner");
});
function claimOfflineProgress(id: number | null) {
  otherTab.claimTarkovProgressOwner(localStorage, id, 11);
  for (const key of TARKOV_PERSONAL_STORAGE_KEYS) {
    localStorage.setItem(key, JSON.stringify({ offline: id, key }));
  }
  localStorage.setItem(TARKOV_PMC_FACTION_STORAGE_KEY, '{"pvp":"bear","pve":"usec"}');
  expect(localStorage.getItem(TARKOV_PROGRESS_OWNER_KEY)).toBe(otherTab.tarkovProgressOwnerOf(id));
}
function personalSnapshot() {
  return [TARKOV_PROGRESS_OWNER_KEY, ...TARKOV_PERSONAL_STORAGE_KEYS].map((key) =>
    localStorage.getItem(key),
  );
}
function login(id: number) {
  useAuthStore.setState({
    user: { id } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
  });
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetTarkovGameModeRuntime();
  login(11);
  claimTarkovProgressOwner(localStorage, 11);
  localStorage.setItem(
    TARKOV_PMC_FACTION_STORAGE_KEY,
    JSON.stringify({ pvp: "bear", pve: "bear" }),
  );
  host = document.createElement("div");
  root = createRoot(host);
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  for (const mode of ["pvp", "pve"]) {
    client.setQueryData([profile, mode], { ...original });
    client.setQueryData([levels, mode], { levels: [] });
    client.setQueryData(["guides-tarkov-traders", mode], { items: [] });
    client.setQueryData(["guides-tarkov-hideout", mode], { items: [station] });
    client.setQueryData(["guides-tarkov-prestige", mode], { tiers: [], task_specs: {} });
  }
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  useAuthStore.setState({ user: null });
  localStorage.clear();
  resetTarkovGameModeRuntime();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  put.mockReset();
  error.mockReset();
});
function buttonFor(label: string) {
  return [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
}
async function click(label: string) {
  await act(async () => buttonFor(label).click());
}
function deferPut() {
  let resolve!: (value: { data: unknown }) => void;
  let reject!: (error: Error) => void;
  put.mockReturnValueOnce(
    new Promise((ok, no) => {
      resolve = ok;
      reject = no;
    }),
  );
  return async (data?: unknown, pending = 0) => {
    await act(async () => {
      if (data) resolve({ data });
      else reject(new Error("fixture"));
      await vi.waitFor(() => expect(client.isMutating()).toBe(pending), {
        timeout: 1500,
        interval: 10,
      });
    });
  };
}

describe.each(cases)("TK-FE-074 $kind", ({ key, kind, label, patch, data }) => {
  function renderPanel(instance = 1) {
    act(() =>
      root.render(
        h(
          QueryClientProvider,
          { client },
          h(
            MemoryRouter,
            null,
            h(TarkovGameModeProvider, {
              children: [
                h(Switch, { key: "switch" }),
                key === profile
                  ? h(TarkovProfilePanel, { key: instance })
                  : h(TarkovHideoutPanel, { key: instance }),
              ],
            }),
          ),
        ),
      ),
    );
  }
  function mount() {
    renderPanel();
    return {
      write: vi.spyOn(client, "setQueryData"),
      invalidate: vi.spyOn(client, "invalidateQueries"),
    };
  }
  function request() {
    expect(put).toHaveBeenLastCalledWith(
      "/guides/tarkov/" + kind,
      patch,
      expect.objectContaining({ params: { game_mode: "pvp" } }),
    );
  }
  it.each(["A", "A→B", "A→B→A"])("%s 只确认发起模式", async (route) => {
    const { write, invalidate } = mount();
    const finish = deferPut();
    await click(label);
    if (route !== "A") await click("pvp");
    if (route === "A→B→A") await click("pve");
    await finish(data);
    expect(write.mock.calls.map(([target]) => target)).toEqual([[key, "pvp"]]);
    expect(client.getQueryData([key, "pvp"])).toEqual(data);
    expect(client.getQueryData([profile, "pve"])).toEqual(original);
    expect(client.getQueryData([levels, "pve"])).toEqual({ levels: [] });
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual(
      key === profile ? [[levels, "pvp"]] : [],
    );
    expect(loadTarkovPmcFaction("pve")).toBe("bear");
    expect(loadTarkovPmcFaction("pvp")).toBe(key === profile ? "usec" : "bear");
    expect(put).toHaveBeenCalledTimes(1);
    request();
  });
  it("切换后不向另一模式报错，可返回重试", async () => {
    const { write, invalidate } = mount();
    const fail = deferPut();
    await click(label);
    await click("pvp");
    await fail();
    expect(error).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
    expect(loadTarkovPmcFaction("pvp")).toBe("bear");
    await click("pve");
    const retry = deferPut();
    await click(label);
    await retry(data);
    expect(put).toHaveBeenCalledTimes(2);
    request();
    expect(client.getQueryData([key, "pvp"])).toEqual(data);
  });
  it("同一模式重新打开栏目，旧操作不能覆盖新快照", async () => {
    const { write, invalidate } = mount();
    const first = deferPut();
    await click(label);
    renderPanel(2);
    const second = deferPut();
    await click(label);
    await second(data, 1);
    await first(key === profile ? original : { levels: [] });
    expect(write).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledTimes(key === profile ? 1 : 0);
    expect(client.getQueryData([key, "pvp"])).toEqual(data);
    expect(loadTarkovPmcFaction("pvp")).toBe(key === profile ? "usec" : "bear");
  });
  it("当前模式保存失败仍提示错误", async () => {
    const { write } = mount();
    const fail = deferPut();
    await click(label);
    await fail();
    expect(error).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();
  });
  describe.each([22, null])("另一标签认领 %s", (id) => {
    it.each([
      { delivered: false, success: true },
      { delivered: false, success: false },
      { delivered: true, success: true },
      { delivered: true, success: false },
    ])("身份事件已送达=$delivered，旧保存成功=$success", async ({ delivered, success }) => {
      const { write, invalidate } = mount();
      const finish = deferPut();
      await click(label);
      request();
      claimOfflineProgress(id);
      const before = personalSnapshot();
      if (delivered) {
        // 模拟 storage 同步身份后 main 的同步认领，保留在途 mutation 以观察回调。
        act(() => {
          if (id === null) useAuthStore.getState().logout();
          else login(id);
          claimTarkovProgressOwner(localStorage, id, 11);
        });
      }
      expect(useAuthStore.getState().user?.id ?? null).toBe(delivered ? id : 11);
      await finish(success ? data : undefined);
      expect({
        faction: loadTarkovPmcFaction("pvp"),
        writes: write.mock.calls.length,
        invalidations: invalidate.mock.calls.length,
        errors: error.mock.calls.length,
      }).toEqual({ faction: "bear", writes: 0, invalidations: 0, errors: 0 });
      expect(personalSnapshot()).toEqual(before);
    });
  });
  it.each([true, false])("发起时已失去归属=%s，禁止发出过期请求", async (lost) => {
    const { write, invalidate } = mount();
    if (lost) claimOfflineProgress(22);
    await act(async () => {
      buttonFor(label).click();
      // 在点击与 mutationFn 执行之间切换共享归属，发起时已无效的操作不能复活。
      if (lost) otherTab.claimTarkovProgressOwner(localStorage, 11, 22);
      else claimOfflineProgress(22);
      await vi.waitFor(() => expect(client.isMutating()).toBe(0), { timeout: 1500, interval: 10 });
    });
    expect(put).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });
  if (key === profile) {
    it("资料写入 Query 时失去归属，不再投影阵营或失效设施", async () => {
      const { write, invalidate } = mount();
      const finish = deferPut();
      await click(label);
      let before: ReturnType<typeof personalSnapshot> | undefined;
      const unsubscribe = client.getQueryCache().subscribe((event) => {
        if (event.type !== "updated" || event.query.queryKey[0] !== profile || before) return;
        claimOfflineProgress(22);
        before = personalSnapshot();
      });
      await finish(data);
      unsubscribe();
      expect(write).toHaveBeenCalledTimes(1);
      renderPanel(2);
      expect(personalSnapshot()).toEqual(before);
      expect(invalidate).not.toHaveBeenCalled();
    });
  }
  it.each([11, 22])("退出后登录账号 %i 拒绝旧回包", async (id) => {
    const { write, invalidate } = mount();
    const finish = deferPut();
    await click(label);
    await act(async () => {
      useAuthStore.getState().logout();
      login(id);
    });
    await finish(data);
    expect(write).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
    expect(loadTarkovPmcFaction("pvp")).toBe("bear");
  });
});
