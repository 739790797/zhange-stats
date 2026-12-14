import { BOARD_HEIGHT, BOARD_WIDTH } from "@/features/autochess/engine/combat";

export const ARENA_IMAGE_WIDTH = 1920;
export const ARENA_IMAGE_HEIGHT = 880;
export const ARENA_LOGICAL_WIDTH = 960;
export const ARENA_LOGICAL_HEIGHT = 440;

export const ARENA_COLS = BOARD_WIDTH; // 12
export const ARENA_ROWS = BOARD_HEIGHT; // 5
export const ARENA_TILE_SIZE = 64;

export const ARENA_GRID_RECT = {
  x: 96,
  y: 58,
  width: ARENA_COLS * ARENA_TILE_SIZE, // 768
  height: ARENA_ROWS * ARENA_TILE_SIZE, // 320
} as const;

/** Percentage inset matching ARENA_GRID_RECT inside a 960x440 container (no layout shift across Prep/Battle). */
export const ARENA_GRID_INSET_PCT = {
  left: (ARENA_GRID_RECT.x / ARENA_LOGICAL_WIDTH) * 100, // 10%
  top: (ARENA_GRID_RECT.y / ARENA_LOGICAL_HEIGHT) * 100, // 13.1818%
  width: (ARENA_GRID_RECT.width / ARENA_LOGICAL_WIDTH) * 100, // 80%
  height: (ARENA_GRID_RECT.height / ARENA_LOGICAL_HEIGHT) * 100, // 72.7273%
} as const;

/** Unit feet sit in the lower third of each tile so standing sprites overhang upward into the row behind. */
export const UNIT_FOOT_OFFSET_Y = 21;

export const UNIT_BASE_DRAW_SIZE = 100;
export const BOSS_BASE_DRAW_SIZE = 116;
/** Visible opaque body height above foot anchor inside 108x108 / 128x128 standing sprites. */
export const UNIT_VISIBLE_TOP_RATIO = 0.76;
/** Torso/chest vertical offset above ground foot anchor for projectiles and chest-centered VFX. */
export const UNIT_CHEST_HEIGHT_RATIO = 0.38;

/** Percentage from bottom edge of a 64px square tile to the unit's ground foot anchor. */
export const TILE_FOOT_BOTTOM_PCT =
  ((ARENA_TILE_SIZE / 2 - UNIT_FOOT_OFFSET_Y) / ARENA_TILE_SIZE) * 100;

export function getUnitStarScale(star: number): number {
  if (star >= 3) return 1.12;
  if (star === 2) return 1.03;
  return 0.96;
}

export function getUnitDrawLogicalSize(options: {
  star: number;
  isBoss?: boolean;
  extraScale?: number;
}): number {
  const base = options.isBoss ? BOSS_BASE_DRAW_SIZE : UNIT_BASE_DRAW_SIZE;
  return Math.round(base * getUnitStarScale(options.star) * (options.extraScale ?? 1));
}

export function getUnitHeadTopLogicalY(footY: number, drawSize: number): number {
  return footY - drawSize * UNIT_VISIBLE_TOP_RATIO;
}

export function getUnitChestLogicalY(footY: number, drawSize = UNIT_BASE_DRAW_SIZE): number {
  return footY - drawSize * UNIT_CHEST_HEIGHT_RATIO;
}

export interface LogicalPoint {
  x: number;
  y: number;
}

export interface GridPoint {
  gx: number;
  gy: number;
}

export interface LogicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function gridToLogicalPx(gx: number, gy: number): LogicalPoint {
  return {
    x: ARENA_GRID_RECT.x + gx * ARENA_TILE_SIZE,
    y: ARENA_GRID_RECT.y + gy * ARENA_TILE_SIZE,
  };
}

export function logicalPxToGrid(px: number, py: number): GridPoint {
  return {
    gx: (px - ARENA_GRID_RECT.x) / ARENA_TILE_SIZE,
    gy: (py - ARENA_GRID_RECT.y) / ARENA_TILE_SIZE,
  };
}

export function getTileLogicalRect(colIndex: number, rowIndex: number): LogicalRect {
  return {
    x: ARENA_GRID_RECT.x + colIndex * ARENA_TILE_SIZE,
    y: ARENA_GRID_RECT.y + rowIndex * ARENA_TILE_SIZE,
    width: ARENA_TILE_SIZE,
    height: ARENA_TILE_SIZE,
  };
}

/** Converts ally 1-based board cell (col 1..5, row 1..5) to logical arena center px. */
export function allyCellToLogicalCenter(col: number, row: number): LogicalPoint {
  return gridToLogicalPx(col - 0.5, row - 0.5);
}

/** Converts enemy 1-based local cell (col 1..5 closest=5, row 1..5) to logical arena center px. */
export function enemyCellToLogicalCenter(col: number, row: number): LogicalPoint {
  return gridToLogicalPx(ARENA_COLS - col + 0.5, row - 0.5);
}

/** Ground contact foot point inside a grid cell for pixel sprites whose anchor is [0.5, 0.9]. */
export function getUnitFootLogicalPx(gx: number, gy: number): LogicalPoint {
  const center = gridToLogicalPx(gx, gy);
  return {
    x: center.x,
    y: center.y + UNIT_FOOT_OFFSET_Y,
  };
}
