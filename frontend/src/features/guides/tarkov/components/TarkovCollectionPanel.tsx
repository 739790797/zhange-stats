import { Alert, Button, Modal, Spin } from "antd";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchTarkovCollection,
  fetchTarkovCollectionLayout,
  saveTarkovCollectionLayout,
} from "@/features/guides/tarkov/api/guidesApi";
import { apiError, apiStatus } from "@/shared/api/apiError";
import {
  getTarkovProgressSession,
  subscribeTarkovProgressSession,
} from "../model/tarkovProgressOwner";
import { useAuthStore } from "@/features/auth/model/authStore";
import {
  applyTarkovCollectionOwnsCache,
  canPlaceCollectionItem,
  clearCollectionLayout,
  collectedIdsFromLayout,
  collectionLayoutQueryKey,
  collectionDropCell,
  collectionBoardCellSize,
  collectionItemSize,
  collectionOccupiedBounds,
  collectionViewGridSize,
  groupCollectionTrayItems,
  collectionBaseline,
  collectionDraftStore,
  sameCollectionLayout,
  sameLegacyIds,
  type CollectionDraft,
  type CollectionBaseline,
  layoutToApi,
  layoutToCollectionSlots,
  loadCollectionLayout,
  moveCollectionItem,
  pickCollectionLayoutSource,
  reconcileCollectionLayout,
  rotateCollectionDragGrab,
  saveCollectionLayout,
  toggleCollectionItem,
  type CollectionDrop,
  type CollectionLayout,
  type CollectionSlot,
  type TarkovCollectionItem,
} from "@/features/guides/tarkov/model/tarkovCollection";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import {
  collectionItemImageUrl,
  inventoryThumbUrl,
} from "@/features/guides/tarkov/model/tarkovItemImages";
import trade from "./TarkovGuideTrade.module.css";
import styles from "./TarkovCollectionPanel.module.css";

const DRAG_THRESHOLD = 5;

type DragState = {
  itemId: string;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  grabX: number;
  grabY: number;
  stride: number;
  moved: boolean;
  rotated: boolean;
  anchorCol: number;
  anchorRow: number;
  hover: CollectionDrop | null;
  valid: boolean;
};

function confirmLegacyRemovals(ids: string[], items: TarkovCollectionItem[], signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    const finish = (accepted: boolean) => {
      signal.removeEventListener("abort", abort);
      resolve(accepted);
    };
    const abort = () => {
      dialog?.destroy();
      finish(false);
    };
    const dialog = Modal.confirm({
      title: "首次保存将移除历史勾选",
      content: (
        <div>
          <p>以下道具没有放入当前布局。保存后，它们在账号中的勾选将被移除。</p>
          <ul style={{ overflowWrap: "anywhere" }}>
            {ids.map((id) => {
              const item = items.find((candidate) => candidate.id === id);
              return <li key={id}>{item ? itemLabel(item) + "（" + id + "）" : id}</li>;
            })}
          </ul>
        </div>
      ),
      okText: "确认并保存",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: () => finish(true),
      onCancel: () => finish(false),
    });
    signal.addEventListener("abort", abort, { once: true });
  });
}

function legacyRemovalIds(base: CollectionBaseline, layout: CollectionLayout): string[] {
  if (base.saved || !base.legacyItemIds?.length) return [];
  const kept = new Set(collectedIdsFromLayout(layout));
  return base.legacyItemIds.filter((itemId) => !kept.has(itemId));
}

function boardContentSize(el: HTMLElement): { width: number; height: number } {
  const css = getComputedStyle(el);
  return {
    width:
      el.clientWidth -
      (Number.parseFloat(css.paddingLeft) || 0) -
      (Number.parseFloat(css.paddingRight) || 0),
    height:
      el.clientHeight -
      (Number.parseFloat(css.paddingTop) || 0) -
      (Number.parseFloat(css.paddingBottom) || 0),
  };
}

function readGridMetrics(el: HTMLElement): {
  cell: number;
  gap: number;
  pad: number;
} {
  const css = getComputedStyle(el);
  return {
    cell: Number.parseFloat(css.getPropertyValue("--cell")) || 64,
    gap: Number.parseFloat(css.getPropertyValue("--gap")) || 2,
    pad: Number.parseFloat(css.getPropertyValue("--pad")) || 4,
  };
}

function ghostSize(
  width: number,
  height: number,
  cell: number,
  gap: number,
): { width: number; height: number } {
  return {
    width: width * cell + Math.max(0, width - 1) * gap,
    height: height * cell + Math.max(0, height - 1) * gap,
  };
}

