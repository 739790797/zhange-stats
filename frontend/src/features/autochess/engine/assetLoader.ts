import manifestJson from "@/features/autochess/assets/manifest.json";
import {
  getEquipmentDef,
  getEquipmentDisplayName,
  parseEquipmentToken,
} from "@/features/autochess/data/equipment";
import { getRogueItemDef } from "@/features/autochess/data/items";
import { TRAIT_MAP } from "@/features/autochess/data/traits";
import { getUnitDef } from "@/features/autochess/data/units";
import type {
  AutochessSfxKey,
  AutochessVfxId,
  FriendDisplayStrategy,
  RoleId,
  StockId,
  TraitId,
} from "@/features/autochess/engine/types";

export type VfxRenderLayer = "ground" | "world" | "overlay";

export type UnitAnimClipName = "idle" | "move" | "attack" | "cast" | "hit" | "death";

export type UnitAnimArchetype =
  | "melee"
  | "shield"
  | "ranged"
  | "rapid_volley"
  | "mage"
  | "assassin"
  | "healer"
  | "hover_drone"
  | "turret";

export type UnitAnimAnchorMode = "ground" | "hover" | "turret";

export type UnitAnimCastMotion = "lunge" | "recoil" | "channel" | "none";

export interface UnitAnimClipSpec {
  startFrame: number;
  frameCount: number;
  fps: number;
  loop: boolean;
}

export interface ManifestAssetEntry {
  category: string;
  id: string;
  path: string;
  width: number;
  height: number;
  frames: number;
  frameWidth?: number;
  frameHeight?: number;
  refBoxSize?: number;
  fps?: number;
  blendMode?: "lighter" | "source-over";
  anchor?: readonly [number, number];
  clips?: Partial<Record<UnitAnimClipName, UnitAnimClipSpec>>;
  archetype?: UnitAnimArchetype;
  anchorMode?: UnitAnimAnchorMode;
  castMotion?: UnitAnimCastMotion;
  muzzleAnchor?: readonly [number, number];
  hoverBobPx?: number;
  vfxLayer?: VfxRenderLayer;
  anchorHeight?: number;
  depthOffset?: number;
  flipWithDirection?: boolean;
  isProjectile?: boolean;
  projection?: string;
  logicalSize?: readonly [number, number];
  gridRect?: readonly [number, number, number, number];
  gridCols?: number;
  gridRows?: number;
  tileSize?: number;
  status?: string;
  nativePitchPx?: number;
}

export interface ResolvedUnitSprite {
  assetKey: string;
  url: string | null;
  isPlaceholder: boolean;
  usesAvatarUrl: boolean;
  anchorX: number;
  anchorY: number;
  width: number;
  height: number;
}

export interface ResolvedUnitAnim {
  assetKey: string;
  url: string | null;
  width: number;
  height: number;
  frames: number;
  frameWidth: number;
  frameHeight: number;
  refBoxSize: number;
  anchorX: number;
  anchorY: number;
  anchorMode: UnitAnimAnchorMode;
  hoverBobPx: number;
  archetype?: UnitAnimArchetype;
  castMotion?: UnitAnimCastMotion;
  muzzleAnchor?: readonly [number, number];
  clips: Partial<Record<UnitAnimClipName, UnitAnimClipSpec>>;
}

export interface ResolvedIconAsset {
  assetKey: string;
  url: string | null;
  secondaryAssetKey?: string;
  secondaryUrl?: string | null;
  badgeText?: string;
  accentColor?: string;
  isSignature?: boolean;
}

export interface ResolvedEquipmentDot {
  color: string;
  label: string;
  description: string;
  isSignature: boolean;
  isCrownOrEmblem: boolean;
}

export interface ResolvedVfxSpec {
  id: AutochessVfxId;
  assetKey: string;
  url: string | null;
  width: number;
  height: number;
  frames: number;
  frameWidth: number;
  frameHeight: number;
  fps: number;
  blendMode: "lighter" | "source-over";
  vfxLayer: VfxRenderLayer;
  anchorX: number;
  anchorY: number;
  anchorHeight: number;
  depthOffset: number;
  flipWithDirection: boolean;
  isProjectile: boolean;
}

