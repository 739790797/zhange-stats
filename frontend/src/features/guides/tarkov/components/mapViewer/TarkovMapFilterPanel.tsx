import { Children, useCallback, useEffect, useMemo, type ReactNode, type Ref } from "react";
import { apiError } from "@/shared/api/apiError";
import type {
  TarkovMapBoss,
  TarkovMapBtrStop,
  TarkovMapHazard,
  TarkovMapLock,
  TarkovMapLootContainer,
  TarkovMapLootLoose,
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
  floorLabel,
  type TarkovDevFloorLayer,
  type TarkovDevMapLayer,
} from "@/features/guides/tarkov/model/tarkovMapImages";
import {
  mapLootLayerTogglesVisible,
  overlayFlagsForMode,
  withExtractKind,
  withHazardKind,
  withLootContainerKind,
  withLootLooseKind,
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
  spawnKindsPresent,
  TARKOV_SPAWN_KIND_LABELS,
  tarkovSpawnIconUrl,
  withSpawnKindsForPresent,
} from "@/features/guides/tarkov/model/tarkovMapSpawns";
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
  tarkovStationaryIconUrl,
  tarkovSwitchIconUrl,
  withArrivedLootKindsOn,
  withKindsForPresent,
} from "@/features/guides/tarkov/model/tarkovMapMarkers";
import {
  isLootLooseKindOn,
  lootLooseKindLabel,
  lootLooseKindsPresent,
  tarkovLooseLootKindIconUrl,
} from "@/features/guides/tarkov/model/tarkovMapLootLoose";
import floatStyles from "../TarkovMapFloat.module.css";
import styles from "../TarkovMapViewer.module.css";
import { floorLayerSupportsStyle, floorLayerUnavailableReason } from "./layers/base";

