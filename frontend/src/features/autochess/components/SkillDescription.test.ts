/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SkillDescription } from "@/features/autochess/components/SkillDescription";
import { UnitSummary } from "@/features/autochess/components/CrewDetail";
import { getUnitDef } from "@/features/autochess/data/units";
import type { BenchUnitInstance } from "@/features/autochess/engine/types";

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

describe("SkillDescription", () => {
  it("highlights the active star tier and dims non-active star tiers inline", () => {
    const fangkuairen = getUnitDef("fangkuairen")!;
    expect(fangkuairen).toBeTruthy();

    // At 1★: 325% active, 475% & 710% dimmed
    act(() =>
      root.render(
        createElement(SkillDescription, {
          skill: fangkuairen.skill,
          activeStar: 1,
        }),
      ),
    );
    expect(host.textContent).toContain("325%/475%/710%");
    expect(host.querySelector('[data-star="1"]')?.getAttribute("data-star-active")).toBe("true");
    expect(host.querySelector('[data-star="2"]')?.getAttribute("data-star-active")).toBe("false");
    expect(host.querySelector('[data-star="3"]')?.getAttribute("data-star-active")).toBe("false");

    // At 2★: 475% active, 325% & 710% dimmed
    act(() =>
      root.render(
        createElement(SkillDescription, {
          skill: fangkuairen.skill,
          activeStar: 2,
        }),
      ),
    );
    expect(host.querySelector('[data-star="1"]')?.getAttribute("data-star-active")).toBe("false");
    expect(host.querySelector('[data-star="2"]')?.getAttribute("data-star-active")).toBe("true");
    expect(host.querySelector('[data-star="3"]')?.getAttribute("data-star-active")).toBe("false");

    // At 3★: 710% active, 325% & 475% dimmed
    act(() =>
      root.render(
        createElement(SkillDescription, {
          skill: fangkuairen.skill,
          activeStar: 3,
        }),
      ),
    );
    expect(host.querySelector('[data-star="1"]')?.getAttribute("data-star-active")).toBe("false");
    expect(host.querySelector('[data-star="2"]')?.getAttribute("data-star-active")).toBe("false");
    expect(host.querySelector('[data-star="3"]')?.getAttribute("data-star-active")).toBe("true");
  });

  it("renders star-highlighted multi-tier skill values inside UnitSummary for bench/board/shop contexts", () => {
    const trader = getUnitDef("market_trader")!;
    expect(trader).toBeTruthy();

    const makeUnit = (star: 1 | 2 | 3): BenchUnitInstance => ({
      uid: "b1",
      unitId: "market_trader",
      star,
      equipmentIds: [],
    });

    // Without unit instance (shop card preview) defaults active star to 1★
    act(() => root.render(createElement(UnitSummary, { def: trader })));
    expect(host.textContent).toContain("30%/45%/70%");
    expect(host.querySelector('[data-star="1"]')?.getAttribute("data-star-active")).toBe("true");
    expect(host.querySelector('[data-star="2"]')?.getAttribute("data-star-active")).toBe("false");

    // 2★ unit highlights 45% and dims 30% and 70%
    act(() => root.render(createElement(UnitSummary, { def: trader, unit: makeUnit(2) })));
    expect(host.querySelector('[data-star="1"]')?.getAttribute("data-star-active")).toBe("false");
    expect(host.querySelector('[data-star="2"]')?.getAttribute("data-star-active")).toBe("true");
    expect(host.querySelector('[data-star="3"]')?.getAttribute("data-star-active")).toBe("false");
  });
});