export type TileAssetId = "tile_ally" | "tile_neutral" | "tile_enemy" | "tile_highlight";

export const DEFAULT_FRIEND_DISPLAY_STRATEGY: FriendDisplayStrategy = "pixel_hero";
const FRIEND_STRATEGY_STORAGE_KEY = "zhange_autochess_friend_display_strategy_v2";

const MANIFEST_ASSETS = manifestJson.assets as unknown as Record<string, ManifestAssetEntry>;

const rawAssetModules = import.meta.glob("../assets/**/*.{png,webp}", {
  query: "?url&no-inline",
  import: "default",
  eager: true,
}) as Record<string, string>;

function normalizeAssetRelativePath(rawKey: string): string {
  const normalized = rawKey.replace(/\\/g, "/");
  const idx = normalized.indexOf("/assets/");
  if (idx >= 0) {
    return normalized.slice(idx + "/assets/".length);
  }
  return normalized.replace(/^\.\.\/assets\//, "").replace(/^assets\//, "");
}

const URL_BY_REL_PATH: Record<string, string> = Object.fromEntries(
  Object.entries(rawAssetModules).map(([rawKey, url]) => [normalizeAssetRelativePath(rawKey), url]),
);

const IMAGE_CACHE = new Map<string, HTMLImageElement>();
let preloadPromise: Promise<void> | null = null;

type SfxListener = (sfxKey: AutochessSfxKey) => void;
const SFX_LISTENERS = new Set<SfxListener>();

export function subscribeAutochessSfx(listener: SfxListener): () => void {
  SFX_LISTENERS.add(listener);
  return () => {
    SFX_LISTENERS.delete(listener);
  };
}

/** Reserved hook for wiring synthesized or file-backed SFX without coupling engine/UI. */
export function playAutochessSfx(sfxKey: AutochessSfxKey): void {
  for (const listener of SFX_LISTENERS) {
    try {
      listener(sfxKey);
    } catch {
      // Ignore audio listener failures in non-audio/headless contexts.
    }
  }
}

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function readFriendDisplayStrategy(): FriendDisplayStrategy {
  if (typeof window === "undefined") return DEFAULT_FRIEND_DISPLAY_STRATEGY;
  try {
    const raw = window.localStorage.getItem(FRIEND_STRATEGY_STORAGE_KEY);
    if (raw === "pixel_mannequin" || raw === "pixel_hero") return raw;
  } catch {
    // Ignore storage read errors in restricted browsing modes.
  }
  return DEFAULT_FRIEND_DISPLAY_STRATEGY;
}

export function writeFriendDisplayStrategy(strategy: FriendDisplayStrategy): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(FRIEND_STRATEGY_STORAGE_KEY, strategy);
  } catch {
    // Ignore storage write errors in restricted browsing modes.
  }
}

export function getManifestAssetEntry(assetKey: string): ManifestAssetEntry | undefined {
  return MANIFEST_ASSETS[assetKey];
}

export function getAssetUrlByKey(assetKey: string): string | null {
  const entry = MANIFEST_ASSETS[assetKey];
  if (!entry) return null;
  return URL_BY_REL_PATH[entry.path] ?? null;
}

export function getAllManifestAssetKeys(): readonly string[] {
  return Object.keys(MANIFEST_ASSETS);
}

export function getArenaBaseAssetUrl(): string | null {
  return getAssetUrlByKey("arena:arena_base");
}

export function getTileAssetUrl(tileId: TileAssetId): string | null {
  return getAssetUrlByKey(`tile:${tileId}`);
}

export function getVfxAssetSpec(vfxId: AutochessVfxId): ResolvedVfxSpec | null {
  const assetKey = `vfx:${vfxId}`;
  const entry = MANIFEST_ASSETS[assetKey];
  if (!entry) return null;
  const frames = Math.max(1, entry.frames || 4);
  const vfxLayer: VfxRenderLayer =
    entry.vfxLayer === "ground" || entry.vfxLayer === "overlay" ? entry.vfxLayer : "world";
  return {
    id: vfxId,
    assetKey,
    url: URL_BY_REL_PATH[entry.path] ?? null,
    width: entry.width,
    height: entry.height,
    frames,
    frameWidth: Math.floor(entry.width / frames),
    frameHeight: entry.height,
    fps: entry.fps ?? 12,
    blendMode: entry.blendMode === "source-over" ? "source-over" : "lighter",
    vfxLayer,
    anchorX: entry.anchor?.[0] ?? 0.5,
    anchorY: entry.anchor?.[1] ?? 0.5,
    anchorHeight: entry.anchorHeight ?? 0.38,
    depthOffset: entry.depthOffset ?? 0.06,
    flipWithDirection: Boolean(entry.flipWithDirection),
    isProjectile: Boolean(entry.isProjectile),
  };
}

