/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { client } from "@/shared/api/http";
import { TRAIT_MAP } from "../data/traits";
import { getUnitDef } from "../data/units";
import { createEmptyTraitCounts } from "../engine/combat";
import { createNewRun } from "../engine/runManager";
import type { BoardUnitInstance, OpponentSnapshotPayload } from "../engine/types";
import { getUnitsForTrait } from "../model/codexModel";
import { DRAG_MIME_TYPE, encodeDragPayload, type AutochessDragPayload } from "../model/dragPayload";
import { EquipmentTooltipContent } from "./BridgeIcons";
import s from "./Bridge.module.css";
import { CrewDetail } from "./CrewDetail";
import { FleetRail } from "./FleetRail";
import { Bench, Inventory } from "./Inventory";
import { LeaderboardModal } from "./LeaderboardModal";
import { PrepBoardGrid } from "./PrepBoardGrid";
import { ShopPanel } from "./ShopPanel";
import { PostBattleRewardHubModal } from "./PostBattleRewardHubModal";
import { MapRouteOverlay } from "./MapRouteOverlay";
import { UnitTooltipCard } from "./UnitTooltipCard";
import styles from "@/features/autochess/pages/AutochessPage.module.css";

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

function createFakeDragEvent(type: string, payload?: AutochessDragPayload) {
  const store = new Map<string, string>();
  if (payload) {
    const encoded = encodeDragPayload(payload);
    store.set(DRAG_MIME_TYPE, encoded);
    store.set("text/plain", encoded);
  }
  const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & {
    clientX: number;
    clientY: number;
    dataTransfer: {
      dropEffect: string;
      effectAllowed: string;
      getData: (k: string) => string;
      setData: (k: string, v: string) => void;
    };
  };
  ev.clientX = 120;
  ev.clientY = 580;
  ev.dataTransfer = {
    dropEffect: "none",
    effectAllowed: "copyMove",
    getData: (k: string) => store.get(k) ?? "",
    setData: (k: string, v: string) => {
      store.set(k, v);
    },
  };
  return ev;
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

describe("Phase A bridge interactions", () => {
  it("shows sell gold & auto-unequip preview when dragging a unit onto bottom shop and ignores non-unit drags", () => {
    const run = createNewRun(777);
    run.board = [
      {
        uid: "u1",
        unitId: "fangkuairen",
        star: 2,
        col: 3,
        row: 3,
        equipmentIds: ["sword", "sig_fangkuairen"],
      },
    ];
    const unitPayload: AutochessDragPayload = {
      kind: "board_unit",
      uid: "u1",
      unitId: "fangkuairen",
    };
    const onSellUnit = vi.fn();
    const onDragEndPayload = vi.fn();
    const baseProps = {
      bag: createElement("div", null, "bag"),
      launch: createElement("button", { type: "button" }, "launch"),
      visible: true,
      counts: createEmptyTraitCounts(),
      run,
      disabled: false,
      mihoyoTier: 0,
      hasBoardMihoyo: false,
      freeMarketTier: 0,
      onRefresh: vi.fn(),
      onToggleLock: vi.fn(),
      onBuyXp: vi.fn(),
      onBuyUnit: vi.fn(),
      onBuyEquipment: vi.fn(),
      onPullMihoyo: vi.fn(),
      onOpenStock: vi.fn(),
      onCloseStock: vi.fn(),
      onCloseAllStocks: vi.fn(),
      onDragEndPayload,
      onSellUnit,
    };

    // Equipment drag must not activate unit sell overlay
    act(() =>
      root.render(
        createElement(ShopPanel, {
          ...baseProps,
          dragPayload: { kind: "equip", bagIndex: 0, token: "sword" },
        }),
      ),
    );
    const shopSection = host.querySelector('section[aria-label="棋子商店"]') as HTMLElement;
    expect(shopSection.dataset.sellReady).toBe("false");
    expect(shopSection.textContent).not.toContain("拖至此处出售");

    // Board unit drag activates sell preview with exact price and unequip count
    act(() =>
      root.render(
        createElement(ShopPanel, {
          ...baseProps,
          dragPayload: unitPayload,
        }),
      ),
    );
    expect(shopSection.dataset.sellReady).toBe("true");
    expect(shopSection.textContent).toContain("拖至此处出售 方块人");
    expect(shopSection.textContent).toContain("+14 金");
    expect(shopSection.textContent).toContain("将自动卸下 2 件装备退回背包");

    // Hovering & dropping onto sell overlay triggers onSellUnit and clears drag state
    const sellOverlay = shopSection.querySelector('[aria-label*="松手出售 方块人"]') as HTMLElement;
    expect(sellOverlay).toBeTruthy();

    act(() => {
      sellOverlay.dispatchEvent(createFakeDragEvent("dragover"));
    });
    expect(shopSection.dataset.sellActive).toBe("true");
    expect(shopSection.textContent).toContain("松手出售 方块人");

    act(() => {
      sellOverlay.dispatchEvent(createFakeDragEvent("drop", unitPayload));
    });
    expect(onSellUnit).toHaveBeenCalledTimes(1);
    expect(onSellUnit).toHaveBeenCalledWith("u1");
    expect(onDragEndPayload).toHaveBeenCalledTimes(1);

    // Non-prep phases render compact status label instead of overflowing long error strings
    act(() =>
      root.render(
        createElement(ShopPanel, {
          ...baseProps,
          run: { ...run, phase: "reward" },
          disabled: true,
        }),
      ),
    );
    expect(shopSection.textContent).toContain("非备战阶段");
    expect(shopSection.textContent).not.toContain("当前阶段无法购买棋子");
  });

  it("highlights 12x5 attack-range tiles when hovering ally or scouted enemy board units", () => {
    const allyFront: BoardUnitInstance = {
      uid: "ally_front",
      unitId: "mihoyo_quick_archer",
      star: 1,
      col: 5,
      row: 3,
      equipmentIds: [],
    };
    const enemyScouted: OpponentSnapshotPayload = {
      source: "pvp",
      opponentName: "侦察对手",
      roundNum: 4,
      powerRating: 1200,
      board: [
        {
          uid: "enemy_front",
          unitId: "gongan_rookie",
          star: 1,
          col: 5,
          row: 3,
          equipmentIds: [],
        },
      ],
      itemIds: [],
    };

    const gridProps = {
      targets: new Map(),
      populationFull: false,
      board: [allyFront],
      selectedUnitUid: null,
      selectedBagIndex: null,
      selectedShardIndex: null,
      dragPayload: null,
      mihoyoVersionAnswerUid: null,
      mihoyoIntelActive: false,
      scoutedOpponent: null as OpponentSnapshotPayload | null,
      onDragStartPayload: vi.fn(),
      onDragEndPayload: vi.fn(),
      onCellClick: vi.fn(),
      onDropOnCell: vi.fn(),
    };

    // Unscouted enemy: hover ally frontline quick archer (range 4.3 -> reaches buffer & enemy underlay cols 5,4)
    act(() => root.render(createElement(PrepBoardGrid, gridProps)));
    const allyArcherCell = host.querySelector('[aria-label="速射弓手 (5,3)"]') as HTMLElement;
    expect(allyArcherCell).toBeTruthy();

    act(() => {
      allyArcherCell.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(host.querySelectorAll(`.${styles.rangeHighlightCell}`).length).toBeGreaterThan(15);

    const enemyUnderlay = host.querySelectorAll(`.${styles.enemyUnderlayTile}`);
    expect(enemyUnderlay).toHaveLength(25);
    // Row 3 (index 2*5 + 0 = 10) is enemy frontline Col 5 Row 3 (dist = 3.0 <= 4.3)
    expect(enemyUnderlay[10].classList.contains(styles.rangeHighlightCell)).toBe(true);
    // Row 3 Backline Col 1 (index 14, x=11.5, dist = 7.0 > 4.3) is outside range
    expect(enemyUnderlay[14].classList.contains(styles.rangeHighlightCell)).toBe(false);

    // Scouted enemy: hovering enemy frontline melee unit highlights buffer tile & enemy range styling
    act(() =>
      root.render(
        createElement(PrepBoardGrid, {
          ...gridProps,
          mihoyoIntelActive: true,
          scoutedOpponent: enemyScouted,
        }),
      ),
    );
    const enemyCell = host.querySelector('[aria-label="敌方 实习生 (5,3)"]') as HTMLElement;
    act(() => {
      allyArcherCell.dispatchEvent(
        new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
      );
      enemyCell.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const enemyLit = host.querySelectorAll(`.${styles.enemyRangeHighlightCell}`);
    // Enemy frontline col=5 row=3 (range 1.25): self, e(5,2), e(5,4), e(4,3), buf(2,3) -> 5 cells
    expect(enemyLit).toHaveLength(5);
  });

  it("renders shop_node 10-slot shelves + merchant sprite and campfire 3 choices inside right 5x5", () => {
    const run = createNewRun(303);
    const onBuyShopNodeItem = vi.fn();
    const onChooseCampfireAction = vi.fn();
    const onPickCampfireOption = vi.fn();
    const onSkipCampfirePicker = vi.fn();

    const shopOffers = [
      { slot: 0, itemId: "late_night_ramen", cost: 4, rarity: "common" as const, purchased: false },
      {
        slot: 1,
        itemId: "voice_channel_hype",
        cost: 4,
        rarity: "common" as const,
        purchased: true,
      },
      { slot: 2, itemId: "pigeon_fund", cost: 6, rarity: "rare" as const, purchased: false },
    ];

    const baseGrid = {
      targets: new Map(),
      populationFull: false,
      board: [],
      selectedUnitUid: null,
      selectedBagIndex: null,
      selectedShardIndex: null,
      dragPayload: null,
      mihoyoVersionAnswerUid: null,
      mihoyoIntelActive: false,
      scoutedOpponent: null,
      onDragStartPayload: vi.fn(),
      onDragEndPayload: vi.fn(),
      onCellClick: vi.fn(),
      onDropOnCell: vi.fn(),
    };

    act(() =>
      root.render(
        createElement(PrepBoardGrid, {
          ...baseGrid,
          phase: "shop_node",
          gold: 10,
          shopNodeOffers: shopOffers,
          onBuyShopNodeItem,
        }),
      ),
    );
    expect(host.textContent).toContain("神秘行商");
    expect(host.querySelector('img[alt="神秘商人"]')).toBeTruthy();
    expect(host.textContent).toContain("售罄");
    const ramenBtn = host.querySelector('button[aria-label*="深夜拉面馆"]') as HTMLButtonElement;
    expect(ramenBtn).toBeTruthy();
    expect(ramenBtn.disabled).toBe(false);
    expect(ramenBtn.querySelector('img[alt="深夜拉面馆"]')).toBeTruthy();
    expect(ramenBtn.textContent?.trim()).toBe(`${shopOffers[0].cost}金`);
    act(() => ramenBtn.click());
    expect(onBuyShopNodeItem).toHaveBeenCalledWith(0);

    const soldBtn = host.querySelector('button[data-sold="true"]') as HTMLButtonElement;
    expect(soldBtn).toBeTruthy();
    expect(soldBtn.disabled).toBe(true);

    // Campfire hub -> explore_pick
    act(() =>
      root.render(
        createElement(PrepBoardGrid, {
          ...baseGrid,
          phase: "campfire",
          gold: 10,
          campfireState: { mode: "hub", healAmount: 30 },
          onChooseCampfireAction,
        }),
      ),
    );
    const restBtn = [...host.querySelectorAll("button")].find((el) =>
      el.textContent?.includes("休息"),
    );
    expect(restBtn).toBeTruthy();
    act(() => restBtn!.click());
    expect(onChooseCampfireAction).toHaveBeenCalledWith("rest");

    act(() =>
      root.render(
        createElement(PrepBoardGrid, {
          ...baseGrid,
          phase: "campfire",
          gold: 10,
          campfireState: {
            mode: "explore_pick",
            healAmount: 30,
            resolvedAction: "explore",
            optionItemIds: ["late_night_ramen", "pigeon_fund", "crit_dice"],
          },
          onPickCampfireOption,
          onSkipCampfirePicker,
        }),
      ),
    );
    const skipBtn = [...host.querySelectorAll("button")].find((el) =>
      el.textContent?.includes("跳过并离开营火"),
    );
    expect(skipBtn).toBeTruthy();
    act(() => skipBtn!.click());
    expect(onSkipCampfirePicker).toHaveBeenCalledTimes(1);
    void run;
  });

  it("renders StS2-style reward hub modal and branching map route overlay", () => {
    const run = createNewRun(505);
    const onClickEntry = vi.fn();
    const onPickOption = vi.fn();
    const onSkipAll = vi.fn();
    const onCloseEntry = vi.fn();

    const hub = {
      act: 1,
      stepInMap: 10,
      totalSteps: 10,
      nodeKind: "boss" as const,
      battleWinner: "ally" as const,
      activeEntryId: null as string | null,
      entries: [
        {
          id: "e1",
          kind: "rogue_item_choice" as const,
          title: "选择一个道具",
          subtitle: "Boss 精选三选一",
          claimed: false,
          optionItemIds: ["soul_mihoyo", "pigeon_fund", "crit_dice"],
        },
        {
          id: "e2",
          kind: "component_grant" as const,
          title: "首领战利品 · 随机基础散件 ×1",
          subtitle: "点击领取",
          claimed: false,
          componentCount: 1,
        },
      ],
    };

    act(() =>
      root.render(
        createElement(PostBattleRewardHubModal, {
          open: true,
          run,
          rewardHub: hub,
          onClickEntry,
          onCloseEntry,
          onPickOption,
          onSkipAll,
        }),
      ),
    );
    const entryBtn = document.querySelector('[aria-label*="选择一个道具"]') as HTMLButtonElement;
    expect(entryBtn).toBeTruthy();
    act(() => entryBtn.click());
    expect(onClickEntry).toHaveBeenCalledWith("e1");

    const skipBtn = document.querySelector('button[aria-label="放弃"]') as HTMLButtonElement;
    expect(skipBtn).toBeTruthy();
    act(() => skipBtn.click());
    expect(onSkipAll).toHaveBeenCalledTimes(1);

    // Open active 3-choice picker
    act(() =>
      root.render(
        createElement(PostBattleRewardHubModal, {
          open: true,
          run,
          rewardHub: { ...hub, activeEntryId: "e1" },
          onClickEntry,
          onCloseEntry,
          onPickOption,
          onSkipAll,
        }),
      ),
    );
    const soulBtn = document.querySelector(
      'button[aria-label="领取 648 大保底凭证"]',
    ) as HTMLButtonElement;
    expect(soulBtn).toBeTruthy();
    act(() => soulBtn.click());
    expect(onPickOption).toHaveBeenCalledWith("soul_mihoyo", "e1");

    // Map route overlay choice mode
    const onSelectNode = vi.fn();
    act(() =>
      root.render(
        createElement(MapRouteOverlay, {
          open: true,
          map: run.currentMap,
          mode: "choice",
          act: 1,
          onSelectNode,
        }),
      ),
    );
    const selectableBtns = [...document.querySelectorAll('button[data-selectable="true"]')];
    expect(selectableBtns.length).toBeGreaterThanOrEqual(1);
    act(() => (selectableBtns[0] as HTMLButtonElement).click());
    expect(onSelectNode).toHaveBeenCalledWith(run.currentMap.nodes[0].nextIds[0]);
  });

  it("renders shop population next to level, split locks, Agent slot 0 highlight, card trait hover, and arenaFooter system modals", () => {
    vi.useFakeTimers();
    try {
      const run = createNewRun(808);
      run.gold = 40;
      run.shop.equipment[0] = {
        slot: 0,
        equipmentId: "shd_exo_rifle",
        cost: 8,
        purchased: false,
      };
      run.shop.equipment[1] = {
        slot: 1,
        equipmentId: "sword",
        cost: 3,
        purchased: false,
      };
      const counts = createEmptyTraitCounts();
      counts.agent = 2;
      counts.mihoyo = 2;
      counts.free_market = 2;
      const firstUnit = run.shop.units[0];
      const onBuyUnit = vi.fn();
      const onToggleLock = vi.fn();
      const onToggleEquipmentLock = vi.fn();
      const onSystemPanelChange = vi.fn();

      const props = {
        bag: createElement("div", null, "bag"),
        launch: createElement("button", { type: "button" }, "launch"),
        visible: true,
        counts,
        run,
        disabled: false,
        mihoyoTier: 2,
        hasBoardMihoyo: true,
        freeMarketTier: 2,
        onRefresh: vi.fn(),
        onToggleLock,
        onToggleEquipmentLock,
        onSystemPanelChange,
        onBuyXp: vi.fn(),
        onBuyUnit,
        onBuyEquipment: vi.fn(),
        onPullMihoyo: vi.fn(),
        onOpenStock: vi.fn(),
        onCloseStock: vi.fn(),
        onCloseAllStocks: vi.fn(),
      };

      act(() => root.render(createElement(ShopPanel, props)));

      // 1. Population sits immediately between Level button and Buy XP button
      const shopBar = host.querySelector(`.${s.shopBar}`) as HTMLElement;
      const barButtons = [...shopBar.querySelectorAll("button")];
      const levelIdx = barButtons.findIndex(
        (b) => b.getAttribute("aria-label") === "查看当前等级与经验",
      );
      const popIdx = barButtons.findIndex((b) =>
        (b.getAttribute("aria-label") ?? "").includes("当前出战人口"),
      );
      const buyXpIdx = barButtons.findIndex((b) => b.textContent?.includes("买经验"));
      expect(levelIdx).toBeGreaterThanOrEqual(0);
      expect(popIdx).toBe(levelIdx + 1);
      expect(buyXpIdx).toBe(popIdx + 1);
      expect(barButtons[popIdx].textContent).toContain(`${run.board.length}/3`);

      // 2. Right aside no longer renders old .systems dock
      const aside = host.querySelector('aside[aria-label="物资与出战"]') as HTMLElement;
      expect(aside.querySelectorAll("button").length).toBeGreaterThan(0);
      expect(aside.textContent).not.toContain("双卡池");
      expect(aside.textContent).not.toContain("自由市场");

      // 3. Split locks work independently and both locked disables 刷新商店
      const equipLockBtn = [...aside.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("锁定装备"),
      ) as HTMLButtonElement;
      expect(equipLockBtn).toBeTruthy();
      act(() => equipLockBtn.click());
      expect(onToggleEquipmentLock).toHaveBeenCalledTimes(1);

      const unitLockBtn = barButtons.find((b) =>
        b.textContent?.includes("锁定棋子"),
      ) as HTMLButtonElement;
      expect(unitLockBtn).toBeTruthy();
      act(() => unitLockBtn.click());
      expect(onToggleLock).toHaveBeenCalledTimes(1);

      act(() =>
        root.render(
          createElement(ShopPanel, {
            ...props,
            run: {
              ...run,
              shop: { ...run.shop, locked: true, equipmentLocked: true },
            },
          }),
        ),
      );
      const refreshBtn = [...host.querySelectorAll(`.${s.shopBar} button`)].find((b) =>
        b.textContent?.includes("刷新商店"),
      ) as HTMLButtonElement;
      expect(refreshBtn.disabled).toBe(true);
      expect(host.textContent).toContain("已锁棋子");
      expect(host.textContent).toContain("已锁装备");

      // 4. Agent Slot 0 highlight active on shd_exo_rifle when Agent >= 2
      const agentSlotBtn = host.querySelector(
        'button[data-agent-slot="true"]',
      ) as HTMLButtonElement;
      expect(agentSlotBtn).toBeTruthy();
      expect(agentSlotBtn.textContent).toContain("特工首格专属");

      // Also test Equipment Shop Offer vertical recipe tooltip renders 9 formulas on hover
      const swordOfferBtn = [...aside.querySelectorAll(`button.${s.offer}`)].find((b) =>
        b.textContent?.includes("暴风大剑"),
      ) as HTMLButtonElement;
      expect(swordOfferBtn).toBeTruthy();
      act(() => {
        swordOfferBtn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        vi.advanceTimersByTime(250);
      });
      expect(
        document.body.querySelectorAll(`.ant-tooltip:not(.ant-tooltip-hidden) .${s.recipeRow}`),
      ).toHaveLength(9);
      act(() => {
        swordOfferBtn.dispatchEvent(
          new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
        );
        vi.advanceTimersByTime(250);
      });

      // 5. Clicking a trait span on unit card still recruits unit, and hovering shows trait tooltip
      if (firstUnit.unitId) {
        const firstCard = host.querySelector(`button.${s.card}`) as HTMLButtonElement;
        const firstTraitSpan = firstCard.querySelector(`.${s.cardTrait}`) as HTMLElement;
        expect(firstTraitSpan).toBeTruthy();
        const hoveredTraitId = firstTraitSpan.dataset.traitId!;

        act(() => {
          firstCard.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
          firstTraitSpan.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
          vi.advanceTimersByTime(250);
        });
        const traitTooltip = document.body.querySelector(
          `[data-trait-tooltip="${hoveredTraitId}"]`,
        );
        expect(traitTooltip).toBeTruthy();

        act(() => {
          firstTraitSpan.dispatchEvent(
            new MouseEvent("mouseout", { bubbles: true, relatedTarget: firstCard }),
          );
          vi.advanceTimersByTime(50);
        });
        expect(document.body.querySelector(`[data-trait-tooltip="${hoveredTraitId}"]`)).toBeNull();

        act(() => {
          firstTraitSpan.click();
        });
        expect(onBuyUnit).toHaveBeenCalledWith(firstUnit.slot);
      }

      // 6. Controlled systemPanel opens Mihoyo gacha / Free Market modals & PrepBoardGrid renders arenaFooter
      act(() =>
        root.render(
          createElement(ShopPanel, {
            ...props,
            systemPanel: "gacha",
          }),
        ),
      );
      expect(document.body.textContent).toContain("米卫兵 · 双卡池");

      act(() =>
        root.render(
          createElement(ShopPanel, {
            ...props,
            systemPanel: "market",
          }),
        ),
      );
      expect(document.body.textContent).toContain("自由市场 · 交易中心");

      act(() =>
        root.render(
          createElement(PrepBoardGrid, {
            targets: new Map(),
            populationFull: false,
            board: [],
            selectedUnitUid: null,
            selectedBagIndex: null,
            selectedShardIndex: null,
            dragPayload: null,
            mihoyoVersionAnswerUid: null,
            mihoyoIntelActive: false,
            scoutedOpponent: null,
            onDragStartPayload: vi.fn(),
            onDragEndPayload: vi.fn(),
            onCellClick: vi.fn(),
            onDropOnCell: vi.fn(),
            arenaFooter: createElement(
              "div",
              { className: styles.arenaSystemsDock, role: "region", "aria-label": "专属系统入口" },
              createElement(
                "button",
                { type: "button", onClick: () => onSystemPanelChange("gacha") },
                "双卡池",
              ),
              createElement(
                "button",
                { type: "button", onClick: () => onSystemPanelChange("market") },
                "自由市场",
              ),
            ),
          }),
        ),
      );
      const arenaStage = host.querySelector('[aria-label="备战棋盘"]') as HTMLElement;
      const dock = arenaStage.querySelector('[aria-label="专属系统入口"]') as HTMLElement;
      expect(dock).toBeTruthy();
      const gachaBtn = [...dock.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("双卡池"),
      ) as HTMLButtonElement;
      act(() => gachaBtn.click());
      expect(onSystemPanelChange).toHaveBeenCalledWith("gacha");
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders vertical equipment crafting recipes in EquipmentTooltipContent, Inventory, and CrewDetail", () => {
    vi.useFakeTimers();
    try {
      // Base component shows 9 vertical crafting recipes
      act(() =>
        root.render(
          createElement(EquipmentTooltipContent, {
            token: "sword",
            kindLabel: "散件",
          }),
        ),
      );
      expect(host.querySelectorAll(`.${s.recipeRow}`)).toHaveLength(9);
      expect(host.textContent).toContain("可合成装备配方");
      expect(host.textContent).toContain("巨人杀手");

      // Completed craftable shows 1 crafting formula
      act(() =>
        root.render(
          createElement(EquipmentTooltipContent, {
            token: "giant_slayer",
            kindLabel: "成装",
          }),
        ),
      );
      expect(host.querySelectorAll(`.${s.recipeRow}`)).toHaveLength(1);
      expect(host.textContent).toContain("合成公式");

      // Special agent gear omits recipe list
      act(() =>
        root.render(
          createElement(EquipmentTooltipContent, {
            token: "shd_exo_rifle",
            kindLabel: "特工装备",
          }),
        ),
      );
      expect(host.querySelectorAll(`.${s.recipeRow}`)).toHaveLength(0);

      // Inventory tooltip renders 9 rows on hover
      const run = createNewRun(909);
      run.equipmentBag = ["sword"];
      act(() =>
        root.render(
          createElement(Inventory, {
            run,
            strategy: "pixel_hero",
            bagIndex: null,
            shardIndex: null,
            flash: false,
            preview: { targets: new Map(), recipes: new Map() },
            drag: null,
            onDrag: vi.fn(),
            selectedUnit: null,
            onPick: vi.fn(),
            onCombine: vi.fn(),
            onShard: vi.fn(),
            onSell: vi.fn(),
            onUse: vi.fn(),
          }),
        ),
      );
      const bagSwordBtn = host.querySelector(`button.${s.stashItem}`) as HTMLButtonElement;
      expect(bagSwordBtn).toBeTruthy();
      act(() => {
        bagSwordBtn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        vi.advanceTimersByTime(250);
      });
      expect(document.body.querySelectorAll(`.ant-tooltip .${s.recipeRow}`)).toHaveLength(9);

      // CrewDetail equipped item tooltip renders formula on hover
      act(() =>
        root.render(
          createElement(CrewDetail, {
            unit: {
              uid: "u_cd",
              unitId: "fangkuairen",
              star: 1,
              equipmentIds: ["giant_slayer"],
            },
            deployed: true,
            strategy: "pixel_hero",
            canDesignate: false,
            answer: false,
            canMerge: false,
            onClose: vi.fn(),
            onSell: vi.fn(),
            onBench: vi.fn(),
            onAnswer: vi.fn(),
            onMerge: vi.fn(),
            onUnequip: vi.fn(),
          }),
        ),
      );
      const equippedBtn = host.querySelector(
        'button[aria-label*="卸下巨人杀手"]',
      ) as HTMLButtonElement;
      expect(equippedBtn).toBeTruthy();
      act(() => {
        equippedBtn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        vi.advanceTimersByTime(250);
      });
      const portalRows = document.body.querySelectorAll(
        `.ant-tooltip:not(.ant-tooltip-hidden) .${s.recipeRow}`,
      );
      expect(portalRows.length).toBeGreaterThanOrEqual(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders redesigned fixed-width 10-stat unit tooltip and full interactive trait-unit hover highlights", () => {
    vi.useFakeTimers();
    try {
      const run = createNewRun(3030);
      run.shop.units[0] = { slot: 0, unitId: "dandan", cost: 3, purchased: false };
      const counts = createEmptyTraitCounts();
      counts.gongan = 2;
      counts.guardian = 1;
      const onHoverTraits = vi.fn();

      // 1. Shop card hover opens 10-stat UnitTooltipCard with skill icon box & triggers onHoverTraits
      act(() =>
        root.render(
          createElement(ShopPanel, {
            visible: true,
            counts,
            run,
            disabled: false,
            mihoyoTier: 0,
            hasBoardMihoyo: false,
            freeMarketTier: 0,
            bag: createElement("div"),
            launch: createElement("button", { type: "button" }, "开战"),
            onHoverTraits,
            onRefresh: vi.fn(),
            onToggleLock: vi.fn(),
            onBuyXp: vi.fn(),
            onBuyUnit: vi.fn(),
            onBuyEquipment: vi.fn(),
            onPullMihoyo: vi.fn(),
            onOpenStock: vi.fn(),
            onCloseStock: vi.fn(),
            onCloseAllStocks: vi.fn(),
          }),
        ),
      );
      const shopCard = host.querySelector(`button.${s.card}`) as HTMLButtonElement;
      expect(shopCard).toBeTruthy();
      act(() => {
        shopCard.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        vi.advanceTimersByTime(250);
      });
      expect(onHoverTraits).toHaveBeenCalledWith(getUnitDef("dandan")!.factions);
      const panelTip = document.body.querySelector(
        `.ant-tooltip:not(.ant-tooltip-hidden) .${s.unitPanelTip}`,
      ) as HTMLElement;
      expect(panelTip).toBeTruthy();
      const tipText = panelTip.textContent ?? "";
      for (const label of [
        "生命值",
        "法力值",
        "攻击力",
        "法术强度",
        "护甲",
        "魔法抗性",
        "攻击速度",
        "攻击范围",
        "生命偷取",
        "全能吸血",
      ]) {
        expect(tipText).toContain(label);
      }
      expect(panelTip.querySelector('[aria-label*="技能图标"]')).toBeTruthy();
      expect(panelTip.querySelector(`.${s.unitPanelPortraitImg}`)).toBeTruthy();
      expect(tipText).not.toContain("已拥有");
      expect(tipText).not.toContain("牌库余");
      expect(tipText).not.toContain("首次上场");
      expect(tipText).not.toContain("点击购买至备战席");

      act(() => {
        shopCard.dispatchEvent(
          new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
        );
        vi.advanceTimersByTime(250);
      });

      // 2. FleetRail shows trait roster on hover, highlights active traits, and previews unfielded hovered traits
      const owned = new Set(["gongan_rookie"]);
      act(() =>
        root.render(
          createElement(FleetRail, {
            run,
            counts,
            ownedUnitIds: owned,
            hoveredTraitIds: ["gongan", "mihoyo"],
            onHoverTraits,
          }),
        ),
      );
      const gonganRow = host.querySelector('button[data-trait-id="gongan"]') as HTMLButtonElement;
      const mihoyoPreviewRow = host.querySelector(
        'button[data-trait-id="mihoyo"]',
      ) as HTMLButtonElement;
      expect(gonganRow.dataset.hoverLit).toBe("true");
      expect(mihoyoPreviewRow.dataset.hoverLit).toBe("true");
      expect(host.textContent).toContain("关联未上场羁绊");

      act(() => {
        gonganRow.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        vi.advanceTimersByTime(250);
      });
      expect(onHoverTraits).toHaveBeenCalledWith(["gongan"]);
      const gonganTip = document.body.querySelector('[data-trait-tooltip="gongan"]') as HTMLElement;
      expect(gonganTip).toBeTruthy();
      expect(gonganTip.textContent).toContain("羁绊棋子");
      expect(gonganTip.textContent).toContain(TRAIT_MAP.gongan.name);
      const rosterMembers = getUnitsForTrait("gongan");
      for (const member of rosterMembers) {
        const rosterEl = gonganTip.querySelector(
          `[data-unit-id="${member.id}"]`,
        ) as HTMLElement | null;
        expect(rosterEl).toBeTruthy();
        expect(rosterEl?.textContent).toContain(member.name);
        if (member.id === "gongan_rookie") {
          expect(rosterEl?.dataset.owned).toBe("true");
        }
      }

      // 3. PrepBoardGrid highlights sibling board units via intrinsic traits OR emblems on board hover, and via hoveredTraitIds
      const allyBoard: BoardUnitInstance[] = [
        { uid: "a_gongan", unitId: "dandan", star: 1, col: 5, row: 3, equipmentIds: [] },
        {
          uid: "a_emblem",
          unitId: "rhodes_caster",
          star: 1,
          col: 1,
          row: 3,
          equipmentIds: ["gongan_emblem"],
        },
        { uid: "a_other", unitId: "uesugi_ronin", star: 1, col: 5, row: 1, equipmentIds: [] },
      ];
      onHoverTraits.mockClear();
      act(() =>
        root.render(
          createElement(PrepBoardGrid, {
            targets: new Map(),
            populationFull: false,
            board: allyBoard,
            selectedUnitUid: null,
            selectedBagIndex: null,
            selectedShardIndex: null,
            dragPayload: null,
            mihoyoVersionAnswerUid: null,
            mihoyoIntelActive: false,
            scoutedOpponent: null,
            onHoverTraits,
            onDragStartPayload: vi.fn(),
            onDragEndPayload: vi.fn(),
            onCellClick: vi.fn(),
            onDropOnCell: vi.fn(),
          }),
        ),
      );
      const dandanCell = host.querySelector('[aria-label*=" (5,3)"]') as HTMLElement;
      const emblemAllyCell = host.querySelector('[aria-label*=" (1,3)"]') as HTMLElement;
      const unrelatedCell = host.querySelector('[aria-label*=" (5,1)"]') as HTMLElement;
      act(() => {
        dandanCell.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      expect(onHoverTraits).toHaveBeenCalledWith(["gongan", "guardian"]);
      expect(dandanCell.dataset.traitAlly).toBeUndefined();
      expect(emblemAllyCell.dataset.traitAlly).toBe("true");
      expect(unrelatedCell.dataset.traitAlly).toBeUndefined();

      act(() => {
        dandanCell.dispatchEvent(
          new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
        );
      });

      act(() => {
        root.render(
          createElement(PrepBoardGrid, {
            targets: new Map(),
            populationFull: false,
            board: allyBoard,
            selectedUnitUid: null,
            selectedBagIndex: null,
            selectedShardIndex: null,
            dragPayload: null,
            mihoyoVersionAnswerUid: null,
            mihoyoIntelActive: false,
            scoutedOpponent: null,
            hoveredTraitIds: ["gongan"],
            onHoverTraits,
            onDragStartPayload: vi.fn(),
            onDragEndPayload: vi.fn(),
            onCellClick: vi.fn(),
            onDropOnCell: vi.fn(),
          }),
        );
      });
      expect((host.querySelector('[aria-label*=" (5,3)"]') as HTMLElement).dataset.traitAlly).toBe(
        "true",
      );
      expect((host.querySelector('[aria-label*=" (1,3)"]') as HTMLElement).dataset.traitAlly).toBe(
        "true",
      );
      expect(
        (host.querySelector('[aria-label*=" (5,1)"]') as HTMLElement).dataset.traitAlly,
      ).toBeUndefined();

      // 4. Bench unit hover emits effective traits and highlights sibling trait bench units
      run.bench = [
        { uid: "b_gongan", unitId: "dandan", star: 1, equipmentIds: [] },
        { uid: "b_ally", unitId: "gongan_rookie", star: 1, equipmentIds: [] },
        { uid: "b_other", unitId: "uesugi_ronin", star: 1, equipmentIds: [] },
      ];
      onHoverTraits.mockClear();
      act(() =>
        root.render(
          createElement(Bench, {
            run,
            strategy: "pixel_hero",
            drag: null,
            onDrag: vi.fn(),
            selectedUnit: null,
            preview: { targets: new Map(), recipes: new Map() },
            hoveredTraitIds: ["gongan"],
            onHoverTraits,
            onPick: vi.fn(),
            onPlace: vi.fn(),
          }),
        ),
      );
      const benchSlot1 = host.querySelector('[aria-label*="备战席 1 "]') as HTMLElement;
      const benchSlot2 = host.querySelector('[aria-label*="备战席 2 "]') as HTMLElement;
      const benchSlot3 = host.querySelector('[aria-label*="备战席 3 "]') as HTMLElement;
      act(() => {
        benchSlot1.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        vi.advanceTimersByTime(250);
      });
      expect(onHoverTraits).toHaveBeenCalledWith(["gongan", "guardian"]);
      expect(benchSlot1.dataset.traitAlly).toBeUndefined();
      expect(benchSlot2.dataset.traitAlly).toBe("true");
      expect(benchSlot3.dataset.traitAlly).toBeUndefined();
      expect(
        document.body.querySelector(`.ant-tooltip:not(.ant-tooltip-hidden) .${s.unitPanelTip}`),
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("supports stacked and shattered items, unit-targeted consumables with iron aura floor highlight, Fig-1 reward cards, and Leaderboard v0.2 filter", async () => {
    vi.useFakeTimers();
    const httpGetSpy = vi.spyOn(client, "get");
    try {
      const run = createNewRun(9901);
      run.items = [
        { uid: "i_kb1", itemId: "keyboard_warrior_aura", consumed: false },
        { uid: "i_kb2", itemId: "keyboard_warrior_aura", consumed: false },
        {
          uid: "i_steel",
          itemId: "steel_nerve_shield",
          consumed: false,
          shattered: true,
        },
        { uid: "i_single", itemId: "focus_lens", consumed: false },
        { uid: "i_med1", itemId: "emergency_medkit", consumed: false },
        { uid: "i_med2", itemId: "emergency_medkit", consumed: false },
        { uid: "i_dice", itemId: "crit_dice", consumed: false },
        {
          uid: "i_bag",
          itemId: "quick_cash_bag",
          consumed: false,
          turnsHeld: 3,
        },
      ];

      // 1. FleetRail groups stackable passives with >=2 badge and renders shattered indicator
      act(() =>
        root.render(
          createElement(FleetRail, {
            run,
            counts: createEmptyTraitCounts(),
          }),
        ),
      );
      const kbBtn = host.querySelector(
        'button[data-item-id="keyboard_warrior_aura"]',
      ) as HTMLButtonElement;
      const singleBtn = host.querySelector(
        'button[data-item-id="focus_lens"]',
      ) as HTMLButtonElement;
      const steelBtn = host.querySelector(
        'button[data-item-id="steel_nerve_shield"]',
      ) as HTMLButtonElement;
      expect(kbBtn.querySelector(`.${s.stackBadge}`)?.textContent).toBe("×2");
      expect(singleBtn.querySelector(`.${s.stackBadge}`)).toBeNull();
      expect(steelBtn.dataset.shattered).toBe("true");
      expect(steelBtn.getAttribute("aria-label")).toContain("已碎裂");

      // 2. Inventory collapses duplicate consumables, exposes live cash bag tooltip, and emits unit-target pick/drag
      const onUse = vi.fn();
      const onPickItem = vi.fn();
      const onDrag = vi.fn();
      act(() =>
        root.render(
          createElement(Inventory, {
            run,
            strategy: "pixel_hero",
            bagIndex: null,
            shardIndex: null,
            selectedItemUid: "i_dice",
            flash: false,
            preview: { targets: new Map(), recipes: new Map() },
            drag: null,
            onDrag,
            selectedUnit: null,
            onPick: vi.fn(),
            onCombine: vi.fn(),
            onShard: vi.fn(),
            onSell: vi.fn(),
            onUse,
            onPickItem,
          }),
        ),
      );
      const medBtns = host.querySelectorAll('button[data-item-id="emergency_medkit"]');
      expect(medBtns).toHaveLength(1);
      expect(medBtns[0].querySelector(`.${s.stackBadge}`)?.textContent).toBe("×2");
      expect(medBtns[0].querySelector(`.${s.stashUseTag}`)?.textContent).toBe("用");

      const diceBtn = host.querySelector('button[data-item-id="crit_dice"]') as HTMLButtonElement;
      expect(diceBtn.querySelector(`.${s.stackBadge}`)).toBeNull();
      expect(diceBtn.dataset.selected).toBe("true");
      expect(host.textContent).toContain("选择目标友方棋子使用道具");

      act(() => diceBtn.click());
      expect(onPickItem).toHaveBeenCalledWith("i_dice", "crit_dice");
      expect(onUse).not.toHaveBeenCalled();

      act(() => {
        diceBtn.dispatchEvent(createFakeDragEvent("dragstart"));
      });
      expect(onDrag).toHaveBeenCalledWith({
        kind: "item",
        ownedUid: "i_dice",
        itemId: "crit_dice",
      });

      const bagBtn = host.querySelector(
        'button[data-item-id="quick_cash_bag"]',
      ) as HTMLButtonElement;
      act(() => {
        bagBtn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        vi.advanceTimersByTime(250);
      });
      expect(
        document.body.querySelector(".ant-tooltip:not(.ant-tooltip-hidden)")?.textContent,
      ).toContain("当前拆开可得 8 金币");

      // 3. PrepBoardGrid highlights 3x3 cells for ironDiscipline aura carrier
      const auraUnit: BoardUnitInstance = {
        uid: "u_iron",
        unitId: "gongan_rookie",
        star: 2,
        col: 3,
        row: 3,
        equipmentIds: [],
        buffs: { ironDiscipline: 1, armorPenPct: 0.2, magicPenPct: 0.2, adPct: 0.12 },
      };
      act(() =>
        root.render(
          createElement(PrepBoardGrid, {
            targets: new Map(),
            populationFull: false,
            board: [auraUnit],
            selectedUnitUid: null,
            selectedBagIndex: null,
            selectedShardIndex: null,
            selectedItemUid: "i_dice",
            dragPayload: null,
            mihoyoVersionAnswerUid: null,
            mihoyoIntelActive: false,
            scoutedOpponent: null,
            onDragStartPayload: vi.fn(),
            onDragEndPayload: vi.fn(),
            onCellClick: vi.fn(),
            onDropOnCell: vi.fn(),
          }),
        ),
      );
      expect(host.querySelectorAll('[data-iron-aura="true"]')).toHaveLength(9);

      // 4. CrewDetail & UnitTooltipCard show permanent buffs while keeping 10-span base stat grid intact
      act(() =>
        root.render(
          createElement("div", null, [
            createElement(CrewDetail, {
              key: "cd",
              unit: auraUnit,
              deployed: true,
              strategy: "pixel_hero",
              answer: false,
              canDesignate: false,
              canMerge: false,
              onClose: vi.fn(),
              onSell: vi.fn(),
              onBench: vi.fn(),
              onMerge: vi.fn(),
              onAnswer: vi.fn(),
              onUnequip: vi.fn(),
            }),
            createElement(UnitTooltipCard, {
              key: "utc",
              unit: auraUnit,
              strategy: "pixel_hero",
            }),
          ]),
        ),
      );
      expect(host.querySelectorAll('[aria-label="棋子永久强化"]')).toHaveLength(2);
      expect(host.querySelectorAll('[aria-label="棋子基础属性"] > span')).toHaveLength(10);
      expect(host.textContent).toContain("铁血防线光环");

      // 5. PostBattleRewardHubModal renders Fig-1 RogueItemCard inside reward option button
      act(() =>
        root.render(
          createElement(PostBattleRewardHubModal, {
            open: true,
            run,
            rewardHub: {
              act: 1,
              stepInMap: 10,
              totalSteps: 10,
              nodeKind: "boss",
              battleWinner: "ally",
              activeEntryId: "e1",
              entries: [
                {
                  id: "e1",
                  kind: "rogue_item_choice",
                  title: "选择一个道具",
                  subtitle: "Boss 精选三选一",
                  claimed: false,
                  optionItemIds: ["soul_mihoyo", "pigeon_fund", "crit_dice"],
                },
              ],
            },
            onClickEntry: vi.fn(),
            onCloseEntry: vi.fn(),
            onPickOption: vi.fn(),
            onSkipAll: vi.fn(),
          }),
        ),
      );
      const soulCard = document.body.querySelector(
        'button[aria-label="领取 648 大保底凭证"] [data-rogue-item-card="soul_mihoyo"]',
      );
      expect(soulCard).toBeTruthy();
      expect(soulCard?.textContent).toContain("独特");

      // 6. LeaderboardModal defaults to v0.2, renders 版本 and 日期 columns, and filters by version
      vi.useRealTimers();
      httpGetSpy.mockImplementation(async (url, config) => {
        if (url === "/autochess/leaderboard") {
          const version = (config?.params as { version?: string } | undefined)?.version ?? "v0.2";
          return {
            data: {
              version,
              available_versions: ["v0.2", "v0.1"],
              items: [
                {
                  rank: 1,
                  run_id: `run_${version}`,
                  user_id: 1,
                  display_name: "测试群友",
                  avatar_url: null,
                  score: 888,
                  round_reached: 20,
                  hp_remaining: 42,
                  cleared: true,
                  is_endless: false,
                  unit_count: 8,
                  game_version: version === "all" ? "v0.1" : version,
                  finished_at: "2026-12-18T06:00:00Z",
                },
              ],
            },
          };
        }
        throw new Error(`Unexpected GET ${url}`);
      });
      const lbHost = document.createElement("div");
      document.body.append(lbHost);
      const lbRoot = createRoot(lbHost);
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      try {
        await act(async () => {
          lbRoot.render(
            createElement(
              QueryClientProvider,
              { client: queryClient },
              createElement(LeaderboardModal, {
                open: true,
                onClose: vi.fn(),
              }),
            ),
          );
        });
        await vi.waitFor(() => {
          const modals = [...document.body.querySelectorAll(".ant-modal")];
          const found = modals.find((m) => m.textContent?.includes("测试群友"));
          expect(found).toBeTruthy();
        });
        expect(httpGetSpy).toHaveBeenCalledWith("/autochess/leaderboard", {
          params: { limit: 50, version: "v0.2" },
        });
        const lbModals = [...document.body.querySelectorAll(".ant-modal")];
        const lbModal = lbModals.find((m) =>
          m.textContent?.includes("战鸽自走棋 · 站内排行榜"),
        ) as HTMLElement;
        expect(lbModal).toBeTruthy();
        expect(lbModal.textContent).toContain("版本");
        expect(lbModal.textContent).toContain("日期");
        expect(lbModal.textContent).toContain("v0.2");
        expect(lbModal.textContent).toContain("2026-12-18");

        const versionSelect = lbModal.querySelector(
          '.ant-select[aria-label="排行榜版本筛选"], [aria-label="排行榜版本筛选"]',
        ) as HTMLElement;
        expect(versionSelect).toBeTruthy();
        const selectorBox = (versionSelect.closest(".ant-select") ?? versionSelect).querySelector(
          ".ant-select-selector",
        ) as HTMLElement;
        await act(async () => {
          selectorBox.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
          await new Promise((r) => setTimeout(r, 40));
        });
        const v01Option = [...document.body.querySelectorAll(".ant-select-item-option")].find(
          (el) => el.textContent?.trim() === "v0.1",
        ) as HTMLElement;
        expect(v01Option).toBeTruthy();
        await act(async () => {
          v01Option.click();
          await new Promise((r) => setTimeout(r, 80));
        });
        expect(httpGetSpy).toHaveBeenCalledWith("/autochess/leaderboard", {
          params: { limit: 50, version: "v0.1" },
        });
      } finally {
        act(() => lbRoot.unmount());
        lbHost.remove();
        queryClient.clear();
      }
    } finally {
      httpGetSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
