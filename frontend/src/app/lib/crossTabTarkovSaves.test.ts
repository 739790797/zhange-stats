// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_STORAGE_KEY, useAuthStore } from "@/features/auth/model/authStore";
import { installCrossTabAuthSync } from "./crossTabAuthSync";
import * as owner from "@/features/guides/tarkov/model/tarkovProgressOwner";
import {
  loadOwnedIds,
  saveOwnedIds,
  tarkovKeyOwnsQueryKey,
  toggleRaidPrepKeyOwn,
} from "@/features/guides/tarkov/model/tarkovKeyPacks";
import {
  loadTarkovPmcFaction,
  TARKOV_PMC_FACTION_STORAGE_KEY,
} from "@/features/guides/tarkov/model/tarkovPmcFaction";
import type { HideoutStationSpec } from "@/features/guides/tarkov/model/tarkovHideoutProgress";
import { resetTarkovGameModeRuntime } from "@/features/guides/tarkov/model/tarkovGameMode";
import { TarkovGameModeProvider } from "@/features/guides/tarkov/providers/tarkovGameModeProvider";
import { TarkovProfilePanel } from "@/features/guides/tarkov/components/TarkovProfilePanel";
import { TarkovHideoutPanel } from "@/features/guides/tarkov/components/TarkovHideoutPanel";

const { put, get, error } = vi.hoisted(() => ({ put: vi.fn(), get: vi.fn(), error: vi.fn() }));
vi.mock("@/shared/api/http", () => ({ client: { put, get } }));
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
vi.mock("@/features/guides/tarkov/components/TarkovTraderThumb", () => ({
  TarkovTraderThumb: () => null,
}));
vi.mock("@/features/guides/tarkov/components/TarkovHideoutCalcModal", () => ({
  TarkovHideoutCalcModal: () => null,
}));
vi.mock("@/features/guides/tarkov/components/TarkovHideoutTree", () => ({
  TarkovHideoutTree: ({
    stations,
    onChangeLevel,
  }: {
    stations: HideoutStationSpec[];
    onChangeLevel: (station: HideoutStationSpec, delta: 1) => void;
  }) => h("button", { onClick: () => onChangeLevel(stations[0]!, 1) }, "升一级"),
}));

const A = { id: 11 } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>;
const B = { ...A, id: 22 };
const profile = ["guides-tarkov-profile", "pvp"];
const levels = ["guides-tarkov-hideout-levels", "pvp"];
const room = ["guides-tarkov-raid-room", "fixture"];
const freshProfile = { pmc_faction: "bear", player_level: 42 };
const freshLevels = { levels: [{ station_id: "gen", level: 2 }] };
const oldProfile = { pmc_faction: "usec", player_level: 7 };
const oldLevels = { levels: [{ station_id: "gen", level: 1 }] };
let other: typeof owner;
let otherAuth: typeof useAuthStore;
let client: QueryClient;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let uninstall: () => void;
let unsubscribe: () => void;

