import { useCallback, useSyncExternalStore } from "react";
import {
  loadTarkovPmcFaction,
  persistTarkovPmcFaction,
  subscribeTarkovPmcFaction,
  type TarkovPmcFactionChoice,
} from "@/features/guides/tarkov/model/tarkovPmcFaction";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";

export function useTarkovPmcFaction(): {
  faction: TarkovPmcFactionChoice;
  setFaction: (next: TarkovPmcFactionChoice) => void;
} {
  const mode = useTarkovGameMode();
  const faction = useSyncExternalStore<TarkovPmcFactionChoice>(
    subscribeTarkovPmcFaction,
    () => loadTarkovPmcFaction(mode),
    () => "",
  );
  const setFaction = useCallback(
    (next: TarkovPmcFactionChoice) => {
      persistTarkovPmcFaction(mode, next);
    },
    [mode],
  );
  return { faction, setFaction };
}
