import { TraitMark, Modifiers } from "../BridgeIcons";
import { useEffect, useMemo, useRef, useState } from "react";
import { Input, Tag } from "antd";
import { ArrowRightOutlined, SearchOutlined } from "@ant-design/icons";
import { PixelAssetIcon } from "@/features/autochess/components/PixelAssetIcon";
import { EQUIPMENT_MAP } from "@/features/autochess/data/equipment";
import {
  RARITY_META,
  ROGUE_ITEM_MAP,
  getMilestoneRarityPool,
} from "@/features/autochess/data/items";
import { TRAIT_MAP } from "@/features/autochess/data/traits";
import { resolveRogueItemIconAsset } from "@/features/autochess/engine/assetLoader";
import type { ItemRarity, RogueItemTrigger, TraitId } from "@/features/autochess/engine/types";
import {
  ITEM_TRIGGER_LABELS,
  filterCodexItems,
  formatStatModifierChips,
  getRogueItemKindSummary,
} from "@/features/autochess/model/codexModel";
import styles from "@/features/autochess/components/codex/Codex.module.css";

interface CodexItemsSectionProps {
  focusedItemId?: string | null;
  onNavigateToTrait: (traitId: TraitId) => void;
  onNavigateToEquipment: (equipmentId: string) => void;
}

const RARITY_ORDER: readonly ItemRarity[] = ["common", "rare", "epic", "legendary"] as const;

