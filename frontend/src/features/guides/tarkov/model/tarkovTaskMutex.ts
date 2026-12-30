/** 互斥任务组同一时间最多一个已完成。 */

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

export function mutexIndexFromTasks(
  items: ReadonlyArray<{
    id?: string | null;
    mutex_ids?: readonly string[] | null;
  }>,
): Map<string, string[]> {
  const mutexById = new Map<string, string[]>();
  const add = (from: string, to: string) => {
    if (!from || !to || from === to) return;
    const row = mutexById.get(from) || [];
    if (!row.includes(to)) row.push(to);
    mutexById.set(from, row);
  };
  for (const item of items) {
    const id = asId(item.id);
    if (!id) continue;
    for (const raw of item.mutex_ids || []) {
      const other = asId(String(raw || ""));
      add(id, other);
      add(other, id);
    }
  }
  const sorted = new Map<string, string[]>();
  for (const key of [...mutexById.keys()].sort()) {
    sorted.set(key, [...(mutexById.get(key) || [])].sort());
  }
  return sorted;
}

function symmetrizeMutexAdjacency(
  mutexById: ReadonlyMap<string, readonly string[]>,
): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!a || !b || a === b) return;
    let row = adj.get(a);
    if (!row) {
      row = new Set<string>();
      adj.set(a, row);
    }
    row.add(b);
  };
  for (const [rawId, peers] of mutexById) {
    const id = asId(rawId);
    if (!id) continue;
    for (const rawPeer of peers || []) {
      const peer = asId(String(rawPeer || ""));
      link(id, peer);
      link(peer, id);
    }
  }
  return adj;
}

function compareMutexPriority(
  a: string,
  b: string,
  preferRank: ReadonlyMap<string, number>,
  doneRank: ReadonlyMap<string, number>,
): number {
  const pa = preferRank.get(a) ?? -1;
  const pb = preferRank.get(b) ?? -1;
  if (pa !== pb) return pb - pa;
  const da = doneRank.get(a) ?? -1;
  const db = doneRank.get(b) ?? -1;
  if (da !== db) return db - da;
  if (a === b) return 0;
  return a < b ? 1 : -1;
}

/**
 * 仅沿直接 mutex_ids 边收口（DEC-023，不做连通分量 / 不误杀无直接冲突的兄弟任务）：
 * 按 prefer（最晚优先）→ doneList（最晚优先）→ id 的确定性优先级逐个选胜者，
 * 仅淘汰胜者的直接互斥邻居。
 */
export function applyMutexLedger(
  doneIds: Iterable<string>,
  startedIds: Iterable<string>,
  failedIds: Iterable<string>,
  mutexById: ReadonlyMap<string, readonly string[]>,
  prefer?: Iterable<string>,
): { done: string[]; started: string[]; failed: string[] } {
  const doneList = asIdList(doneIds);
  const doneSet = new Set(doneList);
  const preferList = asIdList(prefer || []);
  if (!mutexById.size) {
    return {
      done: doneList,
      started: asIdList(startedIds),
      failed: asIdList(failedIds),
    };
  }
  const adj = symmetrizeMutexAdjacency(mutexById);
  const preferRank = new Map<string, number>();
  preferList.forEach((id, idx) => preferRank.set(id, idx));
  const doneRank = new Map<string, number>();
  doneList.forEach((id, idx) => doneRank.set(id, idx));

  const ordered = [...doneSet].sort((a, b) => compareMutexPriority(a, b, preferRank, doneRank));
  const keep = new Set<string>();
  const drop = new Set<string>();
  for (const winner of ordered) {
    if (drop.has(winner)) continue;
    keep.add(winner);
    for (const neighbor of adj.get(winner) || []) {
      if (doneSet.has(neighbor)) {
        drop.add(neighbor);
      }
    }
  }

  const done = doneList.filter((id) => keep.has(id));
  const doneKeep = new Set(done);
  const startedSet = new Set(asIdList(startedIds));
  const extraFail = new Set<string>(doneList.filter((id) => drop.has(id)));
  for (const id of done) {
    for (const other of adj.get(id) || []) {
      if (!other || doneKeep.has(other)) continue;
      if (startedSet.has(other)) extraFail.add(other);
    }
  }
  const failed = asIdList([...asIdList(failedIds), ...extraFail]).filter((id) => !doneKeep.has(id));
  const failedSet = new Set(failed);
  const started = asIdList(startedIds).filter((id) => !doneKeep.has(id) && !failedSet.has(id));
  return { done, started, failed };
}
