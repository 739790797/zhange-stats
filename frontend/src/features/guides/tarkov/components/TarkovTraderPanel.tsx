import { Alert, Spin } from "antd";
import { BellFilled, BellOutlined } from "@ant-design/icons";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
} from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { fetchTarkovTraderDetail } from "@/features/guides/tarkov/api/guidesApi";
import { apiError } from "@/shared/api/apiError";
import { safeHttpUrl } from "@/shared/lib/safeHttpUrl";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import { TARKOV_TASKS_PATH, tarkovTaskHref } from "@/features/guides/tarkov/model/tarkovHomeNav";
import { useTarkovDocumentTitle } from "@/features/guides/tarkov/hooks/useTarkovDocumentTitle";
import { formatMoney } from "@/features/guides/tarkov/model/tarkovMoney";
import {
  collectionItemImageUrl,
  inventoryThumbUrl,
  transparentThumbUrl,
} from "@/features/guides/tarkov/model/tarkovItemImages";
import { itemHrefFromTypes } from "@/features/guides/tarkov/model/tarkovItemTypes";
import {
  TARKOV_TRADER_SEARCH_MAX_LENGTH,
  validateTraderSearchQuery,
} from "@/features/guides/tarkov/model/tarkovQueryState";
import {
  useRestockExpiryRefetch,
  useTarkovTraderRestock,
} from "@/features/guides/tarkov/hooks/useTarkovTraderRestock";
import {
  formatRestockCountdown,
  isRegularTraderSlug,
} from "@/features/guides/tarkov/model/tarkovTraderRestock";
import { useTarkovRestockReminders } from "@/features/guides/tarkov/providers/tarkovRestockReminderContext";
import {
  buildTraderCategoryPills,
  buildTraderSubcategoryPills,
  classifyOfferHandbook,
  computeGridMetrics,
  computeOfferFleaDeal,
  formatOfferCellPrice,
  formatOfferFullPrice,
  groupTraderOffers,
  isOfferFieldKnown,
  packTraderGrid,
  resolveOfferDimensions,
  resolveOfferTint,
  traderOfferKey,
  type OfferTint,
  type TraderGridOffer,
  type TraderGridSection,
} from "@/features/guides/tarkov/model/tarkovTraderGrid";
import styles from "./TarkovTraderPanel.module.css";

type Props = {
  slug: string;
};

type TraderDetailWithMeta = {
  resource_status?: string;
  warnings?: string[];
};

type HoverState = {
  offer: TraderGridOffer;
  anchorRect: DOMRect;
  key: string;
};

const LOYALTY = [
  { value: 1, label: "I" },
  { value: 2, label: "II" },
  { value: 3, label: "III" },
  { value: 4, label: "IV" },
] as const;

const TINT_CLASS: Record<OfferTint, string> = {
  default: styles.tintDefault,
  black: styles.tintBlack,
  blue: styles.tintBlue,
  violet: styles.tintViolet,
  green: styles.tintGreen,
  yellow: styles.tintYellow,
  orange: styles.tintOrange,
  red: styles.tintRed,
  grey: styles.tintGrey,
};

function defaultWidthEstimate(): number {
  if (typeof window === "undefined") return 1120;
  return Math.max(740, Math.min(1440, window.innerWidth - 56));
}

/** 每秒只重绘倒计时这一小块，避免带动整个商品货架重绘。 */
function RestockCountdown({
  gameMode,
  slug,
  resetTime,
  onRefetch,
}: {
  gameMode: string;
  slug: string;
  resetTime: string | undefined;
  onRefetch?: () => unknown;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const singleItem = useMemo(
    () => (resetTime ? [{ slug, reset_time: resetTime }] : undefined),
    [resetTime, slug],
  );
  useRestockExpiryRefetch(
    gameMode,
    singleItem,
    nowMs,
    onRefetch ?? (() => undefined),
    Boolean(onRefetch && resetTime),
  );
  const { text } = formatRestockCountdown(resetTime, nowMs);
  return <span className={styles.restockTime}>{text}</span>;
}

function OfferArtwork({ offer }: { offer: TraderGridOffer }) {
  const candidates = useMemo(() => {
    const list = [
      collectionItemImageUrl(offer.icon_link, offer.item_id),
      transparentThumbUrl(offer.icon_link),
      inventoryThumbUrl(offer.icon_link, offer.item_id),
    ].filter(Boolean);
    return [...new Set(list)];
  }, [offer.icon_link, offer.item_id]);
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    setIdx(0);
  }, [candidates]);

  const src = candidates[idx];
  if (!src) return null;

  return (
    <img
      className={styles.tileImg}
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => {
        setIdx((prev) => prev + 1);
      }}
    />
  );
}

