import type { ReactNode } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  getTarkovProgressSession,
  subscribeTarkovProgressSession,
  TARKOV_PROGRESS_OWNER_KEY,
} from "../model/tarkovProgressOwner";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  fetchTarkovBosses,
  fetchTarkovMaps,
  fetchTarkovTraders,
} from "@/features/guides/tarkov/api/guidesApi";
import { useTarkovDocumentTitle } from "@/features/guides/tarkov/hooks/useTarkovDocumentTitle";
import {
  TARKOV_ADMIN_NAV,
  TARKOV_HOME_PATH,
  TARKOV_TOP_NAV,
  buildTarkovBossNavGroups,
  buildTarkovMapCards,
  buildTarkovTraderCards,
  isElementVisibleForFocus,
  isTarkovAdminPath,
  isTarkovHomePathname,
  parseTarkovMaintainMode,
  isTarkovTopNavActive,
  resolveTarkovSiteSearchTarget,
  tarkovGuideShellFills,
  tarkovPageTitle,
  type TarkovNavStatus,
} from "@/features/guides/tarkov/model/tarkovHomeNav";
import { focusWithoutVisibleRing } from "@/shared/lib/focusRouteTarget";
import { isAdminUser } from "@/features/auth/model/isAdminUser";
import { useAuthStore } from "@/features/auth/model/authStore";
import { TarkovThemed } from "@/features/guides/tarkov/components/TarkovThemed";
import { IcpBeianFooter } from "@/features/site/components/IcpBeianLink";
import { TarkovMeHeaderLink } from "@/features/guides/tarkov/components/TarkovMeHeaderLink";
import { TarkovRaidRoomHeaderLink } from "@/features/guides/tarkov/components/TarkovRaidRoomHeaderLink";
import { TarkovLiveWatchProvider } from "@/features/guides/tarkov/providers/tarkovLiveWatchContext";
import { useTarkovLiveWatch } from "@/features/guides/tarkov/hooks/useTarkovLiveWatch";
import { useTarkovGuestProgressImport } from "@/features/guides/tarkov/hooks/useTarkovGuestProgressImport";
import { TarkovGoonTrackerProvider } from "@/features/guides/tarkov/providers/tarkovGoonTrackerLive";
import { TarkovRestockReminderProvider } from "@/features/guides/tarkov/providers/tarkovRestockReminderContext";
import {
  formatLiveWatchLogLine,
  formatLiveWatchShotLine,
} from "@/features/guides/tarkov/model/tarkovLiveWatch";
import { TARKOV_GAME_MODES } from "@/features/guides/tarkov/model/tarkovGameMode";
import {
  useTarkovGameMode,
  useTarkovGameModeControls,
} from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import styles from "./TarkovGuideShell.module.css";

export function TarkovSoonMark({ status }: { status: TarkovNavStatus }) {
  if (status === "ready") return null;
  return <span className={styles.soonMark}>即将推出</span>;
}

/** 逃离塔科夫游戏标识：六边形徽标 + ESCAPE FROM TARKOV 字标。 */
function TarkovGameLogo() {
  return (
    <span className={styles.gameLogo} aria-hidden>
      <svg className={styles.gameHex} viewBox="0 0 36 36" width="32" height="32">
        <polygon
          points="18,2 32.5,10.25 32.5,25.75 18,34 3.5,25.75 3.5,10.25"
          fill="#1a1b14"
          stroke="#c8932a"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <polygon
          points="18,7.2 27.4,12.6 27.4,23.4 18,28.8 8.6,23.4 8.6,12.6"
          fill="none"
          stroke="#c8932a"
          strokeWidth="0.7"
          opacity="0.45"
        />
        <path
          d="M18 11.2 L24.2 21.8 H11.8 Z"
          fill="none"
          stroke="#c8932a"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        <path d="M18 15.4 L21.6 21.8 H14.4 Z" fill="#c8932a" />
      </svg>
      <svg className={styles.gameWordmark} viewBox="0 0 132 32" width="132" height="32">
        <text
          x="0"
          y="9"
          fill="#c8932a"
          fontFamily="Rajdhani, 'Arial Narrow', sans-serif"
          fontWeight="600"
          fontSize="7.5"
          letterSpacing="3.6"
        >
          ESCAPE FROM
        </text>
        <text
          x="0"
          y="28"
          fill="#e8e3cf"
          fontFamily="Rajdhani, 'Arial Narrow', sans-serif"
          fontWeight="700"
          fontSize="16.5"
          letterSpacing="3.2"
        >
          TARKOV
        </text>
      </svg>
    </span>
  );
}

