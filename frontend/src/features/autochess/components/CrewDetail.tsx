import { Button, Popconfirm, Tooltip } from "antd";
import { CloseOutlined } from "@ant-design/icons";
import type {
  BenchUnitInstance,
  FriendDisplayStrategy,
  StatModifier,
  UnitDefinition,
} from "../engine/types";
import { formatUnitDisplayName, getUnitDef, isMihoyoUnit, unitSellPrice } from "../data/units";
import {
  getEquipmentDisplayName,
  MAX_CONSTELLATION,
  CONSTELLATION_TIER_LABELS,
} from "../data/equipment";
import { COST_COLORS, ROLE_META, TRAIT_MAP } from "../data/traits";
import { resolveUnitSpriteAsset, resolveRoleIconAsset } from "../engine/assetLoader";
import { computeUnitPreviewStats } from "../model/codexModel";
import { PixelAssetIcon } from "./PixelAssetIcon";
import {
  EquipmentMark,
  EquipmentTooltipContent,
  Glyph,
  Modifiers,
  Stat,
  TraitMark,
} from "./BridgeIcons";
import { getEffectiveUnitTraitIds } from "../model/prepPreview";
import { modifierEntries, statInfo, statValue } from "../model/statInfo";
import { RichStatText } from "./RichStatText";
import { SkillDescription } from "./SkillDescription";
import s from "./Bridge.module.css";

