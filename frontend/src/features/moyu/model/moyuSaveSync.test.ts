import { describe, expect, it } from "vitest";
import {
  buildMoyuFrameSrc,
  canManualSaveMoyu,
  formatMoyuCountdownSeconds,
  getMoyuManualSaveMessage,
  isMoyuAutoSavePaused,
  isMoyuConflictStatus,
  moyuActionRevision,
  type MoyuSaveStatusState,
} from "./moyuSaveSync";

describe("moyuSaveSync", () => {
  it("builds iframe launch URLs with cache buster and expected revision or nosync flag", () => {
    expect(
      buildMoyuFrameSrc("/api/moyu/play/adarkroom/index.html?lang=zh_cn", {
        nonce: 123,
        expectedRevision: 5,
      }),
    ).toBe("/api/moyu/play/adarkroom/index.html?lang=zh_cn&_r=123&_expected_rev=5");

    expect(
      buildMoyuFrameSrc("/api/moyu/play/kittens/index.html", {
        nonce: 456,
        expectedRevision: 0,
      }),
    ).toBe("/api/moyu/play/kittens/index.html?_r=456&_expected_rev=0");

    expect(
      buildMoyuFrameSrc("/api/moyu/play/evolve/index.html?_expected_rev=3", {
        nonce: 789,
        noSync: true,
      }),
    ).toBe("/api/moyu/play/evolve/index.html?_r=789&_nosync=1");
  });

  it("disables manual save and flags paused/conflict states accurately", () => {
    expect(canManualSaveMoyu("dirty")).toBe(true);
    expect(canManualSaveMoyu("saved")).toBe(true);
    expect(canManualSaveMoyu("error")).toBe(true);

    for (const status of ["checking", "paused", "cloud_newer", "sync_error", "conflict"] as const) {
      expect(canManualSaveMoyu(status)).toBe(false);
      expect(isMoyuAutoSavePaused(status)).toBe(true);
    }

    expect(isMoyuConflictStatus("cloud_newer")).toBe(true);
    expect(isMoyuConflictStatus("conflict")).toBe(true);
    expect(isMoyuConflictStatus("paused")).toBe(false);
    expect(isMoyuConflictStatus("saved")).toBe(false);
  });

  const synced: MoyuSaveStatusState = {
    status: "saved",
    revision: 3,
    cloudRevision: 3,
    cloudExists: true,
    autoSaveEnabled: true,
    saveBytes: 30,
    updatedAt: null,
  };

  it("only resets an active save at the synced version", () => {
    expect(moyuActionRevision(synced, "reset")).toBe(3);
    expect(moyuActionRevision({ ...synced, cloudExists: false }, "reset")).toBeNull();
    expect(moyuActionRevision({ ...synced, cloudRevision: 4 }, "reset")).toBeNull();
    expect(moyuActionRevision({ ...synced, status: "saving" }, "reset")).toBeNull();
    expect(moyuActionRevision({ ...synced, autoSaveEnabled: false }, "reset")).toBeNull();
  });

  it("does not fall back to a local version or revive a reset cloud save on conflict", () => {
    const conflict = {
      ...synced,
      status: "conflict" as const,
      cloudRevision: 5,
      autoSaveEnabled: false,
    };
    expect(moyuActionRevision(conflict, "overwrite")).toBe(5);
    expect(moyuActionRevision({ ...conflict, cloudExists: false }, "overwrite")).toBeNull();
    expect(moyuActionRevision({ ...conflict, cloudRevision: undefined }, "overwrite")).toBeNull();
    expect(moyuActionRevision({ ...conflict, cloudRevision: 3 }, "overwrite")).toBeNull();
    expect(moyuActionRevision({ ...conflict, status: "paused" }, "overwrite")).toBeNull();
  });

  it("formats remaining auto-save countdown seconds cleanly", () => {
    expect(formatMoyuCountdownSeconds(null, 1000)).toBeNull();
    expect(formatMoyuCountdownSeconds(undefined, 1000)).toBeNull();
    expect(formatMoyuCountdownSeconds(61_000, 1_000)).toBe(60);
    expect(formatMoyuCountdownSeconds(12_300, 10_000)).toBe(3);
    expect(formatMoyuCountdownSeconds(9_000, 10_000)).toBe(0);
  });

  it("formats manual save feedback messages only for manual triggers", () => {
    expect(getMoyuManualSaveMessage({ status: "saved", revision: 3, trigger: "auto" })).toBeNull();
    expect(getMoyuManualSaveMessage({ status: "saved", revision: 3, trigger: "manual" })).toEqual({
      level: "success",
      text: "已保存到云端（v3）",
    });
    expect(
      getMoyuManualSaveMessage({
        status: "saved",
        revision: 3,
        trigger: "manual",
        unchanged: true,
      }),
    ).toEqual({ level: "info", text: "当前已是最新云存档（v3）" });
    expect(
      getMoyuManualSaveMessage({
        status: "empty",
        revision: 0,
        trigger: "manual",
        unchanged: true,
      }),
    ).toEqual({ level: "info", text: "当前暂无需要上传的本地进度" });
    expect(
      getMoyuManualSaveMessage({
        status: "error",
        revision: 3,
        trigger: "manual",
        message: "网络异常",
      }),
    ).toEqual({ level: "error", text: "网络异常" });
  });
});
