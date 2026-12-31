/** 画布点位：出生点 / Boss / 门锁 / 危险区 / 开关 / 固定武器 / BTR / 战利品。 */

import { escapeHtml } from "@/shared/lib/escapeHtml";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  type TarkovMapBoss,
  type TarkovMapBtrStop,
  type TarkovMapExtract,
  type TarkovMapHazard,
  type TarkovMapLock,
  type TarkovMapLootContainer,
  type TarkovMapLootLoose,
  type TarkovMapSpawn,
  type TarkovMapStationaryWeapon,
  type TarkovMapSwitch,
} from "@/features/guides/tarkov/api/guidesApi";
import { type TarkovCanvasMarker } from "@/features/guides/tarkov/model/tarkovMapCanvasMarkers";
import { pos } from "@/features/guides/tarkov/components/mapViewer/tarkovMapCrs";
import { tarkovBossHref } from "@/features/guides/tarkov/model/tarkovHomeNav";
import {
  tarkovBossMapLabel,
  tarkovMapLabel,
} from "@/features/guides/tarkov/model/tarkovMapLabelsZh";
import { mapLayerFloorBands } from "@/features/guides/tarkov/model/tarkovRaidPrep";
import {
  inventoryThumbUrl,
  transparentThumbUrl,
} from "@/features/guides/tarkov/model/tarkovItemImages";
import { itemHrefFromTypesOrHandbook } from "@/features/guides/tarkov/model/tarkovItemTypes";
import { normalizeBossKind } from "@/features/guides/tarkov/model/tarkovBossKinds";
import {
  addMarkerOutline,
  bindMarkerOutlineHover,
  toggleForcedPolygons,
} from "@/features/guides/tarkov/components/mapViewer/tarkovMapMarkerOutlineLayers";
import { hazardOutlineColor } from "@/features/guides/tarkov/model/tarkovMapMarkerOutlines";
import {
  isExtractKindVisible,
  tarkovExtractFactionCaption,
  tarkovExtractFloorDisplay,
  tarkovExtractStyle,
  type TarkovExtractKindFlags,
} from "@/features/guides/tarkov/model/tarkovMapExtracts";
import {
  isAiPmcBossId,
  isBossKindOn,
  TARKOV_ELITE_BOSS_AVATAR_ANCHOR,
  TARKOV_ELITE_BOSS_AVATAR_SIZE,
  TARKOV_NAMED_BOSS_ICON_ANCHOR,
  TARKOV_NAMED_BOSS_ICON_SIZE,
  TARKOV_SPAWN_KIND_LABELS,
  tarkovBossAccentColor,
  tarkovBossMarkerIcon,
  tarkovSpawnIconAnchor,
  tarkovSpawnIconUrl,
  usableBossPortraitUrl,
  type TarkovSpawnKind,
  type TarkovSpawnKindFlags,
} from "@/features/guides/tarkov/model/tarkovMapSpawns";
import {
  lootContainerKindKey,
  MARKER_ON_FLOOR_Z_BOOST,
  tarkovBtrIconUrl,
  tarkovBtrStopLabel,
  tarkovContainerIconUrl,
  tarkovHazardIconUrl,
  tarkovHazardKindLabel,
  tarkovLockIconUrl,
  tarkovLockKeyBadge,
  tarkovLockTooltipHtml,
  tarkovMarkerFloorDisplay,
  tarkovMarkerTargetFloor,
  tarkovPadlockIconUrl,
  tarkovStationaryIconUrl,
  tarkovStationaryLabel,
  tarkovSwitchIconUrl,
  tarkovSwitchOperationLabel,
  type TarkovLockKeyContext,
  type TarkovMapKindFlags,
  type TarkovMapMarkerPoint,
} from "@/features/guides/tarkov/model/tarkovMapMarkers";
import {
  lootLooseMarkerVisual,
  tarkovLootLooseTooltipHtml,
  type TarkovLootLooseCategoryIndex,
} from "@/features/guides/tarkov/model/tarkovMapLootLoose";
import styles from "../../TarkovMapViewer.module.css";

const CANVAS_ICON_SIZE: [number, number] = [24, 24];
const CANVAS_ANCHOR_CENTER: [number, number] = [12, 12];

const CANVAS_Z = {
  loose: 8,
  loot: 10,
  hazard: 20,
  stationary: 30,
  switch: 40,
  lock: 50,
  spawn: 60,
  boss: 70,
} as const;