function snappedGhostRect(
  hover: CollectionDrop | null,
  grid: HTMLElement | null,
  width: number,
  height: number,
): { left: number; top: number; width: number; height: number } | null {
  if (!hover || hover.kind !== "grid" || !grid) return null;
  const metrics = readGridMetrics(grid);
  const rect = grid.getBoundingClientRect();
  const stride = metrics.cell + metrics.gap;
  const size = ghostSize(width, height, metrics.cell, metrics.gap);
  return {
    left: rect.left + metrics.pad + hover.col * stride,
    top: rect.top + metrics.pad + hover.row * stride,
    width: size.width,
    height: size.height,
  };
}

function itemIconClass(rotated?: boolean): string {
  return rotated ? `${styles.itemIcon} ${styles.itemIconRotated}` : styles.itemIcon;
}

function itemLabel(item: TarkovCollectionItem): string {
  return item.name || item.short_name || item.id;
}

function itemShortLabel(item: TarkovCollectionItem): string {
  return (item.short_name || item.name || item.id).trim();
}

function ItemShortName({ item }: { item: TarkovCollectionItem }) {
  const short = itemShortLabel(item);
  const full = itemLabel(item);
  return (
    <span className={styles.itemName} title={full}>
      {short}
    </span>
  );
}

function isToggleClick(event: { ctrlKey: boolean; metaKey: boolean }): boolean {
  return event.ctrlKey || event.metaKey;
}

function CollectionItemImage({
  item,
  className,
}: {
  item: TarkovCollectionItem;
  className?: string;
}) {
  const hd = collectionItemImageUrl(item.icon_link, item.id);
  const fallback = inventoryThumbUrl(item.icon_link, item.id);
  const src = hd || fallback;
  if (!src) return null;
  return (
    <img
      className={className}
      src={src}
      alt=""
      draggable={false}
      decoding="async"
      onError={(event) => {
        if (!fallback || event.currentTarget.dataset.fallbackSrc === fallback) {
          return;
        }
        event.currentTarget.dataset.fallbackSrc = fallback;
        if (event.currentTarget.src !== fallback) {
          event.currentTarget.src = fallback;
        }
      }}
    />
  );
}

