import type {
  AutochessActiveRunOut,
  AutochessCombatContext,
  AutochessMatchOut,
  AutochessSaveStateIn,
} from "../api/autochessApi";
import { buildPveOpponentForNode, buildPveOpponentForRound } from "../data/pveWaves";
import type { CombatSimulationInput } from "../engine/combat";
import { getCurrentMapNode } from "../engine/mapGenerator";
import { resolveVersionAnswerUid } from "../engine/powerRating";
import { mixSeed } from "../engine/rng";
import {
  getActiveItemIds,
  combatContext,
  getFreeMarketEffectsForRun,
  normalizeRunState,
  RUN_STATE_VERSION,
} from "../engine/runManager";
import type {
  CombatContext,
  OpponentSnapshotPayload,
  RunState,
  StatModifier,
  UnitPermanentBuffs,
} from "../engine/types";

type AutochessBoardUnitSchema = NonNullable<AutochessMatchOut["board"]>[number];

function serializeCombatContext(ctx: CombatContext): AutochessCombatContext {
  return {
    freeMarketMod: { ...ctx.freeMarketMod },
    extraBuffs: ctx.extraBuffs.map((m) => ({ ...m })),
    versionAnswerUid: ctx.versionAnswerUid,
    gold: Math.max(0, Math.round(ctx.gold ?? 0)),
  };
}

function readUnitBuffs(raw?: AutochessBoardUnitSchema["buffs"]): UnitPermanentBuffs | undefined {
  if (!raw) return undefined;
  const entries = Object.entries(raw).filter(
    ([, v]) => typeof v === "number" && Number.isFinite(v),
  );
  return entries.length ? (Object.fromEntries(entries) as UnitPermanentBuffs) : undefined;
}

/** Only combat inputs leave the player's private save. Keep repeated passives and equipment tokens. */
export function teamSnapshot(run: RunState) {
  const items = getActiveItemIds(run);
  const context = combatContext(run);
  context.versionAnswerUid = resolveVersionAnswerUid({
    board: run.board,
    activeItemIds: items,
    context,
  });
  return {
    board: run.board.map(
      ({
        uid,
        unitId,
        star,
        col,
        row,
        equipmentIds,
        constellation = 0,
        growthStacks = 0,
        buffs,
      }) => ({
        uid,
        unitId,
        star,
        col,
        row,
        equipmentIds,
        constellation,
        growthStacks,
        ...(buffs ? { buffs: { ...buffs } } : {}),
      }),
    ),
    items,
    combat_context: serializeCombatContext(context),
  };
}

export function readCombatContext(raw?: AutochessCombatContext | null): CombatContext | undefined {
  if (!raw) return undefined;
  const values = (mod: AutochessCombatContext["freeMarketMod"]): StatModifier =>
    Object.fromEntries(Object.entries(mod).filter(([, value]) => typeof value === "number"));
  return {
    freeMarketMod: values(raw.freeMarketMod),
    extraBuffs: (raw.extraBuffs ?? []).map(values),
    versionAnswerUid: raw.versionAnswerUid ?? null,
    ...(typeof raw.gold === "number" ? { gold: raw.gold } : {}),
  };
}

export function offlineLock(run: RunState) {
  const node = getCurrentMapNode(run.currentMap);
  const act = run.act ?? run.stage ?? 1;
  const stepInMap = run.stepInMap ?? node?.depth ?? 1;
  const totalSteps = run.totalSteps ?? run.round ?? 1;
  const battlesFought = run.battlesFought ?? run.round ?? 1;
  const nodeKind = node?.kind ?? "battle_pvp";
  const seed = mixSeed(run.seed, battlesFought, totalSteps, "offline");
  return {
    seed,
    opponent: buildPveOpponentForNode({
      act,
      stepInMap,
      totalSteps,
      battlesFought,
      nodeKind,
      seed,
    }),
  };
}

