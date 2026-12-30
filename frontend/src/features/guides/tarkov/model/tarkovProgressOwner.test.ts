import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TARKOV_COLLECTION_LAYOUT_STORAGE_KEY,
  TARKOV_COLLECTION_LAYOUT_V3_STORAGE_KEY,
  TARKOV_COLLECTION_OWNS_STORAGE_KEY,
} from "./tarkovCollection";
import { TARKOV_KEY_PACKS_STORAGE_KEY } from "./tarkovKeyPacks";
import { TARKOV_MAP_VIEWER_STORAGE_KEY } from "./tarkovMapViewerPrefs";
import { TARKOV_PMC_FACTION_STORAGE_KEY } from "./tarkovPmcFaction";
import { TARKOV_PRESTIGE_LEVEL_STORAGE_KEY } from "./tarkovPrestige";
import {
  TARKOV_GUEST_OWNER,
  TARKOV_GUEST_PROGRESS_KEY,
  TARKOV_PERSONAL_STORAGE_KEYS,
  TARKOV_PROGRESS_OWNER_KEY,
  TARKOV_PROGRESS_SESSION_KEY,
  claimTarkovProgressOwner,
  discardTarkovGuestProgress,
  getTarkovProgressSession,
  onTarkovProgressOwnerReset,
  planTarkovProgressOwner,
  readTarkovGuestProgress,
  refreshTarkovProgressSession,
  tarkovProgressOwnerOf,
} from "./tarkovProgressOwner";
import { RAID_PREP_OBJ_DONE_STORAGE } from "./tarkovRaidPrep";
import {
  TARKOV_TASK_DONES_STORAGE_KEY,
  loadTaskDoneIds,
  planAccountTaskHydrate,
  saveTaskProgress,
} from "./tarkovTaskTree";

function memoryStorage(seed: Record<string, string> = {}) {
  const mem = new Map(Object.entries(seed));
  return {
    mem,
    getItem: (key: string) => mem.get(key) ?? null,
    setItem: (key: string, value: string) => {
      mem.set(key, value);
    },
    removeItem: (key: string) => {
      mem.delete(key);
    },
  };
}

