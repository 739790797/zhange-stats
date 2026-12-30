import type { TarkovGameMode } from "@/features/guides/tarkov/model/tarkovGameMode";
import {
  TARKOV_TRADERS,
  traderDisplayName,
  traderPortraitUrl,
} from "@/features/guides/tarkov/model/tarkovHomeNav";

export const REGULAR_TRADER_SLUGS: readonly string[] = TARKOV_TRADERS.map((t) => t.id);
const REGULAR_TRADER_SET = new Set(REGULAR_TRADER_SLUGS);
const REGULAR_TRADER_ORDER = new Map(REGULAR_TRADER_SLUGS.map((slug, idx) => [slug, idx]));

export const RESTOCK_REMINDER_STORAGE_KEY = "zhange_tarkov_restock_reminders_v1";
export const DEFAULT_REMINDER_LEAD_MINUTES = 3;
export const MIN_REMINDER_LEAD_MINUTES = 0;
export const MAX_REMINDER_LEAD_MINUTES = 60;
export const DUE_REMINDER_GRACE_MS = 30_000;

export type RestockSortMode = "restock" | "default";

export type RestockItemLike = {
  id?: string;
  slug: string;
  english?: string;
  portrait_link?: string;
  image_link?: string;
  reset_time?: string;
};

export type RestockDisplayRow = {
  id: string;
  slug: string;
  english: string;
  portraitLink: string;
  imageLink: string;
  resetTime: string;
  countdownText: string;
  remainingMs: number | null;
  expired: boolean;
  progressRatio: number;
};

export type RestockReminderConfig = {
  leadMinutes: number;
  updatedAt: number;
};

export type RestockReminderMap = Record<string, RestockReminderConfig>;
export type RestockReminderStore = Record<TarkovGameMode, RestockReminderMap>;

export type DueRestockReminder = {
  slug: string;
  english: string;
  portraitLink: string;
  resetTime: string;
  leadMinutes: number;
  cycleKey: string;
  remainingMs: number;
};

export function isRegularTraderSlug(slug: string | undefined | null): boolean {
  const key = (slug || "").trim().toLowerCase();
  return REGULAR_TRADER_SET.has(key);
}

export function clampReminderLeadMinutes(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_REMINDER_LEAD_MINUTES;
  return Math.max(MIN_REMINDER_LEAD_MINUTES, Math.min(MAX_REMINDER_LEAD_MINUTES, Math.round(raw)));
}

