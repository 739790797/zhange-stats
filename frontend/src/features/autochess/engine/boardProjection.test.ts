import { describe, expect, it } from "vitest";
import {
  ARENA_COLS,
  ARENA_GRID_INSET_PCT,
  ARENA_GRID_RECT,
  ARENA_IMAGE_HEIGHT,
  ARENA_IMAGE_WIDTH,
  ARENA_LOGICAL_HEIGHT,
  ARENA_LOGICAL_WIDTH,
  ARENA_ROWS,
  ARENA_TILE_SIZE,
  BOSS_BASE_DRAW_SIZE,
  TILE_FOOT_BOTTOM_PCT,
  UNIT_BASE_DRAW_SIZE,
  UNIT_CHEST_HEIGHT_RATIO,
  UNIT_FOOT_OFFSET_Y,
  UNIT_VISIBLE_TOP_RATIO,
  allyCellToLogicalCenter,
  enemyCellToLogicalCenter,
  getTileLogicalRect,
  getUnitChestLogicalY,
  getUnitDrawLogicalSize,
  getUnitFootLogicalPx,
  getUnitHeadTopLogicalY,
  getUnitStarScale,
  gridToLogicalPx,
  logicalPxToGrid,
} from "@/features/autochess/engine/boardProjection";
import { BOARD_HEIGHT, BOARD_WIDTH } from "@/features/autochess/engine/combat";

describe("boardProjection orthographic coordinate mapping", () => {
  it("matches the 12x5 tiled 960x440 logical arena geometry with zero skew", () => {
    expect(ARENA_COLS).toBe(BOARD_WIDTH);
    expect(ARENA_ROWS).toBe(BOARD_HEIGHT);
    expect(ARENA_IMAGE_WIDTH).toBe(1920);
    expect(ARENA_IMAGE_HEIGHT).toBe(880);
    expect(ARENA_LOGICAL_WIDTH).toBe(960);
    expect(ARENA_LOGICAL_HEIGHT).toBe(440);
    expect(ARENA_TILE_SIZE).toBe(64);

    expect(ARENA_GRID_RECT.width).toBe(12 * 64);
    expect(ARENA_GRID_RECT.height).toBe(5 * 64);

    expect(ARENA_GRID_INSET_PCT.left).toBeCloseTo(10, 6);
    expect(ARENA_GRID_INSET_PCT.width).toBeCloseTo(80, 6);
    expect(ARENA_GRID_INSET_PCT.top).toBeCloseTo((58 / 440) * 100, 6);
    expect(ARENA_GRID_INSET_PCT.height).toBeCloseTo((320 / 440) * 100, 6);
  });

  it("roundtrips gridToLogicalPx and logicalPxToGrid cleanly", () => {
    const samples = [
      { gx: 0, gy: 0 },
      { gx: 4.5, gy: 2.5 },
      { gx: 11.75, gy: 4.25 },
    ];
    for (const s of samples) {
      const px = gridToLogicalPx(s.gx, s.gy);
      const back = logicalPxToGrid(px.x, px.y);
      expect(back.gx).toBeCloseTo(s.gx, 8);
      expect(back.gy).toBeCloseTo(s.gy, 8);
    }
  });

  it("aligns tile rects, ally/enemy cells, and unit foot offsets inside tiles", () => {
    const topLeftTile = getTileLogicalRect(0, 0);
    expect(topLeftTile).toEqual({
      x: ARENA_GRID_RECT.x,
      y: ARENA_GRID_RECT.y,
      width: ARENA_TILE_SIZE,
      height: ARENA_TILE_SIZE,
    });

    const bottomRightTile = getTileLogicalRect(ARENA_COLS - 1, ARENA_ROWS - 1);
    expect(bottomRightTile.x + bottomRightTile.width).toBe(
      ARENA_GRID_RECT.x + ARENA_GRID_RECT.width,
    );
    expect(bottomRightTile.y + bottomRightTile.height).toBe(
      ARENA_GRID_RECT.y + ARENA_GRID_RECT.height,
    );

    const allyOrigin = allyCellToLogicalCenter(1, 1);
    expect(allyOrigin.x).toBe(ARENA_GRID_RECT.x + 32);
    expect(allyOrigin.y).toBe(ARENA_GRID_RECT.y + 32);

    const enemyFront = enemyCellToLogicalCenter(5, 1);
    expect(enemyFront.x).toBe(ARENA_GRID_RECT.x + 7.5 * ARENA_TILE_SIZE);
    expect(enemyFront.y).toBe(ARENA_GRID_RECT.y + 32);

    const foot = getUnitFootLogicalPx(2.5, 3.5);
    expect(foot.x).toBe(ARENA_GRID_RECT.x + 2.5 * ARENA_TILE_SIZE);
    expect(foot.y).toBe(ARENA_GRID_RECT.y + 3.5 * ARENA_TILE_SIZE + UNIT_FOOT_OFFSET_Y);
  });

  it("computes unified 2.5D standing unit scale, head-top, chest height, and tile foot %", () => {
    expect(TILE_FOOT_BOTTOM_PCT).toBeCloseTo(
      ((ARENA_TILE_SIZE / 2 - UNIT_FOOT_OFFSET_Y) / ARENA_TILE_SIZE) * 100,
      6,
    );
    expect(getUnitStarScale(1)).toBeLessThan(getUnitStarScale(2));
    expect(getUnitStarScale(2)).toBeLessThan(getUnitStarScale(3));

    const size1 = getUnitDrawLogicalSize({ star: 1 });
    const size3 = getUnitDrawLogicalSize({ star: 3 });
    const boss1 = getUnitDrawLogicalSize({ star: 1, isBoss: true });

    expect(size1).toBe(Math.round(UNIT_BASE_DRAW_SIZE * getUnitStarScale(1)));
    expect(size3).toBeGreaterThan(size1);
    expect(boss1).toBe(Math.round(BOSS_BASE_DRAW_SIZE * getUnitStarScale(1)));

    const footY = 250;
    const headTopY = getUnitHeadTopLogicalY(footY, size1);
    const chestY = getUnitChestLogicalY(footY, size1);
    expect(headTopY).toBeCloseTo(footY - size1 * UNIT_VISIBLE_TOP_RATIO, 6);
    expect(chestY).toBeCloseTo(footY - size1 * UNIT_CHEST_HEIGHT_RATIO, 6);
    expect(headTopY).toBeLessThan(chestY);
    expect(chestY).toBeLessThan(footY);
  });
});
