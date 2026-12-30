import type { TarkovTraderOffer } from "@/features/guides/tarkov/api/guidesApi";
import { formatMoney } from "@/features/guides/tarkov/model/tarkovMoney";
import {
  TARKOV_HANDBOOK_ROOTS,
  type TarkovHandbookChild,
} from "@/features/guides/tarkov/model/tarkovItemTypes";

export type TraderGridOffer = TarkovTraderOffer & {
  width?: number;
  height?: number;
  handbook_ids?: string[];
  background_color?: string;
  price_known?: boolean;
  price_rub_known?: boolean;
  currency_known?: boolean;
  min_trader_level_known?: boolean;
  offer_key?: string;
  unknown_fields?: string[];
};

export type OfferTint =
  | "default"
  | "black"
  | "blue"
  | "violet"
  | "green"
  | "yellow"
  | "orange"
  | "red"
  | "grey";

export type OfferDimensions = {
  width: number;
  height: number;
};

export type OfferFleaDeal = {
  fleaPriceRub: number | null;
  traderPriceRub: number | null;
  diffRub: number | null;
  cheaperThanFlea: boolean;
};

export type OfferCategoryMatch = {
  rootId: string;
  rootSlug: string;
  rootLabel: string;
  rootOrder: number;
  subId: string | null;
  subLabel: string | null;
  subOrder: number;
};

export type TraderCategoryPill = {
  slug: string;
  label: string;
  count: number;
};

export type TraderSubcategoryPill = {
  id: string;
  label: string;
  count: number;
};

export type TraderGridSection<T extends TraderGridOffer = TraderGridOffer> = {
  key: string;
  rootSlug: string;
  rootLabel: string;
  subId: string | null;
  subLabel: string;
  items: T[];
};

export type PackedTraderOffer<T> = {
  item: T;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type TraderGridPackResult<T> = {
  placed: PackedTraderOffer<T>[];
  rows: number;
  cols: number;
};

export type GridMetrics = {
  cols: number;
  cellPx: number;
  gap: number;
  pad: number;
};

const MAX_ITEM_DIMENSION = 12;
const OTHER_ROOT_SLUG = "other";
const OTHER_ROOT_LABEL = "其他";
const OTHER_ROOT_ORDER = 9999;

export function traderOfferKey(row: TraderGridOffer): string {
  if (row.offer_key) return row.offer_key;
  return [
    row.item_id,
    row.min_trader_level_known === false ? "?" : row.min_trader_level,
    row.currency_known === false ? "?" : row.currency,
    row.price_known === false ? "?" : row.price,
    row.buy_limit ?? "",
    row.task_unlock_id || "",
  ].join("|");
}

export function isOfferFieldKnown(
  row: TraderGridOffer,
  flag: "price_known" | "price_rub_known" | "currency_known" | "min_trader_level_known",
  field: string,
): boolean {
  if (row[flag] === false) return false;
  if (row.unknown_fields?.includes(field)) return false;
  return true;
}

function normalizePositiveDim(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || !Number.isInteger(raw)) {
    return 1;
  }
  if (raw < 1) return 1;
  return Math.min(raw, MAX_ITEM_DIMENSION);
}

export function resolveOfferDimensions(row: {
  width?: number | null;
  height?: number | null;
}): OfferDimensions {
  return {
    width: normalizePositiveDim(row.width),
    height: normalizePositiveDim(row.height),
  };
}

export function resolveOfferTint(raw: string | null | undefined): OfferTint {
  const key = (raw || "").trim().toLowerCase();
  switch (key) {
    case "black":
      return "black";
    case "blue":
      return "blue";
    case "violet":
      return "violet";
    case "green":
    case "tracergreen":
      return "green";
    case "yellow":
    case "traceryellow":
      return "yellow";
    case "orange":
      return "orange";
    case "red":
    case "tracerred":
      return "red";
    case "grey":
    case "gray":
      return "grey";
    default:
      return "default";
  }
}

