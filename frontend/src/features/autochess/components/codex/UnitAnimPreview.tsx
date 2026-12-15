import { useEffect, useRef, useState } from "react";
import { PauseCircleOutlined, PlayCircleOutlined } from "@ant-design/icons";
import { Tag } from "antd";
import {
  getCachedAssetImage,
  getTileAssetUrl,
  getVfxAssetSpec,
  prefersReducedMotion,
  resolveUnitSpriteAsset,
  type ResolvedUnitAnim,
  type UnitAnimClipName,
} from "@/features/autochess/engine/assetLoader";
import {
  resolvePreviewClipMeta,
  resolveUnitAnimBadgeLabel,
} from "@/features/autochess/components/codex/unitAnimPreviewMeta";
import type { UnitSkillKind } from "@/features/autochess/engine/types";
import styles from "@/features/autochess/components/codex/Codex.module.css";

type PreviewMode = "demo" | UnitAnimClipName;

const DEMO_SEQUENCE: readonly { clip: UnitAnimClipName; durationSec: number }[] = [
  { clip: "idle", durationSec: 0.72 },
  { clip: "move", durationSec: 0.85 },
  { clip: "attack", durationSec: 0.6 },
  { clip: "cast", durationSec: 0.78 },
  { clip: "hit", durationSec: 0.55 },
];

const CANVAS_W = 320;
const CANVAS_H = 148;
const DRAW_SIZE = 86;

interface UnitAnimPreviewProps {
  unitName: string;
  skillName: string;
  skillKind?: UnitSkillKind;
  anim: ResolvedUnitAnim;
}