export function lockFromResponse(
  res: AutochessMatchOut,
  run?: Pick<
    RunState,
    "act" | "stage" | "stepInMap" | "totalSteps" | "battlesFought" | "currentMap" | "round"
  >,
): NonNullable<RunState["roundLock"]> {
  const { seed, round_num: roundNum } = res;
  if (res.source === "pve") {
    if (run) {
      const node = getCurrentMapNode(run.currentMap);
      return {
        seed,
        opponent: buildPveOpponentForNode({
          act: run.act ?? run.stage ?? 1,
          stepInMap: run.stepInMap ?? node?.depth ?? 1,
          totalSteps: run.totalSteps ?? run.round ?? roundNum,
          battlesFought: run.battlesFought ?? roundNum,
          nodeKind: node?.kind ?? "battle_pvp",
          seed,
        }),
      };
    }
    return { seed, opponent: buildPveOpponentForRound(roundNum, seed) };
  }
  if (!res.board?.length) throw new Error("对手阵容暂不可用");
  return {
    seed,
    opponent: {
      source: "pvp",
      roundNum,
      snapshotId: res.snapshot_id,
      opponentName: res.opponent_name || "神秘群友",
      opponentAvatarUrl: res.opponent_avatar_url,
      powerRating: res.power_rating,
      board: res.board.map((u) => {
        const buffs = readUnitBuffs(u.buffs);
        return {
          uid: u.uid,
          unitId: u.unitId,
          star: u.star as 1 | 2 | 3,
          col: u.col,
          row: u.row,
          equipmentIds: u.equipmentIds ?? [],
          constellation: u.constellation ?? 0,
          growthStacks: u.growthStacks ?? 0,
          ...(buffs ? { buffs } : {}),
        };
      }),
      itemIds: res.items ?? [],
      combatContext: readCombatContext(res.combat_context),
    },
  };
}

export function battleInput(
  run: RunState,
  opponent: OpponentSnapshotPayload,
  seed: number,
): CombatSimulationInput {
  const market = getFreeMarketEffectsForRun(run);
  const enemy = opponent.combatContext;
  return {
    seed,
    allyBoard: run.board,
    enemyBoard: opponent.board,
    allyItemIds: getActiveItemIds(run),
    enemyItemIds: opponent.itemIds,
    allyExtraBuffs: run.nextBattleBuffs,
    enemyExtraBuffs: enemy?.extraBuffs,
    allyFreeMarketMod: market.modifier,
    enemyFreeMarketMod: enemy?.freeMarketMod,
    allyFreeMarketBadges: market.summaryBadges,
    allyGold: run.gold,
    enemyGold: enemy?.gold,
    allyMihoyoVersionAnswerUid: run.mihoyoVersionAnswerUid,
    enemyMihoyoVersionAnswerUid: enemy?.versionAnswerUid,
  };
}

export function nextRevision() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export function saveBody(
  run: RunState,
  base: string | null = null,
  revision = nextRevision(),
): AutochessSaveStateIn {
  const roundReached = Math.max(run.totalSteps ?? 0, run.round);
  return {
    expected_revision: base,
    revision,
    round_reached: roundReached,
    hp_remaining: run.hp,
    cleared: run.cleared,
    is_endless: run.isEndless,
    act: run.act ?? run.stage ?? 1,
    round_results: run.pendingResults,
    state: { ...run, round: roundReached, pendingResults: [] },
  };
}

export const legacyKey = "zhange.autochess.active_run.v1";
export function v4BackupKey(owner: number) {
  return `zhange.autochess.active_run.v4:${owner}`;
}
export function backupKey(owner: number) {
  return `zhange.autochess.active_run.v5:${owner}`;
}

