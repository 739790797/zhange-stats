import { client } from "@/shared/api/http";
import type { components } from "@/shared/api/generated/schema";

export type ArknightsGachaPreviewRequest = components["schemas"]["ArknightsGachaPreviewRequest"];
export type ArknightsGachaPreview = components["schemas"]["ArknightsGachaPreviewOut"];
export type ArknightsGachaConfirmRequest = components["schemas"]["ArknightsGachaConfirmRequest"];
export type ArknightsGachaConfirm = components["schemas"]["ArknightsGachaConfirmOut"];
export type ArknightsGachaPool = components["schemas"]["ArknightsGachaPoolOut"];
export type ArknightsGachaRoles = components["schemas"]["ArknightsGachaRolesOut"];
export type ArknightsGachaSummary = components["schemas"]["ArknightsGachaSummaryOut"];
export type ArknightsGachaSync = components["schemas"]["ArknightsGachaSyncOut"];
export type ArknightsGachaDelete = components["schemas"]["ArknightsGachaDeleteOut"];

const path = "/skland/arknights/gacha";
export const arknightsGachaRolesQueryKey = ["arknights-gacha-roles"];

export async function fetchArknightsGachaRoles() {
  const { data } = await client.get<ArknightsGachaRoles>(`${path}/roles`);
  return data;
}

export async function previewArknightsGachaImport(payload: ArknightsGachaPreviewRequest) {
  const { data } = await client.post<ArknightsGachaPreview>(`${path}/import-preview`, payload);
  return data;
}

export async function confirmArknightsGachaImport(payload: ArknightsGachaConfirmRequest) {
  const { data } = await client.post<ArknightsGachaConfirm>(`${path}/import-confirm`, payload);
  return data;
}

export async function fetchArknightsGachaSummary(uid: string) {
  const { data } = await client.get<ArknightsGachaSummary>(`${path}/summary`, { params: { uid } });
  return data;
}

export async function requestArknightsGachaSync(uid: string) {
  const { data } = await client.post<ArknightsGachaSync>(`${path}/sync`, { uid });
  return data;
}

export async function deleteArknightsGachaHistory(uid: string) {
  const { data } = await client.delete<ArknightsGachaDelete>(path, { data: { uid } });
  return data;
}
