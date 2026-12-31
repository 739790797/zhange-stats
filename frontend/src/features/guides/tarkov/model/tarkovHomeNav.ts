import { handbookCategoryIconUrl } from "@/features/guides/tarkov/model/tarkovItemImages";
import {
  ITEMS_BASE_PATH,
  TARKOV_HANDBOOK_ROOTS,
  handbookChildLabels,
  handbookHref,
  itemHrefFromTypes,
  itemPageBySlug,
  type TarkovHandbookRoot,
} from "@/features/guides/tarkov/model/tarkovItemTypes";
import {
  DEFAULT_TARKOV_MAP_ICON_PATH,
  TARKOV_MAP_ICON_PATHS,
} from "@/features/guides/tarkov/model/tarkovMapIcons";
import {
  selectOtherBosses,
  selectTopLevelNamedBosses,
  TARKOV_BOSS_HUB_SECTION_LABELS,
} from "@/features/guides/tarkov/model/tarkovBossKinds";

export type TarkovNavStatus = "ready" | "soon";

export type TarkovHomeLink = {
  id: string;
  label: string;
  href: string;
  status: TarkovNavStatus;
  keywords?: string[];
  icon?: string;
};

export type TarkovHomeGroup = {
  id: string;
  label: string;
  en?: string;
  items: TarkovHomeLink[];
};

export type TarkovMapCard = TarkovHomeLink & {
  english: string;
  icon: string;
  comingSoon?: boolean;
};

export type TarkovItemCard = TarkovHomeLink & {
  icon: string;
};

export type TarkovTraderCard = TarkovHomeLink & {
  english: string;
  chinese: string;
  specialty: string;
  accent: string;
};

/** BSG 商人 MongoId → tarkov.dev slug。json dump 的 sellToTrader/buyFromTrader 只给 id。 */
export const TARKOV_TRADER_BY_ID: Record<string, string> = {
  "54cb50c76803fa8b248b4571": "prapor",
  "54cb57776803fa99248b456e": "therapist",
  "579dc571d53a0658a154fbec": "fence",
  "58330581ace78e27b8b10cee": "skier",
  "5935c25fb3acc3127c3d8cd9": "peacekeeper",
  "5a7c2eca46aef81a7ca2145d": "mechanic",
  "5ac3b934156ae10c4430e83c": "ragman",
  "5c0647fdd443bc2504c2d371": "jaeger",
  "638f541a29ffd1183d187f57": "lightkeeper",
  "6617beeaa9cfa777ca915b7c": "ref",
  "656f0f98d80a697f855d34b1": "btr-driver",
};

const TRADER_MONGO_ID_RE = /^[a-f0-9]{24}$/i;

/** 商人 id / 英文名 / slug → 头像文件名用的小写 slug。 */
export function resolveTraderSlug(value: string): string {
  const raw = (value || "").trim();
  if (!raw) return "";
  if (TRADER_MONGO_ID_RE.test(raw)) {
    return TARKOV_TRADER_BY_ID[raw.toLowerCase()] || "";
  }
  return raw.toLowerCase();
}

export function traderPortraitUrl(id: string): string {
  const slug = resolveTraderSlug(id);
  if (!slug) return "";
  return `https://tarkov.dev/images/traders/${slug}-portrait.png`;
}

/** tarkov.dev 任务表 / 筛选条用的商人小图标。 */
export function traderIconUrl(id: string): string {
  const slug = resolveTraderSlug(id);
  if (!slug) return "";
  return `https://tarkov.dev/images/traders/${slug}-icon.jpg`;
}

const TRADER_NICK_RE = /\s*[（(][^）)]+[）)]\s*$/;

/** 全站商人展示名：英文。旧「Name（昵称）」回退时剥掉括号。 */
export function traderDisplayName(slug = "", fallback = ""): string {
  const key = resolveTraderSlug(slug) || slug.trim();
  const known = TARKOV_TRADERS.find((item) => item.id === key);
  if (known?.english) return known.english;
  const raw = fallback.trim();
  if (!raw) return key;
  return raw.replace(TRADER_NICK_RE, "").trim() || raw;
}

/** tarkov.dev 头像文件名（Goons 用 Knight，邪教徒用祭司）。 */
const BOSS_PORTRAIT_FILES: Record<string, string> = {
  reshala: "reshala-portrait.webp",
  killa: "killa-portrait.png",
  glukhar: "glukhar-portrait.png",
  shturman: "shturman-portrait.png",
  sanitar: "sanitar-portrait.png",
  tagilla: "tagilla-portrait.png",
  kaban: "kaban-portrait.png",
  kollontay: "kollontay-portrait.png",
  zryachiy: "zryachiy-portrait.png",
  goons: "knight-portrait.png",
  cultists: "cultist-priest-portrait.webp",
  partisan: "partisan-portrait.png",
};

export function bossPortraitUrl(id: string): string {
  const file = BOSS_PORTRAIT_FILES[id];
  return file ? `https://assets.tarkov.dev/${file}` : "";
}

export type TarkovBossRow = TarkovHomeLink & {
  map: string;
  spawn: string;
  guards: string;
  accent: string;
};

export const TARKOV_HOME_PATH = "/guides/tarkov";

export function isTarkovHomePath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  return path === TARKOV_HOME_PATH;
}

export const MAPS_HREF = "/guides/tarkov/maps";
export const TARKOV_TRADERS_PATH = "/guides/tarkov/traders";
export const TARKOV_BOSSES_PATH = "/guides/tarkov/bosses";
export const TARKOV_HIDEOUT_PATH = "/guides/tarkov/hideout";
export const TARKOV_WORKBENCH_PATH = "/guides/tarkov/workbench";
export const TARKOV_KEY_PACKS_PATH = "/guides/tarkov/key-packs";
export const TARKOV_GAME_LOGS_PATH = "/guides/tarkov/game-logs";
export const TARKOV_COLLECTION_PATH = "/guides/tarkov/collection";
export const TARKOV_ME_PATH = "/guides/tarkov/me";

export const TARKOV_ME_TAB_IDS = [
  "profile",
  "tasks",
  "keys",
  "collection",
  "hideout",
  "logs",
] as const;
export type TarkovMeTabId = (typeof TARKOV_ME_TAB_IDS)[number];

