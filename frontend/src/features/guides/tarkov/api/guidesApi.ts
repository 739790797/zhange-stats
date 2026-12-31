import { CancelledError, isCancelledError, type QueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/features/auth/model/authStore";
import { getTarkovProgressSession, type TarkovProgressSession } from "../model/tarkovProgressOwner";
import { getTarkovGameMode } from "@/features/guides/tarkov/model/tarkovGameMode";
import {
  validateOutboundLocation,
  validateOutboundMapId,
  type RaidLogOutboundDiagnostic,
} from "@/features/guides/tarkov/model/tarkovGameLogs";
import {
  ledgerIdsToClear,
  loadTabQuestEpoch,
  notifyTaskLedgerStale,
} from "@/features/guides/tarkov/model/tarkovTaskTree";
import type { TarkovGameMode } from "@/features/guides/tarkov/model/tarkovGameMode";
import { client } from "../../../../shared/api/http";
import type { components } from "../../../../shared/api/generated/schema";

export type TarkovAmmoCatalog = components["schemas"]["TarkovAmmoCatalogOut"];
export type TarkovAmmoItem = components["schemas"]["TarkovAmmoItemOut"];
export type TarkovGunCatalog = components["schemas"]["TarkovGunCatalogOut"];
export type TarkovGunItem = components["schemas"]["TarkovGunItemOut"];
export type TarkovWorkbenchGun = components["schemas"]["TarkovWorkbenchGunOut"];
export type TarkovWorkbenchCalculate = components["schemas"]["TarkovWorkbenchCalculateOut"];
export type TarkovWorkbenchAllowed = components["schemas"]["TarkovWorkbenchAllowedOut"];
export type TarkovWorkbenchPair = components["schemas"]["TarkovWorkbenchPairOut"];
export type TarkovWorkbenchSlotNode = components["schemas"]["TarkovWorkbenchSlotNodeOut"];
export type TarkovWorkbenchPart = components["schemas"]["TarkovWorkbenchPartOut"];
export type TarkovWorkbenchStats = components["schemas"]["TarkovWorkbenchStatsOut"];
export type TarkovCatalog = components["schemas"]["TarkovCatalogOut"];
export type TarkovCatalogItem = components["schemas"]["TarkovCatalogItemOut"];
export type TarkovItemDetail = components["schemas"]["TarkovItemDetailOut"];
export type TarkovTaskCatalog = components["schemas"]["TarkovTaskCatalogOut"];
export type TarkovTaskListItem = components["schemas"]["TarkovTaskListItemOut"];
export type TarkovTaskDetail = components["schemas"]["TarkovTaskDetailOut"];

export async function fetchTarkovAmmo(ctx?: { signal?: AbortSignal }) {
  const { data } = await client.get<TarkovAmmoCatalog>("/guides/tarkov/ammo", {
    timeout: 120_000,
    signal: ctx?.signal,
  });
  return data;
}

export async function fetchTarkovGuns(ctx?: { signal?: AbortSignal }) {
  const { data } = await client.get<TarkovGunCatalog>("/guides/tarkov/guns", {
    timeout: 120_000,
    signal: ctx?.signal,
  });
  return data;
}

export async function fetchTarkovWorkbenchGun(gunId: string) {
  const { data } = await client.get<TarkovWorkbenchGun>(
    `/guides/tarkov/workbench/guns/${encodeURIComponent(gunId)}`,
    { timeout: 120_000 },
  );
  return data;
}

export async function fetchTarkovWorkbenchAllowed(slotIds: string[]) {
  const { data } = await client.post<TarkovWorkbenchAllowed>(
    "/guides/tarkov/workbench/slots/allowed-items",
    { slot_ids: slotIds },
    { timeout: 60_000 },
  );
  return data;
}

export async function fetchTarkovWorkbenchCalculate(opts: {
  gunId: string;
  pairs: TarkovWorkbenchPair[];
  ammoId?: string | null;
}) {
  const { data } = await client.post<TarkovWorkbenchCalculate>(
    "/guides/tarkov/workbench/calculate",
    {
      gun_id: opts.gunId,
      pairs: opts.pairs,
      ammo_id: opts.ammoId || null,
    },
    { timeout: 60_000 },
  );
  return data;
}

export type TarkovWorkbenchCommunityBuild =
  components["schemas"]["TarkovWorkbenchCommunityBuildOut"];
export type TarkovWorkbenchCommunityBuilds =
  components["schemas"]["TarkovWorkbenchCommunityBuildsOut"];
export type TarkovWorkbenchGunsmithTasks = components["schemas"]["TarkovWorkbenchGunsmithTasksOut"];
export type TarkovWorkbenchGunsmithTask = components["schemas"]["TarkovWorkbenchGunsmithTaskOut"];
export type TarkovWorkbenchGunsmithSolve = components["schemas"]["TarkovWorkbenchGunsmithSolveOut"];

export async function fetchTarkovWorkbenchCommunityBuilds(gunId: string) {
  const { data } = await client.get<TarkovWorkbenchCommunityBuilds>(
    "/guides/tarkov/workbench/community-builds",
    { params: { gun_id: gunId }, timeout: 30_000 },
  );
  return data;
}

export async function fetchTarkovWorkbenchGunsmithTasks() {
  const { data } = await client.get<TarkovWorkbenchGunsmithTasks>(
    "/guides/tarkov/workbench/gunsmith-tasks",
    { timeout: 60_000 },
  );
  return data;
}

export async function fetchTarkovWorkbenchGunsmithSolve(opts: {
  taskId: string;
  objectiveId?: string | null;
  ammoId?: string | null;
}) {
  const { data } = await client.post<TarkovWorkbenchGunsmithSolve>(
    "/guides/tarkov/workbench/gunsmith-solve",
    {
      task_id: opts.taskId,
      objective_id: opts.objectiveId || null,
      ammo_id: opts.ammoId ?? null,
    },
    { timeout: 60_000 },
  );
  return data;
}

export async function fetchTarkovItemCatalog(opts: {
  categoryIds?: string[];
  types?: string[];
  q?: string;
  page?: number;
  pageSize?: number;
}) {
  const category_ids = (opts.categoryIds || []).filter(Boolean).join(",");
  const types = (opts.types || []).filter(Boolean).join(",");
  const q = (opts.q || "").trim();
  const { data } = await client.get<TarkovCatalog>("/guides/tarkov/items", {
    params: {
      ...(category_ids ? { category_ids } : {}),
      ...(types ? { types } : {}),
      ...(q ? { q } : {}),
      page: opts.page ?? 1,
      page_size: opts.pageSize ?? 50,
    },
    timeout: 60_000,
  });
  return data;
}

export async function fetchTarkovItemCatalogAll(opts: {
  categoryIds?: string[];
  types?: string[];
  q?: string;
  signal?: AbortSignal;
}) {
  const { data } = await client.get<TarkovCatalog>("/guides/tarkov/items", {
    params: {
      ...((opts.categoryIds || []).filter(Boolean).length
        ? { category_ids: (opts.categoryIds || []).filter(Boolean).join(",") }
        : {}),
      ...((opts.types || []).filter(Boolean).length
        ? { types: (opts.types || []).filter(Boolean).join(",") }
        : {}),
      ...((opts.q || "").trim() ? { q: (opts.q || "").trim() } : {}),
      // 本地排序用：服务端一次给全量，不再并发拉几十页。
      layout: "all",
    },
    timeout: 120_000,
    signal: opts.signal,
  });
  return data;
}

export async function fetchTarkovItemDetail(itemId: string) {
  const { data } = await client.get<TarkovItemDetail>(
    `/guides/tarkov/items/${encodeURIComponent(itemId)}`,
    { timeout: 60_000 },
  );
  return data;
}

export type TarkovSiteSearch = components["schemas"]["TarkovSiteSearchOut"];

export async function fetchTarkovSiteSearch(q: string, opts?: { faction?: string }) {
  const query = (q || "").trim();
  const faction = (opts?.faction || "").trim();
  const { data } = await client.get<TarkovSiteSearch>("/guides/tarkov/search", {
    params: {
      q: query,
      ...(faction ? { faction } : {}),
    },
    timeout: 60_000,
  });
  return data;
}

export async function fetchTarkovTasks(opts: {
  q?: string;
  trader?: string;
  map?: string;
  faction?: string;
  page?: number;
  pageSize?: number;
  layout?: "table" | "all";
  signal?: AbortSignal;
}) {
  const q = (opts.q || "").trim();
  const trader = (opts.trader || "").trim();
  const map = (opts.map || "").trim();
  const faction = (opts.faction || "").trim();
  const layout = opts.layout === "all" ? "all" : undefined;
  const { data } = await client.get<TarkovTaskCatalog>("/guides/tarkov/tasks", {
    params: {
      ...(q ? { q } : {}),
      ...(trader ? { trader } : {}),
      ...(map ? { map } : {}),
      ...(faction ? { faction } : {}),
      ...(layout ? { layout } : {}),
      ...(layout === "all"
        ? {}
        : {
            page: opts.page ?? 1,
            page_size: opts.pageSize ?? 50,
          }),
    },
    timeout: 120_000,
    signal: opts.signal,
  });
  return data;
}

export type TarkovRaidPrep = components["schemas"]["TarkovRaidPrepOut"];
export type TarkovRaidPrepTask = components["schemas"]["TarkovRaidPrepTaskOut"];

export async function fetchTarkovRaidPrep(opts: {
  map: string;
  gameMode?: TarkovGameMode;
  q?: string;
  trader?: string;
  types?: string[];
  geometry?: boolean;
  ids?: string[];
}) {
  const q = (opts.q || "").trim();
  const trader = (opts.trader || "").trim();
  const types = (opts.types || []).filter(Boolean).join(",");
  const ids = (opts.ids || [])
    .map((id) => id.trim())
    .filter(Boolean)
    .join(",");
  const { data } = await client.get<TarkovRaidPrep>("/guides/tarkov/raid-prep", {
    params: {
      map: opts.map,
      ...(opts.gameMode ? { game_mode: opts.gameMode } : {}),
      ...(q ? { q } : {}),
      ...(trader ? { trader } : {}),
      ...(types ? { types } : {}),
      ...(opts.geometry === true ? { geometry: true } : {}),
      ...(ids ? { ids } : {}),
    },
    timeout: 120_000,
  });
  return data;
}

export async function fetchTarkovTaskDetail(taskId: string) {
  const { data } = await client.get<TarkovTaskDetail>(
    `/guides/tarkov/tasks/${encodeURIComponent(taskId)}`,
    { timeout: 120_000 },
  );
  return data;
}

export type TarkovTraderCatalog = components["schemas"]["TarkovTraderCatalogOut"];
export type TarkovTraderListItem = components["schemas"]["TarkovTraderListItemOut"];
export type TarkovTraderDetail = components["schemas"]["TarkovTraderDetailOut"];
export type TarkovTraderOffer = components["schemas"]["TarkovTraderOfferOut"];

export async function fetchTarkovTraders() {
  const { data } = await client.get<TarkovTraderCatalog>("/guides/tarkov/traders", {
    timeout: 180_000,
  });
  return data;
}

export async function fetchTarkovTraderDetail(
  slug: string,
  opts: {
    level?: number;
    q?: string;
    all?: boolean;
    page?: number;
    pageSize?: number;
  } = {},
) {
  const q = (opts.q || "").trim();
  const fetchAll = opts.all !== false;
  const { data } = await client.get<TarkovTraderDetail>(
    `/guides/tarkov/traders/${encodeURIComponent(slug)}`,
    {
      params: {
        ...(opts.level ? { level: opts.level } : {}),
        ...(q ? { q } : {}),
        ...(fetchAll
          ? { all: true }
          : {
              page: opts.page ?? 1,
              page_size: opts.pageSize ?? 50,
            }),
      },
      timeout: 180_000,
    },
  );
  return data;
}

export type TarkovBossCatalog = components["schemas"]["TarkovBossCatalogOut"];
export type TarkovBossListItem = components["schemas"]["TarkovBossListItemOut"];
export type TarkovBossDetail = components["schemas"]["TarkovBossDetailOut"];
export type TarkovBossGearSlot = components["schemas"]["TarkovBossGearSlotOut"];
export type TarkovBossGearItem = components["schemas"]["TarkovBossGearItemOut"];

export async function fetchTarkovBosses() {
  const { data } = await client.get<TarkovBossCatalog>("/guides/tarkov/bosses", {
    timeout: 180_000,
  });
  return data;
}

export async function fetchTarkovBossDetail(slug: string) {
  const { data } = await client.get<TarkovBossDetail>(
    `/guides/tarkov/bosses/${encodeURIComponent(slug)}`,
    { timeout: 180_000 },
  );
  return data;
}

export type TarkovMapCatalog = components["schemas"]["TarkovMapCatalogOut"];
export type TarkovMapListItem = components["schemas"]["TarkovMapListItemOut"];
export type TarkovMapDetail = components["schemas"]["TarkovMapDetailOut"];
export type TarkovMapLoot = components["schemas"]["TarkovMapLootOut"];
export type TarkovMapExtract = components["schemas"]["TarkovMapExtractOut"];
export type TarkovMapBoss = components["schemas"]["TarkovMapBossOut"];
export type TarkovMapSpawn = components["schemas"]["TarkovMapSpawnOut"];
export type TarkovMapLock = components["schemas"]["TarkovMapLockOut"];
export type TarkovMapPadlock = components["schemas"]["TarkovMapPadlockOut"];
export type TarkovMapHazard = components["schemas"]["TarkovMapHazardOut"];
export type TarkovMapSwitch = components["schemas"]["TarkovMapSwitchOut"];
export type TarkovMapStationaryWeapon = components["schemas"]["TarkovMapStationaryWeaponOut"];
export type TarkovMapBtrStop = components["schemas"]["TarkovMapBtrStopOut"];
export type TarkovMapLootContainer = components["schemas"]["TarkovMapLootContainerOut"];
export type TarkovMapLootLoose = components["schemas"]["TarkovMapLootLooseOut"];
export type TarkovMapLootLooseCategory = components["schemas"]["TarkovMapLootLooseCategoryOut"];
export type TarkovMapPlace = components["schemas"]["TarkovMapPlaceOut"];
export type TarkovMapPlaceIn = components["schemas"]["TarkovMapPlaceIn"];
export type TarkovMapPlacePatch = components["schemas"]["TarkovMapPlacePatchIn"];
export type TarkovMapPlaces = components["schemas"]["TarkovMapPlacesOut"];
export type TarkovMapPlaceSeedPreviewItem =
  components["schemas"]["TarkovMapPlaceSeedPreviewItemOut"];
export type TarkovMapPlaceSeedPreview = components["schemas"]["TarkovMapPlaceSeedPreviewOut"];
export type TarkovMapPlaceSeedOut = components["schemas"]["TarkovMapPlaceSeedOut"];
export type TarkovHideoutCatalog = components["schemas"]["TarkovHideoutCatalogOut"];
export type TarkovHideoutStation = components["schemas"]["TarkovHideoutStationOut"];
export type TarkovHideoutLevel = components["schemas"]["TarkovHideoutLevelOut"];
export type TarkovHideoutLevels = components["schemas"]["TarkovHideoutLevelsOut"];
export type TarkovProfile = components["schemas"]["TarkovProfileOut"];
export type TarkovProfileIn = components["schemas"]["TarkovProfileIn"];
export type TarkovBarter = components["schemas"]["TarkovBarterOut"];
export type TarkovCraft = components["schemas"]["TarkovCraftOut"];
export type TarkovCraftCatalog = components["schemas"]["TarkovCraftCatalogOut"];
export type TarkovKeyPacks = components["schemas"]["TarkovKeyPacksOut"];
export type TarkovKeyPackMap = components["schemas"]["TarkovKeyPackMapOut"];
export type TarkovKeyPackKey = components["schemas"]["TarkovKeyPackKeyOut"];
export type TarkovKeyOwns = components["schemas"]["TarkovKeyOwnsOut"];
export type TarkovKeyOwn = components["schemas"]["TarkovKeyOwnOut"];
export type TarkovCollection = components["schemas"]["TarkovCollectionOut"];
export type TarkovCollectionLayout = components["schemas"]["TarkovCollectionLayoutOut"];
export type TarkovCollectionLayoutIn = components["schemas"]["TarkovCollectionLayoutIn"];

export async function fetchTarkovMaps() {
  const { data } = await client.get<TarkovMapCatalog>("/guides/tarkov/maps", {
    timeout: 120_000,
  });
  return data;
}

export async function fetchTarkovMapSvg(name: string, signal?: AbortSignal): Promise<string> {
  const { data } = await client.get<string>(`/guides/tarkov/map-svg/${encodeURIComponent(name)}`, {
    responseType: "text",
    timeout: 15_000,
    signal,
  });
  return data;
}

export async function fetchTarkovMapDetail(
  slug: string,
  opts?: { lootLoose?: boolean; lootContainers?: boolean },
) {
  const { data } = await client.get<TarkovMapDetail>(
    `/guides/tarkov/maps/${encodeURIComponent(slug)}`,
    {
      timeout: 120_000,
      params: {
        loot_loose: opts?.lootLoose ?? false,
        loot_containers: opts?.lootContainers ?? false,
      },
    },
  );
  return data;
}

export async function fetchTarkovMapLoot(
  slug: string,
  opts?: { lootLoose?: boolean; lootContainers?: boolean },
) {
  const { data } = await client.get<TarkovMapLoot>(
    `/guides/tarkov/maps/${encodeURIComponent(slug)}/loot`,
    {
      timeout: 120_000,
      params: {
        loot_loose: opts?.lootLoose ?? false,
        loot_containers: opts?.lootContainers ?? false,
      },
    },
  );
  return data;
}

export async function createTarkovMapPlace(slug: string, body: TarkovMapPlaceIn) {
  const { data } = await client.post<TarkovMapPlace>(
    `/guides/tarkov/maps/${encodeURIComponent(slug)}/places`,
    body,
    { timeout: 30_000 },
  );
  return data;
}

export async function patchTarkovMapPlace(
  slug: string,
  placeId: number,
  body: TarkovMapPlacePatch,
) {
  const { data } = await client.patch<TarkovMapPlace>(
    `/guides/tarkov/maps/${encodeURIComponent(slug)}/places/${placeId}`,
    body,
    { timeout: 30_000 },
  );
  return data;
}

export async function deleteTarkovMapPlace(slug: string, placeId: number) {
  const { data } = await client.delete<TarkovMapPlaces>(
    `/guides/tarkov/maps/${encodeURIComponent(slug)}/places/${placeId}`,
    { timeout: 30_000 },
  );
  return data;
}

export async function fetchTarkovMapPlaceSeedPreview() {
  const { data } = await client.get<TarkovMapPlaceSeedPreview>(
    "/guides/tarkov/maps/places/seed-preview",
    { timeout: 30_000 },
  );
  return data;
}

export async function seedTarkovMapPlaces(
  mapKey: string,
  body: components["schemas"]["TarkovMapPlaceSeedIn"],
) {
  const { data } = await client.post<TarkovMapPlaceSeedOut>(
    `/guides/tarkov/maps/${encodeURIComponent(mapKey)}/places/seed`,
    body,
    { timeout: 30_000 },
  );
  return data;
}

export async function fetchTarkovHideout() {
  const { data } = await client.get<TarkovHideoutCatalog>("/guides/tarkov/hideout", {
    timeout: 180_000,
  });
  return data;
}

export async function fetchTarkovHideoutLevels(gameMode = getTarkovGameMode()) {
  const { data } = await client.get<TarkovHideoutLevels>("/guides/tarkov/hideout-levels", {
    params: { game_mode: gameMode },
    timeout: 30_000,
  });
  return data;
}

export async function setTarkovHideoutLevel(
  stationId: string,
  level: number,
  gameMode = getTarkovGameMode(),
) {
  const { data } = await client.put<TarkovHideoutLevels>(
    "/guides/tarkov/hideout-levels",
    { station_id: stationId, level },
    { timeout: 30_000, params: { game_mode: gameMode } },
  );
  return data;
}

export async function fetchTarkovProfile() {
  const { data } = await client.get<TarkovProfile>("/guides/tarkov/profile", {
    timeout: 30_000,
  });
  return data;
}

export async function updateTarkovProfile(body: TarkovProfileIn, gameMode = getTarkovGameMode()) {
  const { data } = await client.put<TarkovProfile>("/guides/tarkov/profile", body, {
    params: { game_mode: gameMode },
    timeout: 30_000,
  });
  return data;
}

export type TarkovMapFilters = components["schemas"]["TarkovMapFiltersOut"];

export async function fetchTarkovMapFilters() {
  const { data } = await client.get<TarkovMapFilters>("/guides/tarkov/map-filters", {
    timeout: 30_000,
  });
  return data;
}

export async function saveTarkovMapFilters(prefs: object) {
  const { data } = await client.put<TarkovMapFilters>(
    "/guides/tarkov/map-filters",
    { prefs },
    { timeout: 30_000 },
  );
  return data;
}

export async function fetchTarkovCrafts(opts?: {
  station?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}) {
  const { data } = await client.get<TarkovCraftCatalog>("/guides/tarkov/crafts", {
    params: {
      station: opts?.station,
      q: opts?.q,
      page: opts?.page ?? 1,
      page_size: opts?.pageSize ?? 100,
    },
    timeout: 180_000,
  });
  return data;
}

export async function fetchTarkovKeyPacks() {
  const { data } = await client.get<TarkovKeyPacks>("/guides/tarkov/key-packs", {
    timeout: 120_000,
  });
  return data;
}

export async function fetchTarkovKeyOwns() {
  const { data } = await client.get<TarkovKeyOwns>("/guides/tarkov/key-owns", {
    timeout: 30_000,
  });
  return data;
}

export async function mergeTarkovKeyOwns(itemIds: string[]) {
  const { data } = await client.put<TarkovKeyOwns>(
    "/guides/tarkov/key-owns",
    { item_ids: itemIds },
    { timeout: 30_000 },
  );
  return data;
}

export async function addTarkovKeyOwn(itemId: string) {
  const { data } = await client.put<TarkovKeyOwns>(
    `/guides/tarkov/key-owns/${encodeURIComponent(itemId)}`,
    {},
    { timeout: 30_000 },
  );
  return data;
}

export async function removeTarkovKeyOwn(itemId: string) {
  const { data } = await client.delete<TarkovKeyOwns>(
    `/guides/tarkov/key-owns/${encodeURIComponent(itemId)}`,
    { timeout: 30_000 },
  );
  return data;
}

export async function fetchTarkovCollection(gameMode = getTarkovGameMode()) {
  const { data } = await client.get<TarkovCollection>("/guides/tarkov/collection", {
    params: { game_mode: gameMode },
    timeout: 120_000,
  });
  return data;
}

export async function fetchTarkovCollectionLayout(
  gameMode = getTarkovGameMode(),
  signal?: AbortSignal,
) {
  const { data } = await client.get<TarkovCollectionLayout>("/guides/tarkov/collection-layout", {
    params: { game_mode: gameMode },
    signal,
    timeout: 30_000,
  });
  return data;
}

export async function saveTarkovCollectionLayout(
  body: TarkovCollectionLayoutIn,
  gameMode = getTarkovGameMode(),
  signal?: AbortSignal,
) {
  const { data } = await client.put<TarkovCollectionLayout>(
    "/guides/tarkov/collection-layout",
    body,
    { params: { game_mode: gameMode }, signal, timeout: 30_000 },
  );
  return data;
}

export type TarkovTaskDones = components["schemas"]["TarkovTaskDonesOut"];
export type TarkovTaskResetIn = components["schemas"]["TarkovTaskResetIn"];

export async function fetchTarkovTaskDones() {
  const { data } = await client.get<TarkovTaskDones>("/guides/tarkov/task-dones", {
    timeout: 30_000,
  });
  return data;
}

/** 指定模式读账号进度账（同步中途切了 PVP/PVE 也读同步开始时那个模式）。 */
export async function fetchTarkovTaskDonesFor(gameMode: TarkovGameMode) {
  const { data } = await client.get<TarkovTaskDones>("/guides/tarkov/task-dones", {
    timeout: 30_000,
    params: { game_mode: gameMode },
  });
  return data;
}

async function guardStaleLedger<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (isStaleLedgerError(error)) notifyTaskLedgerStale();
    throw error;
  }
}

