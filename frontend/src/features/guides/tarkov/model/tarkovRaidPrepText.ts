import { traderDisplayName } from "@/features/guides/tarkov/model/tarkovHomeNav";
import { displayTaskProgressName } from "@/features/guides/tarkov/model/tarkovTaskName";
import { tarkovExitStatusLabel } from "@/features/guides/tarkov/model/tarkovTaskObjective";
import type {
  RaidPrepFailChip,
  RaidPrepFailChipTask,
  RaidPrepFailConditionLike,
  RaidPrepNamedRef,
} from "./tarkovRaidPrep";

const TARKOV_HEX_ID_RE = /^[a-f0-9]{24}$/i;
const TARKOV_GARBLED_NAME_RE = /^[?？\uFFFD\s]+$/;

/** BSG 物品/任务主键；当名称解析失败时会原样露出来。 */
export function isTarkovHexId(value: string): boolean {
  return TARKOV_HEX_ID_RE.test((value || "").trim());
}

/** 中文 locale 缺译时上游会给 ???? / ？？？？，不能当名称。 */
export function isGarbledTarkovName(value: string): boolean {
  const text = (value || "").trim();
  return Boolean(text) && TARKOV_GARBLED_NAME_RE.test(text);
}

/** 可展示的物品/钥匙名；ID、空串、问号占位不当名称。 */
export function tarkovReadableName(name: string | null | undefined, id?: string | null): string {
  const text = (name || "").trim();
  if (!text) return "";
  const ident = (id || "").trim();
  if (ident && text === ident) return "";
  if (ident) {
    const rest = text.slice(ident.length).trim().toLowerCase();
    if (
      text.toLowerCase().startsWith(ident.toLowerCase()) &&
      (rest === "name" || rest === "shortname")
    ) {
      return "";
    }
  }
  if (isTarkovHexId(text)) return "";
  if (isGarbledTarkovName(text)) return "";
  return text;
}

/** 任务卡片 / 地图标签：中文名 → 英文 slug → id，绝不露出 ????。 */
export function displayRaidPrepTaskName(task: {
  id: string;
  name?: string | null;
  normalized_name?: string | null;
  faction_name?: string | null;
  line_hint?: string | null;
}): string {
  const name =
    tarkovReadableName(task.name, task.id) ||
    tarkovReadableName(task.normalized_name, task.id) ||
    (task.normalized_name || "").trim() ||
    task.id;
  return displayTaskProgressName({
    id: task.id,
    name,
    faction_name: task.faction_name,
    line_hint: task.line_hint,
  });
}

const RAID_PREP_FAIL_CHIP_LABELS: Record<string, string> = {
  taskStatus: "任务冲突",
  extract: "撤离失败",
  useItem: "禁止使用",
  plantItem: "禁止埋设",
  visit: "禁止进入",
  traderStanding: "商人声望",
  shoot: "禁止击杀",
};

const RAID_PREP_FAIL_CHIP_ORDER: readonly string[] = [
  "taskStatus",
  "extract",
  "shoot",
  "useItem",
  "plantItem",
  "visit",
  "traderStanding",
];

/** 失败芯片标签；与步骤 type 文案分开，避免「击杀/撤离」看起来像目标。 */
export function tarkovFailConditionTypeLabel(type: string): string {
  const key = (type || "").trim();
  return Object.prototype.hasOwnProperty.call(RAID_PREP_FAIL_CHIP_LABELS, key)
    ? RAID_PREP_FAIL_CHIP_LABELS[key]
    : "";
}

function failChipRelatedTaskName(ref: RaidPrepNamedRef | null | undefined): string {
  return tarkovReadableName(ref?.name, ref?.id) || tarkovReadableName(ref?.slug, ref?.id);
}

function failChipRelatedTask(
  ref: RaidPrepNamedRef | null | undefined,
): RaidPrepFailChipTask | null {
  const name = failChipRelatedTaskName(ref);
  if (!name) return null;
  const traderName = traderDisplayName(
    String(ref?.trader_slug || "").trim(),
    tarkovReadableName(ref?.trader_name, ref?.trader_id) || String(ref?.trader_name || "").trim(),
  );
  return {
    id: String(ref?.id || "").trim(),
    name,
    traderSlug: String(ref?.trader_slug || "").trim(),
    traderName,
  };
}

