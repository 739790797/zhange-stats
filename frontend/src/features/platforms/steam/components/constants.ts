import type { SteamCalendarGranularity } from "@/features/platforms/steam/api/types";

export type TimelineGranularity = Extract<SteamCalendarGranularity, "day" | "week">;

export const DAY_SECONDS = 86400;
export const HOUR_MARKS = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24];
export const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];
export const GAME_PALETTE = [
  "#e67e22",
  "#8e44ad",
  "#16a085",
  "#c0392b",
  "#2980b9",
  "#d35400",
  "#27ae60",
  "#9b59b6",
  "#1abc9c",
  "#e74c3c",
  "#3498db",
  "#f39c12",
];
