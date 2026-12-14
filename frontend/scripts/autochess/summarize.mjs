import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
const mean = (a) => (a.length ? a.reduce((s, v) => s + Number(v), 0) / a.length : null);
const pct = (a) => (a.length ? +(mean(a) * 100).toFixed(2) : null);
const avg = (a) => (a.length ? +mean(a).toFixed(2) : null);
function quantiles(a) {
  a.sort((x, y) => x - y);
  return a.length ? [0.1, 0.5, 0.9].map((q) => a[Math.floor((a.length - 1) * q)]) : null;
}
function summarizeGroup(runs) {
  const rounds = runs.flatMap((r) => r.rounds);
  return {
    n: runs.length,
    cleared: pct(runs.map((r) => r.cleared)),
    round: quantiles(runs.map((r) => r.round)),
    score: quantiles(runs.map((r) => r.score)),
    hp: quantiles(runs.map((r) => r.hp)),
    formed: quantiles(runs.flatMap((r) => (r.formed ? [r.formed] : []))),
    formedBy15: pct(runs.map((r) => (r.formed && r.formed <= 15 ? 1 : 0))),
    threeStarBy20: pct(runs.map((r) => (r.thirdStar && r.thirdStar <= 20 ? 1 : 0))),
    rolls: avg(runs.map((r) => r.rolls)),
    interest: avg(rounds.map((r) => r.interest)),
    streak: avg(rounds.map((r) => r.streak)),
    duration: avg(rounds.map((r) => r.secs)),
    frenzy: pct(rounds.map((r) => r.secs >= 60)),
    draw: pct(rounds.map((r) => r.w === "draw")),
    retries: rounds.filter((r) => r.retry).length,
    capped: runs.filter((r) => r.capped).length,
    bossFirstWin: pct(
      runs.flatMap((r) => {
        const first = r.rounds.find((b) => b.n === 20);
        return first ? [first.w === "ally"] : [];
      }),
    ),
    streaks: quantiles(
      runs.map((r) => r.rounds.filter((b) => b.n <= 20).reduce((a, b) => a + b.streak, 0)),
    ),
    mainSeconds: quantiles(
      runs
        .filter((r) => r.cleared)
        .map((r) => Math.round(r.rounds.filter((b) => b.n <= 20).reduce((a, b) => a + b.secs, 0))),
    ),
  };
}
function group(rows, fn) {
  return Object.fromEntries(
    [...new Set(rows.map(fn))].map((k) => [k, summarizeGroup(rows.filter((r) => fn(r) === k))]),
  );
}
export function summarize(dir) {
  const lab = JSON.parse(readFileSync(resolve(dir, "lab.json"), "utf8"));
  const csv = (file, rows) => {
    const keys = Object.keys(rows[0] ?? {});
    writeFileSync(
      resolve(dir, `${file}.csv`),
      [keys.join(","), ...rows.map((r) => keys.map((k) => r[k] ?? "").join(","))].join("\n") + "\n",
    );
  };
  const report = {};
  for (const name of ["pve", "mirror", "economy"]) {
    const runs = readFileSync(resolve(dir, `${name}.jsonl`), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const battles = runs.flatMap((r) => r.rounds);
    const curve = Array.from({ length: 40 }, (_, i) => {
      const n = i + 1,
        rows = battles.filter((b) => b.n === n);
      return {
        round: n,
        reached: pct(runs.map((r) => r.round >= n)),
        battles: rows.length,
        mirror: pct(rows.map((b) => b.mirror)),
        win: pct(rows.map((b) => b.w === "ally")),
        alive: pct(runs.map((r) => r.round > n || (r.round === n && r.hp > 0))),
        hp: avg(rows.map((b) => b.hp)),
        gold: avg(rows.map((b) => b.gold)),
        level: avg(rows.map((b) => b.level)),
        income: avg(rows.map((b) => b.income)),
        secs: avg(rows.map((b) => b.secs)),
        power: avg(rows.map((b) => b.power)),
      };
    });
    const tiers = lab.traitIds.flatMap((id, i) =>
      [...new Set(battles.map((b) => b.tiers[i]))]
        .sort((a, b) => a - b)
        .filter(Boolean)
        .map((t) => {
          const rows = battles.filter((b) => b.tiers[i] === t);
          return {
            id,
            tier: t,
            n: rows.length,
            win: pct(rows.map((b) => b.w === "ally")),
            round: avg(rows.map((b) => b.n)),
          };
        }),
    );
    const byStrategy = group(runs, (r) => (name === "economy" ? r.style : r.f));
    report[name] = { all: summarizeGroup(runs), byStrategy, curve, battles: battles.length };
    csv(name + "-curve", curve);
    csv(name + "-traits", tiers);
    console.log(name, JSON.stringify(report[name].all));
  }
  csv("matrix", lab.matrix);
  csv("units", lab.units);
  csv("tiers", lab.traits);
  csv("chase", lab.chase);
  csv(
    "bosses",
    lab.bosses.flatMap(({ seed, f, round, trials }) =>
      trials.map((t) => ({ seed, f, round, ...t })),
    ),
  );
  for (const k of ["equipment", "items"])
    csv(
      k,
      lab[k].map(({ recipe, run, ...row }) => ({
        ...row,
        recipe: recipe?.join("+"),
        effect: run?.kind,
      })),
    );
  csv("gacha", lab.gacha);
  csv(
    "stocks",
    lab.stocks
      .map(({ mod, ...row }) => ({ ...row, ...mod }))
      .map((row) => ({
        stock: row.stock,
        side: row.side,
        leverage: row.leverage,
        pattern: row.pattern,
        equity: row.equity,
        maxHp: row.maxHp,
        ad: row.ad,
        ap: row.ap,
        armor: row.armor,
        mr: row.mr,
        attackSpeedPct: row.attackSpeedPct,
        armorPenPct: row.armorPenPct,
        magicPenPct: row.magicPenPct,
        damageDealtPct: row.damageDealtPct,
      })),
  );
  writeFileSync(resolve(dir, "summary.json"), JSON.stringify(report, null, 2));
}
