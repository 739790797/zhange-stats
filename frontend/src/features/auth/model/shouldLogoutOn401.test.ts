import { describe, expect, it, vi } from "vitest";
import {
  resetLogoutOnce,
  scheduleResetLogoutOnce,
  shouldLogoutOn401,
  takeLogoutOnce,
} from "./shouldLogoutOn401";

describe("shouldLogoutOn401", () => {
  it("does not logout on 403", () => {
    expect(
      shouldLogoutOn401({
        status: 403,
        url: "/api/settings/auth",
        hasSession: true,
      }),
    ).toBe(false);
  });

  it("does not logout on login 401", () => {
    expect(
      shouldLogoutOn401({
        status: 401,
        url: "/auth/login",
        hasSession: false,
      }),
    ).toBe(false);
  });

  it("does not logout on link-existing-account wrong password 401", () => {
    expect(
      shouldLogoutOn401({
        status: 401,
        url: "/auth/link-existing-account",
        hasSession: true,
      }),
    ).toBe(false);
    expect(
      shouldLogoutOn401({
        status: 401,
        url: "/api/auth/link-existing-account?from=modal",
        hasSession: true,
      }),
    ).toBe(false);
  });

  it("does not logout when guest hits a protected API", () => {
    expect(
      shouldLogoutOn401({
        status: 401,
        url: "/profile/me",
        hasSession: false,
      }),
    ).toBe(false);
  });

  it("logs out on /auth/me 401", () => {
    expect(
      shouldLogoutOn401({
        status: 401,
        url: "/auth/me",
        hasSession: false,
      }),
    ).toBe(true);
  });

  it("logs out when a sessioned request gets 401", () => {
    expect(
      shouldLogoutOn401({
        status: 401,
        url: "/guides/tarkov/raid-rooms",
        hasSession: true,
      }),
    ).toBe(true);
  });

  it("only takes logout once until reset", () => {
    resetLogoutOnce();
    expect(takeLogoutOnce()).toBe(true);
    expect(takeLogoutOnce()).toBe(false);
    resetLogoutOnce();
    expect(takeLogoutOnce()).toBe(true);
    resetLogoutOnce();
  });

  it("cancels scheduled reset when resetLogoutOnce is called immediately", () => {
    vi.useFakeTimers();
    try {
      resetLogoutOnce();
      expect(takeLogoutOnce()).toBe(true);
      scheduleResetLogoutOnce(500);
      resetLogoutOnce();
      // 新会话再次触发登出锁后，旧 timer 不得在 500ms 时把新锁提前解开
      expect(takeLogoutOnce()).toBe(true);
      vi.advanceTimersByTime(600);
      expect(takeLogoutOnce()).toBe(false);

      // 正常调度在到期后解锁
      scheduleResetLogoutOnce(500);
      vi.advanceTimersByTime(500);
      expect(takeLogoutOnce()).toBe(true);
    } finally {
      resetLogoutOnce();
      vi.useRealTimers();
    }
  });
});
