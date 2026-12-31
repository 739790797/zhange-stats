import { useEffect, useMemo, useRef, useState } from "react";
import type {
  TarkovMapBoss,
  TarkovMapBtrStop,
  TarkovMapExtract,
  TarkovMapLock,
  TarkovMapLootContainer,
  TarkovMapLootLoose,
  TarkovMapSwitch,
} from "@/features/guides/tarkov/api/guidesApi";
import type { ResolvedMapPlace } from "@/features/guides/tarkov/model/tarkovMapPlaceLabels";
import { TARKOV_EXTRACT_COLORS } from "@/features/guides/tarkov/model/tarkovMapExtracts";
import type { TarkovLootLooseCategoryIndex } from "@/features/guides/tarkov/model/tarkovMapLootLoose";
import {
  searchMapMarkers,
  TARKOV_MAP_QUICK_HIT_LABELS,
  type TarkovMapQuickHit,
} from "@/features/guides/tarkov/model/tarkovMapQuickSearch";
import { tarkovPadlockIconUrl } from "@/features/guides/tarkov/model/tarkovMapMarkers";
import type {
  RaidPrepFloorBand,
  TarkovRaidPrepOverlay,
} from "@/features/guides/tarkov/model/tarkovRaidPrep";
import type { TarkovMapViewerPrefs } from "@/features/guides/tarkov/model/tarkovMapViewerPrefs";
import styles from "../TarkovMapViewer.module.css";

type DisplaySettingsPatch = Partial<
  Pick<TarkovMapViewerPrefs, "alwaysShowSnipers" | "alwaysShowExtracts" | "alwaysShowHazardBounds">
>;

type Props = {
  places: readonly ResolvedMapPlace[];
  extracts: readonly TarkovMapExtract[];
  bosses: readonly TarkovMapBoss[];
  locks: readonly TarkovMapLock[];
  switches: readonly TarkovMapSwitch[];
  btrStops: readonly TarkovMapBtrStop[];
  lootContainers: readonly TarkovMapLootContainer[];
  lootLoose: readonly TarkovMapLootLoose[];
  lootLooseCategoryIndex: TarkovLootLooseCategoryIndex | null;
  questOverlays: readonly TarkovRaidPrepOverlay[];
  lootFetching?: boolean;
  floorBands: readonly RaidPrepFloorBand[];
  baseFloorName?: string;
  mapKey?: string;
  searchQuery: string;
  debouncedSearchQuery?: string;
  onSearchQueryChange: (query: string) => void;
  highlightCount: number;
  alwaysShowSnipers: boolean;
  alwaysShowExtracts: boolean;
  alwaysShowHazardBounds: boolean;
  onDisplaySettingChange: (patch: DisplaySettingsPatch) => void;
  onLocateHit: (hit: TarkovMapQuickHit) => void;
};

