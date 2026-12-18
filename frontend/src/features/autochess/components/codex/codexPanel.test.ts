/** @vitest-environment jsdom */
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROGUE_ITEM_DEFINITIONS } from "@/features/autochess/data/items";
import { UNIT_DEFINITIONS, getUnitDef } from "@/features/autochess/data/units";
import { CodexPanel } from "@/features/autochess/components/codex/CodexPanel";
import styles from "@/features/autochess/components/codex/Codex.module.css";
import {
  resolvePreviewClipMeta,
  resolveUnitAnimBadgeLabel,
} from "@/features/autochess/components/codex/unitAnimPreviewMeta";
import { resolveUnitAnimAsset } from "@/features/autochess/engine/assetLoader";
import { computeUnitPreviewStats, type CodexSection } from "@/features/autochess/model/codexModel";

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
    expect(beforeHtml).toContain("倍率 240%");
    expect(inspector?.querySelector('[data-star="1"]')?.getAttribute("data-star-active")).toBe(
      "true",
    );
    expect(inspector?.querySelector('[data-star="3"]')?.getAttribute("data-star-active")).toBe(
      "false",
    );
    const star3Radio = [...host.querySelectorAll("label, span")].find((el) =>
      el.textContent?.includes("3★ (3.2×)"),
    );
    expect(star3Radio).toBeTruthy();
    act(() => star3Radio?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(inspector?.textContent).not.toBe(beforeHtml);
    expect(inspector?.textContent).toContain("倍率 520%");
    expect(inspector?.querySelector('[data-star="1"]')?.getAttribute("data-star-active")).toBe(
      "false",
    );
    expect(inspector?.querySelector('[data-star="3"]')?.getAttribute("data-star-active")).toBe(
      "true",
    );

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

  it("renders interactive 9-component crafting workbench, roguelike soul filter, and system mechanics manual", () => {
    mount("equipment");
    expect(host.textContent).toContain("显示 65 件装备");

    act(() => findButton("金铲铲").click());
    expect(host.textContent).toContain("金铲铲冠冕");
    expect(host.textContent).toContain("华尔街席位证");

    act(() => findButton("肉鸽道具").click());
    expect(host.textContent).toContain("显示 42 件道具");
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
    const squirePreview = host.querySelector('[aria-label="仙人掌 实机动作预览"]');
    expect(squirePreview).toBeTruthy();
    expect(squirePreview?.textContent).toContain("举盾坦克");
    expect(squirePreview?.textContent).toContain("光盾守护");

    // Select 武士学徒 -> shows interactive sprite animation preview inside inspector
    act(() => findButton("武士学徒").click());
    const animPreview = host.querySelector('[aria-label="武士学徒 实机动作预览"]');
    expect(animPreview).toBeTruthy();
    expect(animPreview?.textContent).toContain("16帧 · 5套动作");
    expect(animPreview?.textContent).toContain("居合斩");
    act(() => findButton("居合斩").click());
    expect(animPreview?.querySelector("canvas")).toBeTruthy();

    // Select Phase 1 archetypes: 突击无人机 (hover_drone) & 实习生 (shield)
    act(() => findButton("突击无人机").click());
    const dronePreview = host.querySelector('[aria-label="突击无人机 实机动作预览"]');
    expect(dronePreview?.textContent).toContain("悬停无人机");
    expect(dronePreview?.textContent).toContain("16帧 · 5套动作");
    expect(dronePreview?.textContent).toContain("机载机枪扫射");

    act(() => findButton("实习生").click());
    const rookiePreview = host.querySelector('[aria-label="实习生 实机动作预览"]');
    expect(rookiePreview?.textContent).toContain("举盾坦克");
    expect(rookiePreview?.textContent).toContain("防暴举盾");

    // Select Phase 2 late-game heroes: 治疗无人机, 大空头总裁, 糖子姐, KK, Boom, 救世主
    act(() => findButton("治疗无人机").click());
    const hunterPreview = host.querySelector('[aria-label="治疗无人机 实机动作预览"]');
    expect(hunterPreview?.textContent).toContain("悬停治疗");
    expect(hunterPreview?.textContent).toContain("悬停推进");
    expect(hunterPreview?.textContent).toContain("纳米修复蜂巢");

    act(() => findButton("大空头总裁").click());
    const tycoonPreview = host.querySelector('[aria-label="大空头总裁 实机动作预览"]');
    expect(tycoonPreview?.textContent).toContain("举盾坦克");
    expect(tycoonPreview?.textContent).toContain("盾卫重击");
    expect(tycoonPreview?.textContent).toContain("资本垄断矩阵");

    act(() => findButton("糖子姐").click());
    const tangPreview = host.querySelector('[aria-label="糖子姐 实机动作预览"]');
    expect(tangPreview?.textContent).toContain("治疗辅助");
    expect(tangPreview?.textContent).toContain("光之祝福大放送");

    act(() => findButton("KK").click());
    const kkPreview = host.querySelector('[aria-label="KK 实机动作预览"]');
    expect(kkPreview?.textContent).toContain("霰弹连射");
    expect(kkPreview?.textContent).toContain("全频段战术齐射");

    act(() => findButton("Boom").click());
    const boomPreview = host.querySelector('[aria-label="Boom 实机动作预览"]');
    expect(boomPreview?.textContent).toContain("施法奥爆");
    expect(boomPreview?.textContent).toContain("终焉源石大爆炸");

    act(() => findButton("救世主").click());
    const godPreview = host.querySelector('[aria-label="救世主 实机动作预览"]');
    expect(godPreview?.textContent).toContain("近战");
    expect(godPreview?.textContent).toContain("红卡全清扫荡");

    // Select representative Phase 3/4/5 units across archetypes
    for (const [unitName, badge, skillName] of [
      ["小浪", "霰弹连射", "公子双态箭雨"],
      ["近卫盾战", "举盾坦克", "弹道盾冲锋"],
      ["红眼操盘手", "近战", "加仓梭哈"],
      ["阴阳术师", "施法奥爆", "式神爆符"],
      ["白魔学徒", "治疗辅助", "救疗术"],
      ["夜袭雇佣兵", "影袭刺客", "夜视摸背"],
    ] as const) {
      act(() => findButton(unitName).click());
      const preview = host.querySelector(`[aria-label="${unitName} 实机动作预览"]`);
      expect(preview, `Missing anim preview for ${unitName}`).toBeTruthy();
      expect(preview?.textContent).toContain(badge);
      expect(preview?.textContent).toContain(skillName);
    }
  });

  it("maps Phase 2-5 archetypes and skill VFX metadata cleanly across all 62 roster units", () => {
    const turretMeta = resolvePreviewClipMeta(
      resolveUnitAnimAsset({ unitId: "mecha_turret" })!,
      "rapid_volley",
    );
    expect(turretMeta.attack).toEqual({ label: "机炮连射", vfxId: "vfx_proj_bullet" });
    expect(turretMeta.cast.vfxId).toBe("vfx_snipe_shot");

    const healerMeta = resolvePreviewClipMeta(
      resolveUnitAnimAsset({ unitId: "tangzijie" })!,
      "team_barrier",
    );
    expect(healerMeta.move.label).toBe("走位");
    expect(healerMeta.attack).toEqual({ label: "法球", vfxId: "vfx_proj_arcane" });
    expect(healerMeta.cast.vfxId).toBe("vfx_team_barrier");

    const tycoonMeta = resolvePreviewClipMeta(
      resolveUnitAnimAsset({ unitId: "market_tycoon" })!,
      "fortify_shield",
    );
    expect(tycoonMeta.move.label).toBe("顶盾推进");
    expect(tycoonMeta.attack).toEqual({ label: "盾卫重击", vfxId: "vfx_atk_slash" });
    expect(tycoonMeta.cast.vfxId).toBe("vfx_fortify_shield");

    const hunterMeta = resolvePreviewClipMeta(
      resolveUnitAnimAsset({ unitId: "shd_hunter" })!,
      "team_heal_barrier",
    );
    expect(hunterMeta.move.label).toBe("悬停推进");
    expect(hunterMeta.cast.vfxId).toBe("vfx_team_barrier");

    const shielderMeta = resolvePreviewClipMeta(
      resolveUnitAnimAsset({ unitId: "agent_shielder" })!,
      "fortify_shield",
    );
    expect(shielderMeta.move.label).toBe("顶盾推进");
    expect(shielderMeta.attack).toEqual({ label: "盾卫重击", vfxId: "vfx_atk_slash" });
    expect(shielderMeta.cast.vfxId).toBe("vfx_fortify_shield");

    const killaMeta = resolvePreviewClipMeta(
      resolveUnitAnimAsset({ unitId: "tarkov_killa" })!,
      "fortify_shield",
    );
    expect(killaMeta.move.label).toBe("冲刺");
    expect(killaMeta.attack).toEqual({ label: "挥砍", vfxId: "vfx_atk_slash" });
    expect(killaMeta.cast.vfxId).toBe("vfx_fortify_shield");

    const traderMeta = resolvePreviewClipMeta(
      resolveUnitAnimAsset({ unitId: "market_trader" })!,
      "attack_mode",
    );
    expect(traderMeta.move.label).toBe("冲刺");
    expect(traderMeta.attack).toEqual({ label: "挥砍", vfxId: "vfx_atk_slash" });
    expect(traderMeta.cast.vfxId).toBe("vfx_slash_red");

    const onmyojiMeta = resolvePreviewClipMeta(
      resolveUnitAnimAsset({ unitId: "uesugi_onmyoji" })!,
      "arcane_blast",
    );
    expect(onmyojiMeta.move.label).toBe("走位");
    expect(onmyojiMeta.attack).toEqual({ label: "法球", vfxId: "vfx_proj_arcane" });
    expect(onmyojiMeta.cast.vfxId).toBe("vfx_arcane_blast");

    const pmcMeta = resolvePreviewClipMeta(
      resolveUnitAnimAsset({ unitId: "tarkov_pmc" })!,
      "shadow_strike",
    );
    expect(pmcMeta.move.label).toBe("疾影");
    expect(pmcMeta.attack).toEqual({ label: "挥砍", vfxId: "vfx_atk_slash" });
    expect(pmcMeta.cast.vfxId).toBe("vfx_shadow_strike");

    for (const unit of UNIT_DEFINITIONS) {
      const anim = resolveUnitAnimAsset({ unitId: unit.id });
      expect(anim, `Missing unit_anim for ${unit.id}`).not.toBeNull();
      expect(resolveUnitAnimBadgeLabel(anim!)).toBeTruthy();
      const meta = resolvePreviewClipMeta(anim!, unit.skill.kind);
      expect(meta.idle.label).toBeTruthy();
      expect(meta.move.label).toBeTruthy();
      expect(meta.attack.vfxId).toBeTruthy();
      expect(meta.cast.vfxId).toBeTruthy();
    }
  });

  it("renders Fig-3 sortable unit table with inline star toggle, Fig-2 8x8 crafting matrix, and Fig-1 item cards", () => {
    mount("units");

    const table = host.querySelector('table[aria-label="棋子图鉴列表"]') as HTMLTableElement;
    expect(table).toBeTruthy();
    const getBodyRows = () => [...table.querySelectorAll("tbody tr")];
    expect(getBodyRows()).toHaveLength(UNIT_DEFINITIONS.length);

    // Default order is cost ascending -> alphabetical, with 8 ordered base stat columns:
    // 生命值, 初始法力值, 攻击力, 法术强度, 护甲, 魔抗, 攻击速度, 攻击距离
    const statSubHeaders = [...table.querySelectorAll("thead tr:nth-child(2) th")].map((th) =>
      th.textContent?.replace(/[⇅▲▼]/g, "").trim(),
    );
    expect(statSubHeaders).toEqual([
      "生命值",
      "初始法力值",
      "攻击力",
      "法术强度",
      "护甲",
      "魔抗",
      "攻击速度",
      "攻击距离",
    ]);
    const rowCosts = getBodyRows().map((tr) => {
      const text = tr.children[3]?.textContent ?? "";
      return Number.parseInt(text, 10);
    });
    for (let i = 1; i < rowCosts.length; i += 1) {
      expect(rowCosts[i]).toBeGreaterThanOrEqual(rowCosts[i - 1]);
    }
    for (const tr of getBodyRows()) {
      expect(tr.children[7]?.textContent?.trim()).toMatch(/^\d+\/\d+$/);
      expect(tr.children[12]?.textContent?.trim()).toMatch(/^\d+(?:\.\d+)?\/s$/);
      expect(tr.children[13]?.textContent?.trim()).toMatch(/^\d+(?:\.\d+)?\s*格$/);
    }

    // Inline 1★ / 2★ / 3★ toggle updates table stats and syncs Inspector
    const selectedName =
      getBodyRows().find((tr) => tr.getAttribute("aria-selected") === "true")?.children[1]
        ?.textContent ?? "";
    expect(selectedName).toBeTruthy();
    const defaultUnit = getUnitDef("gongan_rookie")!;
    const rookieRow = getBodyRows().find((tr) => tr.children[1]?.textContent?.includes("实习生"));
    const rookieStats1 = computeUnitPreviewStats(defaultUnit, 1, 0);
    expect(Number(rookieRow?.children[6]?.textContent)).toBe(rookieStats1.maxHp);
    expect(rookieRow?.children[7]?.textContent?.trim()).toBe(
      `${rookieStats1.startMana}/${rookieStats1.maxMana}`,
    );
    expect(Number(rookieRow?.children[8]?.textContent)).toBe(rookieStats1.ad);
    expect(Number(rookieRow?.children[9]?.textContent)).toBe(rookieStats1.ap);
    expect(Number(rookieRow?.children[10]?.textContent)).toBe(rookieStats1.armor);
    expect(Number(rookieRow?.children[11]?.textContent)).toBe(rookieStats1.mr);
    expect(rookieRow?.children[12]?.textContent?.trim()).toBe(`${rookieStats1.attackSpeed}/s`);
    expect(rookieRow?.children[13]?.textContent?.trim()).toBe(
      `${Number(rookieStats1.range.toFixed(2))} 格`,
    );

    const starGroup = table.querySelector('[aria-label="属性星级切换"]') as HTMLElement;
    const star2Btn = [...starGroup.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "2★",
    ) as HTMLButtonElement;
    act(() => star2Btn.click());
    expect(star2Btn.getAttribute("aria-pressed")).toBe("true");
    const rookieStats2 = computeUnitPreviewStats(defaultUnit, 2, 0);
    expect(Number(rookieRow?.children[6]?.textContent)).toBe(rookieStats2.maxHp);
    expect(Number(rookieRow?.children[8]?.textContent)).toBe(rookieStats2.ad);
    expect(Number(rookieRow?.children[9]?.textContent)).toBe(rookieStats2.ap);
    expect(host.querySelector('aside[aria-label="棋子详情档案"]')?.textContent).toContain(
      String(rookieStats2.maxHp),
    );

    // Sort cycle: asc -> desc -> none on 生命值
    const hpHeader = [...table.querySelectorAll("th")].find((th) =>
      th.textContent?.includes("生命值"),
    ) as HTMLTableCellElement;
    const hpSortBtn = hpHeader.querySelector("button") as HTMLButtonElement;
    expect(hpHeader.getAttribute("aria-sort")).toBe("none");

    act(() => hpSortBtn.click());
    expect(hpHeader.getAttribute("aria-sort")).toBe("ascending");
    const ascHps = getBodyRows().map((tr) => Number(tr.children[6]?.textContent));
    for (let i = 1; i < ascHps.length; i += 1) {
      expect(ascHps[i]).toBeGreaterThanOrEqual(ascHps[i - 1]);
    }

    act(() => hpSortBtn.click());
    expect(hpHeader.getAttribute("aria-sort")).toBe("descending");
    const descHps = getBodyRows().map((tr) => Number(tr.children[6]?.textContent));
    for (let i = 1; i < descHps.length; i += 1) {
      expect(descHps[i]).toBeLessThanOrEqual(descHps[i - 1]);
    }

    act(() => hpSortBtn.click());
    expect(hpHeader.getAttribute("aria-sort")).toBe("none");

    // Sort by 初始法力值 sorts by startMana, and sort by 攻击距离 sorts by range
    const manaHeader = [...table.querySelectorAll("th")].find((th) =>
      th.textContent?.includes("初始法力值"),
    ) as HTMLTableCellElement;
    const manaSortBtn = manaHeader.querySelector("button") as HTMLButtonElement;
    act(() => manaSortBtn.click());
    expect(manaHeader.getAttribute("aria-sort")).toBe("ascending");
    const startManas = getBodyRows().map((tr) => {
      const parts = (tr.children[7]?.textContent ?? "").split("/");
      return Number(parts[0]?.trim());
    });
    for (let i = 1; i < startManas.length; i += 1) {
      expect(startManas[i]).toBeGreaterThanOrEqual(startManas[i - 1]);
    }

    const rangeHeader = [...table.querySelectorAll("th")].find((th) =>
      th.textContent?.includes("攻击距离"),
    ) as HTMLTableCellElement;
    const rangeSortBtn = rangeHeader.querySelector("button") as HTMLButtonElement;
    act(() => rangeSortBtn.click());
    expect(rangeHeader.getAttribute("aria-sort")).toBe("ascending");
    const ranges = getBodyRows().map((tr) =>
      Number.parseFloat(tr.children[13]?.textContent ?? "0"),
    );
    for (let i = 1; i < ranges.length; i += 1) {
      expect(ranges[i]).toBeGreaterThanOrEqual(ranges[i - 1]);
    }

    // Fig-2: 8x8 standard completed equipment matrix
    act(() => findButton("装备与配方").click());
    const matrix = host.querySelector('section[aria-label="常规成装合成总表"]') as HTMLElement;
    expect(matrix).toBeTruthy();
    expect(matrix.querySelectorAll("tbody button")).toHaveLength(64);
    const ieCellBtn = matrix.querySelector(
      'button[aria-label="暴风大剑 + 拳套 = 无尽之刃"]',
    ) as HTMLButtonElement;
    expect(ieCellBtn).toBeTruthy();
    act(() => ieCellBtn.click());
    const highlightedCards = [...host.querySelectorAll(`.${styles.cardHighlighted}`)];
    expect(highlightedCards.some((card) => card.textContent?.includes("无尽之刃"))).toBe(true);

    // Fig-1: RogueItemCard cost badge & unique/stackable filters
    act(() => findButton("肉鸽道具").click());
    const pigeonCard = host.querySelector('[data-rogue-item-card="pigeon_fund"]') as HTMLElement;
    expect(pigeonCard).toBeTruthy();
    expect(pigeonCard.textContent).toContain("4 金");
    expect(pigeonCard.textContent).toContain("可叠加");
    expect(pigeonCard.textContent).toContain("利息上限 +2");

    const uniqueCount = ROGUE_ITEM_DEFINITIONS.filter((i) => i.unique).length;
    const stackableCount = ROGUE_ITEM_DEFINITIONS.filter((i) => !i.unique).length;

    act(() => findButton("仅独特").click());
    expect(host.textContent).toContain(`显示 ${uniqueCount} 件道具`);
    expect(host.querySelector('[data-rogue-item-card="soul_mihoyo"]')).toBeTruthy();
    expect(host.querySelector('[data-rogue-item-card="pigeon_fund"]')).toBeNull();

    act(() => findButton("可叠加").click());
    expect(host.textContent).toContain(`显示 ${stackableCount} 件道具`);
    expect(host.querySelector('[data-rogue-item-card="pigeon_fund"]')).toBeTruthy();
    expect(host.querySelector('[data-rogue-item-card="soul_mihoyo"]')).toBeNull();
  });
});
