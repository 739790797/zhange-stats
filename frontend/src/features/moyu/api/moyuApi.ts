import { client } from "@/shared/api/http";
import type { components } from "@/shared/api/generated/schema";

export type MoyuGameItem = components["schemas"]["MoyuGameItem"];
export type MoyuGamesResponse = components["schemas"]["MoyuGamesResponse"];
export type MoyuGameSave = components["schemas"]["MoyuGameSaveOut"];
export type MoyuGameSaveDeleteResult = components["schemas"]["MoyuGameSaveDeleteOut"];

export async function fetchMoyuGames(): Promise<MoyuGamesResponse> {
  const { data } = await client.get<MoyuGamesResponse>("/moyu/games");
  return data;
}

export async function fetchMoyuGame(gameId: string): Promise<MoyuGameItem> {
  const { data } = await client.get<MoyuGameItem>(`/moyu/games/${encodeURIComponent(gameId)}`);
  return data;
}

export async function fetchMoyuSave(gameId: string): Promise<MoyuGameSave> {
  const { data } = await client.get<MoyuGameSave>(`/moyu/saves/${encodeURIComponent(gameId)}`, {
    headers: { "Cache-Control": "no-cache" },
    params: { _t: Date.now() },
  });
  return data;
}

export async function deleteMoyuSave(
  gameId: string,
  expectedRevision: number,
): Promise<MoyuGameSaveDeleteResult> {
  const { data } = await client.delete<MoyuGameSaveDeleteResult>(
    `/moyu/saves/${encodeURIComponent(gameId)}`,
    { params: { expected_revision: expectedRevision } },
  );
  return data;
}
