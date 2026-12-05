/** 与后端 TarkovUserRaidPrepStateIn.objective_dones 上限对齐。 */
export const RAID_PREP_STATE_OBJECTIVE_MAX = 200;

/** 任务 id → 已勾掉（本局不用再做）的目标 id。 */
export type RaidPrepSkipMap = ReadonlyMap<string, ReadonlySet<string>>;

/** 房间/本机「谁做完了哪条目标」。 */
export type RaidPrepObjectiveDoneLike = {
  task_id: string;
  objective_id: string;
  user_id: number;
  display_name?: string | null;
};

export type RaidPrepCompletedUser = {
  name: string;
  userId: number;
};

export const RAID_PREP_OBJ_DONE_STORAGE = "zhange.tarkov.raidPrep.objDone.v1";

export function objectivePairsToSkipMap(
  pairs: Array<{ task_id?: string; objective_id?: string }> | null | undefined,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const row of pairs || []) {
    addObjectiveDoneToSkipMap(out, {
      task_id: String(row.task_id || ""),
      objective_id: String(row.objective_id || ""),
      user_id: 0,
    });
  }
  return out;
}

export function addObjectiveDoneToSkipMap(
  out: Map<string, Set<string>>,
  row: RaidPrepObjectiveDoneLike,
) {
  const taskId = String(row.task_id || "").trim();
  const objId = String(row.objective_id || "").trim();
  if (!taskId || !objId) return;
  let bucket = out.get(taskId);
  if (!bucket) {
    bucket = new Set();
    out.set(taskId, bucket);
  }
  bucket.add(objId);
}

export function objectiveDoneKey(userId: number, taskId: string, objectiveId: string): string {
  return `${userId}\t${taskId}\t${objectiveId}`;
}

export function indexObjectiveDones(
  dones: readonly RaidPrepObjectiveDoneLike[] | null | undefined,
): Set<string> {
  const index = new Set<string>();
  for (const row of dones || []) {
    const tid = String(row.task_id || "").trim();
    const oid = String(row.objective_id || "").trim();
    if (!tid || !oid) continue;
    index.add(objectiveDoneKey(row.user_id, tid, oid));
  }
  return index;
}

export function objectiveDonesToSkipMap(
  dones: readonly RaidPrepObjectiveDoneLike[] | null | undefined,
  userId: number | null | undefined,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  if (userId == null) return out;
  for (const row of dones || []) {
    if (row.user_id !== userId) continue;
    addObjectiveDoneToSkipMap(out, row);
  }
  return out;
}

export function skipMapToObjectiveDones(
  skipped: RaidPrepSkipMap | undefined,
  user: { userId: number; name: string },
): RaidPrepObjectiveDoneLike[] {
  const out: RaidPrepObjectiveDoneLike[] = [];
  if (!skipped) return out;
  for (const [taskId, ids] of skipped) {
    for (const objectiveId of ids) {
      out.push({
        task_id: taskId,
        objective_id: objectiveId,
        user_id: user.userId,
        display_name: user.name,
      });
    }
  }
  return out;
}

