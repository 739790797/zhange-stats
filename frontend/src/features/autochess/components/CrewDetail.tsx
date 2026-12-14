import { Button, Popconfirm, Tooltip } from "antd";
import { CloseOutlined } from "@ant-design/icons";
import type { BenchUnitInstance, FriendDisplayStrategy, UnitDefinition } from "../engine/types";
import { formatUnitDisplayName, getUnitDef, isMihoyoUnit, unitSellPrice } from "../data/units";
import {
  getEquipmentDisplayName,
  getEquipmentDef,
  MAX_CONSTELLATION,
  CONSTELLATION_TIER_LABELS,
} from "../data/equipment";
import { COST_COLORS, ROLE_META, TRAIT_MAP } from "../data/traits";
import { resolveUnitSpriteAsset, resolveRoleIconAsset } from "../engine/assetLoader";
import { computeUnitPreviewStats } from "../model/codexModel";
import { PixelAssetIcon } from "./PixelAssetIcon";
import { EquipmentMark, Glyph, Stat, TraitMark } from "./BridgeIcons";
import s from "./Bridge.module.css";

export function UnitSummary({ def, unit }: { def: UnitDefinition; unit?: BenchUnitInstance }) {
  const stats = computeUnitPreviewStats(def, unit?.star ?? 1, unit?.constellation);
  return (
    <div className={s.unitSummary}>
      <div className={s.labels}>
        <PixelAssetIcon
          {...resolveRoleIconAsset(def.role)}
          alt={ROLE_META[def.role].label}
          size={18}
        />
        {ROLE_META[def.role].label}
        {def.factions.map((id) => (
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
        {(["maxHp", "ad", "ap", "attackSpeed", "armor", "mr"] as const).map((id) => (
          <Stat key={id} id={id} value={stats[id]} />
        ))}
      </div>
      <div className={s.skill}>
        <strong>
          <Glyph id={def.skill.kind} /> {def.skill.name}
        </strong>
        　{def.skill.summary}
      </div>
    </div>
  );
}
interface DetailProps {
  unit: BenchUnitInstance;
  deployed: boolean;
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
        <UnitSummary def={def} unit={unit} />
        <small>基础属性 · 未计入装备与阵容加成</small>
        {mihoyo && (
          <Tooltip title={CONSTELLATION_TIER_LABELS.join("；")}>
            <div className={s.skill}>
              <Glyph id="constellation" /> 命座 +{unit.constellation ?? 0} / {MAX_CONSTELLATION}
              {answer && " · 版本答案"}
            </div>
          </Tooltip>
        )}
        <div className={s.equipped}>
          {!unit.equipmentIds.length ? (
            <small>未穿戴装备</small>
          ) : (
            unit.equipmentIds.map((token, i) => (
              <Tooltip
                key={i}
                title={`${getEquipmentDisplayName(token)} · ${getEquipmentDef(token)?.description} · 点击无损卸下`}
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
