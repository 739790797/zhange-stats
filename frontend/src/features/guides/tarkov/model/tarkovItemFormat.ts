import { formatCaliberLabel } from "@/features/guides/tarkov/model/tarkovAmmoCategories";
import {
  formatArmorMaterial,
  formatArmorType,
  formatArmorZoneList,
} from "@/features/guides/tarkov/model/tarkovArmorLabels";
import { resolveTraderSlug, traderDisplayName } from "@/features/guides/tarkov/model/tarkovHomeNav";
import {
  handbookHrefFromCategoryId,
  isGenericItemCategoryId,
  itemHrefFromTypes,
} from "@/features/guides/tarkov/model/tarkovItemTypes";
import { formatMoney } from "@/features/guides/tarkov/model/tarkovMoney";
import { toFiniteNumber } from "@/features/guides/tarkov/model/tarkovNumbers";

/** formatMoney 在轻模块 tarkovMoney（钥匙包等外壳常驻代码用）；这里保留再导出。 */
export { formatMoney };

export type CatalogPriceRow = {
  last_low_price?: number | null;
  avg24h_price?: number | null;
  base_price?: number | null;
  width?: number | null;
  height?: number | null;
  properties?: Record<string, unknown> | null;
};

export type CatalogColumnId =
  | "name"
  | "grid"
  | "slots"
  | "weight"
  | "slotRatio"
  | "pricePerSlot"
  | "class"
  | "zones"
  | "durability"
  | "ricochet"
  | "turnPenalty"
  | "blocksHeadset"
  | "blindness"
  | "distance"
  | "fuse"
  | "fragments"
  | "radius"
  | "grenadeType"
  | "energy"
  | "hydration"
  | "useTime"
  | "uses"
  | "ergo"
  | "ergoPenalty"
  | "speedPenalty"
  | "recoil"
  | "loudness"
  | "hp"
  | "slashDamage"
  | "stabDamage"
  | "price";

const DEFAULT_COLUMNS: CatalogColumnId[] = ["name", "grid", "weight", "price"];

/** 对齐 tarkov.dev 各分类 SmallItemTable 列。 */
const COLUMN_PRESETS: Record<string, CatalogColumnId[]> = {
  backpacks: ["name", "grid", "slots", "weight", "slotRatio", "pricePerSlot", "price"],
  containers: ["name", "grid", "slots", "weight", "slotRatio", "pricePerSlot", "price"],
  rigs: ["name", "slots", "weight", "ergoPenalty", "speedPenalty", "turnPenalty", "price"],
  armors: ["name", "class", "weight", "ergoPenalty", "speedPenalty", "turnPenalty", "price"],
  helmets: ["name", "class", "zones", "ricochet", "turnPenalty", "blocksHeadset", "price"],
  glasses: ["name", "class", "blindness", "price"],
  headsets: ["name", "distance", "weight", "price"],
  grenades: ["name", "grenadeType", "fuse", "fragments", "radius", "price"],
  provisions: ["name", "energy", "hydration", "useTime", "price"],
  keys: ["name", "uses", "grid", "price"],
  barter: ["name", "grid", "weight", "price"],
  meds: ["name", "hp", "useTime", "price"],
  "weapon-mods": ["name", "ergo", "recoil", "price"],
  "ammo-packs": ["name", "grid", "slots", "weight", "slotRatio", "pricePerSlot", "price"],
  melee: ["name", "slashDamage", "stabDamage", "weight", "price"],
  "pistol-grips": ["name", "ergo", "price"],
  suppressors: ["name", "ergo", "recoil", "loudness", "price"],
  gear: ["name", "grid", "weight", "price"],
  money: ["name", "grid", "price"],
  maps: ["name", "grid", "price"],
  "quest-items": ["name", "grid", "weight", "price"],
  "info-items": ["name", "grid", "weight", "price"],
  "special-equipment": ["name", "grid", "weight", "price"],
  "battle-pass": ["name", "grid", "price"],
};

export const CATALOG_COLUMN_LABELS: Record<CatalogColumnId, string> = {
  name: "名称",
  grid: "格子",
  slots: "内部格",
  weight: "重量",
  slotRatio: "格效",
  pricePerSlot: "每格价",
  class: "等级",
  zones: "防护部位",
  durability: "耐久",
  ricochet: "跳弹",
  ergoPenalty: "人机惩罚",
  speedPenalty: "移速惩罚",
  turnPenalty: "转向",
  blocksHeadset: "挡耳机",
  blindness: "闪光防护",
  distance: "听力",
  fuse: "引信",
  fragments: "破片",
  radius: "半径",
  grenadeType: "类型",
  energy: "能量",
  hydration: "水分",
  useTime: "使用",
  uses: "次数",
  ergo: "人机",
  recoil: "后座",
  loudness: "响度",
  hp: "生命",
  slashDamage: "劈砍",
  stabDamage: "刺击",
  price: "价格",
};

