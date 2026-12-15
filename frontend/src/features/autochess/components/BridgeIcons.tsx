import type { CSSProperties } from "react";
import { Tooltip } from "antd";
import {
  modifierEntries,
  statInfo,
  statValue,
  type DisplayModifiers,
  type StatId,
} from "../model/statInfo";
import { TRAIT_CATEGORY_LABELS, TRAIT_MAP, COST_COLORS } from "../data/traits";
import { getUnitsForTrait } from "../model/codexModel";
import {
  DEFAULT_FRIEND_DISPLAY_STRATEGY,
  resolveEquipmentIconAsset,
  resolveTraitIconAsset,
  resolveUnitSpriteAsset,
} from "../engine/assetLoader";
import {
  getEquipmentDef,
  getEquipmentDisplayName,
  getEquipmentRecipesForItem,
} from "../data/equipment";
import type { FriendDisplayStrategy, TraitDefinition, TraitId } from "../engine/types";
import { Glyph, type GlyphId } from "./Glyph";
import { PixelAssetIcon } from "./PixelAssetIcon";
import { RichStatText } from "./RichStatText";
import s from "./Bridge.module.css";

export { Glyph, type GlyphId };
export function Stat({ id, value }: { id: StatId; value: number }) {
  const [label, color, hint] = statInfo[id];
  return (
    <Tooltip title={hint}>
      <span className={s.stat}>
        <Glyph id={id} color={color} />
        <span style={{ color }}>{label}</span>
        <strong>{statValue(id, value)}</strong>
      </span>
    </Tooltip>
  );
}
export function Modifiers({ stats }: { stats: DisplayModifiers }) {
  return (
    <>
      {modifierEntries(stats).map(({ id, text }) => {
        const color = statInfo[id][1];
        return (
          <Tooltip key={id} title={statInfo[id][2]}>
            <span className={s.modifier} style={{ color }}>
              <Glyph id={id} color={color} />
              {text}
            </span>
          </Tooltip>
        );
      })}
    </>
  );
}
export function TraitMark({ id, size = 20 }: { id: TraitId; size?: number }) {
  return (
    <PixelAssetIcon
      url={resolveTraitIconAsset(id).url}
      size={size}
      alt={TRAIT_MAP[id].name}
      accentColor={TRAIT_MAP[id].color}
    />
  );
}
export function EquipmentMark({ token, size = 32 }: { token: string; size?: number }) {
  const icon = resolveEquipmentIconAsset(token);
  return <PixelAssetIcon {...icon} alt={getEquipmentDisplayName(token)} size={size} />;
}
export function TraitTooltipContent({
  trait,
  activeCount,
  strategy = DEFAULT_FRIEND_DISPLAY_STRATEGY,
  ownedUnitIds,
}: {
  trait: TraitDefinition;
  activeCount: number;
  strategy?: FriendDisplayStrategy;
  ownedUnitIds?: ReadonlySet<string>;
}) {
  const traitUnits = getUnitsForTrait(trait.id);
  return (
    <div className={`${s.tip} ${s.traitTip}`} data-trait-tooltip={trait.id}>
      <div className={s.traitTipHead}>
        <TraitMark id={trait.id} size={18} />
        <strong>{trait.name}</strong>
        <small>
          {TRAIT_CATEGORY_LABELS[trait.category]} · 已上场 {activeCount} 人
        </small>
      </div>
      <p>
        <RichStatText text={trait.description} />
      </p>
      <div className={s.traitTipTiers}>
        {trait.tiers.map((tier) => {
          const lit = activeCount >= tier.count;
          return (
            <small
              key={tier.count}
              data-active={lit}
              style={{
                color: lit ? "#ffc65c" : "#b8cde3",
                fontWeight: lit ? 600 : 400,
              }}
            >
              <b>({tier.count})</b> <RichStatText text={tier.summary} />
            </small>
          );
        })}
      </div>
      {traitUnits.length > 0 && (
        <div className={s.traitRosterSection} aria-label={`${trait.name} 羁绊棋子列表`}>
          <small className={s.traitRosterHeading}>羁绊棋子（{traitUnits.length} 名）</small>
          <div className={s.traitRosterGrid}>
            {traitUnits.map((u) => {
              const owned = Boolean(ownedUnitIds?.has(u.id));
              const sprite = resolveUnitSpriteAsset({
                unitId: u.id,
                role: u.role,
                isFriendUnit: u.isFriendUnit,
                spriteKey: u.spriteKey,
                avatarUrl: u.avatarUrl,
                strategy,
              });
              return (
                <div
                  key={u.id}
                  className={s.traitRosterUnit}
                  data-unit-id={u.id}
                  data-owned={owned ? "true" : undefined}
                  style={{ "--rarity": COST_COLORS[u.cost] } as CSSProperties}
                >
                  <span className={s.traitRosterCost}>{u.cost}费</span>
                  {u.shopRequiresTrait && <span className={s.traitRosterHidden}>隐</span>}
                  <PixelAssetIcon
                    url={sprite.url}
                    alt={u.name}
                    size={32}
                    isUnitSprite
                    accentColor={COST_COLORS[u.cost]}
                    fallbackLabel={u.name.slice(0, 1)}
                  />
                  <span className={s.traitRosterName}>{u.name}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
export function EquipmentTooltipContent({
  token,
  kindLabel,
  comboHint,
  selectedUnit,
  insufficientGold,
  extraHint,
}: {
  token: string;
  kindLabel?: string;
  comboHint?: string;
  selectedUnit?: boolean;
  insufficientGold?: boolean;
  extraHint?: string;
}) {
  const def = getEquipmentDef(token);
  const name = getEquipmentDisplayName(token);
  const recipes = getEquipmentRecipesForItem(token);
  return (
    <div className={`${s.tip} ${recipes.length > 0 ? s.recipeTip : ""}`}>
      <div className={s.recipeHead}>
        <strong>{name}</strong>
        {kindLabel && <small>{kindLabel}</small>}
      </div>
      {def?.description && (
        <div className={s.recipeDesc}>
          <RichStatText text={def.description} />
        </div>
      )}
      {def && Object.keys(def.stats).length > 0 && (
        <div>
          <Modifiers stats={def.stats} />
        </div>
      )}
      {recipes.length > 0 && (
        <div className={s.recipeSection}>
          <small className={s.recipeHeading}>
            {def?.kind === "component" ? "可合成装备配方" : "合成公式"}
          </small>
          <div className={s.recipeList}>
            {recipes.map((entry) => (
              <div key={entry.result.id} className={s.recipeRow}>
                <span className={s.recipeFormula}>
                  <EquipmentMark token={entry.left.id} size={20} />
                  <span className={s.recipeOp}>+</span>
                  <EquipmentMark token={entry.partner.id} size={20} />
                  <span className={s.recipeOp}>=</span>
                  <EquipmentMark token={entry.result.id} size={20} />
                </span>
                <span className={s.recipeInfo}>
                  <b>{entry.result.name}</b>：<RichStatText text={entry.result.description} />
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {comboHint && <p className={s.recipeCombo}>可合成：{comboHint}</p>}
      {!comboHint && selectedUnit && <small>点击为选中棋子穿戴</small>}
      {extraHint && <small>{extraHint}</small>}
      {insufficientGold && <em>金币不足</em>}
    </div>
  );
}
