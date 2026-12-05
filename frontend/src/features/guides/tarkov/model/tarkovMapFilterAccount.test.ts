// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import { DEFAULT_TARKOV_MAP_VIEWER_PREFS, saveTarkovMapViewerPrefs } from "./tarkovMapViewerPrefs";

const fetchMock = vi.fn();
const saveMock = vi.fn();

vi.mock("@/features/guides/tarkov/api/guidesApi", () => ({
  fetchTarkovMapFilters: (...args: unknown[]) => fetchMock(...args),
  saveTarkovMapFilters: (...args: unknown[]) => saveMock(...args),
}));

import {
  cancelAccountMapFilters,
  pullAccountMapFilters,
  scheduleAccountMapFilters,
} from "./tarkovMapFilterAccount";

const mockUser = {
  id: 1,
  username: "tester",
  display_name: "Tester",
  role: "member",
} as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>;

describe("tarkovMapFilterAccount", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    fetchMock.mockReset();
    saveMock.mockReset().mockResolvedValue({});
    useAuthStore.setState({ user: mockUser });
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
    });
    const result = await pullAccountMapFilters(() => false);
    expect(result?.showLabels).toBe(false);
    expect(saveMock).not.toHaveBeenCalled();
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
    cancelAccountMapFilters();
    await vi.advanceTimersByTimeAsync(500);
    expect(saveMock).not.toHaveBeenCalled();

    scheduleAccountMapFilters({ ...DEFAULT_TARKOV_MAP_VIEWER_PREFS, showHazards: false });
    await vi.advanceTimersByTimeAsync(500);
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock.mock.calls[0]?.[0]?.showHazards).toBe(false);
  });
});