export interface ResolveUnitSpriteOptions {
  unitId: string;
  role?: RoleId;
  isFriendUnit?: boolean;
  spriteKey?: string;
  avatarUrl?: string;
  strategy?: FriendDisplayStrategy;
}

export function resolveUnitSpriteAsset(options: ResolveUnitSpriteOptions): ResolvedUnitSprite {
  const def = getUnitDef(options.unitId);
  const role: RoleId = options.role ?? def?.role ?? "warrior";
  const isFriend = options.isFriendUnit ?? Boolean(def?.isFriendUnit);
  const strategy = options.strategy ?? DEFAULT_FRIEND_DISPLAY_STRATEGY;
  const avatarUrl = options.avatarUrl ?? def?.avatarUrl;

  if (isFriend) {
    if (strategy === "avatar" && avatarUrl) {
      return {
        assetKey: "avatar:custom",
        url: avatarUrl,
        isPlaceholder: false,
        usesAvatarUrl: true,
        anchorX: 0.5,
        anchorY: 0.9,
        width: 108,
        height: 108,
      };
    }
    const preferred = `unit:${options.unitId}`;
    const placeholderKey =
      strategy !== "pixel_mannequin" && getAssetUrlByKey(preferred)
        ? preferred
        : "unit:unit_placeholder_unknown";
    const entry = MANIFEST_ASSETS[placeholderKey];
    return {
      assetKey: placeholderKey,
      url: getAssetUrlByKey(placeholderKey),
      isPlaceholder: placeholderKey !== preferred,
      usesAvatarUrl: false,
      anchorX: entry?.anchor?.[0] ?? 0.5,
      anchorY: entry?.anchor?.[1] ?? 0.9,
      width: entry?.width ?? 108,
      height: entry?.height ?? 108,
    };
  }

  const candidateKey = options.spriteKey ?? def?.spriteKey;
  let assetKey: string | null = null;
  if (candidateKey) {
    if (candidateKey.startsWith("pve_") && MANIFEST_ASSETS[`pve:${candidateKey}`]) {
      assetKey = `pve:${candidateKey}`;
    } else if (MANIFEST_ASSETS[`unit:${candidateKey}`]) {
      assetKey = `unit:${candidateKey}`;
    } else if (MANIFEST_ASSETS[candidateKey]) {
      assetKey = candidateKey;
    }
  }

  if (!assetKey && MANIFEST_ASSETS[`unit:${options.unitId}`]) {
    assetKey = `unit:${options.unitId}`;
  }
  if (!assetKey) {
    assetKey = `unit:fallback_role_${role}`;
  }

  const entry = MANIFEST_ASSETS[assetKey];
  return {
    assetKey,
    url: getAssetUrlByKey(assetKey),
    isPlaceholder: assetKey.startsWith("unit:fallback_role_"),
    usesAvatarUrl: false,
    anchorX: entry?.anchor?.[0] ?? 0.5,
    anchorY: entry?.anchor?.[1] ?? 0.9,
    width: entry?.width ?? 108,
    height: entry?.height ?? 108,
  };
}

