/** 401 是否整站登出。纯函数，便于单测。 */

export type LogoutOn401Input = {
  status: number;
  url: string;
  hasSession: boolean;
};

export function isAuthLoginUrl(url: string): boolean {
  return url.includes("/auth/login");
}

export function isAuthLinkExistingAccountUrl(url: string): boolean {
  const path = url.split("?")[0] || "";
  return /\/auth\/link-existing-account\/?$/.test(path);
}

export function isAuthMeUrl(url: string): boolean {
  const path = url.split("?")[0] || "";
  return /\/auth\/me\/?$/.test(path) || path.endsWith("/auth/me");
}

export function shouldLogoutOn401(input: LogoutOn401Input): boolean {
  if (input.status === 403) return false;
  if (input.status !== 401) return false;
  if (isAuthLoginUrl(input.url) || isAuthLinkExistingAccountUrl(input.url)) return false;
  if (isAuthMeUrl(input.url)) return true;
  return input.hasSession;
}

let logoutInflight = false;
let logoutResetTimer: ReturnType<typeof setTimeout> | null = null;

export function takeLogoutOnce(): boolean {
  if (logoutInflight) return false;
  logoutInflight = true;
  return true;
}

export function resetLogoutOnce(): void {
  if (logoutResetTimer !== null) {
    clearTimeout(logoutResetTimer);
    logoutResetTimer = null;
  }
  logoutInflight = false;
}

export function scheduleResetLogoutOnce(delayMs: number): void {
  if (logoutResetTimer !== null) {
    clearTimeout(logoutResetTimer);
  }
  logoutResetTimer = setTimeout(() => {
    logoutResetTimer = null;
    logoutInflight = false;
  }, delayMs);
}
