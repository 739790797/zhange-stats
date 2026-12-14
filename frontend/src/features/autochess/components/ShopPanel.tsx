import { getSignatureWeaponForUnit } from "../data/equipment";
import { isMihoyoUnit } from "../data/units";
import { useMemo, useState, type ReactNode, type CSSProperties } from "react";
import { Modal } from "antd";
import { type TraitId, type UnitCost } from "../engine/types";
import { EQUIPMENT_KIND_LABELS, ITEM_TRIGGER_LABELS } from "../model/codexModel";
import { previewRecruit } from "../model/prepPreview";
import { UnitSummary } from "./CrewDetail";
import { Glyph, EquipmentMark, Modifiers, TraitMark } from "./BridgeIcons";
import s from "./Bridge.module.css";
import { Button, Progress, Space, Tag, Tooltip } from "antd";
import { GiftOutlined } from "@ant-design/icons";
import { FreeMarketPanel } from "@/features/autochess/components/FreeMarketPanel";
import { PixelAssetIcon } from "@/features/autochess/components/PixelAssetIcon";
import { getLevelConfig } from "@/features/autochess/data/economy";
import { getEquipmentDef } from "@/features/autochess/data/equipment";
import { RARITY_META, getRogueItemDef } from "@/features/autochess/data/items";
import { COST_COLORS, ROLE_META, TRAIT_MAP } from "@/features/autochess/data/traits";
import { getUnitDef } from "@/features/autochess/data/units";
import {
  DEFAULT_FRIEND_DISPLAY_STRATEGY,
  resolveRogueItemIconAsset,
  resolveEquipmentIconAsset,
  resolveRoleIconAsset,
  resolveUnitSpriteAsset,
} from "@/features/autochess/engine/assetLoader";
import {
  MIHOYO_UNIT_PITY_GOLD,
  MIHOYO_UNIT_SINGLE_COST,
  MIHOYO_UNIT_TEN_COST,
  MIHOYO_WEAPON_PITY_GOLD,
  MIHOYO_WEAPON_SINGLE_COST,
  MIHOYO_WEAPON_TEN_COST,
} from "@/features/autochess/engine/runManager";
import type {
  FriendDisplayStrategy,
  RunState,
  StockId,
  StockLeverage,
  StockPositionSide,
} from "@/features/autochess/engine/types";
import styles from "@/features/autochess/pages/AutochessPage.module.css";

interface ShopPanelProps {
  bag: ReactNode;
  launch: ReactNode;
  visible: boolean;
  counts: Record<TraitId, number>;
  run: RunState;
  disabled: boolean;
  mihoyoTier: number;
  hasBoardMihoyo: boolean;
  freeMarketTier: number;
  friendDisplayStrategy?: FriendDisplayStrategy;
  gachaGoldHighlight?: boolean;
  liquidationAlertText?: string | null;
  onRefresh: () => void;
  onToggleLock: () => void;
  onBuyXp: () => void;
  onBuyUnit: (slot: number) => void;
  onBuyEquipment: (slot: number) => void;
  onBuyItem: (slot: number) => void;
  onPullMihoyo: (banner: "unit" | "weapon", count: 1 | 10) => void;
  onOpenStock: (
    stockId: StockId,
    side: StockPositionSide,
    leverage: StockLeverage,
    margin: number,
  ) => void;
  onCloseStock: (positionUid: string) => void;
  onCloseAllStocks: () => void;
}