export function resolveUnitAnimAsset(options: ResolveUnitSpriteOptions): ResolvedUnitAnim | null {
  const def = getUnitDef(options.unitId);
  const isFriend = options.isFriendUnit ?? Boolean(def?.isFriendUnit);
  const strategy = options.strategy ?? DEFAULT_FRIEND_DISPLAY_STRATEGY;
  const avatarUrl = options.avatarUrl ?? def?.avatarUrl;

  if (isFriend && (strategy === "pixel_mannequin" || (strategy === "avatar" && avatarUrl))) {
    return null;
  }

  const candidateKey = options.spriteKey ?? def?.spriteKey;
  let assetKey: string | null = null;
  if (candidateKey) {
    if (MANIFEST_ASSETS[`unit_anim:${candidateKey}`]) {
      assetKey = `unit_anim:${candidateKey}`;
    } else if (candidateKey.startsWith("unit_anim:") && MANIFEST_ASSETS[candidateKey]) {
      assetKey = candidateKey;
    }
  }
  if (!assetKey && MANIFEST_ASSETS[`unit_anim:${options.unitId}`]) {
    assetKey = `unit_anim:${options.unitId}`;
  }
  if (!assetKey) return null;

  const entry = MANIFEST_ASSETS[assetKey];
  if (!entry || entry.category !== "unit_anim" || !entry.clips) {
    return null;
  }
  const frames = Math.max(1, entry.frames || 1);
  const anchorMode: UnitAnimAnchorMode =
    entry.anchorMode === "hover" || entry.anchorMode === "turret" ? entry.anchorMode : "ground";
  return {
    assetKey,
    url: URL_BY_REL_PATH[entry.path] ?? null,
    width: entry.width,
    height: entry.height,
    frames,
    frameWidth: entry.frameWidth ?? Math.floor(entry.width / frames),
    frameHeight: entry.frameHeight ?? entry.height,
    refBoxSize: entry.refBoxSize ?? 108,
    anchorX: entry.anchor?.[0] ?? 0.5,
    anchorY: entry.anchor?.[1] ?? 0.9,
    anchorMode,
    hoverBobPx:
      typeof entry.hoverBobPx === "number" ? entry.hoverBobPx : anchorMode === "hover" ? 4 : 0,
    archetype: entry.archetype,
    castMotion: entry.castMotion,
    muzzleAnchor: entry.muzzleAnchor,
    clips: entry.clips,
  };
}

export function resolveMerchantSpriteAsset(): ResolvedUnitSprite {
  const assetKey = "npc:merchant";
  const entry = MANIFEST_ASSETS[assetKey];
  return {
    assetKey,
    url: getAssetUrlByKey(assetKey),
    isPlaceholder: false,
    usesAvatarUrl: false,
    anchorX: entry?.anchor?.[0] ?? 0.5,
    anchorY: entry?.anchor?.[1] ?? 0.92,
    width: entry?.width ?? 128,
    height: entry?.height ?? 128,
  };
}

const SIGNATURE_EQUIP_ASSET_MAP: Readonly<Record<string, string>> = {
  sig_traveler: "equipment:sword",
  sig_geo_guard: "equipment:vest",
  sig_quick_archer: "equipment:bow",
  sig_xiaolang: "equipment:bow",
  sig_kaibao: "equipment:sword",
  sig_archon: "equipment:tactician_crown",
};

const SPECIAL_AGENT_EQUIP_ASSET_MAP: Readonly<Record<string, string>> = {
  shd_exo_rifle: "equipment:sword",
  shd_memento_pack: "equipment:vest",
  shd_capacitor: "equipment:rod",
  shd_watch_core: "trait:agent",
};

