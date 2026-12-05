import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiError } from "@/shared/api/apiError";
import { Alert, Button } from "antd";
import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { fetchExiliumStatus } from "@/features/platforms/exilium/api/exiliumApi";
import { fetchKujiequStatus } from "@/features/platforms/kujiequ/api/kujiequApi";
import { fetchMihoyoStatus } from "@/features/platforms/mihoyo/api/mihoyoApi";
import { fetchMyDailyTasks } from "@/features/daily/api/dailyApi";
import { fetchSklandStatus } from "@/features/platforms/skland/api/sklandApi";
import { fetchTaygedoStatus } from "@/features/platforms/taygedo/api/taygedoApi";
import { MyDailyBoard } from "@/features/daily/components/MyDailyBoard";
import { PageHeader } from "@/shared/ui/PageHeader";
import {
  buildDailyPlatformGroups,
  overlayDailyLiveStatus,
  summarizeDailyTasks,
  type DailyLivePlatformStatus,
} from "@/features/daily/model/myDaily";
import { CHECKIN_PLATFORM_LABELS } from "@/features/daily/model/checkinDisplay";
import { nowBeijing } from "@/shared/lib/time";

const DAILY_STATUS_FETCHERS: Record<
  string,
  {
    queryKey: string[];
    fetch: () => Promise<DailyLivePlatformStatus>;
  }
> = {
  skland: {
    queryKey: ["skland-status"],
    fetch: () => fetchSklandStatus(true, true),
  },
  taygedo: {
    queryKey: ["taygedo-status"],
    fetch: () => fetchTaygedoStatus(true, true),
  },
  exilium: {
    queryKey: ["exilium-status"],
    fetch: () => fetchExiliumStatus(true, true),
  },
  kujiequ: {
    queryKey: ["kujiequ-status"],
    fetch: () => fetchKujiequStatus(true, true),
  },
  mihoyo: {
    queryKey: ["mihoyo-status"],
    fetch: () => fetchMihoyoStatus(true, true),
  },
};

export default function MyDailyPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const tasksQuery = useQuery({
    queryKey: ["my-daily-tasks"],
    queryFn: async ({ signal }) => {
      const pageSize = 100;
      const first = await fetchMyDailyTasks({ page: 1, page_size: pageSize }, { signal });
      const items = [...(first.items || [])];
      const totalPages = Math.max(1, Math.ceil((first.total || 0) / pageSize));
      for (let p = 2; p <= totalPages; p += 1) {
        if (signal?.aborted) break;
        const next = await fetchMyDailyTasks({ page: p, page_size: pageSize }, { signal });
        items.push(...(next.items || []));
      }
      return { ...first, items, page: 1, page_size: items.length };
    },
    refetchInterval: 30_000,
  });

  const included = useMemo(
    () => (tasksQuery.data?.items || []).filter((task) => task.included !== false),
    [tasksQuery.data?.items],
  );
  const statusPlatforms = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const task of included) {
      if (!DAILY_STATUS_FETCHERS[task.platform] || seen.has(task.platform)) {
        continue;
      }
      seen.add(task.platform);
      list.push(task.platform);
    }
    return list;
  }, [included]);

  const statusQueries = useQueries({
    queries: statusPlatforms.map((platform) => {
      const spec = DAILY_STATUS_FETCHERS[platform];
      return {
        queryKey: spec.queryKey,
        queryFn: spec.fetch,
        retry: false,
        staleTime: 30_000,
      };
    }),
  });

  const liveByPlatform = useMemo(() => {
    const out: Record<string, DailyLivePlatformStatus | undefined> = {};
    statusPlatforms.forEach((platform, index) => {
      const data = statusQueries[index]?.data;
      if (data) out[platform] = data;
    });
    return out;
  }, [statusPlatforms, statusQueries]);

  const overlaid = useMemo(
    () => overlayDailyLiveStatus(included, liveByPlatform),
    [included, liveByPlatform],
  );
  const groups = useMemo(() => buildDailyPlatformGroups(overlaid), [overlaid]);
  const summary = useMemo(() => summarizeDailyTasks(overlaid), [overlaid]);
  const todayLabel = nowBeijing().format("M月D日 dddd");
  const statusFetching = statusQueries.some((query) => query.isFetching);
  const failedStatusPlatforms = statusPlatforms
    .map((platform, index) => ({ platform, query: statusQueries[index] }))
    .filter(({ query }) => Boolean(query?.isError));

  return (
    <div>
      <PageHeader
        title="我的日常"
        subtitle={todayLabel}
        extra={<Button onClick={() => navigate("/profile")}>管理角色</Button>}
      />

      {tasksQuery.isError ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message="加载日常任务失败"
          description={apiError(tasksQuery.error, "请稍后重试")}
        />
      ) : null}

      {failedStatusPlatforms.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message={`以下平台实时签到状态回源失败：${failedStatusPlatforms
            .map(({ platform }) => CHECKIN_PLATFORM_LABELS[platform] || platform)
            .join("、")}`}
          description="当前列表可能仅展示本地记录，请点击重试重新拉取实时状态。"
          action={
            <Button
              size="small"
              loading={statusFetching}
              onClick={() => {
                for (const { query } of failedStatusPlatforms) {
                  void query?.refetch();
                }
              }}
            >
              重试
            </Button>
          }
        />
      ) : null}

      <MyDailyBoard
        groups={groups}
        summary={summary}
        loading={tasksQuery.isLoading}
        refreshing={tasksQuery.isFetching || statusFetching}
        onRefresh={() => {
          void tasksQuery.refetch();
          for (const platform of statusPlatforms) {
            void queryClient.invalidateQueries({
              queryKey: DAILY_STATUS_FETCHERS[platform].queryKey,
            });
          }
        }}
      />
    </div>
  );
}