export function computeOfferFleaDeal(row: TraderGridOffer): OfferFleaDeal {
  const low =
    typeof row.last_low_price === "number" &&
    Number.isFinite(row.last_low_price) &&
    row.last_low_price > 0
      ? row.last_low_price
      : null;
  const avg =
    typeof row.avg24h_price === "number" &&
    Number.isFinite(row.avg24h_price) &&
    row.avg24h_price > 0
      ? row.avg24h_price
      : null;
  const fleaPriceRub = low ?? avg;

  let traderPriceRub: number | null = null;
  const rubKnown = isOfferFieldKnown(row, "price_rub_known", "price_rub");
  if (
    rubKnown &&
    typeof row.price_rub === "number" &&
    Number.isFinite(row.price_rub) &&
    row.price_rub >= 0
  ) {
    traderPriceRub = row.price_rub;
  } else {
    const currencyKnown = isOfferFieldKnown(row, "currency_known", "currency");
    const priceKnown = isOfferFieldKnown(row, "price_known", "price");
    if (
      currencyKnown &&
      priceKnown &&
      (row.currency || "").trim().toUpperCase() === "RUB" &&
      typeof row.price === "number" &&
      Number.isFinite(row.price) &&
      row.price >= 0
    ) {
      traderPriceRub = row.price;
    }
  }

  const diffRub =
    fleaPriceRub != null && traderPriceRub != null ? fleaPriceRub - traderPriceRub : null;
  return {
    fleaPriceRub,
    traderPriceRub,
    diffRub,
    cheaperThanFlea: diffRub != null && diffRub > 0,
  };
}

export function formatOfferCellPrice(row: TraderGridOffer): string {
  if (!isOfferFieldKnown(row, "price_known", "price")) return "—";
  if (typeof row.price !== "number" || !Number.isFinite(row.price)) return "—";
  const rounded = Math.round(row.price).toLocaleString("en-US");
  if (!isOfferFieldKnown(row, "currency_known", "currency") || !(row.currency || "").trim()) {
    return `${rounded} ?`;
  }
  const code = row.currency!.trim().toUpperCase();
  if (code === "USD") return `$${rounded}`;
  if (code === "EUR") return `€${rounded}`;
  if (code === "RUB") return `${rounded} ₽`;
  return `${rounded} ${code}`;
}

export function formatOfferFullPrice(row: TraderGridOffer): {
  priceText: string;
  rubEquivalentText: string | null;
} {
  if (!isOfferFieldKnown(row, "price_known", "price")) {
    return { priceText: "—", rubEquivalentText: null };
  }
  const currencyKnown = isOfferFieldKnown(row, "currency_known", "currency");
  const currency = currencyKnown ? (row.currency || "").trim() : "";
  const priceText = formatMoney(row.price, currency);
  const code = currency.toUpperCase();
  const rubKnown = isOfferFieldKnown(row, "price_rub_known", "price_rub");
  if (
    code &&
    code !== "RUB" &&
    rubKnown &&
    typeof row.price_rub === "number" &&
    Number.isFinite(row.price_rub) &&
    row.price_rub > 0
  ) {
    return {
      priceText,
      rubEquivalentText: formatMoney(row.price_rub, "RUB"),
    };
  }
  return { priceText, rubEquivalentText: null };
}

type CategoryLookupEntry = {
  match: OfferCategoryMatch;
  /** 0 = canonical sub, 1 = descendant of canonical sub, 2 = wrapper above sub (depth-1 in weapon-mods), 3 = root */
  tier: number;
};

type HandbookIndex = {
  byId: Map<string, CategoryLookupEntry>;
  rootMetaBySlug: Map<
    string,
    { id: string; slug: string; label: string; order: number; hasSubs: boolean }
  >;
};

