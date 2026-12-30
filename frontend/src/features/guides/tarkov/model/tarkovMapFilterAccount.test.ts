// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import { claimTarkovProgressOwner } from "./tarkovProgressOwner";
import {
  DEFAULT_TARKOV_MAP_VIEWER_PREFS,
  loadTarkovMapViewerPrefs,
  saveTarkovMapViewerPrefs,
  type TarkovMapViewerPrefs,
} from "./tarkovMapViewerPrefs";

const fetchMock = vi.fn();
const saveMock = vi.fn();

vi.mock("@/features/guides/tarkov/api/guidesApi", () => ({
  fetchTarkovMapFilters: (...args: unknown[]) => fetchMock(...args),
  saveTarkovMapFilters: (...args: unknown[]) => saveMock(...args),
}));

import {
  cancelAccountMapFilters,
  flushAccountMapFilters,
  getAccountMapFilterSyncState,
  pullAccountMapFilters,
  retryAccountMapFilters,
  scheduleAccountMapFilters,
  subscribeAccountMapFilterSync,
} from "./tarkovMapFilterAccount";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
}

function userOf(id: number) {
  return {
    id,
    username: `tester-${id}`,
    display_name: `Tester ${id}`,
    role: "member",
  } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>;
}

const mockUser = userOf(1);

