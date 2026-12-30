// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TarkovMapDetail, TarkovTaskDetail } from "@/features/guides/tarkov/api/guidesApi";
import { TarkovGameModeProvider } from "@/features/guides/tarkov/providers/tarkovGameModeProvider";
import { TarkovMapDetailPanel } from "./TarkovMapDetailPanel";

const mocks = vi.hoisted(() => ({
  fetchMap: vi.fn(),
  fetchTask: vi.fn(),
  viewerProps: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/features/guides/tarkov/api/guidesApi", async (actual) => ({
  ...(await actual<typeof import("@/features/guides/tarkov/api/guidesApi")>()),
  fetchTarkovMapDetail: mocks.fetchMap,
  fetchTarkovTaskDetail: mocks.fetchTask,
}));

vi.mock("@/features/guides/tarkov/components/TarkovMapViewer", () => ({
  TarkovMapViewer: (props: Record<string, unknown>) => {
    mocks.viewerProps.push(props);
    return h("div", {
      "data-testid": "mock-map-viewer",
      "data-highlight-task": String(props.highlightTaskId || ""),
      "data-highlight-objective": String(props.highlightObjectiveId || ""),
      "data-ensure-quests": String(Boolean(props.ensureQuestsVisible)),
      "data-overlay-count": String(
        Array.isArray(props.questOverlays) ? props.questOverlays.length : -1,
      ),
      "data-focus": props.focusRequest ? JSON.stringify(props.focusRequest) : "",
    });
  },
}));

vi.mock("@/features/guides/tarkov/components/TarkovMapPlaceEditor", () => ({
  useTarkovMapPlaceEditor: () => ({ bar: null, modal: null, placeEdit: undefined }),
}));

vi.mock("@/features/guides/tarkov/hooks/useTarkovLiveWatch", () => ({
  useTarkovLastLogMapId: () => "",
  useTarkovLastLogPhase: () => null,
}));

vi.mock("@/features/guides/tarkov/hooks/useTarkovDocumentTitle", () => ({
  useTarkovDocumentTitle: () => {},
}));

