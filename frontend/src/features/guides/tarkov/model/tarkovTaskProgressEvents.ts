/** 塔科夫任务进度变更事件与列表比较（纯叶子模块，避免 liveWatch ↔ taskLogSync ↔ taskTree 循环依赖）。 */

import type { TarkovGameMode } from "@/features/guides/tarkov/model/tarkovGameMode";

export const TARKOV_TASK_PROGRESS_EVENT = "zhange-tarkov-task-progress";

export type TarkovTaskProgressDetail = {
  mode: TarkovGameMode;
  done: string[];
  started: string[];
  failed?: string[];
  syncedAt?: string;
  changed?: boolean;
  /** 相对上一轮新完成的整任务 id；小步骤仍靠账号进度账 / 手勾，日志事件只有整任务。 */
  completedIds?: string[];
  /** 账号小步骤勾选；省略则监听方不要清空本地步骤。 */
  objectives?: Array<{ task_id: string; objective_id: string }>;
  /** user 手改；log 日志回放；hydrate 账号对账。日志不得挡住账号增量合并。 */
  source?: "user" | "log" | "hydrate";
};

export function notifyTarkovTaskProgress(detail: TarkovTaskProgressDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<TarkovTaskProgressDetail>(TARKOV_TASK_PROGRESS_EVENT, {
      detail,
    }),
  );
}

export function sameIdLists(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const a = [...left].sort();
  const b = [...right].sort();
  return a.every((id, index) => id === b[index]);
}
