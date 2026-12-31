/** 散落物按物品手册分类归组：3 级地图钥匙归并回机械/电子钥匙，赛季文件细化到每份具体物品。 */

import { escapeHtml } from "@/shared/lib/escapeHtml";
import {
  handbookCategoryIconUrl,
  inventoryThumbUrl,
  transparentThumbUrl,
} from "./tarkovItemImages";
import { TARKOV_HANDBOOK_ROOTS } from "./tarkovItemTypes";
import { tarkovLooseLootIconUrl, uniqueKinds, type TarkovMapKindFlags } from "./tarkovMapMarkers";

export const LOOT_LOOSE_OTHER_KIND = "5b47574386f77428ca22b2f4";
export const LOOT_LOOSE_SEASON_DOCS_KIND = "6a35427afc3f27b15905a876";
export const LOOT_LOOSE_MECHANICAL_KEYS_KIND = "5c518ec986f7743b68682ce2";
export const LOOT_LOOSE_ELECTRONIC_KEYS_KIND = "5c518ed586f774119a772aee";
export const LOOT_LOOSE_SEASON_DOC_PREFIX = "doc:";

const LOOT_LOOSE_KEY_GROUP_SET = new Set<string>([
  LOOT_LOOSE_MECHANICAL_KEYS_KIND,
  LOOT_LOOSE_ELECTRONIC_KEYS_KIND,
]);

const BSG_NEW_TAG_RE = /\s*\[!\]\s*/g;
const HEX_CATEGORY_ID_RE = /^[a-f0-9]{24}$/i;
const SEASON_NUM_RE = /第\s*(\d+)\s*赛季|season\s*(\d+)/i;

export function lootLooseSeasonDocKind(itemId: string | null | undefined): string {
  const id = String(itemId || "").trim();
  return id ? `${LOOT_LOOSE_SEASON_DOC_PREFIX}${id}` : LOOT_LOOSE_SEASON_DOCS_KIND;
}

export function isLootLooseSeasonDocKind(kind: string | null | undefined): boolean {
  const key = String(kind || "").trim();
  return (
    key.startsWith(LOOT_LOOSE_SEASON_DOC_PREFIX) && key.length > LOOT_LOOSE_SEASON_DOC_PREFIX.length
  );
}

export function lootLooseSeasonDocItemId(kind: string | null | undefined): string {
  const key = String(kind || "").trim();
  return isLootLooseSeasonDocKind(key) ? key.slice(LOOT_LOOSE_SEASON_DOC_PREFIX.length) : "";
}

/** 侧栏子项顺序，对齐 tarkov.dev zh Loose Loot 常见手册类；赛季文件置顶便于追踪，上游新类自动追加在后。 */
export const LOOT_LOOSE_KIND_ORDER = [
  LOOT_LOOSE_SEASON_DOCS_KIND, // 赛季文件（Battle Pass 文件）
  "5b47574386f77428ca22b2f1", // 贵重物品
  "5b5f6fa186f77409407a7eb7", // 容器
  "5b47574386f77428ca22b341", // 情报物品
  LOOT_LOOSE_ELECTRONIC_KEYS_KIND, // 电子钥匙
  "5b47574386f77428ca22b2ef", // 电子产品
  "5b47574386f77428ca22b2ed", // 能源物品
  "5b47574386f77428ca22b33a", // 注射器
  "5b47574386f77428ca22b335", // 饮品
  LOOT_LOOSE_OTHER_KIND, // 其他
  "5b47574386f77428ca22b2f2", // 易燃物品
  LOOT_LOOSE_MECHANICAL_KEYS_KIND, // 机械钥匙
  "5b47574386f77428ca22b345", // 特殊装备
] as const;

const LOOT_LOOSE_LABEL_OVERRIDES: Record<string, string> = {
  [LOOT_LOOSE_SEASON_DOCS_KIND]: "赛季文件",
};

export type TarkovMapLootLooseCategoryLike = {
  id?: string | null;
  name?: string | null;
  parent_id?: string | null;
  normalized_name?: string | null;
  icon_link?: string | null;
};

export type TarkovLootLooseCategoryMeta = {
  id: string;
  name: string;
  parentId: string;
  normalizedName: string;
  iconLink: string;
  depth: number;
};

export type TarkovLootLooseCategoryIndex = {
  byId: ReadonlyMap<string, TarkovLootLooseCategoryMeta>;
};

const HANDBOOK_LABEL_BY_ID: Record<string, string> = {};
const HANDBOOK_CHILD_IDS = new Set<string>();
const HANDBOOK_ROOT_IDS = new Set<string>();

for (const root of TARKOV_HANDBOOK_ROOTS) {
  HANDBOOK_LABEL_BY_ID[root.id] = root.label;
  HANDBOOK_ROOT_IDS.add(root.id);
  for (const child of root.children) {
    HANDBOOK_LABEL_BY_ID[child.id] = child.label;
    HANDBOOK_CHILD_IDS.add(child.id);
    const stack = [...(child.children || [])];
    while (stack.length) {
      const node = stack.pop();
      if (!node) continue;
      HANDBOOK_LABEL_BY_ID[node.id] = node.label;
      stack.push(...(node.children || []));
    }
  }
}