export function TarkovMapQuickTools({
  places,
  extracts,
  bosses,
  locks,
  switches,
  btrStops,
  lootContainers,
  lootLoose,
  lootLooseCategoryIndex,
  questOverlays,
  lootFetching = false,
  floorBands,
  baseFloorName,
  mapKey,
  searchQuery,
  debouncedSearchQuery,
  onSearchQueryChange,
  highlightCount,
  alwaysShowSnipers,
  alwaysShowExtracts,
  alwaysShowHazardBounds,
  onDisplaySettingChange,
  onLocateHit,
}: Props) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const searchBtnRef = useRef<HTMLButtonElement | null>(null);
  const legendBtnRef = useRef<HTMLButtonElement | null>(null);
  const effectiveSearchQuery = debouncedSearchQuery ?? searchQuery;

  const searchInput = useMemo(
    () => ({
      places,
      extracts,
      bosses,
      locks,
      switches,
      btrStops,
      lootContainers,
      lootLoose,
      lootLooseCategoryIndex,
      questOverlays,
      floorBands,
      baseFloorName,
      mapKey,
    }),
    [
      places,
      extracts,
      bosses,
      locks,
      switches,
      btrStops,
      lootContainers,
      lootLoose,
      lootLooseCategoryIndex,
      questOverlays,
      floorBands,
      baseFloorName,
      mapKey,
    ],
  );

  const hits = useMemo(
    () =>
      searchOpen && effectiveSearchQuery.trim()
        ? searchMapMarkers(effectiveSearchQuery, searchInput)
        : [],
    [searchOpen, effectiveSearchQuery, searchInput],
  );

  useEffect(() => {
    if (!searchOpen && !legendOpen) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setSearchOpen(false);
      setLegendOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const returnFocusTo = searchOpen ? searchBtnRef.current : legendBtnRef.current;
      setSearchOpen(false);
      setLegendOpen(false);
      returnFocusTo?.focus();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [searchOpen, legendOpen]);

  useEffect(() => {
    if (searchOpen) {
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [searchOpen]);

  const hasActiveSearch = Boolean(searchQuery.trim());

  return (
    <div
      className={styles.quickTools}
      ref={rootRef}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className={styles.quickToolsBar}>
        <button
          ref={searchBtnRef}
          type="button"
          className={`${styles.quickBtn} ${searchOpen || hasActiveSearch ? styles.quickBtnOn : ""}`}
          aria-expanded={searchOpen}
          aria-label="标点搜索"
          title="搜索物品、容器、任务、钥匙、地名、撤离点或 Boss（支持逗号多关键词）"
          onClick={() => {
            setLegendOpen(false);
            setSearchOpen((open) => !open);
          }}
        >
          搜索标点
          {hasActiveSearch && highlightCount > 0 ? (
            <span className={styles.quickBtnBadge}>{highlightCount}</span>
          ) : null}
        </button>
        {hasActiveSearch && !searchOpen ? (
          <button
            type="button"
            className={styles.quickBtn}
            aria-label="清除搜索高亮"
            title="清除当前标点搜索与高亮"
            onClick={() => onSearchQueryChange("")}
          >
            ×
          </button>
        ) : null}
        <button
          ref={legendBtnRef}
          type="button"
          className={`${styles.quickBtn} ${legendOpen ? styles.quickBtnOn : ""}`}
          aria-expanded={legendOpen}
          aria-label="地图设置与图例"
          title="调整显示设置并查看标点图例"
          onClick={() => {
            setSearchOpen(false);
            setLegendOpen((open) => !open);
          }}
        >
          图例 / 设置
        </button>
      </div>

      {searchOpen ? (
        <div className={styles.quickPopover} role="search" aria-label="站内标点搜索">
          <div className={styles.quickSearchInputRow}>
            <input
              ref={inputRef}
              type="search"
              className={styles.quickSearchInput}
              placeholder="搜物品 / 容器 / 任务 / 钥匙 / 地名…"
              value={searchQuery}
              onChange={(event) => onSearchQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                const topHit =
                  effectiveSearchQuery === searchQuery
                    ? hits[0]
                    : searchMapMarkers(searchQuery, searchInput, 1)[0];
                if (!topHit) return;
                event.preventDefault();
                onLocateHit(topHit);
                setSearchOpen(false);
              }}
            />
            {hasActiveSearch ? (
              <button
                type="button"
                className={styles.quickSearchClear}
                aria-label="清空搜索"
                onClick={() => onSearchQueryChange("")}
              >
                ×
              </button>
            ) : null}
          </div>
          {hasActiveSearch ? (
            hits.length ? (
              <ul className={styles.quickSearchList}>
                {hits.map((hit) => (
                  <li key={hit.id}>
                    <button
                      type="button"
                      className={styles.quickSearchItem}
                      onClick={() => {
                        onLocateHit(hit);
                        setSearchOpen(false);
                      }}
                    >
                      <span className={styles.quickSearchKind} data-kind={hit.kind}>
                        {TARKOV_MAP_QUICK_HIT_LABELS[hit.kind]}
                      </span>
                      <span className={styles.quickSearchName}>{hit.label}</span>
                      {hit.subtitle ? (
                        <span className={styles.quickSearchSub}>{hit.subtitle}</span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className={styles.quickSearchEmpty}>
                {searchQuery.trim() !== effectiveSearchQuery.trim()
                  ? "搜索中…"
                  : lootFetching && !lootLoose.length
                    ? "正在加载散落物与容器数据…"
                    : "未找到匹配标点"}
              </div>
            )
          ) : (
            <div className={styles.quickSearchEmpty}>
              支持逗号分隔多关键词（如：财务文件, LEDX, 保险箱）
            </div>
          )}
        </div>
      ) : null}

      {legendOpen ? (
        <div className={styles.quickPopover} role="dialog" aria-label="地图显示设置与图例">
          <div className={styles.legendTitle}>显示设置</div>
          <div className={styles.settingsList}>
            <label className={styles.filterRow}>
              <input
                className={styles.filterCheck}
                type="checkbox"
                checked={alwaysShowSnipers}
                onChange={() => onDisplaySettingChange({ alwaysShowSnipers: !alwaysShowSnipers })}
              />
              <span>始终显示狙击 Scav（不受楼层淡化影响）</span>
            </label>
            <label className={styles.filterRow}>
              <input
                className={styles.filterCheck}
                type="checkbox"
                checked={alwaysShowExtracts}
                onChange={() => onDisplaySettingChange({ alwaysShowExtracts: !alwaysShowExtracts })}
              />
              <span>始终显示撤离点（不受楼层淡化影响）</span>
            </label>
            <label className={styles.filterRow}>
              <input
                className={styles.filterCheck}
                type="checkbox"
                checked={alwaysShowHazardBounds}
                onChange={() =>
                  onDisplaySettingChange({ alwaysShowHazardBounds: !alwaysShowHazardBounds })
                }
              />
              <span>始终显示危险区范围轮廓</span>
            </label>
          </div>
          <span className={styles.legendDivider} aria-hidden="true" />
          <div className={styles.legendTitle}>标点图例</div>
          <div className={styles.legendList}>
            <div className={styles.legendRow}>
              <span className={styles.legendBadge} style={{ background: "#2ea44f" }}>
                ✓
              </span>
              <span>已拥有 / 已声明携带该钥匙</span>
            </div>
            <div className={styles.legendRow}>
              <span className={styles.legendBadge} style={{ background: "#4a8fd4" }}>
                人
              </span>
              <span>队友拥有或已携带该钥匙</span>
            </div>
            <div className={styles.legendRow}>
              <span className={styles.legendBadge} style={{ background: "#d64545" }}>
                ×
              </span>
              <span>当前队伍未拥有该钥匙</span>
            </div>
            <div className={styles.legendRow}>
              <img src={tarkovPadlockIconUrl()} alt="" width={16} height={16} />
              <span>挂锁（可射击或近战破坏）</span>
            </div>
            <div className={styles.legendRow}>
              <span className={styles.legendRing} />
              <span>彩色圆环头像：Boss / 精英刷点（环色与左侧筛选一致）</span>
            </div>
            <div className={styles.legendRow}>
              <span className={styles.legendDimDot} />
              <span>淡化图标（20%）：非当前楼层，点击可自动切层</span>
            </div>
            <div className={styles.legendRow}>
              <span className={styles.legendExtractSwatches}>
                <i style={{ background: TARKOV_EXTRACT_COLORS.pmc }} title="PMC" />
                <i style={{ background: TARKOV_EXTRACT_COLORS.scav }} title="Scav" />
                <i style={{ background: TARKOV_EXTRACT_COLORS.shared }} title="共享" />
                <i style={{ background: TARKOV_EXTRACT_COLORS.transit }} title="转移点" />
              </span>
              <span>撤离点：绿 PMC / 橙 Scav / 青共享 / 红转图</span>
            </div>
            <div className={styles.legendHint}>快捷键：Ctrl + 滚轮快速切换楼层</div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
