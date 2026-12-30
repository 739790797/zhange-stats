/** 单人 / 房间个人准备持久化协调：规范化序列化、作用域写队列与隔离草稿。 */

export type RaidPrepStatePayload = {
  selected: string[];
  objective_dones: Array<{ task_id: string; objective_id: string }>;
  key_brings: string[];
};

export type RaidPrepDraftRecord = {
  body: RaidPrepStatePayload;
  updatedAt: number;
  userId: number;
  gameMode: string;
  mapId: string;
};

export type RaidPrepWriteToken = {
  scopeKey: string;
  seq: number;
  isLatest: () => boolean;
  release: () => void;
};

export const RAID_PREP_DRAFT_STORAGE_PREFIX = "zhange.guides.tarkov.raidPrepDraft.v1";
export const RAID_PREP_DRAFT_MAX_RETRIES = 2;
export const RAID_PREP_DRAFT_RETRY_DELAYS_MS = [1000, 3000] as const;

function cleanIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const id = String(item ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out.sort();
}

function cleanObjectivePairs(raw: unknown): Array<{ task_id: string; objective_id: string }> {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Array<{ task_id: string; objective_id: string }> = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as { task_id?: unknown; objective_id?: unknown };
    const taskId = String(row.task_id ?? "").trim();
    const objectiveId = String(row.objective_id ?? "").trim();
    if (!taskId || !objectiveId) continue;
    const key = `${taskId}\0${objectiveId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ task_id: taskId, objective_id: objectiveId });
  }
  return out.sort((a, b) => {
    if (a.task_id !== b.task_id) return a.task_id < b.task_id ? -1 : 1;
    if (a.objective_id !== b.objective_id) return a.objective_id < b.objective_id ? -1 : 1;
    return 0;
  });
}

/** 从服务端响应提取规范化正文，避免用提交前正文充当保存基线。 */
export function raidPrepStateBodyFromResponse(
  raw: Partial<RaidPrepStatePayload> | null | undefined,
): RaidPrepStatePayload {
  return {
    selected: Array.isArray(raw?.selected) ? [...raw.selected] : [],
    objective_dones: Array.isArray(raw?.objective_dones)
      ? raw.objective_dones.map((row) => ({
          task_id: String(row.task_id ?? "").trim(),
          objective_id: String(row.objective_id ?? "").trim(),
        }))
      : [],
    key_brings: Array.isArray(raw?.key_brings) ? [...raw.key_brings] : [],
  };
}

/**
 * 规范化序列化（排序 + 去重 + 去空白），不做长度截断，
 * 以便精确比较「提交内容」与「服务端裁剪/规范化后的返回」。
 */
export function serializeRaidPrepStateBody(
  body: Partial<RaidPrepStatePayload> | null | undefined,
): string {
  return JSON.stringify({
    selected: cleanIdList(body?.selected),
    objective_dones: cleanObjectivePairs(body?.objective_dones),
    key_brings: cleanIdList(body?.key_brings),
  });
}

export function sameCanonicalRaidPrepStateBody(
  left: Partial<RaidPrepStatePayload> | null | undefined,
  right: Partial<RaidPrepStatePayload> | null | undefined,
): boolean {
  return serializeRaidPrepStateBody(left) === serializeRaidPrepStateBody(right);
}

/** 比较提交正文与服务端返回；若服务端裁剪或丢弃了条目，返回可读提示文案。 */
export function describeRaidPrepNormalizationDiff(
  submitted: Partial<RaidPrepStatePayload> | null | undefined,
  saved: Partial<RaidPrepStatePayload> | null | undefined,
): string | null {
  const parts: string[] = [];
  const subSelected = cleanIdList(submitted?.selected);
  const savedSelected = cleanIdList(saved?.selected);
  if (JSON.stringify(subSelected) !== JSON.stringify(savedSelected)) {
    parts.push("任务选择");
  }
  const subObjectives = cleanObjectivePairs(submitted?.objective_dones);
  const savedObjectives = cleanObjectivePairs(saved?.objective_dones);
  if (JSON.stringify(subObjectives) !== JSON.stringify(savedObjectives)) {
    parts.push("步骤进度");
  }
  const subBrings = cleanIdList(submitted?.key_brings);
  const savedBrings = cleanIdList(saved?.key_brings);
  if (JSON.stringify(subBrings) !== JSON.stringify(savedBrings)) {
    parts.push("携带钥匙");
  }
  if (!parts.length) return null;
  return `服务端已按上限或规则调整：${parts.join("、")}`;
}

export function raidPrepPersistScopeKey(
  userId: number | string,
  gameMode: string,
  mapId: string,
): string {
  return `${userId}:${(gameMode || "").trim()}:${(mapId || "").trim()}`;
}

const latestSeqByScope = new Map<string, number>();
const inFlightCountByScope = new Map<string, number>();
const queueTailByScope = new Map<string, Promise<void>>();

/** 为同一 (userId, gameMode, mapId) 作用域分配递增写序号，防止迟到响应覆盖新状态。 */
export function beginRaidPrepWrite(scopeKey: string): RaidPrepWriteToken {
  const seq = (latestSeqByScope.get(scopeKey) ?? 0) + 1;
  latestSeqByScope.set(scopeKey, seq);
  inFlightCountByScope.set(scopeKey, (inFlightCountByScope.get(scopeKey) ?? 0) + 1);
  let released = false;
  return {
    scopeKey,
    seq,
    isLatest: () => latestSeqByScope.get(scopeKey) === seq,
    release: () => {
      if (released) return;
      released = true;
      const next = (inFlightCountByScope.get(scopeKey) ?? 1) - 1;
      if (next <= 0) inFlightCountByScope.delete(scopeKey);
      else inFlightCountByScope.set(scopeKey, next);
    },
  };
}

/** 轻量级按作用域串行 Promise 队列：单次失败不阻塞后续任务，队列清空自动回收。 */
export function enqueueRaidPrepWrite<T>(scopeKey: string, task: () => Promise<T>): Promise<T> {
  const previous = queueTailByScope.get(scopeKey) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  queueTailByScope.set(scopeKey, tail);
  void tail.finally(() => {
    if (queueTailByScope.get(scopeKey) === tail) {
      queueTailByScope.delete(scopeKey);
    }
  });
  return run;
}

export function waitForRaidPrepWrites(scopeKey: string): Promise<void> {
  return queueTailByScope.get(scopeKey) ?? Promise.resolve();
}

export function hasPendingRaidPrepWrite(scopeKey: string): boolean {
  return (inFlightCountByScope.get(scopeKey) ?? 0) > 0 || queueTailByScope.has(scopeKey);
}

export function raidPrepDraftStorageKey(userId: number, gameMode: string, mapId: string): string {
  return `${RAID_PREP_DRAFT_STORAGE_PREFIX}.${userId}.${(gameMode || "").trim()}.${(mapId || "").trim()}`;
}

export function readRaidPrepDraft(
  userId: number,
  gameMode: string,
  mapId: string,
): RaidPrepDraftRecord | null {
  if (!Number.isFinite(userId) || !gameMode || !mapId) return null;
  try {
    const raw = localStorage.getItem(raidPrepDraftStorageKey(userId, gameMode, mapId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RaidPrepDraftRecord> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.userId !== userId ||
      parsed.gameMode !== gameMode ||
      parsed.mapId !== mapId ||
      !parsed.body ||
      typeof parsed.body !== "object"
    ) {
      return null;
    }
    const body = parsed.body as Partial<RaidPrepStatePayload>;
    if (
      !Array.isArray(body.selected) ||
      !Array.isArray(body.objective_dones) ||
      !Array.isArray(body.key_brings)
    ) {
      return null;
    }
    return {
      body: raidPrepStateBodyFromResponse(body),
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
      userId,
      gameMode,
      mapId,
    };
  } catch {
    return null;
  }
}

export function writeRaidPrepDraft(
  userId: number,
  gameMode: string,
  mapId: string,
  body: RaidPrepStatePayload,
): void {
  if (!Number.isFinite(userId) || !gameMode || !mapId) return;
  try {
    const record: RaidPrepDraftRecord = {
      body: raidPrepStateBodyFromResponse(body),
      updatedAt: Date.now(),
      userId,
      gameMode,
      mapId,
    };
    localStorage.setItem(raidPrepDraftStorageKey(userId, gameMode, mapId), JSON.stringify(record));
  } catch {
    /* ignore quota / private mode */
  }
}

export function clearRaidPrepDraft(userId: number, gameMode: string, mapId: string): void {
  if (!Number.isFinite(userId) || !gameMode || !mapId) return;
  try {
    localStorage.removeItem(raidPrepDraftStorageKey(userId, gameMode, mapId));
  } catch {
    /* ignore */
  }
}

/** 仅当本地草稿仍与本次已确认提交（或服务端规范化返回值）一致时才清除，防止误删更新的草稿。 */
export function clearRaidPrepDraftIfMatches(
  userId: number,
  gameMode: string,
  mapId: string,
  expectedBody: Partial<RaidPrepStatePayload>,
  confirmedServerBody?: Partial<RaidPrepStatePayload>,
): boolean {
  const existing = readRaidPrepDraft(userId, gameMode, mapId);
  if (!existing) return false;
  const existingSerialized = serializeRaidPrepStateBody(existing.body);
  const matchesSubmitted = existingSerialized === serializeRaidPrepStateBody(expectedBody);
  const matchesServer =
    confirmedServerBody != null &&
    existingSerialized === serializeRaidPrepStateBody(confirmedServerBody);
  if (!matchesSubmitted && !matchesServer) return false;
  clearRaidPrepDraft(userId, gameMode, mapId);
  return true;
}