const OTHER_MATCH: OfferCategoryMatch = {
  rootId: OTHER_ROOT_SLUG,
  rootSlug: OTHER_ROOT_SLUG,
  rootLabel: OTHER_ROOT_LABEL,
  rootOrder: OTHER_ROOT_ORDER,
  subId: null,
  subLabel: null,
  subOrder: 0,
};

function buildHandbookIndex(): HandbookIndex {
  const byId = new Map<string, CategoryLookupEntry>();
  const rootMetaBySlug = new Map<
    string,
    { id: string; slug: string; label: string; order: number; hasSubs: boolean }
  >();

  const registerDescendants = (
    nodes: readonly TarkovHandbookChild[] | undefined,
    canonicalMatch: OfferCategoryMatch,
  ) => {
    for (const node of nodes || []) {
      byId.set(node.id, { match: canonicalMatch, tier: 1 });
      if (node.children?.length) {
        registerDescendants(node.children, canonicalMatch);
      }
    }
  };

  for (const root of TARKOV_HANDBOOK_ROOTS) {
    const hasSubs = root.children.length > 0;
    rootMetaBySlug.set(root.slug, {
      id: root.id,
      slug: root.slug,
      label: root.label,
      order: root.order,
      hasSubs,
    });
    byId.set(root.id, {
      match: {
        rootId: root.id,
        rootSlug: root.slug,
        rootLabel: root.label,
        rootOrder: root.order,
        subId: null,
        subLabel: null,
        subOrder: 0,
      },
      tier: 3,
    });

    if (root.slug === "weapon-mods") {
      let subSeq = 0;
      for (const group of root.children) {
        const groupChildren = group.children || [];
        if (groupChildren.length > 0) {
          byId.set(group.id, {
            match: {
              rootId: root.id,
              rootSlug: root.slug,
              rootLabel: root.label,
              rootOrder: root.order,
              subId: group.id,
              subLabel: group.label,
              subOrder: subSeq * 1000,
            },
            tier: 2,
          });
          for (const sub of groupChildren) {
            const canonicalMatch: OfferCategoryMatch = {
              rootId: root.id,
              rootSlug: root.slug,
              rootLabel: root.label,
              rootOrder: root.order,
              subId: sub.id,
              subLabel: sub.label,
              subOrder: subSeq * 100 + 1,
            };
            subSeq += 1;
            byId.set(sub.id, { match: canonicalMatch, tier: 0 });
            if (sub.children?.length) {
              registerDescendants(sub.children, canonicalMatch);
            }
          }
        } else {
          const canonicalMatch: OfferCategoryMatch = {
            rootId: root.id,
            rootSlug: root.slug,
            rootLabel: root.label,
            rootOrder: root.order,
            subId: group.id,
            subLabel: group.label,
            subOrder: subSeq * 100 + 1,
          };
          subSeq += 1;
          byId.set(group.id, { match: canonicalMatch, tier: 0 });
        }
      }
    } else {
      root.children.forEach((child, idx) => {
        const canonicalMatch: OfferCategoryMatch = {
          rootId: root.id,
          rootSlug: root.slug,
          rootLabel: root.label,
          rootOrder: root.order,
          subId: child.id,
          subLabel: child.label,
          subOrder: idx,
        };
        byId.set(child.id, { match: canonicalMatch, tier: 0 });
        if (child.children?.length) {
          registerDescendants(child.children, canonicalMatch);
        }
      });
    }
  }

  return { byId, rootMetaBySlug };
}

const HANDBOOK_INDEX = buildHandbookIndex();

export function classifyOfferHandbook(
  handbookIds: readonly string[] | null | undefined,
): OfferCategoryMatch {
  if (!handbookIds?.length) return OTHER_MATCH;
  let best: CategoryLookupEntry | null = null;
  // Walk leaf-to-root (index 0 first) and keep the finest canonical match (lowest tier).
  for (const rawId of handbookIds) {
    const id = String(rawId || "").trim();
    if (!id) continue;
    const hit = HANDBOOK_INDEX.byId.get(id);
    if (!hit) continue;
    if (!best || hit.tier < best.tier) {
      best = hit;
      if (best.tier === 0) break;
    }
  }
  return best ? best.match : OTHER_MATCH;
}

