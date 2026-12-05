import { useCallback, useRef, useState } from "react";
import {
  initialTarkovRaidDockOpen,
  persistTarkovRaidDockOpen,
} from "@/features/guides/tarkov/model/tarkovRaidDockPrefs";

export function useTarkovRaidDockOpen() {
  const [dockOpen, setDockOpenState] = useState(initialTarkovRaidDockOpen);
  const dockOpenRef = useRef(dockOpen);
  dockOpenRef.current = dockOpen;
  const setDockOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    const value = typeof next === "function" ? next(dockOpenRef.current) : next;
    dockOpenRef.current = value;
    setDockOpenState(value);
    persistTarkovRaidDockOpen(value);
  }, []);
  return [dockOpen, setDockOpen] as const;
}
