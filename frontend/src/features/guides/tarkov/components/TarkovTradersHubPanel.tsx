import { Alert, Spin } from "antd";
import { BellFilled, BellOutlined } from "@ant-design/icons";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { fetchTarkovTraders } from "@/features/guides/tarkov/api/guidesApi";
import { apiError } from "@/shared/api/apiError";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import { tarkovTraderHref } from "@/features/guides/tarkov/model/tarkovHomeNav";
import {
  useRestockExpiryRefetch,
  useTarkovTraderRestock,
} from "@/features/guides/tarkov/hooks/useTarkovTraderRestock";
import {
  formatRestockCountdown,
  isRegularTraderSlug,
  type RestockSortMode,
} from "@/features/guides/tarkov/model/tarkovTraderRestock";
import { useTarkovRestockReminders } from "@/features/guides/tarkov/providers/tarkovRestockReminderContext";
import styles from "./TarkovTraderPanel.module.css";

export function TarkovTradersHubPanel() {
  const gameMode = useTarkovGameMode();
  const [sortMode, setSortMode] = useState<RestockSortMode>("default");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const { openReminderModal, getReminderLead } = useTarkovRestockReminders();

  const catalogQuery = useQuery({
    queryKey: ["guides-tarkov-traders", gameMode],
    queryFn: fetchTarkovTraders,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const restockQuery = useTarkovTraderRestock();

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const restockItems = restockQuery.data?.items;
  useRestockExpiryRefetch(
    gameMode,
    restockItems,
    nowMs,
    restockQuery.refetch,
    Boolean(restockItems?.length),
  );

  const restockMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of restockItems ?? []) {
      if (item.reset_time) {
        map.set(item.slug.trim().toLowerCase(), item.reset_time);
      }
    }
    return map;
  }, [restockItems]);

  const rows = useMemo(() => catalogQuery.data?.items ?? [], [catalogQuery.data?.items]);

  const decoratedRows = useMemo(() => {
    const base = rows.map((item, index) => {
      const slug = item.slug.trim().toLowerCase();
      const regular = isRegularTraderSlug(slug);
      const liveReset = restockMap.get(slug) || item.reset_time || "";
      const countdown = regular
        ? formatRestockCountdown(liveReset, nowMs)
        : { text: "", remainingMs: null, expired: false };
      return {
        item,
        index,
        slug,
        regular,
        liveReset,
        countdown,
      };
    });
    const maxRemainingMs = base.reduce(
      (max, entry) =>
        entry.countdown.remainingMs !== null && entry.countdown.remainingMs > max
          ? entry.countdown.remainingMs
          : max,
      0,
    );
    const withProgress = base.map((entry) => ({
      ...entry,
      progressRatio:
        entry.countdown.remainingMs !== null &&
        entry.countdown.remainingMs > 0 &&
        maxRemainingMs > 0
          ? Math.min(1, Math.max(0, entry.countdown.remainingMs / maxRemainingMs))
          : 0,
    }));
    if (sortMode === "default") {
      return withProgress;
    }
    return [...withProgress].sort((a, b) => {
      const aHas = a.countdown.remainingMs !== null;
      const bHas = b.countdown.remainingMs !== null;
      if (aHas && !bHas) return -1;
      if (!aHas && bHas) return 1;
      if (
        a.countdown.remainingMs !== null &&
        b.countdown.remainingMs !== null &&
        a.countdown.remainingMs !== b.countdown.remainingMs
      ) {
        return a.countdown.remainingMs - b.countdown.remainingMs;
      }
      return a.index - b.index;
    });
  }, [nowMs, restockMap, rows, sortMode]);

  if (catalogQuery.isLoading) {
    return (
      <div className={styles.status}>
        <Spin />
      </div>
    );
  }

  if (catalogQuery.isError) {
    return (
      <Alert
        type="error"
        showIcon
        message="商人列表加载失败"
        description={apiError(catalogQuery.error, "商人列表加载失败")}
      />
    );
  }

  const catalogMeta = catalogQuery.data as
    | { resource_status?: string; warnings?: string[] }
    | undefined;
  const warnings = catalogMeta?.warnings ?? [];

  return (
    <>
      {catalogMeta?.resource_status === "partial" || warnings.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          message="部分商人数据解析异常，其余商人仍可查看"
          description={warnings.join("；") || "部分字段无效或缺失"}
          style={{ marginBottom: 12 }}
        />
      ) : null}

      <div className={styles.hubToolbar}>
        <div className={styles.sortGroup} role="group" aria-label="商人排序方式">
          <button
            type="button"
            className={`${styles.sortBtn} ${sortMode === "default" ? styles.sortBtnActive : ""}`}
            aria-pressed={sortMode === "default"}
            onClick={() => setSortMode("default")}
          >
            默认顺序
          </button>
          <button
            type="button"
            className={`${styles.sortBtn} ${sortMode === "restock" ? styles.sortBtnActive : ""}`}
            aria-pressed={sortMode === "restock"}
            onClick={() => setSortMode("restock")}
          >
            按补货时间排序
          </button>
        </div>
      </div>

      <div className={styles.grid}>
        {decoratedRows.map(({ item, slug, regular, countdown, progressRatio }) => {
          const leadMinutes = regular ? getReminderLead(slug) : null;
          const hasReminder = leadMinutes !== null;
          const portrait = item.portrait_link || item.image_link;
          const bellLabel = hasReminder
            ? `${item.english} 已设置补货提醒（${leadMinutes === 0 ? "补货时" : `提前 ${leadMinutes} 分钟`}）`
            : `为 ${item.english} 设置补货提醒`;
          return (
            <div key={item.id} className={styles.card}>
              {regular ? (
                <button
                  type="button"
                  className={`${styles.cardBellBtn} ${hasReminder ? styles.cardBellActive : ""}`}
                  aria-label={bellLabel}
                  aria-pressed={hasReminder}
                  title={bellLabel}
                  onClick={() =>
                    openReminderModal({
                      slug,
                      english: item.english,
                      portraitLink: portrait,
                    })
                  }
                >
                  {hasReminder ? <BellFilled /> : <BellOutlined />}
                </button>
              ) : null}
              <Link to={tarkovTraderHref(item.slug)} className={styles.cardLink}>
                <img
                  className={styles.avatar}
                  src={portrait}
                  alt=""
                  width={72}
                  height={72}
                  onError={(event) => {
                    if (
                      !item.image_link ||
                      event.currentTarget.dataset.fallbackSrc === item.image_link
                    ) {
                      return;
                    }
                    event.currentTarget.dataset.fallbackSrc = item.image_link;
                    if (event.currentTarget.src !== item.image_link) {
                      event.currentTarget.src = item.image_link;
                    }
                  }}
                />
                <div className={styles.english}>{item.english}</div>
                <div className={styles.offers}>
                  {item.offer_count ? `${item.offer_count} 条报价` : "无现金报价"}
                </div>
                {regular ? (
                  <div className={styles.cardRestock}>
                    <span className={styles.cardRestockTime}>{countdown.text}</span>
                    <span className={styles.cardProgressTrack} aria-hidden>
                      <span
                        className={styles.cardProgressFill}
                        style={{ width: `${Math.round(progressRatio * 100)}%` }}
                      />
                    </span>
                  </div>
                ) : null}
              </Link>
            </div>
          );
        })}
      </div>
    </>
  );
}