export function buildTraderCategoryPills(
  offers: readonly TraderGridOffer[],
  opts: { onlyDeal: boolean; activeCat: string },
): TraderCategoryPill[] {
  const base = opts.onlyDeal
    ? offers.filter((offer) => computeOfferFleaDeal(offer).cheaperThanFlea)
    : offers;

  const counts = new Map<string, number>();
  for (const offer of base) {
    const cat = classifyOfferHandbook(offer.handbook_ids);
    counts.set(cat.rootSlug, (counts.get(cat.rootSlug) || 0) + 1);
  }

  const pills: TraderCategoryPill[] = [{ slug: "all", label: "全部", count: base.length }];
  for (const root of TARKOV_HANDBOOK_ROOTS) {
    const count = counts.get(root.slug) || 0;
    if (count > 0) {
      pills.push({ slug: root.slug, label: root.label, count });
    }
  }
  const otherCount = counts.get(OTHER_ROOT_SLUG) || 0;
  if (otherCount > 0) {
    pills.push({ slug: OTHER_ROOT_SLUG, label: OTHER_ROOT_LABEL, count: otherCount });
  }

  const active = (opts.activeCat || "all").trim();
  if (active && active !== "all" && !pills.some((pill) => pill.slug === active)) {
    const meta = HANDBOOK_INDEX.rootMetaBySlug.get(active);
    pills.push({
      slug: active,
      label: active === OTHER_ROOT_SLUG ? OTHER_ROOT_LABEL : meta?.label || active,
      count: 0,
    });
  }

  return pills;
}

export function buildTraderSubcategoryPills(
  offers: readonly TraderGridOffer[],
  opts: { cat: string; onlyDeal: boolean; activeSub: string },
): TraderSubcategoryPill[] {
  const activeCat = (opts.cat || "all").trim();
  if (!activeCat || activeCat === "all" || activeCat === OTHER_ROOT_SLUG) {
    return [];
  }
  const rootMeta = HANDBOOK_INDEX.rootMetaBySlug.get(activeCat);
  if (!rootMeta || !rootMeta.hasSubs) {
    return [];
  }

  const subCounts = new Map<string, { label: string; order: number; count: number }>();
  let totalInCat = 0;

  for (const offer of offers) {
    if (opts.onlyDeal && !computeOfferFleaDeal(offer).cheaperThanFlea) continue;
    const match = classifyOfferHandbook(offer.handbook_ids);
    if (match.rootSlug !== activeCat) continue;
    totalInCat += 1;
    const subId = match.subId || OTHER_ROOT_SLUG;
    const subLabel = match.subLabel || OTHER_ROOT_LABEL;
    const subOrder = match.subId ? match.subOrder : OTHER_ROOT_ORDER;
    const existing = subCounts.get(subId);
    if (existing) {
      existing.count += 1;
    } else {
      subCounts.set(subId, { label: subLabel, order: subOrder, count: 1 });
    }
  }

  const activeSub = (opts.activeSub || "all").trim() || "all";
  if (subCounts.size === 0 && activeSub === "all") {
    return [];
  }

  const pills: TraderSubcategoryPill[] = [{ id: "all", label: "全部", count: totalInCat }];
  const sortedSubs = [...subCounts.entries()].sort(([, a], [, b]) => {
    if (a.order !== b.order) return a.order - b.order;
    return a.label.localeCompare(b.label, "zh-CN");
  });
  for (const [id, info] of sortedSubs) {
    pills.push({ id, label: info.label, count: info.count });
  }

  if (activeSub !== "all" && !pills.some((pill) => pill.id === activeSub)) {
    const label =
      activeSub === OTHER_ROOT_SLUG
        ? OTHER_ROOT_LABEL
        : HANDBOOK_INDEX.byId.get(activeSub)?.match.subLabel || activeSub;
    pills.push({ id: activeSub, label, count: 0 });
  }

  return pills;
}