function isStaleLedgerError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { response?: { status?: number } }).response?.status === 409
  );
}

type TaskWriteScope = {
  gameMode: TarkovGameMode;
  queryClient: QueryClient;
  onRecovery?: (mode: TarkovGameMode, data: TarkovTaskDones) => void;
};

type LedgerVersion = { expect_epoch: number; expect_revision: string };
type LedgerRequest = (version: LedgerVersion) => Promise<{ data: TarkovTaskDones }>;
type PendingWrite = {
  epoch: number | undefined;
  base: string | undefined;
  result: Promise<TarkovTaskDones>;
};

// 跨面板共享。同账号重新登录也不能继承上一代的请求、版本或回调。
const pendingWrites = new WeakMap<TarkovProgressSession, Map<TarkovGameMode, PendingWrite>>();

async function enqueueTaskWrite(
  { gameMode: mode, queryClient, onRecovery }: TaskWriteScope,
  requests: LedgerRequest[],
) {
  const session = getTarkovProgressSession();
  const key = ["guides-tarkov-task-dones", mode];
  const readCache = () => queryClient.getQueryData<TarkovTaskDones>(key);
  const cached = readCache();
  const epoch = loadTabQuestEpoch(mode) ?? cached?.reset_epoch;
  const base = cached?.ledger_revision;
  const current = () =>
    session.userId != null &&
    session.isCurrent() &&
    session.userId === useAuthStore.getState().user?.id &&
    (loadTabQuestEpoch(mode) ?? epoch) === epoch;
  if (!current()) throw new CancelledError();
  const queue = pendingWrites.get(session) ?? new Map<TarkovGameMode, PendingWrite>();
  pendingWrites.set(session, queue);
  const previous = queue.get(mode);
  const stopRead = () => {
    void queryClient.cancelQueries({ queryKey: key, exact: true }, { revert: false });
  };
  stopRead();

  // 只沿本页同一基线的已确认写入推进，不能从后来刷新的 Query 借用其他设备的版本。
  async function commit(): Promise<TarkovTaskDones> {
    const confirmed = previous ? await previous.result : undefined;
    if (!current()) throw new CancelledError();
    if (
      !base ||
      epoch == null ||
      cached?.reset_epoch !== epoch ||
      (previous && (previous.epoch !== epoch || previous.base !== base))
    ) {
      throw new Error("任务进度版本缺失或已变化，请刷新核对后重试");
    }
    let revision = confirmed?.ledger_revision ?? base;
    let data: TarkovTaskDones | undefined;
    for (const request of requests) {
      if (!current()) throw new CancelledError();
      const response = await request({ expect_epoch: epoch, expect_revision: revision });
      data = response.data;
      if (!current()) throw new CancelledError();
      if (
        data.reset_epoch !== epoch ||
        !data.ledger_revision ||
        data.ledger_revision === revision
      ) {
        throw new Error("任务进度版本未确认，请刷新核对后重试");
      }
      revision = data.ledger_revision;
    }
    if (!data) throw new Error("任务进度未提交");
    return data;
  }

  const entry = { epoch, base, result: commit() };
  queue.set(mode, entry);
  const latest = () => current() && queue.get(mode) === entry;
  try {
    const data = await entry.result;
    if (!latest()) throw new CancelledError();
    const seen = readCache();
    if (seen?.ledger_revision !== base || seen?.reset_epoch !== epoch) {
      throw new Error("任务进度在保存期间已更新，请核对");
    }
    stopRead();
    queryClient.setQueryData(key, data);
    return data;
  } catch (error) {
    if (!latest() || isCancelledError(error)) throw new CancelledError();
    // 前面的请求可能已经提交。只读一次，不用旧意图重试，也不把失败时的缓存当作回读。
    // 先结束早于回读的查询。之后同键的新查询可能已完成，也可能仍在途，
    // 旧回读不能覆盖它、取消它或通过 onRecovery 改回本机进度。
    await queryClient.cancelQueries({ queryKey: key, exact: true }, { revert: false });
    if (!latest()) throw new CancelledError();
    const findQuery = () => queryClient.getQueryCache().find({ queryKey: key, exact: true });
    const query = findQuery();
    const updates = query?.state.dataUpdateCount;
    const fresh = await fetchTarkovTaskDonesFor(mode).catch(() => null);
    if (!latest()) throw new CancelledError();
    if (
      findQuery() === query &&
      query?.state.dataUpdateCount === updates &&
      (!query || query.state.fetchStatus === "idle") &&
      fresh?.ledger_revision &&
      Number.isSafeInteger(fresh.reset_epoch) &&
      fresh.reset_epoch >= (epoch ?? 0)
    ) {
      queryClient.setQueryData(key, fresh);
      onRecovery?.(mode, fresh);
    }
    throw error;
  } finally {
    if (queue.get(mode) === entry) queue.delete(mode);
  }
}

