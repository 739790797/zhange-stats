/**
 * 塔科夫本机个人进度（任务账、钥匙、3×4 收集、阵营、备战步骤）跟着账号走。
 * 换人或登出时先处理本机这份，免得上一位的进度被并进下一位的账号。
 */

export const TARKOV_PROGRESS_OWNER_KEY = "zhange.guides.tarkov.progressOwner.v1";
export const TARKOV_PROGRESS_SESSION_KEY = "zhange.guides.tarkov.progressSession.v1";
export const TARKOV_GUEST_PROGRESS_KEY = "zhange.guides.tarkov.guestProgress.v1";
export const TARKOV_GUEST_OWNER = "guest";

/** 与各模块的存储键一致（单测对照）；写字面量是为了不让入口包把塔科夫模块带进来。 */
export const TARKOV_PERSONAL_STORAGE_KEYS = [
  "zhange.guides.tarkov.taskDones.v1",
  "zhange.guides.tarkov.keyPacks.v1",
  "zhange.guides.tarkov.collectionOwns.v1",
  "zhange.guides.tarkov.collectionLayout.v2",
  "zhange.guides.tarkov.collectionLayout.v3",
  "zhange.guides.tarkov.pmcFaction.v1",
  "zhange.guides.tarkov.prestigeLevel.v1",
  "zhange.tarkov.raidPrep.objDone.v1",
  "zhange.guides.tarkov.mapViewer.v1",
] as const;

export type TarkovProgressOwnerAction = "keep" | "adopt" | "clear" | "stash";

export type TarkovGuestProgress = Partial<Record<string, string>>;

type ProgressStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

// 身份变化在 main 清 Query 之前同步生效。不能只比较账号，A → B → A 也要淘汰旧请求。
function createSession(
  userId: number | null,
  generation: number,
  storage: ProgressStorage | null,
  sharedGeneration: string | null,
) {
  let expired = false;
  return {
    userId,
    generation,
    sharedGeneration,
    isCurrent(): boolean {
      if (expired || this !== session) return false;
      try {
        if (!storage) return true;
        const owner = tarkovProgressOwnerOf(userId);
        const stored = storage?.getItem(TARKOV_PROGRESS_OWNER_KEY);
        const generationMatches =
          (!sharedGeneration || sharedGeneration.startsWith(owner + "/")) &&
          storage.getItem(TARKOV_PROGRESS_SESSION_KEY) === sharedGeneration;
        // 旧数据须先完成认领。可读但无法写入标记时，不能把同一份进度交给任意账号。
        const ownerMatches = stored === owner;
        // 新代次先于 owner 发布；同代次只需等待清理完成，旧代次仍永久失效。
        if (!generationMatches || (!ownerMatches && !sharedGeneration)) expired = true;
        return generationMatches && ownerMatches;
      } catch {
        // 本机存储不可用时仍按本标签页登录代次保护内存缓存。
        return true;
      }
    },
  };
}

