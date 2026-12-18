import type {
  FreeMarketState,
  StatModifier,
  StockDefinition,
  StockId,
  StockLeverage,
  StockMarketQuote,
  StockPosition,
  StockPositionSide,
} from "@/features/autochess/engine/types";

/**
 * ============================================================================
 * 战鸽自走棋 · 全局数值平衡锚点（Gold Value Budget Standard）
 * ============================================================================
 * 1. 单体散件标尺（3g 散件）：1g ≈ 53.3 HP / 5.0 AD / 5.0 AP / 5.0% AS / 6.7 单抗
 * 2. 全队永久肉鸽道具标尺（沉没成本）：1g ≈ 30 HP / 4.5 AD / 4.5 AP / 3.0% AS / 3.0 双抗 / 2.25% 双穿
 * 3. 流动可回收资产（自由市场股票）折算率：约为全队永久道具的 35% ~ 40%，
 *    以平衡「股票本金可平仓收回 + 可杠杆放大」的流动性溢价，同时设定单项硬上限与做空保底下限。
 */
export const GOLD_VALUE_BUDGET = {
  singleUnitPerGold: {
    maxHp: 53.3,
    ad: 5.0,
    ap: 5.0,
    attackSpeedPct: 0.05,
    singleResist: 6.67,
  },
  permanentTeamPerGold: {
    maxHp: 30,
    ad: 4.5,
    ap: 4.5,
    attackSpeedPct: 0.03,
    dualResist: 3.0,
    dualPenPct: 0.0225,
  },
  /** Free Market stock stat yield per 1g effective notional (shares * currentPrice). */
  stockNotionalPerGold: {
    maxHp: 12,
    dualResist: 1.0,
    ad: 1.2,
    ap: 1.4,
    attackSpeedPct: 0.01,
    dualPenPct: 0.007,
    /** When net shorting Penetration below 0, excess negative pen converts to team damage dealt penalty. */
    shortPenDamagePenaltyPerGold: 0.004,
  },
  /** Hard team-wide clamps preventing endless overflow or zero-stat softlocks. */
  stockTeamStatCaps: {
    maxHpPos: 1800,
    maxHpNeg: -1200,
    dualResistPos: 90,
    dualResistNeg: -45,
    adPos: 120,
    adNeg: -90,
    apPos: 140,
    apNeg: -100,
    attackSpeedPos: 1.0,
    attackSpeedNeg: -0.45,
    dualPenPos: 0.6,
    shortPenDamagePenaltyMin: -0.35,
  },
  /** Settlement damage normalization range mapping battle damage -> [minChangePct, maxChangePct]. */
  settlementDamageMin: 4,
  settlementDamageMax: 22,
  /** Maintenance equity ratio: position is liquidated if equity <= margin * 0.10. */
  liquidationEquityRatio: 0.1,
} as const;

export const FREE_MARKET_MARGIN_PRESETS: readonly number[] = [5, 10, 20] as const;

export const STOCK_IDS: readonly StockId[] = [
  "stock_hp",
  "stock_resist",
  "stock_ad",
  "stock_ap",
  "stock_as",
  "stock_pen",
] as const;

