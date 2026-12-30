import type { User } from "@/features/auth/api/types";
import { AUTH_STORAGE_KEY, useAuthStore } from "@/features/auth/model/authStore";
import { resetLogoutOnce } from "@/features/auth/model/shouldLogoutOn401";

/** 解析 zustand persist 写入 localStorage 的用户对象；清空或损坏时视为未登录。 */
export function parsePersistedAuthUser(raw: string | null): User | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { state?: { user?: unknown } };
    const candidate = parsed?.state?.user;
    if (
      candidate &&
      typeof candidate === "object" &&
      typeof (candidate as { id?: unknown }).id === "number"
    ) {
      return candidate as User;
    }
    return null;
  } catch {
    return null;
  }
}

function sameUserSnapshot(a: User | null, b: User | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.username === b.username &&
    a.display_name === b.display_name &&
    a.email === b.email &&
    a.role === b.role &&
    a.is_admin === b.is_admin &&
    a.email_verified === b.email_verified &&
    a.avatar_url === b.avatar_url &&
    a.steam_id === b.steam_id
  );
}

/**
 * 监听跨标签页 localStorage 变更：另一标签页登出、切号或清空存储时，
 * 立即同步本页 authStore，从而触发 queryClient / sessionStorage / 塔科夫进度的换号清理。
 */
export function installCrossTabAuthSync(onSynchronized?: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;

  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== AUTH_STORAGE_KEY) return;
    let raw: string | null;
    try {
      if (event.storageArea && event.storageArea !== window.localStorage) return;
      // 事件可能排在后续登录之后。回放 newValue 会经 persist 把旧身份写回其它标签。
      raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    } catch {
      return;
    }
    const nextUser = parsePersistedAuthUser(raw);
    const currentUser = useAuthStore.getState().user;
    if (!sameUserSnapshot(currentUser, nextUser)) {
      if (nextUser) resetLogoutOnce();
      useAuthStore.setState({ user: nextUser });
    }
    // 资料相同也可能已经登出并重新登录，调用方仍须核对共享会话代次。
    onSynchronized?.();
  };

  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
