// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  type NavigateFunction,
} from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import { TarkovGameModeContext } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import { claimTarkovProgressOwner } from "../model/tarkovProgressOwner";
import { itemPageBySlug } from "../model/tarkovItemTypes";
import { TarkovGuideShell } from "./TarkovGuideShell";
import { TarkovHomeView } from "./TarkovHomeView";
import TarkovItemsHubPage from "../pages/TarkovItemsHubPage";
import TarkovItemTypePage from "../pages/TarkovItemTypePage";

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

if (!HTMLElement.prototype.scrollTo) {
  HTMLElement.prototype.scrollTo = () => {};
}

const mockFetchBosses = vi.fn();
const mockFetchMaps = vi.fn((..._args: unknown[]) => Promise.resolve({ items: [] }));
const mockFetchTraders = vi.fn((..._args: unknown[]) => Promise.resolve({ items: [] }));
const mockFetchSiteSearch = vi.fn();

vi.mock("@/features/guides/tarkov/api/guidesApi", () => ({
  fetchTarkovBosses: (...args: unknown[]) => mockFetchBosses(...args),
  fetchTarkovMaps: (...args: unknown[]) => mockFetchMaps(...args),
  fetchTarkovTraders: (...args: unknown[]) => mockFetchTraders(...args),
  fetchTarkovSiteSearch: (...args: unknown[]) => mockFetchSiteSearch(...args),
}));

vi.mock("@/features/guides/tarkov/hooks/useTarkovGuestProgressImport", () => ({
  useTarkovGuestProgressImport: () => {},
}));

vi.mock("@/features/guides/tarkov/hooks/useTarkovPmcFaction", () => ({
  useTarkovPmcFaction: () => ({ faction: "usecs", setFaction: () => {} }),
}));

vi.mock("@/features/guides/tarkov/hooks/useTarkovLiveWatch", () => ({
  useTarkovLiveWatch: () => ({
    visible: false,
    shotPerm: "granted",
    logPerm: "granted",
    lastShotAt: null,
    lastLogAt: null,
    resume: async () => {},
  }),
}));

vi.mock("@/features/guides/tarkov/providers/tarkovLiveWatchContext", () => ({
  TarkovLiveWatchProvider: ({ children }: { children: unknown }) => children,
}));

vi.mock("@/features/guides/tarkov/providers/tarkovGoonTrackerLive", () => ({
  TarkovGoonTrackerProvider: ({ children }: { children: unknown }) => children,
}));

vi.mock("@/features/guides/tarkov/hooks/useTarkovGoonTracker", () => ({
  useTarkovGoonTracker: () => ({ reports: [] }),
}));

vi.mock("@/features/guides/tarkov/components/TarkovMeHeaderLink", () => ({
  TarkovMeHeaderLink: () => null,
}));

vi.mock("@/features/guides/tarkov/components/TarkovRaidRoomHeaderLink", () => ({
  TarkovRaidRoomHeaderLink: () => null,
}));

vi.mock("@/features/guides/tarkov/components/TarkovHomeToolRail", () => ({
  TarkovHomeToolRail: () => null,
}));

vi.mock("@/features/guides/tarkov/components/TarkovRaidPrepEntryModal", () => ({
  TarkovRaidPrepEntryModal: () => null,
}));

vi.mock("@/features/guides/tarkov/components/TarkovGoonTrackerBanner", () => ({
  TarkovGoonSightingHint: () => null,
}));

vi.mock("@/features/site/components/IcpBeianLink", () => ({
  IcpBeianFooter: () => null,
}));

vi.mock("@/features/guides/tarkov/components/TarkovItemCatalogPanel", () => ({
  TarkovItemBrowseLayout: ({ main }: { main: unknown }) => main,
  TarkovItemCatalogPanel: ({ page }: { page: { slug: string } }) =>
    h("div", { "data-testid": "catalog-stub" }, page.slug),
}));

vi.mock("@/features/guides/tarkov/components/TarkovItemsPageShell", () => ({
  TarkovItemsPageShell: ({ children }: { children: unknown }) => children,
}));

let latestLocation = { pathname: "", search: "", key: "" };
let latestNavigate: NavigateFunction | null = null;

