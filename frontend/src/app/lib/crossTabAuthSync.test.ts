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
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: AUTH_STORAGE_KEY,
        newValue: JSON.stringify({ state: { user: bob }, version: 0 }),
        storageArea: window.localStorage,
      }),
    );
    expect(useAuthStore.getState().user?.id).toBe(2);

    // Another tab logs out
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: AUTH_STORAGE_KEY,
        newValue: JSON.stringify({ state: { user: null }, version: 0 }),
        storageArea: window.localStorage,
      }),
    );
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
