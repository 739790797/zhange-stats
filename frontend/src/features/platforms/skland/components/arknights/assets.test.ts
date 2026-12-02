import { describe, expect, it } from "vitest";
import { gameImageSrc, portraitSources } from "./assets";

describe("Arknights image sources", () => {
  it("tries the correct elite artwork, then the base portrait", () => {
    expect(portraitSources("char_example", 2)).toEqual([
      "/api/skland/arknights/assets/portrait/char_example_2.png",
      "/api/skland/arknights/assets/portrait/char_example_1.png",
    ]);
    expect(portraitSources("char_example", null)).toEqual([
      "/api/skland/arknights/assets/portrait/char_example_1.png",
    ]);
    expect(portraitSources(null, 2)).toEqual([]);
  });

  it("encodes punctuation in IDs and leaves unknown IDs without a source", () => {
    expect(gameImageSrc("skill", "skcom_example[1]")).toBe(
      "/api/skland/arknights/assets/skill/skill_icon_skcom_example%5B1%5D.png",
    );
    expect(gameImageSrc("avatar", "char_example#1")).toBe(
      "/api/skland/arknights/assets/avatar/char_example%231.png",
    );
    expect(gameImageSrc("enemy", null)).toBeNull();
  });
});
