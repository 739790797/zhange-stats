/** Seeded offline operators: only use the same public run transitions as the UI. */
import * as run from "@/features/autochess/engine/runManager";
import { computeBoardTraitCounts, simulateBattleToEnd } from "@/features/autochess/engine/combat";
import {
  getCurrentMapNode,
  getMapNodeById,
  getSelectableNextNodeIds,
  isShortcutEdge,
} from "@/features/autochess/engine/mapGenerator";
import { DeterministicRng, mixSeed } from "@/features/autochess/engine/rng";
import { battleInput } from "@/features/autochess/model/runSnapshot";
import { calculateScoreBreakdown } from "@/features/autochess/data/economy";
import {
  MAIN_FACTION_IDS,
  TRAIT_DEFINITIONS,
  getActiveTraitTier,
} from "@/features/autochess/data/traits";
import { UNIT_MAP } from "@/features/autochess/data/units";
import {
  STANDARD_COMPLETED_EQUIPMENT_IDS,
  getEquipmentDef,
} from "@/features/autochess/data/equipment";
import { getRogueItemDef } from "@/features/autochess/data/items";
import { buildPveOpponentForNode } from "@/features/autochess/data/pveWaves";

export const strategies = [...MAIN_FACTION_IDS, "flex"];
const preferred = (id, f) => UNIT_MAP[id].factions.includes(f);
const slotOrder = [3, 2, 4, 1, 5];
const frontCols = [5, 4, 3, 2, 1];
const midCols = [3, 4, 2, 5, 1];
const backCols = [1, 2, 3, 4, 5];
export function layout(ids, star = 2) {
  const used = new Set();
  const pickCell = (cols) => {
    for (const c of cols) {
      for (const r of slotOrder) {
        const key = `${c}:${r}`;
        if (!used.has(key)) {
          used.add(key);
          return { col: c, row: r };
        }
      }
    }
    return { col: 3, row: 3 };
  };
  return ids.map((id, i) => {
    const role = UNIT_MAP[id].role;
    const cols =
      role === "tank" || role === "warrior" ? frontCols : role === "assassin" ? midCols : backCols;
    const { col, row } = pickCell(cols);
    return {
      unitId: id,
      uid: `u${i}`,
      star,
      col,
      row,
      equipmentIds: [],
    };
  });
}
function unitScore(u, f) {
  return (
    UNIT_MAP[u.unitId].cost +
    3.5 * (u.star - 1) +
    (preferred(u.unitId, f) ? 4 : 0) +
    0.45 * u.equipmentIds.length +
    (u.constellation ?? 0)
  );
}
function form(s, f) {
  const ranked = [...s.board, ...s.bench].sort((a, b) => unitScore(b, f) - unitScore(a, f));
  const unique = ranked.filter((u, i) => ranked.findIndex((x) => x.unitId === u.unitId) === i);
  const team = [...unique, ...ranked.filter((u) => !unique.includes(u))].slice(
    0,
    run.getEffectiveMaxPopulation(s),
  );
  const seats = layout(team.map((u) => u.unitId));
  for (const [i, u] of team.entries()) {
    const { col, row } = seats[i];
    const current = s.board.find((b) => b.uid === u.uid);
    if (current && (current.col !== col || current.row !== row))
      s = run.moveBoardUnit(s, u.uid, col, row).state;
    if (!current) {
      if (s.board.length >= team.length) {
        const old = s.board.find((x) => !team.some((t) => t.uid === x.uid));
        if (!old) continue;
        s = run.placeBenchUnitOnBoard(s, u.uid, old.col, old.row).state;
        s = run.moveBoardUnit(s, u.uid, col, row).state;
      } else {
        const occupying = s.board.find((x) => x.col === col && x.row === row);
        if (occupying) {
          const vacant = Array.from({ length: 25 }, (_, k) => [
            1 + (k % 5),
            1 + Math.floor(k / 5),
          ]).find(([x, y]) => !s.board.some((b) => b.col === x && b.row === y));
          if (vacant) s = run.moveBoardUnit(s, occupying.uid, ...vacant).state;
        }
        s = run.placeBenchUnitOnBoard(s, u.uid, col, row).state;
      }
    }
  }
  return s;
}
function equip(s, f) {
  for (const [idx, id] of [...s.equipmentBag.entries()].reverse()) {
    const eq = getEquipmentDef(id);
    if (!eq) continue;
    const priority = (u) => {
      const role = UNIT_MAP[u.unitId].role;
      let n = unitScore(u, f);
      if (["belt", "cloak", "vest"].includes(id) && role === "tank") n += 6;
      if (
        ["bow", "sword", "gloves"].includes(id) &&
        ["marksman", "warrior", "assassin"].includes(role)
      )
        n += 6;
      if (["rod", "tear"].includes(id) && ["mage", "support"].includes(role)) n += 6;
      if (eq.occupiesAllSlots && u.equipmentIds.length > 0) n -= 100;
      if (eq.grantsFaction && preferred(u.unitId, eq.grantsFaction)) n -= 10;
      return n;
    };
    for (const u of [...s.board].sort((a, b) => priority(b) - priority(a))) {
      const res = run.equipItemToUnit(s, idx, u.uid);
      if (!res.error) {
        s = res.state;
        break;
      }
    }
  }
  return s;
}
function itemValue(id, f) {
  if (!id) return 0;
  if (id === "red_envelope" || id === "quick_cash_bag") return 20;
  if (id === "golden_pigeon_statue" || id === "promotion_letter") return 16;
  if (id === "black_card" || id === "forge_voucher") return 13;
  if (id === `soul_${f}`) return 12;
  if (id === "recruit_order_mihoyo") return f === "mihoyo" ? 16 : 6;
  if (id === "recruit_order_free_market") return f === "free_market" ? 13 : 5;
  if (
    (f === "mihoyo" && id === "mihoyo_emblem_pack") ||
    (f === "gongan" && id === "gongan_secret_warrant") ||
    (f === "free_market" && id === "free_market_ipo_crate")
  )
    return 12;
  if (
    [
      "steel_nerve_shield",
      "iron_discipline",
      "shield_brooch",
      "piggy_bank",
      "crowbar",
      "will_o_wisp",
    ].includes(id)
  )
    return 11;
  if (
    [
      "pigeon_fund",
      "coupon_vip",
      "extra_seat_pass",
      "crit_dice",
      "boot_camp_manual",
      "xp_scroll",
      "voice_channel_hype",
      "rookie_training_camp",
      "keyboard_warrior_aura",
      "emergency_medkit",
      "late_night_ramen",
      "supply_crate",
      "armor_shred_directive",
      "focus_lens",
      "first_aid_spray",
      "glass_cannon",
    ].includes(id)
  )
    return 8;
  return getRogueItemDef(id)?.trigger === "passive" ? 4 : 2;
}
function consume(s, f) {
  for (const it of [...s.items]) {
    if (it.consumed || it.shattered) continue;
    const effect = getRogueItemDef(it.itemId)?.consumableEffect;
    if (!effect) continue;
    if (effect.kind === "heal_player" && s.hp > s.rules.maxHp - 12) continue;
    if (effect.kind === "targeted_recruit" && s.bench.length >= 8) continue;

    if (effect.kind === "apply_unit_buff") {
      const pool = [...s.board, ...s.bench].filter((u) =>
        it.itemId === "glass_cannon" ? UNIT_MAP[u.unitId]?.role !== "tank" : true,
      );
      const target = pool.sort((a, b) => unitScore(b, f) - unitScore(a, f))[0];
      if (!target) continue;
      const res = run.applyItemToUnit(s, it.uid, target.uid);
      if (!res.error) s = res.state;
      continue;
    }

    if (effect.kind === "duplicate_unit") {
      const allOwned = [...s.board, ...s.bench];
      const oneStarCounts = new Map();
      const twoStarCounts = new Map();
      for (const u of allOwned) {
        if (u.star === 1) oneStarCounts.set(u.unitId, (oneStarCounts.get(u.unitId) ?? 0) + 1);
        if (u.star === 2) twoStarCounts.set(u.unitId, (twoStarCounts.get(u.unitId) ?? 0) + 1);
      }
      const dupScore = (u) => {
        const oneC = oneStarCounts.get(u.unitId) ?? 0;
        const twoC = twoStarCounts.get(u.unitId) ?? 0;
        const cost = UNIT_MAP[u.unitId]?.cost ?? 1;
        const completesThreeStar = oneC >= 2 && twoC >= 2 ? 30 : 0;
        const completesTwoStar = oneC >= 2 ? 18 : 0;
        return completesThreeStar + completesTwoStar + cost * 2 + (preferred(u.unitId, f) ? 5 : 0);
      };
      const pool = allOwned
        .filter((u) => u.unitId !== "mecha_turret" && UNIT_MAP[u.unitId])
        .sort((a, b) => dupScore(b) - dupScore(a));
      for (const target of pool) {
        const res = run.applyItemToUnit(s, it.uid, target.uid);
        if (!res.error) {
          s = res.state;
          break;
        }
      }
      continue;
    }

    s = run.activateConsumableItem(s, it.uid).state;
    if (s.pendingForge) {
      const pick =
        s.pendingForge.optionEquipmentIds.find((eqId) =>
          ["warmogs_armor", "infinity_edge", "rabadons_cap", "bloodthirster"].includes(eqId),
        ) ??
        s.pendingForge.optionEquipmentIds[0] ??
        STANDARD_COMPLETED_EQUIPMENT_IDS[0];
      if (pick) s = run.chooseForgeEquipment(s, pick).state;
    }
    if (s.pendingRecruit) {
      const pick = [...s.pendingRecruit.optionUnitIds].sort(
        (a, b) =>
          Number(preferred(b, f)) - Number(preferred(a, f)) || UNIT_MAP[b].cost - UNIT_MAP[a].cost,
      )[0];
      s = run.chooseTargetedRecruit(s, pick).state;
    }
  }
  return s;
}
function prepare(state, f, style, stats) {
  let s = state;
  const step = s.totalSteps ?? s.round;
  const reserve =
    s.hp < 35 || step >= 26
      ? 0
      : style === "save"
        ? Math.min(50, step * 3)
        : style === "roll"
          ? 0
          : Math.min(24, Math.max(0, (step - 2) * 2));
  const levelGoal = Math.min(
    9,
    3 + Math.floor(step / (style === "level" ? 2.1 : style === "roll" ? 5 : 3.2)),
  );
  const maxRolls = s.freeRefreshesLeft + (style === "roll" ? 4 : step >= 18 ? 2 : 1);
  for (let k = 0; k <= Math.min(10, maxRolls); k++) {
    if (k > 0) {
      if (!s.freeRefreshesLeft && s.gold < reserve + 6) break;
      const rolled = run.refreshShop(s);
      if (rolled.error) break;
      s = rolled.state;
      stats.rolls++;
    }
    if (s.phase === "shop_node") {
      for (const offer of s.shopNodeOffers) {
        if (!offer.purchased && ["quick_cash_bag", "red_envelope"].includes(offer.itemId ?? "")) {
          const bought = run.buyShopNodeItem(s, offer.slot);
          if (!bought.error) s = bought.state;
        }
      }
    }
    s = consume(s, f);
    const copies = (id) => [...s.board, ...s.bench].filter((x) => x.unitId === id).length;
    const priority = (o) => o.cost + (preferred(o.unitId, f) ? 5 : 0) + copies(o.unitId) * 3;
    for (const offer of s.shop.units
      .filter((o) => !o.purchased && o.unitId)
      .sort((a, b) => priority(b) - priority(a))) {
      const id = offer.unitId;
      const full = s.board.length + s.bench.length >= run.getEffectiveMaxPopulation(s);
      if (full && !preferred(id, f) && !copies(id) && offer.cost < (f === "flex" ? 3 : 4)) continue;
      if (full && s.gold - offer.cost < reserve && copies(id) < 2) continue;
      if (s.bench.length >= 8) {
        const drop = [...s.bench].sort((a, b) => unitScore(a, f) - unitScore(b, f))[0];
        if (unitScore(drop, f) < priority(offer) && drop.unitId !== id)
          s = run.sellUnit(s, drop.uid).state;
      }
      const res = run.buyShopUnit(s, offer.slot);
      if (!res.error) s = res.state;
    }
    s = form(s, f);
    if (k === 0)
      for (let j = 0; j < 4 && s.level < levelGoal && s.gold >= reserve + 4; j++)
        s = run.buyXp(s).state;
    if (s.phase === "shop_node") {
      const goods = [...s.shopNodeOffers]
        .filter((o) => !o.purchased && o.itemId)
        .sort((a, b) => itemValue(b.itemId, f) - itemValue(a.itemId, f));
      for (const o of goods.slice(0, style === "items" ? 3 : 2)) {
        if (itemValue(o.itemId, f) >= (style === "items" ? 2 : 6) && s.gold >= reserve + o.cost) {
          const bought = run.buyShopNodeItem(s, o.slot);
          if (!bought.error) s = bought.state;
        }
      }
    }
    s = consume(s, f);
    if (k === 0 && s.gold >= reserve + 5) {
      const eqRes = run.buyShopEquipment(s, 0);
      if (!eqRes.error) s = eqRes.state;
    }
  }
  s = form(s, f);
  if (f === "free_market" && s.gold >= 5 && run.getFreeMarketTier(s) >= 2) {
    const leverage = run.getFreeMarketTier(s) >= 4 ? 3 : 1;
    s = run.openFreeMarketPosition(
      s,
      ["stock_hp", "stock_ad", "stock_as", "stock_resist"][step % 4],
      "long",
      leverage,
      5,
    ).state;
  }
  if (f === "mihoyo") {
    const pool = step % 2 ? "unit" : "weapon";
    const tenCost = pool === "unit" ? run.MIHOYO_UNIT_TEN_COST : run.MIHOYO_WEAPON_TEN_COST;
    s = run.pullMihoyoGacha(s, pool, s.gold >= tenCost + 6 ? 10 : 1).state;
    for (let i = s.mihoyoShardBag.length - 1; i >= 0; i--) {
      const target = s.board.find((b) => b.unitId === s.mihoyoShardBag[i]);
      if (target) s = run.applyMihoyoShard(s, i, target.uid).state;
    }
  }
  return equip(s, f);
}

