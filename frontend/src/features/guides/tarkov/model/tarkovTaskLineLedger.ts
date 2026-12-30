/** 任务线账：手改完成时补前置、互斥收口，并把被挡住 / 子孙从完成·进行中拿掉。 */

import {
  applyMutexLedger,
  mutexIndexFromTasks,
} from "@/features/guides/tarkov/model/tarkovTaskMutex";

/** 仅作为防止畸形输入耗尽内存的防御性安全上限；触发时抛错拒交，绝不静默截断。 */
export const TASK_GRAPH_SAFETY_LIMIT = 20_000;

export class TaskGraphWalkLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskGraphWalkLimitError";
  }
}

export type TaskLineWalkOptions = {
  maxNodes?: number;
};

export type TaskLineSpec = {
  id?: string | null;
  mutex_ids?: readonly string[] | null;
  prereq_ids?: readonly string[] | null;
  blocked_by?: readonly string[] | null;
};

export type TaskLineIndex = {
  mutexById: Map<string, string[]>;
  prereqById: Map<string, string[]>;
  childrenById: Map<string, string[]>;
  blockedById: Map<string, string[]>;
  knownIds?: Set<string>;
  missingPrereqById?: Map<string, string[]>;
};

export type TaskWritableStatus = "todo" | "active" | "done" | "failed";

function asId(raw: string | null | undefined): string {
  return String(raw || "")
    .trim()
    .toLowerCase();
}

