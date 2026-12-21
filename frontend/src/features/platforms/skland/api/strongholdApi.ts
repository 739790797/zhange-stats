import { client } from "@/shared/api/http";
import type { components, paths } from "@/shared/api/generated/schema";

export const strongholdQueryKey = ["arknights-stronghold"] as const;

const path = "/skland/arknights/stronghold";

type Schema = components["schemas"];
type CommunityQuery = NonNullable<
  paths["/api/skland/arknights/stronghold/community"]["get"]["parameters"]["query"]
>;
type HistoryQuery = NonNullable<
  paths["/api/skland/arknights/stronghold/history"]["get"]["parameters"]["query"]
>;
type OwnQuery = NonNullable<
  paths["/api/skland/arknights/stronghold/me"]["get"]["parameters"]["query"]
>;
export type StrongholdVersion = Schema["StrongholdVersionOut"];
export type StrongholdChangelogData = Schema["StrongholdChangelogOut"];
export type StrongholdChangelogChange = Schema["StrongholdChangelogChangeOut"];
export type StrongholdChangelogEntry = Schema["StrongholdChangelogEntryOut"];
export type StrongholdChangelogSections = Schema["StrongholdChangelogSectionsOut"];
export type StrongholdChangelogCard = Schema["StrongholdChangelogCardOut"];
export type StrongholdChangelogDetail = Schema["StrongholdChangelogDetailOut"];
export type StrongholdChangelogBond = Schema["StrongholdChangelogBondOut"];
export type StrongholdChangelogBondRosterMember = Schema["StrongholdChangelogBondRosterMemberOut"];
export type StrongholdChangelogOperator = Schema["StrongholdChangelogOperatorOut"];
export type StrongholdChangelogOperatorPhase = Schema["StrongholdChangelogOperatorPhaseOut"];
export type StrongholdChangelogOther = Schema["StrongholdChangelogOtherOut"];
export type StrongholdBond = Schema["StrongholdBondOut"];
export type StrongholdSyncStatus = Schema["StrongholdSyncStatus"];
export type StrongholdMatch = Schema["StrongholdMatchOut"];
export type StrongholdMember = Schema["StrongholdMemberOut"];
export type StrongholdScope = Schema["StrongholdScopeOut"];
export type StrongholdRecord = Schema["StrongholdRecordOut"];
export type StrongholdRecordDetail = Schema["StrongholdRecordDetailOut"];
export type StrongholdMode = NonNullable<StrongholdScope["mode_type"]>;
export type StrongholdOwn = Schema["StrongholdOwnOut"];
export type StrongholdCommunity = Schema["StrongholdCommunityOut"];
export type StrongholdDiaryEffectHistory = Schema["StrongholdDiaryEffectHistoryOut"];
export type StrongholdDiaryEffectRevision = Schema["StrongholdDiaryEffectRevisionOut"];
export type StrongholdDiaryEffectVersion = Schema["StrongholdDiaryEffectVersionOut"];
export type StrongholdDiaryOperator = Schema["StrongholdDiaryOperatorOut"];
export type StrongholdDiaryOperatorBond = Schema["StrongholdDiaryOperatorBondOut"];
export type StrongholdHistory = Schema["StrongholdHistoryOut"];
export type StrongholdHistoryResult = NonNullable<HistoryQuery["result"]>;
export type StrongholdRoleSelection = Schema["StrongholdSyncIn"];

export async function fetchStrongholdChangelog(signal?: AbortSignal) {
  return (await client.get<StrongholdChangelogData>(`${path}/changelog`, { signal })).data;
}

export async function fetchStrongholdCommunity(params: CommunityQuery, signal?: AbortSignal) {
  return (await client.get<StrongholdCommunity>(`${path}/community`, { params, signal })).data;
}

export async function fetchStrongholdHistory(params: HistoryQuery, signal?: AbortSignal) {
  return (await client.get<StrongholdHistory>(`${path}/history`, { params, signal })).data;
}

export async function fetchStrongholdOwn(params: OwnQuery, signal?: AbortSignal) {
  return (await client.get<StrongholdOwn>(`${path}/me`, { params, signal })).data;
}

export async function fetchStrongholdReport(id: string, signal?: AbortSignal) {
  return (await client.get<StrongholdMatch>(`${path}/reports/${id}`, { signal })).data;
}

export async function fetchStrongholdRecord(id: string, signal?: AbortSignal) {
  return (await client.get<StrongholdRecordDetail>(`${path}/views/${id}`, { signal })).data;
}

export async function syncStrongholdRole(body: StrongholdRoleSelection) {
  return (await client.post<StrongholdSyncStatus>(`${path}/sync`, body)).data;
}
