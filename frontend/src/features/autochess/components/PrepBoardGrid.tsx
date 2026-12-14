import { Glyph, EquipmentMark, TraitMark } from "./BridgeIcons";
import { UnitSummary } from "./CrewDetail";
import type { GoodsTargets } from "../model/prepPreview";
import { useState, type CSSProperties } from "react";
import { Tag, Tooltip } from "antd";
import { EyeOutlined } from "@ant-design/icons";
import { PixelAssetIcon } from "@/features/autochess/components/PixelAssetIcon";
import {
  MAX_CONSTELLATION,
  getEquipmentDef,
  parseEquipmentToken,
} from "@/features/autochess/data/equipment";
import { COST_COLORS, ROLE_META, TRAIT_MAP } from "@/features/autochess/data/traits";
import {
  formatUnitDisplayName,
  getUnitDef,
  isMihoyoUnit,
  starStatMultiplier,
} from "@/features/autochess/data/units";
import {
  DEFAULT_FRIEND_DISPLAY_STRATEGY,
  getArenaBaseAssetUrl,
  getTileAssetUrl,
  resolveEquipmentDotSpec,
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
  FriendDisplayStrategy,
  OpponentSnapshotPayload,
  RoleId,
  TraitId,
  UnitCost,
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
  targets: GoodsTargets;
  populationFull: boolean;
  board: readonly BoardUnitInstance[];
  selectedUnitUid: string | null;
  selectedBagIndex: number | null;
  selectedShardIndex: number | null;
  dragPayload: AutochessDragPayload | null;
  friendDisplayStrategy?: FriendDisplayStrategy;
  unitHighlightEffects?: Readonly<Record<string, PrepUnitEffectKind>>;
  mihoyoVersionAnswerUid: string | null;
  mihoyoIntelActive: boolean;
  scoutedOpponent: OpponentSnapshotPayload | null;
  onDragStartPayload: (payload: AutochessDragPayload) => void;
  onDragEndPayload: () => void;
  onCellClick: (col: number, row: number, unit: BoardUnitInstance | undefined) => void;
  onDropOnCell: (
    col: number,
    row: number,
    occupant: BoardUnitInstance | undefined,
    payload: AutochessDragPayload,
  ) => void;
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

function buildBoardUnitHoverTooltip(params: {
  unit: BoardUnitInstance;
  displayName: string;
  cost: UnitCost;
  role: RoleId;
  factions: readonly TraitId[];
  skillName?: string;
  skillSummary?: string;
  isEnemy: boolean;
  preview?: string;
  isVersionAnswer: boolean;
}) {
  const {
    unit,
    displayName,
    cost,
    role,
    factions,
    skillName,
    skillSummary,
    isEnemy,
    isVersionAnswer,
  } = params;
  const def = getUnitDef(unit.unitId);
  const starMult = starStatMultiplier(unit.star as UnitStar);
  const baseStats = unit.customStats ?? def?.stats;

  return (
    <div className={styles.unitTooltipBody}>
      <div className={styles.unitTooltipTitleRow}>
        <span
          className={styles.unitTooltipCostDot}
          style={{ backgroundColor: COST_COLORS[cost] }}
        />
        <strong>
          {displayName} {"★".repeat(unit.star)}
        </strong>
        <span className={styles.unitTooltipMeta}>
          {cost}费 · {ROLE_META[role].label}
        </span>
      </div>
      {def && !unit.customStats ? (
        <UnitSummary unit={unit} def={def} />
      ) : (
        <>
          <div className={styles.unitTooltipBadges}>
            {factions.map((fid) => (
              <span key={fid} className={styles.unitTooltipTraitChip}>
                <TraitMark id={fid} />
                {TRAIT_MAP[fid]?.name ?? fid}
              </span>
            ))}

            {unit.growthStacks && unit.growthStacks > 0 ? (
              <span className={styles.unitTooltipGrowthTag}>成长 +{unit.growthStacks}</span>
            ) : null}
          </div>
          {baseStats && (
            <div className={styles.unitTooltipStats}>
              <span>HP {Math.round(baseStats.maxHp * starMult)}</span>
              <span>AD {Math.round(baseStats.ad * starMult)}</span>
              <span>AP {Math.round(baseStats.ap * starMult)}</span>
              <span>AS {baseStats.attackSpeed.toFixed(2)}</span>
              <span>
                双抗 {baseStats.armor}/{baseStats.mr}
              </span>
              <span>射程 {baseStats.range}</span>
            </div>
          )}
          {skillName && skillSummary && (
            <div className={styles.unitTooltipSkill}>
              <strong>{skillName}</strong>：{skillSummary}
            </div>
          )}
        </>
      )}
      {isVersionAnswer && <strong>版本答案</strong>}
      {params.preview && <p>{params.preview}</p>}
      {unit.equipmentIds.length > 0 && (
        <div className={styles.unitTooltipEquipList}>
          {unit.equipmentIds.map((eqToken, idx) => {
            const dot = resolveEquipmentDotSpec(eqToken);
            const parsed = parseEquipmentToken(eqToken);
            const eq = getEquipmentDef(parsed.baseId);
            return (
              <div key={`${eqToken}-${idx}`} className={styles.unitTooltipEquipRow}>
                <EquipmentMark token={eqToken} size={24} />
                <span>
                  {dot.label}
                  {eq?.description ? `（${eq.description}）` : ""}
                </span>
              </div>
            );
          })}
        </div>
      )}
      <div className={styles.unitTooltipHint}>
        {isEnemy
          ? "敌方侦察信息"
          : role === "assassin"
            ? "刺客建议部署中排（第 3 列）防开局集火 · 点击选中/拖拽换位"
            : "点击选中 / 拖拽换位或合成命座"}
      </div>
    </div>
  );
}

export function PrepBoardGrid({
  board,
  selectedUnitUid,
  targets,
  populationFull,
  selectedBagIndex,
  selectedShardIndex,
  dragPayload,
  friendDisplayStrategy = DEFAULT_FRIEND_DISPLAY_STRATEGY,
  unitHighlightEffects = {},
  mihoyoVersionAnswerUid,
  mihoyoIntelActive,
  scoutedOpponent,
  onDragStartPayload,
  onDragEndPayload,
  onCellClick,
  onDropOnCell,
}: PrepBoardGridProps) {
  const [dragHoverCellKey, setDragHoverCellKey] = useState<string | null>(null);
  const [pointerHoverCellKey, setPointerHoverCellKey] = useState<string | null>(null);

  const unitAt = (col: number, row: number) => board.find((u) => u.col === col && u.row === row);
  const fromBench = dragPayload
    ? dragPayload.kind === "bench_unit"
    : !!selectedUnitUid && !board.some((u) => u.uid === selectedUnitUid);

  const arenaBaseUrl = getArenaBaseAssetUrl();
  const allyTileUrl = getTileAssetUrl("tile_ally");
  const neutralTileUrl = getTileAssetUrl("tile_neutral");
  const enemyTileUrl = getTileAssetUrl("tile_enemy");
  const highlightTileUrl = getTileAssetUrl("tile_highlight");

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
          {mihoyoIntelActive && scoutedOpponent ? (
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

        <div className={styles.fullArenaGrid} style={arenaGridStyle}>
          {/* Left 5x5 interactive ally zone: Layer 1 floor hitboxes + Layer 2 Y-sorted actors */}
          <div className={styles.allyBoardWrap}>
            <div className={styles.allyGrid}>
              {ROWS.map((row) =>
                COLS.map((col) => {
                  const cellKey = `c${col}r${row}`;
                  const unit = unitAt(col, row);
                  const def = unit ? getUnitDef(unit.unitId) : undefined;
                  const isSelected = unit?.uid === selectedUnitUid;
                  const gear = selectedBagIndex !== null || selectedShardIndex !== null;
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

                  const cellNode = (
                    <div
                      key={cellKey}
                      role="button"
                      tabIndex={0}
                      draggable={Boolean(unit)}
                      aria-label={unit ? `${displayName} (${col},${row})` : `空位 ${col}-${row}`}
                      onClick={() => onCellClick(col, row, unit)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onCellClick(col, row, unit);
                        }
                      }}
                      onMouseEnter={() => setPointerHoverCellKey(cellKey)}
                      onMouseLeave={() => {
                        if (pointerHoverCellKey === cellKey) setPointerHoverCellKey(null);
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
                        isHovered && canReceiveAction ? styles.boardCellDragOver : "",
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
                    return (
                      <Tooltip
                        key={cellKey}
                        mouseEnterDelay={0.12}
                        trigger={["hover", "focus"]}
                        placement="top"
                        zIndex={980}
                        rootClassName={styles.dragTip}
                        title={
                          isSelected || dragPayload
                            ? null
                            : buildBoardUnitHoverTooltip({
                                unit,
                                displayName,
                                cost: def.cost,
                                role: unit.customRole ?? def.role,
                                factions: def.factions,
                                skillName: def.skill.name,
                                skillSummary: def.skill.summary,
                                isEnemy: false,
                                preview:
                                  target?.error ??
                                  (target?.combinedName
                                    ? `可合成：${target.combinedName}`
                                    : target
                                      ? "可穿戴"
                                      : undefined),
                                isVersionAnswer,
                              })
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
                  className={styles.bufferCell}
                  style={neutralTileUrl ? { backgroundImage: `url(${neutralTileUrl})` } : undefined}
                >
                  ·
                </div>
              )),
            )}
          </div>

          {/* Right 5x5 enemy zone: matching 2.5D standing scout preview or underlay */}
          {mihoyoIntelActive && scoutedOpponent ? (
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

                    const cellEl = (
                      <div
                        key={`ec${col}r${row}`}
                        aria-label={enemyUnit ? `敌方 ${eName} (${col},${row})` : undefined}
                        style={
                          enemyTileUrl ? { backgroundImage: `url(${enemyTileUrl})` } : undefined
                        }
                        className={[
                          styles.enemyScoutCell,
                          col === 5 ? styles.enemyFrontlineCell : "",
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
                      return (
                        <Tooltip
                          key={`ec${col}r${row}`}
                          mouseEnterDelay={0.12}
                          trigger={["hover", "focus"]}
                          placement="top"
                          title={buildBoardUnitHoverTooltip({
                            unit: enemyUnit,
                            displayName: eName,
                            cost: eCost,
                            role: eRole,
                            factions: eFactions,
                            skillName: eDef?.skill.name,
                            skillSummary: eDef?.skill.summary,
                            isEnemy: true,
                            isVersionAnswer:
                              scoutedOpponent.combatContext?.versionAnswerUid === enemyUnit.uid,
                          })}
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
                      className={styles.enemyUnderlayTile}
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
      </div>
    </div>
  );
}
