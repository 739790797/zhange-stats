export type AutochessDragPayload =
  | { kind: "board_unit"; uid: string; unitId: string }
  | { kind: "bench_unit"; uid: string; unitId: string }
  | { kind: "equip"; bagIndex: number; token: string }
  | { kind: "shard"; shardIndex: number; unitId: string }
  | { kind: "item"; ownedUid: string; itemId: string };

export const DRAG_MIME_TYPE = "application/x-zhange-autochess";

export function encodeDragPayload(payload: AutochessDragPayload): string {
  return JSON.stringify(payload);
}

export function decodeDragPayload(raw: string): AutochessDragPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as AutochessDragPayload;
    if (parsed && typeof parsed === "object" && typeof parsed.kind === "string") {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

let cachedBlankDragImg: HTMLCanvasElement | null = null;

export function hideNativeDragGhost(dataTransfer: DataTransfer | null | undefined): void {
  if (!dataTransfer || typeof document === "undefined") return;
  if (!cachedBlankDragImg) {
    const c = document.createElement("canvas");
    c.width = 1;
    c.height = 1;
    cachedBlankDragImg = c;
  }
  if (typeof dataTransfer.setDragImage === "function") {
    dataTransfer.setDragImage(cachedBlankDragImg, 0, 0);
  }
}
