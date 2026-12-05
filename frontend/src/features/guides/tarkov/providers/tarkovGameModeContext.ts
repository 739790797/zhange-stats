import { createContext, useContext } from "react";
import type { TarkovGameMode } from "@/features/guides/tarkov/model/tarkovGameMode";

export type TarkovGameModeContextValue = {
  mode: TarkovGameMode;
  setMode: (mode: TarkovGameMode) => void;
};

export const TarkovGameModeContext = createContext<TarkovGameModeContextValue>({
  mode: "pvp",
  setMode: () => undefined,
});

export function useTarkovGameMode(): TarkovGameMode {
  return useContext(TarkovGameModeContext).mode;
}

export function useTarkovGameModeControls(): TarkovGameModeContextValue {
  return useContext(TarkovGameModeContext);
}
