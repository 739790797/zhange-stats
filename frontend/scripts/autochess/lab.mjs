/** Controlled probes. These fixtures are not estimates of normal shop reachability. */
import { layout, simulateRun, strategies } from "./operators.mjs";
import {
  createNewRun,
  createInitialPool,
  buyShopUnit,
  refreshShop,
  pullMihoyoGacha,
  resolveRoundAfterBattle,
  openFreeMarketPosition,
  getFreeMarketEffectsForRun,
} from "@/features/autochess/engine/runManager";
import { createCombatSimulation, simulateBattleToEnd } from "@/features/autochess/engine/combat";
import { getCurrentMapNode } from "@/features/autochess/engine/mapGenerator";
import { mixSeed, DeterministicRng } from "@/features/autochess/engine/rng";
import {
  UNIT_DEFINITIONS,
  STANDARD_UNIT_DEFINITIONS,
  UNIT_MAP,
} from "@/features/autochess/data/units";
import { MAIN_FACTION_IDS, TRAIT_DEFINITIONS } from "@/features/autochess/data/traits";
import { EQUIPMENT_DEFINITIONS } from "@/features/autochess/data/equipment";
import { ROGUE_ITEM_DEFINITIONS } from "@/features/autochess/data/items";
import { buildPveOpponentForRound } from "@/features/autochess/data/pveWaves";
import {
  settleFreeMarketAfterBattle,
  computePositionMetrics,
  STOCK_IDS,
  GOLD_VALUE_BUDGET,
} from "@/features/autochess/data/freeMarket";

