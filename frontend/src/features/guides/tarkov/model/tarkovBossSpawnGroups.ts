/** 按随从组合把多张图合成一套刷法（地点横向、随从只写一次）。 */

import { toFiniteNumber } from "@/features/guides/tarkov/model/tarkovNumbers";

export type BossSpawnFieldStatus = "known" | "missing" | "invalid";
export type BossSpawnChanceStatus = BossSpawnFieldStatus | "partial";

export type BossSpawnMapChip = {
  slug: string;
  name: string;
  spawnChance: string;
  spawnChanceKnown?: boolean;
  spawnChanceStatus?: BossSpawnChanceStatus;
  waveCount?: number;
};

export type BossSpawnPoint = {
  x: number;
  y: number;
  z: number;
};

export type BossSpawnLocationChip = {
  mapSlug: string;
  mapName: string;
  name: string;
  chance: number;
  chanceKnown?: boolean;
  chanceStatus?: BossSpawnFieldStatus;
  chanceValue?: number | null;
  chanceInherited?: boolean;
  positions: BossSpawnPoint[];
};

export type BossSpawnEscortChip = {
  mobId?: string;
  slug: string;
  name: string;
  count: number;
  countKnown?: boolean;
  countStatus?: BossSpawnFieldStatus;
  countValue?: number | null;
  chance: number;
  chanceKnown?: boolean;
  chanceStatus?: BossSpawnFieldStatus;
  chanceValue?: number | null;
};

export type BossSpawnGroup = {
  maps: BossSpawnMapChip[];
  sharedSpawnChance: string | null;
  spawnChanceKnown?: boolean;
  spawnChanceStatus?: BossSpawnChanceStatus;
  landLabel: string;
  spawnTime?: number | null;
  spawnTimeKnown?: boolean;
  spawnTimeStatus?: BossSpawnFieldStatus;
  spawnTimeRandom?: boolean;
  spawnTrigger?: string;
  locations: BossSpawnLocationChip[];
  escorts: BossSpawnEscortChip[];
  escortAmounts?: BossSpawnEscortChip[];
  isEscortWave?: boolean;
  parentMobId?: string;
  parentSlug?: string;
  parentName?: string;
  parentWaveKey?: string;
  parentSpawnChance?: string;
  parentSpawnChanceKnown?: boolean;
  parentSpawnChanceStatus?: BossSpawnChanceStatus;
  sourceMobId?: string;
  sourceMobName?: string;
  showLocationChance: boolean;
};

export type BossSpawnGroupInput = {
  maps?:
    | {
        slug?: string | null;
        name?: string | null;
        spawn_chance?: string | null;
        spawn_chance_known?: boolean | null;
        spawn_chance_status?: BossSpawnChanceStatus | string | null;
        wave_count?: number | null;
      }[]
    | null;
  spawn_locations?:
    | {
        map?: string | null;
        map_slug?: string | null;
        name?: string | null;
        chance?: number | string | null;
        chance_known?: boolean | null;
        chance_status?: BossSpawnFieldStatus | string | null;
        chance_value?: number | null;
        chance_inherited?: boolean | null;
        positions?: { x?: number | null; y?: number | null; z?: number | null }[] | null;
      }[]
    | null;
  escorts?:
    | {
        mob_id?: string | null;
        slug?: string | null;
        name?: string | null;
        count?: number | string | null;
        count_known?: boolean | null;
        count_status?: BossSpawnFieldStatus | string | null;
        count_value?: number | null;
        chance?: number | string | null;
        chance_known?: boolean | null;
        chance_status?: BossSpawnFieldStatus | string | null;
        chance_value?: number | null;
        map?: string | null;
        map_slug?: string | null;
      }[]
    | null;
};

function normalizeFieldStatus(raw?: string | null): BossSpawnFieldStatus | null {
  if (raw === "known" || raw === "missing" || raw === "invalid") return raw;
  return null;
}

function normalizeChanceStatus(raw?: string | null): BossSpawnChanceStatus | null {
  if (raw === "known" || raw === "missing" || raw === "invalid" || raw === "partial") return raw;
  return null;
}

