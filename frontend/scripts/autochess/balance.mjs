/** Offline workers import the production TS modules through the installed Vite transformer, without an HTTP server. */
import { availableParallelism } from "node:os";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { runnerImport } from "vite";
const config = { resolve: { alias: { "@": resolve("src") } } };
const { module: ops } = await runnerImport("./scripts/autochess/operators.mjs", config);
const { simulateRun, strategies } = ops;
const output = resolve("../data/tmp/autochess-balance");
const styles = ["normal", "save", "level", "roll", "items"];
const count = Number(process.env.BALANCE_SEEDS ?? 200);
if (!Number.isSafeInteger(count) || count < 1 || count > 2000)
  throw Error("BALANCE_SEEDS must be 1..2000");
const workers = Math.min(6, Math.max(1, availableParallelism() - 1), count);
const root = 20261214;

if (!isMainThread) {
  const { index, mode, pool } = workerData;
  const rows = [];
  for (let i = index; i < count; i += workers) {
    if (mode === "economy") {
      for (const style of styles) rows.push(simulateRun(root + i, "flex", null, style));
    } else for (const f of strategies) rows.push(simulateRun(root + i, f, pool));
  }
  parentPort.postMessage(rows);
} else {
  mkdirSync(output, { recursive: true });
  const pool = {};
  let serial = 0;
  // A disjoint cohort builds a read-only snapshot pool. No samples from the evaluation cohort leak into it.
  for (let i = 0; i < 12; i++)
    for (const f of strategies) {
      const run = simulateRun(root + 10000 + i, f, null, "normal", true);
      for (const snap of run.mirrors) {
        snap.snapshotId = ++serial;
        (pool[snap.roundNum] ??= []).push(snap);
      }
    }
  console.log("Frozen synthetic mirrors:", serial);
  for (const mode of ["pve", "mirror", "economy"]) {
    const jobs = Array.from(
      { length: workers },
      (_, index) =>
        new Promise((ok, fail) => {
          const worker = new Worker(new URL(import.meta.url), {
            workerData: { mode, index, pool: mode === "mirror" ? pool : null },
          });
          worker.once("message", ok);
          worker.once("error", fail);
          worker.once("exit", (code) => {
            if (code) fail(Error(`worker ${index} failed: ${code}`));
          });
        }),
    );
    const rows = (await Promise.all(jobs))
      .flat()
      .sort(
        (a, b) =>
          a.seed - b.seed ||
          strategies.indexOf(a.f) - strategies.indexOf(b.f) ||
          styles.indexOf(a.style) - styles.indexOf(b.style),
      );
    const archive = rows.map(({ mirrors: _, ...row }) => JSON.stringify(row)).join("\n") + "\n";
    writeFileSync(resolve(output, `${mode}.jsonl`), archive);
    console.log(
      mode,
      rows.length,
      "runs;",
      rows.reduce((n, r) => n + r.rounds.length, 0),
      "battles",
    );
  }
  const { module: lab } = await runnerImport("./scripts/autochess/lab.mjs", config);
  writeFileSync(resolve(output, "lab.json"), JSON.stringify(lab.evaluate(root), null, 2));
  const { summarize } = await import("./summarize.mjs");
  summarize(output);
  console.log(`Results: ${output}`);
}
