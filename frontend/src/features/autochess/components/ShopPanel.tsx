import { getSignatureWeaponForUnit } from "../data/equipment";
import { isMihoyoUnit } from "../data/units";
import {
  useEffect,
  useMemo,
  useState,
  type DragEvent,
  type ReactNode,
  type CSSProperties,
} from "react";
import { Modal } from "antd";
import { type TraitId, type UnitCost } from "../engine/types";
import { EQUIPMENT_KIND_LABELS } from "../model/codexModel";
import { DRAG_MIME_TYPE, decodeDragPayload, type AutochessDragPayload } from "../model/dragPayload";
import { previewRecruit, previewUnitSell } from "../model/prepPreview";
import {
  Glyph,
  EquipmentMark,
  TraitMark,
  EquipmentTooltipContent,
  TraitTooltipContent,
} from "./BridgeIcons";
import { UnitTooltipCard } from "./UnitTooltipCard";
import s from "./Bridge.module.css";
import { Button, Progress, Space, Tag, Tooltip } from "antd";
import { GiftOutlined } from "@ant-design/icons";
import { FreeMarketPanel } from "@/features/autochess/components/FreeMarketPanel";
import { PixelAssetIcon } from "@/features/autochess/components/PixelAssetIcon";
import { getLevelConfig } from "@/features/autochess/data/economy";
import { getEquipmentDef } from "@/features/autochess/data/equipment";
import { COST_COLORS, ROLE_META, TRAIT_MAP } from "@/features/autochess/data/traits";
import { getUnitDef } from "@/features/autochess/data/units";
import {
  DEFAULT_FRIEND_DISPLAY_STRATEGY,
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
  buyShopEquipment,
  getEffectiveMaxPopulation,
  isPrepManagementPhase,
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
  dragPayload?: AutochessDragPayload | null;
  mihoyoTier: number;
  hasBoardMihoyo: boolean;
  freeMarketTier: number;
  friendDisplayStrategy?: FriendDisplayStrategy;
  gachaGoldHighlight?: boolean;
  liquidationAlertText?: string | null;
  ownedUnitIds?: ReadonlySet<string>;
  onHoverTraits?: (traits: readonly TraitId[]) => void;
  onDragEndPayload?: () => void;
  onSellUnit?: (uid: string) => void;
  onRefresh: () => void;
  onToggleLock: () => void;
  onToggleEquipmentLock?: () => void;
  systemPanel?: "market" | "gacha" | null;
  onSystemPanelChange?: (panel: "market" | "gacha" | null) => void;
  onBuyXp: () => void;
  onBuyUnit: (slot: number) => void;
  onBuyEquipment: (slot: number) => void;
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
  dragPayload = null,
  mihoyoTier,
  hasBoardMihoyo,
  freeMarketTier,
  friendDisplayStrategy = DEFAULT_FRIEND_DISPLAY_STRATEGY,
  gachaGoldHighlight = false,
  liquidationAlertText = null,
  ownedUnitIds,
  onHoverTraits,
  onDragEndPayload,
  onSellUnit,
  onRefresh,
  onToggleLock,
  onToggleEquipmentLock,
  systemPanel,
  onSystemPanelChange,
  onBuyXp,
  onBuyUnit,
  onBuyEquipment,
  onPullMihoyo,
  onOpenStock,
  onCloseStock,
  onCloseAllStocks,
}: ShopPanelProps) {
  const lvlCfg = getLevelConfig(run.level);
  const refreshCost = run.freeRefreshesLeft > 0 ? 0 : run.rules.shopRefreshCost;
  const maxPop = getEffectiveMaxPopulation(run);
  const popFull = run.board.length >= maxPop;
  const bothShopsLocked = run.shop.locked && run.shop.equipmentLocked;
  const partialLockHint = run.shop.locked
    ? "仅刷新装备栏（棋子商店已锁定）"
    : run.shop.equipmentLocked
      ? "仅刷新棋子栏（装备商店已锁定）"
      : "同时刷新棋子与装备";

  const [internalPanel, setInternalPanel] = useState<"market" | "gacha" | null>(null);
  const panel = systemPanel !== undefined ? systemPanel : internalPanel;
  const setPanel = onSystemPanelChange ?? setInternalPanel;
  const [hoveredCardTrait, setHoveredCardTrait] = useState<{
    slot: number;
    traitId: TraitId;
  } | null>(null);
  const canTrade = freeMarketTier >= 2 || run.freeMarket.positions.length > 0;
  const bannerUnits = [
    ...new Set(run.board.filter((u) => isMihoyoUnit(u.unitId)).map((u) => u.unitId)),
  ];
  const canPull = mihoyoTier >= 2;
  const resolvedOwnedUnitIds =
    ownedUnitIds ?? new Set([...run.board, ...run.bench].map((u) => u.unitId));
  const cards = useMemo(
    () => run.shop.units.map((offer) => previewRecruit(run, offer, counts)),
    [run, counts],
  );
  const active = visible && !disabled && !run.pendingRecruit;
  const odds = lvlCfg.shopOdds.map((rate, i) => `${i + 1}费 ${rate}%`).join(" · ");
  const [sellDropActive, setSellDropActive] = useState(false);

  const sellPreview = useMemo(() => {
    if (
      !active ||
      !dragPayload ||
      (dragPayload.kind !== "board_unit" && dragPayload.kind !== "bench_unit")
    ) {
      return null;
    }
    const result = previewUnitSell(run, dragPayload.uid);
    return result && !result.error ? result : null;
  }, [active, dragPayload, run]);

  useEffect(() => {
    if (!sellPreview) setSellDropActive(false);
  }, [sellPreview]);

  const handleShopDragOver = (e: DragEvent<HTMLElement>) => {
    if (!sellPreview) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (!sellDropActive) setSellDropActive(true);
  };

  const handleShopDragLeave = (e: DragEvent<HTMLElement>) => {
    if (!sellDropActive) return;
    const related = e.relatedTarget as Node | null;
    if (related && e.currentTarget.contains(related)) return;
    if (!related && !(e.clientX === 0 && e.clientY === 0)) {
      const rect = e.currentTarget.getBoundingClientRect();
      if (
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom
      ) {
        return;
      }
    }
    setSellDropActive(false);
  };

  const handleShopDrop = (e: DragEvent<HTMLElement>) => {
    if (!sellPreview) return;
    e.preventDefault();
    setSellDropActive(false);
    const raw = e.dataTransfer.getData(DRAG_MIME_TYPE) || e.dataTransfer.getData("text/plain");
    const payload = decodeDragPayload(raw) ?? dragPayload;
    if (payload && (payload.kind === "board_unit" || payload.kind === "bench_unit")) {
      onSellUnit?.(payload.uid);
    }
    onDragEndPayload?.();
  };

  return (
    <>
      <section
        className={s.shop}
        aria-label="棋子商店"
        data-sell-ready={Boolean(sellPreview)}
        data-sell-active={Boolean(sellPreview && sellDropActive)}
      >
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
            trigger={["hover", "focus", "click"]}
            title={`当前出战人口 ${run.board.length} / ${maxPop}${run.rules.bonusPopulation > 0 ? `（含道具/纹章 +${run.rules.bonusPopulation}）` : ""}`}
          >
            <button
              type="button"
              className={`${s.shopPop} ${s.infoTrigger}`}
              data-full={popFull}
              aria-label={`当前出战人口 ${run.board.length} / ${maxPop}`}
            >
              <Glyph id="population" size={14} color={popFull ? "#ffc65c" : "#56d9f4"} />
              <span>
                <b>{run.board.length}</b>
                <small>/{maxPop}</small>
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
            {run.shop.locked ? "已锁棋子" : "锁定棋子"}
          </Button>
          <Tooltip
            title={
              bothShopsLocked
                ? "棋子与装备商店已全部锁定，请至少解锁一侧后刷新"
                : run.gold < refreshCost
                  ? "金币不足"
                  : run.freeRefreshesLeft > 0
                    ? `剩余 ${run.freeRefreshesLeft} 次免费刷新（${partialLockHint}）`
                    : partialLockHint
            }
          >
            <Button
              icon={<Glyph id={refreshCost ? "refresh" : "freeRefresh"} />}
              disabled={disabled || bothShopsLocked || run.gold < refreshCost}
              onClick={onRefresh}
            >
              刷新商店{" "}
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
            const hoveredTraitDef =
              hoveredCardTrait?.slot === offer.slot
                ? TRAIT_MAP[hoveredCardTrait.traitId]
                : undefined;
            const hoveredTraitCount = hoveredTraitDef ? (counts[hoveredTraitDef.id] ?? 0) : 0;
            return (
              <Tooltip
                zIndex={980}
                rootClassName={`${s.dragTip} ${hoveredTraitDef ? s.traitTipOverlay : s.unitTipOverlay}`}
                key={offer.slot}
                trigger={["hover", "focus"]}
                title={
                  sellPreview ? null : hoveredTraitDef ? (
                    <TraitTooltipContent
                      trait={hoveredTraitDef}
                      activeCount={hoveredTraitCount}
                      strategy={friendDisplayStrategy}
                      ownedUnitIds={resolvedOwnedUnitIds}
                    />
                  ) : (
                    <UnitTooltipCard def={def} strategy={friendDisplayStrategy} />
                  )
                }
              >
                <button
                  type="button"
                  className={s.card}
                  style={{ "--rarity": COST_COLORS[def.cost] } as CSSProperties}
                  data-promote={info.promoted}
                  aria-disabled={!!info.error || disabled}
                  onMouseEnter={() => {
                    if (!sellPreview) onHoverTraits?.(def.factions);
                  }}
                  onMouseLeave={() => {
                    setHoveredCardTrait((prev) => (prev?.slot === offer.slot ? null : prev));
                    onHoverTraits?.([]);
                  }}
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
                        <span
                          key={id}
                          className={s.cardTrait}
                          data-trait-id={id}
                          onMouseEnter={() => {
                            setHoveredCardTrait({ slot: offer.slot, traitId: id });
                            if (!sellPreview) onHoverTraits?.([id]);
                          }}
                          onMouseLeave={() => {
                            setHoveredCardTrait((prev) =>
                              prev?.slot === offer.slot && prev.traitId === id ? null : prev,
                            );
                            if (!sellPreview) onHoverTraits?.(def.factions);
                          }}
                        >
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
                      {def.growthKind && <Glyph id="growth" size={14} color="#4ade80" />}
                      {def.shopRequiresTrait && <Glyph id="intel" size={14} />}
                    </span>
                    <span>
                      {!isPrepManagementPhase(run.phase)
                        ? "非备战阶段"
                        : (info.error ??
                          (info.promoted
                            ? "可升星"
                            : info.owned
                              ? `持有 ${info.owned}`
                              : `余 ${run.pool[def.id] ?? 0}`))}
                    </span>
                  </div>
                </button>
              </Tooltip>
            );
          })}
        </div>
        {sellPreview && (
          <button
            type="button"
            tabIndex={-1}
            className={s.sellDropOverlay}
            aria-label={`松手出售 ${sellPreview.displayName}，可获得 ${sellPreview.sellGold} 金`}
            aria-live="polite"
            onDragOver={handleShopDragOver}
            onDragLeave={handleShopDragLeave}
            onDrop={handleShopDrop}
          >
            <div className={s.sellDropBox}>
              <div className={s.sellDropTitle}>
                <Glyph id="gold" size={20} />
                <span>
                  {sellDropActive ? "松手出售 " : "拖至此处出售 "}
                  <strong>
                    {sellPreview.displayName} {"★".repeat(sellPreview.star)}
                  </strong>
                </span>
                <span className={s.sellDropGold}>+{sellPreview.sellGold} 金</span>
              </div>
              <div className={s.sellDropMeta}>
                {sellPreview.equipmentIds.length > 0 ? (
                  <>
                    <span>将自动卸下 {sellPreview.equipmentIds.length} 件装备退回背包：</span>
                    <span className={s.sellDropGear}>
                      {sellPreview.equipmentIds.map((token, idx) => (
                        <EquipmentMark key={`${token}-${idx}`} token={token} size={20} />
                      ))}
                    </span>
                  </>
                ) : (
                  <span>出售后返还棋子拷贝数至牌库并立即结算金币</span>
                )}
              </div>
            </div>
          </button>
        )}
      </section>
      <aside className={s.right} aria-label="物资与出战">
        {bag}
        <section className={s.goods}>
          <h2>
            <Glyph id="equipment" />
            装备商店
            <small>6 栏位</small>
            <Button
              size="small"
              className={s.goodsLockBtn}
              aria-pressed={run.shop.equipmentLocked}
              icon={<Glyph id={run.shop.equipmentLocked ? "lock" : "unlock"} size={13} />}
              disabled={disabled}
              onClick={() => onToggleEquipmentLock?.()}
            >
              {run.shop.equipmentLocked ? "已锁装备" : "锁定装备"}
            </Button>
          </h2>
          {run.shop.equipment.map((o) => {
            const eqDef = o.equipmentId ? getEquipmentDef(o.equipmentId) : undefined;
            const isUnitOffer = o.offerKind === "unit" || (!o.equipmentId && Boolean(o.unitId));
            const unitDef = isUnitOffer && o.unitId ? getUnitDef(o.unitId) : undefined;
            if (o.purchased || (!eqDef && !unitDef)) {
              return (
                <div key={o.slot} className={s.sold}>
                  {o.purchased ? "已购买" : "暂无装备"}
                </div>
              );
            }

            const isAgentSlotZero =
              o.slot === 0 &&
              (counts.agent ?? 0) >= 2 &&
              (eqDef?.shopRequiresTrait === "agent" || unitDef?.shopRequiresTrait === "agent");

            if (unitDef) {
              const buyPreview = buyShopEquipment(run, o.slot);
              const sprite = resolveUnitSpriteAsset({
                unitId: unitDef.id,
                role: unitDef.role,
                isFriendUnit: unitDef.isFriendUnit,
                spriteKey: unitDef.spriteKey,
                avatarUrl: unitDef.avatarUrl,
                strategy: friendDisplayStrategy,
              });
              const ownedCopies = [...run.board, ...run.bench].filter(
                (u) => u.unitId === unitDef.id,
              );
              const willStarUp = ownedCopies.filter((u) => u.star === 1).length >= 2;
              const unitOfferLabel = isAgentSlotZero ? "特工首格专属 · 隐藏棋子" : "特工隐藏棋子";
              return (
                <Offer
                  key={o.slot}
                  cost={o.cost}
                  disabled={disabled || Boolean(buyPreview.error)}
                  agentSlot={isAgentSlotZero}
                  color={isAgentSlotZero ? "#fb923c" : undefined}
                  name={unitDef.name}
                  icon={
                    <PixelAssetIcon
                      url={sprite.url}
                      alt={unitDef.name}
                      size={32}
                      isUnitSprite
                      accentColor={COST_COLORS[unitDef.cost]}
                      fallbackLabel={unitDef.name.slice(0, 1)}
                    />
                  }
                  onBuy={() => onBuyEquipment(o.slot)}
                  onMouseEnter={() => onHoverTraits?.(unitDef.factions)}
                  onMouseLeave={() => onHoverTraits?.([])}
                  label={willStarUp ? `${unitOfferLabel} · 可升星` : unitOfferLabel}
                  tooltipRootClassName={`${s.dragTip} ${s.unitTipOverlay}`}
                  tooltipContent={
                    <UnitTooltipCard
                      def={unitDef}
                      cost={unitDef.cost}
                      strategy={friendDisplayStrategy}
                      footer={
                        !isPrepManagementPhase(run.phase)
                          ? "非备战阶段暂不可购买"
                          : buyPreview.error
                            ? buyPreview.error
                            : isAgentSlotZero
                              ? "特工(2+) 激活：商店第 1 格固定刷新特工专属装备或隐藏无人机（未锁定时生效）"
                              : undefined
                      }
                      hint={
                        !buyPreview.error && isPrepManagementPhase(run.phase)
                          ? willStarUp
                            ? "点击招募并自动升星至备战席"
                            : "点击招募隐藏无人机至备战席"
                          : undefined
                      }
                    />
                  }
                />
              );
            }

            const eq = eqDef!;
            const offerKindLabel = isAgentSlotZero
              ? "特工首格专属"
              : eq.kind === "component"
                ? "散件"
                : EQUIPMENT_KIND_LABELS[eq.kind];
            return (
              <Offer
                key={o.slot}
                cost={o.cost}
                disabled={disabled || run.gold < o.cost}
                agentSlot={isAgentSlotZero}
                color={isAgentSlotZero ? "#fb923c" : undefined}
                name={eq.name}
                icon={<EquipmentMark token={eq.id} size={32} />}
                onBuy={() => onBuyEquipment(o.slot)}
                label={offerKindLabel}
                tooltipRootClassName={`${s.dragTip} ${s.recipeTipOverlay}`}
                tooltipContent={
                  <EquipmentTooltipContent
                    token={eq.id}
                    kindLabel={offerKindLabel}
                    insufficientGold={run.gold < o.cost}
                    extraHint={
                      !isPrepManagementPhase(run.phase)
                        ? "非备战阶段暂不可购买"
                        : isAgentSlotZero
                          ? "特工(2+) 激活：商店第 1 格固定刷新特工专属装备或隐藏无人机（未锁定时生效）"
                          : undefined
                    }
                  />
                }
              />
            );
          })}
        </section>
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
  agentSlot,
  cost,
  label,
  tooltipRootClassName,
  tooltipContent,
  onBuy,
  onMouseEnter,
  onMouseLeave,
  color,
}: {
  name: string;
  icon: ReactNode;
  disabled: boolean;
  agentSlot?: boolean;
  cost: number;
  label: string;
  tooltipRootClassName: string;
  tooltipContent: ReactNode;
  onBuy: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  color?: string;
}) {
  return (
    <Tooltip
      zIndex={980}
      placement="left"
      rootClassName={tooltipRootClassName}
      trigger={["hover", "focus"]}
      title={tooltipContent}
    >
      <button
        type="button"
        className={s.offer}
        data-agent-slot={agentSlot ? "true" : undefined}
        aria-disabled={disabled}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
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