function combinations(list, n) {
  if (!n) return [[]];
  return list.flatMap((x, i) => combinations(list.slice(i + 1), n - 1).map((t) => [x, ...t]));
}
const teams = Object.fromEntries(
  MAIN_FACTION_IDS.map((f) => {
    const roster = STANDARD_UNIT_DEFINITIONS.filter((u) => u.factions.includes(f));
    const teams = combinations(roster, 6)
      .filter((t) => t.reduce((v, u) => v + u.cost, 0) === 17)
      .map((t) => layout(t.map((u) => u.id)));
    if (!teams.length) throw Error(`No eligible team: ${f}`);
    return [f, teams];
  }),
);
function duel(a, b, seed) {
  return simulateBattleToEnd({
    seed,
    allyBoard: a.board,
    enemyBoard: b.board,
    allyItemIds: a.items,
    enemyItemIds: b.items,
    allyFreeMarketMod: a.market ?? {},
    enemyFreeMarketMod: b.market ?? {},
    allyExtraBuffs: a.buffs,
    enemyExtraBuffs: b.buffs,
  });
}
function compare(make, n, seed) {
  let win = 0,
    draw = 0,
    side = 0,
    secs = 0;
  for (let i = 0; i < n; i++) {
    const [a, b] = make(i);
    const key = mixSeed(seed, i);
    for (const reverse of [false, true]) {
      const r = reverse ? duel(b, a, key) : duel(a, b, key);
      win += Number(r.winner === (reverse ? "enemy" : "ally"));
      draw += Number(r.winner === "draw");
      side += Number(r.winner === "ally");
      secs += r.durationSec;
    }
  }
  return { n: 2 * n, win, draw, side, meanSeconds: secs / (2 * n) };
}
function matrix(seed) {
  const rows = [];
  for (const [i, f] of MAIN_FACTION_IDS.entries())
    for (const g of MAIN_FACTION_IDS.slice(i + 1)) {
      const rng = new DeterministicRng(mixSeed(seed, f, g));
      rows.push({
        f,
        g,
        ...compare(() => [{ board: rng.pick(teams[f]) }, { board: rng.pick(teams[g]) }], 64, seed),
      });
    }
  return rows;
}
function labShop(seed) {
  const rows = [];
  for (let level = 3; level <= 10; level++)
    for (const agent of [false, true]) {
      const s = createNewRun(seed);
      s.gold = 100000;
      s.level = level;
      s.pool = createInitialPool();
      s.board = agent ? layout(["agent_scout", "agent_informant"]) : [];
      s.shop.units = [];
      const cost = [0, 0, 0, 0, 0];
      let hidden = 0;
      for (let i = 0; i < 1200; i++) {
        s.rngState = mixSeed(seed, level, i);
        for (const o of refreshShop(s).state.shop.units) {
          cost[o.cost - 1]++;
          if (UNIT_MAP[o.unitId]?.shopRequiresTrait) hidden++;
        }
      }
      rows.push({ level, agent, cost, hidden });
    }
  return rows;
}
function gacha(seed) {
  const rows = [];
  for (const banner of ["unit", "weapon"])
    for (const count of [1, 10])
      for (const max of [false, true]) {
        let hits = 0,
          spent = 0,
          pity = 0;
        for (let i = 0; i < 100; i++) {
          let s = createNewRun(mixSeed(seed, i));
          s.gold = 20000;
          s.board = layout(
            STANDARD_UNIT_DEFINITIONS.filter((u) => u.factions.includes("mihoyo"))
              .slice(0, max ? 7 : 2)
              .map((u) => u.id),
          );
          if (max) s.items = [{ uid: "s", itemId: "soul_mihoyo", consumed: false }];
          for (let j = 0; j < 100 / count; j++) {
            const r = pullMihoyoGacha(s, banner, count);
            if (r.error) throw Error(r.error);
            hits += r.hits.length;
            spent += s.gold - r.state.gold;
            pity += Number(r.pityTriggered);
            s = r.state;
          }
        }
        rows.push({ banner, count, max, pulls: 10000, hits, spent, pity });
      }
  return rows;
}
function stocks(seed) {
  const rows = [];
  for (const stock of STOCK_IDS)
    for (const side of ["long", "short"])
      for (const leverage of [1, 2, 3]) {
        const s = createNewRun(seed);
        s.gold = 50;
        s.board = teams.free_market[0];
        const r = openFreeMarketPosition(s, stock, side, leverage, 20);
        if (r.error) throw Error(r.error);
        for (const pattern of ["WWWWWW", "LLLLLL", "WLWLWL"]) {
          let market = r.state.freeMarket;
          for (const ch of pattern)
            market = settleFreeMarketAfterBattle(market, {
              isTradingActive: true,
              winner: ch === "W" ? "ally" : "enemy",
              settlementDamage: 16,
            }).nextMarket;
          rows.push({
            stock,
            side,
            leverage,
            pattern,
            mod: getFreeMarketEffectsForRun(r.state).modifier,
            equity: market.positions.length
              ? computePositionMetrics(r.position, market.quotes[stock].price).equity
              : 0,
          });
        }
      }
  return rows;
}
const core = ["gongan_rookie", "wol_paladin", "rhodes_caster", "tarkov_scav", "market_hft"];
function paired(seed) {
  const units = UNIT_DEFINITIONS.map((u) => {
    const others = UNIT_DEFINITIONS.filter((v) => v.id !== u.id && v.cost === u.cost);
    return {
      id: u.id,
      name: u.name,
      role: u.role,
      cost: u.cost,
      skill: u.skill.kind,
      ...compare(
        (i) => {
          const v = others[i % others.length];
          const base = core.filter((id) => ![u.id, v.id].includes(id));
          return [u, v].map((x) => ({ board: layout([...base, x.id]) }));
        },
        24,
        seed,
      ),
    };
  });
  const equipment = EQUIPMENT_DEFINITIONS.map((e) => {
    const carrier =
      e.exclusiveUnitId ??
      (e.stats?.ap || e.stats?.apPct
        ? "hydra"
        : e.stats?.armor || e.stats?.maxHp
          ? "dandan"
          : "bingbing");
    return {
      id: e.id,
      name: e.name,
      kind: e.kind,
      cost: e.cost,
      carrier,
      recipe: e.recipe,
      ...compare(
        () => {
          const a = layout([...core, carrier]),
            b = layout([...core, carrier]);
          a.at(-1).equipmentIds = [e.id];
          return [{ board: a }, { board: b }];
        },
        12,
        seed,
      ),
    };
  });
  const items = ROGUE_ITEM_DEFINITIONS.map((it) => {
    const buffs =
      it.consumableEffect?.kind === "next_battle_buff" ? [it.consumableEffect.stats] : [];
    return {
      id: it.id,
      name: it.name,
      cost: it.cost,
      trigger: it.trigger,
      run: it.runEffect ?? it.consumableEffect,
      ...compare(
        () => [{ board: layout(core), items: [it.id], buffs }, { board: layout(core) }],
        12,
        seed,
      ),
    };
  });
  return { units, equipment, items };
}
function ceilings(seed) {
  const rows = [];
  for (const f of MAIN_FACTION_IDS) {
    const ids = STANDARD_UNIT_DEFINITIONS.filter((u) => u.factions.includes(f)).map((u) => u.id);
    const board = layout(ids, 3);
    for (const u of board) {
      const def = UNIT_MAP[u.unitId];
      u.growthStacks = def.growthKind ? 25 : 0;
      if (f === "mihoyo") {
        u.constellation = 6;
        u.equipmentIds = [def.signatureWeaponId + "+6"];
      } else
        u.equipmentIds = ["warmogs_armor", def.role === "mage" ? "rabadons_cap" : "deathblade"];
    }
    const items = [`soul_${f}`, `soul_${f}`, "iron_discipline", "crit_dice"];
    let market = {};
    if (f === "free_market") {
      let s = { ...createNewRun(seed), gold: 200, board };
      for (const stock of STOCK_IDS) s = openFreeMarketPosition(s, stock, "long", 3, 20).state;
      market = getFreeMarketEffectsForRun(s).modifier;
    }
    for (const round of [20, 25, 30, 40]) {
      let wins = 0,
        seconds = 0;
      for (let i = 0; i < 24; i++) {
        const opponent = buildPveOpponentForRound(round, seed + i);
        const r = duel({ board, items, market }, opponent, seed + i);
        wins += Number(r.winner === "ally");
        seconds += r.durationSec;
      }
      rows.push({ f, round, wins, n: 24, seconds: seconds / 24 });
    }
  }
  return rows;
}
function bonus(seed) {
  const board = layout(["mihoyo_traveler", "fangkuairen", "kaibao", "xiaolang"]);
  const enemy = buildPveOpponentForRound(1, seed);
  const win = duel({ board }, enemy, seed);
  if (win.winner !== "ally") throw Error("expected a victory for the income probe");
  return [0, 1, 4, 8].map((n) => {
    const s = createNewRun(seed);
    s.round = 12;
    s.gold = 50;
    s.board = board.map((u, i) => ({
      ...u,
      constellation: i < n ? 6 : 0,
      equipmentIds: i + 4 < n ? [UNIT_MAP[u.unitId].signatureWeaponId + "+6"] : [],
    }));
    return { sources: n, income: resolveRoundAfterBattle(s, win, enemy).summary.totalGoldGained };
  });
}
// Only clone fixture inputs: no edits to the game balance tables or production engine.
function bossSensitivity(seed) {
  const results = [];
  for (let i = 0; i < 20; i++)
    for (const f of strategies) {
      simulateRun(seed + i, f, null, "normal", false, (s, input, base) => {
        const node = s.currentMap ? getCurrentMapNode(s.currentMap) : undefined;
        if (!node || node.kind !== "boss") return;
        const trials = [1, 1.5, 2, 2.5, 3, 4].map((mult) => {
          const enemyBoard = input.enemyBoard.map((u) => {
            const c = u.customStats;
            return {
              ...u,
              customStats: {
                ...c,
                maxHp: Math.round(c.maxHp * mult),
                ad: Math.round(c.ad * mult),
                ap: Math.round(c.ap * mult),
              },
            };
          });
          const outcome = mult === 1 ? base : simulateBattleToEnd({ ...input, enemyBoard });
          return { mult, winner: outcome.winner, seconds: outcome.durationSec };
        });
        results.push({ seed: seed + i, f, round: s.round, trials });
      });
    }
  return results;
}

