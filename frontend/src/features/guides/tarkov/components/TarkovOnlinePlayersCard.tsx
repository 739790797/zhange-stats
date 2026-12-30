import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  fetchTarkovOnlinePlayers,
  type TarkovOnlinePlayersRange,
} from "@/features/guides/tarkov/api/guidesApi";
import {
  buildOnlineChartGeometry,
  formatPlayerCount,
  type ChartPoint,
} from "@/features/guides/tarkov/model/tarkovOnlinePlayers";
import styles from "./TarkovOnlinePlayersCard.module.css";

const DEFAULT_WIDTH = 720;
const CHART_HEIGHT = 228;
const REFETCH_INTERVAL_MS = 5 * 60_000;
const TOOLTIP_WIDTH = 156;

const RANGE_OPTIONS: ReadonlyArray<{ value: TarkovOnlinePlayersRange; label: string }> = [
  { value: "today", label: "今天" },
  { value: "week", label: "本周" },
];

export function TarkovOnlinePlayersCard() {
  const gradientId = useId();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [range, setRange] = useState<TarkovOnlinePlayersRange>("today");
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const query = useQuery({
    queryKey: ["guides-tarkov-online-players", range],
    queryFn: ({ signal }) => fetchTarkovOnlinePlayers({ range, signal }),
    staleTime: 60_000,
    refetchInterval: REFETCH_INTERVAL_MS,
    retry: 1,
  });

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const measure = () => {
      const next = Math.round(el.clientWidth);
      if (next > 0) setWidth(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const data = query.data;
  const rawPoints = useMemo(() => data?.points ?? [], [data?.points]);
  const geometry = useMemo(
    () =>
      buildOnlineChartGeometry(rawPoints, width, CHART_HEIGHT, {
        range,
        windowStart: data?.window_start || undefined,
        windowEnd: data?.window_end || undefined,
      }),
    [rawPoints, width, range, data?.window_start, data?.window_end],
  );

  useEffect(() => {
    setActiveIndex(null);
  }, [range]);

  useEffect(() => {
    if (activeIndex !== null && (activeIndex < 0 || activeIndex >= geometry.points.length)) {
      setActiveIndex(null);
    }
  }, [activeIndex, geometry.points.length]);

  const activePoint: ChartPoint | null =
    activeIndex !== null ? (geometry.points[activeIndex] ?? null) : null;

  const findNearestByX = useCallback(
    (clientX: number): number | null => {
      const el = wrapRef.current;
      const pts = geometry.points;
      if (!el || pts.length === 0) return null;
      const rect = el.getBoundingClientRect();
      const x = clientX - rect.left;
      let bestIdx = 0;
      let bestDist = Math.abs(pts[0]!.x - x);
      for (let i = 1; i < pts.length; i += 1) {
        const dist = Math.abs(pts[i]!.x - x);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      // 无数据空白时段不误吸到远处的数据点
      const hitRadiusPx = Math.max(24, geometry.plotW / 18);
      return bestDist <= hitRadiusPx ? bestIdx : null;
    },
    [geometry.points, geometry.plotW],
  );

  const handleMouseMove = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const idx = findNearestByX(event.clientX);
      setActiveIndex((prev) => (prev === idx ? prev : idx));
    },
    [findNearestByX],
  );

  const handleMouseLeave = useCallback(() => {
    setActiveIndex(null);
  }, []);

  const handleFocus = useCallback(() => {
    if (geometry.points.length > 0) {
      setActiveIndex(geometry.points.length - 1);
    }
  }, [geometry.points.length]);

  const handleBlur = useCallback(() => {
    setActiveIndex(null);
  }, []);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const count = geometry.points.length;
      if (count === 0) return;
      if (event.key === "Escape") {
        setActiveIndex(null);
        return;
      }
      if (event.key === "Home") {
        event.preventDefault();
        setActiveIndex(0);
        return;
      }
      if (event.key === "End") {
        event.preventDefault();
        setActiveIndex(count - 1);
        return;
      }
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        const delta = event.key === "ArrowLeft" ? -1 : 1;
        setActiveIndex((prev) => {
          if (prev === null) return count - 1;
          return Math.max(0, Math.min(count - 1, prev + delta));
        });
      }
    },
    [geometry.points.length],
  );

  const tooltipPos = useMemo(() => {
    if (!activePoint) return null;
    const tipW = Math.min(TOOLTIP_WIDTH, Math.max(120, width - 16));
    const left = Math.max(8, Math.min(width - tipW - 8, activePoint.x - tipW / 2));
    const placeBelow = activePoint.y < 60;
    const top = placeBelow ? activePoint.y + 12 : activePoint.y - 12;
    return { left, top, width: tipW, placeBelow };
  }, [activePoint, width]);

  const sourceStatus = query.isError ? "error" : (data?.source_status ?? "unsynced");
  const isDegraded = sourceStatus === "degraded" || Boolean(data?.stale);
  const isUnavailable = sourceStatus === "error" && data?.current_players == null;
  const statusTag = isUnavailable
    ? "数据源暂不可用"
    : isDegraded
      ? "更新延迟 · 展示历史"
      : sourceStatus === "unsynced" && data?.current_players == null
        ? "等待首次采样"
        : null;

  const peakVal = data?.peak ?? data?.peak_24h;
  const avgVal = data?.avg ?? data?.avg_24h;
  const rangeLabel = range === "week" ? "本周峰值" : "今日峰值";
  const subText = `${rangeLabel} ${formatPlayerCount(peakVal)} · 均值 ${formatPlayerCount(avgVal)} · 数据源 Steam`;
  const latest = geometry.lastPoint;

  return (
    <section className={styles.card} aria-label="塔科夫在线人数">
      <div className={styles.header}>
        <div className={styles.headerLeft}>
          <div className={styles.titleRow}>
            <span className={styles.titleBar} aria-hidden />
            <h2 className={styles.title}>塔科夫在线人数</h2>
            {statusTag ? (
              <span className={`${styles.statusTag} ${isUnavailable ? styles.statusError : ""}`}>
                {statusTag}
              </span>
            ) : null}
          </div>
          <div className={styles.metricRow}>
            <span className={styles.currentValue}>
              {query.isLoading && !data ? "—" : formatPlayerCount(data?.current_players)}
            </span>
          </div>
          <p className={styles.meta}>{subText}</p>
        </div>

        <div className={styles.rangeSwitch} role="group" aria-label="统计周期">
          {RANGE_OPTIONS.map((opt) => {
            const active = range === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                className={`${styles.rangeBtn} ${active ? styles.rangeBtnActive : ""}`}
                aria-pressed={active}
                onClick={() => setRange(opt.value)}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div
        ref={wrapRef}
        className={styles.chartWrap}
        tabIndex={geometry.points.length > 0 ? 0 : undefined}
        role="slider"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, geometry.points.length - 1)}
        aria-valuenow={geometry.points.length > 0 ? (activeIndex ?? geometry.points.length - 1) : 0}
        aria-valuetext={
          activePoint
            ? `${activePoint.tooltipLabel} ${formatPlayerCount(activePoint.playerCount)} 在线`
            : undefined
        }
        aria-label={
          geometry.points.length > 0
            ? "在线人数趋势图，可使用左右方向键切换数据点"
            : "在线人数趋势图"
        }
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
      >
        <svg
          width={geometry.width}
          height={geometry.height}
          viewBox={`0 0 ${geometry.width} ${geometry.height}`}
          className={styles.svg}
          aria-hidden
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="rgba(200, 147, 42, 0.34)" />
              <stop offset="100%" stopColor="rgba(200, 147, 42, 0)" />
            </linearGradient>
          </defs>

          {geometry.yTicks.map((tick, idx) => (
            <g key={`y-${idx}`}>
              <line
                x1={geometry.pad.left}
                x2={geometry.pad.left + geometry.plotW}
                y1={tick.y}
                y2={tick.y}
                stroke={
                  idx === geometry.yTicks.length - 1
                    ? "rgba(160, 162, 140, 0.28)"
                    : "rgba(160, 162, 140, 0.14)"
                }
                strokeWidth={1}
                strokeDasharray={idx === geometry.yTicks.length - 1 ? undefined : "3 3"}
              />
              <text
                x={geometry.pad.left - 8}
                y={tick.y + 4}
                textAnchor="end"
                className={styles.axisText}
              >
                {tick.label}
              </text>
            </g>
          ))}

          {geometry.dividers.map((div, idx) => (
            <line
              key={`div-${idx}`}
              x1={div.x}
              x2={div.x}
              y1={geometry.pad.top}
              y2={geometry.baselineY}
              stroke="rgba(160, 162, 140, 0.12)"
              strokeWidth={1}
              strokeDasharray="2 4"
            />
          ))}

          {geometry.xTicks.map((tick) => (
            <text
              key={tick.key}
              x={tick.x}
              y={geometry.height - 6}
              textAnchor={tick.anchor}
              className={styles.axisText}
            >
              {tick.label}
            </text>
          ))}

          {geometry.segments.map((seg, idx) => (
            <g key={`seg-${idx}`}>
              <path d={seg.areaPath} fill={`url(#${gradientId})`} />
              <path
                d={seg.linePath}
                fill="none"
                stroke="var(--hb-orange, #c8932a)"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </g>
          ))}

          {geometry.isolatedPoints.map((pt) => (
            <circle
              key={`iso-${pt.index}`}
              cx={pt.x}
              cy={pt.y}
              r={3}
              fill="var(--hb-orange, #c8932a)"
              stroke="var(--hb-panel, #22241a)"
              strokeWidth={1}
            />
          ))}

          {activePoint ? (
            <line
              x1={activePoint.x}
              x2={activePoint.x}
              y1={geometry.pad.top}
              y2={geometry.baselineY}
              stroke="rgba(200, 147, 42, 0.55)"
              strokeWidth={1}
              strokeDasharray="3 3"
            />
          ) : null}

          {latest ? (
            <g className={styles.latestDotGroup}>
              <circle
                cx={latest.x}
                cy={latest.y}
                r={8}
                fill="rgba(200, 147, 42, 0.22)"
                className={styles.latestPulse}
              />
              <circle
                cx={latest.x}
                cy={latest.y}
                r={3.5}
                fill="var(--zhange-color-accent-hover, #e0b45a)"
                stroke="var(--hb-panel, #22241a)"
                strokeWidth={1.5}
              />
            </g>
          ) : null}

          {activePoint ? (
            <circle
              cx={activePoint.x}
              cy={activePoint.y}
              r={5}
              fill="var(--hb-orange, #c8932a)"
              stroke="var(--hb-text, #eee9d6)"
              strokeWidth={1.5}
            />
          ) : null}
        </svg>

        {geometry.points.length === 0 ? (
          <div className={styles.emptyOverlay}>
            {query.isLoading
              ? "正在加载在线人数…"
              : isUnavailable
                ? "暂无法获取 Steam 在线人数，稍后自动重试"
                : range === "week"
                  ? "本周暂无采样数据"
                  : "今日暂无采样数据"}
          </div>
        ) : null}

        {activePoint && tooltipPos ? (
          <div
            role="tooltip"
            className={styles.tooltip}
            style={{
              left: tooltipPos.left,
              top: tooltipPos.top,
              width: tooltipPos.width,
              transform: tooltipPos.placeBelow ? "none" : "translateY(-100%)",
            }}
          >
            <div className={styles.tooltipTime}>{activePoint.tooltipLabel}</div>
            <div className={styles.tooltipVal}>
              {formatPlayerCount(activePoint.playerCount)} <span>在线</span>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
