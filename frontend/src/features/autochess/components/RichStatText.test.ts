/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RichStatText } from "@/features/autochess/components/RichStatText";
import { SkillDescription } from "@/features/autochess/components/SkillDescription";
import { UnitTooltipCard } from "@/features/autochess/components/UnitTooltipCard";
import { EQUIPMENT_DEFINITIONS } from "@/features/autochess/data/equipment";
import { ROGUE_ITEM_DEFINITIONS } from "@/features/autochess/data/items";
import { TRAIT_DEFINITIONS } from "@/features/autochess/data/traits";
import { UNIT_DEFINITIONS, getUnitDef } from "@/features/autochess/data/units";
import { tokenizeRichStatText } from "@/features/autochess/model/richStatTokens";
import { statInfo } from "@/features/autochess/model/statInfo";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("RichStatText & tokenizeRichStatText", () => {
  it("tokenizes LoL-style numeric stat prefixes, glyphs, and semantic colors", () => {
    const tokens = tokenizeRichStatText("造成 50% 攻击力的物理伤害");
    expect(tokens).toEqual([
      { kind: "text", text: "造成 " },
      {
        kind: "stat",
        prefix: "50%",
        term: "攻击力",
        glyph: "ad",
        color: statInfo.ad[1],
      },
      { kind: "text", text: "的" },
      {
        kind: "stat",
        prefix: "",
        term: "物理伤害",
        glyph: "physical",
        color: statInfo.ad[1],
      },
    ]);

    act(() => root.render(createElement(RichStatText, { text: "造成 50% 攻击力的物理伤害" })));
    expect(host.textContent).toBe("造成 50%攻击力的物理伤害");
    const adSpan = host.querySelector('[data-stat-glyph="ad"]') as HTMLElement;
    const physSpan = host.querySelector('[data-stat-glyph="physical"]') as HTMLElement;
    expect(adSpan).toBeTruthy();
    expect(adSpan.textContent).toBe("50%攻击力");
    expect(adSpan.style.color).toBe("rgb(251, 146, 60)");
    expect(adSpan.querySelector("svg")).toBeTruthy();
    expect(physSpan).toBeTruthy();
    expect(physSpan.textContent).toBe("物理伤害");
    expect(physSpan.style.color).toBe("rgb(251, 146, 60)");
  });

  it("handles paired resist terms and binary expressions without swallowing unrelated operators", () => {
    const dualResist = tokenizeRichStatText("+20 护甲与魔法抗性");
    expect(dualResist).toEqual([
      {
        kind: "stat",
        prefix: "+20",
        term: "护甲",
        glyph: "armor",
        color: statInfo.armor[1],
      },
      { kind: "text", text: "与" },
      {
        kind: "stat",
        prefix: "",
        term: "魔法抗性",
        glyph: "mr",
        color: statInfo.mr[1],
      },
    ]);

    const hybridFormula = tokenizeRichStatText("0.35 攻击力 + 0.85 法术强度的魔法伤害");
    expect(hybridFormula).toEqual([
      {
        kind: "stat",
        prefix: "0.35",
        term: "攻击力",
        glyph: "ad",
        color: statInfo.ad[1],
      },
      { kind: "text", text: " + " },
      {
        kind: "stat",
        prefix: "0.85",
        term: "法术强度",
        glyph: "ap",
        color: statInfo.ap[1],
      },
      { kind: "text", text: "的" },
      {
        kind: "stat",
        prefix: "",
        term: "魔法伤害",
        glyph: "magic",
        color: statInfo.mr[1],
      },
    ]);

    const parenScaling = tokenizeRichStatText("12% 最大生命值的魔法伤害（6% + 0.01% 法术强度）");
    expect(parenScaling).toEqual([
      {
        kind: "stat",
        prefix: "12%",
        term: "最大生命值",
        glyph: "maxHp",
        color: statInfo.maxHp[1],
      },
      { kind: "text", text: "的" },
      {
        kind: "stat",
        prefix: "",
        term: "魔法伤害",
        glyph: "magic",
        color: statInfo.mr[1],
      },
      { kind: "text", text: "（6% + " },
      {
        kind: "stat",
        prefix: "0.01%",
        term: "法术强度",
        glyph: "ap",
        color: statInfo.ap[1],
      },
      { kind: "text", text: "）" },
    ]);
  });

  it("preserves protected proper nouns, durations, and unit identifiers", () => {
    const protectedText =
      "HPX · 生命健康指数、PEN · 破产清算债券、钢铁烈阳护盾、飓风破甲弩、治疗无人机、治疗蜂窝、保险撤离，持续 6 秒 Lv.6";
    const tokens = tokenizeRichStatText(protectedText);
    expect(tokens).toEqual([{ kind: "text", text: protectedText }]);

    const durationTokens = tokenizeRichStatText("持续 6 秒，+25 生命值");
    expect(durationTokens).toEqual([
      { kind: "text", text: "持续 6 秒，" },
      {
        kind: "stat",
        prefix: "+25",
        term: "生命值",
        glyph: "maxHp",
        color: statInfo.maxHp[1],
      },
    ]);
  });

  it("integrates seamlessly inside SkillDescription without breaking star-tier spans", () => {
    const fangkuairen = getUnitDef("fangkuairen")!;
    act(() =>
      root.render(
        createElement(SkillDescription, {
          skill: fangkuairen.skill,
          activeStar: 2,
        }),
      ),
    );
    expect(host.textContent).toContain("325%/475%/710%");
    expect(host.querySelector('[data-star="2"]')?.getAttribute("data-star-active")).toBe("true");
    expect(host.querySelector('[data-stat-glyph="ad"]')).toBeTruthy();
    expect(host.querySelector('[data-stat-glyph="physical"]')).toBeTruthy();
    expect(host.querySelector('[data-stat-glyph="critChance"]')).toBeTruthy();

    const drone = getUnitDef("shd_hunter")!;
    act(() =>
      root.render(
        createElement(SkillDescription, {
          skill: drone.skill,
          activeStar: 1,
        }),
      ),
    );
    expect(host.querySelector('[data-stat-glyph="ap"]')).toBeTruthy();
    expect(host.querySelector('[data-stat-glyph="maxHp"]')).toBeTruthy();
    expect(host.querySelector('[data-stat-glyph="shield"]')).toBeTruthy();
  });

  it("renders UnitTooltipCard with semantic LoL colors across stats and skill descriptions", () => {
    const fangkuairen = getUnitDef("fangkuairen")!;
    act(() =>
      root.render(
        createElement(UnitTooltipCard, {
          def: fangkuairen,
          strategy: "pixel_hero",
        }),
      ),
    );
    const statLabels = [...host.querySelectorAll('[aria-label="棋子基础属性"] > span')].map(
      (cell) => ({
        text: cell.textContent ?? "",
        labelColor: (cell.querySelector("span") as HTMLElement | null)?.style.color ?? "",
      }),
    );
    expect(statLabels).toHaveLength(10);
    expect(statLabels.find((s) => s.text.includes("生命值"))?.labelColor).toBe("rgb(74, 222, 128)");
    expect(statLabels.find((s) => s.text.includes("攻击力"))?.labelColor).toBe("rgb(251, 146, 60)");
    expect(statLabels.find((s) => s.text.includes("法术强度"))?.labelColor).toBe(
      "rgb(192, 132, 252)",
    );
    expect(statLabels.find((s) => s.text.includes("护甲"))?.labelColor).toBe("rgb(245, 158, 11)");
    expect(statLabels.find((s) => s.text.includes("魔法抗性"))?.labelColor).toBe(
      "rgb(56, 189, 248)",
    );
    expect(host.querySelector('[data-stat-glyph="physical"]')).toBeTruthy();
  });

  it("has zero legacy shorthand terms in unit, equipment, trait, or item descriptions", () => {
    const shorthandRe =
      /\b(AD|AP|AS|HP|MR)\b|魔抗|双抗|物穿|法穿|双穿|攻速|暴伤|治盾|魔伤|真伤|回血|\b法强\b|攻击距离|治疗护盾/;
    const playerTexts: string[] = [
      ...UNIT_DEFINITIONS.flatMap((u) =>
        u.skill.summaryTemplate ? [u.skill.summary, u.skill.summaryTemplate] : [u.skill.summary],
      ),
      ...EQUIPMENT_DEFINITIONS.map((e) => e.description),
      ...ROGUE_ITEM_DEFINITIONS.map((i) => i.description),
      ...TRAIT_DEFINITIONS.flatMap((t) => [t.description, ...t.tiers.map((tier) => tier.summary)]),
    ];
    for (const line of playerTexts) {
      expect(line, `Found shorthand in: ${line}`).not.toMatch(shorthandRe);
    }
  });
});