export const STOCK_DEFINITIONS: readonly StockDefinition[] = [
  {
    id: "stock_hp",
    code: "HPX",
    name: "生命健康指数",
    statLabel: "最大生命值",
    tierLabel: "蓝筹稳健",
    initialPrice: 10,
    minPrice: 5,
    maxPrice: 25,
    minChangePct: 0.04,
    maxChangePct: 0.12,
    statPerGoldLabel: "每 1g 市值 ±12 全队最大生命值（上限 +1800）",
  },
  {
    id: "stock_resist",
    code: "DEF",
    name: "防务公债 ETF",
    statLabel: "护甲与魔法抗性",
    tierLabel: "蓝筹稳健",
    initialPrice: 10,
    minPrice: 5,
    maxPrice: 25,
    minChangePct: 0.04,
    maxChangePct: 0.12,
    statPerGoldLabel: "每 1g 市值 ±1.0 全队护甲与魔法抗性（上限 +90 / 下限 -45）",
  },
  {
    id: "stock_ad",
    code: "ATK",
    name: "重工军火期货",
    statLabel: "攻击力",
    tierLabel: "主力波段",
    initialPrice: 10,
    minPrice: 4,
    maxPrice: 30,
    minChangePct: 0.06,
    maxChangePct: 0.16,
    statPerGoldLabel: "每 1g 市值 ±1.2 全队攻击力（上限 +120）",
  },
  {
    id: "stock_ap",
    code: "ARC",
    name: "算力科技股",
    statLabel: "法术强度",
    tierLabel: "主力波段",
    initialPrice: 10,
    minPrice: 4,
    maxPrice: 30,
    minChangePct: 0.06,
    maxChangePct: 0.16,
    statPerGoldLabel: "每 1g 市值 ±1.4 全队法术强度（上限 +140）",
  },
  {
    id: "stock_as",
    code: "HFT",
    name: "高频量化基金",
    statLabel: "攻击速度",
    tierLabel: "高波妖股",
    initialPrice: 10,
    minPrice: 3,
    maxPrice: 36,
    minChangePct: 0.08,
    maxChangePct: 0.22,
    statPerGoldLabel: "每 1g 市值 ±1.0% 全队攻击速度（上限 +100% / 下限 -45%）",
  },
  {
    id: "stock_pen",
    code: "PEN",
    name: "破产清算债券",
    statLabel: "护甲穿透与法术穿透",
    tierLabel: "高波妖股",
    initialPrice: 10,
    minPrice: 3,
    maxPrice: 36,
    minChangePct: 0.08,
    maxChangePct: 0.22,
    statPerGoldLabel: "每 1g 市值 +0.7% 全队护甲穿透与法术穿透（净做空扣全队造成伤害，最多 -35%）",
  },
] as const;

export const STOCK_MAP: Readonly<Record<StockId, StockDefinition>> = Object.fromEntries(
  STOCK_DEFINITIONS.map((s) => [s.id, s]),
) as Readonly<Record<StockId, StockDefinition>>;

export function roundPrice1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function createInitialFreeMarketState(): FreeMarketState {
  const quotes = Object.fromEntries(
    STOCK_DEFINITIONS.map((s) => [
      s.id,
      {
        stockId: s.id,
        price: s.initialPrice,
        lastPrice: s.initialPrice,
        lastChangePct: 0,
      } satisfies StockMarketQuote,
    ]),
  ) as Record<StockId, StockMarketQuote>;
  return {
    quotes,
    positions: [],
    realizedPnl: 0,
    liquidatedCount: 0,
    lastSettlementSummary: null,
  };
}

export interface PositionMetrics {
  currentPrice: number;
  /** Signed effective notional value (positive for long, negative for short). */
  signedNotional: number;
  absNotional: number;
  pnl: number;
  equity: number;
  /** Price at which maintenance liquidation triggers (null for 1x long). */
  liquidationPrice: number | null;
  shouldLiquidate: boolean;
}

export function computePositionMetrics(pos: StockPosition, currentPrice: number): PositionMetrics {
  const absNotional = pos.shares * currentPrice;
  const signedNotional = pos.side === "long" ? absNotional : -absNotional;
  const pnl =
    pos.side === "long"
      ? (currentPrice - pos.entryPrice) * pos.shares
      : (pos.entryPrice - currentPrice) * pos.shares;
  const equity = pos.margin + pnl;
  const maintenanceLine = pos.margin * GOLD_VALUE_BUDGET.liquidationEquityRatio;

  let liquidationPrice: number | null = null;
  if (pos.side === "long") {
    if (pos.leverage > 1) {
      // margin + (liqP - entry) * shares = 0.1 * margin => liqP = entry * (1 - 0.9 / leverage)
      liquidationPrice = roundPrice1(
        Math.max(
          0.1,
          pos.entryPrice * (1 - (1 - GOLD_VALUE_BUDGET.liquidationEquityRatio) / pos.leverage),
        ),
      );
    }
  } else {
    // margin + (entry - liqP) * shares = 0.1 * margin => liqP = entry * (1 + 0.9 / leverage)
    liquidationPrice = roundPrice1(
      pos.entryPrice * (1 + (1 - GOLD_VALUE_BUDGET.liquidationEquityRatio) / pos.leverage),
    );
  }

  const canLiquidate = pos.side === "short" || pos.leverage > 1;
  const shouldLiquidate = canLiquidate && equity <= maintenanceLine + 1e-6;

  return {
    currentPrice,
    signedNotional,
    absNotional,
    pnl,
    equity,
    liquidationPrice,
    shouldLiquidate,
  };
}

