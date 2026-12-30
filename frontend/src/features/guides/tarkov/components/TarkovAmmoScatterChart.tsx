import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TarkovAmmoItem } from "@/features/guides/tarkov/api/guidesApi";
import {
  ARMOR_EFFECT_COLORS,
  ARMOR_EFFECT_ESTIMATED_TITLE,
  ARMOR_EFFECT_LABELS,
  armorEffectsForAmmo,
  type ArmorEffectLevel,
} from "@/features/guides/tarkov/model/tarkovAmmoArmorEffect";
import {
  ammoProjectileCount,
  ammoTotalDamage,
  distinctCaliberColor,
} from "@/features/guides/tarkov/model/tarkovAmmoScatter";

const DEFAULT_HEIGHT = 520;
const DEFAULT_WIDTH = 720;
const PAD = { top: 20, right: 20, bottom: 48, left: 58 };
const POINT_R = 5;
const POINT_R_HOVER = 8;
const POINT_R_HIGHLIGHT = 11;
const HIT_RADIUS_PX = 20;
const TOOLTIP_WIDTH = 344;

export type AmmoScatterColorField = "caliber" | "name" | "short_name";

function colorKeyOf(row: TarkovAmmoItem, field: AmmoScatterColorField): string {
  if (field === "caliber") return row.caliber;
  if (field === "short_name") return row.short_name || row.name || row.id;
  return row.name || row.short_name || row.id;
}

function buildAxisTicks(maxVal: number, spanPx: number, minGapPx: number): number[] {
  const safeMax = Number.isFinite(maxVal) && maxVal > 0 ? maxVal : 10;
  const rawCount = Math.floor(safeMax / 10) + 1;
  const stepMult = Math.max(1, Math.ceil((rawCount * minGapPx) / Math.max(spanPx, 1)));
  const step = 10 * stepMult;
  const ticks: number[] = [];
  for (let v = 0; v <= safeMax + 1e-9; v += step) {
    ticks.push(v);
  }
  return ticks;
}

type Props = {
  data: TarkovAmmoItem[];
  colorField?: AmmoScatterColorField;
  /** 色域顺序；缺省则从当前 data 推。口径页传入全量口径以免筛选时变色。 */
  colorDomain?: string[];
  axisMax: { x: number; y: number };
  height?: number;
  onAmmoClick?: (ammo: TarkovAmmoItem) => void;
  /** 列表悬停时放大对应色点；图上悬停请走 onHoverAmmo，避免重绘打断 tooltip */
  highlightedId?: string | null;
  onHoverAmmo?: (ammo: TarkovAmmoItem | null) => void;
};

type AmmoWithMeta = TarkovAmmoItem & {
  unknown_fields?: string[];
  projectile_count?: number | null;
};

function isCoordUnknown(
  ammo: AmmoWithMeta,
  field: "penetration" | "damage" | "armor_damage",
): boolean {
  if (ammo.unknown_fields?.includes(field)) return true;
  const val = ammo[field];
  return val == null || !Number.isFinite(Number(val));
}

type PlottedPoint = {
  ammo: TarkovAmmoItem;
  cx: number;
  cy: number;
  color: string;
  penetration: number;
  damage: number;
  unitDamage: number;
  projectileCount: number;
  armorDamage: number | null;
};

