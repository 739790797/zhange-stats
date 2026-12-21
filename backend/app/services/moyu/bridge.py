"""摸鱼合集云端存档注入与浏览器存储桥接脚本。

在服务端返回游戏入口 HTML 时注入 window.__ZHANGE_MOYU_BOOTSTRAP__ 与同步加载的
/api/moyu/bridge.js，使游戏中的 localStorage 与 IndexedDB（如 Bitburner）完全由本站数据库承载。
"""

from __future__ import annotations

import json
import re
from typing import Any

_HEAD_OPEN_RE = re.compile(r"<head(?:\s[^>]*)?>", re.IGNORECASE)


def _safe_inline_json(payload: dict[str, Any]) -> str:
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    return (
        text.replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("&", "\\u0026")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def inject_save_bridge(
    html_text: str,
    *,
    game_id: str,
    save_snapshot: dict[str, Any],
    default_storage: dict[str, str] | None = None,
) -> str:
    merged_storage = dict(save_snapshot.get("storage") or {})
    if default_storage:
        for key, value in default_storage.items():
            merged_storage.setdefault(key, value)
    bootstrap = {
        "gameId": game_id,
        "revision": int(save_snapshot.get("revision") or 0),
        "exists": bool(save_snapshot.get("exists")),
        "storage": merged_storage,
        "indexeddb": save_snapshot.get("indexeddb"),
        "saveBytes": int(save_snapshot.get("save_bytes") or 0),
        "updatedAt": save_snapshot.get("updated_at"),
        "csrfCookieName": "zhange_csrf",
    }
    snippet = (
        f"<script>window.__ZHANGE_MOYU_BOOTSTRAP__={_safe_inline_json(bootstrap)};</script>"
        '<script src="/api/moyu/bridge.js"></script>'
    )
    match = _HEAD_OPEN_RE.search(html_text)
    if match:
        end = match.end()
        return f"{html_text[:end]}{snippet}{html_text[end:]}"
    return f"{snippet}{html_text}"


BRIDGE_JS = r"""(function () {
  "use strict";
  var boot = window.__ZHANGE_MOYU_BOOTSTRAP__;
  if (!boot || !boot.gameId) return;
  try {
    delete window.__ZHANGE_MOYU_BOOTSTRAP__;
  } catch (_) {}

  var gameId = String(boot.gameId);
  var saveUrl = "/api/moyu/saves/" + encodeURIComponent(gameId);
  var csrfCookieName = boot.csrfCookieName || "zhange_csrf";
  var revision = typeof boot.revision === "number" ? boot.revision : 0;
  var lastSavedBytes = typeof boot.saveBytes === "number" ? boot.saveBytes : 0;
  var lastUpdatedAt = boot.updatedAt || null;

  var store = new Map();
  if (boot.storage && typeof boot.storage === "object") {
    Object.keys(boot.storage).forEach(function (k) {
      store.set(String(k), String(boot.storage[k]));
    });
  }

  var idbSnapshot =
    boot.indexeddb && typeof boot.indexeddb === "object"
      ? boot.indexeddb
      : null;

  var dirty = false;
  var saving = false;
  var queuedSave = false;
  var conflict = false;
  var saveTimer = null;
  var SAVE_INTERVAL_MS = 60000;

  function readCookie(name) {
    var parts = (document.cookie || "").split(";");
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].trim();
      if (p.indexOf(name + "=") === 0) {
        return decodeURIComponent(p.slice(name.length + 1));
      }
    }
    return "";
  }

  function postStatus(status, extra) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(
          Object.assign(
            {
              type: "zhange-moyu-save-status",
              gameId: gameId,
              status: status,
              revision: revision,
              saveBytes: lastSavedBytes,
              updatedAt: lastUpdatedAt,
            },
            extra || {}
          ),
          window.location.origin
        );
      }
    } catch (_) {}
  }

  function serializeStorage() {
    var out = {};
    store.forEach(function (v, k) {
      out[k] = v;
    });
    return out;
  }

  function buildPayload() {
    return JSON.stringify({
      storage: serializeStorage(),
      indexeddb: idbSnapshot,
      expected_revision: revision,
    });
  }

  function scheduleSave(delayMs) {
    if (conflict) return;
    var wasDirty = dirty;
    dirty = true;
    if (!wasDirty) {
      postStatus("dirty");
    }
    if (saveTimer) return;
    saveTimer = setTimeout(function () {
      saveTimer = null;
      flushSave(false);
    }, typeof delayMs === "number" ? delayMs : SAVE_INTERVAL_MS);
  }

  function flushSave(keepalive) {
    if (conflict) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!dirty && !queuedSave) return;
    if (saving) {
      queuedSave = true;
      return;
    }
    saving = true;
    dirty = false;
    queuedSave = false;
    postStatus("saving");

    var headers = { "Content-Type": "application/json" };
    var csrf = readCookie(csrfCookieName);
    if (csrf) headers["X-CSRF-Token"] = csrf;

    var body = buildPayload();
    fetch(saveUrl, {
      method: "PUT",
      credentials: "same-origin",
      headers: headers,
      body: body,
      keepalive: Boolean(keepalive && body.length < 60000),
    })
      .then(function (resp) {
        if (resp.status === 409) {
          conflict = true;
          dirty = false;
          postStatus("conflict", { message: "其他标签页或设备已更新存档，请刷新游戏" });
          return null;
        }
        if (resp.status === 429) {
          var retryAfter = parseInt(resp.headers.get("Retry-After") || "3", 10);
          var waitMs = Math.max(1000, Math.min(30000, (isNaN(retryAfter) ? 3 : retryAfter) * 1000));
          dirty = true;
          postStatus("saving");
          setTimeout(function () {
            flushSave(false);
          }, waitMs);
          return null;
        }
        if (!resp.ok) {
          return resp
            .json()
            .catch(function () {
              return {};
            })
            .then(function (err) {
              dirty = true;
              var detail = typeof err.detail === "string" ? err.detail : "保存失败 (" + resp.status + ")";
              postStatus("error", { message: detail });
              return null;
            });
        }
        return resp.json().then(function (data) {
          if (data && typeof data.revision === "number") {
            revision = data.revision;
          }
          if (data && typeof data.save_bytes === "number") {
            lastSavedBytes = data.save_bytes;
          }
          if (data && data.updated_at) {
            lastUpdatedAt = data.updated_at;
          }
          postStatus(dirty || queuedSave ? "dirty" : "saved");
        });
      })
      .catch(function () {
        dirty = true;
        postStatus("error", { message: "网络异常，存档暂未写入数据库" });
      })
      .finally(function () {
        saving = false;
        if (queuedSave && !conflict) {
          flushSave(false);
        }
      });
  }

  // ---- Replace window.localStorage with DB-backed in-memory Storage ----
  var reservedMethods = {
    getItem: function (key) {
      var k = String(key);
      return store.has(k) ? store.get(k) : null;
    },
    setItem: function (key, value) {
      var k = String(key);
      var v = String(value);
      if (store.get(k) === v) return;
      store.set(k, v);
      scheduleSave();
    },
    removeItem: function (key) {
      var k = String(key);
      if (!store.has(k)) return;
      store.delete(k);
      scheduleSave();
    },
    clear: function () {
      if (store.size === 0) return;
      store.clear();
      scheduleSave();
    },
    key: function (index) {
      var i = Number(index) | 0;
      if (i < 0 || i >= store.size) return null;
      var keys = Array.from(store.keys());
      return keys[i] === undefined ? null : keys[i];
    },
  };

  var memoryStorage = new Proxy(reservedMethods, {
    get: function (target, prop) {
      if (prop === "length") return store.size;
      if (Object.prototype.hasOwnProperty.call(target, prop)) {
        return target[prop];
      }
      if (typeof prop === "string" && store.has(prop)) {
        return store.get(prop);
      }
      return undefined;
    },
    set: function (_target, prop, value) {
      if (typeof prop === "string") {
        reservedMethods.setItem(prop, value);
      }
      return true;
    },
    deleteProperty: function (_target, prop) {
      if (typeof prop === "string") {
        reservedMethods.removeItem(prop);
      }
      return true;
    },
    has: function (target, prop) {
      if (prop === "length" || Object.prototype.hasOwnProperty.call(target, prop)) return true;
      return typeof prop === "string" && store.has(prop);
    },
    ownKeys: function () {
      return Array.from(store.keys());
    },
    getOwnPropertyDescriptor: function (_target, prop) {
      if (typeof prop === "string" && store.has(prop)) {
        return {
          enumerable: true,
          configurable: true,
          writable: true,
          value: store.get(prop),
        };
      }
      return undefined;
    },
  });

  try {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      enumerable: true,
      get: function () {
        return memoryStorage;
      },
    });
  } catch (_) {}

  // ---- Mirror & hydrate IndexedDB (for Bitburner and similar games) ----
  function encodeIdbValue(val) {
    if (val instanceof ArrayBuffer) {
      var bytes = new Uint8Array(val);
      var bin = "";
      for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return { __zhange_type: "ArrayBuffer", data: btoa(bin) };
    }
    if (ArrayBuffer.isView(val) && val instanceof Uint8Array) {
      var s = "";
      for (var j = 0; j < val.length; j++) s += String.fromCharCode(val[j]);
      return { __zhange_type: "Uint8Array", data: btoa(s) };
    }
    return val;
  }

  function decodeIdbValue(val) {
    if (val && typeof val === "object" && (val.__zhange_type === "ArrayBuffer" || val.__zhange_type === "Uint8Array")) {
      try {
        var bin = atob(val.data || "");
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return val.__zhange_type === "ArrayBuffer" ? bytes.buffer : bytes;
      } catch (_) {
        return val;
      }
    }
    return val;
  }

  var TRACKED_IDB_NAMES = { bitburnerSave: true };
  var hydratedDbs = {};
  var idbActive = Boolean(gameId === "bitburner" && window.indexedDB);

  function ensureIdbRecord(dbName, storeName) {
    if (!idbSnapshot) idbSnapshot = {};
    if (!idbSnapshot[dbName]) idbSnapshot[dbName] = {};
    if (!Array.isArray(idbSnapshot[dbName][storeName])) idbSnapshot[dbName][storeName] = [];
    return idbSnapshot[dbName][storeName];
  }

  if (idbActive && window.indexedDB && typeof window.IDBObjectStore === "function") {
    var origOpen = window.indexedDB.open.bind(window.indexedDB);
    var origPut = window.IDBObjectStore.prototype.put;
    var origAdd = window.IDBObjectStore.prototype.add;
    var origDelete = window.IDBObjectStore.prototype.delete;
    var origClear = window.IDBObjectStore.prototype.clear;

    function recordWrite(storeObj, key, value) {
      try {
        var dbName = storeObj.transaction && storeObj.transaction.db ? storeObj.transaction.db.name : "";
        if (!TRACKED_IDB_NAMES[dbName]) return;
        var storeName = storeObj.name;
        var list = ensureIdbRecord(dbName, storeName);
        var encoded = encodeIdbValue(value);
        var k = key === undefined ? null : key;
        var idx = list.findIndex(function (item) {
          return item.key === k;
        });
        if (idx >= 0) {
          list[idx] = { key: k, value: encoded };
        } else {
          list.push({ key: k, value: encoded });
        }
        scheduleSave();
      } catch (_) {}
    }

    function recordDelete(storeObj, key) {
      try {
        var dbName = storeObj.transaction && storeObj.transaction.db ? storeObj.transaction.db.name : "";
        if (!TRACKED_IDB_NAMES[dbName] || !idbSnapshot || !idbSnapshot[dbName]) return;
        var list = idbSnapshot[dbName][storeObj.name];
        if (!Array.isArray(list)) return;
        var next = list.filter(function (item) {
          return item.key !== key;
        });
        if (next.length !== list.length) {
          idbSnapshot[dbName][storeObj.name] = next;
          scheduleSave();
        }
      } catch (_) {}
    }

    window.IDBObjectStore.prototype.put = function (value, key) {
      var res = origPut.apply(this, arguments);
      recordWrite(this, key, value);
      return res;
    };
    window.IDBObjectStore.prototype.add = function (value, key) {
      var res = origAdd.apply(this, arguments);
      recordWrite(this, key, value);
      return res;
    };
    window.IDBObjectStore.prototype.delete = function (key) {
      var res = origDelete.apply(this, arguments);
      recordDelete(this, key);
      return res;
    };
    window.IDBObjectStore.prototype.clear = function () {
      var res = origClear.apply(this, arguments);
      try {
        var dbName = this.transaction && this.transaction.db ? this.transaction.db.name : "";
        if (TRACKED_IDB_NAMES[dbName] && idbSnapshot && idbSnapshot[dbName]) {
          idbSnapshot[dbName][this.name] = [];
          scheduleSave();
        }
      } catch (_) {}
      return res;
    };

    // Hydrate IndexedDB cache from DB snapshot before Bitburner reads it.
    function hydrateDb(db) {
      var dbName = db.name;
      if (!TRACKED_IDB_NAMES[dbName] || hydratedDbs[dbName]) return;
      hydratedDbs[dbName] = true;
      var savedDb = idbSnapshot && idbSnapshot[dbName] ? idbSnapshot[dbName] : null;
      var storeNames = Array.from(db.objectStoreNames || []);
      if (!storeNames.length) return;
      try {
        var tx = db.transaction(storeNames, "readwrite");
        storeNames.forEach(function (sn) {
          var os = tx.objectStore(sn);
          origClear.call(os);
          if (savedDb && Array.isArray(savedDb[sn])) {
            savedDb[sn].forEach(function (rec) {
              var val = decodeIdbValue(rec.value);
              if (rec.key !== null && rec.key !== undefined && !os.keyPath) {
                origPut.call(os, val, rec.key);
              } else {
                origPut.call(os, val);
              }
            });
          }
        });
      } catch (_) {}
    }

    window.indexedDB.open = function (name) {
      var req = origOpen.apply(window.indexedDB, arguments);
      if (TRACKED_IDB_NAMES[name] && !hydratedDbs[name]) {
        var origSuccess = null;
        Object.defineProperty(req, "onsuccess", {
          configurable: true,
          get: function () {
            return origSuccess;
          },
          set: function (fn) {
            origSuccess = fn;
          },
        });
        req.addEventListener(
          "success",
          function (ev) {
            try {
              hydrateDb(req.result);
            } catch (_) {}
            if (typeof origSuccess === "function") {
              origSuccess.call(req, ev);
            }
          },
          { once: true }
        );
      }
      return req;
    };
  }

  // ---- Lifecycle & parent messaging ----
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") flushSave(true);
  });
  window.addEventListener("pagehide", function () {
    flushSave(true);
  });
  window.addEventListener("beforeunload", function () {
    flushSave(true);
  });
  window.addEventListener("message", function (event) {
    if (event.origin !== window.location.origin) return;
    var data = event.data;
    if (!data || data.gameId !== gameId) return;
    if (data.type === "zhange-moyu-flush-save") {
      if (dirty || queuedSave) {
        flushSave(false);
      } else {
        postStatus(boot.exists || revision > 0 ? "saved" : "empty");
      }
    }
  });

  postStatus(boot.exists || revision > 0 ? "saved" : "empty");
})();
"""