export function parseSpawnChanceField(
  rawValue: unknown,
  rawKnown?: boolean | null,
  rawStatus?: string | null,
  rawValueOverride?: number | null,
): {
  chance: number;
  chanceKnown: boolean;
  chanceStatus: BossSpawnFieldStatus;
  chanceValue: number | null;
} {
  const statusHint = normalizeFieldStatus(rawStatus);
  if (statusHint === "invalid") {
    return { chance: 0, chanceKnown: false, chanceStatus: "invalid", chanceValue: null };
  }
  if (statusHint === "missing" || rawKnown === false) {
    return { chance: 0, chanceKnown: false, chanceStatus: "missing", chanceValue: null };
  }
  const candidate = rawValueOverride !== undefined ? rawValueOverride : rawValue;
  if (candidate === null || candidate === undefined) {
    return { chance: 0, chanceKnown: false, chanceStatus: "missing", chanceValue: null };
  }
  if (typeof candidate === "string" && !candidate.trim()) {
    return { chance: 0, chanceKnown: false, chanceStatus: "missing", chanceValue: null };
  }
  const parsed = toFiniteNumber(candidate);
  if (parsed === null || parsed < 0 || parsed > 1) {
    return { chance: 0, chanceKnown: false, chanceStatus: "invalid", chanceValue: null };
  }
  return { chance: parsed, chanceKnown: true, chanceStatus: "known", chanceValue: parsed };
}

export function parseEscortCountField(
  rawValue: unknown,
  rawKnown?: boolean | null,
  rawStatus?: string | null,
  rawValueOverride?: number | null,
): {
  count: number;
  countKnown: boolean;
  countStatus: BossSpawnFieldStatus;
  countValue: number | null;
} {
  const statusHint = normalizeFieldStatus(rawStatus);
  if (statusHint === "invalid") {
    return { count: 0, countKnown: false, countStatus: "invalid", countValue: null };
  }
  if (statusHint === "missing" || rawKnown === false) {
    return { count: 0, countKnown: false, countStatus: "missing", countValue: null };
  }
  const candidate = rawValueOverride !== undefined ? rawValueOverride : rawValue;
  if (candidate === null || candidate === undefined) {
    return { count: 0, countKnown: false, countStatus: "missing", countValue: null };
  }
  if (typeof candidate === "string" && !candidate.trim()) {
    return { count: 0, countKnown: false, countStatus: "missing", countValue: null };
  }
  const parsed = toFiniteNumber(candidate);
  if (parsed === null || !Number.isInteger(parsed) || parsed < 0) {
    return { count: 0, countKnown: false, countStatus: "invalid", countValue: null };
  }
  return { count: parsed, countKnown: true, countStatus: "known", countValue: parsed };
}

export function formatSpawnChanceLabel(
  chanceText: string | null | undefined,
  known?: boolean,
  status?: BossSpawnChanceStatus,
): string {
  const text = (chanceText || "").trim();
  if (status === "invalid") return text ? `${text}·含无效` : "无效";
  if (status === "missing") return text ? `${text}·含未知` : "未知";
  if (status === "partial") return text ? `${text}·含未知` : "部分未知";
  if (text) return text;
  if (known === false) return "未知";
  return "";
}

export function formatLocationChanceValue(row: {
  chance?: number | null;
  chanceKnown?: boolean;
  chanceStatus?: BossSpawnFieldStatus;
  chanceValue?: number | null;
}): string {
  if (row.chanceStatus === "invalid") return "无效";
  if (row.chanceStatus === "missing" || row.chanceKnown === false) return "未知";
  const val = row.chanceValue !== undefined ? row.chanceValue : row.chance;
  if (val == null || !Number.isFinite(val)) return "未知";
  return `${Math.round(val * 100)}%`;
}

function mapKey(slug?: string | null, name?: string | null): string {
  const s = (slug || "").trim().toLowerCase();
  if (s) return s;
  return (name || "").trim().toLowerCase();
}

function recipeKey(escorts: BossSpawnEscortChip[]): string {
  return escorts
    .map((row) => {
      const cStatus = row.countStatus || (row.countKnown === false ? "missing" : "known");
      const cVal = cStatus === "known" ? String(row.countValue ?? row.count) : "";
      const pStatus = row.chanceStatus || (row.chanceKnown === false ? "missing" : "known");
      const rawChance = row.chanceValue ?? row.chance;
      const pVal = pStatus === "known" && Number.isFinite(rawChance) ? rawChance.toFixed(4) : "";
      return `${row.slug}\t${cStatus}:${cVal}\t${pStatus}:${pVal}`;
    })
    .sort()
    .join("|");
}