export function resolveTarkovMeTab(raw: string | null | undefined): TarkovMeTabId {
  const key = (raw || "").trim();
  if (key === "prestige") return "profile";
  if (
    key === "profile" ||
    key === "logs" ||
    key === "keys" ||
    key === "tasks" ||
    key === "collection" ||
    key === "hideout"
  ) {
    return key;
  }
  return "tasks";
}

export function tarkovMeHref(tab: TarkovMeTabId = "tasks"): string {
  return `${TARKOV_ME_PATH}?tab=${encodeURIComponent(tab)}`;
}

const PROGRESSION_HREF = "/guides/tarkov/progression";
export const TARKOV_TASKS_PATH = "/guides/tarkov/tasks";
export const TARKOV_RAID_PREP_PATH = "/guides/tarkov/raid-prep";

/** 首页短 id → json.tarkov.dev / 详情路径 slug。 */
const MAP_SLUG_ALIASES: Record<string, string> = {
  lab: "the-lab",
  streets: "streets-of-tarkov",
  labyrinth: "the-labyrinth",
};
const MAP_ID_ALIASES: Record<string, string> = {
  "the-lab": "lab",
  "streets-of-tarkov": "streets",
  "the-labyrinth": "labyrinth",
};

export function tarkovMapSlug(id: string): string {
  return MAP_SLUG_ALIASES[id] || id;
}

export function tarkovMapIdFromSlug(slug: string): string {
  const key = (slug || "").trim().toLowerCase();
  return MAP_ID_ALIASES[key] || key;
}

export function tarkovMapHref(id: string): string {
  if (id === "openworld" || id === "transits") return MAPS_HREF;
  return `${MAPS_HREF}/${encodeURIComponent(id)}`;
}

export function tarkovHideoutHref(slug?: string): string {
  const key = (slug || "").trim();
  if (!key) return TARKOV_HIDEOUT_PATH;
  return `${TARKOV_HIDEOUT_PATH}/${encodeURIComponent(key)}`;
}

export function tarkovWorkbenchHref(
  gunId?: string,
  opts?: { taskId?: string; objectiveId?: string },
): string {
  const path = gunId
    ? `${TARKOV_WORKBENCH_PATH}/${encodeURIComponent(gunId)}`
    : TARKOV_WORKBENCH_PATH;
  const params = new URLSearchParams();
  const taskId = (opts?.taskId || "").trim();
  const objectiveId = (opts?.objectiveId || "").trim();
  if (taskId) params.set("task", taskId);
  if (objectiveId) params.set("obj", objectiveId);
  const query = params.toString();
  return query ? `${path}?${params.toString()}` : path;
}

export function tarkovTaskHref(taskId: string): string {
  return `${TARKOV_TASKS_PATH}/${encodeURIComponent(taskId)}`;
}

export function tarkovRaidRoomHref(publicId: string): string {
  return `${TARKOV_RAID_PREP_PATH}/rooms/${encodeURIComponent(publicId)}`;
}

export function tarkovRaidPulseDemoHref(): string {
  return `${TARKOV_RAID_PREP_PATH}/pulse-demo`;
}

function pathIsOrUnder(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

/**
 * 攻略壳 main 是否吃满剩余高度（overflow hidden）。
 * 联机大厅 / 工作台 / 收集仓 / 地图详情依赖这条链，Leaflet 才能在确定高度里 fitBounds。
 */
export function tarkovGuideShellFills(pathname: string, meTab?: string | null): boolean {
  if (pathIsOrUnder(pathname, TARKOV_RAID_PREP_PATH)) return true;
  if (pathIsOrUnder(pathname, TARKOV_WORKBENCH_PATH)) return true;
  if (pathname.startsWith(`${MAPS_HREF}/`)) return true;
  return pathname === TARKOV_ME_PATH && resolveTarkovMeTab(meTab) === "collection";
}

export const TARKOV_MAINTAIN_MODE = "info";
export type TarkovMaintainMode = typeof TARKOV_MAINTAIN_MODE;

export function parseTarkovMaintainMode(raw: string | null | undefined): TarkovMaintainMode | "" {
  const key = (raw || "").trim();
  if (key === "info" || key === "places" || key === "nav") return "info";
  return "";
}

export function tarkovMapsMaintainHref(): string {
  return `${MAPS_HREF}?maintain=${TARKOV_MAINTAIN_MODE}`;
}

export function tarkovMapMaintainHref(id: string, mode?: TarkovMaintainMode | ""): string {
  const href = tarkovMapHref(id);
  if (!mode || href === MAPS_HREF) return href;
  return `${href}?maintain=${TARKOV_MAINTAIN_MODE}`;
}

/** 仅开发环境注册测试房间演示路由与管理员菜单入口。 */
export const TARKOV_DEV_DEMO_ENABLED: boolean = import.meta.env.DEV;

export const TARKOV_HOME_SEARCH_PRESERVED_PARAMS = [] as const;

export function isTarkovHomePathname(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  return path === TARKOV_HOME_PATH;
}

export type TarkovSiteSearchTarget = {
  to: string;
  replace: boolean;
};

/**
 * 统一两个全站搜索入口（顶栏与首页 Hero）的地址生成与历史策略：
 * - 跨页跳转（非首页进首页）：push，不携带来源页参数；
 * - 同页更新 / 清空（已在首页）：replace，仅保留白名单参数。
 */
export function resolveTarkovSiteSearchTarget(
  rawQuery: string,
  pathname: string,
  currentSearch: string | URLSearchParams = "",
): TarkovSiteSearchTarget {
  const nextQuery = rawQuery.trim();
  const onHome = isTarkovHomePathname(pathname);
  const incoming =
    currentSearch instanceof URLSearchParams
      ? currentSearch
      : new URLSearchParams(currentSearch.startsWith("?") ? currentSearch.slice(1) : currentSearch);
  const params = new URLSearchParams();
  if (onHome) {
    for (const key of TARKOV_HOME_SEARCH_PRESERVED_PARAMS) {
      for (const value of incoming.getAll(key)) {
        params.append(key, value);
      }
    }
  }
  if (nextQuery) {
    params.set("q", nextQuery);
  }
  const qs = params.toString();
  return {
    to: qs ? `${TARKOV_HOME_PATH}?${qs}` : TARKOV_HOME_PATH,
    replace: onHome,
  };
}

/**
 * 判断元素当前是否可见且可接受键盘焦点（用于 `/` 搜索快捷键目标筛选）。
 * 侧栏收起时 `.app-main--sider-collapsed` 会隐藏顶栏，直接排除隐藏顶栏内的输入框。
 */
export function isElementVisibleForFocus(el: HTMLElement | null): boolean {
  if (!el || !el.isConnected) return false;
  if (el instanceof HTMLInputElement && el.disabled) return false;
  if (el instanceof HTMLButtonElement && el.disabled) return false;
  if (el.closest(".app-main--sider-collapsed") && el.closest("header")) return false;
  let cur: HTMLElement | null = el;
  while (cur) {
    if (cur.hidden || cur.getAttribute("aria-hidden") === "true") return false;
    const style = window.getComputedStyle(cur);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse"
    ) {
      return false;
    }
    cur = cur.parentElement;
  }
  const bodyRect = document.body.getBoundingClientRect();
  if (bodyRect.width > 0 || bodyRect.height > 0) {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }
  return true;
}

