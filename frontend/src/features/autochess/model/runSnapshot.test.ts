import { calculateScoreBreakdown } from "../data/economy";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCombatSimulation, simulateBattleToEnd } from "../engine/combat";
import { getCurrentMapNode, isCombatMapNode } from "../engine/mapGenerator";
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
  v4BackupKey,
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
  run.act = 2;
  run.stage = 2;
  run.stepInMap = 3;
  run.totalSteps = 6;
  run.round = 6;
  run.battlesFought = 6;
  run.currentMap = {
    ...run.currentMap,
    act: 2,
    currentNodeId: "a2_d3_l1",
    nodes: [
      { id: "a2_d3_l1", act: 2, depth: 3, lane: 1, kind: "battle_pvp", nextIds: ["a2_d4_l1"] },
      { id: "a2_d4_l1", act: 2, depth: 4, lane: 1, kind: "battle_pvp", nextIds: [] },
    ],
  };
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
    const s = {
      ...sample(),
      round: 201,
      totalSteps: 201,
      act: 20,
      hp: 520,
      cleared: true,
      isEndless: true,
    };
    expect(saveBody(s)).toMatchObject({ round_reached: 201, hp_remaining: 520, act: 20 });
    expect(
      calculateScoreBreakdown({ roundReached: 201, hpRemaining: 520, cleared: true, act: 20 })
        .total,
    ).toBe(23500);
    expect(
      calculateScoreBreakdown({ roundReached: 18, hpRemaining: 40, cleared: true, act: 3 }).total,
    ).toBe(3000);
  });
  it("routes V5 PVE fallback via current map node when run context is supplied", () => {
    const run = sample();
    run.currentMap = {
      ...run.currentMap,
      act: 2,
      currentNodeId: "a2_elite",
      nodes: [{ id: "a2_elite", act: 2, depth: 7, lane: 1, kind: "battle_elite", nextIds: [] }],
    };
    const lock = lockFromResponse({ source: "pve", power_rating: 0, seed: 88, round_num: 6 }, run);
    expect(lock.opponent.source).toBe("pve");
    expect(lock.opponent.opponentName).toContain("精英");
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
    expect(next.phase).toBe("reward");
    expect(next.nextBattleBuffs).toHaveLength(0);
    expect(next.lastCombatContext?.extraBuffs).toEqual(moved.nextBattleBuffs);
  });
  it("retains Boss roundLock on defeat/retry and clears on win", () => {
    const run = sample();
    run.act = 3;
    run.stage = 3;
    run.stepInMap = 10;
    run.totalSteps = 28;
    run.round = 28;
    run.currentMap = {
      ...run.currentMap,
      act: 3,
      currentNodeId: "a3_boss",
      nodes: [{ id: "a3_boss", act: 3, depth: 10, lane: 1, kind: "boss", nextIds: [] }],
    };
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
    run.battlesFought = 4;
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
    expect(readBackup(1, "session-A")).toMatchObject({ version: 5, phase: "prep" });
    expect(data.has(legacyKey)).toBe(false);
    writeBackup(1, { ...sample(), status: "finished", phase: "game_over" });
    writeBackup(2, createNewRun(1, "session-B"));
    writeBackup(2, null);
    expect(readBackup(2)).toBeNull();
    expect(readBackup(1)?.phase).toBe("game_over");
    data.set(backupKey(2), "{");
    expect(readBackup(2)).toBeNull();
  });

  it("migrates v4 local backups without landing in prep on shop/campfire nodes", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => data.set(k, v),
      removeItem: (k: string) => data.delete(k),
    });
    for (const round of [5, 6, 15, 16]) {
      const legacy = {
        ...sample(),
        version: 4,
        round,
        phase: "prep" as const,
        roundLock: null,
      } as Record<string, unknown>;
      delete legacy.act;
      delete legacy.stepInMap;
      delete legacy.totalSteps;
      delete legacy.battlesFought;
      delete legacy.currentMap;
      data.set(v4BackupKey(1), JSON.stringify(legacy));
      const restored = readBackup(1, "session-A")!;
      expect(restored.version).toBe(5);
      expect(restored.phase).toBe("prep");
      expect(isCombatMapNode(getCurrentMapNode(restored.currentMap)!.kind)).toBe(true);
    }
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
    game_version: "v0.2",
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

describe("v0.2 snapshot & legacy equipment preservation", () => {
  it("preserves unit buffs, gold context, item state, pendingForge, and migrates v0.1 equipment IDs", () => {
    const run = sample();
    run.gold = 65;
    run.board[1].buffs = { adPct: 0.5, apPct: 0.5, maxHpPct: -0.5, ironDiscipline: 1 };
    run.equipmentBag = ["locket_plate", "rapid_firecannon", "runaans_bolt", "nashors_belt"];
    run.items = [
      { uid: "i_pig", itemId: "piggy_bank", consumed: false, shattered: false, turnsHeld: 4 },
      {
        uid: "i_rev",
        itemId: "steel_nerve_shield",
        consumed: false,
        shattered: true,
        turnsHeld: 7,
      },
    ];
    run.pendingForge = { sourceUid: "f1", optionEquipmentIds: ["infinity_edge", "rabadons_cap"] };

    const restored = restoreState(JSON.parse(JSON.stringify(saveBody(run).state)))!;
    expect(restored.equipmentBag).toEqual([
      "crownguard",
      "red_buff",
      "krakens_fury",
      "nashors_tooth",
    ]);
    expect(restored.board[1].buffs).toEqual({
      adPct: 0.5,
      apPct: 0.5,
      maxHpPct: -0.5,
      ironDiscipline: 1,
    });
    expect(restored.items[1].shattered).toBe(true);
    expect(restored.items[0].turnsHeld).toBe(4);
    expect(restored.pendingForge?.optionEquipmentIds).toEqual(["infinity_edge", "rabadons_cap"]);

    const snap = teamSnapshot(restored);
    expect(snap.combat_context.gold).toBe(65);
    expect(snap.board[1].buffs).toEqual({
      adPct: 0.5,
      apPct: 0.5,
      maxHpPct: -0.5,
      ironDiscipline: 1,
    });
    // Shattered relic is excluded from active battle items
    expect(snap.items).toEqual(["piggy_bank"]);
  });
});
