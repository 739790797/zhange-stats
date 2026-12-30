export type MoyuSaveStatus =
  | "checking"
  | "empty"
  | "dirty"
  | "saving"
  | "saved"
  | "paused"
  | "cloud_newer"
  | "sync_error"
  | "conflict"
  | "error";

export type MoyuSaveStatusState = {
  status: MoyuSaveStatus;
  revision: number;
  saveBytes: number;
  updatedAt: string | null;
  nextSaveAt?: number | null;
  retryAt?: number | null;
  errorCode?: number | null;
  cloudExists?: boolean;
  cloudRevision?: number;
  cloudSaveBytes?: number;
  cloudUpdatedAt?: string | null;
  autoSaveEnabled?: boolean;
  message?: string;
};

/** 清空只针对当前同步版本；显式覆盖只针对冲突框里已核实的新版本。 */
export function moyuActionRevision(
  state: MoyuSaveStatusState,
  action: "reset" | "overwrite",
): number | null {
  const revision = state.cloudRevision;
  if (!state.cloudExists || revision == null || !Number.isSafeInteger(revision) || revision <= 0) {
    return null;
  }
  if (action === "overwrite") {
    return state.status === "conflict" && revision > state.revision ? revision : null;
  }
  return state.autoSaveEnabled && canManualSaveMoyu(state.status) && revision === state.revision
    ? revision
    : null;
}

export function formatMoyuCountdownSeconds(
  nextSaveAt: number | null | undefined,
  nowMs: number,
): number | null {
  if (typeof nextSaveAt !== "number" || !Number.isFinite(nextSaveAt)) return null;
  return Math.max(0, Math.ceil((nextSaveAt - nowMs) / 1000));
}

export function buildMoyuFrameSrc(
  playUrl: string,
  options: { nonce: number; expectedRevision?: number | null; noSync?: boolean },
): string {
  const [base, existingQuery = ""] = playUrl.split("?");
  const params = new URLSearchParams(existingQuery);
  params.set("_r", String(options.nonce));
  if (options.noSync) {
    params.set("_nosync", "1");
    params.delete("_expected_rev");
  } else if (typeof options.expectedRevision === "number" && options.expectedRevision >= 0) {
    params.set("_expected_rev", String(options.expectedRevision));
    params.delete("_nosync");
  }
  return `${base}?${params.toString()}`;
}

export function canManualSaveMoyu(status: MoyuSaveStatus): boolean {
  return status === "dirty" || status === "saved" || status === "error";
}

export function isMoyuAutoSavePaused(status: MoyuSaveStatus): boolean {
  return (
    status === "checking" ||
    status === "paused" ||
    status === "cloud_newer" ||
    status === "sync_error" ||
    status === "conflict"
  );
}

export function getMoyuManualSaveMessage(payload: {
  status: MoyuSaveStatus;
  revision: number;
  trigger?: string;
  unchanged?: boolean;
  message?: string;
}): { level: "success" | "info" | "error"; text: string } | null {
  if (payload.trigger !== "manual") return null;
  if (payload.status === "saved") {
    if (payload.unchanged) {
      return {
        level: "info",
        text:
          payload.revision > 0
            ? `当前已是最新云存档（v${payload.revision}）`
            : "当前暂无需要上传的本地进度",
      };
    }
    return {
      level: "success",
      text: payload.revision > 0 ? `已保存到云端（v${payload.revision}）` : "已保存到云端",
    };
  }
  if (payload.status === "empty" && payload.unchanged) {
    return { level: "info", text: "当前暂无需要上传的本地进度" };
  }
  if (payload.status === "error" && payload.message) {
    return { level: "error", text: payload.message };
  }
  return null;
}

export function isMoyuConflictStatus(status: MoyuSaveStatus): boolean {
  return status === "cloud_newer" || status === "conflict";
}
