import { describe, expect, it } from "vitest";
import {
  AUTOCHESS_PATH,
  AUTOCHESS_PLAN_PHASES,
  AUTOCHESS_STARTER_UNITS,
  AUTOCHESS_TITLE,
  isAutochessPath,
} from "@/features/autochess/model/autochessNav";

describe("autochessNav", () => {
  it("matches the autochess route and nested subpaths only", () => {
    expect(AUTOCHESS_PATH).toBe("/autochess");
    expect(AUTOCHESS_TITLE).toBe("战鸽自走棋");
    expect(isAutochessPath("/autochess")).toBe(true);
    expect(isAutochessPath("/autochess/leaderboard")).toBe(true);
    expect(isAutochessPath("/autochess-other")).toBe(false);
    expect(isAutochessPath("/guides/tarkov")).toBe(false);
  });

  it("defines balanced starter roster across both factions and all six roles", () => {
    expect(AUTOCHESS_STARTER_UNITS).toHaveLength(12);
    const gongAn = AUTOCHESS_STARTER_UNITS.filter((unit) => unit.faction === "公安兄弟");
    const uesugi = AUTOCHESS_STARTER_UNITS.filter((unit) => unit.faction === "上杉家族");
    expect(gongAn).toHaveLength(6);
    expect(uesugi).toHaveLength(6);
    expect(gongAn.map((unit) => unit.cost)).toEqual([1, 1, 2, 3, 4, 5]);
    expect(uesugi.map((unit) => unit.cost)).toEqual([1, 1, 2, 3, 4, 5]);
    expect(new Set(gongAn.map((unit) => unit.role)).size).toBe(6);
    expect(new Set(uesugi.map((unit) => unit.role)).size).toBe(6);

    for (const unit of AUTOCHESS_STARTER_UNITS) {
      expect(unit.manaOnHit).toBe(unit.role === "坦克" || unit.role === "战士");
    }
  });

  it("keeps phase milestones ordered with M0 active", () => {
    expect(AUTOCHESS_PLAN_PHASES.map((phase) => phase.stage)).toEqual([
      "M0",
      "M1",
      "M2",
      "M3",
      "M4",
    ]);
    expect(AUTOCHESS_PLAN_PHASES[0]?.status).toBe("active");
  });
});
