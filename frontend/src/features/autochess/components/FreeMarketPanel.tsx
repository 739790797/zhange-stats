import { Glyph, Modifiers } from "./BridgeIcons";
import { RichStatText } from "./RichStatText";
import { useRef, useState } from "react";
import { Button, Space, Tag, Tooltip } from "antd";
import { LineChartOutlined, StopOutlined, WarningOutlined } from "@ant-design/icons";
import {
  FREE_MARKET_MARGIN_PRESETS,
  STOCK_DEFINITIONS,
  STOCK_MAP,
  computeFreeMarketTeamEffects,
  computePositionMetrics,
  formatStockOrderStatPreview,
} from "@/features/autochess/data/freeMarket";
import type {
  RunState,
  StockId,
  StockLeverage,
  StockPositionSide,
} from "@/features/autochess/engine/types";
import styles from "@/features/autochess/pages/AutochessPage.module.css";

interface FreeMarketPanelProps {
  run: RunState;
  disabled: boolean;
  freeMarketTier: number;
  liquidationAlertText?: string | null;
  onOpenPosition: (
    stockId: StockId,
    side: StockPositionSide,
    leverage: StockLeverage,
    margin: number,
  ) => void;
  onClosePosition: (positionUid: string) => void;
  onCloseAllPositions: () => void;
}