function toSpawnPoints(
  raw: { x?: number | null; y?: number | null; z?: number | null }[] | null | undefined,
): BossSpawnPoint[] {
  const out: BossSpawnPoint[] = [];
  for (const row of raw || []) {
    const x = toFiniteNumber(row.x);
    const z = toFiniteNumber(row.z);
    if (x === null || z === null) continue;
    const y = toFiniteNumber(row.y);
    out.push({ x, y: y ?? 0, z });
  }
  return out;
}

type RawEscortRow = {
  mob_id?: string | null;
  slug?: string | null;
  name?: string | null;
  count?: number | string | null;
  count_known?: boolean | null;
  count_status?: BossSpawnFieldStatus | string | null;
  count_value?: number | null;
  chance?: number | string | null;
  chance_known?: boolean | null;
  chance_status?: BossSpawnFieldStatus | string | null;
  chance_value?: number | null;
};

function toEscort(row: RawEscortRow): BossSpawnEscortChip {
  const count = parseEscortCountField(
    row.count,
    row.count_known,
    row.count_status,
    row.count_value,
  );
  const chance = parseSpawnChanceField(
    row.chance,
    row.chance_known,
    row.chance_status,
    row.chance_value,
  );
  return {
    ...(row.mob_id ? { mobId: row.mob_id.trim() } : {}),
    slug: (row.slug || "").trim(),
    name: (row.name || row.slug || "").trim(),
    ...count,
    ...chance,
  };
}

function locationChanceKey(row: BossSpawnLocationChip): string {
  const status = row.chanceStatus || (row.chanceKnown === false ? "missing" : "known");
  if (status !== "known") return status;
  const val = row.chanceValue !== undefined ? row.chanceValue : row.chance;
  if (val == null || !Number.isFinite(val)) return "missing";
  return `known:${Math.round(val * 1000)}`;
}

function escortCountText(
  row: Pick<BossSpawnEscortChip, "count" | "countKnown" | "countStatus" | "countValue">,
): string {
  if (row.countStatus === "invalid") return "数量无效";
  if (row.countStatus === "missing" || row.countKnown === false) return "数量未知";
  const val = row.countValue !== undefined ? row.countValue : row.count;
  if (val == null || !Number.isFinite(val)) return "数量未知";
  return `×${val}`;
}

function escortChanceSuffix(row: {
  chance?: number;
  chanceKnown?: boolean;
  chanceStatus?: BossSpawnFieldStatus;
  chanceValue?: number | null;
}): string {
  if (row.chanceStatus === "invalid") return "（概率无效）";
  if (row.chanceStatus === "missing" || row.chanceKnown === false) return "（概率未知）";
  const val = row.chanceValue !== undefined ? row.chanceValue : row.chance;
  if (val == null || !Number.isFinite(val)) return "";
  if (val === 0) return "（0%）";
  const showPct = val > 0 && val < 0.995;
  return showPct ? `（${Math.round(val * 100)}%）` : "";
}

export function escortChipLabel(row: BossSpawnEscortChip): string {
  const name = (row.name || row.slug || "").trim() || "随从";
  const qty = escortCountText(row);
  return `${name} ${qty}${escortChanceSuffix(row)}`;
}

export function escortQtyLabel(
  row: Pick<
    BossSpawnEscortChip,
    | "count"
    | "countKnown"
    | "countStatus"
    | "countValue"
    | "chance"
    | "chanceKnown"
    | "chanceStatus"
    | "chanceValue"
  >,
): string {
  return `${escortCountText(row)}${escortChanceSuffix(row)}`;
}

function escortMobKey(row: { slug?: string | null; name?: string | null }): string {
  return (row.slug || row.name || "").trim().toLowerCase();
}

/** 同一随从多种人数：互斥档位，不是同时带这么多。 */
export function isSameMobCountVariants(
  escorts: readonly { slug?: string | null; name?: string | null }[],
): boolean {
  if (escorts.length < 2) return false;
  const keys = new Set(escorts.map(escortMobKey).filter(Boolean));
  return keys.size === 1;
}

export function formatEscortMember(
  row: Pick<BossSpawnEscortChip, "name" | "slug" | "count"> & {
    countKnown?: boolean;
    countStatus?: BossSpawnFieldStatus;
    countValue?: number | null;
    chance?: number;
    chanceKnown?: boolean;
    chanceStatus?: BossSpawnFieldStatus;
    chanceValue?: number | null;
  },
): string {
  const name = (row.name || row.slug || "随从").trim() || "随从";
  return `${name} ${escortCountText(row)}${escortChanceSuffix(row)}`;
}