function withFloorFade(
  row: TarkovMapMarkerPoint,
  floor: string,
  floorBands: ReturnType<typeof mapLayerFloorBands>,
  marker: TarkovCanvasMarker,
  opts?: { alwaysVisible?: boolean; highlightIds?: ReadonlySet<string> | null },
): TarkovCanvasMarker {
  const view = tarkovMarkerFloorDisplay(row, floor, floorBands, {
    alwaysVisible: opts?.alwaysVisible,
  });
  const searchHit = Boolean(opts?.highlightIds?.has(marker.id));
  const targetFloor = view.onFloor ? undefined : tarkovMarkerTargetFloor(row, floorBands);
  return {
    ...marker,
    onFloor: view.onFloor,
    targetFloor,
    opacity: searchHit ? 1 : view.opacity,
    highlight: marker.highlight || searchHit || undefined,
    zIndex: (marker.zIndex ?? 0) + (searchHit ? MARKER_ON_FLOOR_Z_BOOST + 40 : view.zBoost),
  };
}

function poiLinkHtml(opts: {
  kind: "switch" | "extract";
  id: string;
  label: string;
  iconUrl: string;
  color?: string;
  prefix?: string;
}): string {
  const id = opts.id.trim();
  const label = opts.label.trim();
  if (!label) return "";
  const colorStyle = opts.color ? ` style="color:${escapeHtml(opts.color)}"` : "";
  const prefixHtml = opts.prefix ? `<span>${escapeHtml(opts.prefix)}</span>` : "";
  const iconHtml = `<img class="${styles.poiLinkIcon}" src="${escapeHtml(opts.iconUrl)}" alt="" width="16" height="16"/>`;
  if (!id) {
    return `<span class="${styles.poiLinkStatic}">${prefixHtml}${iconHtml}<strong${colorStyle}>${escapeHtml(label)}</strong></span>`;
  }
  return `<button type="button" class="${styles.poiLink}" data-tarkov-poi-kind="${opts.kind}" data-tarkov-poi-id="${escapeHtml(id)}">${prefixHtml}${iconHtml}<strong${colorStyle}>${escapeHtml(label)}</strong></button>`;
}

function extractPopupExtraHtml(rows: readonly TarkovMapExtract[]): string {
  const lines: string[] = [];
  const targets = [...new Set(rows.map((r) => (r.target_map_name || "").trim()).filter(Boolean))];
  for (const targetName of targets) {
    lines.push(escapeHtml(`前往：${targetName}`));
  }
  const conditions = [...new Set(rows.map((r) => (r.conditions || "").trim()).filter(Boolean))];
  for (const cond of conditions) {
    lines.push(escapeHtml(`条件：${cond}`));
  }
  const switchesByKey = new Map<string, { id: string; name: string }>();
  for (const row of rows) {
    for (const sw of row.switches || []) {
      const id = (sw.id || "").trim();
      const name = (sw.name || id).trim();
      if (!name) continue;
      const key = id || name;
      if (!switchesByKey.has(key)) switchesByKey.set(key, { id, name });
    }
  }
  if (switchesByKey.size > 0) {
    const links = [...switchesByKey.values()]
      .map((sw) =>
        poiLinkHtml({
          kind: "switch",
          id: sw.id,
          label: sw.name,
          iconUrl: tarkovSwitchIconUrl(),
        }),
      )
      .join("");
    lines.push(`<span class="${styles.poiGroupLabel}">触发开关：</span>${links}`);
  }
  const seenItems = new Set<string>();
  for (const row of rows) {
    const item = row.transfer_item;
    if (!item?.id) continue;
    const itemKey = `${item.id}:${item.count ?? 1}`;
    if (seenItems.has(itemKey)) continue;
    seenItems.add(itemKey);
    const label = (item.name || item.short_name || item.id).trim();
    const count = item.count && item.count !== 1 ? `${item.count} × ` : "";
    const href = itemHrefFromTypesOrHandbook(item.id, item.types, item.handbook_ids);
    const thumb =
      transparentThumbUrl(item.icon_link, item.id) || inventoryThumbUrl(item.icon_link, item.id);
    const fallback = inventoryThumbUrl(item.icon_link, item.id);
    const fbAttr =
      fallback && fallback !== thumb ? ` data-fallback-src="${escapeHtml(fallback)}"` : "";
    const img = thumb
      ? `<img class="${styles.popupItemImg}" src="${escapeHtml(thumb)}"${fbAttr} alt="" width="20" height="20"/>`
      : "";
    const text = `需携带 ${count}${label}`;
    lines.push(
      href
        ? `${img}<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`
        : `${img}${escapeHtml(text)}`,
    );
  }
  return lines.map((line) => `<span class="${styles.extractPopupMeta}">${line}</span>`).join("");
}

const EXTRACT_MERGE_DIST_M = 10;

function extractGroupPriority(row: TarkovMapExtract): number {
  return tarkovExtractStyle(row.faction).zIndex;
}