function FilterCheckRow({
  checked,
  onChange,
  icon,
  label,
  child,
  inputRef,
}: {
  checked: boolean;
  onChange: () => void;
  icon?: string;
  label: string;
  child?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}) {
  return (
    <label className={`${styles.filterRow}${child ? ` ${styles.filterRowChild}` : ""}`}>
      <input
        ref={inputRef}
        className={styles.filterCheck}
        type="checkbox"
        checked={checked}
        onChange={onChange}
      />
      {icon ? <img className={styles.filterIcon} src={icon} alt="" width={14} height={14} /> : null}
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
  showPadlocks?: boolean;
  onTogglePadlocks?: () => void;
  hazards: TarkovMapHazard[];
  switches: TarkovMapSwitch[];
  stationaryWeapons: TarkovMapStationaryWeapon[];
  btrStops: TarkovMapBtrStop[];
  placeLabelsCount: number;
  lootContainers: TarkovMapLootContainer[];
  lootLoose: TarkovMapLootLoose[];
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
  showPadlocks = false,
  onTogglePadlocks,
  hazards,
  switches,
  stationaryWeapons,
  btrStops,
  placeLabelsCount,
  lootContainers,
  lootLoose,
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
    showLabels,
    showQuests,
    showLocks,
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

  const spawnKindOptions = useMemo(() => spawnKindsPresent({ spawns, bosses }), [spawns, bosses]);
  const spawnsParentOn = allPresentSpawnKindsOn(spawnKinds, spawnKindOptions);
  const spawnsParentPartial =
    !spawnsParentOn && anyPresentSpawnKindOn(spawnKinds, spawnKindOptions);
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

  const looseKindOptions = useMemo(() => lootLooseKindsPresent(lootLoose), [lootLoose]);
  const looseParentOn = lootFilterParentOn(showLootLoose, looseKindOptions, lootLooseKinds);
  const looseParentPartial =
    looseKindOptions.length > 0 &&
    !looseParentOn &&
    showLootLoose &&
    anyPresentKindOn(lootLooseKinds, looseKindOptions, false);
  const looseParentRef = useCallback(
    (el: HTMLInputElement | null) => {
      if (el) el.indeterminate = looseParentPartial;
    },
    [looseParentPartial],
  );

  const usableItems = useMemo(() => {
    const items: { key: "showLocks" | "showSwitches" | "showStationary"; on: boolean }[] = [];
    if (locks.length) items.push({ key: "showLocks", on: showLocks });
    if (stationaryWeapons.length) {
      items.push({ key: "showStationary", on: showStationary });
    }
    if (switches.length) items.push({ key: "showSwitches", on: showSwitches });
    return items;
  }, [
    locks.length,
    switches.length,
    stationaryWeapons.length,
    showLocks,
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

  useEffect(() => {
    if (!prefs.showLootContainers || !lootKindOptions.length) return;
    const next = withArrivedLootKindsOn(prefs.lootContainerKinds, lootKindOptions, true);
    if (next === prefs.lootContainerKinds) return;
    updatePrefs((prev) => ({
      ...prev,
      lootContainerKinds: withArrivedLootKindsOn(
        prev.lootContainerKinds,
        lootKindOptions,
        prev.showLootContainers,
      ),
    }));
  }, [lootKindOptions, prefs.lootContainerKinds, prefs.showLootContainers, updatePrefs]);

  useEffect(() => {
    if (!prefs.showLootLoose || !looseKindOptions.length) return;
    const next = withArrivedLootKindsOn(prefs.lootLooseKinds, looseKindOptions, true);
    if (next === prefs.lootLooseKinds) return;
    updatePrefs((prev) => ({
      ...prev,
      lootLooseKinds: withArrivedLootKindsOn(
        prev.lootLooseKinds,
        looseKindOptions,
        prev.showLootLoose,
      ),
    }));
  }, [looseKindOptions, prefs.lootLooseKinds, prefs.showLootLoose, updatePrefs]);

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
                  <span>地面</span>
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
                        checked={showLabels}
                        label={TARKOV_MAP_FILTER_GROUP_LABELS.landmarks}
                        onChange={() => updatePrefs({ showLabels: !showLabels })}
                      />
                    }
                  >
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
                        onChange={() =>
                          updatePrefs((prev) => ({
                            ...prev,
                            spawnKinds: withSpawnKindsForPresent(
                              prev.spawnKinds,
                              spawnKindOptions,
                              !spawnsParentOn,
                            ),
                          }))
                        }
                      />
                    }
                  >
                    {spawnKindOptions.map((kind) => (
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
                    ))}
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
                    {padlocksCount > 0 && onTogglePadlocks ? (
                      <FilterCheckRow
                        child
                        checked={showPadlocks}
                        icon={tarkovLockIconUrl()}
                        label={`挂锁（${padlocksCount}）`}
                        onChange={onTogglePadlocks}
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
                            updatePrefs((prev) =>
                              withLootContainerKind(
                                prev,
                                kind,
                                !(
                                  prev.showLootContainers &&
                                  isLootContainerKindOn(prev.lootContainerKinds, kind)
                                ),
                              ),
                            )
                          }
                        />
                      ))
                    ) : showLootContainers && lootFetching ? (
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
                            return {
                              ...prev,
                              showLootLoose: on,
                              lootLooseKinds: withKindsForPresent(
                                prev.lootLooseKinds,
                                looseKindOptions,
                                on,
                              ),
                            };
                          })
                        }
                      />
                    }
                  >
                    {looseKindOptions.length ? (
                      looseKindOptions.map((kind) => (
                        <FilterCheckRow
                          key={kind}
                          child
                          checked={showLootLoose && isLootLooseKindOn(lootLooseKinds, kind)}
                          icon={tarkovLooseLootKindIconUrl(kind)}
                          label={lootLooseKindLabel(kind)}
                          onChange={() =>
                            updatePrefs((prev) =>
                              withLootLooseKind(
                                prev,
                                kind,
                                !(
                                  prev.showLootLoose && isLootLooseKindOn(prev.lootLooseKinds, kind)
                                ),
                              ),
                            )
                          }
                        />
                      ))
                    ) : showLootLoose && lootFetching ? (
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
