// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TarkovGameModeContext } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import { TarkovGunsPanel } from "./TarkovGunsPanel";
import { TarkovTradersHubPanel } from "./TarkovTradersHubPanel";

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

const mockFetchGuns = vi.fn();
const mockFetchAmmo = vi.fn();
const mockFetchTraders = vi.fn();

vi.mock("@/features/guides/tarkov/api/guidesApi", () => ({
  fetchTarkovGuns: (...args: unknown[]) => mockFetchGuns(...args),
  fetchTarkovAmmo: (...args: unknown[]) => mockFetchAmmo(...args),
  fetchTarkovTraders: (...args: unknown[]) => mockFetchTraders(...args),
}));

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 20));
  });
}

describe("TarkovGunsPanel (RF-090, RF-155)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("maps source link by gameMode and refuses uncontrolled URLs for unknown source", async () => {
    mockFetchGuns.mockResolvedValue({
      source: "json.tarkov.dev",
      synced_at: "2026-12-30T00:00:00Z",
      gun_count: 1,
      items: [
        {
          id: "g1",
          name: "AK-74N",
          short_name: "AK-74N",
          caliber: "5.45x39mm",
          weapon_class: "assault-rifle",
          fire_rate: 650,
          ergonomics: 40,
          recoil_vertical: 60,
          recoil_horizontal: 180,
          effective_distance: 400,
          fire_modes: ["fullauto"],
          default_ammo_id: "a1",
          allowed_ammo_ids: ["a1"],
          icon_link: "",
        },
      ],
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    act(() => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: qc },
          createElement(
            MemoryRouter,
            { initialEntries: ["/guides/tarkov/items/guns?caliber=5.45x39mm"] },
            createElement(
              TarkovGameModeContext.Provider,
              {
                value: {
                  mode: "pve",
                  setMode: () => {},
                },
              },
              createElement(TarkovGunsPanel),
            ),
          ),
        ),
      );
    });
    await flush();

    const pveLink = container.querySelector('a[href="https://json.tarkov.dev/pve/items"]');
    expect(pveLink).not.toBeNull();
    expect(pveLink?.textContent).toBe("json.tarkov.dev/pve/items");
    expect(container.textContent).toContain("口径：5.45x39mm");

    act(() => {
      root.unmount();
    });

    // Unknown source MUST NOT produce an anchor link
    mockFetchGuns.mockResolvedValue({
      source: "untrusted.example/custom",
      synced_at: null,
      gun_count: 0,
      items: [],
    });
    const container2 = document.createElement("div");
    document.body.appendChild(container2);
    const root2 = createRoot(container2);
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    act(() => {
      root2.render(
        createElement(
          QueryClientProvider,
          { client: qc2 },
          createElement(
            MemoryRouter,
            { initialEntries: ["/guides/tarkov/items/guns"] },
            createElement(
              TarkovGameModeContext.Provider,
              {
                value: {
                  mode: "pvp",
                  setMode: () => {},
                },
              },
              createElement(TarkovGunsPanel),
            ),
          ),
        ),
      );
    });
    await flush();

    expect(container2.querySelector('a[href*="untrusted"]')).toBeNull();
    expect(container2.textContent).toContain("untrusted.example/custom");

    act(() => {
      root2.unmount();
    });
  });
});

describe("TarkovTradersHubPanel (RF-097)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("displays warning banner on partial trader parse failure while rendering valid traders", async () => {
    mockFetchTraders.mockResolvedValue({
      trader_count: 1,
      resource_status: "partial",
      warnings: ["商人 prapor LL3 声望字段无效"],
      items: [
        {
          id: "t1",
          slug: "prapor",
          english: "Prapor",
          name: "Prapor",
          offer_count: 5,
          portrait_link: "",
          image_link: "",
        },
      ],
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    act(() => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: qc },
          createElement(
            MemoryRouter,
            { initialEntries: ["/guides/tarkov/traders"] },
            createElement(
              TarkovGameModeContext.Provider,
              {
                value: {
                  mode: "pvp",
                  setMode: () => {},
                },
              },
              createElement(TarkovTradersHubPanel),
            ),
          ),
        ),
      );
    });
    await flush();

    expect(container.textContent).toContain("部分商人数据解析异常");
    expect(container.textContent).toContain("商人 prapor LL3 声望字段无效");
    expect(container.textContent).toContain("Prapor");

    act(() => {
      root.unmount();
    });
  });
});