export function isTarkovAdminPath(
  pathname: string,
  search = "",
  isDev: boolean = TARKOV_DEV_DEMO_ENABLED,
): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === tarkovRaidPulseDemoHref()) return isDev;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  if (!parseTarkovMaintainMode(params.get("maintain"))) return false;
  return path === MAPS_HREF || path.startsWith(`${MAPS_HREF}/`);
}

export function tarkovTraderHref(slug: string): string {
  const id = resolveTraderSlug(slug) || slug.trim();
  return `${TARKOV_TRADERS_PATH}/${encodeURIComponent(id)}`;
}

/** 首页 The Goons / 邪教徒 对应 tarkov.dev 的 knight / cultist-priest。 */
const BOSS_DETAIL_SLUG: Record<string, string> = {
  goons: "knight",
  cultists: "cultist-priest",
};

export function tarkovBossHref(id: string): string {
  const slug = BOSS_DETAIL_SLUG[id] || id;
  return `${TARKOV_BOSSES_PATH}/${encodeURIComponent(slug)}`;
}

const GOLD = "#c8932a";
const TEAL = "#4ab8b8";
const GREEN = "#7ab648";
const RED = "#d44a4a";

/** 顺序对齐 tarkov.dev/maps：中文名 localeCompare，开放世界 / 转移点垫底。 */
const MAP_DEFS: Array<{
  id: string;
  label: string;
  english: string;
  keywords?: string[];
  comingSoon?: boolean;
}> = [
  { id: "reserve", label: "储备站", english: "Reserve", keywords: ["reserve"] },
  { id: "lighthouse", label: "灯塔", english: "Lighthouse", keywords: ["lighthouse"] },
  { id: "factory", label: "工厂", english: "Factory", keywords: ["factory"] },
  { id: "shoreline", label: "海岸线", english: "Shoreline", keywords: ["shoreline"] },
  { id: "customs", label: "海关", english: "Customs", keywords: ["customs"] },
  { id: "interchange", label: "立交桥", english: "Interchange", keywords: ["interchange"] },
  { id: "terminal", label: "码头", english: "Terminal", keywords: ["terminal", "pier"] },
  { id: "labyrinth", label: "迷宫", english: "Labyrinth", keywords: ["labyrinth"] },
  { id: "icebreaker", label: "破冰船", english: "Icebreaker", keywords: ["icebreaker"] },
  { id: "woods", label: "森林", english: "Woods", keywords: ["woods"] },
  { id: "lab", label: "实验室", english: "The Lab", keywords: ["lab", "the lab"] },
  {
    id: "streets",
    label: "塔科夫街区",
    english: "Streets of Tarkov",
    keywords: ["streets", "streets of tarkov"],
  },
  {
    id: "ground-zero",
    label: "中心区",
    english: "Ground Zero",
    keywords: ["ground zero", "gz", "街区"],
  },
  {
    id: "openworld",
    label: "开放世界",
    english: "Open World",
    keywords: ["open world", "openworld"],
    comingSoon: true,
  },
  {
    id: "transits",
    label: "转移点",
    english: "Transits",
    keywords: ["transit", "transits"],
    comingSoon: true,
  },
];

export const TARKOV_MAPS: TarkovMapCard[] = MAP_DEFS.map((def) => {
  const icon = TARKOV_MAP_ICON_PATHS[def.id];
  if (!icon) {
    throw new Error(`missing tarkov map icon: ${def.id}`);
  }
  const soon = Boolean(def.comingSoon);
  return {
    ...def,
    href: soon ? MAPS_HREF : tarkovMapHref(def.id),
    status: soon ? "soon" : "ready",
    icon,
    keywords: [def.english, ...(def.keywords || [])],
  };
});

export type MapNavRow = {
  id?: string | null;
  slug?: string | null;
  name?: string | null;
  english?: string | null;
};

/**
 * 开放式地图导航构造：保留静态精选中文名与默认排序，接入接口数据时自动追加上游新增地图，
 * 绝不因未写入 TARKOV_MAPS 而静默隐藏。
 */