export type TarkovProgressSession = ReturnType<typeof createSession>;
let sessionStorage: ProgressStorage | null = null;
let session = createSession(null, 0, null, null);
const sessionListeners = new Set<() => void>();
export function getTarkovProgressSession() {
  return session;
}
export function subscribeTarkovProgressSession(listener: () => void) {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

function readSharedGeneration(storage: ProgressStorage | null): string | null {
  try {
    return storage?.getItem(TARKOV_PROGRESS_SESSION_KEY) ?? null;
  } catch {
    return null;
  }
}

function updateSession(
  storage: ProgressStorage | null,
  userId: number | null,
  sharedGeneration: string | null,
): boolean {
  if (
    session.generation > 0 &&
    session.userId === userId &&
    sessionStorage === storage &&
    session.sharedGeneration === sharedGeneration
  )
    return false;
  sessionStorage = storage;
  session = createSession(userId, session.generation + 1, storage, sharedGeneration);
  return true;
}

/** 只更新本标签的会话，不认领或清理共享数据，也不回放迟到身份。 */
export function refreshTarkovProgressSession(
  storage: ProgressStorage | null,
  userId: number | null | undefined,
): boolean {
  const changed = updateSession(storage, userId ?? null, readSharedGeneration(storage));
  if (changed) {
    notifyProgressOwnerReset();
    sessionListeners.forEach((listener) => listener());
  }
  return changed;
}

const progressOwnerResetListeners = new Set<() => void>();

/** 注册本机进度归属切换（登出 / 换号 / 访客暂存）后的内存状态清理回调。 */
export function onTarkovProgressOwnerReset(listener: () => void): () => void {
  progressOwnerResetListeners.add(listener);
  return () => {
    progressOwnerResetListeners.delete(listener);
  };
}

function notifyProgressOwnerReset(): void {
  for (const listener of progressOwnerResetListeners) {
    try {
      listener();
    } catch {
      /* 单个监听器异常不影响其它清理 */
    }
  }
}

export function browserLocalStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function tarkovProgressOwnerOf(userId: number | null | undefined): string {
  return userId ? `user:${userId}` : TARKOV_GUEST_OWNER;
}

/**
 * stored：本机进度记在谁名下；next：现在是谁；leaving：本标签页刚离开的身份（别的标签页可能已改过 stored）。
 * - 没有标记（升级前的旧数据）：认当前身份，原样保留；
 * - 离开某个账号（登出 / 换号）：只清理仍属于离开者的数据，另一页已接管时保留；
 * - 访客 → 账号：先收进访客暂存，等用户确认要不要并进账号。
 */
export function planTarkovProgressOwner(input: {
  stored: string | null | undefined;
  next: string;
  leaving?: string | null;
}): TarkovProgressOwnerAction {
  const { stored, next, leaving } = input;
  if (stored === next || (stored && leaving && stored !== leaving)) return "keep";
  if (leaving && leaving !== TARKOV_GUEST_OWNER && leaving !== next) return "clear";
  if (!stored) return "adopt";
  if (stored === TARKOV_GUEST_OWNER) return "stash";
  return "clear";
}

function parseGuestProgress(raw: string | null): TarkovGuestProgress {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: TarkovGuestProgress = {};
    for (const key of TARKOV_PERSONAL_STORAGE_KEYS) {
      const value = (parsed as Record<string, unknown>)[key];
      if (typeof value === "string" && value) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

// 无标记旧数据首次认领失败时，记住本标签原本要认领的身份。重试同一身份仍需写标记，
// 换人则按原身份清理或暂存，不能把一份未认领的数据再次当作首次升级。
const pendingAdoptions = new WeakMap<ProgressStorage, string>();
// 访客暂存写入失败或回读不一致时，在本标签页内存隔离保留副本，避免清原键后丢失。
const memoryGuestStash = new WeakMap<ProgressStorage, TarkovGuestProgress>();

function tryPersistGuestStash(storage: ProgressStorage, serialized: string): boolean {
  try {
    storage.setItem(TARKOV_GUEST_PROGRESS_KEY, serialized);
    return storage.getItem(TARKOV_GUEST_PROGRESS_KEY) === serialized;
  } catch {
    return false;
  }
}

/** 按当前身份认领本机进度；返回这次做了什么。 */
export function claimTarkovProgressOwner(
  storage: ProgressStorage | null,
  userId: number | null | undefined,
  previousUserId?: number | null,
): TarkovProgressOwnerAction {
  const next = tarkovProgressOwnerOf(userId);
  let sharedGeneration = readSharedGeneration(storage);
  let changed = updateSession(storage, userId ?? null, sharedGeneration);
  let current = session;
  let resetTab = changed && previousUserId !== undefined;
  try {
    if (!storage) return "keep";
    const stored = storage.getItem(TARKOV_PROGRESS_OWNER_KEY);
    const stillOwned = () =>
      current === session &&
      storage.getItem(TARKOV_PROGRESS_OWNER_KEY) === stored &&
      storage.getItem(TARKOV_PROGRESS_SESSION_KEY) === sharedGeneration;
    if (stored) pendingAdoptions.delete(storage);
    const pending = pendingAdoptions.get(storage);
    const leaving = previousUserId === undefined ? null : tarkovProgressOwnerOf(previousUserId);
    // 另一标签可能已开始认领但还没写入 owner。切号只能处理离开者的代次，
    // 冷启动只能续完本人的认领，不能用本标签的旧记录覆盖新发布。
    if (!stored && sharedGeneration && !sharedGeneration.startsWith((leaving ?? next) + "/"))
      return "keep";
    const action = planTarkovProgressOwner({
      stored: pending && pending !== next ? pending : stored,
      next,
      leaving,
    });
    // 迟到标签不能给已由另一身份接管的数据创建新代次。
    if (action === "keep" && stored !== next) return action;
    if (action === "adopt") pendingAdoptions.set(storage, next);
    const clearPersonalData = () => {
      for (const key of TARKOV_PERSONAL_STORAGE_KEYS) {
        if (!stillOwned()) return false;
        storage.removeItem(key);
      }
      return stillOwned();
    };
    let cleared = false;
    if (
      action !== "keep" ||
      (previousUserId === undefined && !sharedGeneration?.startsWith(next + "/"))
    ) {
      if (!stillOwned()) return "keep";
      const token = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
      const nextGeneration = next + "/" + token;
      // 先淘汰所有标签的旧请求，事件尚未送达时也不能复活旧登录。
      try {
        storage.setItem(TARKOV_PROGRESS_SESSION_KEY, nextGeneration);
      } catch (error) {
        // 无标记的旧版数据也可能占满空间。仅在明确离开账号时提前做原定清理。
        // 访客暂存、其他标签已接管的数据及未知存储错误都不能走此分支。
        if (
          action !== "clear" ||
          (!stored && sharedGeneration !== null) ||
          stored === TARKOV_GUEST_OWNER ||
          !(error instanceof DOMException && error.name === "QuotaExceededError") ||
          !clearPersonalData()
        )
          return "keep";
        cleared = true;
        storage.setItem(TARKOV_PROGRESS_SESSION_KEY, nextGeneration);
      }
      sharedGeneration = nextGeneration;
      changed = updateSession(storage, userId ?? null, sharedGeneration) || changed;
      current = session;
    }
    if (action === "keep") return action;
    if (action === "stash" || action === "clear") resetTab = true;
    let pendingStashSerialized: string | null = null;
    if (action === "stash") {
      const mem = memoryGuestStash.get(storage);
      const stash: TarkovGuestProgress = {
        ...parseGuestProgress(storage.getItem(TARKOV_GUEST_PROGRESS_KEY)),
        ...(mem ?? {}),
      };
      let moved = false;
      for (const key of TARKOV_PERSONAL_STORAGE_KEYS) {
        const value = storage.getItem(key);
        if (value == null) continue;
        stash[key] = value;
        moved = true;
      }
      if (moved) {
        if (!stillOwned()) return "keep";
        pendingStashSerialized = JSON.stringify(stash);
        memoryGuestStash.set(storage, { ...stash });
        if (tryPersistGuestStash(storage, pendingStashSerialized)) {
          memoryGuestStash.delete(storage);
          pendingStashSerialized = null;
        }
      }
    }
    if ((action === "stash" || action === "clear") && !cleared && !clearPersonalData())
      return "keep";
    if (!stillOwned()) return "keep";
    if (pendingStashSerialized !== null && tryPersistGuestStash(storage, pendingStashSerialized)) {
      memoryGuestStash.delete(storage);
    }
    storage.setItem(TARKOV_PROGRESS_OWNER_KEY, next);
    pendingAdoptions.delete(storage);
    return action;
  } catch {
    return "keep";
  } finally {
    if (resetTab) notifyProgressOwnerReset();
    if (changed) sessionListeners.forEach((listener) => listener());
  }
}

/** 登录前在本浏览器记下、还没决定要不要并进账号的进度；没有则 null。 */
export function readTarkovGuestProgress(
  storage: Pick<Storage, "getItem">,
): TarkovGuestProgress | null {
  let stored: TarkovGuestProgress = {};
  try {
    stored = parseGuestProgress(storage.getItem(TARKOV_GUEST_PROGRESS_KEY));
  } catch {
    /* ignore private mode */
  }
  const mem = memoryGuestStash.get(storage as ProgressStorage);
  if (mem && Object.keys(mem).length) {
    const merged: TarkovGuestProgress = { ...stored };
    for (const key of TARKOV_PERSONAL_STORAGE_KEYS) {
      const value = mem[key];
      if (typeof value === "string" && value) merged[key] = value;
    }
    return Object.keys(merged).length ? merged : null;
  }
  return Object.keys(stored).length ? stored : null;
}

export function discardTarkovGuestProgress(storage: Pick<Storage, "removeItem">): void {
  memoryGuestStash.delete(storage as ProgressStorage);
  try {
    storage.removeItem(TARKOV_GUEST_PROGRESS_KEY);
  } catch {
    /* ignore private mode */
  }
}
