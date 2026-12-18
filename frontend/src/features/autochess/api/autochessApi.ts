import { client } from "@/shared/api/http";
import type { components } from "@/shared/api/generated/schema";

export type AutochessCombatContext = components["schemas"]["AutochessCombatContext"];
export type AutochessBoardUnitIn = components["schemas"]["AutochessBoardUnitIn"];
export type AutochessStartRunIn = components["schemas"]["AutochessStartRunIn"];
export type AutochessRunSummaryOut = components["schemas"]["AutochessRunSummaryOut"];
export type AutochessActiveRunOut = components["schemas"]["AutochessActiveRunOut"];
export type AutochessActiveRunResponse = components["schemas"]["AutochessActiveRunResponse"];
export type AutochessSaveStateIn = components["schemas"]["AutochessSaveStateIn"];
export type AutochessMatchIn = components["schemas"]["AutochessMatchIn"];
export type AutochessMatchOut = components["schemas"]["AutochessMatchOut"];
export type AutochessFinishRunIn = components["schemas"]["AutochessFinishRunIn"];
export type AutochessLeaderboardEntryOut = components["schemas"]["AutochessLeaderboardEntryOut"];
export type AutochessLeaderboardOut = components["schemas"]["AutochessLeaderboardOut"];
export type AutochessRunDetailOut = components["schemas"]["AutochessRunDetailOut"];

export async function startAutochessRun(
  body: AutochessStartRunIn,
  signal?: AbortSignal,
): Promise<AutochessActiveRunOut> {
  const { data } = await client.post<AutochessActiveRunOut>("/autochess/runs", body, { signal });
  return data;
}

export async function fetchActiveAutochessRun(
  signal?: AbortSignal,
): Promise<AutochessActiveRunResponse> {
  const { data } = await client.get<AutochessActiveRunResponse>("/autochess/runs/active", {
    signal,
  });
  return data;
}

export async function saveAutochessRunState(
  runId: string,
  body: AutochessSaveStateIn,
  signal?: AbortSignal,
): Promise<AutochessRunSummaryOut> {
  const { data } = await client.put<AutochessRunSummaryOut>(
    `/autochess/runs/${encodeURIComponent(runId)}/state`,
    body,
    { signal },
  );
  return data;
}

export async function matchAutochessOpponent(
  body: AutochessMatchIn,
  signal?: AbortSignal,
): Promise<AutochessMatchOut> {
  const { data } = await client.post<AutochessMatchOut>("/autochess/match", body, { signal });
  return data;
}

export async function finishAutochessRun(
  runId: string,
  body: AutochessFinishRunIn,
  signal?: AbortSignal,
): Promise<AutochessRunSummaryOut> {
  const { data } = await client.post<AutochessRunSummaryOut>(
    `/autochess/runs/${encodeURIComponent(runId)}/finish`,
    body,
    { signal },
  );
  return data;
}

export async function fetchAutochessLeaderboard(
  limit = 30,
  version?: string,
): Promise<AutochessLeaderboardOut> {
  const params: Record<string, string | number> = { limit };
  if (version) {
    params.version = version;
  }
  const { data } = await client.get<AutochessLeaderboardOut>("/autochess/leaderboard", {
    params,
  });
  return data;
}

export async function fetchAutochessRunDetail(runId: string): Promise<AutochessRunDetailOut> {
  const { data } = await client.get<AutochessRunDetailOut>(
    `/autochess/runs/${encodeURIComponent(runId)}`,
  );
  return data;
}