function normalizeFailKeyText(value: string | null | undefined): string {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/** 失败条件去重键：优先 task_id，缺 ID 时才退化为规范化名称 + 条件。 */
function failTaskDedupeKey(
  cond: RaidPrepFailConditionLike,
  taskId: string,
  taskName: string,
): string {
  const normalizedId = taskId.trim().toLowerCase();
  if (normalizedId) return `id:${normalizedId}`;
  const condType = (cond.type || "").trim().toLowerCase();
  const statuses = (cond.status || [])
    .map((s) => String(s).trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join(",");
  const desc = normalizeFailKeyText(cond.description);
  return `name:${normalizeFailKeyText(taskName)}|type:${condType}|status:${statuses}|desc:${desc}`;
}

function failChipFallbackText(obj: RaidPrepFailConditionLike): string {
  const type = (obj.type || "").trim();
  const mapNames = (obj.maps || []).map((m) => failChipRelatedTaskName(m)).filter(Boolean);
  const mapPrefix = mapNames.length ? `在${mapNames.join("、")}` : "";
  if (type === "extract") {
    const statuses: string[] = [];
    for (const raw of obj.exit_status || []) {
      const label = tarkovExitStatusLabel(String(raw));
      if (label && !statuses.includes(label)) statuses.push(label);
    }
    if (statuses.length) return `${mapPrefix}不得以${statuses.join("、")}状态离开战局`;
  }
  if (type === "traderStanding") {
    const trader = traderDisplayName(
      String(obj.trader?.slug || "").trim(),
      failChipRelatedTaskName(obj.trader),
    );
    if (trader) return `${trader}声望过低则失败`;
  }
  if (type === "shoot") {
    const targets = (obj.target_names || []).map((t) => String(t).trim()).filter(Boolean);
    const hoursOpen = obj.time_from_hour === 0 && obj.time_until_hour === 0;
    const hours =
      !hoursOpen && (obj.time_from_hour != null || obj.time_until_hour != null)
        ? `（${String(obj.time_from_hour ?? 0).padStart(2, "0")}:00–${String(obj.time_until_hour ?? 24).padStart(2, "0")}:00）`
        : "";
    if (targets.length) {
      return `${mapPrefix}禁止击杀/命中：${targets.join("、")}${hours}`;
    }
    return `${mapPrefix}任务进行期间禁止击杀指定目标${hours}`;
  }
  if (type === "useItem") {
    const items = [...(obj.use_any || []), ...(obj.items || [])]
      .map((item) => failChipRelatedTaskName(item))
      .filter(Boolean);
    if (items.length) {
      const shown =
        items.length > 4
          ? `${items.slice(0, 4).join("、")}等 ${items.length} 种物品`
          : items.join("、");
      return `${mapPrefix}禁止使用：${shown}`;
    }
    return `${mapPrefix}禁止使用指定物品`;
  }
  if (type === "plantItem") {
    const items = [...(obj.items || []), ...(obj.use_any || [])]
      .map((item) => failChipRelatedTaskName(item))
      .filter(Boolean);
    const uniqueItems = [...new Set(items)];
    const zones = [
      ...new Set((obj.zones || []).map((z) => String(z?.name || "").trim()).filter(Boolean)),
    ];
    const zonePart = zones.length ? `（${zones.join("、")}）` : "";
    if (uniqueItems.length) {
      const shown =
        uniqueItems.length > 4
          ? `${uniqueItems.slice(0, 4).join("、")}等 ${uniqueItems.length} 种物品`
          : uniqueItems.join("、");
      return `${mapPrefix}${zonePart}禁止埋设：${shown}`;
    }
    return zones.length ? `${mapPrefix}${zonePart}禁止埋设物品` : `${mapPrefix}禁止埋设指定物品`;
  }
  if (type === "visit") {
    const zones = [
      ...new Set((obj.zones || []).map((z) => String(z?.name || "").trim()).filter(Boolean)),
    ];
    if (zones.length) return `${mapPrefix}禁止进入：${zones.join("、")}`;
    return `${mapPrefix}禁止前往指定区域`;
  }
  return "";
}

function failChipBodyText(obj: RaidPrepFailConditionLike): string {
  const type = (obj.type || "").trim();
  const locale = tarkovReadableName(obj.description, obj.id);
  if (type === "extract") return failChipFallbackText(obj) || locale;
  return locale || failChipFallbackText(obj);
}

/** 任务悬浮窗底部失败条件芯片；冲突任务合成一条「完成该任务会使…失败」。 */
export function collectRaidPrepFailChips(
  conditions: readonly RaidPrepFailConditionLike[] | null | undefined,
): RaidPrepFailChip[] {
  const conflictTasks: RaidPrepFailChipTask[] = [];
  const seenConflictKeys = new Set<string>();
  const rest: RaidPrepFailChip[] = [];
  for (const obj of conditions || []) {
    const type = (obj.type || "").trim();
    if (!type || !Object.prototype.hasOwnProperty.call(RAID_PREP_FAIL_CHIP_LABELS, type)) continue;
    if (type === "taskStatus") {
      for (const task of obj.tasks || []) {
        const row = failChipRelatedTask(task);
        if (!row) continue;
        const key = failTaskDedupeKey(obj, row.id, row.name);
        if (seenConflictKeys.has(key)) continue;
        seenConflictKeys.add(key);
        conflictTasks.push(row);
      }
      continue;
    }
    const text = failChipBodyText(obj);
    if (!text) continue;
    rest.push({ type, text });
  }
  const rank = new Map(RAID_PREP_FAIL_CHIP_ORDER.map((type, index) => [type, index] as const));
  rest.sort((a, b) => {
    const ia = rank.get(a.type) ?? RAID_PREP_FAIL_CHIP_ORDER.length;
    const ib = rank.get(b.type) ?? RAID_PREP_FAIL_CHIP_ORDER.length;
    if (ia !== ib) return ia - ib;
    return a.text.localeCompare(b.text, "zh");
  });
  const out: RaidPrepFailChip[] = [];
  if (conflictTasks.length) {
    out.push({
      type: "taskStatus",
      text: `完成该任务会使${conflictTasks.map((row) => row.name).join("、")}失败`,
      tasks: conflictTasks,
    });
  }
  out.push(...rest);
  return out;
}
