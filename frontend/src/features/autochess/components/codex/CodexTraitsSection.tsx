import { Glyph } from "../BridgeIcons";
import { RichStatText } from "../RichStatText";
import { useEffect, useMemo, useRef, useState } from "react";
import { Input, Tag } from "antd";
import { SearchOutlined } from "@ant-design/icons";
import { PixelAssetIcon } from "@/features/autochess/components/PixelAssetIcon";
import { COST_COLORS, TRAIT_CATEGORY_LABELS } from "@/features/autochess/data/traits";
import {
  resolveEquipmentIconAsset,
  resolveRogueItemIconAsset,
  resolveTraitIconAsset,
  resolveUnitSpriteAsset,
} from "@/features/autochess/engine/assetLoader";
import type {
  FriendDisplayStrategy,
  TraitCategory,
  TraitId,
} from "@/features/autochess/engine/types";
import {
  filterCodexTraits,
  getEmblemsForTrait,
  getSoulsForTrait,
  getUnitsForTrait,
} from "@/features/autochess/model/codexModel";
import styles from "@/features/autochess/components/codex/Codex.module.css";

interface CodexTraitsSectionProps {
  friendDisplayStrategy: FriendDisplayStrategy;
  focusedTraitId?: TraitId | null;
  onNavigateToUnit: (unitId: string) => void;
  onNavigateToEquipment: (equipmentId: string) => void;
  onNavigateToItem: (itemId: string) => void;
}

const TRAIT_SPECIAL_NOTES: Readonly<Partial<Record<TraitId, string>>> = {
  mihoyo:
    "米卫兵共有 7 枚棋子，激活 8 羁绊可通过【原石纠缠之缘】纹章（金铲铲 + 拳套合成或 Boss 礼盒获取）或【648 大保底凭证】之魂（仅在各章 Boss 战后战利品三选一出现，场上 ≥2 米卫兵时显著提升该道具权重）；激活 2+ 解锁双卡池与下战阵容透视。",
  agent:
    "激活 2 特工后，隐藏特工棋子（突击无人机、治疗无人机）与 4 件特工奇特装备仅在装备商店第 1 格固定池均匀轮换刷新（棋子卡池与装备商店第 2~6 格均不刷出；5 费治疗无人机需玩家 ≥ 6 级解锁）。",
  free_market:
    "激活 2/4/6 后在商店解锁股票交易所（做多 / 2~3x 杠杆 / 做空）；若上场降至 <2 则停盘冻结但可平仓变现。",
  uesugi:
    "继承支持跨代递归叠加（含阵亡者此前继承到的属性）；6 上杉继承比例为 85%，转交装备可突破单卡 3 件装备上限并继承特效与次级属性（不重复叠加已按比例继承的核心属性）。",
  gongan:
    "监狱放逐为完全离场状态且无视任何韧性减免；若敌方全员均处于入狱状态则会提前释放避免死锁。",
  wol: "极限技条独立于普通法力值槽（开局 20，每秒 +2，光战施法 +8，满 100 触发一次全屏极限技）。",
  rhodes: "每 5 次全队施法引爆的源石爆发属于无伤害来源环境魔法伤害，不会反向触发反伤。",
  tarkov: "每局采集战利品箱战后按最多 8 个折算金币；单场 ≥4 箱或 8 塔科夫额外保底掉落 1 件散件。",
};

