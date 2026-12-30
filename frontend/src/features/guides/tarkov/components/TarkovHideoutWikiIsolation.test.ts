// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import { claimTarkovProgressOwner } from "../model/tarkovProgressOwner";
import { TarkovGameModeProvider } from "../providers/tarkovGameModeProvider";
import { resetTarkovGameModeRuntime } from "../model/tarkovGameMode";
import { TarkovHideoutPanel } from "./TarkovHideoutPanel";

const treeProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
const api = vi.hoisted(() => ({
  fetchTarkovHideout: vi.fn(),
  fetchTarkovHideoutLevels: vi.fn(),
  fetchTarkovProfile: vi.fn(),
  fetchTarkovCrafts: vi.fn().mockResolvedValue({ items: [], total: 0 }),
  setTarkovHideoutLevel: vi.fn(),
}));
vi.mock("../api/guidesApi", () => api);
vi.mock("antd", () => ({
  Alert: () => null,
  Button: () => null,
  Spin: () => null,
  Table: () => null,
  message: { error: vi.fn() },
}));
vi.mock("@ant-design/icons", () => ({ CalculatorOutlined: () => null }));
vi.mock("./TarkovHideoutCalcModal", () => ({ TarkovHideoutCalcModal: () => null }));
vi.mock("./TarkovGuideItemCell", () => ({ TarkovGuideItemStack: () => null }));
vi.mock("./TarkovHideoutTree", () => ({
  TarkovHideoutTree: (props: Record<string, unknown>) => {
    treeProps.current = props;
    return h("div", { "data-testid": "tree" });
  },
}));

const STATIONS = [
  {
    id: "gen",
    slug: "generator",
    name: "发电机",
    levels: [
      { level: 1, bonuses: [{ type: "fuel", name: "燃油", value: 1 }], station_requirements: [] },
      { level: 2, bonuses: [{ type: "fuel", name: "燃油", value: 2 }], station_requirements: [] },
      { level: 3, bonuses: [{ type: "fuel", name: "燃油", value: 3 }], station_requirements: [] },
    ],
  },
];

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetTarkovGameModeRuntime();
  treeProps.current = null;
  useAuthStore.setState({
    user: { id: 11 } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
  });
  claimTarkovProgressOwner(localStorage, 11);
  host = document.createElement("div");
  root = createRoot(host);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  client.setQueryData(["guides-tarkov-hideout", "pvp"], { items: STATIONS, station_count: 1 });
  client.setQueryData(["guides-tarkov-hideout-levels", "pvp"], {
    levels: [{ station_id: "gen", level: 3 }],
  });
  client.setQueryData(["guides-tarkov-profile", "pvp"], { game_edition: "eod", trader_levels: {} });
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  useAuthStore.setState({ user: null });
  localStorage.clear();
  resetTarkovGameModeRuntime();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function renderPanel(opts: { wiki?: boolean; url?: string }) {
  await act(async () => {
    root.render(
      h(
        QueryClientProvider,
        { client },
        h(
          MemoryRouter,
          { initialEntries: [opts.url || "/guides/tarkov/hideout/generator"] },
          h(
            TarkovGameModeProvider,
            null,
            h(TarkovHideoutPanel, { stationSlug: "generator", wiki: opts.wiki }),
          ),
        ),
      ),
    );
  });
}

describe("TarkovHideoutPanel wiki mode isolation (RF-157)", () => {
  it("ignores warm personal levels cache in wiki mode and defaults to level 1", async () => {
    await renderPanel({ wiki: true });
    expect(treeProps.current?.levels).toEqual({});
    expect(treeProps.current?.selectedLevel).toBe(1);
    expect(host.textContent).not.toContain("已建");
    expect(host.textContent).not.toContain("当前");
  });

  it("honors explicit level query param in wiki mode", async () => {
    await renderPanel({ wiki: true, url: "/guides/tarkov/hideout/generator?level=2" });
    expect(treeProps.current?.levels).toEqual({});
    expect(treeProps.current?.selectedLevel).toBe(2);
  });

  it("keeps personal levels in planner mode", async () => {
    await renderPanel({ wiki: false });
    expect(treeProps.current?.levels).toEqual({ gen: 3 });
    expect(treeProps.current?.selectedLevel).toBe(3);
  });
});
