// Scores Tern's sample run against little-coder's published trials on the same tasks.
//   node bench/score.mjs [jobs-dir]   (default bench/runs/sample-20)
// Reads each trial's Harbor result (the hidden-test reward) and Tern's own result.json (turns, tokens,
// repairs, done claims). Prints a table and writes bench/results-sample-20.json.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const jobs = process.argv[2] ?? "bench/runs/sample-20";
const sample = readFileSync("bench/tb2-sample-20.txt", "utf8").trim().split("\n");
const lc = JSON.parse(readFileSync("bench/little-coder-qwen3.5-9b-per-task.json", "utf8"));

/** 95% Wilson score interval for k successes in n trials. */
function wilson(k, n, z = 1.96) {
  if (!n) return [0, 0];
  const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [(c - m) / d, (c + m) / d];
}
const pct = (x) => `${(100 * x).toFixed(1)}%`;

// Every trial directory under the jobs dir: <job>/<task>__<id>/result.json
const trials = new Map();
for (const job of existsSync(jobs) ? readdirSync(jobs) : []) {
  const jd = join(jobs, job);
  if (!statSync(jd).isDirectory()) continue;
  for (const t of readdirSync(jd)) {
    const m = /^(.+)__[A-Za-z0-9]+$/.exec(t);
    const file = join(jd, t, "result.json");
    if (!m || !existsSync(file)) continue;
    const r = JSON.parse(readFileSync(file, "utf8"));
    const reward = r.verifier_result?.rewards?.reward ?? r.rewards?.reward ?? null;
    const ternFile = join(jd, t, "agent", "tern", "result.json");
    const tern = existsSync(ternFile) ? JSON.parse(readFileSync(ternFile, "utf8")) : null;
    trials.set(m[1], { reward, error: r.exception_info?.exception_type ?? null, tern });
  }
}

const rows = sample.map((task) => {
  const t = trials.get(task);
  const accepted = t?.tern?.claims?.some((c) => c.accepted) ?? false;
  return {
    task,
    ran: Boolean(t),
    solved: t ? t.reward === 1 : null,
    falseDone: t ? accepted && t.reward !== 1 : null,
    claimedDone: accepted,
    status: t?.tern?.status ?? (t ? `no log (${t.error ?? "?"})` : "not run"),
    turns: t?.tern?.turns ?? null,
    tokens: t?.tern ? t.tern.usage.prompt + t.tern.usage.completion : null,
    repairs: t?.tern?.repairs ?? null,
    littleCoder: `${lc[task].pass}/${lc[task].n}`,
  };
});

const ran = rows.filter((r) => r.ran);
const solved = ran.filter((r) => r.solved).length;
const claims = ran.filter((r) => r.claimedDone);
const falseDone = ran.filter((r) => r.falseDone).length;
const lcPass = sample.reduce((n, t) => n + lc[t].pass, 0), lcN = sample.reduce((n, t) => n + lc[t].n, 0);
const tokens = ran.map((r) => r.tokens).filter((x) => x != null);
const summary = {
  tasks: sample.length,
  trialsRun: ran.length,
  tern: { solved, rate: solved / (ran.length || 1), ci95: wilson(solved, ran.length) },
  littleCoder: { solved: lcPass, trials: lcN, rate: lcPass / lcN, ci95: wilson(lcPass, lcN) },
  falseDone: { count: falseDone, ofClaims: claims.length, rate: claims.length ? falseDone / claims.length : null },
  medianTokens: tokens.length ? tokens.sort((a, b) => a - b)[Math.floor(tokens.length / 2)] : null,
  repairs: ran.reduce((n, r) => n + (r.repairs ?? 0), 0),
};

console.log("task".padEnd(34), "tern".padEnd(8), "status".padEnd(12), "turns".padStart(5), "tokens".padStart(8), "  little-coder");
for (const r of rows) console.log(r.task.padEnd(34), String(r.solved === null ? "-" : r.solved ? "solved" : "failed").padEnd(8), String(r.status).padEnd(12), String(r.turns ?? "-").padStart(5), String(r.tokens ?? "-").padStart(8), "  " + r.littleCoder);
console.log();
console.log(`Tern:         ${solved}/${ran.length} = ${pct(summary.tern.rate)}  (95% CI ${pct(summary.tern.ci95[0])} to ${pct(summary.tern.ci95[1])})`);
console.log(`little-coder: ${lcPass}/${lcN} = ${pct(summary.littleCoder.rate)}  (95% CI ${pct(summary.littleCoder.ci95[0])} to ${pct(summary.littleCoder.ci95[1])})  on the same tasks, 5 trials each`);
console.log(`False done:   ${falseDone} of ${claims.length} accepted claims`);
writeFileSync("bench/results-sample-20.json", JSON.stringify({ summary, rows }, null, 2) + "\n");