/** 单人准备落盘：只留本图目录内的步骤，并裁到接口上限。 */
export function clipRaidPrepStateObjectiveDones(
  rows: Array<{ task_id?: string; objective_id?: string }>,
  catalogIds?: ReadonlySet<string> | readonly string[],
): Array<{ task_id: string; objective_id: string }> {
  const allow =
    catalogIds == null ? null : catalogIds instanceof Set ? catalogIds : new Set(catalogIds);
  const out: Array<{ task_id: string; objective_id: string }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const taskId = String(row.task_id || "").trim();
    const objectiveId = String(row.objective_id || "").trim();
    if (!taskId || !objectiveId) continue;
    if (taskId.length > 64 || objectiveId.length > 64) continue;
    if (allow && !allow.has(taskId)) continue;
    const key = `${taskId}\t${objectiveId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ task_id: taskId, objective_id: objectiveId });
    if (out.length >= RAID_PREP_STATE_OBJECTIVE_MAX) break;
  }
  return out;
}

export function userMarkedObjective(
  dones: readonly RaidPrepObjectiveDoneLike[] | null | undefined,
  taskId: string,
  objectiveId: string,
  userId: number | null | undefined,
): boolean {
  if (userId == null) return false;
  const tid = String(taskId || "").trim();
  const oid = String(objectiveId || "").trim();
  if (!tid || !oid) return false;
  return (dones || []).some(
    (row) =>
      row.user_id === userId &&
      String(row.task_id || "").trim() === tid &&
      String(row.objective_id || "").trim() === oid,
  );
}

export function toggleRaidPrepObjectiveDone(
  current: RaidPrepSkipMap,
  taskId: string,
  objectiveId: string,
): Map<string, Set<string>> {
  const next = new Map<string, Set<string>>();
  for (const [id, ids] of current) next.set(id, new Set(ids));
  const bucket = new Set(next.get(taskId) || []);
  if (bucket.has(objectiveId)) bucket.delete(objectiveId);
  else bucket.add(objectiveId);
  if (bucket.size) next.set(taskId, bucket);
  else next.delete(taskId);
  return next;
}

export type StoredObjectiveDone = Record<string, Record<string, string[]>>;

export function parseRaidPrepObjectiveDoneStore(
  raw: string | null | undefined,
): StoredObjectiveDone {
  try {
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as StoredObjectiveDone;
  } catch {
    return {};
  }
}

function readObjectiveDoneStore(): StoredObjectiveDone {
  try {
    return parseRaidPrepObjectiveDoneStore(localStorage.getItem(RAID_PREP_OBJ_DONE_STORAGE));
  } catch {
    return {};
  }
}

function writeObjectiveDoneStore(data: StoredObjectiveDone) {
  try {
    localStorage.setItem(RAID_PREP_OBJ_DONE_STORAGE, JSON.stringify(data));
  } catch {
    /* ignore quota / private mode */
  }
}

export function parseRaidPrepObjectiveDone(
  raw: Record<string, string[]> | null | undefined,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [taskId, ids] of Object.entries(raw || {})) {
    if (!taskId || !Array.isArray(ids)) continue;
    const bucket = new Set<string>();
    for (const id of ids) {
      const key = String(id || "").trim();
      if (key) bucket.add(key);
    }
    if (bucket.size) out.set(taskId, bucket);
  }
  return out;
}

export function serializeRaidPrepObjectiveDone(skipped: RaidPrepSkipMap): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [taskId, ids] of skipped) {
    if (!ids.size) continue;
    out[taskId] = [...ids];
  }
  return out;
}

export function mergeRaidPrepSkipMaps(
  ...maps: Array<RaidPrepSkipMap | null | undefined>
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const skipped of maps) {
    if (!skipped) continue;
    for (const [taskId, ids] of skipped) {
      const key = String(taskId || "").trim();
      if (!key || !ids?.size) continue;
      const bucket = new Set(out.get(key) || []);
      for (const id of ids) {
        const objectiveId = String(id || "").trim();
        if (objectiveId) bucket.add(objectiveId);
      }
      if (bucket.size) out.set(key, bucket);
    }
  }
  return out;
}

/** 本图勾选 ∪ 账号进度账（含其他地图已划步骤），用于展示删除线。 */
export function raidPrepSkipMapForViewer(
  local: RaidPrepSkipMap | null | undefined,
  accountPairs: Array<{ task_id?: string; objective_id?: string }> | null | undefined,
): Map<string, Set<string>> {
  return mergeRaidPrepSkipMaps(local, objectivePairsToSkipMap(accountPairs));
}

/** 勾选以展示态为准，避免账号已勾、本图 skip 没有时误加成勾选。 */
export function planRaidPrepObjectiveToggle(input: {
  localHas: boolean;
  viewHas: boolean;
  taskDone?: boolean;
}): { nextChecked: boolean; toggleLocal: boolean; reopenTask: boolean } {
  const viewHas = input.viewHas || Boolean(input.taskDone);
  const nextChecked = !viewHas;
  return {
    nextChecked,
    toggleLocal: input.localHas !== nextChecked,
    reopenTask: Boolean(input.taskDone) && !nextChecked,
  };
}

export function raidPrepSkipMapsEqual(
  left: RaidPrepSkipMap | null | undefined,
  right: RaidPrepSkipMap | null | undefined,
): boolean {
  const a = serializeRaidPrepObjectiveDone(left || new Map());
  const b = serializeRaidPrepObjectiveDone(right || new Map());
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    const leftIds = [...(a[key] || [])].sort().join("\0");
    const rightIds = [...(b[key] || [])].sort().join("\0");
    if (leftIds !== rightIds) return false;
  }
  return true;
}

export function readRaidPrepObjectiveDone(scope: string): Map<string, Set<string>> {
  const key = (scope || "").trim();
  if (!key) return new Map();
  return parseRaidPrepObjectiveDone(readObjectiveDoneStore()[key]);
}

export function readRaidPrepObjectiveDoneWithLegacy(
  scope: string,
  legacyScopes: readonly string[] = [],
): Map<string, Set<string>> {
  return mergeRaidPrepSkipMaps(
    readRaidPrepObjectiveDone(scope),
    ...legacyScopes.map((item) => readRaidPrepObjectiveDone(item)),
  );
}

export function writeRaidPrepObjectiveDone(scope: string, skipped: RaidPrepSkipMap) {
  const key = (scope || "").trim();
  if (!key) return;
  const all = readObjectiveDoneStore();
  const serialized = serializeRaidPrepObjectiveDone(skipped);
  if (Object.keys(serialized).length) all[key] = serialized;
  else delete all[key];
  writeObjectiveDoneStore(all);
}

/** 个人步骤进度：账号 + 模式 + 地图。 */
export function raidPrepObjectiveDoneScope(
  mapId: string,
  gameMode = "pvp",
  userId?: number | null,
): string {
  const map = (mapId || "").trim();
  if (!map) return "";
  const mode = (gameMode || "pvp").trim() || "pvp";
  const user = userId != null && Number.isFinite(userId) ? String(userId) : "guest";
  return `user:${user}:${mode}:${map}`;
}

export function raidPrepObjectiveDoneLegacyScopes(mapId: string, roomId?: string | null): string[] {
  const out: string[] = [];
  const map = (mapId || "").trim();
  if (map) out.push(`solo:${map}`);
  const room = (roomId || "").trim();
  if (room) out.push(`room:${room}`);
  return out;
}

const GUEST_OBJ_DONE_SCOPE_PREFIX = "user:guest:";

/**
 * 访客暂存的步骤勾选并进该账号：guest 作用域改记到账号名下，旧版不分账号的 solo / room 作用域原样并回；
 * 别的账号名下的作用域不导入。
 */
export function mergeGuestRaidPrepObjectiveDone(
  current: StoredObjectiveDone,
  guest: StoredObjectiveDone,
  userId: number,
): StoredObjectiveDone {
  const out: StoredObjectiveDone = { ...current };
  for (const [scope, rows] of Object.entries(guest)) {
    let target = scope;
    if (scope.startsWith(GUEST_OBJ_DONE_SCOPE_PREFIX)) {
      target = `user:${userId}:${scope.slice(GUEST_OBJ_DONE_SCOPE_PREFIX.length)}`;
    } else if (scope.startsWith("user:")) {
      continue;
    }
    const merged = serializeRaidPrepObjectiveDone(
      mergeRaidPrepSkipMaps(
        parseRaidPrepObjectiveDone(out[target]),
        parseRaidPrepObjectiveDone(rows),
      ),
    );
    if (Object.keys(merged).length) out[target] = merged;
  }
  return out;
}

export function importGuestRaidPrepObjectiveDone(
  raw: string | null | undefined,
  userId: number,
): void {
  const guest = parseRaidPrepObjectiveDoneStore(raw);
  if (!Object.keys(guest).length) return;
  writeObjectiveDoneStore(mergeGuestRaidPrepObjectiveDone(readObjectiveDoneStore(), guest, userId));
}