function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
}
function deliver(raw: string | null) {
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: AUTH_STORAGE_KEY,
      newValue: raw,
      storageArea: localStorage,
    }),
  );
}
function snapshot() {
  return [owner.TARKOV_PROGRESS_OWNER_KEY, ...owner.TARKOV_PERSONAL_STORAGE_KEYS].map((key) =>
    localStorage.getItem(key),
  );
}
beforeAll(async () => {
  // 两个真实模块实例共享同源 Storage，认证事件由用例显式投递。
  vi.resetModules();
  other = await import("@/features/guides/tarkov/model/tarkovProgressOwner");
  otherAuth = (await import("@/features/auth/model/authStore")).useAuthStore;
});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetTarkovGameModeRuntime();
  useAuthStore.setState({ user: A });
  owner.claimTarkovProgressOwner(localStorage, A.id);
  otherAuth.setState({ user: A });
  other.claimTarkovProgressOwner(localStorage, A.id);
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, retryDelay: 0, gcTime: Infinity, staleTime: Infinity },
      mutations: { retry: false, gcTime: Infinity },
    },
  });
  client.setQueryData(profile, freshProfile);
  client.setQueryData(levels, { levels: [] });
  client.setQueryData(["guides-tarkov-traders", "pvp"], { items: [] });
  client.setQueryData(["guides-tarkov-prestige", "pvp"], { tiers: [], task_specs: {} });
  client.setQueryData(["guides-tarkov-hideout", "pvp"], {
    items: [{ id: "gen", slug: "generator", levels: [{ level: 1, station_requirements: [] }] }],
  });
  host = document.createElement("div");
  root = createRoot(host);
  unsubscribe = useAuthStore.subscribe((state, previous) => {
    if (state.user?.id === previous.user?.id) return;
    owner.claimTarkovProgressOwner(localStorage, state.user?.id, previous.user?.id ?? null);
    client.clear();
  });
  uninstall = installCrossTabAuthSync(() => {
    if (owner.refreshTarkovProgressSession(localStorage, useAuthStore.getState().user?.id)) {
      client.clear();
    }
  });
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
              h(TarkovProfilePanel, { key: "profile" }),
              h(TarkovHideoutPanel, { key: "hideout" }),
            ],
          }),
        ),
      ),
    ),
  );
});
afterEach(() => {
  uninstall();
  unsubscribe();
  act(() => root.unmount());
  client.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe.each([B, null])("另一标签 A→%s→A，两次通知全部迟到", (middle) => {
  it.each([true, false])("查询结束前切号，旧 GET 成功为 %s，不写数据、不重试", async (success) => {
    const profileRead = pending<{ data: typeof oldProfile }>();
    const levelsRead = pending<{ data: typeof oldLevels }>();
    get.mockImplementation((url: string) =>
      url.endsWith("/profile") ? profileRead.promise : levelsRead.promise,
    );
    const reads = [profile, levels].map((queryKey) =>
      client.refetchQueries({ queryKey, exact: true }),
    );
    expect(get).toHaveBeenCalledTimes(2);
    other.claimTarkovProgressOwner(localStorage, middle?.id ?? null, A.id);
    other.claimTarkovProgressOwner(localStorage, A.id, middle?.id ?? null);
    client.setQueryData(profile, freshProfile);
    client.setQueryData(levels, freshLevels);
    localStorage.setItem(TARKOV_PMC_FACTION_STORAGE_KEY, '{"pvp":"bear","pve":"bear"}');
    const before = snapshot();
    const actions: string[] = [];
    const stop = client.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && ["success", "failed", "error"].includes(event.action.type))
        actions.push(event.action.type);
    });
    await act(async () => {
      if (success) {
        profileRead.resolve({ data: oldProfile });
        levelsRead.resolve({ data: oldLevels });
      } else {
        profileRead.reject(new Error("old profile"));
        levelsRead.reject(new Error("old levels"));
      }
      await Promise.all(reads);
    });
    stop();
    expect(actions).toEqual([]);
    expect(get).toHaveBeenCalledTimes(2);
    expect(client.isFetching()).toBe(0);
    expect(client.getQueryData(profile)).toEqual(freshProfile);
    expect(client.getQueryData(levels)).toEqual(freshLevels);
    expect(snapshot()).toEqual(before);
  });

  it.each([
    { delivered: false, success: true },
    { delivered: true, success: true },
    { delivered: false, success: false },
    { delivered: true, success: false },
  ])("通知已送达=$delivered，旧请求成功=$success", async ({ delivered, success }) => {
    const keyResponse = pending<{ item_ids: string[] }>();
    const profileResponse = pending<{ data: typeof oldProfile }>();
    const hideoutResponse = pending<{ data: typeof oldLevels }>();
    put.mockReturnValueOnce(profileResponse.promise).mockReturnValueOnce(hideoutResponse.promise);
    let keys!: Promise<void>;
    const oldSession = owner.getTarkovProgressSession();
    await act(async () => {
      keys = toggleRaidPrepKeyOwn(
        client,
        owner.getTarkovProgressSession(),
        [],
        "old",
        () => keyResponse.promise,
      );
      [...host.querySelectorAll("button")].find((b) => b.textContent === "USEC")!.click();
      [...host.querySelectorAll("button")].find((b) => b.textContent === "升一级")!.click();
    });
    expect(put).toHaveBeenCalledTimes(2);
    const events: (string | null)[] = [];
    let previous: number | null = A.id;
    for (const user of [middle, A]) {
      otherAuth.setState({ user });
      other.claimTarkovProgressOwner(localStorage, user?.id ?? null, previous);
      previous = user?.id ?? null;
      events.push(localStorage.getItem(AUTH_STORAGE_KEY));
    }
    for (const key of owner.TARKOV_PERSONAL_STORAGE_KEYS) {
      localStorage.setItem(key, JSON.stringify({ offline: A.id, key }));
    }
    saveOwnedIds(["fresh"], true);
    localStorage.setItem(TARKOV_PMC_FACTION_STORAGE_KEY, '{"pvp":"bear","pve":"bear"}');
    const before = snapshot();
    expect(oldSession.isCurrent()).toBe(false);
    if (delivered) await act(async () => events.forEach(deliver));
    expect(useAuthStore.getState().user).toEqual(A);
    expect(snapshot()).toEqual(before);
    client.setQueryData(tarkovKeyOwnsQueryKey(A.id), { item_ids: ["fresh"] });
    client.setQueryData(profile, freshProfile);
    client.setQueryData(levels, freshLevels);
    client.setQueryData(room, { id: 1 });
    const write = vi.spyOn(client, "setQueryData");
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const keyError = vi.fn();
    await act(async () => {
      if (success) {
        keyResponse.resolve({ item_ids: ["old"] });
        profileResponse.resolve({ data: oldProfile });
        hideoutResponse.resolve({ data: oldLevels });
      } else {
        keyResponse.reject(new Error("old keys"));
        profileResponse.reject(new Error("old profile"));
        hideoutResponse.reject(new Error("old hideout"));
      }
      await keys.catch(keyError);
      await vi.waitFor(() => expect(client.isMutating()).toBe(0), { timeout: 1500, interval: 10 });
    });
    expect({
      keys: loadOwnedIds(),
      faction: loadTarkovPmcFaction("pvp"),
      profile: client.getQueryData(profile),
      levels: client.getQueryData(levels),
      writes: write.mock.calls.length,
      invalidations: invalidate.mock.calls.length,
      errors: error.mock.calls.length + keyError.mock.calls.length,
    }).toEqual({
      keys: ["fresh"],
      faction: "bear",
      profile: freshProfile,
      levels: freshLevels,
      writes: 0,
      invalidations: 0,
      errors: 0,
    });
    expect(snapshot()).toEqual(before);
    expect(client.getQueryState(room)?.isInvalidated).toBe(false);
    // 迟到通知只能更新本标签内存；重登 A 的新操作仍可正常保存并跨模式共享钥匙。
    if (!delivered) await act(async () => events.forEach(deliver));
    expect(oldSession.isCurrent()).toBe(false);
    const current = owner.getTarkovProgressSession();
    expect(current.isCurrent()).toBe(true);
    const sharedBefore = localStorage.getItem(owner.TARKOV_PROGRESS_SESSION_KEY);
    await toggleRaidPrepKeyOwn(client, current, ["fresh"], "new", async () => ({
      item_ids: ["fresh", "new"],
    }));
    expect(loadOwnedIds()).toEqual(["fresh", "new"]);
    expect(client.getQueryData(tarkovKeyOwnsQueryKey(A.id))).toEqual({
      item_ids: ["fresh", "new"],
    });
    expect(localStorage.getItem(owner.TARKOV_PROGRESS_SESSION_KEY)).toBe(sharedBefore);
  });
});
