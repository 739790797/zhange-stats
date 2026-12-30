import { parseBeijing } from "@/shared/lib/time";

export const GOON_MAP_SLUGS = ["woods", "shoreline", "customs", "lighthouse"] as const;
export const GOON_ACTIVE_TTL_SEC = 3 * 3600;
export const GOON_FUTURE_SKEW_SEC = 5 * 60;

export type GoonMapSlug = (typeof GOON_MAP_SLUGS)[number];
export type GoonSourceStatus = "ok" | "empty" | "error" | "unsynced";
export type GoonFreshness = "none" | "active" | "stale" | "future_skew";

export type GoonStatusLike = {
  map_slug?: string | null;
  seen_at?: string | null;
  stale?: boolean | null;
  future_skew?: boolean | null;
  source_status?: GoonSourceStatus | string | null;
  last_attempt_at?: string | null;
  last_success_at?: string | null;
};

const GOON_MAP_SET = new Set<string>(GOON_MAP_SLUGS);

export function isGoonMapSlug(slug: string | null | undefined): boolean {
  return GOON_MAP_SET.has(
    String(slug || "")
      .trim()
      .toLowerCase(),
  );
}

export function sameGoonMap(
  mapSlug: string | null | undefined,
  goonSlug: string | null | undefined,
): boolean {
  const left = String(mapSlug || "")
    .trim()
    .toLowerCase();
  const right = String(goonSlug || "")
    .trim()
    .toLowerCase();
  return Boolean(left && right && left === right);
}

export function evaluateGoonFreshness(
  status: GoonStatusLike | null | undefined,
  nowMs = Date.now(),
): GoonFreshness {
  if (!status?.map_slug || !isGoonMapSlug(status.map_slug)) return "none";
  if (status.future_skew === true) return "future_skew";
  const seen = parseBeijing(status.seen_at || "");
  if (!seen.isValid()) return status.stale === true ? "stale" : "none";
  const deltaSec = (nowMs - seen.valueOf()) / 1000;
  if (deltaSec < -GOON_FUTURE_SKEW_SEC) return "future_skew";
  if (status.stale === true || deltaSec > GOON_ACTIVE_TTL_SEC) return "stale";
  return "active";
}

export function isGoonSightingActive(
  status: GoonStatusLike | null | undefined,
  nowMs = Date.now(),
): boolean {
  return evaluateGoonFreshness(status, nowMs) === "active";
}

export function activeGoonMapSlug(
  status: GoonStatusLike | null | undefined,
  nowMs = Date.now(),
): string {
  return isGoonSightingActive(status, nowMs)
    ? String(status?.map_slug || "")
        .trim()
        .toLowerCase()
    : "";
}

/** 「12分钟前」这类相对时间，给选图提示用。 */
export function formatGoonElapsed(seenAt: string | null | undefined, nowMs = Date.now()): string {
  const seen = parseBeijing(seenAt || "");
  if (!seen.isValid()) return "";
  const rawDeltaSec = (nowMs - seen.valueOf()) / 1000;
  if (rawDeltaSec < -GOON_FUTURE_SKEW_SEC) return "上报时间异常";
  if (rawDeltaSec < 60) return "刚刚";
  const sec = Math.floor(rawDeltaSec);
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}分钟前`;
  const hour = Math.floor(min / 60);
  const remMin = min % 60;
  if (hour < 24) {
    return remMin ? `${hour}小时${remMin}分前` : `${hour}小时前`;
  }
  const day = Math.floor(hour / 24);
  return `${day}天前`;
}

export function goonSightingShortLabel(freshness: GoonFreshness): string {
  if (freshness === "active") return "三狗出没";
  if (freshness === "stale") return "三狗历史·过期";
  if (freshness === "future_skew") return "三狗时间异常";
  return "";
}

export function goonSightingHint(
  seenAt: string | null | undefined,
  nowMs = Date.now(),
  opts?: { stale?: boolean; futureSkew?: boolean },
): string {
  if (opts?.futureSkew) return "三狗历史（上报时间异常）";
  const elapsed = formatGoonElapsed(seenAt, nowMs);
  if (!elapsed) return "";
  if (elapsed === "上报时间异常") return "三狗历史（上报时间异常）";
  const seen = parseBeijing(seenAt || "");
  const isStale =
    Boolean(opts?.stale) ||
    (seen.isValid() && (nowMs - seen.valueOf()) / 1000 > GOON_ACTIVE_TTL_SEC);
  if (isStale) return `三狗历史（${elapsed}上报，已过期）`;
  if (elapsed === "刚刚") return "三狗出没（刚刚上报）";
  return `三狗出没（${elapsed}上报）`;
}