function asIdList(ids: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = asId(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function pushEdge(map: Map<string, string[]>, from: string, to: string): void {
  if (!from || !to || from === to) return;
  const row = map.get(from) || [];
  if (!row.includes(to)) row.push(to);
  map.set(from, row);
}

export function taskLineIndexFromTasks(items: ReadonlyArray<TaskLineSpec>): TaskLineIndex {
  const knownIds = new Set<string>();
  for (const item of items) {
    const id = asId(item.id);
    if (id) knownIds.add(id);
  }
  const prereqById = new Map<string, string[]>();
  const childrenById = new Map<string, string[]>();
  const blockedById = new Map<string, string[]>();
  const missingPrereqById = new Map<string, string[]>();
  for (const item of items) {
    const id = asId(item.id);
    if (!id) continue;
    for (const raw of item.prereq_ids || []) {
      const prereq = asId(String(raw || ""));
      if (!prereq) continue;
      if (!knownIds.has(prereq)) {
        pushEdge(missingPrereqById, id, prereq);
        continue;
      }
      pushEdge(prereqById, id, prereq);
      pushEdge(childrenById, prereq, id);
    }
    for (const raw of item.blocked_by || []) {
      const blocker = asId(String(raw || ""));
      if (!blocker || !knownIds.has(blocker)) continue;
      pushEdge(blockedById, id, blocker);
    }
  }
  return {
    mutexById: mutexIndexFromTasks(items),
    prereqById,
    childrenById,
    blockedById,
    knownIds,
    missingPrereqById,
  };
}

export function collectDescendantIds(
  taskId: string,
  childrenById: ReadonlyMap<string, readonly string[]>,
  maxNodes: number = TASK_GRAPH_SAFETY_LIMIT,
): string[] {
  const root = asId(taskId);
  if (!root) return [];
  const out: string[] = [];
  const seen = new Set<string>([root]);
  const queue: string[] = [...(childrenById.get(root) || [])];
  let head = 0;
  while (head < queue.length) {
    const cur = asId(String(queue[head++] || ""));
    if (!cur || seen.has(cur)) continue;
    seen.add(cur);
    if (out.length >= maxNodes) {
      throw new TaskGraphWalkLimitError(`任务后续图遍历超出安全上限 (${maxNodes})，已拒绝部分提交`);
    }
    out.push(cur);
    for (const child of childrenById.get(cur) || []) {
      queue.push(child);
    }
  }
  return out;
}

/** 被已完成 / 进行中任务挡住的后续，不留在三本账上（展示成无法完成）。 */
export function dropBlockedProgress(
  doneIds: Iterable<string>,
  startedIds: Iterable<string>,
  failedIds: Iterable<string>,
  blockedById: ReadonlyMap<string, readonly string[]>,
): { done: string[]; started: string[]; failed: string[] } {
  const done = asIdList(doneIds);
  const started = asIdList(startedIds);
  const failed = asIdList(failedIds);
  if (!blockedById.size) {
    return { done, started, failed };
  }
  const doneSet = new Set(done);
  const startedSet = new Set(started);
  const drop = new Set<string>();
  for (const [id, blockers] of blockedById) {
    if (!id) continue;
    if (
      blockers.some((raw) => {
        const blocker = asId(String(raw || ""));
        return Boolean(blocker && (doneSet.has(blocker) || startedSet.has(blocker)));
      })
    ) {
      drop.add(id);
    }
  }
  if (!drop.size) return { done, started, failed };
  return {
    done: done.filter((id) => !drop.has(id)),
    started: started.filter((id) => !drop.has(id)),
    failed: failed.filter((id) => !drop.has(id)),
  };
}

export function applyTaskLineLedger(
  doneIds: Iterable<string>,
  startedIds: Iterable<string>,
  failedIds: Iterable<string>,
  index: TaskLineIndex,
  prefer?: Iterable<string>,
): { done: string[]; started: string[]; failed: string[] } {
  const mutexed = applyMutexLedger(doneIds, startedIds, failedIds, index.mutexById, prefer);
  return dropBlockedProgress(mutexed.done, mutexed.started, mutexed.failed, index.blockedById);
}

function collectCompletePrereqs(
  startId: string,
  prereqById: ReadonlyMap<string, readonly string[]>,
  skipRoot = false,
  knownIds?: ReadonlySet<string>,
  maxNodes: number = TASK_GRAPH_SAFETY_LIMIT,
): string[] {
  const visited = new Set<string>();
  const toComplete: string[] = [];
  const queue: string[] = [];
  let head = 0;

  if (skipRoot) {
    visited.add(startId);
    for (const raw of prereqById.get(startId) || []) {
      const pid = asId(String(raw || ""));
      if (!pid || visited.has(pid)) continue;
      if (knownIds && pid !== startId && !knownIds.has(pid)) continue;
      visited.add(pid);
      queue.push(pid);
    }
  } else {
    visited.add(startId);
    queue.push(startId);
  }

  while (head < queue.length) {
    const id = queue[head++];
    if (!id) continue;
    if (knownIds && id !== startId && !knownIds.has(id)) continue;
    if (toComplete.length >= maxNodes) {
      throw new TaskGraphWalkLimitError(`任务前置图遍历超出安全上限 (${maxNodes})，已拒绝部分提交`);
    }
    toComplete.push(id);
    for (const raw of prereqById.get(id) || []) {
      const pid = asId(String(raw || ""));
      if (!pid || visited.has(pid)) continue;
      if (knownIds && pid !== startId && !knownIds.has(pid)) continue;
      visited.add(pid);
      queue.push(pid);
    }
  }
  return toComplete;
}

export function setTaskLineStatus(
  doneIds: readonly string[],
  startedIds: readonly string[],
  taskId: string,
  status: TaskWritableStatus,
  failedIds: readonly string[] = [],
  index?: TaskLineIndex | null,
  options?: TaskLineWalkOptions,
): { done: string[]; started: string[]; failed: string[] } {
  const ident = asId(taskId);
  const done = new Set(asIdList(doneIds));
  const failed = new Set(asIdList(failedIds).filter((id) => !done.has(id)));
  const started = new Set(asIdList(startedIds).filter((id) => !done.has(id) && !failed.has(id)));
  if (!ident) {
    return { done: [...done], started: [...started], failed: [...failed] };
  }
  const maxNodes = options?.maxNodes ?? TASK_GRAPH_SAFETY_LIMIT;

  const dropSelf = () => {
    done.delete(ident);
    started.delete(ident);
    failed.delete(ident);
  };

  const applyComplete = (ids: readonly string[]) => {
    for (const id of ids) {
      done.add(id);
      started.delete(id);
      failed.delete(id);
    }
  };

  const collectDescendants = (): string[] =>
    index ? collectDescendantIds(ident, index.childrenById, maxNodes) : [];

  if (status === "done") {
    if (index) {
      const toComplete = collectCompletePrereqs(
        ident,
        index.prereqById,
        false,
        index.knownIds,
        maxNodes,
      );
      applyComplete(toComplete);
    } else {
      dropSelf();
      done.add(ident);
    }
  } else if (status === "active") {
    const toComplete = index
      ? collectCompletePrereqs(ident, index.prereqById, true, index.knownIds, maxNodes)
      : [];
    const descendants = collectDescendants();
    applyComplete(toComplete);
    dropSelf();
    for (const child of descendants) {
      done.delete(child);
      started.delete(child);
    }
    started.add(ident);
  } else if (status === "failed") {
    const descendants = collectDescendants();
    dropSelf();
    failed.add(ident);
    for (const child of descendants) {
      done.delete(child);
      started.delete(child);
    }
  } else {
    const descendants = collectDescendants();
    dropSelf();
    for (const child of descendants) {
      done.delete(child);
      started.delete(child);
    }
  }

  if (!index) {
    return { done: [...done], started: [...started], failed: [...failed] };
  }
  return applyTaskLineLedger(
    [...done],
    [...started],
    [...failed],
    index,
    status === "done" ? [ident] : [],
  );
}
