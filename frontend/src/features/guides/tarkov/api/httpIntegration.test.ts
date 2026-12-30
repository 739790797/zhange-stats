import { QueryClient } from "@tanstack/react-query";
import { AxiosError } from "axios";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { CATALOG_HTTP_CACHE_MAX } from "../model/tarkovCatalogHttp";
import type { TarkovGameMode } from "../model/tarkovGameMode";
import type { TarkovAmmoCatalog, TarkovCatalog, TarkovMapLoot } from "./guidesApi";

const lootPath = "/guides/tarkov/maps/factory/loot";
const lootKey = lootPath + '::{"game_mode":"pvp","loot_loose":true,"loot_containers":false}';
const pveKey = lootPath + '::{"game_mode":"pve","loot_loose":true,"loot_containers":false}';
const pvp = "/api" + lootPath + "?game_mode=pvp&loot_loose=true&loot_containers=false";
const pve = "/api" + lootPath + "?game_mode=pve&loot_loose=true&loot_containers=false";
const v1 = '"map-1"';
const v2 = '"map-2"';
const local: TarkovMapLoot = { source: "local", loot_loose: [] };
const fresh: TarkovMapLoot = { source: "fresh", loot_loose: [] };

type Reply = { status: number; data: unknown; etag?: string };
const ok = (etag: string, data: unknown): Reply => ({ status: 200, etag, data });
const unchanged = (etag: string): Reply => ({ status: 304, etag, data: "" });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.restoreAllMocks();
});

async function offline(...replies: (Reply | Promise<Reply> | AxiosError)[]) {
  // 正文、验证器和首次水合 Promise 均按模块存活，每例从一次冷启动开始。
  vi.resetModules();
  const { client } = await import("@/shared/api/http");
  const mode = await import("../model/tarkovGameMode");
  const store = await import("../model/tarkovMapFileStore");
  const { prepareTarkovRequest, handleTarkovResponse } = await import("./httpIntegration");
  const api = await import("./guidesApi");
  mode.applyRuntimeMode("pvp");
  vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const etags = new Map<string, string>();
  vi.spyOn(store, "loadAllMapFileEtags").mockResolvedValue(etags);
  const read = vi.spyOn(store, "loadMapFile").mockResolvedValue(undefined);
  const save = vi.spyOn(store, "saveMapFile").mockResolvedValue([]);

  const requests: [url: string, ifNoneMatch: unknown][] = [];
  const adapter = client.defaults.adapter;
  const requestId = client.interceptors.request.use(prepareTarkovRequest);
  const responseId = client.interceptors.response.use((res) => handleTarkovResponse(res, client));
  onTestFinished(() => {
    client.interceptors.request.eject(requestId);
    client.interceptors.response.eject(responseId);
    client.defaults.adapter = adapter;
    mode.resetTarkovGameModeRuntime();
  });
  client.defaults.adapter = async (config) => {
    // 重拉会原地删除条件头，必须在请求发出时取快照。
    expect(config.method).toBe("get");
    requests.push([client.getUri(config), config.headers.get("If-None-Match")]);
    const reply = await replies.shift();
    if (!reply) throw new Error("意外的额外请求 " + config.url);
    if (reply instanceof AxiosError) throw reply;
    const { status, etag, data } = reply;
    const headers = etag ? { etag } : {};
    const response = { config, status, statusText: String(status), headers, data };
    // 自定义 adapter 与真实传输层一样，按拦截器给出的 validateStatus 决定是否拒绝。
    if (config.validateStatus && !config.validateStatus(status)) {
      throw new AxiosError(
        String(status),
        AxiosError.ERR_BAD_RESPONSE,
        config,
        undefined,
        response,
      );
    }
    return response;
  };
  const loot = () => api.fetchTarkovMapLoot("factory", { lootLoose: true });
  return { api, loot, etags, read, save, requests, setMode: mode.applyRuntimeMode };
}

