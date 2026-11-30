import { FlagOutlined } from "@ant-design/icons";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent, ReactNode, RefObject } from "react";
import type { StrongholdCommunity } from "@/features/platforms/skland/api/strongholdApi";
import { BattleIcon, VersionBadge } from "./StrongholdBattleUI";
import { StrongholdDiaryEffectPopup } from "./StrongholdDiaryEffectPopup";
import { EffectCaption } from "./StrongholdEffectPopup";
import { diaryEffectVersion } from "./strongholdVersion";
import diaryStyles from "./StrongholdDiary.module.css";
import styles from "./StrongholdDiaryChart.module.css";

type Effect = StrongholdCommunity["strategies" | "covenants"][number];
type Kind = "strategy" | "bond";
type Contribution = { id: number | "unattributed"; name: string; count: number; color: string };
export type DiaryMemberPalette = ReadonlyMap<number, { id: number; name: string; color: string }>;
type EffectColumn = {
  key: string;
  id: string;
  effect: Effect;
  name: string;
  version: string;
  stack: Contribution[];
  details?: ReactNode;
};
type RangePart = "window" | "start" | "end";

const countFormat = new Intl.NumberFormat("zh-CN");
const shareFormat = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const unattributed = { id: "unattributed", name: "未归属视角", color: "#787e84" } as const;
const chartLabels = {
  strategy: { name: "策略", action: "使用", axis: "场次（按战报视角）" },
  bond: { name: "盟约", action: "激活", axis: "激活场次（按战报视角）" },
};
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function ChartTotals({ column, total, kind }: { column: EffectColumn; total: number; kind: Kind }) {
  const { effect, stack, details } = column;
  return (
    <>
      <EffectCaption>
        {countFormat.format(effect.count)} 次{kind === "bond" ? "激活" : ""} ·{" "}
        {kind === "bond" ? "占全部激活的 " : ""}
        {shareFormat.format(total ? effect.count / total : 0)}
      </EffectCaption>
      {stack.length > 0 && (
        <ul className={diaryStyles.contributions} aria-label="成员提供的场次">
          {stack.map(({ id, name, count, color }) => (
            <li key={id}>
              <span className={styles.memberLabel}>
                <i
                  className={styles.swatch}
                  style={{ backgroundColor: color }}
                  aria-hidden="true"
                />
                {name}
              </span>
              <span>{countFormat.format(count)} 次</span>
            </li>
          ))}
        </ul>
      )}
      {details}
    </>
  );
}

function ChartRange({
  name,
  viewport,
  first,
  visible,
  length,
  onRange,
}: {
  name: string;
  viewport: RefObject<HTMLDivElement>;
  first: number;
  visible: number;
  length: number;
  onRange: (first: number, visible?: number) => void;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    part: RangePart;
    origin: number;
    start: number;
    end: number;
    scale: number;
  }>();
  const start = Math.round(first);
  const end = start + visible;

  useEffect(() => {
    const track = rail.current;
    if (!track) return;
    function wheel(event: WheelEvent) {
      const scroller = viewport.current;
      const delta = event.deltaX || (event.shiftKey ? event.deltaY : 0);
      if (!scroller || !delta || event.ctrlKey) return;
      event.preventDefault();
      const unit = event.deltaMode === 2 ? scroller.clientWidth : event.deltaMode === 1 ? 16 : 1;
      scroller.scrollLeft += delta * unit;
    }
    track.addEventListener("wheel", wheel, { passive: false });
    return () => track.removeEventListener("wheel", wheel);
  }, [viewport]);

  function adjust(part: RangePart, start: number, end: number, delta: number) {
    if (part === "start") {
      const next = clamp(start + delta, 0, end - 1);
      onRange(next, end - next);
    } else if (part === "end") {
      onRange(start, clamp(end + delta, start + 1, length) - start);
    } else {
      onRange(clamp(start + delta, 0, length - (end - start)));
    }
  }

  function begin(event: PointerEvent<HTMLElement>, part: RangePart, recenter = false) {
    if (!event.isPrimary || event.button !== 0 || !rail.current) return;
    event.stopPropagation();
    const bounds = rail.current.getBoundingClientRect();
    if (!bounds.width) return;
    const scale = length / bounds.width;
    const anchored = recenter
      ? clamp(Math.round((event.clientX - bounds.left) * scale - visible / 2), 0, length - visible)
      : start;
    if (recenter) onRange(anchored);
    drag.current = { part, origin: event.clientX, start: anchored, end: anchored + visible, scale };
    rail.current.setPointerCapture(event.pointerId);
  }

  function keyboard(event: KeyboardEvent<HTMLElement>, part: RangePart) {
    let delta: number;
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowDown":
        delta = -1;
        break;
      case "ArrowRight":
      case "ArrowUp":
        delta = 1;
        break;
      case "Home":
        delta = -length;
        break;
      case "End":
        delta = length;
        break;
      default:
        return;
    }
    event.preventDefault();
    adjust(part, start, end, delta);
  }

  const left = `${(100 * first) / length}%`;
  const right = `${(100 * (first + visible)) / length}%`;
  return (
    <div
      ref={rail}
      className={styles.rail}
      onPointerDown={(event) => begin(event, "window", true)}
      onPointerMove={(event) => {
        if (!event.isPrimary || !drag.current) return;
        const { part, start, end, origin, scale } = drag.current;
        adjust(part, start, end, Math.round((event.clientX - origin) * scale));
      }}
      onLostPointerCapture={() => {
        drag.current = undefined;
      }}
    >
      <div
        role="slider"
        className={styles.rangeWindow}
        style={{ insetInlineStart: left, inlineSize: `${(100 * visible) / length}%` }}
        tabIndex={visible === length ? -1 : 0}
        aria-label={`平移${name}显示范围`}
        aria-valuemin={1}
        aria-valuemax={length - visible + 1}
        aria-valuenow={start + 1}
        aria-valuetext={`第 ${start + 1} 至 ${end} 项，共 ${length} 项`}
        aria-disabled={visible === length}
        onPointerDown={(event) => begin(event, "window")}
        onKeyDown={(event) => keyboard(event, "window")}
      />
      <div
        role="slider"
        className={`${styles.thumb} ${styles.thumbStart}`}
        style={{ insetInlineStart: left }}
        tabIndex={0}
        aria-label={`${name}显示起点`}
        aria-valuemin={1}
        aria-valuemax={end}
        aria-valuenow={start + 1}
        onPointerDown={(event) => begin(event, "start")}
        onKeyDown={(event) => keyboard(event, "start")}
      />
      <div
        role="slider"
        className={`${styles.thumb} ${styles.thumbEnd}`}
        style={{ insetInlineStart: right }}
        tabIndex={0}
        aria-label={`${name}显示终点`}
        aria-valuemin={start + 1}
        aria-valuemax={length}
        aria-valuenow={end}
        onPointerDown={(event) => begin(event, "end")}
        onKeyDown={(event) => keyboard(event, "end")}
      />
    </div>
  );
}

