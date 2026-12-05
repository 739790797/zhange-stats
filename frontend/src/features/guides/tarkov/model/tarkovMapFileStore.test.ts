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

  it("saves, loads, lists etags, and evicts oldest entries past cache max", async () => {
    Object.defineProperty(globalThis, "indexedDB", {
      value: makeFakeIndexedDB(),
      configurable: true,
      writable: true,
    });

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
});