export function formatEscortComposition(
  escorts: readonly Pick<
    BossSpawnEscortChip,
    | "name"
    | "slug"
    | "count"
    | "countKnown"
    | "countStatus"
    | "countValue"
    | "chance"
    | "chanceKnown"
    | "chanceStatus"
    | "chanceValue"
  >[],
): string {
  if (!escorts.length) return "无";
  return escorts.map(formatEscortMember).join("、");
}

/** 同图多套刷法（破冰船保镖人数）标成组合 1/2/3。 */
export function spawnGroupComboNumbers(
  groups: readonly Pick<BossSpawnGroup, "maps">[],
): (number | null)[] {
  const byMaps = new Map<string, number[]>();
  groups.forEach((group, index) => {
    const key = group.maps
      .map((row) => (row.slug || row.name).trim().toLowerCase())
      .filter(Boolean)
      .sort()
      .join("|");
    const list = byMaps.get(key) || [];
    list.push(index);
    byMaps.set(key, list);
  });
  const out: (number | null)[] = groups.map(() => null);
  for (const idxs of byMaps.values()) {
    if (idxs.length < 2) continue;
    idxs.forEach((index, n) => {
      out[index] = n + 1;
    });
  }
  return out;
}

export function groupBossSpawnWaves(input: BossSpawnGroupInput): BossSpawnGroup[] {
  const mapsIn = input.maps || [];
  const locationsIn = input.spawn_locations || [];
  const escortsIn = input.escorts || [];

  const byKey = new Map<string, BossSpawnMapChip>();
  const order: string[] = [];

  const ensureMap = (
    slug?: string | null,
    name?: string | null,
    spawnChance?: string | null,
    spawnChanceKnown?: boolean | null,
    spawnChanceStatus?: string | null,
  ) => {
    const key = mapKey(slug, name);
    if (!key) return;
    const cleanedChance = (spawnChance || "").trim();
    const status =
      normalizeChanceStatus(spawnChanceStatus) ||
      (cleanedChance ? "known" : spawnChanceKnown === false ? "missing" : undefined);
    const known =
      spawnChanceKnown !== undefined && spawnChanceKnown !== null
        ? Boolean(spawnChanceKnown)
        : status
          ? status === "known"
          : Boolean(cleanedChance);
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.slug && slug) existing.slug = slug.trim();
      if (!existing.name && name) existing.name = (name || "").trim();
      if (!existing.spawnChance && cleanedChance) {
        existing.spawnChance = cleanedChance;
        existing.spawnChanceKnown = known;
        if (status) existing.spawnChanceStatus = status;
      }
      return;
    }
    byKey.set(key, {
      slug: (slug || "").trim(),
      name: (name || slug || "").trim(),
      spawnChance: cleanedChance,
      ...(status !== undefined ? { spawnChanceStatus: status } : {}),
      ...(spawnChance !== undefined || spawnChanceKnown !== undefined
        ? { spawnChanceKnown: known }
        : {}),
    });
    order.push(key);
  };

  for (const row of mapsIn) {
    ensureMap(
      row.slug,
      row.name,
      row.spawn_chance,
      row.spawn_chance_known,
      row.spawn_chance_status,
    );
  }
  for (const row of locationsIn) {
    ensureMap(row.map_slug, row.map);
  }
  for (const row of escortsIn) {
    ensureMap(row.map_slug, row.map);
  }

  const escortsByMap = new Map<string, BossSpawnEscortChip[]>();
  for (const row of escortsIn) {
    const key = mapKey(row.map_slug, row.map);
    if (!key) continue;
    const list = escortsByMap.get(key) || [];
    list.push(toEscort(row));
    escortsByMap.set(key, list);
  }

  const groupOrder: string[] = [];
  const groups = new Map<string, string[]>();
  for (const key of order) {
    const recipe = recipeKey(escortsByMap.get(key) || []);
    const members = groups.get(recipe);
    if (members) {
      members.push(key);
      continue;
    }
    groups.set(recipe, [key]);
    groupOrder.push(recipe);
  }

  return groupOrder.map((recipe) => {
    const mapKeys = groups.get(recipe) || [];
    const maps = mapKeys
      .map((key) => byKey.get(key))
      .filter((row): row is BossSpawnMapChip => Boolean(row));
    const keySet = new Set(mapKeys);
    const locations: BossSpawnLocationChip[] = [];
    for (const row of locationsIn) {
      const key = mapKey(row.map_slug, row.map);
      if (!keySet.has(key)) continue;
      const mapRow = byKey.get(key);
      const name = (row.name || "").trim();
      if (!name) continue;
      const parsedChance = parseSpawnChanceField(
        row.chance,
        row.chance_known,
        row.chance_status,
        row.chance_value,
      );
      locations.push({
        mapSlug: (row.map_slug || mapRow?.slug || "").trim(),
        mapName: (row.map || mapRow?.name || "").trim(),
        name,
        ...parsedChance,
        ...(row.chance_inherited != null ? { chanceInherited: Boolean(row.chance_inherited) } : {}),
        positions: toSpawnPoints(row.positions),
      });
    }
    const firstKey = mapKeys[0];
    const escorts = firstKey ? [...(escortsByMap.get(firstKey) || [])] : [];
    const allKnown =
      maps.length > 0 &&
      maps.every((row) => row.spawnChanceKnown !== false && Boolean(row.spawnChance));
    const chances = maps.map((row) => row.spawnChance).filter(Boolean);
    const shared =
      allKnown &&
      chances.length === maps.length &&
      chances.length > 0 &&
      chances.every((item) => item === chances[0])
        ? chances[0]
        : null;
    const locChanceKeys = new Set(locations.map(locationChanceKey));
    const hasUnknownLoc = locations.some((row) => row.chanceKnown === false);
    return {
      maps,
      sharedSpawnChance: shared,
      landLabel: "",
      locations,
      escorts,
      showLocationChance: locChanceKeys.size > 1 || hasUnknownLoc,
    };
  });
}

