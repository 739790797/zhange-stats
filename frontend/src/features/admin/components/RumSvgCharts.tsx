import { useEffect, useMemo, useRef, useState } from "react";
import { formatRumMs } from "@/features/admin/lib/formatRumMs";
import type { RumBarPoint, RumTrendPoint } from "@/features/admin/model/rumCharts";

type ChartToken = {
  colorPrimary: string;
  colorWarning: string;
  colorTextSecondary?: string;
  colorBorderSecondary?: string;
  colorBgElevated?: string;
  colorText?: string;
};

function useContainerWidth(defaultWidth = 640) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(defaultWidth);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const next = Math.round(el.clientWidth);
      if (next > 0) setWidth(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return { ref, width };
}

function niceMax(rawMax: number): number {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return 1;
  const exp = Math.floor(Math.log10(rawMax));
  const base = 10 ** exp;
  const frac = rawMax / base;
  if (frac <= 1) return base;
  if (frac <= 2) return 2 * base;
  if (frac <= 5) return 5 * base;
  return 10 * base;
}

function linearTicks(max: number, count = 4): number[] {
  const safeMax = max > 0 ? max : 1;
  return Array.from({ length: count + 1 }, (_, i) => (safeMax * i) / count);
}

function splitLineSegments(pts: Array<{ x: number; y: number | null }>): {
  paths: string[];
  singles: Array<{ x: number; y: number }>;
} {
  const paths: string[] = [];
  const singles: Array<{ x: number; y: number }> = [];
  let run: Array<{ x: number; y: number }> = [];
  const flush = () => {
    if (run.length >= 2) {
      paths.push(
        run
          .map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
          .join(" "),
      );
    } else if (run.length === 1) {
      singles.push(run[0]!);
    }
    run = [];
  };
  for (const pt of pts) {
    if (pt.y == null || !Number.isFinite(pt.y)) {
      flush();
    } else {
      run.push({ x: pt.x, y: pt.y });
    }
  }
  flush();
  return { paths, singles };
}