export function TarkovAmmoScatterChart({
  data,
  colorField = "caliber",
  colorDomain,
  axisMax,
  height = DEFAULT_HEIGHT,
  onAmmoClick,
  highlightedId,
  onHoverAmmo,
}: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const lastNavRef = useRef<{ id: string; at: number }>({ id: "", at: 0 });
  const lastHoverIdRef = useRef<string | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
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

  const maxX = Number.isFinite(axisMax.x) && axisMax.x > 0 ? axisMax.x : 70;
  const maxY = Number.isFinite(axisMax.y) && axisMax.y > 0 ? axisMax.y : 120;
  const plotW = Math.max(40, width - PAD.left - PAD.right);
  const plotH = Math.max(40, height - PAD.top - PAD.bottom);

  const colorMap = useMemo(() => {
    const domain = colorDomain?.length
      ? colorDomain
      : Array.from(new Set(data.map((row) => colorKeyOf(row, colorField)))).sort((a, b) =>
          a.localeCompare(b, "zh", { numeric: true }),
        );
    const map = new Map<string, string>();
    domain.forEach((key, idx) => {
      map.set(key, distinctCaliberColor(idx));
    });
    return map;
  }, [colorDomain, colorField, data]);

  const points = useMemo<PlottedPoint[]>(() => {
    const activeId = (highlightedId || "").trim();
    const mapped: PlottedPoint[] = [];
    for (const ammo of data) {
      const meta = ammo as AmmoWithMeta;
      // RF-091: 穿透或伤害未知时排除该散点，不将缺失值绘制到 (0,0)。
      if (isCoordUnknown(meta, "penetration") || isCoordUnknown(meta, "damage")) {
        continue;
      }
      const penetration = Number(ammo.penetration);
      const unitDamage = Number(ammo.damage);
      const projectileCount = ammoProjectileCount(meta);
      const damage = ammoTotalDamage({ damage: unitDamage, projectile_count: projectileCount });
      const armorDamage = isCoordUnknown(meta, "armor_damage") ? null : Number(ammo.armor_damage);
      const cx = PAD.left + (Math.max(0, Math.min(maxX, penetration)) / maxX) * plotW;
      const cy = PAD.top + (1 - Math.max(0, Math.min(maxY, damage)) / maxY) * plotH;
      const color = colorMap.get(colorKeyOf(ammo, colorField)) ?? distinctCaliberColor(0);
      mapped.push({
        ammo,
        cx,
        cy,
        color,
        penetration,
        damage,
        unitDamage,
        projectileCount,
        armorDamage,
      });
    }
    if (!activeId) return mapped;
    const rest: PlottedPoint[] = [];
    const hi: PlottedPoint[] = [];
    for (const pt of mapped) {
      if (pt.ammo.id === activeId) hi.push(pt);
      else rest.push(pt);
    }
    return [...rest, ...hi];
  }, [colorField, colorMap, data, highlightedId, maxX, maxY, plotH, plotW]);

  const xTicks = useMemo(() => buildAxisTicks(maxX, plotW, 34), [maxX, plotW]);
  const yTicks = useMemo(() => buildAxisTicks(maxY, plotH, 24), [maxY, plotH]);
  const xGridTicks = useMemo(() => buildAxisTicks(maxX, plotW, 18), [maxX, plotW]);
  const yGridTicks = useMemo(() => buildAxisTicks(maxY, plotH, 16), [maxY, plotH]);

  const findNearest = useCallback(
    (clientX: number, clientY: number): PlottedPoint | null => {
      const el = wrapRef.current;
      if (!el || !points.length) return null;
      const rect = el.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      let best: PlottedPoint | null = null;
      let bestDist = HIT_RADIUS_PX;
      // 反向遍历：叠在最上层的点距离相等时优先命中
      for (let i = points.length - 1; i >= 0; i -= 1) {
        const pt = points[i]!;
        const d = Math.hypot(pt.cx - x, pt.cy - y);
        if (d <= bestDist) {
          bestDist = d;
          best = pt;
        }
      }
      return best;
    },
    [points],
  );

  const hovered = useMemo(
    () => (hoveredId ? (points.find((pt) => pt.ammo.id === hoveredId) ?? null) : null),
    [hoveredId, points],
  );

  useEffect(() => {
    if (hoveredId && !hovered) {
      setHoveredId(null);
      if (lastHoverIdRef.current !== null) {
        lastHoverIdRef.current = null;
        onHoverAmmo?.(null);
      }
    }
  }, [hoveredId, hovered, onHoverAmmo]);

  const notifyHover = useCallback(
    (pt: PlottedPoint | null) => {
      const nextId = pt?.ammo.id ?? null;
      setHoveredId((prev) => (prev === nextId ? prev : nextId));
      if (lastHoverIdRef.current !== nextId) {
        lastHoverIdRef.current = nextId;
        onHoverAmmo?.(pt?.ammo ?? null);
      }
    },
    [onHoverAmmo],
  );

  const handleMouseMove = useCallback(
    (ev: React.MouseEvent<HTMLDivElement>) => {
      notifyHover(findNearest(ev.clientX, ev.clientY));
    },
    [findNearest, notifyHover],
  );

  const handleMouseLeave = useCallback(() => {
    notifyHover(null);
  }, [notifyHover]);

  const handleClick = useCallback(
    (ev: React.MouseEvent<HTMLDivElement>) => {
      if (!onAmmoClick) return;
      const hit = findNearest(ev.clientX, ev.clientY);
      if (!hit) return;
      const now = Date.now();
      if (lastNavRef.current.id === hit.ammo.id && now - lastNavRef.current.at < 400) {
        return;
      }
      lastNavRef.current = { id: hit.ammo.id, at: now };
      onAmmoClick(hit.ammo);
    },
    [findNearest, onAmmoClick],
  );

  const handleKeyDown = useCallback(
    (ev: React.KeyboardEvent<HTMLDivElement>) => {
      if (!onAmmoClick || !hovered) return;
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      const now = Date.now();
      if (lastNavRef.current.id === hovered.ammo.id && now - lastNavRef.current.at < 400) {
        return;
      }
      lastNavRef.current = { id: hovered.ammo.id, at: now };
      onAmmoClick(hovered.ammo);
    },
    [hovered, onAmmoClick],
  );

  const activeHighlightId = (highlightedId || "").trim();
  const clickable = Boolean(onAmmoClick);

  const tooltipPos = useMemo(() => {
    if (!hovered) return null;
    const tipW = Math.min(TOOLTIP_WIDTH, Math.max(180, width - 16));
    const left = Math.max(8, Math.min(width - tipW - 8, hovered.cx - tipW / 2));
    const placeBelow = hovered.cy < 170;
    const top = placeBelow ? hovered.cy + 16 : hovered.cy - 16;
    return { left, top, width: tipW, placeBelow };
  }, [hovered, width]);

  const tooltipEffects = useMemo(
    () =>
      hovered && hovered.armorDamage != null
        ? armorEffectsForAmmo(hovered.penetration, hovered.armorDamage)
        : null,
    [hovered],
  );

  const wrapStyle = {
    position: "relative" as const,
    width: "100%",
    height,
    background: "#141414",
    userSelect: "none" as const,
    outline: "none",
    cursor: clickable && hovered ? "pointer" : "default",
  };

  const chartContent = (
    <>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="弹药穿透与伤害散点图"
        style={{
          display: "block",
        }}
      >
        <rect x={PAD.left} y={PAD.top} width={plotW} height={plotH} fill="#141414" />

        {xGridTicks.map((v) => {
          const x = PAD.left + (v / maxX) * plotW;
          return (
            <line
              key={`xg-${v}`}
              x1={x}
              x2={x}
              y1={PAD.top}
              y2={PAD.top + plotH}
              stroke="#1f1f1f"
              strokeWidth={1}
            />
          );
        })}
        {yGridTicks.map((v) => {
          const y = PAD.top + (1 - v / maxY) * plotH;
          return (
            <line
              key={`yg-${v}`}
              x1={PAD.left}
              x2={PAD.left + plotW}
              y1={y}
              y2={y}
              stroke="#1f1f1f"
              strokeWidth={1}
            />
          );
        })}

        <line
          x1={PAD.left}
          x2={PAD.left + plotW}
          y1={PAD.top + plotH}
          y2={PAD.top + plotH}
          stroke="#2a2a2a"
          strokeWidth={1}
        />
        <line
          x1={PAD.left}
          x2={PAD.left}
          y1={PAD.top}
          y2={PAD.top + plotH}
          stroke="#2a2a2a"
          strokeWidth={1}
        />

        {xTicks.map((v) => {
          const x = PAD.left + (v / maxX) * plotW;
          return (
            <g key={`xt-${v}`}>
              <line
                x1={x}
                x2={x}
                y1={PAD.top + plotH}
                y2={PAD.top + plotH + 4}
                stroke="#2a2a2a"
                strokeWidth={1}
              />
              <text x={x} y={PAD.top + plotH + 17} fill="#8a8a8a" fontSize={11} textAnchor="middle">
                {v}
              </text>
            </g>
          );
        })}

        {yTicks.map((v) => {
          const y = PAD.top + (1 - v / maxY) * plotH;
          return (
            <g key={`yt-${v}`}>
              <line
                x1={PAD.left - 4}
                x2={PAD.left}
                y1={y}
                y2={y}
                stroke="#2a2a2a"
                strokeWidth={1}
              />
              <text x={PAD.left - 8} y={y + 4} fill="#8a8a8a" fontSize={11} textAnchor="end">
                {v}
              </text>
            </g>
          );
        })}

        <text
          x={PAD.left + plotW / 2}
          y={height - 10}
          fill="#8a8a8a"
          fontSize={12}
          textAnchor="middle"
        >
          穿透 (Penetration)
        </text>
        <text
          x={16}
          y={PAD.top + plotH / 2}
          fill="#8a8a8a"
          fontSize={12}
          textAnchor="middle"
          transform={`rotate(-90 16 ${PAD.top + plotH / 2})`}
        >
          伤害 (Damage)
        </text>

        {points.map((pt) => {
          const isHi = activeHighlightId !== "" && pt.ammo.id === activeHighlightId;
          const isHover = hovered?.ammo.id === pt.ammo.id;
          const r = isHi ? POINT_R_HIGHLIGHT : isHover ? POINT_R_HOVER : POINT_R;
          return (
            <circle
              key={pt.ammo.id}
              cx={pt.cx}
              cy={pt.cy}
              r={r}
              fill={pt.color}
              stroke={isHover || isHi ? "#f2f2f2" : "rgba(13,13,13,0.55)"}
              strokeWidth={isHover || isHi ? 1.5 : 1}
            />
          );
        })}
      </svg>

      {hovered && tooltipPos ? (
        <div
          role="tooltip"
          style={{
            position: "absolute",
            left: tooltipPos.left,
            top: tooltipPos.top,
            transform: tooltipPos.placeBelow ? "none" : "translateY(-100%)",
            width: tooltipPos.width,
            padding: "10px 12px",
            boxSizing: "border-box",
            background: "#161616",
            color: "#f2f2f2",
            border: "1px solid #2a2a2a",
            pointerEvents: "none",
            zIndex: 10,
          }}
        >
          <div
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: "#f2f2f2",
              marginBottom: 8,
              lineHeight: 1.35,
              wordBreak: "break-word",
            }}
          >
            {hovered.ammo.name || hovered.ammo.short_name || hovered.ammo.id || "—"}
          </div>
          <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
            <div
              style={{
                flex: "0 0 72px",
                fontSize: 12,
                color: "#c8c8c8",
                lineHeight: 1.7,
              }}
            >
              <div>穿透　{hovered.penetration}</div>
              <div>
                伤害　
                {hovered.projectileCount > 1
                  ? `${hovered.projectileCount}×${hovered.unitDamage}=${hovered.damage}`
                  : hovered.damage}
              </div>
              <div>对甲　{hovered.armorDamage ?? "—"}</div>
            </div>
            {tooltipEffects ? (
              <div style={{ flex: "0 0 auto" }} aria-label={ARMOR_EFFECT_ESTIMATED_TITLE}>
                <div style={{ fontSize: 11, color: "#8a8a8a", marginBottom: 4 }}>
                  {ARMOR_EFFECT_ESTIMATED_TITLE}
                </div>
                <div style={{ display: "flex", gap: 2, width: 226 }}>
                  {tooltipEffects.map((level: ArmorEffectLevel, idx) => {
                    const { bg, fg } = ARMOR_EFFECT_COLORS[level];
                    const label = ARMOR_EFFECT_LABELS[level];
                    return (
                      <div
                        key={idx}
                        style={{
                          width: 36,
                          flex: "0 0 36px",
                          boxSizing: "border-box",
                          background: bg,
                          color: fg,
                          borderRadius: 3,
                          padding: "4px 0",
                          textAlign: "center",
                          lineHeight: 1.15,
                        }}
                      >
                        <div style={{ fontSize: 10, opacity: 0.9 }}>{idx + 1}级</div>
                        <div style={{ fontSize: 11, fontWeight: 600, marginTop: 2 }}>{label}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );

  if (clickable) {
    return (
      <div
        ref={wrapRef}
        role="button"
        tabIndex={0}
        aria-label="弹药穿透与伤害散点图"
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        style={wrapStyle}
      >
        {chartContent}
      </div>
    );
  }

  return (
    <div
      ref={wrapRef}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      style={wrapStyle}
    >
      {chartContent}
    </div>
  );
}
