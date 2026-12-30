// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TarkovGoonRoomNotice,
  TarkovGoonSightingHint,
} from "@/features/guides/tarkov/components/TarkovGoonTrackerBanner";
import { GOON_ACTIVE_TTL_SEC } from "@/features/guides/tarkov/model/tarkovGoonTracker";
import { goonsQueryKey } from "@/features/guides/tarkov/providers/tarkovGoonTrackerLiveShared";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(element: ReturnType<typeof createElement>, queryClient: QueryClient) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(createElement(QueryClientProvider, { client: queryClient }, element));
  });
  return { container, root };
}

describe("TarkovGoonTrackerBanner", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-30T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("renders active, stale, and future-skewed sightings distinctly as history", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(goonsQueryKey("pvp"), {
      game_mode: "pvp",
      map_slug: "woods",
      map_name: "森林",
      map_english: "Woods",
      seen_at: "2026-12-30T11:50:00Z",
      report_id: "goon-1",
      source: "tarkov-stammtisch",
      source_url: "",
    });
    const activeView = mount(createElement(TarkovGoonSightingHint, { mapId: "woods" }), qc);
    expect(activeView.container.textContent).toBe("三狗出没（10分钟前上报）");
    expect(activeView.container.querySelector("[data-goon-freshness='active']")).not.toBeNull();
    act(() => activeView.root.unmount());

    const staleQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    staleQc.setQueryData(goonsQueryKey("pvp"), {
      game_mode: "pvp",
      map_slug: "woods",
      map_name: "森林",
      map_english: "Woods",
      seen_at: new Date(Date.now() - (GOON_ACTIVE_TTL_SEC + 1) * 1000).toISOString(),
      report_id: "goon-2",
      source: "tarkov-stammtisch",
      source_url: "",
    });
    const staleView = mount(createElement(TarkovGoonRoomNotice, { mapId: "woods" }), staleQc);
    expect(staleView.container.textContent).toContain("三狗历史（3小时前上报，已过期）");
    expect(staleView.container.querySelector("[data-goon-freshness='stale']")).not.toBeNull();
    act(() => staleView.root.unmount());

    const skewQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    skewQc.setQueryData(goonsQueryKey("pvp"), {
      game_mode: "pvp",
      map_slug: "woods",
      map_name: "森林",
      map_english: "Woods",
      seen_at: new Date(Date.now() + 301 * 1000).toISOString(),
      report_id: "goon-3",
      source: "tarkov-stammtisch",
      source_url: "",
    });
    const skewView = mount(
      createElement(TarkovGoonSightingHint, { mapId: "woods", variant: "tile" }),
      skewQc,
    );
    expect(skewView.container.textContent).toBe("三狗时间异常");
    expect(skewView.container.querySelector("[data-goon-freshness='future_skew']")).not.toBeNull();
    act(() => skewView.root.unmount());
  });

  it("immediately refreshes clock when sighting reactivates after being inactive", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(goonsQueryKey("pvp"), {
      game_mode: "pvp",
      map_slug: "customs",
      map_name: "海关",
      map_english: "Customs",
      seen_at: "2026-12-30T11:55:00Z",
      report_id: "goon-a",
      source: "tarkov-stammtisch",
      source_url: "",
    });

    const view = mount(createElement(TarkovGoonSightingHint, { mapId: "woods" }), qc);
    expect(view.container.textContent).toBe("");

    // Advance system time by 20 minutes while inactive, then reactivate on woods.
    vi.setSystemTime(new Date("2026-12-30T12:20:00Z"));
    act(() => {
      qc.setQueryData(goonsQueryKey("pvp"), {
        game_mode: "pvp",
        map_slug: "woods",
        map_name: "森林",
        map_english: "Woods",
        seen_at: "2026-12-30T12:15:00Z",
        report_id: "goon-b",
        source: "tarkov-stammtisch",
        source_url: "",
      });
      vi.advanceTimersByTime(0);
    });

    // Must immediately show 5分钟前 (not 刚刚 from stale mount time).
    expect(view.container.textContent).toBe("三狗出没（5分钟前上报）");
    act(() => view.root.unmount());
  });
});
