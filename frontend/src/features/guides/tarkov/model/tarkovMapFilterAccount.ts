import { useAuthStore } from "@/features/auth/model/authStore";
import {
  fetchTarkovMapFilters,
  saveTarkovMapFilters,
} from "@/features/guides/tarkov/api/guidesApi";
import {
  hasStoredTarkovMapViewerPrefs,
  loadTarkovMapViewerPrefs,
  parseTarkovMapViewerPrefs,
  type TarkovMapViewerPrefs,
} from "@/features/guides/tarkov/model/tarkovMapViewerPrefs";
import { onTarkovProgressOwnerReset } from "@/features/guides/tarkov/model/tarkovProgressOwner";

let pushTimer = 0;
let pending: TarkovMapViewerPrefs | null = null;

/** 账号切换或登出时立即取消防抖中的筛选上传，防止把上一账号筛选写进下一账号。 */
export function cancelAccountMapFilters() {
  if (pushTimer) {
    window.clearTimeout(pushTimer);
    pushTimer = 0;
  }
  pending = null;
}

onTarkovProgressOwnerReset(cancelAccountMapFilters);

/** 账号上已有记录就用账号的；还没有、本机有，就把本机这份上传。用户已经改过则不要盖掉。 */
export async function pullAccountMapFilters(
  edited: () => boolean,
): Promise<TarkovMapViewerPrefs | null> {
  if (!useAuthStore.getState().user) return null;
  try {
    const row = await fetchTarkovMapFilters();
    if (edited() || !useAuthStore.getState().user) return null;
    if (row.saved && row.prefs) {
      return parseTarkovMapViewerPrefs(JSON.stringify(row.prefs));
    }
    if (!edited() && useAuthStore.getState().user && hasStoredTarkovMapViewerPrefs()) {
      await saveTarkovMapFilters(loadTarkovMapViewerPrefs());
    }
  } catch {
    /* 未登录或网络失败时继续用本机记录 */
  }
  return null;
}

export function scheduleAccountMapFilters(prefs: TarkovMapViewerPrefs) {
  if (!useAuthStore.getState().user) return;
  pending = prefs;
  window.clearTimeout(pushTimer);
  pushTimer = window.setTimeout(() => {
    pushTimer = 0;
    const body = pending;
    pending = null;
    if (!body || !useAuthStore.getState().user) return;
    void saveTarkovMapFilters(body).catch(() => undefined);
  }, 400);
}