export function buildTarkovMapCards(
  apiMaps?: readonly MapNavRow[] | null,
  opts?: { includeSoon?: boolean },
): TarkovMapCard[] {
  const includeSoon = opts?.includeSoon !== false;
  const readyBase = TARKOV_MAPS.filter((item) => !item.comingSoon && item.status !== "soon");
  const soonBase = TARKOV_MAPS.filter((item) => Boolean(item.comingSoon) || item.status === "soon");
  if (!apiMaps?.length) {
    return includeSoon ? [...readyBase, ...soonBase] : [...readyBase];
  }
  const seenKeys = new Set<string>();
  for (const item of readyBase) {
    seenKeys.add(item.id.toLowerCase());
    seenKeys.add(tarkovMapSlug(item.id).toLowerCase());
  }
  const extras: TarkovMapCard[] = [];
  const promotedSoonIds = new Set<string>();
  for (const row of apiMaps) {
    const rawSlug = String(row.slug || row.id || "")
      .trim()
      .toLowerCase();
    if (!rawSlug) continue;
    const navId = tarkovMapIdFromSlug(rawSlug);
    const fullSlug = tarkovMapSlug(navId);
    if (seenKeys.has(rawSlug) || seenKeys.has(navId) || seenKeys.has(fullSlug)) continue;
    seenKeys.add(rawSlug);
    seenKeys.add(navId);
    seenKeys.add(fullSlug);
    const soonMatch = soonBase.find(
      (item) => item.id === navId || tarkovMapSlug(item.id) === fullSlug,
    );
    if (soonMatch) promotedSoonIds.add(soonMatch.id);
    const label = String(row.name || soonMatch?.label || row.english || rawSlug).trim() || rawSlug;
    const english =
      String(row.english || soonMatch?.english || rawSlug.replace(/-/g, " ")).trim() || rawSlug;
    extras.push({
      id: navId,
      label,
      english,
      href: tarkovMapHref(navId),
      status: "ready",
      icon: TARKOV_MAP_ICON_PATHS[navId] || soonMatch?.icon || DEFAULT_TARKOV_MAP_ICON_PATH,
      keywords: [english, rawSlug, navId, ...(soonMatch?.keywords || [])].filter(Boolean),
    });
  }
  if (!includeSoon) {
    return [...readyBase, ...extras];
  }
  const remainingSoon = soonBase.filter((item) => !promotedSoonIds.has(item.id));
  return [...readyBase, ...extras, ...remainingSoon];
}

export type TraderNavRow = {
  id?: string | null;
  slug?: string | null;
  english?: string | null;
  name?: string | null;
};

/**
 * 开放式商人导航构造：保留静态精选顺序与特色描述，自动追加上游新增商人，
 * 不因不在 TARKOV_TRADERS 静态表中而静默隐藏。
 */
export function buildTarkovTraderCards(
  apiTraders?: readonly TraderNavRow[] | null,
): TarkovTraderCard[] {
  if (!apiTraders?.length) return [...TARKOV_TRADERS];
  const seen = new Set(TARKOV_TRADERS.map((item) => item.id.toLowerCase()));
  const extras: TarkovTraderCard[] = [];
  for (const row of apiTraders) {
    const rawSlug = String(row.slug || "").trim();
    const rawId = String(row.id || "").trim();
    const slug = (resolveTraderSlug(rawSlug) || resolveTraderSlug(rawId) || rawSlug || rawId)
      .trim()
      .toLowerCase();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    const english = String(row.english || row.name || slug).trim() || slug;
    const chinese = String(row.name || "").trim();
    extras.push({
      id: slug,
      english,
      chinese: chinese && chinese !== english ? chinese : "",
      label: english,
      href: tarkovTraderHref(slug),
      status: "ready",
      keywords: [english, slug, ...(chinese && chinese !== english ? [chinese] : [])],
      specialty: "",
      accent: GOLD,
    });
  }
  return [...TARKOV_TRADERS, ...extras];
}

export type TarkovMapMark = {
  id: string;
  label: string;
  icon: string;
};

/** 用中文/英文名找回首页同款地图图标；变体图（夜间工厂、暗室、21+）复用主图。 */
export function tarkovMapMarkByName(name: string): TarkovMapMark | null {
  const text = (name || "").trim();
  if (!text) return null;
  const lowered = text.toLowerCase();
  const exact = TARKOV_MAPS.find(
    (row) => row.label === text || row.english.toLowerCase() === lowered,
  );
  if (exact) return { id: exact.id, label: text, icon: exact.icon };
  if (text === "夜间工厂" || lowered.includes("factory (night)")) {
    return {
      id: "night-factory",
      label: text,
      icon: TARKOV_MAP_ICON_PATHS.factory,
    };
  }
  const prefixed = [...TARKOV_MAPS]
    .sort((a, b) => b.label.length - a.label.length)
    .find((row) => text.startsWith(row.label) || lowered.startsWith(row.english.toLowerCase()));
  if (prefixed) return { id: prefixed.id, label: text, icon: prefixed.icon };
  return { id: "", label: text, icon: "" };
}

export const TARKOV_TRADERS: TarkovTraderCard[] = [
  {
    id: "prapor",
    english: "Prapor",
    chinese: "",
    label: "Prapor",
    href: tarkovTraderHref("prapor"),
    status: "ready",
    keywords: ["售货员", "俄商"],
    specialty: "武器 & 弹药",
    accent: GOLD,
  },
  {
    id: "therapist",
    english: "Therapist",
    chinese: "",
    label: "Therapist",
    href: tarkovTraderHref("therapist"),
    status: "ready",
    keywords: ["治疗者", "大妈", "小护士"],
    specialty: "医疗 & 任务物品",
    accent: TEAL,
  },
  {
    id: "fence",
    english: "Fence",
    chinese: "",
    label: "Fence",
    href: tarkovTraderHref("fence"),
    status: "ready",
    keywords: ["围栏", "黑商"],
    specialty: "赃物收购",
    accent: GREEN,
  },
  {
    id: "skier",
    english: "Skier",
    chinese: "",
    label: "Skier",
    href: tarkovTraderHref("skier"),
    status: "ready",
    keywords: ["滑雪者", "走私客"],
    specialty: "改件 & 装备",
    accent: TEAL,
  },
  {
    id: "peacekeeper",
    english: "Peacekeeper",
    chinese: "",
    label: "Peacekeeper",
    href: tarkovTraderHref("peacekeeper"),
    status: "ready",
    keywords: ["维和者", "美商"],
    specialty: "NATO 武器",
    accent: TEAL,
  },
  {
    id: "mechanic",
    english: "Mechanic",
    chinese: "",
    label: "Mechanic",
    href: tarkovTraderHref("mechanic"),
    status: "ready",
    keywords: ["机械师"],
    specialty: "武器改装",
    accent: GOLD,
  },
  {
    id: "ragman",
    english: "Ragman",
    chinese: "",
    label: "Ragman",
    href: tarkovTraderHref("ragman"),
    status: "ready",
    keywords: ["ragman", "服装商", "破布"],
    specialty: "护甲 & 服装",
    accent: GOLD,
  },
  {
    id: "jaeger",
    english: "Jaeger",
    chinese: "",
    label: "Jaeger",
    href: tarkovTraderHref("jaeger"),
    status: "ready",
    keywords: ["猎人", "耶格"],
    specialty: "装备 & 食物",
    accent: GOLD,
  },
  {
    id: "lightkeeper",
    english: "Lightkeeper",
    chinese: "",
    label: "Lightkeeper",
    href: tarkovTraderHref("lightkeeper"),
    status: "ready",
    keywords: ["灯塔看守", "灯塔商人"],
    specialty: "灯塔任务",
    accent: GOLD,
  },
  {
    id: "ref",
    english: "Ref",
    chinese: "",
    label: "Ref",
    href: tarkovTraderHref("ref"),
    status: "ready",
    keywords: ["裁判", "竞技场裁判", "竞技场"],
    specialty: "竞技场",
    accent: RED,
  },
  {
    id: "btr-driver",
    english: "BTR Driver",
    chinese: "",
    label: "BTR Driver",
    href: tarkovTraderHref("btr-driver"),
    status: "ready",
    keywords: ["btr", "装甲车"],
    specialty: "街头补给",
    accent: GOLD,
  },
];