export function groupTraderOffers<T extends TraderGridOffer>(
  offers: readonly T[],
  opts: { cat: string; sub?: string; onlyDeal: boolean; splitSubcategories: boolean },
): TraderGridSection<T>[] {
  const activeCat = (opts.cat || "all").trim() || "all";
  const activeSub = activeCat !== "all" ? (opts.sub || "all").trim() || "all" : "all";
  const bucketMap = new Map<
    string,
    {
      rootSlug: string;
      rootLabel: string;
      rootOrder: number;
      subId: string | null;
      subLabel: string;
      subOrder: number;
      items: T[];
    }
  >();

  for (const offer of offers) {
    if (opts.onlyDeal && !computeOfferFleaDeal(offer).cheaperThanFlea) continue;
    const match = classifyOfferHandbook(offer.handbook_ids);
    if (activeCat !== "all" && match.rootSlug !== activeCat) continue;
    if (activeSub !== "all" && (match.subId || OTHER_ROOT_SLUG) !== activeSub) continue;

    const rootMeta = HANDBOOK_INDEX.rootMetaBySlug.get(match.rootSlug);
    const shouldSplit =
      opts.splitSubcategories && Boolean(rootMeta?.hasSubs) && match.rootSlug !== OTHER_ROOT_SLUG;

    let key: string;
    let subId: string | null;
    let subLabel: string;
    let subOrder: number;
    if (shouldSplit) {
      if (match.subId) {
        key = `${match.rootSlug}:${match.subId}`;
        subId = match.subId;
        subLabel = match.subLabel || OTHER_ROOT_LABEL;
        subOrder = match.subOrder;
      } else {
        key = `${match.rootSlug}:other`;
        subId = "other";
        subLabel = OTHER_ROOT_LABEL;
        subOrder = OTHER_ROOT_ORDER;
      }
    } else {
      key = match.rootSlug;
      subId = null;
      subLabel = "";
      subOrder = 0;
    }

    let bucket = bucketMap.get(key);
    if (!bucket) {
      bucket = {
        rootSlug: match.rootSlug,
        rootLabel: match.rootLabel,
        rootOrder: match.rootOrder,
        subId,
        subLabel,
        subOrder,
        items: [],
      };
      bucketMap.set(key, bucket);
    }
    bucket.items.push(offer);
  }

  return [...bucketMap.entries()]
    .sort(([, a], [, b]) => {
      if (a.rootOrder !== b.rootOrder) return a.rootOrder - b.rootOrder;
      if (a.subOrder !== b.subOrder) return a.subOrder - b.subOrder;
      return a.subLabel.localeCompare(b.subLabel, "zh-CN");
    })
    .map(([key, bucket]) => ({
      key,
      rootSlug: bucket.rootSlug,
      rootLabel: bucket.rootLabel,
      subId: bucket.subId,
      subLabel: bucket.subLabel,
      items: bucket.items,
    }));
}

