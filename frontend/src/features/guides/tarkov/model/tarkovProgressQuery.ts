import { CancelledError, type QueryFunctionContext } from "@tanstack/react-query";
import type { TarkovProgressSession } from "./tarkovProgressOwner";

/** 在 Query 接纳结果或安排重试前核对登录。组件收到 refetch 结果时缓存已经写完。 */
export function progressQueryFn<T>(session: TarkovProgressSession, read: () => Promise<T>) {
  return async ({ client, queryKey }: QueryFunctionContext): Promise<T> => {
    const query = client.getQueryCache().find({ queryKey, exact: true });
    const request = query?.promise;
    const checkSession = () => {
      if (session.isCurrent()) return;
      // 同一个键可能已重新请求，旧回包不得取消后来的请求。保留等待期间手动写入的确认值。
      if (query && query.promise === request) void query.cancel({ revert: true });
      throw new CancelledError({ revert: true });
    };
    checkSession();
    let data: T;
    try {
      data = await read();
    } catch (error) {
      checkSession();
      throw error;
    }
    checkSession();
    return data;
  };
}