describe("planTarkovProgressOwner", () => {
  const userA = tarkovProgressOwnerOf(1);
  const userB = tarkovProgressOwnerOf(2);

  it("keeps the same owner and adopts data written before owners existed", () => {
    expect(planTarkovProgressOwner({ stored: userA, next: userA })).toBe("keep");
    expect(planTarkovProgressOwner({ stored: null, next: userA })).toBe("adopt");
    expect(planTarkovProgressOwner({ stored: "", next: TARKOV_GUEST_OWNER })).toBe("adopt");
  });

  it("clears an account's progress on logout or when someone else signs in", () => {
    expect(planTarkovProgressOwner({ stored: userA, next: TARKOV_GUEST_OWNER })).toBe("clear");
    expect(planTarkovProgressOwner({ stored: userA, next: userB })).toBe("clear");
  });

  it("stashes guest progress instead of merging it into the account", () => {
    expect(planTarkovProgressOwner({ stored: TARKOV_GUEST_OWNER, next: userA })).toBe("stash");
    expect(
      planTarkovProgressOwner({
        stored: TARKOV_GUEST_OWNER,
        next: userA,
        leaving: TARKOV_GUEST_OWNER,
      }),
    ).toBe("stash");
  });

  it("clears the leaving tab's memory but keeps the new owner's shared data", () => {
    const storage = memoryStorage({ [TARKOV_PROGRESS_OWNER_KEY]: userA });
    claimTarkovProgressOwner(storage, 1);
    const reset = vi.fn();
    const stop = onTarkovProgressOwnerReset(reset);
    try {
      storage.setItem(TARKOV_PROGRESS_OWNER_KEY, TARKOV_GUEST_OWNER);
      claimTarkovProgressOwner(storage, null, 1);
      expect(reset).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
    expect(
      planTarkovProgressOwner({
        stored: TARKOV_GUEST_OWNER,
        next: TARKOV_GUEST_OWNER,
        leaving: userA,
      }),
    ).toBe("keep");
    expect(planTarkovProgressOwner({ stored: userB, next: userB, leaving: userA })).toBe("keep");
    expect(
      planTarkovProgressOwner({ stored: userA, next: TARKOV_GUEST_OWNER, leaving: userA }),
    ).toBe("clear");
    expect(planTarkovProgressOwner({ stored: userB, next: userB, leaving: userB })).toBe("keep");
  });
});

describe("claimTarkovProgressOwner", () => {
  it.each([2, null])("无归属标记且配额已满，切到 %s 不继承旧钥匙", (next) => {
    const storage = memoryStorage({
      [TARKOV_KEY_PACKS_STORAGE_KEY]: "legacy A",
      [TARKOV_GUEST_PROGRESS_KEY]: "pending guest",
    });
    const write = storage.setItem;
    storage.setItem = (key, value) => {
      if (key === TARKOV_PROGRESS_SESSION_KEY && storage.mem.has(TARKOV_KEY_PACKS_STORAGE_KEY))
        throw new DOMException("full", "QuotaExceededError");
      write(key, value);
    };
    claimTarkovProgressOwner(storage, 1);
    const old = getTarkovProgressSession();
    expect(old.isCurrent()).toBe(false);
    expect(storage.getItem(TARKOV_KEY_PACKS_STORAGE_KEY)).toBe("legacy A");
    expect(claimTarkovProgressOwner(storage, next, 1)).toBe("clear");
    expect(getTarkovProgressSession().isCurrent()).toBe(true);
    expect(old.isCurrent()).toBe(false);
    expect(storage.getItem(TARKOV_KEY_PACKS_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBe("pending guest");
    expect(storage.getItem(TARKOV_PROGRESS_OWNER_KEY)).toBe(tarkovProgressOwnerOf(next));
  });

  it("无标记数据认领失败后，明确的访客进度只能暂存，不能直接并入账号", () => {
    const storage = memoryStorage({ [TARKOV_KEY_PACKS_STORAGE_KEY]: "legacy guest" });
    const write = storage.setItem;
    storage.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    claimTarkovProgressOwner(storage, null);
    claimTarkovProgressOwner(storage, 2, null);
    expect(getTarkovProgressSession().isCurrent()).toBe(false);
    expect(storage.getItem(TARKOV_KEY_PACKS_STORAGE_KEY)).toBe("legacy guest");
    storage.setItem = write;
    expect(claimTarkovProgressOwner(storage, 2, null)).toBe("stash");
    expect(readTarkovGuestProgress(storage)?.[TARKOV_KEY_PACKS_STORAGE_KEY]).toBe("legacy guest");
    expect(storage.getItem(TARKOV_KEY_PACKS_STORAGE_KEY)).toBeNull();
    expect(getTarkovProgressSession().isCurrent()).toBe(true);
  });

  it("无标记数据始终不能写入代次时不会开放进度，腾出空间后可恢复原账号", () => {
    const storage = memoryStorage({ [TARKOV_KEY_PACKS_STORAGE_KEY]: "legacy A" });
    const write = storage.setItem;
    storage.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    claimTarkovProgressOwner(storage, 1);
    expect(getTarkovProgressSession().isCurrent()).toBe(false);
    storage.setItem = write;
    expect(claimTarkovProgressOwner(storage, 1)).toBe("adopt");
    expect(getTarkovProgressSession().isCurrent()).toBe(true);
    expect(storage.getItem(TARKOV_KEY_PACKS_STORAGE_KEY)).toBe("legacy A");
  });

  it.each([2, null])("旧版账号存储已满，切到 %s 后仍能完成归属交接", (next) => {
    const storage = memoryStorage({
      [TARKOV_PROGRESS_OWNER_KEY]: "user:1",
      [TARKOV_KEY_PACKS_STORAGE_KEY]: "private".repeat(32),
      [TARKOV_GUEST_PROGRESS_KEY]: "keep",
    });
    const write = storage.setItem;
    storage.setItem = (key, value) => {
      if (key === TARKOV_PROGRESS_SESSION_KEY && storage.mem.has(TARKOV_KEY_PACKS_STORAGE_KEY))
        throw new DOMException("full", "QuotaExceededError");
      write(key, value);
    };
    claimTarkovProgressOwner(storage, 1);
    const old = getTarkovProgressSession();
    expect(old.isCurrent()).toBe(true);
    claimTarkovProgressOwner(storage, next, 1);
    expect(old.isCurrent()).toBe(false);
    expect(storage.getItem(TARKOV_KEY_PACKS_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBe("keep");
    expect(storage.getItem(TARKOV_PROGRESS_OWNER_KEY)).toBe(tarkovProgressOwnerOf(next));
    expect(storage.getItem(TARKOV_PROGRESS_SESSION_KEY)).toBeTruthy();
    expect(getTarkovProgressSession().isCurrent()).toBe(true);
  });

  it("无标记数据重试时另一标签正在发布第三个身份，不动其代次和新进度", () => {
    const storage = memoryStorage({ [TARKOV_KEY_PACKS_STORAGE_KEY]: "legacy A" });
    const write = storage.setItem;
    storage.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    claimTarkovProgressOwner(storage, 1);
    storage.setItem = write;
    storage.setItem(TARKOV_PROGRESS_SESSION_KEY, "user:3/publishing");
    storage.setItem(TARKOV_KEY_PACKS_STORAGE_KEY, "pending C");
    const before = new Map(storage.mem);
    claimTarkovProgressOwner(storage, 2, 1);
    expect(storage.mem).toEqual(before);
    expect(getTarkovProgressSession().isCurrent()).toBe(false);
  });

  it("keeps same-login requests on repeated claims and read-only refreshes", () => {
    const storage = memoryStorage({ [TARKOV_KEY_PACKS_STORAGE_KEY]: "legacy keys" });
    claimTarkovProgressOwner(storage, 1);
    const current = getTarkovProgressSession();
    const before = new Map(storage.mem);
    claimTarkovProgressOwner(storage, 1);
    expect(refreshTarkovProgressSession(storage, 1)).toBe(false);
    expect(getTarkovProgressSession()).toBe(current);
    expect(current.isCurrent()).toBe(true);
    expect(storage.mem).toEqual(before);
  });

  it("写代次失败期间新账号已接管，不能腾空其离线数据", () => {
    const storage = memoryStorage({ [TARKOV_PROGRESS_OWNER_KEY]: "user:1" });
    claimTarkovProgressOwner(storage, 1);
    storage.setItem = () => {
      storage.mem.set(TARKOV_PROGRESS_OWNER_KEY, "user:3");
      storage.mem.set(TARKOV_PROGRESS_SESSION_KEY, "user:3/elsewhere");
      storage.mem.set(TARKOV_KEY_PACKS_STORAGE_KEY, "pending C");
      throw new DOMException("full", "QuotaExceededError");
    };
    claimTarkovProgressOwner(storage, 2, 1);
    expect(storage.getItem(TARKOV_KEY_PACKS_STORAGE_KEY)).toBe("pending C");
    expect(storage.getItem(TARKOV_PROGRESS_OWNER_KEY)).toBe("user:3");
    expect(getTarkovProgressSession().isCurrent()).toBe(false);
  });

  it("重试后代次仍写不下，旧资料不留给新账号，释放空间重载可恢复", () => {
    const storage = memoryStorage({
      [TARKOV_PROGRESS_OWNER_KEY]: "user:1",
      [TARKOV_KEY_PACKS_STORAGE_KEY]: "a",
    });
    const write = storage.setItem;
    storage.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    claimTarkovProgressOwner(storage, 2, 1);
    expect(storage.getItem(TARKOV_KEY_PACKS_STORAGE_KEY)).toBeNull();
    expect(getTarkovProgressSession().isCurrent()).toBe(false);
    storage.setItem = write;
    claimTarkovProgressOwner(storage, 2);
    expect(getTarkovProgressSession().isCurrent()).toBe(true);
    expect(storage.getItem(TARKOV_PROGRESS_OWNER_KEY)).toBe("user:2");
  });

  it("refreshes a new A login without rewriting its shared data or reviving old A", () => {
    const storage = memoryStorage();
    claimTarkovProgressOwner(storage, 1);
    const old = getTarkovProgressSession();
    // 合成另一标签的新代次；相同账号不能让旧请求重新生效。
    storage.setItem(TARKOV_PROGRESS_SESSION_KEY, "user:1/new-login");
    storage.setItem(TARKOV_KEY_PACKS_STORAGE_KEY, "fresh");
    const before = new Map(storage.mem);
    const reset = vi.fn();
    const stop = onTarkovProgressOwnerReset(reset);
    try {
      expect(old.isCurrent()).toBe(false);
      expect(refreshTarkovProgressSession(storage, 1)).toBe(true);
      expect(refreshTarkovProgressSession(storage, 1)).toBe(false);
      expect(old.isCurrent()).toBe(false);
      expect(getTarkovProgressSession().isCurrent()).toBe(true);
      expect(reset).toHaveBeenCalledTimes(1);
      expect(storage.mem).toEqual(before);
    } finally {
      stop();
    }
  });

  it("does not revive a known stale request if storage later becomes unavailable", () => {
    const storage = memoryStorage();
    claimTarkovProgressOwner(storage, 1);
    const old = getTarkovProgressSession();
    storage.setItem(TARKOV_PROGRESS_SESSION_KEY, "user:1/new-login");
    expect(old.isCurrent()).toBe(false);
    storage.getItem = () => {
      throw new Error("unavailable");
    };
    expect(old.isCurrent()).toBe(false);
    claimTarkovProgressOwner(storage, 2, 1);
    expect(getTarkovProgressSession().isCurrent()).toBe(true);
  });

  it.each(["user:2", TARKOV_GUEST_OWNER])(
    "waits for owner publication when a new A generation arrives before %s is replaced",
    (previousOwner) => {
      const storage = memoryStorage();
      claimTarkovProgressOwner(storage, 1);
      const old = getTarkovProgressSession();
      // 另一标签先发布新 A 代次，清理完成后才将中间身份改为 A。
      storage.setItem(TARKOV_PROGRESS_OWNER_KEY, previousOwner);
      storage.setItem(TARKOV_PROGRESS_SESSION_KEY, "user:1/new-login");
      const publishing = new Map(storage.mem);
      expect(refreshTarkovProgressSession(storage, 1)).toBe(true);
      const current = getTarkovProgressSession();
      expect(current.isCurrent()).toBe(false);
      expect(old.isCurrent()).toBe(false);
      expect(storage.mem).toEqual(publishing);

      storage.setItem(TARKOV_PROGRESS_OWNER_KEY, "user:1");
      expect(refreshTarkovProgressSession(storage, 1)).toBe(false);
      expect(getTarkovProgressSession()).toBe(current);
      expect(current.isCurrent()).toBe(true);
      expect(old.isCurrent()).toBe(false);
    },
  );

  it.each([null, 2, 3])("does not reclaim B's storage when a late tab leaves A for %s", (next) => {
    const storage = memoryStorage({
      [TARKOV_PROGRESS_OWNER_KEY]: "user:2",
      [TARKOV_TASK_DONES_STORAGE_KEY]: "pending B",
    });
    const before = new Map(storage.mem);
    expect(claimTarkovProgressOwner(storage, next, 1)).toBe("keep");
    expect(storage.mem).toEqual(before);
  });

  it("preserves the next guest's edits on a delayed logout and stashes them at login", () => {
    const storage = memoryStorage({
      [TARKOV_PROGRESS_OWNER_KEY]: "user:1",
      [TARKOV_TASK_DONES_STORAGE_KEY]: "private A",
    });
    claimTarkovProgressOwner(storage, 1);
    expect(claimTarkovProgressOwner(storage, null, 1)).toBe("clear");
    expect(storage.getItem(TARKOV_TASK_DONES_STORAGE_KEY)).toBeNull();
    storage.setItem(TARKOV_TASK_DONES_STORAGE_KEY, "new guest");
    expect(claimTarkovProgressOwner(storage, null, 1)).toBe("keep");
    expect(claimTarkovProgressOwner(storage, 2, null)).toBe("stash");
    expect(readTarkovGuestProgress(storage)).toEqual({
      [TARKOV_TASK_DONES_STORAGE_KEY]: "new guest",
    });
    expect(storage.getItem(TARKOV_TASK_DONES_STORAGE_KEY)).toBeNull();
  });

  it.each([TARKOV_TASK_DONES_STORAGE_KEY, TARKOV_MAP_VIEWER_STORAGE_KEY])(
    "stops if ownership changes after removing %s",
    (removed) => {
      const storage = memoryStorage({ [TARKOV_PROGRESS_OWNER_KEY]: "user:1" });
      const remove = storage.removeItem;
      storage.removeItem = (key) => {
        remove(key);
        if (key === removed) {
          storage.setItem(TARKOV_PROGRESS_OWNER_KEY, "user:3");
          storage.setItem(TARKOV_KEY_PACKS_STORAGE_KEY, "pending C");
        }
      };
      claimTarkovProgressOwner(storage, 2, 1);
      expect(storage.getItem(TARKOV_KEY_PACKS_STORAGE_KEY)).toBe("pending C");
      expect(storage.getItem(TARKOV_PROGRESS_OWNER_KEY)).toBe("user:3");
    },
  );

  it("checks the owner again before writing a guest snapshot", () => {
    const storage = memoryStorage({
      [TARKOV_PROGRESS_OWNER_KEY]: TARKOV_GUEST_OWNER,
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest",
    });
    const read = storage.getItem;
    storage.getItem = (key) => {
      if (key === TARKOV_TASK_DONES_STORAGE_KEY) {
        storage.setItem(TARKOV_PROGRESS_OWNER_KEY, "user:2");
        storage.setItem(TARKOV_TASK_DONES_STORAGE_KEY, "pending B");
      }
      return read(key);
    };
    claimTarkovProgressOwner(storage, 2, null);
    expect(read(TARKOV_GUEST_PROGRESS_KEY)).toBeNull();
    expect(read(TARKOV_TASK_DONES_STORAGE_KEY)).toBe("pending B");
  });

  it.each(["unavailable", "read", "remove", "write"])(
    "resets tab memory despite storage failure: %s",
    (failure) => {
      const storage = memoryStorage({ [TARKOV_PROGRESS_OWNER_KEY]: "user:1" });
      claimTarkovProgressOwner(storage, 1);
      const old = getTarkovProgressSession();
      const reset = vi.fn();
      const stop = onTarkovProgressOwnerReset(reset);
      const fail = () => {
        throw new Error(failure);
      };
      if (failure === "read") storage.getItem = fail;
      if (failure === "remove") storage.removeItem = fail;
      if (failure === "write") storage.setItem = fail;
      try {
        claimTarkovProgressOwner(failure === "unavailable" ? null : storage, null, 1);
        expect(old.isCurrent()).toBe(false);
        expect(reset).toHaveBeenCalledTimes(1);
        expect(storage.mem.get(TARKOV_PROGRESS_OWNER_KEY)).toBe("user:1");
      } finally {
        stop();
      }
    },
  );

  it("lists every personal storage key the Tarkov modules write", () => {
    expect([...TARKOV_PERSONAL_STORAGE_KEYS].sort()).toEqual(
      [
        TARKOV_TASK_DONES_STORAGE_KEY,
        TARKOV_KEY_PACKS_STORAGE_KEY,
        TARKOV_COLLECTION_OWNS_STORAGE_KEY,
        TARKOV_COLLECTION_LAYOUT_STORAGE_KEY,
        TARKOV_COLLECTION_LAYOUT_V3_STORAGE_KEY,
        TARKOV_PMC_FACTION_STORAGE_KEY,
        TARKOV_PRESTIGE_LEVEL_STORAGE_KEY,
        RAID_PREP_OBJ_DONE_STORAGE,
        TARKOV_MAP_VIEWER_STORAGE_KEY,
      ].sort(),
    );
  });

  it("adopts unmarked progress for whoever is signed in", () => {
    const storage = memoryStorage({ [TARKOV_KEY_PACKS_STORAGE_KEY]: "keys" });
    expect(claimTarkovProgressOwner(storage, 7)).toBe("adopt");
    expect(storage.mem.get(TARKOV_PROGRESS_OWNER_KEY)).toBe("user:7");
    expect(storage.mem.get(TARKOV_KEY_PACKS_STORAGE_KEY)).toBe("keys");
    expect(claimTarkovProgressOwner(storage, 7)).toBe("keep");
  });

  it("drops the previous account's progress but keeps an undecided guest stash", () => {
    const storage = memoryStorage({
      [TARKOV_PROGRESS_OWNER_KEY]: "user:7",
      [TARKOV_TASK_DONES_STORAGE_KEY]: "tasks",
      [TARKOV_PMC_FACTION_STORAGE_KEY]: "usec",
      [TARKOV_GUEST_PROGRESS_KEY]: JSON.stringify({
        [TARKOV_KEY_PACKS_STORAGE_KEY]: "guest-keys",
      }),
    });
    expect(claimTarkovProgressOwner(storage, null, 7)).toBe("clear");
    expect(storage.mem.has(TARKOV_TASK_DONES_STORAGE_KEY)).toBe(false);
    expect(storage.mem.has(TARKOV_PMC_FACTION_STORAGE_KEY)).toBe(false);
    expect(storage.mem.get(TARKOV_PROGRESS_OWNER_KEY)).toBe(TARKOV_GUEST_OWNER);
    expect(readTarkovGuestProgress(storage)).toEqual({
      [TARKOV_KEY_PACKS_STORAGE_KEY]: "guest-keys",
    });
  });

  it("moves guest progress aside on sign-in, newer keys winning", () => {
    const storage = memoryStorage({
      [TARKOV_PROGRESS_OWNER_KEY]: TARKOV_GUEST_OWNER,
      [TARKOV_TASK_DONES_STORAGE_KEY]: "new-tasks",
      [TARKOV_GUEST_PROGRESS_KEY]: JSON.stringify({
        [TARKOV_TASK_DONES_STORAGE_KEY]: "old-tasks",
        [TARKOV_KEY_PACKS_STORAGE_KEY]: "old-keys",
        "zhange.unrelated": "ignored",
      }),
    });
    expect(claimTarkovProgressOwner(storage, 3, null)).toBe("stash");
    expect(storage.mem.has(TARKOV_TASK_DONES_STORAGE_KEY)).toBe(false);
    expect(storage.mem.get(TARKOV_PROGRESS_OWNER_KEY)).toBe("user:3");
    expect(readTarkovGuestProgress(storage)).toEqual({
      [TARKOV_TASK_DONES_STORAGE_KEY]: "new-tasks",
      [TARKOV_KEY_PACKS_STORAGE_KEY]: "old-keys",
    });
    discardTarkovGuestProgress(storage);
    expect(readTarkovGuestProgress(storage)).toBeNull();
  });

  it("still empties the account side when the stash cannot be written", () => {
    const undecided = JSON.stringify({ [TARKOV_KEY_PACKS_STORAGE_KEY]: "pending guest keys" });
    const storage = memoryStorage({
      [TARKOV_PROGRESS_OWNER_KEY]: TARKOV_GUEST_OWNER,
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
      [TARKOV_GUEST_PROGRESS_KEY]: undecided,
    });
    const setItem = storage.setItem;
    storage.setItem = (key: string, value: string) => {
      if (key === TARKOV_GUEST_PROGRESS_KEY) throw new Error("quota");
      setItem(key, value);
    };
    expect(claimTarkovProgressOwner(storage, 3)).toBe("stash");
    expect(storage.mem.has(TARKOV_TASK_DONES_STORAGE_KEY)).toBe(false);
    expect(storage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBe(undecided);
    expect(storage.mem.get(TARKOV_PROGRESS_OWNER_KEY)).toBe("user:3");
  });

  it("retries guest stash persistence after clearing active keys frees quota", () => {
    const storage = memoryStorage({
      [TARKOV_PROGRESS_OWNER_KEY]: TARKOV_GUEST_OWNER,
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
      [TARKOV_KEY_PACKS_STORAGE_KEY]: "guest-keys",
    });
    const write = storage.setItem;
    storage.setItem = (key: string, value: string) => {
      if (
        key === TARKOV_GUEST_PROGRESS_KEY &&
        (storage.mem.has(TARKOV_TASK_DONES_STORAGE_KEY) ||
          storage.mem.has(TARKOV_KEY_PACKS_STORAGE_KEY))
      ) {
        throw new DOMException("full", "QuotaExceededError");
      }
      write(key, value);
    };
    expect(claimTarkovProgressOwner(storage, 3, null)).toBe("stash");
    expect(storage.mem.has(TARKOV_TASK_DONES_STORAGE_KEY)).toBe(false);
    expect(storage.mem.has(TARKOV_KEY_PACKS_STORAGE_KEY)).toBe(false);
    expect(storage.getItem(TARKOV_PROGRESS_OWNER_KEY)).toBe("user:3");
    expect(JSON.parse(storage.getItem(TARKOV_GUEST_PROGRESS_KEY) ?? "{}")).toEqual({
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
      [TARKOV_KEY_PACKS_STORAGE_KEY]: "guest-keys",
    });
    expect(readTarkovGuestProgress(storage)).toEqual({
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
      [TARKOV_KEY_PACKS_STORAGE_KEY]: "guest-keys",
    });
    discardTarkovGuestProgress(storage);
    expect(readTarkovGuestProgress(storage)).toBeNull();
  });

  it("keeps guest progress recoverable in memory when setItem fails persistently while isolating active keys", () => {
    const undecided = JSON.stringify({ [TARKOV_KEY_PACKS_STORAGE_KEY]: "pending guest keys" });
    const storage = memoryStorage({
      [TARKOV_PROGRESS_OWNER_KEY]: TARKOV_GUEST_OWNER,
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
      [TARKOV_GUEST_PROGRESS_KEY]: undecided,
    });
    const write = storage.setItem;
    storage.setItem = (key: string, value: string) => {
      if (key === TARKOV_GUEST_PROGRESS_KEY) {
        throw new DOMException("full", "QuotaExceededError");
      }
      write(key, value);
    };
    expect(claimTarkovProgressOwner(storage, 3, null)).toBe("stash");
    expect(storage.mem.has(TARKOV_TASK_DONES_STORAGE_KEY)).toBe(false);
    expect(storage.getItem(TARKOV_PROGRESS_OWNER_KEY)).toBe("user:3");
    expect(readTarkovGuestProgress(storage)).toEqual({
      [TARKOV_KEY_PACKS_STORAGE_KEY]: "pending guest keys",
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
    });
    discardTarkovGuestProgress(storage);
    expect(readTarkovGuestProgress(storage)).toBeNull();
  });

  it("keeps guest progress recoverable in memory when stash write silently fails readback", () => {
    const storage = memoryStorage({
      [TARKOV_PROGRESS_OWNER_KEY]: TARKOV_GUEST_OWNER,
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
    });
    const write = storage.setItem;
    storage.setItem = (key: string, value: string) => {
      if (key === TARKOV_GUEST_PROGRESS_KEY) return;
      write(key, value);
    };
    expect(claimTarkovProgressOwner(storage, 3, null)).toBe("stash");
    expect(storage.mem.has(TARKOV_TASK_DONES_STORAGE_KEY)).toBe(false);
    expect(storage.getItem(TARKOV_GUEST_PROGRESS_KEY)).toBeNull();
    expect(storage.getItem(TARKOV_PROGRESS_OWNER_KEY)).toBe("user:3");
    expect(readTarkovGuestProgress(storage)).toEqual({
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
    });
    discardTarkovGuestProgress(storage);
    expect(readTarkovGuestProgress(storage)).toBeNull();
  });

  it("recovers from a corrupted guest stash without losing new guest keys and preserves memory fallback across re-stash", () => {
    const storage = memoryStorage({
      [TARKOV_PROGRESS_OWNER_KEY]: TARKOV_GUEST_OWNER,
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
      [TARKOV_GUEST_PROGRESS_KEY]: "{corrupted-json",
    });
    const write = storage.setItem;
    storage.setItem = (key: string, value: string) => {
      if (key === TARKOV_GUEST_PROGRESS_KEY) {
        throw new DOMException("full", "QuotaExceededError");
      }
      write(key, value);
    };
    expect(claimTarkovProgressOwner(storage, 3, null)).toBe("stash");
    expect(storage.mem.has(TARKOV_TASK_DONES_STORAGE_KEY)).toBe(false);
    expect(readTarkovGuestProgress(storage)).toEqual({
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
    });

    // 另一标签登出后，新的访客写入了钥匙，再次登录且存储恢复可用时应合并保留内存暂存
    storage.setItem = write;
    expect(claimTarkovProgressOwner(storage, null, 3)).toBe("clear");
    storage.setItem(TARKOV_KEY_PACKS_STORAGE_KEY, "new-guest-keys");
    expect(claimTarkovProgressOwner(storage, 4, null)).toBe("stash");
    expect(storage.mem.has(TARKOV_KEY_PACKS_STORAGE_KEY)).toBe(false);
    expect(JSON.parse(storage.getItem(TARKOV_GUEST_PROGRESS_KEY) ?? "{}")).toEqual({
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
      [TARKOV_KEY_PACKS_STORAGE_KEY]: "new-guest-keys",
    });
  });

  it("clears both storage and memory fallback when discardTarkovGuestProgress is called even if removeItem throws", () => {
    const storage = memoryStorage({
      [TARKOV_PROGRESS_OWNER_KEY]: TARKOV_GUEST_OWNER,
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
    });
    const write = storage.setItem;
    storage.setItem = (key: string, value: string) => {
      if (key === TARKOV_GUEST_PROGRESS_KEY) {
        throw new DOMException("full", "QuotaExceededError");
      }
      write(key, value);
    };
    expect(claimTarkovProgressOwner(storage, 3, null)).toBe("stash");
    expect(readTarkovGuestProgress(storage)).toEqual({
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
    });
    storage.removeItem = () => {
      throw new Error("remove-failed");
    };
    discardTarkovGuestProgress(storage);
    expect(readTarkovGuestProgress(storage)).toBeNull();
  });

  it("isolates the new account during multi-tab login when the first tab fails to persist guest stash", () => {
    const storage = memoryStorage({
      [TARKOV_PROGRESS_OWNER_KEY]: TARKOV_GUEST_OWNER,
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
    });
    const write = storage.setItem;
    storage.setItem = (key: string, value: string) => {
      if (key === TARKOV_GUEST_PROGRESS_KEY) {
        throw new DOMException("full", "QuotaExceededError");
      }
      write(key, value);
    };
    expect(claimTarkovProgressOwner(storage, 1, null)).toBe("stash");
    expect(storage.getItem(TARKOV_TASK_DONES_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(TARKOV_PROGRESS_OWNER_KEY)).toBe("user:1");
    expect(readTarkovGuestProgress(storage)).toEqual({
      [TARKOV_TASK_DONES_STORAGE_KEY]: "guest-tasks",
    });
    // 第二个标签以另一账号接管时不能继承原访客活跃键
    expect(claimTarkovProgressOwner(storage, 2, 1)).toBe("clear");
    expect(storage.getItem(TARKOV_TASK_DONES_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(TARKOV_PROGRESS_OWNER_KEY)).toBe("user:2");
  });
});

describe("account switch and task hydrate", () => {
  const storage = memoryStorage();

  beforeEach(() => {
    storage.mem.clear();
    vi.stubGlobal("localStorage", storage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lets the next account's server ledger replace local without uploading", () => {
    claimTarkovProgressOwner(storage, 1);
    saveTaskProgress("pvp", ["a-done"], ["a-started"]);
    claimTarkovProgressOwner(storage, 2, 1);
    expect(loadTaskDoneIds("pvp")).toEqual([]);
    expect(
      planAccountTaskHydrate({
        serverDone: ["b-done"],
        serverStarted: [],
        localDone: loadTaskDoneIds("pvp"),
        localStarted: [],
      }),
    ).toMatchObject({ done: ["b-done"], started: [], upload: false });
  });

  it("includes prestigeLevel in personal storage keys and clears it on account switch", () => {
    expect(TARKOV_PERSONAL_STORAGE_KEYS).toContain("zhange.guides.tarkov.prestigeLevel.v1");
    claimTarkovProgressOwner(storage, 1);
    storage.setItem("zhange.guides.tarkov.prestigeLevel.v1", JSON.stringify({ pvp: 4 }));
    claimTarkovProgressOwner(storage, 2, 1);
    expect(storage.getItem("zhange.guides.tarkov.prestigeLevel.v1")).toBeNull();
  });
});