/** 清空进度：服务端清掉本模式任务账。随后的日志同步按日志补回，不把点击时刻当成起点。 */
export async function clearTarkovTaskProgress(
  gameMode: TarkovGameMode,
  version: Pick<TarkovTaskDones, "reset_epoch" | "ledger_revision">,
) {
  const { data } = await client.post<TarkovTaskDones>(
    "/guides/tarkov/task-dones/clear",
    {},
    {
      timeout: 30_000,
      params: {
        game_mode: gameMode,
        expect_epoch: version.reset_epoch,
        expect_revision: version.ledger_revision,
      },
    },
  );
  return data;
}

/** 记下日志里当前模式的游戏 ProfileId（不动下限、不加 epoch）。 */
export async function recordTarkovTaskProfile(
  profileId: string,
  gameMode: TarkovGameMode,
  expectEpoch?: number,
) {
  const body: components["schemas"]["TarkovTaskProfileIn"] & { expect_epoch?: number } = {
    profile_id: profileId,
    ...(expectEpoch !== undefined ? { expect_epoch: expectEpoch } : {}),
  };
  return guardStaleLedger(
    client
      .put<TarkovTaskDones>("/guides/tarkov/task-dones/profile", body, {
        timeout: 30_000,
        params: { game_mode: gameMode },
      })
      .then((response) => response.data),
  );
}