function cleanCategoryLabel(raw: string | null | undefined): string {
  return String(raw || "")
    .replace(BSG_NEW_TAG_RE, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * 构建动态散落物手册分类索引（后端 `loot_loose_categories` 为主，本地静态手册树仅作深度/译名兜底）。
 * 保留父链元数据用于将 3 级地图钥匙归并回「机械钥匙 / 电子钥匙」，
 * 同时零改代码自动识别赛季文件与未来新增上游分类。
 */
export function buildLootLooseCategoryIndex(
  categories?: readonly TarkovMapLootLooseCategoryLike[] | null,
): TarkovLootLooseCategoryIndex {
  const rawById = new Map<
    string,
    { id: string; name: string; parentId: string; normalizedName: string; iconLink: string }
  >();
  for (const row of categories || []) {
    const id = String(row?.id || "").trim();
    if (!id) continue;
    rawById.set(id, {
      id,
      name: cleanCategoryLabel(row?.name),
      parentId: String(row?.parent_id || "").trim(),
      normalizedName: String(row?.normalized_name || "").trim(),
      iconLink: String(row?.icon_link || "").trim(),
    });
  }

  const depthCache = new Map<string, number>();
  const resolveDepth = (id: string, visiting = new Set<string>()): number => {
    const cached = depthCache.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 1;
    visiting.add(id);
    const entry = rawById.get(id);
    let depth: number;
    if (entry) {
      if (!entry.parentId) {
        depth = 1;
      } else if (rawById.has(entry.parentId)) {
        depth = resolveDepth(entry.parentId, visiting) + 1;
      } else if (HANDBOOK_ROOT_IDS.has(entry.parentId)) {
        depth = 2;
      } else if (HANDBOOK_CHILD_IDS.has(entry.parentId)) {
        depth = 3;
      } else {
        depth = 2;
      }
    } else if (HANDBOOK_ROOT_IDS.has(id)) {
      depth = 1;
    } else if (HANDBOOK_CHILD_IDS.has(id)) {
      depth = 2;
    } else {
      depth = 1;
    }
    depthCache.set(id, depth);
    return depth;
  };

  const byId = new Map<string, TarkovLootLooseCategoryMeta>();
  for (const [id, entry] of rawById) {
    byId.set(id, {
      ...entry,
      depth: resolveDepth(id),
    });
  }
  return { byId };
}

export type TarkovLootLooseSeasonDocMeta = {
  kind: string;
  itemId: string;
  name: string;
  shortName: string;
  iconUrl: string;
  fallbackIconUrls: string[];
};

export type TarkovLootLooseSeasonDocIndex = ReadonlyMap<string, TarkovLootLooseSeasonDocMeta>;

function seasonDocIconSources(
  iconLink?: string | null,
  itemId?: string | null,
): { iconUrl: string; fallbackIconUrls: string[] } {
  const generic = tarkovLooseLootIconUrl();
  const candidates = [
    transparentThumbUrl(iconLink, itemId),
    inventoryThumbUrl(iconLink, itemId),
    generic,
  ].filter((url, idx, arr): url is string => Boolean(url) && arr.indexOf(url) === idx);
  return {
    iconUrl: candidates[0] || generic,
    fallbackIconUrls: candidates.slice(1),
  };
}

/** 沿 categoryIndex 父链将 3 级地图钥匙归并回机械/电子钥匙，赛季文件子类归一至赛季文件大类。 */
export function resolveLootLooseCategoryId(
  rawKind: string,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): string {
  const key = (rawKind || "").trim();
  if (!key) return LOOT_LOOSE_OTHER_KIND;
  if (LOOT_LOOSE_KEY_GROUP_SET.has(key) || key === LOOT_LOOSE_SEASON_DOCS_KIND) {
    return key;
  }
  if (!categoryIndex?.byId.size) return key;
  const visited = new Set<string>([key]);
  let cur = categoryIndex.byId.get(key)?.parentId || "";
  while (cur && !visited.has(cur)) {
    if (LOOT_LOOSE_KEY_GROUP_SET.has(cur) || cur === LOOT_LOOSE_SEASON_DOCS_KIND) {
      return cur;
    }
    visited.add(cur);
    cur = categoryIndex.byId.get(cur)?.parentId || "";
  }
  return key;
}

/** tarkov.dev map 图层用 handbookCategories.imageLink，具体赛季文件优先透明底图，缺图兜底本地 loose_loot.png。 */
export function tarkovLooseLootKindIconUrl(
  kind: string,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
  seasonDocs?: TarkovLootLooseSeasonDocIndex | null,
): string {
  const key = (kind || "").trim();
  if (isLootLooseSeasonDocKind(key)) {
    const docMeta = seasonDocs?.get(key);
    if (docMeta?.iconUrl) return docMeta.iconUrl;
    const itemId = lootLooseSeasonDocItemId(key);
    const thumb = transparentThumbUrl("", itemId) || inventoryThumbUrl("", itemId);
    if (thumb) return thumb;
    return tarkovLooseLootKindIconUrl(LOOT_LOOSE_SEASON_DOCS_KIND, categoryIndex);
  }
  const dynamicIcon = categoryIndex?.byId.get(key)?.iconLink;
  if (dynamicIcon) return dynamicIcon;
  return handbookCategoryIconUrl(key) || tarkovLooseLootIconUrl();
}

export type TarkovMapLootLooseItemLike = {
  id?: string | null;
  name?: string | null;
  short_name?: string | null;
  icon_link?: string | null;
  handbook_ids?: readonly string[] | null;
  types?: readonly string[] | null;
  count?: number | null;
};

export type TarkovLootLooseTooltipClasses = {
  tip: string;
  icon: string;
  item?: string;
  count?: string;
  card?: string;
  cardIcon?: string;
  cardBody?: string;
  cardName?: string;
  cardMeta?: string;
  grid?: string;
  footer?: string;
  moreBtn?: string;
  preview?: string;
  single?: string;
  singleIcon?: string;
  singleBody?: string;
  singleName?: string;
  singleMeta?: string;
  section?: string;
  sectionTitle?: string;
  sectionGrid?: string;
  matchedItem?: string;
};

/** 单次渲染散落物图标上限，避免百件点位 hover 瞬间发起上百张图片请求。 */
export const LOOT_LOOSE_PAGE_SIZE = 24;

export const TARKOV_LOOT_ITEM_ATTR = "data-tarkov-loot-item";
export const TARKOV_LOOT_TYPES_ATTR = "data-tarkov-loot-types";
export const TARKOV_LOOT_HANDBOOK_ATTR = "data-tarkov-loot-handbook";
export const TARKOV_LOOT_MORE_ATTR = "data-tarkov-loot-more";

export function lootItemFromChip(el: {
  getAttribute(name: string): string | null;
}): { id: string; types: string[]; handbookIds: string[] } | null {
  const id = (el.getAttribute(TARKOV_LOOT_ITEM_ATTR) || "").trim();
  if (!id) return null;
  const types = (el.getAttribute(TARKOV_LOOT_TYPES_ATTR) || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const handbookIds = (el.getAttribute(TARKOV_LOOT_HANDBOOK_ATTR) || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return { id, types, handbookIds };
}

export type TarkovMapLootLooseLike = {
  items?: readonly TarkovMapLootLooseItemLike[] | null;
};

export function lootLooseKindLabel(
  kind: string,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
  seasonDocs?: TarkovLootLooseSeasonDocIndex | null,
): string {
  const key = (kind || "").trim();
  if (!key || key === LOOT_LOOSE_OTHER_KIND) return "其他";
  if (isLootLooseSeasonDocKind(key)) {
    const docMeta = seasonDocs?.get(key);
    if (docMeta?.name) return docMeta.name;
    if (docMeta?.shortName) return docMeta.shortName;
    return LOOT_LOOSE_LABEL_OVERRIDES[LOOT_LOOSE_SEASON_DOCS_KIND] || "赛季文件";
  }
  if (Object.prototype.hasOwnProperty.call(LOOT_LOOSE_LABEL_OVERRIDES, key)) {
    return LOOT_LOOSE_LABEL_OVERRIDES[key];
  }
  const dynamic = categoryIndex?.byId.get(key);
  if (dynamic?.name) return dynamic.name;
  if (Object.prototype.hasOwnProperty.call(HANDBOOK_LABEL_BY_ID, key)) {
    return HANDBOOK_LABEL_BY_ID[key];
  }
  if (dynamic?.normalizedName) return dynamic.normalizedName;
  if (HEX_CATEGORY_ID_RE.test(key)) return `未分类 (${key.slice(0, 6)})`;
  return "其他";
}

/**
 * 提取物品的散落物大类 ID（用于标点图标归类与钥匙归并）：
 * - 按 `handbook_ids[0]`（兼容根类在前 fixture），沿 `categoryIndex` 父链将 3 级地图钥匙统一归并到「机械钥匙 / 电子钥匙」；
 * - 赛季文件归入 `LOOT_LOOSE_SEASON_DOCS_KIND`。
 */
export function lootLooseBroadCategoryFromItem(
  item: TarkovMapLootLooseItemLike,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): string {
  const ids = (item.handbook_ids || []).map((raw) => String(raw || "").trim()).filter(Boolean);
  if (!ids.length) return LOOT_LOOSE_OTHER_KIND;
  let rawKind = ids[0]!;
  if (ids.length > 1) {
    const second = ids[1]!;
    const secondMeta = categoryIndex?.byId.get(second);
    if (secondMeta?.parentId === rawKind) {
      rawKind = second;
    } else if (
      !categoryIndex?.byId.size &&
      HANDBOOK_ROOT_IDS.has(rawKind) &&
      HANDBOOK_CHILD_IDS.has(second)
    ) {
      rawKind = second;
    }
  }
  const resolved = resolveLootLooseCategoryId(rawKind, categoryIndex);
  if (LOOT_LOOSE_KEY_GROUP_SET.has(resolved) || resolved === LOOT_LOOSE_SEASON_DOCS_KIND) {
    return resolved;
  }
  // 缺少 categoryIndex 时，若 handbook_ids 自带父级钥匙/赛季文件 ID 也直接归并
  if (ids.includes(LOOT_LOOSE_SEASON_DOCS_KIND)) return LOOT_LOOSE_SEASON_DOCS_KIND;
  if (ids.includes(LOOT_LOOSE_MECHANICAL_KEYS_KIND)) return LOOT_LOOSE_MECHANICAL_KEYS_KIND;
  if (ids.includes(LOOT_LOOSE_ELECTRONIC_KEYS_KIND)) return LOOT_LOOSE_ELECTRONIC_KEYS_KIND;
  return resolved;
}

/**
 * 提取物品的细粒度筛选键：
 * - 3 级地图钥匙统一归并回「机械钥匙 / 电子钥匙」；
 * - 赛季文件细化到每份具体物品 `doc:<itemId>`（缺失 id 回退 `LOOT_LOOSE_SEASON_DOCS_KIND`）。
 */
export function lootLooseKindFromItem(
  item: TarkovMapLootLooseItemLike,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): string {
  const broad = lootLooseBroadCategoryFromItem(item, categoryIndex);
  if (broad === LOOT_LOOSE_SEASON_DOCS_KIND) {
    return lootLooseSeasonDocKind(item.id);
  }
  return broad;
}

/** 收集当前地图 `loot_loose` 中实际出现的所有赛季文件元数据，供侧栏分组与排序展示。 */
export function buildLootLooseSeasonDocIndex(
  rows: ReadonlyArray<TarkovMapLootLooseLike>,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): TarkovLootLooseSeasonDocIndex {
  const map = new Map<string, TarkovLootLooseSeasonDocMeta>();
  for (const row of rows) {
    for (const item of row.items || []) {
      if (lootLooseBroadCategoryFromItem(item, categoryIndex) !== LOOT_LOOSE_SEASON_DOCS_KIND) {
        continue;
      }
      const itemId = String(item.id || "").trim();
      if (!itemId) continue;
      const kind = lootLooseSeasonDocKind(itemId);
      const name = String(item.name || "").trim();
      const shortName = String(item.short_name || "").trim();
      const iconLink = String(item.icon_link || "").trim();
      const existing = map.get(kind);
      if (existing) {
        const mergedName = existing.name || name;
        const mergedShort = existing.shortName || shortName;
        const sources = iconLink
          ? seasonDocIconSources(iconLink, itemId)
          : { iconUrl: existing.iconUrl, fallbackIconUrls: existing.fallbackIconUrls };
        map.set(kind, {
          kind,
          itemId,
          name: mergedName,
          shortName: mergedShort,
          iconUrl: sources.iconUrl,
          fallbackIconUrls: sources.fallbackIconUrls,
        });
        continue;
      }
      const sources = seasonDocIconSources(iconLink, itemId);
      map.set(kind, {
        kind,
        itemId,
        name: name || shortName || `赛季文件 (${itemId.slice(0, 6)})`,
        shortName,
        iconUrl: sources.iconUrl,
        fallbackIconUrls: sources.fallbackIconUrls,
      });
    }
  }
  return map;
}

function extractSeasonNumber(label: string): number {
  const m = SEASON_NUM_RE.exec(label);
  const raw = m?.[1] || m?.[2];
  if (!raw) return Number.POSITIVE_INFINITY;
  const num = Number.parseInt(raw, 10);
  return Number.isFinite(num) ? num : Number.POSITIVE_INFINITY;
}

function compareSeasonDocEntries(
  a: { kind: string; label: string },
  b: { kind: string; label: string },
): number {
  const sa = extractSeasonNumber(a.label);
  const sb = extractSeasonNumber(b.label);
  if (sa !== sb) return sa - sb;
  const cmp = a.label.localeCompare(b.label, "zh-CN", { numeric: true });
  if (cmp !== 0) return cmp;
  return a.kind.localeCompare(b.kind);
}

export function lootLooseKindsOfRow(
  row: TarkovMapLootLooseLike,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): string[] {
  const seen = new Set<string>();
  for (const item of row.items || []) {
    seen.add(lootLooseKindFromItem(item, categoryIndex));
  }
  if (!seen.size) seen.add(LOOT_LOOSE_OTHER_KIND);
  return [...seen];
}

export function lootLooseKindsPresent(
  rows: ReadonlyArray<TarkovMapLootLooseLike>,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): string[] {
  const seasonDocs = buildLootLooseSeasonDocIndex(rows, categoryIndex);
  const all = new Set<string>();
  const seasonDocKinds: string[] = [];
  const otherKinds: string[] = [];
  for (const row of rows) {
    for (const kind of lootLooseKindsOfRow(row, categoryIndex)) {
      if (all.has(kind)) continue;
      all.add(kind);
      if (isLootLooseSeasonDocKind(kind)) seasonDocKinds.push(kind);
      else otherKinds.push(kind);
    }
  }
  seasonDocKinds.sort((a, b) =>
    compareSeasonDocEntries(
      { kind: a, label: lootLooseKindLabel(a, categoryIndex, seasonDocs) },
      { kind: b, label: lootLooseKindLabel(b, categoryIndex, seasonDocs) },
    ),
  );
  const orderedOthers = uniqueKinds(otherKinds, LOOT_LOOSE_KIND_ORDER);
  if (!seasonDocKinds.length) return orderedOthers;
  return [...seasonDocKinds, ...orderedOthers];
}

export type TarkovLootLooseFilterLeaf = {
  type: "leaf";
  kind: string;
  label: string;
  iconUrl: string;
  fallbackIconUrls?: string[];
  isItemArt?: boolean;
};

export type TarkovLootLooseFilterGroupChild = {
  kind: string;
  label: string;
  iconUrl: string;
  fallbackIconUrls?: string[];
  isItemArt?: boolean;
};

export type TarkovLootLooseFilterGroup = {
  type: "group";
  groupId: string;
  label: string;
  iconUrl: string;
  children: TarkovLootLooseFilterGroupChild[];
};

export type TarkovLootLooseFilterNode = TarkovLootLooseFilterLeaf | TarkovLootLooseFilterGroup;

/**
 * 构建散落物侧栏筛选树：
 * - 赛季文件置顶为可折叠父分组，子项按当前地图实际刷出的每份具体文件动态生成；
 * - 机械钥匙 / 电子钥匙（含 3 级地图钥匙归并结果）与其他类别作为普通单层 `leaf` 节点平铺呈现。
 */
export function buildLootLooseFilterTree(
  kinds: readonly string[],
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
  seasonDocs?: TarkovLootLooseSeasonDocIndex | null,
): TarkovLootLooseFilterNode[] {
  if (!kinds.length) return [];
  const seasonDocKindSet = new Set<string>();
  let hasGenericSeasonDoc = false;
  const leafKindSet = new Set<string>();

  for (const rawKind of kinds) {
    const kind = (rawKind || "").trim();
    if (!kind) continue;
    if (isLootLooseSeasonDocKind(kind)) {
      seasonDocKindSet.add(kind);
      continue;
    }
    const normalized = resolveLootLooseCategoryId(kind, categoryIndex);
    if (normalized === LOOT_LOOSE_SEASON_DOCS_KIND) {
      hasGenericSeasonDoc = true;
      continue;
    }
    leafKindSet.add(normalized);
  }

  const topKeys = new Set<string>(leafKindSet);
  if (seasonDocKindSet.size > 0 || hasGenericSeasonDoc) {
    topKeys.add(LOOT_LOOSE_SEASON_DOCS_KIND);
  }
  const orderedTop = uniqueKinds(topKeys, LOOT_LOOSE_KIND_ORDER);
  const genericIcon = tarkovLooseLootIconUrl();

  const nodes: TarkovLootLooseFilterNode[] = [];
  for (const topId of orderedTop) {
    if (topId === LOOT_LOOSE_SEASON_DOCS_KIND) {
      const groupIcon = tarkovLooseLootKindIconUrl(LOOT_LOOSE_SEASON_DOCS_KIND, categoryIndex);
      if (seasonDocKindSet.size > 0) {
        const children: TarkovLootLooseFilterGroupChild[] = [...seasonDocKindSet]
          .map((docKind) => {
            const meta = seasonDocs?.get(docKind);
            const itemId = meta?.itemId || lootLooseSeasonDocItemId(docKind);
            const sources = meta
              ? { iconUrl: meta.iconUrl, fallbackIconUrls: meta.fallbackIconUrls }
              : seasonDocIconSources("", itemId);
            const label =
              meta?.name ||
              meta?.shortName ||
              (itemId ? `赛季文件 (${itemId.slice(0, 6)})` : "赛季文件");
            return {
              kind: docKind,
              label,
              iconUrl: sources.iconUrl,
              fallbackIconUrls: sources.fallbackIconUrls,
              isItemArt: true,
            };
          })
          .sort(compareSeasonDocEntries);
        if (hasGenericSeasonDoc) {
          children.push({
            kind: LOOT_LOOSE_SEASON_DOCS_KIND,
            label: "其他赛季文件",
            iconUrl: groupIcon,
            fallbackIconUrls: groupIcon !== genericIcon ? [genericIcon] : [],
            isItemArt: false,
          });
        }
        nodes.push({
          type: "group",
          groupId: LOOT_LOOSE_SEASON_DOCS_KIND,
          label: lootLooseKindLabel(LOOT_LOOSE_SEASON_DOCS_KIND, categoryIndex),
          iconUrl: groupIcon,
          children,
        });
        continue;
      }
      nodes.push({
        type: "leaf",
        kind: LOOT_LOOSE_SEASON_DOCS_KIND,
        label: lootLooseKindLabel(LOOT_LOOSE_SEASON_DOCS_KIND, categoryIndex),
        iconUrl: groupIcon,
      });
      continue;
    }
    nodes.push({
      type: "leaf",
      kind: topId,
      label: lootLooseKindLabel(topId, categoryIndex),
      iconUrl: tarkovLooseLootKindIconUrl(topId, categoryIndex),
    });
  }
  return nodes;
}

/**
 * 判断某个细粒度散落物筛选键是否生效，并平滑兼容旧版偏好：
 * - `doc:<itemId>` 未显式记录时，若旧偏好含 `LOOT_LOOSE_SEASON_DOCS_KIND: true` 视为启用；
 * - 机械/电子钥匙未显式记录时，若旧偏好残留所属 3 级地图钥匙 ID 为 `true` 视为启用。
 */
export function isLootLooseKindOn(
  flags: TarkovMapKindFlags,
  kind: string,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): boolean {
  const key = (kind || "").trim();
  if (!key) return false;
  if (Object.prototype.hasOwnProperty.call(flags, key)) {
    return flags[key] === true;
  }
  if (isLootLooseSeasonDocKind(key)) {
    return (
      Object.prototype.hasOwnProperty.call(flags, LOOT_LOOSE_SEASON_DOCS_KIND) &&
      flags[LOOT_LOOSE_SEASON_DOCS_KIND] === true
    );
  }
  if (LOOT_LOOSE_KEY_GROUP_SET.has(key) && categoryIndex?.byId.size) {
    for (const [flagKey, enabled] of Object.entries(flags)) {
      if (enabled !== true || flagKey === key) continue;
      if (resolveLootLooseCategoryId(flagKey, categoryIndex) === key) {
        return true;
      }
    }
  }
  return false;
}

export function allPresentLootLooseKindsOn(
  flags: TarkovMapKindFlags,
  present: readonly string[],
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): boolean {
  if (!present.length) return false;
  return present.every((kind) => isLootLooseKindOn(flags, kind, categoryIndex));
}

export function anyPresentLootLooseKindOn(
  flags: TarkovMapKindFlags,
  present: readonly string[],
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): boolean {
  return present.some((kind) => isLootLooseKindOn(flags, kind, categoryIndex));
}

export function lootLooseFilterParentOn(
  layerOn: boolean,
  present: readonly string[],
  flags: TarkovMapKindFlags,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): boolean {
  if (!present.length) return layerOn;
  return layerOn && allPresentLootLooseKindsOn(flags, present, categoryIndex);
}

/**
 * 更新散落物筛选旗标并完成旧偏好平滑迁移：
 * - 图层原本关闭时勾选某项，仅启用目标项、关闭当前图其他项并清理遗留旧键；
 * - 操作赛季文件子项/分组/全选时，将旧 `LOOT_LOOSE_SEASON_DOCS_KIND: true` 展开迁移为具体 `doc:<itemId>`；
 * - 操作机械/电子钥匙时，清理同组遗留的 3 级地图钥匙 ID，防止旧配置干扰。
 */
export function withLootLooseKindFlags(
  prevFlags: TarkovMapKindFlags,
  targetKinds: readonly string[],
  on: boolean,
  opts?: {
    layerWasOn?: boolean;
    presentKinds?: readonly string[];
    categoryIndex?: TarkovLootLooseCategoryIndex | null;
  },
): TarkovMapKindFlags {
  const targets = targetKinds.map((k) => (k || "").trim()).filter(Boolean);
  if (!targets.length) return prevFlags;
  const targetSet = new Set(targets);
  const presentKinds = opts?.presentKinds ?? [];
  const categoryIndex = opts?.categoryIndex ?? null;
  const next: TarkovMapKindFlags = { ...prevFlags };

  if (on && opts?.layerWasOn === false) {
    for (const pk of presentKinds) {
      if (pk && !targetSet.has(pk)) delete next[pk];
    }
    if (!targetSet.has(LOOT_LOOSE_SEASON_DOCS_KIND)) {
      delete next[LOOT_LOOSE_SEASON_DOCS_KIND];
    }
    if (categoryIndex?.byId.size) {
      for (const flagKey of Object.keys(next)) {
        if (LOOT_LOOSE_KEY_GROUP_SET.has(flagKey)) continue;
        if (LOOT_LOOSE_KEY_GROUP_SET.has(resolveLootLooseCategoryId(flagKey, categoryIndex))) {
          delete next[flagKey];
        }
      }
    }
  } else {
    const touchesSeasonDocs = targets.some(
      (k) => isLootLooseSeasonDocKind(k) || k === LOOT_LOOSE_SEASON_DOCS_KIND,
    );
    const touchesAllPresent =
      presentKinds.length > 0 && presentKinds.every((pk) => targetSet.has(pk));
    if (
      (touchesSeasonDocs || touchesAllPresent) &&
      Object.prototype.hasOwnProperty.call(next, LOOT_LOOSE_SEASON_DOCS_KIND)
    ) {
      if (next[LOOT_LOOSE_SEASON_DOCS_KIND] === true) {
        for (const pk of presentKinds) {
          if (isLootLooseSeasonDocKind(pk) && !Object.prototype.hasOwnProperty.call(next, pk)) {
            next[pk] = true;
          }
        }
      }
      if (!targetSet.has(LOOT_LOOSE_SEASON_DOCS_KIND)) {
        delete next[LOOT_LOOSE_SEASON_DOCS_KIND];
      }
    }
    if (categoryIndex?.byId.size) {
      for (const flagKey of Object.keys(next)) {
        if (LOOT_LOOSE_KEY_GROUP_SET.has(flagKey)) continue;
        const broad = resolveLootLooseCategoryId(flagKey, categoryIndex);
        if (LOOT_LOOSE_KEY_GROUP_SET.has(broad) && targetSet.has(broad)) {
          delete next[flagKey];
        }
      }
    }
  }

  for (const kind of targets) {
    if (on) next[kind] = true;
    else delete next[kind];
  }

  // 散落物默认关闭，完成旧总键迁移后仅保留显式 true 键，避免冗余 false 占满同步配额
  const legacySeasonOn = next[LOOT_LOOSE_SEASON_DOCS_KIND] === true;
  for (const [flagKey, enabled] of Object.entries(next)) {
    if (enabled !== false) continue;
    if (legacySeasonOn && isLootLooseSeasonDocKind(flagKey)) continue;
    if (
      LOOT_LOOSE_KEY_GROUP_SET.has(flagKey) &&
      categoryIndex?.byId.size &&
      Object.entries(next).some(
        ([otherKey, otherEnabled]) =>
          otherEnabled === true &&
          otherKey !== flagKey &&
          resolveLootLooseCategoryId(otherKey, categoryIndex) === flagKey,
      )
    ) {
      continue;
    }
    delete next[flagKey];
  }
  return next;
}

export function lootLooseRowVisible(
  row: TarkovMapLootLooseLike,
  flags: TarkovMapKindFlags,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): boolean {
  return lootLooseKindsOfRow(row, categoryIndex).some((kind) =>
    isLootLooseKindOn(flags, kind, categoryIndex),
  );
}

export type TarkovLootLooseMarkerVisual = {
  iconUrl: string;
  fallbackIconUrls: string[];
  isItemArt: boolean;
};

function lootLooseBroadCategoriesOfRow(
  row: TarkovMapLootLooseLike,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): string[] {
  const seen = new Set<string>();
  for (const item of row.items || []) {
    seen.add(lootLooseBroadCategoryFromItem(item, categoryIndex));
  }
  if (!seen.size) seen.add(LOOT_LOOSE_OTHER_KIND);
  return [...seen];
}

function lootLooseCategoryIconUrl(
  row: TarkovMapLootLooseLike,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): string {
  const categories = lootLooseBroadCategoriesOfRow(row, categoryIndex);
  if (categories.length === 1) return tarkovLooseLootKindIconUrl(categories[0]!, categoryIndex);
  return tarkovLooseLootIconUrl();
}

/**
 * 地图标点图标按大类归一：
 * - 单物品散落点（items.length === 1）：物品真实透明底图 baseImageLink（-base-image.webp），
 *   按自然宽高比缩放到最长边 24px 并加细白描边，失败时回退大类图标 → 通用散落物图标；
 * - 多物品且同属 1 个大类（如纯多份赛季文件、纯机械钥匙、纯电子钥匙）：展示该大类图标；
 * - 多物品跨大类（混刷点）：一律展示通用混刷图标 `loose_loot.png`，
 *   不因当前只勾选了单一子类而覆写成该分类图标，避免把混刷池误导成纯专属点。
 */
export function lootLooseMarkerVisual(
  row: TarkovMapLootLooseLike,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): TarkovLootLooseMarkerVisual {
  const genericIcon = tarkovLooseLootIconUrl();
  const categoryIcon = lootLooseCategoryIconUrl(row, categoryIndex);
  const items = row.items || [];
  if (items.length === 1) {
    const itemArt = transparentThumbUrl(items[0]?.icon_link, items[0]?.id);
    if (itemArt) {
      const fallbacks = [categoryIcon, genericIcon].filter(
        (url, idx, arr) => Boolean(url) && url !== itemArt && arr.indexOf(url) === idx,
      );
      return {
        iconUrl: itemArt,
        fallbackIconUrls: fallbacks,
        isItemArt: true,
      };
    }
  }
  return {
    iconUrl: categoryIcon,
    fallbackIconUrls: categoryIcon !== genericIcon ? [genericIcon] : [],
    isItemArt: false,
  };
}

/** 地图标点主图标 URL（单物品优先物品真实透明图，多物品按大类分类/混刷通用图标）。 */
export function lootLooseMarkerIconUrl(
  row: TarkovMapLootLooseLike,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): string {
  return lootLooseMarkerVisual(row, categoryIndex).iconUrl;
}

/** 混刷点位在气泡中优先展示命中当前已勾选子类的物品（无损保留全部条目，避免被前 24 件折叠）。 */
export function prioritizeLootLooseItems<T extends TarkovMapLootLooseItemLike>(
  items: ReadonlyArray<T>,
  activeFlags?: TarkovMapKindFlags | null,
  categoryIndex?: TarkovLootLooseCategoryIndex | null,
): T[] {
  if (!activeFlags || items.length <= 1) return [...items];
  const matched: T[] = [];
  const rest: T[] = [];
  for (const item of items) {
    const kind = lootLooseKindFromItem(item, categoryIndex);
    if (isLootLooseKindOn(activeFlags, kind, categoryIndex)) matched.push(item);
    else rest.push(item);
  }
  if (!matched.length || !rest.length) return [...items];
  return [...matched, ...rest];
}

function lootLooseItemLabel(item: TarkovMapLootLooseItemLike): string {
  return (item.name || item.short_name || item.id || "").trim();
}

/** 弹窗内物品图标优先透明底图（-base-image.webp），加载失败回退背包缩略图（-icon.webp）。 */
function lootLooseItemPopupIconSources(item: TarkovMapLootLooseItemLike): {
  primary: string;
  fallback: string;
} {
  const transparent = transparentThumbUrl(item.icon_link, item.id);
  const inv = inventoryThumbUrl(item.icon_link, item.id);
  const generic = tarkovLooseLootIconUrl();
  if (transparent) {
    return {
      primary: transparent,
      fallback: inv && inv !== transparent ? inv : generic,
    };
  }
  return {
    primary: inv || generic,
    fallback: inv && inv !== generic ? generic : "",
  };
}

function lootLooseItemTypesAttr(types: readonly string[] | null | undefined): string {
  return (types || [])
    .map((type) => String(type || "").trim())
    .filter(Boolean)
    .join(",");
}

function lootLooseItemChipHtml(
  item: TarkovMapLootLooseItemLike,
  classes: TarkovLootLooseTooltipClasses,
  matched = false,
): string {
  const label = lootLooseItemLabel(item) || "散落物";
  const short = (item.short_name || "").trim();
  const { primary, fallback } = lootLooseItemPopupIconSources(item);
  const alt = escapeHtml(label);
  const count = Number(item.count || 1);
  const id = (item.id || "").trim();
  const types = lootLooseItemTypesAttr(item.types);
  const handbookIds = lootLooseItemTypesAttr(item.handbook_ids);
  const itemClass = [classes.item || "", matched ? classes.matchedItem || "" : ""]
    .filter(Boolean)
    .join(" ");
  const countClass = classes.count || "";
  const cardClass = classes.card || "";
  const cardIconClass = classes.cardIcon || "";
  const cardBodyClass = classes.cardBody || "";
  const cardNameClass = classes.cardName || "";
  const cardMetaClass = classes.cardMeta || "";
  const attrs = id
    ? ` ${TARKOV_LOOT_ITEM_ATTR}="${escapeHtml(id)}" ${TARKOV_LOOT_TYPES_ATTR}="${escapeHtml(types)}" ${TARKOV_LOOT_HANDBOOK_ATTR}="${escapeHtml(handbookIds)}"`
    : "";
  const matchedAttr = matched ? ' data-loot-matched="1"' : "";
  const fallbackAttr = fallback ? ` data-fallback-src="${escapeHtml(fallback)}"` : "";
  const countBadge =
    count > 1 && countClass
      ? `<span class="${countClass}">×${escapeHtml(String(count))}</span>`
      : count > 1
        ? `<span>×${escapeHtml(String(count))}</span>`
        : "";
  const rawMetaBits = [short && short !== label ? short : "", count > 1 ? `×${count}` : ""].filter(
    Boolean,
  );
  const meta = rawMetaBits.length
    ? `<span class="${cardMetaClass}">${rawMetaBits.map(escapeHtml).join(" · ")}</span>`
    : "";
  return `<span class="${itemClass}" data-tarkov-loot-chip="1"${matchedAttr} data-loot-label="${alt}" data-loot-meta="${escapeHtml(rawMetaBits.join(" · "))}" data-loot-src="${escapeHtml(primary)}"${attrs} tabindex="0"><img class="${classes.icon}" src="${escapeHtml(primary)}"${fallbackAttr} alt="${alt}" width="32" height="32" loading="lazy" decoding="async"/>${countBadge}<span class="${cardClass}" role="tooltip"><img class="${cardIconClass}" data-card-src="${escapeHtml(primary)}"${fallbackAttr} alt="" width="48" height="48" loading="lazy" decoding="async"/><span class="${cardBodyClass}"><strong class="${cardNameClass}">${alt}</strong>${meta}</span></span></span>`;
}

function lootLooseSingleRowHtml(
  item: TarkovMapLootLooseItemLike,
  classes: TarkovLootLooseTooltipClasses,
): string {
  const label = lootLooseItemLabel(item) || "散落物";
  const short = (item.short_name || "").trim();
  const count = Number(item.count || 1);
  const id = (item.id || "").trim();
  const types = lootLooseItemTypesAttr(item.types);
  const handbookIds = lootLooseItemTypesAttr(item.handbook_ids);
  const { primary, fallback } = lootLooseItemPopupIconSources(item);
  const fallbackAttr = fallback ? ` data-fallback-src="${escapeHtml(fallback)}"` : "";
  const attrs = id
    ? ` ${TARKOV_LOOT_ITEM_ATTR}="${escapeHtml(id)}" ${TARKOV_LOOT_TYPES_ATTR}="${escapeHtml(types)}" ${TARKOV_LOOT_HANDBOOK_ATTR}="${escapeHtml(handbookIds)}"`
    : "";
  const metaBits = [short && short !== label ? short : "", count > 1 ? `×${count}` : ""].filter(
    Boolean,
  );
  const metaHtml = metaBits.length
    ? `<span class="${classes.singleMeta || classes.cardMeta || ""}">${escapeHtml(metaBits.join(" · "))}</span>`
    : "";
  const singleCls = classes.single || classes.item || "";
  const iconCls = classes.singleIcon || classes.icon;
  const bodyCls = classes.singleBody || classes.cardBody || "";
  const nameCls = classes.singleName || classes.cardName || "";
  return `<span class="${classes.tip}" data-loot-single="1"><span class="${singleCls}"${attrs} tabindex="0"><img class="${iconCls}" src="${escapeHtml(primary)}"${fallbackAttr} alt="${escapeHtml(label)}" width="28" height="28" decoding="async"/><span class="${bodyCls}"><strong class="${nameCls}">${escapeHtml(label)}</strong>${metaHtml}</span></span></span>`;
}

export function tarkovLootLooseTooltipHtml(
  items: ReadonlyArray<TarkovMapLootLooseItemLike>,
  classes: TarkovLootLooseTooltipClasses,
  opts?: {
    limit?: number;
    activeFlags?: TarkovMapKindFlags | null;
    categoryIndex?: TarkovLootLooseCategoryIndex | null;
  },
): string {
  if (!items.length) {
    return lootLooseSingleRowHtml({}, classes);
  }
  if (items.length === 1) {
    return lootLooseSingleRowHtml(items[0]!, classes);
  }

  const limit = opts?.limit ?? LOOT_LOOSE_PAGE_SIZE;
  const activeFlags = opts?.activeFlags;
  const categoryIndex = opts?.categoryIndex;

  let matched: TarkovMapLootLooseItemLike[] = [];
  let rest: TarkovMapLootLooseItemLike[] = [];
  if (activeFlags) {
    for (const item of items) {
      const kind = lootLooseKindFromItem(item, categoryIndex);
      if (isLootLooseKindOn(activeFlags, kind, categoryIndex)) matched.push(item);
      else rest.push(item);
    }
  }
  const hasMixedSplit = matched.length > 0 && rest.length > 0;
  const ordered = hasMixedSplit ? [...matched, ...rest] : [...items];
  const effectiveLimit =
    Number.isFinite(limit) && limit > 0
      ? hasMixedSplit
        ? Math.max(limit, matched.length)
        : limit
      : ordered.length;
  const shown = ordered.slice(0, effectiveLimit);
  const remaining = ordered.length - shown.length;
  const scrollable = ordered.length > 16;
  const footerClass = classes.footer || "";
  const moreBtnClass = classes.moreBtn || "";
  const previewClass = classes.preview || "";
  const footerHtml =
    remaining > 0
      ? `<span class="${footerClass}"><span>已显示 ${shown.length}/${ordered.length} 件</span><button type="button" class="${moreBtnClass}" ${TARKOV_LOOT_MORE_ATTR}="next">展开 +${Math.min(remaining, LOOT_LOOSE_PAGE_SIZE)}</button><button type="button" class="${moreBtnClass}" ${TARKOV_LOOT_MORE_ATTR}="all">全部 (${ordered.length})</button></span>`
      : ordered.length > LOOT_LOOSE_PAGE_SIZE
        ? `<span class="${footerClass}"><span>共 ${ordered.length} 件</span></span>`
        : "";
  const previewHtml =
    scrollable && previewClass
      ? `<span class="${previewClass}" data-tarkov-loot-preview="1">悬停或点击图标查看详情</span>`
      : "";
  const gridClass = classes.grid || "";

  let bodyHtml: string;
  if (hasMixedSplit) {
    const shownMatched = shown.slice(0, matched.length);
    const shownRest = shown.slice(matched.length);
    const secCls = classes.section || "";
    const titleCls = classes.sectionTitle || "";
    const secGridCls = classes.sectionGrid || "";
    const matchedHtml = `<span class="${secCls}" data-loot-section="matched"><span class="${titleCls}">命中当前筛选（${matched.length}）</span><span class="${secGridCls}">${shownMatched.map((item) => lootLooseItemChipHtml(item, classes, true)).join("")}</span></span>`;
    const restHtml = shownRest.length
      ? `<span class="${secCls}" data-loot-section="rest"><span class="${titleCls}">同点位其他混刷物品（${rest.length}）</span><span class="${secGridCls}">${shownRest.map((item) => lootLooseItemChipHtml(item, classes, false)).join("")}</span></span>`
      : `<span class="${secCls}" data-loot-section="rest"><span class="${titleCls}">同点位其他混刷物品（${rest.length}，点展开查看）</span></span>`;
    bodyHtml = `${matchedHtml}${restHtml}`;
  } else {
    bodyHtml = shown.map((item) => lootLooseItemChipHtml(item, classes, false)).join("");
  }

  if (scrollable && gridClass) {
    return `<span class="${classes.tip}" data-loot-scrollable="1"${hasMixedSplit ? ' data-loot-mixed="1"' : ""}><span class="${gridClass}">${bodyHtml}</span>${footerHtml}${previewHtml}</span>`;
  }
  return `<span class="${classes.tip}"${hasMixedSplit ? ' data-loot-mixed="1"' : ""}>${bodyHtml}${footerHtml}</span>`;
}
