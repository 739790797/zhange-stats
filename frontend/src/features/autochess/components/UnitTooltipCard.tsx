import type { CSSProperties, ReactNode } from "react";
import { getEquipmentDef, parseEquipmentToken } from "../data/equipment";
import { COST_COLORS, ROLE_META, TRAIT_MAP } from "../data/traits";
import { formatUnitDisplayName, getUnitDef, isMihoyoUnit } from "../data/units";
import {
  DEFAULT_FRIEND_DISPLAY_STRATEGY,
  resolveEquipmentDotSpec,
  resolveRoleIconAsset,
  resolveUnitSpriteAsset,
} from "../engine/assetLoader";
import type {
  BenchUnitInstance,
  BoardUnitInstance,
  FriendDisplayStrategy,
  RoleId,
  StatModifier,
  TraitId,
  UnitCost,
  UnitDefinition,
  UnitSkillSpec,
} from "../engine/types";
import { computeUnitPreviewStats } from "../model/codexModel";
import { getEffectiveUnitTraitIds, type EffectiveBoardUnitRange } from "../model/prepPreview";
import { modifierEntries, statInfo, statValue, type StatId } from "../model/statInfo";
import { EquipmentMark, Glyph, Modifiers, TraitMark } from "./BridgeIcons";
import { PixelAssetIcon } from "./PixelAssetIcon";
import { RichStatText } from "./RichStatText";
import { SkillDescription } from "./SkillDescription";
import s from "./Bridge.module.css";

export interface UnitTooltipCardProps {
  unit?: BoardUnitInstance | BenchUnitInstance;
  def?: UnitDefinition;
  displayName?: string;
  cost?: UnitCost;
  role?: RoleId;
  factions?: readonly TraitId[];
  skill?: UnitSkillSpec;
  skillName?: string;
  skillSummary?: string;
  strategy?: FriendDisplayStrategy;
  effectiveRange?: number;
  rangeInfo?: EffectiveBoardUnitRange;
  isVersionAnswer?: boolean;
  isEnemy?: boolean;
  footer?: ReactNode;
  hint?: ReactNode;
}

function PanelStatCell({
  iconId,
  label,
  value,
  color,
}: {
  iconId: StatId;
  label: string;
  value: string;
  color: string;
}) {
  return (
    <span className={s.unitPanelStatCell}>
      <Glyph id={iconId} color={color} size={13} />
      <span className={s.unitPanelStatLabel} style={{ color }}>
        {label}
      </span>
      <strong className={s.unitPanelStatVal}>{value}</strong>
    </span>
  );
}

