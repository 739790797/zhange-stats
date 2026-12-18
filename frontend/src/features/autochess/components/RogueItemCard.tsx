import type { ReactNode, Ref } from "react";
import { RARITY_META, isBossOnlyTraitItem } from "../data/items";
import { TRAIT_MAP } from "../data/traits";
import { resolveRogueItemIconAsset } from "../engine/assetLoader";
import type { RogueItemDefinition, StatModifier } from "../engine/types";
import { ITEM_TRIGGER_LABELS } from "../model/codexModel";
import { modifierEntries, type DisplayModifiers } from "../model/statInfo";
import { Glyph, Modifiers } from "./BridgeIcons";
import { PixelAssetIcon } from "./PixelAssetIcon";
import { RichStatText } from "./RichStatText";
import styles from "./RogueItemCard.module.css";

interface RogueItemCardProps {
  item: RogueItemDefinition;
  compact?: boolean;
  highlighted?: boolean;
  shattered?: boolean;
  cardRef?: Ref<HTMLDivElement>;
  className?: string;
  footer?: ReactNode;
}

function getNumericUnitBuffModifiers(item: RogueItemDefinition): DisplayModifiers | null {
  if (item.consumableEffect?.kind !== "apply_unit_buff") return null;
  const { ironDiscipline: _aura, ...numericBuffs } = item.consumableEffect.buffs;
  const filtered: StatModifier = numericBuffs;
  return modifierEntries(filtered).length > 0 ? filtered : null;
}

export function RogueItemCard({
  item,
  compact = false,
  highlighted = false,
  shattered = false,
  cardRef,
  className,
  footer,
}: RogueItemCardProps) {
  const rarityMeta = RARITY_META[item.rarity];
  const icon = resolveRogueItemIconAsset(item.id, { shattered });
  const bossOnly = isBossOnlyTraitItem(item.id);
  const grantedTrait = item.grantsTraitPoint ? TRAIT_MAP[item.grantsTraitPoint] : undefined;
  const unitBuffModifiers = getNumericUnitBuffModifiers(item);
  const hasTeamModifiers = Boolean(item.teamStats && modifierEntries(item.teamStats).length > 0);
  const hasNextBattleModifiers =
    item.consumableEffect?.kind === "next_battle_buff" &&
    modifierEntries(item.consumableEffect.stats).length > 0;

  return (
    <div
      ref={cardRef}
      data-rogue-item-card={item.id}
      className={[
        styles.card,
        compact ? styles.cardCompact : "",
        highlighted ? styles.cardHighlighted : "",
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ borderTopColor: rarityMeta.color }}
    >
      <div className={styles.topRow}>
        <div className={styles.iconBox}>
          <PixelAssetIcon
            url={icon.url}
            secondaryUrl={icon.secondaryUrl}
            alt={item.name}
            size={compact ? 52 : 62}
            accentColor={rarityMeta.color}
          />
        </div>
        <div className={styles.metaCol}>
          <div className={styles.nameCostRow}>
            <span className={styles.name}>{item.name}</span>
            <span className={styles.costBadge}>
              <Glyph id="gold" size={12} color="#ffc65c" />
              <span>{item.cost} 金</span>
            </span>
          </div>

          <div className={styles.tagRow}>
            <span
              className={styles.tagPill}
              style={{
                borderColor: rarityMeta.color,
                color: rarityMeta.color,
              }}
            >
              {rarityMeta.label}
            </span>
            {bossOnly && (
              <span className={`${styles.tagPill} ${styles.bossPill}`}>Boss 专属羁绊</span>
            )}
          </div>

          <div className={styles.tagRow}>
            <span
              className={`${styles.tagPill} ${item.unique ? styles.uniquePill : styles.stackablePill}`}
            >
              {item.unique ? "独特" : "可叠加"}
            </span>
            <span className={styles.tagPill}>{ITEM_TRIGGER_LABELS[item.trigger]}</span>
            {grantedTrait && (
              <span className={`${styles.tagPill} ${styles.traitPill}`}>
                {grantedTrait.name} +1
              </span>
            )}
          </div>
        </div>
      </div>

      <div className={styles.effectBox}>
        <div className={styles.effectDesc}>
          <RichStatText text={item.description} />
        </div>

        {(hasTeamModifiers || hasNextBattleModifiers || unitBuffModifiers) && (
          <div className={styles.modifiersWrap}>
            {hasTeamModifiers && item.teamStats && (
              <span>
                <Modifiers stats={item.teamStats} />
              </span>
            )}
            {hasNextBattleModifiers && item.consumableEffect?.kind === "next_battle_buff" && (
              <span>
                <Modifiers stats={item.consumableEffect.stats} />
              </span>
            )}
            {unitBuffModifiers && (
              <span>
                <Modifiers stats={unitBuffModifiers} />
              </span>
            )}
          </div>
        )}
      </div>

      {footer && <div className={styles.footer}>{footer}</div>}
    </div>
  );
}