export function UnitAnimPreview({ unitName, skillName, skillKind, anim }: UnitAnimPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simTimeRef = useRef(0);
  const [mode, setMode] = useState<PreviewMode>("demo");
  const [slowMo, setSlowMo] = useState(false);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(paused);
  const slowMoRef = useRef(slowMo);
  pausedRef.current = paused;
  slowMoRef.current = slowMo;

  const clipMeta = resolvePreviewClipMeta(anim, skillKind);
  const availableClips = (Object.keys(anim.clips) as UnitAnimClipName[]).filter((k) =>
    Boolean(anim.clips[k]),
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = CANVAS_W * dpr;
    canvas.height = CANVAS_H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;

    const reducedMotion = prefersReducedMotion();
    getCachedAssetImage(anim.url);
    getCachedAssetImage(getTileAssetUrl("tile_ally"));
    getCachedAssetImage(getTileAssetUrl("tile_enemy"));
    const dummySprite = resolveUnitSpriteAsset({ unitId: "pigeon_mob_warrior" });
    getCachedAssetImage(dummySprite.url);
    const localClipMeta = resolvePreviewClipMeta(anim, skillKind);
    for (const c of Object.keys(anim.clips) as UnitAnimClipName[]) {
      const vid = localClipMeta[c]?.vfxId;
      if (vid) {
        const spec = getVfxAssetSpec(vid);
        if (spec) getCachedAssetImage(spec.url);
      }
    }
    const extraOrbSpec = getVfxAssetSpec("vfx_proj_arcane");
    if (extraOrbSpec) getCachedAssetImage(extraOrbSpec.url);
    const isHoverUnit = anim.anchorMode === "hover";
    const isTurretUnit = anim.anchorMode === "turret";
    const isRangedArchetype =
      anim.archetype === "ranged" ||
      anim.archetype === "rapid_volley" ||
      anim.archetype === "mage" ||
      anim.archetype === "healer" ||
      anim.archetype === "hover_drone" ||
      anim.archetype === "turret";
    const effectiveCastMotion =
      anim.castMotion ??
      (anim.anchorMode === "hover" || anim.anchorMode === "turret" ? "none" : "lunge");
    const sequence = DEMO_SEQUENCE.filter((seg) => Boolean(anim.clips[seg.clip]));
    const totalDemoSec = Math.max(
      0.5,
      sequence.reduce((sum, seg) => sum + seg.durationSec, 0),
    );

    let rafId = 0;
    simTimeRef.current = 0;
    let lastTs = performance.now();

    const drawFrame = (elapsedSec: number) => {
      ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

      // Subtle arena background
      const grad = ctx.createLinearGradient(0, 0, 0, CANVAS_H);
      grad.addColorStop(0, "#091324");
      grad.addColorStop(1, "#0d1f36");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

      // Minimal tile pedestals so pixel foot anchoring reads like the real board
      const allyTile = getCachedAssetImage(getTileAssetUrl("tile_ally"));
      const enemyTile = getCachedAssetImage(getTileAssetUrl("tile_enemy"));
      if (allyTile) {
        ctx.save();
        ctx.globalAlpha = 0.6;
        ctx.drawImage(allyTile, 68, 92, 64, 42);
        ctx.restore();
      }
      if (enemyTile) {
        ctx.save();
        ctx.globalAlpha = 0.42;
        ctx.drawImage(enemyTile, 192, 92, 64, 42);
        ctx.restore();
      }

      // Resolve active clip & local progress
      let activeClipName: UnitAnimClipName = "idle";
      let clipElapsedSec = elapsedSec;

      if (reducedMotion && mode === "demo") {
        activeClipName = "idle";
        clipElapsedSec = 0;
      } else if (mode === "demo" && sequence.length > 0) {
        let cursor = elapsedSec % totalDemoSec;
        for (const seg of sequence) {
          if (cursor < seg.durationSec) {
            activeClipName = seg.clip;
            clipElapsedSec = cursor;
            break;
          }
          cursor -= seg.durationSec;
        }
      } else if (mode !== "demo" && anim.clips[mode]) {
        activeClipName = mode;
        const spec = anim.clips[mode]!;
        const cycleDur = spec.loop
          ? spec.frameCount / Math.max(1, spec.fps)
          : Math.max(0.75, spec.frameCount / Math.max(1, spec.fps) + 0.32);
        clipElapsedSec = elapsedSec % cycleDur;
      }

      const clip = anim.clips[activeClipName] ?? anim.clips.idle ?? Object.values(anim.clips)[0];
      if (!clip) return;

      const count = Math.max(1, clip.frameCount);
      const fps = Math.max(1, clip.fps);
      const localIdx = clip.loop
        ? Math.floor(clipElapsedSec * fps) % count
        : Math.min(count - 1, Math.floor(clipElapsedSec * fps));
      const frameIndex = clip.startFrame + localIdx;

      const footBaseX = isRangedArchetype ? 96 : 108;
      const footBaseY = 122;
      const enemyBaseX = 224;
      const enemyBaseY = 122;
      let offsetX = 0;
      let offsetY = 0;
      let rotRad = 0;
      const clipActiveDur = count / fps;

      if (isHoverUnit && !reducedMotion) {
        offsetY -= Math.sin(elapsedSec * 4.2) * (anim.hoverBobPx || 4);
      }

      if (activeClipName === "attack" && clipElapsedSec < clipActiveDur) {
        const p = clipElapsedSec / clipActiveDur;
        if (!isRangedArchetype && !isTurretUnit) {
          offsetX += 10 * Math.sin(Math.max(0, Math.min(1, (p - 0.1) / 0.9)) * Math.PI);
        } else if (effectiveCastMotion === "recoil") {
          offsetX -= 4 * Math.max(0, 1 - p);
        }
      } else if (activeClipName === "cast" && clipElapsedSec < clipActiveDur) {
        const wave = Math.sin((clipElapsedSec / clipActiveDur) * Math.PI);
        if (effectiveCastMotion === "lunge") {
          offsetX += 14 * wave;
        } else if (effectiveCastMotion === "recoil") {
          offsetX -= 6 * wave;
          rotRad -= 0.045 * wave;
        } else if (effectiveCastMotion === "channel") {
          offsetY -= 3 * wave;
        }
      } else if (activeClipName === "move") {
        offsetX += Math.sin(clipElapsedSec * 7.5) * (isHoverUnit ? 10 : 8);
        if (isHoverUnit && !reducedMotion) {
          rotRad += 0.1;
        }
      } else if (activeClipName === "hit" && clipElapsedSec < 0.2 && !isTurretUnit) {
        offsetX -= 5 * (1 - clipElapsedSec / 0.2);
      }

      // Enemy target dummy pedestal & shadow on right tile
      const dummyImg = getCachedAssetImage(dummySprite.url);
      if (dummyImg) {
        ctx.save();
        ctx.fillStyle = "rgba(2, 6, 23, 0.78)";
        ctx.beginPath();
        ctx.ellipse(enemyBaseX, enemyBaseY + 1, 18, 7, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "rgba(244, 63, 94, 0.72)";
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.translate(enemyBaseX, enemyBaseY);
        ctx.scale(-1, 1);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(dummyImg, -DRAW_SIZE * 0.5, -DRAW_SIZE * 0.9, DRAW_SIZE, DRAW_SIZE);
        ctx.restore();
      }

      // Ground contact shadow + pedestal ring
      const airLift = Math.max(0, (isHoverUnit ? 14 : 0) - offsetY);
      const shadowScale = Math.max(0.58, 1 - airLift / 100);
      ctx.save();
      ctx.globalAlpha = Math.max(0.28, 0.85 - airLift / 95);
      ctx.fillStyle = "rgba(2, 6, 23, 0.88)";
      ctx.beginPath();
      ctx.ellipse(
        footBaseX + offsetX,
        footBaseY + 1,
        20 * shadowScale,
        8 * shadowScale,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(footBaseX + offsetX, footBaseY + 1, 20, 8, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      const ratio = DRAW_SIZE / anim.refBoxSize;
      const destW = anim.frameWidth * ratio;
      const destH = anim.frameHeight * ratio;
      const animImg = getCachedAssetImage(anim.url);
      if (animImg) {
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.translate(footBaseX + offsetX, footBaseY + offsetY);
        if (rotRad !== 0) ctx.rotate(rotRad);
        ctx.drawImage(
          animImg,
          frameIndex * anim.frameWidth,
          0,
          anim.frameWidth,
          anim.frameHeight,
          -destW * anim.anchorX,
          -destH * anim.anchorY,
          destW,
          destH,
        );
        ctx.restore();
      }

      // Layer combat VFX matched to unit archetype & muzzle anchor
      const vfxId = localClipMeta[activeClipName]?.vfxId;
      const vfxDelay = activeClipName === "cast" ? 0.08 : 0.06;
      if (vfxId && clipElapsedSec >= vfxDelay) {
        const spec = getVfxAssetSpec(vfxId);
        const vfxImg = spec ? getCachedAssetImage(spec.url) : null;
        const vfxElapsed = clipElapsedSec - vfxDelay;
        const vfxDur = activeClipName === "cast" ? 0.34 : 0.26;
        if (spec && vfxImg && vfxElapsed < vfxDur) {
          const progress = Math.max(0, Math.min(1, vfxElapsed / vfxDur));
          const vfIdx = Math.min(spec.frames - 1, Math.floor(vfxElapsed * spec.fps));
          const vfxSize = activeClipName === "cast" ? 94 : 80;
          const startX = anim.muzzleAnchor
            ? footBaseX + offsetX + (anim.muzzleAnchor[0] - anim.anchorX) * destW
            : footBaseX + offsetX + 26;
          const startY = anim.muzzleAnchor
            ? footBaseY + offsetY + (anim.muzzleAnchor[1] - anim.anchorY) * destH
            : footBaseY + offsetY - DRAW_SIZE * 0.38;
          const targetX = enemyBaseX;
          const targetY = enemyBaseY - spec.anchorHeight * DRAW_SIZE;

          let drawX = targetX;
          let drawY = targetY;
          let angle = 0;

          if (
            vfxId === "vfx_fortify_shield" ||
            vfxId === "vfx_ally_heal" ||
            vfxId === "vfx_team_barrier"
          ) {
            drawX = footBaseX + offsetX;
            drawY = footBaseY - spec.anchorHeight * DRAW_SIZE;
          } else if (vfxId === "vfx_shadow_strike") {
            drawX = targetX;
            drawY = targetY;
          } else if (spec.isProjectile) {
            const endY = enemyBaseY - DRAW_SIZE * 0.38;
            drawX = startX + (targetX - startX) * progress;
            drawY = startY + (endY - startY) * progress;
            angle = Math.atan2(endY - startY, targetX - startX);
          } else if (!isRangedArchetype) {
            drawX = footBaseX + offsetX + 54;
            drawY = footBaseY - spec.anchorHeight * DRAW_SIZE;
          }

          ctx.save();
          ctx.globalCompositeOperation = spec.blendMode;
          ctx.translate(drawX, drawY);
          if (angle !== 0) ctx.rotate(angle);
          ctx.drawImage(
            vfxImg,
            vfIdx * spec.frameWidth,
            0,
            spec.frameWidth,
            spec.frameHeight,
            -vfxSize * spec.anchorX,
            -vfxSize * spec.anchorY,
            vfxSize,
            vfxSize,
          );
          ctx.restore();
        }
      }

      // Corner telemetry tag
      const actionLabel =
        activeClipName === "cast"
          ? skillName
          : (localClipMeta[activeClipName]?.label ?? activeClipName);
      ctx.save();
      ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
      ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
      ctx.fillRect(8, 8, 196, 20);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.38)";
      ctx.strokeRect(8, 8, 196, 20);
      ctx.fillStyle = "#e0f2fe";
      ctx.fillText(`${actionLabel} · 帧 #${frameIndex + 1}/${anim.frames}`, 14, 21);
      ctx.restore();
    };

    drawFrame(simTimeRef.current);

    const tick = (now: number) => {
      const dt = Math.min(0.08, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      if (!pausedRef.current) {
        simTimeRef.current += dt * (slowMoRef.current ? 0.5 : 1);
      }
      drawFrame(simTimeRef.current);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [anim, mode, skillKind, skillName]);

  const archTag = resolveUnitAnimBadgeLabel(anim);

  return (
    <div className={styles.inspectorBlock} aria-label={`${unitName} 实机动作预览`}>
      <div className={styles.inspectorBlockTitle}>
        <span>实机动作演示（帧 + 特效）</span>
        <span style={{ display: "inline-flex", gap: 4 }}>
          {archTag && (
            <Tag color="cyan" style={{ margin: 0 }}>
              {archTag}
            </Tag>
          )}
          <Tag color="geekblue" style={{ margin: 0 }}>
            {anim.frames}帧 · {availableClips.length}套动作
          </Tag>
        </span>
      </div>
      <div className={styles.animPreviewFrame}>
        <canvas ref={canvasRef} className={styles.animPreviewCanvas} />
      </div>
      <div className={styles.animPreviewControls}>
        <button
          type="button"
          className={`${styles.filterPill} ${mode === "demo" ? styles.filterPillActive : ""}`}
          onClick={() => {
            setMode("demo");
            setPaused(false);
          }}
        >
          全部连招
        </button>
        {availableClips.map((clipName) => {
          const text = clipName === "cast" ? skillName : clipMeta[clipName].label;
          return (
            <button
              key={clipName}
              type="button"
              className={`${styles.filterPill} ${mode === clipName ? styles.filterPillActive : ""}`}
              onClick={() => {
                setMode(clipName);
                setPaused(false);
              }}
            >
              {text}
            </button>
          );
        })}
        <span className={styles.animPreviewTools}>
          <button
            type="button"
            className={`${styles.filterPill} ${slowMo ? styles.filterPillActive : ""}`}
            onClick={() => setSlowMo((v) => !v)}
          >
            {slowMo ? "0.5× 慢放" : "1× 原速"}
          </button>
          <button
            type="button"
            className={styles.filterPill}
            onClick={() => setPaused((v) => !v)}
            aria-label={paused ? "继续播放动作" : "暂停播放动作"}
          >
            {paused ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
            <span>{paused ? "继续" : "暂停"}</span>
          </button>
        </span>
      </div>
    </div>
  );
}
