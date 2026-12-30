import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "@/features/auth/model/authStore";
import { fetchTarkovProfile } from "@/features/guides/tarkov/api/guidesApi";
import {
  loadTarkovPrestigeLevel,
  parseTarkovPrestigeLevel,
  persistTarkovPrestigeLevel,
  subscribeTarkovPrestigeLevel,
} from "@/features/guides/tarkov/model/tarkovPrestige";
import { getTarkovProgressSession } from "@/features/guides/tarkov/model/tarkovProgressOwner";
import { progressQueryFn } from "@/features/guides/tarkov/model/tarkovProgressQuery";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";

export function useTarkovPrestigeLevel(opts?: { fetchProfile?: boolean }): {
  prestigeLevel: number;
  setPrestigeLevel: (next: number) => void;
} {
  const mode = useTarkovGameMode();
  const userId = useAuthStore((s) => s.user?.id);
  const session = getTarkovProgressSession();
  const fetchProfile = opts?.fetchProfile ?? true;
  const prestigeLevel = useSyncExternalStore<number>(
    subscribeTarkovPrestigeLevel,
    () => loadTarkovPrestigeLevel(mode),
    () => 0,
  );
  const profileQuery = useQuery({
    queryKey: ["guides-tarkov-profile", mode],
    queryFn: progressQueryFn(session, fetchTarkovProfile),
    staleTime: 60_000,
    retry: 1,
    enabled: fetchProfile && userId != null && session.userId === userId,
  });

  useEffect(() => {
    if (!profileQuery.isSuccess || !profileQuery.data) return;
    if (session.userId !== userId || !session.isCurrent()) return;
    persistTarkovPrestigeLevel(mode, parseTarkovPrestigeLevel(profileQuery.data.prestige_level));
  }, [mode, profileQuery.data, profileQuery.isSuccess, session, userId]);

  const setPrestigeLevel = useCallback(
    (next: number) => {
      persistTarkovPrestigeLevel(mode, next);
    },
    [mode],
  );
  return { prestigeLevel, setPrestigeLevel };
}
