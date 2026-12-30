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
  // A reset has a positive revision but no cloud contents.
  var localExists = boot.exists === true;
  var lastSavedBytes = typeof boot.saveBytes === "number" ? boot.saveBytes : 0;
  var lastUpdatedAt = boot.updatedAt || null;

  var launchParams = null;
  try {
    launchParams = new URLSearchParams(window.location.search || "");
  } catch (_) {}
  var noSyncMode = Boolean(launchParams && launchParams.get("_nosync") === "1");
  var expectedLaunchRev = null;
  if (launchParams && launchParams.has("_expected_rev")) {
    var parsedExpected = parseInt(launchParams.get("_expected_rev") || "", 10);
    if (!isNaN(parsedExpected) && parsedExpected >= 0) {
      expectedLaunchRev = parsedExpected;
    }
  }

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

  // Steam Cloud-style sync state machine:
  // checking -> synced | cloud_newer | sync_error | paused
  // synced   -> conflict (on 409 or remote revision change on refocus)
  var syncState = noSyncMode ? "paused" : "checking";
  var autoSaveEnabled = false;
  var dirty = false;
  var hasPendingWrites = false;
  var saving = false;
  var queuedSave = false;
  var conflict = false;
  var saveTimer = null;
  var nextSaveAt = null;
  var retryTimer = null;
  var retryAt = null;
  var saveFailed = false;
  var lastErrorCode = null;
  var lastErrorMessage = null;
  var activeTrigger = "auto";
  var lastCheckAt = 0;
  var checkInFlight = false;
  var cloudMeta = null;
  var standaloneBanner = null;
  var SAVE_INTERVAL_MS = 60000;
  var CHECK_TIMEOUT_MS = 10000;
  var VISIBILITY_CHECK_COOLDOWN_MS = 10000;
  var isEmbedded = false;
  try {
    isEmbedded = Boolean(window.parent && window.parent !== window);
  } catch (_) {
    isEmbedded = true;
  }

  // Clean up any legacy game Service Workers (e.g. Kittens cache-first SW) that could serve stale HTML.
  function cleanupLegacyServiceWorkers() {
    try {
      if (navigator.serviceWorker && typeof navigator.serviceWorker.getRegistrations === "function") {
        navigator.serviceWorker
          .getRegistrations()
          .then(function (regs) {
            regs.forEach(function (reg) {
              if (reg && typeof reg.scope === "string" && reg.scope.indexOf("/api/moyu/play/") !== -1) {
                reg.unregister().catch(function () {});
              }
            });
          })
          .catch(function () {});
      }
      if (window.caches && typeof window.caches.delete === "function") {
        window.caches.delete("likexiaCat").catch(function () {});
      }
    } catch (_) {}
  }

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

  function clearRetryTimer() {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    retryAt = null;
  }

  function clearPendingSaveTimer() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    nextSaveAt = null;
  }

  function clearSaveTimer() {
    clearPendingSaveTimer();
    clearRetryTimer();
  }

  function buildStatusPayload(status, extra) {
    var base = {
      type: "zhange-moyu-save-status",
      gameId: gameId,
      status: status,
      syncState: syncState,
      autoSaveEnabled: autoSaveEnabled,
      revision: revision,
      saveBytes: lastSavedBytes,
      updatedAt: lastUpdatedAt,
      nextSaveAt: typeof nextSaveAt === "number" ? nextSaveAt : null,
      retryAt: typeof retryAt === "number" ? retryAt : null,
      errorCode: typeof lastErrorCode === "number" ? lastErrorCode : null,
    };
    if (status === "error" && lastErrorMessage && (!extra || !extra.message)) {
      base.message = lastErrorMessage;
    }
    if (cloudMeta) {
      base.cloudRevision = cloudMeta.revision;
      base.cloudSaveBytes = cloudMeta.saveBytes;
      base.cloudUpdatedAt = cloudMeta.updatedAt;
      base.cloudExists = cloudMeta.exists;
    }
    return Object.assign(base, extra || {});
  }

  function removeStandaloneBanner() {
    if (standaloneBanner && standaloneBanner.parentNode) {
      standaloneBanner.parentNode.removeChild(standaloneBanner);
    }
    standaloneBanner = null;
  }

  function renderStandaloneBanner(status, payload) {
    if (isEmbedded || !document.body) return;
    if (
      status !== "cloud_newer" &&
      status !== "conflict" &&
      status !== "sync_error" &&
      status !== "error"
    ) {
      removeStandaloneBanner();
      return;
    }
    var text =
      (payload && payload.message) ||
      (status === "error"
        ? "云存档上传失败，当前进度暂未写入数据库"
        : "云存档状态需要处理，自动存档已暂停");
    removeStandaloneBanner();
    var box = document.createElement("div");
    box.style.cssText =
      "position:fixed;top:12px;right:12px;z-index:2147483647;max-width:340px;" +
      "background:#fff;border:1px solid #d9d9d9;border-radius:8px;padding:12px 14px;" +
      "box-shadow:0 8px 24px rgba(15,23,42,0.16);color:#1f2329;" +
      "font:13px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC',sans-serif;";
    var msg = document.createElement("div");
    msg.style.marginBottom = "8px";
    msg.textContent = text;
    box.appendChild(msg);

    var row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;";

    var reloadBtn = document.createElement("button");
    reloadBtn.type = "button";
    reloadBtn.textContent =
      status === "sync_error"
        ? "重试同步"
        : status === "error"
          ? "重试上传"
          : cloudMeta && !cloudMeta.exists
            ? "载入重置后的游戏"
            : "下载并载入云存档";
    reloadBtn.style.cssText =
      "background:#1677ff;color:#fff;border:0;border-radius:6px;padding:4px 10px;cursor:pointer;font-size:12px;";
    reloadBtn.onclick = function () {
      if (status === "sync_error") {
        checkCloudSync(false);
        return;
      }
      if (status === "error") {
        flushSave(false, "manual");
        return;
      }
      var url = new URL(window.location.href);
      url.searchParams.delete("_nosync");
      url.searchParams.delete("_expected_rev");
      url.searchParams.set("_r", String(Date.now()));
      window.location.replace(url.toString());
    };
    row.appendChild(reloadBtn);

    var pauseBtn = document.createElement("button");
    pauseBtn.type = "button";
    pauseBtn.textContent = "暂不同步（暂停自动存档）";
    pauseBtn.style.cssText =
      "background:#fff;color:#1f2329;border:1px solid #d9d9d9;border-radius:6px;padding:4px 10px;cursor:pointer;font-size:12px;";
    pauseBtn.onclick = function () {
      pauseSync("已暂停自动存档，当前会话不会覆盖云存档");
    };
    row.appendChild(pauseBtn);

    box.appendChild(row);
    document.body.appendChild(box);
    standaloneBanner = box;
  }

  function postStatus(status, extra) {
    var payload = buildStatusPayload(status, extra);
    if (
      status === "cloud_newer" ||
      status === "conflict" ||
      status === "sync_error" ||
      status === "error"
    ) {
      renderStandaloneBanner(status, payload);
    } else if (
      status === "saved" ||
      status === "empty" ||
      status === "paused" ||
      status === "saving"
    ) {
      removeStandaloneBanner();
    }
    try {
      if (isEmbedded) {
        window.parent.postMessage(payload, window.location.origin);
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

  function buildPayload(expectedRevision) {
    return JSON.stringify({
      storage: serializeStorage(),
      indexeddb: idbSnapshot,
      expected_revision: expectedRevision,
    });
  }

  function fetchCloudSave() {
    var url = saveUrl + "?_t=" + Date.now();
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = controller
      ? setTimeout(function () {
          try {
            controller.abort();
          } catch (_) {}
        }, CHECK_TIMEOUT_MS)
      : null;

    var opts = {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Cache-Control": "no-cache" },
    };
    if (controller) opts.signal = controller.signal;

    return fetch(url, opts)
      .then(function (resp) {
        if (!resp.ok) {
          throw new Error("云存档读取失败 (" + resp.status + ")");
        }
        return resp.json();
      })
      .then(function (data) {
        if (!data || typeof data.exists !== "boolean" || !Number.isSafeInteger(data.revision) || data.revision < 0) {
          throw new Error("云存档版本无效");
        }
        return data;
      })
      .finally(function () {
        if (timer) clearTimeout(timer);
      });
  }

  function pauseSync(reason) {
    syncState = "paused";
    autoSaveEnabled = false;
    saveFailed = false;
    lastErrorCode = null;
    lastErrorMessage = null;
    clearSaveTimer();
    queuedSave = false;
    postStatus("paused", {
      message: reason || "已暂停自动存档，当前会话不会覆盖云存档",
    });
  }

  function cloudMetadata(data) {
    return {
      exists: data.exists,
      revision: data.revision,
      saveBytes: data.save_bytes || 0,
      updatedAt: data.updated_at || null,
    };
  }

  function enterConflictState(status, message, remoteData) {
    syncState = status;
    autoSaveEnabled = false;
    conflict = true;
    saveFailed = false;
    lastErrorCode = null;
    lastErrorMessage = null;
    clearSaveTimer();
    queuedSave = false;
    // A failed metadata read must not leave the old version available for a forced upload.
    cloudMeta = remoteData ? cloudMetadata(remoteData) : null;
    if (cloudMeta && !cloudMeta.exists) {
      message = "云端存档已重置，自动存档已暂停。可重新载入游戏，或保留当前会话。";
    }
    postStatus(status, { message: message });
  }

  function refreshCloudMetaOnConflict(message) {
    cloudMeta = null;
    return fetchCloudSave()
      .then(function (data) {
        enterConflictState("conflict", message, data);
      })
      .catch(function () {
        enterConflictState("conflict", "无法确认最新云存档版本，已暂停自动存档及覆盖操作", null);
      });
  }

  function checkCloudSync(isRecheck) {
    if (checkInFlight) return;
    if (noSyncMode && !isRecheck) {
      pauseSync("已按仅本地模式启动，自动存档已禁用");
      return;
    }
    if (!isRecheck) {
      syncState = "checking";
      autoSaveEnabled = false;
      clearSaveTimer();
      postStatus("checking");
    }
    checkInFlight = true;
    lastCheckAt = Date.now();

    var checkedRevision = revision;
    fetchCloudSave()
      .then(function (data) {
        if (isRecheck && (saving || conflict || syncState !== "synced" || revision !== checkedRevision)) return;
        cloudMeta = cloudMetadata(data);

        // If the launcher passed an expected revision and our embedded HTML is OLDER,
        // the HTML came from a stale cache. Allow higher revisions after an in-game
        // location.reload() as long as remote matches our embedded snapshot.
        var htmlStale = expectedLaunchRev !== null && revision < expectedLaunchRev;
        var remoteMismatch = cloudMeta.exists !== localExists || cloudMeta.revision !== revision;

        if (htmlStale || remoteMismatch) {
          var nextStatus = isRecheck && (dirty || hasPendingWrites) ? "conflict" : "cloud_newer";
          var msg =
            nextStatus === "conflict"
              ? "其他设备已上传新存档，为避免覆盖进度，自动存档已暂停"
              : "检测到云端有更新的存档，已暂停自动存档，请先下载云存档";
          enterConflictState(nextStatus, msg, data);
          return;
        }

        // Exact match with the cloud snapshot!
        if (!isRecheck) {
          syncState = "synced";
          autoSaveEnabled = true;
          conflict = false;
          saveFailed = false;
          lastErrorCode = null;
          lastErrorMessage = null;
          if (hasPendingWrites) {
            dirty = true;
            hasPendingWrites = false;
            scheduleSaveTimer(SAVE_INTERVAL_MS);
            postStatus("dirty");
          } else {
            postStatus(localExists ? "saved" : "empty");
          }
        }
      })
      .catch(function () {
        if (!isRecheck) {
          syncState = "sync_error";
          autoSaveEnabled = false;
          clearSaveTimer();
          postStatus("sync_error", {
            message: "无法检查云存档，已暂时禁用自动存档以避免覆盖云端进度",
          });
        }
      })
      .finally(function () {
        checkInFlight = false;
      });
  }

  function scheduleSaveTimer(delayMs) {
    if (!autoSaveEnabled || conflict || syncState !== "synced") return false;
    if (saveTimer || retryTimer) return false;
    var waitMs = typeof delayMs === "number" ? delayMs : SAVE_INTERVAL_MS;
    nextSaveAt = Date.now() + waitMs;
    saveTimer = setTimeout(function () {
      saveTimer = null;
      nextSaveAt = null;
      flushSave(false, "auto");
    }, waitMs);
    return true;
  }

  function scheduleSave(delayMs) {
    if (!autoSaveEnabled || conflict || syncState !== "synced") {
      // Hold local changes only in memory while sync is checking, paused, errored, or conflicted.
      hasPendingWrites = true;
      return;
    }
    var wasDirty = dirty;
    dirty = true;
    // Keep the upload-error state visible until the player retries or a tab-hide flush succeeds.
    if (saveFailed || retryTimer) {
      return;
    }
    var startedTimer = scheduleSaveTimer(delayMs);
    if (!wasDirty || startedTimer) {
      postStatus("dirty");
    }
  }

  function executePut(keepalive, overrideExpectedRevision, trigger) {
    var reqTrigger = trigger === "manual" ? "manual" : "auto";
    if (saving) {
      queuedSave = true;
      if (reqTrigger === "manual") {
        activeTrigger = "manual";
      }
      return;
    }
    clearRetryTimer();
    saving = true;
    activeTrigger = reqTrigger;
    dirty = false;
    hasPendingWrites = false;
    queuedSave = false;
    saveFailed = false;
    lastErrorCode = null;
    lastErrorMessage = null;
    postStatus("saving", { trigger: reqTrigger });

    var headers = { "Content-Type": "application/json" };
    var csrf = readCookie(csrfCookieName);
    if (csrf) headers["X-CSRF-Token"] = csrf;

    var isOverwrite = typeof overrideExpectedRevision === "number";
    var baseline = isOverwrite ? overrideExpectedRevision : revision;
    var body = buildPayload(baseline);
    fetch(saveUrl, {
      method: "PUT",
      credentials: "same-origin",
      headers: headers,
      body: body,
      keepalive: Boolean(keepalive && body.length < 60000),
    })
      .then(function (resp) {
        if (resp.status === 409) {
          dirty = false;
          queuedSave = false;
          conflict = true;
          clearSaveTimer();
          autoSaveEnabled = false;
          return refreshCloudMetaOnConflict("其他标签页或设备已更新存档，自动存档已暂停");
        }
        if (!resp.ok && isOverwrite) {
          // Never automatically retry a destructive confirmation against a different baseline.
          return refreshCloudMetaOnConflict("覆盖失败 (" + resp.status + ")，请重新核对云端版本");
        }
        if (resp.status === 429) {
          clearPendingSaveTimer();
          var retryAfter = parseInt(resp.headers.get("Retry-After") || "60", 10);
          var waitMs = Math.max(1000, Math.min(120000, (isNaN(retryAfter) ? 60 : retryAfter) * 1000));
          var waitSec = Math.ceil(waitMs / 1000);
          dirty = true;
          saveFailed = true;
          lastErrorCode = 429;
          lastErrorMessage = "请求过于频繁，将于 " + waitSec + " 秒后自动重试";
          retryAt = Date.now() + waitMs;
          postStatus("error", {
            message: lastErrorMessage,
            errorCode: 429,
            retryAt: retryAt,
            trigger: activeTrigger,
          });
          retryTimer = setTimeout(function () {
            retryTimer = null;
            retryAt = null;
            flushSave(false, "auto");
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
              clearPendingSaveTimer();
              dirty = true;
              saveFailed = true;
              lastErrorCode = resp.status;
              var detail = typeof err.detail === "string" ? err.detail : "保存失败 (" + resp.status + ")";
              lastErrorMessage = detail;
              postStatus("error", {
                message: detail,
                errorCode: resp.status,
                trigger: activeTrigger,
              });
              return null;
            });
        }
        return resp.json().then(function (data) {
          if (!data || data.exists !== true || data.revision !== baseline + 1) {
            throw new Error("云存档写入结果无效");
          }
          revision = data.revision;
          localExists = true;
          if (data && typeof data.save_bytes === "number") {
            lastSavedBytes = data.save_bytes;
          }
          if (data && data.updated_at) {
            lastUpdatedAt = data.updated_at;
          }
          cloudMeta = {
            exists: true,
            revision: revision,
            saveBytes: lastSavedBytes,
            updatedAt: lastUpdatedAt,
          };
          syncState = "synced";
          autoSaveEnabled = true;
          conflict = false;
          saveFailed = false;
          lastErrorCode = null;
          lastErrorMessage = null;
          clearRetryTimer();
          if (hasPendingWrites) {
            dirty = true;
            hasPendingWrites = false;
            scheduleSaveTimer();
          }
          var finishedTrigger = activeTrigger;
          postStatus(dirty || queuedSave ? "dirty" : "saved", { trigger: finishedTrigger });
        });
      })
      .catch(function () {
        if (isOverwrite) {
          return refreshCloudMetaOnConflict("未收到覆盖结果，请重新核对云端版本");
        }
        clearPendingSaveTimer();
        dirty = true;
        saveFailed = true;
        lastErrorCode = null;
        lastErrorMessage = "网络异常，存档暂未写入数据库";
        postStatus("error", {
          message: lastErrorMessage,
          trigger: activeTrigger,
        });
      })
      .finally(function () {
        saving = false;
        if (queuedSave && !saveFailed && !retryTimer && autoSaveEnabled && !conflict && syncState === "synced") {
          flushSave(false, activeTrigger);
        } else {
          activeTrigger = "auto";
        }
      });
  }

  function flushSave(keepalive, trigger) {
    if (!autoSaveEnabled || conflict || syncState !== "synced") return;
    clearSaveTimer();
    if (!dirty && !queuedSave) return;
    executePut(keepalive, undefined, trigger || "auto");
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
      if (prop === "hasOwnProperty") {
        return function (key) {
          return typeof key === "string" && store.has(key);
        };
      }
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
    if (document.visibilityState === "hidden") {
      flushSave(true);
    } else if (
      document.visibilityState === "visible" &&
      syncState === "synced" &&
      !saving &&
      Date.now() - lastCheckAt >= VISIBILITY_CHECK_COOLDOWN_MS
    ) {
      checkCloudSync(true);
    }
  });
  window.addEventListener("pagehide", function () {
    flushSave(true);
  });
  window.addEventListener("beforeunload", function () {
    flushSave(true);
  });
  window.addEventListener("message", function (event) {
    if (event.origin !== window.location.origin || event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.gameId !== gameId) return;
    if (data.type === "zhange-moyu-flush-save") {
      if (!autoSaveEnabled || conflict || syncState !== "synced") {
        postStatus(syncState === "synced" ? (localExists ? "saved" : "empty") : syncState, {
          trigger: "manual",
        });
        return;
      }
      if (saving) {
        queuedSave = true;
        activeTrigger = "manual";
        postStatus("saving", { trigger: "manual" });
        return;
      }
      if (dirty || queuedSave || saveFailed) {
        flushSave(false, "manual");
      } else {
        postStatus(localExists ? "saved" : "empty", {
          trigger: "manual",
          unchanged: true,
        });
      }
      return;
    }
    if (data.type === "zhange-moyu-retry-sync") {
      checkCloudSync(syncState === "synced");
      return;
    }
    if (data.type === "zhange-moyu-pause-sync") {
      pauseSync(typeof data.reason === "string" ? data.reason : undefined);
      return;
    }
    if (data.type === "zhange-moyu-force-upload") {
      // Only the exact remote version reviewed in the conflict dialog may be replaced.
      if (saving || syncState !== "conflict" || !cloudMeta || !cloudMeta.exists ||
          cloudMeta.revision <= revision || data.expectedRevision !== cloudMeta.revision) return;
      clearSaveTimer();
      executePut(false, data.expectedRevision, "manual");
      return;
    }
    if (data.type === "zhange-moyu-request-status") {
      var currentStatus =
        syncState === "synced"
          ? saveFailed || retryTimer
            ? "error"
            : dirty || queuedSave
              ? "dirty"
              : localExists
                ? "saved"
                : "empty"
          : syncState;
      postStatus(currentStatus);
    }
  });

  cleanupLegacyServiceWorkers();
  checkCloudSync(false);
})();
"""