/** 格式化补货倒计时：统一 HH:MM:SS，>=24h 为 DD:HH:MM:SS，归零显示 即将补货。 */
export function formatRestockCountdown(
  resetTime: string | undefined,
  nowMs: number,
): { text: string; remainingMs: number | null; expired: boolean } {
  const targetMs = Date.parse(resetTime || "");
  if (!Number.isFinite(targetMs)) {
    return { text: "—", remainingMs: null, expired: false };
  }
  const remainingMs = targetMs - nowMs;
  if (remainingMs <= 0) {
    return { text: "即将补货", remainingMs: 0, expired: true };
  }
  const totalSec = Math.floor(remainingMs / 1000);
  const days = Math.floor(totalSec / 86_400);
  const hours = Math.floor((totalSec % 86_400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  const text =
    days > 0
      ? `${pad(days)}:${pad(hours)}:${pad(mins)}:${pad(secs)}`
      : `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
  return {
    text,
    remainingMs,
    expired: false,
  };
}

/** 整理 11 位常规商人补货展示行，按指定方式排序并归一化 2px 进度条比例。 */
export function buildRestockDisplayRows(
  items: readonly RestockItemLike[] | undefined,
  nowMs: number,
  sortMode: RestockSortMode = "restock",
): RestockDisplayRow[] {
  const bySlug = new Map<string, RestockItemLike>();
  for (const row of items ?? []) {
    const slug = (row.slug || "").trim().toLowerCase();
    if (!REGULAR_TRADER_SET.has(slug)) continue;
    bySlug.set(slug, row);
  }

  const baseRows = REGULAR_TRADER_SLUGS.map((slug) => {
    const hit = bySlug.get(slug);
    const resetTime = (hit?.reset_time || "").trim();
    const countdown = formatRestockCountdown(resetTime, nowMs);
    return {
      id: hit?.id || slug,
      slug,
      english: traderDisplayName(slug, hit?.english || slug),
      portraitLink: hit?.portrait_link || traderPortraitUrl(slug),
      imageLink: hit?.image_link || "",
      resetTime,
      countdownText: countdown.text,
      remainingMs: countdown.remainingMs,
      expired: countdown.expired,
      progressRatio: 0,
    };
  });

  const maxRemainingMs = baseRows.reduce(
    (max, row) => (row.remainingMs !== null && row.remainingMs > max ? row.remainingMs : max),
    0,
  );

  const normalized = baseRows.map((row) => ({
    ...row,
    progressRatio:
      row.remainingMs !== null && row.remainingMs > 0 && maxRemainingMs > 0
        ? Math.min(1, Math.max(0, row.remainingMs / maxRemainingMs))
        : 0,
  }));

  if (sortMode === "default") {
    return normalized;
  }

  return [...normalized].sort((a, b) => {
    const aHas = a.remainingMs !== null;
    const bHas = b.remainingMs !== null;
    if (aHas && !bHas) return -1;
    if (!aHas && bHas) return 1;
    if (a.remainingMs !== null && b.remainingMs !== null && a.remainingMs !== b.remainingMs) {
      return a.remainingMs - b.remainingMs;
    }
    return (REGULAR_TRADER_ORDER.get(a.slug) ?? 99) - (REGULAR_TRADER_ORDER.get(b.slug) ?? 99);
  });
}

export function emptyReminderStore(): RestockReminderStore {
  return { pvp: {}, pve: {} };
}

function sanitizeReminderMap(raw: unknown): RestockReminderMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: RestockReminderMap = {};
  for (const [slugRaw, val] of Object.entries(raw as Record<string, unknown>)) {
    const slug = slugRaw.trim().toLowerCase();
    if (!REGULAR_TRADER_SET.has(slug)) continue;
    if (!val || typeof val !== "object" || Array.isArray(val)) continue;
    const rec = val as Record<string, unknown>;
    const lead = Number(rec.leadMinutes);
    const updatedAt = Number(rec.updatedAt);
    out[slug] = {
      leadMinutes: clampReminderLeadMinutes(lead),
      updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
    };
  }
  return out;
}

export function parseReminderStore(raw: string | null | undefined): RestockReminderStore {
  if (!raw) return emptyReminderStore();
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return emptyReminderStore();
    }
    return {
      pvp: sanitizeReminderMap(parsed.pvp),
      pve: sanitizeReminderMap(parsed.pve),
    };
  } catch {
    return emptyReminderStore();
  }
}

export function loadReminderStore(): RestockReminderStore {
  if (typeof window === "undefined") return emptyReminderStore();
  try {
    return parseReminderStore(window.localStorage.getItem(RESTOCK_REMINDER_STORAGE_KEY));
  } catch {
    return emptyReminderStore();
  }
}

export function saveReminderStore(store: RestockReminderStore): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(RESTOCK_REMINDER_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // 隐私模式或存储空间已满时静默降级为会话内状态
  }
}

export function restockCycleKey(mode: TarkovGameMode, slug: string, resetTime: string): string {
  return `${mode}:${slug.trim().toLowerCase()}:${resetTime.trim()}`;
}

/** 找出当前时刻到点且未在同一补货周期内触发过的提醒项。 */
export function findDueRestockReminders(
  mode: TarkovGameMode,
  items: readonly RestockItemLike[] | undefined,
  reminders: RestockReminderMap,
  firedKeys: ReadonlySet<string>,
  nowMs: number,
): DueRestockReminder[] {
  const due: DueRestockReminder[] = [];
  for (const item of items ?? []) {
    const slug = (item.slug || "").trim().toLowerCase();
    if (!REGULAR_TRADER_SET.has(slug)) continue;
    const config = reminders[slug];
    if (!config) continue;
    const resetTime = (item.reset_time || "").trim();
    const resetAtMs = Date.parse(resetTime);
    if (!Number.isFinite(resetAtMs)) continue;
    const leadMinutes = clampReminderLeadMinutes(config.leadMinutes);
    const triggerAtMs = resetAtMs - leadMinutes * 60_000;
    if (nowMs < triggerAtMs || nowMs > resetAtMs + DUE_REMINDER_GRACE_MS) continue;
    const cycleKey = restockCycleKey(mode, slug, resetTime);
    if (firedKeys.has(cycleKey)) continue;
    due.push({
      slug,
      english: traderDisplayName(slug, item.english || slug),
      portraitLink: item.portrait_link || traderPortraitUrl(slug),
      resetTime,
      leadMinutes,
      cycleKey,
      remainingMs: Math.max(0, resetAtMs - nowMs),
    });
  }
  return due;
}
