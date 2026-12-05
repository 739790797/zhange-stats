import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { tarkovGoonsWsUrl, type TarkovGoonTracker } from "@/features/guides/tarkov/api/guidesApi";
import { useAuthStore } from "@/features/auth/model/authStore";
import {
  TarkovGoonTrackerLiveContext,
  goonWsCloseIsTerminal,
  goonWsRetryDelayMs,
  goonsQueryKey,
} from "@/features/guides/tarkov/providers/tarkovGoonTrackerLiveShared";

type WsBundle = {
  event?: string;
  pvp?: TarkovGoonTracker;
  pve?: TarkovGoonTracker;
};

function applyBundle(queryClient: ReturnType<typeof useQueryClient>, payload: WsBundle) {
  if (payload.pvp) {
    queryClient.setQueryData(goonsQueryKey("pvp"), payload.pvp);
  }
  if (payload.pve) {
    queryClient.setQueryData(goonsQueryKey("pve"), payload.pve);
  }
}

export function TarkovGoonTrackerProvider({ children }: { children: ReactNode }) {
  const token = Boolean(useAuthStore((s) => s.user));
  const queryClient = useQueryClient();
  const [live, setLive] = useState(false);

  useEffect(() => {
    if (!token) {
      setLive(false);
      return undefined;
    }
    let stopped = false;
    let retry = 0;
    let ws: WebSocket | null = null;
    let ping = 0;
    let retryTimer = 0;

    const connect = () => {
      if (stopped) return;
      ws = new WebSocket(tarkovGoonsWsUrl());
      ws.onopen = () => {
        ws?.send(JSON.stringify({ event: "auth" }));
      };
      ws.onmessage = (event) => {
        let payload: WsBundle;
        try {
          payload = JSON.parse(String(event.data || ""));
        } catch {
          return;
        }
        if (payload.event === "pong") return;
        if (payload.event === "goons" || payload.pvp || payload.pve) {
          retry = 0;
          setLive(true);
          applyBundle(queryClient, payload);
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: "ping" }));
          }
        }
      };
      ws.onclose = (event) => {
        setLive(false);
        if (stopped) return;
        if (goonWsCloseIsTerminal(event.code)) return;
        const wait = goonWsRetryDelayMs(retry);
        retry += 1;
        retryTimer = window.setTimeout(connect, wait);
      };
      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();
    ping = window.setInterval(() => {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ event: "ping" }));
      }
    }, 20_000);

    return () => {
      stopped = true;
      window.clearTimeout(retryTimer);
      window.clearInterval(ping);
      ws?.close();
    };
  }, [queryClient, token]);

  const value = useMemo(() => ({ live }), [live]);
  return (
    <TarkovGoonTrackerLiveContext.Provider value={value}>
      {children}
    </TarkovGoonTrackerLiveContext.Provider>
  );
}
