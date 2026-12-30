import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useAuthStore } from "@/features/auth/model/authStore";
import { getTarkovProgressSession } from "../model/tarkovProgressOwner";
import {
  TARKOV_GAME_MODE_STORAGE_KEY,
  applyRuntimeMode,
  getTarkovGameMode,
  loadTarkovGameMode,
  persistTarkovGameMode,
  type TarkovGameMode,
} from "@/features/guides/tarkov/model/tarkovGameMode";
import { TarkovGameModeContext } from "@/features/guides/tarkov/providers/tarkovGameModeContext";

// 资料与设施返回整份快照。切换栏目会卸载面板，操作顺序需由共同的 Provider 保留。
function createSaveScope() {
  let generation = 0;
  let sequence = 0;
  let active = false;
  const latest = new Map<string, number>();
  function expire() {
    generation++;
    latest.clear();
  }
  return {
    observe() {
      active = true;
      const unsubscribe = useAuthStore.subscribe((next, previous) => {
        if (next.user?.id !== previous.user?.id) expire();
      });
      return () => {
        unsubscribe();
        active = false;
      };
    },
    begin(resource: "profile" | "hideout", gameMode: TarkovGameMode, userId: number) {
      const key = resource + ":" + gameMode;
      const owner = { userId, generation, gameMode, sequence: ++sequence };
      // 另一页可能已认领进度，而本页尚未收到身份事件。无效操作不能在归属恢复后复活。
      const session = getTarkovProgressSession();
      if (session.userId === userId && session.isCurrent()) latest.set(key, owner.sequence);
      return {
        ...owner,
        isCurrent: () =>
          active &&
          generation === owner.generation &&
          useAuthStore.getState().user?.id === userId &&
          latest.get(key) === owner.sequence &&
          session.isCurrent(),
        isVisible: () => getTarkovGameMode() === gameMode,
      };
    },
  };
}

export type TarkovSaveScope = ReturnType<typeof createSaveScope>;
const SaveScope = createContext<TarkovSaveScope | null>(null);

export function TarkovSaveConsumer({
  children,
}: {
  children: (scope: TarkovSaveScope) => ReactNode;
}) {
  const scope = useContext(SaveScope);
  if (!scope) throw new Error("Missing TarkovGameModeProvider");
  return children(scope);
}

export function TarkovGameModeProvider({ children }: { children: ReactNode }) {
  const [scope] = useState(createSaveScope);
  useLayoutEffect(() => scope.observe(), [scope]);
  const [mode, setModeState] = useState<TarkovGameMode>(() => getTarkovGameMode());
  const setMode = useCallback((next: TarkovGameMode) => {
    setModeState(persistTarkovGameMode(next));
  }, []);

  useEffect(() => {
    const syncFromStorage = () => {
      const loaded = loadTarkovGameMode();
      applyRuntimeMode(loaded);
      setModeState(loaded);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key && event.key !== TARKOV_GAME_MODE_STORAGE_KEY) return;
      syncFromStorage();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) syncFromStorage();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  const value = useMemo(() => ({ mode, setMode }), [mode, setMode]);
  return (
    <TarkovGameModeContext.Provider value={value}>
      <SaveScope.Provider value={scope}>{children}</SaveScope.Provider>
    </TarkovGameModeContext.Provider>
  );
}