/** 取消转生归档：清掉回放下限，任务进度保留。带本页 epoch，旧页面清不掉别处刚记下的下限。 */
export async function releaseTarkovTaskReset(gameMode: TarkovGameMode) {
  const epoch = loadTabQuestEpoch(gameMode);
  return guardStaleLedger(
    client
      .post<TarkovTaskDones>(
        "/guides/tarkov/task-dones/reset/release",
        {},
        {
          timeout: 30_000,
          params: {
            game_mode: gameMode,
            ...(epoch !== undefined ? { expect_epoch: epoch } : {}),
          },
        },
      )
      .then((response) => response.data),
  );
}

/** 带日志的同步定下回放下限（只增不减），并整表替换该模式进度账。409 = 别处已清空 / 重置，要重拉账号。 */
export async function resetTarkovTaskProgress(body: TarkovTaskResetIn, gameMode: TarkovGameMode) {
  try {
    const { data } = await client.post<TarkovTaskDones>(
      "/guides/tarkov/task-dones/reset",
      body,
      // 模式随同步开始时定死：同步途中切了 PVP/PVE 也不能写到另一个模式
      { timeout: 30_000, params: { game_mode: gameMode } },
    );
    return data;
  } catch (error) {
    if (isStaleLedgerError(error)) notifyTaskLedgerStale();
    throw error;
  }
}

