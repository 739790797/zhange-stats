import { client } from "@/shared/api/http";
import type { components } from "@/shared/api/generated/schema";

export type IntegrationsSettings = components["schemas"]["IntegrationsOut"];

export type IntegrationsUpdate = components["schemas"]["IntegrationsUpdate"];

export type IntegrationsStatus = components["schemas"]["IntegrationsStatusOut"];

export async function fetchIntegrationsSettings() {
  const { data } = await client.get<IntegrationsSettings>("/settings/integrations");
  return data;
}

export async function fetchIntegrationsStatus() {
  const { data } = await client.get<IntegrationsStatus>("/settings/integrations/status");
  return data;
}

export async function updateIntegrationsSettings(payload: IntegrationsUpdate) {
  const { data } = await client.put<IntegrationsSettings>("/settings/integrations", payload);
  return data;
}
