import { Glyph, Modifiers } from "../BridgeIcons";
import { RichStatText } from "../RichStatText";
import { useEffect, useMemo, useRef, useState } from "react";
import { Input, Tag } from "antd";
import { ArrowRightOutlined, SearchOutlined } from "@ant-design/icons";
import { PixelAssetIcon } from "@/features/autochess/components/PixelAssetIcon";
import {
  COMPONENT_IDS,
  CONSTELLATION_TIER_LABELS,
  EQUIPMENT_MAP,
  type ComponentId,
} from "@/features/autochess/data/equipment";
import { TRAIT_MAP } from "@/features/autochess/data/traits";
import { getUnitDef } from "@/features/autochess/data/units";
import { resolveEquipmentIconAsset } from "@/features/autochess/engine/assetLoader";
import type { EquipmentDefinition, TraitId } from "@/features/autochess/engine/types";
import {
  type CodexEquipmentCategory,
  EQUIPMENT_KIND_LABELS,
  filterCodexEquipment,
  findCraftOptionsForComponent,
  formatEquipmentEffectBadge,
  formatStatModifierChips,
} from "@/features/autochess/model/codexModel";
import styles from "@/features/autochess/components/codex/Codex.module.css";

interface CodexEquipmentSectionProps {
  focusedEquipmentId?: string | null;
  onNavigateToUnit: (unitId: string) => void;
  onNavigateToTrait: (traitId: TraitId) => void;
}

const KIND_ACCENT_COLOR: Readonly<Record<EquipmentDefinition["kind"], string>> = {
  component: "#94a3b8",
  completed: "#38bdf8",
  emblem: "#c084fc",
  crown: "#fbbf24",
  special: "#f97316",
  signature: "#ec4899",
};