function LocationProbe() {
  const loc = useLocation();
  const nav = useNavigate();
  latestLocation = { pathname: loc.pathname, search: loc.search, key: loc.key };
  latestNavigate = nav;
  return null;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 15));
  });
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function submitForm(input: HTMLInputElement) {
  const form = input.closest("form");
  if (!form) throw new Error("expected enclosing form");
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let qc: QueryClient;

beforeEach(() => {
  localStorage.clear();
  claimTarkovProgressOwner(localStorage, null, null);
  useAuthStore.setState({ user: null });
  mockFetchBosses.mockResolvedValue({ items: [] });
  mockFetchSiteSearch.mockResolvedValue({
    items: [],
    tasks: [],
    traders: [],
    bosses: [],
  });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  vi.clearAllMocks();
});

function renderRoutes(initialEntries: string[], collapsed = false) {
  const wrapperClass = collapsed ? "app-main--sider-collapsed" : "";
  act(() => {
    root.render(
      h(
        QueryClientProvider,
        { client: qc },
        h(
          TarkovGameModeContext.Provider,
          { value: { mode: "pvp", setMode: () => {} } },
          h(
            "div",
            { className: wrapperClass },
            h(
              MemoryRouter,
              { initialEntries },
              h(LocationProbe),
              h(
                Routes,
                null,
                h(Route, {
                  path: "/guides/tarkov",
                  element: h(TarkovGuideShell, { children: h(TarkovHomeView) }),
                }),
                h(Route, { path: "/guides/tarkov/items", element: h(TarkovItemsHubPage) }),
                h(Route, {
                  path: "/guides/tarkov/items/:typeSegment",
                  element: h(TarkovItemTypePage),
                }),
                h(Route, {
                  path: "/guides/tarkov/raid-prep",
                  element: h(TarkovGuideShell, {
                    children: h("input", { id: "raid-prep-search", "aria-label": "准备搜索" }),
                  }),
                }),
                h(Route, {
                  path: "/guides/tarkov/sample-page",
                  element: h(TarkovGuideShell, {
                    children: h("button", { type: "button", id: "trigger-btn" }, "触发"),
                  }),
                }),
              ),
            ),
          ),
        ),
      ),
    );
  });
}

describe("RF-148 unified search history policy", () => {
  it("pushes once from item page, replaces on home updates/clear, and preserves back/forward", async () => {
    renderRoutes(["/guides/tarkov/sample-page?stale=1"]);
    await flush();

    // Cross-page search from inner page pushes home URL without source params.
    const topInput = host.querySelector<HTMLInputElement>("header input");
    expect(topInput).toBeTruthy();
    act(() => {
      setInputValue(topInput!, "AK-74");
      submitForm(topInput!);
    });
    await flush();
    expect(latestLocation.pathname).toBe("/guides/tarkov");
    expect(latestLocation.search).toBe("?q=AK-74");

    // Second search via Hero input on home replaces instead of pushing a second home entry.
    const heroInput = host.querySelector<HTMLInputElement>('[data-tarkov-search-target="home"]');
    expect(heroInput).toBeTruthy();
    expect(heroInput!.value).toBe("AK-74");
    act(() => {
      setInputValue(heroInput!, "M4A1");
      submitForm(heroInput!);
    });
    await flush();
    expect(latestLocation.pathname).toBe("/guides/tarkov");
    expect(latestLocation.search).toBe("?q=M4A1");

    // Clear search on home replaces to bare home path.
    act(() => {
      setInputValue(heroInput!, "   ");
      submitForm(heroInput!);
    });
    await flush();
    expect(latestLocation.pathname).toBe("/guides/tarkov");
    expect(latestLocation.search).toBe("");

    // Single Back returns directly to the inner page (because same-page updates used replace).
    act(() => {
      latestNavigate?.(-1);
    });
    await flush();
    expect(latestLocation.pathname).toBe("/guides/tarkov/sample-page");
    expect(latestLocation.search).toBe("?stale=1");

    // Forward returns to the cleared home page.
    act(() => {
      latestNavigate?.(1);
    });
    await flush();
    expect(latestLocation.pathname).toBe("/guides/tarkov");
    expect(latestLocation.search).toBe("");
  });
});

describe("RF-149 legacy items hub redirect (MemoryRouter)", () => {
  it("normalizes legacy leaf tab with Chinese/special chars into single ? URL", async () => {
    const raw = "/guides/tarkov/items?tab=helmets&page=2&q=" + encodeURIComponent("头盔 A+B&C=1");
    renderRoutes([raw]);
    await flush();

    expect(latestLocation.pathname).toBe("/guides/tarkov/items/gear");
    expect(latestLocation.search.match(/\?/g)?.length ?? 0).toBe(1);
    const params = new URLSearchParams(latestLocation.search);
    expect(params.get("tab")).toBeNull();
    expect(params.get("child")).toBe(itemPageBySlug("helmets")?.categoryIds[0] ?? null);
    expect(params.get("page")).toBe("2");
    expect(params.get("q")).toBe("头盔 A+B&C=1");
  });

  it("lets explicit child win and deduplicates repeated child params", async () => {
    renderRoutes(["/guides/tarkov/items?tab=helmets&child=first&child=second&page=3"]);
    await flush();

    expect(latestLocation.pathname).toBe("/guides/tarkov/items/gear");
    expect(latestLocation.search.match(/\?/g)?.length ?? 0).toBe(1);
    const params = new URLSearchParams(latestLocation.search);
    expect(params.getAll("child")).toEqual(["first"]);
    expect(params.get("page")).toBe("3");
  });

  it("redirects leaf route slug via TarkovItemTypePage without double ?", async () => {
    renderRoutes(["/guides/tarkov/items/helmets?child=&page=4&q=%E5%A4%B4%E7%9B%94"]);
    await flush();

    expect(latestLocation.pathname).toBe("/guides/tarkov/items/gear");
    expect(latestLocation.search.match(/\?/g)?.length ?? 0).toBe(1);
    const params = new URLSearchParams(latestLocation.search);
    expect(params.get("child")).toBe(itemPageBySlug("helmets")?.categoryIds[0] ?? null);
    expect(params.get("page")).toBe("4");
    expect(params.get("q")).toBe("头盔");
  });
});

describe("RF-151 '/' shortcut visibility & focus restore", () => {
  it("focuses visible topbar search when expanded and restores focus on Escape", async () => {
    renderRoutes(["/guides/tarkov/sample-page"], false);
    await flush();

    const btn = host.querySelector<HTMLButtonElement>("#trigger-btn")!;
    const topInput = host.querySelector<HTMLInputElement>("header input")!;
    btn.focus();
    expect(document.activeElement).toBe(btn);

    const slash = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(slash);
    });
    expect(slash.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(topInput);

    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(esc);
    });
    expect(esc.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(btn);
  });

  it("does NOT consume '/' when sidebar is collapsed and no visible search exists", async () => {
    renderRoutes(["/guides/tarkov/sample-page"], true);
    await flush();

    const btn = host.querySelector<HTMLButtonElement>("#trigger-btn")!;
    btn.focus();
    const slash = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(slash);
    });
    expect(slash.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(btn);
  });

  it("focuses visible home hero search fallback when sidebar is collapsed on home page", async () => {
    renderRoutes(["/guides/tarkov"], true);
    await flush();

    const heroInput = host.querySelector<HTMLInputElement>('[data-tarkov-search-target="home"]')!;
    const slash = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(slash);
    });
    expect(slash.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(heroInput);
  });

  it("prioritizes #raid-prep-search and ignores editable controls and open dialogs", async () => {
    renderRoutes(["/guides/tarkov/raid-prep"], false);
    await flush();

    const dock = host.querySelector<HTMLInputElement>("#raid-prep-search")!;
    const slash = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(slash);
    });
    expect(slash.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(dock);

    // Typing '/' inside input is never consumed.
    const innerSlash = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
    act(() => {
      dock.dispatchEvent(innerSlash);
    });
    expect(innerSlash.defaultPrevented).toBe(false);

    // Open modal dialog prevents stealing focus.
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.appendChild(dialog);
    const btn = document.createElement("button");
    dialog.appendChild(btn);
    btn.focus();
    const modalSlash = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(modalSlash);
    });
    expect(modalSlash.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(btn);
    dialog.remove();
  });
});