export function resolveEquipmentIconAsset(token: string): ResolvedIconAsset {
  const { baseId, constellation } = parseEquipmentToken(token);
  const eq = getEquipmentDef(baseId);

  if (eq?.kind !== "signature" && getAssetUrlByKey(`equipment:${baseId}`)) {
    const assetKey = `equipment:${baseId}`;
    return {
      assetKey,
      url: getAssetUrlByKey(assetKey),
      accentColor: resolveEquipmentDotSpec(token).color,
    };
  }

  if (eq?.kind === "emblem" && eq.grantsFaction) {
    const assetKey = `trait:${eq.grantsFaction}`;
    const secondaryAssetKey = "equipment:spatula";
    return {
      assetKey,
      url: getAssetUrlByKey(assetKey),
      secondaryAssetKey,
      secondaryUrl: getAssetUrlByKey(secondaryAssetKey),
      accentColor: TRAIT_MAP[eq.grantsFaction]?.color ?? "#f59e0b",
    };
  }

  if (eq?.kind === "completed" && eq.recipe) {
    const assetKey = `equipment:${eq.recipe[0]}`;
    const secondaryAssetKey = `equipment:${eq.recipe[1]}`;
    return {
      assetKey,
      url: getAssetUrlByKey(assetKey),
      secondaryAssetKey,
      secondaryUrl: getAssetUrlByKey(secondaryAssetKey),
      accentColor: "#38bdf8",
    };
  }

  if (eq?.kind === "special") {
    const assetKey = SPECIAL_AGENT_EQUIP_ASSET_MAP[baseId] ?? "trait:agent";
    const secondaryAssetKey = assetKey === "trait:agent" ? "equipment:spatula" : "trait:agent";
    return {
      assetKey,
      url: getAssetUrlByKey(assetKey),
      secondaryAssetKey,
      secondaryUrl: getAssetUrlByKey(secondaryAssetKey),
      accentColor: "#f97316",
    };
  }

  if (eq?.kind === "signature") {
    // Dedicated art still needs the faction overlay and constellation badge.
    const dedicated = `equipment:${baseId}`;
    const assetKey = getAssetUrlByKey(dedicated)
      ? dedicated
      : (SIGNATURE_EQUIP_ASSET_MAP[baseId] ?? "equipment:sword");
    const secondaryAssetKey = "trait:mihoyo";
    return {
      assetKey,
      url: getAssetUrlByKey(assetKey),
      secondaryAssetKey,
      secondaryUrl: getAssetUrlByKey(secondaryAssetKey),
      badgeText: constellation > 0 ? `+${constellation}` : "专",
      accentColor: "#ec4899",
      isSignature: true,
    };
  }

  const fallbackKey = "equipment:sword";
  return {
    assetKey: fallbackKey,
    url: getAssetUrlByKey(fallbackKey),
  };
}

const COMPONENT_DOT_COLORS: Readonly<Record<string, string>> = {
  sword: "#f87171",
  rod: "#a78bfa",
  bow: "#fbbf24",
  tear: "#38bdf8",
  vest: "#94a3b8",
  cloak: "#2dd4bf",
  belt: "#4ade80",
  spatula: "#facc15",
  gloves: "#f59e0b",
};

export function resolveEquipmentDotSpec(token: string): ResolvedEquipmentDot {
  const { baseId } = parseEquipmentToken(token);
  const eq = getEquipmentDef(baseId);
  const label = getEquipmentDisplayName(token);
  const description = eq?.description ?? label;

  if (eq?.kind === "signature") {
    return {
      color: "#ec4899",
      label,
      description,
      isSignature: true,
      isCrownOrEmblem: false,
    };
  }
  if (eq?.kind === "crown" || baseId === "tactician_crown") {
    return {
      color: "#facc15",
      label,
      description,
      isSignature: false,
      isCrownOrEmblem: true,
    };
  }
  if (eq?.kind === "emblem") {
    return {
      color: (eq.grantsFaction ? TRAIT_MAP[eq.grantsFaction]?.color : undefined) ?? "#f59e0b",
      label,
      description,
      isSignature: false,
      isCrownOrEmblem: true,
    };
  }
  if (eq?.kind === "special") {
    return {
      color: "#f97316",
      label,
      description,
      isSignature: false,
      isCrownOrEmblem: false,
    };
  }
  if (eq?.kind === "completed") {
    return {
      color: "#38bdf8",
      label,
      description,
      isSignature: false,
      isCrownOrEmblem: false,
    };
  }
  return {
    color: COMPONENT_DOT_COLORS[baseId] ?? "#cbd5e1",
    label,
    description,
    isSignature: false,
    isCrownOrEmblem: false,
  };
}

const ROGUE_ITEM_FALLBACK_MAP: Readonly<
  Record<string, { assetKey: string; secondaryAssetKey?: string }>