type TaskDonesWritePayload = components["schemas"]["TarkovTaskDonesIn"] & {
  remove_ids?: string[];
  remove_objectives?: Array<{ task_id: string; objective_id: string }>;
};

export async function writeTaskProgressLedger(
  next: {
    done: readonly string[];
    started: readonly string[];
    failed: readonly string[];
    objectives?: Array<{ task_id: string; objective_id: string }>;
  },
  prev: { done?: readonly string[]; started?: readonly string[]; failed?: readonly string[] },
  opts: TaskWriteScope & { replace?: boolean },
) {
  const mode = opts.gameMode;
  const deletes = opts.replace ? [] : ledgerIdsToClear(prev, next);
  const body: TaskDonesWritePayload = {
    task_ids: [...next.done],
    started_ids: [...next.started],
    failed_ids: [...next.failed],
    replace: Boolean(opts.replace),
    ...(next.objectives !== undefined || opts.replace
      ? { objective_dones: (next.objectives ?? []).map((pair) => ({ ...pair })) }
      : {}),
    ...(deletes.length ? { remove_ids: deletes } : {}),
  };
  return enqueueTaskWrite(opts, [
    (version) =>
      client.put<TarkovTaskDones>(
        "/guides/tarkov/task-dones",
        { ...body, ...version },
        { timeout: 30_000, params: { game_mode: mode } },
      ),
  ]);
}

