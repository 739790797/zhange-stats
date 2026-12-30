// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TarkovGameModeProvider } from "../providers/tarkovGameModeProvider";
import { resetTarkovGameModeRuntime } from "../model/tarkovGameMode";
import { TarkovHideoutPanel } from "./TarkovHideoutPanel";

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
vi.mock("./TarkovHideoutTree", () => ({ TarkovHideoutTree: () => null }));

const STATIONS = [
  {
    id: "gen",
    slug: "generator",
    name: "发电机",
    levels: [
      {
        level: 1,
        item_requirements: [
          { id: "zero", name: "零项", count: 0, flea_price: 5000 },
          { id: "half", name: "半项", count: 0.5, flea_price: 1000 },
          { id: "one", name: "单项", count: 1, flea_price: 200 },
        ],
        station_requirements: [],
      },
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
  host = document.createElement("div");
  root = createRoot(host);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  client.setQueryData(["guides-tarkov-hideout", "pvp"], { items: STATIONS, station_count: 1 });
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  localStorage.clear();
  resetTarkovGameModeRuntime();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("TarkovHideoutPanel count rendering (RF-068)", () => {
  it("renders 0× and 0.5× explicitly while omitting 1× and computing exact header total", async () => {
    await act(async () => {
      root.render(
        h(
          QueryClientProvider,
          { client },
          h(
            MemoryRouter,
            { initialEntries: ["/guides/tarkov/hideout/generator?level=1"] },
            h(
              TarkovGameModeProvider,
              null,
              h(TarkovHideoutPanel, { stationSlug: "generator", wiki: true }),
            ),
          ),
        ),
      );
    });
    const text = host.textContent || "";
    expect(text).toContain("0× 零项");
    expect(text).toContain("0.5× 半项");
    expect(text).not.toContain("1× 单项");
    expect(text).toContain("跳蚤 700 ₽");
  });
});