describe("塔科夫目录条件请求", () => {
  it("200 后从内存恢复 304，版本更新时同时换掉正文和条件头", async () => {
    const first: TarkovAmmoCatalog = { ammo_count: 0, items: [], note: "第一版" };
    const next = { ...first, note: "第二版" };
    const { api, requests, read, save } = await offline(
      ok('"a"', first),
      unchanged('"a"'),
      ok('"b"', next),
      unchanged('"b"'),
    );
    for (const body of [first, first, next, next]) {
      await expect(api.fetchTarkovAmmo()).resolves.toEqual(body);
    }
    const url = "/api/guides/tarkov/ammo?game_mode=pvp";
    expect(requests).toEqual([
      [url, undefined],
      [url, '"a"'],
      [url, '"a"'],
      [url, '"b"'],
    ]);
    expect(read).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("冷启动用地图验证器请求，首次 304 取本地正文，此后只读内存", async () => {
    const { loot, etags, read, requests } = await offline(unchanged(v1), unchanged(v1));
    etags.set(lootKey, v1);
    read.mockResolvedValueOnce({ etag: v1, body: local, savedAt: 100 });
    await expect(loot()).resolves.toEqual(local);
    await expect(loot()).resolves.toEqual(local);
    expect(requests).toEqual([
      [pvp, v1],
      [pvp, v1],
    ]);
    expect(read.mock.calls).toEqual([[lootKey]]);
  });

  it.each([
    { reason: "正文缺失", denied: false },
    { reason: "读取失败", denied: true },
  ])("$reason，只无条件重拉一次，后续使用新版本", async ({ denied }) => {
    const { loot, etags, read, save, requests } = await offline(
      unchanged(v1),
      ok(v2, fresh),
      unchanged(v2),
    );
    etags.set(lootKey, v1);
    if (denied) read.mockRejectedValueOnce(new Error("indexedDB unavailable"));
    await expect(loot()).resolves.toEqual(fresh);
    expect(requests).toEqual([
      [pvp, v1],
      [pvp, undefined],
    ]);
    expect(save).toHaveBeenCalledWith(lootKey, { etag: v2, body: fresh, savedAt: Date.now() });
    await expect(loot()).resolves.toEqual(fresh);
    expect(requests[2]).toEqual([pvp, v2]);
    expect(read.mock.calls).toEqual([[lootKey]]);
  });

  it("本地读取期间切至 PVE，缺失的 PVP 正文仍按原参数重拉并保存", async () => {
    const { loot, etags, read, save, setMode, requests } = await offline(
      unchanged(v1),
      ok(v2, fresh),
      unchanged('"pve"'),
    );
    etags.set(lootKey, v1);
    etags.set(pveKey, '"pve"');
    read
      .mockImplementationOnce(async () => {
        setMode("pve");
        return undefined;
      })
      .mockResolvedValueOnce({ etag: '"pve"', body: local, savedAt: 100 });
    await expect(loot()).resolves.toEqual(fresh);
    await expect(loot()).resolves.toEqual(local);
    expect(requests).toEqual([
      [pvp, v1],
      [pvp, undefined],
      [pve, '"pve"'],
    ]);
    expect(read.mock.calls).toEqual([[lootKey], [pveKey]]);
    expect(save.mock.calls).toEqual([[lootKey, { etag: v2, body: fresh, savedAt: Date.now() }]]);
  });

  it("重拉 503 向调用方传播原错误，下一次手动请求不带失效的条件头", async () => {
    const error = { detail: "地图暂不可用" };
    const { loot, etags, requests, save } = await offline(
      unchanged(v1),
      { status: 503, data: error },
      ok(v2, fresh),
    );
    etags.set(lootKey, v1);
    await expect(loot()).rejects.toMatchObject({
      isAxiosError: true,
      response: { status: 503, data: error },
    });
    expect(requests).toEqual([
      [pvp, v1],
      [pvp, undefined],
    ]);
    expect(save).not.toHaveBeenCalled();
    await expect(loot()).resolves.toEqual(fresh);
    expect(requests[2]).toEqual([pvp, undefined]);
  });

  it("重拉断网时原样抛出传输错误，不再发起第三次请求", async () => {
    const error = new AxiosError("offline", AxiosError.ERR_NETWORK);
    const { loot, etags, requests, save } = await offline(unchanged(v1), error);
    etags.set(lootKey, v1);
    await expect(loot()).rejects.toBe(error);
    expect(requests).toEqual([
      [pvp, v1],
      [pvp, undefined],
    ]);
    expect(save).not.toHaveBeenCalled();
  });

  it("无条件重拉仍收到 304 时向调用方报错，不以空串冒充地图", async () => {
    const { loot, etags, requests, save } = await offline(unchanged(v1), unchanged(v1));
    etags.set(lootKey, v1);
    await expect(loot()).rejects.toMatchObject({ isAxiosError: true, response: { status: 304 } });
    expect(requests).toEqual([
      [pvp, v1],
      [pvp, undefined],
    ]);
    expect(save).not.toHaveBeenCalled();
  });

  it("PVP 晚于 PVE 两种图层返回，各自的 Query、正文和条件头保持隔离", async () => {
    const both = "/api" + lootPath + "?game_mode=pve&loot_loose=true&loot_containers=true";
    const single = { source: "pve-loose", loot_loose: [] };
    const combined = { source: "pve-both", loot_loose: [], loot_containers: [] };
    const { promise: late, resolve: release } = deferred<Reply>();
    const { api, requests, save, setMode } = await offline(
      late,
      ok('"single"', single),
      ok('"both"', combined),
      unchanged('"single"'),
      unchanged('"both"'),
      unchanged(v2),
    );
    const queries = new QueryClient();
    onTestFinished(() => queries.clear());
    const key = (mode: TarkovGameMode, containers: boolean) => [
      "guides-tarkov-map",
      mode,
      "factory",
      "loot",
      true,
      containers,
    ];
    function fetchLayer(mode: TarkovGameMode, containers = false) {
      setMode(mode);
      return queries.fetchQuery({
        queryKey: key(mode, containers),
        queryFn: () =>
          api.fetchTarkovMapLoot("factory", { lootLoose: true, lootContainers: containers }),
      });
    }
    const pending = fetchLayer("pvp");
    try {
      await vi.waitFor(() => expect(requests).toEqual([[pvp, undefined]]), {
        timeout: 1000,
        interval: 5,
      });
      await expect(fetchLayer("pve")).resolves.toEqual(single);
      await expect(fetchLayer("pve", true)).resolves.toEqual(combined);
    } finally {
      release(ok(v2, fresh));
    }
    await expect(pending).resolves.toEqual(fresh);
    expect(queries.getQueryData(key("pvp", false))).toEqual(fresh);
    expect(queries.getQueryData(key("pve", false))).toEqual(single);
    expect(queries.getQueryData(key("pve", true))).toEqual(combined);
    const bothKey = lootPath + '::{"game_mode":"pve","loot_loose":true,"loot_containers":true}';
    expect(save.mock.calls.map(([key, record]) => [key, record.body, record.etag])).toEqual([
      [pveKey, single, '"single"'],
      [bothKey, combined, '"both"'],
      [lootKey, fresh, v2],
    ]);
    await expect(fetchLayer("pve")).resolves.toEqual(single);
    await expect(fetchLayer("pve", true)).resolves.toEqual(combined);
    await expect(fetchLayer("pvp")).resolves.toEqual(fresh);
    expect(requests).toEqual([
      [pvp, undefined],
      [pve, undefined],
      [both, undefined],
      [pve, '"single"'],
      [both, '"both"'],
      [pvp, v2],
    ]);
  });

  it.each([
    { mode: "pvp", key: lootKey, url: pvp, write: "失败" },
    { mode: "pve", key: pveKey, url: pve, write: "失败" },
    { mode: "pve", key: pveKey, url: pve, write: "延迟" },
  ] as const)(
    "$mode 写盘$write，内存容纳 80 份正文，淘汰后只重拉一次且不再使用旧地图",
    async ({ mode, key, url, write }) => {
      const page: TarkovCatalog = { item_count: 0, items: [], page: 1, page_size: 50 };
      const others = Array.from({ length: CATALOG_HTTP_CACHE_MAX - 1 }, (_, i) =>
        ok(`"item-${i}"`, page),
      );
      const { api, loot, etags, save, read, requests, setMode } = await offline(
        ok(v2, fresh),
        ...others,
        unchanged(v2),
        ok('"last"', page),
        unchanged(v2),
        ok(v2, fresh),
        unchanged(v2),
      );
      setMode(mode);
      etags.set(key, v1);
      const pendingWrite = deferred<string[]>();
      if (write === "延迟") save.mockReturnValueOnce(pendingWrite.promise);
      else save.mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"));
      read.mockResolvedValueOnce({ etag: v1, body: local, savedAt: 100 });
      await expect(loot()).resolves.toEqual(fresh);
      expect(save).toHaveBeenCalledWith(key, { etag: v2, body: fresh, savedAt: Date.now() });
      for (let i = 0; i < others.length; i++) await api.fetchTarkovItemCatalog({ q: String(i) });
      await expect(loot()).resolves.toEqual(fresh);
      expect(read).not.toHaveBeenCalled();
      await api.fetchTarkovItemCatalog({ q: "last" });
      try {
        await expect(loot()).resolves.toEqual(fresh);
      } finally {
        pendingWrite.resolve([]);
      }
      await expect(loot()).resolves.toEqual(fresh);
      expect(read.mock.calls).toEqual([[key]]);
      expect(requests).toHaveLength(85);
      expect(requests.filter(([path]) => path === url)).toEqual([
        [url, v1],
        [url, v2],
        [url, v2],
        [url, undefined],
        [url, v2],
      ]);
    },
  );

  it.each([
    { reason: "没有发送条件头", response: v1, stored: v1, unconditional: true },
    { reason: "另一标签已改写本地正文", response: v1, stored: v2 },
    { reason: "响应与本地相符但与请求不符", response: v2, stored: v2 },
    { reason: "响应与请求不符", response: v2, stored: v1 },
    { reason: "响应未带验证器", response: undefined, stored: v1 },
  ])(
    "$reason 时不采纳持久化正文，重取失败仍可手动恢复",
    async ({ response, stored, unconditional }) => {
      const { loot, etags, read, requests, save } = await offline(
        { status: 304, etag: response, data: "" },
        { status: 503, data: { detail: "地图暂不可用" } },
        ok(v2, fresh),
        unchanged(v2),
      );
      if (!unconditional) etags.set(lootKey, v1);
      read.mockResolvedValue({ etag: stored, body: local, savedAt: 200 });
      await expect(loot()).rejects.toMatchObject({ response: { status: 503 } });
      expect(save).not.toHaveBeenCalled();
      await expect(loot()).resolves.toEqual(fresh);
      await expect(loot()).resolves.toEqual(fresh);
      expect(requests).toEqual([
        [pvp, unconditional ? undefined : v1],
        [pvp, undefined],
        [pvp, undefined],
        [pvp, v2],
      ]);
    },
  );

  it("内存命中也要核对响应版本，重拉又收到 304 不回填旧正文", async () => {
    const { loot, requests } = await offline(
      ok(v1, local),
      unchanged(v2),
      unchanged(v1),
      ok(v2, fresh),
    );
    await expect(loot()).resolves.toEqual(local);
    await expect(loot()).rejects.toMatchObject({ isAxiosError: true, response: { status: 304 } });
    await expect(loot()).resolves.toEqual(fresh);
    expect(requests).toEqual([
      [pvp, undefined],
      [pvp, v1],
      [pvp, undefined],
      [pvp, undefined],
    ]);
  });

  it("读取旧记录时同一地图已有新版，迟到的回读不能覆盖新版，重取失败仍能命中新版", async () => {
    const { loot, etags, read, requests } = await offline(
      unchanged(v1),
      ok(v2, fresh),
      { status: 503, data: {} },
      unchanged(v2),
    );
    etags.set(lootKey, v1);
    const disk = deferred<void>();
    read.mockImplementationOnce(async () => {
      await disk.promise;
      return { etag: v1, body: local, savedAt: 100 };
    });
    const pending = loot();
    try {
      await vi.waitFor(() => expect(read).toHaveBeenCalledWith(lootKey), {
        timeout: 1000,
        interval: 5,
      });
      await expect(loot()).resolves.toEqual(fresh);
    } finally {
      disk.resolve();
    }
    await expect(pending).rejects.toMatchObject({ response: { status: 503 } });
    await expect(loot()).resolves.toEqual(fresh);
    expect(requests).toEqual([
      [pvp, v1],
      [pvp, v1],
      [pvp, undefined],
      [pvp, v2],
    ]);
  });

  it("重拉晚于另一次成功请求时，不把缓存和持久化版本回退", async () => {
    const retry = deferred<Reply>();
    const { loot, etags, requests, save } = await offline(
      unchanged(v1),
      retry.promise,
      ok(v2, fresh),
      unchanged(v2),
    );
    etags.set(lootKey, v1);
    const pending = loot();
    try {
      await vi.waitFor(() => expect(requests).toHaveLength(2), { timeout: 1000, interval: 5 });
      await expect(loot()).resolves.toEqual(fresh);
    } finally {
      retry.resolve(ok(v1, local));
    }
    await pending;
    await expect(loot()).resolves.toEqual(fresh);
    expect(requests).toEqual([
      [pvp, v1],
      [pvp, undefined],
      [pvp, undefined],
      [pvp, v2],
    ]);
    expect(save.mock.calls.map(([, rec]) => rec.etag)).toEqual([v2]);
  });

  for (const mode of ["pvp", "pve"] as const) {
    const key = mode === "pvp" ? lootKey : pveKey;
    const url = mode === "pvp" ? pvp : pve;

    it.each(["先", "后"])(
      mode + " 同键两次 304 都缺正文，较早的重拉%s返回也只保存第二份",
      async (order) => {
        const older = deferred<Reply>();
        const newer = deferred<Reply>();
        const { loot, etags, requests, save, setMode } = await offline(
          unchanged(v1),
          unchanged(v1),
          older.promise,
          newer.promise,
          unchanged(v2),
        );
        setMode(mode);
        etags.set(key, v1);
        const a = loot();
        const b = loot();
        await vi.waitFor(() => expect(requests).toHaveLength(4), { timeout: 1000, interval: 5 });
        if (order === "先") {
          older.resolve(ok(v1, local));
          await expect(a).resolves.toEqual(local);
          newer.resolve(ok(v2, fresh));
          await expect(b).resolves.toEqual(fresh);
        } else {
          newer.resolve(ok(v2, fresh));
          await expect(b).resolves.toEqual(fresh);
          older.resolve(ok(v1, local));
          await expect(a).resolves.toEqual(local);
        }
        await expect(loot()).resolves.toEqual(fresh);
        expect(requests).toEqual([
          [url, v1],
          [url, v1],
          [url, undefined],
          [url, undefined],
          [url, v2],
        ]);
        expect(save.mock.calls).toEqual([[key, { etag: v2, body: fresh, savedAt: Date.now() }]]);
      },
    );

    it.each(["304", "读盘"])(
      mode + " 首次重拉 503 后，同代请求的%s晚到，重拉成功仍保存并复用正文",
      async (stage) => {
        const firstMiss = deferred<undefined>();
        const late = deferred<undefined>();
        const { loot, etags, read, requests, save, setMode } = await offline(
          unchanged(v1),
          stage === "304" ? late.promise.then(() => unchanged(v1)) : unchanged(v1),
          { status: 503, data: {} },
          ok(v1, fresh),
          unchanged(v1),
        );
        setMode(mode);
        etags.set(key, v1);
        read.mockReturnValueOnce(firstMiss.promise);
        if (stage === "读盘") read.mockReturnValueOnce(late.promise);
        const first = loot();
        const second = loot();
        try {
          await vi.waitFor(
            () => {
              expect(requests).toHaveLength(2);
              expect(read).toHaveBeenCalledTimes(stage === "304" ? 1 : 2);
            },
            { timeout: 1000, interval: 5 },
          );
          firstMiss.resolve(undefined);
          await expect(first).rejects.toMatchObject({ response: { status: 503 } });
        } finally {
          late.resolve(undefined);
        }
        await expect(second).resolves.toEqual(fresh);
        expect(save.mock.calls).toEqual([[key, { etag: v1, body: fresh, savedAt: Date.now() }]]);
        await expect(loot()).resolves.toEqual(fresh);
        expect(requests).toEqual([
          [url, v1],
          [url, v1],
          [url, undefined],
          [url, undefined],
          [url, v1],
        ]);
      },
    );

    it.each(["读盘", "重拉"])(
      mode + " %s期间收到不带标签的新正文，旧重拉不得恢复条件头或写盘",
      async (stage) => {
        const late = deferred<Reply>();
        const update = { status: 200, data: fresh };
        const duringRead = stage === "读盘";
        const { loot, etags, read, requests, save, setMode } = await offline(
          unchanged(v1),
          duringRead ? update : late.promise,
          duringRead ? late.promise : update,
          ok(v2, fresh),
        );
        setMode(mode);
        etags.set(key, v1);
        const disk = deferred<void>();
        if (duringRead)
          read.mockImplementationOnce(async () => {
            await disk.promise;
            return undefined;
          });
        const pending = loot();
        try {
          await vi.waitFor(() => expect(read).toHaveBeenCalledWith(key), {
            timeout: 1000,
            interval: 5,
          });
          if (!duringRead) {
            await vi.waitFor(() => expect(requests).toHaveLength(2), {
              timeout: 1000,
              interval: 5,
            });
          }
          await expect(loot()).resolves.toEqual(fresh);
        } finally {
          disk.resolve();
          late.resolve(ok(v1, local));
        }
        await pending;
        expect(save).not.toHaveBeenCalled();
        await expect(loot()).resolves.toEqual(fresh);
        expect(requests).toEqual([
          [url, v1],
          [url, duringRead ? v1 : undefined],
          [url, undefined],
          [url, undefined],
        ]);
      },
    );
  }

  it("不带验证器的 200 不沿用旧地图的条件头", async () => {
    const { loot, requests } = await offline(
      ok(v1, local),
      { status: 200, data: fresh },
      ok(v2, fresh),
    );
    await expect(loot()).resolves.toEqual(local);
    await expect(loot()).resolves.toEqual(fresh);
    await expect(loot()).resolves.toEqual(fresh);
    expect(requests).toEqual([
      [pvp, undefined],
      [pvp, v1],
      [pvp, undefined],
    ]);
  });

  it("strips If-None-Match and rejects unexpected 304 on non-mapFile catalogRefetch", async () => {
    const { default: axios } = await import("axios");
    const { handleTarkovResponse, prepareTarkovRequest } = await import("./httpIntegration");
    const seen: Array<[string | undefined, string | undefined]> = [];
    const client = axios.create();
    client.interceptors.request.use((config) => prepareTarkovRequest(config));
    client.interceptors.response.use((res) => handleTarkovResponse(res, client));
    client.defaults.adapter = async (config) => {
      const inm = config.headers.get("If-None-Match");
      seen.push([config.url, typeof inm === "string" ? inm : undefined]);
      const status = seen.length === 1 ? 200 : 304;
      const response = {
        data: seen.length === 1 ? { items: [1] } : "",
        status,
        statusText: "",
        headers: seen.length === 1 ? { etag: '"ammo-v1"' } : {},
        config,
      };
      if (config.validateStatus && !config.validateStatus(status)) {
        throw new AxiosError(
          `Request failed with status code ${status}`,
          undefined,
          config,
          undefined,
          response,
        );
      }
      return response;
    };

    const first = await client.get("/guides/tarkov/ammo-refetch-test");
    expect(first.status).toBe(200);
    await expect(
      client.get("/guides/tarkov/ammo-refetch-test", {
        headers: { "If-None-Match": '"stale"' },
        catalogRefetch: Symbol(),
      } as never),
    ).rejects.toThrow("Request failed with status code 304");
    expect(seen).toEqual([
      ["/guides/tarkov/ammo-refetch-test", undefined],
      ["/guides/tarkov/ammo-refetch-test", undefined],
    ]);
  });
});