export function packTraderGrid<T extends TraderGridOffer>(
  items: readonly T[],
  cols: number,
): TraderGridPackResult<T> {
  const safeCols = Math.max(1, Math.floor(cols));
  if (!items.length) {
    return { placed: [], rows: 1, cols: safeCols };
  }

  const enriched = items.map((item) => {
    const dims = resolveOfferDimensions(item);
    const levelKnown = isOfferFieldKnown(item, "min_trader_level_known", "min_trader_level");
    const levelValue = levelKnown ? item.min_trader_level : Number.MAX_SAFE_INTEGER;
    const rubKnown = isOfferFieldKnown(item, "price_rub_known", "price_rub");
    const priceKnown = isOfferFieldKnown(item, "price_known", "price");
    const sortPriceKnown =
      (rubKnown && typeof item.price_rub === "number" && Number.isFinite(item.price_rub)) ||
      (priceKnown && typeof item.price === "number" && Number.isFinite(item.price));
    const sortPrice =
      rubKnown && typeof item.price_rub === "number" && Number.isFinite(item.price_rub)
        ? item.price_rub
        : priceKnown && typeof item.price === "number" && Number.isFinite(item.price)
          ? item.price
          : Number.MAX_SAFE_INTEGER;
    return {
      item,
      w: Math.min(dims.width, safeCols),
      h: dims.height,
      area: dims.width * dims.height,
      levelKnown,
      levelValue,
      sortPriceKnown,
      sortPrice,
      name: item.name || item.short_name || item.item_id,
      key: traderOfferKey(item),
    };
  });

  enriched.sort((a, b) => {
    if (b.area !== a.area) return b.area - a.area;
    if (b.h !== a.h) return b.h - a.h;
    if (b.w !== a.w) return b.w - a.w;
    if (a.levelKnown !== b.levelKnown) return a.levelKnown ? -1 : 1;
    if (a.levelValue !== b.levelValue) return a.levelValue - b.levelValue;
    if (a.sortPriceKnown !== b.sortPriceKnown) return a.sortPriceKnown ? -1 : 1;
    if (a.sortPrice !== b.sortPrice) return a.sortPrice - b.sortPrice;
    const nameCmp = a.name.localeCompare(b.name, "zh-CN");
    if (nameCmp !== 0) return nameCmp;
    return a.key.localeCompare(b.key);
  });

  const occupied: boolean[][] = [];
  const ensureRows = (needed: number) => {
    while (occupied.length < needed) {
      occupied.push(new Array<boolean>(safeCols).fill(false));
    }
  };
  const fits = (x: number, y: number, w: number, h: number): boolean => {
    if (x + w > safeCols) return false;
    ensureRows(y + h);
    for (let dy = 0; dy < h; dy += 1) {
      for (let dx = 0; dx < w; dx += 1) {
        if (occupied[y + dy][x + dx]) return false;
      }
    }
    return true;
  };
  const mark = (x: number, y: number, w: number, h: number) => {
    ensureRows(y + h);
    for (let dy = 0; dy < h; dy += 1) {
      for (let dx = 0; dx < w; dx += 1) {
        occupied[y + dy][x + dx] = true;
      }
    }
  };

  const placed: PackedTraderOffer<T>[] = [];
  let maxRow = 1;

  for (const entry of enriched) {
    let found = false;
    for (let y = 0; !found; y += 1) {
      for (let x = 0; x <= safeCols - entry.w; x += 1) {
        if (fits(x, y, entry.w, entry.h)) {
          mark(x, y, entry.w, entry.h);
          placed.push({ item: entry.item, x, y, w: entry.w, h: entry.h });
          if (y + entry.h > maxRow) maxRow = y + entry.h;
          found = true;
          break;
        }
      }
    }
  }

  return { placed, rows: maxRow, cols: safeCols };
}

export function computeGridMetrics(containerWidth: number, maxItemWidth = 1): GridMetrics {
  const safeWidth = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 1024;
  const targetCell = safeWidth < 520 ? 64 : safeWidth < 820 ? 70 : 78;
  const gap = 2;
  const pad = 4;
  const baseCols = Math.max(
    5,
    Math.min(30, Math.floor((safeWidth - pad * 2 + gap) / (targetCell + gap))),
  );
  const clampedMaxItem = Math.min(MAX_ITEM_DIMENSION, Math.max(1, Math.floor(maxItemWidth || 1)));
  const cols = Math.max(baseCols, clampedMaxItem);
  const cellPx =
    cols === baseCols
      ? Math.max(60, Math.min(86, Math.floor((safeWidth - pad * 2 - (cols - 1) * gap) / cols)))
      : targetCell;

  return { cols, cellPx, gap, pad };
}