> = {
  voice_channel_hype: { assetKey: "trait:chief" },
  keyboard_warrior_aura: { assetKey: "trait:role_warrior" },
  rookie_training_camp: { assetKey: "trait:role_warrior", secondaryAssetKey: "equipment:sword" },
  steel_nerve_shield: { assetKey: "trait:role_tank" },
  coupon_vip: { assetKey: "item:pigeon_fund" },
  armor_shred_directive: { assetKey: "equipment:bow" },
  iron_discipline: { assetKey: "equipment:vest" },
  extra_seat_pass: { assetKey: "equipment:tactician_crown" },
  gongan_secret_warrant: { assetKey: "trait:gongan", secondaryAssetKey: "equipment:spatula" },
  mihoyo_emblem_pack: { assetKey: "trait:mihoyo", secondaryAssetKey: "equipment:spatula" },
  free_market_ipo_crate: { assetKey: "trait:free_market", secondaryAssetKey: "equipment:spatula" },
  boot_camp_manual: { assetKey: "trait:rhodes" },
  supply_crate: { assetKey: "equipment:spatula", secondaryAssetKey: "item:pigeon_fund" },
  recruit_order_mihoyo: { assetKey: "trait:mihoyo" },
  recruit_order_free_market: { assetKey: "trait:free_market" },
  emergency_medkit: { assetKey: "trait:role_support" },
  quick_cash_bag: { assetKey: "item:red_envelope" },
  xp_scroll: { assetKey: "trait:role_mage" },
  forge_voucher: { assetKey: "equipment:spatula" },
};

export function resolveRogueItemIconAsset(
  itemId: string,
  options?: { shattered?: boolean },
): ResolvedIconAsset {
  if (options?.shattered) {
    const shatteredKey = `item:${itemId}_shattered`;
    const shatteredUrl = getAssetUrlByKey(shatteredKey);
    if (shatteredUrl) {
      return {
        assetKey: shatteredKey,
        url: shatteredUrl,
      };
    }
  }

  if (getAssetUrlByKey(`item:${itemId}`)) {
    const assetKey = `item:${itemId}`;
    return {
      assetKey,
      url: getAssetUrlByKey(assetKey),
    };
  }

  const def = getRogueItemDef(itemId);
  if (def?.grantsTraitPoint && MANIFEST_ASSETS[`trait:${def.grantsTraitPoint}`]) {
    const assetKey = `trait:${def.grantsTraitPoint}`;
    const secondaryAssetKey = "item:soul_gongan";
    return {
      assetKey,
      url: getAssetUrlByKey(assetKey),
      secondaryAssetKey,
      secondaryUrl: getAssetUrlByKey(secondaryAssetKey),
      accentColor: TRAIT_MAP[def.grantsTraitPoint]?.color,
    };
  }

  const mapped = ROGUE_ITEM_FALLBACK_MAP[itemId];
  if (mapped) {
    return {
      assetKey: mapped.assetKey,
      url: getAssetUrlByKey(mapped.assetKey),
      secondaryAssetKey: mapped.secondaryAssetKey,
      secondaryUrl: mapped.secondaryAssetKey ? getAssetUrlByKey(mapped.secondaryAssetKey) : null,
    };
  }

  const fallbackKey = "item:pigeon_fund";
  return {
    assetKey: fallbackKey,
    url: getAssetUrlByKey(fallbackKey),
  };
}

const TRAIT_ICON_ASSET_MAP: Readonly<
  Record<TraitId, { assetKey: string; secondaryAssetKey?: string }>
> = {
  gongan: { assetKey: "trait:gongan" },
  uesugi: { assetKey: "trait:uesugi" },
  agent: { assetKey: "trait:agent" },
  rhodes: { assetKey: "trait:rhodes" },
  wol: { assetKey: "trait:wol" },
  tarkov: { assetKey: "trait:tarkov" },
  free_market: { assetKey: "trait:free_market" },
  mihoyo: { assetKey: "trait:mihoyo" },
  guardian: { assetKey: "trait:role_tank" },
  brawler: { assetKey: "trait:role_warrior" },
  vanguard: { assetKey: "trait:role_warrior", secondaryAssetKey: "equipment:sword" },
  sniper: { assetKey: "trait:role_marksman" },
  gunner: { assetKey: "trait:role_marksman", secondaryAssetKey: "equipment:bow" },
  arcanist: { assetKey: "trait:role_mage" },
  shadow: { assetKey: "trait:role_assassin" },
  medic: { assetKey: "trait:role_support" },
  chief: { assetKey: "trait:chief" },
  nightowl: { assetKey: "item:overclock_espresso" },
  gacha: { assetKey: "item:crit_dice" },
  mecha: { assetKey: "trait:mecha" },
};