export function CodexEquipmentSection({
  focusedEquipmentId,
  onNavigateToUnit,
  onNavigateToTrait,
}: CodexEquipmentSectionProps) {
  const [category, setCategory] = useState<CodexEquipmentCategory>("all");
  const [componentFilter, setComponentFilter] = useState<ComponentId | "all">("all");
  const [workbenchComp, setWorkbenchComp] = useState<ComponentId>("sword");
  const [search, setSearch] = useState("");
  const [highlightedId, setHighlightedId] = useState<string | null>(focusedEquipmentId ?? null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const focusEquipmentCard = (eqId: string) => {
    setHighlightedId(eqId);
    window.setTimeout(() => {
      const el = cardRefs.current[eqId];
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 60);
  };

  useEffect(() => {
    if (!focusedEquipmentId || !EQUIPMENT_MAP[focusedEquipmentId]) return;
    setCategory("all");
    setComponentFilter("all");
    setSearch("");
    setHighlightedId(focusedEquipmentId);
    const timer = window.setTimeout(() => {
      const el = cardRefs.current[focusedEquipmentId];
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [focusedEquipmentId]);

  const craftOptions = useMemo(() => findCraftOptionsForComponent(workbenchComp), [workbenchComp]);

  const equipmentList = useMemo(
    () =>
      filterCodexEquipment({
        category,
        componentId: componentFilter,
        search,
      }),
    [category, componentFilter, search],
  );

  return (
    <div className={styles.codexShell}>
      {/* Interactive 7-Component Recipe Workbench */}
      <div className={styles.workbenchCard}>
        <div className={styles.workbenchHeader}>
          <span className={styles.workbenchTitle}>
            <Glyph id="craft" color="#ffc65c" size={21} /> 散件合成工作台
          </span>
          <span className={styles.statName}>选择散件查看配方 · 部分纹章仅限礼盒获取</span>
        </div>

        <div className={styles.workbenchCompRow}>
          {COMPONENT_IDS.map((compId) => {
            const compDef = EQUIPMENT_MAP[compId];
            if (!compDef) return null;
            const icon = resolveEquipmentIconAsset(compId);
            const active = workbenchComp === compId;
            return (
              <button
                key={compId}
                type="button"
                className={`${styles.workbenchCompBtn} ${active ? styles.workbenchCompBtnActive : ""}`}
                onClick={() => setWorkbenchComp(compId)}
              >
                <PixelAssetIcon
                  url={icon.url}
                  secondaryUrl={icon.secondaryUrl}
                  alt={compDef.name}
                  size={32}
                  accentColor={icon.accentColor}
                />
                <span>{compDef.name}</span>
              </button>
            );
          })}
        </div>

        <div className={styles.workbenchResultGrid}>
          {craftOptions.map(({ component, partner, result }) => {
            const compIcon = resolveEquipmentIconAsset(component.id);
            const partnerIcon = resolveEquipmentIconAsset(partner.id);
            const resIcon = resolveEquipmentIconAsset(result.id);
            return (
              <button
                key={result.id}
                type="button"
                className={styles.workbenchResultCard}
                onClick={() => {
                  setCategory("all");
                  setComponentFilter("all");
                  setSearch("");
                  focusEquipmentCard(result.id);
                }}
              >
                <div className={styles.workbenchFormulaRow}>
                  <PixelAssetIcon url={compIcon.url} alt={component.name} size={14} />
                  <span>{component.name}</span>
                  <span>+</span>
                  <PixelAssetIcon url={partnerIcon.url} alt={partner.name} size={14} />
                  <span>{partner.name}</span>
                </div>
                <div className={styles.workbenchResultNameRow}>
                  <PixelAssetIcon
                    url={resIcon.url}
                    secondaryUrl={resIcon.secondaryUrl}
                    badgeText={resIcon.badgeText}
                    accentColor={resIcon.accentColor}
                    alt={result.name}
                    size={36}
                  />
                  <span>{result.name}</span>
                  <span style={{ marginLeft: "auto", color: "#94a3b8", fontSize: 12 }}>
                    {result.cost}金
                  </span>
                </div>
                <span className={styles.statName}>
                  <RichStatText text={result.description} />
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Filters */}
      <div className={styles.filterPanel}>
        <div className={styles.filterRow}>
          <Input
            allowClear
            size="small"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            prefix={<SearchOutlined />}
            placeholder="搜索装备名 / 属性 / 配方散件 / 绑定角色..."
            style={{ width: 270 }}
          />
          <div className={styles.filterGroup}>
            <span className={styles.filterLabel}>类别：</span>
            {(
              [
                ["all", "全部 48"],
                ["component", "散件与铲 (7)"],
                ["completed", "合成大件 (21)"],
                ["emblem_crown", "纹章与冠冕 (9)"],
                ["special", "特工专属 (4)"],
                ["signature", "米卫兵专武 (7)"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`${styles.filterPill} ${category === key ? styles.filterPillActive : ""}`}
                onClick={() => setCategory(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <span className={styles.resultCountText}>显示 {equipmentList.length} 件装备</span>
        </div>

        <div className={styles.filterRow}>
          <div className={styles.filterGroup}>
            <span className={styles.filterLabel}>含指定散件：</span>
            <button
              type="button"
              className={`${styles.filterPill} ${componentFilter === "all" ? styles.filterPillActive : ""}`}
              onClick={() => setComponentFilter("all")}
            >
              不限
            </button>
            {COMPONENT_IDS.map((compId) => {
              const compDef = EQUIPMENT_MAP[compId];
              if (!compDef) return null;
              return (
                <button
                  key={compId}
                  type="button"
                  className={`${styles.filterPill} ${componentFilter === compId ? styles.filterPillActive : ""}`}
                  onClick={() => setComponentFilter((prev) => (prev === compId ? "all" : compId))}
                >
                  {compDef.name}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className={styles.noteBanner}>
        特殊装备获取说明：
        <strong>【华尔街席位证】</strong>（自由市场转职）与<strong>【原石纠缠之缘】</strong>
        （米卫兵转职）无金铲铲合成公式，仅可通过道具栏/里程碑传说礼盒获取；
        <strong>【奇特系列】</strong>需场上激活 2 特工后在商店装备栏刷出；
        <strong>【专武】</strong>由米卫兵专武卡池抽取，且同名专武可拖拽合并提升至 +6 命座（
        <RichStatText text={CONSTELLATION_TIER_LABELS.join(" / ")} />
        ）。
      </div>

      {/* Equipment Cards */}
      <div className={styles.equipGrid}>
        {equipmentList.map((eq) => {
          const icon = resolveEquipmentIconAsset(eq.id);
          const accent = KIND_ACCENT_COLOR[eq.kind];
          const statChips = formatStatModifierChips(eq.stats);
          const ownerUnit = eq.exclusiveUnitId ? getUnitDef(eq.exclusiveUnitId) : undefined;
          const grantedTrait = eq.grantsFaction ? TRAIT_MAP[eq.grantsFaction] : undefined;
          const isHighlighted = highlightedId === eq.id;

          return (
            <div
              key={eq.id}
              ref={(el) => {
                cardRefs.current[eq.id] = el;
              }}
              className={`${styles.equipCard} ${isHighlighted ? styles.cardHighlighted : ""}`}
              style={{ borderTopColor: accent }}
            >
              <div className={styles.equipHeader}>
                <PixelAssetIcon
                  url={icon.url}
                  secondaryUrl={icon.secondaryUrl}
                  badgeText={icon.badgeText}
                  accentColor={icon.accentColor ?? accent}
                  alt={eq.name}
                  size={62}
                />
                <div className={styles.equipTitleMeta}>
                  <div className={styles.equipName}>{eq.name}</div>
                  <div className={styles.unitCardSubRow}>
                    <Tag color={accent} style={{ margin: 0, fontSize: 12, lineHeight: "16px" }}>
                      {EQUIPMENT_KIND_LABELS[eq.kind]}
                    </Tag>
                    <Tag color="gold" style={{ margin: 0, fontSize: 12, lineHeight: "16px" }}>
                      {eq.cost} 金
                    </Tag>
                    {eq.shopRequiresTrait && (
                      <Tag color="orange" style={{ margin: 0, fontSize: 12, lineHeight: "16px" }}>
                        特工商店
                      </Tag>
                    )}
                    {eq.bonusPopulation && (
                      <Tag color="purple" style={{ margin: 0, fontSize: 12, lineHeight: "16px" }}>
                        +{eq.bonusPopulation} 人口上限
                      </Tag>
                    )}
                  </div>
                </div>
              </div>

              {eq.recipe ? (
                <div className={styles.recipeBadgeRow}>
                  <span className={styles.statName}>合成配方：</span>
                  {eq.recipe.map((compId, idx) => {
                    const comp = EQUIPMENT_MAP[compId];
                    const cIcon = resolveEquipmentIconAsset(compId);
                    return (
                      <span
                        key={`${eq.id}-${compId}-${idx}`}
                        style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                      >
                        {idx > 0 && <span>+</span>}
                        <PixelAssetIcon url={cIcon.url} alt={comp?.name ?? compId} size={23} />
                        <span>{comp?.name ?? compId}</span>
                      </span>
                    );
                  })}
                </div>
              ) : eq.kind === "emblem" ? (
                <span className={styles.statName}>获取途径：传说礼盒限定（不可用金铲铲合成）</span>
              ) : null}

              {statChips.length > 0 && (
                <div className={styles.statChipWrap}>
                  <Modifiers stats={eq.stats} />
                </div>
              )}

              {eq.effect && (
                <div className={styles.effectPill}>
                  <Glyph id="ad" /> 特效：
                  <RichStatText text={formatEquipmentEffectBadge(eq.effect)} />
                </div>
              )}

              <div className={styles.inspectorBodyText}>
                <RichStatText text={eq.description} />
              </div>

              {(ownerUnit || grantedTrait) && (
                <div className={styles.memberStrip}>
                  {ownerUnit && (
                    <button
                      type="button"
                      className={styles.clickableChipBtn}
                      onClick={() => onNavigateToUnit(ownerUnit.id)}
                    >
                      <span>限定佩戴：{ownerUnit.name}</span>
                      <ArrowRightOutlined style={{ fontSize: 12, color: "#94a3b8" }} />
                    </button>
                  )}
                  {grantedTrait && (
                    <button
                      type="button"
                      className={styles.clickableChipBtn}
                      style={{ borderColor: grantedTrait.color }}
                      onClick={() => onNavigateToTrait(grantedTrait.id)}
                    >
                      <span>赋予羁绊：{grantedTrait.name}</span>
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