vi.mock("@/features/guides/tarkov/components/TarkovDataFreshness", () => ({
  TarkovDataFreshness: () => null,
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let queryClient: QueryClient;

const MAP_DETAIL = {
  id: "customs",
  slug: "customs",
  name: "海关",
  normalized_name: "customs",
  parent_slug: null,
  variants: [],
  places: [],
} as unknown as TarkovMapDetail;

const TASK_DETAIL = {
  id: "task-1",
  name: "多目标任务",
  experience: 0,
  faction_name: "Any",
  kappa_required: false,
  lightkeeper_required: false,
  line_hint: "",
  map_id: "customs",
  map_name: "海关",
  map_slug: "customs",
  min_player_level: 1,
  min_trader_level: 1,
  normalized_name: "task-1",
  prestige_cycle: 0,
  restartable: false,
  task_image_link: "",
  trader_id: "prapor",
  trader_name: "Prapor",
  trader_slug: "prapor",
  wiki_link: "",
  objectives: [
    {
      id: "obj-1",
      type: "visit",
      description: "宿舍一楼",
      zones: [{ id: "z1", map_slug: "customs", x: 10, y: 1, z: 20 }],
    },
    {
      id: "obj-2",
      type: "mark",
      description: "宿舍二楼",
      zones: [{ id: "z2", map_slug: "customs", x: 30, y: 6, z: 40 }],
    },
  ],
} as TarkovTaskDetail;

let navTo: ((delta: number) => void) | null = null;
let currentSearch = "";

function Harness({ slug }: { slug: string }) {
  const nav = useNavigate();
  const loc = useLocation();
  navTo = (delta) => nav(delta);
  currentSearch = loc.search;
  return h(TarkovMapDetailPanel, { slug });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function renderAt(initialEntries: string[], slug = "customs") {
  act(() => {
    root.render(
      h(
        QueryClientProvider,
        { client: queryClient },
        h(TarkovGameModeProvider, null, h(MemoryRouter, { initialEntries }, h(Harness, { slug }))),
      ),
    );
  });
  await flush();
  await flush();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.fetchMap.mockReset().mockResolvedValue(MAP_DETAIL);
  mocks.fetchTask.mockReset().mockResolvedValue(TASK_DETAIL);
  mocks.viewerProps = [];
  navTo = null;
  currentSearch = "";
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  queryClient.clear();
});

describe("TarkovMapDetailPanel task context", () => {
  it("keeps normal map links free of task fetch and task overlay props", async () => {
    await renderAt(["/guides/tarkov/maps/customs"]);
    const viewer = container.querySelector('[data-testid="mock-map-viewer"]');
    expect(viewer).not.toBeNull();
    expect(mocks.fetchTask).not.toHaveBeenCalled();
    expect(viewer?.getAttribute("data-highlight-task")).toBe("");
    expect(viewer?.getAttribute("data-highlight-objective")).toBe("");
    expect(viewer?.getAttribute("data-ensure-quests")).toBe("false");
    expect(viewer?.getAttribute("data-overlay-count")).toBe("-1");
    expect(container.querySelector('[aria-label="任务目标定位"]')).toBeNull();
  });

  it("highlights matching objective, supports switching, all-objectives, clear, and browser back", async () => {
    await renderAt([
      "/guides/tarkov/maps/customs",
      "/guides/tarkov/maps/customs?task=task-1&obj=obj-2",
    ]);

    const viewer = container.querySelector('[data-testid="mock-map-viewer"]')!;
    expect(mocks.fetchTask).toHaveBeenCalledWith("task-1");
    expect(viewer.getAttribute("data-highlight-task")).toBe("task-1");
    expect(viewer.getAttribute("data-highlight-objective")).toBe("obj-2");
    expect(viewer.getAttribute("data-ensure-quests")).toBe("true");
    expect(viewer.getAttribute("data-overlay-count")).toBe("1");
    expect(JSON.parse(viewer.getAttribute("data-focus") || "{}")).toMatchObject({
      x: 30,
      y: 6,
      z: 40,
    });

    const buttons = [...container.querySelectorAll("button")];
    const obj1Btn = buttons.find((b) => b.textContent?.includes("宿舍一楼"))!;
    const allBtn = buttons.find((b) => b.textContent?.includes("全部目标"))!;
    const clearBtn = buttons.find((b) => b.textContent?.includes("清除定位"))!;

    act(() => obj1Btn.click());
    await flush();
    expect(currentSearch).toBe("?task=task-1&obj=obj-1");
    expect(viewer.getAttribute("data-highlight-objective")).toBe("obj-1");
    expect(JSON.parse(viewer.getAttribute("data-focus") || "{}")).toMatchObject({
      x: 10,
      y: 1,
      z: 20,
    });

    // Browser back returns to obj-2
    act(() => navTo?.(-1));
    await flush();
    expect(currentSearch).toBe("?task=task-1&obj=obj-2");
    expect(viewer.getAttribute("data-highlight-objective")).toBe("obj-2");

    // Switching to all objectives removes obj param and displays both overlays
    act(() => allBtn.click());
    await flush();
    expect(currentSearch).toBe("?task=task-1");
    expect(viewer.getAttribute("data-highlight-objective")).toBe("");
    expect(viewer.getAttribute("data-overlay-count")).toBe("2");

    // Clear removes task context completely
    act(() => clearBtn.click());
    await flush();
    expect(currentSearch).toBe("");
    expect(viewer.getAttribute("data-highlight-task")).toBe("");
    expect(viewer.getAttribute("data-overlay-count")).toBe("-1");
  });

  it("falls back gracefully when requested objective does not exist", async () => {
    await renderAt(["/guides/tarkov/maps/customs?task=task-1&obj=missing-obj"]);
    const viewer = container.querySelector('[data-testid="mock-map-viewer"]')!;
    expect(viewer.getAttribute("data-highlight-task")).toBe("task-1");
    expect(viewer.getAttribute("data-highlight-objective")).toBe("");
    expect(viewer.getAttribute("data-overlay-count")).toBe("2");
    expect(container.textContent).toContain("目标点位已失效或不在当前地图");
  });

  it("renders normal map with notice when task detail fails to load", async () => {
    mocks.fetchTask.mockRejectedValue(new Error("boom"));
    await renderAt(["/guides/tarkov/maps/customs?task=gone-task&obj=obj-1"]);
    const deadline = Date.now() + 3000;
    while (
      Date.now() < deadline &&
      !container.textContent?.includes("未能加载该任务，已显示常规地图")
    ) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
    }
    const viewer = container.querySelector('[data-testid="mock-map-viewer"]')!;
    expect(viewer).not.toBeNull();
    expect(container.textContent).toContain("未能加载该任务，已显示常规地图");
    expect(viewer.getAttribute("data-overlay-count")).toBe("0");
  });
});