export function reopenTarkovTaskAndRemoveObjective(
  taskId: string,
  objectiveId: string,
  scope: TaskWriteScope,
) {
  const body: TaskDonesWritePayload = {
    task_ids: [],
    replace: false,
    remove_ids: [taskId],
    remove_objectives: [{ task_id: taskId, objective_id: objectiveId }],
  };
  return enqueueTaskWrite(scope, [
    (version) =>
      client.put<TarkovTaskDones>(
        "/guides/tarkov/task-dones",
        { ...body, ...version },
        { timeout: 30_000, params: { game_mode: scope.gameMode } },
      ),
  ]);
}

export function addTarkovTaskObjectiveDone(
  taskId: string,
  objectiveId: string,
  scope: TaskWriteScope,
) {
  return enqueueTaskWrite(scope, [
    (version) =>
      client.put<TarkovTaskDones>(
        `/guides/tarkov/task-dones/${encodeURIComponent(taskId)}/objectives/${encodeURIComponent(objectiveId)}`,
        {},
        { timeout: 30_000, params: { game_mode: scope.gameMode, ...version } },
      ),
  ]);
}

export function removeTarkovTaskObjectiveDone(
  taskId: string,
  objectiveId: string,
  scope: TaskWriteScope,
  reopenTask = false,
) {
  if (reopenTask) return reopenTarkovTaskAndRemoveObjective(taskId, objectiveId, scope);
  return enqueueTaskWrite(scope, [
    (version) =>
      client.delete<TarkovTaskDones>(
        `/guides/tarkov/task-dones/${encodeURIComponent(taskId)}/objectives/${encodeURIComponent(objectiveId)}`,
        { timeout: 30_000, params: { game_mode: scope.gameMode, ...version } },
      ),
  ]);
}

export async function fetchTarkovRaidLogs(opts?: { mapId?: string; limit?: number }) {
  const mapId = opts?.mapId?.trim().toLowerCase();
  const { data } = await client.get<TarkovRaidLogsList>("/guides/tarkov/raid-logs", {
    params: {
      ...(mapId ? { map_id: mapId } : {}),
      limit: opts?.limit ?? 30,
    },
    timeout: 30_000,
  });
  return data;
}

export type TarkovRaidLogsList = components["schemas"]["TarkovRaidLogsOut"];
export type TarkovRaidLog = components["schemas"]["TarkovRaidLogOut"];

export type TarkovRaidPrepState = components["schemas"]["TarkovUserRaidPrepStateOut"];

export async function fetchTarkovRaidPrepState(
  map: string,
  gameMode = getTarkovGameMode(),
  signal?: AbortSignal,
) {
  const { data } = await client.get<TarkovRaidPrepState>("/guides/tarkov/raid-prep/state", {
    params: { map, game_mode: gameMode },
    signal,
    timeout: 30_000,
  });
  return data;
}

export async function putTarkovRaidPrepState(
  map: string,
  body: {
    selected: string[];
    objective_dones?: Array<{ task_id: string; objective_id: string }>;
    key_brings?: string[];
  },
  gameMode = getTarkovGameMode(),
) {
  const { data } = await client.put<TarkovRaidPrepState>(
    "/guides/tarkov/raid-prep/state",
    {
      selected: body.selected,
      objective_dones: body.objective_dones ?? [],
      key_brings: body.key_brings ?? [],
    },
    { params: { map, game_mode: gameMode }, timeout: 30_000 },
  );
  return data;
}

export type TarkovRaidLogImport = components["schemas"]["TarkovRaidLogIn"];
export type TarkovRaidLogsImportResult = components["schemas"]["TarkovRaidLogsImportOut"] & {
  pruned?: number;
  retained?: number;
  retention_limit?: number;
  location_cleared?: number;
  map_id_cleared?: number;
};

