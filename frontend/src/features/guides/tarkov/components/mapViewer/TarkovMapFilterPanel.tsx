import {
  Children,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { apiError } from "@/shared/api/apiError";
import type {
  TarkovMapBoss,
  TarkovMapBtrStop,
  TarkovMapHazard,
  TarkovMapLock,
  TarkovMapLootContainer,
  TarkovMapLootLoose,
  TarkovMapLootLooseCategory,
  TarkovMapSpawn,
  TarkovMapStationaryWeapon,
  TarkovMapSwitch,
} from "@/features/guides/tarkov/api/guidesApi";
import {
  colorForTaskId,
  colorForUserId,
  nextQuestPeopleParentSelection,
  nextQuestPersonSelection,
  raidPrepPersonKey,
  type RaidPrepMapParticipant,
} from "@/features/guides/tarkov/model/tarkovRaidPrep";
import {
  baseFloorLabel,
  floorLabel,
  type TarkovDevFloorLayer,
  type TarkovDevMapLayer,
} from "@/features/guides/tarkov/model/tarkovMapImages";
import {
  applyCommonFilterPreset,
  mapLootLayerTogglesVisible,
  overlayFlagsForMode,
  resetFilterLayersToDefault,
  withBossKind,
  withExtractKind,
  withHazardKind,
  withLootContainerKind,
  withLootLooseKind,
  withLootLooseKinds,
  withMapFloor,
  withSpawnKind,
  type TarkovMapOverlayMode,
  type TarkovMapViewerPrefs,
} from "@/features/guides/tarkov/model/tarkovMapViewerPrefs";
import {
  allPresentExtractKindsOn,
  anyPresentExtractKindOn,
  TARKOV_EXTRACT_KIND_LABELS,
  tarkovExtractIconUrl,
  withExtractKindsForPresent,
  type TarkovExtractKind,
} from "@/features/guides/tarkov/model/tarkovMapExtracts";
import {
  filterGroupAllOn,
  filterGroupPartial,
  isFilterGroupCollapsed,
  TARKOV_MAP_FILTER_GROUP_LABELS,
  TARKOV_MAP_FILTER_ITEM_LABELS,
  toggleFilterGroupCollapsed,
  withFilterGroupOn,
  type TarkovMapFilterGroupId,
} from "@/features/guides/tarkov/model/tarkovMapFilterGroups";
import {
  allPresentSpawnKindsOn,
  anyPresentSpawnKindOn,
  bossesWithSpawnCoords,
  bossFilterDisplayName,
  bossFilterParentState,
  isBossKindOn,
  spawnKindsPresent,
  TARKOV_SPAWN_KIND_LABELS,
  tarkovBossAccentColor,
  tarkovBossMarkerIcon,
  tarkovSpawnIconUrl,
  usableBossPortraitUrl,
  withBossParentKinds,
  withSpawnKindsForPresent,
} from "@/features/guides/tarkov/model/tarkovMapSpawns";
import { tarkovBossMapLabel } from "@/features/guides/tarkov/model/tarkovMapLabelsZh";
import {
  allPresentKindsOn,
  anyPresentKindOn,
  hazardKindsPresent,
  isHazardKindOn,
  isLootContainerKindOn,
  lootContainerKindLabel,
  lootContainerKindsPresent,
  lootFilterParentOn,
  tarkovBtrIconUrl,
  tarkovContainerIconUrl,
  tarkovHazardIconUrl,
  tarkovHazardKindLabel,
  tarkovLockIconUrl,
  tarkovLooseLootIconUrl,
  tarkovPadlockIconUrl,
  tarkovStationaryIconUrl,
  tarkovSwitchIconUrl,
  withKindsForPresent,
} from "@/features/guides/tarkov/model/tarkovMapMarkers";
import {
  allPresentLootLooseKindsOn,
  anyPresentLootLooseKindOn,
  buildLootLooseCategoryIndex,
  buildLootLooseFilterTree,
  buildLootLooseSeasonDocIndex,
  isLootLooseKindOn,
  LOOT_LOOSE_SEASON_DOCS_KIND,
  lootLooseFilterParentOn,
  lootLooseKindsPresent,
  withLootLooseKindFlags,
} from "@/features/guides/tarkov/model/tarkovMapLootLoose";
import floatStyles from "../TarkovMapFloat.module.css";
import styles from "../TarkovMapViewer.module.css";
import { floorLayerSupportsStyle, floorLayerUnavailableReason } from "./layers/base";

function FilterCheckRow({
  checked,
  onChange,
  icon,
  fallbackIcon,
  label,
  child,
  inputRef,
  dataLooseKind,
}: {
  checked: boolean;
  onChange: () => void;
  icon?: string;
  fallbackIcon?: string;
  label: string;
  child?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  dataLooseKind?: string;
}) {
  return (
    <label
      className={`${styles.filterRow}${child ? ` ${styles.filterRowChild}` : ""}`}
      data-loose-kind={dataLooseKind}
    >
      <input
        ref={inputRef}
        className={styles.filterCheck}
        type="checkbox"
        checked={checked}
        onChange={onChange}
      />
      {icon ? (
        <img
          className={styles.filterIcon}
          src={icon}
          alt=""
          width={14}
          height={14}
          onError={
            fallbackIcon
              ? (event) => {
                  const img = event.currentTarget;
                  if (img.dataset.fallbackApplied === "1") return;
                  img.dataset.fallbackApplied = "1";
                  img.src = fallbackIcon;
                }
              : undefined
          }
        />
      ) : null}
      <span>{label}</span>
    </label>
  );
}

function FilterCollapsibleGroup({
  groupId,
  label,
  collapsed,
  onToggle,
  header,
  children,
}: {
  groupId: TarkovMapFilterGroupId;
  label: string;
  collapsed: boolean;
  onToggle: (groupId: TarkovMapFilterGroupId) => void;
  header: ReactNode;
  children: ReactNode;
}) {
  const open = !collapsed;
  const childrenId = `tarkov-map-filter-${groupId}`;
  const hasChildren = Children.count(children) > 0;
  return (
    <div className={styles.filterSubgroup}>
      <div className={styles.filterParent}>
        {header}
        {hasChildren ? (
          <button
            type="button"
            className={styles.filterExpand}
            aria-expanded={open}
            aria-controls={childrenId}
            aria-label={open ? `收起${label}` : `展开${label}`}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onToggle(groupId);
            }}
          >
            {open ? "−" : "+"}
          </button>
        ) : null}
      </div>
      {hasChildren && open ? (
        <div id={childrenId} className={styles.filterChildren}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

export type TarkovMapFilterPanelProps = {
  interactive: TarkovDevMapLayer | null | undefined;
  canSvg: boolean;
  canTile: boolean;
  floors: readonly TarkovDevFloorLayer[];
  style: "svg" | "tile";
  floor: string;
  overlayMode: TarkovMapOverlayMode;
  layerChrome: "full" | "floors";
  prefs: TarkovMapViewerPrefs;
  overlay: ReturnType<typeof overlayFlagsForMode>;
  updatePrefs: (
    patch: Partial<TarkovMapViewerPrefs> | ((prev: TarkovMapViewerPrefs) => TarkovMapViewerPrefs),
  ) => void;
  onStyleSelect?: (style: "svg" | "tile") => void;
  onFloorSelect?: (floor: string) => void;
  extractKindOptions: TarkovExtractKind[];
  bosses: TarkovMapBoss[];
  spawns: TarkovMapSpawn[];
  locks: TarkovMapLock[];
  padlocksCount?: number;
  hazards: TarkovMapHazard[];
  switches: TarkovMapSwitch[];
  stationaryWeapons: TarkovMapStationaryWeapon[];
  btrStops: TarkovMapBtrStop[];
  placeLabelsCount: number;
  lootContainers: TarkovMapLootContainer[];
  lootLoose: TarkovMapLootLoose[];
  lootLooseCategories?: TarkovMapLootLooseCategory[];
  lootFetching: boolean;
  lootIsError: boolean;
  lootError: unknown;
  onLootRetry: () => void;
  hasQuestFilters: boolean;
  questTree: boolean;
  questPeople: readonly RaidPrepMapParticipant[];
  questPersonOff: ReadonlySet<string>;
  onQuestPersonOffChange: (next: Set<string>) => void;
};

export function TarkovMapFilterPanel({
  interactive,
  canSvg,
  canTile,
  floors,
  style,
  floor,
  overlayMode,
  layerChrome,
  prefs,
  overlay,
  updatePrefs,
  onStyleSelect,
  onFloorSelect,
  extractKindOptions,
  bosses,
  spawns,
  locks,
  padlocksCount = 0,
  hazards,
  switches,
  stationaryWeapons,
  btrStops,
  placeLabelsCount,
  lootContainers,
  lootLoose,
  lootLooseCategories,
  lootFetching,
  lootIsError,
  lootError,
  onLootRetry,
  hasQuestFilters,
  questTree,
  questPeople,
  questPersonOff,
  onQuestPersonOffChange,
}: TarkovMapFilterPanelProps) {
  const filterPanelOpen = prefs.filterPanelOpen !== false;
  const showPointLayers = layerChrome !== "floors";
  const {
    extractKinds,
    spawnKinds,
    bossKinds,
    showLabels,
    showQuests,
    showLocks,
    showPadlocks,
    showHazards,
    showSwitches,
    showStationary,
    showBtrStops,
    showLootContainers,
    showLootLoose,
    hazardKinds,
    lootContainerKinds,
    lootLooseKinds,
  } = overlay;

  const extractsParentOn = allPresentExtractKindsOn(extractKinds, extractKindOptions);
  const extractsParentPartial =
    !extractsParentOn && anyPresentExtractKindOn(extractKinds, extractKindOptions);
  const extractsParentRef = useCallback(
    (el: HTMLInputElement | null) => {
      if (el) el.indeterminate = extractsParentPartial;
    },
    [extractsParentPartial],
  );

  const visibleBosses = useMemo(() => bossesWithSpawnCoords(bosses), [bosses]);
  const visibleBossIds = useMemo(
    () => visibleBosses.map((boss) => (boss.id || "").trim()).filter(Boolean),
    [visibleBosses],
  );
  const visibleBossLabels = useMemo(
    () =>
      visibleBosses.map((boss) => ({
        id: (boss.id || "").trim(),
        label: tarkovBossMapLabel(boss.name),
        kind: boss.kind,
      })),
    [visibleBosses],
  );
  const bossParentState = useMemo(
    () => bossFilterParentState(spawnKinds.boss, visibleBossIds, bossKinds),
    [spawnKinds.boss, visibleBossIds, bossKinds],
  );
  const bossParentRef = useCallback(
    (el: HTMLInputElement | null) => {
      if (el) el.indeterminate = bossParentState.indeterminate;
    },
    [bossParentState.indeterminate],
  );

  const spawnKindOptions = useMemo(
    () => spawnKindsPresent({ spawns, bosses: visibleBosses }),
    [spawns, visibleBosses],
  );
  const spawnsParentOn = allPresentSpawnKindsOn(spawnKinds, spawnKindOptions, bossParentState);
  const spawnsParentPartial =
    !spawnsParentOn && anyPresentSpawnKindOn(spawnKinds, spawnKindOptions, bossParentState);
  const spawnsParentRef = useCallback(
    (el: HTMLInputElement | null) => {
      if (el) el.indeterminate = spawnsParentPartial;
    },
    [spawnsParentPartial],
  );

  const hazardKindOptions = useMemo(() => hazardKindsPresent(hazards), [hazards]);
  const hazardsParentOn = showHazards && allPresentKindsOn(hazardKinds, hazardKindOptions, true);
  const hazardsParentPartial =
    showHazards && !hazardsParentOn && anyPresentKindOn(hazardKinds, hazardKindOptions, true);
  const hazardsParentRef = useCallback(
    (el: HTMLInputElement | null) => {
      if (el) el.indeterminate = hazardsParentPartial;
    },
    [hazardsParentPartial],
  );

  const lootKindOptions = useMemo(
    () => lootContainerKindsPresent(lootContainers),
    [lootContainers],
  );
  const lootParentOn = lootFilterParentOn(showLootContainers, lootKindOptions, lootContainerKinds);
  const lootParentPartial =
    lootKindOptions.length > 0 &&
    !lootParentOn &&
    showLootContainers &&
    anyPresentKindOn(lootContainerKinds, lootKindOptions, false);
  const lootParentRef = useCallback(
    (el: HTMLInputElement | null) => {
      if (el) el.indeterminate = lootParentPartial;
    },
    [lootParentPartial],
  );

  const looseCategoryIndex = useMemo(
    () => buildLootLooseCategoryIndex(lootLooseCategories),
    [lootLooseCategories],
  );
  const looseSeasonDocs = useMemo(
    () => buildLootLooseSeasonDocIndex(lootLoose, looseCategoryIndex),
    [lootLoose, looseCategoryIndex],
  );
  const looseKindOptions = useMemo(
    () => lootLooseKindsPresent(lootLoose, looseCategoryIndex),
    [lootLoose, looseCategoryIndex],
  );
  const looseFilterTree = useMemo(
    () => buildLootLooseFilterTree(looseKindOptions, looseCategoryIndex, looseSeasonDocs),
    [looseKindOptions, looseCategoryIndex, looseSeasonDocs],
  );
  const [looseSubgroupExpanded, setLooseSubgroupExpanded] = useState<Record<string, boolean>>({});
  const pendingSelectAllContainersRef = useRef(false);
  const pendingSelectAllLooseRef = useRef(false);
  const looseParentOn = lootLooseFilterParentOn(
    showLootLoose,
    looseKindOptions,
    lootLooseKinds,
    looseCategoryIndex,
  );
  const looseParentPartial =
    looseKindOptions.length > 0 &&
    !looseParentOn &&
    showLootLoose &&
    anyPresentLootLooseKindOn(lootLooseKinds, looseKindOptions, looseCategoryIndex);
  const looseParentRef = useCallback(
    (el: HTMLInputElement | null) => {
      if (el) el.indeterminate = looseParentPartial;
    },
    [looseParentPartial],
  );

  const usableItems = useMemo(() => {
    const items: {
      key: "showLocks" | "showPadlocks" | "showSwitches" | "showStationary";
      on: boolean;
    }[] = [];
    if (locks.length) items.push({ key: "showLocks", on: showLocks });
    if (padlocksCount > 0) items.push({ key: "showPadlocks", on: showPadlocks });
    if (stationaryWeapons.length) {
      items.push({ key: "showStationary", on: showStationary });
    }
    if (switches.length) items.push({ key: "showSwitches", on: showSwitches });
    return items;
  }, [
    locks.length,
    padlocksCount,
    switches.length,
    stationaryWeapons.length,
    showLocks,
    showPadlocks,
    showSwitches,
    showStationary,
  ]);
  const usableParentOn = filterGroupAllOn(usableItems);
  const usableParentPartial = filterGroupPartial(usableItems);
  const usableParentRef = useCallback(
    (el: HTMLInputElement | null) => {
      if (el) el.indeterminate = usableParentPartial;
    },
    [usableParentPartial],
  );

  const landmarksItems = useMemo(() => {
    const items: { key: "showLabels" | "showBtrStops"; on: boolean }[] = [];
    if (placeLabelsCount > 0) items.push({ key: "showLabels", on: showLabels });
    if (btrStops.length > 0) items.push({ key: "showBtrStops", on: showBtrStops });
    return items;
  }, [placeLabelsCount, btrStops.length, showLabels, showBtrStops]);
  const landmarksParentOn = filterGroupAllOn(landmarksItems);
  const landmarksParentPartial = filterGroupPartial(landmarksItems);
  const landmarksParentRef = useCallback(
    (el: HTMLInputElement | null) => {
      if (el) el.indeterminate = landmarksParentPartial;
    },
    [landmarksParentPartial],
  );

  const showLootLayerToggles = mapLootLayerTogglesVisible(overlayMode);
  const hasMapLayerFilters =
    placeLabelsCount > 0 ||
    btrStops.length > 0 ||
    extractKindOptions.length > 0 ||
    spawnKindOptions.length > 0 ||
    usableItems.length > 0 ||
    hazardKindOptions.length > 0 ||
    showLootLayerToggles;

  const questPeopleOnCount = questTree
    ? questPeople.filter((person) => !questPersonOff.has(raidPrepPersonKey(person))).length
    : 0;
  const questsParentOn = showQuests && (!questTree || questPeopleOnCount === questPeople.length);
  const questsParentPartial = Boolean(
    showQuests && questTree && questPeopleOnCount > 0 && questPeopleOnCount < questPeople.length,
  );
  const questsParentRef = useCallback(
    (el: HTMLInputElement | null) => {
      if (el) el.indeterminate = questsParentPartial;
    },
    [questsParentPartial],
  );

  const toggleGroupCollapsed = useCallback(
    (key: TarkovMapFilterGroupId) => {
      updatePrefs((prev) => ({
        ...prev,
        filterGroupsCollapsed: toggleFilterGroupCollapsed(prev.filterGroupsCollapsed, key),
      }));
    },
    [updatePrefs],
  );
  const groupCollapsed = (key: TarkovMapFilterGroupId) =>
    isFilterGroupCollapsed(prefs.filterGroupsCollapsed, key);

  // 仅当用户在数据尚未返回前显式勾选父级全选开关时，数据到达后补齐子项勾选；
  // 单勾任一子类（如「赛季文件」）绝不会把其余未勾选子类一并打开。
  useEffect(() => {
    if (!pendingSelectAllContainersRef.current || !lootKindOptions.length) return;
    pendingSelectAllContainersRef.current = false;
    updatePrefs((prev) => ({
      ...prev,
      showLootContainers: true,
      lootContainerKinds: withKindsForPresent(prev.lootContainerKinds, lootKindOptions, true),
    }));
  }, [lootKindOptions, updatePrefs]);

  useEffect(() => {
    if (!pendingSelectAllLooseRef.current || !looseKindOptions.length) return;
    pendingSelectAllLooseRef.current = false;
    updatePrefs((prev) => ({
      ...prev,
      showLootLoose: true,
      lootLooseKinds: withLootLooseKindFlags(prev.lootLooseKinds, looseKindOptions, true, {
        layerWasOn: prev.showLootLoose,
        presentKinds: looseKindOptions,
        categoryIndex: looseCategoryIndex,
      }),
    }));
  }, [looseKindOptions, looseCategoryIndex, updatePrefs]);

  return (
    <div
      className={`${floatStyles.panel} ${styles.filterPanel}`}
      data-open={filterPanelOpen ? "true" : "false"}
      aria-label="地图筛选"
    >
      <div className={styles.filterPanelHead}>
        {filterPanelOpen ? (
          <span className={`${styles.filterGroupTitle} ${floatStyles.lg}`}>图层</span>
        ) : null}
        <button
          type="button"
          className={styles.filterPanelToggle}
          aria-expanded={filterPanelOpen}
          aria-controls="tarkov-map-filter-body"
          onClick={() => updatePrefs({ filterPanelOpen: !filterPanelOpen })}
        >
          {filterPanelOpen ? "收起" : "图层"}
        </button>
      </div>
      <div id="tarkov-map-filter-body" className={styles.filterPanelBody} hidden={!filterPanelOpen}>
        {showPointLayers && overlayMode === "all" && interactive ? (
          <div className={styles.filterQuickBar} role="group" aria-label="快捷筛选">
            <button
              type="button"
              className={styles.filterQuickBtn}
              title="仅保留地名、撤离点、Boss、钥匙门锁与任务"
              onClick={() => updatePrefs((prev) => applyCommonFilterPreset(prev))}
            >
              仅看常用
            </button>
            <button
              type="button"
              className={styles.filterQuickBtn}
              title="恢复所有点位图层到默认状态"
              onClick={() => updatePrefs((prev) => resetFilterLayersToDefault(prev))}
            >
              恢复默认
            </button>
          </div>
        ) : null}
        {canSvg || canTile ? (
          <div
            className={styles.filterGroup}
            role="radiogroup"
            aria-label={TARKOV_MAP_FILTER_GROUP_LABELS.style}
          >
            {canTile ? (
              <label className={styles.filterRow}>
                <input
                  className={styles.filterRadio}
                  type="radio"
                  name={`tarkov-map-style-${interactive?.key || "map"}`}
                  checked={style === "tile"}
                  onChange={() =>
                    onStyleSelect ? onStyleSelect("tile") : updatePrefs({ style: "tile" })
                  }
                />
                <span>卫星图</span>
              </label>
            ) : null}
            {canSvg ? (
              <label className={styles.filterRow}>
                <input
                  className={styles.filterRadio}
                  type="radio"
                  name={`tarkov-map-style-${interactive?.key || "map"}`}
                  checked={style === "svg"}
                  onChange={() =>
                    onStyleSelect ? onStyleSelect("svg") : updatePrefs({ style: "svg" })
                  }
                />
                <span>抽象图</span>
              </label>
            ) : null}
          </div>
        ) : null}
        {floors.length ? (
          <>
            {canSvg || canTile ? <span className={styles.filterSplit} aria-hidden="true" /> : null}
            <div
              className={styles.filterGroup}
              role="radiogroup"
              aria-label={TARKOV_MAP_FILTER_GROUP_LABELS.levels}
            >
              <FilterCollapsibleGroup
                groupId="levels"
                label={TARKOV_MAP_FILTER_GROUP_LABELS.levels}
                collapsed={groupCollapsed("levels")}
                onToggle={toggleGroupCollapsed}
                header={
                  <span className={styles.filterGroupTitle}>
                    {TARKOV_MAP_FILTER_GROUP_LABELS.levels}
                  </span>
                }
              >
                <label className={`${styles.filterRow} ${styles.filterRowChild}`}>
                  <input
                    className={styles.filterRadio}
                    type="radio"
                    name={`tarkov-map-floor-${interactive?.key || "map"}-${overlayMode}`}
                    checked={!floor}
                    onChange={() =>
                      onFloorSelect
                        ? onFloorSelect("")
                        : updatePrefs((prev) => withMapFloor(prev, interactive?.key || "", ""))
                    }
                  />
                  <span>{baseFloorLabel(interactive)}</span>
                </label>
                {floors.map((item) => {
                  const supported = floorLayerSupportsStyle(item, style, canSvg, canTile);
                  const reason = supported
                    ? ""
                    : floorLayerUnavailableReason(item, style, canSvg, canTile);
                  const label = floorLabel(item.name);
                  return (
                    <label
                      key={item.name}
                      className={`${styles.filterRow} ${styles.filterRowChild}`}
                      title={reason || undefined}
                      aria-disabled={!supported || undefined}
                    >
                      <input
                        className={styles.filterRadio}
                        type="radio"
                        name={`tarkov-map-floor-${interactive?.key || "map"}-${overlayMode}`}
                        checked={floor === item.name}
                        disabled={!supported}
                        aria-label={reason ? `${label}（${reason}）` : undefined}
                        onChange={() => {
                          if (!supported) return;
                          if (onFloorSelect) {
                            onFloorSelect(item.name);
                          } else {
                            updatePrefs((prev) =>
                              withMapFloor(prev, interactive?.key || "", item.name),
                            );
                          }
                        }}
                      />
                      <span>{label}</span>
                      {reason ? (
                        <span className={styles.filterHint}>
                          {style === "svg" ? "仅卫星图" : "仅抽象图"}
                        </span>
                      ) : null}
                    </label>
                  );
                })}
              </FilterCollapsibleGroup>
            </div>
          </>
        ) : null}
        {showPointLayers && interactive ? (
          <>
            {(canSvg || canTile || floors.length) && (hasMapLayerFilters || hasQuestFilters) ? (
              <span className={styles.filterSplit} aria-hidden="true" />
            ) : null}
            {hasMapLayerFilters ? (
              <div className={styles.filterGroup} aria-label="展示点位">
                {placeLabelsCount && btrStops.length ? (
                  <FilterCollapsibleGroup
                    groupId="landmarks"
                    label={TARKOV_MAP_FILTER_GROUP_LABELS.landmarks}
                    collapsed={groupCollapsed("landmarks")}
                    onToggle={toggleGroupCollapsed}
                    header={
                      <FilterCheckRow
                        inputRef={landmarksParentRef}
                        checked={landmarksParentOn}
                        label={TARKOV_MAP_FILTER_GROUP_LABELS.landmarks}
                        onChange={() => {
                          const nextOn = !landmarksParentOn;
                          updatePrefs({ showLabels: nextOn, showBtrStops: nextOn });
                        }}
                      />
                    }
                  >
                    <FilterCheckRow
                      child
                      checked={showLabels}
                      label="地名"
                      onChange={() => updatePrefs({ showLabels: !showLabels })}
                    />
                    <FilterCheckRow
                      child
                      checked={showBtrStops}
                      icon={tarkovBtrIconUrl()}
                      label={TARKOV_MAP_FILTER_ITEM_LABELS.btrStop}
                      onChange={() => updatePrefs({ showBtrStops: !showBtrStops })}
                    />
                  </FilterCollapsibleGroup>
                ) : placeLabelsCount || btrStops.length ? (
                  <div className={styles.filterSubgroup}>
                    {placeLabelsCount ? (
                      <FilterCheckRow
                        checked={showLabels}
                        label={TARKOV_MAP_FILTER_GROUP_LABELS.landmarks}
                        onChange={() => updatePrefs({ showLabels: !showLabels })}
                      />
                    ) : null}
                    {btrStops.length ? (
                      <FilterCheckRow
                        checked={showBtrStops}
                        icon={tarkovBtrIconUrl()}
                        label={TARKOV_MAP_FILTER_ITEM_LABELS.btrStop}
                        onChange={() => updatePrefs({ showBtrStops: !showBtrStops })}
                      />
                    ) : null}
                  </div>
                ) : null}
                {extractKindOptions.length ? (
                  <FilterCollapsibleGroup
                    groupId="extracts"
                    label={TARKOV_MAP_FILTER_GROUP_LABELS.extracts}
                    collapsed={groupCollapsed("extracts")}
                    onToggle={toggleGroupCollapsed}
                    header={
                      <FilterCheckRow
                        inputRef={extractsParentRef}
                        checked={extractsParentOn}
                        label={TARKOV_MAP_FILTER_GROUP_LABELS.extracts}
                        onChange={() =>
                          updatePrefs((prev) => ({
                            ...prev,
                            extractKinds: withExtractKindsForPresent(
                              prev.extractKinds,
                              extractKindOptions,
                              !extractsParentOn,
                            ),
                          }))
                        }
                      />
                    }
                  >
                    {extractKindOptions.map((kind) => (
                      <FilterCheckRow
                        key={kind}
                        child
                        checked={extractKinds[kind]}
                        icon={tarkovExtractIconUrl(kind)}
                        label={TARKOV_EXTRACT_KIND_LABELS[kind]}
                        onChange={() =>
                          updatePrefs((prev) =>
                            withExtractKind(prev, kind, !prev.extractKinds[kind]),
                          )
                        }
                      />
                    ))}
                  </FilterCollapsibleGroup>
                ) : null}
                {spawnKindOptions.length ? (
                  <FilterCollapsibleGroup
                    groupId="spawns"
                    label={TARKOV_MAP_FILTER_GROUP_LABELS.spawns}
                    collapsed={groupCollapsed("spawns")}
                    onToggle={toggleGroupCollapsed}
                    header={
                      <FilterCheckRow
                        inputRef={spawnsParentRef}
                        checked={spawnsParentOn}
                        label={TARKOV_MAP_FILTER_GROUP_LABELS.spawns}
                        onChange={() => {
                          const nextOn = !spawnsParentOn;
                          updatePrefs((prev) => ({
                            ...prev,
                            spawnKinds: withSpawnKindsForPresent(
                              prev.spawnKinds,
                              spawnKindOptions,
                              nextOn,
                            ),
                            bossKinds: visibleBossIds.length
                              ? withBossParentKinds(prev.bossKinds, visibleBossIds, nextOn)
                              : prev.bossKinds,
                          }));
                        }}
                      />
                    }
                  >
                    {spawnKindOptions.map((kind) => {
                      if (kind === "boss" && visibleBosses.length > 0) {
                        return (
                          <div key="boss" className={styles.filterSubgroupNested}>
                            <FilterCollapsibleGroup
                              groupId="bosses"
                              label={TARKOV_MAP_FILTER_GROUP_LABELS.bosses}
                              collapsed={groupCollapsed("bosses")}
                              onToggle={toggleGroupCollapsed}
                              header={
                                <FilterCheckRow
                                  child
                                  inputRef={bossParentRef}
                                  checked={bossParentState.checked}
                                  icon={tarkovSpawnIconUrl("boss")}
                                  label={TARKOV_SPAWN_KIND_LABELS.boss}
                                  onChange={() => {
                                    const nextOn = !bossParentState.checked;
                                    updatePrefs((prev) => ({
                                      ...prev,
                                      spawnKinds: { ...prev.spawnKinds, boss: nextOn },
                                      bossKinds: withBossParentKinds(
                                        prev.bossKinds,
                                        visibleBossIds,
                                        nextOn,
                                      ),
                                    }));
                                  }}
                                />
                              }
                            >
                              {visibleBosses.map((boss, index) => {
                                const bossId = (boss.id || "").trim() || `boss-${index}`;
                                const baseLabel = tarkovBossMapLabel(boss.name);
                                const label = bossFilterDisplayName(
                                  boss,
                                  baseLabel,
                                  visibleBossLabels,
                                );
                                const checked = spawnKinds.boss && isBossKindOn(bossKinds, bossId);
                                const ringColor = tarkovBossAccentColor(boss);
                                const fallbackIcon = tarkovBossMarkerIcon(boss.kind, boss).iconUrl;
                                const portraitUrl = usableBossPortraitUrl(boss.portrait_link);
                                const chanceText =
                                  (boss.spawn_chance_label || "").trim() ||
                                  (boss.spawn_chance > 0 ? `${boss.spawn_chance}%` : "");
                                return (
                                  <label
                                    key={bossId}
                                    className={`${styles.filterRow} ${styles.filterRowGrandchild}`}
                                    data-boss-id={bossId}
                                  >
                                    <input
                                      className={styles.filterCheck}
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() =>
                                        updatePrefs((prev) =>
                                          withBossKind(prev, bossId, !checked, visibleBossIds),
                                        )
                                      }
                                    />
                                    {portraitUrl ? (
                                      <span
                                        className={styles.filterBossAvatar}
                                        style={{ borderColor: ringColor }}
                                      >
                                        <img
                                          className={styles.filterBossAvatarImg}
                                          src={portraitUrl}
                                          alt=""
                                          width={18}
                                          height={18}
                                          onError={(event) => {
                                            const img = event.currentTarget;
                                            if (img.dataset.fallbackApplied === "1") return;
                                            img.dataset.fallbackApplied = "1";
                                            img.src = fallbackIcon;
                                          }}
                                        />
                                      </span>
                                    ) : (
                                      <img
                                        className={styles.filterIcon}
                                        src={fallbackIcon}
                                        alt=""
                                        width={14}
                                        height={14}
                                      />
                                    )}
                                    <span className={styles.filterBossName}>{label}</span>
                                    {chanceText ? (
                                      <span className={styles.filterBossChance}>{chanceText}</span>
                                    ) : null}
                                  </label>
                                );
                              })}
                            </FilterCollapsibleGroup>
                          </div>
                        );
                      }
                      return (
                        <FilterCheckRow
                          key={kind}
                          child
                          checked={spawnKinds[kind]}
                          icon={tarkovSpawnIconUrl(kind)}
                          label={TARKOV_SPAWN_KIND_LABELS[kind]}
                          onChange={() =>
                            updatePrefs((prev) => withSpawnKind(prev, kind, !prev.spawnKinds[kind]))
                          }
                        />
                      );
                    })}
                  </FilterCollapsibleGroup>
                ) : null}
                {usableItems.length ? (
                  <FilterCollapsibleGroup
                    groupId="usable"
                    label={TARKOV_MAP_FILTER_GROUP_LABELS.usable}
                    collapsed={groupCollapsed("usable")}
                    onToggle={toggleGroupCollapsed}
                    header={
                      <FilterCheckRow
                        inputRef={usableParentRef}
                        checked={usableParentOn}
                        label={TARKOV_MAP_FILTER_GROUP_LABELS.usable}
                        onChange={() =>
                          updatePrefs((prev) => ({
                            ...prev,
                            ...withFilterGroupOn(
                              {
                                showLocks: prev.showLocks,
                                showPadlocks: prev.showPadlocks,
                                showSwitches: prev.showSwitches,
                                showStationary: prev.showStationary,
                              },
                              usableItems.map((item) => item.key),
                              !usableParentOn,
                            ),
                          }))
                        }
                      />
                    }
                  >
                    {locks.length ? (
                      <FilterCheckRow
                        child
                        checked={showLocks}
                        icon={tarkovLockIconUrl()}
                        label={TARKOV_MAP_FILTER_ITEM_LABELS.locks}
                        onChange={() => updatePrefs({ showLocks: !showLocks })}
                      />
                    ) : null}
                    {padlocksCount > 0 ? (
                      <FilterCheckRow
                        child
                        checked={showPadlocks}
                        icon={tarkovPadlockIconUrl()}
                        label={`${TARKOV_MAP_FILTER_ITEM_LABELS.padlocks}（${padlocksCount}）`}
                        onChange={() => updatePrefs({ showPadlocks: !showPadlocks })}
                      />
                    ) : null}
                    {stationaryWeapons.length ? (
                      <FilterCheckRow
                        child
                        checked={showStationary}
                        icon={tarkovStationaryIconUrl()}
                        label={TARKOV_MAP_FILTER_ITEM_LABELS.stationary}
                        onChange={() => updatePrefs({ showStationary: !showStationary })}
                      />
                    ) : null}
                    {switches.length ? (
                      <FilterCheckRow
                        child
                        checked={showSwitches}
                        icon={tarkovSwitchIconUrl()}
                        label={TARKOV_MAP_FILTER_ITEM_LABELS.switches}
                        onChange={() => updatePrefs({ showSwitches: !showSwitches })}
                      />
                    ) : null}
                  </FilterCollapsibleGroup>
                ) : null}
                {hazardKindOptions.length ? (
                  <FilterCollapsibleGroup
                    groupId="hazards"
                    label={TARKOV_MAP_FILTER_GROUP_LABELS.hazards}
                    collapsed={groupCollapsed("hazards")}
                    onToggle={toggleGroupCollapsed}
                    header={
                      <FilterCheckRow
                        inputRef={hazardsParentRef}
                        checked={hazardsParentOn}
                        icon={tarkovHazardIconUrl("")}
                        label={TARKOV_MAP_FILTER_GROUP_LABELS.hazards}
                        onChange={() =>
                          updatePrefs((prev) => ({
                            ...prev,
                            showHazards: !hazardsParentOn,
                            hazardKinds: withKindsForPresent(
                              prev.hazardKinds,
                              hazardKindOptions,
                              !hazardsParentOn,
                            ),
                          }))
                        }
                      />
                    }
                  >
                    {hazardKindOptions.map((kind) => (
                      <FilterCheckRow
                        key={kind}
                        child
                        checked={showHazards && isHazardKindOn(hazardKinds, kind)}
                        icon={tarkovHazardIconUrl(kind)}
                        label={tarkovHazardKindLabel(
                          kind,
                          hazards.find((row) => row.hazard_type === kind)?.name || "",
                        )}
                        onChange={() =>
                          updatePrefs((prev) =>
                            withHazardKind(
                              prev,
                              kind,
                              !(prev.showHazards && isHazardKindOn(prev.hazardKinds, kind)),
                              hazardKindOptions,
                            ),
                          )
                        }
                      />
                    ))}
                  </FilterCollapsibleGroup>
                ) : null}
                {showLootLayerToggles ? (
                  <FilterCollapsibleGroup
                    groupId="lootable"
                    label={TARKOV_MAP_FILTER_GROUP_LABELS.lootable}
                    collapsed={groupCollapsed("lootable")}
                    onToggle={toggleGroupCollapsed}
                    header={
                      <FilterCheckRow
                        inputRef={lootParentRef}
                        checked={lootParentOn}
                        icon={tarkovContainerIconUrl("")}
                        label={TARKOV_MAP_FILTER_GROUP_LABELS.lootable}
                        onChange={() =>
                          updatePrefs((prev) => {
                            const on = !lootParentOn;
                            pendingSelectAllContainersRef.current = on && !lootKindOptions.length;
                            return {
                              ...prev,
                              showLootContainers: on,
                              lootContainerKinds: withKindsForPresent(
                                prev.lootContainerKinds,
                                lootKindOptions,
                                on,
                              ),
                            };
                          })
                        }
                      />
                    }
                  >
                    {lootKindOptions.length ? (
                      lootKindOptions.map((kind) => (
                        <FilterCheckRow
                          key={kind}
                          child
                          checked={
                            showLootContainers && isLootContainerKindOn(lootContainerKinds, kind)
                          }
                          icon={tarkovContainerIconUrl(kind)}
                          label={lootContainerKindLabel(kind, lootContainers)}
                          onChange={() =>
                            updatePrefs((prev) => {
                              const nextOn = !(
                                prev.showLootContainers &&
                                isLootContainerKindOn(prev.lootContainerKinds, kind)
                              );
                              const updated = withLootContainerKind(
                                prev,
                                kind,
                                nextOn,
                                lootKindOptions,
                              );
                              if (!nextOn) {
                                const anyLeft = anyPresentKindOn(
                                  updated.lootContainerKinds,
                                  lootKindOptions,
                                  false,
                                );
                                if (!anyLeft) return { ...updated, showLootContainers: false };
                              }
                              return updated;
                            })
                          }
                        />
                      ))
                    ) : lootFetching ? (
                      <span className={styles.filterHint}>加载中…</span>
                    ) : null}
                  </FilterCollapsibleGroup>
                ) : null}
                {showLootLayerToggles ? (
                  <FilterCollapsibleGroup
                    groupId="lootLoose"
                    label={TARKOV_MAP_FILTER_GROUP_LABELS.lootLoose}
                    collapsed={groupCollapsed("lootLoose")}
                    onToggle={toggleGroupCollapsed}
                    header={
                      <FilterCheckRow
                        inputRef={looseParentRef}
                        checked={looseParentOn}
                        icon={tarkovLooseLootIconUrl()}
                        label={TARKOV_MAP_FILTER_GROUP_LABELS.lootLoose}
                        onChange={() =>
                          updatePrefs((prev) => {
                            const on = !looseParentOn;
                            pendingSelectAllLooseRef.current = on && !looseKindOptions.length;
                            return {
                              ...prev,
                              showLootLoose: on,
                              lootLooseKinds: withLootLooseKindFlags(
                                prev.lootLooseKinds,
                                looseKindOptions,
                                on,
                                {
                                  layerWasOn: prev.showLootLoose,
                                  presentKinds: looseKindOptions,
                                  categoryIndex: looseCategoryIndex,
                                },
                              ),
                            };
                          })
                        }
                      />
                    }
                  >
                    {looseFilterTree.length ? (
                      looseFilterTree.map((node) => {
                        if (node.type === "group") {
                          const childKinds = node.children.map((c) => c.kind);
                          const groupAllOn =
                            showLootLoose &&
                            allPresentLootLooseKindsOn(
                              lootLooseKinds,
                              childKinds,
                              looseCategoryIndex,
                            );
                          const groupAnyOn =
                            showLootLoose &&
                            anyPresentLootLooseKindOn(
                              lootLooseKinds,
                              childKinds,
                              looseCategoryIndex,
                            );
                          const groupPartial = !groupAllOn && groupAnyOn;
                          const defaultExpanded = node.groupId === LOOT_LOOSE_SEASON_DOCS_KIND;
                          const expanded = looseSubgroupExpanded[node.groupId] ?? defaultExpanded;
                          const subgroupChildrenId = `tarkov-map-loose-group-${node.groupId}`;
                          return (
                            <div
                              key={node.groupId}
                              className={styles.filterSubgroupNested}
                              data-loose-group={node.groupId}
                            >
                              <div className={styles.filterParent}>
                                <FilterCheckRow
                                  child
                                  inputRef={(el) => {
                                    if (el) el.indeterminate = groupPartial;
                                  }}
                                  checked={groupAllOn}
                                  icon={node.iconUrl}
                                  fallbackIcon={tarkovLooseLootIconUrl()}
                                  label={`${node.label}（${node.children.length}）`}
                                  onChange={() =>
                                    updatePrefs((prev) => {
                                      const nextOn = !groupAllOn;
                                      const updated = withLootLooseKinds(prev, childKinds, nextOn, {
                                        presentKinds: looseKindOptions,
                                        categoryIndex: looseCategoryIndex,
                                      });
                                      if (!nextOn) {
                                        const anyLeft = anyPresentLootLooseKindOn(
                                          updated.lootLooseKinds,
                                          looseKindOptions,
                                          looseCategoryIndex,
                                        );
                                        if (!anyLeft) return { ...updated, showLootLoose: false };
                                      }
                                      return updated;
                                    })
                                  }
                                />
                                <button
                                  type="button"
                                  className={styles.filterExpand}
                                  aria-expanded={expanded}
                                  aria-controls={subgroupChildrenId}
                                  aria-label={expanded ? `收起${node.label}` : `展开${node.label}`}
                                  onClick={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    setLooseSubgroupExpanded((prev) => ({
                                      ...prev,
                                      [node.groupId]: !expanded,
                                    }));
                                  }}
                                >
                                  {expanded ? "−" : "+"}
                                </button>
                              </div>
                              {expanded ? (
                                <div id={subgroupChildrenId} className={styles.filterChildren}>
                                  {node.children.map((sub) => {
                                    const subChecked =
                                      showLootLoose &&
                                      isLootLooseKindOn(
                                        lootLooseKinds,
                                        sub.kind,
                                        looseCategoryIndex,
                                      );
                                    const fallbacks = sub.fallbackIconUrls?.length
                                      ? sub.fallbackIconUrls
                                      : [tarkovLooseLootIconUrl()];
                                    const thumbSize = sub.isItemArt ? 16 : 14;
                                    return (
                                      <label
                                        key={sub.kind}
                                        className={`${styles.filterRow} ${styles.filterRowGrandchild}`}
                                        data-loose-kind={sub.kind}
                                        title={sub.label}
                                      >
                                        <input
                                          className={styles.filterCheck}
                                          type="checkbox"
                                          checked={subChecked}
                                          onChange={() =>
                                            updatePrefs((prev) => {
                                              const nextOn = !subChecked;
                                              const updated = withLootLooseKind(
                                                prev,
                                                sub.kind,
                                                nextOn,
                                                {
                                                  presentKinds: looseKindOptions,
                                                  categoryIndex: looseCategoryIndex,
                                                },
                                              );
                                              if (!nextOn) {
                                                const anyLeft = anyPresentLootLooseKindOn(
                                                  updated.lootLooseKinds,
                                                  looseKindOptions,
                                                  looseCategoryIndex,
                                                );
                                                if (!anyLeft) {
                                                  return { ...updated, showLootLoose: false };
                                                }
                                              }
                                              return updated;
                                            })
                                          }
                                        />
                                        <img
                                          key={sub.iconUrl}
                                          className={
                                            sub.isItemArt
                                              ? styles.filterItemIcon
                                              : styles.filterIcon
                                          }
                                          src={sub.iconUrl}
                                          alt=""
                                          width={thumbSize}
                                          height={thumbSize}
                                          onError={(event) => {
                                            const img = event.currentTarget;
                                            const idx = Number(img.dataset.fallbackIdx || "0");
                                            const nextSrc = fallbacks[idx];
                                            if (!nextSrc) return;
                                            img.dataset.fallbackIdx = String(idx + 1);
                                            img.src = nextSrc;
                                          }}
                                        />
                                        <span className={styles.filterItemLabel}>{sub.label}</span>
                                      </label>
                                    );
                                  })}
                                </div>
                              ) : null}
                            </div>
                          );
                        }
                        const leafChecked =
                          showLootLoose &&
                          isLootLooseKindOn(lootLooseKinds, node.kind, looseCategoryIndex);
                        return (
                          <FilterCheckRow
                            key={node.kind}
                            child
                            dataLooseKind={node.kind}
                            checked={leafChecked}
                            icon={node.iconUrl}
                            fallbackIcon={tarkovLooseLootIconUrl()}
                            label={node.label}
                            onChange={() =>
                              updatePrefs((prev) => {
                                const nextOn = !leafChecked;
                                const updated = withLootLooseKind(prev, node.kind, nextOn, {
                                  presentKinds: looseKindOptions,
                                  categoryIndex: looseCategoryIndex,
                                });
                                if (!nextOn) {
                                  const anyLeft = anyPresentLootLooseKindOn(
                                    updated.lootLooseKinds,
                                    looseKindOptions,
                                    looseCategoryIndex,
                                  );
                                  if (!anyLeft) return { ...updated, showLootLoose: false };
                                }
                                return updated;
                              })
                            }
                          />
                        );
                      })
                    ) : lootFetching ? (
                      <span className={styles.filterHint}>加载中…</span>
                    ) : null}
                  </FilterCollapsibleGroup>
                ) : null}
              </div>
            ) : null}
            {lootIsError && (showLootLoose || showLootContainers) ? (
              <p className={styles.filterError} role="alert">
                <span>{apiError(lootError, "散落物图层加载失败")}</span>
                <button type="button" className={styles.filterErrorRetry} onClick={onLootRetry}>
                  重试
                </button>
              </p>
            ) : null}
            {hasQuestFilters ? (
              <>
                {hasMapLayerFilters ? (
                  <span className={styles.filterSplit} aria-hidden="true" />
                ) : null}
                <div
                  className={styles.filterGroup}
                  aria-label={TARKOV_MAP_FILTER_GROUP_LABELS.tasks}
                >
                  <FilterCollapsibleGroup
                    groupId="tasks"
                    label={TARKOV_MAP_FILTER_GROUP_LABELS.tasks}
                    collapsed={groupCollapsed("tasks")}
                    onToggle={toggleGroupCollapsed}
                    header={
                      <FilterCheckRow
                        inputRef={questsParentRef}
                        checked={questsParentOn}
                        label={TARKOV_MAP_FILTER_GROUP_LABELS.tasks}
                        onChange={() => {
                          const next = nextQuestPeopleParentSelection(
                            questPeople.map((person) => raidPrepPersonKey(person)),
                            questsParentOn,
                          );
                          updatePrefs({ showQuests: next.showQuests });
                          onQuestPersonOffChange(new Set(next.offKeys));
                        }}
                      />
                    }
                  >
                    {questPeople.map((person) => {
                      const key = raidPrepPersonKey(person);
                      const on = showQuests && !questPersonOff.has(key);
                      return (
                        <label key={key} className={`${styles.filterRow} ${styles.filterRowChild}`}>
                          <input
                            className={styles.filterCheck}
                            type="checkbox"
                            checked={on}
                            onChange={() => {
                              const next = nextQuestPersonSelection(
                                questPeople.map((row) => raidPrepPersonKey(row)),
                                questPersonOff,
                                showQuests,
                                key,
                              );
                              updatePrefs({ showQuests: next.showQuests });
                              onQuestPersonOffChange(new Set(next.offKeys));
                            }}
                          />
                          <span
                            className={styles.filterDot}
                            style={{
                              background:
                                person.userId != null
                                  ? colorForUserId(person.userId)
                                  : colorForTaskId(person.name),
                            }}
                          />
                          <span>{person.name}</span>
                        </label>
                      );
                    })}
                  </FilterCollapsibleGroup>
                </div>
              </>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
