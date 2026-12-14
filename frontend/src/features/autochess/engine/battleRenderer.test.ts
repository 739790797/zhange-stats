import { describe, expect, it, vi } from "vitest";
import {
  pickHoveredBattleUnit,
  renderBattleFrame,
} from "@/features/autochess/engine/battleRenderer";
import { getUnitFootLogicalPx } from "@/features/autochess/engine/boardProjection";
import { createCombatSimulation } from "@/features/autochess/engine/combat";
import type { BoardUnitInstance } from "@/features/autochess/engine/types";

function makeMockCanvasCtx(): CanvasRenderingContext2D {
  const noop = vi.fn();
  const gradient = { addColorStop: noop };
  return {
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    fillRect: noop,
    strokeRect: noop,
    fill: noop,
    stroke: noop,
    fillText: noop,
    strokeText: noop,
    drawImage: vi.fn(),
    setLineDash: noop,
    measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
    createRadialGradient: vi.fn(() => gradient),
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
      enemyBoard,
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
});