const SKIP_PROP_KEYS = new Set([
  "grid",
  "__typename",
  "slots",
  "armorSlots",
  "content",
  "armored",
  "propertiesType",
  "pouches",
  "conflictingSlotIds",
  "defaultAmmo",
  "default",
  "increaseSizeForced",
  "locale",
]);

const PROP_LABELS: Record<string, string> = {
  weight: "重量",
  caliber: "口径",
  ammoType: "弹药类型",
  stackMaxSize: "堆叠",
  tracer: "曳光",
  tracerColor: "曳光色",
  projectileCount: "弹丸数",
  damage: "威力",
  penetrationPower: "穿透力",
  penetrationChance: "穿透概率",
  penetrationPowerDeviation: "穿透偏差",
  armorDamage: "对甲",
  initialSpeed: "初速",
  accuracyModifier: "精度",
  recoilModifier: "后座",
  lightBleedModifier: "小出血",
  heavyBleedModifier: "大出血",
  fragmentationChance: "碎弹率",
  ricochetChance: "跳弹率",
  durabilityBurnFactor: "耐久损耗",
  staminaBurnPerDamage: "耐力消耗",
  ballisticCoeficient: "弹道系数",
  bulletDiameterMilimeters: "弹径 mm",
  bulletMassGrams: "弹重 g",
  misfireChance: "哑火",
  failureToFeedChance: "卡弹",
  class: "护甲等级",
  durability: "耐久",
  maxDurability: "最大耐久",
  repairCost: "修理花费",
  ergoPenalty: "人机惩罚",
  speedPenalty: "移速惩罚",
  turnPenalty: "转向惩罚",
  bluntThroughput: "钝伤穿透",
  zones: "防护部位",
  material: "材质",
  armorType: "护甲类型",
  useTime: "使用时间",
  cures: "治疗",
  hitpoints: "生命",
  maxHealPerUse: "单次治疗",
  hpCostLightBleeding: "小出血耗血",
  hpCostHeavyBleeding: "大出血耗血",
  energyImpact: "能量",
  hydrationImpact: "水分",
  painkillerDuration: "止疼时长",
  minLimbHealth: "肢体最低生命",
  maxLimbHealth: "肢体最高生命",
  units: "份数",
  uses: "次数",
  ergonomics: "人机",
  recoil: "后座",
  capacity: "容量",
  grids: "格仓",
  loadModifier: "装填",
  ammoCheckModifier: "查弹",
  malfunctionChance: "故障率",
  allowedAmmo: "可用弹药",
  presets: "预设",
  conflictingItems: "冲突物品",
  conflictingCategories: "冲突分类",
  distanceModifier: "听力距离",
  distortion: "失真",
  ambientVolume: "环境音",
  compressorAttack: "压缩启动",
  compressorGain: "压缩增益",
  compressorRelease: "压缩释放",
  compressorThreshold: "压缩阈值",
  dryVolume: "干音量",
  blindnessProtection: "闪光防护",
  blocksHeadset: "挡住耳机",
  blocksEyewear: "禁止眼镜",
  blocksHeadwear: "禁止头盔",
  zeroingDistances: "归零距离",
  increaseSize: "占用格扩展",
  ricochetX: "跳弹 X",
  ricochetY: "跳弹",
  ricochetZ: "跳弹 Z",
  deafening: "听力影响",
  fuse: "引信",
  fragments: "破片数",
  minExplosionDistance: "最小爆炸距离",
  maxExplosionDistance: "最大爆炸距离",
  contusionRadius: "震荡半径",
  type: "类型",
  energy: "能量",
  hydration: "水分",
  loudness: "响度",
  velocity: "初速",
  heatFactor: "积热",
  coolingFactor: "散热",
  centerOfImpact: "散布",
  deviationCurve: "散布曲线",
  deviationMax: "最大散布",
  defaultAmmo: "默认弹药",
  fireRate: "射速",
  effectiveDistance: "有效距离",
  fireModes: "射击模式",
  recoilVertical: "垂直后座",
  recoilHorizontal: "水平后座",
  recoilDispersion: "后座散布",
  recoilAngle: "后座角度",
  cameraSnap: "镜头回正",
  sightingRange: "瞄具距离",
  sightModes: "瞄具模式",
  zoomLevels: "变倍",
  slashDamage: "劈砍伤害",
  stabDamage: "刺击伤害",
  hitRadius: "攻击距离",
  intensity: "亮度",
  noiseIntensity: "噪点强度",
  noiseScale: "噪点缩放",
  diffuseIntensity: "漫射",
  moa: "MOA",
  defaultWidth: "默认宽",
  defaultHeight: "默认高",
  defaultErgonomics: "默认人机",
  defaultRecoilVertical: "默认垂直后座",
  defaultRecoilHorizontal: "默认水平后座",
  defaultWeight: "默认重量",
  categories: "分类",
  stimEffects: "注射效果",
  baseItem: "基础物品",
  defaultPreset: "默认预设",
};

