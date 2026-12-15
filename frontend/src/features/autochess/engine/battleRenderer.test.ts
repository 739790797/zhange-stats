import { describe, expect, it, vi } from "vitest";
import { resolveUnitAnimAsset } from "@/features/autochess/engine/assetLoader";
import {
  pickHoveredBattleUnit,
  renderBattleFrame,
  resolveUnitAnimFrame,
} from "@/features/autochess/engine/battleRenderer";
import {
  getUnitDrawLogicalSize,
  getUnitFootLogicalPx,
} from "@/features/autochess/engine/boardProjection";
import { createCombatSimulation } from "@/features/autochess/engine/combat";
import type { BoardUnitInstance } from "@/features/autochess/engine/types";

function makeMockCanvasCtx(): CanvasRenderingContext2D {
  const noop = vi.fn();
  const makeGradient = () => ({ addColorStop: vi.fn() });
  return {
    save: noop,
    restore: noop,
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    arc: vi.fn(),
    ellipse: vi.fn(),
    rect: noop,
    roundRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: noop,
    fill: noop,
    stroke: noop,
    fillText: vi.fn(),
    strokeText: vi.fn(),
    drawImage: vi.fn(),
    setLineDash: noop,
    measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
    createRadialGradient: vi.fn(makeGradient),
    createLinearGradient: vi.fn(makeGradient),
    imageSmoothingEnabled: false,
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    font: "10px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
  } as unknown as CanvasRenderingContext2D;
}