export interface FreeMarketTeamEffects {
  modifier: StatModifier;
  netNotionalByStock: Record<StockId, number>;
  totalAccountEquity: number;
  totalLockedMargin: number;
  totalUnrealizedPnl: number;
  summaryBadges: string[];
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Aggregates all open Free Market positions into a team-wide StatModifier.
 * When `isTradingActive` is false (Free Market < 2, market halted/frozen),
 * account equity is still reported for UI close-out, but combat modifier is empty.
 */
export function computeFreeMarketTeamEffects(
  market: FreeMarketState,
  isTradingActive: boolean,
): FreeMarketTeamEffects {
  const netNotionalByStock: Record<StockId, number> = {
    stock_hp: 0,
    stock_resist: 0,
    stock_ad: 0,
    stock_ap: 0,
    stock_as: 0,
    stock_pen: 0,
  };

  let totalAccountEquity = 0;
  let totalLockedMargin = 0;
  let totalUnrealizedPnl = 0;

  for (const pos of market.positions) {
    const price = market.quotes[pos.stockId]?.price ?? pos.entryPrice;
    const m = computePositionMetrics(pos, price);
    netNotionalByStock[pos.stockId] += m.signedNotional;
    totalLockedMargin += pos.margin;
    totalUnrealizedPnl += m.pnl;
    totalAccountEquity += Math.max(0, m.equity);
  }

  if (!isTradingActive || market.positions.length === 0) {
    return {
      modifier: {},
      netNotionalByStock,
      totalAccountEquity,
      totalLockedMargin,
      totalUnrealizedPnl,
      summaryBadges: [],
    };
  }

  const rate = GOLD_VALUE_BUDGET.stockNotionalPerGold;
  const caps = GOLD_VALUE_BUDGET.stockTeamStatCaps;
  const mod: StatModifier = {};
  const badges: string[] = [];

  const hpVal = clamp(
    Math.round(netNotionalByStock.stock_hp * rate.maxHp),
    caps.maxHpNeg,
    caps.maxHpPos,
  );
  if (hpVal !== 0) {
    mod.maxHp = hpVal;
    badges.push(`${hpVal > 0 ? `+${hpVal}` : hpVal} 最大生命值`);
  }

  const resVal = clamp(
    Math.round(netNotionalByStock.stock_resist * rate.dualResist),
    caps.dualResistNeg,
    caps.dualResistPos,
  );
  if (resVal !== 0) {
    mod.armor = resVal;
    mod.mr = resVal;
    badges.push(`${resVal > 0 ? `+${resVal}` : resVal} 护甲与魔法抗性`);
  }

  const adVal = clamp(Math.round(netNotionalByStock.stock_ad * rate.ad), caps.adNeg, caps.adPos);
  if (adVal !== 0) {
    mod.ad = adVal;
    badges.push(`${adVal > 0 ? `+${adVal}` : adVal} 攻击力`);
  }

  const apVal = clamp(Math.round(netNotionalByStock.stock_ap * rate.ap), caps.apNeg, caps.apPos);
  if (apVal !== 0) {
    mod.ap = apVal;
    badges.push(`${apVal > 0 ? `+${apVal}` : apVal} 法术强度`);
  }

  const asVal = clamp(
    netNotionalByStock.stock_as * rate.attackSpeedPct,
    caps.attackSpeedNeg,
    caps.attackSpeedPos,
  );
  if (Math.abs(asVal) >= 0.005) {
    mod.attackSpeedPct = asVal;
    const pct = Math.round(asVal * 100);
    badges.push(`${pct > 0 ? `+${pct}%` : `${pct}%`} 攻击速度`);
  }

  const penNotional = netNotionalByStock.stock_pen;
  if (penNotional > 0.01) {
    const penVal = clamp(penNotional * rate.dualPenPct, 0, caps.dualPenPos);
    if (penVal >= 0.005) {
      mod.armorPenPct = penVal;
      mod.magicPenPct = penVal;
      badges.push(`+${Math.round(penVal * 100)}% 护甲穿透与法术穿透`);
    }
  } else if (penNotional < -0.01) {
    // Net shorting Penetration lowers existing pen AND penalizes team damage dealt so shorting is never free
    const penLoss = clamp(penNotional * rate.dualPenPct, -caps.dualPenPos, 0);
    const dmgPenalty = clamp(
      penNotional * rate.shortPenDamagePenaltyPerGold,
      caps.shortPenDamagePenaltyMin,
      0,
    );
    mod.armorPenPct = penLoss;
    mod.magicPenPct = penLoss;
    mod.damageDealtPct = dmgPenalty;
    badges.push(`做空破防 ${Math.round(dmgPenalty * 100)}% 造成伤害`);
  }

  return {
    modifier: mod,
    netNotionalByStock,
    totalAccountEquity,
    totalLockedMargin,
    totalUnrealizedPnl,
    summaryBadges: badges,
  };
}

/**
 * Fallback balanced team modifier for async PVP enemy snapshots that have Free Market active
 * (snapshots do not store the enemy player's live stock portfolio).
 */
export function buildFreeMarketMirrorFallbackModifier(tier: number): StatModifier | null {
  if (tier < 2) return null;
  const simulatedNotionalPerStock = tier >= 6 ? 12 : tier >= 4 ? 7 : 3;
  const rate = GOLD_VALUE_BUDGET.stockNotionalPerGold;
  return {
    maxHp: Math.round(simulatedNotionalPerStock * rate.maxHp),
    armor: Math.round(simulatedNotionalPerStock * rate.dualResist),
    mr: Math.round(simulatedNotionalPerStock * rate.dualResist),
    ad: Math.round(simulatedNotionalPerStock * rate.ad),
    ap: Math.round(simulatedNotionalPerStock * rate.ap),
    attackSpeedPct: simulatedNotionalPerStock * rate.attackSpeedPct,
    armorPenPct: simulatedNotionalPerStock * rate.dualPenPct,
    magicPenPct: simulatedNotionalPerStock * rate.dualPenPct,
  };
}

export interface FreeMarketSettlementReport {
  nextMarket: FreeMarketState;
  frozen: boolean;
  direction: "up" | "down" | "flat";
  settlementDamage: number;
  liquidatedPositions: StockPosition[];
  summaryText: string;
}

/**
 * Settles stock quotes and checks forced liquidations after a battle.
 * - `isTradingActive === false` (<2 Free Market): halted/frozen, prices & positions untouched.
 * - `winner === "ally"`: rises by [minChangePct, maxChangePct] based on settlementDamage dealt.
 * - `winner === "enemy"`: falls by [minChangePct, maxChangePct] based on settlementDamage taken.
 * - `winner === "draw"`: flat (0%).
 */
export function settleFreeMarketAfterBattle(
  market: FreeMarketState,
  params: {
    isTradingActive: boolean;
    winner: "ally" | "enemy" | "draw";
    settlementDamage: number;
    preventDrop?: boolean;
  },
): FreeMarketSettlementReport {
  if (!params.isTradingActive) {
    const nextQuotes: Record<StockId, StockMarketQuote> = { ...market.quotes };
    return {
      nextMarket: {
        ...market,
        quotes: nextQuotes,
        positions: market.positions.map((p) => ({ ...p })),
        lastSettlementSummary: market.positions.length > 0 ? "自由市场停盘冻结中（<2羁绊）" : null,
      },
      frozen: true,
      direction: "flat",
      settlementDamage: 0,
      liquidatedPositions: [],
      summaryText: market.positions.length > 0 ? "自由市场停盘冻结" : "",
    };
  }

  const nextQuotes = {} as Record<StockId, StockMarketQuote>;
  const { settlementDamageMin, settlementDamageMax } = GOLD_VALUE_BUDGET;
  const dmg = Math.max(0, params.settlementDamage);
  const t = clamp(
    (dmg - settlementDamageMin) / Math.max(1, settlementDamageMax - settlementDamageMin),
    0,
    1,
  );
  const direction: "up" | "down" | "flat" =
    params.winner === "ally"
      ? "up"
      : params.winner === "enemy" && !params.preventDrop
        ? "down"
        : "flat";

  let minMoveSeen = Number.POSITIVE_INFINITY;
  let maxMoveSeen = Number.NEGATIVE_INFINITY;

  for (const def of STOCK_DEFINITIONS) {
    const prev = market.quotes[def.id] ?? {
      stockId: def.id,
      price: def.initialPrice,
      lastPrice: def.initialPrice,
      lastChangePct: 0,
    };

    let targetPct = 0;
    if (direction === "up") {
      targetPct = def.minChangePct + t * (def.maxChangePct - def.minChangePct);
    } else if (direction === "down") {
      targetPct = -(def.minChangePct + t * (def.maxChangePct - def.minChangePct));
    }

    const rawNextPrice = prev.price * (1 + targetPct);
    const clampedNextPrice = roundPrice1(clamp(rawNextPrice, def.minPrice, def.maxPrice));
    const actualChangePct = prev.price > 0 ? (clampedNextPrice - prev.price) / prev.price : 0;

    minMoveSeen = Math.min(minMoveSeen, actualChangePct);
    maxMoveSeen = Math.max(maxMoveSeen, actualChangePct);

    nextQuotes[def.id] = {
      stockId: def.id,
      lastPrice: prev.price,
      price: clampedNextPrice,
      lastChangePct: actualChangePct,
    };
  }

  // Evaluate forced liquidations for leveraged longs and all shorts
  const surviving: StockPosition[] = [];
  const liquidated: StockPosition[] = [];
  let realizedPnl = market.realizedPnl;

  for (const pos of market.positions) {
    const newPrice = nextQuotes[pos.stockId].price;
    const metrics = computePositionMetrics(pos, newPrice);
    if (metrics.shouldLiquidate) {
      liquidated.push(pos);
      realizedPnl -= pos.margin;
    } else {
      surviving.push({ ...pos });
    }
  }

  const pctRangeStr =
    direction === "flat"
      ? params.preventDrop && params.winner === "enemy"
        ? "触发【保险】免除本轮下跌（平盘 0%）"
        : "平盘 0%"
      : direction === "up"
        ? `全线普涨 +${Math.round(Math.max(0, minMoveSeen) * 100)}%~+${Math.round(Math.max(0, maxMoveSeen) * 100)}%（结算伤害 ${dmg}）`
        : `全线普跌 ${Math.round(Math.min(0, maxMoveSeen) * 100)}%~${Math.round(Math.min(0, minMoveSeen) * 100)}%（承受扣血 ${dmg}）`;

  const liqStr = liquidated.length > 0 ? `，触发强制平仓 ${liquidated.length} 笔` : "";
  const summaryText = `自由市场${pctRangeStr}${liqStr}`;

  return {
    nextMarket: {
      quotes: nextQuotes,
      positions: surviving,
      realizedPnl,
      liquidatedCount: market.liquidatedCount + liquidated.length,
      lastSettlementSummary: summaryText,
    },
    frozen: false,
    direction,
    settlementDamage: dmg,
    liquidatedPositions: liquidated,
    summaryText,
  };
}

export function isLeverageUnlocked(freeMarketTier: number, leverage: StockLeverage): boolean {
  if (leverage === 1) return freeMarketTier >= 2;
  return freeMarketTier >= 4;
}

export function isSideUnlocked(freeMarketTier: number, side: StockPositionSide): boolean {
  if (side === "long") return freeMarketTier >= 2;
  return freeMarketTier >= 6;
}

/**
 * Formats an inline preview string showing the team-wide stat effect of a prospective stock order.
 */
export function formatStockOrderStatPreview(
  stockId: StockId,
  side: StockPositionSide,
  notional: number,
): string {
  const rate = GOLD_VALUE_BUDGET.stockNotionalPerGold;
  const prefix = side === "long" ? "+" : "-";
  switch (stockId) {
    case "stock_hp":
      return `${prefix}${Math.round(notional * rate.maxHp)} 最大生命值`;
    case "stock_resist":
      return `${prefix}${Math.round(notional * rate.dualResist)} 护甲与魔法抗性`;
    case "stock_ad":
      return `${prefix}${Math.round(notional * rate.ad)} 攻击力`;
    case "stock_ap":
      return `${prefix}${Math.round(notional * rate.ap)} 法术强度`;
    case "stock_as":
      return `${prefix}${Math.round(notional * rate.attackSpeedPct * 100)}% 攻击速度`;
    case "stock_pen":
      return side === "long"
        ? `+${Math.round(notional * rate.dualPenPct * 100)}% 护甲穿透与法术穿透`
        : `-${Math.round(notional * rate.shortPenDamagePenaltyPerGold * 100)}% 造成伤害`;
  }
}