export type FormattedPropLink = {
  label: string;
  href: string;
  id?: string;
  icon?: string;
  types?: string[];
  count?: number;
  badge?: string;
};

export type FormattedProp = {
  key: string;
  label: string;
  value: string;
  large?: boolean;
  links?: FormattedPropLink[];
  note?: string;
};

/** 枪械可用弹药里「默认」角标的说明。不单独占一行属性。 */
export const DEFAULT_AMMO_HINT =
  "标「默认」的是参考弹：瞄具归零按它的初速算；商人默认预设和战局里刷出的枪，弹匣里通常也是它。游戏检视界面不会单独列出。";

export function catalogColumnsForSlug(slug: string): CatalogColumnId[] {
  return Object.prototype.hasOwnProperty.call(COLUMN_PRESETS, slug)
    ? COLUMN_PRESETS[slug]
    : DEFAULT_COLUMNS;
}

export function catalogColumnLabel(slug: string, id: CatalogColumnId): string {
  if (slug === "rigs" && id === "slots") return "容量";
  if ((slug === "rigs" || slug === "armors") && id === "turnPenalty") {
    return "转向惩罚";
  }
  return CATALOG_COLUMN_LABELS[id];
}

export const CATALOG_CLIENT_SORT_SLUGS = new Set(["rigs", "armors"]);

export function catalogSortableColumnIds(
  slug: string,
  columns: CatalogColumnId[],
): CatalogColumnId[] {
  if (!CATALOG_CLIENT_SORT_SLUGS.has(slug)) return [];
  return columns.filter((id) => id !== "name");
}

export type RigKindFilter = "all" | "plain" | "armored";

export function catalogRowIsArmored(row: CatalogPriceRow): boolean {
  const props = propsOf(row);
  if (boolProp(props, "armored") === true) return true;
  const cls = numProp(props, "class");
  return cls != null && cls > 0;
}

export function matchRigKindFilter(row: CatalogPriceRow, kind: RigKindFilter): boolean {
  if (kind === "all") return true;
  const armored = catalogRowIsArmored(row);
  return kind === "armored" ? armored : !armored;
}

export function catalogSortValue(
  column: CatalogColumnId,
  row: CatalogPriceRow & {
    id?: string;
    name?: string | null;
    short_name?: string | null;
    weight?: number | null;
  },
): string | number | null {
  const props = propsOf(row);
  switch (column) {
    case "name":
      return (row.name || row.short_name || row.id || "").toString();
    case "slots":
      return innerSlots(props);
    case "class":
      return numProp(props, "class");
    case "weight":
      return row.weight ?? null;
    case "ergoPenalty":
      return numProp(props, "ergoPenalty");
    case "speedPenalty":
      return numProp(props, "speedPenalty");
    case "turnPenalty":
      return numProp(props, "turnPenalty");
    case "price":
      return cheapestPrice(row);
    default:
      return null;
  }
}

export function compareCatalogRows(
  left: CatalogPriceRow & {
    id?: string;
    name?: string | null;
    short_name?: string | null;
    weight?: number | null;
  },
  right: CatalogPriceRow & {
    id?: string;
    name?: string | null;
    short_name?: string | null;
    weight?: number | null;
  },
  column: CatalogColumnId,
  order: "ascend" | "descend",
): number {
  const av = catalogSortValue(column, left);
  const bv = catalogSortValue(column, right);
  const emptyA = av == null || av === "";
  const emptyB = bv == null || bv === "";
  if (emptyA && emptyB) {
    return String(left.id || "").localeCompare(String(right.id || ""));
  }
  if (emptyA) return 1;
  if (emptyB) return -1;
  let cmp = 0;
  if (typeof av === "number" && typeof bv === "number") cmp = av - bv;
  else cmp = String(av).localeCompare(String(bv), "zh");
  if (cmp === 0) cmp = String(left.id || "").localeCompare(String(right.id || ""));
  return order === "descend" ? -cmp : cmp;
}

export function propsOf(row: Pick<CatalogPriceRow, "properties">): Record<string, unknown> {
  return row.properties && typeof row.properties === "object"
    ? (row.properties as Record<string, unknown>)
    : {};
}

export function numProp(props: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(props, key)) continue;
    const n = toFiniteNumber(props[key]);
    if (n !== null) return n;
  }
  return null;
}

export function boolProp(props: Record<string, unknown>, ...keys: string[]): boolean | null {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(props, key)) continue;
    const v = props[key];
    if (typeof v === "boolean") return v;
  }
  return null;
}