export function CodexTraitsSection({
  friendDisplayStrategy,
  focusedTraitId,
  onNavigateToUnit,
  onNavigateToEquipment,
  onNavigateToItem,
}: CodexTraitsSectionProps) {
  const [categoryFilter, setCategoryFilter] = useState<TraitCategory | "all">("all");
  const [search, setSearch] = useState("");
  const cardRefs = useRef<Partial<Record<TraitId, HTMLDivElement | null>>>({});

  useEffect(() => {
    if (!focusedTraitId) return;
    setCategoryFilter("all");
    setSearch("");
    const timer = window.setTimeout(() => {
      const el = cardRefs.current[focusedTraitId];
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [focusedTraitId]);

  const traits = useMemo(
    () => filterCodexTraits({ category: categoryFilter, search }),
    [categoryFilter, search],
  );

  return (
    <div className={styles.codexShell}>
      <div className={styles.filterPanel}>
        <div className={styles.filterRow}>
          <Input
            allowClear
            size="small"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            prefix={<SearchOutlined />}
            placeholder="搜索羁绊名称或效果（如：监狱、继承、杠杆、暴击）..."
            style={{ width: 290 }}
          />
          <div className={styles.filterGroup}>
            <span className={styles.filterLabel}>分类：</span>
            {(
              [
                ["all", "全部 20"],
                ["faction", "核心阵营 (8)"],
                ["class", "常规职业 (8)"],
                ["high", "高阶特殊 (4)"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`${styles.filterPill} ${categoryFilter === key ? styles.filterPillActive : ""}`}
                onClick={() => setCategoryFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <span className={styles.resultCountText}>显示 {traits.length} 项羁绊</span>
        </div>
      </div>

      <div className={styles.traitsGrid}>
        {traits.map((tr) => {
          const icon = resolveTraitIconAsset(tr.id);
          const members = getUnitsForTrait(tr.id);
          const emblems = getEmblemsForTrait(tr.id);
          const souls = getSoulsForTrait(tr.id);
          const specialNote = TRAIT_SPECIAL_NOTES[tr.id];
          const isHighlighted = focusedTraitId === tr.id;

          return (
            <div
              key={tr.id}
              ref={(el) => {
                cardRefs.current[tr.id] = el;
              }}
              className={`${styles.traitDossierCard} ${isHighlighted ? styles.cardHighlighted : ""}`}
              style={{ borderLeftColor: tr.color }}
            >
              <div className={styles.traitDossierHeader}>
                <div className={styles.traitDossierIdentity}>
                  <PixelAssetIcon
                    url={icon.url}
                    secondaryUrl={icon.secondaryUrl}
                    alt={tr.name}
                    size={46}
                    accentColor={tr.color}
                  />
                  <div>
                    <div className={styles.traitDossierName}>{tr.name}</div>
                    <span className={styles.statName}>
                      {TRAIT_CATEGORY_LABELS[tr.category]} · {members.length} 枚关联棋子
                    </span>
                  </div>
                </div>
                <Tag color={tr.color} style={{ margin: 0 }}>
                  {tr.tiers.map((t) => t.count).join(" / ")}
                </Tag>
              </div>

              <div className={styles.traitDesc}>
                <RichStatText text={tr.description} />
              </div>

              <div className={styles.tierLadder}>
                {tr.tiers.map((tier) => (
                  <div key={tier.count} className={styles.tierLadderRow}>
                    <span className={styles.tierCountBadge}>{tier.count}</span>
                    <span>
                      <RichStatText text={tier.summary} />
                    </span>
                  </div>
                ))}
              </div>

              {specialNote && (
                <div className={styles.noteBanner}>
                  <RichStatText text={specialNote} />
                </div>
              )}

              <div>
                <div className={styles.subsectionMiniLabel}>
                  <Glyph id="units" /> 关联棋子
                </div>
                <div className={styles.memberStrip}>
                  {members.map((unit) => {
                    const sprite = resolveUnitSpriteAsset({
                      unitId: unit.id,
                      role: unit.role,
                      isFriendUnit: unit.isFriendUnit,
                      spriteKey: unit.spriteKey,
                      avatarUrl: unit.avatarUrl,
                      strategy: friendDisplayStrategy,
                    });
                    return (
                      <button
                        key={unit.id}
                        type="button"
                        className={styles.clickableChipBtn}
                        style={{ borderColor: COST_COLORS[unit.cost] }}
                        onClick={() => onNavigateToUnit(unit.id)}
                      >
                        <PixelAssetIcon
                          url={sprite.url}
                          alt={unit.name}
                          size={30}
                          isUnitSprite
                          accentColor={COST_COLORS[unit.cost]}
                        />
                        <span>{unit.name}</span>
                        <span style={{ color: COST_COLORS[unit.cost], fontSize: 12 }}>
                          {unit.cost}费
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {(emblems.length > 0 || souls.length > 0) && (
                <div>
                  <div className={styles.subsectionMiniLabel}>
                    <Glyph id="traits" /> 转职纹章与阵营之魂
                  </div>
                  <div className={styles.memberStrip}>
                    {emblems.map((eq) => {
                      const eqIcon = resolveEquipmentIconAsset(eq.id);
                      return (
                        <button
                          key={eq.id}
                          type="button"
                          className={styles.clickableChipBtn}
                          onClick={() => onNavigateToEquipment(eq.id)}
                        >
                          <PixelAssetIcon
                            url={eqIcon.url}
                            secondaryUrl={eqIcon.secondaryUrl}
                            badgeText={eqIcon.badgeText}
                            accentColor={eqIcon.accentColor}
                            alt={eq.name}
                            size={30}
                          />
                          <span>{eq.name}</span>
                        </button>
                      );
                    })}
                    {souls.map((item) => {
                      const itemIcon = resolveRogueItemIconAsset(item.id);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={styles.clickableChipBtn}
                          onClick={() => onNavigateToItem(item.id)}
                        >
                          <PixelAssetIcon
                            url={itemIcon.url}
                            secondaryUrl={itemIcon.secondaryUrl}
                            alt={item.name}
                            size={30}
                            accentColor={tr.color}
                          />
                          <span>{item.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
