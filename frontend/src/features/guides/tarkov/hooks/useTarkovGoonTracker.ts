import { useContext } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchTarkovGoons, type TarkovGoonTracker } from "@/features/guides/tarkov/api/guidesApi";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import {
  TarkovGoonTrackerLiveContext,
  getGoonSnapshotGeneration,
  goonsQueryKey,
  resolveGoonStatusFromRest,
} from "@/features/guides/tarkov/providers/tarkovGoonTrackerLiveShared";

export function useTarkovGoonTracker() {
  const gameMode = useTarkovGameMode();
  const queryClient = useQueryClient();
  const { live } = useContext(TarkovGoonTrackerLiveContext);
  const query = useQuery({
    queryKey: goonsQueryKey(gameMode),
    queryFn: async ({ signal }) => {
      const startGen = getGoonSnapshotGeneration(queryClient, gameMode);
      const incoming = await fetchTarkovGoons({ signal });
      const current = queryClient.getQueryData<TarkovGoonTracker>(goonsQueryKey(gameMode));
      return resolveGoonStatusFromRest(queryClient, gameMode, current, incoming, startGen);
    },
    staleTime: live ? Infinity : 8_000,
    refetchInterval: live ? false : 8_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  return {
    status: query.data,
    live,
    isLoading: query.isLoading && !query.data,
    isError: query.isError,
  };
}
