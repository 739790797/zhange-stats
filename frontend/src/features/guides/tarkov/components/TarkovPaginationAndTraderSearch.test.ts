// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TarkovGameModeContext } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import { itemPageBySlug } from "../model/tarkovItemTypes";
import { TarkovItemCatalogPanel } from "./TarkovItemCatalogPanel";
import { TarkovTraderPanel } from "./TarkovTraderPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

const mockFetchCatalog = vi.fn();
const mockFetchCatalogAll = vi.fn();
const mockFetchTraderDetail = vi.fn();

vi.mock("@/features/guides/tarkov/api/guidesApi", () => ({
  fetchTarkovItemCatalog: (...args: unknown[]) => mockFetchCatalog(...args),
  fetchTarkovItemCatalogAll: (...args: unknown[]) => mockFetchCatalogAll(...args),
  fetchTarkovTraderDetail: (...args: unknown[]) => mockFetchTraderDetail(...args),
}));

let latestSearch = "";
let latestNavigate: NavigateFunction | null = null;
function SearchProbe() {
  const loc = useLocation();
  latestSearch = loc.search;
  latestNavigate = useNavigate();
  return null;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function flush(ms = 30) {
  await act(async () => {
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, ms));
  });
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let qc: QueryClient;

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  latestSearch = "";
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function makeItems(count: number, prefix = "item") {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i + 1}`,
    name: `${prefix.toUpperCase()} ${i + 1}`,
    short_name: `${prefix}-${i + 1}`,
    types: ["armor"],
    properties: {},
  }));
}

describe("RF-150 out-of-range page clamping & URL sync", () => {
  it("clamps client-sorted catalog panel out-of-range page and syncs URL without empty flash", async () => {
    mockFetchCatalogAll.mockResolvedValue({
      item_count: 25,
      items: makeItems(25, "armor"),
    });
    const armors = itemPageBySlug("armors")!;
    act(() => {
      root.render(
        h(
          QueryClientProvider,
          { client: qc },
          h(
            TarkovGameModeContext.Provider,
            { value: { mode: "pvp", setMode: () => {} } },
            h(
              MemoryRouter,
              { initialEntries: ["/guides/tarkov/items/armors?page=9&pageSize=20"] },
              h(SearchProbe),
              h(TarkovItemCatalogPanel, { page: armors }),
            ),
          ),
        ),
      );
    });
    await flush();
    await flush();

    // Clamped to page 2 (items 21..25) and URL synced.
    const params = new URLSearchParams(latestSearch);
    expect(params.get("page")).toBe("2");
    expect(host.textContent).toContain("ARMOR 25");
    expect(host.textContent).not.toContain("当前筛选下无物品");
  });

  it("clamps server-paginated catalog panel to backend response page", async () => {
    mockFetchCatalog.mockResolvedValue({
      item_count: 45,
      page: 3,
      page_size: 20,
      items: makeItems(5, "head"),
    });
    const headsets = itemPageBySlug("headsets")!;
    act(() => {
      root.render(
        h(
          QueryClientProvider,
          { client: qc },
          h(
            TarkovGameModeContext.Provider,
            { value: { mode: "pvp", setMode: () => {} } },
            h(
              MemoryRouter,
              { initialEntries: ["/guides/tarkov/items/headsets?page=9&pageSize=20"] },
              h(SearchProbe),
              h(TarkovItemCatalogPanel, { page: headsets }),
            ),
          ),
        ),
      );
    });
    await flush();
    await flush();

    expect(new URLSearchParams(latestSearch).get("page")).toBe("3");
    expect(host.textContent).toContain("HEAD 1");
  });

  it("clamps empty catalog result back to page 1 (removing ?page)", async () => {
    mockFetchCatalog.mockResolvedValue({
      item_count: 0,
      page: 1,
      page_size: 20,
      items: [],
    });
    const headsets = itemPageBySlug("headsets")!;
    act(() => {
      root.render(
        h(
          QueryClientProvider,
          { client: qc },
          h(
            TarkovGameModeContext.Provider,
            { value: { mode: "pvp", setMode: () => {} } },
            h(
              MemoryRouter,
              { initialEntries: ["/guides/tarkov/items/headsets?page=5&pageSize=20"] },
              h(SearchProbe),
              h(TarkovItemCatalogPanel, { page: headsets }),
            ),
          ),
        ),
      );
    });
    await flush();
    await flush();

    expect(new URLSearchParams(latestSearch).get("page")).toBeNull();
  });

  it("does not overwrite URL using stale placeholder data during mode switch", async () => {
    let resolvePve!: (val: unknown) => void;
    let pveMode = false;
    mockFetchCatalog.mockImplementation(async (args: { page?: number }) => {
      if (!pveMode) {
        return { item_count: 20, page: 1, page_size: 20, items: makeItems(20, "pvp") };
      }
      if (args.page === 3) {
        return new Promise((resolve) => {
          resolvePve = resolve;
        });
      }
      return { item_count: 60, page: args.page ?? 1, page_size: 20, items: makeItems(20, "pve") };
    });
    const headsets = itemPageBySlug("headsets")!;
    const renderMode = (mode: "pvp" | "pve") => {
      act(() => {
        root.render(
          h(
            QueryClientProvider,
            { client: qc },
            h(
              TarkovGameModeContext.Provider,
              { value: { mode, setMode: () => {} } },
              h(
                MemoryRouter,
                { initialEntries: ["/guides/tarkov/items/headsets?page=1&pageSize=20"] },
                h(SearchProbe),
                h(TarkovItemCatalogPanel, { page: headsets }),
              ),
            ),
          ),
        );
      });
    };

    // Start in pvp with 20 items on page 1.
    renderMode("pvp");
    await flush();
    await flush();
    expect(new URLSearchParams(latestSearch).get("page")).toBe("1");

    // Navigate to page=3 and switch to pve in the same act() while pve@page=3 stays pending.
    pveMode = true;
    act(() => {
      latestNavigate?.("/guides/tarkov/items/headsets?page=3&pageSize=20");
      root.render(
        h(
          QueryClientProvider,
          { client: qc },
          h(
            TarkovGameModeContext.Provider,
            { value: { mode: "pve", setMode: () => {} } },
            h(
              MemoryRouter,
              { initialEntries: ["/guides/tarkov/items/headsets?page=1&pageSize=20"] },
              h(SearchProbe),
              h(TarkovItemCatalogPanel, { page: headsets }),
            ),
          ),
        ),
      );
    });
    await flush();
    expect(new URLSearchParams(latestSearch).get("page")).toBe("3");

    // Once pve settles with 60 items (3 pages), page=3 stays valid.
    act(() => {
      resolvePve({ item_count: 60, page: 3, page_size: 20, items: makeItems(20, "pve") });
    });
    await flush();
    await flush();
    expect(new URLSearchParams(latestSearch).get("page")).toBe("3");
  });

  it("ignores legacy trader pagination params and loads all offers in categorized grid without table/pagination", async () => {
    mockFetchTraderDetail.mockResolvedValue({
      slug: "prapor",
      english: "Prapor",
      offer_count: 2,
      page: 1,
      page_size: 2,
      items: [
        {
          trader_id: "54cb50c76803fa8b248b4571",
          item_id: "barrel-1",
          name: "P226 Barrel",
          short_name: "P226 112mm",
          icon_link: "",
          types: ["mods"],
          width: 2,
          height: 1,
          handbook_ids: ["5b5f75c686f774094242f19f"],
          background_color: "blue",
          price: 1954,
          price_rub: 1954,
          currency: "RUB",
          min_trader_level: 1,
          buy_limit: 5,
        },
        {
          trader_id: "54cb50c76803fa8b248b4571",
          item_id: "mag-1",
          name: "6L29 Mag",
          short_name: "6L29",
          icon_link: "",
          types: ["mods"],
          width: 1,
          height: 2,
          handbook_ids: ["5b5f754a86f774094242f19b"],
          background_color: "default",
          price: 2260,
          price_rub: 2260,
          currency: "RUB",
          min_trader_level: 1,
        },
      ],
    });
    act(() => {
      root.render(
        h(
          QueryClientProvider,
          { client: qc },
          h(
            TarkovGameModeContext.Provider,
            { value: { mode: "pvp", setMode: () => {} } },
            h(
              MemoryRouter,
              { initialEntries: ["/guides/tarkov/traders/prapor?page=9&pageSize=50"] },
              h(SearchProbe),
              h(TarkovTraderPanel, { slug: "prapor" }),
            ),
          ),
        ),
      );
    });
    await flush();
    await flush();

    expect(mockFetchTraderDetail).toHaveBeenCalledWith("prapor", {
      level: undefined,
      q: "",
      all: true,
    });
    expect(new URLSearchParams(latestSearch).get("page")).toBe("9");
    expect(host.querySelector(".ant-table")).toBeNull();
    expect(host.querySelector(".ant-pagination")).toBeNull();
    expect(host.textContent).toContain("P226 112mm");
    expect(host.textContent).toContain("枪管");
    expect(host.textContent).toContain("弹匣");
    expect(host.querySelector('[data-slot-size="2x1"]')).not.toBeNull();
    expect(host.querySelector('[data-slot-size="1x2"]')).not.toBeNull();
  });
});

describe("RF-156 trader search 80-char limit", () => {
  it("suppresses API request for >80-char deep link without truncating input, then recovers on clear", async () => {
    const overLimit = "弹".repeat(81);
    mockFetchTraderDetail.mockResolvedValue({
      slug: "prapor",
      english: "Prapor",
      offer_count: 1,
      page: 1,
      page_size: 50,
      items: [],
    });

    act(() => {
      root.render(
        h(
          QueryClientProvider,
          { client: qc },
          h(
            TarkovGameModeContext.Provider,
            { value: { mode: "pvp", setMode: () => {} } },
            h(
              MemoryRouter,
              {
                initialEntries: [
                  `/guides/tarkov/traders/prapor?q=${encodeURIComponent(overLimit)}`,
                ],
              },
              h(SearchProbe),
              h(TarkovTraderPanel, { slug: "prapor" }),
            ),
          ),
        ),
      );
    });
    await flush();

    // No invalid API call fired; full 81 chars preserved in input; recoverable alert shown.
    expect(mockFetchTraderDetail).not.toHaveBeenCalled();
    const input = host.querySelector<HTMLInputElement>('input[aria-label="按物品筛选"]')!;
    expect(input.value).toBe(overLimit);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("80");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("81");

    // Clicking clear recovers immediately and loads valid trader list.
    const clearBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("清空搜索"),
    );
    expect(clearBtn).toBeTruthy();
    act(() => {
      clearBtn!.click();
    });
    await flush();
    expect(new URLSearchParams(latestSearch).get("q")).toBeNull();
    expect(mockFetchTraderDetail).toHaveBeenCalledTimes(1);
    expect(mockFetchTraderDetail).toHaveBeenCalledWith(
      "prapor",
      expect.objectContaining({ q: "" }),
    );
  });

  it("allows 80 chars and suppresses debounced update for 81 chars while keeping user input", async () => {
    mockFetchTraderDetail.mockResolvedValue({
      slug: "prapor",
      english: "Prapor",
      offer_count: 0,
      page: 1,
      page_size: 50,
      items: [],
    });

    act(() => {
      root.render(
        h(
          QueryClientProvider,
          { client: qc },
          h(
            TarkovGameModeContext.Provider,
            { value: { mode: "pvp", setMode: () => {} } },
            h(
              MemoryRouter,
              { initialEntries: ["/guides/tarkov/traders/prapor"] },
              h(SearchProbe),
              h(TarkovTraderPanel, { slug: "prapor" }),
            ),
          ),
        ),
      );
    });
    await flush();
    expect(mockFetchTraderDetail).toHaveBeenCalledTimes(1);

    const input = host.querySelector<HTMLInputElement>('input[aria-label="按物品筛选"]')!;
    const ok80 = "x".repeat(80);
    act(() => {
      setInputValue(input, ok80);
    });
    await flush(380);
    expect(new URLSearchParams(latestSearch).get("q")).toBe(ok80);
    expect(mockFetchTraderDetail).toHaveBeenCalledTimes(2);
    expect(mockFetchTraderDetail).toHaveBeenLastCalledWith(
      "prapor",
      expect.objectContaining({ q: ok80 }),
    );

    const bad81 = "x".repeat(81);
    act(() => {
      setInputValue(input, bad81);
    });
    await flush(380);
    // Input keeps all 81 chars, URL stays on last valid 80 chars, NO invalid API call fired.
    expect(input.value).toBe(bad81);
    expect(new URLSearchParams(latestSearch).get("q")).toBe(ok80);
    expect(mockFetchTraderDetail).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("81");
  });
});
