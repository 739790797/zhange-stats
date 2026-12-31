import { describe, expect, it } from "vitest";
import {
  buildTraderCategoryPills,
  buildTraderSubcategoryPills,
  classifyOfferHandbook,
  computeGridMetrics,
  computeOfferFleaDeal,
  formatOfferCellPrice,
  formatOfferFullPrice,
  groupTraderOffers,
  packTraderGrid,
  resolveOfferDimensions,
  resolveOfferTint,
  type TraderGridOffer,
} from "./tarkovTraderGrid";

function makeOffer(overrides: Partial<TraderGridOffer> = {}): TraderGridOffer {
  return {
    trader_id: "5a7c2eca46aef81a7ca2145d",
    item_id: "item-1",
    name: "Test Item",
    short_name: "Test",
    icon_link: "",
    types: [],
    width: 1,
    height: 1,
    handbook_ids: [],
    background_color: "default",
    avg24h_price: null,
    last_low_price: null,
    price: 1000,
    price_known: true,
    price_rub: 1000,
    price_rub_known: true,
    currency: "RUB",
    currency_known: true,
    min_trader_level: 1,
    min_trader_level_known: true,
    buy_limit: null,
    task_unlock_id: "",
    task_unlock_name: "",
    offer_key: "",
    unknown_fields: [],
    ...overrides,
  };
}

describe("resolveOfferDimensions & resolveOfferTint", () => {
  it("keeps valid positive integer slot sizes and falls back to 1x1 for invalid values", () => {
    expect(resolveOfferDimensions({ width: 4, height: 2 })).toEqual({ width: 4, height: 2 });
    expect(resolveOfferDimensions({ width: 0, height: -3 })).toEqual({ width: 1, height: 1 });
    expect(resolveOfferDimensions({ width: 2.5, height: Number.NaN })).toEqual({
      width: 1,
      height: 1,
    });
    expect(resolveOfferDimensions({ width: undefined, height: undefined })).toEqual({
      width: 1,
      height: 1,
    });
    expect(resolveOfferDimensions({ width: 20, height: 1 })).toEqual({ width: 12, height: 1 });
  });

  it("normalizes Tarkov backgroundColor values and maps unknown ones to default", () => {
    expect(resolveOfferTint("Blue")).toBe("blue");
    expect(resolveOfferTint("tracerGreen")).toBe("green");
    expect(resolveOfferTint("tracerYellow")).toBe("yellow");
    expect(resolveOfferTint("tracerRed")).toBe("red");
    expect(resolveOfferTint("gray")).toBe("grey");
    expect(resolveOfferTint("VIOLET")).toBe("violet");
    expect(resolveOfferTint("")).toBe("default");
    expect(resolveOfferTint("unknown")).toBe("default");
  });
});

describe("flea deal comparison & price formatting", () => {
  it("compares USD/EUR offers using price_rub instead of raw currency number", () => {
    const usdOffer = makeOffer({
      price: 100,
      price_rub: 14500,
      currency: "USD",
      last_low_price: 12000,
      avg24h_price: 13000,
    });
    expect(computeOfferFleaDeal(usdOffer)).toEqual({
      fleaPriceRub: 12000,
      traderPriceRub: 14500,
      diffRub: -2500,
      cheaperThanFlea: false,
    });

    const cheapEur = makeOffer({
      price: 50,
      price_rub: 8000,
      currency: "EUR",
      last_low_price: null,
      avg24h_price: 12000,
    });
    expect(computeOfferFleaDeal(cheapEur)).toEqual({
      fleaPriceRub: 12000,
      traderPriceRub: 8000,
      diffRub: 4000,
      cheaperThanFlea: true,
    });
  });

  it("does not fabricate RUB comparison when non-RUB price_rub is unknown", () => {
    const unknownRub = makeOffer({
      price: 50,
      price_rub: 0,
      price_rub_known: false,
      currency: "USD",
      last_low_price: 20000,
    });
    expect(computeOfferFleaDeal(unknownRub)).toEqual({
      fleaPriceRub: 20000,
      traderPriceRub: null,
      diffRub: null,
      cheaperThanFlea: false,
    });
  });

  it("formats compact cell prices and full tooltip prices across currencies and unknown states", () => {
    expect(formatOfferCellPrice(makeOffer({ price: 1954, currency: "RUB" }))).toBe("1,954 ₽");
    expect(formatOfferCellPrice(makeOffer({ price: 142, currency: "USD" }))).toBe("$142");
    expect(formatOfferCellPrice(makeOffer({ price: 120, currency: "EUR" }))).toBe("€120");
    expect(formatOfferCellPrice(makeOffer({ price: 0, price_known: false }))).toBe("—");
    expect(formatOfferCellPrice(makeOffer({ price: 500, currency_known: false }))).toBe("500 ?");

    const fullUsd = formatOfferFullPrice(
      makeOffer({ price: 100, price_rub: 14500, currency: "USD" }),
    );
    expect(fullUsd.priceText).toBe("100 $");
    expect(fullUsd.rubEquivalentText).toBe("14,500 ₽");
    expect(formatOfferFullPrice(makeOffer({ price_known: false }))).toEqual({
      priceText: "—",
      rubEquivalentText: null,
    });
  });
});

