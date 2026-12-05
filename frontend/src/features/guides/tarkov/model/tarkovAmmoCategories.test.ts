import { describe, expect, it } from "vitest";
import {
  calibersInCategory,
  classifyCaliber,
  formatAmmoTypeLabel,
  formatCaliberLabel,
} from "./tarkovAmmoCategories";

describe("tarkovAmmoCategories", () => {
  it("formats ammo type labels with fallback and prototype-key safety", () => {
    expect(formatAmmoTypeLabel("bullet")).toBe("子弹");
    expect(formatAmmoTypeLabel("buckshot")).toBe("霰弹");
    expect(formatAmmoTypeLabel("  ")).toBe("未标注");
    expect(formatAmmoTypeLabel("custom")).toBe("custom");
    expect(formatAmmoTypeLabel("constructor")).toBe("constructor");
  });

  it("formats legacy Caliber* keys and preserves decoded labels", () => {
    expect(formatCaliberLabel("")).toBe("—");
    expect(formatCaliberLabel("Caliber5.56x45NATO")).toBe("5.56x45mm");
    expect(formatCaliberLabel("Caliber9x19PARA")).toBe("9x19mm");
    expect(formatCaliberLabel("CaliberUnknown99")).toBe("unknown99");
    expect(formatCaliberLabel("7.62x51mm")).toBe("7.62x51mm");
    expect(formatCaliberLabel("toString")).toBe("toString");
  });

  it("classifies calibers into UI families without guessing unknowns", () => {
    expect(classifyCaliber("Caliber9x19PARA")).toBe("pistol");
    expect(classifyCaliber("4.6x30mm")).toBe("pdw");
    expect(classifyCaliber("5.56x45mm")).toBe("rifle");
    expect(classifyCaliber("12/70")).toBe("shotgun");
    expect(classifyCaliber("40x46mm")).toBe("other");
    expect(classifyCaliber("constructor")).toBe("other");
    expect(calibersInCategory(["9x19mm", "5.56x45mm", "12/70", "7.62x39mm"], "rifle")).toEqual([
      "5.56x45mm",
      "7.62x39mm",
    ]);
  });
});
