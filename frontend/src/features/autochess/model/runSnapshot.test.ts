import { calculateScoreBreakdown } from "../data/economy";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCombatSimulation, simulateBattleToEnd } from "../engine/combat";
import {
  createNewRun,
  evaluateTeamCombatPower,
  combatContext,
  getActiveItemIds,
  moveBoardUnit,
  openFreeMarketPosition,
  resolveRoundAfterBattle,
  isMihoyoIntelActive,
} from "../engine/runManager";
import type { RunState } from "../engine/types";
import {
  backupKey,
  resumeRun,
  readBackupRecord,
  clearRunBackup,
  battleInput,
  legacyKey,
  lockFromResponse,
  offlineLock,
  readBackup,
  restoreState,
  saveBody,
  teamSnapshot,
  writeBackup,
} from "./runSnapshot";

function sample() {
  const run = createNewRun(47, "session-A");
  run.round = 6;
  run.board = [
    "mihoyo_traveler",
    "kaibao",
    "fangkuairen",
    "xiaolang",
    "market_guard",
    "market_trader",
  ].map((unitId, i) => ({
    uid: `u${i}`,
    unitId,
    col: i + 1 > 5 ? 1 : i + 1,
    row: i < 5 ? 1 : 3,
    star: 2,
    equipmentIds: i === 1 ? ["sig_kaibao+4"] : [],
    constellation: i === 0 ? 3 : 0,
    growthStacks: i === 0 ? 8 : 0,
  }));
  run.mihoyoVersionAnswerUid = "u0";
  run.nextBattleBuffs = [{ damageDealtPct: 0.2, attackSpeedPct: 0.25 }];
  run.items = [{ uid: "r", itemId: "soul_free_market", consumed: false }];
  return run;
}

describe("autochess mirror checkpoints", () => {
  it("keeps endless progress above the scoring caps without projecting extra points", () => {
    const s = { ...sample(), round: 201, hp: 520, cleared: true, isEndless: true };
    expect(saveBody(s)).toMatchObject({ round_reached: 201, hp_remaining: 520 });
    expect(
      calculateScoreBreakdown({ roundReached: 201, hpRemaining: 520, cleared: true }).total,
    ).toBe(23500);
  });
  it("uses the same effective modifiers on both sides, even with an empty stock account", () => {
    for (const run of [
      sample(),
      openFreeMarketPosition(sample(), "stock_hp", "long", 1, 10).state,
    ]) {
      const team = teamSnapshot(run);
      expect(JSON.stringify(team)).not.toContain("positions");
      const { opponent, seed } = lockFromResponse({
        ...team,
        source: "pvp",
        snapshot_id: 42,
        power_rating: 100,
        round_num: 6,
        seed: 73,
      });
      const sim = createCombatSimulation(battleInput(run, opponent, seed));
      const snap = sim.getRenderSnapshot();
      expect(snap.enemyGauge.mihoyoAnswerUid).toBe("enemy:u0");
      for (const ally of snap.units.filter((u) => u.side === "ally")) {
        const enemy = snap.units.find(
          (u) => u.side === "enemy" && u.sourceBoardUid === ally.sourceBoardUid,
        )!;
        for (const k of [
          "ad",
          "maxHp",
          "armor",
          "bonusAttackSpeedPct",
          "damageDealtPct",
          "constellation",
          "equipmentIds",
        ] as const)
          expect(enemy[k]).toEqual(ally[k]);
      }
    }
  });
  it("keeps the locked opponent across scouting loss, repositioning and a battle reload", () => {
    const run = sample();
    run.roundLock = lockFromResponse({ source: "pve", power_rating: 0, seed: 51, round_num: 6 });
    const moved = moveBoardUnit(run, "u1", 2, 4).state;
    expect(isMihoyoIntelActive(moved)).toBe(true);
    moved.board = moved.board.slice(4);
    expect(isMihoyoIntelActive(moved)).toBe(false);
    expect(moved.roundLock).toEqual(run.roundLock);
    moved.phase = "battle";
    const restored = restoreState(JSON.parse(JSON.stringify(saveBody(moved).state)))!;
    expect(restored.phase).toBe("battle");
    const play = (s: RunState) =>
      simulateBattleToEnd(battleInput(s, s.roundLock!.opponent, s.roundLock!.seed));
    expect(play(restored)).toEqual(play(moved));
    const next = resolveRoundAfterBattle(
      restored,
      play(restored),
      restored.roundLock!.opponent,
    ).state;
    expect(next.roundLock).toBeNull();
    expect(next.round).toBe(7);
    expect(next.nextBattleBuffs).toHaveLength(0);
    expect(next.lastCombatContext?.extraBuffs).toEqual(moved.nextBattleBuffs);
  });
  it("retains R20 on retry and never reuses the lock in endless mode", () => {
    const run = sample();
    run.round = 20;
    run.roundLock = offlineLock(run);
    const { opponent, seed } = run.roundLock;
    const result = simulateBattleToEnd(battleInput(run, opponent, seed));
    expect(
      resolveRoundAfterBattle(run, { ...result, winner: "enemy" }, opponent).state.roundLock,
    ).toEqual(run.roundLock);
    expect(
      resolveRoundAfterBattle(run, { ...result, winner: "ally" }, opponent).state.roundLock,
    ).toBeNull();
  });
  it("preserves unacknowledged mirror results across PVE until a successful write", () => {
    const run = sample();
    run.round = 4;
    const enemy = { ...offlineLock(run).opponent, source: "pvp" as const, snapshotId: 8 };
    const result = simulateBattleToEnd(battleInput(run, enemy, 5));
    const settled = resolveRoundAfterBattle(run, result, enemy).state;
    const boss = offlineLock(settled).opponent;
    const next = resolveRoundAfterBattle(settled, result, boss).state;
    expect(saveBody(next).round_results).toEqual([{ round_num: 4, winner: result.winner }]);
    expect(saveBody(next).state.pendingResults).toEqual([]);
  });
});