export function UnitSummary({
  def,
  unit,
  effectiveRange,
}: {
  def: UnitDefinition;
  unit?: BenchUnitInstance;
  effectiveRange?: number;
}) {
  const stats = computeUnitPreviewStats(def, unit?.star ?? 1, unit?.constellation);
  const factions = unit ? getEffectiveUnitTraitIds(unit) : def.factions;
  const shownRange = effectiveRange ?? stats.range;
  return (
    <div className={s.unitSummary}>
      <div className={s.labels}>
        <PixelAssetIcon
          {...resolveRoleIconAsset(def.role)}
          alt={ROLE_META[def.role].label}
          size={18}
        />
        {ROLE_META[def.role].label}
        {factions.map((id) => (
          <span key={id}>
            <TraitMark id={id} size={17} />
            {TRAIT_MAP[id].name}
          </span>
        ))}
        {!!unit?.growthStacks && (
          <span>
            <Glyph id="growth" />
            成长 +{unit.growthStacks}
          </span>
        )}
      </div>
      <div className={s.statLine}>
        <Stat id="maxHp" value={stats.maxHp} />
        <Tooltip title={`${statInfo.startMana[2]} / ${statInfo.maxMana[2]}`}>
          <span className={s.stat}>
            <Glyph id="startMana" color={statInfo.startMana[1]} />
            <span style={{ color: statInfo.startMana[1] }}>法力值</span>
            <strong>
              {stats.startMana}/{stats.maxMana}
            </strong>
          </span>
        </Tooltip>
        <Stat id="ad" value={stats.ad} />
        <Stat id="ap" value={stats.ap} />
        <Stat id="armor" value={stats.armor} />
        <Stat id="mr" value={stats.mr} />
        <Stat id="attackSpeed" value={stats.attackSpeed} />
        <Tooltip title={statInfo.range[2]}>
          <span className={s.stat}>
            <Glyph id="range" color={statInfo.range[1]} />
            <span style={{ color: statInfo.range[1] }}>攻击范围</span>
            <strong>{Number(shownRange.toFixed(2))}格</strong>
          </span>
        </Tooltip>
        <Tooltip title={statInfo.lifesteal[2]}>
          <span className={s.stat}>
            <Glyph id="lifesteal" color={statInfo.lifesteal[1]} />
            <span style={{ color: statInfo.lifesteal[1] }}>生命偷取</span>
            <strong>{statValue("lifesteal", stats.lifesteal)}</strong>
          </span>
        </Tooltip>
        <Tooltip title={statInfo.omnivamp[2]}>
          <span className={s.stat}>
            <Glyph id="omnivamp" color={statInfo.omnivamp[1]} />
            <span style={{ color: statInfo.omnivamp[1] }}>全能吸血</span>
            <strong>{statValue("omnivamp", stats.omnivamp)}</strong>
          </span>
        </Tooltip>
      </div>
      <div className={s.unitSkillCard}>
        <div className={s.unitSkillBox} aria-hidden="true">
          <Glyph id={def.skill.kind} size={18} color="#72e1ff" />
        </div>
        <div className={s.unitSkillBody}>
          <div className={s.skill}>
            <strong>{def.skill.name}</strong>
          </div>
          <div className={s.skill}>
            <SkillDescription skill={def.skill} activeStar={unit?.star ?? 1} />
          </div>
        </div>
      </div>
    </div>
  );
}
interface DetailProps {
  unit: BenchUnitInstance;
  deployed: boolean;
  effectiveRange?: number;
  strategy: FriendDisplayStrategy;
  answer: boolean;
  canDesignate: boolean;
  canMerge: boolean;
  onClose: () => void;
  onSell: () => void;
  onBench: () => void;
  onMerge: () => void;
  onAnswer: () => void;
  onUnequip: (idx: number) => void;
}
export function CrewDetail({
  unit,
  deployed,
  effectiveRange,
  strategy,
  answer,
  canDesignate,
  canMerge,
  onClose,
  onSell,
  onBench,
  onMerge,
  onAnswer,
  onUnequip,
}: DetailProps) {
  const def = getUnitDef(unit.unitId);
  if (!def) return null;
  const name = formatUnitDisplayName(def.name, unit.constellation);
  const mihoyo = isMihoyoUnit(unit.unitId);
  const { ironDiscipline = 0, ...numericBuffRaw } = unit.buffs ?? {};
  const numericBuffs: StatModifier = numericBuffRaw;
  const hasNumericBuffs = modifierEntries(numericBuffs).length > 0;
  return (
    <section className={s.detail} aria-label="已选棋子">
      <div className={s.portrait}>
        <PixelAssetIcon
          url={resolveUnitSpriteAsset({ unitId: def.id, strategy }).url}
          alt={name}
          size={58}
          isUnitSprite
        />
        <div>
          <b>{name}</b>
          <div style={{ color: COST_COLORS[def.cost] }}>
            {def.cost} 费　<span className={s.stars}>{"★".repeat(unit.star)}</span>
          </div>
        </div>
        <Tooltip title="取消选择 (Esc)">
          <Button
            aria-label="取消选择"
            size="small"
            type="text"
            onClick={onClose}
            icon={<CloseOutlined />}
          />
        </Tooltip>
      </div>
      <div className={s.detailsBody}>
        <UnitSummary def={def} unit={unit} effectiveRange={effectiveRange} />
        <small>基础属性 · 未计入装备与阵容加成</small>
        {mihoyo && (
          <Tooltip title={<RichStatText text={CONSTELLATION_TIER_LABELS.join("；")} />}>
            <div className={s.skill}>
              <Glyph id="constellation" /> 命座 +{unit.constellation ?? 0} / {MAX_CONSTELLATION}
              {answer && " · 版本答案"}
            </div>
          </Tooltip>
        )}
        {(hasNumericBuffs || ironDiscipline > 0) && (
          <div className={s.unitBuffBox} aria-label="棋子永久强化">
            <small>本局永久强化（合星与合并继承）</small>
            {hasNumericBuffs && (
              <div>
                <Modifiers stats={numericBuffs} />
              </div>
            )}
            {ironDiscipline > 0 && (
              <div className={s.buffAuraLine}>
                <RichStatText text="铁血防线光环：每次开战使周围 8 格内友军 +20 护甲与魔法抗性" />
              </div>
            )}
          </div>
        )}
        <div className={s.equipped}>
          {!unit.equipmentIds.length ? (
            <small>未穿戴装备</small>
          ) : (
            unit.equipmentIds.map((token, i) => (
              <Tooltip
                key={i}
                zIndex={980}
                placement="right"
                rootClassName={`${s.dragTip} ${s.recipeTipOverlay}`}
                title={<EquipmentTooltipContent token={token} extraHint="点击无损卸下" />}
              >
                <Button
                  type="text"
                  aria-label={"卸下" + getEquipmentDisplayName(token)}
                  onClick={() => onUnequip(i)}
                >
                  <EquipmentMark token={token} size={32} />
                  <Glyph id="remove" size={12} />
                </Button>
              </Tooltip>
            ))
          )}
        </div>
        {mihoyo && canDesignate && (
          <Button size="small" icon={<Glyph id="answer" />} onClick={onAnswer}>
            {answer ? "版本答案" : "设为版本答案"}
          </Button>
        )}
        {mihoyo && canMerge && (unit.constellation ?? 0) < MAX_CONSTELLATION && (
          <Button size="small" onClick={onMerge}>
            合并同名 +1命
          </Button>
        )}
      </div>
      <div className={s.unitActions}>
        {deployed && (
          <Button size="small" onClick={onBench}>
            收回备战席
          </Button>
        )}
        <Popconfirm title={`出售${name}？`} okText="确认出售" cancelText="取消" onConfirm={onSell}>
          <Button danger size="small" icon={<Glyph id="sell" size={13} />}>
            出售 +{unitSellPrice(def.cost, unit.star)}金
          </Button>
        </Popconfirm>
      </div>
    </section>
  );
}
