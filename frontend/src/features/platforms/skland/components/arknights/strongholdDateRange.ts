import type { StrongholdVersion } from "@/features/platforms/skland/api/strongholdApi";
import { formatBeijing, parseBeijing } from "@/shared/lib/time";

export const diaryDateFormat = "YYYY-MM-DD";
export type DiaryDateRange = { start: string; end: string };

export function dateShortcuts(today: string): [string, DiaryDateRange][] {
  const day = parseBeijing(today);
  const daysSinceMonday = (day.day() + 6) % 7;
  return [
    ["今日", { start: today, end: today }],
    ["本周", { start: day.subtract(daysSinceMonday, "day").format(diaryDateFormat), end: today }],
    ["本月", { start: day.startOf("month").format(diaryDateFormat), end: today }],
    ["本年", { start: day.startOf("year").format(diaryDateFormat), end: today }],
  ];
}

export function versionDateShortcuts(versions: readonly StrongholdVersion[], today: string) {
  const dated = versions
    .map((version) => ({ version, opening: parseBeijing(version.starts_at) }))
    .filter(({ opening }) => opening.isValid())
    .sort((a, b) => a.opening.valueOf() - b.opening.valueOf());
  return dated
    .flatMap(({ version, opening }) => {
      const start = opening.format(diaryDateFormat);
      if (start > today) return [];
      const closing = parseBeijing(version.ends_at);
      const boundary = closing.isValid()
        ? closing
        : dated.find((other) => other.opening.isAfter(opening))?.opening;
      if (boundary && !boundary.isAfter(opening)) return [];
      // Convert the exclusive timestamp to an inclusive Beijing calendar date.
      const lastDay = boundary?.subtract(1, "millisecond").format(diaryDateFormat);
      const closingDay = lastDay && lastDay <= today ? lastDay : undefined;
      const end = closingDay ?? today;
      const through = closingDay ? `至 ${closingDay}` : "至今";
      return [{ key: version.key, start, end, label: `${version.label} ${start} ${through}` }];
    })
    .reverse();
}

export function dateRangeVersionLabel(
  range: DiaryDateRange | undefined,
  shortcuts: ReturnType<typeof versionDateShortcuts> | undefined,
) {
  if (!range) return "不限";
  if (!shortcuts) return "待确认";
  const overlapping = shortcuts.filter(
    ({ start, end }) => start <= range.end && end >= range.start,
  );
  if (overlapping.length > 1) return `${overlapping.length} 个`;
  return overlapping.length ? formatBeijing(overlapping[0].start, "YYYY年M月D日") : "未知";
}