/** 首页商人条与 Hub / 顶栏同一集合。 */
export const TARKOV_HOME_TRADERS: TarkovTraderCard[] = TARKOV_TRADERS;

/** PvP 常规图出生率 / 护卫，对齐 json.tarkov.dev maps（不含 Terminal / 活动图）。 */
export const TARKOV_BOSSES: TarkovBossRow[] = [
  {
    id: "reshala",
    label: "Reshala",
    href: tarkovBossHref("reshala"),
    status: "ready",
    keywords: ["沙拉"],
    map: "海关",
    spawn: "45%",
    guards: "×4",
    accent: GOLD,
  },
  {
    id: "killa",
    label: "Killa",
    href: tarkovBossHref("killa"),
    status: "ready",
    map: "立交桥",
    spawn: "45%",
    guards: "—",
    accent: GOLD,
  },
  {
    id: "glukhar",
    label: "Glukhar",
    href: tarkovBossHref("glukhar"),
    status: "ready",
    keywords: ["火车头"],
    map: "储备站",
    spawn: "30%",
    guards: "×6",
    accent: GOLD,
  },
  {
    id: "shturman",
    label: "Shturman",
    href: tarkovBossHref("shturman"),
    status: "ready",
    map: "森林",
    spawn: "45%",
    guards: "×2–3",
    accent: GREEN,
  },
  {
    id: "sanitar",
    label: "Sanitar",
    href: tarkovBossHref("sanitar"),
    status: "ready",
    map: "海岸线",
    spawn: "45%",
    guards: "×3",
    accent: GOLD,
  },
  {
    id: "tagilla",
    label: "Tagilla",
    href: tarkovBossHref("tagilla"),
    status: "ready",
    keywords: ["锤哥"],
    map: "工厂",
    spawn: "30%",
    guards: "—",
    accent: RED,
  },
  {
    id: "kaban",
    label: "Kaban",
    href: tarkovBossHref("kaban"),
    status: "ready",
    map: "塔科夫街区",
    spawn: "45%",
    guards: "×6",
    accent: GOLD,
  },
  {
    id: "kollontay",
    label: "Kollontay",
    href: tarkovBossHref("kollontay"),
    status: "ready",
    keywords: ["科隆泰"],
    map: "塔科夫街区",
    spawn: "45%",
    guards: "×4",
    accent: GOLD,
  },
  {
    id: "zryachiy",
    label: "Zryachiy",
    href: tarkovBossHref("zryachiy"),
    status: "ready",
    keywords: ["守灯人"],
    map: "灯塔",
    spawn: "100%",
    guards: "×2",
    accent: GREEN,
  },
  {
    id: "goons",
    label: "The Goons",
    href: tarkovBossHref("goons"),
    status: "ready",
    keywords: ["三狗", "三兄弟", "骑士", "大管", "鸟眼", "knight", "big pipe", "birdeye"],
    map: "游荡",
    spawn: "15%",
    guards: "×2",
    accent: GREEN,
  },
  {
    id: "cultists",
    label: "邪教徒",
    href: tarkovBossHref("cultists"),
    status: "ready",
    map: "海关/森林",
    spawn: "10%",
    guards: "×4",
    accent: GREEN,
  },
  {
    id: "partisan",
    label: "Partisan",
    href: tarkovBossHref("partisan"),
    status: "ready",
    map: "游荡",
    spawn: "10%",
    guards: "—",
    accent: GREEN,
  },
];

/** 顶栏 / 搜索兜底：游荡者、掠夺者等不进具名 Boss 列。 */
export const TARKOV_OTHER_MOBS: TarkovHomeLink[] = [
  {
    id: "rogue",
    label: "游荡者",
    href: tarkovBossHref("rogue"),
    status: "ready",
    keywords: ["exusec", "rogue"],
  },
  {
    id: "exusecfree",
    label: "游荡者（灯塔）",
    href: tarkovBossHref("exusecfree"),
    status: "ready",
    keywords: ["exusefree", "exUsecFree", "灯塔游荡者"],
  },
  {
    id: "raider",
    label: "掠夺者",
    href: tarkovBossHref("raider"),
    status: "ready",
    keywords: ["pmcbot", "raider"],
  },
];

type BossNavRow = {
  id?: string | null;
  slug?: string | null;
  name?: string | null;
  maps_label?: string | null;
  parent_ids?: string[] | null;
};

function bossNavLink(row: BossNavRow, siblings: readonly BossNavRow[]): TarkovHomeLink {
  const slug = String(row.slug || row.id || "").trim();
  const name = String(row.name || slug).trim() || "未命名";
  const sameName = siblings.filter(
    (other) => String(other.name || other.slug || "").trim() === name,
  ).length;
  const map = String(row.maps_label || "").trim();
  return {
    id: String(row.id || slug),
    label: sameName > 1 && map ? `${name}（${map}）` : name,
    href: tarkovBossHref(slug),
    status: "ready",
  };
}

