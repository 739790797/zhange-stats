import { afterEach, describe, expect, it } from "vitest";
import { loadAllMapFileEtags, loadMapFile, saveMapFile } from "./tarkovMapFileStore";

type StoreMap = Map<string, unknown>;

function makeFakeIndexedDB() {
  const stores = new Map<string, StoreMap>();

  const makeReq = <T>(run: () => T): IDBRequest<T> => {
    const req: {
      result?: T;
      error?: DOMException | null;
      onsuccess: ((ev: Event) => void) | null;
      onerror: ((ev: Event) => void) | null;
    } = { onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = run();
        req.onsuccess?.(new Event("success"));
      } catch (err) {
        req.error = err as DOMException;
        req.onerror?.(new Event("error"));
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  const makeStore = (name: string) => {
    const map = stores.get(name)!;
    return {
      get: (key: string) => makeReq(() => map.get(key)),
      put: (val: unknown, key: string) =>
        makeReq(() => {
          map.set(key, val);
          return key;
        }),
      delete: (key: string) =>
        makeReq(() => {
          map.delete(key);
          return undefined;
        }),
      getAllKeys: () => makeReq(() => [...map.keys()]),
      getAll: () => makeReq(() => [...map.values()]),
    };
  };

  const db = {
    objectStoreNames: {
      contains: (name: string) => stores.has(name),
    },
    createObjectStore: (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      return makeStore(name);
    },
    transaction: () => {
      const tx: {
        oncomplete: ((ev: Event) => void) | null;
        onerror: ((ev: Event) => void) | null;
        onabort: ((ev: Event) => void) | null;
        objectStore: (name: string) => ReturnType<typeof makeStore>;
      } = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: (name: string) => makeStore(name),
      };
      setTimeout(() => tx.oncomplete?.(new Event("complete")), 0);
      return tx;
    },
    close: () => undefined,
  };

  return {
    open: () => {
      const req: {
        result: typeof db;
        transaction: null;
        onupgradeneeded: ((ev: { oldVersion: number }) => void) | null;
        onsuccess: ((ev: Event) => void) | null;
        onerror: ((ev: Event) => void) | null;
      } = {
        result: db,
        transaction: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        if (!stores.has("files")) {
          req.onupgradeneeded?.({ oldVersion: 0 });
        }
        req.onsuccess?.(new Event("success"));
      });
      return req;
    },
  };
}

describe("tarkovMapFileStore", () => {
  const originalIndexedDB = globalThis.indexedDB;

  function useFakeIndexedDB() {
    Object.defineProperty(globalThis, "indexedDB", {
      value: makeFakeIndexedDB(),
      configurable: true,
      writable: true,
    });
  }

  afterEach(() => {
    Object.defineProperty(globalThis, "indexedDB", {
      value: originalIndexedDB,
      configurable: true,
      writable: true,
    });
  });

  it("rejects cleanly when indexedDB is unavailable", async () => {
    Object.defineProperty(globalThis, "indexedDB", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    await expect(loadAllMapFileEtags()).rejects.toThrow("indexedDB unavailable");
  });

  it("saves, loads and lists etags", async () => {
    useFakeIndexedDB();

    await saveMapFile("customs.svg", {
      etag: "e1",
      savedAt: 100,
      body: "<svg/>",
    });
    await saveMapFile("woods.svg", {
      etag: "e2",
      savedAt: 200,
      body: "<svg/>",
    });

    const loaded = await loadMapFile("customs.svg");
    expect(loaded?.etag).toBe("e1");
    expect(await loadMapFile("missing.svg")).toBeUndefined();

    const etags = await loadAllMapFileEtags();
    expect(etags.get("customs.svg")).toBe("e1");
    expect(etags.get("woods.svg")).toBe("e2");
  });

  it("不使用旧记录中的空白验证器，保留其他有效记录", async () => {
    useFakeIndexedDB();
    await saveMapFile("old", { etag: "  ", savedAt: 1, body: "old" });
    await saveMapFile("good", { etag: 'W/"2"', savedAt: 2, body: "good" });
    expect(await loadAllMapFileEtags()).toEqual(new Map([["good", 'W/"2"']]));
    expect(await loadMapFile("old")).toBeUndefined();
    expect((await loadMapFile("good"))?.body).toBe("good");
  });

  it("第 65 份地图只淘汰最早的正文和对应验证器", async () => {
    useFakeIndexedDB();
    await Promise.all(
      Array.from({ length: 64 }, (_, index) => {
        const i = index + 1;
        return saveMapFile(String(i), { etag: String(i), savedAt: i, body: i });
      }),
    );
    expect((await loadAllMapFileEtags()).size).toBe(64);
    expect((await loadMapFile("1"))?.body).toBe(1);
    expect(await saveMapFile("65", { etag: "65", savedAt: 65, body: 65 })).toEqual(["1"]);
    const tags = await loadAllMapFileEtags();
    expect(tags.size).toBe(64);
    expect(tags.has("1")).toBe(false);
    expect(await loadMapFile("1")).toBeUndefined();
    for (const key of ["2", "65"]) {
      expect(tags.get(key)).toBe(key);
      expect((await loadMapFile(key))?.body).toBe(Number(key));
    }
  });
});
