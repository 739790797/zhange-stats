export type OnlinePlayersRange = "today" | "week";

export type OnlinePlayerPoint = {
  sampled_at: string;
  player_count: number;
};

export type ChartPoint = {
  index: number;
  x: number;
  y: number;
  timeMs: number;
  sampledAt: string;
  playerCount: number;
  axisLabel: string;
  tooltipLabel: string;
};

export type ChartTick = {
  value: number;
  y: number;
  label: string;
};

export type XAxisTick = {
  key: string;
  x: number;
  label: string;
  anchor: "start" | "middle" | "end";
};

export type VerticalDivider = {
  x: number;
};

export type OnlineChartSegment = {
  points: ChartPoint[];
  linePath: string;
  areaPath: string;
};

export type OnlineChartGeometry = {
  width: number;
  height: number;
  pad: { top: number; right: number; bottom: number; left: number };
  plotW: number;
  plotH: number;
  baselineY: number;
  yMin: number;
  yMax: number;
  yTicks: ChartTick[];
  xTicks: XAxisTick[];
  dividers: VerticalDivider[];
  points: ChartPoint[];
  segments: OnlineChartSegment[];
  isolatedPoints: ChartPoint[];
  lastPoint: ChartPoint | null;
};

export type ChartGeometryOptions = {
  range?: OnlinePlayersRange;
  windowStart?: string;
  windowEnd?: string;
  nowMs?: number;
};

const PAD = { top: 16, right: 18, bottom: 28, left: 48 };
const TODAY_GAP_THRESHOLD_MS = 20 * 60_000; // 今天 5 分钟采样，间隔 >20 分钟视作断档留空
const WEEK_GAP_THRESHOLD_MS = 2.5 * 3_600_000; // 本周按小时分桶，间隔 >2.5 小时视作断档留空
const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const;
const DEFAULT_EMPTY_Y_MAX = 40_000;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseDate(iso: string): Date | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms);
}

/** 千分位格式化在线人数，缺失值返回 "—"。 */
export function formatPlayerCount(count: number | null | undefined): string {
  if (count == null || !Number.isFinite(count)) return "—";
  return Math.round(count).toLocaleString("en-US");
}

/** Y 轴 k 简写刻度（>= 1000 显示 k，0 或 <1000 显示整数）。 */
export function formatYAxisK(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const abs = Math.abs(value);
  if (abs >= 1000) {
    const k = value / 1000;
    const rounded = Math.round(k * 10) / 10;
    if (Math.abs(rounded - Math.round(rounded)) < 1e-6) {
      return `${Math.round(rounded)}k`;
    }
    return `${rounded.toFixed(1)}k`;
  }
  return String(Math.round(value));
}

