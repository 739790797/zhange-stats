import { createContext } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { TarkovGoonTracker } from "@/features/guides/tarkov/api/guidesApi";

export type GoonLiveValue = {
  live: boolean;
};

export const TarkovGoonTrackerLiveContext = createContext<GoonLiveValue>({
  live: false,
});

export const GOON_WS_PING_INTERVAL_MS = 20_000;
export const GOON_WS_SILENCE_TIMEOUT_MS = 45_000;
export const GOON_WS_RESUME_PROBE_TIMEOUT_MS = 10_000;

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

export type GoonSnapshotMeta = {
  source: "ws" | "rest";
  epoch?: string;
  rev?: number;
  startGen?: number;
};

type ModeAcceptanceState = {
  generation: number;
  epoch?: string;
  rev?: number;
};

const clientStateMap = new WeakMap<QueryClient, Map<string, ModeAcceptanceState>>();

function getModeState(queryClient: QueryClient, mode: string): ModeAcceptanceState {
  let modes = clientStateMap.get(queryClient);
  if (!modes) {
    modes = new Map<string, ModeAcceptanceState>();
    clientStateMap.set(queryClient, modes);
  }
  let state = modes.get(mode);
  if (!state) {
    state = { generation: 0 };
    modes.set(mode, state);
  }
  return state;
}

export function getGoonSnapshotGeneration(queryClient: QueryClient, mode: string): number {
  return getModeState(queryClient, mode).generation;
}

/** 解析 ISO 时间戳为可精确到微秒的 BigInt，避免 `.500Z` 与 `Z` 字典序错乱。 */
function parseIsoMicros(raw: string | null | undefined): bigint | null {
  const text = String(raw || "").trim();
  if (!text) return null;
  const match = text.match(
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|z|[+-]\d{2}:\d{2})?$/,
  );
  if (!match) return null;
  const baseIso = `${match[1]}${match[3] ? match[3].replace("z", "Z") : "Z"}`;
  const ms = Date.parse(baseIso);
  if (!Number.isFinite(ms)) return null;
  const fracRaw = (match[2] || "").slice(0, 6).padEnd(6, "0");
  return BigInt(Math.trunc(ms / 1000)) * 1_000_000n + BigInt(fracRaw || "0");
}

function sameContent(a: TarkovGoonTracker, b: TarkovGoonTracker): boolean {
  return (
    (a.map_slug || "") === (b.map_slug || "") &&
    (a.report_id || "") === (b.report_id || "") &&
    (a.seen_at || "") === (b.seen_at || "")
  );
}

/**
 * 统一接收判定：防止 REST/WS 乱序回退与冷启动空快照覆盖，同时允许同时间更正、
 * 带更新时间戳的清空以及服务端重启（epoch 变更）后的新快照。
 */
export function shouldAcceptGoonStatus(
  current: TarkovGoonTracker | undefined,
  incoming: TarkovGoonTracker,
  state: ModeAcceptanceState,
  meta: GoonSnapshotMeta,
): boolean {
  if (!current) return true;

  const incomingHasMap = Boolean(incoming.map_slug);
  const currentHasMap = Boolean(current.map_slug);
  const incomingTime = parseIsoMicros(incoming.seen_at);
  const currentTime = parseIsoMicros(current.seen_at);

  if (!incomingHasMap) {
    if (!currentHasMap) {
      return !sameContent(current, incoming);
    }
    // 仅允许携带严格更新时间戳的清空操作，忽略冷启动/空快照覆盖。
    return incomingTime !== null && currentTime !== null && incomingTime > currentTime;
  }

  if (!currentHasMap) {
    return true;
  }

  if (incomingTime !== null && currentTime !== null) {
    if (incomingTime > currentTime) return true;
    if (incomingTime < currentTime) return false;
  }

  // 同时间戳（或任一缺失可解析时间）处理。
  if (sameContent(current, incoming)) {
    return false;
  }

  // REST 请求启动后已有更新的 WS 快照落库，拒绝同时间陈旧 REST 覆盖。
  if (
    meta.source === "rest" &&
    typeof meta.startGen === "number" &&
    meta.startGen < state.generation
  ) {
    return false;
  }

  // 同服务端进程 epoch 内，按单调递增修订号收敛，保证两客户端相反到达顺序结果一致。
  if (
    meta.source === "ws" &&
    meta.epoch &&
    state.epoch &&
    meta.epoch === state.epoch &&
    typeof meta.rev === "number" &&
    typeof state.rev === "number"
  ) {
    return meta.rev > state.rev;
  }

  // 服务端重启（epoch 变化）或无冲突同时间更正：允许接收。
  return true;
}

export function applyGoonStatus(
  queryClient: QueryClient,
  mode: string,
  incoming: TarkovGoonTracker,
  meta: GoonSnapshotMeta,
): boolean {
  const key = goonsQueryKey(mode);
  const state = getModeState(queryClient, mode);
  const current = queryClient.getQueryData<TarkovGoonTracker>(key);
  if (!shouldAcceptGoonStatus(current, incoming, state, meta)) {
    return false;
  }
  state.generation += 1;
  if (meta.epoch) {
    state.epoch = meta.epoch;
    state.rev = meta.rev;
  }
  queryClient.setQueryData(key, incoming);
  return true;
}

export function resolveGoonStatusFromRest(
  queryClient: QueryClient,
  mode: string,
  current: TarkovGoonTracker | undefined,
  incoming: TarkovGoonTracker,
  startGen: number,
): TarkovGoonTracker {
  const state = getModeState(queryClient, mode);
  if (shouldAcceptGoonStatus(current, incoming, state, { source: "rest", startGen })) {
    if (!current || parseIsoMicros(incoming.seen_at) !== parseIsoMicros(current.seen_at)) {
      // 时间戳前进或冷启动：清除旧 epoch/rev，避免后续 WS 同时间修正被旧修订号误拒。
      state.epoch = undefined;
      state.rev = undefined;
    }
    return incoming;
  }
  return current ?? incoming;
}
