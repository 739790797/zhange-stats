// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import {
  claimTarkovProgressOwner,
  getTarkovProgressSession,
  TARKOV_GUEST_PROGRESS_KEY,
} from "../model/tarkovProgressOwner";
import {
  TARKOV_COLLECTION_LAYOUT_STORAGE_KEY,
  TARKOV_COLLECTION_LAYOUT_V3_STORAGE_KEY,
  collectionDraftStore,
  collectionLayoutQueryKey,
  collectionOwnsQueryKey,
  layoutToApi,
  loadCollectionLayout,
  type CollectionLayout,
  type CollectionLayoutApi,
} from "../model/tarkovCollection";
import { TARKOV_KEY_PACKS_STORAGE_KEY } from "../model/tarkovKeyPacks";
import type { TarkovGameMode } from "../model/tarkovGameMode";
import { useTarkovGuestProgressImport } from "./useTarkovGuestProgressImport";

const api = vi.hoisted(() => ({
  fetchTarkovTaskDonesFor: vi.fn(),
  mergeTarkovKeyOwns: vi.fn(),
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
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function layoutOf(...ids: string[]): CollectionLayout {
  return {
    v: 2,
    placements: ids.map((itemId, i) => ({ itemId, col: i, row: 0 })),
  };
}

function apiLayout(
  saved: boolean,
  revision: number,
  layout: CollectionLayout,
  legacy_item_ids?: string[],
): CollectionLayoutApi {
  return {
    saved,
    revision,
    placements: layoutToApi(layout).placements,
    ...(legacy_item_ids ? { legacy_item_ids } : {}),
  };
}

const USER_A = 11;
const USER_B = 22;

function Harness({ userId, onImported }: { userId: number | null; onImported: () => void }) {
  useTarkovGuestProgressImport(userId, onImported);
  return null;
}

let client: QueryClient;
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;
let onImported: ReturnType<typeof vi.fn<() => void>>;

function changeUser(id: number | null) {
  const previous = useAuthStore.getState().user?.id ?? null;
  useAuthStore.setState({
    user:
      id === null
        ? null
        : ({ id } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>),
  });
  claimTarkovProgressOwner(localStorage, id, previous);
  client.clear();
}

async function mountImport(userId: number, stash: Record<string, string>) {
  localStorage.setItem(TARKOV_GUEST_PROGRESS_KEY, JSON.stringify(stash));
  changeUser(userId);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(Harness, { userId, onImported }),
      ),
    );
  });
  await vi.dynamicImportSettled();
  expect(dialog.confirm).toHaveBeenCalledTimes(1);
  return dialog.confirm.mock.calls[0][0];
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  onImported = vi.fn<() => void>();
  dialog.confirm.mockReturnValue({ destroy: vi.fn() });
  api.fetchTarkovTaskDonesFor.mockResolvedValue({
    task_ids: [],
    started_ids: [],
    failed_ids: [],
    objective_dones: [],
    reset_epoch: 0,
  });
  api.mergeTarkovKeyOwns.mockResolvedValue({ item_ids: [] });
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  client.clear();
  useAuthStore.setState({ user: null });
  localStorage.clear();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("访客收集布局导入前核对云端", () => {
  it.each([
    ["空布局", layoutOf()],
    ["非空布局", layoutOf("cloud-item")],
  ])("云端已保存%s时跳过，不覆盖云端或本机并消费暂存", async (_label, remote) => {
    const prompt = await mountImport(USER_A, {
      [TARKOV_COLLECTION_LAYOUT_STORAGE_KEY]: JSON.stringify({
        v: 2,
        pvp: layoutOf("guest-item"),
      }),
    });
    api.fetchTarkovCollectionLayout.mockResolvedValue(apiLayout(true, 3, remote));
    await act(async () => prompt.onOk());
    expect(api.fetchTarkovCollectionLayout).toHaveBeenCalledWith("pvp");
    expect(api.saveTarkovCollectionLayout).not.toHaveBeenCalled();
    expect(loadCollectionLayout("pvp")).toBeNull();
    expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBeNull();
    expect(dialog.error).not.toHaveBeenCalled();
    expect(dialog.success).toHaveBeenCalledWith(expect.stringContaining("已有收集布局"), 6);
    expect(onImported).toHaveBeenCalledOnce();
  });

  it("云端未保存且无历史勾选时保存成功，更新缓存与本机并消费暂存", async () => {
    const guest = layoutOf("guest-a", "guest-b");
    const prompt = await mountImport(USER_A, {
      [TARKOV_COLLECTION_LAYOUT_STORAGE_KEY]: JSON.stringify({ v: 2, pvp: guest }),
    });
    const session = getTarkovProgressSession();
    const savedReply = apiLayout(true, 1, guest);
    api.fetchTarkovCollectionLayout.mockResolvedValue(apiLayout(false, 0, layoutOf()));
    api.saveTarkovCollectionLayout.mockResolvedValue(savedReply);
    await act(async () => prompt.onOk());
    expect(api.saveTarkovCollectionLayout).toHaveBeenCalledWith(
      { ...layoutToApi(guest), expected_revision: 0 },
      "pvp",
    );
    expect(client.getQueryData(collectionLayoutQueryKey("pvp", session))).toEqual(savedReply);
    expect(client.getQueryData(collectionOwnsQueryKey("pvp"))).toEqual({
      item_ids: ["guest-a", "guest-b"],
    });
    expect(loadCollectionLayout("pvp")).toEqual(guest);
    expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBeNull();
    expect(dialog.error).not.toHaveBeenCalled();
    expect(dialog.success).toHaveBeenCalledWith("已导入未登录时的进度");
    expect(onImported).toHaveBeenCalledOnce();
  });

  it.each(["网络错误", "409冲突", "响应未确认"])(
    "云端保存发生%s时保留暂存且不写本机或缓存",
    async (kind) => {
      const guest = layoutOf("guest-a");
      const prompt = await mountImport(USER_A, {
        [TARKOV_COLLECTION_LAYOUT_STORAGE_KEY]: JSON.stringify({ v: 2, pvp: guest }),
      });
      const session = getTarkovProgressSession();
      api.fetchTarkovCollectionLayout.mockResolvedValue(apiLayout(false, 2, layoutOf()));
      if (kind === "网络错误") {
        api.saveTarkovCollectionLayout.mockRejectedValue(new Error("offline"));
      } else if (kind === "409冲突") {
        api.saveTarkovCollectionLayout.mockRejectedValue({ response: { status: 409 } });
      } else {
        api.saveTarkovCollectionLayout.mockResolvedValue(apiLayout(false, 2, guest));
      }
      await act(async () => prompt.onOk());
      expect(loadCollectionLayout("pvp")).toBeNull();
      expect(client.getQueryData(collectionLayoutQueryKey("pvp", session))).toBeUndefined();
      expect(JSON.parse(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)!)).toEqual({
        [TARKOV_COLLECTION_LAYOUT_STORAGE_KEY]: JSON.stringify({ v: 2, pvp: guest }),
      });
      expect(dialog.error).toHaveBeenCalledOnce();
      expect(dialog.success).not.toHaveBeenCalled();
    },
  );

  it("云端存在 legacy_item_ids 时不覆盖云端，写入草稿并保留暂存提示手动确认", async () => {
    const guest = layoutOf("guest-a");
    const base = apiLayout(false, 0, layoutOf(), ["legacy-1"]);
    const prompt = await mountImport(USER_A, {
      [TARKOV_COLLECTION_LAYOUT_STORAGE_KEY]: JSON.stringify({ v: 2, pvp: guest }),
    });
    api.fetchTarkovCollectionLayout.mockResolvedValue(base);
    await act(async () => prompt.onOk());
    expect(api.saveTarkovCollectionLayout).not.toHaveBeenCalled();
    expect(loadCollectionLayout("pvp")).toBeNull();
    expect(collectionDraftStore(USER_A, "pvp").read()).toEqual({
      base: {
        saved: false,
        layout: layoutOf(),
        revision: 0,
        legacyItemIds: ["legacy-1"],
      },
      layout: guest,
    });
    expect(JSON.parse(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)!)).toEqual({
      [TARKOV_COLLECTION_LAYOUT_STORAGE_KEY]: JSON.stringify({ v: 2, pvp: guest }),
    });
    expect(dialog.error).toHaveBeenCalledWith(expect.stringContaining("手动确认"));
    expect(dialog.success).not.toHaveBeenCalled();
  });

  it("已有草稿时 legacy 冲突不覆盖用户草稿，仍保留暂存", async () => {
    const existingDraft = {
      base: { saved: false, layout: layoutOf(), revision: 0, legacyItemIds: ["legacy-1"] },
      layout: layoutOf("draft-item"),
    };
    collectionDraftStore(USER_A, "pvp").replace(null, existingDraft);
    const guest = layoutOf("guest-a");
    const prompt = await mountImport(USER_A, {
      [TARKOV_COLLECTION_LAYOUT_STORAGE_KEY]: JSON.stringify({ v: 2, pvp: guest }),
    });
    api.fetchTarkovCollectionLayout.mockResolvedValue(
      apiLayout(false, 0, layoutOf(), ["legacy-1"]),
    );
    await act(async () => prompt.onOk());
    expect(collectionDraftStore(USER_A, "pvp").read()).toEqual(existingDraft);
    expect(JSON.parse(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)!)).toEqual({
      [TARKOV_COLLECTION_LAYOUT_STORAGE_KEY]: JSON.stringify({ v: 2, pvp: guest }),
    });
  });

  it("跨模式部分成功时消费已确认模式，仅保留未确认模式及未确认钥匙（含 v3 暂存）", async () => {
    const pvp = layoutOf("pvp-item");
    const pve = layoutOf("pve-item");
    const prompt = await mountImport(USER_A, {
      [TARKOV_KEY_PACKS_STORAGE_KEY]: JSON.stringify(["ok-key", "bad-key"]),
      [TARKOV_COLLECTION_LAYOUT_V3_STORAGE_KEY]: JSON.stringify({
        v: 3,
        pvp: { v: 3, placements: pvp.placements },
        pve: { v: 3, placements: pve.placements },
      }),
    });
    api.mergeTarkovKeyOwns.mockResolvedValue({ item_ids: ["ok-key"] });
    api.fetchTarkovCollectionLayout.mockImplementation(async (mode: TarkovGameMode) =>
      apiLayout(false, 0, layoutOf(), mode === "pve" ? ["legacy-pve"] : undefined),
    );
    api.saveTarkovCollectionLayout.mockResolvedValue(apiLayout(true, 1, pvp));
    await act(async () => prompt.onOk());
    expect(loadCollectionLayout("pvp")).toEqual(pvp);
    expect(loadCollectionLayout("pve")).toBeNull();
    expect(JSON.parse(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)!)).toEqual({
      [TARKOV_KEY_PACKS_STORAGE_KEY]: JSON.stringify(["bad-key"]),
      [TARKOV_COLLECTION_LAYOUT_STORAGE_KEY]: JSON.stringify({ v: 2, pve }),
    });
    expect(dialog.error).toHaveBeenCalledOnce();
    expect(dialog.success).not.toHaveBeenCalled();
  });

  it("读取收集布局期间换号，丢弃晚到响应且不写入 B 或消费暂存", async () => {
    const guest = layoutOf("guest-a");
    const stash = {
      [TARKOV_COLLECTION_LAYOUT_STORAGE_KEY]: JSON.stringify({ v: 2, pvp: guest }),
    };
    const prompt = await mountImport(USER_A, stash);
    const pending = deferred<CollectionLayoutApi>();
    api.fetchTarkovCollectionLayout.mockReturnValue(pending.promise);
    const run = prompt.onOk();
    await vi.dynamicImportSettled();
    expect(api.fetchTarkovCollectionLayout).toHaveBeenCalledWith("pvp");
    await act(async () => {
      changeUser(USER_B);
      pending.resolve(apiLayout(false, 0, layoutOf()));
      await run;
    });
    expect(api.saveTarkovCollectionLayout).not.toHaveBeenCalled();
    expect(loadCollectionLayout("pvp")).toBeNull();
    expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBe(JSON.stringify(stash));
    expect(dialog.success).not.toHaveBeenCalled();
  });

  it("保存收集布局期间换号，不更新缓存、本机或暂存", async () => {
    const guest = layoutOf("guest-a");
    const stash = {
      [TARKOV_COLLECTION_LAYOUT_STORAGE_KEY]: JSON.stringify({ v: 2, pvp: guest }),
    };
    const prompt = await mountImport(USER_A, stash);
    const sessionA = getTarkovProgressSession();
    api.fetchTarkovCollectionLayout.mockResolvedValue(apiLayout(false, 0, layoutOf()));
    const pending = deferred<CollectionLayoutApi>();
    api.saveTarkovCollectionLayout.mockReturnValue(pending.promise);
    const run = prompt.onOk();
    await vi.dynamicImportSettled();
    expect(api.saveTarkovCollectionLayout).toHaveBeenCalledOnce();
    await act(async () => {
      changeUser(USER_B);
      pending.resolve(apiLayout(true, 1, guest));
      await run;
    });
    expect(client.getQueryData(collectionLayoutQueryKey("pvp", sessionA))).toBeUndefined();
    expect(loadCollectionLayout("pvp")).toBeNull();
    expect(localStorage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBe(JSON.stringify(stash));
    expect(dialog.success).not.toHaveBeenCalled();
  });
});
