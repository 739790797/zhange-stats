import { apiStatus } from "@/shared/api/apiError";
import { uploadArticleAsset } from "../api/articlesApi";

function retryDelay(error: unknown, attempt: number) {
  const { headers } = (error as { response: { headers?: Record<string, unknown> } }).response;
  const raw = String(headers?.["retry-after"] ?? headers?.["Retry-After"] ?? "").trim();
  const delay = /^\d+$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - Date.now();
  if (Number.isFinite(delay)) return Math.max(1000, delay);
  // 旧后端或代理可能不提供 Retry-After，避免紧密重试。
  return Math.min(60000, 5000 * 2 ** attempt);
}

async function waitForWindow(until: number, signal: AbortSignal, onWait: () => void) {
  signal.throwIfAborted();
  if (until <= Date.now()) return;
  onWait();
  // 使用绝对时间，浏览器后台节流或系统时钟调整后仍按服务端要求等待。
  while (until > Date.now()) {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          signal.removeEventListener("abort", abort);
          resolve();
        },
        Math.min(until - Date.now(), 2147483647),
      );
      function abort() {
        clearTimeout(timer);
        reject(signal.reason);
      }
      signal.addEventListener("abort", abort, { once: true });
    });
    signal.throwIfAborted();
  }
}

/** 文件由调用方串行提交，只在后端要求暂停时等待，然后重试当前文件。 */
export function createArticleUploadQueue() {
  let retryAt = 0;

  return async (file: File, signal: AbortSignal, onWaiting: (waiting: boolean) => void) => {
    for (let attempt = 0; ; attempt++) {
      await waitForWindow(retryAt, signal, () => onWaiting(true));
      signal.throwIfAborted();
      onWaiting(false);
      try {
        return await uploadArticleAsset(file, signal);
      } catch (error) {
        signal.throwIfAborted();
        // 仅重试明确被额度拒绝的请求。网络超时和其他错误不能安全重放 POST。
        if (apiStatus(error) !== 429) throw error;
        retryAt = Date.now() + retryDelay(error, attempt);
      }
    }
  };
}
