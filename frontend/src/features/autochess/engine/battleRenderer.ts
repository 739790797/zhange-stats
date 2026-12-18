import { COST_COLORS, ROLE_META, TRAIT_MAP } from "@/features/autochess/data/traits";
import {
  getArenaBaseAssetUrl,
  getCachedAssetImage,
  getTileAssetUrl,
  getVfxAssetSpec,
  resolveEquipmentDotSpec,
  resolveUnitAnimAsset,
  resolveUnitSpriteAsset,
  type ResolvedUnitAnim,
  type ResolvedUnitSprite,
  type ResolvedVfxSpec,
  type UnitAnimClipName,
  type UnitAnimClipSpec,
} from "@/features/autochess/engine/assetLoader";
import {
  ARENA_COLS,
  ARENA_LOGICAL_HEIGHT,
  ARENA_LOGICAL_WIDTH,
  ARENA_ROWS,
  ARENA_TILE_SIZE,
  UNIT_BASE_DRAW_SIZE,
  UNIT_CHEST_HEIGHT_RATIO,
  getTileLogicalRect,
  getUnitChestLogicalY,
  getUnitDrawLogicalSize,
  getUnitFootLogicalPx,
  getUnitHeadTopLogicalY,
  getUnitStarScale,
  gridToLogicalPx,
} from "@/features/autochess/engine/boardProjection";
import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  DT,
  type CombatRenderSnapshot,
  type CombatUnitRuntime,
} from "@/features/autochess/engine/combat";
import { computeAttackSpeed } from "@/features/autochess/engine/formulas";
import type { FriendDisplayStrategy, RoundNodeKind } from "@/features/autochess/engine/types";

export const DEATH_BUFFER_SEC = 0.45;

export interface RenderFrameContext {
  snap: CombatRenderSnapshot;
  friendDisplayStrategy: FriendDisplayStrategy;
  opponentName: string;
  opponentSource: "pvp" | "pve";
  roundNum?: number;
  roundKind?: RoundNodeKind;
  postFinishElapsedSec: number;
  /** Sub-tick frame accumulator from rAF loop [0, DT) for smooth 60fps animation & VFX */
  renderTimeOffsetSec?: number;
  movingUids: ReadonlySet<string>;
  hoveredUnitUid?: string | null;
  reducedMotion: boolean;
}

export interface UnitAnimFrameSelection {
  clipName: UnitAnimClipName;
  frameIndex: number;
  clipProgress: number;
}

interface PreparedUnitRender {
  u: CombatUnitRuntime;
  isBoss: boolean;
  starScale: number;
  drawSize: number;
  baseFoot: { x: number; y: number };
  footX: number;
  footY: number;
  barFootY: number;
  airLift: number;
  alpha: number;
  scaleY: number;
  rotRad: number;
  resolvedSprite: ResolvedUnitSprite;
  spriteImg: HTMLImageElement | null;
  resolvedAnim: ResolvedUnitAnim | null;
  animImg: HTMLImageElement | null;
  animFrame: UnitAnimFrameSelection | null;
}

