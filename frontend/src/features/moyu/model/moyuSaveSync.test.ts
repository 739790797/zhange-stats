import { describe, expect, it } from "vitest";
import {
  buildMoyuFrameSrc,
  canManualSaveMoyu,
  isMoyuAutoSavePaused,
  isMoyuConflictStatus,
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
});
