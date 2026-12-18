import { Glyph, Modifiers } from "./BridgeIcons";
import { RichStatText } from "./RichStatText";
import { UnitTooltipCard } from "./UnitTooltipCard";
import s from "./Bridge.module.css";
import { ITEM_TRIGGER_LABELS } from "../model/codexModel";
import {
  computeAttackRangeTiles,
  computeEffectiveBoardUnitRange,
  computePrepIronAuraCells,
  getEffectiveUnitTraitIds,
  type EffectiveBoardUnitRange,
  type GoodsTargets,
} from "../model/prepPreview";
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { Button, Tag, Tooltip } from "antd";
import { EyeOutlined } from "@ant-design/icons";
import { PixelAssetIcon } from "@/features/autochess/components/PixelAssetIcon";
import { MAX_CONSTELLATION } from "@/features/autochess/data/equipment";
import { RARITY_META, getRogueItemDef } from "@/features/autochess/data/items";
import { COST_COLORS, TRAIT_MAP } from "@/features/autochess/data/traits";
import { formatUnitDisplayName, getUnitDef, isMihoyoUnit } from "@/features/autochess/data/units";
import {
  DEFAULT_FRIEND_DISPLAY_STRATEGY,
  getArenaBaseAssetUrl,
  getTileAssetUrl,
  resolveEquipmentDotSpec,
  resolveMerchantSpriteAsset,
  resolveRogueItemIconAsset,
  resolveUnitSpriteAsset,
} from "@/features/autochess/engine/assetLoader";
import {
  ARENA_GRID_INSET_PCT,
  ARENA_TILE_SIZE,
  TILE_FOOT_BOTTOM_PCT,
  UNIT_VISIBLE_TOP_RATIO,
  getUnitDrawLogicalSize,
  getUnitStarScale,
} from "@/features/autochess/engine/boardProjection";
import type {
  BoardUnitInstance,
  CampfireNodeState,
  FriendDisplayStrategy,
  OpponentSnapshotPayload,
  RunState,
  ShopNodeOffer,
  StatModifier,
  TraitId,
  UnitStar,
} from "@/features/autochess/engine/types";
import {
  DRAG_MIME_TYPE,
  decodeDragPayload,
  encodeDragPayload,
  hideNativeDragGhost,
  type AutochessDragPayload,
} from "@/features/autochess/model/dragPayload";
import styles from "@/features/autochess/pages/AutochessPage.module.css";

export type PrepUnitEffectKind = "star_up" | "constellation" | "forge" | "growth";

interface PrepBoardGridProps {
  phase?: RunState["phase"];
  gold?: number;
  targets: GoodsTargets;
  populationFull: boolean;
  board: readonly BoardUnitInstance[];
  selectedUnitUid: string | null;
  selectedBagIndex: number | null;
  selectedShardIndex: number | null;
  selectedItemUid?: string | null;
  dragPayload: AutochessDragPayload | null;
  activeItemIds?: readonly string[];
  extraBuffs?: readonly StatModifier[];
  friendDisplayStrategy?: FriendDisplayStrategy;
  unitHighlightEffects?: Readonly<Record<string, PrepUnitEffectKind>>;
  mihoyoVersionAnswerUid: string | null;
  mihoyoIntelActive: boolean;
  scoutedOpponent: OpponentSnapshotPayload | null;
  arenaFooter?: ReactNode;
  shopNodeOffers?: readonly ShopNodeOffer[];
  campfireState?: CampfireNodeState | null;
  hoveredTraitIds?: readonly TraitId[];
  onHoverTraits?: (traits: readonly TraitId[]) => void;
  canRecruitUnit?: (unitId: string) => boolean;
  onDragStartPayload: (payload: AutochessDragPayload) => void;
  onDragEndPayload: () => void;
  onCellClick: (col: number, row: number, unit: BoardUnitInstance | undefined) => void;
  onDropOnCell: (
    col: number,
    row: number,
    occupant: BoardUnitInstance | undefined,
    payload: AutochessDragPayload,
  ) => void;
  onBuyShopNodeItem?: (slot: number) => void;
  onChooseCampfireAction?: (action: "rest" | "explore" | "recruit") => void;
  onPickCampfireOption?: (optionId: string) => void;
  onSkipCampfirePicker?: () => void;
}

function Plate({ name, star }: { name: string; star: UnitStar }) {
  return (
    <div className={styles.unitHeadTopLine}>
      <span className={styles.unitHeadName}>{name}</span>
      <span className={styles.unitStarText}>{"★".repeat(star)}</span>
    </div>
  );
}
const ROWS = [1, 2, 3, 4, 5] as const;
const COLS = [1, 2, 3, 4, 5] as const;
/** Enemy Col 5 is frontline closest to the neutral buffer (left side of enemy 5x5). */
const ENEMY_DISPLAY_COLS = [5, 4, 3, 2, 1] as const;