export function UnitTooltipCard({
  unit,
  def: passedDef,
  displayName,
  cost,
  role,
  factions,
  skill,
  skillName,
  skillSummary,
  strategy = DEFAULT_FRIEND_DISPLAY_STRATEGY,
  effectiveRange,
  rangeInfo,
  isVersionAnswer = false,
  isEnemy = false,
  footer,
  hint,
}: UnitTooltipCardProps) {
  const unitId = unit?.unitId ?? passedDef?.id ?? "";
  const def = passedDef ?? (unitId ? getUnitDef(unitId) : undefined);
  const star = unit?.star ?? 1;
  const constellation = unit?.constellation ?? 0;

  const resolvedCost: UnitCost =
    cost ?? (unit && "customCost" in unit ? unit.customCost : undefined) ?? def?.cost ?? 1;
  const resolvedRole: RoleId =
    role ?? (unit && "customRole" in unit ? unit.customRole : undefined) ?? def?.role ?? "warrior";
  const resolvedName =
    displayName ??
    formatUnitDisplayName(
      (unit && "customName" in unit ? unit.customName : undefined) ?? def?.name ?? unitId,
      constellation,
    );
  const resolvedFactions =
    factions ?? (unit ? getEffectiveUnitTraitIds(unit) : (def?.factions ?? []));
  const customStats = unit && "customStats" in unit ? unit.customStats : undefined;

  const stats = customStats
    ? {
        maxHp: Math.round(customStats.maxHp),
        ad: Math.round(customStats.ad),
        ap: Math.round(customStats.ap),
        armor: Math.round(customStats.armor),
        mr: Math.round(customStats.mr),
        attackSpeed: Number(customStats.attackSpeed.toFixed(2)),
        range: customStats.range,
        startMana: Math.round(customStats.startMana),
        maxMana: Math.round(customStats.maxMana),
        lifesteal: customStats.lifesteal ?? 0,
        omnivamp: customStats.omnivamp ?? 0,
      }
    : def
      ? computeUnitPreviewStats(def, star, constellation)
      : {
          maxHp: 0,
          ad: 0,
          ap: 0,
          armor: 0,
          mr: 0,
          attackSpeed: 0.75,
          range: 1.35,
          startMana: 0,
          maxMana: 100,
          lifesteal: 0,
          omnivamp: 0,
        };

  const resolvedRange = effectiveRange ?? rangeInfo?.effectiveRange ?? stats.range;
  const sprite = resolveUnitSpriteAsset({
    unitId,
    role: resolvedRole,
    isFriendUnit: def?.isFriendUnit,
    spriteKey: (unit && "spriteKey" in unit ? unit.spriteKey : undefined) ?? def?.spriteKey,
    avatarUrl: def?.avatarUrl,
    strategy,
  });
  const resolvedSkill = skill ?? def?.skill;
  const resolvedSkillName = resolvedSkill?.name ?? skillName ?? "主动技能";
  const resolvedSkillKind = resolvedSkill?.kind ?? "attack_mode";
  const resolvedSkillSummary = resolvedSkill?.summary ?? skillSummary ?? "暂无技能描述";
  const mihoyo = unitId ? isMihoyoUnit(unitId) : false;

  const rangeDiffers =
    rangeInfo !== undefined && Math.abs(rangeInfo.effectiveRange - rangeInfo.baseRange) > 1e-4;
  const { ironDiscipline = 0, ...numericBuffRaw } = unit?.buffs ?? {};
  const numericBuffs: StatModifier = numericBuffRaw;
  const hasNumericBuffs = modifierEntries(numericBuffs).length > 0;

  return (
    <div
      className={s.unitPanelTip}
      data-unit-panel={unitId || undefined}
      style={{ "--rarity": COST_COLORS[resolvedCost] } as CSSProperties}
    >
      <div className={s.unitPanelTop}>
        <div
          className={s.unitPanelPortrait}
          style={{
            borderColor: COST_COLORS[resolvedCost],
            boxShadow: `inset 0 0 18px color-mix(in srgb, ${COST_COLORS[resolvedCost]} 28%, transparent)`,
          }}
        >
          <PixelAssetIcon
            url={sprite.url}
            alt={resolvedName}
            size={124}
            scale={1.08}
            facing={isEnemy ? -1 : 1}
            isUnitSprite
            className={s.unitPanelPortraitImg}
            accentColor={COST_COLORS[resolvedCost]}
            fallbackLabel={resolvedName.slice(0, 2)}
          />
        </div>

        <div className={s.unitPanelMain}>
          <div className={s.unitPanelHead}>
            <span className={s.unitPanelTitle}>
              <strong>{resolvedName}</strong>
              <span className={s.stars}>{"★".repeat(star)}</span>
            </span>
            <span className={s.unitPanelMeta} style={{ color: COST_COLORS[resolvedCost] }}>
              <span>{resolvedCost}费</span>
              <span>·</span>
              <PixelAssetIcon
                {...resolveRoleIconAsset(resolvedRole)}
                alt={ROLE_META[resolvedRole].label}
                size={14}
              />
              <span>{ROLE_META[resolvedRole].label}</span>
            </span>
          </div>

          <div className={s.unitPanelTraits}>
            {resolvedFactions.map((fid) => (
              <span key={fid} className={s.unitPanelTraitChip}>
                <TraitMark id={fid} size={15} />
                <span>{TRAIT_MAP[fid]?.name ?? fid}</span>
              </span>
            ))}
            {!!unit?.growthStacks && unit.growthStacks > 0 && (
              <span className={s.unitPanelGrowthTag}>
                <Glyph id="growth" size={12} color={statInfo.maxHp[1]} /> 成长 +{unit.growthStacks}
              </span>
            )}
            {mihoyo && constellation > 0 && (
              <span className={s.unitPanelConstellationTag}>+{constellation}命</span>
            )}
            {isVersionAnswer && <span className={s.unitPanelAnswerTag}>版本答案</span>}
          </div>

          <div className={s.unitPanelStatGrid} aria-label="棋子基础属性">
            <PanelStatCell
              iconId="maxHp"
              label={statInfo.maxHp[0]}
              value={String(stats.maxHp)}
              color={statInfo.maxHp[1]}
            />
            <PanelStatCell
              iconId="startMana"
              label="法力值"
              value={`${stats.startMana}/${stats.maxMana}`}
              color={statInfo.startMana[1]}
            />
            <PanelStatCell
              iconId="ad"
              label={statInfo.ad[0]}
              value={String(stats.ad)}
              color={statInfo.ad[1]}
            />
            <PanelStatCell
              iconId="ap"
              label={statInfo.ap[0]}
              value={String(stats.ap)}
              color={statInfo.ap[1]}
            />
            <PanelStatCell
              iconId="armor"
              label={statInfo.armor[0]}
              value={String(stats.armor)}
              color={statInfo.armor[1]}
            />
            <PanelStatCell
              iconId="mr"
              label={statInfo.mr[0]}
              value={String(stats.mr)}
              color={statInfo.mr[1]}
            />
            <PanelStatCell
              iconId="attackSpeed"
              label={statInfo.attackSpeed[0]}
              value={statValue("attackSpeed", stats.attackSpeed)}
              color={statInfo.attackSpeed[1]}
            />
            <PanelStatCell
              iconId="range"
              label={statInfo.range[0]}
              value={`${Number(resolvedRange.toFixed(2))} 格`}
              color={statInfo.range[1]}
            />
            <PanelStatCell
              iconId="lifesteal"
              label={statInfo.lifesteal[0]}
              value={statValue("lifesteal", stats.lifesteal)}
              color={statInfo.lifesteal[1]}
            />
            <PanelStatCell
              iconId="omnivamp"
              label={statInfo.omnivamp[0]}
              value={statValue("omnivamp", stats.omnivamp)}
              color={statInfo.omnivamp[1]}
            />
          </div>
        </div>
      </div>

      {rangeDiffers && rangeInfo && (
        <div className={s.unitPanelRangeNote}>
          有效
          <RichStatText text="攻击范围" /> {rangeInfo.effectiveRange} 格（基础 {rangeInfo.baseRange}
          {rangeInfo.equipRangeBonus > 0 ? ` + 装备 ${rangeInfo.equipRangeBonus}` : ""}
          {rangeInfo.sniperRangeBonus > 0 ? ` + 狙击 ${rangeInfo.sniperRangeBonus}` : ""}
          {rangeInfo.teamRangeBonus > 0 ? ` + 增益 ${rangeInfo.teamRangeBonus}` : ""}）
        </div>
      )}

      <div className={s.unitPanelSkill}>
        <div className={s.unitPanelSkillIcon} aria-label={`技能图标 ${resolvedSkillName}`}>
          <Glyph id={resolvedSkillKind} size={22} color="#72e1ff" />
        </div>
        <div className={s.unitPanelSkillBody}>
          <div className={s.unitPanelSkillName}>{resolvedSkillName}</div>
          <div className={s.unitPanelSkillDesc}>
            {resolvedSkill ? (
              <SkillDescription skill={resolvedSkill} activeStar={star} />
            ) : (
              <RichStatText text={resolvedSkillSummary} />
            )}
          </div>
        </div>
      </div>

      {unit && unit.equipmentIds.length > 0 && (
        <div className={s.unitPanelEquipList}>
          {unit.equipmentIds.map((eqToken, idx) => {
            const dot = resolveEquipmentDotSpec(eqToken);
            const parsed = parseEquipmentToken(eqToken);
            const eq = getEquipmentDef(parsed.baseId);
            return (
              <div key={`${eqToken}-${idx}`} className={s.unitPanelEquipRow}>
                <EquipmentMark token={eqToken} size={22} />
                <span>
                  {dot.label}
                  {eq?.description ? (
                    <>
                      （<RichStatText text={eq.description} />）
                    </>
                  ) : null}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {(hasNumericBuffs || ironDiscipline > 0) && (
        <div className={s.unitPanelBuffs} aria-label="棋子永久强化">
          {hasNumericBuffs && (
            <div>
              <Modifiers stats={numericBuffs} />
            </div>
          )}
          {ironDiscipline > 0 && (
            <div className={s.buffAuraLine}>
              <RichStatText text="铁血防线光环（开战使周围 8 格内友军 +20 护甲与魔法抗性）" />
            </div>
          )}
        </div>
      )}

      {footer && <div className={s.unitPanelFooter}>{footer}</div>}
      {hint && <div className={s.unitPanelHint}>{hint}</div>}
    </div>
  );
}
