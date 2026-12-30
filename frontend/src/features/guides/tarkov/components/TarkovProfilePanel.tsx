import { Alert, InputNumber, Spin, Tooltip, message } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchTarkovPrestige,
  fetchTarkovProfile,
  fetchTarkovTraders,
  updateTarkovProfile,
  type TarkovProfileIn,
} from "@/features/guides/tarkov/api/guidesApi";
import { TarkovProfilePrestigeSection } from "@/features/guides/tarkov/components/TarkovProfilePrestigeSection";
import { TarkovProfileTradersSection } from "@/features/guides/tarkov/components/TarkovProfileTradersSection";
import { useAuthStore } from "@/features/auth/model/authStore";
import {
  TARKOV_PMC_FACTIONS,
  loadTarkovPmcFaction,
  parseTarkovPmcFaction,
  persistTarkovPmcFaction,
  tarkovPmcFactionLabel,
} from "@/features/guides/tarkov/model/tarkovPmcFaction";
import {
  TARKOV_PRESTIGE_LEVELS,
  parseTarkovPrestigeLevel,
  persistTarkovPrestigeLevel,
  tarkovPrestigeSourceLabel,
} from "@/features/guides/tarkov/model/tarkovPrestige";
import {
  TARKOV_GAME_EDITIONS,
  TARKOV_PLAYER_LEVEL_MAX,
  TARKOV_PLAYER_LEVEL_MIN,
  indexTraderCurrencyBySlug,
  indexTraderLoyaltyBySlug,
  parseTarkovGameEdition,
  parseTarkovPlayerLevel,
} from "@/features/guides/tarkov/model/tarkovProfile";
import { getTarkovProgressSession } from "../model/tarkovProgressOwner";
import { progressQueryFn } from "../model/tarkovProgressQuery";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import { TarkovSaveConsumer, type TarkovSaveScope } from "../providers/tarkovGameModeProvider";
import { apiError } from "@/shared/api/apiError";
import styles from "./TarkovProfilePanel.module.css";

const EMPTY_TRADERS: Record<string, number> = {};