/** 合并同坐标附近的同名多阵营撤离点，避免文字叠影，同时保留阵营合并展示与单独筛选能力。 */
function groupVisibleExtracts(rows: readonly TarkovMapExtract[]): TarkovMapExtract[][] {
  const groups: TarkovMapExtract[][] = [];
  for (const row of rows) {
    const name = (row.name || "").trim();
    let hit: TarkovMapExtract[] | undefined;
    for (const group of groups) {
      const head = group[0];
      if (!head || (head.name || "").trim() !== name) continue;
      if (head.x == null || head.z == null || row.x == null || row.z == null) continue;
      if (Math.hypot(head.x - row.x, head.z - row.z) <= EXTRACT_MERGE_DIST_M) {
        hit = group;
        break;
      }
    }
    if (hit) hit.push(row);
    else groups.push([row]);
  }
  return groups;
}

export type AddExtractMarkersOptions = {
  alwaysShowExtracts?: boolean;
  forcedOutlines?: Set<L.Polygon>;
  extractMarkerById?: Map<string, L.Marker>;
  onPoiClick?: (kind: "switch" | "extract", id: string) => void;
  onOffFloorClick?: (targetFloor: string) => void;
};

export function addExtractMarkers(
  group: L.LayerGroup,
  extracts: TarkovMapExtract[],
  kindFlags: TarkovExtractKindFlags,
  floor: string,
  floorBands: ReturnType<typeof mapLayerFloorBands>,
  outlines: L.LayerGroup,
  opts?: AddExtractMarkersOptions,
) {
  group.clearLayers();
  opts?.extractMarkerById?.clear();
  opts?.forcedOutlines?.clear();
  const visible = extracts.filter(
    (row) => row.x != null && row.z != null && isExtractKindVisible(kindFlags, row.faction),
  );
  for (const cluster of groupVisibleExtracts(visible)) {
    const sorted = [...cluster].sort((a, b) => extractGroupPriority(b) - extractGroupPriority(a));
    const row = sorted[0];
    if (!row || row.x == null || row.z == null) continue;
    const floorView = tarkovExtractFloorDisplay(row, floor, floorBands, {
      alwaysVisible: opts?.alwaysShowExtracts,
    });
    const style = tarkovExtractStyle(row.faction);
    const factions = [
      ...new Set(sorted.map((item) => tarkovExtractFactionCaption(item.faction)).filter(Boolean)),
    ];
    const factionCaption = factions.join(" / ") || "未标注阵营（上游未提供）";
    const marker = L.marker(pos({ x: row.x, z: row.z }), {
      icon: L.divIcon({
        className: styles.extractIcon,
        html: `<span class="${styles.extractRow}"><img class="${styles.extractBadge}" src="${escapeHtml(style.iconUrl)}" alt="" width="24" height="24"/><span class="${styles.extractName}" style="color:${style.color}">${escapeHtml(row.name)}</span></span>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      }),
      title: `${row.name}（${factionCaption}）`,
      opacity: floorView.opacity,
      zIndexOffset: style.zIndex + floorView.zBoost,
      riseOnHover: true,
    });
    marker.bindPopup(
      `<div class="${styles.extractPopup}"><img src="${escapeHtml(style.iconUrl)}" alt="" width="18" height="18"/><strong style="color:${style.color}">${escapeHtml(row.name)}</strong><span>${escapeHtml(factionCaption)}</span>${extractPopupExtraHtml(sorted)}</div>`,
    );
    marker.on("popupopen", (event: L.PopupEvent) => {
      const popupEl = event.popup.getElement();
      if (!popupEl || popupEl.dataset.poiBound === "1") return;
      popupEl.dataset.poiBound = "1";
      popupEl.addEventListener("click", (clickEvent: MouseEvent) => {
        if (!(clickEvent.target instanceof Element)) return;
        const btn = clickEvent.target.closest("[data-tarkov-poi-id]");
        if (!(btn instanceof HTMLElement)) return;
        const id = (btn.getAttribute("data-tarkov-poi-id") || "").trim();
        const kind = btn.getAttribute("data-tarkov-poi-kind");
        if (!id || (kind !== "switch" && kind !== "extract")) return;
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
        marker.closePopup();
        opts?.onPoiClick?.(kind, id);
      });
    });

    const clusterPolygons: Array<{ polygon: L.Polygon; color: string }> = [];
    const seenOutlines = new Set<string>();
    for (const item of sorted) {
      if (item.id) opts?.extractMarkerById?.set(item.id, marker);
      if ((item.outline || []).length < 3) continue;
      const sig = (item.outline || [])
        .map((pt) => `${Math.round((pt.x ?? 0) * 10)},${Math.round((pt.z ?? 0) * 10)}`)
        .join(";");
      if (seenOutlines.has(sig)) continue;
      seenOutlines.add(sig);
      const itemStyle = tarkovExtractStyle(item.faction);
      const polygon = addMarkerOutline(outlines, item.outline, itemStyle.color);
      if (polygon) {
        bindMarkerOutlineHover(marker, polygon, itemStyle.color, opts?.forcedOutlines);
        clusterPolygons.push({ polygon, color: itemStyle.color });
      }
    }
    marker.on("click", () => {
      if (clusterPolygons.length && opts?.forcedOutlines) {
        toggleForcedPolygons(clusterPolygons, opts.forcedOutlines);
      }
      if (!floorView.onFloor && opts?.onOffFloorClick) {
        opts.onOffFloorClick(tarkovMarkerTargetFloor(row, floorBands));
      }
    });
    marker.addTo(group);
  }
}

export function collectPlayerSpawnMarkers(
  spawns: TarkovMapSpawn[],
  kindFlags: TarkovSpawnKindFlags,
  floor: string,
  floorBands: ReturnType<typeof mapLayerFloorBands>,
  opts?: { alwaysShowSnipers?: boolean; highlightIds?: ReadonlySet<string> | null },
): TarkovCanvasMarker[] {
  const out: TarkovCanvasMarker[] = [];
  spawns.forEach((row, index) => {
    const kind = String(row.kind || "")
      .trim()
      .toLowerCase() as TarkovSpawnKind;
    if (kind !== "pmc" && kind !== "scav" && kind !== "sniper") return;
    if (!kindFlags[kind]) return;
    if (row.x == null || row.z == null) return;
    const label = TARKOV_SPAWN_KIND_LABELS[kind];
    const zone = (row.zone_name || "").trim();
    out.push(
      withFloorFade(
        row,
        floor,
        floorBands,
        {
          id: `spawn:${kind}:${index}`,
          x: row.x,
          z: row.z,
          iconUrl: tarkovSpawnIconUrl(kind),
          iconSize: CANVAS_ICON_SIZE,
          iconAnchor: tarkovSpawnIconAnchor(kind),
          tooltipHtml: zone
            ? `<strong>${escapeHtml(label)}</strong><div>${escapeHtml(zone)}</div>`
            : `<strong>${escapeHtml(label)}</strong>`,
          zIndex: CANVAS_Z.spawn,
        },
        {
          alwaysVisible: kind === "sniper" && Boolean(opts?.alwaysShowSnipers),
          highlightIds: opts?.highlightIds,
        },
      ),
    );
  });
  return out;
}

function formatLocationChanceLine(locLabel: string, locChance: number | undefined): string {
  const raw = typeof locChance === "number" && Number.isFinite(locChance) ? locChance : 0;
  const pct = raw > 0 && raw <= 1 ? Math.round(raw * 100) : Math.round(raw);
  const showLocPct = pct > 0 && pct < 100;
  if (locLabel && showLocPct) return `${locLabel}（该区占比 ${pct}%）`;
  if (locLabel) return locLabel;
  if (showLocPct) return `该区占比 ${pct}%`;
  return "";
}

export function collectBossMarkers(
  bosses: TarkovMapBoss[],
  floor: string,
  floorBands: ReturnType<typeof mapLayerFloorBands>,
  mapKey?: string,
  bossKinds?: TarkovMapKindFlags,
  opts?: { highlightIds?: ReadonlySet<string> | null; showAiPmcDefaultOn?: boolean },
): TarkovCanvasMarker[] {
  const out: TarkovCanvasMarker[] = [];
  const isRawToken = (value: string) =>
    /^[0-9a-f]{40}$/i.test(value) || /^(?:autoId_|switch_)/i.test(value);
  bosses.forEach((boss, bossIndex) => {
    const bossId = (boss.id || "").trim();
    if (bossId && !opts?.showAiPmcDefaultOn && !isBossKindOn(bossKinds, bossId)) return;
    const label = tarkovBossMapLabel(boss.name);
    const chance =
      (boss.spawn_chance_label || "").trim() ||
      (boss.spawn_chance != null && boss.spawn_chance > 0 ? `${boss.spawn_chance}%` : "");
    const fallbackIcon = tarkovBossMarkerIcon(boss.kind, boss);
    const portraitUrl = usableBossPortraitUrl(boss.portrait_link);
    const isNamed = normalizeBossKind(boss.kind) === "boss";
    const avatarSize = isNamed ? TARKOV_NAMED_BOSS_ICON_SIZE : TARKOV_ELITE_BOSS_AVATAR_SIZE;
    const avatarAnchor = isNamed ? TARKOV_NAMED_BOSS_ICON_ANCHOR : TARKOV_ELITE_BOSS_AVATAR_ANCHOR;
    const ringColor = tarkovBossAccentColor(boss);
    const switchRefs = new Map<string, { id: string; name: string }>();
    for (const sw of boss.switches || []) {
      const id = String(sw.id || "").trim();
      const name = String(sw.name || "").trim();
      if (!name || isRawToken(name)) continue;
      if (!switchRefs.has(name)) switchRefs.set(name, { id, name });
    }
    const triggers = [
      ...new Set(
        (boss.spawn_triggers || [])
          .map((t) => String(t).trim())
          .filter((t) => Boolean(t) && !isRawToken(t)),
      ),
    ];
    const isAiPmc = isAiPmcBossId(bossId);
    const slug = (boss.slug || "").trim();
    const displayTitle = isAiPmc ? `${label}（AI PMC）` : label;
    const titleHtml = slug
      ? `<a class="${styles.bossTipLink}" href="${escapeHtml(tarkovBossHref(slug))}" data-tarkov-boss-slug="${escapeHtml(slug)}"><strong>${escapeHtml(displayTitle)}</strong></a>`
      : `<strong>${escapeHtml(displayTitle)}</strong>`;
    const switchesHtml =
      switchRefs.size > 0
        ? `<div class="${styles.poiStack}"><span class="${styles.poiGroupLabel}">触发开关：</span>${[
            ...switchRefs.values(),
          ]
            .map((sw) =>
              poiLinkHtml({
                kind: "switch",
                id: sw.id,
                label: sw.name,
                iconUrl: tarkovSwitchIconUrl(),
              }),
            )
            .join("")}</div>`
        : "";
    (boss.locations || []).forEach((loc, locIndex) => {
      const locLabel = loc.name ? tarkovMapLabel(loc.name, mapKey) : "";
      const locLine = formatLocationChanceLine(
        locLabel && locLabel !== label ? locLabel : "",
        loc.chance,
      );
      (loc.positions || []).forEach((point, pointIndex) => {
        if (point.x == null || point.z == null) return;
        out.push(
          withFloorFade(
            point,
            floor,
            floorBands,
            {
              id: `boss:${bossId || bossIndex}:${locIndex}:${pointIndex}`,
              x: point.x,
              z: point.z,
              iconUrl: portraitUrl || fallbackIcon.iconUrl,
              fallbackIconUrl: portraitUrl ? fallbackIcon.iconUrl : undefined,
              avatarRingColor: portraitUrl ? ringColor : undefined,
              iconSize: portraitUrl ? avatarSize : fallbackIcon.iconSize,
              iconAnchor: portraitUrl ? avatarAnchor : fallbackIcon.iconAnchor,
              tooltipHtml: [
                titleHtml,
                isAiPmc ? "<div>PvE AI PMC 小队（Boss 波次生成）</div>" : "",
                chance ? `<div>出生率 ${escapeHtml(chance)}</div>` : "",
                switchesHtml,
                !switchesHtml && triggers.length
                  ? `<div>触发条件：${escapeHtml(triggers.join("、"))}</div>`
                  : "",
                locLine ? `<div>${escapeHtml(locLine)}</div>` : "",
              ]
                .filter(Boolean)
                .join(""),
              zIndex: CANVAS_Z.boss,
            },
            { highlightIds: opts?.highlightIds },
          ),
        );
      });
    });
  });
  // 多 Boss 共用同一坐标时做水平像素扇形错开（不改原始世界坐标），避免头像完全叠死
  const buckets = new Map<string, TarkovCanvasMarker[]>();
  for (const marker of out) {
    const key = `${Math.round(marker.x * 2)}:${Math.round(marker.z * 2)}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(marker);
    else buckets.set(key, [marker]);
  }
  for (const bucket of buckets.values()) {
    if (bucket.length <= 1) continue;
    bucket.forEach((marker, idx) => {
      const shift = Math.round((idx - (bucket.length - 1) / 2) * 18);
      marker.iconAnchor = [marker.iconAnchor[0] - shift, marker.iconAnchor[1]];
    });
  }
  return out;
}

export function collectLockMarkers(
  locks: TarkovMapLock[],
  floor: string,
  floorBands: ReturnType<typeof mapLayerFloorBands>,
  onLockClick?: (keyId: string) => void,
  lockKey?: TarkovLockKeyContext,
  emphasize = false,
  opts?: { highlightIds?: ReadonlySet<string> | null },
): TarkovCanvasMarker[] {
  const out: TarkovCanvasMarker[] = [];
  const iconUrl = tarkovLockIconUrl();
  const size: [number, number] = emphasize ? [32, 32] : CANVAS_ICON_SIZE;
  const anchor: [number, number] = emphasize ? [16, 16] : CANVAS_ANCHOR_CENTER;
  const tipClasses = {
    tip: styles.lockTip,
    icon: styles.lockTipIcon,
    text: styles.lockTipText,
    status: styles.lockTipStatus,
    chips: styles.lockTipChips,
    chip: styles.lockTipChip,
    chipLabel: styles.lockTipChipLabel,
  };
  locks.forEach((row, index) => {
    if (row.x == null || row.z == null) return;
    const keyId = (row.key_id || "").trim();
    const badge = tarkovLockKeyBadge(keyId, lockKey);
    const marker = withFloorFade(
      row,
      floor,
      floorBands,
      {
        id: `lock:${row.id || index}`,
        x: row.x,
        z: row.z,
        iconUrl,
        iconSize: size,
        iconAnchor: anchor,
        tooltipHtml: tarkovLockTooltipHtml(row, tipClasses, lockKey),
        onClick: keyId && onLockClick ? () => onLockClick(keyId) : undefined,
        zIndex: CANVAS_Z.lock,
        badge,
      },
      { highlightIds: opts?.highlightIds },
    );
    if (emphasize) {
      marker.opacity = 1;
      marker.highlight = true;
      marker.zIndex = (marker.zIndex ?? 0) + 20;
    }
    out.push(marker);
  });
  return out;
}

export type TarkovMapPadlockLike = {
  id?: string | null;
  x?: number | null;
  y?: number | null;
  z?: number | null;
};

export function collectPadlockMarkers(
  padlocks: ReadonlyArray<TarkovMapPadlockLike>,
  floor: string,
  floorBands: ReturnType<typeof mapLayerFloorBands>,
): TarkovCanvasMarker[] {
  const out: TarkovCanvasMarker[] = [];
  const iconUrl = tarkovPadlockIconUrl();
  padlocks.forEach((row, index) => {
    if (row.x == null || row.z == null) return;
    out.push(
      withFloorFade(row, floor, floorBands, {
        id: `padlock:${row.id || index}`,
        x: row.x,
        z: row.z,
        iconUrl,
        iconSize: [20, 20],
        iconAnchor: [10, 10],
        tooltipHtml: "<strong>挂锁</strong><div>可射击或近战破坏</div>",
        zIndex: CANVAS_Z.lock - 5,
      }),
    );
  });
  return out;
}

export function collectHazardMarkers(
  hazards: TarkovMapHazard[],
  kindOn: (kind: string) => boolean,
  floor: string,
  floorBands: ReturnType<typeof mapLayerFloorBands>,
): TarkovCanvasMarker[] {
  const out: TarkovCanvasMarker[] = [];
  hazards.forEach((row, index) => {
    if (row.x == null || row.z == null) return;
    const kind = String(row.hazard_type || "").trim();
    if (!kindOn(kind)) return;
    const name = tarkovHazardKindLabel(kind, row.name || "");
    const hasOutline = (row.outline || []).length >= 3;
    out.push(
      withFloorFade(row, floor, floorBands, {
        id: `hazard:${row.id || index}`,
        x: row.x,
        z: row.z,
        iconUrl: tarkovHazardIconUrl(kind),
        iconSize: CANVAS_ICON_SIZE,
        iconAnchor: CANVAS_ANCHOR_CENTER,
        tooltipHtml: hasOutline
          ? `<strong>${escapeHtml(name)}</strong><div class="${styles.tipSubHint}">点击锁定 / 取消显示范围</div>`
          : `<strong>${escapeHtml(name)}</strong>`,
        zIndex: CANVAS_Z.hazard,
      }),
    );
  });
  return out;
}

export function addHazardOutlines(
  group: L.LayerGroup,
  byId: Map<string, L.Polygon>,
  hazards: TarkovMapHazard[],
  kindOn: (kind: string) => boolean,
  opts?: { alwaysShowHazardBounds?: boolean; forcedIds?: ReadonlySet<string> },
) {
  hazards.forEach((row, index) => {
    if (row.x == null || row.z == null) return;
    const kind = String(row.hazard_type || "").trim();
    if (!kindOn(kind)) return;
    const id = `hazard:${row.id || index}`;
    const shown = Boolean(opts?.alwaysShowHazardBounds || opts?.forcedIds?.has(id));
    const polygon = addMarkerOutline(group, row.outline, hazardOutlineColor(kind), shown);
    if (polygon) byId.set(id, polygon);
  });
}

export function addSwitchOutlines(
  group: L.LayerGroup,
  byId: Map<string, L.Polygon>,
  switches: TarkovMapSwitch[],
) {
  switches.forEach((row, index) => {
    if (row.x == null || row.z == null || !row.outline?.length) return;
    const polygon = addMarkerOutline(group, row.outline, "#5bc0de");
    if (polygon) byId.set(`switch:${row.id || index}`, polygon);
  });
}

export function addLockOutlines(
  group: L.LayerGroup,
  byId: Map<string, L.Polygon>,
  locks: TarkovMapLock[],
) {
  locks.forEach((row, index) => {
    if (row.x == null || row.z == null || !row.outline?.length) return;
    const polygon = addMarkerOutline(group, row.outline, "#e8c36a");
    if (polygon) byId.set(`lock:${row.id || index}`, polygon);
  });
}

export function collectSwitchMarkers(
  switches: TarkovMapSwitch[],
  floor: string,
  floorBands: ReturnType<typeof mapLayerFloorBands>,
  opts?: {
    extracts?: readonly TarkovMapExtract[];
    highlightIds?: ReadonlySet<string> | null;
  },
): TarkovCanvasMarker[] {
  const out: TarkovCanvasMarker[] = [];
  const iconUrl = tarkovSwitchIconUrl();
  const extractById = new Map<string, TarkovMapExtract>();
  for (const ext of opts?.extracts || []) {
    if (ext.id) extractById.set(ext.id, ext);
  }
  switches.forEach((row, index) => {
    if (row.x == null || row.z == null) return;
    const name = (row.name || "").trim() || "开关";
    const blocks: string[] = [`<strong>${escapeHtml(name)}</strong>`];
    const activated = (row.activated_by || "").trim();
    const activatedId = (row.activated_by_id || "").trim();
    if (activated) {
      blocks.push(
        `<div class="${styles.poiStack}"><span class="${styles.poiGroupLabel}">由以下开关激活：</span>${poiLinkHtml(
          {
            kind: "switch",
            id: activatedId,
            label: activated,
            iconUrl,
          },
        )}</div>`,
      );
    }
    const actRows = (row.activates || []).filter((item) => Boolean((item.name || "").trim()));
    if (actRows.length > 0) {
      const actHtml = actRows
        .map((item) => {
          const target = (item.name || "").trim();
          const targetId = (item.target_id || "").trim();
          const opLabel = tarkovSwitchOperationLabel(item.operation);
          if (item.kind === "extract") {
            const ext = targetId ? extractById.get(targetId) : undefined;
            const extStyle = tarkovExtractStyle(ext?.faction);
            return poiLinkHtml({
              kind: "extract",
              id: targetId,
              label: target,
              iconUrl: extStyle.iconUrl,
              color: extStyle.color,
              prefix: `${opLabel} `,
            });
          }
          return poiLinkHtml({
            kind: "switch",
            id: targetId,
            label: target,
            iconUrl,
            prefix: `${opLabel} `,
          });
        })
        .join("");
      blocks.push(
        `<div class="${styles.poiStack}"><span class="${styles.poiGroupLabel}">激活目标：</span>${actHtml}</div>`,
      );
    }
    out.push(
      withFloorFade(
        row,
        floor,
        floorBands,
        {
          id: `switch:${row.id || index}`,
          x: row.x,
          z: row.z,
          iconUrl,
          iconSize: CANVAS_ICON_SIZE,
          iconAnchor: CANVAS_ANCHOR_CENTER,
          tooltipHtml: blocks.join(""),
          zIndex: CANVAS_Z.switch,
        },
        { highlightIds: opts?.highlightIds },
      ),
    );
  });
  return out;
}

export function collectStationaryMarkers(
  weapons: TarkovMapStationaryWeapon[],
  floor: string,
  floorBands: ReturnType<typeof mapLayerFloorBands>,
): TarkovCanvasMarker[] {
  const out: TarkovCanvasMarker[] = [];
  const iconUrl = tarkovStationaryIconUrl();
  weapons.forEach((row, index) => {
    if (row.x == null || row.z == null) return;
    const name = tarkovStationaryLabel(row);
    out.push(
      withFloorFade(row, floor, floorBands, {
        id: `stationary:${row.id || index}`,
        x: row.x,
        z: row.z,
        iconUrl,
        iconSize: CANVAS_ICON_SIZE,
        iconAnchor: CANVAS_ANCHOR_CENTER,
        tooltipHtml: `<strong>${escapeHtml(name)}</strong>`,
        zIndex: CANVAS_Z.stationary,
      }),
    );
  });
  return out;
}

export function addBtrMarkers(
  group: L.LayerGroup,
  stops: TarkovMapBtrStop[],
  floor: string,
  floorBands: ReturnType<typeof mapLayerFloorBands>,
  opts?: { onOffFloorClick?: (targetFloor: string) => void },
) {
  group.clearLayers();
  for (const row of stops) {
    if (row.x == null || row.z == null) continue;
    const name = tarkovBtrStopLabel(row);
    const floorView = tarkovMarkerFloorDisplay(row, floor, floorBands);
    const marker = L.marker(pos({ x: row.x, z: row.z }), {
      icon: L.divIcon({
        className: styles.extractIcon,
        html: `<span class="${styles.btrRow}"><img class="${styles.btrBadge}" src="${escapeHtml(tarkovBtrIconUrl())}" alt="" width="16" height="16"/><span class="${styles.btrName}">${escapeHtml(name)}</span></span>`,
        iconSize: [16, 16],
        iconAnchor: [8, 8],
      }),
      title: `BTR · ${name}`,
      opacity: floorView.opacity,
      zIndexOffset: floorView.zBoost,
      riseOnHover: true,
    });
    marker.bindPopup(
      `<div class="${styles.extractPopup}"><img src="${escapeHtml(tarkovBtrIconUrl())}" alt="" width="16" height="16"/><strong>${escapeHtml(name)}</strong><span>BTR 停靠</span></div>`,
    );
    marker.on("click", () => {
      if (!floorView.onFloor && opts?.onOffFloorClick) {
        opts.onOffFloorClick(tarkovMarkerTargetFloor(row, floorBands));
      }
    });
    marker.addTo(group);
  }
}

export function collectLootContainerMarkers(
  containers: TarkovMapLootContainer[],
  kindOn: (kind: string) => boolean,
  floor: string,
  floorBands: ReturnType<typeof mapLayerFloorBands>,
  opts?: { highlightIds?: ReadonlySet<string> | null },
): TarkovCanvasMarker[] {
  const out: TarkovCanvasMarker[] = [];
  containers.forEach((row, index) => {
    if (row.x == null || row.z == null) return;
    const kind = lootContainerKindKey(row);
    if (!kindOn(kind)) return;
    const name = (row.name || "").trim() || kind || "容器";
    out.push(
      withFloorFade(
        row,
        floor,
        floorBands,
        {
          id: `loot:${row.id || index}`,
          x: row.x,
          z: row.z,
          iconUrl: tarkovContainerIconUrl(kind),
          iconSize: CANVAS_ICON_SIZE,
          iconAnchor: CANVAS_ANCHOR_CENTER,
          tooltipHtml: `<strong>${escapeHtml(name)}</strong>`,
          zIndex: CANVAS_Z.loot,
        },
        { highlightIds: opts?.highlightIds },
      ),
    );
  });
  return out;
}

export function collectLootLooseMarkers(
  rows: TarkovMapLootLoose[],
  floor: string,
  floorBands: ReturnType<typeof mapLayerFloorBands>,
  kindOn: (row: TarkovMapLootLoose) => boolean,
  onItemClick?: (itemId: string, types: string[], handbookIds: string[]) => void,
  opts?: {
    categoryIndex?: TarkovLootLooseCategoryIndex | null;
    activeFlags?: TarkovMapKindFlags | null;
    highlightIds?: ReadonlySet<string> | null;
  },
): TarkovCanvasMarker[] {
  const out: TarkovCanvasMarker[] = [];
  const tipClasses = {
    tip: styles.lootLooseTip,
    icon: styles.lootLooseTipIcon,
    item: styles.lootLooseTipItem,
    count: styles.lootLooseTipCount,
    card: styles.lootLooseItemCard,
    cardIcon: styles.lootLooseItemCardIcon,
    cardBody: styles.lootLooseItemCardBody,
    cardName: styles.lootLooseItemCardName,
    cardMeta: styles.lootLooseItemCardMeta,
    grid: styles.lootLooseTipGrid,
    footer: styles.lootLooseFooter,
    moreBtn: styles.lootLooseMoreBtn,
    preview: styles.lootLoosePreviewBar,
    single: styles.lootLooseSingle,
    singleIcon: styles.lootLooseSingleIcon,
    singleBody: styles.lootLooseSingleBody,
    singleName: styles.lootLooseSingleName,
    singleMeta: styles.lootLooseSingleMeta,
    section: styles.lootLooseSection,
    sectionTitle: styles.lootLooseSectionTitle,
    sectionGrid: styles.lootLooseSectionGrid,
    matchedItem: styles.lootLooseMatchedItem,
  };
  rows.forEach((row, index) => {
    if (row.x == null || row.z == null) return;
    if (!kindOn(row)) return;
    const rawItems = row.items || [];
    if (!rawItems.length) return;
    const first = rawItems[0];
    const single = rawItems.length === 1;
    const firstId = (first?.id || "").trim();
    // 严格对齐 tarkov.dev：混刷点位一律使用 loose_loot.png，不因单一子分类勾选而覆写图标
    const visual = lootLooseMarkerVisual(row, opts?.categoryIndex);
    const tipOpts = {
      activeFlags: opts?.activeFlags,
      categoryIndex: opts?.categoryIndex,
    };
    out.push(
      withFloorFade(
        row,
        floor,
        floorBands,
        {
          id: `loose:${row.id || index}`,
          x: row.x,
          z: row.z,
          iconUrl: visual.iconUrl,
          fallbackIconUrl: visual.fallbackIconUrls[0],
          fallbackIconUrls:
            visual.fallbackIconUrls.length > 1 ? visual.fallbackIconUrls.slice(1) : undefined,
          iconFit: visual.isItemArt ? "contain" : undefined,
          iconOutline: visual.isItemArt || undefined,
          iconSize: CANVAS_ICON_SIZE,
          iconAnchor: CANVAS_ANCHOR_CENTER,
          tooltipHtml: tarkovLootLooseTooltipHtml(rawItems, tipClasses, tipOpts),
          renderTooltipHtml:
            rawItems.length > 24
              ? (limit) => tarkovLootLooseTooltipHtml(rawItems, tipClasses, { ...tipOpts, limit })
              : undefined,
          tooltipTotalItems: rawItems.length,
          onClick:
            single && firstId && onItemClick
              ? () => onItemClick(firstId, first?.types || [], first?.handbook_ids || [])
              : undefined,
          zIndex: CANVAS_Z.loose,
        },
        { highlightIds: opts?.highlightIds },
      ),
    );
  });
  return out;
}