/** 顶栏 BOSS 下拉：有目录用热力同一套 Boss / 非 Boss；否则静态兜底。 */
export function buildTarkovBossNavGroups(items?: readonly BossNavRow[] | null): TarkovHomeGroup[] {
  const fallback: TarkovHomeGroup[] = [
    {
      id: "boss",
      label: TARKOV_BOSS_HUB_SECTION_LABELS.boss,
      items: TARKOV_BOSSES,
    },
    {
      id: "other",
      label: TARKOV_BOSS_HUB_SECTION_LABELS.other,
      items: TARKOV_OTHER_MOBS,
    },
  ];
  if (!items?.length) return fallback;
  const named = selectTopLevelNamedBosses(items);
  const others = selectOtherBosses(items);
  const groups: TarkovHomeGroup[] = [];
  if (named.length) {
    groups.push({
      id: "boss",
      label: TARKOV_BOSS_HUB_SECTION_LABELS.boss,
      items: named.map((row) => bossNavLink(row, named)),
    });
  }
  if (others.length) {
    groups.push({
      id: "other",
      label: TARKOV_BOSS_HUB_SECTION_LABELS.other,
      items: others.map((row) => bossNavLink(row, others)),
    });
  }
  return groups.length ? groups : fallback;
}

export const TARKOV_PROGRESSION: TarkovHomeLink[] = [
  {
    id: "tasks",
    label: "任务",
    href: TARKOV_TASKS_PATH,
    status: "ready",
    keywords: ["tasks", "quests"],
  },
  { id: "achievements", label: "成就", href: PROGRESSION_HREF, status: "soon" },
  { id: "prestige", label: "声望", href: PROGRESSION_HREF, status: "soon" },
];

/** 塔科夫个人中心：个人资料 / 任务 / 钥匙 / 3×4收集 / 藏身处 / 日志路径（搜索仍收录；工具栏走顶栏入口）。 */
export const TARKOV_ME_NAV: TarkovHomeLink = {
  id: "me",
  label: "个人中心",
  href: tarkovMeHref(),
  status: "ready",
  icon: "◎",
  keywords: [
    "个人资料",
    "商人好感",
    "角色等级",
    "白边",
    "蓝边",
    "阵营",
    "USEC",
    "BEAR",
    "EOD",
    "任务管理",
    "任务树",
    "任务进度",
    "3×4收集",
    "3x4",
    "收藏家",
    "收集者",
    "收集",
    "kappa",
    "藏身处",
    "hideout",
    "模块升级",
    "钥匙管理",
    "钥匙分类",
    "钥匙分类速查",
    "钥匙用途",
    "开哪扇门",
    "任务钥匙",
    "打包",
    "门锁",
    "日志路径",
    "游戏日志",
    "日志",
    "截图",
    "目录绑定",
    "自动检测",
    "application",
  ],
};

/** 首页联机大厅入口（搜索仍收录；工具栏不再重复）。 */
export const TARKOV_RAID_PREP_NAV: TarkovHomeLink = {
  id: "raid-prep",
  label: "联机大厅",
  href: TARKOV_HOME_PATH,
  status: "ready",
  icon: "⌖",
  keywords: ["raid", "prep", "lobby", "战局", "准备", "联机", "大厅", "任务点位", "房间"],
};

/** 首页右侧工具栏。 */
export const TARKOV_TOOLS: TarkovHomeLink[] = [
  {
    id: "ammo-chart",
    label: "弹药图表筛选器",
    href: `${ITEMS_BASE_PATH}/ammo`,
    status: "ready",
    icon: "⊕",
    keywords: ["弹药对照", "穿透", "散点", "ammo", "筛选"],
  },
  {
    id: "hideout",
    label: "藏身处",
    href: TARKOV_HIDEOUT_PATH,
    status: "ready",
    icon: "⌂",
    keywords: ["藏身处", "hideout", "模块", "升级", "图鉴"],
  },
  {
    id: "key-packs",
    label: "钥匙分类",
    href: TARKOV_KEY_PACKS_PATH,
    status: "ready",
    icon: "⚿",
    keywords: ["钥匙分类", "钥匙用途", "开哪扇门", "任务钥匙", "门锁", "打包"],
  },
  {
    id: "workbench",
    label: "枪械工作台",
    href: TARKOV_WORKBENCH_PATH,
    status: "ready",
    icon: "⚒",
    keywords: ["改枪", "改装", "gunsmith", "workbench", "配件"],
  },
];

const HANDBOOK_NAV_EXTRA_KEYWORDS: Record<string, string[]> = {
  "battle-pass": ["战令文件", "赛季文件", "battle pass", "海报", "poster", "文档", "档案"],
  ammo: ["ammo", "ammobox", "ammo box", "弹药箱"],
  guns: ["melee", "knife", "grenade"],
  "weapon-mods": ["mods", "pistol grip", "suppressor", "silencer"],
  gear: ["headset", "helmet", "rig", "backpack"],
  meds: ["医疗"],
};

function handbookNavLink(root: TarkovHandbookRoot): TarkovHomeLink {
  return {
    id: root.slug,
    label: root.label,
    href: handbookHref(root),
    status: root.status,
    keywords: [
      root.slug,
      ...handbookChildLabels(root.children),
      ...(HANDBOOK_NAV_EXTRA_KEYWORDS[root.slug] || []),
    ],
  };
}

function handbookRootsBySlug(slugs: readonly string[]): TarkovHandbookRoot[] {
  return slugs.map((slug) => {
    const root = TARKOV_HANDBOOK_ROOTS.find((item) => item.slug === slug);
    if (!root) {
      throw new Error(`missing handbook root: ${slug}`);
    }
    return root;
  });
}

/**
 * 顶栏下拉分组（不是游戏手册顺序对半切）。
 * 装具：进局穿戴/射击/消耗；物资：搜刮、任务、交换。避免栏目名「物品」和大类「装备」撞名。
 */
export const TARKOV_ITEM_MENU_KIT_SLUGS = [
  "guns",
  "ammo",
  "weapon-mods",
  "gear",
  "special-equipment",
  "meds",
  "provisions",
] as const;

export const TARKOV_ITEM_MENU_LOOT_SLUGS = [
  "keys",
  "maps",
  "info-items",
  "quest-items",
  "money",
  "battle-pass",
  "barter",
] as const;