export function locationChipLabel(
  row: BossSpawnLocationChip,
  group: Pick<BossSpawnGroup, "locations">,
  translate: (name: string, mapSlug: string) => string = (name) => name,
): string {
  const text = translate(row.name, row.mapSlug) || row.name;
  const dup = group.locations.filter((item) => item.name === row.name).length > 1;
  if (dup && row.mapName) return `${row.mapName} ${text}`;
  return text;
}

export type BossSpawnGroupApi = {
  maps?:
    | {
        id?: string | null;
        slug?: string | null;
        name?: string | null;
        spawn_chance?: string | null;
        spawn_chance_known?: boolean | null;
        spawn_chance_status?: BossSpawnChanceStatus | string | null;
        wave_count?: number | null;
      }[]
    | null;
  shared_spawn_chance?: string | null;
  spawn_chance_known?: boolean | null;
  spawn_chance_status?: BossSpawnChanceStatus | string | null;
  land_label?: string | null;
  spawn_time?: number | null;
  spawn_time_known?: boolean | null;
  spawn_time_status?: BossSpawnFieldStatus | string | null;
  spawn_time_random?: boolean | null;
  spawn_trigger?: string | null;
  locations?:
    | {
        map?: string | null;
        map_slug?: string | null;
        name?: string | null;
        chance?: number | string | null;
        chance_known?: boolean | null;
        chance_status?: BossSpawnFieldStatus | string | null;
        chance_value?: number | null;
        chance_inherited?: boolean | null;
        positions?: { x?: number | null; y?: number | null; z?: number | null }[] | null;
      }[]
    | null;
  escorts?: RawEscortRow[] | null;
  escort_amounts?: RawEscortRow[] | null;
  is_escort_wave?: boolean | null;
  parent_mob_id?: string | null;
  parent_slug?: string | null;
  parent_name?: string | null;
  parent_wave_key?: string | null;
  parent_spawn_chance?: string | null;
  parent_spawn_chance_known?: boolean | null;
  parent_spawn_chance_status?: BossSpawnChanceStatus | string | null;
  source_mob_id?: string | null;
  source_mob_name?: string | null;
  show_location_chance?: boolean | null;
};

