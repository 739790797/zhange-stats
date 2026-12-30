export type TarkovGuideItemRef = {
  id: string;
  name?: string;
  short_name?: string;
  icon_link?: string;
  types?: string[] | null;
  count?: number;
  found_in_raid?: boolean;
  flea_price?: number | null;
  badge?: string;
  tool?: boolean;
  functional?: boolean;
  min_level?: number | null;
  base_id?: string;
};

export function guideItemReqCount(raw: unknown): number {
  if (raw == null || raw === "" || typeof raw === "boolean") return 1;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return 1;
  return value;
}

export function guideItemFleaCost(items: TarkovGuideItemRef[] | undefined): number | null {
  if (!items?.length) return 0;
  let sum = 0;
  for (const item of items) {
    if (item.tool) continue;
    const count = guideItemReqCount(item.count);
    if (count === 0) continue;
    const price = item.flea_price;
    if (price == null || !Number.isFinite(price) || price <= 0) return null;
    sum += price * count;
  }
  return sum;
}
