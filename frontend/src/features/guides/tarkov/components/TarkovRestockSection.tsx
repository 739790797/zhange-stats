import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { BellFilled, BellOutlined } from "@ant-design/icons";
import {
  TARKOV_TRADERS_PATH,
  tarkovTraderHref,
} from "@/features/guides/tarkov/model/tarkovHomeNav";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import {
  useRestockExpiryRefetch,
  useTarkovTraderRestock,
} from "@/features/guides/tarkov/hooks/useTarkovTraderRestock";
import { buildRestockDisplayRows } from "@/features/guides/tarkov/model/tarkovTraderRestock";
import { useTarkovRestockReminders } from "@/features/guides/tarkov/providers/tarkovRestockReminderContext";
import styles from "./TarkovRestockSection.module.css";

export function TarkovRestockSection() {
  const gameMode = useTarkovGameMode();
  const restockQuery = useTarkovTraderRestock();
  const { openReminderModal, getReminderLead } = useTarkovRestockReminders();
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const rawItems = restockQuery.data?.items;
  useRestockExpiryRefetch(
    gameMode,
    rawItems,
    nowMs,
    restockQuery.refetch,
    Boolean(rawItems?.length),
  );

  const rows = useMemo(
    () => buildRestockDisplayRows(rawItems, nowMs, "restock"),
    [rawItems, nowMs],
  );

  const isDegraded =
    restockQuery.isError ||
    restockQuery.data?.source_status === "degraded" ||
    restockQuery.data?.source_status === "error";

  return (
    <section aria-label="补货倒计时">
      <div className={styles.head}>
        <span className={styles.bar} aria-hidden />
        <span className={styles.title}>补货倒计时</span>
        <span className={styles.en}>Restock</span>
        {isDegraded ? <span className={styles.degradedHint}>暂使用缓存时间</span> : null}
        <Link to={TARKOV_TRADERS_PATH} className={styles.allLink}>
          全部商人 →
        </Link>
      </div>

      <div className={styles.grid}>
        {rows.map((row) => {
          const leadMinutes = getReminderLead(row.slug);
          const hasReminder = leadMinutes !== null;
          const bellLabel = hasReminder
            ? `${row.english} 已设置补货提醒（${leadMinutes === 0 ? "补货时" : `提前 ${leadMinutes} 分钟`}）`
            : `为 ${row.english} 设置补货提醒`;
          return (
            <div key={row.slug} className={styles.row}>
              <Link to={tarkovTraderHref(row.slug)} className={styles.rowLink}>
                <img
                  className={styles.avatar}
                  src={row.portraitLink}
                  alt=""
                  width={36}
                  height={36}
                  loading="lazy"
                  decoding="async"
                />
                <span className={styles.body}>
                  <span className={styles.topLine}>
                    <span className={styles.name}>{row.english}</span>
                    <span
                      className={`${styles.countdown} ${row.expired ? styles.countdownSoon : ""}`}
                    >
                      {row.countdownText}
                    </span>
                  </span>
                  <span className={styles.progressTrack} aria-hidden>
                    <span
                      className={styles.progressFill}
                      style={{ width: `${Math.round(row.progressRatio * 100)}%` }}
                    />
                  </span>
                </span>
              </Link>
              <button
                type="button"
                className={`${styles.bellBtn} ${hasReminder ? styles.bellActive : ""}`}
                aria-label={bellLabel}
                aria-pressed={hasReminder}
                title={bellLabel}
                onClick={() =>
                  openReminderModal({
                    slug: row.slug,
                    english: row.english,
                    portraitLink: row.portraitLink,
                  })
                }
              >
                {hasReminder ? <BellFilled /> : <BellOutlined />}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
