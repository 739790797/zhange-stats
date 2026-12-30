export type GunsmithNamed = { id: string; name?: string };

export type GunsmithConstraintRule = {
  field: string;
  name: string;
  compare_method?: string;
  value: number;
  source?: string;
};

export type GunsmithStatsSlice = {
  ergonomics?: number | null;
  recoil_vertical?: number | null;
  recoil_horizontal?: number | null;
  weight?: number | null;
  mag_capacity?: number | null;
  sighting_range?: number | null;
  unknown_fields?: readonly string[] | null;
};

export type GunsmithSpec = {
  id: string;
  task_id: string;
  objective_id?: string | null;
  task_name: string;
  weapon_id: string;
  weapon_name?: string;
  weapon_image?: string;
  trader_name?: string;
  trader_slug?: string;
  constraints?: Record<string, number> | null;
  constraint_rules?: readonly GunsmithConstraintRule[] | null;
  constraint_conflicts?: readonly string[] | null;
  required_items?: GunsmithNamed[] | null;
  required_category_groups?: GunsmithNamed[][] | null;
  loadable?: boolean;
};

export type GunsmithVerificationStatus = "verified" | "partial" | "failed";

export type GunsmithLiveCheck = {
  ok: boolean;
  missingItemIds: string[];
  missingCategoryGroups: GunsmithNamed[][];
  satisfiedConstraints: string[];
  unmetConstraints: string[];
  unverifiedConstraints: string[];
  constraintConflicts: string[];
  verificationStatus: GunsmithVerificationStatus;
  recoilSum: number;
};

const CONSTRAINT_LABELS: Record<string, string> = {
  min_ergonomics: "人机",
  max_recoil_sum: "后坐和",
  max_weight: "重量",
  min_mag_capacity: "弹匣容量",
  max_mag_capacity: "弹匣容量",
  min_sighting_range: "瞄准距离",
  min_durability: "耐久",
  max_width: "格仓宽",
  max_height: "格仓高",
  min_width: "格仓宽",
  min_height: "格仓高",
};

const CONSTRAINT_ORDER = [
  "min_durability",
  "min_ergonomics",
  "max_recoil_sum",
  "max_weight",
  "min_mag_capacity",
  "max_mag_capacity",
  "min_sighting_range",
  "max_width",
  "max_height",
] as const;

const LIVE_CONSTRAINTS = new Set([
  "min_ergonomics",
  "max_recoil_sum",
  "max_weight",
  "min_mag_capacity",
  "max_mag_capacity",
  "min_sighting_range",
]);

export function isGunsmithObjectiveType(type: string | null | undefined): boolean {
  return (type || "").trim() === "buildWeapon";
}

export function isGunsmithTask(types: readonly string[] | null | undefined): boolean {
  return (types || []).some((type) => isGunsmithObjectiveType(type));
}

export function gunsmithConstraintLabel(key: string): string {
  return CONSTRAINT_LABELS[key] || key;
}

export function isGunsmithConstraintLive(key: string): boolean {
  return LIVE_CONSTRAINTS.has(key);
}

export function orderedGunsmithConstraints(
  constraints: Record<string, number> | null | undefined,
): Array<[string, number]> {
  const rows = Object.entries(constraints || {}).filter(
    (entry): entry is [string, number] => entry[1] != null,
  );
  const rank = new Map(CONSTRAINT_ORDER.map((key, index) => [key, index]));
  rows.sort((a, b) => {
    const left = rank.get(a[0] as (typeof CONSTRAINT_ORDER)[number]);
    const right = rank.get(b[0] as (typeof CONSTRAINT_ORDER)[number]);
    if (left == null && right == null) return a[0].localeCompare(b[0]);
    if (left == null) return 1;
    if (right == null) return -1;
    return left - right;
  });
  return rows;
}

export function formatGunsmithConstraint(key: string, value: number): string {
  const label = gunsmithConstraintLabel(key);
  const shown =
    key === "min_durability"
      ? `${value}%`
      : Number.isInteger(value)
        ? String(value)
        : String(value);
  if (key.startsWith("min_")) return `${label} ≥ ${shown}`;
  if (key.startsWith("max_")) return `${label} ≤ ${shown}`;
  return `${label} ${shown}`;
}

export function categoryGroupKey(group: readonly GunsmithNamed[]): string {
  return group.map((row) => row.id).join("\0");
}

export function collectInstalledCategoryIds(
  parts: Array<{ category_ids?: readonly string[] | null }>,
): string[] {
  const out: string[] = [];
  for (const part of parts) {
    for (const id of part.category_ids || []) {
      if (id) out.push(id);
    }
  }
  return out;
}

export function findGunsmithSpec(
  items: readonly GunsmithSpec[] | null | undefined,
  taskId: string,
  objectiveId?: string | null,
): GunsmithSpec | null {
  const tid = taskId.trim();
  const oid = (objectiveId || "").trim();
  if (!tid) return null;
  const rows = (items || []).filter((row) => row.task_id === tid);
  if (!rows.length) return null;
  // 仅在省略目标时默认取首项；明确指定目标但已失效时返回 null，避免静默切换到其他目标。
  if (oid) return rows.find((row) => row.objective_id === oid) || null;
  return rows[0];
}