function traitProbes(seed) {
  // Toggle only the tested tag on a fixed roster, leaving every other synergy intact.
  return TRAIT_DEFINITIONS.flatMap((trait) =>
    trait.tiers.map(({ count }) => {
      const members = STANDARD_UNIT_DEFINITIONS.filter((u) => u.factions.includes(trait.id));
      const rest = STANDARD_UNIT_DEFINITIONS.filter((u) => !u.factions.includes(trait.id));
      const effects = compare(
        (i) => {
          const rng = new DeterministicRng(mixSeed(seed, trait.id, i));
          const subs = rng.shuffle(members).slice(0, count);
          const fillers = rng.shuffle(rest).slice(0, Math.max(0, 6 - subs.length));
          const full = layout([...subs, ...fillers].map((u) => u.id));
          const noTag = full.map((u) => ({
            ...u,
            customFactions: UNIT_MAP[u.unitId].factions.filter((t) => t !== trait.id),
          }));
          // Count beyond the native roster only through trait points (same item stats on both sides
          // would re-enable the tag, so isolate these few artificial tiers separately).
          const items = Array.from(
            { length: Math.max(0, count - members.length) },
            () => `soul_${trait.id}`,
          );
          return [{ board: full, items }, { board: noTag }];
        },
        16,
        seed,
      );
      return {
        trait: trait.id,
        count,
        extraSouls: Math.max(0, count - members.length),
        ...effects,
      };
    }),
  );
}