function FirMark() {
  return (
    <span className={styles.fir} title="战局内找到">
      <svg viewBox="0 0 16 16" aria-hidden>
        <circle cx="8" cy="8" r="6.2" fill="rgba(0,0,0,.5)" stroke="#f2f0e6" strokeWidth="1.35" />
        <path
          d="M4.55 8.2l2.2 2.25 4.75-5.05"
          fill="none"
          stroke="#f2f0e6"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

function CadDimension({
  kind,
  cells,
  col0,
  row0,
}: {
  kind: "h" | "v";
  cells: number;
  col0: number;
  row0: number;
}) {
  const style =
    kind === "h"
      ? {
          left: `calc(var(--cad) + var(--pad) + ${col0} * (var(--cell) + var(--gap)))`,
          width: `calc(${cells} * var(--cell) + ${cells - 1} * var(--gap))`,
        }
      : {
          top: `calc(var(--cad) + var(--pad) + ${row0} * (var(--cell) + var(--gap)))`,
          height: `calc(${cells} * var(--cell) + ${cells - 1} * var(--gap))`,
        };
  return (
    <div
      className={kind === "h" ? styles.cadH : styles.cadV}
      style={style}
      aria-label={kind === "h" ? `宽 ${cells} 格` : `高 ${cells} 格`}
    >
      <i className={styles.cadTick} />
      <i className={styles.cadLine} />
      <span className={styles.cadLabel}>{cells}格</span>
      <i className={styles.cadLine} />
      <i className={styles.cadTick} />
    </div>
  );
}

function CollectionItemCard({
  item,
  rotated,
  dragging,
  onPointerDown,
}: {
  item: TarkovCollectionItem;
  rotated?: boolean;
  dragging?: boolean;
  onPointerDown: (
    event: ReactPointerEvent<HTMLDivElement>,
    item: TarkovCollectionItem,
    rotated: boolean,
  ) => void;
}) {
  const count = Number(item.count || 1);
  const size = collectionItemSize(item, rotated);
  return (
    <div
      className={`${styles.item} ${styles.trayItem}${dragging ? ` ${styles.itemDragging}` : ""}`}
      style={
        {
          "--w": size.width,
          "--h": size.height,
          gridColumn: `span ${size.width}`,
          gridRow: `span ${size.height}`,
        } as CSSProperties
      }
      onPointerDown={(event) => onPointerDown(event, item, Boolean(rotated))}
      onContextMenu={(event) => {
        if (isToggleClick(event)) event.preventDefault();
      }}
    >
      <div className={styles.itemBody}>
        <CollectionItemImage item={item} className={itemIconClass(rotated)} />
        <ItemShortName item={item} />
        {item.found_in_raid ? <FirMark /> : null}
        {count > 1 ? <span className={styles.count}>{count}</span> : null}
      </div>
    </div>
  );
}

export function TarkovCollectionPanel() {
  const gameMode = useTarkovGameMode();
  const session = useSyncExternalStore(subscribeTarkovProgressSession, getTarkovProgressSession);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  if (userId !== session.userId) return <Spin />;
  return <CollectionBoard key={gameMode + ":" + session.generation} />;
}

function CollectionBoard() {
  const [attempt, setAttempt] = useState<{ id: number; resubmit?: CollectionDraft }>({ id: 0 });
  return (
    <CollectionEditor
      key={attempt.id}
      resubmit={attempt.resubmit}
      retry={(resubmit) => setAttempt({ id: attempt.id + 1, resubmit })}
    />
  );
}

function CollectionEditor({
  resubmit,
  retry,
}: {
  resubmit?: CollectionDraft;
  retry: (draft?: CollectionDraft) => void;
}) {
  const gameMode = useTarkovGameMode();
  const queryClient = useQueryClient();
  const [session] = useState(getTarkovProgressSession);
  const loggedIn = session.userId !== null;
  const [layout, setLayout] = useState<CollectionLayout | null>(null);
  const [unplacedRotated, setUnplacedRotated] = useState<Record<string, boolean>>({});
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const layoutRef = useRef<CollectionLayout | null>(null);
  const itemsRef = useRef<TarkovCollectionItem[]>([]);
  const gridEl = useRef<HTMLElement | null>(null);
  const gridSizeRef = useRef({ cols: 3, rows: 3 });
  const trayEl = useRef<HTMLElement | null>(null);
  const [boardNode, setBoardNode] = useState<HTMLDivElement | null>(null);
  const [cellPx, setCellPx] = useState(36);
  const [state, setState] = useState<{
    phase: "loading" | "confirmed" | "dirty" | "saving" | "confirming" | "error" | "conflict";
    detail?: string;
  }>({ phase: "loading" });
  const baseline = useRef<CollectionBaseline | null>(null);
  const draft = useRef<CollectionDraft | null>(null);
  const saving = useRef(false);
  const editable =
    state.phase === "confirmed" ||
    (state.phase === "saving" && !baseline.current?.legacyItemIds?.length);
  const hydrated = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      dragRef.current = null;
    };
  }, []);
  const store = useMemo(
    () => (session.userId === null ? null : collectionDraftStore(session.userId, gameMode)),
    [gameMode, session],
  );
  const catalogQuery = useQuery({
    queryKey: ["guides-tarkov-collection", gameMode],
    queryFn: () => fetchTarkovCollection(gameMode),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const items = catalogQuery.data?.items;
  const task = catalogQuery.data?.task;
  itemsRef.current = items || [];
  const layoutQuery = useQuery({
    queryKey: collectionLayoutQueryKey(gameMode, session),
    queryFn: async ({ signal }) => {
      if (!session.isCurrent()) throw new Error("账号已切换");
      const data = await fetchTarkovCollectionLayout(gameMode, signal);
      if (!session.isCurrent() || signal.aborted) throw new Error("布局请求已失效");
      collectionBaseline(data);
      return data;
    },
    enabled: loggedIn,
    networkMode: "always",
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const show = useCallback((next: CollectionLayout) => {
    layoutRef.current = next;
    setLayout(next);
  }, []);
  const confirm = useCallback(
    (base: CollectionBaseline) => {
      baseline.current = base;
      saveCollectionLayout(gameMode, base.layout);
      if (base.saved)
        applyTarkovCollectionOwnsCache(queryClient, gameMode, collectedIdsFromLayout(base.layout));
      if (!draft.current) {
        show(base.layout);
        setState({ phase: "confirmed" });
      }
    },
    [gameMode, queryClient, show],
  );

  const persistLayout = useCallback(
    async (next: CollectionLayout, base: CollectionBaseline) => {
      const signal = lifetime.current?.signal;
      if (!store || !signal || signal.aborted || !session.isCurrent()) return;
      const conflict = (detail?: string) => {
        baseline.current = null;
        setState({ phase: "conflict", detail });
      };
      let sent: CollectionDraft | null = { base, layout: next };
      try {
        if (!store.replace(draft.current, sent)) return conflict();
        draft.current = sent;
        show(next);
        if (saving.current) return;
        saving.current = true;
        baseline.current = base;
        // 同意仅适用于当前弹窗和这一份草稿，失败重试或重挂后不能沿用。
        const removals = legacyRemovalIds(base, next);
        if (removals.length) {
          setState({ phase: "confirming" });
          const approved = await confirmLegacyRemovals(removals, itemsRef.current, signal);
          if (signal.aborted || !session.isCurrent()) return;
          if (draft.current !== sent || !store.matches(sent))
            return conflict("确认期间草稿发生变化，请重新加载后核对。");
          if (!approved) {
            saving.current = false;
            setState({ phase: "dirty", detail: "已取消首次保存，历史勾选和本机草稿均已保留。" });
            return;
          }
        }
        setState({ phase: "saving" });
        // 在途期间只把最新完整意图写进草稿。前一笔确认后再更新草稿基线。
        while (sent) {
          const revision = sent.base.revision;
          if (revision === undefined) return conflict();
          const data = await saveTarkovCollectionLayout(
            {
              ...layoutToApi(sent.layout),
              expected_revision: revision,
              ...(!sent.base.saved && removals.length
                ? { confirmed_remove_item_ids: removals }
                : {}),
            },
            gameMode,
            signal,
          );
          if (signal.aborted || !session.isCurrent() || !baseline.current) return;
          const result = collectionBaseline(data);
          const latest: CollectionDraft | null = draft.current;
          if (
            !result.saved ||
            result.revision !== revision + 1 ||
            !sameCollectionLayout(result.layout, sent.layout) ||
            !latest
          )
            return conflict();
          sent = sameCollectionLayout(latest.layout, result.layout)
            ? null
            : { base: result, layout: latest.layout };
          if (!store.replace(latest, sent)) return conflict();
          draft.current = sent;
          queryClient.setQueryData(collectionLayoutQueryKey(gameMode, session), data);
          confirm(result);
        }
        saving.current = false;
      } catch (error) {
        if (signal.aborted || !session.isCurrent() || (saving.current && !baseline.current)) return;
        saving.current = false;
        baseline.current = null;
        if (apiStatus(error) === 409)
          return conflict(apiError(error, "收集布局已更新，请重新加载"));
        setState({
          phase: "error",
          detail: apiError(error, draft.current ? "收集格子保存失败" : "无法暂存收集草稿，未提交"),
        });
      }
    },
    [confirm, gameMode, queryClient, session, show, store],
  );

  useEffect(() => {
    if (!items || hydrated.current || !session.isCurrent()) return;
    if (loggedIn && (!layoutQuery.isFetchedAfterMount || layoutQuery.isFetching)) return;
    hydrated.current = true;
    const local = loadCollectionLayout(gameMode);
    if (!loggedIn) {
      show(reconcileCollectionLayout(local, items));
      setState({ phase: "confirmed" });
      return;
    }
    try {
      if (!store) throw new Error("账号尚未就绪");
      const pending = store.read();
      draft.current = pending;
      if (pending) show(pending.layout);
      if (!layoutQuery.isSuccess) {
        setState({ phase: "error", detail: apiError(layoutQuery.error, "收集布局加载失败") });
        return;
      }
      const base = collectionBaseline(layoutQuery.data);
      if (base.revision === undefined || (pending && pending.base.revision === undefined)) {
        if (!pending) show(base.layout);
        setState({
          phase: "conflict",
          detail: "缺少收集布局版本，已暂停保存。请核对云端布局和本机草稿。",
        });
        return;
      }
      const complete = (value: CollectionLayout) =>
        sameCollectionLayout(value, reconcileCollectionLayout(value, items));
      if (!complete(base.layout)) {
        setState({ phase: "conflict" });
        return;
      }
      if (pending) {
        if (
          base.saved &&
          pending.base.revision !== undefined &&
          base.revision > pending.base.revision &&
          sameCollectionLayout(base.layout, pending.layout)
        ) {
          // 超时也可能已经落账。只在新 GET 确认同一份草稿时清理。
          if (!store.replace(pending, null)) {
            setState({ phase: "conflict" });
            return;
          }
          draft.current = null;
          confirm(base);
          return;
        }
        if (
          !complete(pending.layout) ||
          base.revision !== pending.base.revision ||
          base.saved !== pending.base.saved ||
          !sameCollectionLayout(base.layout, pending.base.layout)
        ) {
          setState({ phase: "conflict" });
          return;
        }
        if (
          resubmit &&
          sameCollectionLayout(pending.layout, resubmit.layout) &&
          pending.base.revision === resubmit.base.revision &&
          pending.base.saved === resubmit.base.saved &&
          sameLegacyIds(pending.base, resubmit.base) &&
          sameCollectionLayout(pending.base.layout, resubmit.base.layout)
        )
          void persistLayout(pending.layout, base);
        else setState({ phase: "dirty" });
        return;
      }
      const picked = pickCollectionLayoutSource({ saved: base.saved, remote: base.layout, local });
      if (picked.migrateLocal) {
        if (!complete(picked.layout)) {
          setState({ phase: "conflict" });
          return;
        }
        void persistLayout(picked.layout, base);
      } else confirm(base);
    } catch (error) {
      setState({ phase: "error", detail: apiError(error, "收集草稿无法读取，已暂停同步") });
    }
  }, [
    confirm,
    gameMode,
    items,
    layoutQuery.data,
    layoutQuery.error,
    layoutQuery.isFetchedAfterMount,
    layoutQuery.isFetching,
    layoutQuery.isSuccess,
    loggedIn,
    persistLayout,
    resubmit,
    session,
    show,
    store,
  ]);

  const commitLayout = useCallback(
    (next: CollectionLayout) => {
      if (!editable || !session.isCurrent() || lifetime.current?.signal.aborted) return;
      if (!loggedIn) {
        show(next);
        saveCollectionLayout(gameMode, next);
        applyTarkovCollectionOwnsCache(queryClient, gameMode, collectedIdsFromLayout(next));
      } else if (baseline.current) void persistLayout(next, baseline.current);
    },
    [editable, gameMode, loggedIn, persistLayout, queryClient, session, show],
  );

  const toggleItem = useCallback(
    (itemId: string, rotated = false) => {
      const current = layoutRef.current;
      if (!current) return;
      const next = toggleCollectionItem(current, itemsRef.current, itemId, rotated);
      if (!next) return;
      commitLayout(next);
      setUnplacedRotated((prev) => {
        if (!(itemId in prev)) return prev;
        const { [itemId]: _dropped, ...rest } = prev;
        return rest;
      });
    },
    [commitLayout],
  );

  const { slots, uncollected } = useMemo(() => {
    if (!layout) {
      return { slots: [] as CollectionSlot[], uncollected: items || [] };
    }
    return layoutToCollectionSlots(layout, items || []);
  }, [layout, items]);

  const trayGroups = useMemo(() => groupCollectionTrayItems(uncollected), [uncollected]);

  const bounds = useMemo(
    () =>
      layout
        ? collectionOccupiedBounds(layout, items || [])
        : { width: 0, height: 0, used: 0, col0: 0, row0: 0 },
    [layout, items],
  );

  const gridSize = collectionViewGridSize();
  gridSizeRef.current = gridSize;

  useEffect(() => {
    if (!boardNode) return;
    const { cols, rows } = collectionViewGridSize();
    const update = () => {
      const { width, height } = boardContentSize(boardNode);
      setCellPx(collectionBoardCellSize(width, height, cols, rows));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(boardNode);
    return () => observer.disconnect();
  }, [boardNode]);

  const hitDrop = useCallback(
    (
      clientX: number,
      clientY: number,
      anchorCol: number,
      anchorRow: number,
    ): CollectionDrop | null => {
      const tray = trayEl.current;
      if (tray) {
        const rect = tray.getBoundingClientRect();
        if (
          clientX >= rect.left &&
          clientX <= rect.right &&
          clientY >= rect.top &&
          clientY <= rect.bottom
        ) {
          return { kind: "tray" };
        }
      }
      const grid = gridEl.current;
      if (!grid) return null;
      const rect = grid.getBoundingClientRect();
      if (
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return null;
      }
      const metrics = readGridMetrics(grid);
      const { cols, rows } = gridSizeRef.current;
      const cell = collectionDropCell(
        clientX - rect.left,
        clientY - rect.top,
        metrics.cell,
        metrics.gap,
        metrics.pad,
        anchorCol,
        anchorRow,
        cols,
        rows,
      );
      if (!cell) return null;
      return { kind: "grid", col: cell.col, row: cell.row };
    },
    [],
  );

  const dropValid = useCallback((itemId: string, dest: CollectionDrop | null, rotated: boolean) => {
    const current = layoutRef.current;
    const catalog = itemsRef.current;
    if (!current || !dest) return false;
    if (dest.kind === "tray") return true;
    return canPlaceCollectionItem(current, catalog, itemId, dest.col, dest.row, rotated);
  }, []);

  const beginDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    item: TarkovCollectionItem,
    rotated: boolean,
  ) => {
    if (event.button !== 0 || !editable) return;
    const target = event.target as HTMLElement;
    if (target.closest("button")) return;
    if (isToggleClick(event)) {
      event.preventDefault();
      toggleItem(item.id, rotated);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const metrics = readGridMetrics(event.currentTarget);
    const stride = metrics.cell + metrics.gap;
    const size = collectionItemSize(item, rotated);
    const next: DragState = {
      itemId: item.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      grabX: event.clientX - rect.left,
      grabY: event.clientY - rect.top,
      stride,
      moved: false,
      rotated,
      anchorCol: Math.max(
        0,
        Math.min(size.width - 1, Math.floor((event.clientX - rect.left) / stride)),
      ),
      anchorRow: Math.max(
        0,
        Math.min(size.height - 1, Math.floor((event.clientY - rect.top) / stride)),
      ),
      hover: null,
      valid: false,
    };
    dragRef.current = next;
    setDrag(next);
  };

  useEffect(() => {
    dragRef.current = null;
    setDrag(null);
  }, [gameMode]);

  useEffect(() => {
    const cancelDrag = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      setDrag(null);
    };
    const onMove = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const dx = event.clientX - current.startX;
      const dy = event.clientY - current.startY;
      const moved = current.moved || Math.hypot(dx, dy) >= DRAG_THRESHOLD;
      const hover = moved
        ? hitDrop(event.clientX, event.clientY, current.anchorCol, current.anchorRow)
        : null;
      const next = {
        ...current,
        x: event.clientX,
        y: event.clientY,
        moved,
        hover,
        valid: moved && dropValid(current.itemId, hover, current.rotated),
      };
      dragRef.current = next;
      setDrag(next);
    };
    const onPointerCancel = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      cancelDrag();
    };
    const onPointerUp = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      dragRef.current = null;
      setDrag(null);
      if (!current.moved || !layoutRef.current) return;
      const dest = hitDrop(event.clientX, event.clientY, current.anchorCol, current.anchorRow);
      if (!dest || !dropValid(current.itemId, dest, current.rotated)) return;
      const next = moveCollectionItem(
        layoutRef.current,
        itemsRef.current,
        current.itemId,
        dest,
        current.rotated,
      );
      if (next) commitLayout(next);
    };
    const onScroll = () => {
      const current = dragRef.current;
      if (!current || !current.moved) return;
      const hover = hitDrop(current.x, current.y, current.anchorCol, current.anchorRow);
      const next = {
        ...current,
        hover,
        valid: dropValid(current.itemId, hover, current.rotated),
      };
      dragRef.current = next;
      setDrag(next);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "r" && event.key !== "R") return;
      const current = dragRef.current;
      if (!current) return;
      event.preventDefault();
      const item = itemsRef.current.find((row) => row.id === current.itemId);
      if (!item) return;
      const size = collectionItemSize(item, current.rotated);
      const nextGrab = rotateCollectionDragGrab(
        size.width,
        size.height,
        current.anchorCol,
        current.anchorRow,
        current.grabX,
        current.grabY,
        current.stride,
      );
      const rotated = !current.rotated;
      const hover = current.moved
        ? hitDrop(current.x, current.y, nextGrab.anchorCol, nextGrab.anchorRow)
        : current.hover;
      const next = {
        ...current,
        rotated,
        anchorCol: nextGrab.anchorCol,
        anchorRow: nextGrab.anchorRow,
        grabX: nextGrab.grabX,
        grabY: nextGrab.grabY,
        hover,
        valid: current.moved && dropValid(current.itemId, hover, rotated),
      };
      dragRef.current = next;
      setDrag(next);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("blur", cancelDrag);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("blur", cancelDrag);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [commitLayout, dropValid, hitDrop]);

  const draggingItem = drag ? itemsRef.current.find((item) => item.id === drag.itemId) : undefined;
  const dragSize = draggingItem ? collectionItemSize(draggingItem, drag?.rotated) : null;
  const snappedGhost =
    drag && dragSize
      ? snappedGhostRect(drag.hover, gridEl.current, dragSize.width, dragSize.height)
      : null;
  const ghostMetrics = gridEl.current ? readGridMetrics(gridEl.current) : null;
  const floatingGhost = dragSize
    ? ghostSize(dragSize.width, dragSize.height, ghostMetrics?.cell || 40, ghostMetrics?.gap || 2)
    : null;
  const ghost =
    snappedGhost ||
    (drag && floatingGhost
      ? {
          left: drag.x - drag.grabX,
          top: drag.y - drag.grabY,
          width: floatingGhost.width,
          height: floatingGhost.height,
        }
      : null);

  if ((catalogQuery.isLoading && !catalogQuery.data) || (!!items && state.phase === "loading")) {
    return (
      <div className={trade.status}>
        <Spin />
      </div>
    );
  }

  if (catalogQuery.isError && !catalogQuery.data) {
    return (
      <Alert
        type="error"
        showIcon
        message="收集清单加载失败"
        description={apiError(catalogQuery.error, "收集清单加载失败")}
      />
    );
  }

  const total = items?.length || 0;

  return (
    <div
      className={`${styles.page}${drag?.moved ? ` ${styles.dragging}` : ""}`}
      style={{ "--cell": `${cellPx}px` } as CSSProperties}
    >
      {state.phase === "saving" ? <span role="status">正在保存收集布局…</span> : null}
      {state.phase !== "confirmed" &&
      state.phase !== "saving" &&
      state.phase !== "confirming" &&
      state.phase !== "loading" ? (
        <Alert
          type="warning"
          showIcon
          message={
            state.phase === "conflict"
              ? "收集布局存在冲突，已暂停同步"
              : draft.current
                ? "收集草稿待同步"
                : "收集布局尚未确认"
          }
          description={state.detail}
          action={
            <Button
              size="small"
              onClick={() =>
                retry(state.phase === "conflict" ? undefined : (draft.current ?? undefined))
              }
            >
              {draft.current && state.phase !== "conflict" ? "重试同步" : "重试加载"}
            </Button>
          }
        />
      ) : null}
      {!task ? <p className={styles.empty}>当前赛季目录里没有收藏家任务。</p> : null}
      {task && !items?.length ? (
        <p className={styles.empty}>这份收藏家任务暂时没有需上交的道具。</p>
      ) : null}
      <div className={styles.workspaceContainer}>
        <div className={styles.workspace}>
          <section className={styles.boardPane} aria-label="收藏家格子">
            <header className={styles.paneHead}>
              <h3 className={styles.boxTitle}>已收集</h3>
              <p className={styles.paneMeta}>
                {slots.length}/{total} · {gridSize.cols}×{gridSize.rows}
              </p>
              {editable && layout && layout.placements.length ? (
                <button
                  type="button"
                  className={styles.clearBtn}
                  onClick={() => {
                    Modal.confirm({
                      title: "清空已收集布局？",
                      content: "会移除当前格子中的所有收藏家道具，此操作不可撤销。",
                      okText: "清空",
                      okButtonProps: { danger: true },
                      cancelText: "取消",
                      onOk: () => {
                        if (layoutRef.current === layout) commitLayout(clearCollectionLayout());
                      },
                    });
                  }}
                >
                  清空
                </button>
              ) : null}
            </header>
            <div className={styles.board} ref={setBoardNode}>
              <div
                className={styles.cadWrap}
                style={
                  {
                    "--cols": gridSize.cols,
                    "--rows": gridSize.rows,
                  } as CSSProperties
                }
              >
                {bounds.used ? (
                  <>
                    <CadDimension
                      kind="h"
                      cells={bounds.width}
                      col0={bounds.col0}
                      row0={bounds.row0}
                    />
                    <CadDimension
                      kind="v"
                      cells={bounds.height}
                      col0={bounds.col0}
                      row0={bounds.row0}
                    />
                  </>
                ) : null}
                <div
                  className={styles.grid}
                  ref={(node) => {
                    gridEl.current = node;
                  }}
                >
                  {Array.from({ length: gridSize.cols * gridSize.rows }, (_, cell) => (
                    <span
                      key={cell}
                      className={styles.cellBg}
                      style={{
                        gridColumn: (cell % gridSize.cols) + 1,
                        gridRow: Math.floor(cell / gridSize.cols) + 1,
                      }}
                    />
                  ))}
                  {bounds.used ? (
                    <span
                      className={styles.bounds}
                      style={{
                        gridColumn: `${bounds.col0 + 1} / span ${bounds.width}`,
                        gridRow: `${bounds.row0 + 1} / span ${bounds.height}`,
                      }}
                    />
                  ) : null}
                  {drag?.moved && drag.hover?.kind === "grid" && draggingItem ? (
                    <span
                      className={`${styles.dropPreview}${
                        drag.valid ? ` ${styles.dropOk}` : ` ${styles.dropBad}`
                      }`}
                      style={{
                        gridColumn: `${drag.hover.col + 1} / span ${
                          collectionItemSize(draggingItem, drag.rotated).width
                        }`,
                        gridRow: `${drag.hover.row + 1} / span ${
                          collectionItemSize(draggingItem, drag.rotated).height
                        }`,
                      }}
                    />
                  ) : null}
                  {slots.map((slot) => (
                    <PlacedItem
                      key={slot.item.id}
                      slot={slot}
                      dragging={drag?.itemId === slot.item.id && drag.moved}
                      onPointerDown={beginDrag}
                    />
                  ))}
                </div>
                {!slots.length && total ? (
                  <p className={styles.boardHint}>从右侧拖入，或 Ctrl+点击自动落入</p>
                ) : null}
              </div>
            </div>
          </section>
          <section
            className={`${styles.tray}${
              drag?.moved && drag.hover?.kind === "tray" ? ` ${styles.trayHot}` : ""
            }`}
            aria-label="未收集道具"
            ref={(node) => {
              trayEl.current = node;
            }}
          >
            <header className={styles.paneHead}>
              <h3 className={styles.boxTitle}>未收集</h3>
              <p className={styles.paneMeta}>{uncollected.length}</p>
            </header>
            <div className={styles.trayBody}>
              {trayGroups.length ? (
                trayGroups.map((group) => (
                  <section key={group.key} className={styles.trayGroup}>
                    <h4 className={styles.trayGroupTitle}>
                      {group.label}
                      <span>{group.items.length}</span>
                    </h4>
                    <div className={styles.trayGrid}>
                      {group.items.map((item) => (
                        <CollectionItemCard
                          key={item.id}
                          item={item}
                          rotated={Boolean(unplacedRotated[item.id])}
                          dragging={drag?.itemId === item.id && drag.moved}
                          onPointerDown={beginDrag}
                        />
                      ))}
                    </div>
                  </section>
                ))
              ) : (
                <p className={styles.empty}>道具都在格子里。拖回这里即未收集。</p>
              )}
            </div>
          </section>
        </div>
      </div>
      {drag?.moved && draggingItem && ghost ? (
        <div
          className={styles.ghost}
          style={
            {
              left: ghost.left,
              top: ghost.top,
              width: ghost.width,
              height: ghost.height,
              "--w": dragSize?.width,
              "--h": dragSize?.height,
            } as CSSProperties
          }
        >
          {collectionItemImageUrl(draggingItem.icon_link, draggingItem.id) ||
          inventoryThumbUrl(draggingItem.icon_link, draggingItem.id) ? (
            <CollectionItemImage item={draggingItem} className={itemIconClass(drag.rotated)} />
          ) : (
            <span>{itemLabel(draggingItem)}</span>
          )}
        </div>
      ) : null}
    </div>
  );
}

function PlacedItem({
  slot,
  dragging,
  onPointerDown,
}: {
  slot: CollectionSlot;
  dragging?: boolean;
  onPointerDown: (
    event: ReactPointerEvent<HTMLDivElement>,
    item: TarkovCollectionItem,
    rotated: boolean,
  ) => void;
}) {
  const { item } = slot;
  const count = Number(item.count || 1);
  return (
    <div
      className={`${styles.item}${dragging ? ` ${styles.itemDragging}` : ""}`}
      style={
        {
          gridColumn: `${slot.col + 1} / span ${slot.width}`,
          gridRow: `${slot.row + 1} / span ${slot.height}`,
          "--w": slot.width,
          "--h": slot.height,
        } as CSSProperties
      }
      onPointerDown={(event) => onPointerDown(event, item, Boolean(slot.rotated))}
      onContextMenu={(event) => {
        if (isToggleClick(event)) event.preventDefault();
      }}
    >
      <div className={styles.itemBody}>
        <CollectionItemImage item={item} className={itemIconClass(slot.rotated)} />
        <ItemShortName item={item} />
        {item.found_in_raid ? <FirMark /> : null}
        {count > 1 ? <span className={styles.count}>{count}</span> : null}
      </div>
    </div>
  );
}
