import { useAuthStore } from "@/features/auth/model/authStore";
import {
  resetLogoutOnce,
  scheduleResetLogoutOnce,
  shouldLogoutOn401,
  takeLogoutOnce,
} from "@/features/auth/model/shouldLogoutOn401";

/** 取消延迟解锁计时器并立即重置 401 登出防重入锁（如重新登录成功后）。 */
export function clearUnauthorizedLogoutLock() {
  resetLogoutOnce();
}

/** fetch 流式接口与 axios 拦截器共用：已登录业务 401 只登出一次。 */
export function notifyUnauthorized(status: number, url: string) {
  const hasSession = Boolean(useAuthStore.getState().user);
  if (
    shouldLogoutOn401({
      status,
      url,
      hasSession,
    }) &&
    takeLogoutOnce()
  ) {
    // 立即清理本地登录态，避免异步 /auth/logout 期间重新登录或跨标签切号被延迟覆盖。
    useAuthStore.getState().logout();
    void import("./authApi")
      .then((m) => (useAuthStore.getState().user ? undefined : m.logoutRequest()))
      .catch(() => {
        /* 会话已失效时 logout 仍可能 401/403，本地已清掉 */
      })
      .finally(() => {
        scheduleResetLogoutOnce(300);
      });
  }
}
