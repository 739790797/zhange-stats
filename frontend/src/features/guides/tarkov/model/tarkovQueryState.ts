/** 列表页 page / pageSize 从 URL 读取。 */

export function readPositiveInt(raw: string | null | undefined, fallback: number): number {
  const n = Number(raw || "");
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** 将页码夹紧到 [1, lastPage]；空结果（total=0）返回 1。 */
export function clampPageNumber(page: number, total: number, pageSize: number): number {
  const safeSize = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : 1;
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  const last = safeTotal > 0 ? Math.max(1, Math.ceil(safeTotal / safeSize)) : 1;
  const safePage = Number.isInteger(page) && page > 0 ? page : 1;
  return Math.min(safePage, last);
}

/** 商人搜索词长度上限，与后端 `GET /guides/tarkov/traders/{slug}?q=` 契约对齐。 */
export const TARKOV_TRADER_SEARCH_MAX_LENGTH = 80;

export type TraderSearchValidation = {
  trimmed: string;
  length: number;
  tooLong: boolean;
};

/**
 * 校验商人搜索词长度（按 Unicode 码点计数，与 Python `len()` / FastAPI `max_length=80` 一致）。
 * 不做静默截断，保留完整值供调用方提示与编辑。
 */
export function validateTraderSearchQuery(raw: string | null | undefined): TraderSearchValidation {
  const trimmed = (raw || "").trim();
  const length = Array.from(trimmed).length;
  return {
    trimmed,
    length,
    tooLong: length > TARKOV_TRADER_SEARCH_MAX_LENGTH,
  };
}

export function readAllowedInt(
  raw: string | null | undefined,
  fallback: number,
  allowed: number[],
): number {
  const n = Number(raw || "");
  return allowed.includes(n) ? n : fallback;
}

export type CatalogSortOrder = "ascend" | "descend";

export function readCatalogSort(
  sort: string | null | undefined,
  dir: string | null | undefined,
  allowed: string[],
): { key: string; order: CatalogSortOrder } | null {
  const key = (sort || "").trim();
  if (!allowed.includes(key)) return null;
  if (dir === "asc" || dir === "ascend") return { key, order: "ascend" };
  if (dir === "desc" || dir === "descend") return { key, order: "descend" };
  return null;
}

export function catalogSortQuery(
  key: string,
  order: CatalogSortOrder,
): { sort: string; dir: "asc" | "desc" } {
  return { sort: key, dir: order === "ascend" ? "asc" : "desc" };
}

export function readRigKindFilter(raw: string | null | undefined): "all" | "plain" | "armored" {
  const kind = (raw || "").trim();
  if (kind === "plain" || kind === "armored") return kind;
  return "all";
}