/** 顶栏物品下拉：与首页物品分区同一套一级入口。 */
export const TARKOV_ITEM_MENU_GROUPS: TarkovHomeGroup[] = [
  {
    id: "kit",
    label: "装具",
    en: "Loadout",
    items: handbookRootsBySlug(TARKOV_ITEM_MENU_KIT_SLUGS).map(handbookNavLink),
  },
  {
    id: "loot",
    label: "物资",
    en: "Loot",
    items: handbookRootsBySlug(TARKOV_ITEM_MENU_LOOT_SLUGS).map(handbookNavLink),
  },
];

export type TarkovTopNavItem = {
  id: string;
  label: string;
  href: string;
  groups?: TarkovHomeGroup[];
};

/** 构造顶栏管理员下拉；演示入口仅在开发环境注入。 */
export function buildTarkovAdminNav(isDev: boolean = TARKOV_DEV_DEMO_ENABLED): TarkovTopNavItem {
  const items: TarkovHomeLink[] = [
    {
      id: "info",
      label: "地图信息",
      href: tarkovMapsMaintainHref(),
      status: "ready",
    },
  ];
  if (isDev) {
    items.push({
      id: "pulse-demo",
      label: "测试房间",
      href: tarkovRaidPulseDemoHref(),
      status: "ready",
    });
  }
  return {
    id: "admin",
    label: "管理",
    href: tarkovMapsMaintainHref(),
    groups: [
      {
        id: "admin",
        label: "维护",
        items,
      },
    ],
  };
}

/** 顶栏管理员下拉；不进公开搜索、不进 TARKOV_TOP_NAV。 */
export const TARKOV_ADMIN_NAV: TarkovTopNavItem = buildTarkovAdminNav(TARKOV_DEV_DEMO_ENABLED);

export const TARKOV_TOP_NAV: TarkovTopNavItem[] = [
  {
    id: "maps",
    label: "地图",
    href: MAPS_HREF,
    groups: [{ id: "maps", label: "突袭地图", items: TARKOV_MAPS }],
  },
  {
    id: "items",
    label: "物品",
    href: ITEMS_BASE_PATH,
    groups: TARKOV_ITEM_MENU_GROUPS,
  },
  {
    id: "traders",
    label: "商人",
    href: TARKOV_TRADERS_PATH,
    groups: [{ id: "traders", label: "商人", items: TARKOV_TRADERS }],
  },
  {
    id: "bosses",
    label: "BOSS",
    href: TARKOV_BOSSES_PATH,
    groups: buildTarkovBossNavGroups(),
  },
  {
    id: "progression",
    label: "进度",
    href: TARKOV_TASKS_PATH,
    groups: [{ id: "progression", label: "进度", items: TARKOV_PROGRESSION }],
  },
];

export type TarkovSearchHit = TarkovHomeLink & {
  group: string;
};

function linkKeywords(link: TarkovHomeLink): string {
  return [link.label, link.id, ...(link.keywords || [])].join(" ");
}

const SEARCH_TOKEN_RE = /[0-9a-zA-Z]+|[\u4e00-\u9fff]+/g;

export function compactSearchText(text: string): string {
  return (text || "")
    .trim()
    .toLowerCase()
    .replace(/[\s\-_.·•]+/g, "");
}

export function textMatchesQuery(query: string, ...fields: Array<string | undefined>): boolean {
  const q = (query || "").trim();
  if (!q) return false;
  const compactQ = compactSearchText(q);
  const tokens = q.toLowerCase().match(SEARCH_TOKEN_RE) || [];
  const blob = fields.filter(Boolean).join(" ");
  const compactBlob = compactSearchText(blob);
  const lowerBlob = blob.toLowerCase();
  if (compactQ && compactBlob.includes(compactQ)) return true;
  if (
    tokens.length > 0 &&
    tokens.every((token) => lowerBlob.includes(token) || compactBlob.includes(token))
  ) {
    return true;
  }
  return false;
}

export type TarkovHomeItemGroup = {
  id: string;
  label: string;
  en: string;
  items: TarkovItemCard[];
};

/** 首页物品格：手册一级，图标用 handbook 分类图。 */
export const TARKOV_HOME_ITEMS: TarkovItemCard[] = TARKOV_HANDBOOK_ROOTS.map((root) => {
  const icon = handbookCategoryIconUrl(root.id);
  if (!icon) {
    throw new Error(`missing tarkov handbook icon: ${root.slug}`);
  }
  return { ...handbookNavLink(root), icon };
});

function homeItemsBySlugs(slugs: readonly string[]): TarkovItemCard[] {
  return slugs.map((slug) => {
    const item = TARKOV_HOME_ITEMS.find((card) => card.id === slug);
    if (!item) {
      throw new Error(`missing handbook card: ${slug}`);
    }
    return item;
  });
}

export const TARKOV_HOME_ITEM_GROUPS: TarkovHomeItemGroup[] = [
  {
    id: "kit",
    label: "装具",
    en: "Loadout",
    items: homeItemsBySlugs(TARKOV_ITEM_MENU_KIT_SLUGS),
  },
  {
    id: "loot",
    label: "物资",
    en: "Loot",
    items: homeItemsBySlugs(TARKOV_ITEM_MENU_LOOT_SLUGS),
  },
];

export function buildHomeSearchIndex(opts?: {
  maps?: readonly MapNavRow[] | null;
  traders?: readonly TraderNavRow[] | null;
}): TarkovSearchHit[] {
  const hits: TarkovSearchHit[] = [];
  const push = (group: string, items: TarkovHomeLink[]) => {
    for (const item of items) {
      hits.push({ ...item, group });
    }
  };
  push("工具", [TARKOV_RAID_PREP_NAV, TARKOV_ME_NAV, ...TARKOV_TOOLS]);
  push("地图", buildTarkovMapCards(opts?.maps));
  push("商人", buildTarkovTraderCards(opts?.traders));
  push("BOSS", TARKOV_BOSSES);
  push("非 Boss", TARKOV_OTHER_MOBS);
  push("进度", TARKOV_PROGRESSION);
  for (const group of TARKOV_ITEM_MENU_GROUPS) {
    push(`物品 · ${group.label}`, group.items);
  }
  return hits;
}

export function filterHomeSearch(
  query: string,
  index: TarkovSearchHit[] = buildHomeSearchIndex(),
): TarkovSearchHit[] {
  const q = query.trim();
  if (!q) return [];
  return index.filter((hit) => textMatchesQuery(q, linkKeywords(hit)));
}