function OfferPopover({
  state,
  traderLabel,
  onCancelHide,
  onScheduleHide,
  onPopoverBlur,
}: {
  state: HoverState;
  traderLabel: string;
  onCancelHide: () => void;
  onScheduleHide: () => void;
  onPopoverBlur: (event: FocusEvent) => void;
}) {
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>(() => ({
    left: Math.max(8, state.anchorRect.right + 10),
    top: Math.max(8, state.anchorRect.top),
  }));

  useEffect(() => {
    const el = popRef.current;
    if (!el) return;
    el.addEventListener("mouseenter", onCancelHide);
    el.addEventListener("mouseleave", onScheduleHide);
    el.addEventListener("focusout", onPopoverBlur);
    return () => {
      el.removeEventListener("mouseenter", onCancelHide);
      el.removeEventListener("mouseleave", onScheduleHide);
      el.removeEventListener("focusout", onPopoverBlur);
    };
  }, [onCancelHide, onPopoverBlur, onScheduleHide]);

  useLayoutEffect(() => {
    const el = popRef.current;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 720;
    const width = el?.offsetWidth || 296;
    const height = el?.offsetHeight || 190;
    const pad = 10;
    const margin = 8;
    const rect = state.anchorRect;

    let left: number;
    let top: number;

    if (rect.right + pad + width <= vw - margin) {
      left = rect.right + pad;
      top = rect.top;
    } else if (rect.left - pad - width >= margin) {
      left = rect.left - pad - width;
      top = rect.top;
    } else if (rect.bottom + pad + height <= vh - margin) {
      left = rect.left;
      top = rect.bottom + pad;
    } else if (rect.top - pad - height >= margin) {
      left = rect.left;
      top = rect.top - pad - height;
    } else {
      left = rect.right + pad;
      top = rect.top;
    }

    left = Math.max(margin, Math.min(left, vw - width - margin));
    top = Math.max(margin, Math.min(top, vh - height - margin));
    setPos({ left, top });
  }, [state.anchorRect, state.key]);

  const { offer } = state;
  const fullName = offer.name || offer.short_name || offer.item_id;
  const cat = classifyOfferHandbook(offer.handbook_ids);
  const dims = resolveOfferDimensions(offer);
  const levelKnown = isOfferFieldKnown(offer, "min_trader_level_known", "min_trader_level");
  const llText = levelKnown ? `LL${offer.min_trader_level}` : "LL?";
  const { priceText, rubEquivalentText } = formatOfferFullPrice(offer);
  const deal = computeOfferFleaDeal(offer);

  return (
    <div
      ref={popRef}
      role="dialog"
      aria-label={`${fullName} 报价详情`}
      className={styles.popover}
      data-testid="trader-offer-popover"
      style={{ left: pos.left, top: pos.top }}
    >
      <div className={styles.popoverHead}>
        <div className={styles.popoverTitleWrap}>
          <div className={styles.popoverName}>{fullName}</div>
          <div className={styles.popoverSub}>
            {cat.rootLabel}
            {cat.subLabel ? ` · ${cat.subLabel}` : ""} · {dims.width}×{dims.height} 格
          </div>
        </div>
        <span className={styles.popoverLl}>{llText}</span>
      </div>

      <div className={styles.popoverBody}>
        <div className={styles.popoverRow}>
          <span className={styles.popoverLabel}>商人报价（{traderLabel}）</span>
          <span className={styles.popoverTraderPrice}>
            {priceText}
            {rubEquivalentText ? (
              <span className={styles.popoverRubEq}>（≈ {rubEquivalentText}）</span>
            ) : null}
          </span>
        </div>
        <div className={styles.popoverRow}>
          <span className={styles.popoverLabel}>在跳蚤市场购买</span>
          <span className={styles.popoverFleaPrice}>
            {deal.fleaPriceRub != null ? formatMoney(deal.fleaPriceRub, "RUB") : "—"}
          </span>
        </div>
        <div className={styles.popoverRow}>
          <span className={styles.popoverLabel}>每次补货限购</span>
          <span className={styles.popoverLimit}>
            {offer.buy_limit != null ? `${offer.buy_limit} 件` : "不限"}
          </span>
        </div>
        <div className={styles.popoverFoot}>
          {deal.diffRub != null ? (
            deal.diffRub > 0 ? (
              <span className={styles.popoverDealGood}>
                比跳蚤省 {formatMoney(deal.diffRub, "RUB")}
              </span>
            ) : deal.diffRub < 0 ? (
              <span className={styles.popoverDealHigh}>
                跳蚤低 {formatMoney(Math.abs(deal.diffRub), "RUB")}
              </span>
            ) : (
              <span className={styles.popoverDealFlat}>与跳蚤持平</span>
            )
          ) : (
            <span className={styles.popoverDealFlat}>跳蚤禁售 / 无近期价</span>
          )}
          <span className={styles.popoverHint}>点击进入物品详情 ↗</span>
        </div>
        {offer.task_unlock_id ? (
          <Link className={styles.popoverUnlock} to={tarkovTaskHref(offer.task_unlock_id)}>
            需完成任务解锁：{offer.task_unlock_name || "查看解锁任务"} ↗
          </Link>
        ) : null}
      </div>
    </div>
  );
}