export function strProp(props: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(props, key)) continue;
    const v = props[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

export function innerSlots(props: Record<string, unknown>): number | null {
  const cap = numProp(props, "capacity");
  if (cap != null && cap > 0) return cap;
  const grids = props.grids;
  if (!Array.isArray(grids)) return null;
  let total = 0;
  for (const grid of grids) {
    if (!grid || typeof grid !== "object") continue;
    const row = grid as { width?: number; height?: number };
    const w = Number(row.width);
    const h = Number(row.height);
    if (Number.isFinite(w) && Number.isFinite(h)) total += w * h;
  }
  return total > 0 ? total : null;
}

export function itemGridSize(row: Pick<CatalogPriceRow, "width" | "height">): string {
  if (row.width == null || row.height == null) return "—";
  return `${row.width}×${row.height}`;
}

export function formatWeight(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${Math.round(value * 1000) / 1000} kg`;
}

export function formatDurationSeconds(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return "即时";
  const total = Math.round(value);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const parts: string[] = [];
  if (h) parts.push(`${h} 小时`);
  if (m) parts.push(`${m} 分`);
  if (s && !h) parts.push(`${s} 秒`);
  return parts.join(" ") || "即时";
}

export function cheapestPrice(
  row: Pick<CatalogPriceRow, "last_low_price" | "avg24h_price" | "base_price">,
): number | null {
  for (const n of [row.last_low_price, row.avg24h_price, row.base_price]) {
    if (n != null && Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

export function formatPercent(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${Math.round(value * 1000) / 10}%`;
}

export function formatSigned(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const n = Math.round(value * 100) / 100;
  return n > 0 ? `+${n}` : String(n);
}

function zonesFormat(value: unknown): string {
  return formatArmorZoneList(value);
}

function gridsFormat(value: unknown): string {
  if (!Array.isArray(value)) return "";
  const counts = new Map<string, number>();
  for (const grid of value) {
    if (!grid || typeof grid !== "object") continue;
    const row = grid as { width?: number; height?: number };
    const w = Number(row.width);
    const h = Number(row.height);
    if (!Number.isFinite(w) || !Number.isFinite(h)) continue;
    const label = `${w}×${h}`;
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  return [...counts.entries()].map(([label, n]) => (n > 1 ? `${label} ×${n}` : label)).join(", ");
}

/** json.tarkov.dev / BSG 物品 id 多为 24 位 hex。 */
export function isBareTarkovId(value: string): boolean {
  return /^[a-f0-9]{24}$/i.test(value.trim());
}

function displayName(value: string | undefined | null): string {
  const text = String(value || "").trim();
  if (!text || isBareTarkovId(text)) return "";
  return text;
}

function namedList(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return value
    .map((entry) => {
      if (typeof entry === "string") return displayName(entry);
      if (entry && typeof entry === "object" && "name" in entry) {
        const row = entry as { id?: string; name?: string };
        if (row.id && isGenericItemCategoryId(String(row.id))) return "";
        return displayName(row.name);
      }
      return "";
    })
    .filter(Boolean)
    .join(" · ");
}

export function formatPropValue(key: string, value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (SKIP_PROP_KEYS.has(key)) return null;
  if (typeof value === "boolean") return value ? "是" : "否";
  if (key === "caliber" && typeof value === "string") {
    return formatCaliberLabel(value);
  }
  if (key === "weight" && typeof value === "number") {
    return formatWeight(value);
  }
  if (
    (key === "speedPenalty" || key === "turnPenalty" || key === "ergoPenalty") &&
    typeof value === "number"
  ) {
    return formatPercent(value);
  }
  if (key === "armorDamage" && typeof value === "number") {
    return `${value}%`;
  }
  if (key === "zones") {
    const text = zonesFormat(value);
    return text || null;
  }
  if (key === "grids") {
    const text = gridsFormat(value);
    return text || null;
  }
  if (key === "material") {
    return formatArmorMaterial(value) || null;
  }
  if (key === "armorType") {
    return formatArmorType(value) || null;
  }
  if (key === "baseItem" || key === "defaultPreset") {
    if (value && typeof value === "object") {
      const row = value as { name?: string; shortName?: string };
      return displayName(row.name) || displayName(row.shortName) || null;
    }
    if (typeof value === "string") return displayName(value) || null;
    return null;
  }
  if (
    key === "categories" ||
    key === "allowedAmmo" ||
    key === "presets" ||
    key === "conflictingItems" ||
    key === "conflictingCategories"
  ) {
    const text = namedList(value);
    return text || null;
  }
  if (key === "zoomLevels" && Array.isArray(value)) {
    const zoom = new Set<string>();
    for (const levels of value) {
      if (!Array.isArray(levels)) continue;
      for (const n of levels) {
        if (Number.isFinite(Number(n))) zoom.add(String(n));
      }
    }
    return zoom.size ? [...zoom].join(", ") : null;
  }
  if (key === "zeroingDistances" && Array.isArray(value)) {
    const distances = new Set<number>();
    for (const group of value) {
      const list = Array.isArray(group) ? group : [group];
      for (const n of list) {
        const num = Number(n);
        if (Number.isFinite(num) && num > 0) distances.add(num);
      }
    }
    return distances.size
      ? [...distances]
          .sort((a, b) => a - b)
          .map((n) => `${n}m`)
          .join(", ")
      : null;
  }
  if (key === "increaseSize" && value && typeof value === "object" && !Array.isArray(value)) {
    const dirLabels: Record<string, string> = {
      up: "上",
      down: "下",
      left: "左",
      right: "右",
    };
    const parts = Object.entries(value as Record<string, unknown>)
      .map(([dir, n]) => {
        const num = Number(n);
        if (!Number.isFinite(num) || num === 0) return "";
        return `${dirLabels[dir] || dir} +${num}`;
      })
      .filter(Boolean);
    return parts.length ? parts.join(" · ") : null;
  }
  if (key === "stimEffects" && Array.isArray(value)) {
    const text = value
      .map((effect) => {
        if (!effect || typeof effect !== "object") return "";
        const row = effect as {
          skill?: string;
          skillName?: string;
          type?: string;
          value?: number;
          percent?: boolean;
          chance?: number;
          duration?: number;
          delay?: number;
        };
        const skillLabel = String(row.skill || row.skillName || "").trim();
        const typeLabel = String(row.type || "").trim();
        const name = skillLabel || typeLabel;
        if (!name) return "";
        const amount =
          row.value && row.value !== 0
            ? `${row.value > 0 ? "+" : ""}${row.value}${row.percent ? "%" : ""}`
            : "";
        const chance =
          row.chance != null && row.chance !== 1 ? ` ${Math.round(row.chance * 100)}%` : "";
        const timing: string[] = [];
        if (typeof row.duration === "number" && Number.isFinite(row.duration) && row.duration > 0) {
          timing.push(`${Math.round(row.duration)}秒`);
        }
        if (typeof row.delay === "number" && Number.isFinite(row.delay) && row.delay > 0) {
          timing.push(`延迟${Math.round(row.delay)}秒`);
        }
        const suffix = timing.length ? `（${timing.join("，")}）` : "";
        return amount || chance ? `${name}: ${amount}${chance}${suffix}` : `${name}${suffix}`;
      })
      .filter(Boolean)
      .join("；");
    return text || null;
  }
  if (Array.isArray(value)) {
    if (!value.length) return null;
    if (value.every((x) => typeof x !== "object")) {
      const parts = value.map((entry) => displayName(String(entry))).filter(Boolean);
      return parts.length ? parts.join(", ") : null;
    }
    return null;
  }
  if (typeof value === "object") return null;
  return displayName(String(value)) || null;
}

export function formatPropertyList(
  properties: Record<string, unknown> | undefined,
): FormattedProp[] {
  if (!properties) return [];
  const preferred = Object.keys(PROP_LABELS).filter(
    (key) => Object.prototype.hasOwnProperty.call(properties, key) && !SKIP_PROP_KEYS.has(key),
  );
  const extra = Object.keys(properties).filter(
    (key) => !Object.prototype.hasOwnProperty.call(PROP_LABELS, key) && !SKIP_PROP_KEYS.has(key),
  );
  const rows: FormattedProp[] = [];
  for (const key of [...preferred, ...extra]) {
    const rawValue = properties[key];
    const value = formatPropValue(key, rawValue);
    if (value == null) continue;
    const links = extractPropLinks(key, rawValue);
    const itemChips = links.filter((link) => Boolean(link.id)).length;
    rows.push({
      key,
      label: Object.prototype.hasOwnProperty.call(PROP_LABELS, key) ? PROP_LABELS[key] : key,
      value,
      large: key === "grids" || itemChips > 1 || value.length >= 40 || links.length > 4,
      links: links.length ? links : undefined,
    });
  }
  return markDefaultAmmoInAllowed(rows, properties);
}

export function extractRefItemId(value: unknown): string {
  if (typeof value === "string") return value.trim();
  const row = asRecord(value);
  return row ? String(row.id || "").trim() : "";
}

export type CompatibleAmmoResolution = {
  confirmedIds: string[];
  defaultId: string;
  defaultInAllowed: boolean;
  hasConflict: boolean;
};

/** 统一正向/反向弹药兼容判定：仅 allowedAmmo 为已确认兼容集合；默认弹药单独标注冲突。 */
export function resolveCompatibleAmmoSet(
  allowedIds: readonly string[],
  defaultId?: string | null,
): CompatibleAmmoResolution {
  const confirmedIds: string[] = [];
  const seen = new Set<string>();
  for (const raw of allowedIds) {
    const id = String(raw || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    confirmedIds.push(id);
  }
  const def = String(defaultId || "").trim();
  const defaultInAllowed = Boolean(def && seen.has(def));
  return {
    confirmedIds,
    defaultId: def,
    defaultInAllowed,
    hasConflict: Boolean(def && !defaultInAllowed),
  };
}

function markDefaultAmmoInAllowed(
  rows: FormattedProp[],
  properties: Record<string, unknown>,
): FormattedProp[] {
  const defaultId = extractRefItemId(properties.defaultAmmo);
  if (!defaultId) return rows;
  const fallback = itemRefLink(properties.defaultAmmo, ["ammo"]);
  const hasAllowedRow = rows.some((row) => row.key === "allowedAmmo");
  if (!hasAllowedRow) {
    if (fallback) {
      return [
        ...rows,
        {
          key: "defaultAmmo",
          label: "默认弹药",
          value: fallback.label,
          links: [{ ...fallback, badge: "默认" }],
          note: "数据未提供允许弹药列表，无法确认兼容集合",
          large: true,
        },
      ];
    }
    return rows;
  }
  return rows.map((row) => {
    if (row.key !== "allowedAmmo") return row;
    const links = [...(row.links || [])];
    const resolution = resolveCompatibleAmmoSet(
      links.map((link) => link.id || ""),
      defaultId,
    );
    if (resolution.defaultInAllowed) {
      const marked = links.map((link) =>
        link.id === defaultId ? { ...link, badge: "默认" } : link,
      );
      return {
        ...row,
        links: [...marked.filter((link) => link.badge), ...marked.filter((link) => !link.badge)],
        note: DEFAULT_AMMO_HINT,
        large: true,
      };
    }
    const defaultLabel = fallback?.label || defaultId;
    return {
      ...row,
      links,
      note: `默认弹药（${defaultLabel}）不在已确认允许弹药列表中，请核对游戏内数据`,
      large: true,
    };
  });
}

function itemRefLink(value: unknown, fallbackTypes?: string[]): FormattedPropLink | null {
  const row = asRecord(value);
  if (!row) return null;
  const id = String(row.id || "").trim();
  if (!id) return null;
  const label = displayName(String(row.name || "")) || displayName(String(row.shortName || ""));
  if (!label) return null;
  const types = Array.isArray(row.types) ? row.types.map(String) : fallbackTypes || [];
  const icon = String(row.iconLink || row.baseImageLink || row.icon_link || "").trim();
  return {
    label,
    href: itemHrefFromTypes(id, types),
    id,
    types,
    ...(icon ? { icon } : {}),
  };
}

function extractPropLinks(key: string, value: unknown): FormattedPropLink[] {
  if (key === "defaultPreset") {
    const link = itemRefLink(value, ["preset", "gun"]);
    return link ? [link] : [];
  }
  if (key === "baseItem") {
    const link = itemRefLink(value, ["gun"]);
    return link ? [link] : [];
  }
  if (key === "allowedAmmo" && Array.isArray(value)) {
    return value
      .map((entry) => itemRefLink(entry, ["ammo"]))
      .filter((link): link is FormattedPropLink => Boolean(link));
  }
  if (key === "presets" && Array.isArray(value)) {
    return value
      .map((entry) => itemRefLink(entry, ["preset", "gun"]))
      .filter((link): link is FormattedPropLink => Boolean(link));
  }
  if (key === "conflictingItems" && Array.isArray(value)) {
    return value
      .map((entry) => itemRefLink(entry))
      .filter((link): link is FormattedPropLink => Boolean(link));
  }
  if (key === "conflictingCategories" && Array.isArray(value)) {
    const links: FormattedPropLink[] = [];
    for (const entry of value) {
      const row = asRecord(entry);
      if (!row) continue;
      const id = String(row.id || "");
      if (isGenericItemCategoryId(id)) continue;
      const href = handbookHrefFromCategoryId(id);
      const label = displayName(String(row.name || ""));
      if (!href || !label) continue;
      links.push({ label, href });
    }
    return links;
  }
  if (key === "categories" && Array.isArray(value)) {
    const links: FormattedPropLink[] = [];
    for (const entry of value) {
      const row = asRecord(entry);
      if (!row) continue;
      const id = String(row.id || "");
      if (isGenericItemCategoryId(id)) continue;
      const href = handbookHrefFromCategoryId(id);
      const label = displayName(String(row.name || ""));
      if (!href || !label) continue;
      links.push({ label, href });
    }
    return links;
  }
  return [];
}

export type VendorOffer = {
  vendor: string;
  vendorName: string;
  price: number | null;
  currency: string;
  currencyKnown?: boolean;
  priceRub: number | null;
  comparable?: boolean;
  minLevel: number | null;
  buyLimit?: number | null;
  taskUnlockId?: string;
  taskUnlockName?: string;
  offerKey?: string;
};

export function vendorOfferKey(offer: VendorOffer): string {
  if (offer.offerKey) return offer.offerKey;
  return [
    offer.vendor || offer.vendorName || "",
    offer.minLevel ?? "?",
    offer.currencyKnown === false ? "?" : offer.currency || "?",
    offer.price ?? "?",
    offer.buyLimit ?? "",
    offer.taskUnlockId || "",
  ].join("|");
}

/** 仅在存在共同可信计价单位时评选最佳回收报价；禁止跨币种拿原价直接比较。 */
export function selectBestTraderOffer(offers: VendorOffer[]): VendorOffer | null {
  const priced = offers.filter(
    (offer) =>
      (offer.priceRub != null && Number.isFinite(offer.priceRub)) ||
      (offer.price != null && Number.isFinite(offer.price)),
  );
  if (!priced.length) return null;

  const allHaveRub = priced.every(
    (offer) => offer.priceRub != null && Number.isFinite(offer.priceRub),
  );
  if (allHaveRub) {
    return priced.reduce<VendorOffer | null>((best, offer) => {
      if (!best || (offer.priceRub as number) > (best.priceRub as number)) return offer;
      return best;
    }, null);
  }

  const currencies = new Set(
    priced.map((offer) =>
      offer.currencyKnown === false || !offer.currency ? "" : offer.currency.trim().toUpperCase(),
    ),
  );
  if (currencies.size === 1 && !currencies.has("")) {
    const allHavePrice = priced.every(
      (offer) => offer.price != null && Number.isFinite(offer.price),
    );
    if (allHavePrice) {
      return priced.reduce<VendorOffer | null>((best, offer) => {
        if (!best || (offer.price as number) > (best.price as number)) return offer;
        return best;
      }, null);
    }
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function isFleaVendor(vendor: string): boolean {
  const key = vendor.trim().toLowerCase().replace(/\s+/g, "-");
  return key === "flea-market" || key === "fleamarket" || key === "flea";
}

export function splitVendorOffers(offers: VendorOffer[]): {
  flea: VendorOffer[];
  traders: VendorOffer[];
} {
  const flea: VendorOffer[] = [];
  const traders: VendorOffer[] = [];
  for (const offer of offers) {
    if (isFleaVendor(offer.vendor) || isFleaVendor(offer.vendorName)) {
      flea.push(offer);
    } else {
      traders.push(offer);
    }
  }
  return { flea, traders };
}

/** 商人报价：去掉跳蚤和无 vendor 的空行。 */
export function namedTraderOffers(offers: VendorOffer[]): VendorOffer[] {
  return splitVendorOffers(offers).traders.filter((offer) => {
    const key = offer.vendor.trim();
    return Boolean(key) && key !== "—";
  });
}

function vendorFromOffer(offer: Record<string, unknown>): {
  key: string;
  name: string;
  minLevel: number | null;
} {
  const raw = offer.vendor ?? offer.trader;
  const vendor = asRecord(raw);
  if (vendor) {
    const ident = String(vendor.id || vendor._id || "").trim();
    const named = String(vendor.normalizedName || vendor.name || "").trim();
    const fromId = isBareTarkovId(ident) ? resolveTraderSlug(ident) : "";
    const key = fromId || resolveTraderSlug(named) || named || ident;
    const min = toFiniteNumber(vendor.minTraderLevel ?? vendor.min_trader_level);
    return {
      key,
      name: traderDisplayName(key, named || key || "—"),
      minLevel: min,
    };
  }
  if (typeof raw === "string" && raw.trim()) {
    const ident = raw.trim();
    const key = resolveTraderSlug(ident) || ident;
    return {
      key,
      name: traderDisplayName(key, ident),
      minLevel: null,
    };
  }
  return { key: "", name: "—", minLevel: null };
}

function taskUnlockFromOffer(offer: Record<string, unknown>): {
  id: string;
  name: string;
} {
  const raw = offer.taskUnlock ?? offer.task_unlock;
  const obj = asRecord(raw);
  if (obj) {
    const id = String(obj.id || obj._id || "").trim();
    const name = String(obj.name || "").trim();
    if (id || name) return { id, name };
  } else if (typeof raw === "string" && raw.trim()) {
    return { id: raw.trim(), name: "" };
  }
  const id = String(offer.task_unlock_id || "").trim();
  const name = String(offer.task_unlock_name || "").trim();
  if (id || name) return { id, name };
  const reqs = offer.requirements;
  if (Array.isArray(reqs)) {
    for (const row of reqs) {
      const req = asRecord(row);
      if (!req) continue;
      if (String(req.type || "") !== "questCompleted") continue;
      const val = req.value;
      if (typeof val === "string" && val.trim()) return { id: val.trim(), name: "" };
      const valObj = asRecord(val);
      if (valObj) {
        return {
          id: String(valObj.id || valObj._id || "").trim(),
          name: String(valObj.name || "").trim(),
        };
      }
    }
  }
  return { id: "", name: "" };
}

export function parseVendorOffers(value: unknown): VendorOffer[] {
  if (!Array.isArray(value)) return [];
  const out: VendorOffer[] = [];
  for (const row of value) {
    const offer = asRecord(row);
    if (!offer) continue;
    const vendor = vendorFromOffer(offer);
    const price = toFiniteNumber(offer.price);
    const rawCurrency = typeof offer.currency === "string" ? offer.currency.trim() : "";
    const currencyKnown = rawCurrency.length > 0;
    const currency = currencyKnown ? rawCurrency.toUpperCase() : "";
    const explicitRub = toFiniteNumber(offer.priceRUB ?? offer.price_rub);
    // 仅在有可信卢布折算字段或原币明确为 RUB 时写入 priceRub，禁止将 USD/EUR 原价当卢布。
    const priceRub =
      explicitRub !== null ? explicitRub : currencyKnown && currency === "RUB" ? price : null;
    const rowLevel = toFiniteNumber(offer.minTraderLevel ?? offer.min_trader_level);
    const buyLimit = toFiniteNumber(offer.buyLimit ?? offer.buy_limit);
    const unlock = taskUnlockFromOffer(offer);
    const parsed: VendorOffer = {
      vendor: vendor.key,
      vendorName: vendor.name,
      price,
      currency,
      currencyKnown,
      priceRub,
      comparable: priceRub !== null,
      minLevel: rowLevel ?? vendor.minLevel ?? loyaltyLevel(offer),
      buyLimit,
      taskUnlockId: unlock.id,
      taskUnlockName: unlock.name,
    };
    parsed.offerKey = vendorOfferKey(parsed);
    out.push(parsed);
  }
  return out;
}

function mergeVendorOffers(...lists: VendorOffer[][]): VendorOffer[] {
  const seen = new Map<string, VendorOffer>();
  for (const list of lists) {
    for (const offer of list) {
      const vendorKey = offer.vendor || offer.vendorName;
      if (!vendorKey) continue;
      const key = vendorOfferKey(offer);
      if (seen.has(key)) continue;
      seen.set(key, offer);
    }
  }
  return [...seen.values()];
}

export function parseItemBuyOffers(item: Record<string, unknown>): VendorOffer[] {
  return mergeVendorOffers(
    parseVendorOffers(item.buyFor ?? item.buy_for),
    parseVendorOffers(item.buyFromTrader ?? item.buy_from_trader),
  );
}

export function parseItemSellOffers(item: Record<string, unknown>): VendorOffer[] {
  return mergeVendorOffers(
    parseVendorOffers(item.sellFor ?? item.sell_for),
    parseVendorOffers(item.sellToTrader ?? item.sell_to_trader),
  );
}

function loyaltyLevel(offer: Record<string, unknown>): number | null {
  const reqs = offer.requirements;
  if (!Array.isArray(reqs)) return null;
  for (const row of reqs) {
    const req = asRecord(row);
    if (!req) continue;
    if (String(req.type || "") !== "loyaltyLevel") continue;
    const n = toFiniteNumber(req.value);
    if (n !== null) return n;
  }
  return null;
}

export function formatOfferPrice(offer: VendorOffer): string {
  const code = (offer.currency || "").trim().toUpperCase();
  if (offer.currencyKnown === false || !code) {
    if (offer.price != null && Number.isFinite(offer.price)) {
      return formatMoney(offer.price, "");
    }
    if (offer.priceRub != null && Number.isFinite(offer.priceRub)) {
      return formatMoney(offer.priceRub, "RUB");
    }
    return "—";
  }
  if (code !== "RUB") {
    if (offer.price == null || !Number.isFinite(offer.price)) return "—";
    const symbol = code === "USD" ? "$" : code === "EUR" ? "€" : ` ${code}`;
    const formatted = Math.round(offer.price).toLocaleString("zh-CN");
    return code === "USD" || code === "EUR" ? `${symbol}${formatted}` : `${formatted}${symbol}`;
  }
  const rub = offer.priceRub ?? offer.price;
  return formatMoney(rub, "RUB");
}

export type { GridLayoutKind, GridPocket, GridOccupancy, ItemGridLayout } from "./tarkovItemGrids";
export {
  composeGridOccupancy,
  extractGridPockets,
  gridOccupancyCaption,
  packGridPockets,
  resolveItemGridLayout,
} from "./tarkovItemGrids";

export function extractContentLines(properties: Record<string, unknown> | undefined): string[] {
  const raw = properties?.content;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((line) => String(line || "").trim())
    .filter((line) => Boolean(line) && !isBareTarkovId(line) && !line.includes("_Note_Page"));
}

export function itemHasFlea(item: Record<string, unknown> | undefined): boolean {
  const types = item?.types;
  if (!Array.isArray(types)) return true;
  return !types.map(String).includes("noFlea");
}