export function CodexItemsSection({
  focusedItemId,
  onNavigateToTrait,
  onNavigateToEquipment,
}: CodexItemsSectionProps) {
  const [triggerFilter, setTriggerFilter] = useState<RogueItemTrigger | "all">("all");
  const [rarityFilter, setRarityFilter] = useState<ItemRarity | "all">("all");
  const [soulsOnly, setSoulsOnly] = useState(false);
  const [search, setSearch] = useState("");
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!focusedItemId || !ROGUE_ITEM_MAP[focusedItemId]) return;
    setTriggerFilter("all");
    setRarityFilter("all");
    setSoulsOnly(false);
    setSearch("");
    const timer = window.setTimeout(() => {
      const el = cardRefs.current[focusedItemId];
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [focusedItemId]);

  const items = useMemo(
    () =>
      filterCodexItems({
        trigger: triggerFilter,
        rarity: rarityFilter,
        soulsOnly,
        search,
      }).sort((a, b) => RARITY_ORDER.indexOf(a.rarity) - RARITY_ORDER.indexOf(b.rarity)),
    [triggerFilter, rarityFilter, soulsOnly, search],
  );

  return (
    <div className={styles.codexShell}>
      <div className={styles.noteBanner}>
        商店第三栏道具池权重：R1~R4（65% 普 / 30% 稀 / 5% 史）、R5~R10（38% 普 / 42% 稀 / 18% 史 /
        2% 传）、R11~R15（20% 普 / 38% 稀 / 32% 史 / 10% 传）、R16+（12% 普 / 28% 稀 / 40% 史 / 20%
        传）。场上激活 ≥2 的阵营对应之魂/猎头/礼盒享有 2.5 倍倾向加权。Boss 里程碑掉落：R10{" "}
        {getMilestoneRarityPool(10).label} · R15 {getMilestoneRarityPool(15).label} · R20{" "}
        {getMilestoneRarityPool(20).label}。
      </div>

      <div className={styles.filterPanel}>
        <div className={styles.filterRow}>
          <Input
            allowClear
            size="small"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            prefix={<SearchOutlined />}
            placeholder="搜索道具名称 / 效果 / 对应阵营..."
            style={{ width: 250 }}
          />
          <div className={styles.filterGroup}>
            <span className={styles.filterLabel}>类型：</span>
            {(
              [
                ["all", "全部 34"],
                ["passive", "常驻遗物"],
                ["consumable", "主动消耗品"],
                ["instant", "获取即效"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`${styles.filterPill} ${triggerFilter === key ? styles.filterPillActive : ""}`}
                onClick={() => setTriggerFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`${styles.filterPill} ${soulsOnly ? styles.filterPillActive : ""}`}
            onClick={() => setSoulsOnly((prev) => !prev)}
          >
            仅看阵营之魂 (8)
          </button>

          <span className={styles.resultCountText}>显示 {items.length} 件道具</span>
        </div>

        <div className={styles.filterRow}>
          <div className={styles.filterGroup}>
            <span className={styles.filterLabel}>稀有度：</span>
            <button
              type="button"
              className={`${styles.filterPill} ${rarityFilter === "all" ? styles.filterPillActive : ""}`}
              onClick={() => setRarityFilter("all")}
            >
              全部
            </button>
            {RARITY_ORDER.map((rarity) => {
              const meta = RARITY_META[rarity];
              const active = rarityFilter === rarity;
              return (
                <button
                  key={rarity}
                  type="button"
                  className={`${styles.filterPill} ${active ? styles.filterPillActive : ""}`}
                  style={active ? { borderColor: meta.color, color: "#f8fafc" } : undefined}
                  onClick={() => setRarityFilter((prev) => (prev === rarity ? "all" : rarity))}
                >
                  <span className={styles.colorDot} style={{ backgroundColor: meta.color }} />
                  <span>{meta.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {items.length === 0 && (
        <div className={styles.noteBanner}>没有符合筛选条件的道具，请调整筛选。</div>
      )}
      <div className={styles.itemsGrid}>
        {items.map((item) => {
          const rarityMeta = RARITY_META[item.rarity];
          const icon = resolveRogueItemIconAsset(item.id);
          const teamChips = item.teamStats ? formatStatModifierChips(item.teamStats) : [];
          const nextBuffChips =
            item.consumableEffect?.kind === "next_battle_buff"
              ? formatStatModifierChips(item.consumableEffect.stats)
              : [];
          const grantedTrait = item.grantsTraitPoint ? TRAIT_MAP[item.grantsTraitPoint] : undefined;
          const grantedEquip = item.runEffect?.grantEquipmentId
            ? EQUIPMENT_MAP[item.runEffect.grantEquipmentId]
            : undefined;
          const isHighlighted = focusedItemId === item.id;

          return (
            <div
              key={item.id}
              ref={(el) => {
                cardRefs.current[item.id] = el;
              }}
              className={`${styles.itemCard} ${isHighlighted ? styles.cardHighlighted : ""}`}
              style={{ borderTopColor: rarityMeta.color }}
            >
              <div className={styles.equipHeader}>
                <PixelAssetIcon
                  url={icon.url}
                  secondaryUrl={icon.secondaryUrl}
                  alt={item.name}
                  size={62}
                  accentColor={rarityMeta.color}
                />
                <div className={styles.equipTitleMeta}>
                  <div className={styles.equipName}>{item.name}</div>
                  <div className={styles.unitCardSubRow}>
                    <Tag
                      color={rarityMeta.color}
                      style={{ margin: 0, fontSize: 12, lineHeight: "16px" }}
                    >
                      {rarityMeta.label}
                    </Tag>
                    <Tag style={{ margin: 0, fontSize: 12, lineHeight: "16px" }}>
                      {ITEM_TRIGGER_LABELS[item.trigger]}
                    </Tag>
                    <Tag color="gold" style={{ margin: 0, fontSize: 12, lineHeight: "16px" }}>
                      {item.cost} 金
                    </Tag>
                  </div>
                </div>
              </div>

              <span className={styles.statName}>{getRogueItemKindSummary(item)}</span>

              {(teamChips.length > 0 || nextBuffChips.length > 0) && (
                <div className={styles.statChipWrap}>
                  {teamChips.length > 0 && item.teamStats && (
                    <span>
                      全队 <Modifiers stats={item.teamStats} />
                    </span>
                  )}
                  {nextBuffChips.length > 0 &&
                    item.consumableEffect?.kind === "next_battle_buff" && (
                      <span>
                        下场 <Modifiers stats={item.consumableEffect.stats} />
                      </span>
                    )}
                </div>
              )}

              <div className={styles.inspectorBodyText}>{item.description}</div>

              {(grantedTrait || grantedEquip) && (
                <div className={styles.memberStrip}>
                  {grantedTrait && (
                    <button
                      type="button"
                      className={styles.clickableChipBtn}
                      style={{ borderColor: grantedTrait.color }}
                      onClick={() => onNavigateToTrait(grantedTrait.id)}
                    >
                      <TraitMark id={grantedTrait.id} />
                      <span>计数 +1：{grantedTrait.name}</span>
                      <ArrowRightOutlined style={{ fontSize: 12, color: "#94a3b8" }} />
                    </button>
                  )}
                  {grantedEquip && (
                    <button
                      type="button"
                      className={styles.clickableChipBtn}
                      onClick={() => onNavigateToEquipment(grantedEquip.id)}
                    >
                      <span>查看装备：{grantedEquip.name}</span>
                      <ArrowRightOutlined style={{ fontSize: 12, color: "#94a3b8" }} />
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