function ChartPlot({
  kind,
  columns,
  total,
  showVersions,
}: {
  kind: Kind;
  columns: EffectColumn[];
  total: number;
  showVersions: boolean;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [range, setRange] = useState<{ first: number; visible?: number }>({ first: 0 });
  const length = columns.length;
  const visible = clamp(range.visible ?? Math.floor(width / 88), 1, length);
  const first = clamp(range.first, 0, length - visible);

  useLayoutEffect(() => {
    const scroller = viewport.current;
    if (!scroller) return;
    const measure = () => setWidth(scroller.clientWidth);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const scroller = viewport.current;
    if (!scroller) return;
    const offset = (first * width) / visible;
    if (Math.abs(scroller.scrollLeft - offset) >= 1) scroller.scrollLeft = offset;
  }, [first, width, visible, length]);

  const { name: chartName, action } = chartLabels[kind];
  const highest = Math.max(1, ...columns.map(({ effect }) => effect.count));
  const step = Math.ceil(highest / 4);
  const axisMax = step * Math.ceil(highest / step);
  const ticks = Array.from({ length: axisMax / step + 1 }, (_, index) => index * step).reverse();

  return (
    <div className={styles.plot} role="group" aria-label={`${chartName}${action}堆叠柱状图`}>
      <div className={styles.ticks} aria-hidden="true">
        {ticks.map((tick) => (
          <span key={tick}>{countFormat.format(tick)}</span>
        ))}
      </div>
      <div className={styles.rules} aria-hidden="true">
        {ticks.map((tick) => (
          <span key={tick} />
        ))}
      </div>
      <div
        className={styles.viewport}
        ref={viewport}
        data-overlay-scrollbar="hidden"
        onScroll={(event) => {
          const { scrollLeft, clientWidth } = event.currentTarget;
          if (clientWidth)
            setRange((previous) => ({ ...previous, first: (scrollLeft * visible) / clientWidth }));
        }}
      >
        <div
          className={styles.columns}
          style={{
            inlineSize: `${(100 * length) / visible}%`,
            gridTemplateColumns: `repeat(${length}, minmax(0, 1fr))`,
          }}
        >
          {columns.map((column) => {
            const { key, id, name, effect, version, stack } = column;
            const count = countFormat.format(effect.count);
            return (
              <StrongholdDiaryEffectPopup
                key={key}
                className={styles.column}
                label={`${name}${showVersions ? ` · ${version}` : ""}，${count} 次`}
                kind={kind}
                effect={effect}
                fallbackName={id}
                fallbackVersion={version}
                totals={<ChartTotals column={column} total={total} kind={kind} />}
              >
                <span className={styles.bar} aria-hidden="true">
                  <span
                    className={styles.stack}
                    style={{ height: `${(100 * effect.count) / axisMax}%` }}
                  >
                    <span className={styles.value}>{count}</span>
                    {stack.map(({ id, color, count }) => (
                      <span
                        key={id}
                        className={styles.segment}
                        style={{ flexGrow: count, backgroundColor: color }}
                      />
                    ))}
                  </span>
                </span>
                <span className={styles.category} aria-hidden="true">
                  <span>{name}</span>
                  {showVersions && (
                    <VersionBadge className={styles.columnVersion} label={version} />
                  )}
                </span>
              </StrongholdDiaryEffectPopup>
            );
          })}
        </div>
      </div>
      {length > 1 && (
        <div className={styles.navigator}>
          <ChartRange
            name={chartName}
            viewport={viewport}
            first={first}
            visible={visible}
            length={length}
            onRange={(first, visible) =>
              setRange((previous) => ({ first, visible: visible ?? previous.visible }))
            }
          />
        </div>
      )}
    </div>
  );
}

export function StrongholdDiaryChart<T extends Effect>({
  kind,
  effects,
  palette,
  versionFor,
  detailsFor,
  footer,
}: {
  kind: Kind;
  effects: readonly T[];
  palette: DiaryMemberPalette;
  versionFor: (key?: string | null) => string;
  detailsFor?: (effect: T) => ReactNode;
  footer?: ReactNode;
}) {
  const { name: chartName, action, axis } = chartLabels[kind];
  const total = effects.reduce((sum, effect) => sum + effect.count, 0);
  const showVersions = new Set(effects.map(({ version_key }) => version_key)).size > 1;
  const contributingMembers = new Set<number>();
  let hasUnattributed = false;
  const columns = effects.map((effect): EffectColumn => {
    const id = "strategy_id" in effect ? effect.strategy_id : effect.bond_id;
    const stack: Contribution[] = [...(effect.contributors ?? [])]
      .sort((a, b) => a.member.id - b.member.id)
      .map(({ member, count }) => {
        contributingMembers.add(member.id);
        return { ...palette.get(member.id)!, count };
      });
    const shared = effect.unattributed_count ?? effect.count;
    if (shared > 0) {
      stack.push({ ...unattributed, count: shared });
      hasUnattributed = true;
    }
    return {
      key: JSON.stringify([effect.version_key, id]),
      id,
      name: effect.name || id,
      version: diaryEffectVersion(effect, versionFor),
      effect,
      stack,
      details: detailsFor?.(effect),
    };
  });
  columns.sort((a, b) => b.effect.count - a.effect.count);
  const legend = [
    ...[...palette.values()].filter(({ id }) => contributingMembers.has(id)),
    ...(hasUnattributed ? [unattributed] : []),
  ];

  return (
    <section className={diaryStyles.band} aria-label={`${chartName}统计`}>
      <header className={diaryStyles.heading}>
        <h3>{chartName}</h3>
        {columns.length > 0 && (
          <span>
            {columns.length} 种 · {countFormat.format(total)} 次{action}
          </span>
        )}
      </header>
      {columns.length ? (
        <div className={styles.layout}>
          <div className={styles.main}>
            <div className={styles.chartHeader}>
              <span>{axis}</span>
              {legend.length > 0 && (
                <ul className={styles.legend} aria-label="用户堆叠图例">
                  {legend.map(({ id, name, color }) => (
                    <li key={id} className={styles.memberLabel}>
                      <i
                        className={styles.swatch}
                        style={{ backgroundColor: color }}
                        aria-hidden="true"
                      />
                      {name}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <ChartPlot kind={kind} columns={columns} total={total} showVersions={showVersions} />
          </div>
          <div className={styles.ranking}>
            <h4>{action}次数前五</h4>
            <ol aria-label={`${chartName}${action}前五名`}>
              {columns.slice(0, 5).map((column, index) => {
                const { key, id, effect, name, version } = column;
                return (
                  <li key={key}>
                    <StrongholdDiaryEffectPopup
                      className={styles.rankEntry}
                      label={`第 ${index + 1} 名，${name}${showVersions ? ` · ${version}` : ""}，${countFormat.format(effect.count)} 次`}
                      kind={kind}
                      effect={effect}
                      fallbackName={id}
                      fallbackVersion={version}
                      totals={<ChartTotals column={column} total={total} kind={kind} />}
                    >
                      <span className={styles.place}>{index + 1}</span>
                      <BattleIcon
                        kind={kind}
                        src={effect.icon_url}
                        fallback={kind === "strategy" ? <FlagOutlined /> : undefined}
                      />
                      <strong className={styles.rankName}>{name}</strong>
                      <span className={styles.rankCount}>
                        {countFormat.format(effect.count)} <small>次</small>
                      </span>
                      {showVersions && (
                        <VersionBadge className={styles.rankVersion} label={version} />
                      )}
                    </StrongholdDiaryEffectPopup>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      ) : (
        <p className={diaryStyles.empty}>
          当前筛选暂无{chartName}资料或{action}记录
        </p>
      )}
      {footer}
    </section>
  );
}