function TraderShelfSection({
  section,
  containerWidth,
  showLevelBadge,
  collapsed,
  onToggleCollapse,
  onShowPopover,
  onScheduleHidePopover,
  onCellBlur,
}: {
  section: TraderGridSection<TraderGridOffer>;
  containerWidth: number;
  showLevelBadge: boolean;
  collapsed: boolean;
  onToggleCollapse: (key: string) => void;
  onShowPopover: (offer: TraderGridOffer, el: HTMLElement) => void;
  onScheduleHidePopover: () => void;
  onCellBlur: (event: ReactFocusEvent<HTMLDivElement>) => void;
}) {
  const maxItemWidth = useMemo(
    () =>
      section.items.reduce((max, offer) => Math.max(max, resolveOfferDimensions(offer).width), 1),
    [section.items],
  );
  const metrics = useMemo(
    () => computeGridMetrics(containerWidth, maxItemWidth),
    [containerWidth, maxItemWidth],
  );
  const packed = useMemo(
    () => packTraderGrid(section.items, metrics.cols),
    [metrics.cols, section.items],
  );

  const gridStyle = useMemo(
    () =>
      ({
        "--cell": `${metrics.cellPx}px`,
        "--gap": `${metrics.gap}px`,
        "--pad": `${metrics.pad}px`,
        gridTemplateColumns: `repeat(${packed.cols}, var(--cell))`,
        gridTemplateRows: `repeat(${packed.rows}, var(--cell))`,
      }) as CSSProperties,
    [metrics.cellPx, metrics.gap, metrics.pad, packed.cols, packed.rows],
  );

  return (
    <section className={styles.section} data-section-key={section.key}>
      <button
        type="button"
        className={styles.sectionHeader}
        aria-expanded={!collapsed}
        onClick={() => onToggleCollapse(section.key)}
      >
        <span className={styles.sectionTitleWrap}>
          <span className={styles.sectionBar} aria-hidden />
          <span className={styles.sectionTitle}>{section.rootLabel}</span>
          {section.subLabel ? (
            <span className={styles.sectionSubtitle}>· {section.subLabel}</span>
          ) : null}
          <span className={styles.sectionCount}>{section.items.length} 件</span>
        </span>
        <span className={styles.sectionToggle}>{collapsed ? "展开 ▸" : "收起 ▾"}</span>
      </button>
      {collapsed ? null : (
        <div className={styles.stashScroll}>
          <div className={styles.stashBoard}>
            <div className={styles.stashGrid} style={gridStyle}>
              {packed.placed.map(({ item: offer, x, y, w, h }) => {
                const key = traderOfferKey(offer);
                const tint = resolveOfferTint(offer.background_color);
                const levelKnown = isOfferFieldKnown(
                  offer,
                  "min_trader_level_known",
                  "min_trader_level",
                );
                const shortLabel = (offer.short_name || offer.name || offer.item_id).trim();
                const fullLabel = offer.name || shortLabel;
                const priceText = formatOfferCellPrice(offer);
                const deal = computeOfferFleaDeal(offer);
                const hasTopLeft = showLevelBadge || Boolean(offer.task_unlock_id);
                return (
                  <div
                    key={key}
                    className={`${styles.itemCell} ${TINT_CLASS[tint]}`}
                    data-offer-key={key}
                    data-slot-size={`${w}x${h}`}
                    style={{
                      gridColumn: `${x + 1} / span ${w}`,
                      gridRow: `${y + 1} / span ${h}`,
                    }}
                    onMouseEnter={(e) => onShowPopover(offer, e.currentTarget)}
                    onMouseLeave={onScheduleHidePopover}
                    onFocus={(e) => onShowPopover(offer, e.currentTarget)}
                    onBlur={onCellBlur}
                  >
                    <Link
                      className={styles.tileLink}
                      to={itemHrefFromTypes(offer.item_id, offer.types)}
                      aria-label={`${fullLabel}，${priceText}`}
                    >
                      <span className={styles.tileImgWrap}>
                        <OfferArtwork offer={offer} />
                      </span>
                      <span
                        className={`${styles.tileShort} ${hasTopLeft ? styles.tileShortInset : ""}`}
                      >
                        {shortLabel}
                      </span>
                      <span className={styles.tileBottom}>
                        <span className={styles.tileLimit}>
                          {offer.buy_limit != null ? `限${offer.buy_limit}` : ""}
                        </span>
                        <span className={styles.tilePrice}>
                          {deal.cheaperThanFlea ? (
                            <span className={styles.dealDot} aria-hidden />
                          ) : null}
                          <span>{priceText}</span>
                        </span>
                      </span>
                    </Link>
                    {hasTopLeft ? (
                      <div className={styles.tileTopLeft}>
                        {showLevelBadge ? (
                          <span className={styles.llTag}>
                            {levelKnown ? `LL${offer.min_trader_level}` : "LL?"}
                          </span>
                        ) : null}
                        {offer.task_unlock_id ? (
                          <Link
                            className={styles.lockTag}
                            to={tarkovTaskHref(offer.task_unlock_id)}
                            aria-label={`需完成任务解锁：${offer.task_unlock_name || "查看任务"}`}
                            title={`需完成任务解锁：${offer.task_unlock_name || "查看任务"}`}
                          >
                            锁
                          </Link>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export function TarkovTraderPanel({ slug }: Props) {
  const gameMode = useTarkovGameMode();
  const restockQuery = useTarkovTraderRestock();
  const { openReminderModal, getReminderLead } = useTarkovRestockReminders();
  const [searchParams, setSearchParams] = useSearchParams();

  const levelRaw = Number(searchParams.get("level") || "");
  const level =
    levelRaw === 1 || levelRaw === 2 || levelRaw === 3 || levelRaw === 4 ? levelRaw : undefined;
  const q = (searchParams.get("q") || "").trim();
  const cat = (searchParams.get("cat") || "").trim() || "all";
  const sub = cat !== "all" ? (searchParams.get("sub") || "").trim() || "all" : "all";
  const urlSearch = validateTraderSearchQuery(q);

  const [keyword, setKeyword] = useState(q);
  const keywordSearch = validateTraderSearchQuery(keyword);
  const invalidSearch = keywordSearch.tooLong
    ? keywordSearch
    : urlSearch.tooLong
      ? urlSearch
      : null;
  const qRef = useRef(q);
  const [portraitSrc, setPortraitSrc] = useState("");
  const [onlyDeal, setOnlyDeal] = useState(false);
  const [splitSubcategories, setSplitSubcategories] = useState(true);
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(() => new Set());
  const [hoverState, setHoverState] = useState<HoverState | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const activeCellRef = useRef<HTMLElement | null>(null);
  const sectionListRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(defaultWidthEstimate);

  useEffect(() => {
    setKeyword(q);
    qRef.current = q;
  }, [q, slug]);

  useEffect(() => {
    setCollapsedKeys(new Set());
    setHoverState(null);
  }, [slug, gameMode]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      const check = validateTraderSearchQuery(keyword);
      if (check.tooLong) return;
      const next = check.trimmed;
      if (qRef.current === next) return;
      qRef.current = next;
      const params = new URLSearchParams(searchParams);
      if (next) params.set("q", next);
      else params.delete("q");
      params.delete("page");
      params.delete("pageSize");
      setSearchParams(params, { replace: true });
    }, 300);
    return () => window.clearTimeout(handle);
  }, [keyword, searchParams, setSearchParams]);

  const detailQuery = useQuery({
    queryKey: ["guides-tarkov-trader", gameMode, slug, level, q, "all"],
    queryFn: () =>
      fetchTarkovTraderDetail(slug, {
        level,
        q,
        all: true,
      }),
    staleTime: 60_000,
    retry: 1,
    enabled: Boolean(slug) && !urlSearch.tooLong,
    placeholderData: (previousData, previousQuery) => {
      if (previousQuery?.queryKey[1] === gameMode && previousQuery?.queryKey[2] === slug) {
        return previousData;
      }
      return undefined;
    },
  });

  const detail = detailQuery.data;
  useTarkovDocumentTitle(detail?.english || "");
  useEffect(() => {
    setPortraitSrc(detail?.portrait_link || detail?.image_link || "");
  }, [detail?.portrait_link, detail?.image_link, slug]);

  const hasDetail = Boolean(detail);
  useEffect(() => {
    if (!hasDetail) return;
    const node = sectionListRef.current;
    if (!node) {
      setContainerWidth(defaultWidthEstimate());
      return;
    }
    const updateWidth = () => {
      const next = Math.floor(node.clientWidth);
      if (next > 0) setContainerWidth(next);
      else setContainerWidth(defaultWidthEstimate());
    };
    updateWidth();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const next = Math.floor(entry.contentRect.width);
        if (next > 0) setContainerWidth(next);
      });
      observer.observe(node);
      return () => observer.disconnect();
    }
    const onResize = () => updateWidth();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [hasDetail]);

  const cancelHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHidePopover = useCallback(() => {
    cancelHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      setHoverState(null);
      activeCellRef.current = null;
      hideTimerRef.current = null;
    }, 120);
  }, [cancelHideTimer]);

  const showPopover = useCallback(
    (offer: TraderGridOffer, el: HTMLElement) => {
      cancelHideTimer();
      activeCellRef.current = el;
      const anchorRect = el.getBoundingClientRect();
      setHoverState({
        offer,
        anchorRect,
        key: traderOfferKey(offer),
      });
    },
    [cancelHideTimer],
  );

  const handleCellBlur = useCallback(
    (event: ReactFocusEvent<HTMLDivElement>) => {
      const next = event.relatedTarget as Node | null;
      if (next && event.currentTarget.contains(next)) return;
      if (next && (next as Element).closest?.('[data-testid="trader-offer-popover"]')) return;
      scheduleHidePopover();
    },
    [scheduleHidePopover],
  );

  const handlePopoverBlur = useCallback(
    (event: FocusEvent) => {
      const next = event.relatedTarget as Node | null;
      const target = event.currentTarget as HTMLElement | null;
      if (next && target?.contains(next)) return;
      if (next && activeCellRef.current?.contains(next)) return;
      scheduleHidePopover();
    },
    [scheduleHidePopover],
  );

  useEffect(() => {
    if (!hoverState) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        cancelHideTimer();
        setHoverState(null);
        activeCellRef.current = null;
      }
    };
    const onScroll = () => {
      cancelHideTimer();
      setHoverState(null);
      activeCellRef.current = null;
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [cancelHideTimer, hoverState]);

  useEffect(() => () => cancelHideTimer(), [cancelHideTimer]);

  const rows = useMemo(() => (detail?.items ?? []) as TraderGridOffer[], [detail?.items]);

  const categoryPills = useMemo(
    () => buildTraderCategoryPills(rows, { onlyDeal, activeCat: cat }),
    [cat, onlyDeal, rows],
  );

  const subcategoryPills = useMemo(
    () => buildTraderSubcategoryPills(rows, { cat, onlyDeal, activeSub: sub }),
    [cat, onlyDeal, rows, sub],
  );

  const sections = useMemo(
    () =>
      groupTraderOffers(rows, {
        cat,
        sub,
        onlyDeal,
        splitSubcategories,
      }),
    [cat, onlyDeal, rows, splitSubcategories, sub],
  );

  const setLevel = (next: number | undefined) => {
    const params = new URLSearchParams(searchParams);
    if (next) params.set("level", String(next));
    else params.delete("level");
    params.delete("page");
    params.delete("pageSize");
    setSearchParams(params, { replace: true });
  };

  const setCategory = (nextCat: string) => {
    const params = new URLSearchParams(searchParams);
    if (nextCat && nextCat !== "all") params.set("cat", nextCat);
    else params.delete("cat");
    params.delete("sub");
    params.delete("page");
    params.delete("pageSize");
    setSearchParams(params, { replace: true });
  };

  const setSubcategory = (nextSub: string) => {
    const params = new URLSearchParams(searchParams);
    if (nextSub && nextSub !== "all") params.set("sub", nextSub);
    else params.delete("sub");
    params.delete("page");
    params.delete("pageSize");
    setSearchParams(params, { replace: true });
  };

  const clearSearch = () => {
    setKeyword("");
    qRef.current = "";
    const params = new URLSearchParams(searchParams);
    params.delete("q");
    params.delete("page");
    params.delete("pageSize");
    setSearchParams(params, { replace: true });
  };

  const resetLocalFilters = () => {
    setOnlyDeal(false);
    if (cat !== "all" || sub !== "all") {
      const params = new URLSearchParams(searchParams);
      params.delete("cat");
      params.delete("sub");
      params.delete("page");
      params.delete("pageSize");
      setSearchParams(params, { replace: true });
    }
  };

  const toggleSectionCollapse = useCallback((key: string) => {
    setCollapsedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  if (urlSearch.tooLong && !detail) {
    return (
      <div className={styles.stack}>
        <div className={styles.controls}>
          <input
            className={styles.search}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="按物品筛选"
            aria-label="按物品筛选"
            aria-invalid="true"
          />
          <button type="button" className={styles.levelBtnWide} onClick={clearSearch}>
            清空搜索
          </button>
        </div>
        <Alert
          type="warning"
          showIcon
          role="alert"
          message="搜索词过长"
          description={`搜索词最多 ${TARKOV_TRADER_SEARCH_MAX_LENGTH} 个字符（当前 ${
            invalidSearch?.length ?? urlSearch.length
          } 个），请缩短或清空后重试。`}
        />
      </div>
    );
  }

  if (detailQuery.isLoading && !detail) {
    return (
      <div className={styles.status}>
        <Spin />
      </div>
    );
  }

  if (detailQuery.isError && !detail) {
    return (
      <Alert
        type="error"
        showIcon
        message="商人页加载失败"
        description={apiError(detailQuery.error, "商人页加载失败")}
      />
    );
  }

  if (!detail) return null;

  const detailMeta = detail as TraderDetailWithMeta;
  const warnings = detailMeta.warnings ?? [];
  const title = detail.english || slug;
  const wikiHref = safeHttpUrl(detail.wiki_link);
  const showLevelBadge = level === undefined;
  const hasServerFilter = level !== undefined || Boolean(q);
  const hasLocalFilter = cat !== "all" || sub !== "all" || onlyDeal;

  return (
    <div className={styles.stack}>
      {detailQuery.isError ? (
        <Alert
          type="error"
          showIcon
          message="报价刷新失败"
          description={apiError(detailQuery.error, "报价刷新失败")}
        />
      ) : null}
      {detailMeta.resource_status === "partial" || warnings.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          message="部分商人数据异常，已降级展示"
          description={warnings.join("；") || "部分字段无效或缺失"}
        />
      ) : null}

      <section className={styles.hero}>
        <div>
          <span className={styles.badge}>商人</span>
          <div className={styles.nameRow}>
            <h2 className={styles.name}>{title}</h2>
            {wikiHref ? (
              <a className={styles.wiki} href={wikiHref} target="_blank" rel="noreferrer">
                Wiki
              </a>
            ) : null}
          </div>
          {detail.description ? <p className={styles.desc}>{detail.description}</p> : null}
        </div>
        <div className={styles.portraitWrap}>
          {portraitSrc ? (
            <img
              className={styles.portrait}
              src={portraitSrc}
              alt=""
              onError={() => {
                if (detail.image_link && portraitSrc !== detail.image_link) {
                  setPortraitSrc(detail.image_link);
                } else {
                  setPortraitSrc("");
                }
              }}
            />
          ) : null}
        </div>
      </section>

      <div className={styles.controls}>
        <div className={styles.restock}>
          <span>补货剩余时间</span>
          <RestockCountdown
            gameMode={gameMode}
            slug={slug}
            resetTime={
              restockQuery.data?.items?.find(
                (item) => item.slug.trim().toLowerCase() === slug.trim().toLowerCase(),
              )?.reset_time || detail.reset_time
            }
            onRefetch={restockQuery.refetch}
          />
          {isRegularTraderSlug(slug)
            ? (() => {
                const leadMinutes = getReminderLead(slug);
                const hasReminder = leadMinutes !== null;
                const bellLabel = hasReminder
                  ? `${title} 已设置补货提醒（${leadMinutes === 0 ? "补货时" : `提前 ${leadMinutes} 分钟`}）`
                  : `为 ${title} 设置补货提醒`;
                return (
                  <button
                    type="button"
                    className={`${styles.restockBellBtn} ${hasReminder ? styles.restockBellActive : ""}`}
                    aria-label={bellLabel}
                    aria-pressed={hasReminder}
                    title={bellLabel}
                    onClick={() =>
                      openReminderModal({
                        slug: slug.trim().toLowerCase(),
                        english: title,
                        portraitLink:
                          portraitSrc || detail.portrait_link || detail.image_link || "",
                      })
                    }
                  >
                    {hasReminder ? <BellFilled /> : <BellOutlined />}
                  </button>
                );
              })()
            : null}
        </div>
        <div className={styles.levelRow} role="group" aria-label="忠诚度等级筛选">
          <button
            type="button"
            className={`${styles.levelBtnWide} ${level === undefined ? styles.levelOn : ""}`}
            aria-pressed={level === undefined}
            onClick={() => setLevel(undefined)}
          >
            全部
          </button>
          {LOYALTY.map((item) => (
            <button
              key={item.value}
              type="button"
              className={`${styles.levelBtn} ${level === item.value ? styles.levelOn : ""}`}
              aria-pressed={level === item.value}
              onClick={() => setLevel(level === item.value ? undefined : item.value)}
            >
              {item.label}
            </button>
          ))}
          <Link
            className={styles.taskBtn}
            to={`${TARKOV_TASKS_PATH}?trader=${encodeURIComponent(slug)}`}
          >
            任务
          </Link>
        </div>
        <input
          className={styles.search}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="按物品筛选"
          aria-label="按物品筛选"
          aria-invalid={invalidSearch ? "true" : undefined}
        />
      </div>

      {invalidSearch ? (
        <Alert
          type="warning"
          showIcon
          role="alert"
          message={`搜索词最多 ${TARKOV_TRADER_SEARCH_MAX_LENGTH} 个字符（当前 ${invalidSearch.length} 个），请缩短或清空后重试。`}
        />
      ) : null}

      <div className={styles.filterBar}>
        <div className={styles.filterMainRow}>
          <div className={styles.catBar} role="group" aria-label="物品分类筛选">
            {categoryPills.map((pill) => {
              const active = cat === pill.slug;
              return (
                <button
                  key={pill.slug}
                  type="button"
                  className={`${styles.catPill} ${active ? styles.catPillActive : ""}`}
                  aria-pressed={active}
                  onClick={() => setCategory(pill.slug)}
                >
                  <span>{pill.label}</span>
                  <span className={styles.catPillCount}>{pill.count}</span>
                </button>
              );
            })}
          </div>
          <div className={styles.filterToggles}>
            <label className={styles.filterCheck}>
              <input
                type="checkbox"
                checked={onlyDeal}
                onChange={(e) => setOnlyDeal(e.target.checked)}
              />
              <span>仅看比跳蚤便宜</span>
            </label>
            <label className={styles.filterCheck}>
              <input
                type="checkbox"
                checked={splitSubcategories}
                onChange={(e) => setSplitSubcategories(e.target.checked)}
              />
              <span>大类按小类拆分</span>
            </label>
            <span className={styles.legend}>
              <span className={styles.legendItem}>
                <span className={styles.dealDot} aria-hidden />
                <span>比跳蚤便宜</span>
              </span>
              <span className={styles.legendItem}>
                <span className={styles.legendLock} aria-hidden>
                  锁
                </span>
                <span>任务解锁</span>
              </span>
            </span>
          </div>
        </div>
        {subcategoryPills.length > 0 ? (
          <div className={styles.subCatRow}>
            <span className={styles.subCatLabel}>小类</span>
            <div className={styles.subCatBar} role="group" aria-label="二级小类筛选">
              {subcategoryPills.map((pill) => {
                const active = sub === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    className={`${styles.subCatPill} ${active ? styles.subCatPillActive : ""}`}
                    aria-pressed={active}
                    onClick={() => setSubcategory(pill.id)}
                  >
                    <span>{pill.label}</span>
                    <span className={styles.catPillCount}>{pill.count}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>

      <Spin spinning={detailQuery.isFetching}>
        <div ref={sectionListRef} className={styles.sectionList}>
          {sections.length > 0 ? (
            sections.map((section) => (
              <TraderShelfSection
                key={section.key}
                section={section}
                containerWidth={containerWidth}
                showLevelBadge={showLevelBadge}
                collapsed={collapsedKeys.has(section.key)}
                onToggleCollapse={toggleSectionCollapse}
                onShowPopover={showPopover}
                onScheduleHidePopover={scheduleHidePopover}
                onCellBlur={handleCellBlur}
              />
            ))
          ) : (
            <div className={styles.emptyShelf}>
              <p className={styles.emptyText}>
                {rows.length === 0 && !hasServerFilter
                  ? "该商人暂无现金报价"
                  : "当前筛选条件下暂无在售商品"}
              </p>
              {rows.length > 0 && hasLocalFilter ? (
                <button type="button" className={styles.resetFilterBtn} onClick={resetLocalFilters}>
                  重置筛选
                </button>
              ) : null}
            </div>
          )}
        </div>
      </Spin>

      {hoverState ? (
        <OfferPopover
          state={hoverState}
          traderLabel={title}
          onCancelHide={cancelHideTimer}
          onScheduleHide={scheduleHidePopover}
          onPopoverBlur={handlePopoverBlur}
        />
      ) : null}
    </div>
  );
}
