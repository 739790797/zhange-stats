import { notification } from "antd";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import { useTarkovTraderRestock } from "@/features/guides/tarkov/hooks/useTarkovTraderRestock";
import {
  RESTOCK_REMINDER_STORAGE_KEY,
  clampReminderLeadMinutes,
  findDueRestockReminders,
  loadReminderStore,
  saveReminderStore,
  type RestockReminderMap,
  type RestockReminderStore,
} from "@/features/guides/tarkov/model/tarkovTraderRestock";
import {
  TarkovRestockReminderModal,
  type RestockReminderTarget,
} from "@/features/guides/tarkov/components/TarkovRestockReminderModal";

type RestockReminderContextValue = {
  reminders: RestockReminderMap;
  openReminderModal: (target: RestockReminderTarget) => void;
  getReminderLead: (slug: string) => number | null;
};

const RestockReminderContext = createContext<RestockReminderContextValue | null>(null);

export function TarkovRestockReminderProvider({ children }: { children: ReactNode }) {
  const gameMode = useTarkovGameMode();
  const [store, setStore] = useState<RestockReminderStore>(() => loadReminderStore());
  const storeRef = useRef<RestockReminderStore>(store);
  storeRef.current = store;
  const [modalTarget, setModalTarget] = useState<RestockReminderTarget | null>(null);
  const firedRef = useRef<Set<string>>(new Set());
  const [api, contextHolder] = notification.useNotification();

  const reminders = useMemo(() => store[gameMode] ?? {}, [store, gameMode]);
  const hasReminders = Object.keys(reminders).length > 0;
  const restockQuery = useTarkovTraderRestock({ enabled: hasReminders });

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== RESTOCK_REMINDER_STORAGE_KEY) return;
      const next = loadReminderStore();
      storeRef.current = next;
      setStore(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const clearFiredFor = useCallback((mode: string, normalizedSlug: string) => {
    const prefix = `${mode}:${normalizedSlug}:`;
    for (const key of Array.from(firedRef.current)) {
      if (key.startsWith(prefix)) {
        firedRef.current.delete(key);
      }
    }
  }, []);

  const updateStore = useCallback(
    (updater: (prev: RestockReminderStore) => RestockReminderStore) => {
      const next = updater(storeRef.current);
      storeRef.current = next;
      saveReminderStore(next);
      setStore(next);
    },
    [],
  );

  const handleSave = useCallback(
    (slug: string, leadMinutes: number) => {
      const normalizedSlug = slug.trim().toLowerCase();
      const clamped = clampReminderLeadMinutes(leadMinutes);
      clearFiredFor(gameMode, normalizedSlug);
      updateStore((prev) => ({
        ...prev,
        [gameMode]: {
          ...prev[gameMode],
          [normalizedSlug]: {
            leadMinutes: clamped,
            updatedAt: Date.now(),
          },
        },
      }));
      if (typeof Notification !== "undefined" && Notification.permission === "default") {
        try {
          void Promise.resolve(Notification.requestPermission()).catch(() => {
            // 忽略权限弹窗异常，站内提示仍可正常工作
          });
        } catch {
          // 忽略旧版浏览器同步抛错，站内提示仍可正常工作
        }
      }
      api.success({
        message: "已设置补货提醒",
        description:
          clamped === 0
            ? `将在 ${modalTarget?.english || normalizedSlug}（${gameMode.toUpperCase()}）补货时提醒您。`
            : `将在 ${modalTarget?.english || normalizedSlug}（${gameMode.toUpperCase()}）补货前 ${clamped} 分钟提醒您。`,
        placement: "bottomRight",
        duration: 3,
      });
    },
    [api, clearFiredFor, gameMode, modalTarget?.english, updateStore],
  );

  const handleRemove = useCallback(
    (slug: string) => {
      const normalizedSlug = slug.trim().toLowerCase();
      clearFiredFor(gameMode, normalizedSlug);
      updateStore((prev) => {
        const nextMode = { ...prev[gameMode] };
        delete nextMode[normalizedSlug];
        return {
          ...prev,
          [gameMode]: nextMode,
        };
      });
      api.info({
        message: "已取消补货提醒",
        description: `${modalTarget?.english || normalizedSlug}（${gameMode.toUpperCase()}）的补货提醒已移除。`,
        placement: "bottomRight",
        duration: 2.5,
      });
    },
    [api, clearFiredFor, gameMode, modalTarget?.english, updateStore],
  );

  useEffect(() => {
    if (!hasReminders || !restockQuery.data?.items?.length) return undefined;
    const checkDue = () => {
      const due = findDueRestockReminders(
        gameMode,
        restockQuery.data?.items,
        reminders,
        firedRef.current,
        Date.now(),
      );
      for (const item of due) {
        if (firedRef.current.size > 200) {
          const oldest = firedRef.current.values().next().value;
          if (oldest !== undefined) firedRef.current.delete(oldest);
        }
        firedRef.current.add(item.cycleKey);
        const title = `${item.english} 即将补货（${gameMode.toUpperCase()}）`;
        const body =
          item.leadMinutes === 0 || item.remainingMs <= 1000
            ? `${item.english} 已到补货时间，请刷新查看库存。`
            : `${item.english} 将在约 ${Math.max(1, Math.ceil(item.remainingMs / 60_000))} 分钟后补货。`;
        if (typeof Notification !== "undefined" && Notification.permission === "granted") {
          try {
            new Notification(title, {
              body,
              icon: item.portraitLink || undefined,
              tag: item.cycleKey,
            });
          } catch {
            // 桌面通知受浏览器策略限制时依赖下方站内提示降级
          }
        }
        api.warning({
          message: title,
          description: body,
          placement: "bottomRight",
          duration: 8,
        });
      }
    };
    checkDue();
    const timer = window.setInterval(checkDue, 1000);
    return () => window.clearInterval(timer);
  }, [api, gameMode, hasReminders, reminders, restockQuery.data?.items]);

  const openReminderModal = useCallback((target: RestockReminderTarget) => {
    setModalTarget(target);
  }, []);

  const getReminderLead = useCallback(
    (slug: string): number | null => {
      const entry = reminders[slug.trim().toLowerCase()];
      return entry ? entry.leadMinutes : null;
    },
    [reminders],
  );

  const value = useMemo<RestockReminderContextValue>(
    () => ({ reminders, openReminderModal, getReminderLead }),
    [reminders, openReminderModal, getReminderLead],
  );

  return (
    <RestockReminderContext.Provider value={value}>
      {contextHolder}
      {children}
      <TarkovRestockReminderModal
        open={modalTarget !== null}
        gameMode={gameMode}
        target={modalTarget}
        existingLeadMinutes={modalTarget ? getReminderLead(modalTarget.slug) : null}
        onSave={handleSave}
        onRemove={handleRemove}
        onClose={() => setModalTarget(null)}
      />
    </RestockReminderContext.Provider>
  );
}

// oxlint-disable-next-line react/only-export-components
export function useTarkovRestockReminders(): RestockReminderContextValue {
  const ctx = useContext(RestockReminderContext);
  if (!ctx) {
    return {
      reminders: {},
      openReminderModal: () => {},
      getReminderLead: () => null,
    };
  }
  return ctx;
}