export function sanitizeTarkovRaidLogImportRow(row: TarkovRaidLogImport): {
  row: TarkovRaidLogImport;
  diagnostics: RaidLogOutboundDiagnostic[];
} {
  const diagnostics: RaidLogOutboundDiagnostic[] = [];
  const loc = validateOutboundLocation(row.location);
  if (loc.reason) {
    diagnostics.push({
      folder: row.folder,
      raid_id: row.raid_id,
      field: "location",
      reason: loc.reason,
    });
  }
  const map = validateOutboundMapId(row.map_id);
  if (map.reason) {
    diagnostics.push({
      folder: row.folder,
      raid_id: row.raid_id,
      field: "map_id",
      reason: map.reason,
    });
  }
  if (!diagnostics.length) return { row, diagnostics };
  return {
    row: {
      ...row,
      location: loc.value,
      map_id: map.value,
    },
    diagnostics,
  };
}

export async function importTarkovRaidLogs(
  raids: TarkovRaidLogImport[],
  opts?: { replace?: boolean },
) {
  const sanitized = raids.map((row) => sanitizeTarkovRaidLogImportRow(row).row);
  const { data } = await client.post<TarkovRaidLogsImportResult>(
    "/guides/tarkov/raid-logs",
    opts?.replace ? { raids: sanitized, replace: true } : { raids: sanitized },
    { timeout: 60_000 },
  );
  return data;
}

export type TarkovRaidRoomLobby = components["schemas"]["TarkovRaidRoomLobbyOut"];
export type TarkovRaidRoomLobbyItem = components["schemas"]["TarkovRaidRoomLobbyItemOut"];
export type TarkovRaidRoomMine = components["schemas"]["TarkovRaidRoomMineOut"];
type RaidRoomPresenceRow = { clients?: readonly string[] | null };

/** 在线端只走房间 WebSocket，HTTP 快照没有这个字段。 */
export type TarkovRaidRoomDetail = Omit<
  components["schemas"]["TarkovRaidRoomDetailOut"],
  "occupants" | "members"
> & {
  occupants?: (components["schemas"]["TarkovRaidRoomOccupantOut"] & RaidRoomPresenceRow)[];
  members?: (components["schemas"]["TarkovRaidRoomMemberOut"] & RaidRoomPresenceRow)[];
};
export type TarkovRaidRoomMark = components["schemas"]["TarkovRaidRoomMarkOut"];
export type TarkovRaidRoomClaim = components["schemas"]["TarkovRaidRoomClaimOut"];
export type TarkovRaidRoomKeyBring = components["schemas"]["TarkovRaidRoomKeyBringOut"];
export type TarkovRaidRoomObjectiveDone = components["schemas"]["TarkovRaidRoomObjectiveDoneOut"];

const RAID_ROOMS = "/guides/tarkov/raid-rooms";

export async function fetchTarkovRaidRooms(
  gameMode?: string,
  opts?: { page?: number; pageSize?: number },
) {
  const { data } = await client.get<TarkovRaidRoomLobby>(RAID_ROOMS, {
    timeout: 30_000,
    params: {
      ...(gameMode ? { game_mode: gameMode } : {}),
      ...(opts?.page ? { page: opts.page } : {}),
      ...(opts?.pageSize ? { page_size: opts.pageSize } : {}),
    },
  });
  return data;
}

export async function fetchTarkovRaidRoomMine() {
  const { data } = await client.get<TarkovRaidRoomMine>(`${RAID_ROOMS}/mine`, {
    timeout: 30_000,
  });
  return data;
}

export async function keepTarkovRaidRoom(
  publicId: string,
  body: components["schemas"]["TarkovRaidRoomKeepIn"],
) {
  const { data } = await client.post<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/keep`,
    body,
    { timeout: 30_000 },
  );
  return data;
}

export async function createTarkovRaidRoom(opts?: {
  title?: string;
  password?: string;
  listed?: boolean;
  gameMode?: string;
}) {
  const body: components["schemas"]["TarkovRaidRoomCreateIn"] = {
    ...(opts?.title ? { title: opts.title } : {}),
    ...(opts?.password ? { password: opts.password } : {}),
    ...(opts?.listed !== undefined ? { listed: opts.listed } : {}),
    ...(opts?.gameMode ? { game_mode: opts.gameMode } : {}),
  };
  const { data } = await client.post<TarkovRaidRoomDetail>(RAID_ROOMS, body, {
    timeout: 30_000,
    params: opts?.gameMode ? { game_mode: opts.gameMode } : undefined,
  });
  return data;
}

export async function setTarkovRaidRoomMap(publicId: string, map: string) {
  const { data } = await client.post<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/map`,
    { map },
    { timeout: 30_000 },
  );
  return data;
}

export async function fetchTarkovRaidRoom(publicId: string) {
  const { data } = await client.get<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}`,
    { timeout: 30_000 },
  );
  return data;
}

export async function joinTarkovRaidRoom(
  publicId: string,
  opts?: {
    /** @deprecated 目标房间的 game_mode 为权威值；忽略此选项且不再随请求体发送（DEC-031）。 */
    gameMode?: string;
    password?: string;
  },
) {
  const body: { password?: string } = {};
  if (opts?.password) body.password = opts.password;
  const { data } = await client.post<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/join`,
    body,
    { timeout: 30_000 },
  );
  return data;
}

export async function putTarkovRaidRoomTaskProgress(
  publicId: string,
  body: { started_ids: string[]; done_ids: string[] },
) {
  const { data } = await client.put<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/task-progress`,
    body,
    { timeout: 30_000 },
  );
  return data;
}

export async function leaveTarkovRaidRoom(publicId: string) {
  const { data } = await client.post<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/leave`,
    {},
    { timeout: 30_000 },
  );
  return data;
}

export async function resetTarkovRaidRoom(publicId: string) {
  const { data } = await client.post<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/reset`,
    {},
    { timeout: 30_000 },
  );
  return data;
}

export async function removeTarkovRaidRoomMember(publicId: string, userId: number) {
  const { data } = await client.delete<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/members/${userId}`,
    { timeout: 30_000 },
  );
  return data;
}

export async function transferTarkovRaidRoomHost(publicId: string, userId: number) {
  const { data } = await client.post<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/host`,
    { user_id: userId },
    { timeout: 30_000 },
  );
  return data;
}

export async function claimTarkovRaidRoomTask(publicId: string, taskId: string) {
  const { data } = await client.put<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/claims/${encodeURIComponent(taskId)}`,
    {},
    { timeout: 30_000 },
  );
  return data;
}