function NavCaret() {
  return (
    <svg className={styles.caret} width="8" height="5" viewBox="0 0 8 5" fill="none" aria-hidden>
      <path d="M1 1L4 4L7 1" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

function TarkovLiveWatchStatus() {
  const live = useTarkovLiveWatch();
  if (!live.visible) return null;
  const needResume = live.shotPerm === "prompt" || live.logPerm === "prompt";
  const body = (
    <>
      <span>{formatLiveWatchShotLine(live.lastShotAt)}</span>
      <span>{formatLiveWatchLogLine(live.lastLogAt)}</span>
    </>
  );
  if (needResume) {
    return (
      <button
        type="button"
        className={`${styles.pollClock} ${styles.pollClockBtn}`}
        title="继续读取已绑定的截图和日志目录"
        onClick={() => void live.resume()}
      >
        {body}
      </button>
    );
  }
  return <div className={styles.pollClock}>{body}</div>;
}

function TarkovGameModeSwitch() {
  const { mode, setMode } = useTarkovGameModeControls();
  return (
    <div className={styles.modeSwitch} role="group" aria-label="游戏模式">
      {TARKOV_GAME_MODES.map((item) => (
        <button
          key={item}
          type="button"
          className={`${styles.modeBtn} ${mode === item ? styles.modeBtnActive : ""}`}
          aria-pressed={mode === item}
          title={item === "pve" ? "合作模式（PVE）" : "在线对战（PVP）"}
          onClick={() => setMode(item)}
        >
          {item.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

type Props = {
  children: ReactNode;
};

// 登录代次先于归属写入。等待最后一次写入后再挂载读写个人进度的面板。
function subscribeReadySession(listener: () => void) {
  const stop = subscribeTarkovProgressSession(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === TARKOV_PROGRESS_OWNER_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    stop();
    window.removeEventListener("storage", onStorage);
  };
}

function getReadySession() {
  const session = getTarkovProgressSession();
  return session.isCurrent() ? session : null;
}

/** 攻略暗色全幅外壳 + 顶栏，首页与弹药/枪械等内页共用。 */
export function TarkovGuideShell({ children }: Props) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const me = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(me);
  const [progressGen, setProgressGen] = useState(0);
  const session = useSyncExternalStore(subscribeReadySession, getReadySession);
  useTarkovGuestProgressImport(session ? me?.id : undefined, () => setProgressGen((n) => n + 1));
  const maintainMode = parseTarkovMaintainMode(searchParams.get("maintain"));
  const adminActive = isTarkovAdminPath(pathname, searchParams.toString());
  const qParam = (searchParams.get("q") || "").trim();
  const onHome = isTarkovHomePathname(pathname);
  const [draft, setDraft] = useState(onHome ? qParam : "");
  const searchRef = useRef<HTMLInputElement>(null);
  const prevSearchFocusRef = useRef<HTMLElement | null>(null);
  const focusedSearchTargetRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLElement>(null);
  const gameMode = useTarkovGameMode();
  useTarkovDocumentTitle(tarkovPageTitle(pathname, searchParams.toString()));
  useLayoutEffect(() => {
    bodyRef.current?.scrollTo(0, 0);
    focusWithoutVisibleRing(bodyRef.current);
  }, [pathname]);
  useEffect(() => {
    if (onHome) {
      setDraft(qParam);
    }
  }, [onHome, qParam]);
  useEffect(() => {
    const hasVisibleDialog = () => {
      const dialogs = document.querySelectorAll<HTMLElement>(
        '[role="dialog"][aria-modal="true"], .ant-modal-wrap',
      );
      for (const dialog of dialogs) {
        if (isElementVisibleForFocus(dialog)) return true;
      }
      return false;
    };
    const pickSearchTarget = (): HTMLElement | null => {
      if (pathname.includes("raid-prep")) {
        const dock = document.getElementById("raid-prep-search");
        if (isElementVisibleForFocus(dock)) return dock;
      }
      if (isElementVisibleForFocus(searchRef.current)) {
        return searchRef.current;
      }
      const fallbacks = document.querySelectorAll<HTMLElement>("[data-tarkov-search-target]");
      for (const el of fallbacks) {
        if (isElementVisibleForFocus(el)) return el;
      }
      return null;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape") {
        const active = document.activeElement;
        const ownedTarget = focusedSearchTargetRef.current;
        const prev = prevSearchFocusRef.current;
        if (ownedTarget && active === ownedTarget && prev && isElementVisibleForFocus(prev)) {
          event.preventDefault();
          prevSearchFocusRef.current = null;
          focusedSearchTargetRef.current = null;
          prev.focus();
        }
        return;
      }
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      const target = event.target instanceof HTMLElement ? event.target : null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) {
        return;
      }
      if (target?.closest('[role="dialog"], [aria-modal="true"]') || hasVisibleDialog()) {
        return;
      }
      const searchTarget = pickSearchTarget();
      if (!searchTarget) {
        return;
      }
      event.preventDefault();
      const currentActive = document.activeElement;
      if (currentActive instanceof HTMLElement && currentActive !== searchTarget) {
        prevSearchFocusRef.current = currentActive;
        focusedSearchTargetRef.current = searchTarget;
      }
      searchTarget.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pathname]);
  const bossesQuery = useQuery({
    queryKey: ["guides-tarkov-bosses", gameMode],
    queryFn: fetchTarkovBosses,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const mapsQuery = useQuery({
    queryKey: ["guides-tarkov-maps", gameMode],
    queryFn: fetchTarkovMaps,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const tradersQuery = useQuery({
    queryKey: ["guides-tarkov-traders", gameMode],
    queryFn: fetchTarkovTraders,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const navItems = useMemo(() => {
    const bossGroups = buildTarkovBossNavGroups(bossesQuery.data?.items);
    const mapItems = buildTarkovMapCards(mapsQuery.data?.items);
    const traderItems = buildTarkovTraderCards(tradersQuery.data?.items);
    return TARKOV_TOP_NAV.map((item) => {
      if (item.id === "bosses") return { ...item, groups: bossGroups };
      if (item.id === "maps") {
        return { ...item, groups: [{ id: "maps", label: "突袭地图", items: mapItems }] };
      }
      if (item.id === "traders") {
        return { ...item, groups: [{ id: "traders", label: "商人", items: traderItems }] };
      }
      return item;
    });
  }, [bossesQuery.data, mapsQuery.data, tradersQuery.data]);

  const fills = tarkovGuideShellFills(pathname, searchParams.get("tab"));
  if (!session || session.userId !== (me?.id ?? null)) {
    return (
      <TarkovThemed>
        <main id="tarkov-main" tabIndex={-1} className={styles.body}>
          <p role="status">正在确认本机进度归属。若未自动恢复，请检查浏览器存储空间并刷新页面。</p>
        </main>
      </TarkovThemed>
    );
  }
  return (
    <TarkovThemed>
      {/* 换人或导入访客进度后整棵重挂：各面板的 state 是从本机进度初始化的，不能沿用上一位的 */}
      <TarkovLiveWatchProvider key={session.generation + ":" + progressGen}>
        <TarkovGoonTrackerProvider>
          <TarkovRestockReminderProvider>
            <div className={`${styles.shell} zhange-theme-tarkov`}>
              <a className={styles.skipLink} href="#tarkov-main">
                跳到正文
              </a>
              <header className={styles.topbar}>
                <div className={styles.topbarInner}>
                  <div className={styles.topLeft}>
                    <Link to={TARKOV_HOME_PATH} className={styles.brand} aria-label="逃离塔科夫">
                      <TarkovGameLogo />
                    </Link>
                    <TarkovRaidRoomHeaderLink />
                    <TarkovLiveWatchStatus />
                  </div>
                  <nav className={styles.nav} aria-label="攻略栏目">
                    {navItems.map((item) => {
                      const extraHrefs = (item.groups ?? []).flatMap((g) =>
                        g.items.map((link) => link.href),
                      );
                      const active =
                        item.id === "maps" && maintainMode
                          ? false
                          : isTarkovTopNavActive(item.href, pathname, extraHrefs);
                      const bossMenu = item.id === "bosses";
                      return (
                        <div key={item.id} className={styles.navItem}>
                          <Link
                            to={item.href}
                            className={`${styles.navLink} ${active ? styles.navLinkActive : ""}`}
                            aria-current={active ? "page" : undefined}
                            aria-haspopup={item.groups ? "menu" : undefined}
                          >
                            {item.label}
                            {item.groups ? <NavCaret /> : null}
                          </Link>
                          {item.groups ? (
                            <div className={styles.dropdown} role="menu">
                              {item.groups.map((group) => (
                                <div
                                  key={group.id}
                                  className={`${styles.dropCol} ${
                                    bossMenu ? styles.dropColBosses : ""
                                  }`}
                                >
                                  <p className={styles.dropHead}>{group.label}</p>
                                  {group.items.map((link) =>
                                    link.status === "soon" ? (
                                      <span
                                        key={link.id}
                                        className={`${styles.dropLink} ${styles.dropLinkSoon}`}
                                        aria-disabled="true"
                                      >
                                        {link.label}
                                        <TarkovSoonMark status={link.status} />
                                      </span>
                                    ) : (
                                      <Link
                                        key={link.id}
                                        to={link.href}
                                        className={styles.dropLink}
                                        role="menuitem"
                                      >
                                        {link.label}
                                      </Link>
                                    ),
                                  )}
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                    {isAdmin ? (
                      <div className={styles.navItem}>
                        <Link
                          to={TARKOV_ADMIN_NAV.href}
                          className={`${styles.navLink} ${adminActive ? styles.navLinkActive : ""}`}
                          aria-current={adminActive ? "page" : undefined}
                          aria-haspopup="menu"
                        >
                          {TARKOV_ADMIN_NAV.label}
                          <NavCaret />
                        </Link>
                        <div className={styles.dropdown} role="menu">
                          {(TARKOV_ADMIN_NAV.groups ?? []).map((group) => (
                            <div key={group.id} className={styles.dropCol}>
                              <p className={styles.dropHead}>{group.label}</p>
                              {group.items.map((link) => (
                                <Link
                                  key={link.id}
                                  to={link.href}
                                  className={styles.dropLink}
                                  role="menuitem"
                                >
                                  {link.label}
                                </Link>
                              ))}
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </nav>
                  <div className={styles.topRight}>
                    <TarkovGameModeSwitch />
                    <form
                      className={styles.topSearch}
                      onSubmit={(event) => {
                        event.preventDefault();
                        const target = resolveTarkovSiteSearchTarget(draft, pathname, searchParams);
                        navigate(target.to, { replace: target.replace });
                      }}
                    >
                      <input
                        ref={searchRef}
                        value={draft}
                        onChange={(event) => setDraft(event.target.value)}
                        placeholder="搜索…"
                        aria-label="全站搜索攻略"
                        autoComplete="off"
                        enterKeyHint="search"
                      />
                      <kbd className={styles.topKbd}>/</kbd>
                    </form>
                    <div className={styles.tracker}>
                      <TarkovMeHeaderLink />
                    </div>
                  </div>
                </div>
              </header>
              <main
                ref={bodyRef}
                id="tarkov-main"
                tabIndex={-1}
                className={`${styles.body}${fills ? ` ${styles.bodyFill}` : ""}`}
              >
                <div className={styles.bodyPage}>{children}</div>
                {fills ? null : <IcpBeianFooter variant="tarkov" />}
              </main>
            </div>
          </TarkovRestockReminderProvider>
        </TarkovGoonTrackerProvider>
      </TarkovLiveWatchProvider>
    </TarkovThemed>
  );
}