describe("owner-scoped game saves", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("migrates legacy data only with the same active server run, and keeps a pending finish isolated", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => data.set(k, v),
      removeItem: (k: string) => data.delete(k),
    });
    data.set(legacyKey, JSON.stringify({ ...sample(), version: 3, phase: "battle" }));
    expect(readBackup(2)).toBeNull();
    expect(readBackup(2, "session-B")).toBeNull();
    expect(readBackup(1, "session-A")).toMatchObject({ version: 4, phase: "prep" });
    expect(data.has(legacyKey)).toBe(false);
    writeBackup(1, { ...sample(), status: "finished", phase: "game_over" });
    writeBackup(2, createNewRun(1, "session-B"));
    writeBackup(2, null);
    expect(readBackup(2)).toBeNull();
    expect(readBackup(1)?.phase).toBe("game_over");
    data.set(backupKey(2), "{");
    expect(readBackup(2)).toBeNull();
  });
});

describe("auto-save revision reconciliation", () => {
  afterEach(() => vi.unstubAllGlobals());
  const base = "a".repeat(32);
  const pending = "b".repeat(32);
  const remote = sample();
  const local = { ...remote, gold: remote.gold - 3 };
  const active = {
    run_id: "session-A",
    active_state: { ...remote },
    revision: base,
    status: "active",
    hp_remaining: 100,
    round_reached: 6,
    score: 0,
    cleared: false,
    is_endless: false,
    created_at: "",
    updated_at: "",
  };

  it.each([base, pending])(
    "keeps unacknowledged edits over a known server revision %s",
    (revision) => {
      const restored = resumeRun(
        { ...active, revision },
        { run: local, progress: { base, pending, dirty: true } },
      );
      expect(restored?.run.gold).toBe(local.gold);
      expect(restored?.progress).toEqual({ base: revision, dirty: true });
    },
  );

  it("rejects stale edits, completed backups and another run's pending finish", () => {
    const stale = { run: local, progress: { base, pending, dirty: true } };
    expect(resumeRun({ ...active, revision: "c".repeat(32) }, stale)?.run.gold).toBe(remote.gold);
    expect(resumeRun(active, { run: local, progress: { base, dirty: false } })?.run.gold).toBe(
      remote.gold,
    );
    const finished = { ...local, runId: "session-B", phase: "game_over" as const };
    expect(resumeRun(active, { run: finished })?.run.runId).toBe("session-A");
    expect(resumeRun(null, { run: finished })?.run).toEqual(finished);
  });

  it("does not leak local sync metadata or erase another tab's backup on discard", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => data.get(key),
      setItem: (key: string, val: string) => data.set(key, val),
      removeItem: (key: string) => data.delete(key),
    });
    const sync = { base, dirty: true };
    writeBackup(1, local, sync);
    const backup = readBackupRecord(1, "session-A")!;
    expect(backup.progress).toEqual(sync);
    expect(saveBody(backup.run, base, pending)).toMatchObject({
      revision: pending,
      expected_revision: base,
    });
    expect(saveBody(backup.run).state).not.toHaveProperty("_sync");
    clearRunBackup(1, "session-B");
    expect(readBackup(1)?.gold).toBe(local.gold);
    clearRunBackup(1, "session-A");
    expect(readBackup(1)).toBeNull();
  });
});

describe("version answer consistency", () => {
  it.each([null, "u0", "removed"])(
    "agrees between preview, mirror and battle for preference %s",
    (preferred) => {
      const run = sample();
      run.mihoyoVersionAnswerUid = preferred;
      run.board[1].star = 3;
      const preview = evaluateTeamCombatPower({
        board: run.board,
        activeItemIds: getActiveItemIds(run),
        context: combatContext(run),
      });
      const team = teamSnapshot(run);
      const { opponent, seed } = lockFromResponse({
        ...team,
        source: "pvp",
        snapshot_id: 14,
        power_rating: 100,
        round_num: 6,
        seed: 123,
      });
      const sim = createCombatSimulation(battleInput(run, opponent, seed));
      const uid = preferred === "u0" ? "u0" : "u1";
      expect(preview.versionAnswerUid).toBe(uid);
      expect(team.combat_context.versionAnswerUid).toBe(uid);
      expect(sim.getRenderSnapshot().allyGauge.mihoyoAnswerUid).toBe(`ally:${uid}`);
      expect(sim.getRenderSnapshot().enemyGauge.mihoyoAnswerUid).toBe(`enemy:${uid}`);
      const next = resolveRoundAfterBattle(run, sim.runToEnd(), opponent).state;
      expect(next.lastCombatContext?.versionAnswerUid).toBe(uid);
    },
  );
});