export async function claimTarkovRaidRoomTasks(publicId: string, taskIds: string[]) {
  const { data } = await client.post<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/claims`,
    { task_ids: taskIds },
    { timeout: 30_000 },
  );
  return data;
}

export async function unclaimTarkovRaidRoomTask(publicId: string, taskId: string) {
  const { data } = await client.delete<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/claims/${encodeURIComponent(taskId)}`,
    { timeout: 30_000 },
  );
  return data;
}

export async function bringTarkovRaidRoomKey(publicId: string, itemId: string) {
  const { data } = await client.put<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/key-brings/${encodeURIComponent(itemId)}`,
    {},
    { timeout: 30_000 },
  );
  return data;
}

export async function unbringTarkovRaidRoomKey(publicId: string, itemId: string) {
  const { data } = await client.delete<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/key-brings/${encodeURIComponent(itemId)}`,
    { timeout: 30_000 },
  );
  return data;
}

export async function markTarkovRaidRoomObjectivesDone(
  publicId: string,
  items: { task_id: string; objective_id: string }[],
) {
  const { data } = await client.put<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/objective-dones`,
    { items },
    { timeout: 30_000 },
  );
  return data;
}

export async function unmarkTarkovRaidRoomObjectiveDone(
  publicId: string,
  taskId: string,
  objectiveId: string,
) {
  const { data } = await client.delete<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/objective-dones/${encodeURIComponent(taskId)}/${encodeURIComponent(objectiveId)}`,
    { timeout: 30_000 },
  );
  return data;
}

export async function addTarkovRaidRoomMark(
  publicId: string,
  body: {
    kind: "pin" | "line" | "stroke" | "text";
    floor?: string;
    x: number;
    z: number;
    x2?: number;
    z2?: number;
    points?: number[][];
    label?: string;
  },
) {
  const { data } = await client.post<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/marks`,
    body,
    { timeout: 30_000 },
  );
  return data;
}

export async function moveTarkovRaidRoomMark(
  publicId: string,
  markId: number,
  body: components["schemas"]["TarkovRaidRoomMarkMoveIn"],
) {
  const { data } = await client.patch<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/marks/${markId}`,
    body,
    { timeout: 30_000 },
  );
  return data;
}

export async function removeTarkovRaidRoomMark(publicId: string, markId: number) {
  const { data } = await client.delete<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/marks/${markId}`,
    { timeout: 30_000 },
  );
  return data;
}

export async function undoTarkovRaidRoomMark(publicId: string) {
  const { data } = await client.delete<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/marks/undo`,
    { timeout: 30_000 },
  );
  return data;
}

export async function clearTarkovRaidRoomMarks(publicId: string) {
  const { data } = await client.post<TarkovRaidRoomDetail>(
    `${RAID_ROOMS}/${encodeURIComponent(publicId)}/marks/clear`,
    {},
    { timeout: 30_000 },
  );
  return data;
}

export function tarkovRaidRoomWsUrl(publicId: string) {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/api/guides/tarkov/raid-rooms/${encodeURIComponent(publicId)}/ws`;
}

export type TarkovGoonTracker = components["schemas"]["TarkovGoonTrackerOut"];

export async function fetchTarkovGoons(ctx?: { signal?: AbortSignal }) {
  const { data } = await client.get<TarkovGoonTracker>("/guides/tarkov/goons", {
    timeout: 20_000,
    signal: ctx?.signal,
  });
  return data;
}

export function tarkovGoonsWsUrl() {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/api/guides/tarkov/goons/ws`;
}

export type TarkovOnlinePlayers = components["schemas"]["TarkovOnlinePlayersOut"];
export type TarkovOnlinePlayerPoint = components["schemas"]["TarkovOnlinePlayerPointOut"];
export type TarkovOnlinePlayersRange = "today" | "week";
export type TarkovTraderRestock = components["schemas"]["TarkovTraderRestockOut"];
export type TarkovTraderRestockItem = components["schemas"]["TarkovTraderRestockItemOut"];
export type TarkovPrestigeCatalog = components["schemas"]["TarkovPrestigeCatalogOut"];
export type TarkovPrestigeTierOut = components["schemas"]["TarkovPrestigeTierOut"];
export type TarkovPrestigeConditionOut = components["schemas"]["TarkovPrestigeConditionOut"];
export type TarkovPrestigeTransferOut = components["schemas"]["TarkovPrestigeTransferSettingsOut"];
export type TarkovPrestigeTaskSpecOut = components["schemas"]["TarkovPrestigeTaskSpecOut"];
export type TarkovPrestigeItemObjectiveOut =
  components["schemas"]["TarkovPrestigeTaskItemObjectiveOut"];
export type TarkovPeerPrestigeObservationIn =
  components["schemas"]["TarkovPeerPrestigeObservationIn"];
export type TarkovPeerPrestigeObservationsOut =
  components["schemas"]["TarkovPeerPrestigeObservationsOut"];

export async function fetchTarkovPrestige(ctx?: { signal?: AbortSignal }) {
  const { data } = await client.get<TarkovPrestigeCatalog>("/guides/tarkov/prestige", {
    timeout: 120_000,
    signal: ctx?.signal,
  });
  return data;
}

export async function reportTarkovPeerPrestiges(
  observations: TarkovPeerPrestigeObservationIn[],
  gameMode = getTarkovGameMode(),
) {
  const { data } = await client.post<TarkovPeerPrestigeObservationsOut>(
    "/guides/tarkov/prestige/observations",
    { observations },
    {
      params: { game_mode: gameMode },
      timeout: 30_000,
    },
  );
  return data;
}

export async function fetchTarkovOnlinePlayers(opts?: {
  range?: TarkovOnlinePlayersRange;
  signal?: AbortSignal;
}) {
  const { data } = await client.get<TarkovOnlinePlayers>("/guides/tarkov/online-players", {
    params: { range: opts?.range ?? "today" },
    timeout: 20_000,
    signal: opts?.signal,
  });
  return data;
}

export async function fetchTarkovTraderRestock(ctx?: { signal?: AbortSignal }) {
  const { data } = await client.get<TarkovTraderRestock>("/guides/tarkov/traders/restock", {
    timeout: 20_000,
    signal: ctx?.signal,
  });
  return data;
}