describe("handbook classification, category pills, and section grouping", () => {
  it("maps weapon-mods depth-3 leaves to canonical depth-2 parents and prioritizes tactical combo over light/laser", () => {
    // Suppressor (depth-3) -> Muzzle devices (depth-2)
    const suppressor = classifyOfferHandbook([
      "5b5f731a86f774093e6cb4f9",
      "5b5f724186f77447ed5636ad",
      "5b5f71b386f774093f2ecf11",
      "5b5f71a686f77447ed5636ab",
    ]);
    expect(suppressor.rootSlug).toBe("weapon-mods");
    expect(suppressor.subLabel).toBe("枪口装置");

    // Tactical combo device (listed as child of light/laser in DB) keeps its own label
    const combo = classifyOfferHandbook([
      "5b5f737886f774093e6cb4fb",
      "5b5f736886f774094242f193",
      "5b5f71b386f774093f2ecf11",
      "5b5f71a686f77447ed5636ab",
    ]);
    expect(combo.rootSlug).toBe("weapon-mods");
    expect(combo.subLabel).toBe("战术组合设备");

    // Unknown or empty falls back to 其他
    expect(classifyOfferHandbook([]).rootSlug).toBe("other");
    expect(classifyOfferHandbook(["deadbeef"]).rootLabel).toBe("其他");
  });

  it("splits subcategories by default and merges when splitSubcategories is false", () => {
    const offers = [
      makeOffer({
        item_id: "barrel",
        handbook_ids: ["5b5f75c686f774094242f19f", "5b5f71a686f77447ed5636ab"],
      }),
      makeOffer({
        item_id: "mag",
        handbook_ids: ["5b5f754a86f774094242f19b", "5b5f71a686f77447ed5636ab"],
      }),
      makeOffer({
        item_id: "gun",
        handbook_ids: ["5b5f78fc86f77409407a7f90", "5b5f78dc86f77409407a7f8e"],
      }),
      makeOffer({ item_id: "mystery", handbook_ids: [] }),
    ];

    const split = groupTraderOffers(offers, {
      cat: "all",
      onlyDeal: false,
      splitSubcategories: true,
    });
    expect(split.map((s) => `${s.rootLabel}${s.subLabel ? ` · ${s.subLabel}` : ""}`)).toEqual([
      "武器 · 突击步枪",
      "武器零件&配件 · 弹匣",
      "武器零件&配件 · 枪管",
      "其他",
    ]);

    const merged = groupTraderOffers(offers, {
      cat: "all",
      onlyDeal: false,
      splitSubcategories: false,
    });
    expect(merged.map((s) => s.rootLabel)).toEqual(["武器", "武器零件&配件", "其他"]);
    expect(merged[1].items).toHaveLength(2);
  });

  it("builds category pills respecting onlyDeal and keeps an active 0-count pill visible", () => {
    const offers = [
      makeOffer({
        item_id: "deal-gun",
        handbook_ids: ["5b5f78fc86f77409407a7f90"],
        price_rub: 10000,
        last_low_price: 20000,
      }),
      makeOffer({
        item_id: "expensive-mod",
        handbook_ids: ["5b5f75c686f774094242f19f"],
        price_rub: 30000,
        last_low_price: 20000,
      }),
    ];

    const pills = buildTraderCategoryPills(offers, {
      onlyDeal: true,
      activeCat: "weapon-mods",
    });
    expect(pills).toEqual([
      { slug: "all", label: "全部", count: 1 },
      { slug: "guns", label: "武器", count: 1 },
      { slug: "weapon-mods", label: "武器零件&配件", count: 0 },
    ]);
  });

  it("builds subcategory pills only for selected roots with subcategories and respects activeSub/onlyDeal", () => {
    const offers = [
      makeOffer({
        item_id: "head-1",
        handbook_ids: ["5b47574386f77428ca22b330", "5b47574386f77428ca22b33f"],
        price_rub: 10000,
        last_low_price: 20000,
      }),
      makeOffer({
        item_id: "eye-1",
        handbook_ids: ["5b47574386f77428ca22b331", "5b47574386f77428ca22b33f"],
        price_rub: 30000,
        last_low_price: 20000,
      }),
      makeOffer({
        item_id: "spec-1",
        handbook_ids: ["5b47574386f77428ca22b345"],
      }),
    ];

    // Hidden for "all" and flat roots
    expect(
      buildTraderSubcategoryPills(offers, { cat: "all", onlyDeal: false, activeSub: "all" }),
    ).toEqual([]);
    expect(
      buildTraderSubcategoryPills(offers, {
        cat: "special-equipment",
        onlyDeal: false,
        activeSub: "all",
      }),
    ).toEqual([]);

    // Ordered pills with counts for gear
    expect(
      buildTraderSubcategoryPills(offers, { cat: "gear", onlyDeal: false, activeSub: "all" }),
    ).toEqual([
      { id: "all", label: "全部", count: 2 },
      { id: "5b47574386f77428ca22b330", label: "头部装备", count: 1 },
      { id: "5b47574386f77428ca22b331", label: "眼部装备", count: 1 },
    ]);

    // Respects onlyDeal and retains active 0-count subcategory pill
    expect(
      buildTraderSubcategoryPills(offers, {
        cat: "gear",
        onlyDeal: true,
        activeSub: "5b47574386f77428ca22b331",
      }),
    ).toEqual([
      { id: "all", label: "全部", count: 1 },
      { id: "5b47574386f77428ca22b330", label: "头部装备", count: 1 },
      { id: "5b47574386f77428ca22b331", label: "眼部装备", count: 0 },
    ]);
  });

  it("filters offers by sub regardless of splitSubcategories and ignores sub when cat is all", () => {
    const offers = [
      makeOffer({
        item_id: "barrel",
        handbook_ids: ["5b5f75c686f774094242f19f", "5b5f71a686f77447ed5636ab"],
      }),
      makeOffer({
        item_id: "mag",
        handbook_ids: ["5b5f754a86f774094242f19b", "5b5f71a686f77447ed5636ab"],
      }),
    ];

    const splitFiltered = groupTraderOffers(offers, {
      cat: "weapon-mods",
      sub: "5b5f75c686f774094242f19f",
      onlyDeal: false,
      splitSubcategories: true,
    });
    expect(splitFiltered).toHaveLength(1);
    expect(splitFiltered[0].items.map((x) => x.item_id)).toEqual(["barrel"]);

    const mergedFiltered = groupTraderOffers(offers, {
      cat: "weapon-mods",
      sub: "5b5f75c686f774094242f19f",
      onlyDeal: false,
      splitSubcategories: false,
    });
    expect(mergedFiltered).toHaveLength(1);
    expect(mergedFiltered[0].items.map((x) => x.item_id)).toEqual(["barrel"]);

    const allIgnored = groupTraderOffers(offers, {
      cat: "all",
      sub: "5b5f75c686f774094242f19f",
      onlyDeal: false,
      splitSubcategories: false,
    });
    expect(allIgnored[0].items).toHaveLength(2);
  });
});