function resolveRewardHubBot(state, f) {
  let s = state;
  for (let guard = 0; guard < 12 && s.phase === "reward" && s.rewardHub; guard++) {
    const nextEntry = s.rewardHub.entries.find((e) => !e.claimed);
    if (!nextEntry) {
      s = run.skipAllRewards(s).state;
      break;
    }
    if (nextEntry.kind === "component_grant" || nextEntry.kind === "gold_bundle") {
      s = run.clickRewardEntry(s, nextEntry.id).state;
    } else if (nextEntry.kind === "rogue_item_choice" && nextEntry.optionItemIds?.length) {
      s = run.clickRewardEntry(s, nextEntry.id).state;
      const best = [...nextEntry.optionItemIds].sort(
        (a, b) => itemValue(b, f) - itemValue(a, f),
      )[0];
      s = run.pickRewardOption(s, best, nextEntry.id).state;
    } else if (nextEntry.kind === "recruit_unit_choice" && nextEntry.optionUnitIds?.length) {
      s = run.clickRewardEntry(s, nextEntry.id).state;
      const pick = [...nextEntry.optionUnitIds].sort(
        (a, b) =>
          Number(preferred(b, f)) - Number(preferred(a, f)) ||
          (UNIT_MAP[b]?.cost ?? 0) - (UNIT_MAP[a]?.cost ?? 0),
      )[0];
      const res = run.pickRewardOption(s, pick, nextEntry.id);
      s = res.error ? run.skipAllRewards(s).state : res.state;
    } else {
      s = run.skipAllRewards(s).state;
      break;
    }
  }
  if (s.phase === "endless_choice") {
    s = run.enterEndlessMode(s);
  }
  return s;
}

