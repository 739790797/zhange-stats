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
  cloudExists?: boolean;
  cloudRevision?: number;
  cloudSaveBytes?: number;
  cloudUpdatedAt?: string | null;
  autoSaveEnabled?: boolean;
  message?: string;
};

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

export function isMoyuConflictStatus(status: MoyuSaveStatus): boolean {
  return status === "cloud_newer" || status === "conflict";
}
