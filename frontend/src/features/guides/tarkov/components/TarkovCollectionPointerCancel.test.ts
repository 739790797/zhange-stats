// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import { claimTarkovProgressOwner } from "../model/tarkovProgressOwner";
import { TarkovGameModeContext } from "../providers/tarkovGameModeContext";
import { TarkovCollectionPanel } from "./TarkovCollectionPanel";

const api = vi.hoisted(() => ({
  fetchTarkovCollection: vi.fn(),
  fetchTarkovCollectionLayout: vi.fn(),
  saveTarkovCollectionLayout: vi.fn(),
}));
vi.mock("../api/guidesApi", () => api);
vi.mock("antd", () => ({
  Modal: { confirm: vi.fn() },
  Alert: ({ message }: { message: string }) => h("div", null, message),
  Button: ({ onClick, children }: { onClick: () => void; children: unknown }) =>
    h("button", { onClick }, String(children ?? "")),
  Spin: () => null,
}));

function mockRect(el: Element, left: number, top: number, width: number, height: number) {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }),
  });
}

function firePointer(
  target: EventTarget,
  type: string,
  init: { pointerId?: number; clientX: number; clientY: number; button?: number },
) {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    clientY: init.clientY,
    button: init.button ?? 0,
  });
  Object.defineProperty(ev, "pointerId", { value: init.pointerId ?? 1 });
  target.dispatchEvent(ev);
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  localStorage.clear();
  useAuthStore.setState({
    user: { id: 11 } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
  });
  claimTarkovProgressOwner(localStorage, 11);
  host = document.createElement("div");
  root = createRoot(host);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  client.setQueryData(["guides-tarkov-collection", "pvp"], {
    items: [
      { id: "a", name: "道具A", width: 1, height: 1 },
      { id: "b", name: "道具B", width: 2, height: 1 },
    ],
  });
  api.fetchTarkovCollectionLayout.mockResolvedValue({
    saved: true,
    revision: 1,
    placements: [{ item_id: "a", col: 0, row: 0, rotated: false }],
  });
  api.saveTarkovCollectionLayout.mockResolvedValue({
    saved: true,
    revision: 2,
    placements: [],
  });
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  useAuthStore.setState({ user: null });
  localStorage.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mountBoard() {
  await act(async () =>
    root.render(
      h(
        QueryClientProvider,
        { client },
        h(
          TarkovGameModeContext.Provider,
          { value: { mode: "pvp", setMode: () => {} } },
          h(TarkovCollectionPanel),
        ),
      ),
    ),
  );
  await settle();
  await settle();
  const grid = [...host.querySelectorAll('[aria-label="收藏家格子"] div')].find(
    (el) => el.className.includes("_grid_") || el.className === "grid",
  )!;
  const tray = host.querySelector('[aria-label="未收集道具"]')!;
  const boardItem = host
    .querySelector('[aria-label="收藏家格子"] [title="道具A"]')!
    .closest("div")!.parentElement!;
  const trayItem = host
    .querySelector('[aria-label="未收集道具"] [title="道具B"]')!
    .closest("div")!.parentElement!;
  mockRect(grid, 0, 0, 400, 400);
  mockRect(tray, 500, 0, 300, 400);
  mockRect(boardItem, 0, 0, 40, 40);
  mockRect(trayItem, 500, 0, 80, 40);
  return { boardItem, trayItem };
}

describe("TarkovCollectionPanel pointercancel & release validation (RF-140)", () => {
  it("canceling a drag over a valid cell does not commit placement", async () => {
    const { trayItem } = await mountBoard();
    await act(async () => {
      firePointer(trayItem, "pointerdown", { clientX: 510, clientY: 10 });
    });
    await act(async () => {
      firePointer(window, "pointermove", { clientX: 20, clientY: 150 });
    });
    await act(async () => {
      firePointer(window, "pointercancel", { clientX: 20, clientY: 150 });
    });
    expect(api.saveTarkovCollectionLayout).not.toHaveBeenCalled();
  });

  it("canceling after rotating or hovering tray does not remove placed item", async () => {
    const { boardItem } = await mountBoard();
    await act(async () => {
      firePointer(boardItem, "pointerdown", { clientX: 10, clientY: 10 });
    });
    await act(async () => {
      firePointer(window, "pointermove", { clientX: 550, clientY: 20 });
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true }));
    });
    await act(async () => {
      firePointer(window, "pointercancel", { clientX: 550, clientY: 20 });
    });
    expect(api.saveTarkovCollectionLayout).not.toHaveBeenCalled();
  });

  it("window blur clears drag without committing", async () => {
    const { trayItem } = await mountBoard();
    await act(async () => {
      firePointer(trayItem, "pointerdown", { clientX: 510, clientY: 10 });
      firePointer(window, "pointermove", { clientX: 20, clientY: 150 });
    });
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    await act(async () => {
      firePointer(window, "pointerup", { clientX: 20, clientY: 150 });
    });
    expect(api.saveTarkovCollectionLayout).not.toHaveBeenCalled();
  });

  it("recomputes drop target on pointerup instead of committing stale hover", async () => {
    const { trayItem } = await mountBoard();
    await act(async () => {
      firePointer(trayItem, "pointerdown", { clientX: 510, clientY: 10 });
      firePointer(window, "pointermove", { clientX: 20, clientY: 150 });
    });
    await act(async () => {
      // 最终释放点已在棋盘和托盘之外
      firePointer(window, "pointerup", { clientX: 950, clientY: 950 });
    });
    expect(api.saveTarkovCollectionLayout).not.toHaveBeenCalled();
  });

  it("still commits a valid move on normal pointerup", async () => {
    const { trayItem } = await mountBoard();
    await act(async () => {
      firePointer(trayItem, "pointerdown", { clientX: 510, clientY: 10 });
    });
    await act(async () => {
      firePointer(window, "pointermove", { clientX: 20, clientY: 150 });
    });
    await act(async () => {
      firePointer(window, "pointerup", { clientX: 20, clientY: 150 });
    });
    expect(api.saveTarkovCollectionLayout).toHaveBeenCalledTimes(1);
  });
});
