import {
  canonicalizeObjectiveType,
  orderObjectiveTypes,
} from "@/features/guides/tarkov/model/tarkovTaskObjective";
import type { RaidPrepNeededItem, RaidPrepTaskSummary } from "./tarkovRaidPrep";

/** 要带进战局的目标列（跟「所需钥匙」一组，排在找到/上交前面）。 */
export const RAID_PREP_SUMMARY_BRING_TYPES = ["plantItem", "mark", "useItem"] as const;

export const RAID_PREP_SUMMARY_BRING_GROUP_LABEL = "进局携带";

/** 总结表单独一列：展示击杀目标原文，不跟找到/上交混在一起。 */
export const RAID_PREP_SUMMARY_SHOOT_TYPE = "shoot";

export function raidPrepSummaryColumnType(type: string): string {
  const key = (type || "").trim();
  if (!key) return "item";
  return canonicalizeObjectiveType(key);
}

export function isRaidPrepSummaryBringType(type: string): boolean {
  return (RAID_PREP_SUMMARY_BRING_TYPES as readonly string[]).includes(
    raidPrepSummaryColumnType(type),
  );
}

export function isRaidPrepSummaryShootType(type: string): boolean {
  return raidPrepSummaryColumnType(type) === RAID_PREP_SUMMARY_SHOOT_TYPE;
}

/** 钥匙旁：藏匿 / 标记 / 使用在前，找到、上交、击杀等在后。 */
export function orderRaidPrepSummaryTypeColumns(types: string[] | null | undefined): string[] {
  const ordered = orderObjectiveTypes(types);
  const bring = RAID_PREP_SUMMARY_BRING_TYPES.filter((type) => ordered.includes(type));
  const rest = ordered.filter(
    (type) => !isRaidPrepSummaryBringType(type) && !isRaidPrepSummaryShootType(type),
  );
  return [...bring, ...rest];
}

/** 参与人在哪些任务上；找不到自己时返回 null（按全部任务算）。 */
export function raidPrepTaskIdsForParticipant(
  participantsByTask: ReadonlyMap<string, readonly { userId?: number | null }[]> | null | undefined,
  userId: number | null | undefined,
): Set<string> | null {
  if (userId == null || !Number.isFinite(userId) || userId <= 0) return null;
  if (!participantsByTask?.size) return null;
  const ids = new Set<string>();
  for (const [taskId, people] of participantsByTask) {
    if ((people || []).some((person) => person.userId === userId)) {
      ids.add(taskId);
    }
  }
  return ids;
}

/** 藏匿 / 标记 / 使用：同物品跨任务、跨类型合成一件。 */
export function collectRaidPrepBringKit(
  rows: readonly RaidPrepTaskSummary[],
  taskIds?: ReadonlySet<string> | null,
): RaidPrepNeededItem[] {
  const items: RaidPrepNeededItem[] = [];
  for (const row of rows) {
    if (taskIds && !taskIds.has(row.taskId)) continue;
    const byType = row.itemsByType || {};
    for (const type of RAID_PREP_SUMMARY_BRING_TYPES) {
      for (const item of byType[type] || []) items.push(item);
    }
  }
  const merged = new Map<string, RaidPrepNeededItem>();
  const leftover: RaidPrepNeededItem[] = [];
  for (const item of items) {
    if (item.anyOf?.length) {
      leftover.push(item);
      continue;
    }
    const key = [item.id, item.found_in_raid ? "fir" : "stash", item.optional ? "opt" : "req"].join(
      "|",
    );
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, { ...item });
      continue;
    }
    prev.count = raidPrepObjectiveCount(prev) + raidPrepObjectiveCount(item);
  }
  return [...merged.values(), ...leftover];
}

/** 勾选任务里有藏匿、标记或使用时，总结表合成一列。 */
export function raidPrepSummaryHasBringTypes(
  rows: readonly RaidPrepTaskSummary[],
  typeColumns?: readonly string[],
): boolean {
  if (typeColumns?.some(isRaidPrepSummaryBringType)) return true;
  return rows.some((row) => (row.types || []).some((type) => isRaidPrepSummaryBringType(type)));
}