export function ShopPanel({
  bag,
  launch,
  visible,
  counts,
  run,
  disabled,
  mihoyoTier,
  hasBoardMihoyo,
  freeMarketTier,
  friendDisplayStrategy = DEFAULT_FRIEND_DISPLAY_STRATEGY,
  gachaGoldHighlight = false,
  liquidationAlertText = null,
  onRefresh,
  onToggleLock,
  onBuyXp,
  onBuyUnit,
  onBuyEquipment,
  onBuyItem,
  onPullMihoyo,
  onOpenStock,
  onCloseStock,
  onCloseAllStocks,
}: ShopPanelProps) {
  const lvlCfg = getLevelConfig(run.level);
  const refreshCost = run.freeRefreshesLeft > 0 ? 0 : run.rules.shopRefreshCost;

  const [panel, setPanel] = useState<"market" | "gacha" | null>(null);
  const canTrade = freeMarketTier >= 2 || run.freeMarket.positions.length > 0;
  const bannerUnits = [
    ...new Set(run.board.filter((u) => isMihoyoUnit(u.unitId)).map((u) => u.unitId)),
  ];
  const canPull = mihoyoTier >= 2;
  const cards = useMemo(
    () => run.shop.units.map((offer) => previewRecruit(run, offer, counts)),
    [run, counts],
  );
  const active = visible && !disabled && !run.pendingRecruit;
  const odds = lvlCfg.shopOdds.map((rate, i) => `${i + 1}费 ${rate}%`).join(" · ");
  return (
    <>
      <section className={s.shop} aria-label="棋子商店">
        <div className={s.shopBar}>
          <Tooltip
            trigger={["hover", "focus", "click"]}
            title={`等级 ${run.level} · 商店概率：${odds}`}
          >
            <button
              type="button"
              className={`${s.level} ${s.infoTrigger}`}
              aria-label="查看当前等级与经验"
            >
              <b>Lv.{run.level}</b>
              <span>
                <i>
                  <span
                    style={{
                      width: `${lvlCfg.xpToNext ? Math.min(100, (run.xp / lvlCfg.xpToNext) * 100) : 100}%`,
                    }}
                  />
                </i>
                <small>{lvlCfg.xpToNext ? `${run.xp} / ${lvlCfg.xpToNext} XP` : "满级"}</small>
              </span>
            </button>
          </Tooltip>
          <Tooltip
            title={
              run.level >= 10
                ? "已满级"
                : run.gold < run.rules.xpBuyCost
                  ? "金币不足"
                  : `获得 ${run.rules.xpBuyAmount} 点经验`
            }
          >
            <Button
              icon={<Glyph id="xp" />}
              disabled={disabled || run.level >= 10 || run.gold < run.rules.xpBuyCost}
              onClick={onBuyXp}
            >
              买经验 <Cost amount={run.rules.xpBuyCost} />
            </Button>
          </Tooltip>
          <Tooltip trigger={["hover", "focus", "click"]} title={odds}>
            <button
              type="button"
              aria-label="查看各费用招募概率"
              className={`${s.odds} ${s.infoTrigger}`}
            >
              {lvlCfg.shopOdds.map((rate, i) => (
                <span key={i} style={{ borderColor: COST_COLORS[(i + 1) as UnitCost] }}>
                  {rate}%
                </span>
              ))}
            </button>
          </Tooltip>
          <Button
            aria-pressed={run.shop.locked}
            icon={<Glyph id={run.shop.locked ? "lock" : "unlock"} />}
            disabled={disabled}
            onClick={onToggleLock}
          >
            {run.shop.locked ? "已锁定" : "锁定商店"}
          </Button>
          <Tooltip
            title={
              run.gold < refreshCost
                ? "金币不足"
                : run.freeRefreshesLeft > 0
                  ? `剩余 ${run.freeRefreshesLeft} 次免费刷新`
                  : "同时刷新棋子、装备与道具"
            }
          >
            <Button
              icon={<Glyph id={refreshCost ? "refresh" : "freeRefresh"} />}
              disabled={disabled || run.gold < refreshCost}
              onClick={onRefresh}
            >
              刷新三栏{" "}
              {refreshCost ? <Cost amount={refreshCost} /> : <b>免费 ×{run.freeRefreshesLeft}</b>}
            </Button>
          </Tooltip>
        </div>
        <div className={s.cards}>
          {run.shop.units.map((offer, index) => {
            const def = offer.unitId ? getUnitDef(offer.unitId) : undefined;
            const info = cards[index];
            if (!def || !info)
              return (
                <div className={s.sold} key={index}>
                  {offer.purchased ? "已招募" : "无可用棋子"}
                </div>
              );
            const sprite = resolveUnitSpriteAsset({
              unitId: def.id,
              strategy: friendDisplayStrategy,
            });
            return (
              <Tooltip
                zIndex={980}
                rootClassName={s.dragTip}
                key={offer.slot}
                trigger={["hover", "focus"]}
                title={
                  <div className={s.tip}>
                    <strong>
                      {def.name} · {def.cost} 费
                    </strong>
                    <UnitSummary def={def} />
                    <div>
                      已拥有 {info.owned} 枚 · 牌库余 {run.pool[def.id] ?? 0} 张
                      {info.promoted ? " · 购买可升星" : ""}
                    </div>
                    <div>
                      {info.gain.length
                        ? "首次上场：" + info.gain.join("，")
                        : "同名棋子不重复计入羁绊"}
                    </div>
                    {info.error && <em>{info.error}</em>}
                  </div>
                }
              >
                <button
                  type="button"
                  className={s.card}
                  style={{ "--rarity": COST_COLORS[def.cost] } as CSSProperties}
                  data-promote={info.promoted}
                  aria-disabled={!!info.error || disabled}
                  onClick={() => !info.error && !disabled && onBuyUnit(offer.slot)}
                >
                  <div className={s.cardTitle}>
                    <strong title={def.name}>{def.name}</strong>
                    <Cost amount={offer.cost} />
                  </div>
                  <div className={s.cardHero}>
                    <PixelAssetIcon url={sprite.url} alt={def.name} size={86} isUnitSprite />
                    <div>
                      {def.factions.map((id) => (
                        <span key={id}>
                          <TraitMark id={id} size={18} />
                          {TRAIT_MAP[id].name}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className={s.cardMeta}>
                    <span>
                      <PixelAssetIcon
                        {...resolveRoleIconAsset(def.role)}
                        size={16}
                        alt={ROLE_META[def.role].label}
                      />
                      {ROLE_META[def.role].label}
                      {def.growthKind && <Glyph id="growth" size={14} color="#70e1b4" />}
                      {def.shopRequiresTrait && <Glyph id="intel" size={14} />}
                    </span>
                    <span>
                      {info.error ??
                        (info.promoted
                          ? "可升星"
                          : info.owned
                            ? `持有 ${info.owned}`
                            : `余 ${run.pool[def.id] ?? 0}`)}
                    </span>
                  </div>
                </button>
              </Tooltip>
            );
          })}
        </div>
      </section>
      <aside className={s.right} aria-label="物资与出战">
        {bag}
        <section className={s.goods}>
          <h2>
            <Glyph id="equipment" />
            装备商店
          </h2>
          {run.shop.equipment.map((o) => {
            const def = o.equipmentId ? getEquipmentDef(o.equipmentId) : undefined;
            return o.purchased || !def ? (
              <div key={o.slot} className={s.sold}>
                {o.purchased ? "已购买" : "暂无装备"}
              </div>
            ) : (
              <Offer
                key={o.slot}
                cost={o.cost}
                disabled={disabled || run.gold < o.cost}
                name={def.name}
                icon={<EquipmentMark token={def.id} size={40} />}
                onBuy={() => onBuyEquipment(o.slot)}
                description={def.description}
                label={def.kind === "component" ? "散件" : EQUIPMENT_KIND_LABELS[def.kind]}
              >
                <Modifiers stats={def.stats} />
              </Offer>
            );
          })}
        </section>
        <section className={s.goods}>
          <h2>
            <Glyph id="items" />
            道具商店
          </h2>
          {run.shop.items.map((o) => {
            const def = o.itemId ? getRogueItemDef(o.itemId) : undefined;
            return o.purchased || !def ? (
              <div key={o.slot} className={s.sold}>
                {o.purchased ? "已购买" : "暂无道具"}
              </div>
            ) : (
              <Offer
                key={o.slot}
                cost={o.cost}
                disabled={disabled || run.gold < o.cost}
                name={def.name}
                icon={
                  <PixelAssetIcon {...resolveRogueItemIconAsset(def.id)} size={40} alt={def.name} />
                }
                onBuy={() => onBuyItem(o.slot)}
                description={def.description}
                color={RARITY_META[def.rarity].color}
                label={`${RARITY_META[def.rarity].label} · ${ITEM_TRIGGER_LABELS[def.trigger]}`}
              >
                {def.teamStats && <Modifiers stats={def.teamStats} />}
              </Offer>
            );
          })}
        </section>
        {(canPull || canTrade) && (
          <div className={s.systems}>
            {canPull && (
              <Button
                icon={<Glyph id="banners" color="#e5a1ff" />}
                onClick={() => setPanel("gacha")}
              >
                双卡池
              </Button>
            )}
            {canTrade && (
              <Button
                icon={<Glyph id={freeMarketTier < 2 ? "frozen" : "market"} color="#70e1b4" />}
                onClick={() => setPanel("market")}
              >
                {freeMarketTier < 2 ? "持仓冻结" : "自由市场"}
              </Button>
            )}
          </div>
        )}
        {launch}
      </aside>
      <Modal
        className={s.consoleModal}
        width={810}
        title={
          <>
            <Glyph id="banners" />
            　米卫兵 · 双卡池　
            <Cost amount={run.gold} />
          </>
        }
        open={active && panel === "gacha" && canPull}
        onCancel={() => setPanel(null)}
        footer={null}
      >
        {mihoyoTier >= 2 && (
          <div
            className={[
              styles.mihoyoGachaBand,
              gachaGoldHighlight ? styles.mihoyoGachaGoldFlash : "",
            ]
              .filter(Boolean)
              .join(" ")}
          >
            <div className={styles.mihoyoGachaHeader}>
              <Space size={8} wrap>
                <span className={styles.mihoyoGachaTitle}>
                  <GiftOutlined /> {hasBoardMihoyo ? "上阵限定" : "需先上阵米卫兵"}
                </span>
                {gachaGoldHighlight && <Tag color="gold">出金了！</Tag>}
                {mihoyoTier >= 8 ? (
                  <Tag color="magenta">8 米卫兵·米卫兵乐了：每抽 100% 必出货！</Tag>
                ) : (
                  <span className={styles.oddsHint}>
                    仅抽取场上已上阵米卫兵的命座或专武；满保底必出（+1~+6 命可拖拽合并）
                  </span>
                )}
              </Space>
              {run.mihoyoGacha.lastPullSummary && (
                <span className={styles.mihoyoPullSummary}>{run.mihoyoGacha.lastPullSummary}</span>
              )}
            </div>

            <div className={styles.mihoyoBannerGrid}>
              <div className={styles.mihoyoBannerCard}>
                <div className={s.bannerArt}>
                  {bannerUnits.map((id) => (
                    <Tooltip key={id} title={getUnitDef(id)?.name}>
                      <span>
                        <PixelAssetIcon
                          size={88}
                          isUnitSprite
                          url={
                            resolveUnitSpriteAsset({ unitId: id, strategy: friendDisplayStrategy })
                              .url
                          }
                          alt={getUnitDef(id)?.name ?? id}
                        />
                      </span>
                    </Tooltip>
                  ))}
                </div>
                <div className={styles.mihoyoBannerTop}>
                  <strong>角色命座卡池</strong>
                  <span className={styles.oddsHint}>
                    <Glyph id="pity" /> 保底 {run.mihoyoGacha.unitGoldSpent}/{MIHOYO_UNIT_PITY_GOLD}
                    金
                  </span>
                </div>
                <Progress
                  percent={Math.min(
                    100,
                    Math.round((run.mihoyoGacha.unitGoldSpent / MIHOYO_UNIT_PITY_GOLD) * 100),
                  )}
                  size="small"
                  showInfo={false}
                  strokeColor="#ec4899"
                  trailColor="rgba(148,163,184,0.2)"
                />
                <Space size={6} wrap>
                  <Button
                    size="small"
                    disabled={disabled || !hasBoardMihoyo || run.gold < MIHOYO_UNIT_SINGLE_COST}
                    onClick={() => onPullMihoyo("unit", 1)}
                  >
                    单抽 ({MIHOYO_UNIT_SINGLE_COST}金)
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    disabled={disabled || !hasBoardMihoyo || run.gold < MIHOYO_UNIT_TEN_COST}
                    onClick={() => onPullMihoyo("unit", 10)}
                  >
                    十连抽 ({MIHOYO_UNIT_TEN_COST}金)
                  </Button>
                </Space>
              </div>

              <div className={styles.mihoyoBannerCard}>
                <div className={s.bannerArt}>
                  {bannerUnits.map((id) => {
                    const eq = getSignatureWeaponForUnit(id);
                    return (
                      eq && (
                        <Tooltip key={id} title={eq.name}>
                          <span>
                            <PixelAssetIcon
                              size={70}
                              url={resolveEquipmentIconAsset(eq.id).url}
                              alt={eq.name}
                            />
                          </span>
                        </Tooltip>
                      )
                    );
                  })}
                </div>
                <div className={styles.mihoyoBannerTop}>
                  <strong>专武装备卡池</strong>
                  <span className={styles.oddsHint}>
                    <Glyph id="pity" /> 保底 {run.mihoyoGacha.weaponGoldSpent}/
                    {MIHOYO_WEAPON_PITY_GOLD}金
                  </span>
                </div>
                <Progress
                  percent={Math.min(
                    100,
                    Math.round((run.mihoyoGacha.weaponGoldSpent / MIHOYO_WEAPON_PITY_GOLD) * 100),
                  )}
                  size="small"
                  showInfo={false}
                  strokeColor="#f59e0b"
                  trailColor="rgba(148,163,184,0.2)"
                />
                <Space size={6} wrap>
                  <Button
                    size="small"
                    disabled={disabled || !hasBoardMihoyo || run.gold < MIHOYO_WEAPON_SINGLE_COST}
                    onClick={() => onPullMihoyo("weapon", 1)}
                  >
                    单抽 ({MIHOYO_WEAPON_SINGLE_COST}金)
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    disabled={disabled || !hasBoardMihoyo || run.gold < MIHOYO_WEAPON_TEN_COST}
                    onClick={() => onPullMihoyo("weapon", 10)}
                  >
                    十连抽 ({MIHOYO_WEAPON_TEN_COST}金)
                  </Button>
                </Space>
              </div>
            </div>
          </div>
        )}
      </Modal>
      <Modal
        className={s.consoleModal}
        width={1110}
        title={
          <>
            <Glyph id="market" />
            　自由市场 · 交易中心　
            <Cost amount={run.gold} />
          </>
        }
        open={active && panel === "market" && canTrade}
        onCancel={() => setPanel(null)}
        footer={null}
      >
        <FreeMarketPanel
          run={run}
          disabled={disabled}
          freeMarketTier={freeMarketTier}
          liquidationAlertText={liquidationAlertText}
          onOpenPosition={onOpenStock}
          onClosePosition={onCloseStock}
          onCloseAllPositions={onCloseAllStocks}
        />
      </Modal>
    </>
  );
}
function Cost({ amount }: { amount: number }) {
  return (
    <span className={s.price}>
      <Glyph id="gold" size={15} />
      {amount}
      <span className={s.srOnly}>金</span>
    </span>
  );
}
function Offer({
  name,
  icon,
  disabled,
  cost,
  description,
  label,
  onBuy,
  children,
  color,
}: {
  name: string;
  icon: ReactNode;
  disabled: boolean;
  cost: number;
  description: string;
  label: string;
  onBuy: () => void;
  children?: ReactNode;
  color?: string;
}) {
  return (
    <Tooltip
      zIndex={980}
      placement="left"
      trigger={["hover", "focus"]}
      title={
        <div className={s.tip}>
          <strong>{name}</strong>
          <div>{description}</div>
          <div>{children}</div>
          {disabled && <em>金币不足</em>}
        </div>
      }
    >
      <button
        type="button"
        className={s.offer}
        aria-disabled={disabled}
        onClick={() => !disabled && onBuy()}
      >
        {icon}
        <div>
          <b>{name}</b>
          <small style={{ color }}>{label}</small>
        </div>
        <Cost amount={cost} />
      </button>
    </Tooltip>
  );
}