function roleAndPosition(seed) {
  const rows = [];
  for (let i = 0; i < 240; i++) {
    const rng = new DeterministicRng(mixSeed(seed, i, "position"));
    const board = layout(
      rng
        .shuffle(STANDARD_UNIT_DEFINITIONS)
        .slice(0, 6)
        .map((d) => d.id),
    );
    const reversed = board.map((u) => ({ ...u, col: 6 - u.col }));
    const probe = compare(() => [{ board }, { board: reversed }], 1, seed + i);
    const sim = createCombatSimulation({
      seed: seed + i,
      allyBoard: board,
      enemyBoard: board,
      enemyFreeMarketMod: {},
    });
    sim.runToEnd();
    const units = sim
      .getRenderSnapshot()
      .units.filter((u) => u.side === "ally" && !u.isSummon)
      .map((u) => ({
        id: u.unitId,
        role: u.role,
        damage: Math.round(u.damageDealt),
        taken: Math.round(u.damageTaken),
        cast: u.lastCastTick >= 0,
        alive: u.alive,
      }));
    rows.push({ probe, units });
  }
  return rows;
}

// Isolate card acquisition cost from level timing, bench choices and income.
function chaseCost(seed) {
  const results = [];
  for (const [id, level] of [
    ["gongan_rookie", 3],
    ["wol_paladin", 6],
    ["bingbing", 7],
    ["dasi", 8],
    ["boom", 9],
    ["shd_drone", 6],
  ]) {
    for (let i = 0; i < 100; i++) {
      let s = createNewRun(mixSeed(seed, i, id));
      s.pool = createInitialPool();
      s.shop.units = [];
      s.gold = 10000;
      s.level = level;
      s.board = id === "shd_drone" ? layout(["agent_scout", "agent_informant"], 1) : [];
      for (const u of s.board) s.pool[u.unitId]--;
      let copies = 0,
        rolls = 0;
      while (copies < 9 && rolls < 600) {
        s = refreshShop(s).state;
        rolls++;
        for (const offer of s.shop.units) {
          if (offer.unitId !== id) continue;
          const res = buyShopUnit(s, offer.slot);
          if (res.error) throw Error(res.error);
          s = res.state;
          copies++;
          if (copies === 9) break;
        }
      }
      results.push({ id, level, rolls, copies, spent: 10000 - s.gold });
    }
  }
  return results;
}

function assassinPosition(seed) {
  const outcomes = [];
  for (let i = 0; i < 240; i++) {
    const rng = new DeterministicRng(mixSeed(seed, i, "assassin"));
    const id = rng.pick(UNIT_DEFINITIONS.filter((u) => u.role === "assassin")).id;
    const friends = rng
      .shuffle(STANDARD_UNIT_DEFINITIONS.filter((u) => u.role !== "assassin"))
      .slice(0, 5);
    const board = layout([...friends.map((u) => u.id), id]);
    const opponent = layout(
      rng
        .shuffle(STANDARD_UNIT_DEFINITIONS)
        .slice(0, 6)
        .map((u) => u.id),
    );
    for (const col of [1, 3, 5]) {
      const selected = board.at(-1);
      const row = slotOrderForProbe(board.slice(0, -1), col);
      if (!row) continue;
      const allyBoard = [...board.slice(0, -1), { ...selected, col, row }];
      const sim = createCombatSimulation({
        seed: seed + i,
        allyBoard,
        enemyBoard: opponent,
        enemyFreeMarketMod: {},
      });
      const result = sim.runToEnd();
      const unit = sim.getRenderSnapshot().units.find((u) => u.uid === `ally:${selected.uid}`);
      outcomes.push({
        id,
        col,
        cast: unit.lastCastTick >= 0,
        win: result.winner === "ally",
        damage: Math.round(unit.damageDealt),
      });
    }
  }
  return outcomes;
}
function slotOrderForProbe(board, col) {
  return [3, 2, 4, 1, 5].find((r) => !board.some((u) => u.col === col && u.row === r));
}

export function evaluate(seed) {
  return {
    seed,
    traitIds: TRAIT_DEFINITIONS.map((t) => t.id),
    budget: GOLD_VALUE_BUDGET,
    shop: labShop(seed),
    gacha: gacha(seed),
    stocks: stocks(seed),
    bonus: bonus(seed),
    matrix: matrix(seed),
    ...paired(seed),
    ceilings: ceilings(seed),
    bosses: bossSensitivity(seed),
    traits: traitProbes(seed),
    positions: roleAndPosition(seed),
    chase: chaseCost(seed),
    assassin: assassinPosition(seed),
  };
}
