import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchTarkovRaidPrep,
  type TarkovMapDetail,
  type TarkovRaidPrep,
  type TarkovRaidPrepTask,
} from "@/features/guides/tarkov/api/guidesApi";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import {
  mergeRaidPrepGeometryItems,
  missingRaidPrepGeometryIds,
  raidPrepGeometryQueryKey,
  selectedTasksFromCatalog,
} from "@/features/guides/tarkov/model/tarkovRaidPrep";

const EMPTY_GEOMETRY: Record<string, TarkovRaidPrepTask> = {};

// 两个面板已有目录和地图请求。只观察当前地图，房间侧栏可能在查看另一张图。
function sourceVersion(client: QueryClient, key: readonly string[]) {
  const state = client.getQueryState<TarkovRaidPrep | TarkovMapDetail>(key);
  // 旧响应可能没有同步时间，此时在来源重新加载后重新补点。
  return state?.data?.synced_at || state?.dataUpdatedAt || 0;
}

export function useRaidPrepGeometry(mapId: string, ids: readonly string[]) {
  const gameMode = useTarkovGameMode();
  const queryClient = useQueryClient();
  const prepKey = useMemo(
    () => ["guides-tarkov-raid-prep", gameMode, mapId] as const,
    [gameMode, mapId],
  );
  const mapKey = useMemo(() => ["guides-tarkov-map", gameMode, mapId] as const, [gameMode, mapId]);
  const subscribe = useCallback(
    (notify: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== "updated" && event.type !== "removed") return;
        const qk = event.query.queryKey;
        if (
          (qk[0] === prepKey[0] && qk[1] === prepKey[1] && qk[2] === prepKey[2]) ||
          (qk[0] === mapKey[0] && qk[1] === mapKey[1] && qk[2] === mapKey[2])
        ) {
          notify();
        }
      }),
    [mapKey, prepKey, queryClient],
  );
  const readTasks = useCallback(() => sourceVersion(queryClient, prepKey), [queryClient, prepKey]);
  const readMap = useCallback(() => sourceVersion(queryClient, mapKey), [queryClient, mapKey]);
  const taskVersion = useSyncExternalStore(subscribe, readTasks);
  const mapVersion = useSyncExternalStore(subscribe, readMap);
  const isCurrent = useCallback(
    () => readTasks() === taskVersion && readMap() === mapVersion,
    [readTasks, readMap, taskVersion, mapVersion],
  );
  const cacheKey = useMemo(
    () => raidPrepGeometryQueryKey(gameMode, mapId, taskVersion, mapVersion),
    [gameMode, mapId, taskVersion, mapVersion],
  );
  const activeKey = useRef<typeof cacheKey | null>(null);
  useLayoutEffect(() => {
    activeKey.current = cacheKey;
    return () => {
      activeKey.current = null;
    };
  }, [cacheKey]);

  const uniqueIds = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of ids) {
      const id = (raw || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  }, [ids]);
  const cacheQuery = useQuery({
    queryKey: cacheKey,
    queryFn: () => EMPTY_GEOMETRY,
    enabled: false,
    initialData: EMPTY_GEOMETRY,
    staleTime: Infinity,
  });
  const cached = cacheQuery.data ?? EMPTY_GEOMETRY;
  const missing = useMemo(() => missingRaidPrepGeometryIds(cached, uniqueIds), [cached, uniqueIds]);
  const load = useCallback(
    async (requested: string[], signal?: AbortSignal) => {
      const data = await fetchTarkovRaidPrep({
        map: mapId,
        gameMode,
        geometry: true,
        ids: requested,
      });
      // 批量请求由 Query 共享，最后一个观察者退出后 signal 才失效。单项定位属于调用它的面板。
      if (signal ? signal.aborted : activeKey.current !== cacheKey) return;
      if (!isCurrent()) return;
      if (data.map_slug && data.map_slug !== mapId) return;
      if (typeof taskVersion === "string" && data.synced_at && data.synced_at !== taskVersion) {
        // 同步可能发生在目录和点位两次请求之间。只刷新对应目录，由新版本触发补点。
        void queryClient.invalidateQueries({ queryKey: prepKey, exact: true });
        return;
      }
      queryClient.setQueryData(cacheKey, (prev: Record<string, TarkovRaidPrepTask> | undefined) =>
        mergeRaidPrepGeometryItems(prev, data.items),
      );
      return data.items;
    },
    [cacheKey, gameMode, isCurrent, mapId, prepKey, queryClient, taskVersion],
  );
  const fetchQuery = useQuery({
    queryKey: [...cacheKey, "fetch", missing],
    queryFn: async ({ signal }) => (await load(missing, signal))?.length ?? 0,
    enabled: Boolean(mapId) && missing.length > 0,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const items = useMemo(
    () => selectedTasksFromCatalog(Object.values(cached), uniqueIds),
    [cached, uniqueIds],
  );
  const ensure = useCallback(
    async (id: string) => {
      const taskId = (id || "").trim();
      if (!taskId || !mapId || activeKey.current !== cacheKey || !isCurrent()) return undefined;
      const have = queryClient.getQueryData<Record<string, TarkovRaidPrepTask>>(cacheKey);
      if (have?.[taskId]) return have[taskId];
      const extra = await load([taskId]);
      return extra?.find((item) => item.id === taskId);
    },
    [cacheKey, isCurrent, load, mapId, queryClient],
  );
  return useMemo(
    () => ({
      items,
      byId: cached,
      isFetching: fetchQuery.isFetching,
      ensure,
    }),
    [cached, ensure, fetchQuery.isFetching, items],
  );
}
