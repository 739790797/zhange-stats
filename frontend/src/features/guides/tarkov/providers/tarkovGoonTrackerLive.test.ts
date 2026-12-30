/** @vitest-environment jsdom */
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import { useTarkovGoonTracker } from "../hooks/useTarkovGoonTracker";
import { TarkovGoonTrackerProvider } from "./tarkovGoonTrackerLive";
import {
  goonWsCloseIsTerminal,
  goonWsRetryDelayMs,
  goonsQueryKey,
} from "./tarkovGoonTrackerLiveShared";
import * as guidesApi from "../api/guidesApi";

type FakeSocket = {
  readyState: number;
  sent: string[];
  closedCount: number;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: (() => void) | null;
  send: (data: string) => void;
  close: () => void;
};

describe("TarkovGoonTrackerProvider ws lifecycle", () => {
  const originalWebSocket = globalThis.WebSocket;
  let sockets: FakeSocket[] = [];
  let activeRoots: ReturnType<typeof createRoot>[] = [];

  const mount = (node: ReturnType<typeof createElement>) => {
    const host = document.createElement("div");
    const root = createRoot(host);
    activeRoots.push(root);
    act(() => {
      root.render(node);
    });
    return { host, root };
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    sockets = [];
    activeRoots = [];
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    class MockWebSocket {
      static OPEN = 1;
      static CLOSED = 3;
      readyState = 1;
      sent: string[] = [];
      closedCount = 0;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number }) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(_url: string) {
        sockets.push(this);
      }
      send(data: string) {
        this.sent.push(data);
      }
      close() {
        this.readyState = 3;
        this.closedCount += 1;
      }
    }
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    useAuthStore.setState({
      user: {
        id: 1,
        username: "tester",
        display_name: "Tester",
        email: "tester@example.com",
        email_verified: true,
        role: "member",
        is_admin: false,
        avatar_url: "",
        created_at: "2026-01-01T00:00:00Z",
      },
    });
  });

  afterEach(() => {
    for (const root of activeRoots) {
      act(() => {
        root.unmount();
      });
    }
    activeRoots = [];
    globalThis.WebSocket = originalWebSocket;
    useAuthStore.setState({ user: null });
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("classifies terminal close codes and computes jittered exponential backoff", () => {
    for (const code of [4401, 4403, 4404, 4429, 1009]) {
      expect(goonWsCloseIsTerminal(code)).toBe(true);
    }
    for (const code of [1000, 1001, 1006, 1011, 1012]) {
      expect(goonWsCloseIsTerminal(code)).toBe(false);
    }
    expect(goonWsRetryDelayMs(0, () => 0.5)).toBe(1000);
    expect(goonWsRetryDelayMs(0, () => 0)).toBe(750);
    expect(goonWsRetryDelayMs(0, () => 1)).toBe(1250);
    expect(goonWsRetryDelayMs(10, () => 0.5)).toBe(30_000);
  });

  it("stops reconnecting on terminal close code 4401 and does not reset retry on bare onopen", () => {
    const queryClient = new QueryClient();
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(TarkovGoonTrackerProvider, null, createElement("span", null, "ok")),
        ),
      );
    });

    expect(sockets.length).toBe(1);
    act(() => {
      sockets[0]!.onopen?.();
      sockets[0]!.onclose?.({ code: 4401 });
    });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(sockets.length).toBe(1);

    act(() => {
      root.unmount();
    });
  });

  it("escalates backoff when socket opens then closes before authentication succeeds", () => {
    const queryClient = new QueryClient();
    const host = document.createElement("div");
    const root = createRoot(host);
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    act(() => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(TarkovGoonTrackerProvider, null, createElement("span", null, "ok")),
        ),
      );
    });

    expect(sockets.length).toBe(1);
    // Open succeeds, then closes with 1006 without receiving an authenticated goons frame.
    act(() => {
      sockets[0]!.onopen?.();
      sockets[0]!.onclose?.({ code: 1006 });
    });
    // attempt 0 -> 1000ms
    act(() => {
      vi.advanceTimersByTime(999);
    });
    expect(sockets.length).toBe(1);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(sockets.length).toBe(2);

    // Second open also closes before auth frame -> attempt 1 must be 2000ms (not reset to 1000ms).
    act(() => {
      sockets[1]!.onopen?.();
      sockets[1]!.onclose?.({ code: 1006 });
    });
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(sockets.length).toBe(2);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(sockets.length).toBe(3);

    act(() => {
      root.unmount();
    });
    vi.restoreAllMocks();
  });

  it("RF-124: ignores older WS snapshot, cold-start empty overwrite, and stale REST response", async () => {
    const queryClient = new QueryClient();
    const makeStatus = (
      mode: "pvp" | "pve",
      map_slug: string,
      seen_at: string | null,
      report_id = "goon-1",
    ) => ({
      game_mode: mode,
      map_slug,
      map_name: map_slug,
      seen_at,
      report_id,
      source: "tarkov-stammtisch",
      source_status: "ok" as const,
      stale: false,
      future_skew: false,
    });

    let resolveRest: ((val: ReturnType<typeof makeStatus>) => void) | null = null;
    vi.spyOn(guidesApi, "fetchTarkovGoons").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRest = resolve;
        }),
    );

    function Consumer() {
      const { status, live } = useTarkovGoonTracker();
      return createElement("div", { "data-live": String(live) }, status?.map_slug || "empty");
    }

    const { root } = mount(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(TarkovGoonTrackerProvider, null, createElement(Consumer)),
      ),
    );
    void root;

    // WS pushes newer pvp status while REST request is still in flight.
    act(() => {
      sockets[0]!.onopen?.();
      sockets[0]!.onmessage?.({
        data: JSON.stringify({
          event: "goons",
          epoch: "e1",
          revisions: { pvp: 2, pve: 1 },
          pvp: makeStatus("pvp", "customs", "2026-09-01T06:10:00.500Z", "goon-new"),
          pve: makeStatus("pve", "woods", "2026-09-01T06:05:00Z", "goon-pve"),
        }),
      });
    });

    expect(
      queryClient.getQueryData<ReturnType<typeof makeStatus>>(goonsQueryKey("pvp"))?.map_slug,
    ).toBe("customs");

    // Older WS snapshot (same second, earlier ms) must NOT overwrite customs.
    act(() => {
      sockets[0]!.onmessage?.({
        data: JSON.stringify({
          event: "goons",
          epoch: "e1",
          revisions: { pvp: 1, pve: 1 },
          pvp: makeStatus("pvp", "woods", "2026-09-01T06:10:00.100Z", "goon-old"),
        }),
      });
    });
    expect(
      queryClient.getQueryData<ReturnType<typeof makeStatus>>(goonsQueryKey("pvp"))?.map_slug,
    ).toBe("customs");

    // Cold-start empty WS snapshot must NOT erase known sighting.
    act(() => {
      sockets[0]!.onmessage?.({
        data: JSON.stringify({
          event: "goons",
          epoch: "e2",
          revisions: { pvp: 0, pve: 0 },
          pvp: makeStatus("pvp", "", null, ""),
        }),
      });
    });
    expect(
      queryClient.getQueryData<ReturnType<typeof makeStatus>>(goonsQueryKey("pvp"))?.map_slug,
    ).toBe("customs");

    // Late REST response started before WS snapshot must NOT overwrite customs.
    await act(async () => {
      resolveRest?.(makeStatus("pvp", "shoreline", "2026-09-01T06:01:00Z", "goon-stale"));
      await Promise.resolve();
    });
    expect(
      queryClient.getQueryData<ReturnType<typeof makeStatus>>(goonsQueryKey("pvp"))?.map_slug,
    ).toBe("customs");

    // Same-timestamp higher revision in same epoch MUST update (correction).
    act(() => {
      sockets[0]!.onmessage?.({
        data: JSON.stringify({
          event: "goons",
          epoch: "e1",
          revisions: { pvp: 3, pve: 1 },
          pvp: makeStatus("pvp", "lighthouse", "2026-09-01T06:10:00.500Z", "goon-corr"),
        }),
      });
    });
    expect(
      queryClient.getQueryData<ReturnType<typeof makeStatus>>(goonsQueryKey("pvp"))?.map_slug,
    ).toBe("lighthouse");

    // Opposite-order older revision at same timestamp in same epoch must NOT revert.
    act(() => {
      sockets[0]!.onmessage?.({
        data: JSON.stringify({
          event: "goons",
          epoch: "e1",
          revisions: { pvp: 2, pve: 1 },
          pvp: makeStatus("pvp", "customs", "2026-09-01T06:10:00.500Z", "goon-new"),
        }),
      });
    });
    expect(
      queryClient.getQueryData<ReturnType<typeof makeStatus>>(goonsQueryKey("pvp"))?.map_slug,
    ).toBe("lighthouse");

    // Server restart (new epoch) with same-timestamp correction MUST be accepted even with lower rev.
    act(() => {
      sockets[0]!.onmessage?.({
        data: JSON.stringify({
          event: "goons",
          epoch: "e3",
          revisions: { pvp: 1, pve: 1 },
          pvp: makeStatus("pvp", "shoreline", "2026-09-01T06:10:00.500Z", "goon-restart"),
        }),
      });
    });
    expect(
      queryClient.getQueryData<ReturnType<typeof makeStatus>>(goonsQueryKey("pvp"))?.map_slug,
    ).toBe("shoreline");
  });

  it("RF-125: detects silent OPEN connection on missing pong, keeps alive on pong, probes on wake, and isolates old sockets", () => {
    const queryClient = new QueryClient();
    vi.spyOn(Math, "random").mockReturnValue(0.5);

    const liveStates: string[] = [];
    function LiveBadge() {
      const { live } = useTarkovGoonTracker();
      liveStates.push(String(live));
      return createElement("span", { "data-testid": "live" }, String(live));
    }

    const { host } = mount(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(TarkovGoonTrackerProvider, null, createElement(LiveBadge)),
      ),
    );

    const first = sockets[0]!;
    act(() => {
      first.onopen?.();
      first.onmessage?.({
        data: JSON.stringify({
          event: "goons",
          pvp: {
            game_mode: "pvp",
            map_slug: "customs",
            map_name: "海关",
            seen_at: "2026-09-01T06:00:00Z",
            report_id: "goon-1",
            source: "tarkov-stammtisch",
          },
        }),
      });
    });
    expect(host.textContent).toBe("true");

    // No business updates for 60s, but pongs keep arriving -> stay live on socket 0.
    for (let i = 0; i < 3; i += 1) {
      act(() => {
        vi.advanceTimersByTime(20_000);
        first.onmessage?.({ data: JSON.stringify({ event: "pong" }) });
      });
    }
    expect(sockets.length).toBe(1);
    expect(host.textContent).toBe("true");

    // Now drop all pongs while tab is visible -> silent detection must close and reconnect.
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(first.closedCount).toBe(1);
    expect(host.textContent).toBe("false");
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(sockets.length).toBe(2);

    const second = sockets[1]!;
    act(() => {
      second.onopen?.();
      second.onmessage?.({
        data: JSON.stringify({
          event: "goons",
          pvp: {
            game_mode: "pvp",
            map_slug: "woods",
            map_name: "森林",
            seen_at: "2026-09-01T06:02:00Z",
            report_id: "goon-2",
            source: "tarkov-stammtisch",
          },
        }),
      });
    });
    expect(host.textContent).toBe("true");

    // Delayed close/error from old socket 0 must NOT affect socket 1.
    act(() => {
      first.onclose?.({ code: 1006 });
      first.onerror?.();
    });
    expect(host.textContent).toBe("true");
    expect(second.closedCount).toBe(0);

    // Background tab throttling: hidden for 5 minutes must NOT close immediately on return.
    act(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(300_000);
    });
    expect(second.closedCount).toBe(0);
    expect(host.textContent).toBe("true");

    // Returning to foreground triggers a ping probe; if no pong arrives within timeout, reconnects.
    act(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(second.closedCount).toBe(0);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(second.closedCount).toBe(1);
    expect(host.textContent).toBe("false");

    // Account switch (id 1 -> 2) must close old socket and open a fresh socket.
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(sockets.length).toBe(3);
    const third = sockets[2]!;
    act(() => {
      useAuthStore.setState({
        user: {
          ...useAuthStore.getState().user!,
          id: 2,
          username: "other-user",
        },
      });
    });
    expect(third.closedCount).toBe(1);
    expect(sockets.length).toBe(4);

    // Terminal close on account 2 must stay stopped even across visibilitychange.
    const fourth = sockets[3]!;
    act(() => {
      fourth.onopen?.();
      fourth.onclose?.({ code: 4403 });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(60_000);
    });
    expect(sockets.length).toBe(4);
  });
});