export function spawnGroupFromApi(raw: BossSpawnGroupApi): BossSpawnGroup {
  const maps = (raw.maps || []).map((row) => {
    const spawnChance = (row.spawn_chance || "").trim();
    const status = normalizeChanceStatus(row.spawn_chance_status);
    const known =
      row.spawn_chance_known !== undefined && row.spawn_chance_known !== null
        ? Boolean(row.spawn_chance_known)
        : status
          ? status === "known"
          : Boolean(spawnChance);
    return {
      slug: (row.slug || "").trim(),
      name: (row.name || row.slug || "").trim(),
      spawnChance,
      spawnChanceKnown: known,
      ...(status
        ? { spawnChanceStatus: status }
        : !known
          ? { spawnChanceStatus: "missing" as const }
          : {}),
      ...(typeof row.wave_count === "number" ? { waveCount: row.wave_count } : {}),
    };
  });
  const shared = (raw.shared_spawn_chance || "").trim();
  const groupStatus = normalizeChanceStatus(raw.spawn_chance_status);
  const timeStatus = normalizeFieldStatus(raw.spawn_time_status);
  const parentChanceStatus = normalizeChanceStatus(raw.parent_spawn_chance_status);
  const locations = (raw.locations || [])
    .map((row) => {
      const parsedChance = parseSpawnChanceField(
        row.chance,
        row.chance_known,
        row.chance_status,
        row.chance_value,
      );
      return {
        mapSlug: (row.map_slug || "").trim(),
        mapName: (row.map || "").trim(),
        name: (row.name || "").trim(),
        ...parsedChance,
        ...(row.chance_inherited != null ? { chanceInherited: Boolean(row.chance_inherited) } : {}),
        positions: toSpawnPoints(row.positions),
      };
    })
    .filter((row) => row.name);
  const hasUnknownLoc = locations.some((row) => row.chanceKnown === false);
  const locKeys = new Set(locations.map(locationChanceKey));
  return {
    maps,
    sharedSpawnChance: shared || null,
    ...(raw.spawn_chance_known != null
      ? { spawnChanceKnown: Boolean(raw.spawn_chance_known) }
      : {}),
    ...(groupStatus ? { spawnChanceStatus: groupStatus } : {}),
    landLabel: (raw.land_label || "").trim(),
    ...(raw.spawn_time !== undefined ? { spawnTime: raw.spawn_time } : {}),
    ...(raw.spawn_time_known != null ? { spawnTimeKnown: Boolean(raw.spawn_time_known) } : {}),
    ...(timeStatus ? { spawnTimeStatus: timeStatus } : {}),
    ...(raw.spawn_time_random != null ? { spawnTimeRandom: Boolean(raw.spawn_time_random) } : {}),
    ...(raw.spawn_trigger ? { spawnTrigger: raw.spawn_trigger.trim() } : {}),
    locations,
    escorts: (raw.escorts || []).map(toEscort),
    ...(raw.escort_amounts ? { escortAmounts: raw.escort_amounts.map(toEscort) } : {}),
    ...(raw.is_escort_wave != null ? { isEscortWave: Boolean(raw.is_escort_wave) } : {}),
    ...(raw.parent_mob_id ? { parentMobId: raw.parent_mob_id.trim() } : {}),
    ...(raw.parent_slug ? { parentSlug: raw.parent_slug.trim() } : {}),
    ...(raw.parent_name ? { parentName: raw.parent_name.trim() } : {}),
    ...(raw.parent_wave_key ? { parentWaveKey: raw.parent_wave_key.trim() } : {}),
    ...(raw.parent_spawn_chance != null
      ? { parentSpawnChance: raw.parent_spawn_chance.trim() }
      : {}),
    ...(raw.parent_spawn_chance_known != null
      ? { parentSpawnChanceKnown: Boolean(raw.parent_spawn_chance_known) }
      : {}),
    ...(parentChanceStatus ? { parentSpawnChanceStatus: parentChanceStatus } : {}),
    ...(raw.source_mob_id ? { sourceMobId: raw.source_mob_id.trim() } : {}),
    ...(raw.source_mob_name ? { sourceMobName: raw.source_mob_name.trim() } : {}),
    showLocationChance: Boolean(raw.show_location_chance) || locKeys.size > 1 || hasUnknownLoc,
  };
}

export function resolveBossSpawnGroups(input: {
  spawn_groups?: BossSpawnGroupApi[] | null;
  maps?: BossSpawnGroupInput["maps"];
  spawn_locations?: BossSpawnGroupInput["spawn_locations"];
  escorts?: BossSpawnGroupInput["escorts"];
}): BossSpawnGroup[] {
  const groups = input.spawn_groups || [];
  if (groups.length) return groups.map(spawnGroupFromApi);
  return groupBossSpawnWaves(input);
}
