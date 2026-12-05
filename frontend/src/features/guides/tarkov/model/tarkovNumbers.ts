/**
 * 空值安全的数值解析：拒绝 null、undefined、空串、空白串与布尔值，
 * 避免 `Number(null) === 0` / `Number("") === 0` / `Number(false) === 0` 破坏坐标或兜底链。
 */
export function toFiniteNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function toNonNegativeInt(raw: unknown): number | null {
  const n = toFiniteNumber(raw);
  if (n === null || n < 0) return null;
  return Math.trunc(n);
}