export function resolveTraitIconAsset(traitId: TraitId): ResolvedIconAsset {
  const directKey = `trait:${traitId}`;
  const url = getAssetUrlByKey(directKey);
  if (url) return { assetKey: directKey, url, accentColor: TRAIT_MAP[traitId]?.color };
  const mapped = TRAIT_ICON_ASSET_MAP[traitId];
  if (mapped) {
    return {
      assetKey: mapped.assetKey,
      url: getAssetUrlByKey(mapped.assetKey),
      secondaryAssetKey: mapped.secondaryAssetKey,
      secondaryUrl: mapped.secondaryAssetKey ? getAssetUrlByKey(mapped.secondaryAssetKey) : null,
      accentColor: TRAIT_MAP[traitId]?.color,
    };
  }
  return {
    assetKey: directKey,
    url: getAssetUrlByKey(directKey),
    accentColor: TRAIT_MAP[traitId]?.color,
  };
}

export function resolveRoleIconAsset(role: RoleId): ResolvedIconAsset {
  const assetKey = `trait:role_${role}`;
  return {
    assetKey,
    url: getAssetUrlByKey(assetKey),
  };
}

const STOCK_ICON_MAP: Readonly<Record<StockId, string>> = {
  stock_hp: "equipment:belt",
  stock_resist: "equipment:vest",
  stock_ad: "equipment:sword",
  stock_ap: "equipment:rod",
  stock_as: "equipment:bow",
  stock_pen: "trait:free_market",
};

export function resolveStockIconAsset(stockId: StockId): ResolvedIconAsset {
  const assetKey = STOCK_ICON_MAP[stockId] ?? "trait:free_market";
  return {
    assetKey,
    url: getAssetUrlByKey(assetKey),
  };
}

export function getCachedAssetImage(url: string | null | undefined): HTMLImageElement | null {
  if (!url || typeof Image === "undefined") return null;
  let img = IMAGE_CACHE.get(url);
  if (!img) {
    img = new Image();
    img.decoding = "async";
    img.src = url;
    IMAGE_CACHE.set(url, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}

function enqueueImagePreloads(urls: Iterable<string>): Promise<void> {
  if (typeof Image === "undefined") {
    return Promise.resolve();
  }

  const tasks: Promise<void>[] = [];
  for (const url of urls) {
    const existing = IMAGE_CACHE.get(url);
    if (existing && existing.complete) continue;

    const img = existing ?? new Image();
    img.decoding = "async";
    IMAGE_CACHE.set(url, img);

    tasks.push(
      new Promise<void>((resolve) => {
        const done = () => {
          img.removeEventListener("load", done);
          img.removeEventListener("error", done);
          resolve();
        };
        img.addEventListener("load", done);
        img.addEventListener("error", done);
        if (!existing) {
          img.src = url;
        }
        if (img.complete) done();
      }),
    );
  }

  return Promise.all(tasks).then(() => undefined);
}

export function preloadAutochessAssets(): Promise<void> {
  if (typeof Image === "undefined") {
    return Promise.resolve();
  }
  if (preloadPromise) {
    return preloadPromise;
  }

  const urls = new Set<string>();
  // Canvas base, static sprites, tiles, and VFX load globally; multi-frame unit_anim strips load on demand.
  for (const [key, entry] of Object.entries(MANIFEST_ASSETS)) {
    if (["equipment", "item", "trait", "unit_anim"].includes(entry.category)) continue;
    const url = getAssetUrlByKey(key);
    if (url) urls.add(url);
  }

  preloadPromise = enqueueImagePreloads(urls);
  return preloadPromise;
}

export function preloadUnitAnimAssets(
  targets: Iterable<string | ResolveUnitSpriteOptions>,
): Promise<void> {
  if (typeof Image === "undefined") {
    return Promise.resolve();
  }
  const urls = new Set<string>();
  for (const target of targets) {
    const opts = typeof target === "string" ? { unitId: target } : target;
    const anim = resolveUnitAnimAsset(opts);
    if (anim?.url) urls.add(anim.url);
  }
  if (urls.size === 0) return Promise.resolve();
  return enqueueImagePreloads(urls);
}