const SITE_SEARCH_NAV_GROUPS = new Set(["工具", "地图", "进度", "手册分类"]);

export function isSiteSearchNavGroup(group: string): boolean {
  return SITE_SEARCH_NAV_GROUPS.has(group) || group.startsWith("物品 ·");
}

export type TarkovSiteSearchHit = {
  id: string;
  name: string;
  extra?: string;
  icon_link?: string;
  types?: string[];
  slug?: string;
};

export type TarkovResourceStatus = "available" | "unsynced" | "error" | "partial";

export type TarkovSiteSearchResult = {
  q?: string;
  items?: TarkovSiteSearchHit[];
  tasks?: TarkovSiteSearchHit[];
  traders?: TarkovSiteSearchHit[];
  bosses?: TarkovSiteSearchHit[];
  item_count?: number;
  task_count?: number;
  trader_count?: number;
  boss_count?: number;
  resource_status?: Record<string, string>;
};

export type TarkovSiteSearchRow = {
  key: string;
  href: string;
  label: string;
  extra?: string;
  icon?: string;
  soon?: boolean;
};

export type TarkovSiteSearchSection = {
  id: string;
  label: string;
  extra?: string;
  hits: TarkovSiteSearchRow[];
};

function searchSectionExtra(shown: number, total: number): string | undefined {
  if (total > shown) return `显示前 ${shown} 条 / 共 ${total}`;
  return undefined;
}

export function buildSiteSearchSections(
  q: string,
  api: TarkovSiteSearchResult | undefined,
  navIndex: TarkovSearchHit[] = buildHomeSearchIndex(),
): TarkovSiteSearchSection[] {
  const needle = q.trim();
  if (!needle) return [];
  const sections: TarkovSiteSearchSection[] = [];
  const tasks = api?.tasks ?? [];
  if (tasks.length) {
    sections.push({
      id: "tasks",
      label: "任务",
      extra: searchSectionExtra(tasks.length, api?.task_count ?? tasks.length),
      hits: tasks.map((hit) => ({
        key: `task-${hit.id}`,
        href: tarkovTaskHref(hit.id),
        label: hit.name,
        extra: hit.extra,
        icon: hit.icon_link,
      })),
    });
  }
  const items = api?.items ?? [];
  if (items.length) {
    sections.push({
      id: "items",
      label: "物品",
      extra: searchSectionExtra(items.length, api?.item_count ?? items.length),
      hits: items.map((hit) => ({
        key: `item-${hit.id}`,
        href: itemHrefFromTypes(hit.id, hit.types),
        label: hit.name,
        extra: hit.extra,
        icon: hit.icon_link,
      })),
    });
  }
  const traders = api?.traders ?? [];
  if (traders.length) {
    sections.push({
      id: "traders",
      label: "商人",
      extra: searchSectionExtra(traders.length, api?.trader_count ?? traders.length),
      hits: traders.map((hit) => ({
        key: `trader-${hit.slug || hit.id}`,
        href: tarkovTraderHref(hit.slug || hit.id),
        label: hit.name,
        extra: hit.extra,
        icon: hit.icon_link,
      })),
    });
  }
  const bosses = api?.bosses ?? [];
  if (bosses.length) {
    sections.push({
      id: "bosses",
      label: "BOSS",
      extra: searchSectionExtra(bosses.length, api?.boss_count ?? bosses.length),
      hits: bosses.map((hit) => ({
        key: `boss-${hit.slug || hit.id}`,
        href: tarkovBossHref(hit.slug || hit.id),
        label: hit.name,
        extra: hit.extra,
        icon: hit.icon_link,
      })),
    });
  }
  const navHits = filterHomeSearch(needle, navIndex).filter((hit) =>
    isSiteSearchNavGroup(hit.group),
  );
  if (navHits.length) {
    sections.push({
      id: "nav",
      label: "栏目",
      hits: navHits.map((hit) => ({
        key: `nav-${hit.group}-${hit.id}`,
        href: hit.href,
        label: hit.label,
        extra: hit.group,
        soon: hit.status === "soon",
      })),
    });
  }
  return sections;
}

/** 浏览器标签：栏目名；详情页再用物品/任务名覆盖。 */
export function tarkovPageTitle(pathname: string, search = ""): string {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === tarkovRaidPulseDemoHref()) return "测试房间";
  const maintain = parseTarkovMaintainMode(
    new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("maintain"),
  );
  if (maintain) return "地图信息";
  if (path === "/guides/tarkov") return "逃离塔科夫";
  if (path.startsWith("/guides/tarkov/tasks")) return "任务";
  if (path.startsWith("/guides/tarkov/raid-prep")) return "联机大厅";
  if (path.startsWith("/guides/tarkov/traders")) return "商人";
  if (path.startsWith("/guides/tarkov/bosses")) return "BOSS";
  if (path.startsWith("/guides/tarkov/maps")) return "地图";
  if (path.startsWith("/guides/tarkov/hideout")) return "藏身处";
  if (path.startsWith(TARKOV_WORKBENCH_PATH)) return "枪械工作台";
  if (path.startsWith(TARKOV_ME_PATH)) return "个人中心";
  if (path.startsWith(TARKOV_KEY_PACKS_PATH)) return "钥匙分类";
  if (path.startsWith(TARKOV_GAME_LOGS_PATH)) return "个人中心";
  if (path.startsWith(TARKOV_COLLECTION_PATH)) return "个人中心";
  if (path.startsWith("/guides/tarkov/progression")) return "进度";
  if (path.startsWith("/guides/tarkov/items")) {
    const seg = path.split("/")[4];
    if (seg) {
      const page = itemPageBySlug(seg);
      if (page) return page.label;
    }
    return "物品";
  }
  return "逃离塔科夫";
}

/** 顶栏高亮：物品子路径、进度下的任务页都算对应栏目激活。 */
export function isTarkovTopNavActive(
  href: string,
  pathname: string,
  extraHrefs: string[] = [],
): boolean {
  const match = (h: string) => pathname === h || pathname.startsWith(`${h}/`);
  return match(href) || extraHrefs.some(match);
}