export function FreeMarketPanel({
  run,
  disabled,
  freeMarketTier,
  liquidationAlertText = null,
  onOpenPosition,
  onClosePosition,
  onCloseAllPositions,
}: FreeMarketPanelProps) {
  const [selectedSide, setSelectedSide] = useState<StockPositionSide>("long");
  const [selectedLeverage, setSelectedLeverage] = useState<StockLeverage>(1);
  const accountRef = useRef<HTMLDivElement>(null);
  const [selectedMargin, setSelectedMargin] = useState<number>(10);

  const isTradingActive = freeMarketTier >= 2;
  const hasPositions = run.freeMarket.positions.length > 0;
  if (!isTradingActive && !hasPositions) return null;

  const canLeverage = freeMarketTier >= 4;
  const canShort = freeMarketTier >= 6;
  const effectiveSide: StockPositionSide = canShort ? selectedSide : "long";
  const effectiveLeverage: StockLeverage = canLeverage ? selectedLeverage : 1;

  const effects = computeFreeMarketTeamEffects(run.freeMarket, isTradingActive);
  const market = run.freeMarket;
  const liqNotice =
    liquidationAlertText ||
    (market.lastSettlementSummary &&
    (market.lastSettlementSummary.includes("强制平仓") ||
      market.lastSettlementSummary.includes("强平"))
      ? market.lastSettlementSummary
      : null);

  return (
    <div className={styles.marketBand}>
      {liqNotice && (
        <div className={styles.liquidationAlertBanner} role="alert">
          <WarningOutlined />
          <span>爆仓警示：{liqNotice}</span>
        </div>
      )}
      <div className={styles.marketHeader}>
        <Space size={8} wrap>
          <span className={styles.marketTitle}>
            <LineChartOutlined /> 自由市场交易所（属性股票）
          </span>
          {!isTradingActive ? (
            <Tag color="error" icon={<StopOutlined />}>
              停盘冻结（&lt;2 羁绊）：停止涨跌与属性生效，仅可平仓卖出
            </Tag>
          ) : freeMarketTier >= 6 ? (
            <Tag color="gold">6 自由市场 · 已解锁 2x/3x 杠杆与做空交易</Tag>
          ) : freeMarketTier >= 4 ? (
            <Tag color="green">4 自由市场 · 已解锁 2x/3x 杠杆交易</Tag>
          ) : (
            <Tag color="cyan">2 自由市场 · 现货股票交易已开户</Tag>
          )}
        </Space>
        {market.lastSettlementSummary && (
          <span className={styles.marketSettlementHint}>{market.lastSettlementSummary}</span>
        )}
      </div>

      {/* Order Controls */}
      <div className={styles.marketToolbar}>
        <Space size={6} wrap>
          <span className={styles.oddsHint}>方向：</span>
          <Button
            size="small"
            type={effectiveSide === "long" ? "primary" : "default"}
            className={effectiveSide === "long" ? styles.marketSideLongActive : undefined}
            disabled={disabled || !isTradingActive}
            onClick={() => setSelectedSide("long")}
          >
            做多（全队加属性）
          </Button>
          <Tooltip
            title={
              canShort
                ? "借入股票按现价卖出，下跌获利、上涨亏损；持仓期间全队承担属性下降"
                : "激活【自由市场(6)】解锁做空交易"
            }
          >
            <Button
              size="small"
              danger={effectiveSide === "short"}
              type={effectiveSide === "short" ? "primary" : "default"}
              disabled={disabled || !canShort}
              onClick={() => setSelectedSide("short")}
            >
              {canShort ? "做空（下跌获利）" : "做空（需 6 自由市场）"}
            </Button>
          </Tooltip>
        </Space>

        <Space size={6} wrap>
          <span className={styles.oddsHint}>杠杆：</span>
          {([1, 2, 3] as const).map((lev) => {
            const locked = lev > 1 && !canLeverage;
            return (
              <Tooltip
                key={lev}
                title={
                  locked
                    ? "激活【自由市场(4)】解锁 2x / 3x 杠杆"
                    : lev === 1
                      ? "1x 无杠杆"
                      : `${lev}x 杠杆：属性与盈亏放大 ${lev} 倍，净值跌破 10% 保证金强制平仓`
                }
              >
                <Button
                  size="small"
                  type={effectiveLeverage === lev ? "primary" : "default"}
                  disabled={disabled || !isTradingActive || locked}
                  onClick={() => setSelectedLeverage(lev)}
                >
                  {lev}x
                </Button>
              </Tooltip>
            );
          })}
        </Space>

        <Space size={6} wrap>
          <span className={styles.oddsHint}>保证金：</span>
          {FREE_MARKET_MARGIN_PRESETS.map((amt) => (
            <Button
              key={amt}
              size="small"
              type={selectedMargin === amt ? "primary" : "default"}
              disabled={disabled || !isTradingActive}
              onClick={() => setSelectedMargin(amt)}
            >
              {amt}金
            </Button>
          ))}
        </Space>
      </div>

      {/* 6 Attribute Stock Cards */}
      <div className={styles.marketStockGrid}>
        {STOCK_DEFINITIONS.map((def) => {
          const quote = market.quotes[def.id];
          const price = quote?.price ?? def.initialPrice;
          const changePct = quote?.lastChangePct ?? 0;
          const pctText =
            Math.abs(changePct) < 1e-4
              ? "0.0%"
              : `${changePct > 0 ? "▲ +" : "▼ "}${(changePct * 100).toFixed(1)}%`;
          const netNotional = effects.netNotionalByStock[def.id] ?? 0;
          const orderNotional = selectedMargin * effectiveLeverage;
          const orderStatPreview = formatStockOrderStatPreview(
            def.id,
            effectiveSide,
            orderNotional,
          );
          const canOrder = !disabled && isTradingActive && run.gold >= selectedMargin;
          const tierColor =
            def.tierLabel === "蓝筹稳健"
              ? "blue"
              : def.tierLabel === "主力波段"
                ? "gold"
                : "volcano";

          return (
            <div key={def.id} className={styles.marketStockCard}>
              <div className={styles.marketStockTop}>
                <Space size={5}>
                  <Glyph id={def.id} color="#56d9f4" size={20} />
                  <strong className={styles.marketStockName}>{def.name}</strong>
                  <span className={styles.oddsHint}>{def.code}</span>
                </Space>
                <Tag
                  color={tierColor}
                  style={{ marginInlineEnd: 0, fontSize: 12, lineHeight: "16px", padding: "0 4px" }}
                >
                  {def.tierLabel}
                </Tag>
              </div>

              <div className={styles.marketPriceRow}>
                <span className={styles.marketPriceVal}>{price.toFixed(1)}金</span>
                <span
                  className={
                    changePct > 0
                      ? styles.marketUp
                      : changePct < 0
                        ? styles.marketDown
                        : styles.oddsHint
                  }
                >
                  {pctText}
                </span>
                <span className={styles.oddsHint}>
                  区间 {def.minPrice}~{def.maxPrice}金 · ±{Math.round(def.minChangePct * 100)}%~
                  {Math.round(def.maxChangePct * 100)}%
                </span>
              </div>

              <Tooltip title={<RichStatText text={def.statPerGoldLabel} />}>
                <div className={styles.marketStockDesc}>
                  <span>
                    <RichStatText text={def.statLabel} />
                  </span>
                  {Math.abs(netNotional) >= 0.1 && (
                    <span className={netNotional > 0 ? styles.marketUp : styles.marketDown}>
                      净头寸{" "}
                      {netNotional > 0 ? `+${netNotional.toFixed(1)}` : netNotional.toFixed(1)}g
                    </span>
                  )}
                </div>
              </Tooltip>

              <div
                className={
                  effectiveSide === "long" ? styles.marketPreviewLong : styles.marketPreviewShort
                }
              >
                本单全队：
                <RichStatText text={orderStatPreview} />
              </div>

              <Button
                size="small"
                block
                className={
                  effectiveSide === "long" ? styles.marketOrderBtnLong : styles.marketOrderBtnShort
                }
                disabled={!canOrder}
                onClick={() =>
                  onOpenPosition(def.id, effectiveSide, effectiveLeverage, selectedMargin)
                }
              >
                {effectiveSide === "long" ? "做多" : "做空"} {selectedMargin}金
                {effectiveLeverage > 1 ? ` ×${effectiveLeverage}` : ""}（市值 {orderNotional}g）
              </Button>
            </div>
          );
        })}
      </div>

      {/* Independent Brokerage Account */}
      <div className={styles.marketAccountBox}>
        <div className={styles.marketAccountHeader} ref={accountRef} tabIndex={-1}>
          <Space size={10} wrap>
            <strong className={styles.marketAccountTitle}>
              独立持仓账户（{market.positions.length} 笔）
            </strong>
            <span className={styles.oddsHint}>
              账户净值{" "}
              <strong style={{ color: "#f8fafc" }}>
                {effects.totalAccountEquity.toFixed(1)}金
              </strong>
              {" · "}冻结保证金 {effects.totalLockedMargin}金{" · "}浮盈亏{" "}
              <strong
                className={effects.totalUnrealizedPnl >= 0 ? styles.marketUp : styles.marketDown}
              >
                {effects.totalUnrealizedPnl >= 0 ? "+" : ""}
                {effects.totalUnrealizedPnl.toFixed(1)}金
              </strong>
              {" · "}累计已实现 {market.realizedPnl >= 0 ? "+" : ""}
              {market.realizedPnl}金
              {market.liquidatedCount > 0 ? ` · 强平 ${market.liquidatedCount} 次` : ""}
            </span>
          </Space>
          {hasPositions && (
            <Button
              size="small"
              disabled={disabled}
              onClick={() => {
                onCloseAllPositions();
                accountRef.current?.focus({ preventScroll: true });
              }}
            >
              一键全部平仓
            </Button>
          )}
        </div>

        {/* Live Team Stat Effects Summary */}
        <div className={styles.marketEffectRow}>
          <span className={styles.oddsHint}>
            <Glyph id="positions" /> 全队实时属性：
          </span>
          {!isTradingActive ? (
            <span className={styles.oddsHint}>停盘冻结中，属性暂不生效</span>
          ) : effects.summaryBadges.length === 0 ? (
            <span className={styles.oddsHint}>暂无持仓（买入股票即可按市值提供全队属性）</span>
          ) : (
            <Space size={4} wrap>
              <Modifiers stats={effects.modifier} />
            </Space>
          )}
        </div>

        {hasPositions && (
          <div className={styles.marketPositionList}>
            {market.positions.map((pos) => {
              const def = STOCK_MAP[pos.stockId];
              const curPrice = market.quotes[pos.stockId]?.price ?? pos.entryPrice;
              const m = computePositionMetrics(pos, curPrice);
              const closePayout = Math.max(0, Math.floor(m.equity + 1e-6));
              return (
                <div key={pos.uid} className={styles.marketPositionRow}>
                  <Space size={6} wrap>
                    <Tag
                      color={pos.side === "long" ? "green" : "red"}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {pos.side === "long" ? "多" : "空"} {pos.leverage}x
                    </Tag>
                    <strong style={{ color: "#f8fafc", fontSize: 12 }}>
                      {def?.name ?? pos.stockId}
                    </strong>
                    <span className={styles.oddsHint}>
                      {pos.shares.toFixed(2)} 股 · 成本 {pos.entryPrice.toFixed(1)} → 现价{" "}
                      {curPrice.toFixed(1)}
                    </span>
                    <span className={styles.oddsHint}>
                      保证金 {pos.margin}金 · 市值 {m.absNotional.toFixed(1)}g
                    </span>
                    <span className={m.pnl >= 0 ? styles.marketUp : styles.marketDown}>
                      {m.pnl >= 0 ? "+" : ""}
                      {m.pnl.toFixed(1)}金
                    </span>
                    {m.liquidationPrice !== null && (
                      <span className={styles.oddsHint}>
                        强平价 {m.liquidationPrice.toFixed(1)}金
                      </span>
                    )}
                  </Space>
                  <Button
                    size="small"
                    disabled={disabled}
                    onClick={() => {
                      onClosePosition(pos.uid);
                      accountRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    平仓（得 {closePayout}金）
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