export function PrepBoardGrid({
  phase = "prep",
  gold = 0,
  board,
  selectedUnitUid,
  targets,
  populationFull,
  selectedBagIndex,
  selectedShardIndex,
  selectedItemUid = null,
  dragPayload,
  activeItemIds = [],
  extraBuffs = [],
  friendDisplayStrategy = DEFAULT_FRIEND_DISPLAY_STRATEGY,
  unitHighlightEffects = {},
  mihoyoVersionAnswerUid,
  mihoyoIntelActive,
  scoutedOpponent,
  arenaFooter,
  shopNodeOffers = [],
  campfireState = null,
  hoveredTraitIds = [],
  onHoverTraits,
  canRecruitUnit,
  onDragStartPayload,
  onDragEndPayload,
  onCellClick,
  onDropOnCell,
  onBuyShopNodeItem,
  onChooseCampfireAction,
  onPickCampfireOption,
  onSkipCampfirePicker,
}: PrepBoardGridProps) {
  const [dragHoverCellKey, setDragHoverCellKey] = useState<string | null>(null);
  const [pointerHoverCellKey, setPointerHoverCellKey] = useState<string | null>(null);
  const [pointerHoverEnemyCellKey, setPointerHoverEnemyCellKey] = useState<string | null>(null);

  const unitAt = (col: number, row: number) => board.find((u) => u.col === col && u.row === row);
  const fromBench = dragPayload
    ? dragPayload.kind === "bench_unit"
    : !!selectedUnitUid && !board.some((u) => u.uid === selectedUnitUid);

  const allyRangeByUid = useMemo(() => {
    const map = new Map<string, EffectiveBoardUnitRange>();
    for (const u of board) {
      map.set(
        u.uid,
        computeEffectiveBoardUnitRange({
          unit: u,
          board,
          activeItemIds,
          extraBuffs,
        }),
      );
    }
    return map;
  }, [board, activeItemIds, extraBuffs]);

  const enemyRangeByUid = useMemo(() => {
    const map = new Map<string, EffectiveBoardUnitRange>();
    if (!mihoyoIntelActive || !scoutedOpponent) return map;
    const enemyExtra = scoutedOpponent.combatContext?.extraBuffs ?? [];
    for (const u of scoutedOpponent.board) {
      map.set(
        u.uid,
        computeEffectiveBoardUnitRange({
          unit: u,
          board: scoutedOpponent.board,
          activeItemIds: scoutedOpponent.itemIds,
          extraBuffs: enemyExtra,
        }),
      );
    }
    return map;
  }, [mihoyoIntelActive, scoutedOpponent]);

  const attackRangeHighlight = useMemo(() => {
    if (dragPayload) return null;
    if (pointerHoverCellKey) {
      const match = /^c(\d+)r(\d+)$/.exec(pointerHoverCellKey);
      if (match) {
        const unit = board.find((u) => u.col === Number(match[1]) && u.row === Number(match[2]));
        if (unit) {
          const info = allyRangeByUid.get(unit.uid);
          if (info) {
            return {
              side: "ally" as const,
              tiles: computeAttackRangeTiles({
                side: "ally",
                col: unit.col,
                row: unit.row,
                range: info.effectiveRange,
              }),
            };
          }
        }
      }
    }
    if (pointerHoverEnemyCellKey && mihoyoIntelActive && scoutedOpponent) {
      const match = /^ec(\d+)r(\d+)$/.exec(pointerHoverEnemyCellKey);
      if (match) {
        const enemyUnit = scoutedOpponent.board.find(
          (u) => u.col === Number(match[1]) && u.row === Number(match[2]),
        );
        if (enemyUnit) {
          const info = enemyRangeByUid.get(enemyUnit.uid);
          if (info) {
            return {
              side: "enemy" as const,
              tiles: computeAttackRangeTiles({
                side: "enemy",
                col: enemyUnit.col,
                row: enemyUnit.row,
                range: info.effectiveRange,
              }),
            };
          }
        }
      }
    }
    return null;
  }, [
    dragPayload,
    pointerHoverCellKey,
    pointerHoverEnemyCellKey,
    board,
    allyRangeByUid,
    mihoyoIntelActive,
    scoutedOpponent,
    enemyRangeByUid,
  ]);

  const rangeClassName =
    attackRangeHighlight?.side === "enemy"
      ? styles.enemyRangeHighlightCell
      : styles.rangeHighlightCell;

  const hoveredAllyUnit = useMemo(() => {
    if (dragPayload || !pointerHoverCellKey) return undefined;
    const match = /^c(\d+)r(\d+)$/.exec(pointerHoverCellKey);
    if (!match) return undefined;
    return board.find((u) => u.col === Number(match[1]) && u.row === Number(match[2]));
  }, [dragPayload, pointerHoverCellKey, board]);

  const activeBoardTraitSet = useMemo(() => {
    if (dragPayload) return new Set<TraitId>();
    if (hoveredAllyUnit) return new Set(getEffectiveUnitTraitIds(hoveredAllyUnit));
    return new Set(hoveredTraitIds);
  }, [dragPayload, hoveredAllyUnit, hoveredTraitIds]);

  const traitAllyUids = useMemo(() => {
    const out = new Set<string>();
    if (activeBoardTraitSet.size === 0 || dragPayload) return out;
    for (const u of board) {
      if (hoveredAllyUnit && u.uid === hoveredAllyUnit.uid) continue;
      if (getEffectiveUnitTraitIds(u).some((fid) => activeBoardTraitSet.has(fid))) {
        out.add(u.uid);
      }
    }
    return out;
  }, [activeBoardTraitSet, board, dragPayload, hoveredAllyUnit]);

  const arenaBaseUrl = getArenaBaseAssetUrl();
  const allyTileUrl = getTileAssetUrl("tile_ally");
  const neutralTileUrl = getTileAssetUrl("tile_neutral");
  const enemyTileUrl = getTileAssetUrl("tile_enemy");
  const highlightTileUrl = getTileAssetUrl("tile_highlight");
  const merchantSprite = useMemo(() => resolveMerchantSpriteAsset(), []);
  const ironAuraCells = useMemo(() => computePrepIronAuraCells(board), [board]);

  const isMergeHighlightFor = (unit: BoardUnitInstance | undefined): boolean => {
    if (!unit || !dragPayload) return false;
    if (dragPayload.kind === "board_unit" || dragPayload.kind === "bench_unit") {
      return (
        dragPayload.uid !== unit.uid &&
        dragPayload.unitId === unit.unitId &&
        isMihoyoUnit(unit.unitId) &&
        (unit.constellation ?? 0) < MAX_CONSTELLATION
      );
    }
    if (dragPayload.kind === "shard") {
      return dragPayload.unitId === unit.unitId && (unit.constellation ?? 0) < MAX_CONSTELLATION;
    }
    return false;
  };

  const arenaGridStyle: CSSProperties = {
    left: `${ARENA_GRID_INSET_PCT.left}%`,
    top: `${ARENA_GRID_INSET_PCT.top}%`,
    width: `${ARENA_GRID_INSET_PCT.width}%`,
    height: `${ARENA_GRID_INSET_PCT.height}%`,
  };

  return (
    <div className={styles.prepBoardContainer}>
      <div className={styles.boardHeaderRow}>
        <span className={styles.zoneLabelAlly}>我方阵地</span>
        <span className={styles.zoneLabelBuffer}>VS</span>
        <span className={styles.zoneLabelEnemy}>
          {phase === "shop_node" ? (
            <span className={styles.scoutHeaderInline}>
              <Glyph id="shop" color="#fbbf24" /> 神秘商店 · 点击购买
            </span>
          ) : phase === "campfire" ? (
            <span className={styles.scoutHeaderInline}>
              <Glyph id="campfire" color="#fb923c" /> 营火休整 · 选择行动
            </span>
          ) : mihoyoIntelActive && scoutedOpponent ? (
            <span className={styles.scoutHeaderInline}>
              <EyeOutlined /> {scoutedOpponent.opponentName}
              <Tag
                color={scoutedOpponent.source === "pvp" ? "blue" : "gold"}
                style={{ margin: 0, fontSize: 12, lineHeight: "16px", padding: "0 4px" }}
              >
                {scoutedOpponent.source === "pvp" ? "PVP" : "PVE"}
              </Tag>
            </span>
          ) : mihoyoIntelActive ? (
            "等待本轮对手"
          ) : (
            "敌方阵地"
          )}
        </span>
      </div>

      {/* Orthographic 960x440 2.5D stage aligned pixel-for-pixel with BattleCanvas */}
      <div className={styles.prepArenaStage} aria-label="备战棋盘">
        <div className={styles.prepArenaBgClip}>
          {arenaBaseUrl && (
            <img src={arenaBaseUrl} alt="" draggable={false} className={styles.prepArenaBgImg} />
          )}
        </div>

        <div
          className={styles.fullArenaGrid}
          style={arenaGridStyle}
          onMouseLeave={() => {
            setPointerHoverCellKey(null);
            setPointerHoverEnemyCellKey(null);
            onHoverTraits?.([]);
          }}
        >
          {/* Left 5x5 interactive ally zone: Layer 1 floor hitboxes + Layer 2 Y-sorted actors */}
          <div className={styles.allyBoardWrap}>
            <div className={styles.allyGrid}>
              {ROWS.map((row) =>
                COLS.map((col) => {
                  const cellKey = `c${col}r${row}`;
                  const unit = unitAt(col, row);
                  const def = unit ? getUnitDef(unit.unitId) : undefined;
                  const isSelected = unit?.uid === selectedUnitUid;
                  const gear =
                    selectedBagIndex !== null ||
                    selectedShardIndex !== null ||
                    selectedItemUid !== null;
                  const hasIronAura = ironAuraCells.has(`ally:${col}-${row}`);
                  const target = unit ? targets.get(unit.uid) : undefined;
                  const canReceiveAction = gear
                    ? !!target && !target.error
                    : (!!dragPayload || !!selectedUnitUid) &&
                      !isSelected &&
                      (!fromBench || !!unit || !populationFull);
                  const mergeHighlight = !!target?.combinedName || isMergeHighlightFor(unit);
                  const isHovered = dragHoverCellKey === cellKey;
                  const useHighlightTile =
                    Boolean(highlightTileUrl) &&
                    ((isHovered && canReceiveAction) || mergeHighlight || isSelected);
                  const tileBgUrl = useHighlightTile ? highlightTileUrl : allyTileUrl;

                  const isVersionAnswer = unit ? unit.uid === mihoyoVersionAnswerUid : false;
                  const displayName =
                    unit && def ? formatUnitDisplayName(def.name, unit.constellation) : "";
                  const unitTraits = unit ? getEffectiveUnitTraitIds(unit) : [];
                  const isTraitAlly = Boolean(unit && traitAllyUids.has(unit.uid));

                  const cellNode = (
                    <div
                      key={cellKey}
                      role="button"
                      tabIndex={0}
                      draggable={Boolean(unit)}
                      data-trait-ally={isTraitAlly ? "true" : undefined}
                      data-iron-aura={hasIronAura ? "true" : undefined}
                      aria-label={unit ? `${displayName} (${col},${row})` : `空位 ${col}-${row}`}
                      onClick={() => onCellClick(col, row, unit)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onCellClick(col, row, unit);
                        }
                      }}
                      onMouseEnter={() => {
                        setPointerHoverCellKey(cellKey);
                        if (!dragPayload) {
                          onHoverTraits?.(unit ? unitTraits : []);
                        }
                      }}
                      onMouseLeave={() => {
                        setPointerHoverCellKey((prev) => (prev === cellKey ? null : prev));
                        if (unit) onHoverTraits?.([]);
                      }}
                      onDragStart={(e) => {
                        if (!unit) return;
                        const payload: AutochessDragPayload = {
                          kind: "board_unit",
                          uid: unit.uid,
                          unitId: unit.unitId,
                        };
                        e.dataTransfer.setData(DRAG_MIME_TYPE, encodeDragPayload(payload));
                        e.dataTransfer.setData("text/plain", encodeDragPayload(payload));
                        e.dataTransfer.effectAllowed = "copyMove";
                        hideNativeDragGhost(e.dataTransfer);
                        onDragStartPayload(payload);
                      }}
                      onDragEnd={onDragEndPayload}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = mergeHighlight ? "copy" : "move";
                        if (dragHoverCellKey !== cellKey) setDragHoverCellKey(cellKey);
                      }}
                      onDragLeave={() => {
                        if (dragHoverCellKey === cellKey) setDragHoverCellKey(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDragHoverCellKey(null);
                        const raw =
                          e.dataTransfer.getData(DRAG_MIME_TYPE) ||
                          e.dataTransfer.getData("text/plain");
                        const payload = decodeDragPayload(raw) ?? dragPayload;
                        if (payload) {
                          onDropOnCell(col, row, unit, payload);
                        }
                        onDragEndPayload();
                      }}
                      style={tileBgUrl ? { backgroundImage: `url(${tileBgUrl})` } : undefined}
                      className={[
                        styles.boardCell,
                        unit ? styles.boardCellOccupied : "",
                        col === 5 ? styles.frontlineCell : "",
                        isSelected ? styles.boardCellSelected : "",
                        canReceiveAction ? styles.boardCellTarget : "",
                        mergeHighlight ? styles.boardCellMergeable : "",
                        isTraitAlly ? styles.boardCellTraitAlly : "",
                        hasIronAura ? styles.ironAuraCell : "",
                        isHovered && canReceiveAction ? styles.boardCellDragOver : "",
                        attackRangeHighlight?.tiles.allyCells.has(`ally:${col}-${row}`)
                          ? rangeClassName
                          : "",
                        target?.error ? styles.invalidTarget : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      <span className={styles.cellCoord}>
                        {col === 5 ? "前" : `C${col}`}·R{row}
                      </span>
                    </div>
                  );

                  if (unit && def) {
                    const previewNote =
                      target?.error ??
                      (target?.combinedName
                        ? `可合成：${target.combinedName}`
                        : target
                          ? selectedItemUid || dragPayload?.kind === "item"
                            ? "点击对其使用道具"
                            : "可穿戴"
                          : undefined);
                    return (
                      <Tooltip
                        key={cellKey}
                        mouseEnterDelay={0.12}
                        trigger={["hover", "focus"]}
                        placement="top"
                        zIndex={980}
                        rootClassName={`${styles.dragTip} ${s.unitTipOverlay}`}
                        title={
                          isSelected || dragPayload ? null : (
                            <UnitTooltipCard
                              unit={unit}
                              def={def}
                              displayName={displayName}
                              cost={def.cost}
                              role={unit.customRole ?? def.role}
                              factions={unitTraits}
                              strategy={friendDisplayStrategy}
                              rangeInfo={
                                allyRangeByUid.get(unit.uid) ?? {
                                  baseRange: def.stats.range,
                                  equipRangeBonus: 0,
                                  sniperRangeBonus: 0,
                                  teamRangeBonus: 0,
                                  effectiveRange: def.stats.range,
                                }
                              }
                              isVersionAnswer={isVersionAnswer}
                              footer={
                                previewNote ? (
                                  <span className={s.recipeCombo}>{previewNote}</span>
                                ) : undefined
                              }
                            />
                          )
                        }
                      >
                        {cellNode}
                      </Tooltip>
                    );
                  }
                  return cellNode;
                }),
              )}
            </div>

            {/* Layer 2: Non-blocking 2.5D Y-sorted standing unit sprites + overhead color-dot pills */}
            <div className={styles.allyActorLayer} aria-hidden="true">
              {ROWS.map((row) =>
                COLS.map((col) => {
                  const cellKey = `c${col}r${row}`;
                  const unit = unitAt(col, row);
                  const def = unit ? getUnitDef(unit.unitId) : undefined;
                  if (!unit || !def) {
                    return <div key={`actor-${cellKey}`} className={styles.actorSlotEmpty} />;
                  }

                  const isSelected = unit.uid === selectedUnitUid;
                  const isHovered = pointerHoverCellKey === cellKey;
                  const isVersionAnswer = unit.uid === mihoyoVersionAnswerUid;
                  const displayName = formatUnitDisplayName(def.name, unit.constellation);
                  const sprite = resolveUnitSpriteAsset({
                    unitId: unit.unitId,
                    role: unit.customRole ?? def.role,
                    isFriendUnit: def.isFriendUnit,
                    spriteKey: unit.spriteKey ?? def.spriteKey,
                    avatarUrl: def.avatarUrl,
                    strategy: friendDisplayStrategy,
                  });
                  const starScale = getUnitStarScale(unit.star);
                  const isBossSprite = Boolean(
                    (unit.spriteKey ?? def.spriteKey)?.startsWith("pve_"),
                  );
                  const drawSize = getUnitDrawLogicalSize({
                    star: unit.star,
                    isBoss: isBossSprite,
                  });
                  const spritePct = (drawSize / ARENA_TILE_SIZE) * 100;
                  const pillBottomPct =
                    TILE_FOOT_BOTTOM_PCT +
                    ((drawSize * UNIT_VISIBLE_TOP_RATIO) / ARENA_TILE_SIZE) * 100;
                  const pedestalH = ((17 * starScale) / ARENA_TILE_SIZE) * 100;
                  const isDraggingThis =
                    dragPayload?.kind === "board_unit" && dragPayload.uid === unit.uid;
                  const effectKind = unitHighlightEffects[unit.uid];
                  const isTraitAlly = traitAllyUids.has(unit.uid);

                  return (
                    <div
                      key={`actor-${cellKey}`}
                      className={styles.actorSlot}
                      style={{ zIndex: 10 + row + (isSelected || isHovered ? 20 : 0) }}
                    >
                      <div
                        className={[
                          styles.prepFloorShadow,
                          isDraggingThis ? styles.unitTokenDragging : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        style={{
                          bottom: `${TILE_FOOT_BOTTOM_PCT}%`,
                          height: `${pedestalH * 1.05}%`,
                        }}
                      />
                      <div
                        className={[
                          styles.prepFloorPedestal,
                          isSelected ? styles.prepPedestalSelected : "",
                          isVersionAnswer ? styles.prepPedestalAnswer : "",
                          isHovered ? styles.prepPedestalHover : "",
                          isTraitAlly ? styles.prepPedestalTraitAlly : "",
                          effectKind === "star_up" ? styles.unitEffectStarUp : "",
                          effectKind === "constellation" ? styles.unitEffectConstellation : "",
                          effectKind === "forge" ? styles.unitEffectForge : "",
                          effectKind === "growth" ? styles.unitEffectGrowth : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        style={{
                          bottom: `${TILE_FOOT_BOTTOM_PCT}%`,
                          height: `${pedestalH}%`,
                          borderColor: COST_COLORS[def.cost],
                        }}
                      />
                      <div
                        className={[
                          styles.prepStandingSpriteBox,
                          isDraggingThis ? styles.unitTokenDragging : "",
                          isHovered ? styles.prepSpriteHovered : "",
                          isTraitAlly ? styles.prepSpriteTraitAlly : "",
                          effectKind === "star_up" ? styles.prepSpriteBurst : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        style={{
                          bottom: `${TILE_FOOT_BOTTOM_PCT}%`,
                          height: `${spritePct}%`,
                        }}
                      >
                        <PixelAssetIcon
                          url={sprite.url}
                          alt={displayName}
                          size={drawSize}
                          isUnitSprite
                          accentColor={COST_COLORS[def.cost]}
                          fallbackLabel={displayName.slice(0, 2)}
                          className={styles.prepUnitPixelIcon}
                        />
                      </div>

                      {/* Keep the silhouette visible; full data is available on inspection. */}
                      <div
                        className={[
                          styles.unitHeadPill,
                          isSelected ? styles.unitHeadPillSelected : "",
                          isVersionAnswer ? styles.unitHeadPillAnswer : "",
                          isTraitAlly ? styles.unitHeadPillTraitAlly : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        style={{
                          bottom: `calc(${pillBottomPct}% + 3px)`,
                          borderTopColor: COST_COLORS[def.cost],
                        }}
                      >
                        <Plate name={displayName} star={unit.star} />
                        {unit.equipmentIds.length > 0 && (
                          <div className={styles.unitHeadEquipDots}>
                            {unit.equipmentIds.slice(0, 6).map((eqToken, idx) => {
                              const dotSpec = resolveEquipmentDotSpec(eqToken);
                              return (
                                <span
                                  key={`${eqToken}-${idx}`}
                                  className={styles.equipColorDot}
                                  style={{ backgroundColor: dotSpec.color }}
                                />
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }),
              )}
            </div>
          </div>

          {/* Middle 2x5 neutral buffer */}
          <div className={styles.bufferGrid} aria-label="中立缓冲区">
            {ROWS.map((r) =>
              [1, 2].map((b) => (
                <div
                  key={`buf-${r}-${b}`}
                  className={[
                    styles.bufferCell,
                    attackRangeHighlight?.tiles.bufferCells.has(`buf:${b}-${r}`)
                      ? rangeClassName
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  style={neutralTileUrl ? { backgroundImage: `url(${neutralTileUrl})` } : undefined}
                >
                  ·
                </div>
              )),
            )}
          </div>

          {/* Right 5x5 zone: Shop Node / Campfire / Scout Preview / Fog Underlay */}
          {phase === "shop_node" ? (
            <div className={styles.shopNodeStage} aria-label="神秘商店节点">
              <div className={styles.enemyPreviewTileUnderlay}>
                {ROWS.map((row) =>
                  ENEMY_DISPLAY_COLS.map((col) => (
                    <div
                      key={`sn-${col}-${row}`}
                      className={[
                        styles.enemyUnderlayTile,
                        attackRangeHighlight?.tiles.enemyCells.has(`enemy:${col}-${row}`)
                          ? rangeClassName
                          : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      style={enemyTileUrl ? { backgroundImage: `url(${enemyTileUrl})` } : undefined}
                    />
                  )),
                )}
              </div>

              <div className={styles.shopNodeGrid}>
                {shopNodeOffers.slice(0, 10).map((offer) => {
                  const def = offer.itemId ? getRogueItemDef(offer.itemId) : undefined;
                  const colPos = (offer.slot % 2) + 1;
                  const rowPos = Math.floor(offer.slot / 2) + 1;
                  const rarityMeta = RARITY_META[offer.rarity];
                  const affordable = gold >= offer.cost;
                  const soldOut = offer.purchased || !def;

                  if (!def) {
                    return (
                      <div
                        key={`shop-slot-${offer.slot}`}
                        className={`${styles.shopNodeOfferTile} ${styles.shopNodeOfferSold}`}
                        style={{ gridColumn: colPos, gridRow: rowPos }}
                      >
                        <span className={styles.shopNodeSoldOverlay}>售罄</span>
                      </div>
                    );
                  }

                  const icon = resolveRogueItemIconAsset(def.id);
                  return (
                    <Tooltip
                      key={`shop-slot-${offer.slot}`}
                      placement="top"
                      zIndex={980}
                      rootClassName={styles.dragTip}
                      title={
                        <div className={styles.unitTooltipBody}>
                          <div className={styles.unitTooltipTitleRow}>
                            <strong style={{ color: rarityMeta.color }}>{def.name}</strong>
                            <span className={styles.unitTooltipMeta}>
                              {rarityMeta.label} · {def.unique ? "独特" : "可叠加"} ·{" "}
                              {ITEM_TRIGGER_LABELS[def.trigger]}
                            </span>
                          </div>
                          <div>
                            <RichStatText text={def.description} />
                          </div>
                          {def.teamStats && (
                            <div className={styles.unitTooltipStats}>
                              <Modifiers stats={def.teamStats} />
                            </div>
                          )}
                          <div className={styles.unitTooltipHint}>
                            {soldOut
                              ? "该商品已售罄"
                              : affordable
                                ? `点击花费 ${offer.cost} 金购买`
                                : `金币不足（需要 ${offer.cost} 金）`}
                          </div>
                        </div>
                      }
                    >
                      <button
                        type="button"
                        disabled={soldOut}
                        aria-disabled={soldOut || !affordable}
                        aria-label={`${def.name} ${offer.cost}金 ${soldOut ? "售罄" : ""}`}
                        data-affordable={affordable}
                        data-sold={soldOut}
                        className={[
                          styles.shopNodeOfferTile,
                          soldOut ? styles.shopNodeOfferSold : "",
                          !soldOut && !affordable ? styles.shopNodeOfferExpensive : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        style={{
                          gridColumn: colPos,
                          gridRow: rowPos,
                          borderColor: soldOut ? undefined : rarityMeta.color,
                        }}
                        onClick={() => !soldOut && onBuyShopNodeItem?.(offer.slot)}
                      >
                        <PixelAssetIcon
                          url={icon.url}
                          secondaryUrl={icon.secondaryUrl}
                          alt={def.name}
                          size={44}
                          className={styles.shopNodeOfferIcon}
                          style={{ width: "auto", height: "100%", minWidth: 0 }}
                          accentColor={rarityMeta.color}
                        />
                        <span className={styles.shopNodePriceBadge}>{offer.cost}金</span>
                        {soldOut && <span className={styles.shopNodeSoldOverlay}>售罄</span>}
                      </button>
                    </Tooltip>
                  );
                })}

                <div className={styles.merchantHeaderCell}>
                  <div className={styles.merchantBubble}>
                    <strong>神秘行商</strong>
                    <span>「挑点好货，离店 +2 XP」</span>
                  </div>
                </div>

                <div className={styles.merchantSpot} aria-label="神秘商人">
                  <div className={styles.merchantAura} aria-hidden="true" />
                  {merchantSprite.url ? (
                    <img
                      src={merchantSprite.url}
                      alt="神秘商人"
                      draggable={false}
                      className={styles.merchantSpriteImg}
                    />
                  ) : (
                    <Glyph id="shop" color="#f59e0b" size={44} />
                  )}
                </div>

                <div className={styles.merchantFooterCell}>
                  <span>
                    可用 {gold} 金 · 售罄不刷新
                    <br />
                    货架：4普 / 3稀 / 2史 / 1传
                  </span>
                </div>
              </div>
            </div>
          ) : phase === "campfire" && campfireState ? (
            <div className={styles.campfireStage} aria-label="营火休整节点">
              <div className={styles.enemyPreviewTileUnderlay}>
                {ROWS.map((row) =>
                  ENEMY_DISPLAY_COLS.map((col) => (
                    <div
                      key={`cf-${col}-${row}`}
                      className={[
                        styles.enemyUnderlayTile,
                        attackRangeHighlight?.tiles.enemyCells.has(`enemy:${col}-${row}`)
                          ? rangeClassName
                          : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      style={enemyTileUrl ? { backgroundImage: `url(${enemyTileUrl})` } : undefined}
                    />
                  )),
                )}
              </div>

              <div className={styles.campfirePanel}>
                <div className={styles.campfireBanner}>
                  <Glyph id="campfire" color="#fb923c" size={16} />
                  <strong>
                    {campfireState.mode === "hub"
                      ? "篝火 · 选 1 项"
                      : campfireState.mode === "explore_pick"
                        ? "探索 · 道具三选一"
                        : "招募 · 棋子三选一"}
                  </strong>
                  <span>离店 +2 XP</span>
                </div>

                {campfireState.mode === "hub" && (
                  <div className={styles.campfireCardsList}>
                    <button
                      type="button"
                      className={styles.campfireCard}
                      aria-label={`休息 恢复 ${campfireState.healAmount} 生命值`}
                      onClick={() => onChooseCampfireAction?.("rest")}
                    >
                      <span className={styles.campfireCardIcon}>
                        <Glyph id="maxHp" color="#4ade80" size={20} />
                      </span>
                      <span className={styles.campfireCardBody}>
                        <strong>
                          休息 · 恢复 <RichStatText text={`+${campfireState.healAmount} 生命值`} />
                        </strong>
                        <small>
                          <RichStatText text="恢复 30% 最大生命值（保底 18）" />
                        </small>
                      </span>
                    </button>

                    <button
                      type="button"
                      className={styles.campfireCard}
                      aria-label="探索 道具三选一"
                      onClick={() => onChooseCampfireAction?.("explore")}
                    >
                      <span className={styles.campfireCardIcon}>
                        <Glyph id="reward" color="#38bdf8" size={20} />
                      </span>
                      <span className={styles.campfireCardBody}>
                        <strong>探索 · 道具三选一</strong>
                        <small>常规道具池 3 选 1（不含羁绊）</small>
                      </span>
                    </button>

                    <button
                      type="button"
                      className={styles.campfireCard}
                      aria-label="招募 棋子三选一"
                      onClick={() => onChooseCampfireAction?.("recruit")}
                    >
                      <span className={styles.campfireCardIcon}>
                        <Glyph id="units" color="#ffc65c" size={20} />
                      </span>
                      <span className={styles.campfireCardBody}>
                        <strong>招募 · 棋子三选一</strong>
                        <small>按当前商店概率免费 3 选 1</small>
                      </span>
                    </button>
                  </div>
                )}

                {campfireState.mode === "explore_pick" && (
                  <>
                    <div className={styles.campfireCardsList}>
                      {(campfireState.optionItemIds ?? []).map((itemId) => {
                        const def = getRogueItemDef(itemId);
                        if (!def) return null;
                        const rarityMeta = RARITY_META[def.rarity];
                        const icon = resolveRogueItemIconAsset(itemId);
                        return (
                          <Tooltip
                            key={itemId}
                            zIndex={980}
                            rootClassName={styles.dragTip}
                            title={
                              <div className={styles.unitTooltipBody}>
                                <strong style={{ color: rarityMeta.color }}>
                                  {def.name} ({rarityMeta.label} · {def.unique ? "独特" : "可叠加"})
                                </strong>
                                <div>
                                  <RichStatText text={def.description} />
                                </div>
                              </div>
                            }
                          >
                            <button
                              type="button"
                              className={styles.campfireCard}
                              aria-label={`选择 ${def.name}`}
                              style={{ borderLeftColor: rarityMeta.color }}
                              onClick={() => onPickCampfireOption?.(itemId)}
                            >
                              <PixelAssetIcon
                                url={icon.url}
                                secondaryUrl={icon.secondaryUrl}
                                alt={def.name}
                                size={32}
                                accentColor={rarityMeta.color}
                              />
                              <span className={styles.campfireCardBody}>
                                <strong>
                                  {def.name} ·{" "}
                                  <span style={{ color: rarityMeta.color }}>
                                    {rarityMeta.label}
                                  </span>
                                </strong>
                                <small>
                                  <RichStatText text={def.description} />
                                </small>
                              </span>
                            </button>
                          </Tooltip>
                        );
                      })}
                    </div>
                    <Button
                      size="small"
                      className={styles.campfireSkipBtn}
                      onClick={() => onSkipCampfirePicker?.()}
                    >
                      跳过并离开营火
                    </Button>
                  </>
                )}

                {campfireState.mode === "recruit_pick" && (
                  <>
                    <div className={styles.campfireCardsList}>
                      {(campfireState.optionUnitIds ?? []).map((unitId) => {
                        const def = getUnitDef(unitId);
                        if (!def) return null;
                        const sprite = resolveUnitSpriteAsset({
                          unitId,
                          role: def.role,
                          isFriendUnit: def.isFriendUnit,
                          spriteKey: def.spriteKey,
                          avatarUrl: def.avatarUrl,
                          strategy: friendDisplayStrategy,
                        });
                        const selectable = canRecruitUnit ? canRecruitUnit(unitId) : true;
                        return (
                          <Tooltip
                            key={unitId}
                            zIndex={980}
                            rootClassName={`${styles.dragTip} ${s.unitTipOverlay}`}
                            title={
                              <UnitTooltipCard
                                def={def}
                                strategy={friendDisplayStrategy}
                                footer={!selectable ? <em>备战席已满或牌库已空</em> : undefined}
                              />
                            }
                          >
                            <button
                              type="button"
                              disabled={!selectable}
                              aria-disabled={!selectable}
                              aria-label={`招募 ${def.name}`}
                              className={styles.campfireCard}
                              style={{ borderLeftColor: COST_COLORS[def.cost] }}
                              onClick={() => selectable && onPickCampfireOption?.(unitId)}
                            >
                              <PixelAssetIcon
                                url={sprite.url}
                                alt={def.name}
                                size={34}
                                isUnitSprite
                                accentColor={COST_COLORS[def.cost]}
                              />
                              <span className={styles.campfireCardBody}>
                                <strong>
                                  {def.name} ·{" "}
                                  <span style={{ color: COST_COLORS[def.cost] }}>{def.cost}费</span>
                                </strong>
                                <small>
                                  {def.factions
                                    .map((fid) => TRAIT_MAP[fid]?.name ?? fid)
                                    .join(" / ")}{" "}
                                  · {selectable ? def.skill.name : "备战席已满"}
                                </small>
                              </span>
                            </button>
                          </Tooltip>
                        );
                      })}
                    </div>
                    <Button
                      size="small"
                      className={styles.campfireSkipBtn}
                      onClick={() => onSkipCampfirePicker?.()}
                    >
                      跳过并离开营火
                    </Button>
                  </>
                )}
              </div>
            </div>
          ) : mihoyoIntelActive && scoutedOpponent ? (
            <div className={styles.enemyBoardWrap} aria-label="敌方情报预览">
              <div className={styles.enemyScoutGrid}>
                {ROWS.map((row) =>
                  ENEMY_DISPLAY_COLS.map((col) => {
                    const enemyUnit = scoutedOpponent.board.find(
                      (u) => u.col === col && u.row === row,
                    );
                    const eDef = enemyUnit ? getUnitDef(enemyUnit.unitId) : undefined;
                    const eName = enemyUnit
                      ? formatUnitDisplayName(
                          enemyUnit.customName ?? eDef?.name ?? enemyUnit.unitId,
                          enemyUnit.constellation,
                        )
                      : "";
                    const eCost = enemyUnit ? (enemyUnit.customCost ?? eDef?.cost ?? 1) : 1;
                    const eRole = enemyUnit
                      ? (enemyUnit.customRole ?? eDef?.role ?? "warrior")
                      : "warrior";
                    const eFactions = enemyUnit
                      ? (enemyUnit.customFactions ??
                        (enemyUnit.customFaction
                          ? [enemyUnit.customFaction]
                          : (eDef?.factions ?? [])))
                      : [];

                    const eCellKey = `ec${col}r${row}`;
                    const cellEl = (
                      <div
                        key={eCellKey}
                        aria-label={enemyUnit ? `敌方 ${eName} (${col},${row})` : undefined}
                        onMouseEnter={() => setPointerHoverEnemyCellKey(eCellKey)}
                        onMouseLeave={() =>
                          setPointerHoverEnemyCellKey((prev) => (prev === eCellKey ? null : prev))
                        }
                        style={
                          enemyTileUrl ? { backgroundImage: `url(${enemyTileUrl})` } : undefined
                        }
                        className={[
                          styles.enemyScoutCell,
                          col === 5 ? styles.enemyFrontlineCell : "",
                          attackRangeHighlight?.tiles.enemyCells.has(`enemy:${col}-${row}`)
                            ? rangeClassName
                            : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                      >
                        <span className={styles.cellCoord}>
                          {col === 5 ? "前" : `C${col}`}·R{row}
                        </span>
                      </div>
                    );

                    if (enemyUnit) {
                      const eRangeFallback =
                        enemyUnit.customStats?.range ?? eDef?.stats.range ?? 1.35;
                      return (
                        <Tooltip
                          key={eCellKey}
                          mouseEnterDelay={0.12}
                          trigger={["hover", "focus"]}
                          placement="top"
                          zIndex={980}
                          rootClassName={`${styles.dragTip} ${s.unitTipOverlay}`}
                          title={
                            <UnitTooltipCard
                              unit={enemyUnit}
                              def={eDef}
                              displayName={eName}
                              cost={eCost}
                              role={eRole}
                              factions={eFactions}
                              skill={eDef?.skill}
                              skillName={eDef?.skill.name}
                              skillSummary={eDef?.skill.summary}
                              strategy={friendDisplayStrategy}
                              rangeInfo={
                                enemyRangeByUid.get(enemyUnit.uid) ?? {
                                  baseRange: eRangeFallback,
                                  equipRangeBonus: 0,
                                  sniperRangeBonus: 0,
                                  teamRangeBonus: 0,
                                  effectiveRange: eRangeFallback,
                                }
                              }
                              isVersionAnswer={
                                scoutedOpponent.combatContext?.versionAnswerUid === enemyUnit.uid
                              }
                              isEnemy
                            />
                          }
                        >
                          {cellEl}
                        </Tooltip>
                      );
                    }
                    return cellEl;
                  }),
                )}
              </div>

              <div className={styles.enemyActorLayer} aria-hidden="true">
                {ROWS.map((row) =>
                  ENEMY_DISPLAY_COLS.map((col) => {
                    const enemyUnit = scoutedOpponent.board.find(
                      (u) => u.col === col && u.row === row,
                    );
                    if (!enemyUnit) {
                      return <div key={`eactor-${col}-${row}`} className={styles.actorSlotEmpty} />;
                    }

                    const eDef = getUnitDef(enemyUnit.unitId);
                    const eName = formatUnitDisplayName(
                      enemyUnit.customName ?? eDef?.name ?? enemyUnit.unitId,
                      enemyUnit.constellation,
                    );
                    const eCost = enemyUnit.customCost ?? eDef?.cost ?? 1;
                    const eRole = enemyUnit.customRole ?? eDef?.role ?? "warrior";
                    const spriteKey = enemyUnit.spriteKey ?? eDef?.spriteKey;
                    const eSprite = resolveUnitSpriteAsset({
                      unitId: enemyUnit.unitId,
                      role: eRole,
                      isFriendUnit: eDef?.isFriendUnit,
                      spriteKey,
                      avatarUrl: eDef?.avatarUrl,
                      strategy: friendDisplayStrategy,
                    });
                    const starScale = getUnitStarScale(enemyUnit.star);
                    const isBossSprite = Boolean(spriteKey?.startsWith("pve_"));
                    const drawSize = getUnitDrawLogicalSize({
                      star: enemyUnit.star,
                      isBoss: isBossSprite,
                    });
                    const spritePct = (drawSize / ARENA_TILE_SIZE) * 100;
                    const pillBottomPct =
                      TILE_FOOT_BOTTOM_PCT +
                      ((drawSize * UNIT_VISIBLE_TOP_RATIO) / ARENA_TILE_SIZE) * 100;
                    const pedestalH = ((17 * starScale) / ARENA_TILE_SIZE) * 100;

                    return (
                      <div
                        key={`eactor-${col}-${row}`}
                        className={styles.actorSlot}
                        style={{ zIndex: 10 + row }}
                      >
                        <div
                          className={styles.prepFloorShadow}
                          style={{
                            bottom: `${TILE_FOOT_BOTTOM_PCT}%`,
                            height: `${pedestalH * 1.05}%`,
                          }}
                        />
                        <div
                          className={styles.prepEnemyPedestal}
                          style={{
                            bottom: `${TILE_FOOT_BOTTOM_PCT}%`,
                            height: `${pedestalH}%`,
                          }}
                        />
                        <div
                          className={styles.prepStandingSpriteBox}
                          style={{
                            bottom: `${TILE_FOOT_BOTTOM_PCT}%`,
                            height: `${spritePct}%`,
                          }}
                        >
                          <PixelAssetIcon
                            url={eSprite.url}
                            alt={eName}
                            size={drawSize}
                            facing={-1}
                            isUnitSprite
                            accentColor={COST_COLORS[eCost]}
                            fallbackLabel={eName.slice(0, 2)}
                            className={styles.prepUnitPixelIcon}
                          />
                        </div>
                        <div
                          className={styles.unitHeadPill}
                          style={{
                            bottom: `calc(${pillBottomPct}% + 3px)`,
                            borderTopColor: COST_COLORS[eCost],
                          }}
                        >
                          <Plate name={eName} star={enemyUnit.star} />
                          {enemyUnit.equipmentIds.length > 0 && (
                            <div className={styles.unitHeadEquipDots}>
                              {enemyUnit.equipmentIds.slice(0, 6).map((eqToken, idx) => {
                                const dotSpec = resolveEquipmentDotSpec(eqToken);
                                return (
                                  <span
                                    key={`${eqToken}-${idx}`}
                                    className={styles.equipColorDot}
                                    style={{ backgroundColor: dotSpec.color }}
                                  />
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  }),
                )}
              </div>
            </div>
          ) : (
            <div className={styles.enemyPreviewGrid} aria-label="敌方阵地">
              <div className={styles.enemyPreviewTileUnderlay}>
                {ROWS.map((row) =>
                  ENEMY_DISPLAY_COLS.map((col) => (
                    <div
                      key={`ep-${col}-${row}`}
                      className={[
                        styles.enemyUnderlayTile,
                        attackRangeHighlight?.tiles.enemyCells.has(`enemy:${col}-${row}`)
                          ? rangeClassName
                          : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      style={enemyTileUrl ? { backgroundImage: `url(${enemyTileUrl})` } : undefined}
                    />
                  )),
                )}
              </div>
              <div className={styles.enemyPreviewHint}>
                <Glyph id="frozen" size={24} />
                <strong>敌方布阵未公开</strong>
                <span className={styles.enemyIntelTip}>激活 2 米卫兵可侦察</span>
              </div>
            </div>
          )}
        </div>
        {arenaFooter}
      </div>
    </div>
  );
}