function shortObservedAt(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/\d{4}-(\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  if (match) return `${match[1]} ${match[2]}`;
  return trimmed;
}

export type TarkovProfilePanelProps = {
  focusPrestige?: boolean;
  onPrestigeFocused?: () => void;
};

export function TarkovProfilePanel({
  focusPrestige = false,
  onPrestigeFocused,
}: TarkovProfilePanelProps = {}) {
  return (
    <TarkovSaveConsumer>
      {(scope) => (
        <ProfileEditor
          scope={scope}
          focusPrestige={focusPrestige}
          onPrestigeFocused={onPrestigeFocused}
        />
      )}
    </TarkovSaveConsumer>
  );
}

function ProfileEditor({
  scope,
  focusPrestige,
  onPrestigeFocused,
}: {
  scope: TarkovSaveScope;
  focusPrestige: boolean;
  onPrestigeFocused?: () => void;
}) {
  const gameMode = useTarkovGameMode();
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id);
  const [session] = useState(getTarkovProgressSession);
  const heroRef = useRef<HTMLElement>(null);
  const [selectedTierLevel, setSelectedTierLevel] = useState<number | null>(null);
  const migrationStateRef = useRef(
    new Map<string, { status: "pending" | "done" | "failed"; attempt: number }>(),
  );
  const completedModesRef = useRef(new Set<string>());
  const manualModesRef = useRef(new Set<string>());
  const attemptSeqRef = useRef(0);
  const prevModeRef = useRef(gameMode);

  const query = useQuery({
    queryKey: ["guides-tarkov-profile", gameMode],
    queryFn: progressQueryFn(session, fetchTarkovProfile),
    staleTime: 30_000,
    retry: 1,
    enabled: userId != null && session.userId === userId,
  });
  const tradersQuery = useQuery({
    queryKey: ["guides-tarkov-traders", gameMode],
    queryFn: fetchTarkovTraders,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const prestigeQuery = useQuery({
    queryKey: ["guides-tarkov-prestige", gameMode],
    queryFn: ({ signal }) => fetchTarkovPrestige({ signal }),
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const loyaltyBySlug = useMemo(
    () => indexTraderLoyaltyBySlug(tradersQuery.data?.items),
    [tradersQuery.data],
  );
  const currencyBySlug = useMemo(
    () => indexTraderCurrencyBySlug(tradersQuery.data?.items),
    [tradersQuery.data],
  );

  const mutation = useMutation({
    mutationFn: ({
      patch,
      owner,
    }: {
      patch: TarkovProfileIn;
      owner: ReturnType<typeof scope.begin>;
      migration?: { key: string; attempt: number };
      manualFaction?: boolean;
    }) => {
      if (!owner.isCurrent()) throw new Error("资料保存已过期");
      return updateTarkovProfile(patch, owner.gameMode);
    },
    onSuccess: (data, { patch, owner, migration, manualFaction }) => {
      if (!owner.isCurrent()) return;
      const { gameMode: savedMode } = owner;
      const modeKey = `${owner.userId}:${savedMode}`;
      queryClient.setQueryData(["guides-tarkov-profile", savedMode], data);
      const nextFaction = parseTarkovPmcFaction(data.pmc_faction);
      if (nextFaction && owner.isCurrent()) {
        completedModesRef.current.add(modeKey);
        if (migration) {
          const entry = migrationStateRef.current.get(migration.key);
          if (entry?.attempt === migration.attempt) {
            migrationStateRef.current.set(migration.key, {
              status: "done",
              attempt: migration.attempt,
            });
          }
        }
        if (manualFaction) manualModesRef.current.delete(modeKey);
        persistTarkovPmcFaction(savedMode, nextFaction);
      }
      if (owner.isCurrent() && data.prestige_level !== undefined) {
        persistTarkovPrestigeLevel(savedMode, parseTarkovPrestigeLevel(data.prestige_level));
      }
      if (owner.isCurrent() && patch.prestige_level !== undefined) {
        setSelectedTierLevel(null);
      }
      if (!owner.isCurrent()) return;
      void queryClient.invalidateQueries({
        queryKey: ["guides-tarkov-hideout-levels", savedMode],
      });
    },
    onError: (error, { owner, migration, manualFaction }) => {
      if (migration) {
        const entry = migrationStateRef.current.get(migration.key);
        if (entry?.attempt === migration.attempt) {
          migrationStateRef.current.set(migration.key, {
            status: "failed",
            attempt: migration.attempt,
          });
        }
      }
      if (manualFaction && owner.isCurrent()) {
        manualModesRef.current.delete(`${owner.userId}:${owner.gameMode}`);
      }
      if (!owner.isCurrent() || !owner.isVisible()) return;
      message.error(apiError(error, "个人资料保存失败"));
    },
  });
  const { mutate } = mutation;
  const mutateProfile = useCallback(
    (
      patch: TarkovProfileIn,
      meta?: { migration?: { key: string; attempt: number }; manualFaction?: boolean },
    ) => {
      if (userId == null || useAuthStore.getState().user?.id !== userId) return;
      mutate({ patch, owner: scope.begin("profile", gameMode, userId), ...meta });
    },
    [gameMode, mutate, scope, userId],
  );

  const data = query.data;
  const faction = parseTarkovPmcFaction(data?.pmc_faction);
  const edition = parseTarkovGameEdition(data?.game_edition);
  const playerLevel = parseTarkovPlayerLevel(data?.player_level);
  const prestigeLevel = parseTarkovPrestigeLevel(data?.prestige_level);
  const prestigeSource = data?.prestige_source || "";
  const prestigeObservedAt = data?.prestige_observed_at || "";
  const boundAccountId = data?.account_id || "";
  const traders = data?.trader_levels || EMPTY_TRADERS;

  const [levelDraft, setLevelDraft] = useState<number | null>(playerLevel);
  useEffect(() => {
    setLevelDraft(playerLevel);
  }, [playerLevel]);

  useEffect(() => {
    if (prevModeRef.current !== gameMode) {
      prevModeRef.current = gameMode;
      setSelectedTierLevel(null);
      if (userId != null) {
        const prefix = `${userId}:${gameMode}:`;
        for (const [key, entry] of migrationStateRef.current.entries()) {
          if (key.startsWith(prefix) && entry.status === "failed") {
            migrationStateRef.current.delete(key);
          }
        }
      }
    }
    if (!data || userId == null) return;
    if (session.userId !== userId || !session.isCurrent()) return;
    const modeKey = `${userId}:${gameMode}`;
    if (data.pmc_faction) {
      completedModesRef.current.add(modeKey);
      persistTarkovPmcFaction(gameMode, parseTarkovPmcFaction(data.pmc_faction));
      return;
    }
    if (completedModesRef.current.has(modeKey) || manualModesRef.current.has(modeKey)) return;
    const local = loadTarkovPmcFaction(gameMode);
    if (!local) return;
    const migrationKey = `${modeKey}:${local}`;
    if (migrationStateRef.current.has(migrationKey)) return;
    const attempt = (attemptSeqRef.current += 1);
    migrationStateRef.current.set(migrationKey, { status: "pending", attempt });
    mutateProfile({ pmc_faction: local }, { migration: { key: migrationKey, attempt } });
  }, [data, gameMode, mutateProfile, session, userId]);

  useEffect(() => {
    if (!focusPrestige || query.isLoading || prestigeQuery.isLoading) return;
    if (!heroRef.current) return;
    const reduce =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    heroRef.current.scrollIntoView({
      behavior: reduce ? "auto" : "smooth",
      block: "start",
    });
    onPrestigeFocused?.();
  }, [focusPrestige, onPrestigeFocused, prestigeQuery.isLoading, query.isLoading]);

  const save = (patch: TarkovProfileIn) => {
    if (mutation.isPending) return;
    if (patch.pmc_faction && userId != null) {
      manualModesRef.current.add(`${userId}:${gameMode}`);
      mutateProfile(patch, { manualFaction: true });
      return;
    }
    mutateProfile(patch);
  };

  const commitLevelDraft = () => {
    if (levelDraft == null) {
      setLevelDraft(playerLevel);
      return;
    }
    const next = parseTarkovPlayerLevel(levelDraft);
    setLevelDraft(next);
    if (next === playerLevel) return;
    save({ player_level: next });
  };

  if (query.isLoading) {
    return (
      <div className={styles.status}>
        <Spin />
      </div>
    );
  }

  if (query.isError) {
    return (
      <Alert
        type="error"
        showIcon
        message="个人资料加载失败"
        description={apiError(query.error, "个人资料加载失败")}
      />
    );
  }

  const sourceLine = `${tarkovPrestigeSourceLabel(prestigeSource)}${
    prestigeObservedAt ? ` · ${shortObservedAt(prestigeObservedAt)}` : ""
  }`;
  const fullSourceTitle = boundAccountId
    ? `${tarkovPrestigeSourceLabel(prestigeSource)}${
        prestigeObservedAt ? ` · 记录于 ${prestigeObservedAt}` : ""
      } · AccountId ${boundAccountId}`
    : "同步本机日志后自动绑定 AccountId";

  return (
    <div className={styles.stack}>
      {/* ==================== 1. 干员档案条 ==================== */}
      <section className={styles.profileBar} aria-label="干员档案">
        <div className={styles.profileField}>
          <span className={styles.profileFieldLabel}>阵营</span>
          <div className={styles.compactChipBar} role="radiogroup" aria-label="PMC 阵营">
            {TARKOV_PMC_FACTIONS.map((id) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={faction === id}
                className={`${styles.barChip}${faction === id ? ` ${styles.barChipOn}` : ""}`}
                disabled={mutation.isPending}
                onClick={() => save({ pmc_faction: id })}
              >
                {tarkovPmcFactionLabel(id)}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.profileField}>
          <span className={styles.profileFieldLabel}>游戏版本</span>
          <Tooltip title="蓝边（Edge of Darkness）开局即 4 级仓库，藏身处规划器会按此处理">
            <div className={styles.compactChipBar} role="radiogroup" aria-label="游戏版本">
              {TARKOV_GAME_EDITIONS.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={edition === id}
                  className={`${styles.barChip}${edition === id ? ` ${styles.barChipOn}` : ""}`}
                  disabled={mutation.isPending}
                  onClick={() => save({ game_edition: id })}
                >
                  {id === "eod" ? "蓝边 EOD" : "标准版"}
                </button>
              ))}
            </div>
          </Tooltip>
        </div>

        <div className={styles.profileField}>
          <span className={styles.profileFieldLabel}>PMC 等级</span>
          <div className={styles.levelStepper}>
            <button
              type="button"
              className={styles.stepBtn}
              aria-label="减少 PMC 等级"
              disabled={mutation.isPending || playerLevel <= TARKOV_PLAYER_LEVEL_MIN}
              onClick={() => {
                const next = Math.max(TARKOV_PLAYER_LEVEL_MIN, playerLevel - 1);
                if (next === playerLevel) return;
                setLevelDraft(next);
                save({ player_level: next });
              }}
            >
              −
            </button>
            <span className={styles.levelPrefix} aria-hidden>
              Lv.
            </span>
            <InputNumber
              className={styles.levelInput}
              aria-label="PMC 等级"
              controls={false}
              min={TARKOV_PLAYER_LEVEL_MIN}
              max={TARKOV_PLAYER_LEVEL_MAX}
              value={levelDraft}
              disabled={mutation.isPending}
              onChange={(value) => {
                setLevelDraft(typeof value === "number" ? value : null);
              }}
              onBlur={commitLevelDraft}
              onPressEnter={commitLevelDraft}
            />
            <button
              type="button"
              className={styles.stepBtn}
              aria-label="增加 PMC 等级"
              disabled={mutation.isPending || playerLevel >= TARKOV_PLAYER_LEVEL_MAX}
              onClick={() => {
                const next = Math.min(TARKOV_PLAYER_LEVEL_MAX, playerLevel + 1);
                if (next === playerLevel) return;
                setLevelDraft(next);
                save({ player_level: next });
              }}
            >
              +
            </button>
          </div>
        </div>

        <div className={styles.profileField}>
          <span className={styles.profileFieldLabel}>当前转生</span>
          <div className={styles.compactChipBar} role="radiogroup" aria-label="转生次数">
            {TARKOV_PRESTIGE_LEVELS.map((lvl) => (
              <button
                key={lvl}
                type="button"
                role="radio"
                aria-checked={prestigeLevel === lvl}
                className={`${styles.barChip}${prestigeLevel === lvl ? ` ${styles.barChipOn}` : ""}`}
                disabled={mutation.isPending}
                onClick={() => save({ prestige_level: lvl })}
              >
                {lvl}转
              </button>
            ))}
          </div>
        </div>

        <Tooltip title={fullSourceTitle}>
          <div className={styles.accountCapsule}>
            <span className={styles.accountTop}>
              <span
                className={`${styles.statusDot} ${
                  boundAccountId ? styles.statusDotOn : styles.statusDotOff
                }`}
                aria-hidden
              />
              <span>{boundAccountId ? `AccountId ${boundAccountId}` : "未绑定 AccountId"}</span>
            </span>
            <span className={styles.accountSub}>{sourceLine}</span>
          </div>
        </Tooltip>
      </section>

      {/* ==================== 2 & 3. 转生目标总览卡 + 筹备缺口工作台 ==================== */}
      <TarkovProfilePrestigeSection
        gameMode={gameMode}
        catalog={prestigeQuery.data}
        isLoading={prestigeQuery.isLoading}
        isError={prestigeQuery.isError}
        error={prestigeQuery.error}
        playerLevel={playerLevel}
        edition={edition}
        faction={faction}
        currentPrestige={prestigeLevel}
        loggedIn={userId != null}
        userId={userId}
        session={session}
        selectedTierLevel={selectedTierLevel}
        onSelectTierLevel={setSelectedTierLevel}
        heroRef={heroRef}
      />

      {/* ==================== 4. 商人好感 2 列紧凑矩阵 ==================== */}
      <TarkovProfileTradersSection
        traders={traders}
        loyaltyBySlug={loyaltyBySlug}
        currencyBySlug={currencyBySlug}
        playerLevel={playerLevel}
        pending={mutation.isPending}
        onSelectLoyalty={(slug, level) => save({ trader_levels: { [slug]: level } })}
      />
    </div>
  );
}