function chooseNextMapNodeBot(s) {
  const { selectableIds } = getSelectableNextNodeIds(s.currentMap);
  const current = getCurrentMapNode(s.currentMap);
  const candidates = selectableIds.map((id) => getMapNodeById(s.currentMap, id)).filter(Boolean);
  candidates.sort((a, b) => {
    const score = (node) => {
      let sc = 0;
      if (current && isShortcutEdge(current, node)) {
        sc += s.hp >= 65 && s.board.length >= 6 ? 25 : -40;
      }
      if (node.kind === "campfire") sc += s.hp < 60 ? 80 : 12;
      if (node.kind === "shop") sc += s.gold >= 10 ? 55 : 5;
      if (node.kind === "battle_elite") sc += s.hp >= 65 ? 20 : -15;
      if (node.kind === "battle_pvp") sc += 25;
      return sc;
    };
    return score(b) - score(a);
  });
  return candidates[0]?.id ?? selectableIds[0];
}

export function simulateRun(seed, f, pool, style = "normal", collect = false, observe = null) {
  let s = run.createNewRun(seed);
  const stats = {
    seed,
    f,
    style,
    rolls: 0,
    formed: null,
    thirdStar: null,
    rounds: [],
    mirrors: [],
  };
  for (let attempt = 0; attempt < 180 && s.hp > 0 && s.act <= 4; attempt++) {
    if (s.phase === "game_over" || s.status === "finished") break;
    if (s.phase === "endless_choice") {
      s = run.enterEndlessMode(s);
      continue;
    }
    if (s.phase === "reward") {
      s = resolveRewardHubBot(s, f);
      continue;
    }
    if (s.phase === "map_choice") {
      const nextId = chooseNextMapNodeBot(s);
      if (!nextId) break;
      s = run.enterMapNode(s, nextId).state;
      continue;
    }
    if (s.phase === "shop_node") {
      s = prepare(s, f, style, stats);
      s = run.leaveShopNode(s).state;
      continue;
    }
    if (s.phase === "campfire") {
      s = prepare(s, f, style, stats);
      const action =
        s.hp < 60 ? "rest" : s.bench.length < 7 && s.level >= 5 ? "recruit" : "explore";
      s = run.chooseCampfireAction(s, action).state;
      if (s.phase === "campfire" && s.campfireState) {
        if (s.campfireState.mode === "explore_pick" && s.campfireState.optionItemIds?.length) {
          const best = [...s.campfireState.optionItemIds].sort(
            (a, b) => itemValue(b, f) - itemValue(a, f),
          )[0];
          s = run.pickCampfireOption(s, best).state;
        } else if (
          s.campfireState.mode === "recruit_pick" &&
          s.campfireState.optionUnitIds?.length
        ) {
          const pick = [...s.campfireState.optionUnitIds].sort(
            (a, b) =>
              Number(preferred(b, f)) - Number(preferred(a, f)) ||
              (UNIT_MAP[b]?.cost ?? 0) - (UNIT_MAP[a]?.cost ?? 0),
          )[0];
          const r = run.pickCampfireOption(s, pick);
          s = r.error ? run.skipCampfirePicker(s).state : r.state;
        } else {
          s = run.skipCampfirePicker(s).state;
        }
      }
      continue;
    }

    const n = s.totalSteps ?? s.round;
    const bOrd = s.battlesFought ?? n;
    const battleSeed = mixSeed(seed, n, bOrd, "battle");
    const currentNode = getCurrentMapNode(s.currentMap);
    const nodeKind = currentNode?.kind ?? "battle_pvp";
    const eligible = nodeKind === "battle_pvp";
    let opponent;
    if (pool && eligible && pool[bOrd]?.length) {
      const targetPower = s.entryPower;
      const sorted = [...pool[bOrd]].sort(
        (a, b) =>
          Math.abs(a.powerRating - targetPower) - Math.abs(b.powerRating - targetPower) ||
          b.snapshotId - a.snapshotId,
      );
      const tightTol = Math.max(80, Math.round(targetPower * 0.12));
      const wideTol = Math.max(160, Math.round(targetPower * 0.25));
      const tight = sorted
        .filter((c) => Math.abs(c.powerRating - targetPower) <= tightTol)
        .slice(0, 8);
      const wide = tight.length
        ? tight
        : sorted.filter((c) => Math.abs(c.powerRating - targetPower) <= wideTol).slice(0, 6);
      const candidates = wide.length ? wide : sorted.slice(0, 3);
      const scale = Math.max(100, targetPower * 0.12);
      const weights = candidates.map((c) => {
        const d = Math.abs(c.powerRating - targetPower) / scale;
        return 1 / (1 + d * d);
      });
      const pickRng = new DeterministicRng(mixSeed(seed, bOrd, "opponent"));
      opponent = candidates[pickRng.weightedIndex(weights)];
    } else {
      opponent = buildPveOpponentForNode({
        act: s.act,
        stepInMap: s.stepInMap,
        totalSteps: n,
        battlesFought: bOrd,
        nodeKind,
        seed: battleSeed,
      });
    }
    s = prepare(s, f, style, stats);
    if (!s.board.length || s.pendingRecruit || s.phase !== "prep")
      throw Error(`Invalid operator state: ${seed} R${n}`);
    const ids = run.getActiveItemIds(s),
      counts = computeBoardTraitCounts(s.board, ids);
    const ctx = run.combatContext(s);
    const power = run.computeTeamPowerRating(s.board, ids, ctx);
    if (collect && eligible)
      stats.mirrors.push({
        source: "pvp",
        opponentName: f,
        roundNum: bOrd,
        powerRating: power,
        board: s.board,
        itemIds: ids,
        combatContext: ctx,
      });
    const input = battleInput(s, opponent, battleSeed);
    const result = simulateBattleToEnd(input);
    observe?.(s, input, result);
    const tiers = TRAIT_DEFINITIONS.map((t) => getActiveTraitTier(t.id, counts[t.id]));
    if (
      stats.formed === null &&
      (f === "flex" ? MAIN_FACTION_IDS.some((k) => counts[k] >= 4) : counts[f] >= 4)
    )
      stats.formed = n;
    if (!stats.thirdStar && s.board.some((u) => u.star === 3)) stats.thirdStar = n;
    const { state: next, summary } = run.resolveRoundAfterBattle(s, result, opponent);
    stats.rounds.push({
      n,
      battleNum: bOrd,
      act: s.act,
      nodeKind,
      w: result.winner,
      mirror: opponent.source === "pvp",
      hp: next.hp,
      gold: next.gold,
      level: s.level,
      power,
      secs: result.durationSec,
      interest: summary.interestGold,
      income: summary.totalGoldGained,
      streak: summary.streakGold,
      tiers,
      units: s.board.map((u) => u.unitId),
      stars: s.board.map((u) => u.star),
      retry: summary.retryingR20,
    });
    s = resolveRewardHubBot(next, f);
  }
  const last = stats.rounds.at(-1);
  return {
    ...stats,
    cleared: s.cleared,
    round: last?.n ?? s.totalSteps,
    hp: s.hp,
    capped: stats.rounds.length >= 40 && s.hp > 0,
    score: calculateScoreBreakdown({
      cleared: s.cleared,
      roundReached: last?.n ?? s.totalSteps,
      hpRemaining: s.hp,
      act: s.act,
    }).total,
  };
}
