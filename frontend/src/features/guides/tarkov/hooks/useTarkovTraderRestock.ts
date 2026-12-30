import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  fetchTarkovTraderRestock,
  type TarkovTraderRestock,
} from "@/features/guides/tarkov/api/guidesApi";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";

const EXPIRED_REFETCH_DELAY_MS = 4_000;

export function useTarkovTraderRestock(opts: { enabled?: boolean } = {}) {
  const { enabled = true } = opts;
  const gameMode = useTarkovGameMode();
  return useQuery<TarkovTraderRestock>({
    queryKey: ["guides-tarkov-trader-restock", gameMode],
    queryFn: ({ signal }) => fetchTarkovTraderRestock({ signal }),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
}

/**
 * 某个或某些商人补货时间归零后，短暂延迟平滑重新拉取最新时间戳。
 * 按 (mode, expiredSignature) 去重，防止归零瞬间反复请求。
 */
export function useRestockExpiryRefetch(
  gameMode: string,
  items: readonly { slug: string; reset_time?: string }[] | undefined,
  nowMs: number,
  refetch: () => unknown,
  enabled = true,
) {
  const lastFiredRef = useRef<string>("");
  const timerRef = useRef<number | null>(null);

  const expiredSig = (items ?? [])
    .filter((item) => {
      const t = Date.parse(item.reset_time || "");
      return Number.isFinite(t) && t <= nowMs;
    })
    .map((item) => `${item.slug}@${item.reset_time}`)
    .sort()
    .join("|");

  const fullKey = expiredSig ? `${gameMode}:${expiredSig}` : "";

  useEffect(() => {
    if (!enabled || !fullKey) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      return undefined;
    }
    if (lastFiredRef.current === fullKey) {
      return undefined;
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      lastFiredRef.current = fullKey;
      void refetch();
    }, EXPIRED_REFETCH_DELAY_MS);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [enabled, fullKey, refetch]);
}