describe("tarkovMapFilterAccount", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    fetchMock.mockReset();
    saveMock.mockReset().mockResolvedValue({});
    useAuthStore.setState({ user: mockUser });
    claimTarkovProgressOwner(localStorage, mockUser.id, null);
    cancelAccountMapFilters();
  });

  afterEach(() => {
    cancelAccountMapFilters();
    useAuthStore.setState({ user: null });
    vi.useRealTimers();
  });

  it("returns null without fetching when logged out", async () => {
    useAuthStore.setState({ user: null });
    expect(await pullAccountMapFilters(() => false)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loads saved server prefs when account has stored filters", async () => {
    fetchMock.mockResolvedValue({
      saved: true,
      prefs: { ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showLabels: false },
      updated_at: "2026-12-30T10:00:00",
    });
    const result = await pullAccountMapFilters(() => false);
    expect(result?.showLabels).toBe(false);
    expect(saveMock).not.toHaveBeenCalled();
    expect(getAccountMapFilterSyncState()).toMatchObject({
      phase: "idle",
      error: null,
      updatedAt: "2026-12-30T10:00:00",
    });
  });

  it("uploads local prefs when server has none saved and user has not edited", async () => {
    saveTarkovMapViewerPrefs({ ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showLocks: false });
    fetchMock.mockResolvedValue({ saved: false, prefs: null });
    const result = await pullAccountMapFilters(() => false);
    expect(result).toBeNull();
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock.mock.calls[0]?.[0]?.showLocks).toBe(false);
  });

  it("cancels pending debounced save when cancelAccountMapFilters is called", async () => {
    scheduleAccountMapFilters({ ...DEFAULT_TARKOV_MAP_VIEWER_PREFS });
    expect(getAccountMapFilterSyncState().phase).toBe("pending");
    cancelAccountMapFilters();
    expect(getAccountMapFilterSyncState().phase).toBe("idle");
    await vi.advanceTimersByTimeAsync(500);
    expect(saveMock).not.toHaveBeenCalled();

    scheduleAccountMapFilters({ ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showHazards: false });
    await vi.advanceTimersByTimeAsync(500);
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock.mock.calls[0]?.[0]?.showHazards).toBe(false);
    expect(getAccountMapFilterSyncState().phase).toBe("saved");
  });

  it("enforces single in-flight PUT and coalesces latest snapshot instead of out-of-order writes", async () => {
    const first = deferred<{ saved: boolean; prefs: TarkovMapViewerPrefs; updated_at: string }>();
    const second = deferred<{ saved: boolean; prefs: TarkovMapViewerPrefs; updated_at: string }>();
    saveMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const phases: string[] = [];
    const unsubscribe = subscribeAccountMapFilterSync(() => {
      phases.push(getAccountMapFilterSyncState().phase);
    });

    const p1 = { ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showLabels: false };
    const p2 = { ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showLabels: false, showLocks: false };
    const p3 = { ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showLabels: true, showHazards: false };

    scheduleAccountMapFilters(p1);
    expect(getAccountMapFilterSyncState().phase).toBe("pending");

    await vi.advanceTimersByTimeAsync(400);
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock.mock.calls[0]?.[0]?.showLabels).toBe(false);
    expect(getAccountMapFilterSyncState().phase).toBe("saving");

    // Two more edits arrive while PUT #1 is still in flight; only the latest (p3) should be sent next.
    scheduleAccountMapFilters(p2);
    await vi.advanceTimersByTimeAsync(400);
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(getAccountMapFilterSyncState().phase).toBe("saving");

    scheduleAccountMapFilters(p3);
    await vi.advanceTimersByTimeAsync(400);
    expect(saveMock).toHaveBeenCalledTimes(1);

    first.resolve({ saved: true, prefs: p1, updated_at: "2026-12-30T10:00:01" });
    await vi.advanceTimersByTimeAsync(0);

    expect(saveMock).toHaveBeenCalledTimes(2);
    expect(saveMock.mock.calls[1]?.[0]?.showLabels).toBe(true);
    expect(saveMock.mock.calls[1]?.[0]?.showHazards).toBe(false);
    expect(getAccountMapFilterSyncState().phase).toBe("saving");

    second.resolve({ saved: true, prefs: p3, updated_at: "2026-12-30T10:00:02" });
    await vi.advanceTimersByTimeAsync(0);

    expect(getAccountMapFilterSyncState()).toMatchObject({
      phase: "saved",
      error: null,
      updatedAt: "2026-12-30T10:00:02",
    });
    expect(getAccountMapFilterSyncState().lastConfirmedPrefs?.showHazards).toBe(false);

    await vi.advanceTimersByTimeAsync(2100);
    expect(getAccountMapFilterSyncState().phase).toBe("idle");
    expect(phases).toEqual(expect.arrayContaining(["pending", "saving", "saved", "idle"]));
    unsubscribe();
  });

  it("surfaces error on save failure, protects draft during offline remount pull, and succeeds on retry", async () => {
    const draft = { ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showQuests: false };
    saveTarkovMapViewerPrefs(draft);
    saveMock.mockRejectedValueOnce(new Error("offline"));

    scheduleAccountMapFilters(draft);
    await vi.advanceTimersByTimeAsync(400);
    expect(getAccountMapFilterSyncState().phase).toBe("error");
    expect(getAccountMapFilterSyncState().error).toBeTruthy();

    // Simulate remount pulling stale server state while failed draft is pending retry.
    fetchMock.mockResolvedValueOnce({
      saved: true,
      prefs: { ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showQuests: true },
      updated_at: "2026-12-30T09:00:00",
    });
    const pulled = await pullAccountMapFilters(() => false);
    expect(pulled).toBeNull();
    expect(loadTarkovMapViewerPrefs().showQuests).toBe(false);
    expect(getAccountMapFilterSyncState().phase).toBe("error");

    saveMock.mockResolvedValueOnce({
      saved: true,
      prefs: draft,
      updated_at: "2026-12-30T10:05:00",
    });
    await retryAccountMapFilters();
    expect(saveMock).toHaveBeenCalledTimes(2);
    expect(saveMock.mock.calls[1]?.[0]?.showQuests).toBe(false);
    expect(getAccountMapFilterSyncState()).toMatchObject({
      phase: "saved",
      error: null,
      updatedAt: "2026-12-30T10:05:00",
    });
  });

  it("protects local draft when pull resolves after user starts editing", async () => {
    const get = deferred<{ saved: boolean; prefs: TarkovMapViewerPrefs; updated_at: string }>();
    fetchMock.mockReturnValueOnce(get.promise);
    let edited = false;
    const pulling = pullAccountMapFilters(() => edited);

    edited = true;
    scheduleAccountMapFilters({ ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showSwitches: false });
    get.resolve({
      saved: true,
      prefs: { ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showSwitches: true },
      updated_at: "2026-12-30T10:00:00",
    });

    expect(await pulling).toBeNull();
    expect(getAccountMapFilterSyncState().phase).toBe("pending");
    await vi.advanceTimersByTimeAsync(400);
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock.mock.calls[0]?.[0]?.showSwitches).toBe(false);
  });

  it("ignores late PUT and pull responses after account switch and A -> B -> A re-login", async () => {
    const putA = deferred<{ saved: boolean; prefs: TarkovMapViewerPrefs; updated_at: string }>();
    const pullA = deferred<{ saved: boolean; prefs: TarkovMapViewerPrefs; updated_at: string }>();
    saveMock.mockReturnValueOnce(putA.promise);
    fetchMock.mockReturnValueOnce(pullA.promise);

    const pullingA = pullAccountMapFilters(() => false);
    scheduleAccountMapFilters({ ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showLabels: false });
    await vi.advanceTimersByTimeAsync(400);
    expect(saveMock).toHaveBeenCalledTimes(1);

    // Queue a second edit for account A that has not fired yet.
    scheduleAccountMapFilters({ ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showLocks: false });

    // Switch A -> B -> A
    useAuthStore.setState({ user: userOf(2) });
    claimTarkovProgressOwner(localStorage, 2, 1);
    expect(getAccountMapFilterSyncState().phase).toBe("idle");

    useAuthStore.setState({ user: userOf(1) });
    claimTarkovProgressOwner(localStorage, 1, 2);

    // Late A1 responses arrive now.
    putA.resolve({
      saved: true,
      prefs: { ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showLabels: false },
      updated_at: "2026-12-30T08:00:00",
    });
    pullA.resolve({
      saved: true,
      prefs: { ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showLabels: false },
      updated_at: "2026-12-30T08:00:00",
    });
    expect(await pullingA).toBeNull();
    await vi.advanceTimersByTimeAsync(500);

    // The queued A1 edit must NEVER have posted under the new session!
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(getAccountMapFilterSyncState().phase).toBe("idle");
    expect(getAccountMapFilterSyncState().updatedAt).toBeNull();
  });

  it("adopts dual-device update when fresh pull runs with no local draft and surfaces initial upload errors", async () => {
    fetchMock.mockResolvedValueOnce({
      saved: true,
      prefs: { ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showBtrStops: false },
      updated_at: "2026-12-30T11:00:00",
    });
    const remote = await pullAccountMapFilters(() => false);
    expect(remote?.showBtrStops).toBe(false);
    expect(getAccountMapFilterSyncState().updatedAt).toBe("2026-12-30T11:00:00");

    // Simulate !saved initial migration upload failure
    saveTarkovMapViewerPrefs({ ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showStationary: false });
    fetchMock.mockResolvedValueOnce({ saved: false, prefs: null });
    saveMock.mockRejectedValueOnce(new Error("network"));
    expect(await pullAccountMapFilters(() => false)).toBeNull();
    expect(getAccountMapFilterSyncState().phase).toBe("error");
  });

  it("flushAccountMapFilters is a no-op when logged out", async () => {
    scheduleAccountMapFilters({ ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showLabels: false });
    useAuthStore.setState({ user: null });
    await flushAccountMapFilters();
    expect(saveMock).not.toHaveBeenCalled();
    expect(getAccountMapFilterSyncState().phase).toBe("idle");
  });
});
