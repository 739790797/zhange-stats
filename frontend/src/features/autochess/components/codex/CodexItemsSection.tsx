import { RogueItemCard } from "@/features/autochess/components/RogueItemCard";
import { TraitMark } from "../BridgeIcons";
import { useEffect, useMemo, useRef, useState } from "react";
import { Input } from "antd";
import { ArrowRightOutlined, SearchOutlined } from "@ant-design/icons";
import { EQUIPMENT_MAP } from "@/features/autochess/data/equipment";
import {
  RARITY_META,
  ROGUE_ITEM_MAP,
  getMilestoneRarityPool,
} from "@/features/autochess/data/items";
import { TRAIT_MAP } from "@/features/autochess/data/traits";
import type { ItemRarity, RogueItemTrigger, TraitId } from "@/features/autochess/engine/types";
import { filterCodexItems } from "@/features/autochess/model/codexModel";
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
  const [uniqueFilter, setUniqueFilter] = useState<"all" | "unique" | "stackable">("all");
  const [soulsOnly, setSoulsOnly] = useState(false);
  const [search, setSearch] = useState("");
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!focusedItemId || !ROGUE_ITEM_MAP[focusedItemId]) return;
    setTriggerFilter("all");
    setRarityFilter("all");
    setUniqueFilter("all");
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
        unique: uniqueFilter,
        soulsOnly,
        search,
      }).sort((a, b) => RARITY_ORDER.indexOf(a.rarity) - RARITY_ORDER.indexOf(b.rarity)),
    [triggerFilter, rarityFilter, uniqueFilter, soulsOnly, search],
  );

  return (
    <div className={styles.codexShell}>
      <div className={styles.noteBanner}>
        道具获取途径：① <strong>每次战斗后战利品清单三选一</strong>（常规池共 31
        件，胜场比败/平享有更高稀有度权重）；② <strong>神秘商店节点</strong>左两排 10 格货架固定按{" "}
        <strong>4 普通 / 3 稀有 / 2 史诗 / 1 传说</strong> 摆满（不刷新）；③{" "}
        <strong>营火探索</strong>三选一。标注【<strong>独特</strong>
        】的道具每局至多获得 1 件且不会再刷出；【<strong>可叠加</strong>
        】道具可多次获取并在持有栏合并计数。
        <strong>8 个羁绊之魂 + 3 个阵营转职礼盒（共 11 件）仅在 Boss 战后奖励出现</strong>。各章
        Boss 战利品：Act 1 {getMilestoneRarityPool(10).label} · Act 2{" "}
        {getMilestoneRarityPool(15).label} · Act 3 {getMilestoneRarityPool(20).label}。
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
                ["all", "全部 42"],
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

          <div className={styles.filterGroup}>
            <span className={styles.filterLabel}>获取：</span>
            {(
              [
                ["all", "不限"],
                ["unique", "仅独特"],
                ["stackable", "可叠加"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`${styles.filterPill} ${uniqueFilter === key ? styles.filterPillActive : ""}`}
                onClick={() => setUniqueFilter(key)}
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
          const grantedTrait = item.grantsTraitPoint ? TRAIT_MAP[item.grantsTraitPoint] : undefined;
          const grantedEquip = item.runEffect?.grantEquipmentId
            ? EQUIPMENT_MAP[item.runEffect.grantEquipmentId]
            : undefined;
          const isHighlighted = focusedItemId === item.id;

          return (
            <RogueItemCard
              key={item.id}
              item={item}
              highlighted={isHighlighted}
              cardRef={(el) => {
                cardRefs.current[item.id] = el;
              }}
              footer={
                grantedTrait || grantedEquip ? (
                  <>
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
                  </>
                ) : undefined
              }
            />
          );
        })}
      </div>
    </div>
  );
}
