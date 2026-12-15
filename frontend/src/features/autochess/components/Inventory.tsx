import { useState, type DragEvent } from "react";
import { Button, Tooltip, Popconfirm } from "antd";
import { CloseOutlined } from "@ant-design/icons";
import { MIHOYO_SHARD_REFUND } from "../engine/runManager";
import { MAX_BENCH_SIZE } from "../data/economy";
import { getEquipmentDef, getEquipmentDisplayName, MAX_CONSTELLATION } from "../data/equipment";
import { getRogueItemDef } from "../data/items";
import { COST_COLORS } from "../data/traits";
import { getUnitDef, formatUnitDisplayName, isMihoyoUnit } from "../data/units";
import { EQUIPMENT_KIND_LABELS } from "../model/codexModel";
import { resolveRogueItemIconAsset, resolveUnitSpriteAsset } from "../engine/assetLoader";
import type { RunState, FriendDisplayStrategy, BenchUnitInstance, TraitId } from "../engine/types";
import {
  type AutochessDragPayload,
  DRAG_MIME_TYPE,
  encodeDragPayload,
  decodeDragPayload,
  hideNativeDragGhost,
} from "../model/dragPayload";
import { getEffectiveUnitTraitIds, type previewGoods } from "../model/prepPreview";
import { PixelAssetIcon } from "./PixelAssetIcon";
import { EquipmentMark, EquipmentTooltipContent, Glyph } from "./BridgeIcons";
import { RichStatText } from "./RichStatText";
import { UnitTooltipCard } from "./UnitTooltipCard";
import s from "./Bridge.module.css";
interface GearProps {
  run: RunState;
  strategy: FriendDisplayStrategy;
  drag: AutochessDragPayload | null;
  onDrag: (p: AutochessDragPayload | null) => void;
  preview: ReturnType<typeof previewGoods>;
  selectedUnit: string | null;
}
function begin(e: DragEvent, p: AutochessDragPayload, update: GearProps["onDrag"]) {
  const data = encodeDragPayload(p);
  e.dataTransfer.setData(DRAG_MIME_TYPE, data);
  e.dataTransfer.setData("text/plain", data);
  e.dataTransfer.effectAllowed = "copyMove";
  hideNativeDragGhost(e.dataTransfer);
  update(p);
}
function drop(e: DragEvent, drag: GearProps["drag"]) {
  e.preventDefault();
  return (
    decodeDragPayload(
      e.dataTransfer.getData(DRAG_MIME_TYPE) || e.dataTransfer.getData("text/plain"),
    ) ?? drag
  );
}
export function Bench({
  run,
  strategy,
  drag,
  onDrag,
  selectedUnit,
  preview,
  hoveredTraitIds = [],
  onHoverTraits,
  onPick,
  onPlace,
}: {
  hoveredTraitIds?: readonly TraitId[];
  onHoverTraits?: (traits: readonly TraitId[]) => void;
  onPick: (uid: string) => void;
  onPlace: (unit: BenchUnitInstance | undefined, payload: AutochessDragPayload) => void;
} & GearProps) {
  const [hoveredBenchUid, setHoveredBenchUid] = useState<string | null>(null);
  const full = run.bench.length >= MAX_BENCH_SIZE;
  const hoveredSet = new Set(hoveredTraitIds);
  return (
    <section className={s.bench} aria-label="备战席">
      <h2>
        <Glyph id="bench" />
        备战席
        <small>
          {run.bench.length} / {MAX_BENCH_SIZE}
        </small>
        {full && <em>备战席已满</em>}
        <span>点击选中 · 拖拽布阵</span>
      </h2>
      <div className={s.slots}>
        {Array.from({ length: MAX_BENCH_SIZE }, (_, idx) => {
          const unit = run.bench[idx];
          const def = unit && getUnitDef(unit.unitId);
          const name = def ? formatUnitDisplayName(def.name, unit.constellation) : "";
          const target = unit && preview.targets.get(unit.uid);
          const merge =
            unit &&
            drag &&
            (drag.kind === "board_unit" || drag.kind === "bench_unit") &&
            drag.uid !== unit.uid &&
            drag.unitId === unit.unitId &&
            isMihoyoUnit(unit.unitId) &&
            (unit.constellation ?? 0) < MAX_CONSTELLATION;
          const ready =
            merge || (!!target && !target.error) || (!unit && drag?.kind === "board_unit");
          const unitTraits = unit ? getEffectiveUnitTraitIds(unit) : [];
          const traitAlly =
            Boolean(unit) &&
            !drag &&
            hoveredSet.size > 0 &&
            unit?.uid !== hoveredBenchUid &&
            unitTraits.some((tid) => hoveredSet.has(tid));
          return (
            <Tooltip
              zIndex={980}
              rootClassName={`${s.dragTip} ${s.unitTipOverlay}`}
              key={idx}
              trigger={["hover", "focus"]}
              title={
                unit &&
                def && (
                  <UnitTooltipCard
                    unit={unit}
                    def={def}
                    strategy={strategy}
                    footer={
                      target?.error ? (
                        <em>{target.error}</em>
                      ) : target?.combinedName ? (
                        <span className={s.recipeCombo}>可合成：{target.combinedName}</span>
                      ) : undefined
                    }
                  />
                )
              }
            >
              <div
                role="button"
                tabIndex={unit ? 0 : -1}
                aria-label={unit ? `备战席 ${idx + 1} ${name}` : `备战空位 ${idx + 1}`}
                aria-disabled={!unit}
                className={s.slot}
                data-selected={unit?.uid === selectedUnit}
                data-ready={!!ready}
                data-invalid={!!target?.error}
                data-trait-ally={traitAlly ? "true" : undefined}
                onMouseEnter={() => {
                  if (unit && !drag) {
                    setHoveredBenchUid(unit.uid);
                    onHoverTraits?.(unitTraits);
                  }
                }}
                onMouseLeave={() => {
                  if (unit) {
                    setHoveredBenchUid((prev) => (prev === unit.uid ? null : prev));
                    onHoverTraits?.([]);
                  }
                }}
                onClick={() => unit && onPick(unit.uid)}
                onKeyDown={(e) => {
                  if (unit && ["Enter", " "].includes(e.key)) {
                    e.preventDefault();
                    onPick(unit.uid);
                  }
                }}
                draggable={!!unit}
                onDragStart={(e) =>
                  unit &&
                  begin(e, { kind: "bench_unit", unitId: unit.unitId, uid: unit.uid }, onDrag)
                }
                onDragEnd={() => onDrag(null)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  const p = drop(e, drag);
                  if (p) onPlace(unit, p);
                  onDrag(null);
                }}
              >
                {def ? (
                  <>
                    <PixelAssetIcon
                      url={resolveUnitSpriteAsset({ unitId: unit.unitId, strategy }).url}
                      alt={name}
                      size={46}
                      isUnitSprite
                    />
                    <span className={s.stars}>{"★".repeat(unit.star)}</span>
                    <b style={{ borderColor: COST_COLORS[def.cost] }}>{name}</b>
                    <div>
                      {unit.equipmentIds.slice(0, 3).map((token, i) => (
                        <EquipmentMark key={i} size={14} token={token} />
                      ))}
                    </div>
                  </>
                ) : (
                  <span className={s.emptySlot}>{String(idx + 1).padStart(2, "0")}</span>
                )}
              </div>
            </Tooltip>
          );
        })}
      </div>
    </section>
  );
}
interface BagProps extends GearProps {
  bagIndex: number | null;
  shardIndex: number | null;
  onPick: (idx: number) => void;
  onCombine: (a: number, b: number) => void;
  onShard: (idx: number) => void;
  onSell: (idx: number) => void;
  onUse: (uid: string, name: string) => void;
  flash: boolean;
}
export function Inventory({
  run,
  strategy,
  drag,
  onDrag,
  preview,
  bagIndex,
  shardIndex,
  selectedUnit,
  onPick,
  onCombine,
  onShard,
  onSell,
  onUse,
  flash,
}: BagProps) {
  const consumables = run.items.filter(
    (i) => !i.consumed && getRogueItemDef(i.itemId)?.trigger === "consumable",
  );
  const count = run.equipmentBag.length + consumables.length + run.mihoyoShardBag.length;
  return (
    <section className={s.bag} aria-label="装备背包" data-flash={flash}>
      <h2>
        <Glyph id="bag" />
        装备背包<small>{count}</small>
        <Tooltip
          trigger={["hover", "focus", "click"]}
          title="点击或拖拽穿戴 · 选中一件装备后查看可合成结果 · Esc 取消选择"
        >
          <button type="button" className={`${s.bagHelp} ${s.infoTrigger}`}>
            合成说明
          </button>
        </Tooltip>
      </h2>
      <div className={s.stash}>
        {run.equipmentBag.map((token, idx) => {
          const def = getEquipmentDef(token);
          const name = getEquipmentDisplayName(token);
          const combo = preview.recipes.get(idx);
          return (
            <Tooltip
              zIndex={980}
              placement="left"
              rootClassName={`${s.dragTip} ${s.recipeTipOverlay}`}
              key={`${token}:${idx}`}
              trigger={["hover", "focus"]}
              title={
                <EquipmentTooltipContent
                  token={token}
                  kindLabel={def ? EQUIPMENT_KIND_LABELS[def.kind] : undefined}
                  comboHint={combo}
                  selectedUnit={Boolean(selectedUnit)}
                />
              }
            >
              <button
                type="button"
                aria-label={name}
                className={s.stashItem}
                data-selected={idx === bagIndex}
                data-ready={!!combo}
                draggable
                onDragStart={(e) => begin(e, { kind: "equip", bagIndex: idx, token }, onDrag)}
                onDragEnd={() => onDrag(null)}
                onDragOver={(e) => {
                  if (drag?.kind === "equip") e.preventDefault();
                }}
                onDrop={(e) => {
                  const p = drop(e, drag);
                  if (p?.kind === "equip" && p.bagIndex !== idx) onCombine(p.bagIndex, idx);
                  onDrag(null);
                }}
                onClick={() => onPick(idx)}
              >
                <EquipmentMark token={token} size={36} />
                {combo && (
                  <i>
                    <Glyph id="craft" size={13} />
                  </i>
                )}
              </button>
            </Tooltip>
          );
        })}
        {run.mihoyoShardBag.map((unitId, idx) => {
          const def = getUnitDef(unitId);
          const name = def?.name ?? unitId;
          return (
            <div key={`${unitId}:${idx}`} className={s.shard}>
              <Tooltip title={`${name} · 命座 +1，点击或拖拽至对应棋子`}>
                <button
                  type="button"
                  aria-label={name + "命座"}
                  className={s.stashItem}
                  data-selected={idx === shardIndex}
                  draggable
                  onDragStart={(e) => begin(e, { kind: "shard", shardIndex: idx, unitId }, onDrag)}
                  onDragEnd={() => onDrag(null)}
                  onClick={() => onShard(idx)}
                >
                  <PixelAssetIcon
                    url={resolveUnitSpriteAsset({ unitId, strategy }).url}
                    alt={name}
                    size={36}
                    isUnitSprite
                    badgeText="命"
                  />
                </button>
              </Tooltip>
              <Popconfirm
                title={`分解${name}命座，获得 ${MIHOYO_SHARD_REFUND} 金？`}
                onConfirm={() => onSell(idx)}
              >
                <Button
                  size="small"
                  type="text"
                  title="分解命座"
                  aria-label={"分解" + name + "命座"}
                  icon={<CloseOutlined />}
                />
              </Popconfirm>
            </div>
          );
        })}
        {consumables.map((owned) => {
          const def = getRogueItemDef(owned.itemId)!;
          return (
            <Tooltip
              key={owned.uid}
              title={
                <>
                  使用 {def.name}：<RichStatText text={def.description} />
                </>
              }
            >
              <button
                type="button"
                className={s.stashItem}
                aria-label={`使用 ${def.name}`}
                onClick={() => onUse(owned.uid, def.name)}
              >
                <PixelAssetIcon
                  {...resolveRogueItemIconAsset(owned.itemId)}
                  alt={def.name}
                  size={34}
                />
                <i>用</i>
              </button>
            </Tooltip>
          );
        })}
        {Array.from({ length: Math.max(0, 12 - count) }, (_, i) => (
          <span key={i} aria-hidden className={s.stashItem} />
        ))}
      </div>
      <small className={s.bagNote}>
        {preview.recipes.size
          ? `可合成 · ${[...new Set(preview.recipes.values())].join("、")}`
          : bagIndex !== null
            ? "选择高亮棋子穿戴 · Esc 取消"
            : shardIndex !== null
              ? "选择同名棋子提升命座"
              : count
                ? "点击或拖拽物品至棋子"
                : "购买装备后可拖拽穿戴"}
      </small>
    </section>
  );
}