/** 勾选任务里有击杀目标时，总结表单独出列。 */
export function raidPrepSummaryHasShootTypes(rows: readonly RaidPrepTaskSummary[]): boolean {
  return rows.some(
    (row) =>
      (row.shootSlots || []).length > 0 ||
      (row.types || []).some((type) => isRaidPrepSummaryShootType(type)),
  );
}

export type RaidPrepSummaryBringSlot = {
  type: string;
  item?: RaidPrepNeededItem;
};

export type RaidPrepSummaryShootSlot = {
  id: string;
  text: string;
  optional: boolean;
  /** 击杀次数；武器芯片不带这个数，避免被当成要带几把枪。 */
  count: number;
  items: RaidPrepNeededItem[];
};

export function raidPrepObjectiveCount(obj: { count?: number | null }): number {
  const count = obj.count;
  if (typeof count === "number" && Number.isFinite(count) && count > 0) {
    return Math.trunc(count);
  }
  return 1;
}

export type RaidPrepSummaryItemLine = {
  key: RaidPrepNeededItem | null;
  bring: RaidPrepSummaryBringSlot | null;
  shoot: RaidPrepSummaryShootSlot | null;
  rest: Record<string, RaidPrepNeededItem | null>;
};

export type RaidPrepSummaryItemGrid = {
  lines: RaidPrepSummaryItemLine[];
  spanKey: boolean;
  spanBring: boolean;
  spanShoot: boolean;
  spanRest: Record<string, boolean>;
};

function taskHasSummaryType(row: RaidPrepTaskSummary, columnType: string): boolean {
  return (row.types || []).some((type) => raidPrepSummaryColumnType(type) === columnType);
}

function summaryBringSlots(
  row: RaidPrepTaskSummary,
  showBringTypes: boolean,
): RaidPrepSummaryBringSlot[] {
  if (!showBringTypes) return [];
  const out: RaidPrepSummaryBringSlot[] = [];
  const byType = row.itemsByType || {};
  for (const type of RAID_PREP_SUMMARY_BRING_TYPES) {
    const items = byType[type] || [];
    if (items.length) {
      for (const item of items) out.push({ type, item });
      continue;
    }
    if (taskHasSummaryType(row, type)) out.push({ type });
  }
  return out;
}

/** 总结表一行一件：钥匙、藏匿/标记/使用、击杀、其它类型各自拆开，按列对齐。 */
export function expandRaidPrepSummaryItemLines(
  row: RaidPrepTaskSummary,
  restTypes: readonly string[],
  showBringTypes: boolean,
  showShootTypes = false,
): RaidPrepSummaryItemGrid {
  const keys = row.keys || [];
  const bring = summaryBringSlots(row, showBringTypes);
  const shoots = showShootTypes ? row.shootSlots || [] : [];
  const byType = row.itemsByType || {};
  const restLists = new Map<string, RaidPrepNeededItem[]>();
  const spanRest: Record<string, boolean> = {};
  let restMax = 0;
  for (const type of restTypes) {
    if (isRaidPrepSummaryShootType(type) || isRaidPrepSummaryBringType(type)) {
      continue;
    }
    const items = byType[type] || [];
    restLists.set(type, items);
    spanRest[type] = items.length <= 1;
    if (items.length > restMax) restMax = items.length;
  }
  const count = Math.max(keys.length, bring.length, shoots.length, restMax, 1);
  const lines: RaidPrepSummaryItemLine[] = [];
  for (let i = 0; i < count; i += 1) {
    const rest: Record<string, RaidPrepNeededItem | null> = {};
    for (const type of restTypes) {
      if (isRaidPrepSummaryShootType(type) || isRaidPrepSummaryBringType(type)) {
        continue;
      }
      rest[type] = restLists.get(type)?.[i] ?? null;
    }
    lines.push({
      key: keys[i] ?? null,
      bring: bring[i] ?? null,
      shoot: shoots[i] ?? null,
      rest,
    });
  }
  return {
    lines,
    spanKey: keys.length <= 1,
    spanBring: bring.length <= 1,
    spanShoot: shoots.length <= 1,
    spanRest,
  };
}
