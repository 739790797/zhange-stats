import type { AxiosInstance, AxiosResponse, InternalAxiosRequestConfig } from "axios";
import {
  CATALOG_HTTP_CACHE_MAX,
  catalogBodyKeysToEvict,
  catalogCacheKeyIsMapFile,
  isTarkovCatalogGet,
  isTarkovMapFileUrl,
  tarkovCatalogCacheKey,
} from "@/features/guides/tarkov/model/tarkovCatalogHttp";
import { getTarkovGameMode } from "@/features/guides/tarkov/model/tarkovGameMode";
import { localMapFileMatchesRemote } from "@/features/guides/tarkov/model/tarkovMapFileCache";
import {
  loadAllMapFileEtags,
  loadMapFile,
  saveMapFile,
} from "@/features/guides/tarkov/model/tarkovMapFileStore";

type CatalogRequest = InternalAxiosRequestConfig & {
  catalogRefetch?: symbol;
  mapVersion?: symbol;
  tarkovMode?: string;
};

type CatalogValidator = {
  etag?: string;
  version?: symbol;
  refetch?: symbol;
};

const catalogBodies = new Map<string, unknown>();
const catalogValidators = new Map<string, CatalogValidator>();
// 重拉失败只保留版本，供同代迟到的 304 接管。既不恢复条件头，也不保留正文。
const failedMapVersions = new Map<string, symbol>();
let mapFileHydrate: Promise<void> | null = null;

function currentMapVersion(key: string) {
  return catalogValidators.get(key)?.version ?? failedMapVersions.get(key);
}

function rememberCatalogBody(key: string, body: unknown) {
  catalogBodies.delete(key);
  catalogBodies.set(key, body);
  for (const evict of catalogBodyKeysToEvict([...catalogBodies.keys()], CATALOG_HTTP_CACHE_MAX)) {
    catalogBodies.delete(evict);
    if (!catalogCacheKeyIsMapFile(evict) || !catalogValidators.get(evict)?.etag) {
      catalogValidators.delete(evict);
    }
  }
}

function hydrateMapFileCache(): Promise<void> {
  if (!mapFileHydrate) {
    mapFileHydrate = loadAllMapFileEtags()
      .then((etags) => {
        for (const [key, etag] of etags) {
          catalogValidators.set(key, { etag, version: Symbol() });
        }
      })
      .catch(() => {
        /* 无 IndexedDB / 隐私模式 */
      });
  }
  return mapFileHydrate;
}

export async function prepareTarkovRequest(
  config: CatalogRequest,
): Promise<InternalAxiosRequestConfig> {
  const url = String(config.url || "");
  if (url.includes("/guides/tarkov")) {
    const mode = config.params?.game_mode ?? getTarkovGameMode();
    config.tarkovMode = String(mode);
    config.params = { game_mode: mode, ...config.params };
  }
  if (isTarkovCatalogGet(config.method, url)) {
    const key = tarkovCatalogCacheKey(url, config.params);
    const mapFile = isTarkovMapFileUrl(url);
    if (config.catalogRefetch) {
      // 其他请求可能已补入新版本。重拉仍必须无条件发出，再次 304 交给 Axios 报错。
      config.headers.delete("If-None-Match");
      config.validateStatus = (status) => status >= 200 && status < 300;
      return config;
    }
    if (mapFile) {
      await hydrateMapFileCache();
    }
    const validator = catalogValidators.get(key);
    if (mapFile) config.mapVersion = currentMapVersion(key);
    const etag = validator?.etag;
    if (etag && (catalogBodies.has(key) || mapFile)) {
      config.headers["If-None-Match"] = etag;
    }
    config.validateStatus = (status) => (status >= 200 && status < 300) || status === 304;
  }
  return config;
}

async function refetchMapFile(key: string, config: CatalogRequest, client: AxiosInstance) {
  // Axios 合并重拉配置时会复制普通对象，使用 symbol 保留同一代和单次重拉的身份。
  const refetch = Symbol();
  const version = config.mapVersion;
  if (currentMapVersion(key) === version) {
    // 缺正文时停发条件头，但同代其他 304 仍可接管重拉。每次成功响应都会换代。
    failedMapVersions.delete(key);
    catalogValidators.set(key, { version, refetch });
    catalogBodies.delete(key);
  }
  try {
    const retry: CatalogRequest = { ...config, catalogRefetch: refetch };
    return await client.request(retry);
  } finally {
    if (catalogValidators.get(key)?.refetch === refetch) {
      catalogValidators.delete(key);
      if (version) {
        failedMapVersions.set(key, version);
        const keys = [...failedMapVersions.keys()];
        for (const evict of catalogBodyKeysToEvict(keys, CATALOG_HTTP_CACHE_MAX)) {
          failedMapVersions.delete(evict);
        }
      }
    }
  }
}

export async function handleTarkovResponse(
  res: AxiosResponse,
  client: AxiosInstance,
): Promise<AxiosResponse> {
  const url = String(res.config.url || "");
  if (!isTarkovCatalogGet(res.config.method, url)) return res;
  const key = tarkovCatalogCacheKey(url, res.config.params);
  const mapFile = isTarkovMapFileUrl(url);
  const tag = res.headers?.etag ?? res.headers?.ETag;
  const etag = typeof tag === "string" ? tag.trim() : undefined;
  const config: CatalogRequest = res.config;
  if (res.status === 304) {
    const sent = config.headers.get("If-None-Match");
    const validator = catalogValidators.get(key);
    const matches =
      !mapFile ||
      (typeof sent === "string" &&
        localMapFileMatchesRemote(sent, etag) &&
        validator?.etag === sent);
    let cached = matches ? catalogBodies.get(key) : undefined;
    if (mapFile && matches && cached === undefined && validator?.version === config.mapVersion) {
      try {
        const rec = await loadMapFile(key);
        // 写盘失败或别的标签页改写后，正文可能与索引不同。读盘期间本页也可能已换代。
        if (
          rec &&
          rec.body !== undefined &&
          localMapFileMatchesRemote(rec.etag, etag) &&
          catalogValidators.get(key) === validator
        ) {
          cached = rec.body;
          rememberCatalogBody(key, rec.body);
        }
      } catch {
        /* IndexedDB 读失败时按缺正文处理 */
      }
    }
    if (cached !== undefined) {
      res.data = cached;
      return res;
    }
    if (config.catalogRefetch) return res;
    if (mapFile) return refetchMapFile(key, config, client);
    catalogValidators.delete(key);
    config.headers.delete("If-None-Match");
    const retry: CatalogRequest = { ...config, catalogRefetch: Symbol() };
    return client.request(retry);
  }
  if (mapFile) {
    if (config.catalogRefetch && catalogValidators.get(key)?.refetch !== config.catalogRefetch) {
      return res;
    }
    failedMapVersions.delete(key);
    catalogValidators.set(key, { etag, version: Symbol() });
  } else if (etag) {
    catalogValidators.set(key, { etag });
  }
  rememberCatalogBody(key, res.data);
  if (mapFile && etag) {
    void saveMapFile(key, {
      etag,
      body: res.data,
      savedAt: Date.now(),
    })
      .then((evicted) => {
        for (const itemKey of evicted) {
          if (!catalogBodies.has(itemKey) && !catalogValidators.get(itemKey)?.refetch) {
            catalogValidators.delete(itemKey);
          }
        }
      })
      .catch(() => {
        /* 配额满则下次再写 */
      });
  }
  return res;
}
