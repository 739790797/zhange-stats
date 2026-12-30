/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@/features/auth/api/types";
import { AUTH_STORAGE_KEY, useAuthStore } from "@/features/auth/model/authStore";
import { installCrossTabAuthSync, parsePersistedAuthUser } from "./crossTabAuthSync";

function makeUser(id: number, username: string): User {
  return {
    id,
    username,
    display_name: username,
    email: `${username}@example.test`,
    role: "user",
    is_admin: false,
    email_verified: true,
    avatar_url: null,
    steam_id: null,
    created_at: "2026-01-01T00:00:00",
  };
}

function authEvent(raw: string | null) {
  return new StorageEvent("storage", {
    key: AUTH_STORAGE_KEY,
    newValue: raw,
    storageArea: window.localStorage,
  });
}

function publishUser(user: User | null) {
  const raw = JSON.stringify({ state: { user }, version: 0 });
  window.localStorage.setItem(AUTH_STORAGE_KEY, raw);
  window.dispatchEvent(authEvent(raw));
}

describe("crossTabAuthSync", () => {
  let uninstall: (() => void) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    useAuthStore.setState({ user: null });
  });

  afterEach(() => {
    uninstall?.();
    uninstall = null;
    window.localStorage.clear();
    useAuthStore.setState({ user: null });
  });

  it("parses persisted zustand auth payloads safely", () => {
    const alice = makeUser(1, "alice");
    expect(parsePersistedAuthUser(JSON.stringify({ state: { user: alice }, version: 0 }))).toEqual(
      alice,
    );
    expect(
      parsePersistedAuthUser(JSON.stringify({ state: { user: null }, version: 0 })),
    ).toBeNull();
    expect(parsePersistedAuthUser(null)).toBeNull();
    expect(parsePersistedAuthUser("{not-json")).toBeNull();
  });

  it("syncs cross-tab logout and account switch and triggers subscribers", () => {
    const alice = makeUser(1, "alice");
    const bob = makeUser(2, "bob");
    useAuthStore.setState({ user: alice });

    const seenUserIds: Array<number | null> = [];
    const unsub = useAuthStore.subscribe((state) => {
      seenUserIds.push(state.user?.id ?? null);
    });
    uninstall = installCrossTabAuthSync();

    // Another tab switches account to Bob
    publishUser(bob);
    expect(useAuthStore.getState().user?.id).toBe(2);

    // Another tab logs out
    publishUser(null);
    expect(useAuthStore.getState().user).toBeNull();

    // Another tab logs in as Alice, then clears all localStorage (key === null)
    useAuthStore.setState({ user: alice });
    window.localStorage.clear();
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: null,
        newValue: null,
        storageArea: window.localStorage,
      }),
    );
    expect(useAuthStore.getState().user).toBeNull();

    expect(seenUserIds).toEqual([2, null, 1, null]);
    unsub();
  });

  it("does not replay a stale logout over the latest shared login", () => {
    useAuthStore.setState({ user: makeUser(1, "alice") });
    uninstall = installCrossTabAuthSync();
    const bob = makeUser(2, "bob");
    const latest = JSON.stringify({ state: { user: bob }, version: 0 });
    localStorage.setItem(AUTH_STORAGE_KEY, latest);
    window.dispatchEvent(authEvent(null));
    expect(useAuthStore.getState().user).toEqual(bob);
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBe(latest);
  });

  it("reconciles same-profile logins without persisting a delayed identity", () => {
    const alice = makeUser(1, "alice");
    useAuthStore.setState({ user: alice });
    const latest = localStorage.getItem(AUTH_STORAGE_KEY);
    const reconcile = vi.fn();
    const changed = vi.fn();
    const stop = useAuthStore.subscribe(changed);
    uninstall = installCrossTabAuthSync(reconcile);
    try {
      window.dispatchEvent(authEvent(null));
      window.dispatchEvent(authEvent(latest));
      expect(reconcile).toHaveBeenCalledTimes(2);
      expect(changed).not.toHaveBeenCalled();
      expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBe(latest);
    } finally {
      stop();
    }
  });

  it("keeps B's offline ledger through two delayed A cleanups, close and reload", async () => {
    // Two module instances share the same origin, but have independent auth and progress sessions.
    const owner = await import("@/features/guides/tarkov/model/tarkovProgressOwner");
    const alice = makeUser(1, "alice");
    useAuthStore.setState({ user: alice });
    owner.claimTarkovProgressOwner(localStorage, alice.id);
    const oldSession = owner.getTarkovProgressSession();
    const oldLedger = await import("@/features/guides/tarkov/model/tarkovTaskTree");
    oldLedger.saveQuestServerEpoch("pve", 4);
    const leaveAlice = () => owner.claimTarkovProgressOwner(localStorage, 2, alice.id);
    const unsubscribe = useAuthStore.subscribe((state, previous) => {
      owner.claimTarkovProgressOwner(localStorage, state.user?.id, previous.user?.id);
    });
    uninstall = installCrossTabAuthSync();
    try {
      vi.resetModules();
      const writer = await import("@/features/guides/tarkov/model/tarkovProgressOwner");
      const { useAuthStore: other } = await import("@/features/auth/model/authStore");
      const ledger = await import("@/features/guides/tarkov/model/tarkovTaskTree");
      expect(other.getState().user?.id).toBe(alice.id);
      writer.claimTarkovProgressOwner(localStorage, alice.id);
      ledger.saveTaskProgress("pvp", ["private-a"], []);
      other.getState().setUser(makeUser(2, "bob"));
      writer.claimTarkovProgressOwner(localStorage, 2, alice.id);
      expect(ledger.loadTaskDoneIds("pvp")).toEqual([]);
      const delayed = localStorage.getItem(AUTH_STORAGE_KEY);
      expect(useAuthStore.getState().user?.id).toBe(alice.id);
      for (const key of owner.TARKOV_PERSONAL_STORAGE_KEYS) {
        if (key !== ledger.TARKOV_TASK_DONES_STORAGE_KEY) localStorage.setItem(key, " B:" + key);
      }
      ledger.saveTaskProgress("pvp", ["offline-b"], ["started-b"]);
      ledger.saveTaskProgress("pve", ["pve-b"], []);
      ledger.saveQuestServerEpoch("pve", 7);
      localStorage.setItem(
        owner.TARKOV_GUEST_PROGRESS_KEY,
        JSON.stringify({
          [ledger.TARKOV_TASK_DONES_STORAGE_KEY]: "undecided",
        }),
      );
      const bytes = () => ({ ...localStorage });
      const before = bytes();
      expect(oldLedger.loadTabQuestEpoch("pve")).toBe(4);
      window.dispatchEvent(authEvent(delayed));
      expect(bytes()).toEqual(before);
      expect(oldSession.isCurrent()).toBe(false);
      expect(oldLedger.loadTabQuestEpoch("pve")).toBeUndefined();
      expect(ledger.loadTabQuestEpoch("pve")).toBe(7);
      expect(useAuthStore.getState().user?.id).toBe(2);
      // Replay the same captured leaving identity even if the auth store deduplicates the event.
      window.dispatchEvent(authEvent(delayed));
      expect(leaveAlice()).toBe("keep");
      expect(bytes()).toEqual(before);
      uninstall();
      uninstall = null;
      vi.resetModules();
      const reload = await import("@/features/guides/tarkov/model/tarkovProgressOwner");
      const { useAuthStore: restored } = await import("@/features/auth/model/authStore");
      const tasks = await import("@/features/guides/tarkov/model/tarkovTaskTree");
      expect(restored.getState().user?.id).toBe(2);
      expect(reload.claimTarkovProgressOwner(localStorage, restored.getState().user?.id)).toBe(
        "keep",
      );
      expect(bytes()).toEqual(before);
      expect(tasks.loadTaskDoneIds("pve")).toEqual(["pve-b"]);
      expect(tasks.loadQuestServerEpoch("pve")).toBe(7);
      expect(
        tasks.planAccountTaskHydrate({
          serverDone: ["cloud-b"],
          serverStarted: [],
          localDone: tasks.loadTaskDoneIds("pvp"),
          localStarted: tasks.loadTaskStartedIds("pvp"),
        }),
      ).toMatchObject({ done: ["cloud-b", "offline-b"], started: ["started-b"], upload: true });
    } finally {
      unsubscribe();
    }
  });

  it("ignores unrelated storage keys", () => {
    const alice = makeUser(1, "alice");
    useAuthStore.setState({ user: alice });
    const spy = vi.fn();
    const unsub = useAuthStore.subscribe(spy);
    uninstall = installCrossTabAuthSync();

    window.dispatchEvent(
      new StorageEvent("storage", {
        key: "other-key",
        newValue: "123",
        storageArea: window.localStorage,
      }),
    );
    expect(useAuthStore.getState().user?.id).toBe(1);
    expect(spy).not.toHaveBeenCalled();
    unsub();
  });
});
