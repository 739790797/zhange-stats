import { createContext } from "react";

export type GoonLiveValue = {
  live: boolean;
};

export const TarkovGoonTrackerLiveContext = createContext<GoonLiveValue>({
  live: false,
});

export function goonsQueryKey(mode: string) {
  return ["guides-tarkov-goons", mode] as const;
}

/** 服务端终态关闭码：重连只会被同样拒绝，直接停掉自动重连。 */
export function goonWsCloseIsTerminal(code: number): boolean {
  return code === 4401 || code === 4403 || code === 4404 || code === 4429 || code === 1009;
}

/** 指数退避（上限 30 秒，±25% 抖动），避免服务重启或限流时所有客户端同时重连。 */
export function goonWsRetryDelayMs(attempt: number, random: () => number = Math.random): number {
  const n = Number.isFinite(attempt) ? Math.max(0, Math.trunc(attempt)) : 0;
  const base = Math.min(30_000, 1000 * 2 ** n);
  const roll = Math.min(1, Math.max(0, random()));
  return Math.round(base * (0.75 + roll * 0.5));
}
