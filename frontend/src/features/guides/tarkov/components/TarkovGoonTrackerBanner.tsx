import { useEffect, useState } from "react";
import {
  evaluateGoonFreshness,
  goonSightingHint,
  goonSightingShortLabel,
  sameGoonMap,
  type GoonStatusLike,
} from "@/features/guides/tarkov/model/tarkovGoonTracker";
import { useTarkovGoonTracker } from "@/features/guides/tarkov/hooks/useTarkovGoonTracker";
import styles from "./TarkovGoonTrackerBanner.module.css";

function useMinuteTick(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    // 重新激活时立即刷新时钟，避免停留在上一次暂停时的旧时间。
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

function useGoonSighting(mapId: string) {
  const { status } = useTarkovGoonTracker();
  const matched = sameGoonMap(mapId, status?.map_slug);
  const now = useMinuteTick(matched);
  if (!matched) {
    return { active: false, freshness: "none" as const, short: "", full: "" };
  }
  const freshness = evaluateGoonFreshness(status as GoonStatusLike, now);
  if (freshness === "none") {
    return { active: false, freshness, short: "", full: "" };
  }
  return {
    active: freshness === "active",
    freshness,
    short: goonSightingShortLabel(freshness),
    full: goonSightingHint(status?.seen_at, now, {
      stale: freshness === "stale",
      futureSkew: freshness === "future_skew",
    }),
  };
}

/** 挂在对应地图名旁：活跃为「三狗出没（12分钟前上报）」，过期/时间异常保留为历史提示。 */
export function TarkovGoonSightingHint({
  mapId,
  variant = "row",
}: {
  mapId: string;
  variant?: "row" | "inline" | "tile";
}) {
  const { active, freshness, short, full } = useGoonSighting(mapId);
  const text = variant === "tile" ? short : full;
  if (!text) return null;
  const className =
    variant === "inline" ? styles.hintInline : variant === "tile" ? styles.hintTile : styles.hint;
  return (
    <span
      className={className}
      data-goon-freshness={freshness}
      style={active ? undefined : { color: "#b0ae9a", fontWeight: 500 }}
      title={full || undefined}
    >
      {text}
    </span>
  );
}

/** 选好地图后的房间内提示：活跃高亮；过期或时间异常降级为历史提示。 */
export function TarkovGoonRoomNotice({ mapId }: { mapId: string }) {
  const { active, freshness, full } = useGoonSighting(mapId);
  if (!mapId || !full) return null;
  return (
    <div className={styles.roomNoticeSlot} role="status" data-goon-freshness={freshness}>
      <div
        className={styles.roomNotice}
        style={
          active
            ? undefined
            : {
                borderColor: "rgba(176, 174, 154, 0.45)",
                color: "#c8c5b3",
                fontWeight: 500,
              }
        }
      >
        {full}
      </div>
    </div>
  );
}
