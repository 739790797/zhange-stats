/** @vitest-environment jsdom */
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodexPanel } from "@/features/autochess/components/codex/CodexPanel";
import type { CodexSection } from "@/features/autochess/model/codexModel";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function installMatchMediaStub() {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function Harness({ initialSection = "units" }: { initialSection?: CodexSection }) {
  const [section, setSection] = useState<CodexSection>(initialSection);
  return createElement(CodexPanel, {
    section,
    onChangeSection: setSection,
    friendDisplayStrategy: "pixel_hero",
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  installMatchMediaStub();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function mount(initialSection: CodexSection = "units") {
  act(() => root.render(createElement(Harness, { initialSection })));
}

function findButton(label: string): HTMLButtonElement {
  const btn = [...host.querySelectorAll("button")].find((el) => el.textContent?.includes(label));
  if (!btn) throw new Error(`Missing button containing: ${label}`);
  return btn;
}

describe("CodexPanel", () => {
  it("renders all 5 codex tabs and filters units with live star preview and trait cross-navigation", () => {
    mount("units");

    const tabs = [...host.querySelectorAll('[role="tab"]')];
    expect(tabs).toHaveLength(5);
    expect(host.textContent).toContain("匹配 62 枚棋子");

    // Filter to Mihoyo units (7 total), select Kaibao, and toggle 3-star preview
    act(() => findButton("米卫兵命座 (7)").click());
    expect(host.textContent).toContain("匹配 7 枚棋子");

    act(() => findButton("凯宝").click());
    const inspector = host.querySelector('aside[aria-label="棋子详情档案"]');
    expect(inspector?.textContent).toContain("凯宝");
    expect(inspector?.textContent).toContain("个人牌库");

    const beforeHtml = inspector?.textContent ?? "";
    const star3Radio = [...host.querySelectorAll("label, span")].find((el) =>
      el.textContent?.includes("3★ (3.2×)"),
    );
    expect(star3Radio).toBeTruthy();
    act(() => star3Radio?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(inspector?.textContent).not.toBe(beforeHtml);

    // Click trait cross-link inside Inspector -> jumps to Traits tab
    const traitNavBtn = [...(inspector?.querySelectorAll("button") ?? [])].find((btn) =>
      btn.textContent?.includes("米卫兵"),
    );
    expect(traitNavBtn).toBeTruthy();
    act(() => traitNavBtn!.click());

    const activeTab = host.querySelector('[role="tab"][aria-selected="true"]');
    expect(activeTab?.textContent).toContain("羁绊图鉴");
    expect(host.textContent).toContain("显示 20 项羁绊");
  });

  it("renders interactive 7-component crafting workbench, roguelike soul filter, and system mechanics manual", () => {
    mount("equipment");
    expect(host.textContent).toContain("显示 48 件装备");

    act(() => findButton("金铲铲").click());
    expect(host.textContent).toContain("金铲铲冠冕");
    expect(host.textContent).toContain("华尔街席位证");

    act(() => findButton("肉鸽道具").click());
    expect(host.textContent).toContain("显示 34 件道具");
    act(() => findButton("仅看阵营之魂 (8)").click());
    expect(host.textContent).toContain("显示 8 件道具");

    act(() => findButton("系统与机制").click());
    expect(host.textContent).toContain("12×5");
    expect(host.textContent).toContain("20 TPS");
    expect(host.textContent).toContain("综合积分");
    expect(host.textContent).toContain("自由市场（2 / 4 / 6）");
    expect(host.textContent).toContain("HPX · 生命健康指数");
    expect(host.textContent).toContain("PEN · 破产清算债券");

    // Cross-navigate from Mechanics growth unit chip -> Units tab
    act(() => findButton("仙人掌").click());
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
      "棋子图鉴",
    );
    expect(host.querySelector('aside[aria-label="棋子详情档案"]')?.textContent).toContain("仙人掌");
  });
});