function addUnique(list: string[], value: string) {
  if (!list.includes(value)) list.push(value);
}

const SUPPORTED_RULE_FIELDS = new Set([
  "ergonomics",
  "recoil_sum",
  "weight",
  "mag_capacity",
  "sighting_range",
]);

export function gunsmithLiveCheck(
  spec: GunsmithSpec | null | undefined,
  stats: GunsmithStatsSlice | null | undefined,
  installedIds: readonly string[],
  installedCategoryIds: readonly string[] = [],
): GunsmithLiveCheck | null {
  if (!spec) return null;
  const have = new Set(installedIds.filter(Boolean));
  const cats = new Set(installedCategoryIds.filter(Boolean));
  const missingItemIds = (spec.required_items || [])
    .map((row) => row.id)
    .filter((id) => id && !have.has(id));
  const missingCategoryGroups = (spec.required_category_groups || []).filter((group) => {
    const ids = group.map((row) => row.id).filter(Boolean);
    return ids.length > 0 && !ids.some((id) => cats.has(id));
  });
  const recoilSum = (stats?.recoil_vertical || 0) + (stats?.recoil_horizontal || 0);
  const valuesByField: Record<string, number> = {
    ergonomics: stats?.ergonomics || 0,
    recoil_sum: recoilSum,
    weight: stats?.weight || 0,
    mag_capacity: stats?.mag_capacity || 0,
    sighting_range: stats?.sighting_range || 0,
  };
  const unknownFields = new Set(stats?.unknown_fields || []);
  const satisfiedConstraints: string[] = [];
  const unmetConstraints: string[] = [];
  const unverifiedConstraints: string[] = [];
  const constraintConflicts = [...(spec.constraint_conflicts || [])];
  const constraints = spec.constraints || {};

  const checkMin = (key: string, field: string, actual: number) => {
    const need = constraints[key];
    if (need == null) return;
    if (unknownFields.has(field) && field !== "mag_capacity" && field !== "sighting_range") {
      addUnique(unverifiedConstraints, key);
      return;
    }
    if (actual < need) addUnique(unmetConstraints, key);
    else addUnique(satisfiedConstraints, key);
  };
  const checkMax = (key: string, field: string, actual: number) => {
    const need = constraints[key];
    if (need == null) return;
    if (unknownFields.has(field) && field !== "mag_capacity") {
      addUnique(unverifiedConstraints, key);
      return;
    }
    if (actual > need) addUnique(unmetConstraints, key);
    else addUnique(satisfiedConstraints, key);
  };

  checkMin("min_ergonomics", "ergonomics", valuesByField.ergonomics);
  checkMax("max_recoil_sum", "recoil_sum", recoilSum);
  checkMax("max_weight", "weight", valuesByField.weight);
  checkMin("min_mag_capacity", "mag_capacity", valuesByField.mag_capacity);
  const maxMag = constraints.max_mag_capacity;
  if (maxMag != null) {
    const mag = valuesByField.mag_capacity;
    if (mag <= 0 || mag > maxMag) addUnique(unmetConstraints, "max_mag_capacity");
    else addUnique(satisfiedConstraints, "max_mag_capacity");
  }
  checkMin("min_sighting_range", "sighting_range", valuesByField.sighting_range);

  for (const [key, val] of Object.entries(constraints)) {
    if (val != null && !LIVE_CONSTRAINTS.has(key)) {
      addUnique(unverifiedConstraints, key);
    }
  }

  for (const rule of spec.constraint_rules || []) {
    if (!rule || rule.value == null) continue;
    const field = rule.field;
    const cmp = (rule.compare_method || "").trim();
    if (!SUPPORTED_RULE_FIELDS.has(field)) {
      if (field) addUnique(unverifiedConstraints, cmp ? `${field}(${cmp})` : field);
      continue;
    }
    const actual = valuesByField[field] ?? 0;
    if (cmp === ">" && !(actual > rule.value)) addUnique(unmetConstraints, `min_${field}`);
    else if (cmp === "<" && !(actual < rule.value)) addUnique(unmetConstraints, `max_${field}`);
    else if ((cmp === "==" || cmp === "=") && actual !== rule.value) {
      addUnique(unmetConstraints, actual < rule.value ? `min_${field}` : `max_${field}`);
    } else if ((cmp === "!=" || cmp === "<>") && actual === rule.value) {
      addUnique(unmetConstraints, `neq_${field}`);
    }
  }

  const finalSatisfied = satisfiedConstraints.filter((key) => !unmetConstraints.includes(key));
  const ok =
    missingItemIds.length === 0 &&
    missingCategoryGroups.length === 0 &&
    unmetConstraints.length === 0 &&
    constraintConflicts.length === 0;
  const verificationStatus: GunsmithVerificationStatus = !ok
    ? "failed"
    : unverifiedConstraints.length > 0
      ? "partial"
      : "verified";
  return {
    ok,
    missingItemIds,
    missingCategoryGroups,
    satisfiedConstraints: finalSatisfied,
    unmetConstraints,
    unverifiedConstraints,
    constraintConflicts,
    verificationStatus,
    recoilSum,
  };
}