/** 将时间戳格式化为 HH:MM。 */
export function formatHourMinute(iso: string): string {
  const d = parseDate(iso);
  if (!d) return "—";
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 将时间戳格式化为 MM-DD HH:MM 供 tooltip 显示。 */
export function formatTooltipTime(iso: string): string {
  const d = parseDate(iso);
  if (!d) return "—";
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Y 轴下限恒定为 0，计算 3–4 段均匀整 k 刻度。 */
export function computeNiceYAxisFromZero(maxVal: number): { yMax: number; ticks: number[] } {
  if (!Number.isFinite(maxVal) || maxVal <= 0) {
    return {
      yMax: DEFAULT_EMPTY_Y_MAX,
      ticks: [40_000, 30_000, 20_000, 10_000, 0],
    };
  }
  const targetMax = maxVal * 1.1;
  const rawStep = targetMax / 4;
  const magnitude = Math.pow(10, Math.floor(Math.log10(Math.max(1, rawStep))));
  const candidates = [1, 2, 2.5, 5, 10].map((m) => m * magnitude);

  let bestStep = candidates[candidates.length - 1]!;
  let bestSteps = 4;
  for (const step of candidates) {
    const steps = Math.ceil(targetMax / step);
    if (steps >= 3 && steps <= 4) {
      bestStep = step;
      bestSteps = steps;
      break;
    }
  }
  if (bestSteps < 3) bestSteps = 3;
  const yMax = Math.round(bestStep * bestSteps);
  const ticks: number[] = [];
  for (let i = bestSteps; i >= 0; i -= 1) {
    ticks.push(Math.round(i * bestStep));
  }
  return { yMax, ticks };
}

function fallbackWindowBounds(range: OnlinePlayersRange, nowMs: number): [number, number] {
  const ref = new Date(nowMs);
  if (range === "week") {
    const dayOffset = (ref.getDay() + 6) % 7; // Monday = 0
    const start = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() - dayOffset);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
    return [start.getTime(), end.getTime()];
  }
  const start = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
  return [start.getTime(), end.getTime()];
}

function buildFixedXTicks(
  range: OnlinePlayersRange,
  plotW: number,
  left: number,
): { xTicks: XAxisTick[]; dividers: VerticalDivider[] } {
  if (range === "week") {
    const xTicks: XAxisTick[] = WEEKDAY_LABELS.map((label, idx) => ({
      key: `w-${idx}`,
      x: left + ((idx + 0.5) / 7) * plotW,
      label,
      anchor: "middle",
    }));
    const dividers: VerticalDivider[] = Array.from({ length: 6 }, (_, idx) => ({
      x: left + ((idx + 1) / 7) * plotW,
    }));
    return { xTicks, dividers };
  }

  const hours = plotW >= 420 ? [0, 3, 6, 9, 12, 15, 18, 21, 24] : [0, 6, 12, 18, 24];
  const xTicks: XAxisTick[] = hours.map((hour) => {
    const anchor: XAxisTick["anchor"] = hour === 0 ? "start" : hour === 24 ? "end" : "middle";
    return {
      key: `h-${hour}`,
      x: left + (hour / 24) * plotW,
      label: `${pad2(hour)}:00`,
      anchor,
    };
  });
  return { xTicks, dividers: [] };
}

/** 计算在线人数 SVG 折线面积图几何（Y 从 0 起、固定时间范围 X 轴、断档留空）。 */
export function buildOnlineChartGeometry(
  rawPoints: readonly OnlinePlayerPoint[],
  width: number,
  height: number,
  opts: ChartGeometryOptions = {},
): OnlineChartGeometry {
  const range: OnlinePlayersRange = opts.range === "week" ? "week" : "today";
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 720;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 228;
  const plotW = Math.max(40, safeWidth - PAD.left - PAD.right);
  const plotH = Math.max(40, safeHeight - PAD.top - PAD.bottom);
  const baselineY = PAD.top + plotH;

  const parsedStart = opts.windowStart ? Date.parse(opts.windowStart) : Number.NaN;
  const parsedEnd = opts.windowEnd ? Date.parse(opts.windowEnd) : Number.NaN;
  const [startMs, endMs] =
    Number.isFinite(parsedStart) && Number.isFinite(parsedEnd) && parsedEnd > parsedStart
      ? [parsedStart, parsedEnd]
      : fallbackWindowBounds(range, opts.nowMs ?? Date.now());
  const spanMs = Math.max(1, endMs - startMs);

  const { xTicks, dividers } = buildFixedXTicks(range, plotW, PAD.left);

  const filtered: Array<{ timeMs: number; sampledAt: string; playerCount: number }> = [];
  for (const pt of rawPoints) {
    if (!pt || typeof pt.sampled_at !== "string") continue;
    if (!Number.isFinite(pt.player_count) || pt.player_count < 0) continue;
    const ms = Date.parse(pt.sampled_at);
    if (!Number.isFinite(ms) || ms < startMs || ms > endMs) continue;
    filtered.push({
      timeMs: ms,
      sampledAt: pt.sampled_at,
      playerCount: pt.player_count,
    });
  }
  filtered.sort((a, b) => a.timeMs - b.timeMs);

  const maxVal = filtered.reduce((max, pt) => (pt.playerCount > max ? pt.playerCount : max), 0);
  const { yMax, ticks } = computeNiceYAxisFromZero(filtered.length > 0 ? maxVal : 0);
  const yTicks: ChartTick[] = ticks.map((value) => {
    const ratio = yMax > 0 ? Math.max(0, Math.min(1, value / yMax)) : 0;
    return {
      value,
      y: PAD.top + (1 - ratio) * plotH,
      label: formatYAxisK(value),
    };
  });

  if (filtered.length === 0) {
    return {
      width: safeWidth,
      height: safeHeight,
      pad: PAD,
      plotW,
      plotH,
      baselineY,
      yMin: 0,
      yMax,
      yTicks,
      xTicks,
      dividers,
      points: [],
      segments: [],
      isolatedPoints: [],
      lastPoint: null,
    };
  }

  const points: ChartPoint[] = filtered.map((pt, index) => {
    const ratioX = Math.max(0, Math.min(1, (pt.timeMs - startMs) / spanMs));
    const x = PAD.left + ratioX * plotW;
    const ratioY = yMax > 0 ? Math.max(0, Math.min(1, pt.playerCount / yMax)) : 0;
    const y = PAD.top + (1 - ratioY) * plotH;
    return {
      index,
      x,
      y,
      timeMs: pt.timeMs,
      sampledAt: pt.sampledAt,
      playerCount: pt.playerCount,
      axisLabel: formatHourMinute(pt.sampledAt),
      tooltipLabel: formatTooltipTime(pt.sampledAt),
    };
  });

  // 按时间断档阈值切分连续线段，缺数据区间留空不连线
  const gapThresholdMs = range === "week" ? WEEK_GAP_THRESHOLD_MS : TODAY_GAP_THRESHOLD_MS;
  const groups: ChartPoint[][] = [];
  for (const pt of points) {
    const currentGroup = groups[groups.length - 1];
    if (
      !currentGroup ||
      pt.timeMs - currentGroup[currentGroup.length - 1]!.timeMs > gapThresholdMs
    ) {
      groups.push([pt]);
    } else {
      currentGroup.push(pt);
    }
  }

  const segments: OnlineChartSegment[] = [];
  const isolatedPoints: ChartPoint[] = [];
  for (const group of groups) {
    if (group.length >= 2) {
      const linePath = group
        .map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x.toFixed(2)},${pt.y.toFixed(2)}`)
        .join(" ");
      const areaPath = `${linePath} L${group[group.length - 1]!.x.toFixed(2)},${baselineY.toFixed(2)} L${group[0]!.x.toFixed(2)},${baselineY.toFixed(2)} Z`;
      segments.push({ points: group, linePath, areaPath });
    } else if (group.length === 1) {
      isolatedPoints.push(group[0]!);
    }
  }

  return {
    width: safeWidth,
    height: safeHeight,
    pad: PAD,
    plotW,
    plotH,
    baselineY,
    yMin: 0,
    yMax,
    yTicks,
    xTicks,
    dividers,
    points,
    segments,
    isolatedPoints,
    lastPoint: points[points.length - 1] ?? null,
  };
}