interface DepthRenderable {
  sortY: number;
  tieRank: number;
  tieOrder: number;
  draw: () => void;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function sampleAnimClipFrame(
  clip: UnitAnimClipSpec,
  elapsedSec: number,
  fpsOverride?: number,
): { frameIndex: number; clipProgress: number } {
  const count = Math.max(1, clip.frameCount);
  const fps = Math.max(1, fpsOverride ?? clip.fps);
  if (clip.loop) {
    const step = Math.max(0, elapsedSec) * fps;
    const raw = Math.floor(step) % count;
    return {
      frameIndex: clip.startFrame + raw,
      clipProgress: (step % count) / count,
    };
  }
  const duration = count / fps;
  const progress = clamp01(Math.max(0, elapsedSec) / Math.max(0.001, duration));
  const raw = Math.min(count - 1, Math.floor(Math.max(0, elapsedSec) * fps));
  return {
    frameIndex: clip.startFrame + raw,
    clipProgress: progress,
  };
}

export function resolveUnitAnimFrame(params: {
  u: CombatUnitRuntime;
  anim: ResolvedUnitAnim;
  tick: number;
  timeSec: number;
  subStepSec: number;
  isMoving: boolean;
  frenzy?: boolean;
  reducedMotion: boolean;
}): UnitAnimFrameSelection {
  const { u, anim, tick, timeSec, subStepSec, isMoving, frenzy, reducedMotion } = params;
  const clips = anim.clips;
  const clampIdx = (idx: number) => Math.max(0, Math.min(anim.frames - 1, idx));

  if (reducedMotion) {
    const idleClip = clips.idle ?? Object.values(clips)[0];
    return {
      clipName: "idle",
      frameIndex: clampIdx(idleClip?.startFrame ?? 0),
      clipProgress: 0,
    };
  }

  if (!u.alive) {
    if (clips.death && u.deathTick >= 0) {
      const ageSec = Math.max(0, (tick - u.deathTick) * DT + subStepSec);
      const s = sampleAnimClipFrame(clips.death, ageSec);
      return {
        clipName: "death",
        frameIndex: clampIdx(s.frameIndex),
        clipProgress: s.clipProgress,
      };
    }
    if (clips.hit) {
      return {
        clipName: "hit",
        frameIndex: clampIdx(clips.hit.startFrame),
        clipProgress: 0,
      };
    }
    const idleClip = clips.idle ?? Object.values(clips)[0];
    return {
      clipName: "idle",
      frameIndex: clampIdx(idleClip?.startFrame ?? 0),
      clipProgress: 0,
    };
  }

  const castClip = clips.cast;
  const atkClip = clips.attack;
  const castDurationSec = castClip ? castClip.frameCount / Math.max(1, castClip.fps) : 0;
  const castAgeSec =
    u.lastCastTick >= 0 ? (tick - u.lastCastTick) * DT + subStepSec : Number.POSITIVE_INFINITY;
  const castActive = Boolean(castClip && castAgeSec >= 0 && castAgeSec < castDurationSec);

  const atkSpeed = computeAttackSpeed(u.baseAttackSpeed, u.bonusAttackSpeedPct) * (frenzy ? 2 : 1);
  const atkFps = atkClip
    ? Math.min(
        atkClip.fps * 2.2,
        Math.max(atkClip.fps, atkSpeed * Math.max(1, atkClip.frameCount) * 1.15),
      )
    : 12;
  const atkDurationSec = atkClip ? atkClip.frameCount / Math.max(1, atkFps) : 0;
  const atkAgeSec =
    u.lastAttackTick >= 0 ? (tick - u.lastAttackTick) * DT + subStepSec : Number.POSITIVE_INFINITY;
  const atkActive = Boolean(atkClip && atkAgeSec >= 0 && atkAgeSec < atkDurationSec);

  if (castActive && (!atkActive || u.lastCastTick >= u.lastAttackTick) && castClip) {
    const s = sampleAnimClipFrame(castClip, castAgeSec);
    return {
      clipName: "cast",
      frameIndex: clampIdx(s.frameIndex),
      clipProgress: s.clipProgress,
    };
  }

  if (atkActive && atkClip) {
    const s = sampleAnimClipFrame(atkClip, atkAgeSec, atkFps);
    return {
      clipName: "attack",
      frameIndex: clampIdx(s.frameIndex),
      clipProgress: s.clipProgress,
    };
  }

  const hitClip = clips.hit;
  const hitDurationSec = hitClip ? hitClip.frameCount / Math.max(1, hitClip.fps) : 0;
  const hitAgeSec =
    u.lastHitTick >= 0 ? (tick - u.lastHitTick) * DT + subStepSec : Number.POSITIVE_INFINITY;
  if (hitClip && hitAgeSec >= 0 && hitAgeSec < hitDurationSec) {
    const s = sampleAnimClipFrame(hitClip, hitAgeSec);
    return {
      clipName: "hit",
      frameIndex: clampIdx(s.frameIndex),
      clipProgress: s.clipProgress,
    };
  }

  if (isMoving && u.rootTimer <= 0 && u.banishTimer <= 0 && clips.move) {
    const s = sampleAnimClipFrame(clips.move, timeSec + u.tieRank * 0.09);
    return {
      clipName: "move",
      frameIndex: clampIdx(s.frameIndex),
      clipProgress: s.clipProgress,
    };
  }

  const idleClip = clips.idle ?? Object.values(clips)[0];
  if (idleClip) {
    const s = sampleAnimClipFrame(idleClip, timeSec + u.tieRank * 0.17);
    return {
      clipName: "idle",
      frameIndex: clampIdx(s.frameIndex),
      clipProgress: s.clipProgress,
    };
  }
  return { clipName: "idle", frameIndex: 0, clipProgress: 0 };
}

function isBossRoundKind(kind: RoundNodeKind | undefined): boolean {
  return (
    kind === "pve_mini_boss" ||
    kind === "pve_mid_boss" ||
    kind === "pve_final_boss" ||
    kind === "endless_boss"
  );
}

function isBossRuntimeUnit(u: CombatUnitRuntime): boolean {
  return Boolean(u.spriteKey?.startsWith("pve_"));
}

function drawUnitShape(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  shape: (typeof ROLE_META)[CombatUnitRuntime["role"]]["shape"],
): void {
  ctx.beginPath();
  if (shape === "circle") {
    ctx.arc(x, y, r, 0, Math.PI * 2);
  } else if (shape === "square") {
    ctx.roundRect(x - r * 0.88, y - r * 0.88, r * 1.76, r * 1.76, 6);
  } else if (shape === "diamond") {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
  } else if (shape === "triangle") {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r * 0.95, y + r * 0.82);
    ctx.lineTo(x - r * 0.95, y + r * 0.82);
    ctx.closePath();
  } else if (shape === "shield") {
    ctx.moveTo(x - r * 0.85, y - r * 0.85);
    ctx.lineTo(x + r * 0.85, y - r * 0.85);
    ctx.lineTo(x + r * 0.85, y + r * 0.1);
    ctx.quadraticCurveTo(x + r * 0.65, y + r * 0.85, x, y + r);
    ctx.quadraticCurveTo(x - r * 0.65, y + r * 0.85, x - r * 0.85, y + r * 0.1);
    ctx.closePath();
  } else {
    for (let i = 0; i < 5; i += 1) {
      const a = -Math.PI / 2 + (i * Math.PI * 2) / 5;
      const px = x + Math.cos(a) * r;
      const py = y + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }
}

function drawFivePointStarPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < 10; i += 1) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const radius = i % 2 === 0 ? outerR : innerR;
    const px = cx + Math.cos(angle) * radius;
    const py = cy + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function drawUnitHealthBar(
  ctx: CanvasRenderingContext2D,
  u: CombatUnitRuntime,
  barX: number,
  barY: number,
  barW: number,
): void {
  const starTier = u.star >= 3 ? 3 : u.star === 2 ? 2 : 1;

  if (starTier === 3) {
    // Soft outer gold halo (no shadowBlur for crisp 60fps Canvas rendering)
    ctx.fillStyle = "rgba(251, 191, 36, 0.34)";
    ctx.beginPath();
    ctx.roundRect(barX - 4, barY - 4, barW + 8, 18, 3);
    ctx.fill();

    ctx.fillStyle = "rgba(20, 12, 4, 0.96)";
    ctx.beginPath();
    ctx.roundRect(barX - 3, barY - 3, barW + 6, 16, 2.5);
    ctx.fill();

    const goldGrad = ctx.createLinearGradient(0, barY - 2, 0, barY + 12);
    goldGrad.addColorStop(0, "#fef08a");
    goldGrad.addColorStop(0.32, "#facc15");
    goldGrad.addColorStop(0.68, "#f59e0b");
    goldGrad.addColorStop(1, "#b45309");
    ctx.fillStyle = goldGrad;
    ctx.beginPath();
    ctx.roundRect(barX - 2, barY - 2, barW + 4, 14, 2);
    ctx.fill();

    ctx.fillStyle = "rgba(254, 249, 195, 0.9)";
    ctx.fillRect(barX - 1, barY - 2, barW + 2, 1);

    ctx.fillStyle = "rgba(9, 14, 26, 0.96)";
    ctx.fillRect(barX, barY, barW, 10);
  } else if (starTier === 2) {
    ctx.fillStyle = "rgba(9, 14, 26, 0.95)";
    ctx.beginPath();
    ctx.roundRect(barX - 3, barY - 3, barW + 6, 16, 2.5);
    ctx.fill();

    const silverGrad = ctx.createLinearGradient(0, barY - 2, 0, barY + 12);
    silverGrad.addColorStop(0, "#f8fafc");
    silverGrad.addColorStop(0.35, "#cbd5e1");
    silverGrad.addColorStop(0.7, "#94a3b8");
    silverGrad.addColorStop(1, "#64748b");
    ctx.fillStyle = silverGrad;
    ctx.beginPath();
    ctx.roundRect(barX - 2, barY - 2, barW + 4, 14, 2);
    ctx.fill();

    ctx.fillStyle = "rgba(255, 255, 255, 0.82)";
    ctx.fillRect(barX - 1, barY - 2, barW + 2, 1);

    ctx.fillStyle = "rgba(9, 14, 26, 0.96)";
    ctx.fillRect(barX, barY, barW, 10);
  } else {
    ctx.fillStyle = "rgba(9, 14, 26, 0.94)";
    ctx.fillRect(barX - 1, barY - 1, barW + 2, 11);
  }

  const hpRatio = clamp01(u.hp / Math.max(1, u.maxHp));
  ctx.fillStyle = u.side === "ally" ? "#22c55e" : "#ef4444";
  ctx.fillRect(barX, barY, Math.round(barW * hpRatio), 6);

  if (u.shield > 0) {
    const shieldRatio = clamp01(u.shield / Math.max(1, u.maxHp));
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(barX, barY, Math.round(barW * shieldRatio), 2.5);
  }

  ctx.fillStyle = "rgba(9, 14, 26, 0.72)";
  for (let s = 1; s <= 3; s += 1) {
    ctx.fillRect(barX + Math.round((barW * s) / 4), barY, 1, 6);
  }

  const manaRatio = clamp01(u.mana / Math.max(1, u.maxMana));
  ctx.fillStyle = "#38bdf8";
  ctx.fillRect(barX, barY + 7, Math.round(barW * manaRatio), 3);

  // TFT-style 3★ golden star crest mounted flush on the left edge (never obscuring HP fill)
  if (starTier === 3) {
    const starCx = barX - 6;
    const starCy = barY + 5;

    ctx.fillStyle = "rgba(251, 191, 36, 0.28)";
    ctx.beginPath();
    ctx.arc(starCx, starCy, 9, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "rgba(20, 12, 4, 0.97)";
    ctx.beginPath();
    ctx.arc(starCx, starCy, 7.6, 0, Math.PI * 2);
    ctx.fill();

    const rimGrad = ctx.createLinearGradient(starCx, starCy - 6.8, starCx, starCy + 6.8);
    rimGrad.addColorStop(0, "#fef08a");
    rimGrad.addColorStop(0.5, "#f59e0b");
    rimGrad.addColorStop(1, "#92400e");
    ctx.fillStyle = rimGrad;
    ctx.beginPath();
    ctx.arc(starCx, starCy, 6.7, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#261605";
    ctx.beginPath();
    ctx.arc(starCx, starCy, 5.4, 0, Math.PI * 2);
    ctx.fill();

    const starGrad = ctx.createLinearGradient(starCx, starCy - 5.8, starCx, starCy + 5.8);
    starGrad.addColorStop(0, "#fef9c3");
    starGrad.addColorStop(0.45, "#facc15");
    starGrad.addColorStop(1, "#d97706");
    drawFivePointStarPath(ctx, starCx, starCy, 5.9, 2.55);
    ctx.fillStyle = starGrad;
    ctx.fill();
    ctx.strokeStyle = "#451a03";
    ctx.lineWidth = 0.85;
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(starCx - 0.6, starCy - 4.4, 1.2, 1.2);
  }
}

function drawArenaBanner(
  ctx: CanvasRenderingContext2D,
  text: string,
  accentColor: string,
  alpha = 1,
): void {
  if (alpha <= 0.02) return;
  ctx.save();
  ctx.globalAlpha = clamp01(alpha);
  ctx.font = "700 16px 'PingFang SC', 'Microsoft YaHei', sans-serif";
  const textW = ctx.measureText(text).width;
  const boxW = Math.min(ARENA_LOGICAL_WIDTH - 48, textW + 44);
  const boxH = 34;
  const x = (ARENA_LOGICAL_WIDTH - boxW) / 2;
  const y = 14;

  ctx.fillStyle = "rgba(9, 14, 26, 0.88)";
  ctx.fillRect(x, y, boxW, boxH);
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 2;
  ctx.strokeRect(x, y, boxW, boxH);

  ctx.fillStyle = accentColor;
  ctx.fillRect(x, y, 5, boxH);
  ctx.fillRect(x + boxW - 5, y, 5, boxH);

  ctx.fillStyle = "#f8fafc";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, ARENA_LOGICAL_WIDTH / 2, y + boxH / 2 + 1);
  ctx.restore();
}

export function pickHoveredBattleUnit(
  snap: CombatRenderSnapshot,
  logicalX: number,
  logicalY: number,
): CombatUnitRuntime | null {
  const candidates = snap.units.filter((u) => u.alive);
  // Check frontmost (highest y) first so lower-row units occluding upper units win hit-testing
  candidates.sort((a, b) => b.y - a.y || b.tieRank - a.tieRank);
  for (const u of candidates) {
    const isBoss = isBossRuntimeUnit(u);
    const drawSize = getUnitDrawLogicalSize({ star: u.star, isBoss });
    const foot = getUnitFootLogicalPx(u.x, u.y);
    const headTopY = getUnitHeadTopLogicalY(foot.y, drawSize);
    const halfW = drawSize * 0.31;
    if (
      logicalX >= foot.x - halfW &&
      logicalX <= foot.x + halfW &&
      logicalY >= headTopY - 14 &&
      logicalY <= foot.y + 8
    ) {
      return u;
    }
  }
  return null;
}

export function renderBattleFrame(ctx: CanvasRenderingContext2D, opts: RenderFrameContext): void {
  const {
    snap,
    friendDisplayStrategy,
    opponentName,
    opponentSource,
    roundNum,
    roundKind,
    postFinishElapsedSec,
    renderTimeOffsetSec,
    movingUids,
    hoveredUnitUid,
    reducedMotion,
  } = opts;

  const subStepSec = snap.finished ? postFinishElapsedSec : Math.max(0, renderTimeOffsetSec ?? 0);
  const effectiveTimeSec = snap.timeSec + subStepSec;

  ctx.imageSmoothingEnabled = false;

  // ==================== PASS 0: Arena Base & Floor Tiles ====================
  ctx.fillStyle = "#090e1a";
  ctx.fillRect(0, 0, ARENA_LOGICAL_WIDTH, ARENA_LOGICAL_HEIGHT);
  const arenaImg = getCachedAssetImage(getArenaBaseAssetUrl());
  if (arenaImg) {
    ctx.drawImage(arenaImg, 0, 0, ARENA_LOGICAL_WIDTH, ARENA_LOGICAL_HEIGHT);
  } else {
    const startPt = gridToLogicalPx(0, 0);
    const endPt = gridToLogicalPx(BOARD_WIDTH, BOARD_HEIGHT);
    ctx.fillStyle = "rgba(56, 189, 248, 0.08)";
    ctx.fillRect(startPt.x, startPt.y, (endPt.x - startPt.x) * (5 / 12), endPt.y - startPt.y);
    ctx.fillStyle = "rgba(250, 204, 21, 0.07)";
    ctx.fillRect(
      startPt.x + (endPt.x - startPt.x) * (5 / 12),
      startPt.y,
      (endPt.x - startPt.x) * (2 / 12),
      endPt.y - startPt.y,
    );
    ctx.fillStyle = "rgba(244, 63, 94, 0.08)";
    ctx.fillRect(
      startPt.x + (endPt.x - startPt.x) * (7 / 12),
      startPt.y,
      (endPt.x - startPt.x) * (5 / 12),
      endPt.y - startPt.y,
    );
  }

  const highlightedCells = new Set<string>();
  let hoveredCellKey: string | null = null;
  for (const u of snap.units) {
    if (!u.alive) continue;
    const col = Math.min(ARENA_COLS - 1, Math.max(0, Math.floor(u.x)));
    const row = Math.min(ARENA_ROWS - 1, Math.max(0, Math.floor(u.y)));
    if (u.pulseScannedBy !== null || u.banishTimer > 0) {
      highlightedCells.add(`${col}:${row}`);
    }
    if (hoveredUnitUid && u.uid === hoveredUnitUid) {
      hoveredCellKey = `${col}:${row}`;
    }
  }

  const allyTileImg = getCachedAssetImage(getTileAssetUrl("tile_ally"));
  const neutralTileImg = getCachedAssetImage(getTileAssetUrl("tile_neutral"));
  const enemyTileImg = getCachedAssetImage(getTileAssetUrl("tile_enemy"));
  const highlightTileImg = getCachedAssetImage(getTileAssetUrl("tile_highlight"));

  const ironAuraCellSet = new Set<string>(
    (snap.ironAuraCells ?? []).map((cell) => `${cell.col}:${cell.row}`),
  );

  for (let r = 0; r < ARENA_ROWS; r += 1) {
    for (let c = 0; c < ARENA_COLS; c += 1) {
      const rect = getTileLogicalRect(c, r);
      const tileImg = c < 5 ? allyTileImg : c < 7 ? neutralTileImg : enemyTileImg;
      if (tileImg) {
        ctx.save();
        ctx.globalAlpha = 0.72;
        ctx.drawImage(tileImg, rect.x, rect.y, rect.width, rect.height);
        ctx.restore();
      } else {
        ctx.strokeStyle = "rgba(148, 163, 184, 0.18)";
        ctx.lineWidth = 1;
        ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
      }

      const cellKey = `${c}:${r}`;
      if (ironAuraCellSet.has(cellKey)) {
        ctx.save();
        ctx.fillStyle = "rgba(45, 212, 191, 0.16)";
        ctx.fillRect(rect.x + 1, rect.y + 1, rect.width - 2, rect.height - 2);
        ctx.strokeStyle = "rgba(56, 189, 248, 0.62)";
        ctx.lineWidth = 1.6;
        ctx.strokeRect(rect.x + 2, rect.y + 2, rect.width - 4, rect.height - 4);
        ctx.restore();
      }
      if (highlightedCells.has(cellKey)) {
        if (highlightTileImg) {
          ctx.save();
          ctx.globalAlpha = 0.65;
          ctx.drawImage(highlightTileImg, rect.x, rect.y, rect.width, rect.height);
          ctx.restore();
        } else {
          ctx.fillStyle = "rgba(249, 115, 22, 0.25)";
          ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
        }
      }
      if (hoveredCellKey === cellKey) {
        ctx.save();
        ctx.strokeStyle = "rgba(253, 224, 71, 0.8)";
        ctx.lineWidth = 2;
        ctx.strokeRect(rect.x + 1, rect.y + 1, rect.width - 2, rect.height - 2);
        ctx.restore();
      }
    }
  }

  const unitMap = new Map<string, CombatUnitRuntime>(snap.units.map((u) => [u.uid, u]));
  const visibleUnits = snap.units.filter((u) => {
    if (u.alive) return true;
    if (u.deathTick < 0) return false;
    const deathAge = (snap.tick - u.deathTick) * DT + postFinishElapsedSec;
    return deathAge < DEATH_BUFFER_SEC;
  });

  const preparedUnits: PreparedUnitRender[] = visibleUnits.map((u) => {
    const baseFoot = getUnitFootLogicalPx(u.x, u.y);
    const isBoss = isBossRuntimeUnit(u);
    const starScale = getUnitStarScale(u.star);
    const deathAge =
      !u.alive && u.deathTick >= 0 ? (snap.tick - u.deathTick) * DT + postFinishElapsedSec : 0;
    const deathProgress = !u.alive ? clamp01(deathAge / DEATH_BUFFER_SEC) : 0;

    const resolvedSprite = resolveUnitSpriteAsset({
      unitId: u.unitId,
      role: u.role,
      spriteKey: u.spriteKey,
      avatarUrl: u.avatarUrl,
      strategy: friendDisplayStrategy,
    });
    const spriteImg = getCachedAssetImage(resolvedSprite.url);
    const resolvedAnim = resolveUnitAnimAsset({
      unitId: u.unitId,
      role: u.role,
      spriteKey: u.spriteKey,
      avatarUrl: u.avatarUrl,
      strategy: friendDisplayStrategy,
    });
    const animImg = resolvedAnim ? getCachedAssetImage(resolvedAnim.url) : null;
    const isMoving = movingUids.has(u.uid);
    const animFrame =
      resolvedAnim && animImg
        ? resolveUnitAnimFrame({
            u,
            anim: resolvedAnim,
            tick: snap.tick,
            timeSec: effectiveTimeSec,
            subStepSec,
            isMoving,
            frenzy: snap.frenzy,
            reducedMotion,
          })
        : null;
    const hasSpriteAnim = Boolean(resolvedAnim && animImg && animFrame);
    const anchorMode = resolvedAnim?.anchorMode ?? "ground";
    const isHoverUnit = Boolean(hasSpriteAnim && anchorMode === "hover");
    const isTurretUnit = Boolean(hasSpriteAnim && anchorMode === "turret");
    const effectiveCastMotion =
      resolvedAnim?.castMotion ??
      (anchorMode === "hover" || anchorMode === "turret" ? "none" : "lunge");

    let alpha = u.alive ? (u.banishTimer > 0 ? 0.52 : 1) : Math.max(0, 1 - deathProgress);
    let offsetX = 0;
    let offsetY = 0;
    let deployLift = 0;
    let scaleY = 1;
    let extraScale = 1;
    let rotRad = 0;

    if (u.alive && !reducedMotion) {
      const deployTime = snap.tick + (snap.finished ? 0 : subStepSec / DT);
      if (deployTime <= 8) {
        const t = clamp01(deployTime / 8);
        deployLift = Math.pow(1 - t, 2) * 42;
        offsetY -= deployLift;
        if (deployTime >= 6) {
          scaleY *= 0.9 + ((deployTime - 6) / 2) * 0.1;
        }
      }

      if (isHoverUnit) {
        const hoverBobAmp = resolvedAnim?.hoverBobPx ?? 4;
        if (hoverBobAmp > 0) {
          offsetY -= Math.sin(effectiveTimeSec * 4.2 + u.tieRank * 1.1) * hoverBobAmp;
        }
      }

      const castAgeSec = u.lastCastTick >= 0 ? (snap.tick - u.lastCastTick) * DT + subStepSec : -1;
      const atkAgeSec =
        u.lastAttackTick >= 0 ? (snap.tick - u.lastAttackTick) * DT + subStepSec : -1;
      const hitAgeSec = u.lastHitTick >= 0 ? (snap.tick - u.lastHitTick) * DT + subStepSec : -1;
      const castWindowSec = 0.36;
      const atkWindowSec = 0.25;
      const hitWindowSec = 0.16;

      if (isMoving && u.rootTimer <= 0 && u.banishTimer <= 0) {
        if (isHoverUnit) {
          rotRad += u.facing * 0.11;
        } else if (!hasSpriteAnim) {
          offsetY -= Math.abs(Math.sin(effectiveTimeSec * 14 + u.tieRank * 6)) * 5;
          rotRad += u.facing * 0.035;
        }
      }

      if (atkAgeSec >= 0 && atkAgeSec < atkWindowSec) {
        const p = atkAgeSec / atkWindowSec;
        if (hasSpriteAnim) {
          if (u.range < 2.2 && !isTurretUnit) {
            const lungeWave = Math.sin(clamp01((p - 0.12) / 0.88) * Math.PI);
            offsetX += u.facing * 4.5 * Math.max(0, lungeWave);
          } else if (effectiveCastMotion === "recoil") {
            const k = 1 - p;
            offsetX -= u.facing * 2.5 * k;
          }
        } else if (u.range < 2.2) {
          const lungeWave = Math.sin(Math.pow(p, 0.65) * Math.PI);
          offsetX += u.facing * 10.5 * lungeWave;
          rotRad += u.facing * 0.075 * lungeWave;
        } else {
          const k = 1 - p;
          offsetX -= u.facing * 6 * k;
          rotRad -= u.facing * 0.045 * k;
        }
      }

      if (castAgeSec >= 0 && castAgeSec < castWindowSec) {
        const wave = Math.sin((castAgeSec / castWindowSec) * Math.PI);
        if (hasSpriteAnim) {
          if (effectiveCastMotion === "lunge") {
            offsetX += u.facing * 6 * wave;
          } else if (effectiveCastMotion === "recoil") {
            offsetX -= u.facing * 5 * wave;
            rotRad -= u.facing * 0.045 * wave;
          } else if (effectiveCastMotion === "channel") {
            offsetY -= wave * 2.8;
          }
        } else {
          offsetY -= wave * 6.5;
          extraScale *= 1 + wave * 0.1;
        }
      }

      if (
        hitAgeSec >= 0 &&
        hitAgeSec < hitWindowSec &&
        !(atkAgeSec >= 0 && atkAgeSec < atkWindowSec) &&
        !(castAgeSec >= 0 && castAgeSec < castWindowSec)
      ) {
        const k = 1 - hitAgeSec / hitWindowSec;
        if (!isTurretUnit) {
          offsetX -= u.facing * (hasSpriteAnim ? 2.5 : 3.5) * k;
        }
        if (!hasSpriteAnim) {
          scaleY *= 1 - 0.05 * k;
        }
      }
    } else if (!u.alive) {
      offsetY += deathProgress * 10;
      scaleY *= 1 - deathProgress * 0.35;
      rotRad = reducedMotion ? 0 : u.facing * 0.18 * deathProgress;
      alpha = clamp01(1 - deathProgress);
    }

    const drawSize = getUnitDrawLogicalSize({ star: u.star, isBoss, extraScale });
    const hoverAirClearance = isHoverUnit && u.alive ? 16 : 0;
    const hoverBarOffset =
      isHoverUnit && u.alive ? Math.round((resolvedAnim?.hoverBobPx ?? 4) + 10) : 0;
    const airLift = Math.max(0, hoverAirClearance - offsetY);
    return {
      u,
      isBoss,
      starScale,
      drawSize,
      baseFoot,
      footX: baseFoot.x + offsetX,
      footY: baseFoot.y + offsetY,
      barFootY: baseFoot.y - deployLift - hoverBarOffset,
      airLift,
      alpha,
      scaleY,
      rotRad,
      resolvedSprite,
      spriteImg,
      resolvedAnim,
      animImg,
      animFrame,
    };
  });

  const preparedUnitMap = new Map<string, PreparedUnitRender>(
    preparedUnits.map((item) => [item.u.uid, item]),
  );

  const resolveProjectileOrigin = (
    sourceUid: string | undefined,
    fromX: number,
    fromY: number,
  ): { startX: number; startY: number; shadowStartX: number; shadowStartY: number } => {
    const fromFoot = getUnitFootLogicalPx(fromX, fromY);
    const fallback = {
      startX: fromFoot.x,
      startY: getUnitChestLogicalY(fromFoot.y, UNIT_BASE_DRAW_SIZE),
      shadowStartX: fromFoot.x,
      shadowStartY: fromFoot.y,
    };
    if (!sourceUid) return fallback;
    const shooter = preparedUnitMap.get(sourceUid);
    if (!shooter) return fallback;
    const muzzle = shooter.resolvedAnim?.muzzleAnchor;
    if (!muzzle || !shooter.resolvedAnim || !shooter.animImg) {
      return {
        startX: shooter.footX,
        startY: getUnitChestLogicalY(shooter.footY, shooter.drawSize),
        shadowStartX: shooter.footX,
        shadowStartY: shooter.baseFoot.y,
      };
    }
    const scaleRatio = shooter.drawSize / shooter.resolvedAnim.refBoxSize;
    const destW = shooter.resolvedAnim.frameWidth * scaleRatio;
    const destH = shooter.resolvedAnim.frameHeight * scaleRatio;
    const nearShooter = Math.abs(fromX - shooter.u.x) <= 0.35;
    const originFootX = nearShooter ? shooter.footX : fromFoot.x;
    const originFootY = nearShooter ? shooter.footY : fromFoot.y;
    const spreadY = (fromY - shooter.u.y) * ARENA_TILE_SIZE * 0.45;
    const startX =
      originFootX + shooter.u.facing * (muzzle[0] - shooter.resolvedAnim.anchorX) * destW;
    const startY = originFootY + (muzzle[1] - shooter.resolvedAnim.anchorY) * destH + spreadY;
    return {
      startX,
      startY,
      shadowStartX: startX,
      shadowStartY: (nearShooter ? shooter.baseFoot.y : fromFoot.y) + spreadY,
    };
  };

  // Collect active VFX specs once for Ground + World + Overlay passes
  const activeVfx: Array<{
    ev: CombatRenderSnapshot["vfxEvents"][number];
    spec: ResolvedVfxSpec;
    vfxImg: HTMLImageElement;
    effectiveElapsed: number;
  }> = [];

  for (const ev of snap.vfxEvents) {
    const effectiveElapsed = ev.elapsedSec + subStepSec;
    if (effectiveElapsed < 0 || effectiveElapsed >= ev.durationSec) continue;
    const spec = getVfxAssetSpec(ev.vfxId);
    const vfxImg = spec ? getCachedAssetImage(spec.url) : null;
    if (!spec || !vfxImg) continue;
    activeVfx.push({ ev, spec, vfxImg, effectiveElapsed });
  }

  const drawVfxSprite = (item: (typeof activeVfx)[number]): void => {
    const { ev, spec, vfxImg, effectiveElapsed } = item;
    const followed = ev.followUnitUid ? unitMap.get(ev.followUnitUid) : undefined;
    const gxTo = followed ? followed.x : ev.toX;
    const gyTo = followed ? followed.y : ev.toY;
    const toFoot = getUnitFootLogicalPx(gxTo, gyTo);
    const targetDrawSize = followed
      ? getUnitDrawLogicalSize({ star: followed.star, isBoss: isBossRuntimeUnit(followed) })
      : UNIT_BASE_DRAW_SIZE;

    const progress = clamp01(effectiveElapsed / Math.max(0.01, ev.durationSec));
    const frameIdx = reducedMotion
      ? Math.min(spec.frames - 1, 1)
      : Math.min(spec.frames - 1, Math.floor(effectiveElapsed * spec.fps) % spec.frames);
    const baseSize = spec.isProjectile ? 84 : 92;
    const destSize = Math.round(baseSize * (ev.scale ?? 1));

    let drawX = toFoot.x;
    let drawY = toFoot.y - spec.anchorHeight * targetDrawSize;
    let angle = 0;
    let flipX = 1;

    if (spec.isProjectile) {
      const origin = resolveProjectileOrigin(ev.sourceUid, ev.fromX, ev.fromY);
      const endY = getUnitChestLogicalY(toFoot.y, targetDrawSize);
      drawX = origin.startX + (toFoot.x - origin.startX) * progress;
      drawY = origin.startY + (endY - origin.startY) * progress;
      angle = Math.atan2(endY - origin.startY, toFoot.x - origin.startX);
    } else if (spec.flipWithDirection) {
      const dirX =
        Math.abs(gxTo - ev.fromX) > 0.01 ? (gxTo >= ev.fromX ? 1 : -1) : (followed?.facing ?? 1);
      if (dirX < 0) flipX = -1;
    }

    ctx.save();
    ctx.globalCompositeOperation = spec.blendMode;
    ctx.translate(drawX, drawY);
    if (angle !== 0) ctx.rotate(angle);
    if (flipX !== 1) ctx.scale(flipX, 1);
    ctx.drawImage(
      vfxImg,
      frameIdx * spec.frameWidth,
      0,
      spec.frameWidth,
      spec.frameHeight,
      -destSize * spec.anchorX,
      -destSize * spec.anchorY,
      destSize,
      destSize,
    );
    ctx.restore();
  };

  // ==================== PASS 1: Ground Shadows, Pedestals & Floor VFX ====================
  for (const item of preparedUnits) {
    const { u, isBoss, starScale, baseFoot, footX, airLift, alpha } = item;
    const baseRx = (isBoss ? 25 : 21) * starScale;
    const baseRy = (isBoss ? 10 : 8.5) * starScale;
    const altitudeFactor = Math.max(0.55, 1 - airLift / 110);

    ctx.save();
    // Altitude-reactive ground contact shadow
    ctx.globalAlpha = alpha * Math.max(0.24, 0.56 - airLift / 120);
    ctx.fillStyle = "rgba(2, 6, 23, 0.92)";
    ctx.beginPath();
    ctx.ellipse(
      footX,
      baseFoot.y + 1.5,
      baseRx * altitudeFactor,
      baseRy * altitudeFactor,
      0,
      0,
      Math.PI * 2,
    );
    ctx.fill();

    // Crisp floor pedestal ring (team + subtle cost glow)
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = u.side === "ally" ? "#38bdf8" : "#f43f5e";
    ctx.lineWidth = u.star >= 2 ? 2.4 : 1.7;
    ctx.beginPath();
    ctx.ellipse(footX, baseFoot.y + 1, baseRx, baseRy, 0, 0, Math.PI * 2);
    ctx.stroke();

    if (hoveredUnitUid && u.uid === hoveredUnitUid && u.alive) {
      ctx.strokeStyle = "#fde047";
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(footX, baseFoot.y + 1, baseRx + 4, baseRy + 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (u.alive && snap.tick >= 1 && snap.tick <= 8 && !reducedMotion) {
      const rp = clamp01(snap.tick / 8);
      ctx.save();
      ctx.globalAlpha = (1 - rp) * 0.72;
      ctx.strokeStyle = u.side === "ally" ? "#7dd3fc" : "#fda4af";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(
        baseFoot.x,
        baseFoot.y + 1,
        baseRx * (1 + rp * 0.85),
        baseRy * (1 + rp * 0.85),
        0,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
      ctx.restore();
    }

    if (u.alive && u.isMihoyoVersionAnswer) {
      ctx.strokeStyle = "#f472b6";
      ctx.lineWidth = 2.3;
      ctx.beginPath();
      ctx.ellipse(footX, baseFoot.y + 1, baseRx + 5, baseRy + 2.5, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (u.alive && u.attackModeTimer > 0) {
      ctx.strokeStyle = "#fbbf24";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(footX, baseFoot.y + 1, baseRx + 3, baseRy + 1.5, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    const castAge = snap.tick - u.lastCastTick;
    if (u.alive && castAge >= 0 && castAge <= 7 && !reducedMotion) {
      const wave = Math.sin((castAge / 7) * Math.PI);
      const factionColor = u.primaryFaction
        ? (TRAIT_MAP[u.primaryFaction]?.color ?? "#fde047")
        : "#fde047";
      ctx.save();
      ctx.globalAlpha = 0.58 * wave;
      ctx.strokeStyle = factionColor;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(footX, baseFoot.y + 1, baseRx + 8 * wave, baseRy + 4 * wave, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (u.alive && u.rootTimer > 0 && u.banishTimer <= 0) {
      ctx.save();
      ctx.strokeStyle = "#fdba74";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.ellipse(footX, baseFoot.y + 1, baseRx + 3.5, baseRy + 2, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  // Floor shadows under flying projectiles so trajectory reads in 3D space
  for (const proj of snap.projectiles) {
    if (proj.progress < 0) continue;
    const origin = resolveProjectileOrigin(proj.sourceUid, proj.fromX, proj.fromY);
    const pTo = getUnitFootLogicalPx(proj.toX, proj.toY);
    const sx = origin.shadowStartX + (pTo.x - origin.shadowStartX) * proj.progress;
    const sy = origin.shadowStartY + (pTo.y - origin.shadowStartY) * proj.progress;
    ctx.save();
    ctx.fillStyle = "rgba(2, 6, 23, 0.45)";
    ctx.beginPath();
    ctx.ellipse(sx, sy + 1, 6, 2.8, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  for (const item of activeVfx) {
    if (item.spec.isProjectile) {
      const followed = item.ev.followUnitUid ? unitMap.get(item.ev.followUnitUid) : undefined;
      const gxTo = followed ? followed.x : item.ev.toX;
      const gyTo = followed ? followed.y : item.ev.toY;
      const progress = clamp01(item.effectiveElapsed / Math.max(0.01, item.ev.durationSec));
      const origin = resolveProjectileOrigin(item.ev.sourceUid, item.ev.fromX, item.ev.fromY);
      const pTo = getUnitFootLogicalPx(gxTo, gyTo);
      ctx.save();
      ctx.fillStyle = "rgba(2, 6, 23, 0.42)";
      ctx.beginPath();
      ctx.ellipse(
        origin.shadowStartX + (pTo.x - origin.shadowStartX) * progress,
        origin.shadowStartY + (pTo.y - origin.shadowStartY) * progress + 1,
        9,
        4,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fill();
      ctx.restore();
    } else if (item.spec.vfxLayer === "ground") {
      drawVfxSprite(item);
    }
  }

  // ==================== PASS 2: Unified Y-Sorted World Layer ====================
  const depthQueue: DepthRenderable[] = [];
  let tieCounter = 0;

  for (const item of preparedUnits) {
    const {
      u,
      drawSize,
      footX,
      footY,
      alpha,
      scaleY,
      rotRad,
      starScale,
      resolvedSprite,
      spriteImg,
      resolvedAnim,
      animImg,
      animFrame,
    } = item;
    const blink = u.lastBlink;
    const trailAge = (snap.tick - u.lastCastTick) * DT + postFinishElapsedSec;
    const trailDuration = 0.25;
    if (blink && !reducedMotion && trailAge < trailDuration && (animImg || spriteImg)) {
      for (const fraction of [0, 0.34, 0.68]) {
        const x = blink.fromX + (blink.toX - blink.fromX) * fraction;
        const y = blink.fromY + (blink.toY - blink.fromY) * fraction;
        const foot = getUnitFootLogicalPx(x, y);
        depthQueue.push({
          sortY: y,
          tieRank: 0,
          tieOrder: tieCounter++,
          draw: () => {
            ctx.save();
            ctx.globalAlpha = (0.22 + fraction * 0.4) * (1 - trailAge / trailDuration);
            ctx.translate(foot.x, foot.y);
            ctx.scale(blink.facing, 1);
            if (resolvedAnim && animImg && animFrame) {
              const scaleRatio = drawSize / resolvedAnim.refBoxSize;
              const destW = resolvedAnim.frameWidth * scaleRatio;
              const destH = resolvedAnim.frameHeight * scaleRatio;
              ctx.imageSmoothingEnabled = false;
              ctx.drawImage(
                animImg,
                animFrame.frameIndex * resolvedAnim.frameWidth,
                0,
                resolvedAnim.frameWidth,
                resolvedAnim.frameHeight,
                -destW * resolvedAnim.anchorX,
                -destH * resolvedAnim.anchorY,
                destW,
                destH,
              );
            } else if (spriteImg) {
              ctx.drawImage(
                spriteImg,
                -drawSize * resolvedSprite.anchorX,
                -drawSize * resolvedSprite.anchorY,
                drawSize,
                drawSize,
              );
            }
            ctx.restore();
          },
        });
      }
    }
    depthQueue.push({
      sortY: u.y,
      tieRank: 1,
      tieOrder: tieCounter++,
      draw: () => {
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(footX, footY);
        if (rotRad !== 0) ctx.rotate(rotRad);
        ctx.scale(u.facing, scaleY);

        if (resolvedAnim && animImg && animFrame) {
          const scaleRatio = drawSize / resolvedAnim.refBoxSize;
          const destW = resolvedAnim.frameWidth * scaleRatio;
          const destH = resolvedAnim.frameHeight * scaleRatio;
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(
            animImg,
            animFrame.frameIndex * resolvedAnim.frameWidth,
            0,
            resolvedAnim.frameWidth,
            resolvedAnim.frameHeight,
            -destW * resolvedAnim.anchorX,
            -destH * resolvedAnim.anchorY,
            destW,
            destH,
          );
        } else if (spriteImg) {
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(
            spriteImg,
            -drawSize * resolvedSprite.anchorX,
            -drawSize * resolvedSprite.anchorY,
            drawSize,
            drawSize,
          );
        } else {
          ctx.scale(u.facing, 1);
          const r = 24 * starScale;
          const chestOffset = -drawSize * UNIT_CHEST_HEIGHT_RATIO;
          const roleMeta = ROLE_META[u.role];
          ctx.fillStyle = u.side === "ally" ? "#1e3a5f" : "#4c1d2c";
          drawUnitShape(ctx, 0, chestOffset, r, roleMeta.shape);
          ctx.fill();
          ctx.strokeStyle = COST_COLORS[u.cost];
          ctx.lineWidth = u.star >= 2 ? 3 : 2;
          ctx.stroke();
          ctx.fillStyle = "#f8fafc";
          const shortName = u.name.length > 5 ? `${u.name.slice(0, 4)}…` : u.name;
          ctx.font = "600 10px 'PingFang SC', 'Microsoft YaHei', sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(shortName, 0, chestOffset);
        }
        ctx.restore();

        // Proportional 3D Gongan Prison Cage around silhouette
        if (u.alive && u.banishTimer > 0) {
          ctx.save();
          ctx.globalAlpha = 0.92;
          ctx.strokeStyle = "#38bdf8";
          ctx.lineWidth = 2;
          const boxW = Math.round(drawSize * 0.54);
          const boxH = Math.round(drawSize * 0.72);
          const bx0 = Math.round(footX - boxW / 2);
          const by0 = Math.round(footY - boxH + 4);
          ctx.strokeRect(bx0, by0, boxW, boxH);
          const step = Math.max(9, Math.round(boxW / 5));
          for (let bx = bx0 + step; bx < bx0 + boxW; bx += step) {
            ctx.beginPath();
            ctx.moveTo(bx, by0);
            ctx.lineTo(bx, by0 + boxH);
            ctx.stroke();
          }
          ctx.restore();
        }

        // Proportional Pulse Scan target reticle at chest height
        if (u.alive && u.pulseScannedBy !== null) {
          ctx.save();
          ctx.strokeStyle = "#f97316";
          ctx.lineWidth = 2;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.ellipse(
            footX,
            getUnitChestLogicalY(footY, drawSize),
            drawSize * 0.27,
            drawSize * 0.33,
            0,
            0,
            Math.PI * 2,
          );
          ctx.stroke();
          ctx.restore();
        }
      },
    });
  }

  for (const item of activeVfx) {
    if (item.spec.vfxLayer !== "world") continue;
    const { ev, spec, effectiveElapsed } = item;
    const followed = ev.followUnitUid ? unitMap.get(ev.followUnitUid) : undefined;
    const gyTo = followed ? followed.y : ev.toY;
    const progress = clamp01(effectiveElapsed / Math.max(0.01, ev.durationSec));
    const sortY = spec.isProjectile
      ? ev.fromY + (gyTo - ev.fromY) * progress + spec.depthOffset
      : gyTo + spec.depthOffset;
    depthQueue.push({
      sortY,
      tieRank: 2,
      tieOrder: tieCounter++,
      draw: () => drawVfxSprite(item),
    });
  }

  for (const proj of snap.projectiles) {
    if (proj.progress < 0) continue;
    const currY = proj.fromY + (proj.toY - proj.fromY) * proj.progress;
    depthQueue.push({
      sortY: currY + 0.08,
      tieRank: 3,
      tieOrder: tieCounter++,
      draw: () => {
        const origin = resolveProjectileOrigin(proj.sourceUid, proj.fromX, proj.fromY);
        const pTo = getUnitFootLogicalPx(proj.toX, proj.toY);
        const toY = getUnitChestLogicalY(pTo.y);
        const px = origin.startX + (pTo.x - origin.startX) * proj.progress;
        const py = origin.startY + (toY - origin.startY) * proj.progress;
        const tailProgress = Math.max(0, proj.progress - 0.14);
        const tx = origin.startX + (pTo.x - origin.startX) * tailProgress;
        const ty = origin.startY + (toY - origin.startY) * tailProgress;

        ctx.save();
        ctx.strokeStyle = proj.color;
        ctx.lineWidth = 2.5;
        ctx.globalAlpha = 0.72;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(px, py);
        ctx.stroke();

        ctx.globalAlpha = 1;
        ctx.fillStyle = proj.color;
        ctx.beginPath();
        ctx.arc(px, py, 3.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      },
    });
  }

  depthQueue.sort((a, b) => a.sortY - b.sortY || a.tieRank - b.tieRank || a.tieOrder - b.tieOrder);
  for (const renderable of depthQueue) {
    renderable.draw();
  }

  for (const item of activeVfx) {
    if (item.spec.vfxLayer === "overlay") {
      drawVfxSprite(item);
    }
  }

  // ==================== PASS 3: Overhead HUD (Color Dots Only) & Floating Texts ====================
  const hudUnits = [...preparedUnits]
    .filter((item) => item.u.alive)
    .sort((a, b) => a.u.y - b.u.y || a.u.tieRank - b.u.tieRank);

  for (const item of hudUnits) {
    const { u, drawSize, footX, barFootY } = item;
    const headTopY = getUnitHeadTopLogicalY(barFootY, drawSize);
    const barW = 54;
    const barX = Math.round(footX - barW / 2);
    const barY = Math.max(20, Math.round(headTopY - 12));

    ctx.save();
    if (u.banishTimer > 0) ctx.globalAlpha = 0.78;

    // 1. Full unit nameplate without star prefix (star tier is conveyed via TFT-style bar frame)
    const labelText = u.name;
    ctx.font = "700 12px 'Noto Sans SC Variable','Microsoft YaHei', sans-serif";
    const labelW = ctx.measureText(labelText).width;
    const labelStartX = Math.max(
      4,
      Math.min(ARENA_LOGICAL_WIDTH - labelW - 4, Math.round(footX - labelW / 2)),
    );
    const labelBaselineY = u.star >= 2 ? barY - 5 : barY - 4;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.strokeStyle = "rgba(9, 14, 26, 0.95)";
    ctx.lineWidth = 3;
    ctx.strokeText(labelText, labelStartX, labelBaselineY);
    ctx.fillStyle = u.star >= 3 ? "#fde047" : u.star === 2 ? "#f8fafc" : "#cbd5e1";
    ctx.fillText(labelText, labelStartX, labelBaselineY);

    // Status or Version Answer micro-tag centered above nameplate if active
    const statusBadge =
      u.banishTimer > 0
        ? { text: `狱 ${u.banishTimer.toFixed(1)}s`, color: "#38bdf8" }
        : u.rootTimer > 0
          ? { text: `禁 ${u.rootTimer.toFixed(1)}s`, color: "#fdba74" }
          : u.pulseScannedBy !== null
            ? { text: "扫描+20%", color: "#fb923c" }
            : u.isMihoyoVersionAnswer
              ? {
                  text: u.mihoyoXiaoStacks > 0 ? `答案·孝×${u.mihoyoXiaoStacks}` : "版本答案",
                  color: "#f9a8d4",
                }
              : null;

    if (statusBadge && labelBaselineY >= 20) {
      ctx.font = "700 9px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "center";
      ctx.strokeStyle = "rgba(9, 14, 26, 0.95)";
      ctx.lineWidth = 2.5;
      ctx.strokeText(statusBadge.text, footX, labelBaselineY - 12);
      ctx.fillStyle = statusBadge.color;
      ctx.fillText(statusBadge.text, footX, labelBaselineY - 12);
    }

    // 2. TFT-style star-tiered HP / Shield / Mana bar (1★ plain, 2★ silver rim, 3★ gold rim + left star crest)
    drawUnitHealthBar(ctx, u, barX, barY, barW);

    // 3. Equipment color dots ONLY (cleanly tucked right beneath overhead mana bar, never touching lower units)
    if (u.equipmentIds.length > 0) {
      const visibleEq = u.equipmentIds.slice(0, 6);
      const dotSize = 5;
      const dotStep = 7;
      const startEqX = Math.round(footX - (visibleEq.length * dotStep - 2) / 2);
      const dotY = u.star >= 2 ? barY + 15 : barY + 12;
      visibleEq.forEach((eqToken, idx) => {
        const dotSpec = resolveEquipmentDotSpec(eqToken);
        const dx = startEqX + idx * dotStep;
        ctx.fillStyle = "#090e1a";
        ctx.fillRect(dx - 1, dotY - 1, dotSize + 2, dotSize + 2);
        ctx.fillStyle = dotSpec.color;
        ctx.fillRect(dx, dotY, dotSize, dotSize);
      });
    }

    ctx.restore();
  }

  // Elevated floating combat texts above overhead HUD
  for (const ft of snap.floatingTexts) {
    const foot = getUnitFootLogicalPx(ft.x, ft.y);
    const life = clamp01(ft.ttl / Math.max(0.01, ft.maxTtl));
    const driftY = (1 - life) * 18;
    const isCritText = ft.text.startsWith("CRIT!");
    ctx.save();
    ctx.globalAlpha = life;
    ctx.font = isCritText
      ? "800 14px 'PingFang SC', 'Microsoft YaHei', sans-serif"
      : "700 12px 'PingFang SC', 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "center";
    ctx.strokeStyle = "rgba(9, 14, 26, 0.92)";
    ctx.lineWidth = 3;
    const textY = Math.max(14, foot.y - UNIT_BASE_DRAW_SIZE * 0.85 - driftY);
    ctx.strokeText(ft.text, foot.x, textY);
    ctx.fillStyle = ft.color;
    ctx.fillText(ft.text, foot.x, textY);
    ctx.restore();
  }

  // 60s Frenzy Vignette & Match Banners
  if (snap.frenzy) {
    ctx.save();
    const grad = ctx.createRadialGradient(
      ARENA_LOGICAL_WIDTH / 2,
      ARENA_LOGICAL_HEIGHT / 2,
      ARENA_LOGICAL_WIDTH * 0.25,
      ARENA_LOGICAL_WIDTH / 2,
      ARENA_LOGICAL_HEIGHT / 2,
      ARENA_LOGICAL_WIDTH * 0.6,
    );
    grad.addColorStop(0, "rgba(220, 38, 38, 0)");
    grad.addColorStop(1, "rgba(220, 38, 38, 0.28)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, ARENA_LOGICAL_WIDTH, ARENA_LOGICAL_HEIGHT);

    const pulseAlpha = reducedMotion ? 0.85 : 0.55 + Math.abs(Math.sin(effectiveTimeSec * 5)) * 0.4;
    ctx.strokeStyle = `rgba(239, 68, 68, ${pulseAlpha.toFixed(2)})`;
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, ARENA_LOGICAL_WIDTH - 4, ARENA_LOGICAL_HEIGHT - 4);
    ctx.restore();
  }

  if (snap.finished) {
    const label =
      snap.winner === "ally" ? "本回合胜利" : snap.winner === "draw" ? "90 秒战平" : "遗憾落败";
    const color =
      snap.winner === "ally" ? "#22c55e" : snap.winner === "draw" ? "#38bdf8" : "#f43f5e";
    drawArenaBanner(ctx, label, color, 0.96);
  } else if (snap.frenzy && snap.timeSec - 60 < 2.4) {
    drawArenaBanner(ctx, "狂暴模式 · 造成伤害与攻击速度翻倍！", "#ef4444", 0.94);
  } else if (isBossRoundKind(roundKind) && snap.timeSec < 2.2) {
    drawArenaBanner(ctx, `BOSS 来袭 · ${opponentName}`, "#f59e0b", 1 - snap.timeSec / 2.6);
  } else if (snap.timeSec < 1.35) {
    const prefix = roundNum ? `R${roundNum} ` : "";
    const vsLabel = opponentSource === "pvp" ? "镜像对决" : "试炼开战";
    drawArenaBanner(
      ctx,
      `对阵 ${prefix}${vsLabel} · ${opponentName}`,
      "#38bdf8",
      1 - snap.timeSec / 1.6,
    );
  }
}
