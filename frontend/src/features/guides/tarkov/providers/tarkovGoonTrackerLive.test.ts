/** @vitest-environment jsdom */
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import { TarkovGoonTrackerProvider } from "./tarkovGoonTrackerLive";
import { goonWsCloseIsTerminal, goonWsRetryDelayMs } from "./tarkovGoonTrackerLiveShared";

type FakeSocket = {
  readyState: number;
  sent: string[];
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

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    sockets = [];
    class MockWebSocket {
      static OPEN = 1;
      static CLOSED = 3;
      readyState = 1;
      sent: string[] = [];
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
    globalThis.WebSocket = originalWebSocket;
    useAuthStore.setState({ user: null });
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
});