describe("packTraderGrid & computeGridMetrics", () => {
  it("packs items deterministically with zero overlap, respects bounds, and clamps oversized items", () => {
    const items = [
      makeOffer({ item_id: "a", width: 5, height: 2, price_rub: 50000 }),
      makeOffer({ item_id: "b", width: 2, height: 2, price_rub: 20000 }),
      makeOffer({ item_id: "c", width: 1, height: 2, price_rub: 3000 }),
      makeOffer({ item_id: "d", width: 3, height: 1, price_rub: 9000 }),
      makeOffer({ item_id: "e", width: 1, height: 1, price_rub: 100 }),
      makeOffer({ item_id: "f", width: 1, height: 1, price_rub: 200 }),
      makeOffer({ item_id: "huge", width: 9, height: 1, price_rub: 90000 }),
    ];

    const cols = 6;
    const result = packTraderGrid(items, cols);
    const repeat = packTraderGrid([...items].reverse(), cols);
    expect(result.placed.map((p) => [p.item.item_id, p.x, p.y, p.w, p.h])).toEqual(
      repeat.placed.map((p) => [p.item.item_id, p.x, p.y, p.w, p.h]),
    );

    const occupied = new Set<string>();
    for (const p of result.placed) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.x + p.w).toBeLessThanOrEqual(cols);
      expect(p.y + p.h).toBeLessThanOrEqual(result.rows);
      for (let dy = 0; dy < p.h; dy += 1) {
        for (let dx = 0; dx < p.w; dx += 1) {
          const cell = `${p.x + dx},${p.y + dy}`;
          expect(occupied.has(cell)).toBe(false);
          occupied.add(cell);
        }
      }
    }
    const huge = result.placed.find((p) => p.item.item_id === "huge")!;
    expect(huge.w).toBe(cols);
  });

  it("computes desktop grid metrics preserving wide item aspect ratios in compact containers", () => {
    const wide = computeGridMetrics(1200, 5);
    expect(wide.cols).toBeGreaterThanOrEqual(14);
    expect(Number.isInteger(wide.cellPx)).toBe(true);

    const compact = computeGridMetrics(740, 12);
    expect(compact.cols).toBe(12);
    expect(compact.cellPx).toBe(70);
  });
});
