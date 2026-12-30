import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { tarkovGoonsWsUrl, type TarkovGoonTracker } from "@/features/guides/tarkov/api/guidesApi";
import { useAuthStore } from "@/features/auth/model/authStore";
import {
  GOON_WS_PING_INTERVAL_MS,
  GOON_WS_RESUME_PROBE_TIMEOUT_MS,
  GOON_WS_SILENCE_TIMEOUT_MS,
  TarkovGoonTrackerLiveContext,
  applyGoonStatus,
  goonWsCloseIsTerminal,
  goonWsRetryDelayMs,
  goonsQueryKey,
} from "@/features/guides/tarkov/providers/tarkovGoonTrackerLiveShared";

type WsBundle = {
  event?: string;
  epoch?: string;
  revisions?: { pvp?: number; pve?: number };
  pvp?: TarkovGoonTracker;
  pve?: TarkovGoonTracker;
};

function applyBundle(
  queryClient: ReturnType<typeof useQueryClient>,
  payload: WsBundle,
  cancelInFlight: boolean,
) {
  const epoch = typeof payload.epoch === "string" && payload.epoch ? payload.epoch : undefined;
  const modes: Array<["pvp" | "pve", TarkovGoonTracker | undefined]> = [
    ["pvp", payload.pvp],
    ["pve", payload.pve],
  ];
  for (const [mode, item] of modes) {
    if (!item) continue;
    if (cancelInFlight) {
      void queryClient.cancelQueries({ queryKey: goonsQueryKey(mode), exact: true });
    }
    const rev = payload.revisions?.[mode];
    applyGoonStatus(queryClient, mode, item, {
      source: "ws",
      epoch,
      rev: typeof rev === "number" ? rev : undefined,
    });
  }
}

function detachSocket(socket: WebSocket | null) {
  if (!socket) return;
  socket.onopen = null;
  socket.onmessage = null;
  socket.onclose = null;
  socket.onerror = null;
}

export function TarkovGoonTrackerProvider({ children }: { children: ReactNode }) {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const queryClient = useQueryClient();
  const [live, setLive] = useState(false);

  useEffect(() => {
    if (userId === null) {
      setLive(false);
      return undefined;
    }
    let stopped = false;
    let terminalClosed = false;
    let retry = 0;
    let ws: WebSocket | null = null;
    let ping = 0;
    let retryTimer = 0;
    let resumeProbeTimer = 0;
    let lastValidAt = 0;
    let visibleActiveSinceMs = Date.now();
    let seenSnapshotForSocket = false;

    const clearResumeProbe = () => {
      if (resumeProbeTimer) {
        window.clearTimeout(resumeProbeTimer);
        resumeProbeTimer = 0;
      }
    };

    const scheduleReconnect = () => {
      if (stopped || terminalClosed) return;
      window.clearTimeout(retryTimer);
      const wait = goonWsRetryDelayMs(retry);
      retry += 1;
      retryTimer = window.setTimeout(connect, wait);
    };

    const forceReconnect = (socket: WebSocket) => {
      if (stopped || socket !== ws) return;
      clearResumeProbe();
      detachSocket(socket);
      ws = null;
      setLive(false);
      try {
        socket.close();
      } catch {
        // ignore close error on broken socket
      }
      scheduleReconnect();
    };

    const safeSend = (socket: WebSocket, payload: object) => {
      if (socket.readyState !== WebSocket.OPEN) return false;
      try {
        socket.send(JSON.stringify(payload));
        return true;
      } catch {
        forceReconnect(socket);
        return false;
      }
    };

    const connect = () => {
      if (stopped || terminalClosed) return;
      window.clearTimeout(retryTimer);
      retryTimer = 0;
      clearResumeProbe();
      if (ws) {
        const old = ws;
        detachSocket(old);
        ws = null;
        try {
          old.close();
        } catch {
          // ignore close error
        }
      }

      lastValidAt = 0;
      visibleActiveSinceMs = Date.now();
      seenSnapshotForSocket = false;
      const socket = new WebSocket(tarkovGoonsWsUrl());
      ws = socket;

      socket.onopen = () => {
        if (stopped || socket !== ws) return;
        safeSend(socket, { event: "auth" });
      };
      socket.onmessage = (event) => {
        if (stopped || socket !== ws) return;
        let payload: WsBundle;
        try {
          payload = JSON.parse(String(event.data || ""));
        } catch {
          return;
        }
        if (payload.event === "pong") {
          lastValidAt = Date.now();
          clearResumeProbe();
          return;
        }
        if (payload.event === "goons" || payload.pvp || payload.pve) {
          lastValidAt = Date.now();
          clearResumeProbe();
          retry = 0;
          setLive(true);
          const isFirstSnapshot = !seenSnapshotForSocket;
          seenSnapshotForSocket = true;
          applyBundle(queryClient, payload, isFirstSnapshot);
          safeSend(socket, { event: "ping" });
        }
      };
      socket.onclose = (event) => {
        if (stopped || socket !== ws) return;
        clearResumeProbe();
        detachSocket(socket);
        ws = null;
        setLive(false);
        if (goonWsCloseIsTerminal(event.code)) {
          terminalClosed = true;
          return;
        }
        scheduleReconnect();
      };
      socket.onerror = () => {
        if (stopped || socket !== ws) return;
        socket.close();
      };
    };

    const handleVisibilityChange = () => {
      if (stopped || terminalClosed) return;
      if (document.visibilityState === "hidden") {
        clearResumeProbe();
        return;
      }
      // 回到前台：不立即判死（避免后台节流误判），先发一次 ping 探活，超时再重连。
      visibleActiveSinceMs = Date.now();
      const socket = ws;
      if (!socket) {
        if (!retryTimer) scheduleReconnect();
        return;
      }
      if (socket.readyState === WebSocket.OPEN) {
        const idleMs = Date.now() - lastValidAt;
        if (lastValidAt === 0 || idleMs >= GOON_WS_PING_INTERVAL_MS) {
          clearResumeProbe();
          if (safeSend(socket, { event: "ping" })) {
            resumeProbeTimer = window.setTimeout(() => {
              resumeProbeTimer = 0;
              forceReconnect(socket);
            }, GOON_WS_RESUME_PROBE_TIMEOUT_MS);
          }
        }
      }
    };

    connect();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    ping = window.setInterval(() => {
      if (stopped || terminalClosed) return;
      const socket = ws;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      if (document.visibilityState === "hidden") {
        return;
      }
      const effectiveRef = Math.max(lastValidAt, visibleActiveSinceMs);
      if (Date.now() - effectiveRef >= GOON_WS_SILENCE_TIMEOUT_MS) {
        forceReconnect(socket);
        return;
      }
      safeSend(socket, { event: "ping" });
    }, GOON_WS_PING_INTERVAL_MS);

    return () => {
      stopped = true;
      clearResumeProbe();
      window.clearTimeout(retryTimer);
      window.clearInterval(ping);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      const socket = ws;
      ws = null;
      detachSocket(socket);
      try {
        socket?.close();
      } catch {
        // ignore close error on teardown
      }
      setLive(false);
    };
  }, [queryClient, userId]);

  const value = useMemo(() => ({ live }), [live]);
  return (
    <TarkovGoonTrackerLiveContext.Provider value={value}>
      {children}
    </TarkovGoonTrackerLiveContext.Provider>
  );
}