export function restoreState(value: unknown): RunState | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as RunState;
  if (
    raw.version > RUN_STATE_VERSION ||
    !Number.isInteger(raw.round) ||
    raw.round < 1 ||
    !Number.isFinite(raw.hp) ||
    !Number.isFinite(raw.gold) ||
    !Array.isArray(raw.board) ||
    !Array.isArray(raw.bench) ||
    (raw.phase === "reward" && !raw.rewardHub && !raw.pendingReward) ||
    (raw.phase === "campfire" && !raw.campfireState) ||
    (raw.roundLock != null &&
      (!Number.isInteger(raw.roundLock.seed) ||
        !Array.isArray(raw.roundLock.opponent?.board) ||
        !Array.isArray(raw.roundLock.opponent?.itemIds))) ||
    !["active", "cleared_choice", "finished"].includes(raw.status) ||
    ![
      "prep",
      "battle",
      "reward",
      "map_choice",
      "shop_node",
      "campfire",
      "endless_choice",
      "game_over",
    ].includes(raw.phase)
  )
    return null;
  try {
    const state = normalizeRunState(raw);
    if (state.phase === "battle" && !state.roundLock) state.phase = "prep";
    return state;
  } catch {
    return null;
  }
}

/** Local only. A pending PUT may have committed before its response was lost. */
export interface SaveProgress {
  base: string | null;
  pending?: string;
  dirty: boolean;
}

interface BackupRecord {
  run: RunState;
  progress?: SaveProgress;
}

export function readBackupRecord(owner: number, confirmedRunId?: string): BackupRecord | null {
  try {
    const raw = JSON.parse(localStorage.getItem(backupKey(owner)) ?? "null");
    if (raw && typeof raw === "object") {
      const { _sync, ...state } = raw;
      const run = restoreState(state);
      if (run && (!confirmedRunId || run.runId === confirmedRunId)) return { run, progress: _sync };
    }
    if (!confirmedRunId) return null;
    for (const fallbackKey of [v4BackupKey(owner), legacyKey]) {
      const parsedFallback = JSON.parse(localStorage.getItem(fallbackKey) ?? "null");
      if (!parsedFallback || typeof parsedFallback !== "object") continue;
      const { _sync, ...state } = parsedFallback as Record<string, unknown> & {
        _sync?: SaveProgress;
      };
      const old = restoreState(state);
      if (old?.runId !== confirmedRunId) continue;
      localStorage.setItem(backupKey(owner), JSON.stringify({ ...old, _sync }));
      localStorage.removeItem(fallbackKey);
      return { run: old, progress: _sync };
    }
    return null;
  } catch {
    return null;
  }
}

export function readBackup(owner: number, confirmedRunId?: string) {
  return readBackupRecord(owner, confirmedRunId)?.run ?? null;
}

export function writeBackup(owner: number, run: RunState | null, progress?: SaveProgress): boolean {
  try {
    if (run) localStorage.setItem(backupKey(owner), JSON.stringify({ ...run, _sync: progress }));
    else localStorage.removeItem(backupKey(owner));
    return true;
  } catch {
    return false;
  }
}

export function clearRunBackup(owner: number, runId: string | null) {
  if (readBackup(owner)?.runId === runId) writeBackup(owner, null);
}

/** Never replay an edit over a different run or over a newer commit from another tab. */
export function resumeRun(
  active: AutochessActiveRunOut | null | undefined,
  backup: BackupRecord | null,
): BackupRecord | null {
  const local = backup?.run;
  if (!active) {
    return local && (!local.runId || local.phase === "game_over") ? backup : null;
  }
  const base = active.revision ?? null;
  const sync = backup?.progress;
  const remote = restoreState(active.active_state);
  if (
    local?.runId === active.run_id &&
    ((sync?.dirty && (sync.base === base || sync.pending === base)) ||
      (!sync && !base && (local.phase === "game_over" || !remote)))
  ) {
    return { run: local, progress: { base, dirty: true } };
  }
  return remote
    ? { run: { ...remote, runId: active.run_id }, progress: { base, dirty: false } }
    : null;
}