export function RumTrendDualChart({
  data,
  xMin,
  xMax,
  height = 280,
  formatTick,
  token,
}: {
  data: RumTrendPoint[];
  xMin?: number;
  xMax?: number;
  height?: number;
  formatTick: (ms: number) => string;
  token: ChartToken;
}) {
  const { ref, width } = useContainerWidth(760);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const pad = { top: 20, right: 64, bottom: 32, left: 54 };
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = Math.max(40, height - pad.top - pad.bottom);

  const textColor = token.colorTextSecondary || "rgba(0,0,0,0.45)";
  const gridColor = token.colorBorderSecondary || "#f0f0f0";
  const tipBg = token.colorBgElevated || "#ffffff";
  const tipText = token.colorText || "rgba(0,0,0,0.88)";

  const safeVal = (v: number | null | undefined) =>
    typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0;

  const { minT, maxT } = useMemo(() => {
    let dataMin = Number.POSITIVE_INFINITY;
    let dataMax = Number.NEGATIVE_INFINITY;
    for (const d of data) {
      if (Number.isFinite(d.t)) {
        if (d.t < dataMin) dataMin = d.t;
        if (d.t > dataMax) dataMax = d.t;
      }
    }
    const lo =
      typeof xMin === "number" && Number.isFinite(xMin)
        ? xMin
        : Number.isFinite(dataMin)
          ? dataMin
          : 0;
    const rawHi =
      typeof xMax === "number" && Number.isFinite(xMax)
        ? xMax
        : Number.isFinite(dataMax)
          ? dataMax
          : lo;
    return { minT: lo, maxT: rawHi > lo ? rawHi : lo + 1 };
  }, [data, xMin, xMax]);
  const maxCount = useMemo(
    () => niceMax(Math.max(1, ...data.map((d) => safeVal(d.count)))),
    [data],
  );
  const maxP95 = useMemo(
    () =>
      niceMax(Math.max(1, ...data.map((d) => Math.max(safeVal(d.api_p95), safeVal(d.img_p95))))),
    [data],
  );

  const barW = useMemo(() => {
    if (data.length <= 1) return Math.min(20, Math.max(6, plotW * 0.08));
    const span = maxT - minT;
    let minDx = plotW;
    for (let i = 1; i < data.length; i += 1) {
      const dx = Math.abs(((data[i]!.t - data[i - 1]!.t) / span) * plotW);
      if (dx > 0 && dx < minDx) minDx = dx;
    }
    return Math.min(18, Math.max(3, minDx * 0.55));
  }, [data, minT, maxT, plotW]);

  const xInset = Math.min(barW / 2 + 2, plotW * 0.25);
  const innerPlotW = Math.max(10, plotW - xInset * 2);
  const singlePoint = data.length <= 1 && maxT - minT <= 1;
  const xOf = (t: number) =>
    singlePoint
      ? pad.left + plotW / 2
      : pad.left + xInset + ((t - minT) / (maxT - minT)) * innerPlotW;
  const yCount = (c: number) => pad.top + (1 - safeVal(c) / maxCount) * plotH;
  const yP95 = (ms: number) => pad.top + (1 - safeVal(ms) / maxP95) * plotH;

  const apiLine = useMemo(() => {
    const span = maxT - minT;
    return splitLineSegments(
      data.map((d) => ({
        x: singlePoint
          ? pad.left + plotW / 2
          : pad.left + xInset + ((d.t - minT) / span) * innerPlotW,
        y:
          d.api_p95 == null || !Number.isFinite(d.api_p95)
            ? null
            : pad.top + (1 - Math.max(0, d.api_p95) / maxP95) * plotH,
      })),
    );
  }, [data, minT, maxT, maxP95, pad.left, pad.top, plotW, plotH, singlePoint, xInset, innerPlotW]);

  const imgLine = useMemo(() => {
    const span = maxT - minT;
    return splitLineSegments(
      data.map((d) => ({
        x: singlePoint
          ? pad.left + plotW / 2
          : pad.left + xInset + ((d.t - minT) / span) * innerPlotW,
        y:
          d.img_p95 == null || !Number.isFinite(d.img_p95)
            ? null
            : pad.top + (1 - Math.max(0, d.img_p95) / maxP95) * plotH,
      })),
    );
  }, [data, minT, maxT, maxP95, pad.left, pad.top, plotW, plotH, singlePoint, xInset, innerPlotW]);

  const countTicks = useMemo(() => linearTicks(maxCount, 4), [maxCount]);
  const p95Ticks = useMemo(() => linearTicks(maxP95, 4), [maxP95]);
  const xTicks = useMemo(() => {
    if (singlePoint) return [minT];
    const tickCount = Math.max(2, Math.min(6, Math.floor(plotW / 110) + 1));
    return Array.from(
      { length: tickCount },
      (_, i) => minT + ((maxT - minT) * i) / (tickCount - 1),
    );
  }, [minT, maxT, plotW, singlePoint]);

  const hovered = hoverIdx != null ? (data[hoverIdx] ?? null) : null;
  const hoverX = hovered ? xOf(hovered.t) : 0;

  return (
    <div
      ref={ref}
      onMouseMove={(ev) => {
        const el = ref.current;
        if (!el || !data.length) return;
        const x = ev.clientX - el.getBoundingClientRect().left;
        let bestIdx = 0;
        let bestDx = Number.POSITIVE_INFINITY;
        for (let i = 0; i < data.length; i += 1) {
          const dx = Math.abs(xOf(data[i]!.t) - x);
          if (dx < bestDx) {
            bestDx = dx;
            bestIdx = i;
          }
        }
        setHoverIdx(bestIdx);
      }}
      onMouseLeave={() => setHoverIdx(null)}
      style={{ position: "relative", width: "100%", height, userSelect: "none" }}
    >
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="等待趋势双轴图"
        style={{ display: "block" }}
      >
        {countTicks.map((v, idx) => {
          const y = yCount(v);
          return (
            <g key={`cy-${idx}`}>
              <line x1={pad.left} x2={pad.left + plotW} y1={y} y2={y} stroke={gridColor} />
              <text x={pad.left - 8} y={y + 4} fill={textColor} fontSize={11} textAnchor="end">
                {Math.round(v)}
              </text>
            </g>
          );
        })}

        {p95Ticks.map((v, idx) => {
          const y = yP95(v);
          return (
            <text
              key={`py-${idx}`}
              x={pad.left + plotW + 8}
              y={y + 4}
              fill={textColor}
              fontSize={11}
              textAnchor="start"
            >
              {formatRumMs(Math.round(v))}
            </text>
          );
        })}

        <text x={pad.left - 8} y={12} fill={textColor} fontSize={11} textAnchor="end">
          次数
        </text>
        <text x={pad.left + plotW + 8} y={12} fill={textColor} fontSize={11} textAnchor="start">
          p95
        </text>

        {xTicks.map((t, idx) => {
          const x = xOf(t);
          const anchor =
            xTicks.length === 1
              ? "middle"
              : idx === 0
                ? "start"
                : idx === xTicks.length - 1
                  ? "end"
                  : "middle";
          return (
            <text
              key={`xt-${idx}`}
              x={x}
              y={pad.top + plotH + 19}
              fill={textColor}
              fontSize={11}
              textAnchor={anchor}
            >
              {formatTick(t)}
            </text>
          );
        })}

        {data.map((d, idx) => {
          const cx = xOf(d.t);
          const y = yCount(d.count);
          const h = Math.max(0, pad.top + plotH - y);
          return (
            <rect
              key={`b-${idx}`}
              x={cx - barW / 2}
              y={y}
              width={barW}
              height={h}
              fill={token.colorPrimary}
              fillOpacity={hoverIdx === idx ? 0.55 : 0.35}
            />
          );
        })}

        {apiLine.paths.map((d, idx) => (
          <path key={`ap-${idx}`} d={d} fill="none" stroke={token.colorPrimary} strokeWidth={2} />
        ))}
        {apiLine.singles.map((p, idx) => (
          <circle key={`as-${idx}`} cx={p.x} cy={p.y} r={2.5} fill={token.colorPrimary} />
        ))}

        {imgLine.paths.map((d, idx) => (
          <path key={`ip-${idx}`} d={d} fill="none" stroke={token.colorWarning} strokeWidth={2} />
        ))}
        {imgLine.singles.map((p, idx) => (
          <circle key={`is-${idx}`} cx={p.x} cy={p.y} r={2.5} fill={token.colorWarning} />
        ))}

        {hovered ? (
          <g>
            <line
              x1={hoverX}
              x2={hoverX}
              y1={pad.top}
              y2={pad.top + plotH}
              stroke={textColor}
              strokeDasharray="3 3"
              strokeOpacity={0.5}
            />
            {hovered.api_p95 != null ? (
              <circle cx={hoverX} cy={yP95(hovered.api_p95)} r={4} fill={token.colorPrimary} />
            ) : null}
            {hovered.img_p95 != null ? (
              <circle cx={hoverX} cy={yP95(hovered.img_p95)} r={4} fill={token.colorWarning} />
            ) : null}
          </g>
        ) : null}
      </svg>

      {hovered ? (
        <div
          role="tooltip"
          style={{
            position: "absolute",
            top: 12,
            left: Math.max(
              8,
              Math.min(width - 196, hoverX > width / 2 ? hoverX - 192 : hoverX + 12),
            ),
            width: 184,
            padding: "8px 10px",
            borderRadius: 6,
            background: tipBg,
            color: tipText,
            border: `1px solid ${gridColor}`,
            boxShadow: "0 4px 12px rgba(0,0,0,0.12)",
            fontSize: 12,
            lineHeight: 1.65,
            pointerEvents: "none",
            zIndex: 10,
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{formatTick(hovered.t)}</div>
          <div>接口次数：{hovered.api_count}</div>
          <div>第三方图次数：{hovered.img_count}</div>
          {hovered.api_p95 != null ? (
            <div style={{ color: token.colorPrimary }}>
              接口 p95：{formatRumMs(hovered.api_p95)}
            </div>
          ) : null}
          {hovered.img_p95 != null ? (
            <div style={{ color: token.colorWarning }}>
              第三方图 p95：{formatRumMs(hovered.img_p95)}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

type GroupedBarRow = {
  label: string;
  p50: number;
  p95: number;
};

export function RumP50P95Bar({
  data,
  height,
  token,
}: {
  data: RumBarPoint[];
  height: number;
  token: ChartToken;
}) {
  const { ref, width } = useContainerWidth(560);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const rows = useMemo<GroupedBarRow[]>(() => {
    const order: string[] = [];
    const byLabel = new Map<string, GroupedBarRow>();
    for (const pt of data) {
      let row = byLabel.get(pt.label);
      if (!row) {
        row = { label: pt.label, p50: 0, p95: 0 };
        byLabel.set(pt.label, row);
        order.push(pt.label);
      }
      if (pt.metric === "p50") row.p50 = Number.isFinite(pt.ms) ? Math.max(0, pt.ms) : 0;
      else if (pt.metric === "p95") row.p95 = Number.isFinite(pt.ms) ? Math.max(0, pt.ms) : 0;
    }
    return order.map((k) => byLabel.get(k)!);
  }, [data]);

  const maxMs = useMemo(
    () => niceMax(Math.max(1, ...rows.map((r) => Math.max(r.p50, r.p95)))),
    [rows],
  );

  const labelW = Math.min(200, Math.max(96, Math.round(width * 0.34)));
  const pad = { top: 26, right: 20, bottom: 26, left: labelW };
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = Math.max(40, height - pad.top - pad.bottom);
  const rowStep = plotH / Math.max(1, rows.length);
  const barH = Math.max(4, Math.min(11, (rowStep - 8) / 2));

  const textColor = token.colorTextSecondary || "rgba(0,0,0,0.45)";
  const gridColor = token.colorBorderSecondary || "#f0f0f0";
  const tipBg = token.colorBgElevated || "#ffffff";
  const tipText = token.colorText || "rgba(0,0,0,0.88)";

  const ticks = useMemo(() => linearTicks(maxMs, width < 420 ? 3 : 4), [maxMs, width]);
  const maxLabelPx = Math.max(64, labelW - 14);

  const trimLabel = (text: string) => {
    const charPx = (ch: string) => (ch.charCodeAt(0) > 0x7f ? 11 : 6.6);
    let total = 0;
    for (const ch of text) total += charPx(ch);
    if (total <= maxLabelPx) return text;
    let kept = "";
    let used = 10;
    for (let i = text.length - 1; i >= 0; i -= 1) {
      const ch = text[i]!;
      const px = charPx(ch);
      if (used + px > maxLabelPx) break;
      kept = ch + kept;
      used += px;
    }
    return `…${kept}`;
  };

  const hovered = hoverIdx != null ? (rows[hoverIdx] ?? null) : null;

  return (
    <div
      ref={ref}
      onMouseLeave={() => setHoverIdx(null)}
      style={{ position: "relative", width: "100%", height, userSelect: "none" }}
    >
      <div
        style={{
          display: "flex",
          gap: 14,
          fontSize: 12,
          color: textColor,
          paddingLeft: 4,
          height: 20,
          alignItems: "center",
        }}
      >
        <span>
          <span
            style={{
              display: "inline-block",
              width: 8,
              height: 8,
              marginRight: 5,
              borderRadius: 2,
              background: token.colorPrimary,
            }}
          />
          p50
        </span>
        <span>
          <span
            style={{
              display: "inline-block",
              width: 8,
              height: 8,
              marginRight: 5,
              borderRadius: 2,
              background: token.colorWarning,
            }}
          />
          p95
        </span>
      </div>
      <svg
        width={width}
        height={Math.max(40, height - 20)}
        viewBox={`0 0 ${width} ${Math.max(40, height - 20)}`}
        role="img"
        aria-label="p50 与 p95 耗时分组柱状图"
        style={{ display: "block" }}
      >
        {ticks.map((v, idx) => {
          const x = pad.left + (v / maxMs) * plotW;
          const svgH = Math.max(40, height - 20);
          return (
            <g key={`xt-${idx}`}>
              <line x1={x} x2={x} y1={6} y2={svgH - pad.bottom} stroke={gridColor} />
              <text
                x={x}
                y={svgH - 8}
                fill={textColor}
                fontSize={11}
                textAnchor={idx === ticks.length - 1 ? "end" : "middle"}
              >
                {formatRumMs(Math.round(v))}
              </text>
            </g>
          );
        })}

        {rows.map((row, idx) => {
          const yTop = 6 + idx * rowStep;
          const mid = yTop + rowStep / 2;
          const safeP50 = Number.isFinite(row.p50) ? Math.max(0, row.p50) : 0;
          const safeP95 = Number.isFinite(row.p95) ? Math.max(0, row.p95) : 0;
          const w50 = Math.max(0, (safeP50 / maxMs) * plotW);
          const w95 = Math.max(0, (safeP95 / maxMs) * plotW);
          const isHover = hoverIdx === idx;
          return (
            <g key={row.label} onMouseEnter={() => setHoverIdx(idx)} style={{ cursor: "default" }}>
              <rect
                x={0}
                y={yTop}
                width={width}
                height={rowStep}
                fill={isHover ? gridColor : "transparent"}
                fillOpacity={isHover ? 0.55 : 0}
              />
              <text x={pad.left - 8} y={mid + 4} fill={tipText} fontSize={11} textAnchor="end">
                {trimLabel(row.label)}
              </text>
              <rect
                x={pad.left}
                y={mid - barH - 1}
                width={w50}
                height={barH}
                rx={2}
                fill={token.colorPrimary}
              />
              <rect
                x={pad.left}
                y={mid + 1}
                width={w95}
                height={barH}
                rx={2}
                fill={token.colorWarning}
              />
            </g>
          );
        })}
      </svg>

      {hovered && hoverIdx != null ? (
        <div
          role="tooltip"
          style={{
            position: "absolute",
            right: 12,
            top: Math.max(24, Math.min(height - 78, 26 + hoverIdx * rowStep)),
            maxWidth: Math.max(180, width - 24),
            padding: "6px 10px",
            borderRadius: 6,
            background: tipBg,
            color: tipText,
            border: `1px solid ${gridColor}`,
            boxShadow: "0 4px 12px rgba(0,0,0,0.12)",
            fontSize: 12,
            lineHeight: 1.55,
            pointerEvents: "none",
            zIndex: 10,
            wordBreak: "break-all",
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: 2 }}>{hovered.label}</div>
          <div style={{ color: token.colorPrimary }}>p50：{formatRumMs(hovered.p50)}</div>
          <div style={{ color: token.colorWarning }}>p95：{formatRumMs(hovered.p95)}</div>
        </div>
      ) : null}
    </div>
  );
}