describe("battleRenderer 2.5D depth sorting, hover picking, and 4-pass render", () => {
  const allyBoard: BoardUnitInstance[] = [
    {
      uid: "u_back",
      unitId: "uesugi_blademaster",
      col: 4,
      row: 1,
      star: 2,
      equipmentIds: ["deathblade", "sword"],
    },
    {
      uid: "u_front",
      unitId: "gongan_rookie",
      col: 4,
      row: 2,
      star: 1,
      equipmentIds: ["bramble_vest"],
    },
  ];
  const enemyBoard: BoardUnitInstance[] = [
    {
      uid: "e_front",
      unitId: "wol_soldier",
      col: 5,
      row: 2,
      star: 1,
      equipmentIds: [],
    },
  ];

  it("prioritizes foreground lower-row units when hovering overlapping silhouettes", () => {
    const sim = createCombatSimulation({
      allyBoard,
      enemyBoard,
      seed: 12345,
    });
    const snap = sim.getRenderSnapshot();
    const backUnit = snap.units.find((u) => u.sourceBoardUid === "u_back")!;
    const frontUnit = snap.units.find((u) => u.sourceBoardUid === "u_front")!;

    // At the front unit's head top (which overlaps near back unit's foot), front unit must win
    const frontFoot = getUnitFootLogicalPx(frontUnit.x, frontUnit.y);
    const pickedFront = pickHoveredBattleUnit(snap, frontFoot.x, frontFoot.y - 36);
    expect(pickedFront?.uid).toBe(frontUnit.uid);

    // Clear of front unit (high near back unit's chest), back unit is picked cleanly
    const backFoot = getUnitFootLogicalPx(backUnit.x, backUnit.y);
    const pickedBack = pickHoveredBattleUnit(snap, backFoot.x, backFoot.y - 45);
    expect(pickedBack?.uid).toBe(backUnit.uid);
  });

  it("renders brief blink afterimages only with motion enabled and never as hover targets", () => {
    const sim = createCombatSimulation({
      allyBoard: [{ ...allyBoard[0], unitId: "fangkuairen", equipmentIds: [] }],
      // 3★ fallback target ensures the 2★ 5-cost blink_strike does not end combat on tick 1.
      enemyBoard: [{ ...enemyBoard[0], star: 3 }],
      seed: 458,
      allyExtraBuffs: [{ startMana: 20 }],
    });
    sim.step();
    const { units } = sim.getRenderSnapshot();
    const blink = units.find((u) => u.side === "ally")!.lastBlink!;
    const origin = getUnitFootLogicalPx(blink.fromX, blink.fromY);
    expect(pickHoveredBattleUnit(sim.getRenderSnapshot(), origin.x, origin.y - 25)).toBeNull();
    vi.stubGlobal(
      "Image",
      class {
        complete = true;
        naturalWidth = 108;
      },
    );
    try {
      const frames = (reducedMotion: boolean) => {
        const ctx = makeMockCanvasCtx();
        renderBattleFrame(ctx, {
          snap: sim.getRenderSnapshot(),
          friendDisplayStrategy: "pixel_hero",
          opponentName: "对手",
          opponentSource: "pvp",
          postFinishElapsedSec: 0,
          movingUids: new Set(),
          reducedMotion,
        });
        return vi.mocked(ctx.drawImage).mock.calls.length;
      };
      expect(frames(false) - frames(true)).toBe(3);
      for (let i = 0; i < 5; i++) sim.step();
      expect(frames(false)).toBe(frames(true));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("renders all 4 passes without throwing across ticks, VFX, projectiles, and status tags", () => {
    const sim = createCombatSimulation({
      allyBoard,
      enemyBoard,
      seed: 67890,
    });
    for (let i = 0; i < 40 && !sim.isFinished(); i += 1) {
      sim.step();
    }
    const snap = sim.getRenderSnapshot();
    if (snap.units[0]) {
      snap.units[0].pulseScannedBy = "enemy";
      snap.units[0].banishTimer = 1.5;
    }
    if (snap.units[1]) {
      snap.units[1].rootTimer = 1.2;
      snap.units[1].isMihoyoVersionAnswer = true;
    }

    const ctx = makeMockCanvasCtx();
    expect(() =>
      renderBattleFrame(ctx, {
        snap: {
          ...snap,
          projectiles: [
            {
              id: 99,
              side: "ally",
              fromX: 3.5,
              fromY: 1.5,
              toX: 7.5,
              toY: 2.5,
              progress: 0.45,
              color: "#38bdf8",
            },
          ],
          vfxEvents: [
            {
              id: 1,
              tick: 38,
              vfxId: "vfx_atk_slash",
              fromX: 4.5,
              fromY: 1.5,
              toX: 3.5,
              toY: 1.5,
              scale: 1,
              durationSec: 0.4,
              elapsedSec: 0.12,
            },
          ],
        },
        friendDisplayStrategy: "pixel_mannequin",
        opponentName: "测试对手",
        opponentSource: "pvp",
        roundNum: 3,
        postFinishElapsedSec: 0,
        movingUids: new Set(),
        hoveredUnitUid: snap.units[0]?.uid ?? null,
        reducedMotion: false,
      }),
    ).not.toThrow();
  });

  it("resolves clip priority (cast > attack > hit > move > idle) and slices unit_anim strips at 144x128", () => {
    const sim = createCombatSimulation({
      allyBoard: [
        {
          uid: "samurai",
          unitId: "uesugi_apprentice",
          col: 4,
          row: 2,
          star: 1,
          equipmentIds: [],
        },
      ],
      enemyBoard,
      seed: 2026,
    });
    const baseSnap = sim.getRenderSnapshot();
    const samurai = baseSnap.units.find((u) => u.unitId === "uesugi_apprentice")!;
    const anim = resolveUnitAnimAsset({ unitId: "uesugi_apprentice" })!;
    expect(anim).toBeTruthy();

    // Initial tick uses idle, moving uses move unless rooted
    const idleSel = resolveUnitAnimFrame({
      u: samurai,
      anim,
      tick: 0,
      timeSec: 0,
      subStepSec: 0,
      isMoving: false,
      reducedMotion: false,
    });
    expect(idleSel.clipName).toBe("idle");
    expect(idleSel.frameIndex).toBe(0);

    const moveSel = resolveUnitAnimFrame({
      u: { ...samurai, tieRank: 0 },
      anim,
      tick: 5,
      timeSec: 0.25,
      subStepSec: 0,
      isMoving: true,
      reducedMotion: false,
    });
    expect(moveSel.clipName).toBe("move");
    expect(moveSel.frameIndex).toBeGreaterThanOrEqual(2);
    expect(moveSel.frameIndex).toBeLessThanOrEqual(5);

    const rootedSel = resolveUnitAnimFrame({
      u: { ...samurai, rootTimer: 1.0 },
      anim,
      tick: 5,
      timeSec: 0.25,
      subStepSec: 0,
      isMoving: true,
      reducedMotion: false,
    });
    expect(rootedSel.clipName).toBe("idle");

    // Attack advances frames 6..9 over subStepSec and is not interrupted by hit
    const atkUnit = { ...samurai, lastAttackTick: 10, lastHitTick: 10 };
    expect(
      resolveUnitAnimFrame({
        u: atkUnit,
        anim,
        tick: 10,
        timeSec: 0.5,
        subStepSec: 0,
        isMoving: false,
        reducedMotion: false,
      }),
    ).toMatchObject({ clipName: "attack", frameIndex: 6 });
    expect(
      resolveUnitAnimFrame({
        u: atkUnit,
        anim,
        tick: 12,
        timeSec: 0.6,
        subStepSec: 0,
        isMoving: false,
        reducedMotion: false,
      }),
    ).toMatchObject({ clipName: "attack", frameIndex: 7 });

    // Cast (居合斩) overrides attack & hit on the same tick and interpolates across subStepSec
    const castUnit = { ...samurai, lastAttackTick: 20, lastCastTick: 20, lastHitTick: 20 };
    expect(
      resolveUnitAnimFrame({
        u: castUnit,
        anim,
        tick: 20,
        timeSec: 1.0,
        subStepSec: 0,
        isMoving: false,
        reducedMotion: false,
      }),
    ).toMatchObject({ clipName: "cast", frameIndex: 10 });
    expect(
      resolveUnitAnimFrame({
        u: castUnit,
        anim,
        tick: 20,
        timeSec: 1.0,
        subStepSec: 0.095,
        isMoving: false,
        reducedMotion: false,
      }),
    ).toMatchObject({ clipName: "cast", frameIndex: 11 });

    // Reduced motion always holds frame 0 idle
    expect(
      resolveUnitAnimFrame({
        u: castUnit,
        anim,
        tick: 20,
        timeSec: 1.0,
        subStepSec: 0.095,
        isMoving: true,
        reducedMotion: true,
      }),
    ).toEqual({ clipName: "idle", frameIndex: 0, clipProgress: 0 });

    // Render pass slices exact 144x128 sprite sheet coordinates
    vi.stubGlobal(
      "Image",
      class {
        complete = true;
        naturalWidth = 2304;
      },
    );
    try {
      const findAnimNineArgCalls = (
        tick: number,
        subStepSec: number,
        lastCastTick: number,
        reducedMotion = false,
      ) => {
        const ctx = makeMockCanvasCtx();
        const patchedUnits = baseSnap.units.map((u) =>
          u.unitId === "uesugi_apprentice"
            ? { ...u, lastCastTick, lastAttackTick: -99, lastHitTick: -99 }
            : u,
        );
        renderBattleFrame(ctx, {
          snap: { ...baseSnap, tick, timeSec: tick * 0.05, units: patchedUnits },
          friendDisplayStrategy: "pixel_hero",
          opponentName: "演武场",
          opponentSource: "pve",
          postFinishElapsedSec: 0,
          renderTimeOffsetSec: subStepSec,
          movingUids: new Set(),
          reducedMotion,
        });
        return vi
          .mocked(ctx.drawImage)
          .mock.calls.filter((args) => args.length === 9 && args[3] === 144 && args[4] === 128);
      };

      const castStartCalls = findAnimNineArgCalls(20, 0, 20, false);
      expect(castStartCalls).toHaveLength(1);
      expect(castStartCalls[0][1]).toBe(10 * 144);

      const castSubStepCalls = findAnimNineArgCalls(20, 0.095, 20, false);
      expect(castSubStepCalls).toHaveLength(1);
      expect(castSubStepCalls[0][1]).toBe(11 * 144);

      const reducedCalls = findAnimNineArgCalls(20, 0.095, 20, true);
      expect(reducedCalls).toHaveLength(1);
      expect(reducedCalls[0][1]).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("staggers rapid_volley dual shots so queued projectiles (progress < 0) wait to render", () => {
    const sim = createCombatSimulation({
      allyBoard: [
        {
          uid: "scav",
          unitId: "tarkov_scav",
          col: 2,
          row: 2,
          star: 1,
          equipmentIds: [],
        },
      ],
      enemyBoard,
      seed: 777,
      allyExtraBuffs: [{ startMana: 100 }],
    });
    sim.step();
    const snap = sim.getRenderSnapshot();
    const allyProjs = snap.projectiles.filter((p) => p.sourceUid === "ally:scav");
    expect(allyProjs.length).toBe(2);
    expect(allyProjs[0].progress).toBeGreaterThan(0);
    expect(allyProjs[1].progress).toBeLessThan(0);

    // Active staggered VFX emits bullet follow-up with negative elapsedSec
    const delayedBullet = snap.vfxEvents.find(
      (ev) => ev.sourceUid === "ally:scav" && ev.vfxId === "vfx_proj_bullet",
    );
    expect(delayedBullet).toBeDefined();
    expect(delayedBullet!.elapsedSec).toBeLessThan(0);

    const projectileArcs = (c: CanvasRenderingContext2D) =>
      vi.mocked(c.arc).mock.calls.filter((args) => args[2] === 3.8);

    // Renderer skips projectiles whose progress < 0 (draws only the lead projectile)
    const ctx = makeMockCanvasCtx();
    renderBattleFrame(ctx, {
      snap: { ...snap, projectiles: [allyProjs[1]], vfxEvents: [] },
      friendDisplayStrategy: "pixel_hero",
      opponentName: "演武场",
      opponentSource: "pve",
      postFinishElapsedSec: 0,
      movingUids: new Set(),
      reducedMotion: false,
    });
    expect(projectileArcs(ctx)).toHaveLength(0);

    const ctxActive = makeMockCanvasCtx();
    renderBattleFrame(ctxActive, {
      snap: { ...snap, projectiles: [allyProjs[0]], vfxEvents: [] },
      friendDisplayStrategy: "pixel_hero",
      opponentName: "演武场",
      opponentSource: "pve",
      postFinishElapsedSec: 0,
      movingUids: new Set(),
      reducedMotion: false,
    });
    expect(projectileArcs(ctxActive)).toHaveLength(1);
  });

  it("applies hover altitude shadow, forward tilt, muzzleAnchor projectile origin, and archetype castMotion", () => {
    vi.stubGlobal(
      "Image",
      class {
        complete = true;
        naturalWidth = 2304;
      },
    );
    try {
      const sim = createCombatSimulation({
        allyBoard: [
          { uid: "drone", unitId: "shd_drone", col: 2, row: 1, star: 1, equipmentIds: [] },
          { uid: "tank", unitId: "gongan_rookie", col: 4, row: 2, star: 1, equipmentIds: [] },
          { uid: "mage", unitId: "wol_blm_novice", col: 1, row: 3, star: 1, equipmentIds: [] },
        ],
        enemyBoard,
        seed: 909,
      });
      const baseSnap = sim.getRenderSnapshot();
      const drone = baseSnap.units.find((u) => u.sourceBoardUid === "drone")!;
      const tank = baseSnap.units.find((u) => u.sourceBoardUid === "tank")!;
      const mage = baseSnap.units.find((u) => u.sourceBoardUid === "mage")!;

      const droneFoot = getUnitFootLogicalPx(drone.x, drone.y);
      const droneAnim = resolveUnitAnimAsset({ unitId: "shd_drone" })!;
      const ctxMove = makeMockCanvasCtx();
      renderBattleFrame(ctxMove, {
        snap: {
          ...baseSnap,
          tick: 20,
          timeSec: 1.0,
          units: [drone, tank],
          projectiles: [
            {
              id: 501,
              side: "ally",
              sourceUid: drone.uid,
              fromX: drone.x,
              fromY: drone.y,
              toX: drone.x + 5,
              toY: drone.y,
              progress: 0,
              color: "#38bdf8",
            },
          ],
        },
        friendDisplayStrategy: "pixel_hero",
        opponentName: "演武场",
        opponentSource: "pve",
        postFinishElapsedSec: 0,
        movingUids: new Set([drone.uid]),
        reducedMotion: false,
      });

      // Moving hover drone banks forward (+0.11 * facing) while shrinking ground shadow by altitude
      const rotateCalls = vi.mocked(ctxMove.rotate).mock.calls.map((c) => c[0]);
      expect(rotateCalls.some((ang) => Math.abs(ang - 0.11 * drone.facing) < 1e-6)).toBe(true);
      const shadowEllipses = vi
        .mocked(ctxMove.ellipse)
        .mock.calls.filter((c) => c[2] < 20.5 && c[2] > 10);
      expect(shadowEllipses.length).toBeGreaterThanOrEqual(1);

      // Projectile progress=0 spawns at muzzleAnchor horizontal offset rather than body center X
      const scaleRatio = getUnitDrawLogicalSize({ star: drone.star }) / droneAnim.refBoxSize;
      const expectedMuzzleX =
        droneFoot.x +
        drone.facing *
          (droneAnim.muzzleAnchor![0] - droneAnim.anchorX) *
          (droneAnim.frameWidth * scaleRatio);
      const bulletCalls = vi.mocked(ctxMove.arc).mock.calls.filter((args) => args[2] === 3.8);
      expect(bulletCalls).toHaveLength(1);
      expect(bulletCalls[0][0]).toBeCloseTo(expectedMuzzleX, 1);

      // Peak cast frame (tick=20, lastCastTick=20, renderTimeOffsetSec=0.18 -> sin(pi/2)=1):
      // shield tank holds X steady (castMotion=none) whereas mage lifts vertically (castMotion=channel)
      const renderCastX = (unit: typeof tank, xTickOffset: number) => {
        const c = makeMockCanvasCtx();
        renderBattleFrame(c, {
          snap: {
            ...baseSnap,
            tick: 20,
            timeSec: 1.0,
            units: [{ ...unit, lastCastTick: 20, lastAttackTick: -99, lastHitTick: -99 }],
          },
          friendDisplayStrategy: "pixel_hero",
          opponentName: "演武场",
          opponentSource: "pve",
          postFinishElapsedSec: 0,
          renderTimeOffsetSec: xTickOffset,
          movingUids: new Set(),
          reducedMotion: false,
        });
        return vi.mocked(c.translate).mock.calls[0];
      };
      const tankFoot = getUnitFootLogicalPx(tank.x, tank.y);
      const tankTr = renderCastX(tank, 0.18);
      expect(tankTr[0]).toBeCloseTo(tankFoot.x, 4);
      expect(tankTr[1]).toBeCloseTo(tankFoot.y, 4);

      const mageFoot = getUnitFootLogicalPx(mage.x, mage.y);
      const mageTr = renderCastX(mage, 0.18);
      expect(mageTr[0]).toBeCloseTo(mageFoot.x, 4);
      expect(mageTr[1]).toBeCloseTo(mageFoot.y - 2.8, 3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("anchors mecha_turret without a move clip, skips turret knockback, and hovers shd_hunter as ranged healer with channel lift", () => {
    const turretAnim = resolveUnitAnimAsset({ unitId: "mecha_turret" })!;
    const hunterAnim = resolveUnitAnimAsset({ unitId: "shd_hunter" })!;
    expect(turretAnim.anchorMode).toBe("turret");
    expect(turretAnim.clips.move).toBeUndefined();
    expect(hunterAnim.anchorMode).toBe("hover");
    expect(hunterAnim.archetype).toBe("healer");
    expect(hunterAnim.castMotion).toBe("channel");

    vi.stubGlobal(
      "Image",
      class {
        complete = true;
        naturalWidth = 1728;
      },
    );
    try {
      const sim = createCombatSimulation({
        allyBoard: [
          { uid: "m1", unitId: "market_tycoon", col: 4, row: 1, star: 1, equipmentIds: [] },
          { uid: "m2", unitId: "kk", col: 1, row: 1, star: 1, equipmentIds: [] },
          { uid: "hunter", unitId: "shd_hunter", col: 4, row: 3, star: 1, equipmentIds: [] },
        ],
        enemyBoard,
        seed: 202602,
      });
      const baseSnap = sim.getRenderSnapshot();
      const turret = baseSnap.units.find((u) => u.unitId === "mecha_turret")!;
      const hunter = baseSnap.units.find((u) => u.sourceBoardUid === "hunter")!;
      expect(turret).toBeDefined();

      // Turret lacks a move clip, so even when moving it gracefully resolves to idle (frames 0..1)
      const turretMoveFallback = resolveUnitAnimFrame({
        u: turret,
        anim: turretAnim,
        tick: 15,
        timeSec: 0.75,
        subStepSec: 0,
        isMoving: true,
        reducedMotion: false,
      });
      expect(turretMoveFallback.clipName).toBe("idle");
      expect(turretMoveFallback.frameIndex).toBeGreaterThanOrEqual(0);
      expect(turretMoveFallback.frameIndex).toBeLessThanOrEqual(1);

      // Turret skips hit horizontal knockback AND emits muzzle projectiles from [0.88, 0.41]
      const turretFoot = getUnitFootLogicalPx(turret.x, turret.y);
      const ctxTurret = makeMockCanvasCtx();
      renderBattleFrame(ctxTurret, {
        snap: {
          ...baseSnap,
          tick: 20,
          timeSec: 1.0,
          units: [{ ...turret, lastHitTick: 20, lastAttackTick: -99, lastCastTick: -99 }],
          projectiles: [
            {
              id: 701,
              side: "ally",
              sourceUid: turret.uid,
              fromX: turret.x,
              fromY: turret.y,
              toX: turret.x + 4,
              toY: turret.y,
              progress: 0,
              color: "#38bdf8",
            },
          ],
          vfxEvents: [],
          floatingTexts: [],
        },
        friendDisplayStrategy: "pixel_hero",
        opponentName: "演武场",
        opponentSource: "pve",
        postFinishElapsedSec: 0,
        movingUids: new Set(),
        reducedMotion: false,
      });
      const turretTranslate = vi.mocked(ctxTurret.translate).mock.calls[0];
      expect(turretTranslate[0]).toBeCloseTo(turretFoot.x, 4);
      const turretRatio = getUnitDrawLogicalSize({ star: turret.star }) / turretAnim.refBoxSize;
      const expectedTurretMuzzleX =
        turretFoot.x +
        turret.facing *
          (turretAnim.muzzleAnchor![0] - turretAnim.anchorX) *
          (turretAnim.frameWidth * turretRatio);
      const turretBullets = vi.mocked(ctxTurret.arc).mock.calls.filter((args) => args[2] === 3.8);
      expect(turretBullets).toHaveLength(1);
      expect(turretBullets[0][0]).toBeCloseTo(expectedTurretMuzzleX, 1);

      // Hovering ranged healer shd_hunter tilts when cruising, skips melee lunge (range 4.2 >= 2.2), and lifts vertically on channel casts
      const hunterFoot = getUnitFootLogicalPx(hunter.x, hunter.y);
      const ctxHunter = makeMockCanvasCtx();
      renderBattleFrame(ctxHunter, {
        snap: {
          ...baseSnap,
          tick: 20,
          timeSec: 1.0,
          units: [{ ...hunter, lastAttackTick: 18, lastCastTick: -99, lastHitTick: -99 }],
          projectiles: [],
          vfxEvents: [],
          floatingTexts: [],
        },
        friendDisplayStrategy: "pixel_hero",
        opponentName: "演武场",
        opponentSource: "pve",
        postFinishElapsedSec: 0,
        renderTimeOffsetSec: 0.18,
        movingUids: new Set([hunter.uid]),
        reducedMotion: false,
      });
      const hunterTranslate = vi.mocked(ctxHunter.translate).mock.calls[0];
      expect(hunterTranslate[0]).toBeCloseTo(hunterFoot.x, 4);
      expect(vi.mocked(ctxHunter.rotate).mock.calls[0][0]).toBeCloseTo(0.11 * hunter.facing, 6);

      const ctxHunterCast = makeMockCanvasCtx();
      renderBattleFrame(ctxHunterCast, {
        snap: {
          ...baseSnap,
          tick: 20,
          timeSec: 1.0,
          units: [{ ...hunter, lastAttackTick: -99, lastCastTick: 20, lastHitTick: -99 }],
          projectiles: [],
          vfxEvents: [],
          floatingTexts: [],
        },
        friendDisplayStrategy: "pixel_hero",
        opponentName: "演武场",
        opponentSource: "pve",
        postFinishElapsedSec: 0,
        renderTimeOffsetSec: 0.18,
        movingUids: new Set([hunter.uid]),
        reducedMotion: false,
      });
      const hunterCastTranslate = vi.mocked(ctxHunterCast.translate).mock.calls[0];
      expect(hunterCastTranslate[1] - hunterTranslate[1]).toBeCloseTo(-2.8, 3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("renders full unit names without star prefixes and styles 1★/2★/3★ health bars like TFT", () => {
    const sim = createCombatSimulation({
      allyBoard: [
        { uid: "u1", unitId: "wol_blm_novice", col: 1, row: 2, star: 1, equipmentIds: [] },
        { uid: "u2", unitId: "wol_blm_novice", col: 3, row: 2, star: 2, equipmentIds: [] },
        { uid: "u3", unitId: "wol_blm_novice", col: 5, row: 2, star: 3, equipmentIds: [] },
      ],
      enemyBoard,
      seed: 31415,
    });
    const baseSnap = sim.getRenderSnapshot();
    const byUid = (uid: string) => baseSnap.units.find((u) => u.sourceBoardUid === uid)!;

    const renderSingleUnit = (unit: ReturnType<typeof byUid>, customName: string) => {
      const ctx = makeMockCanvasCtx();
      renderBattleFrame(ctx, {
        snap: {
          ...baseSnap,
          timeSec: 5,
          units: [{ ...unit, name: customName }],
          projectiles: [],
          vfxEvents: [],
          floatingTexts: [],
        },
        friendDisplayStrategy: "pixel_hero",
        opponentName: "演武场",
        opponentSource: "pve",
        postFinishElapsedSec: 0,
        movingUids: new Set(),
        reducedMotion: true,
      });
      return ctx;
    };

    const getGradientStops = (ctx: CanvasRenderingContext2D) => {
      const gradMock = vi.mocked(ctx.createLinearGradient);
      return gradMock.mock.results.flatMap((res) => {
        const g = res.value as { addColorStop: ReturnType<typeof vi.fn> };
        return g.addColorStop.mock.calls.map((c) => c[1] as string);
      });
    };

    // 1★: full name, no star prefix, plain bar (no metallic gradient or left star crest)
    const ctx1 = renderSingleUnit(byUid("u1"), "量化分析师");
    const texts1 = vi.mocked(ctx1.fillText).mock.calls.map((c) => c[0]);
    expect(texts1).toContain("量化分析师");
    expect(texts1.some((t) => String(t).includes("★"))).toBe(false);
    expect(vi.mocked(ctx1.createLinearGradient)).not.toHaveBeenCalled();
    expect(vi.mocked(ctx1.arc).mock.calls.filter((c) => c[2] === 6.7)).toHaveLength(0);

    // 2★: full name, no star prefix, silver metallic border gradient, no left star crest
    const ctx2 = renderSingleUnit(byUid("u2"), "大空头总裁");
    const texts2 = vi.mocked(ctx2.fillText).mock.calls.map((c) => c[0]);
    expect(texts2).toContain("大空头总裁");
    expect(texts2.some((t) => String(t).includes("★"))).toBe(false);
    expect(vi.mocked(ctx2.createLinearGradient)).toHaveBeenCalledTimes(1);
    expect(getGradientStops(ctx2)).toEqual(["#f8fafc", "#cbd5e1", "#94a3b8", "#64748b"]);
    expect(vi.mocked(ctx2.arc).mock.calls.filter((c) => c[2] === 6.7)).toHaveLength(0);

    // 3★: full name ("见习黑魔"), no star prefix, gold metallic border + left-side golden star crest
    const u3 = byUid("u3");
    const ctx3 = renderSingleUnit(u3, "见习黑魔");
    const texts3 = vi.mocked(ctx3.fillText).mock.calls.map((c) => c[0]);
    expect(texts3).toContain("见习黑魔");
    expect(texts3.some((t) => String(t).includes("★"))).toBe(false);
    const stops3 = getGradientStops(ctx3);
    expect(stops3).toContain("#fef08a");
    expect(stops3).toContain("#facc15");
    expect(stops3).toContain("#b45309");
    expect(stops3).toContain("#fef9c3");
    const foot3 = getUnitFootLogicalPx(u3.x, u3.y);
    const expectedStarCx = Math.round(foot3.x - 54 / 2) - 6;
    const medallionArcs = vi.mocked(ctx3.arc).mock.calls.filter((c) => c[2] === 6.7);
    expect(medallionArcs).toHaveLength(1);
    expect(medallionArcs[0][0]).toBe(expectedStarCx);
    // 5-point star adds 1 moveTo + 9 lineTo calls (10 vertices total)
    expect(vi.mocked(ctx3.lineTo).mock.calls.length).toBeGreaterThanOrEqual(9);

    // Full constellation suffix stays intact and left-edge clamping keeps text in bounds
    const ctxEdge = renderSingleUnit({ ...u3, x: -1.2 }, "超长名字旅行者+6");
    const edgeCall = vi
      .mocked(ctxEdge.fillText)
      .mock.calls.find((c) => c[0] === "超长名字旅行者+6");
    expect(edgeCall).toBeDefined();
    expect(edgeCall![1]).toBe(4);
  });
});
