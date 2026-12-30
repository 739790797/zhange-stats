import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { createSyncStoragePersister } from "@tanstack/query-sync-storage-persister";
import dayjs from "dayjs";
import "dayjs/locale/zh-cn";
import advancedFormat from "dayjs/plugin/advancedFormat";
import customParseFormat from "dayjs/plugin/customParseFormat";
import isoWeek from "dayjs/plugin/isoWeek";
import localeData from "dayjs/plugin/localeData";
import timezone from "dayjs/plugin/timezone";
import utc from "dayjs/plugin/utc";
import weekday from "dayjs/plugin/weekday";
import weekOfYear from "dayjs/plugin/weekOfYear";
import weekYear from "dayjs/plugin/weekYear";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles/index.css";
import "@/shared/lib/time";
import { installCrossTabAuthSync } from "@/app/lib/crossTabAuthSync";
import { startOverlayScrollbars } from "@/app/lib/overlayScrollbar";
import { startRum } from "@/app/telemetry/rumCollect";
import {
  claimQueryPersistOwner,
  QUERY_PERSIST_KEY,
  QUERY_PERSIST_MAX_AGE_MS,
  shouldDehydratePersistedQuery,
} from "@/shared/lib/queryCache";
import {
  browserLocalStorage,
  claimTarkovProgressOwner,
  refreshTarkovProgressSession,
  TARKOV_PROGRESS_SESSION_KEY,
} from "@/features/guides/tarkov/model/tarkovProgressOwner";
import { useAuthStore } from "@/features/auth/model/authStore";
import { installClientInterceptors } from "@/app/http/installClientInterceptors";

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(customParseFormat);
dayjs.extend(advancedFormat);
dayjs.extend(weekday);
dayjs.extend(localeData);
dayjs.extend(weekOfYear);
dayjs.extend(weekYear);
dayjs.extend(isoWeek);
dayjs.locale("zh-cn");

installClientInterceptors();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => {
        if (failureCount >= 1) return false;
        const status = (error as { response?: { status?: number } } | null)?.response?.status;
        if (typeof status === "number" && status >= 400 && status < 500) {
          return false;
        }
        return true;
      },
      retryDelay: (attemptIndex, error) => {
        const res = (
          error as {
            response?: { status?: number; headers?: Record<string, unknown> };
          } | null
        )?.response;
        if (res?.status === 503) {
          const raw = res.headers?.["retry-after"] ?? res.headers?.["Retry-After"];
          const sec = Number(raw);
          if (Number.isFinite(sec) && sec > 0) {
            return Math.min(30_000, Math.max(1_000, Math.round(sec * 1000)));
          }
        }
        return Math.min(1_000 * 2 ** attemptIndex, 30_000);
      },
    },
  },
});

function sessionStorageOrNull(): Storage | null {
  try {
    const storage = window.sessionStorage;
    storage.getItem(QUERY_PERSIST_KEY);
    return storage;
  } catch {
    return null;
  }
}

const persistStorage = sessionStorageOrNull();
const queryPersister = persistStorage
  ? createSyncStoragePersister({
      storage: persistStorage,
      key: QUERY_PERSIST_KEY,
    })
  : null;

/* 查询键不带用户：换人（含登出）时整份内存与 sessionStorage 缓存都要丢，免得下一位先看到上一位的数据 */
let cachedUserId = useAuthStore.getState().user?.id ?? null;
if (persistStorage && claimQueryPersistOwner(persistStorage, cachedUserId)) {
  void queryPersister?.removeClient();
}
claimTarkovProgressOwner(browserLocalStorage(), cachedUserId);
useAuthStore.subscribe((state) => {
  const nextUserId = state.user?.id ?? null;
  if (nextUserId === cachedUserId) return;
  const prevUserId = cachedUserId;
  cachedUserId = nextUserId;
  // 共享进度可能已由另一页认领，本页的旧会话和查询缓存仍须失效。
  claimTarkovProgressOwner(browserLocalStorage(), nextUserId, prevUserId);
  queryClient.clear();
  if (persistStorage) claimQueryPersistOwner(persistStorage, nextUserId);
  void queryPersister?.removeClient();
});
function refreshProgressSession() {
  if (!refreshTarkovProgressSession(browserLocalStorage(), useAuthStore.getState().user?.id))
    return;
  queryClient.clear();
  void queryPersister?.removeClient();
}
installCrossTabAuthSync(refreshProgressSession);
window.addEventListener("storage", (event) => {
  if (event.key !== TARKOV_PROGRESS_SESSION_KEY) return;
  if (event.storageArea && event.storageArea !== browserLocalStorage()) return;
  refreshProgressSession();
});

const appTree = queryPersister ? (
  <PersistQueryClientProvider
    client={queryClient}
    persistOptions={{
      persister: queryPersister,
      maxAge: QUERY_PERSIST_MAX_AGE_MS,
      buster: __APP_VERSION__,
      dehydrateOptions: {
        shouldDehydrateQuery: (query) => shouldDehydratePersistedQuery(query),
      },
    }}
  >
    <App />
  </PersistQueryClientProvider>
) : (
  <QueryClientProvider client={queryClient}>
    <App />
  </QueryClientProvider>
);

startOverlayScrollbars();
startRum();
createRoot(document.getElementById("root")!).render(<StrictMode>{appTree}</StrictMode>);
