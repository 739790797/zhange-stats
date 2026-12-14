import { COST_COLORS, ROLE_META, TRAIT_MAP } from "@/features/autochess/data/traits";
import {
  getArenaBaseAssetUrl,
  getCachedAssetImage,
  getTileAssetUrl,
  getVfxAssetSpec,
  resolveEquipmentDotSpec,
  resolveUnitSpriteAsset,
  type ResolvedVfxSpec,
} from "@/features/autochess/engine/assetLoader";
import {
  ARENA_COLS,
  ARENA_LOGICAL_HEIGHT,
  ARENA_LOGICAL_WIDTH,
  ARENA_ROWS,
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
  movingUids: ReadonlySet<string>;
  hoveredUnitUid?: string | null;
  reducedMotion: boolean;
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
    movingUids,
    hoveredUnitUid,
    reducedMotion,
  } = opts;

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

    let alpha = u.alive ? (u.banishTimer > 0 ? 0.52 : 1) : Math.max(0, 1 - deathProgress);
    let offsetX = 0;
    let offsetY = 0;
    let deployLift = 0;
    let scaleY = 1;
    let extraScale = 1;
    let rotRad = 0;

    if (u.alive && !reducedMotion) {
      if (snap.tick <= 8) {
        const t = clamp01(snap.tick / 8);
        deployLift = Math.pow(1 - t, 2) * 42;
        offsetY -= deployLift;
        if (snap.tick >= 6) {
          scaleY *= 0.9 + ((snap.tick - 6) / 2) * 0.1;
        }
      }
      if (movingUids.has(u.uid) && u.rootTimer <= 0 && u.banishTimer <= 0) {
        offsetY -= Math.abs(Math.sin(snap.timeSec * 14 + u.tieRank * 6)) * 5;
      }
      const atkAge = snap.tick - u.lastAttackTick;
      if (atkAge >= 0 && atkAge <= 4) {
        const k = 1 - atkAge / 4;
        offsetX += u.facing * (u.range < 2.2 ? 9.5 : -5.5) * k;
      }
      const castAge = snap.tick - u.lastCastTick;
      if (castAge >= 0 && castAge <= 7) {
        const wave = Math.sin((castAge / 7) * Math.PI);
        offsetY -= wave * 6.5;
        extraScale *= 1 + wave * 0.1;
      }
    } else if (!u.alive) {
      offsetY += deathProgress * 10;
      scaleY *= 1 - deathProgress * 0.35;
      rotRad = reducedMotion ? 0 : u.facing * 0.18 * deathProgress;
      alpha = clamp01(1 - deathProgress);
    }

    const drawSize = getUnitDrawLogicalSize({ star: u.star, isBoss, extraScale });
    const airLift = Math.max(0, -offsetY);
    return {
      u,
      isBoss,
      starScale,
      drawSize,
      baseFoot,
      footX: baseFoot.x + offsetX,
      footY: baseFoot.y + offsetY,
      barFootY: baseFoot.y - deployLift,
      airLift,
      alpha,
      scaleY,
      rotRad,
    };
  });

  // Collect active VFX specs once for Ground + World + Overlay passes
  const activeVfx: Array<{
    ev: CombatRenderSnapshot["vfxEvents"][number];
    spec: ResolvedVfxSpec;
    vfxImg: HTMLImageElement;
    effectiveElapsed: number;
  }> = [];

  for (const ev of snap.vfxEvents) {
    const effectiveElapsed = ev.elapsedSec + (snap.finished ? postFinishElapsedSec : 0);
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
    const fromFoot = getUnitFootLogicalPx(ev.fromX, ev.fromY);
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
      const startY = getUnitChestLogicalY(fromFoot.y, UNIT_BASE_DRAW_SIZE);
      const endY = getUnitChestLogicalY(toFoot.y, targetDrawSize);
      drawX = fromFoot.x + (toFoot.x - fromFoot.x) * progress;
      drawY = startY + (endY - startY) * progress;
      angle = Math.atan2(endY - startY, toFoot.x - fromFoot.x);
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
    const pFrom = getUnitFootLogicalPx(proj.fromX, proj.fromY);
    const pTo = getUnitFootLogicalPx(proj.toX, proj.toY);
    const sx = pFrom.x + (pTo.x - pFrom.x) * proj.progress;
    const sy = pFrom.y + (pTo.y - pFrom.y) * proj.progress;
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
      const pFrom = getUnitFootLogicalPx(item.ev.fromX, item.ev.fromY);
      const pTo = getUnitFootLogicalPx(gxTo, gyTo);
      ctx.save();
      ctx.fillStyle = "rgba(2, 6, 23, 0.42)";
      ctx.beginPath();
      ctx.ellipse(
        pFrom.x + (pTo.x - pFrom.x) * progress,
        pFrom.y + (pTo.y - pFrom.y) * progress + 1,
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
    const { u, drawSize, footX, footY, alpha, scaleY, rotRad, starScale } = item;
    const resolvedSprite = resolveUnitSpriteAsset({
      unitId: u.unitId,
      role: u.role,
      spriteKey: u.spriteKey,
      avatarUrl: u.avatarUrl,
      strategy: friendDisplayStrategy,
    });
    const spriteImg = getCachedAssetImage(resolvedSprite.url);
    const blink = u.lastBlink;
    const trailAge = (snap.tick - u.lastCastTick) * DT + postFinishElapsedSec;
    const trailDuration = 0.25;
    if (blink && spriteImg && !reducedMotion && trailAge < trailDuration) {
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
            ctx.drawImage(
              spriteImg,
              -drawSize * resolvedSprite.anchorX,
              -drawSize * resolvedSprite.anchorY,
              drawSize,
              drawSize,
            );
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

        if (spriteImg) {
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
    const currY = proj.fromY + (proj.toY - proj.fromY) * proj.progress;
    depthQueue.push({
      sortY: currY + 0.08,
      tieRank: 3,
      tieOrder: tieCounter++,
      draw: () => {
        const pFrom = getUnitFootLogicalPx(proj.fromX, proj.fromY);
        const pTo = getUnitFootLogicalPx(proj.toX, proj.toY);
        const fromY = getUnitChestLogicalY(pFrom.y);
        const toY = getUnitChestLogicalY(pTo.y);
        const px = pFrom.x + (pTo.x - pFrom.x) * proj.progress;
        const py = fromY + (toY - fromY) * proj.progress;
        const tailProgress = Math.max(0, proj.progress - 0.14);
        const tx = pFrom.x + (pTo.x - pFrom.x) * tailProgress;
        const ty = fromY + (toY - fromY) * tailProgress;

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
    const barY = Math.max(18, Math.round(headTopY - 12));

    ctx.save();
    if (u.banishTimer > 0) ctx.globalAlpha = 0.78;

    // Reserve one tile per label; full names and trait badges live in the inspector.
    const stars = u.star > 1 ? `${u.star}★ ` : "";
    const labelText = `${stars}${u.name.slice(0, stars ? 3 : 4)}`;
    ctx.font = "700 12px 'Noto Sans SC Variable','Microsoft YaHei', sans-serif";
    const labelStartX = Math.round(footX - ctx.measureText(labelText).width / 2);
    const labelBaselineY = barY - 4;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.strokeStyle = "rgba(9, 14, 26, 0.95)";
    ctx.lineWidth = 3;
    ctx.strokeText(labelText, labelStartX, labelBaselineY);
    ctx.fillStyle = u.star === 3 ? "#fde047" : u.star === 2 ? "#f8fafc" : "#cbd5e1";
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

    if (statusBadge && labelBaselineY >= 14) {
      ctx.font = "700 9px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "center";
      ctx.strokeStyle = "rgba(9, 14, 26, 0.95)";
      ctx.lineWidth = 2.5;
      ctx.strokeText(statusBadge.text, footX, Math.max(9, labelBaselineY - 10));
      ctx.fillStyle = statusBadge.color;
      ctx.fillText(statusBadge.text, footX, Math.max(9, labelBaselineY - 10));
    }

    // 2. Crisp segmented pixel HP / Shield / Mana bar
    ctx.fillStyle = "rgba(9, 14, 26, 0.94)";
    ctx.fillRect(barX - 1, barY - 1, barW + 2, 11);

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

    // 3. Equipment color dots ONLY (cleanly tucked right beneath overhead mana bar, never touching lower units)
    if (u.equipmentIds.length > 0) {
      const visibleEq = u.equipmentIds.slice(0, 6);
      const dotSize = 5;
      const dotStep = 7;
      const startEqX = Math.round(footX - (visibleEq.length * dotStep - 2) / 2);
      const dotY = barY + 12;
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

    const pulseAlpha = reducedMotion ? 0.85 : 0.55 + Math.abs(Math.sin(snap.timeSec * 5)) * 0.4;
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
    drawArenaBanner(ctx, "狂暴模式 · 伤害与攻速翻倍！", "#ef4444", 0.94);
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
